use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use futures::channel::oneshot;
use tauri::{Runtime, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

// Firmware and backups are far smaller
const MAX_FILE_SIZE: u64 = 4 * 1024 * 1024;

/// Start a file panel on the window. The title, the filter and the folder are up to the caller
pub fn panel<R: Runtime>(window: &WebviewWindow<R>) -> FileDialogBuilder<R> {
    window.dialog().file().set_parent(window)
}

/// Show a panel and wait for the answer. Get nothing when the user cancels it
pub async fn ask(show: impl FnOnce(Box<dyn FnOnce(Option<FilePath>) + Send>)) -> Option<PathBuf> {
    let (answer, answered) = oneshot::channel();
    show(Box::new(move |path| {
        let _ = answer.send(path);
    }));

    answered.await.ok()??.into_path().ok()
}

/// Read a file the user chose, unless it is too large to be one of ours
pub fn read_limited(path: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_FILE_SIZE + 1)
        .read_to_end(&mut bytes)?;

    if bytes.len() as u64 > MAX_FILE_SIZE {
        return Err(io::Error::other("The file is larger than 4 MB"));
    }

    Ok(bytes)
}

pub fn file_name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// Run work that blocks away from the threads that serve the connection
pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())
}
