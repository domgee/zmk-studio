use std::fs::{self, File};
use std::io::{self, ErrorKind, Read};
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::board::{BoardFacts, HalfFacts};
use super::is_blocked;
use super::uf2::{block_family, BLOCK_SIZE};

const INFO_FILE: &str = "INFO_UF2.TXT";
// The bootloader shows the firmware on the half as this file, in blocks with the family of the half
const CURRENT_FILE: &str = "CURRENT.UF2";

/// The folder where drives appear, and how to get the device a file lies on
pub struct Volumes {
    pub root: PathBuf,
    pub device_of: fn(&Path) -> io::Result<u64>,
}

impl Default for Volumes {
    fn default() -> Self {
        Self {
            root: PathBuf::from("/Volumes"),
            device_of,
        }
    }
}

// Do not follow links, so a link to a drive is not taken for the drive
#[cfg(unix)]
fn device_of(path: &Path) -> io::Result<u64> {
    use std::os::unix::fs::MetadataExt;

    Ok(fs::symlink_metadata(path)?.dev())
}

#[cfg(not(unix))]
fn device_of(_: &Path) -> io::Result<u64> {
    Err(ErrorKind::Unsupported.into())
}

/// A bootloader drive that belongs to a half
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Drive {
    /// Names the mount path and the device, so another drive under the same name has another id
    pub id: String,
    pub path: PathBuf,
}

/// The drives that were found for one half
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HalfDrives {
    None,
    One(Drive),
    /// More than one drive may belong to the half, so none is written
    Two,
    /// A drive has the name of the half, but not its family
    Foreign,
    PermissionDenied,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedHalf {
    pub board: String,
    pub half: u8,
    #[serde(skip)]
    pub drives: HalfDrives,
    status: &'static str,
    drive_id: Option<String>,
}

impl ScannedHalf {
    fn new(board: &BoardFacts, half: &HalfFacts, drives: HalfDrives) -> Self {
        let status = match &drives {
            HalfDrives::None => "none",
            HalfDrives::One(_) => "one",
            HalfDrives::Two => "two",
            HalfDrives::Foreign => "foreign",
            HalfDrives::PermissionDenied => "permission_denied",
        };
        let drive_id = match &drives {
            HalfDrives::One(drive) => Some(drive.id.clone()),
            _ => None,
        };

        Self {
            board: board.board.clone(),
            half: half.id,
            drives,
            status,
            drive_id,
        }
    }
}

enum Candidate {
    Own(Drive),
    Foreign,
    Blocked,
    /// It has the right name but cannot be read, for example while it comes or goes
    Unreadable,
}

impl Volumes {
    /// Look once for the drives of every half of every board
    pub fn scan(&self, boards: &[BoardFacts]) -> Vec<ScannedHalf> {
        let names = self.folder_names();

        boards
            .iter()
            .flat_map(|board| board.halves.iter().map(move |half| (board, half)))
            .map(|(board, half)| {
                let drives = match &names {
                    Ok(names) => self.drives_of(half, names),
                    Err(e) if is_blocked(e) => HalfDrives::PermissionDenied,
                    Err(_) => HalfDrives::None,
                };

                ScannedHalf::new(board, half, drives)
            })
            .collect()
    }

    fn folder_names(&self) -> io::Result<Vec<String>> {
        let entries = fs::read_dir(&self.root)?;

        Ok(entries
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect())
    }

    fn drives_of(&self, half: &HalfFacts, names: &[String]) -> HalfDrives {
        let mut own = Vec::new();
        let (mut foreign, mut blocked, mut unreadable) = (false, false, false);

        for name in names
            .iter()
            .filter(|name| is_volume_name(name, &half.volume))
        {
            match self.inspect(name, half.family_id) {
                Some(Candidate::Own(drive)) => own.push(drive),
                Some(Candidate::Foreign) => foreign = true,
                Some(Candidate::Blocked) => blocked = true,
                Some(Candidate::Unreadable) => unreadable = true,
                None => {}
            }
        }

        // Count a drive that cannot be read as a second one, since it may be the right one
        match own.pop() {
            Some(drive) if own.is_empty() && !blocked && !unreadable => HalfDrives::One(drive),
            Some(_) => HalfDrives::Two,
            None if blocked => HalfDrives::PermissionDenied,
            None if foreign => HalfDrives::Foreign,
            None => HalfDrives::None,
        }
    }

    /// Look at a folder with the name of a drive. Get nothing when it is not a bootloader drive
    fn inspect(&self, name: &str, family: u32) -> Option<Candidate> {
        let path = self.root.join(name);
        let device = match (self.device_of)(&path) {
            Ok(device) => device,
            Err(e) => return candidate_of_error(&e),
        };

        // A folder that a drive left behind lies on the same device as its parent
        if (self.device_of)(&self.root).ok()? == device {
            return None;
        }

        if let Err(e) = fs::metadata(path.join(INFO_FILE)) {
            return candidate_of_error(&e);
        }

        match read_first_block(&path.join(CURRENT_FILE)) {
            Ok(block) if block_family(&block) == Some(family) => Some(Candidate::Own(Drive {
                id: format!("{device:x}:{}", path.display()),
                path,
            })),
            Ok(_) => Some(Candidate::Foreign),
            // Without this file the family is not known
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::UnexpectedEof) => {
                Some(Candidate::Foreign)
            }
            Err(e) => candidate_of_error(&e),
        }
    }

    /// Tell whether a path lies on the drive of a bootloader, also when its last folders do not exist yet
    pub fn is_bootloader_drive(&self, path: &Path) -> bool {
        let Some(mut volume) = path
            .ancestors()
            .find_map(|folder| folder.canonicalize().ok())
        else {
            return false;
        };

        // Go up as long as the parent lies on the same device
        while let Some(parent) = volume.parent() {
            match ((self.device_of)(&volume), (self.device_of)(parent)) {
                (Ok(device), Ok(parent_device)) if device == parent_device => {
                    volume = parent.to_path_buf()
                }
                _ => break,
            }
        }

        volume.join(INFO_FILE).exists()
    }
}

