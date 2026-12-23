// 백업과 복원: 호출자가 바뀔 수 있는 경로 목록을 준다.
//
// 디스크 모양: `<home>/.dotskills/backups/<id>/`
//   manifest.json  { "format":1, "id", "done":bool, "restored":bool, "paths":[{ "rel", "parents":[..], "before":노드, "after":노드 }] }
//   blobs/b<N>     옛 상태의 파일 바이트,  blobs/a<N>  apply 직후 상태의 파일 바이트
//   linkstage/     복원 중에만 생긴다(링크를 옮겨 두는 곳)
// 노드: {"t":"none"} · {"t":"file","blob","ro","mode"} · {"t":"dir","mode","kids":[[이름,노드],..]} · {"t":"link","target","dir"}
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io;
use std::path::{Component, Path, PathBuf};
use sha2::{Digest, Sha256};
use std::io::Write;
use cap_std::{ambient_authority, fs::{self, Dir}};

fn opener(home: &Path) -> io::Result<Dir> {
    Dir::open_ambient_dir(home, ambient_authority())
}

fn private_dir(home: &Dir, path: &Path) -> io::Result<()> {
    #[allow(unused_mut)]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)] { use cap_std::fs::DirBuilderExt; builder.mode(0o700); }
    home.create_dir_with(path, &builder)
}

fn private_write(home: &Dir, path: &Path, data: &[u8]) -> io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)] { use cap_std::fs::OpenOptionsExt; options.mode(0o600); }
    home.open_with(path, &options)?.write_all(data)
}

fn equal_part(a: &str, b: &str) -> bool {
    if cfg!(windows) { a.eq_ignore_ascii_case(b) } else { a == b }
}

fn overlaps(a: &[String], b: &[String]) -> bool {
    a.iter().zip(b).all(|(x, y)| equal_part(x, y))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackupError {
    pub code: &'static str,
    pub message: String,
}

impl std::fmt::Display for BackupError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for BackupError {}

fn error(code: &'static str, message: impl ToString) -> BackupError {
    BackupError { code, message: message.to_string() }
}

fn failed(message: impl ToString) -> BackupError {
    error("backup-failed", message)
}

fn restore_failed(message: impl ToString) -> BackupError {
    error("restore-failed", message)
}

/// 백업 폴더들의 부모: `<home>/.dotskills/backups`.
pub fn backups_dir(home: &Path) -> PathBuf {
    home.join(".dotskills").join("backups")
}

/// `NNNNNNNN-YYYYMMDDTHHMMSSZ` 꼴인가.
fn is_id(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 25
        && b[..8].iter().all(u8::is_ascii_digit)
        && b[8] == b'-'
        && b[9..17].iter().all(u8::is_ascii_digit)
        && b[17] == b'T'
        && b[18..24].iter().all(u8::is_ascii_digit)
        && b[24] == b'Z'
}

fn bad(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_owned())
}

// ---------------------------------------------------------------- 노드 (파일 시스템 한 조각의 상태)

#[derive(Debug, Clone, PartialEq, Eq)]
enum Node {
    Missing,
    File { data: Vec<u8>, readonly: bool, mode: u32 },
    Dir { mode: u32, kids: BTreeMap<String, Node> },
    Link { target: String, dir: bool },
}

#[cfg(unix)]
fn mode_of(meta: &fs::Metadata) -> u32 {
    use cap_std::fs::PermissionsExt;
    meta.permissions().mode() & 0o7777
}

#[cfg(not(unix))]
fn mode_of(_meta: &fs::Metadata) -> u32 {
    0
}

