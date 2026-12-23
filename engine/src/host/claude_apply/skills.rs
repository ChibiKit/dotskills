// 호스트별 스킬 설치·갱신·보관 라이브러리.
// settings.json 은 다루지 않는다(ds11a1).
// ds11a3 이 `install_specs` → `plan_skills` → `run_plan` → (`commit` | `rollback`) 순서로 불러 쓴다.
// 이 모듈은 환경 변수(HOME·USERPROFILE·TEMP·TMP 등)를 읽지 않고 `std::env::temp_dir` 도 쓰지 않는다.
// 임시 이동 폴더가 필요하면 `<home>/<host_dir>/` 바로 아래(같은 볼륨)에 `.dotskills-tmp-` 로 시작하는 이름으로 만들고,
// 끝나면(성공·실패·되돌림 모두) 반드시 없앤다.
use crate::active::Active;
use crate::host::claude_apply::ApplyError;
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::fs;
use std::path::{Path, PathBuf};

/// 어느 깊이에서나 제외하는 폴더 이름(같은 이름의 파일도 제외한다).
pub const EXCLUDED_DIRS: [&str; 8] = [
    ".git",
    "node_modules",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".venv",
    ".cache",
];

/// 어느 깊이에서나 제외하는 파일 이름(같은 이름의 폴더도 제외한다).
pub const EXCLUDED_FILES: [&str; 9] = [
    ".DS_Store",
    "Thumbs.db",
    ".skill-index.json",
    ".skill-sync.json",
    ".skill-sync.json.lock",
    ".in_use",
    ".dotskills.json",
    ".dotskills-verdict.json",
    ".archive-manifest.json",
];

/// 스킬 폴더 바로 아래(깊이 1)의 **폴더**일 때만 제외하는 이름. 같은 이름의 파일, 깊이 2 이하의 같은 이름 폴더는 포함한다.
pub const ROOT_EXCLUDED_DIRS: [&str; 2] = ["tests", "reviews"];

/// 비교 트리: 스킬 폴더 안 **일반 파일**만, 키 = `/` 로 이은 상대 경로, 값 = 파일 바이트(줄 끝·BOM 등 어떤 정규화도 없다).
/// 키는 UTF-8 바이트 순으로 정렬된다(`BTreeMap<String, _>` 의 순서). 빈 폴더는 트리에 없다.
pub type CompareTree = BTreeMap<String, Vec<u8>>;


/// 설치 대상 한 건(`active.skills.<n>` 중 `hosts.<host> == "skills-dir"` 인 것).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillSpec {
    /// 정본 이름 `n`(그대로, 대소문자 보존).
    pub name: String,
    /// `active.skills.<n>.source` 원문(저장소 기준 상대 경로여야 한다).
    pub source: String,
}

/// 계획의 한 단계. `SkillPlan::steps[i]` 는 `SkillPlan::actions[i]` 와 짝이다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SkillStep {
    /// 목적지가 없다. `source_tree` = 계획 때 읽은 소스 비교 트리.
    Install {
        name: String,
        source: PathBuf,
        dest: PathBuf,
        source_tree: CompareTree,
    },
    /// 목적지가 있고 내용이 다르며 목적지 버전 < 소스 버전. `dest_tree` = 계획 때 읽은 목적지 비교 트리.
    Update {
        name: String,
        source: PathBuf,
        dest: PathBuf,
        source_tree: CompareTree,
        dest_tree: CompareTree,
    },
    /// `from`(스킬 폴더의 직계 항목; 링크일 수 있다) 을 `to`(= `archive_dir/archive_name`) 로 옮긴다.
    Archive {
        folder: String,
        from: PathBuf,
        to: PathBuf,
        archive_name: String,
        /// 계획 때 `from` 이 정션·심볼릭 링크였는가.
        is_link: bool,
    },
}

/// 쓰기 전 계획. 실행 순서 = `actions` 순서(설치·갱신 이름 순 → 보관 폴더 이름 바이트 순).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillPlan {
    /// 동작 줄 몸통(`apply `/`plan ` 접두어 없음): `install-skill <이름>` · `update-skill <이름>` ·
    /// `archive-skill <폴더>` · `archive-skill <폴더> as <보관 이름>`.
    pub actions: Vec<String>,
    pub steps: Vec<SkillStep>,
    /// `<home>/<host_dir>/skills`
    pub skills_dir: PathBuf,
    /// `<home>/<host_dir>/skills-archive`
    pub archive_dir: PathBuf,
    modes: BTreeMap<PathBuf, (ModeMap, Option<ModeMap>)>,
}