/// macOS adds a space and a number when the name is taken
fn is_volume_name(name: &str, volume: &str) -> bool {
    match name.strip_prefix(volume) {
        Some("") => true,
        Some(rest) => rest.strip_prefix(' ').is_some_and(|digits| {
            !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit())
        }),
        None => false,
    }
}

fn candidate_of_error(error: &io::Error) -> Option<Candidate> {
    if is_blocked(error) {
        Some(Candidate::Blocked)
    } else if error.kind() == ErrorKind::NotFound {
        None
    } else {
        Some(Candidate::Unreadable)
    }
}

fn read_first_block(path: &Path) -> io::Result<[u8; BLOCK_SIZE]> {
    let mut block = [0; BLOCK_SIZE];
    File::open(path)?.read_exact(&mut block)?;

    Ok(block)
}

/// Drives in a temporary folder. A folder with a file named `.mounted` counts as a mounted drive
#[cfg(test)]
pub mod fake {
    use super::super::testing::{uf2_blocks, START};
    use super::*;

    fn fake_device(path: &Path) -> io::Result<u64> {
        fs::symlink_metadata(path)?;

        let drive = path
            .ancestors()
            .find(|folder| folder.join(".mounted").exists());
        // Give every drive its own device
        Ok(drive.map_or(1, |drive| {
            2 + fs::read_to_string(drive.join(".mounted"))
                .unwrap()
                .parse::<u64>()
                .unwrap()
        }))
    }

    pub fn volumes(root: &Path) -> Volumes {
        // Resolve links as is_bootloader_drive does, since the temporary folder lies behind one on macOS
        Volumes {
            root: root.canonicalize().unwrap(),
            device_of: fake_device,
        }
    }

    pub fn add_drive(root: &Path, name: &str, family: u32, device: u64) -> PathBuf {
        let drive = root.canonicalize().unwrap().join(name);
        fs::create_dir(&drive).unwrap();
        fs::write(drive.join(".mounted"), device.to_string()).unwrap();
        fs::write(drive.join(INFO_FILE), "any text").unwrap();
        fs::write(
            drive.join(CURRENT_FILE),
            uf2_blocks(family, START, &[0; 512]),
        )
        .unwrap();

        drive
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::{board, LEFT, RIGHT};
    use super::fake::{add_drive, volumes};
    use super::*;
    use tempfile::{tempdir, TempDir};

    // Get what a scan finds for the left and the right half
    fn scan(root: &TempDir) -> [HalfDrives; 2] {
        let found = volumes(root.path()).scan(&[board()]);
        assert_eq!(
            found.iter().map(|half| half.half).collect::<Vec<_>>(),
            [0, 1]
        );

        [found[0].drives.clone(), found[1].drives.clone()]
    }

    fn path_of(drives: &HalfDrives) -> &Path {
        match drives {
            HalfDrives::One(drive) => &drive.path,
            other => panic!("One drive should be found, not {other:?}"),
        }
    }

    #[test]
    fn finds_none() {
        let root = tempdir().unwrap();
        add_drive(root.path(), "OTHERBOOT", LEFT, 1);

        assert_eq!(scan(&root), [HalfDrives::None, HalfDrives::None]);
        assert_eq!(volumes(root.path()).scan(&[]), []);
    }

    #[test]
    fn finds_one() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTRHBOOT", RIGHT, 1);

        let [left, right] = scan(&root);

        assert_eq!(left, HalfDrives::None);
        assert_eq!(path_of(&right), drive);
    }

