use std::fs::File;
use std::io::{self, Write};
use std::path::Path;

use serde::Serialize;

use super::is_blocked;

// Keep the name short, since macOS can fail to copy a long one to the bootloader drive
const FILE_NAME: &str = "FW.UF2";
const CHUNK_SIZE: usize = 32 * 1024;

/// How a copy to a half ended. Only `Complete` means that the drive took every byte
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum WriteOutcome {
    Complete,
    /// Only the last piece failed. The half may have it, since the drive leaves as soon as the last block is in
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
    PermissionDenied,
    /// The drive that was found before is gone or is another one. Nothing was copied
    DriveChanged,
}

/// Where the blocks go, so tests can fail at any step
trait Target: Write {
    fn sync(&mut self) -> io::Result<()>;
}

impl Target for File {
    fn sync(&mut self) -> io::Result<()> {
        self.sync_all()
    }
}

/// Copy the blocks of one half to its bootloader drive
pub fn write_half(drive: &Path, blocks: &[u8], progress: impl FnMut(usize, usize)) -> WriteOutcome {
    write_to(create(drive), blocks, progress)
}

fn create(drive: &Path) -> io::Result<File> {
    let file = File::create(drive.join(FILE_NAME))?;
    skip_cache(&file);

    Ok(file)
}

/// Send every write to the drive at once, so the progress is real and an error shows at the piece it belongs to
#[cfg(target_os = "macos")]
fn skip_cache(file: &File) {
    use std::os::fd::AsRawFd;

    // The copy also works through the cache, so a refusal does not matter
    // SAFETY: The descriptor belongs to the open file, and the call takes no pointer
    unsafe { libc::fcntl(file.as_raw_fd(), libc::F_NOCACHE, 1) };
}

#[cfg(not(target_os = "macos"))]
fn skip_cache(_: &File) {}

fn write_to(
    target: io::Result<impl Target>,
    blocks: &[u8],
    mut progress: impl FnMut(usize, usize),
) -> WriteOutcome {
    let mut target = match target {
        Ok(target) => target,
        Err(e) if is_blocked(&e) => return WriteOutcome::PermissionDenied,
        Err(e) => {
            return WriteOutcome::CreateFailed {
                text: e.to_string(),
            }
        }
    };

    let total = blocks.len();
    let mut written = 0;

    for chunk in blocks.chunks(CHUNK_SIZE) {
        if let Err(e) = target.write_all(chunk) {
            return if is_blocked(&e) {
                WriteOutcome::PermissionDenied
            } else if written + chunk.len() == total {
                WriteOutcome::LastWriteFailed
            } else {
                WriteOutcome::Interrupted {
                    written,
                    total,
                    text: e.to_string(),
                }
            };
        }

        written += chunk.len();
        progress(written, total);
    }

    // Ignore the result, since the half restarts and takes the drive away as soon as it has the last block
    let _ = target.sync();

    WriteOutcome::Complete
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const TOTAL: usize = 2 * CHUNK_SIZE + 512;

    // Take this many pieces, then fail with this error
    struct FailingTarget {
        pieces: usize,
        error: fn() -> io::Error,
    }

    impl Write for FailingTarget {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if self.pieces == 0 {
                return Err((self.error)());
            }

            self.pieces -= 1;
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl Target for FailingTarget {
        fn sync(&mut self) -> io::Result<()> {
            Err((self.error)())
        }
    }

    // Copy three pieces to a target that takes some of them. Get the outcome and the progress
    fn write_pieces(pieces: usize, error: fn() -> io::Error) -> (WriteOutcome, Vec<usize>) {
        let mut seen = Vec::new();
        let outcome = write_to(
            Ok(FailingTarget { pieces, error }),
            &[0; TOTAL],
            |written, total| {
                assert_eq!(total, TOTAL);
                seen.push(written);
            },
        );

        (outcome, seen)
    }

    fn device_gone() -> io::Error {
        io::Error::other("the drive is gone")
    }

    #[test]
    fn complete() {
        let drive = tempdir().unwrap();
        let blocks: Vec<u8> = (0..TOTAL).map(|index| (index / 512) as u8).collect();
        let mut seen = Vec::new();

        let outcome = write_half(drive.path(), &blocks, |written, _| seen.push(written));

        assert_eq!(outcome, WriteOutcome::Complete);
        assert_eq!(seen, [CHUNK_SIZE, 2 * CHUNK_SIZE, TOTAL]);
        assert_eq!(std::fs::read(drive.path().join("FW.UF2")).unwrap(), blocks);
        assert_eq!(std::fs::read_dir(drive.path()).unwrap().count(), 1);
    }

    #[test]
    fn complete_when_sync_fails() {
        assert_eq!(
            write_pieces(3, device_gone),
            (
                WriteOutcome::Complete,
                vec![CHUNK_SIZE, 2 * CHUNK_SIZE, TOTAL]
            )
        );
    }

    #[test]
    fn last_write_failed() {
        assert_eq!(
            write_pieces(2, device_gone),
            (
                WriteOutcome::LastWriteFailed,
                vec![CHUNK_SIZE, 2 * CHUNK_SIZE]
            )
        );
    }

    #[test]
    fn interrupted_early() {
        for pieces in [0, 1] {
            let (outcome, _) = write_pieces(pieces, device_gone);
            let text = "the drive is gone".to_string();

            assert_eq!(
                outcome,
                WriteOutcome::Interrupted {
                    written: pieces * CHUNK_SIZE,
                    total: TOTAL,
                    text
                }
            );
        }
    }

    #[test]
    fn create_failed() {
        let drive = tempdir().unwrap();

        let outcome = write_half(&drive.path().join("gone"), &[0; 512], |_, _| {
            panic!("nothing should be written")
        });

        assert!(matches!(outcome, WriteOutcome::CreateFailed { text } if !text.is_empty()));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn permission_denied() {
        let blocked = || io::Error::from_raw_os_error(libc::EPERM);
        let at_create = write_to(Err::<File, _>(blocked()), &[0; 512], |_, _| {});

        assert_eq!(at_create, WriteOutcome::PermissionDenied);

        for pieces in [0, 1, 2] {
            assert_eq!(
                write_pieces(pieces, blocked).0,
                WriteOutcome::PermissionDenied
            );
        }
    }

    #[test]
    fn the_frontend_gets_a_status() {
        let interrupted = WriteOutcome::Interrupted {
            written: 512,
            total: 1024,
            text: "text".to_string(),
        };

        assert_eq!(
            serde_json::to_value(WriteOutcome::Complete).unwrap(),
            serde_json::json!({ "status": "complete" })
        );
        assert_eq!(
            serde_json::to_value(interrupted).unwrap(),
            serde_json::json!({ "status": "interrupted", "written": 512, "total": 1024, "text": "text" })
        );
    }
}
