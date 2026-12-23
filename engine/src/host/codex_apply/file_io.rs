use crate::host::claude_apply::{settings_edit::write_settings_atomic, ApplyError};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

pub fn write_codex_file(path: &Path, bytes: &[u8], create_if_missing: bool) -> Result<bool, ApplyError> {
    let fail = |e: std::io::Error| ApplyError { code: "write-failed", message: e.to_string() };
    match std::fs::symlink_metadata(path) {
        Ok(_) => {
            let meta = std::fs::metadata(path).map_err(fail)?;
            if !meta.is_file() { return Err(fail(std::io::Error::other("target is not a file"))); }
            write_settings_atomic(path, bytes)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && create_if_missing => {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let parent = path.parent().ok_or_else(|| fail(std::io::Error::other("missing parent")))?;
            let (candidate, mut file) = loop {
                let id = NEXT.fetch_add(1, Ordering::Relaxed);
                let candidate = parent.join(format!(".dotskills-{id}.tmp"));
                let same_name = match (candidate.file_name(), path.file_name()) {
                    (Some(a), Some(b)) => {
                        #[cfg(windows)]
                        { a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()) }
                        #[cfg(not(windows))]
                        { a == b }
                    }
                    _ => false,
                };
                if same_name { continue; }
                let mut options = std::fs::OpenOptions::new();
                options.write(true).create_new(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o644);
                }
                match options.open(&candidate) {
                    Ok(file) => break (candidate, file),
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(e) => return Err(fail(e)),
                }
            };
            let result = (|| {
                file.write_all(bytes)?;
                file.sync_all()?;
                drop(file);
                std::fs::hard_link(&candidate, path)
            })();
            let _ = std::fs::remove_file(&candidate);
            result.map_err(fail)?;
            Ok(true)
        }
        Err(e) => Err(fail(e)),
    }
}