    #[test]
    fn finds_both_halves() {
        let root = tempdir().unwrap();
        let left_drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let right_drive = add_drive(root.path(), "TESTRHBOOT", RIGHT, 2);

        let [left, right] = scan(&root);

        assert_eq!(
            (path_of(&left), path_of(&right)),
            (left_drive.as_path(), right_drive.as_path())
        );
    }

    #[test]
    fn numbered_name() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT 1", LEFT, 1);
        add_drive(root.path(), "TESTRHBOOT 2 copy", RIGHT, 2);
        add_drive(root.path(), "TESTRHBOOT ", RIGHT, 3);
        add_drive(root.path(), "TESTRHBOOT2", RIGHT, 4);

        let [left, right] = scan(&root);

        assert_eq!(path_of(&left), drive);
        assert_eq!(right, HalfDrives::None);
    }

    #[test]
    fn two_drives() {
        let root = tempdir().unwrap();
        add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        add_drive(root.path(), "TESTLHBOOT 1", LEFT, 2);

        assert_eq!(scan(&root)[0], HalfDrives::Two);
    }

    #[test]
    fn a_second_drive_that_cannot_be_read_counts() {
        let root = tempdir().unwrap();
        add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let unreadable = add_drive(root.path(), "TESTLHBOOT 1", LEFT, 2);
        fs::remove_file(unreadable.join(CURRENT_FILE)).unwrap();
        // Reading a folder as a file fails
        fs::create_dir(unreadable.join(CURRENT_FILE)).unwrap();

        assert_eq!(scan(&root)[0], HalfDrives::Two);
    }

    #[test]
    fn foreign_family() {
        let root = tempdir().unwrap();
        add_drive(root.path(), "TESTLHBOOT", RIGHT, 1);
        let empty = add_drive(root.path(), "TESTRHBOOT", RIGHT, 2);
        fs::write(empty.join(CURRENT_FILE), "").unwrap();

        assert_eq!(scan(&root), [HalfDrives::Foreign, HalfDrives::Foreign]);
    }

    #[test]
    fn the_own_drive_wins_over_a_foreign_one() {
        let root = tempdir().unwrap();
        add_drive(root.path(), "TESTLHBOOT", RIGHT, 1);
        let drive = add_drive(root.path(), "TESTLHBOOT 1", LEFT, 2);

        assert_eq!(path_of(&scan(&root)[0]), drive);
    }

    #[test]
    fn not_a_mount() {
        let root = tempdir().unwrap();
        let folder = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        fs::remove_file(folder.join(".mounted")).unwrap();

        assert_eq!(scan(&root)[0], HalfDrives::None);
    }

    #[test]
    fn no_info_file() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        fs::remove_file(drive.join(INFO_FILE)).unwrap();

        assert_eq!(scan(&root)[0], HalfDrives::None);
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn a_blocked_drive_is_reported() {
        let root = tempdir().unwrap();
        add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let blocked = Volumes {
            device_of: |_| Err(io::Error::from_raw_os_error(libc::EPERM)),
            ..volumes(root.path())
        };

        assert_eq!(
            blocked.scan(&[board()])[0].drives,
            HalfDrives::PermissionDenied
        );
        assert_eq!(blocked.scan(&[board()])[1].drives, HalfDrives::None);
    }

    #[test]
    fn a_drive_on_another_device_has_another_id() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let first = scan(&root)[0].clone();
        assert_eq!(scan(&root)[0], first);

        fs::write(drive.join(".mounted"), "2").unwrap();

        assert_ne!(scan(&root)[0], first);
        assert_eq!(path_of(&scan(&root)[0]), drive);
    }

    #[test]
    fn the_frontend_gets_the_status_and_the_id() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTRHBOOT", RIGHT, 1);

        assert_eq!(
            serde_json::to_value(volumes(root.path()).scan(&[board()])).unwrap(),
            serde_json::json!([
                { "board": "test", "half": 0, "status": "none", "driveId": null },
                { "board": "test", "half": 1, "status": "one", "driveId": format!("3:{}", drive.display()) },
            ])
        );
    }

    #[test]
    fn knows_paths_on_a_bootloader_drive() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "ANYBOOT", 1, 1);
        // A folder with a copy of the file is not a drive
        let folder = root.path().join("folder");
        fs::create_dir_all(folder.join("inner")).unwrap();
        fs::write(folder.join(INFO_FILE), "any text").unwrap();
        let volumes = volumes(root.path());

        assert!(volumes.is_bootloader_drive(&drive));
        assert!(volumes.is_bootloader_drive(&drive.join("not/there yet")));
        assert!(!volumes.is_bootloader_drive(root.path()));
        assert!(!volumes.is_bootloader_drive(&folder.join("inner")));
    }

    #[test]
    fn the_startup_disk_is_not_a_bootloader_drive() {
        let root = tempdir().unwrap();

        assert!(!Volumes::default().is_bootloader_drive(root.path()));
        assert!(!Volumes::default().is_bootloader_drive(Path::new("/Users")));
    }
}