#[cfg(unix)]
fn set_file_perm(home: &Dir, path: &Path, _readonly: bool, mode: u32) -> io::Result<()> {
    use cap_std::fs::PermissionsExt;
    home.set_permissions(path, fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn set_file_perm(home: &Dir, path: &Path, readonly: bool, _mode: u32) -> io::Result<()> {
    if !readonly {
        return Ok(());
    }
    let mut permissions = home.metadata(path)?.permissions();
    permissions.set_readonly(true);
    home.set_permissions(path, permissions)
}

#[cfg(unix)]
fn set_dir_perm(home: &Dir, path: &Path, mode: u32) -> io::Result<()> {
    use cap_std::fs::PermissionsExt;
    home.set_permissions(path, fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn set_dir_perm(_home: &Dir, _path: &Path, _mode: u32) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn make_link(home: &Dir, target: &Path, link: &Path, _dir: bool) -> io::Result<()> {
    home.symlink_contents(target, link)
}

#[cfg(windows)]
fn make_link(home: &Dir, target: &Path, link: &Path, dir: bool) -> io::Result<()> {
    if dir {
        home.symlink_dir(target, link)
    } else {
        home.symlink_file(target, link)
    }
}

/// `path` 의 지금 상태를 읽는다(링크는 따라가지 않는다). 없으면 `Missing`.
fn capture(home: &Dir, path: &Path) -> io::Result<Node> {
    let meta = match home.symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Node::Missing),
        Err(e) => return Err(e),
    };
    let file_type = meta.file_type();
    if file_type.is_symlink() {
        let target = home.read_link_contents(path)?.to_str().ok_or_else(|| bad("non-UTF-8 link target"))?.to_owned();
        #[cfg(windows)]
        let dir = { use cap_std::fs::MetadataExt; meta.file_attributes() & 0x10 != 0 };
        #[cfg(not(windows))]
        let dir = false;
        return Ok(Node::Link { target, dir });
    }
    if file_type.is_dir() {
        let mut kids = BTreeMap::new();
        for entry in home.read_dir(path)? {
            let entry = entry?;
            let name = entry.file_name().into_string().map_err(|_| bad("non-UTF-8 name"))?;
            kids.insert(name.clone(), capture(home, &path.join(name))?);
        }
        return Ok(Node::Dir { mode: mode_of(&meta), kids });
    }
    if file_type.is_file() {
        return Ok(Node::File { data: home.read(path)?, readonly: meta.permissions().readonly(), mode: mode_of(&meta) });
    }
    Err(bad("unsupported file type"))
}

/// 내용만 비교한다(읽기 전용 속성·권한 비트는 무시).
fn same_content(a: &Node, b: &Node) -> bool {
    match (a, b) {
        (Node::Missing, Node::Missing) => true,
        (Node::File { data: x, .. }, Node::File { data: y, .. }) => x == y,
        (Node::Link { target: x, dir: p }, Node::Link { target: y, dir: q }) => x == y && p == q,
        (Node::Dir { kids: x, .. }, Node::Dir { kids: y, .. }) => {
            x.len() == y.len() && x.iter().all(|(name, kid)| y.get(name).is_some_and(|other| same_content(kid, other)))
        }
        _ => false,
    }
}

// 복원 도중 빠진 항목만 허용한다. 손대지 않은 경로는 옮겨 둔 링크만 빠질 수 있다.
fn partial(current: &Node, expected: &Node, any_missing: bool, staged: &mut Vec<String>) -> bool {
    if matches!(current, Node::Missing) {
        if any_missing { return true; }
        if let Node::Link { target, .. } = expected {
            if let Some(i) = staged.iter().position(|s| s == target) { staged.remove(i); return true; }
        }
    }
    if let (Node::Dir { kids: a, .. }, Node::Dir { kids: b, .. }) = (current, expected) {
        return a.keys().all(|k| b.contains_key(k)) && b.iter().all(|(k, v)| partial(a.get(k).unwrap_or(&Node::Missing), v, any_missing, staged));
    }
    same_content(current, expected)
}

/// 파일 바이트 저장소(`blobs/`).
#[derive(Debug)]
struct Blobs {
    dir: PathBuf,
    next: u64,
}

impl Blobs {
    fn put(&mut self, home: &Dir, prefix: &str, data: &[u8]) -> io::Result<String> {
        let name = format!("{prefix}{}", self.next);
        self.next += 1;
        private_write(home, &self.dir.join(&name), data)?;
        Ok(name)
    }
}

fn to_json(home: &Dir, node: &Node, prefix: &str, blobs: &mut Blobs) -> io::Result<Value> {
    Ok(match node {
        Node::Missing => json!({ "t": "none" }),
        Node::File { data, readonly, mode } => {
            let blob = blobs.put(home, prefix, data)?;
            json!({ "t": "file", "blob": blob, "hash": format!("{:x}", Sha256::digest(data)), "ro": readonly, "mode": mode })
        }
        Node::Dir { mode, kids } => {
            let mut items = Vec::new();
            for (name, kid) in kids {
                let value = to_json(home, kid, prefix, blobs)?;
                items.push(json!([name, value]));
            }
            json!({ "t": "dir", "mode": mode, "kids": items })
        }
        Node::Link { target, dir } => json!({ "t": "link", "target": target, "dir": dir }),
    })
}

fn from_json(home: &Dir, value: &Value, blobs: &Path) -> io::Result<Node> {
    match value.get("t").and_then(Value::as_str) {
        Some("none") => Ok(Node::Missing),
        Some("file") => {
            let name = value.get("blob").and_then(Value::as_str).ok_or_else(|| bad("blob"))?;
            if name.contains('/') || name.contains('\\') || name.contains("..") {
                return Err(bad("blob name"));
            }
            let path = blobs.join(name);
            if home.symlink_metadata(&path)?.file_type().is_symlink() { return Err(bad("blob is a link")); }
            let data = home.read(path)?;
            if value.get("hash").and_then(Value::as_str) != Some(format!("{:x}", Sha256::digest(&data)).as_str()) { return Err(bad("blob hash")); }
            Ok(Node::File {
                data,
                readonly: value.get("ro").and_then(Value::as_bool).unwrap_or(false),
                mode: value.get("mode").and_then(Value::as_u64).unwrap_or(0) as u32,
            })
        }
        Some("dir") => {
            let mut kids = BTreeMap::new();
            for item in value.get("kids").and_then(Value::as_array).ok_or_else(|| bad("kids"))? {
                let name = item.get(0).and_then(Value::as_str).ok_or_else(|| bad("kid name"))?;
                if !safe_rel(name) || name.contains('/') {
                    return Err(bad("unsafe kid name"));
                }
                let kid = item.get(1).ok_or_else(|| bad("kid node"))?;
                kids.insert(name.to_owned(), from_json(home, kid, blobs)?);
            }
            Ok(Node::Dir { mode: value.get("mode").and_then(Value::as_u64).unwrap_or(0) as u32, kids })
        }
        Some("link") => Ok(Node::Link {
            target: value.get("target").and_then(Value::as_str).ok_or_else(|| bad("target"))?.to_owned(),
            dir: value.get("dir").and_then(Value::as_bool).unwrap_or(false),
        }),
        _ => Err(bad("node")),
    }
}

fn blob_names(value: &Value, out: &mut Vec<String>) {
    if let Some(name) = value.get("blob").and_then(Value::as_str) {
        out.push(name.to_owned());
    }
    if let Some(items) = value.get("kids").and_then(Value::as_array) {
        for item in items {
            if let Some(kid) = item.get(1) {
                blob_names(kid, out);
            }
        }
    }
}

// ---------------------------------------------------------------- 지우기·만들기

#[cfg_attr(windows, allow(clippy::permissions_set_readonly_false))]
fn remove_any(home: &Dir, path: &Path) -> io::Result<()> {
    let meta = match home.symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let file_type = meta.file_type();
    if file_type.is_symlink() {
        return home.remove_dir(path).or_else(|_| home.remove_file(path));
    }
    if file_type.is_dir() {
        #[cfg(unix)]
        {
            use cap_std::fs::PermissionsExt;
            home.set_permissions(path, fs::Permissions::from_mode(meta.permissions().mode() | 0o700))?;
        }
        for entry in home.read_dir(path)? {
            remove_any(home, &path.join(entry?.file_name()))?;
        }
        return home.remove_dir(path);
    }
    #[cfg(windows)]
    {
        let mut permissions = meta.permissions();
        if permissions.readonly() {
            permissions.set_readonly(false);
            home.set_permissions(path, permissions)?;
        }
    }
    home.remove_file(path)
}

/// `node` 를 `path` 에 만든다(`path` 는 비어 있고 부모는 있어야 한다). 링크는 `pool` 에 같은 대상의 링크가 있으면 그것을 옮겨 온다.
fn build(home: &Dir, path: &Path, node: &Node, pool: &mut Vec<(String, PathBuf)>) -> io::Result<()> {
    match node {
        Node::Missing => Ok(()),
        Node::File { data, readonly, mode } => {
            private_write(home, path, data)?;
            set_file_perm(home, path, *readonly, *mode)
        }
        Node::Dir { mode, kids } => {
            private_dir(home, path)?;
            for (name, kid) in kids {
                build(home, &path.join(name), kid, pool)?;
            }
            set_dir_perm(home, path, *mode)
        }
        Node::Link { target, dir } => {
            if let Some(index) = pool.iter().position(|(t, _)| t == target) {
                let (_, from) = pool.remove(index);
                return home.rename(from, home, path);
            }
            make_link(home, Path::new(target), path, *dir)
        }
    }
}

fn link_targets(node: &Node, out: &mut Vec<String>) {
    match node {
        Node::Link { target, .. } => out.push(target.clone()),
        Node::Dir { kids, .. } => {
            for kid in kids.values() {
                link_targets(kid, out);
            }
        }
        _ => {}
    }
}

/// 지금 있는 링크 가운데 `needed` 에 든 대상의 것을 `stage` 로 옮겨 `pool` 에 담는다(되돌릴 때 같은 링크를 다시 쓰려고).
#[allow(clippy::too_many_arguments)]
fn take_links(node: &Node, path: &Path, needed: &mut Vec<String>, stage: &Path, pool: &mut Vec<(String, PathBuf)>, manifest: &mut Value, home_dir: &Dir, reusable: &mut Vec<(String, String)>) -> io::Result<()> {
    match node {
        Node::Link { target, .. } => {
            if let Some(index) = needed.iter().position(|t| t == target) {
                needed.remove(index);
                let reuse = reusable.iter().position(|(_, t)| t == target).map(|i| reusable.remove(i).0);
                let entries = manifest.get_mut("staged").and_then(Value::as_object_mut).ok_or_else(|| bad("staged"))?;
                let mut index = 0usize;
                while entries.contains_key(&index.to_string()) { index += 1; }
                let fresh = reuse.is_none();
                let name = reuse.unwrap_or_else(|| index.to_string());
                let to = stage.join(&name);
                entries.insert(name.clone(), json!(target));
                write_manifest(home_dir, manifest)?;
                if let Err(e) = home_dir.rename(path, home_dir, &to) {
                    if fresh {
                        manifest["staged"].as_object_mut().ok_or_else(|| bad("staged"))?.remove(&name);
                        let _ = write_manifest(home_dir, manifest);
                    }
                    return Err(e);
                }
                pool.push((target.clone(), to));
            }
        }
        Node::Dir { kids, .. } => {
            for (name, kid) in kids {
                take_links(kid, &path.join(name), needed, stage, pool, manifest, home_dir, reusable)?;
            }
        }
        _ => {}
    }
    Ok(())
}

// ---------------------------------------------------------------- 스냅숏

#[derive(Debug)]
struct Entry {
    rel: String,
    /// 시작 때 없던 조상 폴더(홈 기준 상대 경로, 얕은 것부터).
    parents: Vec<String>,
    before: Node,
}

/// 쓰기 전에 만든 백업(진행 중). `finish` 나 `abort` 로 끝낸다.
#[derive(Debug)]
pub struct Snapshot {
    id: String,
    home_dir: Dir,
    home: PathBuf,
    dir: PathBuf,
    entries: Vec<Entry>,
    before_json: Vec<Value>,
    blobs: Blobs,
    made_dotskills: bool,
    made_backups: bool,
}

fn undo_dirs(home: &Dir, made_dotskills: bool, made_backups: bool) {
    if made_backups {
        let _ = home.remove_dir(".dotskills/backups");
    }
    if made_dotskills {
        let _ = home.remove_dir(".dotskills");
    }
}

fn max_sequence(home: &Dir, backups: &Path) -> io::Result<u64> {
    let entries = match home.read_dir(backups) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e),
    };
    let mut max: u64 = 0;
    for entry in entries {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if is_id(name) {
            max = max.max(name[..8].parse::<u64>().unwrap_or(0));
        }
    }
    Ok(max)
}

