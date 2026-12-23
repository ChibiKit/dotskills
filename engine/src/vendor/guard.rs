use super::{git::Repo, source::Source};
use std::{collections::BTreeSet, fs, path::{Path, PathBuf}};

type Error = (String, String);
fn failure(code: &str, name: &str, path: &Path) -> Error {
    (code.into(), format!("{name}: {}", path.display()))
}

fn walk(base: &Path, path: &Path, name: &str, files: &mut BTreeSet<PathBuf>) -> Result<(), Error> {
    let meta = fs::symlink_metadata(path).map_err(|e| ("io".into(), e.to_string()))?;
    let relative = path.strip_prefix(base).unwrap_or(path);
    if meta.file_type().is_symlink() {
        return Err(failure("link-unsafe", name, if relative.as_os_str().is_empty() { path } else { relative }));
    }
    if meta.is_dir() {
        for entry in fs::read_dir(path).map_err(|e| ("io".into(), e.to_string()))? {
            let entry = entry.map_err(|e| ("io".into(), e.to_string()))?;
            walk(base, &entry.path(), name, files)?;
        }
    } else { files.insert(relative.to_path_buf()); }
    Ok(())
}

pub fn links(repo: &Repo, s: &Source, name: &str, dir: &Path) -> Result<(), Error> {
    walk(dir, dir, name, &mut BTreeSet::new())?;
    for rev in [&s.commit, &repo.head] {
        let output = repo.command(&["ls-tree", "-r", "-z", rev, "--", &s.path]).map_err(|e| ("io".into(), e.to_string()))?;
        if !output.status.success() { return Err(("io".into(), name.into())); }
        for record in output.stdout.split(|b| *b == 0) {
            if record.starts_with(b"120000 ") {
                let item = record.split(|b| *b == b'\t').nth(1).unwrap_or_default();
                let item = String::from_utf8_lossy(item);
                let rel = item.strip_prefix(&format!("{}/", s.path)).unwrap_or(&item);
                return Err(failure("link-unsafe", name, Path::new(rel)));
            }
        }
    }
    Ok(())
}

pub fn modified(name: &str, local: &Path, expected: &Path, pinned: &Path, keep: &[String], remove: &[String]) -> Result<(), Error> {
    let mut paths = BTreeSet::new();
    walk(expected, expected, name, &mut paths)?;
    let mut actual = BTreeSet::new();
    walk(local, local, name, &mut actual)?;
    paths.extend(actual);
    for path in paths {
        if path == Path::new("SOURCE.md") || path == Path::new("SOURCE.json") || keep.iter().any(|k| path.starts_with(k)) { continue; }
        if remove.iter().any(|r| path.starts_with(r)) && fs::read(local.join(&path)).ok() == fs::read(pinned.join(&path)).ok() { continue; }
        if fs::read(local.join(&path)).ok() != fs::read(expected.join(&path)).ok() {
            return Err(failure("local-modified", name, &path));
        }
    }
    Ok(())
}
