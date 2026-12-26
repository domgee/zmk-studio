use std::collections::BTreeMap;
use std::ops::Range;

use serde::Serialize;

use super::board::BoardFacts;

pub const BLOCK_SIZE: usize = 512;
const PAYLOAD_SIZE: usize = 256;
const PAYLOAD_START: usize = 32;
const MAGIC_START: [u32; 2] = [0x0A32_4655, 0x9E5D_5157];
const MAGIC_END: u32 = 0x0AB1_6F30;
const MAGIC_END_OFFSET: usize = 508;
const HAS_FAMILY: u32 = 0x2000;

// Keep in line with struct zmk_firmware_identity in zmk/app/include/zmk/firmware_identity.h
const IDENTITY_MAGIC: [u8; 16] = [
    0x5A, 0x4D, 0x4B, 0x2D, 0x46, 0x57, 0x49, 0x44, 0x9E, 0x31, 0xC4, 0x7A, 0x52, 0xD8, 0x0B, 0xE6,
];
const IDENTITY_LAYOUT: u8 = 1;
const IDENTITY_SIZE: usize = 96;
/// The identity lies in this many bytes at the start of an image
const IDENTITY_AREA: usize = 4096;

// The only variant the app can connect to
const STUDIO_VARIANT: &str = "studio";

/// Which build a firmware is, as the keyboard reports it too
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub build_id: String,
    /// Seconds since 1970 in UTC
    pub built_at: u32,
    pub variant: String,
    pub board: String,
}

/// Why a file is not used. The frontend has a text for each
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    NotUf2,
    OtherKeyboard,
    WrongHalves,
    Damaged,
    ReachesSettings,
    NoIdentity,
    MixedBuilds,
    NotStudio,
}

/// Firmware that passed every check. Only `check` makes one, so nothing else can reach a drive
#[derive(Debug, Clone)]
pub struct CheckedFirmware {
    pub board: String,
    pub identity: Identity,
    halves: BTreeMap<u8, Vec<u8>>,
}

impl CheckedFirmware {
    /// Get the blocks of one half as they are in the file. They are a complete UF2 file of their own
    pub fn blocks(&self, half: u8) -> Option<&[u8]> {
        self.halves.get(&half).map(Vec::as_slice)
    }
}

struct Block<'a> {
    address: u32,
    number: u32,
    count: u32,
    family: u32,
    bytes: &'a [u8],
}

fn word(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

fn has_block_magics(bytes: &[u8]) -> bool {
    bytes.len() == BLOCK_SIZE
        && [word(bytes, 0), word(bytes, 4)] == MAGIC_START
        && word(bytes, MAGIC_END_OFFSET) == MAGIC_END
}

/// Get the family of a single block, or nothing when it is not a UF2 block with a family
pub fn block_family(bytes: &[u8]) -> Option<u32> {
    (has_block_magics(bytes) && word(bytes, 8) & HAS_FAMILY != 0).then(|| word(bytes, 28))
}

fn parse_block(bytes: &[u8]) -> Result<Block<'_>, Refusal> {
    let block = Block {
        address: word(bytes, 12),
        number: word(bytes, 20),
        count: word(bytes, 24),
        family: word(bytes, 28),
        bytes,
    };
    let is_plain = word(bytes, 8) == HAS_FAMILY && word(bytes, 16) as usize == PAYLOAD_SIZE;

    if has_block_magics(bytes) && is_plain && block.address as usize % PAYLOAD_SIZE == 0 {
        Ok(block)
    } else {
        Err(Refusal::NotUf2)
    }
}

