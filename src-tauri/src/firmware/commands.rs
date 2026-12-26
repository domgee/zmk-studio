use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError, TryLockError};

use serde::Serialize;
use tauri::{command, AppHandle, Emitter, Manager, State, WebviewWindow};

use super::board::{BoardFacts, EMBEDDED};
use super::drive::{HalfDrives, ScannedHalf, Volumes};
use super::flash::{write_half, WriteOutcome};
use super::uf2::{check, CheckedFirmware, Identity, Refusal};
use crate::panels::{ask, blocking, file_name, panel, read_limited};

pub struct FirmwareState {
    boards: Vec<BoardFacts>,
    /// The firmware this app carries, per board
    bundled: HashMap<String, CheckedFirmware>,
    chosen: Mutex<Option<CheckedFirmware>>,
    volumes: Volumes,
    // Held during a copy, so two never run at the same time
    copying: Mutex<()>,
}

#[derive(Debug, Serialize)]
pub struct BoardInfo {
    #[serde(flatten)]
    facts: BoardFacts,
    /// Nothing when the app carries no firmware that passes the check
    firmware: Option<Identity>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum ChosenFile {
    Chosen {
        file_name: String,
        board: String,
        identity: Identity,
    },
    Refused {
        file_name: String,
        code: Refusal,
    },
    /// The file could not be read
    Failed {
        file_name: String,
        text: String,
    },
}

/// What the frontend asks to copy
struct WriteRequest {
    board: String,
    half: u8,
    drive_id: String,
    use_chosen: bool,
    /// The build the user saw, so another file never takes its place unnoticed
    build_id: String,
}

#[derive(Clone, Serialize)]
struct WriteProgress {
    half: u8,
    written: usize,
    total: usize,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Default for FirmwareState {
    fn default() -> Self {
        let mut state = Self::new(Volumes::default());

        for embedded in EMBEDDED {
            match BoardFacts::parse(embedded.facts) {
                Ok(facts) => state.add_board(facts, embedded.firmware),
                Err(e) => println!("Failed to read the embedded board facts: {}", e),
            }
        }

        state
    }
}

impl FirmwareState {
    fn new(volumes: Volumes) -> Self {
        Self {
            boards: Vec::new(),
            bundled: HashMap::new(),
            chosen: Mutex::default(),
            volumes,
            copying: Mutex::default(),
        }
    }

    fn add_board(&mut self, facts: BoardFacts, firmware: Option<&[u8]>) {
        match firmware.map(|bytes| check(bytes, std::slice::from_ref(&facts))) {
            Some(Ok(checked)) => {
                self.bundled.insert(facts.board.clone(), checked);
            }
            Some(Err(refusal)) => println!("The embedded firmware is refused: {:?}", refusal),
            None => {}
        }

        self.boards.push(facts);
    }

    fn info(&self) -> Vec<BoardInfo> {
        self.boards
            .iter()
            .map(|facts| BoardInfo {
                facts: facts.clone(),
                firmware: self
                    .bundled
                    .get(&facts.board)
                    .map(|firmware| firmware.identity.clone()),
            })
            .collect()
    }

    /// Check a file and keep it for the next copy. A file that is refused leaves an earlier one in place
    fn choose(&self, file_name: String, bytes: &[u8]) -> ChosenFile {
        match check(bytes, &self.boards) {
            Ok(firmware) => {
                let (board, identity) = (firmware.board.clone(), firmware.identity.clone());
                *lock(&self.chosen) = Some(firmware);

                ChosenFile::Chosen {
                    file_name,
                    board,
                    identity,
                }
            }
            Err(code) => ChosenFile::Refused { file_name, code },
        }
    }

    fn scan(&self) -> Vec<ScannedHalf> {
        self.volumes.scan(&self.boards)
    }

