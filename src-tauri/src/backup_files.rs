use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{command, AppHandle, Manager, WebviewWindow};

use crate::firmware::drive::Volumes;
use crate::firmware::is_blocked;
use crate::panels::{ask, blocking, file_name, panel, read_limited};

const FOLDER_NAME: &str = "ZMK Studio Backups";
const EXTENSION: &str = ".zmkbackup.json";
const SETTINGS_FILE: &str = "settings.json";

// A file name may have 255 bytes, so leave room for a number and the extension
const MAX_NAME_CHARS: usize = 100;
const MAX_NAME_BYTES: usize = 200;

/// Why a file or a folder could not be used. The frontend has a text for each code and shows the system's text for `io`
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct FileError {
    code: &'static str,
    text: String,
}

type FileResult<T> = Result<T, FileError>;

impl From<io::Error> for FileError {
    fn from(error: io::Error) -> Self {
        let code = if is_blocked(&error) {
            "permission_denied"
        } else {
            "io"
        };

        Self {
            code,
            text: error.to_string(),
        }
    }
}

impl From<tauri::Error> for FileError {
    fn from(error: tauri::Error) -> Self {
        Self::from(io::Error::other(error.to_string()))
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFile {
    file_name: String,
    text: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    backup_folder: Option<PathBuf>,
}

fn refuse_bootloader_drive(path: &Path, volumes: &Volumes) -> FileResult<()> {
    if volumes.is_bootloader_drive(path) {
        let text = format!("{} is on a bootloader drive", path.display());
        return Err(FileError {
            code: "bootloader_drive",
            text,
        });
    }

    Ok(())
}

/// Keep the characters that are safe in a file name everywhere
fn clean_name(name: &str) -> String {
    let mut cleaned = String::new();

    for character in name
        .chars()
        .filter(|c| c.is_alphanumeric() || " ._-()".contains(*c))
        .take(MAX_NAME_CHARS)
    {
        if cleaned.len() + character.len_utf8() > MAX_NAME_BYTES {
            break;
        }

        cleaned.push(character);
    }

    let cleaned = cleaned.trim_start_matches(['.', ' ']).trim_end();
    if cleaned.is_empty() {
        "backup".to_string()
    } else {
        cleaned.to_string()
    }
}

/// Fill a new file. Tests replace it to fail halfway
type Fill = fn(&mut File, &str) -> io::Result<()>;

fn fill(file: &mut File, content: &str) -> io::Result<()> {
    file.write_all(content.as_bytes())?;
    file.sync_all()
}

/// Create a file that does not exist yet. Remove it again when it cannot be filled
fn create_new(path: &Path, content: &str, fill: Fill) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;

    fill(&mut file, content).inspect_err(|_| {
        let _ = fs::remove_file(path);
    })
}

/// A complete file under a hidden name, which is removed when this is dropped
struct TemporaryFile(PathBuf);

impl TemporaryFile {
    fn create(folder: &Path, content: &str) -> io::Result<Self> {
        static COUNT: AtomicU32 = AtomicU32::new(0);

        let number = COUNT.fetch_add(1, Ordering::Relaxed);
        let path = folder.join(format!(".zmk-studio-{}-{}.tmp", std::process::id(), number));
        // Remove what a crashed app with the same process id left behind
        let _ = fs::remove_file(&path);
        create_new(&path, content, fill)?;

        Ok(Self(path))
    }
}

impl Drop for TemporaryFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Try the name, then the name with 2, 3 and so on until one is free. `create` fails with `AlreadyExists` for a taken name
fn with_free_name(
    folder: &Path,
    name: &str,
    create: impl Fn(&Path) -> io::Result<()>,
) -> io::Result<PathBuf> {
    let mut number = 1;

    loop {
        let suffix = if number == 1 {
            String::new()
        } else {
            format!(" {number}")
        };
        let path = folder.join(format!("{name}{suffix}{EXTENSION}"));

        match create(&path) {
            Ok(()) => return Ok(path),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => number += 1,
            Err(e) => return Err(e),
        }
    }
}

type Link = fn(&Path, &Path) -> io::Result<()>;

fn hard_link(from: &Path, to: &Path) -> io::Result<()> {
    fs::hard_link(from, to)
}

/// Save a backup without a question. It never replaces a file, and a failure leaves nothing that looks like a backup
fn save_auto(
    folder: &Path,
    base_name: &str,
    content: &str,
    volumes: &Volumes,
    link: Link,
    fill: Fill,
) -> FileResult<PathBuf> {
    refuse_bootloader_drive(folder, volumes)?;
    fs::create_dir_all(folder)?;

    let name = clean_name(base_name);
    let temporary = TemporaryFile::create(folder, content)?;

    // Fall back for folders without hard links, such as on an exFAT disk
    let path = with_free_name(folder, &name, |path| link(&temporary.0, path))
        .or_else(|_| with_free_name(folder, &name, |path| create_new(path, content, fill)))?;

    Ok(path)
}

/// Save to the path the user confirmed in the panel, which may be a file to replace
fn save_to(path: &Path, content: &str, volumes: &Volumes) -> FileResult<()> {
    let folder = path
        .parent()
        .ok_or_else(|| io::Error::from(ErrorKind::InvalidInput))?;
    refuse_bootloader_drive(folder, volumes)?;

    let temporary = TemporaryFile::create(folder, content)?;
    fs::rename(&temporary.0, path)?;

    Ok(())
}

/// Get the folder the user chose, or nothing when they never did. A damaged file is an error, so backups do not move without a word
fn read_folder_setting(settings_file: &Path) -> FileResult<Option<PathBuf>> {
    let settings: io::Result<Settings> = match fs::read(settings_file) {
        Ok(content) => serde_json::from_slice(&content).map_err(io::Error::from),
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => Err(e),
    };

    settings
        .map(|settings| settings.backup_folder)
        .map_err(|e| FileError {
            code: "settings_unreadable",
            text: format!("{}: {}", settings_file.display(), e),
        })
}

fn store_folder_setting(settings_file: &Path, folder: &Path) -> io::Result<()> {
    let config_folder = settings_file.parent().ok_or(ErrorKind::InvalidInput)?;
    let settings = Settings {
        backup_folder: Some(folder.to_path_buf()),
    };
    let content = serde_json::to_string_pretty(&settings)?;

    fs::create_dir_all(config_folder)?;
    let temporary = TemporaryFile::create(config_folder, &content)?;

    fs::rename(&temporary.0, settings_file)
}

fn settings_file(app_handle: &AppHandle) -> FileResult<PathBuf> {
    Ok(app_handle.path().app_config_dir()?.join(SETTINGS_FILE))
}

fn backup_folder(app_handle: &AppHandle) -> FileResult<PathBuf> {
    match read_folder_setting(&settings_file(app_handle)?)? {
        Some(folder) => Ok(folder),
        None => Ok(app_handle.path().document_dir()?.join(FOLDER_NAME)),
    }
}

async fn work<T: Send + 'static>(
    work: impl FnOnce() -> FileResult<T> + Send + 'static,
) -> FileResult<T> {
    blocking(work)
        .await
        .unwrap_or_else(|text| Err(FileError { code: "io", text }))
}

