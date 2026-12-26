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
    pub device_of_file: fn(&File) -> io::Result<u64>,
}

impl Default for Volumes {
    fn default() -> Self {
        Self {
            root: PathBuf::from("/Volumes"),
            device_of,
            device_of_file,
        }
    }
}

// Do not follow links, so a link to a drive is not taken for the drive
#[cfg(unix)]
fn device_of(path: &Path) -> io::Result<u64> {
    use std::os::unix::fs::MetadataExt;

    Ok(fs::symlink_metadata(path)?.dev())
}

#[cfg(unix)]
fn device_of_file(file: &File) -> io::Result<u64> {
    use std::os::unix::fs::MetadataExt;

    Ok(file.metadata()?.dev())
}

#[cfg(not(unix))]
fn device_of(_: &Path) -> io::Result<u64> {
    Err(ErrorKind::Unsupported.into())
}

#[cfg(not(unix))]
fn device_of_file(_: &File) -> io::Result<u64> {
    Err(ErrorKind::Unsupported.into())
}

/// A bootloader drive that belongs to a half
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Drive {
    /// Names the mount path and the device, so another drive under the same name has another id
    pub id: String,
    pub path: PathBuf,
    device: u64,
}

/// The drives that were found for one half
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HalfDrives {
    None,
    One(Drive),
    /// More than one drive may belong to the half, so none is written
    Two,
    /// A drive has the name of the half, but the family of another one
    Foreign,
    PermissionDenied,
    /// A drive with the name of the half is there but cannot be read, for example while it comes or goes
    Unreadable,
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
            HalfDrives::Unreadable => "unreadable",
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
    Unreadable,
}

impl Volumes {
    /// Look once for the drives of every half of every board
    pub fn scan(&self, boards: &[BoardFacts]) -> Vec<ScannedHalf> {
        let names = self.folder_names();

        boards
            .iter()
            .flat_map(|board| board.halves.iter().map(move |half| (board, half)))
            .map(|(board, half)| ScannedHalf::new(board, half, self.drives_in(half, &names)))
            .collect()
    }

    /// Look once for the drives of one half. Do not touch other drives, since one that hangs would hold this up
    pub fn scan_half(&self, half: &HalfFacts) -> HalfDrives {
        self.drives_in(half, &self.folder_names())
    }

    fn drives_in(&self, half: &HalfFacts, names: &io::Result<Vec<String>>) -> HalfDrives {
        match names {
            Ok(names) => self.drives_of(half, names),
            Err(e) if is_blocked(e) => HalfDrives::PermissionDenied,
            // Never claim that a drive is gone when nobody could look
            Err(_) => HalfDrives::Unreadable,
        }
    }

    fn folder_names(&self) -> io::Result<Vec<String>> {
        let names = fs::read_dir(&self.root)?
            .map(|entry| Ok(entry?.file_name()))
            .collect::<io::Result<Vec<_>>>()?;

        // The names of the drives are plain text, so another name is not one of them
        Ok(names
            .into_iter()
            .filter_map(|name| name.into_string().ok())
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
            None if unreadable => HalfDrives::Unreadable,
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
        match (self.device_of)(&self.root) {
            Ok(root_device) if root_device == device => return None,
            Ok(_) => {}
            Err(_) => return Some(Candidate::Unreadable),
        }

        if let Err(e) = fs::metadata(path.join(INFO_FILE)) {
            return candidate_of_error(&e);
        }

        match read_first_block(&path.join(CURRENT_FILE)) {
            Ok(block) => match block_family(&block) {
                Some(shown) if shown == family => {}
                Some(_) => return Some(Candidate::Foreign),
                // Never take a drive whose content makes no sense
                None => return Some(Candidate::Unreadable),
            },
            // Accept a drive that shows no firmware, else a half with broken firmware could not be repaired
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::UnexpectedEof) => {}
            Err(e) => return candidate_of_error(&e),
        }

        Some(Candidate::Own(Drive {
            id: format!("{device:x}:{}", path.display()),
            path,
            device,
        }))
    }