/// 계획 오류(쓰기 전). `code` 에는 `host-dir-invalid`, `source-missing`, `source-invalid`, `dest-is-link`,
/// `archive-name-too-long`, `local-modification` 등이 있다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillPlanError {
    pub code: &'static str,
    pub message: String,
    /// `local-modification` 일 때만 채운다: stdout 에 낼 `diff <스킬> <기호> <상대경로>` 줄들. 그 밖의 코드는 빈 목록.
    pub diff: Vec<String>,
}

impl std::fmt::Display for SkillPlanError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for SkillPlanError {}

impl From<SkillPlanError> for ApplyError {
    fn from(e: SkillPlanError) -> ApplyError {
        ApplyError {
            code: e.code,
            message: e.message,
        }
    }
}

/// 실행이 끝난 뒤의 값. 되돌림에 필요한 모든 것(옮겨 둔 옛 폴더 등)을 쥐고 있다.
/// `commit` 이나 `rollback` 으로 끝내야 하며, 어느 쪽도 부르지 않고 버리면(drop) `commit` 과 같다.
/// 내부 필드는 구현이 자유롭게 바꿀 수 있다.
#[derive(Debug)]
pub struct SkillRun {
    undo: Vec<Undo>,
    created: Vec<PathBuf>,
    temp: Option<PathBuf>,
    finished: bool,
    preserve_temp: bool,
}

#[derive(Debug)]
enum Undo { Installed(PathBuf), Updated(PathBuf, PathBuf), Archived(PathBuf, PathBuf) }

impl Drop for SkillRun {
    fn drop(&mut self) {
        if !self.finished { self.cleanup(); }
    }
}

/// `active.skills` 에서 `hosts.claude == "skills-dir"` 인 항목만 `n` 키 순서(UTF-8 바이트 순)로 뽑는다.
pub fn install_specs(active: &Active) -> Vec<SkillSpec> {
    install_specs_for(active, "claude")
}

/// `active.skills` 에서 `hosts.<host> == "skills-dir"` 인 항목만 이름 UTF-8 바이트 순으로 뽑는다.
/// `host` 는 `"claude"` 또는 `"codex"` 다. 그 밖의 문자열(빈 문자열·다른 대소문자·모르는 호스트)은 빈 목록이다.
/// `install_specs(active)` 는 `install_specs_for(active, "claude")` 와 같은 결과다.
pub fn install_specs_for(active: &Active, host: &str) -> Vec<SkillSpec> {
    if !["claude", "codex"].contains(&host) { return Vec::new(); }
    active.skills.iter().filter(|(_, s)| s.hosts.get(host).is_some_and(|v| v == "skills-dir"))
        .map(|(name, s)| SkillSpec { name: name.clone(), source: s.source.clone() }).collect()
}

/// 정본 이름 집합 `E` = `active.enabled()` 의 각 이름을 소문자(`str::to_lowercase`)로 바꾼 집합.
pub fn enabled_lowercase(active: &Active) -> BTreeSet<String> {
    active.enabled().iter().map(|s| s.to_lowercase()).collect()
}

/// `dir` 의 비교 트리를 읽는다(명세 "비교 트리"). 정션·심볼릭 링크 항목은 따라가지 않고 트리에 넣지도 않는다.
/// `dir` 을 읽을 수 없으면 `Err`.
pub fn comparison_tree(dir: &Path) -> io::Result<CompareTree> {
    fn walk(dir: &Path, prefix: &str, tree: &mut CompareTree) -> io::Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name().into_string().map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "non-UTF-8 name"))?;
            if EXCLUDED_DIRS.contains(&name.as_str()) || EXCLUDED_FILES.contains(&name.as_str()) { continue; }
            let ty = entry.file_type()?;
            if ty.is_symlink() { continue; }
            let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            if ty.is_dir() {
                if prefix.is_empty() && ROOT_EXCLUDED_DIRS.contains(&name.as_str()) { continue; }
                walk(&entry.path(), &rel, tree)?;
            } else if ty.is_file() { tree.insert(rel, fs::read(entry.path())?); }
        }
        Ok(())
    }
    let mut tree = CompareTree::new();
    walk(dir, "", &mut tree)?;
    Ok(tree)
}

