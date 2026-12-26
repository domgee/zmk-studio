//! A made-up board with firmware for the tests

use super::board::BoardFacts;

pub const LEFT: u32 = 0x1111_AAAA;
pub const RIGHT: u32 = 0x2222_BBBB;
pub const START: u32 = 0x1000;
/// Where the identity lies in a test image
pub const MARKER_AT: usize = 0x100;

pub const BOARD_JSON: &str = r#"{
  "format": 1, "board": "test", "name": "Test board",
  "flash_start": "0x1000", "flash_end": "0x5000",
  "flash_order": [1, 0],
  "halves": [
    { "id": 0, "name": "left", "build_target": "test_lh", "family_id": "0x1111AAAA", "volume": "TESTLHBOOT",
      "firmware_keys": "Left keys.", "bootloader_keys": "Left power-on keys." },
    { "id": 1, "name": "right", "build_target": "test_rh", "family_id": "0x2222BBBB", "volume": "TESTRHBOOT",
      "firmware_keys": "Right keys.", "bootloader_keys": "Right power-on keys." }
  ]
}"#;

pub fn board() -> BoardFacts {
    BoardFacts::parse(BOARD_JSON).unwrap()
}

/// Make the image of one half with its identity, 8 pages long
pub fn image(half: u8, variant: &str) -> Vec<u8> {
    let mut marker = vec![
        0x5A, 0x4D, 0x4B, 0x2D, 0x46, 0x57, 0x49, 0x44, 0x9E, 0x31, 0xC4, 0x7A, 0x52, 0xD8, 0x0B,
        0xE6, 1, half, 0, 0,
    ];
    marker.extend(1_700_000_000_u32.to_le_bytes());

    for (text, length) in [
        ("test", 16),
        (variant, 16),
        ("11111111.22222222.33333333", 40),
    ] {
        let mut field = text.as_bytes().to_vec();
        field.resize(length, 0);
        marker.extend(field);
    }

    let mut image: Vec<u8> = (0..2048).map(|index| (index / 256) as u8).collect();
    image[MARKER_AT..][..marker.len()].copy_from_slice(&marker);

    image
}

/// Make the UF2 blocks of one family
pub fn uf2_blocks(family: u32, start: u32, image: &[u8]) -> Vec<u8> {
    let count = image.len().div_ceil(256) as u32;
    let mut file = Vec::new();

    for (number, payload) in image.chunks(256).enumerate() {
        let number = number as u32;
        let header = [
            0x0A32_4655,
            0x9E5D_5157,
            0x2000,
            start + number * 256,
            256,
            number,
            count,
            family,
        ];
        let mut block: Vec<u8> = header.into_iter().flat_map(u32::to_le_bytes).collect();
        block.extend(payload);
        block.resize(508, 0);
        block.extend(0x0AB1_6F30_u32.to_le_bytes());
        file.extend(block);
    }

    file
}

pub fn uf2(left: &[u8], right: &[u8]) -> Vec<u8> {
    [
        uf2_blocks(LEFT, START, left),
        uf2_blocks(RIGHT, START, right),
    ]
    .concat()
}
