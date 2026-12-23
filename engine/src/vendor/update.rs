use super::{error, git::Repo, guard, source};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::{fs, io};

fn copy(from: &Path, to: &Path) -> io::Result<()> {
    if from.is_dir() {
        fs::create_dir_all(to)?;
        for entry in fs::read_dir(from)? { let e = entry?; copy(&e.path(), &to.join(e.file_name()))?; }
    } else { if let Some(p) = to.parent() { fs::create_dir_all(p)?; } fs::copy(from, to)?; }
    Ok(())
}
fn remove(path: &Path) -> io::Result<()> {
    if path.is_dir() { fs::remove_dir_all(path) } else if path.exists() { fs::remove_file(path) } else { Ok(()) }
}
fn files(base: &Path, dir: &Path, out: &mut Vec<PathBuf>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? { let p = entry?.path(); if p.is_dir() { files(base, &p, out)?; } else { out.push(p.strip_prefix(base).unwrap().to_path_buf()); } }
    Ok(())
}
fn perform(root: &Path, name: &str, dir: &Path) -> Result<i32, (String, String)> {
    let s = source::load(name, dir).map_err(|e| (e.into(), name.into()))?;
    let repo = Repo::open(&s).map_err(|e| (e.into(), name.into()))?;
    if repo.same(&s) { println!("{name}\tup-to-date\t{}", repo.head); return Ok(0); }
    let fail = |e: io::Error| ("io".to_string(), e.to_string());
    guard::links(&repo, &s, name, dir)?;
    let original = repo.dir.join("original");
    copy(dir, &original).map_err(fail)?;
    let listed = repo.text(&["ls-tree", "-r", "--name-only", &s.commit, "--", &s.path]).unwrap_or_default();
    let prefix = format!("{}/", s.path);
    let tracked: BTreeSet<PathBuf> = listed.lines().filter_map(|l| l.strip_prefix(&prefix)).map(PathBuf::from).collect();
    let mut local = Vec::new();
    files(dir, dir, &mut local).map_err(fail)?;
    for p in local {
        let kept = s.keep.iter().any(|k| p.starts_with(k));
        if !tracked.contains(&p) && !kept && p != Path::new("SOURCE.json") && p != Path::new("SOURCE.md") {
            return Err(("local-file-unlisted".into(), format!("{name}: {}", p.display())));
        }
    }
    let expected = repo.checkout(&s.commit, &s.path).ok_or_else(|| ("io".into(), name.into()))?;
    let pinned = repo.dir.join("pinned");
    copy(&expected, &pinned).map_err(fail)?;
    prepare(&repo, &s, root, name, &expected, false)?;
    guard::modified(name, dir, &expected, &pinned, &s.keep, &s.remove)?;
    remove(&expected).map_err(fail)?;
    let tree = repo.checkout(&repo.head, &s.path).ok_or_else(|| ("io".into(), name.into()))?;
    prepare(&repo, &s, root, name, &tree, true)?;
    for item in &s.keep { let src = dir.join(item); if src.exists() { copy(&src, &tree.join(item)).map_err(fail)?; } }
    let commit = repo.last_path_commit(&s.path);
    let mut value: serde_json::Value = serde_json::from_slice(&fs::read(dir.join("SOURCE.json")).map_err(fail)?).map_err(|e| ("source-json-invalid".into(), e.to_string()))?;
    value["commit"] = commit.clone().into();
    fs::write(tree.join("SOURCE.json"), format!("{}\n", serde_json::to_string_pretty(&value).unwrap())).map_err(fail)?;
    let md = fs::read_to_string(dir.join("SOURCE.md")).map_err(fail)?;
    let hashes = regex::Regex::new(r"(?i)[0-9a-f]{40}").unwrap();
    let md = hashes.replace_all(&md, commit.as_str());
    fs::write(tree.join("SOURCE.md"), md.as_bytes()).map_err(fail)?;
    let write_result = remove(dir).and_then(|()| copy(&tree, dir));
    if let Err(e) = write_result { let _ = remove(dir); let _ = copy(&original, dir); return Err(fail(e)); }
    println!("{name}\tupdated\t{}\t{commit}", s.commit);
    Ok(0)
}
fn prepare(repo: &Repo, s: &source::Source, root: &Path, name: &str, tree: &Path, warn: bool) -> Result<(), (String, String)> {
    let fail = |e: io::Error| ("io".to_string(), e.to_string());
    for item in &s.remove {
        let p = tree.join(item);
        if warn && !p.exists() { eprintln!("warning[remove-missing]: {name}: {item}"); }
        remove(&p).map_err(fail)?;
    }
    for patch in &s.patches {
        let patch_path = root.join(patch);
        let result = repo.command(&["apply", "-p1", "--directory", &s.path, &patch_path.to_string_lossy()]);
        match result { Ok(o) if o.status.success() => (), Ok(o) => return Err(("patch-failed".into(), format!("{name}: {patch}: {}", String::from_utf8_lossy(&o.stderr)))), Err(e) => return Err(("patch-failed".into(), format!("{name}: {patch}: {e}"))) }
    }
    Ok(())
}
pub fn run(root: &Path, name: &str, dir: &Path) -> i32 {
    match perform(root, name, dir) { Ok(code) => code, Err((code, msg)) => { error(&code, &msg); 1 } }
}
