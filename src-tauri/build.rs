use std::path::{Path, PathBuf};
use std::{env, fs};

// One folder per board, each with a board.json and, in a full build, a firmware.uf2
const FIRMWARE_FOLDER: &str = "firmware";

fn main() {
    embed_firmware();
    tauri_build::build()
}

/// Generate the list of embedded boards. It is empty without the folder, so the app also builds on its own
fn embed_firmware() {
    println!("cargo:rerun-if-changed={FIRMWARE_FOLDER}");

    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap()).join(FIRMWARE_FOLDER);
    let mut folders: Vec<PathBuf> = match fs::read_dir(&root) {
        Ok(entries) => entries.map(|entry| entry.unwrap().path()).collect(),
        Err(_) => Vec::new(),
    };
    folders.retain(|folder| folder.join("board.json").is_file());
    folders.sort();

    let boards: String = folders.iter().map(|folder| board_entry(folder)).collect();
    let list = format!("pub const EMBEDDED: &[EmbeddedBoard] = &[{boards}];\n");
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("embedded.rs");

    fs::write(output, list).unwrap();
}

fn board_entry(folder: &Path) -> String {
    let facts = folder.join("board.json");
    let firmware = folder.join("firmware.uf2");
    let firmware = if firmware.is_file() {
        format!("Some(include_bytes!({firmware:?}))")
    } else {
        "None".to_string()
    };

    format!("EmbeddedBoard {{ facts: include_str!({facts:?}), firmware: {firmware} }},")
}