/// Get the backup folder for display. It may not exist yet
#[command]
pub async fn backup_folder_get(app_handle: AppHandle) -> FileResult<String> {
    work(move || Ok(backup_folder(&app_handle)?.display().to_string())).await
}

/// Let the user choose the backup folder and remember it. Get its path, or nothing when the panel is cancelled
#[command]
pub async fn backup_folder_choose(window: WebviewWindow) -> FileResult<Option<String>> {
    let app_handle = window.app_handle().clone();
    let mut dialog = panel(&window);
    if let Some(folder) = existing_backup_folder(&app_handle).await {
        dialog = dialog.set_directory(folder);
    }

    let Some(folder) = ask(|answer| dialog.pick_folder(answer)).await else {
        return Ok(None);
    };

    work(move || {
        refuse_bootloader_drive(&folder, &Volumes::default())?;
        store_folder_setting(&settings_file(&app_handle)?, &folder)?;

        Ok(Some(folder.display().to_string()))
    })
    .await
}

async fn existing_backup_folder(app_handle: &AppHandle) -> Option<PathBuf> {
    let app_handle = app_handle.clone();

    work(move || Ok(Some(backup_folder(&app_handle)?).filter(|folder| folder.is_dir())))
        .await
        .ok()?
}

/// Save a backup in the backup folder without a question. Get its path for display
#[command]
pub async fn backup_save_auto(
    base_name: String,
    content: String,
    app_handle: AppHandle,
) -> FileResult<String> {
    work(move || {
        let folder = backup_folder(&app_handle)?;
        let path = save_auto(
            &folder,
            &base_name,
            &content,
            &Volumes::default(),
            hard_link,
            fill,
        )?;

        Ok(path.display().to_string())
    })
    .await
}