fn relative_parts(home: &Path, path: &Path) -> Result<Vec<String>, BackupError> {
    if !home.is_absolute() || !path.is_absolute() {
        return Err(failed("home and paths must be absolute"));
    }
    let rel = path.strip_prefix(home).map_err(|_| failed(format!("path is not under the home: {}", path.display())))?;
    let mut parts = Vec::new();
    for component in rel.components() {
        match component {
            Component::Normal(name) => parts.push(name.to_str().ok_or_else(|| failed("non-UTF-8 path"))?.to_owned()),
            _ => return Err(failed(format!("unsupported path: {}", path.display()))),
        }
    }
    if parts.is_empty() {
        return Err(failed("path is the home itself"));
    }
    if parts[0].eq_ignore_ascii_case(".dotskills") {
        return Err(failed("path is inside .dotskills"));
    }
    Ok(parts)
}

/// 쓰기 전에 `paths`(홈 아래의 절대 경로들)의 옛 상태를 새 백업 폴더에 기록한다.
pub fn snapshot(home: &Path, paths: &[PathBuf]) -> Result<Snapshot, BackupError> {
    let home_dir = opener(home).map_err(failed)?;
    let mut entries = Vec::new();
    let mut all_parts: Vec<Vec<String>> = Vec::new();
    for path in paths {
        let parts = relative_parts(home, path)?;
        for other in &all_parts {
            let n = other.len().min(parts.len());
            if overlaps(&other[..n], &parts[..n]) {
                return Err(failed(format!("overlapping paths: {}", path.display())));
            }
        }
        let mut missing = Vec::new();
        for k in 1..parts.len() {
            let prefix = parts[..k].join("/");
            if home_dir.symlink_metadata(&prefix).is_err() {
                missing.push(prefix);
            }
        }
        let before = capture(&home_dir, Path::new(&parts.join("/"))).map_err(|e| failed(format!("{}: {e}", path.display())))?;
        entries.push(Entry { rel: parts.join("/"), parents: missing, before });
        all_parts.push(parts);
    }
    let dotskills = Path::new(".dotskills");
    let made_dotskills = home_dir.symlink_metadata(dotskills).is_err();
    let backups = Path::new(".dotskills/backups");
    if [dotskills, backups].iter().any(|path| home_dir.symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())) { return Err(failed("backup store is a link")); }
    let made_backups = home_dir.symlink_metadata(backups).is_err();
    let create_store = (|| -> io::Result<()> {
        if made_dotskills { private_dir(&home_dir, dotskills)?; }
        if made_backups { private_dir(&home_dir, backups)?; }
        Ok(())
    })();
    if let Err(e) = create_store {
        undo_dirs(&home_dir, made_dotskills, made_backups);
        return Err(failed(e));
    }
    let mut sequence = match max_sequence(&home_dir, backups) {
        Ok(n) => n + 1,
        Err(e) => {
            undo_dirs(&home_dir, made_dotskills, made_backups);
            return Err(failed(e));
        }
    };
    let (id, dir) = loop {
        if sequence > 99_999_999 {
            undo_dirs(&home_dir, made_dotskills, made_backups);
            return Err(failed("backup sequence exhausted"));
        }
        let id = format!("{sequence:08}-{}", chrono::Utc::now().format("%Y%m%dT%H%M%SZ"));
        let dir = backups.join(&id);
        match private_dir(&home_dir, &dir) {
            Ok(()) => break (id, dir),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => sequence += 1,
            Err(e) => {
                undo_dirs(&home_dir, made_dotskills, made_backups);
                return Err(failed(e));
            }
        }
    };
    let blobs = Blobs { dir: dir.join("blobs"), next: 0 };
    let mut snap = Snapshot {
        id,
        home_dir,
        home: home.to_path_buf(),
        dir,
        entries,
        before_json: Vec::new(),
        blobs,
        made_dotskills,
        made_backups,
    };
    if let Err(e) = snap.write_before() {
        snap.discard();
        return Err(failed(e));
    }
    Ok(snap)
}