    /// Tell whether an open file lies on the drive that a scan found
    pub fn is_on_drive(&self, file: &File, drive: &Drive) -> bool {
        (self.device_of_file)(file).is_ok_and(|device| device == drive.device)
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

    pub fn fake_device(path: &Path) -> io::Result<u64> {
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

    // Ask the system where the open file lies, so a swapped folder shows as it would on a real drive
    #[cfg(target_os = "macos")]
    fn path_of_file(file: &File) -> io::Result<PathBuf> {
        use std::os::fd::AsRawFd;
        use std::os::unix::ffi::OsStringExt;

        let mut path = vec![0_u8; libc::PATH_MAX as usize];
        // SAFETY: The buffer has the size the call asks for
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETPATH, path.as_mut_ptr()) } == -1 {
            return Err(io::Error::last_os_error());
        }

        path.truncate(path.iter().position(|byte| *byte == 0).unwrap());
        Ok(std::ffi::OsString::from_vec(path).into())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    fn path_of_file(file: &File) -> io::Result<PathBuf> {
        use std::os::fd::AsRawFd;

        fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
    }

    #[cfg(not(unix))]
    fn path_of_file(_: &File) -> io::Result<PathBuf> {
        Err(ErrorKind::Unsupported.into())
    }

    fn fake_device_of_file(file: &File) -> io::Result<u64> {
        fake_device(&path_of_file(file)?)
    }

    pub fn drive_at(path: &Path) -> Drive {
        Drive {
            id: String::new(),
            path: path.to_path_buf(),
            device: fake_device(path).unwrap_or(0),
        }
    }

    pub fn volumes(root: &Path) -> Volumes {
        // Resolve links as is_bootloader_drive does, since the temporary folder lies behind one on macOS
        Volumes {
            root: root.canonicalize().unwrap(),
            device_of: fake_device,
            device_of_file: fake_device_of_file,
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
    use super::super::testing::{board, uf2_blocks, LEFT, RIGHT, START};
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
        make_unreadable(&add_drive(root.path(), "TESTLHBOOT 1", LEFT, 2));

        assert_eq!(scan(&root)[0], HalfDrives::Two);
    }

    #[test]
    fn foreign_family() {
        let root = tempdir().unwrap();
        add_drive(root.path(), "TESTLHBOOT", RIGHT, 1);
        add_drive(root.path(), "TESTRHBOOT", 0x3333_CCCC, 2);

        assert_eq!(scan(&root), [HalfDrives::Foreign, HalfDrives::Foreign]);
    }

    #[test]
    fn finds_a_half_that_shows_no_firmware() {
        for content in [None, Some(vec![]), Some(vec![0; 511])] {
            let root = tempdir().unwrap();
            let drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
            fs::remove_file(drive.join(CURRENT_FILE)).unwrap();
            if let Some(content) = content {
                fs::write(drive.join(CURRENT_FILE), content).unwrap();
            }

            assert_eq!(path_of(&scan(&root)[0]), drive);
        }
    }

    #[test]
    fn a_full_block_without_a_family_is_unreadable() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT", LEFT, 1);
        let mut without_family = uf2_blocks(LEFT, START, &[0; 256]);
        without_family[9] = 0;
        let mut without_end = uf2_blocks(LEFT, START, &[0; 256]);
        without_end[511] = 0xFF;

        for content in [vec![0xFF; 512], without_family, without_end] {
            fs::write(drive.join(CURRENT_FILE), content).unwrap();
            assert_eq!(scan(&root)[0], HalfDrives::Unreadable);
        }
    }

    // Make reading the drive fail, since a folder cannot be read as a file
    fn make_unreadable(drive: &Path) {
        fs::remove_file(drive.join(CURRENT_FILE)).unwrap();
        fs::create_dir(drive.join(CURRENT_FILE)).unwrap();
    }

    #[test]
    fn an_unreadable_drive_is_not_none() {
        let root = tempdir().unwrap();
        make_unreadable(&add_drive(root.path(), "TESTLHBOOT", LEFT, 1));
        // The unreadable one may be the right one, so a foreign one does not settle it
        add_drive(root.path(), "TESTLHBOOT 1", RIGHT, 2);

        assert_eq!(scan(&root), [HalfDrives::Unreadable, HalfDrives::None]);
        assert_eq!(
            serde_json::to_value(&volumes(root.path()).scan(&[board()])[0]).unwrap(),
            serde_json::json!({ "board": "test", "half": 0, "status": "unreadable", "driveId": null })
        );
    }

    #[test]
    fn nothing_is_none_when_the_folder_of_the_drives_cannot_be_read() {
        let root = tempdir().unwrap();
        let mut volumes = volumes(root.path());
        volumes.root.push("gone");

        for found in volumes.scan(&[board()]) {
            assert_eq!(found.drives, HalfDrives::Unreadable);
        }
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
