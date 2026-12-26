use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;

use serde::Serialize;

use super::drive::{Drive, Volumes};
use super::is_blocked;

// Keep the name short, since macOS can fail to copy a long one to the bootloader drive
const FILE_NAME: &str = "FW.UF2";
const CHUNK_SIZE: usize = 32 * 1024;

/// How a copy to a half ended. Only `Complete` means that the drive took every byte
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum WriteOutcome {
    Complete {
        /// False when the drive left before it confirmed the last bytes, which is normal when the half restarts at once
        synced: bool,
    },
    /// Only the end failed or was never confirmed. The half may have it, since the drive leaves as soon as the last block is in
    LastWriteFailed,
    /// The half has a part of the firmware and needs a new copy
    Interrupted {
        written: usize,
        total: usize,
        text: String,
    },
    CreateFailed {
        text: String,
    },
    /// macOS refused the access. Nothing was copied
    PermissionDenied,
    /// The drive that was found before is gone or is another one. Nothing was copied
    DriveChanged,
}

/// Where the blocks go, so tests can fail at any step
trait Target: Write {
    /// Tell whether each write goes to the drive at once, so its result comes from the drive
    fn is_uncached(&self) -> bool;
    fn sync(&mut self) -> io::Result<()>;
}

struct DriveFile {
    file: File,
    uncached: bool,
}

impl Write for DriveFile {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.file.write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }
}

impl Target for DriveFile {
    fn is_uncached(&self) -> bool {
        self.uncached
    }

    fn sync(&mut self) -> io::Result<()> {
        self.file.sync_all()
    }
}

/// Copy the blocks of one half to its bootloader drive
pub fn write_half(
    volumes: &Volumes,
    drive: &Drive,
    blocks: &[u8],
    progress: impl FnMut(usize, usize),
) -> WriteOutcome {
    match create(volumes, drive) {
        Ok(file) => write_to(file, blocks, progress),
        Err(outcome) => outcome,
    }
}

/// Create the file and check that it lies on the drive that was found, since another one can take its place in between
fn create(volumes: &Volumes, drive: &Drive) -> Result<DriveFile, WriteOutcome> {
    let path = drive.path.join(FILE_NAME);
    let (file, is_new) = open_without_link(&path).map_err(|e| outcome_of_open(&e))?;

    if !volumes.is_on_drive(&file, drive) {
        // Take back only what this call made
        if is_new {
            let _ = fs::remove_file(&path);
        }

        return Err(WriteOutcome::DriveChanged);
    }

    // Empty a file that an earlier copy left, but only after the check
    if !is_new {
        file.set_len(0).map_err(|e| outcome_of_open(&e))?;
    }

    let uncached = skip_cache(&file);

    Ok(DriveFile { file, uncached })
}

/// Open the file without following a link. Tell whether it is new
fn open_without_link(path: &Path) -> io::Result<(File, bool)> {
    let mut options = OpenOptions::new();
    options.write(true);

    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }

    match options.clone().create_new(true).open(path) {
        Ok(file) => Ok((file, true)),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok((options.open(path)?, false)),
        Err(e) => Err(e),
    }
}

fn outcome_of_open(error: &io::Error) -> WriteOutcome {
    if is_blocked(error) {
        WriteOutcome::PermissionDenied
    } else if error.raw_os_error() == Some(libc::ELOOP) {
        // A bootloader drive has no links
        WriteOutcome::DriveChanged
    } else {
        WriteOutcome::CreateFailed {
            text: error.to_string(),
        }
    }
}

/// Send every write to the drive at once, so the progress is real and an error shows at the piece it belongs to. Get false when that is refused
#[cfg(target_os = "macos")]
fn skip_cache(file: &File) -> bool {
    use std::os::fd::AsRawFd;

    // SAFETY: The descriptor belongs to the open file, and the call takes no pointer
    unsafe { libc::fcntl(file.as_raw_fd(), libc::F_NOCACHE, 1) != -1 }
}

#[cfg(not(target_os = "macos"))]
fn skip_cache(_: &File) -> bool {
    false
}

fn write_to(
    target: impl Target,
    blocks: &[u8],
    progress: impl FnMut(usize, usize),
) -> WriteOutcome {
    let mut written = 0;

    // Report a crash as a copy that stopped, since the half may have a part of the firmware by then
    let result = catch_unwind(AssertUnwindSafe(|| {
        write_pieces(target, blocks, &mut written, progress)
    }));

    result.unwrap_or_else(|_| WriteOutcome::Interrupted {
        written,
        total: blocks.len(),
        text: "The copy crashed".to_string(),
    })
}