fn write_manifest(home_dir: &Dir, value: &Value) -> io::Result<()> {
    let id = value.get("id").and_then(Value::as_str).filter(|id| is_id(id)).ok_or_else(|| bad("manifest id"))?;
    let dir = home_dir.open_dir(Path::new(".dotskills/backups").join(id))?;
    let mut tmp = cap_tempfile::TempFile::new(&dir)?;
    #[cfg(unix)] {
        use cap_std::fs::{Permissions, PermissionsExt};
        tmp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    }
    tmp.as_file_mut().write_all(&serde_json::to_vec(value).map_err(io::Error::other)?)?;
    tmp.replace("manifest.json")
}

impl Snapshot {
    /// 새 백업 id (`NNNNNNNN-YYYYMMDDTHHMMSSZ`).
    pub fn id(&self) -> &str {
        &self.id
    }

    fn write_before(&mut self) -> io::Result<()> {
        private_dir(&self.home_dir, &self.blobs.dir)?;
        let mut before_json = Vec::new();
        for entry in &self.entries {
            before_json.push(to_json(&self.home_dir, &entry.before, "b", &mut self.blobs)?);
        }
        self.before_json = before_json;
        let paths: Vec<Value> = self
            .entries
            .iter()
            .zip(&self.before_json)
            .map(|(entry, before)| json!({ "rel": entry.rel, "parents": entry.parents, "before": before, "after": { "t": "none" } }))
            .collect();
        write_manifest(&self.home_dir, &json!({ "format": 1, "id": self.id, "done": false, "restored": false, "paths": paths }))
    }

