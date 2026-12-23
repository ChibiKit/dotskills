use super::config::STAGED_PREFIX;
use std::ffi::{OsStr, OsString};
use std::fs::{self, Metadata};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, ErrorKind};
use std::path::Path;

pub(super) enum Outcome {
    Removed,
    Missing,
    InUse,
    Link,
}

pub(super) fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_REPARSE_POINT includes junctions.
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

fn staged_name(name: &OsStr) -> OsString {
    let mut staged = OsString::from(format!("{STAGED_PREFIX}{}-", std::process::id()));
    staged.push(name);
    #[cfg(windows)]
    let length = {
        use std::os::windows::ffi::OsStrExt;
        staged.encode_wide().count()
    };
    #[cfg(not(windows))]
    let length = staged.as_encoded_bytes().len();
    if length > 255 {
        let mut hash = DefaultHasher::new();
        name.hash(&mut hash);
        staged = format!(
            "{STAGED_PREFIX}{}-{:016x}",
            std::process::id(),
            hash.finish()
        )
        .into();
    }
    staged
}

// The scanner supplies paths under the canonical root (verbatim on Windows).
pub(super) fn directory(path: &Path) -> io::Result<Outcome> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Outcome::Missing),
        Err(e) => return Err(e),
    };
    if is_link(&metadata) {
        return Ok(Outcome::Link);
    }
    if !metadata.is_dir() {
        return Ok(Outcome::Missing);
    }
    let staged = path.with_file_name(staged_name(path.file_name().expect("child directory")));
    // On Unix rename can replace an existing empty directory.
    match fs::symlink_metadata(&staged) {
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        _ => return Ok(Outcome::InUse),
    }
    match fs::rename(path, &staged) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Outcome::Missing),
        Err(_) => return Ok(Outcome::InUse),
    }

    // The standard library removes links without traversing them and uses
    // handle-relative deletion with read-only support on Windows.
    match fs::remove_dir_all(&staged) {
        Ok(()) => Ok(Outcome::Removed),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Outcome::Missing),
        Err(e) => Err(io::Error::new(
            e.kind(),
            format!("{}: {e}", staged.display()),
        )),
    }
}