/// Check that a file is a complete build of our own firmware for one of the boards. Nothing is copied to a keyboard without this
pub fn check(bytes: &[u8], boards: &[BoardFacts]) -> Result<CheckedFirmware, Refusal> {
    if bytes.is_empty() || bytes.len() % BLOCK_SIZE != 0 {
        return Err(Refusal::NotUf2);
    }

    let mut families: BTreeMap<u32, Vec<Block>> = BTreeMap::new();
    for bytes in bytes.chunks_exact(BLOCK_SIZE) {
        let block = parse_block(bytes)?;
        families.entry(block.family).or_default().push(block);
    }

    let board = find_board(&families, boards)?;

    for blocks in families.values() {
        check_complete(blocks, board.flash_start)?;
    }

    for blocks in families.values() {
        let end = u64::from(board.flash_start) + (blocks.len() * PAYLOAD_SIZE) as u64;
        if end > u64::from(board.flash_end) {
            return Err(Refusal::ReachesSettings);
        }
    }

    // Read every identity before comparing, so a half without one is not reported as a mix
    let markers = families
        .iter()
        .map(|(family, blocks)| Ok((*family, read_marker(&join_payloads(blocks))?)))
        .collect::<Result<Vec<_>, Refusal>>()?;
    let identity = markers[0].1.identity.clone();

    for (family, marker) in &markers {
        let is_right_half = board
            .half_of_family(*family)
            .is_some_and(|half| half.id == marker.half);

        if !is_right_half || marker.identity != identity || identity.board != board.board {
            return Err(Refusal::MixedBuilds);
        }
    }

    if identity.variant != STUDIO_VARIANT {
        return Err(Refusal::NotStudio);
    }

    let halves = markers
        .iter()
        .map(|(family, marker)| {
            (
                marker.half,
                families[family]
                    .iter()
                    .flat_map(|block| block.bytes)
                    .copied()
                    .collect(),
            )
        })
        .collect();

    Ok(CheckedFirmware {
        board: board.board.clone(),
        identity,
        halves,
    })
}

fn find_board<'a>(
    families: &BTreeMap<u32, Vec<Block>>,
    boards: &'a [BoardFacts],
) -> Result<&'a BoardFacts, Refusal> {
    if let Some(board) = boards
        .iter()
        .find(|board| board.families() == families.keys().copied().collect())
    {
        return Ok(board);
    }

    let shares_a_family = boards.iter().any(|board| {
        families
            .keys()
            .any(|family| board.half_of_family(*family).is_some())
    });

    Err(if shares_a_family {
        Refusal::WrongHalves
    } else {
        Refusal::OtherKeyboard
    })
}

/// The bootloader restarts the half when it has seen as many blocks as the first one announces, so none may be missing or doubled
fn check_complete(blocks: &[Block], flash_start: u32) -> Result<(), Refusal> {
    let is_complete = blocks.iter().enumerate().all(|(index, block)| {
        let address = u64::from(flash_start) + (index * PAYLOAD_SIZE) as u64;

        block.number as usize == index
            && block.count as usize == blocks.len()
            && u64::from(block.address) == address
    });

    is_complete.then_some(()).ok_or(Refusal::Damaged)
}

fn join_payloads(blocks: &[Block]) -> Vec<u8> {
    const PAYLOAD: Range<usize> = PAYLOAD_START..PAYLOAD_START + PAYLOAD_SIZE;

    blocks
        .iter()
        .flat_map(|block| &block.bytes[PAYLOAD])
        .copied()
        .collect()
}

struct Marker {
    half: u8,
    identity: Identity,
}

fn read_marker(image: &[u8]) -> Result<Marker, Refusal> {
    // Search the whole image as scripts/firmware-identity does, so a second marker is noticed wherever it is
    let mut found = image
        .windows(IDENTITY_MAGIC.len())
        .enumerate()
        .filter(|(_, bytes)| *bytes == IDENTITY_MAGIC);
    let (Some((start, _)), None) = (found.next(), found.next()) else {
        return Err(Refusal::NoIdentity);
    };

    let end = start + IDENTITY_SIZE;
    if end > IDENTITY_AREA || end > image.len() {
        return Err(Refusal::NoIdentity);
    }

    let marker = &image[start..end];
    if marker[16] != IDENTITY_LAYOUT {
        return Err(Refusal::NoIdentity);
    }

    Ok(Marker {
        half: marker[17],
        identity: Identity {
            built_at: word(marker, 20),
            board: text(&marker[24..40])?,
            variant: text(&marker[40..56])?,
            build_id: text(&marker[56..96])?,
        },
    })
}

/// Read a string that ends with at least one NUL and is padded with them
fn text(field: &[u8]) -> Result<String, Refusal> {
    let length = field
        .iter()
        .position(|byte| *byte == 0)
        .ok_or(Refusal::NoIdentity)?;
    let (text, padding) = field.split_at(length);
    let is_printable = text.iter().all(|byte| (b' '..=b'~').contains(byte));

    if text.is_empty() || !is_printable || padding.iter().any(|byte| *byte != 0) {
        return Err(Refusal::NoIdentity);
    }

    Ok(text.iter().map(|byte| char::from(*byte)).collect())
}