    fn discard(&self) {
        let _ = remove_any(&self.home_dir, &self.dir);
        undo_dirs(&self.home_dir, self.made_dotskills, self.made_backups);
    }

    /// 쓰기를 마친 뒤 부른다. 바뀐 경로가 없으면 백업을 지우고 `None`, 있으면 `Some(id)`.
    pub fn finish(mut self) -> Result<Option<String>, BackupError> {
        match self.finish_inner() {
            Ok(result) => Ok(result),
            Err(e) => {
                self.discard();
                Err(failed(e))
            }
        }
    }

    fn finish_inner(&mut self) -> io::Result<Option<String>> {
        let mut changed = Vec::new();
        for (index, entry) in self.entries.iter().enumerate() {
            let after = capture(&self.home_dir, Path::new(&entry.rel))?;
            if after != entry.before {
                changed.push((index, after));
            }
        }
        if changed.is_empty() {
            self.discard();
            return Ok(None);
        }
        let kept: Vec<usize> = changed.iter().map(|(index, _)| *index).collect();
        for (index, before) in self.before_json.iter().enumerate() {
            if !kept.contains(&index) {
                let mut names = Vec::new();
                blob_names(before, &mut names);
                for name in names {
                    let _ = self.home_dir.remove_file(self.blobs.dir.join(name));
                }
            }
        }
        let mut paths = Vec::new();
        for (index, after) in &changed {
            let after_json = to_json(&self.home_dir, after, "a", &mut self.blobs)?;
            let entry = &self.entries[*index];
            paths.push(json!({ "rel": entry.rel, "parents": entry.parents, "before": self.before_json[*index], "after": after_json }));
        }
        write_manifest(&self.home_dir, &json!({ "format": 1, "id": self.id, "done": true, "restored": false, "paths": paths }))?;
        Ok(Some(self.id.clone()))
    }

    /// 쓰기를 하지 않았거나 되돌렸을 때 부른다: 백업 폴더를 지운다.
    pub fn abort(self) {
        self.discard();
    }

    /// 쓰다가 실패해 되돌린 뒤 부른다(ds11c1 2회차). `restored == true`(되돌림이 모두 성공)면 `abort` 와 같고 `None`.
    /// `false`(되돌림이 하나라도 실패)면 백업 폴더(와 `.dotskills`·`backups`)를 그대로 두고 `Some(백업 폴더 경로)`:
    /// `backups_dir(home).join(id)`. 이 백업은 끝나지 않은 채 남으므로 `restore` 는 `restore-failed` 다(수동 복구용).
    pub fn abort_if(self, restored: bool) -> Option<PathBuf> {
        if restored { self.discard(); None } else { Some(backups_dir(&self.home).join(&self.id)) }
    }
}


fn safe_rel(rel: &str) -> bool {
    !rel.is_empty() && rel.split('/').all(|p| !p.is_empty() && p != "." && p != ".." && !p.contains('\\') && !p.contains(':'))
}

mod restore;
pub use restore::restore;