/// `<skill_dir>/.claude-plugin/plugin.json` 의 `version` 이 문자열이고 `^[0-9]+(\.[0-9]+)*$` (ASCII 숫자) 에 맞으면
/// 그 문자열 그대로, 아니면 `None`(알 수 없음). 파일 없음·읽기 실패·깨진 JSON(BOM 포함)·문자열이 아님·빈 문자열도 `None`.
pub fn version_of(skill_dir: &Path) -> Option<String> {
    let bytes = fs::read(skill_dir.join(".claude-plugin/plugin.json")).ok()?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let version = value.get("version")?.as_str()?;
    valid_version(version).then(|| version.to_owned())
}

fn valid_version(s: &str) -> bool {
    !s.is_empty() && s.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

/// 두 버전 문자열을 마디별 수로 비교한다(모자란 마디는 0, 앞 0 무시, 마디 크기 제한 없음).
/// 어느 한쪽이라도 `^[0-9]+(\.[0-9]+)*$` 에 맞지 않으면 `None`.
pub fn compare_versions(a: &str, b: &str) -> Option<Ordering> {
    if !valid_version(a) || !valid_version(b) { return None; }
    let mut a = a.split('.'); let mut b = b.split('.');
    loop {
        let (x, y) = (a.next(), b.next());
        if x.is_none() && y.is_none() { return Some(Ordering::Equal); }
        let x = x.unwrap_or("0").trim_start_matches('0');
        let y = y.unwrap_or("0").trim_start_matches('0');
        let cmp = x.len().cmp(&y.len()).then_with(|| x.cmp(y));
        if cmp != Ordering::Equal { return Some(cmp); }
    }
}

fn plan_error(code: &'static str, name: &str) -> SkillPlanError {
    SkillPlanError { code, message: name.to_owned(), diff: Vec::new() }
}
fn valid_source(s: &str) -> bool {
    if s.is_empty() || s.starts_with('/') || s.starts_with("marketplace:") || s.contains('\\') { return false; }
    if s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && s.as_bytes().get(1) == Some(&b':') { return false; }
    s.split('/').all(|p| !p.is_empty() && p != "." && p != "..")
}
fn exists(path: &Path) -> bool { fs::symlink_metadata(path).is_ok() }
fn is_link(path: &Path) -> bool { fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) }
fn dirs(path: &Path) -> io::Result<Vec<(String, PathBuf)>> {
    let entries = match fs::read_dir(path) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut v = Vec::new();
    for entry in entries {
        let entry = entry?;
        let meta = match fs::metadata(entry.path()) {
            Ok(meta) => meta,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        };
        if meta.is_dir() {
            if let Ok(name) = entry.file_name().into_string() { v.push((name, entry.path())); }
        }
    }
    v.sort_by(|a,b| a.0.cmp(&b.0)); Ok(v)
}