#[cfg(test)]
mod tests {
    use super::super::testing::{board, image, uf2, uf2_blocks, LEFT, RIGHT, START};
    use super::*;

    const SETTINGS_BLOCK: usize = (0x5000 - START as usize) / PAYLOAD_SIZE;

    fn refusal(file: &[u8]) -> Refusal {
        check(file, &[board()]).unwrap_err()
    }

    fn valid_file() -> Vec<u8> {
        uf2(&image(0, "studio"), &image(1, "studio"))
    }

    // Change one word of one block of a valid file
    fn with_word(block: usize, offset: usize, value: u32) -> Vec<u8> {
        let mut file = valid_file();
        file[block * BLOCK_SIZE + offset..][..4].copy_from_slice(&value.to_le_bytes());
        file
    }

    fn with_identity_byte(offset: usize, value: u8) -> Vec<u8> {
        let mut left = image(0, "studio");
        left[super::super::testing::MARKER_AT + offset] = value;

        uf2(&left, &image(1, "studio"))
    }

    #[test]
    fn accepts_our_file() {
        let checked = check(&valid_file(), &[board()]).unwrap();

        assert_eq!(checked.board, "test");
        assert_eq!(
            checked.identity,
            Identity {
                build_id: "11111111.22222222.33333333".to_string(),
                built_at: 1_700_000_000,
                variant: "studio".to_string(),
                board: "test".to_string(),
            }
        );
    }

    #[test]
    fn half_file_is_valid_alone() {
        let checked = check(&valid_file(), &[board()]).unwrap();

        for (half, family) in [(0, LEFT), (1, RIGHT)] {
            let blocks: Vec<Block> = checked
                .blocks(half)
                .unwrap()
                .chunks(BLOCK_SIZE)
                .map(|bytes| parse_block(bytes).unwrap())
                .collect();

            assert!(blocks.iter().all(|block| block.family == family));
            assert_eq!(check_complete(&blocks, START), Ok(()));
            assert_eq!(join_payloads(&blocks), image(half, "studio"));
        }

        assert!(checked.blocks(2).is_none());
    }

    #[test]
    fn finds_the_right_board_among_several() {
        let mut other = board();
        other.board = "other".to_string();
        other.halves[0].family_id = 1;
        other.halves[1].family_id = 2;

        assert_eq!(
            check(&valid_file(), &[other, board()]).unwrap().board,
            "test"
        );
    }

    #[test]
    fn refuses_not_uf2() {
        assert_eq!(refusal(&[]), Refusal::NotUf2);
        assert_eq!(refusal(&valid_file()[1..]), Refusal::NotUf2);
        assert_eq!(refusal(&[0; BLOCK_SIZE]), Refusal::NotUf2);

        // The three magics, the flags, the payload size and an address between two pages, all in a later block
        for (offset, value) in [
            (0, 0),
            (4, 0),
            (508, 0),
            (8, 0x2001),
            (8, 0),
            (16, 476),
            (12, START + 257),
        ] {
            assert_eq!(
                refusal(&with_word(1, offset, value)),
                Refusal::NotUf2,
                "offset {offset}"
            );
        }
    }

    #[test]
    fn refuses_other_keyboard() {
        assert_eq!(
            refusal(&uf2_blocks(0x3333_CCCC, START, &image(0, "studio"))),
            Refusal::OtherKeyboard
        );
        assert_eq!(
            check(&valid_file(), &[]).unwrap_err(),
            Refusal::OtherKeyboard
        );
    }

    #[test]
    fn refuses_wrong_halves() {
        let one_half = uf2_blocks(LEFT, START, &image(0, "studio"));
        let third_family = [
            valid_file(),
            uf2_blocks(0x3333_CCCC, START, &image(0, "studio")),
        ]
        .concat();

        assert_eq!(refusal(&one_half), Refusal::WrongHalves);
        assert_eq!(refusal(&third_family), Refusal::WrongHalves);
    }