/// Let the user choose where to save a backup. Get its path for display, or nothing when the panel is cancelled
#[command]
pub async fn backup_save_as(
    base_name: String,
    content: String,
    window: WebviewWindow,
) -> FileResult<Option<String>> {
    let app_handle = window.app_handle().clone();
    let mut dialog = panel(&window)
        .add_filter("ZMK Studio backup", &["json"])
        .set_file_name(format!("{}{EXTENSION}", clean_name(&base_name)));

    // Make the folder first, since the panel cannot start in one that does not exist
    let folder = work(move || {
        let folder = backup_folder(&app_handle)?;
        refuse_bootloader_drive(&folder, &Volumes::default())?;
        fs::create_dir_all(&folder)?;

        Ok(folder)
    })
    .await;

    // Leave the start to macOS when that fails, since the user can choose any folder in the panel
    if let Ok(folder) = folder {
        dialog = dialog.set_directory(folder);
    }

    let Some(path) = ask(|answer| dialog.save_file(answer)).await else {
        return Ok(None);
    };

    work(move || {
        save_to(&path, &content, &Volumes::default())?;

        Ok(Some(path.display().to_string()))
    })
    .await
}

/// Let the user choose a backup and read it. Get nothing when the panel is cancelled
#[command]
pub async fn backup_open(window: WebviewWindow) -> FileResult<Option<OpenedFile>> {
    let mut dialog = panel(&window).add_filter("ZMK Studio backup", &["json"]);
    if let Some(folder) = existing_backup_folder(window.app_handle()).await {
        dialog = dialog.set_directory(folder);
    }

    let Some(path) = ask(|answer| dialog.pick_file(answer)).await else {
        return Ok(None);
    };

    work(move || Ok(Some(read_backup(&path)?))).await
}