/// Claude 호스트의 쓰기 전 계획(`plan_skills_in` 의 래퍼; 디스크를 읽기만 한다).
///
/// - `specs`: 설치 대상 후보(`install_specs` 결과; 순서는 상관없다). 소문자 이름이 `enabled` 에 없는 것은 무시한다.
/// - `enabled`: 정본 이름 집합 `E`(이미 소문자).
/// - 목적지 = `<home>/.claude/skills/` 직계 **폴더** 중 `to_lowercase()` 가 이름의 `to_lowercase()` 와 같은 것(정확히 같은 이름이
///   있으면 그것, 없으면 바이트 순 첫째). 없으면 `<skills_dir>/<이름>`. 같은 이름의 **파일**이 있어도 폴더 목적지는 아니므로
///   `install-skill` 로 계획하고 실행에서 실패한다.
/// - 보관 대상 = 직계 항목 중 `fs::metadata`(링크를 따라감)가 폴더이고 이름이 `.` 로 시작하지 않으며 소문자 이름이 `enabled` 에
///   없는 것(끊어진 링크·파일은 제외). 보관 이름 충돌은 `symlink_metadata` 로 본다(파일·링크도 센다).
/// - 오류 우선순위(앞이 이긴다): `source-invalid`(모든 스킬, 이름 순) → `source-missing` → `dest-is-link` →
///   `archive-name-too-long` → `local-modification`(막힌 스킬을 모두 모아 한 번에).
pub fn plan_skills(repo: &Path, home: &Path, specs: &[SkillSpec], enabled: &BTreeSet<String>) -> Result<SkillPlan, SkillPlanError> {
    plan_skills_in(repo, home, ".claude", specs, enabled)
}
/// 쓰기 전 계획을 홈 아래 호스트 폴더 이름을 받아 세운다(`plan_skills` 의 일반화).
///
/// - `host_dir` 은 `".claude"` 또는 `".codex"` **정확히** 둘만 받는다. 그 밖(빈 문자열·`..`·절대 경로·`/` 포함·대문자 등)은
///   디스크를 읽기 전에 `SkillPlanError { code: "host-dir-invalid", .. }` 다.
/// - 스킬 폴더 `<home>/<host_dir>/skills`, 보관 폴더 `<home>/<host_dir>/skills-archive`, 임시 폴더 `<home>/<host_dir>/.dotskills-tmp-*`
///   (끝나면 성공·실패·되돌림 모두 없앤다). `SkillPlan::skills_dir`·`archive_dir` 은 그 경로다.
/// - 그 밖의 규칙(비교 트리·버전·로컬 수정 정지와 `diff` 줄·오류 우선순위·대소문자 목적지·보관 이름 충돌·전부 아니면 전무)은
///   `plan_skills` 와 완전히 같다. `plan_skills(r, h, s, e)` 는 `plan_skills_in(r, h, ".claude", s, e)` 와 모든 필드가 같은 결과다.
pub fn plan_skills_in(repo: &Path, home: &Path, host_dir: &str, specs: &[SkillSpec], enabled: &BTreeSet<String>) -> Result<SkillPlan, SkillPlanError> {
    if ![".claude", ".codex"].contains(&host_dir) { return Err(plan_error("host-dir-invalid", host_dir)); }
    let skills_dir = home.join(host_dir).join("skills");
    let archive_dir = home.join(host_dir).join("skills-archive");
    let existing = dirs(&skills_dir).map_err(|_| plan_error("skills-dir-unreadable", &skills_dir.to_string_lossy()))?;
    let mut candidates: Vec<_> = specs.iter().filter(|s| enabled.contains(&s.name.to_lowercase())).collect();
    candidates.sort_by(|a,b| a.name.cmp(&b.name));
    for s in &candidates { if !valid_source(&s.source) { return Err(plan_error("source-invalid", &s.name)); } }
    for s in &candidates { if !repo.join(&s.source).is_dir() { return Err(plan_error("source-missing", &s.name)); } }
    let destinations: Vec<_> = candidates.iter().map(|s| {
        let matches: Vec<_> = existing.iter().filter(|(n,_)| n.to_lowercase() == s.name.to_lowercase()).collect();
        matches.iter().find(|(n,_)| n == &s.name).or_else(|| matches.first()).map(|(_,p)| p.clone()).unwrap_or_else(|| skills_dir.join(&s.name))
    }).collect();
    for (s,d) in candidates.iter().zip(&destinations) { if is_link(d) { return Err(plan_error("dest-is-link", &s.name)); } }
    let mut archives = Vec::new(); let mut reserved = BTreeSet::new();
    for (name, from) in &existing {
        if name.starts_with('.') || enabled.contains(&name.to_lowercase()) { continue; }
        let mut target = name.clone(); let mut n = 2;
        while exists(&archive_dir.join(&target)) || reserved.contains(&target) {
            target = format!("{name}.{n}"); n += 1;
            if target.len() > 255 { return Err(plan_error("archive-name-too-long", name)); }
        }
        if target.len() > 255 { return Err(plan_error("archive-name-too-long", name)); }
        reserved.insert(target.clone());
        archives.push((name.clone(), from.clone(), target));
    }
    let mut plan = SkillPlan { actions: Vec::new(), steps: Vec::new(), skills_dir, archive_dir, modes: BTreeMap::new() };
    let mut diff = Vec::new(); let mut blocked = Vec::new();
    for (s, dest) in candidates.iter().zip(destinations) {
        let source = repo.join(&s.source);
        let src = comparison_tree(&source).map_err(|_| plan_error("source-missing", &s.name))?;
        let source_modes = tree_modes(&source, &src).map_err(|_| plan_error("source-missing", &s.name))?;
        if !dest.is_dir() {
            plan.modes.insert(dest.clone(), (source_modes, None));
            plan.actions.push(format!("install-skill {}", s.name));
            plan.steps.push(SkillStep::Install { name: s.name.clone(), source, dest, source_tree: src });
            continue;
        }
        let dst = comparison_tree(&dest).map_err(|_| plan_error("local-modification", &s.name))?;
        let dest_modes = tree_modes(&dest, &dst).map_err(|_| plan_error("local-modification", &s.name))?;
        if src == dst {
            if source_modes != dest_modes {
                plan.modes.insert(dest.clone(), (source_modes, Some(dest_modes)));
                plan.actions.push(format!("update-skill {}", s.name));
                plan.steps.push(SkillStep::Update { name: s.name.clone(), source, dest, source_tree: src, dest_tree: dst });
            }
            continue;
        }
        let version_order = version_of(&dest).zip(version_of(&source)).and_then(|(a,b)| compare_versions(&a,&b));
        if version_order == Some(Ordering::Less) {
            plan.modes.insert(dest.clone(), (source_modes, Some(dest_modes)));
            plan.actions.push(format!("update-skill {}", s.name));
            plan.steps.push(SkillStep::Update { name: s.name.clone(), source, dest, source_tree: src, dest_tree: dst });
        } else {
            blocked.push(s.name.clone());
            let keys: BTreeSet<_> = src.keys().chain(dst.keys()).collect();
            for key in keys {
                let symbol = match (src.get(key), dst.get(key)) { (Some(a),Some(b)) if a != b => "~", (Some(_),None) => "+", (None,Some(_)) => "-", _ => continue };
                diff.push(format!("diff {} {symbol} {key}", s.name));
            }
        }
    }
    if !blocked.is_empty() { return Err(SkillPlanError { code: "local-modification", message: blocked.join(", "), diff }); }
    for (folder, from, archive_name) in archives {
        let to = plan.archive_dir.join(&archive_name);
        plan.actions.push(if folder == archive_name { format!("archive-skill {folder}") } else { format!("archive-skill {folder} as {archive_name}") });
        let link = is_link(&from);
        plan.steps.push(SkillStep::Archive { folder, from, to, archive_name, is_link: link });
    }
    Ok(plan)
}
fn failed(message: impl ToString) -> ApplyError { ApplyError { code: "apply-failed", message: message.to_string() } }
fn problem(message: &str) -> io::Error { io::Error::other(message) }
fn ensure_dir(path: &Path, created: &mut Vec<PathBuf>) -> io::Result<()> {
    if path.is_dir() { return Ok(()); }
    if exists(path) { return Err(problem("directory obstructed")); }
    if let Some(parent) = path.parent() { ensure_dir(parent, created)?; }
    fs::create_dir(path)?; created.push(path.to_path_buf()); Ok(())
}
type ModeMap = BTreeMap<PathBuf, u32>;