    /// Copy the firmware of a half to its drive, when that is still the one drive the frontend saw
    fn write(
        &self,
        request: &WriteRequest,
        progress: impl FnMut(usize, usize),
    ) -> Result<WriteOutcome, String> {
        let _copying = match self.copying.try_lock() {
            Ok(guard) => guard,
            // A copy that crashed is over
            Err(TryLockError::Poisoned(e)) => e.into_inner(),
            Err(TryLockError::WouldBlock) => {
                return Err("A firmware copy is already running".to_string())
            }
        };

        let firmware = if request.use_chosen {
            lock(&self.chosen).clone()
        } else {
            self.bundled.get(&request.board).cloned()
        };
        let firmware = firmware
            .filter(|firmware| firmware.board == request.board)
            .ok_or("There is no firmware for this keyboard")?;

        if firmware.identity.build_id != request.build_id {
            return Err("The firmware is another build than the one shown".to_string());
        }

        let blocks = firmware
            .blocks(request.half)
            .ok_or("The firmware has no such half")?;

        let half = self
            .boards
            .iter()
            .filter(|facts| facts.board == request.board)
            .flat_map(|facts| &facts.halves)
            .find(|half| half.id == request.half)
            .ok_or("The keyboard has no such half")?;
        let drive = match self.volumes.scan_half(half) {
            HalfDrives::One(drive) if drive.id == request.drive_id => drive,
            HalfDrives::PermissionDenied => return Ok(WriteOutcome::PermissionDenied),
            _ => return Ok(WriteOutcome::DriveChanged),
        };

        Ok(write_half(&self.volumes, &drive, blocks, progress))
    }
}

/// Get the boards this app knows, with the firmware it carries for each
#[command]
pub fn firmware_info(state: State<'_, FirmwareState>) -> Vec<BoardInfo> {
    state.info()
}

/// Let the user choose a firmware file. Get nothing when the panel is cancelled
#[command]
pub async fn firmware_choose_file(window: WebviewWindow) -> Result<Option<ChosenFile>, String> {
    let dialog = panel(&window).add_filter("Firmware", &["uf2"]);
    let Some(path) = ask(|answer| dialog.pick_file(answer)).await else {
        return Ok(None);
    };

    blocking(move || {
        let file_name = file_name(&path);

        Some(match read_limited(&path) {
            Ok(bytes) => window.state::<FirmwareState>().choose(file_name, &bytes),
            Err(e) => ChosenFile::Failed {
                file_name,
                text: e.to_string(),
            },
        })
    })
    .await
}

/// Forget the chosen file, so the firmware of the app is used again
#[command]
pub fn firmware_clear_chosen(state: State<'_, FirmwareState>) {
    *lock(&state.chosen) = None;
}

/// Look once for the bootloader drives of every half
#[command]
pub async fn firmware_scan_drives(app_handle: AppHandle) -> Result<Vec<ScannedHalf>, String> {
    blocking(move || app_handle.state::<FirmwareState>().scan()).await
}

/// Copy the firmware to one half and report the progress as events. An error means that nothing was copied
#[command]
pub async fn firmware_write(
    board: String,
    half: u8,
    drive_id: String,
    use_chosen: bool,
    build_id: String,
    app_handle: AppHandle,
) -> Result<WriteOutcome, String> {
    let request = WriteRequest {
        board,
        half,
        drive_id,
        use_chosen,
        build_id,
    };

    blocking(move || {
        app_handle
            .state::<FirmwareState>()
            .write(&request, |written, total| {
                if let Err(e) = app_handle.emit(
                    "firmware_write_progress",
                    WriteProgress {
                        half,
                        written,
                        total,
                    },
                ) {
                    println!("Failed to report the progress: {}", e);
                }
            })
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::super::drive::fake::{add_drive, fake_device, volumes};
    use super::super::testing::{board, image, uf2, uf2_blocks, LEFT, RIGHT, START};
    use super::*;
    use std::path::Path;
    use tempfile::{tempdir, TempDir};

    fn valid_file() -> Vec<u8> {
        uf2(&image(0, "studio"), &image(1, "studio"))
    }

    // The bundled firmware of the left half has another last page than valid_file, so the two can be told apart
    fn bundled_left() -> Vec<u8> {
        let mut left = image(0, "studio");
        left.resize(9 * 256, 0xAB);
        left
    }

    fn state(root: &TempDir) -> FirmwareState {
        let mut state = FirmwareState::new(volumes(root.path()));
        state.add_board(board(), Some(&uf2(&bundled_left(), &image(1, "studio"))));
        state
    }

    fn drive_id(state: &FirmwareState, half: usize) -> String {
        match &state.scan()[half].drives {
            HalfDrives::One(drive) => drive.id.clone(),
            other => panic!("One drive should be found, not {other:?}"),
        }
    }

    const BUILD_ID: &str = "11111111.22222222.33333333";

    fn request(half: u8, drive_id: &str) -> WriteRequest {
        WriteRequest {
            board: "test".to_string(),
            half,
            drive_id: drive_id.to_string(),
            use_chosen: false,
            build_id: BUILD_ID.to_string(),
        }
    }

    fn write(state: &FirmwareState, request: WriteRequest) -> Result<WriteOutcome, String> {
        state.write(&request, |_, _| {})
    }

    const COMPLETE: WriteOutcome = WriteOutcome::Complete { synced: true };

    fn written_file(drive: &Path) -> Option<Vec<u8>> {
        std::fs::read(drive.join("FW.UF2")).ok()
    }

    #[test]
    fn writes_only_the_blocks_of_the_half() {
        let root = tempdir().unwrap();
        let left = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let right = add_drive(root.path(), "TESTRHBOOT", RIGHT, 2);
        let state = state(&root);
        let mut seen = Vec::new();

        let outcome = state.write(&request(1, &drive_id(&state, 1)), |written, total| {
            seen.push((written, total))
        });

        assert_eq!(outcome, Ok(COMPLETE));
        assert_eq!(
            written_file(&right),
            Some(uf2_blocks(RIGHT, START, &image(1, "studio")))
        );
        assert_eq!(written_file(&left), None);
        assert_eq!(seen, [(4096, 4096)]);
    }

    #[test]
    fn writes_the_chosen_file_only_when_asked() {
        let root = tempdir().unwrap();
        let left = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let state = state(&root);
        let id = drive_id(&state, 0);
        state.choose("file.uf2".to_string(), &valid_file());

        assert_eq!(write(&state, request(0, &id)), Ok(COMPLETE));
        assert_eq!(
            written_file(&left),
            Some(uf2_blocks(LEFT, START, &bundled_left()))
        );

        assert_eq!(
            write(
                &state,
                WriteRequest {
                    use_chosen: true,
                    ..request(0, &id)
                }
            ),
            Ok(COMPLETE)
        );
        assert_eq!(
            written_file(&left),
            Some(uf2_blocks(LEFT, START, &image(0, "studio")))
        );
    }

    #[test]
    fn write_refuses_another_drive() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let state = state(&root);
        let id = drive_id(&state, 0);

        // Put another keyboard's drive in its place, then add a second one
        std::fs::write(drive.join(".mounted"), "2").unwrap();
        assert_eq!(
            write(&state, request(0, &id)),
            Ok(WriteOutcome::DriveChanged)
        );

        let id = drive_id(&state, 0);
        let second = add_drive(root.path(), "TESTLHBOOT 1", LEFT, 3);
        assert_eq!(
            write(&state, request(0, &id)),
            Ok(WriteOutcome::DriveChanged)
        );

        assert_eq!((written_file(&drive), written_file(&second)), (None, None));
    }

    #[test]
    fn write_refuses_the_drive_of_the_other_half() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let state = state(&root);

        let outcome = write(&state, request(1, &drive_id(&state, 0)));

        assert_eq!(outcome, Ok(WriteOutcome::DriveChanged));
        assert_eq!(written_file(&drive), None);
    }

    #[test]
    fn write_never_touches_the_drive_of_the_other_half() {
        let root = tempdir().unwrap();
        add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let right = add_drive(root.path(), "TESTRHBOOT", RIGHT, 2);
        let mut state = state(&root);
        let id = drive_id(&state, 1);
        // Fail where a drive that does not answer would hang
        state.volumes.device_of = |path| {
            assert!(!path.ends_with("TESTLHBOOT"));
            fake_device(path)
        };

        assert_eq!(write(&state, request(1, &id)), Ok(COMPLETE));
        assert!(written_file(&right).is_some());
    }

    #[test]
    fn write_refuses_missing_drive() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let state = state(&root);
        let id = drive_id(&state, 0);
        // Leave the folder behind, as a drive that was pulled out can
        std::fs::remove_file(drive.join(".mounted")).unwrap();

        assert_eq!(
            write(&state, request(0, &id)),
            Ok(WriteOutcome::DriveChanged)
        );
        assert_eq!(written_file(&drive), None);
    }

