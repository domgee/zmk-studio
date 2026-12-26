pub mod board;
pub mod commands;
pub mod drive;
pub mod flash;
#[cfg(test)]
mod testing;
pub mod uf2;

/// Tell whether macOS refused the access. It answers EPERM then, while missing file permissions give EACCES
pub fn is_blocked(error: &std::io::Error) -> bool {
    cfg!(target_os = "macos") && error.raw_os_error() == Some(libc::EPERM)
}