#[cfg(unix)]
fn tree_modes(dir: &Path, tree: &CompareTree) -> io::Result<BTreeMap<PathBuf, u32>> {
    use std::os::unix::fs::PermissionsExt;
    let mut paths = BTreeSet::new();
    paths.insert(PathBuf::new());
    for rel in tree.keys() {
        let mut path = Path::new(rel);
        loop {
            paths.insert(path.to_path_buf());
            match path.parent() { Some(parent) if !parent.as_os_str().is_empty() => path = parent, _ => break }
        }
    }
    paths.into_iter().map(|path| {
        let meta = fs::symlink_metadata(dir.join(&path))?;
        if meta.file_type().is_symlink() { return Err(problem("tree changed")); }
        Ok((path, meta.permissions().mode() & 0o777))
    }).collect()
}

#[cfg(not(unix))]
fn tree_modes(_dir: &Path, _tree: &CompareTree) -> io::Result<BTreeMap<PathBuf, u32>> {
    Ok(BTreeMap::new())
}

fn private_dir(path: &Path, fault: Option<FaultHook<'_>>) -> io::Result<()> {
    #[cfg(unix)] {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        fs::DirBuilder::new().mode(0o700).create(path)?;
        let result = invoke_fault(fault, "chmod-new-dir", path)
            .and_then(|_| fs::set_permissions(path, fs::Permissions::from_mode(0o700)));
        if result.is_err() { let _ = fs::remove_dir(path); }
        result
    }
    #[cfg(not(unix))] { let _ = fault; fs::create_dir(path) }
}

