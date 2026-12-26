use std::collections::HashSet;

use serde::{Deserialize, Deserializer, Serialize};

const FORMAT: u32 = 1;

/// A board as the build script embeds it
pub struct EmbeddedBoard {
    pub facts: &'static str,
    pub firmware: Option<&'static [u8]>,
}

include!(concat!(env!("OUT_DIR"), "/embedded.rs"));

/// The facts about a keyboard model, from its studio-board.json. The frontend gets the fields it shows
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct BoardFacts {
    #[serde(skip_serializing)]
    pub format: u32,
    pub board: String,
    pub name: String,
    #[serde(skip_serializing, deserialize_with = "hex")]
    pub flash_start: u32,
    #[serde(skip_serializing, deserialize_with = "hex")]
    pub flash_end: u32,
    /// The ids of the halves in the order they are updated
    pub flash_order: Vec<u8>,
    pub halves: Vec<HalfFacts>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct HalfFacts {
    /// 0 is the half that runs the keymap, n is peripheral n
    pub id: u8,
    pub name: String,
    #[serde(skip_serializing, deserialize_with = "hex")]
    pub family_id: u32,
    /// The name of the bootloader drive
    pub volume: String,
    pub firmware_keys: String,
    pub bootloader_keys: String,
}

fn hex<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    let text = String::deserialize(deserializer)?;

    text.strip_prefix("0x")
        .and_then(|digits| u32::from_str_radix(digits, 16).ok())
        .ok_or_else(|| serde::de::Error::custom(format!("{text} is not a hex number")))
}

impl BoardFacts {
    pub fn parse(text: &str) -> Result<Self, String> {
        let facts: Self = serde_json::from_str(text).map_err(|e| e.to_string())?;
        facts.validate()?;

        Ok(facts)
    }

    pub fn half_of_family(&self, family: u32) -> Option<&HalfFacts> {
        self.halves.iter().find(|half| half.family_id == family)
    }

    pub fn families(&self) -> HashSet<u32> {
        self.halves.iter().map(|half| half.family_id).collect()
    }

    // Two halves with the same family or drive name could not be told apart when copying
    fn validate(&self) -> Result<(), String> {
        let ids: HashSet<u8> = self.halves.iter().map(|half| half.id).collect();
        let volumes: HashSet<&str> = self
            .halves
            .iter()
            .map(|half| half.volume.as_str())
            .collect();
        let order: HashSet<u8> = self.flash_order.iter().copied().collect();
        let count = self.halves.len();

        if self.format != FORMAT {
            Err(format!(
                "The board facts have the unknown format {}",
                self.format
            ))
        } else if count == 0
            || ids.len() != count
            || volumes.len() != count
            || self.families().len() != count
        {
            Err("The halves in the board facts are not distinct".to_string())
        } else if order != ids || self.flash_order.len() != count {
            Err("The flash order does not name every half once".to_string())
        } else if self.flash_start >= self.flash_end || self.flash_start % 256 != 0 {
            Err("The flash range in the board facts is wrong".to_string())
        } else {
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::BOARD_JSON;
    use super::super::uf2::check;
    use super::*;

    #[test]
    fn parses_the_facts() {
        let facts = BoardFacts::parse(BOARD_JSON).unwrap();

        assert_eq!((facts.flash_start, facts.flash_end), (0x1000, 0x5000));
        assert_eq!(facts.half_of_family(0x1111_AAAA).unwrap().id, 0);
        assert_eq!(facts.half_of_family(0x2222_BBBB).unwrap().id, 1);
        assert!(facts.half_of_family(0x3333_CCCC).is_none());
    }

    #[test]
    fn refuses_facts_that_mix_up_the_halves() {
        for (from, to) in [
            ("0x2222BBBB", "0x1111AAAA"),
            ("TESTRHBOOT", "TESTLHBOOT"),
            ("\"id\": 1", "\"id\": 0"),
            ("[1, 0]", "[1, 1]"),
            ("[1, 0]", "[1]"),
            ("\"format\": 1", "\"format\": 2"),
            ("0x5000", "0x1000"),
            ("0x5000", "20480"),
        ] {
            let text = BOARD_JSON.replacen(from, to, 1);

            assert_ne!(text, BOARD_JSON);
            assert!(BoardFacts::parse(&text).is_err(), "{to} should be refused");
        }
    }

    #[test]
    fn the_frontend_gets_the_texts_and_the_order() {
        let facts = BoardFacts::parse(BOARD_JSON).unwrap();

        assert_eq!(
            serde_json::to_value(&facts).unwrap(),
            serde_json::json!({
                "board": "test",
                "name": "Test board",
                "flashOrder": [1, 0],
                "halves": [
                    { "id": 0, "name": "left", "volume": "TESTLHBOOT", "firmwareKeys": "Left keys.", "bootloaderKeys": "Left power-on keys." },
                    { "id": 1, "name": "right", "volume": "TESTRHBOOT", "firmwareKeys": "Right keys.", "bootloaderKeys": "Right power-on keys." },
                ],
            })
        );
    }

    #[test]
    fn everything_embedded_is_valid() {
        let mut build_ids = Vec::new();

        for embedded in EMBEDDED {
            let facts = BoardFacts::parse(embedded.facts).unwrap();

            if let Some(firmware) = embedded.firmware {
                let checked = check(firmware, std::slice::from_ref(&facts)).unwrap();
                assert_eq!(checked.board, facts.board);
                build_ids.push(checked.identity.build_id);
            }
        }

        // Set by scripts/build-app of the workspace, which must not go on when the firmware did not get in
        if let Ok(expected) = std::env::var("EXPECTED_FIRMWARE_BUILD_ID") {
            assert!(!build_ids.is_empty(), "the app should carry firmware");
            assert!(
                build_ids.iter().all(|id| *id == expected),
                "{build_ids:?} should all be {expected}"
            );
        }
    }
}