fn read_backup(path: &Path) -> io::Result<OpenedFile> {
    // Keep going with text that is not UTF-8. The frontend refuses it as damaged or as another kind of file
    let text = String::from_utf8_lossy(&read_limited(path)?).into_owned();

    Ok(OpenedFile {
        file_name: file_name(path),
        text,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::firmware::drive::fake::{add_drive, volumes};
    use tempfile::{tempdir, TempDir};

    fn no_links(_: &Path, _: &Path) -> io::Result<()> {
        Err(ErrorKind::Unsupported.into())
    }

    fn fail_halfway(file: &mut File, content: &str) -> io::Result<()> {
        file.write_all(&content.as_bytes()[..content.len() / 2])?;
        Err(io::Error::other("the disk is full"))
    }

    fn save(
        folder: &Path,
        name: &str,
        content: &str,
        link: Link,
        fill: Fill,
    ) -> FileResult<PathBuf> {
        save_auto(folder, name, content, &Volumes::default(), link, fill)
    }

    // Get every file in a folder with its content, hidden ones included
    fn files(folder: &Path) -> Vec<(String, String)> {
        let mut files: Vec<_> = fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .map(|path| (file_name(&path), fs::read_to_string(&path).unwrap()))
            .collect();
        files.sort();

        files
    }

    fn file(name: &str, content: &str) -> (String, String) {
        (name.to_string(), content.to_string())
    }

    #[test]
    fn auto_creates_the_folder() {
        let root = tempdir().unwrap();
        let folder = root.path().join("Documents/Backups");

        let path = save(&folder, "Go60 before update", "content", hard_link, fill).unwrap();

        assert_eq!(path, folder.join("Go60 before update.zmkbackup.json"));
        assert_eq!(
            files(&folder),
            [file("Go60 before update.zmkbackup.json", "content")]
        );
    }

    #[test]
    fn auto_never_overwrites() {
        let root = tempdir().unwrap();

        for content in ["first", "second", "third"] {
            save(root.path(), "name", content, hard_link, fill).unwrap();
        }

        assert_eq!(
            files(root.path()),
            [
                file("name 2.zmkbackup.json", "second"),
                file("name 3.zmkbackup.json", "third"),
                file("name.zmkbackup.json", "first"),
            ]
        );
    }

    #[test]
    fn auto_without_hard_links() {
        let root = tempdir().unwrap();

        save(root.path(), "name", "first", no_links, fill).unwrap();
        let path = save(root.path(), "name", "second", no_links, fill).unwrap();

        assert_eq!(path, root.path().join("name 2.zmkbackup.json"));
        assert_eq!(
            files(root.path()),
            [
                file("name 2.zmkbackup.json", "second"),
                file("name.zmkbackup.json", "first")
            ]
        );
    }

    #[test]
    fn auto_failure_leaves_no_backup() {
        let root = tempdir().unwrap();
        save(root.path(), "name", "first", hard_link, fill).unwrap();

        let error = save(root.path(), "name", "second", no_links, fail_halfway).unwrap_err();

        assert_eq!(
            error,
            FileError {
                code: "io",
                text: "the disk is full".to_string()
            }
        );
        assert_eq!(files(root.path()), [file("name.zmkbackup.json", "first")]);

        // A file where the folder should be
        let blocked = root.path().join("name.zmkbackup.json");
        assert_eq!(
            save(&blocked, "name", "second", hard_link, fill)
                .unwrap_err()
                .code,
            "io"
        );
        assert_eq!(files(root.path()), [file("name.zmkbackup.json", "first")]);
    }

    #[test]
    fn name_is_cleaned() {
        for (name, cleaned) in [
            (
                "Go60 Left 2026-12-26 13.05.09 (1)_a",
                "Go60 Left 2026-12-26 13.05.09 (1)_a",
            ),
            ("../../etc/passwd", "etcpasswd"),
            ("..hidden", "hidden"),
            (". .hidden ", "hidden"),
            ("a/b\\c:d\0e\nf*?\"<>|~", "abcdef"),
            ("Tastatur på kontoret", "Tastatur på kontoret"),
            ("", "backup"),
            ("//", "backup"),
        ] {
            assert_eq!(clean_name(name), cleaned);
        }

        assert_eq!(clean_name(&"a".repeat(300)), "a".repeat(100));
        assert_eq!(clean_name(&"\u{20000}".repeat(100)).len(), MAX_NAME_BYTES);
    }

    #[test]
    fn save_as_leaves_no_temp() {
        let root = tempdir().unwrap();
        let path = root.path().join("chosen.json");

        for content in ["first", "second"] {
            save_to(&path, content, &Volumes::default()).unwrap();
            assert_eq!(files(root.path()), [file("chosen.json", content)]);
        }

        // Renaming a file over a folder fails
        let folder = tempdir().unwrap();
        fs::create_dir(folder.path().join("taken.json")).unwrap();
        save_to(
            &folder.path().join("taken.json"),
            "third",
            &Volumes::default(),
        )
        .unwrap_err();
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn refuses_bootloader_drive() {
        let root = tempdir().unwrap();
        let drive = add_drive(root.path(), "TESTLHBOOT", 1, 1);
        let volumes = volumes(root.path());
        let before = fs::read_dir(&drive).unwrap().count();

        let auto = save_auto(
            &drive.join("Backups"),
            "name",
            "content",
            &volumes,
            hard_link,
            fill,
        );
        let chosen = save_to(&drive.join("name.json"), "content", &volumes);

        assert_eq!(auto.unwrap_err().code, "bootloader_drive");
        assert_eq!(chosen.unwrap_err().code, "bootloader_drive");
        assert_eq!(fs::read_dir(&drive).unwrap().count(), before);
    }

    #[test]
    fn folder_setting_round_trip() {
        let root = tempdir().unwrap();
        let settings = root.path().join("config/settings.json");
        assert_eq!(read_folder_setting(&settings), Ok(None));

        for folder in ["/Users/test/Backups", "/Users/test/Other ø"] {
            store_folder_setting(&settings, Path::new(folder)).unwrap();
            assert_eq!(
                read_folder_setting(&settings),
                Ok(Some(PathBuf::from(folder)))
            );
        }

        assert_eq!(files(settings.parent().unwrap()).len(), 1);
    }

    #[test]
    fn a_missing_folder_setting_gives_the_default() {
        let root = tempdir().unwrap();
        let settings = root.path().join(SETTINGS_FILE);

        for content in ["{}", r#"{ "backupFolder": null }"#, r#"{ "other": 1 }"#] {
            fs::write(&settings, content).unwrap();
            assert_eq!(read_folder_setting(&settings), Ok(None));
        }
    }

    #[test]
    fn unreadable_settings_are_an_error_until_a_folder_is_chosen() {
        let root = tempdir().unwrap();
        let settings = root.path().join(SETTINGS_FILE);

        for content in ["damaged", "", "[]x", r#"{ "backupFolder": 1 }"#] {
            fs::write(&settings, content).unwrap();
            let error = read_folder_setting(&settings).unwrap_err();
            assert_eq!(error.code, "settings_unreadable");
        }

        store_folder_setting(&settings, Path::new("/Users/test/Backups")).unwrap();
        assert!(read_folder_setting(&settings).is_ok());

        // A folder cannot be read as a file
        let error = read_folder_setting(root.path()).unwrap_err();
        assert_eq!(error.code, "settings_unreadable");
    }

    fn sized_file(root: &TempDir, size: usize) -> PathBuf {
        let path = root.path().join("file.json");
        fs::write(&path, vec![b'a'; size]).unwrap();
        path
    }

    #[test]
    fn open_refuses_large() {
        let root = tempdir().unwrap();

        let opened = read_backup(&sized_file(&root, 4 * 1024 * 1024)).unwrap();
        assert_eq!(
            (opened.file_name.as_str(), opened.text.len()),
            ("file.json", 4 * 1024 * 1024)
        );

        read_backup(&sized_file(&root, 4 * 1024 * 1024 + 1)).unwrap_err();
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn blocked_access_has_its_own_code() {
        let code = |number| FileError::from(io::Error::from_raw_os_error(number)).code;

        assert_eq!(code(libc::EPERM), "permission_denied");
        assert_eq!(code(libc::EACCES), "io");
    }
}