fn private_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    #[cfg(unix)] {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut file = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)?;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(bytes)
    }
    #[cfg(not(unix))] { fs::write(path, bytes) }
}

fn write_tree(dir: &Path, tree: &CompareTree, modes: &ModeMap, fault: Option<FaultHook<'_>>) -> io::Result<()> {
    let mut dirs = BTreeSet::new();
    for rel in tree.keys() {
        let mut parent = Path::new(rel).parent();
        while let Some(p) = parent {
            if p.as_os_str().is_empty() { break; }
            dirs.insert(p.to_path_buf());
            parent = p.parent();
        }
    }
    for rel in dirs { private_dir(&dir.join(rel), fault)?; }
    for (rel, bytes) in tree { private_file(&dir.join(rel), bytes)?; }
    #[cfg(unix)] {
        use std::os::unix::fs::PermissionsExt;
        for (rel, mode) in modes.iter().rev() {
            if !rel.as_os_str().is_empty() {
                fs::set_permissions(dir.join(rel), fs::Permissions::from_mode(*mode))?;
            }
        }
    }
    #[cfg(not(unix))]
    let _ = modes;
    Ok(())
}
fn finish_root(dir: &Path, modes: &ModeMap) -> io::Result<()> {
    #[cfg(unix)] {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(*modes.get(Path::new("")).ok_or_else(|| problem("missing root mode"))?))?;
    }
    #[cfg(not(unix))]
    let _ = (dir, modes);
    Ok(())
}
#[derive(Debug)]
struct StrandedCopy { path: PathBuf, detail: String }
impl std::fmt::Display for StrandedCopy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.path.display(), self.detail)
    }
}
impl std::error::Error for StrandedCopy {}

#[cfg(unix)]
fn invoke_fault(fault: Option<FaultHook<'_>>, name: &str, path: &Path) -> io::Result<()> {
    match fault { Some(f) => f(name, path), None => Ok(()) }
}