    #[test]
    fn refuses_damaged() {
        let file = valid_file();
        let without_last_block = &file[..file.len() - BLOCK_SIZE];
        let without_first_block = &file[BLOCK_SIZE..];
        let with_a_block_twice = [&file[..BLOCK_SIZE], &file[..]].concat();
        let too_high = [
            uf2_blocks(LEFT, START + 256, &image(0, "studio")),
            uf2_blocks(RIGHT, START, &image(1, "studio")),
        ]
        .concat();

        assert_eq!(refusal(without_last_block), Refusal::Damaged);
        assert_eq!(refusal(without_first_block), Refusal::Damaged);
        assert_eq!(refusal(&with_a_block_twice), Refusal::Damaged);
        assert_eq!(refusal(&too_high), Refusal::Damaged);
        assert_eq!(refusal(&with_word(1, 12, START)), Refusal::Damaged);
        assert_eq!(refusal(&with_word(1, 24, 1)), Refusal::Damaged);
    }

    #[test]
    fn refuses_reaches_settings() {
        let mut left = image(0, "studio");
        left.resize(SETTINGS_BLOCK * PAYLOAD_SIZE, 0xFF);
        let fits = uf2(&left, &image(1, "studio"));
        left.resize((SETTINGS_BLOCK + 1) * PAYLOAD_SIZE, 0xFF);
        let one_block_too_long = uf2(&left, &image(1, "studio"));

        assert!(check(&fits, &[board()]).is_ok());
        assert_eq!(refusal(&one_block_too_long), Refusal::ReachesSettings);
    }

    #[test]
    fn refuses_no_identity() {
        let left = image(0, "studio");
        let without = vec![0xFF; left.len()];
        let twice = [left.clone(), left.clone()].concat();
        let behind_the_area = [vec![0xFF; IDENTITY_AREA], left].concat();
        let mut over_the_edge = vec![0xFF; 2 * IDENTITY_AREA];
        let marker =
            image(0, "studio")[super::super::testing::MARKER_AT..][..IDENTITY_SIZE].to_vec();
        over_the_edge[IDENTITY_AREA - IDENTITY_SIZE + 1..][..IDENTITY_SIZE]
            .copy_from_slice(&marker);

        for left in [without, twice, behind_the_area, over_the_edge] {
            assert_eq!(
                refusal(&uf2(&left, &image(1, "studio"))),
                Refusal::NoIdentity
            );
        }

        // An unknown layout, an empty board, a character that cannot be shown and text behind the end of the string
        for (offset, value) in [(16, 2), (24, 0), (25, 7), (39, b'x')] {
            assert_eq!(
                refusal(&with_identity_byte(offset, value)),
                Refusal::NoIdentity,
                "offset {offset}"
            );
        }
    }

    #[test]
    fn refuses_mixed_builds() {
        // Another half, build time, board and build id than the right half
        for (offset, value) in [(17, 1), (20, 1), (24, b'b'), (56, b'9')] {
            assert_eq!(
                refusal(&with_identity_byte(offset, value)),
                Refusal::MixedBuilds,
                "offset {offset}"
            );
        }

        assert_eq!(
            refusal(&uf2(&image(0, "studio"), &image(1, "stock"))),
            Refusal::MixedBuilds
        );
        assert_eq!(
            refusal(&uf2(&image(1, "studio"), &image(0, "studio"))),
            Refusal::MixedBuilds
        );

        let mut renamed = board();
        renamed.board = "other".to_string();
        assert_eq!(
            check(&valid_file(), &[renamed]).unwrap_err(),
            Refusal::MixedBuilds
        );
    }

    #[test]
    fn refuses_not_studio() {
        assert_eq!(
            refusal(&uf2(&image(0, "stock"), &image(1, "stock"))),
            Refusal::NotStudio
        );
    }

    #[test]
    fn refusals_have_the_codes_the_frontend_knows() {
        let codes = [
            (Refusal::NotUf2, "not_uf2"),
            (Refusal::OtherKeyboard, "other_keyboard"),
            (Refusal::WrongHalves, "wrong_halves"),
            (Refusal::Damaged, "damaged"),
            (Refusal::ReachesSettings, "reaches_settings"),
            (Refusal::NoIdentity, "no_identity"),
            (Refusal::MixedBuilds, "mixed_builds"),
            (Refusal::NotStudio, "not_studio"),
        ];

        for (refusal, code) in codes {
            assert_eq!(serde_json::to_value(refusal).unwrap(), code);
        }
    }
}