    #[test]
    fn write_needs_firmware_for_the_board() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let state = state(&root);
        let id = drive_id(&state, 0);

        let other_board = WriteRequest {
            board: "other".to_string(),
            ..request(0, &id)
        };
        // No file is chosen yet
        let chosen = WriteRequest {
            use_chosen: true,
            ..request(0, &id)
        };

        for request in [other_board, chosen, request(2, &id)] {
            assert!(write(&state, request).is_err());
        }

        assert_eq!(written_file(&drive), None);
    }

    #[test]
    fn write_refuses_another_build_than_the_one_shown() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let state = state(&root);
        let id = drive_id(&state, 0);
        state.choose("file.uf2".to_string(), &valid_file());

        for use_chosen in [false, true] {
            let request = WriteRequest {
                use_chosen,
                build_id: "44444444.22222222.33333333".to_string(),
                ..request(0, &id)
            };

            assert!(write(&state, request).is_err());
        }

        assert_eq!(written_file(&drive), None);
    }

    #[test]
    fn write_refuses_a_drive_that_cannot_be_read() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let state = state(&root);
        let id = drive_id(&state, 0);
        std::fs::remove_file(drive.join("CURRENT.UF2")).unwrap();
        std::fs::create_dir(drive.join("CURRENT.UF2")).unwrap();

        assert_eq!(
            write(&state, request(0, &id)),
            Ok(WriteOutcome::DriveChanged)
        );
        assert_eq!(written_file(&drive), None);
    }

    #[test]
    fn write_refuses_a_second_copy_at_the_same_time() {
        let root = tempdir().unwrap();
        add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let state = state(&root);
        let id = drive_id(&state, 0);

        let outcome = state.write(&request(0, &id), |_, _| {
            assert!(write(&state, request(0, &id)).is_err());
        });

        assert_eq!(outcome, Ok(COMPLETE));
        assert_eq!(write(&state, request(0, &id)), Ok(COMPLETE));
    }

    #[test]
    fn a_refused_file_leaves_the_chosen_one() {
        let root = tempdir().unwrap();
        let state = state(&root);

        let chosen = state.choose("good.uf2".to_string(), &valid_file());
        let refused = state.choose(
            "bad.uf2".to_string(),
            &uf2(&image(0, "stock"), &image(1, "stock")),
        );

        assert_eq!(
            serde_json::to_value(chosen).unwrap(),
            serde_json::json!({
                "status": "chosen",
                "fileName": "good.uf2",
                "board": "test",
                "identity": {
                    "buildId": "11111111.22222222.33333333",
                    "builtAt": 1_700_000_000,
                    "variant": "studio",
                    "board": "test",
                },
            })
        );
        assert_eq!(
            serde_json::to_value(refused).unwrap(),
            serde_json::json!({ "status": "refused", "fileName": "bad.uf2", "code": "not_studio" })
        );
        assert!(lock(&state.chosen).is_some());
    }

    #[test]
    fn info_lists_a_board_without_usable_firmware() {
        let root = tempdir().unwrap();

        for firmware in [None, Some(&b"damaged"[..])] {
            let mut state = FirmwareState::new(volumes(root.path()));
            state.add_board(board(), firmware);
            let info = serde_json::to_value(state.info()).unwrap();

            assert_eq!(info[0]["board"], "test");
            assert_eq!(info[0]["firmware"], serde_json::Value::Null);
        }

        let info = serde_json::to_value(state(&root).info()).unwrap();
        assert_eq!(info[0]["firmware"]["buildId"], "11111111.22222222.33333333");
    }
}