// Moving a directory across parents on Unix requires write permission on its root.
fn rename_preserving_mode(from: &Path, to: &Path, fault: Option<FaultHook<'_>>) -> io::Result<()> {
    #[cfg(unix)] {
        use std::os::unix::fs::PermissionsExt;
        let meta = fs::symlink_metadata(from)?;
        if meta.is_dir() && !meta.file_type().is_symlink() {
            let mode = meta.permissions().mode();
            if mode & 0o200 == 0 {
                fs::set_permissions(from, fs::Permissions::from_mode(mode | 0o200))?;
                if let Err(error) = fs::rename(from, to) {
                    return match fs::set_permissions(from, fs::Permissions::from_mode(mode)) {
                        Ok(()) => Err(error),
                        Err(restore) => Err(io::Error::other(format!("rename: {error}; restore permissions: {restore}"))),
                    };
                }
                if let Err(error) = invoke_fault(fault, "chmod-moved", to).and_then(|_| fs::set_permissions(to, fs::Permissions::from_mode(mode))) {
                    if let Err(restore) = invoke_fault(fault, "undo-move", to).and_then(|_| fs::rename(to, from)) {
                        return Err(io::Error::other(StrandedCopy { path: to.to_path_buf(), detail: format!("restore permissions: {error}; undo rename: {restore}") }));
                    }
                    return match fs::set_permissions(from, fs::Permissions::from_mode(mode)) {
                        Ok(()) => Err(error),
                        Err(restore) => Err(io::Error::other(StrandedCopy { path: from.to_path_buf(), detail: format!("restore permissions: {error}; restore original: {restore}") })),
                    };
                }
                return Ok(());
            }
        }
    }
    #[cfg(not(unix))]
    let _ = fault;
    fs::rename(from, to)
}
#[cfg_attr(windows, allow(clippy::permissions_set_readonly_false))]
fn remove_owned(path: &Path) -> io::Result<()> {
    let meta = match fs::symlink_metadata(path) { Ok(m) => m, Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()), Err(e) => return Err(e) };
    if meta.file_type().is_symlink() {
        #[cfg(windows)] { return fs::remove_dir(path).or_else(|_| fs::remove_file(path)); }
        #[cfg(not(windows))] { return fs::remove_file(path); }
    }
    if meta.is_dir() {
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(meta.permissions().mode() | 0o700))?;
        }
        for e in fs::read_dir(path)? { remove_owned(&e?.path())?; }
        fs::remove_dir(path)
    } else {
        #[cfg(windows)] { let mut permissions = meta.permissions(); if permissions.readonly() { permissions.set_readonly(false); fs::set_permissions(path, permissions)?; } }
        fs::remove_file(path)
    }
}
#[cfg(windows)]
fn verify_readable(dir: &Path) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?; let ty = entry.file_type()?;
        if ty.is_dir() && !ty.is_symlink() { verify_readable(&entry.path())?; }
        else if ty.is_file() { fs::File::open(entry.path())?; }
    }
    Ok(())
}
impl SkillRun {
    fn cleanup(&mut self) {
        if let Some(temp) = &self.temp { let _ = remove_owned(temp); }
        self.finished = true;
    }
    fn revert(&mut self, fault: Option<FaultHook<'_>>) -> io::Result<()> {
        let mut failure = None;
        while let Some(undo) = self.undo.pop() {
            let result = match undo {
                Undo::Installed(dest) => remove_owned(&dest),
                Undo::Updated(dest, backup) => remove_owned(&dest).and_then(|_| rename_preserving_mode(&backup, &dest, fault)),
                Undo::Archived(from, to) => {
                    let vacant = match fs::symlink_metadata(&from) {
                        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
                        Err(e) => Err(e),
                        Ok(_) => Err(io::Error::new(io::ErrorKind::AlreadyExists, "original path occupied")),
                    };
                    vacant.and_then(|_| rename_preserving_mode(&to, &from, fault)).map_err(|e| io::Error::other(format!("{}: {e}", to.display())))
                },
            };
            if let Err(e) = result { if failure.is_none() { failure = Some(e); } }
        }
        if failure.is_none() && !self.preserve_temp {
            if let Some(temp) = &self.temp { if let Err(e) = remove_owned(temp) { failure = Some(e); } }
        }
        for dir in self.created.iter().rev() { let _ = fs::remove_dir(dir); }
        self.finished = true;
        match failure {
            Some(e) => Err(io::Error::other(format!("rollback: {e}; temporary directory: {}", self.temp.as_ref().map_or_else(|| "없음".to_owned(), |p| p.display().to_string())))),
            None => Ok(()),
        }
    }
    fn staging_dir(&mut self, claude: &Path, fault: Option<FaultHook<'_>>) -> io::Result<PathBuf> {
        if let Some(p) = &self.temp { return Ok(p.clone()); }
        ensure_dir(claude, &mut self.created)?;
        for n in 0u64.. {
            let p = claude.join(format!(".dotskills-tmp-{n}"));
            match private_dir(&p, fault) {
                Ok(()) => { self.temp = Some(p.clone()); return Ok(p); },
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(problem("temporary directory unavailable"))
    }
}

/// 실행 단계 전후에 호출하는 실패 주입 콜백이다.
pub type Failpoint<'a> = &'a dyn Fn(&str, &Path) -> io::Result<()>;

/// Injects an error immediately before a filesystem operation.
pub type FaultHook<'a> = &'a dyn Fn(&str, &Path) -> io::Result<()>;

/// 계획을 실행한다. 실패하면 완료한 단계를 역순으로 되돌린다.
/// 성공한 실행은 반환값을 확정하거나 되돌릴 수 있다.
pub fn run_plan(plan: &SkillPlan, failpoint: Option<Failpoint<'_>>) -> Result<SkillRun, ApplyError> {
    run_plan_faults(plan, failpoint, None)
}

/// Executes a plan with filesystem fault injection.
pub fn run_plan_faults(plan: &SkillPlan, failpoint: Option<Failpoint<'_>>, fault: Option<FaultHook<'_>>) -> Result<SkillRun, ApplyError> {
    let mut run = SkillRun { undo: Vec::new(), created: Vec::new(), temp: None, finished: false, preserve_temp: false };
    let perform = (|| -> io::Result<()> {
        for step in &plan.steps {
            let (before, after, path, after_path) = match step {
                SkillStep::Install { dest, .. } => ("before-install", "after-install", dest, dest),
                SkillStep::Update { dest, .. } => ("before-update", "after-update", dest, dest),
                SkillStep::Archive { from, to, .. } => ("before-archive", "after-archive", from, to),
            };
            if let Some(f) = failpoint { f(before, path)?; }
            match step {
                SkillStep::Install { source, dest, source_tree, .. } => {
                    if exists(dest) || comparison_tree(source)? != *source_tree { return Err(problem("install changed")); }
                    let (modes, _) = plan.modes.get(dest).ok_or_else(|| problem("missing planned modes"))?;
                    if tree_modes(source, source_tree)? != *modes { return Err(problem("source modes changed")); }
                    ensure_dir(&plan.skills_dir, &mut run.created)?;
                    private_dir(dest, fault)?;
                    run.undo.push(Undo::Installed(dest.clone()));
                    write_tree(dest, source_tree, modes, fault)?;
                    finish_root(dest, modes)?;
                }
                SkillStep::Update { source, dest, source_tree, dest_tree, .. } => {
                    if is_link(dest) || !dest.is_dir() || comparison_tree(dest)? != *dest_tree || comparison_tree(source)? != *source_tree { return Err(problem("update changed")); }
                    let (modes, old_modes) = plan.modes.get(dest).ok_or_else(|| problem("missing planned modes"))?;
                    if tree_modes(source, source_tree)? != *modes || Some(tree_modes(dest, dest_tree)?) != *old_modes { return Err(problem("tree modes changed")); }
                    let host = plan.skills_dir.parent().ok_or_else(|| problem("invalid skills path"))?;
                    let tmp = run.staging_dir(host, fault)?;
                    let index = run.undo.len(); let stage = tmp.join(format!("stage-{index}")); let backup = tmp.join(format!("backup-{index}"));
                    private_dir(&stage, fault)?;
                    write_tree(&stage, source_tree, modes, fault)?;
                    #[cfg(windows)]
                    verify_readable(dest)?;
                    rename_preserving_mode(dest, &backup, fault)?;
                    run.undo.push(Undo::Updated(dest.clone(), backup));
                    fs::rename(stage, dest)?;
                    finish_root(dest, modes)?;
                }
                SkillStep::Archive { from, to, is_link: link, .. } => {
                    if !from.is_dir() || is_link(from) != *link || exists(to) { return Err(problem("archive changed")); }
                    #[cfg(windows)]
                    if !link { verify_readable(from)?; }
                    ensure_dir(&plan.archive_dir, &mut run.created)?;
                    rename_preserving_mode(from, to, fault)?;
                    run.undo.push(Undo::Archived(from.clone(), to.clone()));
                }
            }
            if let Some(f) = failpoint { f(after, after_path)?; }
            match step {
                SkillStep::Install { dest, source_tree, .. } | SkillStep::Update { dest, source_tree, .. } => {
                    let (modes, _) = plan.modes.get(dest).ok_or_else(|| problem("missing planned modes"))?;
                    if is_link(dest) || comparison_tree(dest)? != *source_tree || tree_modes(dest, source_tree)? != *modes { return Err(problem("installed tree changed")); }
                }
                SkillStep::Archive { from, to, .. } => if exists(from) || !exists(to) { return Err(problem("archive result changed")); },
            }
        }
        Ok(())
    })();
    match perform { Ok(()) => Ok(run), Err(e) => { run.preserve_temp = e.get_ref().and_then(|inner| inner.downcast_ref::<StrandedCopy>()).is_some_and(|copy| run.temp.as_ref().is_some_and(|temp| copy.path.starts_with(temp))); let result = run.revert(fault); Err(failed(match result { Ok(()) => e.to_string(), Err(r) => format!("{e}; rollback: {r}") })) } }
}

/// 실행을 확정하고 임시 백업을 정리한다.
pub fn commit(run: SkillRun) { drop(run); }

/// 성공한 실행을 되돌리고 실패 시 오류를 반환한다.
pub fn rollback(run: SkillRun) -> Result<(), ApplyError> { rollback_faults(run, None) }

/// Rolls back a run with filesystem fault injection.
pub fn rollback_faults(mut run: SkillRun, fault: Option<FaultHook<'_>>) -> Result<(), ApplyError> { run.revert(fault).map_err(failed) }