fn write_pieces(
    mut target: impl Target,
    blocks: &[u8],
    written: &mut usize,
    mut progress: impl FnMut(usize, usize),
) -> WriteOutcome {
    let total = blocks.len();

    for piece in blocks.chunks(CHUNK_SIZE) {
        let end = *written + piece.len();

        if let Err(e) = write_piece(&mut target, piece, written) {
            return if is_blocked(&e) && *written == 0 {
                WriteOutcome::PermissionDenied
            } else if end == total {
                WriteOutcome::LastWriteFailed
            } else {
                WriteOutcome::Interrupted {
                    written: *written,
                    total,
                    text: e.to_string(),
                }
            };
        }

        progress(*written, total);
    }

    let synced = target.sync().is_ok();

    // The writes only reached the cache then, so nothing says that the drive has them
    if !synced && !target.is_uncached() {
        return WriteOutcome::LastWriteFailed;
    }

    WriteOutcome::Complete { synced }
}

/// Write a piece and count every byte the drive takes, also when it fails halfway
fn write_piece(target: &mut impl Target, piece: &[u8], written: &mut usize) -> io::Result<()> {
    let mut rest = piece;

    while !rest.is_empty() {
        match target.write(rest) {
            Ok(0) => return Err(ErrorKind::WriteZero.into()),
            Ok(count) => {
                *written += count;
                rest = &rest[count..];
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::drive::fake::{add_drive, drive_at, volumes};
    use super::*;
    use tempfile::{tempdir, TempDir};

    const TOTAL: usize = 2 * CHUNK_SIZE + 512;

    // Take this many bytes in all, then fail with this error, also at the sync
    struct FailingTarget {
        room: usize,
        uncached: bool,
        error: fn() -> io::Error,
    }

    impl Write for FailingTarget {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if self.room == 0 {
                return Err((self.error)());
            }

            let count = bytes.len().min(self.room);
            self.room -= count;
            Ok(count)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl Target for FailingTarget {
        fn is_uncached(&self) -> bool {
            self.uncached
        }

        fn sync(&mut self) -> io::Result<()> {
            Err((self.error)())
        }
    }

    // Copy three pieces to a target that takes this many bytes. Get the outcome and the progress
    fn write_with_room(room: usize, error: fn() -> io::Error) -> (WriteOutcome, Vec<usize>) {
        let mut seen = Vec::new();
        let target = FailingTarget {
            room,
            uncached: true,
            error,
        };
        let outcome = write_to(target, &[0; TOTAL], |written, total| {
            assert_eq!(total, TOTAL);
            seen.push(written);
        });

        (outcome, seen)
    }

    fn device_gone() -> io::Error {
        io::Error::other("the drive is gone")
    }

    fn interrupted_at(written: usize, text: &str) -> WriteOutcome {
        WriteOutcome::Interrupted {
            written,
            total: TOTAL,
            text: text.to_string(),
        }
    }

    fn test_drive(root: &TempDir) -> (Volumes, Drive) {
        let path = add_drive(root.path(), "TESTLHBOOT", 1, 1);

        (volumes(root.path()), drive_at(&path))
    }

    fn write(volumes: &Volumes, drive: &Drive) -> WriteOutcome {
        write_half(volumes, drive, &[7; 512], |_, _| {})
    }

    fn never_written(_: usize, _: usize) {
        panic!("nothing should be written")
    }

    #[test]
    fn complete() {
        let root = tempdir().unwrap();
        let (volumes, drive) = test_drive(&root);
        let files = fs::read_dir(&drive.path).unwrap().count();
        let blocks: Vec<u8> = (0..TOTAL).map(|index| (index / 512) as u8).collect();
        let mut seen = Vec::new();

        let outcome = write_half(&volumes, &drive, &blocks, |written, _| seen.push(written));

        assert_eq!(outcome, WriteOutcome::Complete { synced: true });
        assert_eq!(seen, [CHUNK_SIZE, 2 * CHUNK_SIZE, TOTAL]);
        assert_eq!(fs::read(drive.path.join(FILE_NAME)).unwrap(), blocks);
        assert_eq!(fs::read_dir(&drive.path).unwrap().count(), files + 1);
    }

    #[test]
    fn replaces_the_file_of_an_earlier_copy() {
        let root = tempdir().unwrap();
        let (volumes, drive) = test_drive(&root);
        fs::write(drive.path.join(FILE_NAME), [1; 2048]).unwrap();

        let outcome = write(&volumes, &drive);

        assert_eq!(outcome, WriteOutcome::Complete { synced: true });
        assert_eq!(fs::read(drive.path.join(FILE_NAME)).unwrap(), [7; 512]);
    }

    #[test]
    fn refuses_a_file_on_another_device() {
        let root = tempdir().unwrap();
        let (volumes, drive) = test_drive(&root);
        let swapped = Volumes {
            device_of_file: |_| Ok(99),
            ..volumes
        };
        let path = drive.path.join(FILE_NAME);

        assert_eq!(write(&swapped, &drive), WriteOutcome::DriveChanged);
        assert!(!path.exists());

        fs::write(&path, "not ours").unwrap();
        assert_eq!(write(&swapped, &drive), WriteOutcome::DriveChanged);
        assert_eq!(fs::read_to_string(&path).unwrap(), "not ours");
    }

    #[test]
    fn refuses_a_file_whose_device_is_not_known() {
        let root = tempdir().unwrap();
        let (volumes, drive) = test_drive(&root);
        let gone = Volumes {
            device_of_file: |_| Err(device_gone()),
            ..volumes
        };

        assert_eq!(write(&gone, &drive), WriteOutcome::DriveChanged);
    }

    #[test]
    #[cfg(unix)]
    fn does_not_follow_a_link() {
        let root = tempdir().unwrap();
        let (volumes, drive) = test_drive(&root);
        let other = root.path().join("other");
        std::os::unix::fs::symlink(&other, drive.path.join(FILE_NAME)).unwrap();

        // The target is missing at first and exists the second time
        assert_eq!(write(&volumes, &drive), WriteOutcome::DriveChanged);
        assert!(!other.exists());

        fs::write(&other, "not ours").unwrap();
        assert_eq!(write(&volumes, &drive), WriteOutcome::DriveChanged);
        assert_eq!(fs::read_to_string(&other).unwrap(), "not ours");
    }

    #[test]
    fn complete_when_sync_fails() {
        assert_eq!(
            write_with_room(TOTAL, device_gone),
            (
                WriteOutcome::Complete { synced: false },
                vec![CHUNK_SIZE, 2 * CHUNK_SIZE, TOTAL]
            )
        );
    }

    #[test]
    fn not_complete_when_sync_fails_after_cached_writes() {
        let target = FailingTarget {
            room: TOTAL,
            uncached: false,
            error: device_gone,
        };

        assert_eq!(
            write_to(target, &[0; TOTAL], |_, _| {}),
            WriteOutcome::LastWriteFailed
        );
    }

    #[test]
    fn last_write_failed() {
        for room in [2 * CHUNK_SIZE, TOTAL - 1] {
            assert_eq!(
                write_with_room(room, device_gone),
                (
                    WriteOutcome::LastWriteFailed,
                    vec![CHUNK_SIZE, 2 * CHUNK_SIZE]
                )
            );
        }
    }

    #[test]
    fn interrupted_early() {
        for room in [0, 512, CHUNK_SIZE, CHUNK_SIZE + 512] {
            let (outcome, _) = write_with_room(room, device_gone);

            assert_eq!(outcome, interrupted_at(room, "the drive is gone"));
        }
    }

    #[test]
    fn a_crash_is_an_interrupted_copy() {
        let target = FailingTarget {
            room: TOTAL,
            uncached: true,
            error: device_gone,
        };

        let outcome = write_to(target, &[0; TOTAL], |_, _| panic!("crash on purpose"));

        assert_eq!(outcome, interrupted_at(CHUNK_SIZE, "The copy crashed"));
    }

    #[test]
    fn create_failed() {
        let root = tempdir().unwrap();
        let (volumes, _) = test_drive(&root);
        let gone = drive_at(Path::new("/not/there"));

        let outcome = write_half(&volumes, &gone, &[0; 512], never_written);

        assert!(matches!(outcome, WriteOutcome::CreateFailed { text } if !text.is_empty()));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn permission_denied() {
        let blocked = || io::Error::from_raw_os_error(libc::EPERM);

        assert_eq!(outcome_of_open(&blocked()), WriteOutcome::PermissionDenied);
        assert_eq!(
            write_with_room(0, blocked),
            (WriteOutcome::PermissionDenied, vec![])
        );
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn access_lost_during_the_copy_is_not_permission_denied() {
        let blocked = || io::Error::from_raw_os_error(libc::EPERM);
        let text = blocked().to_string();

        for room in [512, CHUNK_SIZE] {
            assert_eq!(
                write_with_room(room, blocked).0,
                interrupted_at(room, &text)
            );
        }

        assert_eq!(
            write_with_room(2 * CHUNK_SIZE, blocked).0,
            WriteOutcome::LastWriteFailed
        );
    }

    #[test]
    fn the_frontend_gets_a_status() {
        assert_eq!(
            serde_json::to_value(WriteOutcome::Complete { synced: false }).unwrap(),
            serde_json::json!({ "status": "complete", "synced": false })
        );
        assert_eq!(
            serde_json::to_value(interrupted_at(512, "text")).unwrap(),
            serde_json::json!({ "status": "interrupted", "written": 512, "total": TOTAL, "text": "text" })
        );
    }
}
