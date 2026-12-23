pub mod settings_edit;
pub mod skills;
// `dotskills apply --host claude` 의 본체: 정본(active.json)에 맞춰 ~/.claude 를 고친다(쓰기).
// ds11c1: 쓰기가 있을 때 `backup::snapshot` 으로 옛 상태를 남기고 `finish` 로 마무리한다. `apply --restore <id>` 도 여기서 받는다.
use crate::active::Active;
use crate::host::Homes;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default)]
pub struct ApplyOpt {
    /// true 면 아무것도 쓰지 않고(잠금·백업·폴더 만들기 포함) 계획만 만든다.
    pub dry_run: bool,
    /// 시험용 주입 지점(failpoint): `(지점 이름, home)` 으로 호출된다. 이 함수가 파일을 바꾸면 apply 는
    /// "읽은 뒤 바뀜"·"쓴 뒤 바뀜"을 감지해야 한다(명세 "검사 후 사용"). 지점 이름은 명세 표 그대로다.
    pub failpoint: Option<fn(&str, &Path)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApplyReport {
    /// 새 백업 id(쓴 것이 있을 때만). dry-run 이거나 변화 0 이면 None.
    pub backup: Option<String>,
    /// 동작 목록(접두어 `apply `/`plan ` 없이, 명세 "출력"의 동사 줄). 실행 순서.
    pub actions: Vec<String>,
    /// apply 뒤에도 남은 차이(`check` 의 사람이 읽는 줄과 같은 글자: `missing claude:x` …). 비면 일치.
    pub remaining: Vec<String>,
    /// `skill_list_tokens(<home>/.claude/skills)` (dry-run 이면 0).
    pub tokens: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApplyError {
    pub code: &'static str,
    pub message: String,
}

impl std::fmt::Display for ApplyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ApplyError {}

/// 쓰기가 닿을 수 있는 경로들(백업 대상): 바뀔 settings.json · 설치·갱신 목적지 · 옮길 폴더 · (옮길 폴더가 있으면) 보관 폴더 통째.
fn backup_paths(settings_path: &Path, settings_changes: bool, plan: &skills::SkillPlan) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if settings_changes { paths.push(settings_path.to_path_buf()); }
    let mut archives = false;
    for step in &plan.steps {
        match step {
            skills::SkillStep::Install { dest, .. } | skills::SkillStep::Update { dest, .. } => paths.push(dest.clone()),
            skills::SkillStep::Archive { from, .. } => { paths.push(from.clone()); archives = true; }
        }
    }
    if archives { paths.push(plan.archive_dir.clone()); }
    paths
}

fn absolute(path: &Path) -> std::io::Result<PathBuf> {
    let path = if path.is_absolute() { path.to_path_buf() } else { std::env::current_dir()?.join(path) };
    let mut out = PathBuf::new();
    for part in path.components() {
        match part { std::path::Component::ParentDir => { out.pop(); }, std::path::Component::CurDir => {}, other => out.push(other.as_os_str()) }
    }
    Ok(out)
}

/// 정본에 맞춰 Claude 설정과 스킬을 적용한다.
pub fn apply_claude(active: &Active, homes: &Homes, opt: &ApplyOpt) -> Result<ApplyReport, ApplyError> {
    use std::collections::BTreeSet;
    let settings_path = homes.home.join(".claude/settings.json");
    let original = settings_edit::read_settings(&settings_path)?;
    let canon = skills::enabled_lowercase(active);
    let mut dirs = BTreeSet::new();
    let skills_dir = homes.home.join(".claude/skills");
    match std::fs::read_dir(&skills_dir) {
        Ok(entries) => for entry in entries {
            let entry = entry.map_err(|e| ApplyError { code: "apply-failed", message: e.to_string() })?;
            if entry.path().is_dir() {
                let name = entry.file_name().to_string_lossy().to_lowercase();
                if !name.starts_with('.') { dirs.insert(name); }
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(ApplyError { code: "apply-failed", message: e.to_string() }),
    }
    let home = homes.home.to_string_lossy();
    let input = settings_edit::PlanInput { canon: &canon, home: &home, base_hooks: &active.base_hooks, skill_dirs: &dirs };
    let settings = settings_edit::plan_settings(original.as_deref(), &input)?;
    if settings.new_bytes.is_some() && std::fs::symlink_metadata(&settings_path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(ApplyError { code: "settings-is-link", message: format!("settings is a link: {}", settings_path.display()) });
    }
    read_claude_state(&homes.home)?;
    let plan = skills::plan_skills(&homes.repo, &homes.home, &skills::install_specs(active), &canon)
        .map_err(|e| ApplyError { code: e.code, message: if e.diff.is_empty() { e.message } else { format!("{}\n{}", e.message, e.diff.join("\n")) } })?;
    let mut actions = settings.actions;
    actions.extend(plan.actions.iter().cloned());
    if opt.dry_run { return Ok(ApplyReport { backup: None, actions, remaining: vec![], tokens: 0 }); }
    // 쓰기가 있을 때만 백업을 만든다(첫 쓰기 전).
    let write_paths = backup_paths(&settings_path, settings.new_bytes.is_some(), &plan);
    let snapshot = if write_paths.is_empty() { None } else {
        let home = absolute(&homes.home).map_err(|e| ApplyError { code: "apply-failed", message: e.to_string() })?;
        let paths = write_paths.iter().map(|p| absolute(p)).collect::<std::io::Result<Vec<_>>>().map_err(|e| ApplyError { code: "apply-failed", message: e.to_string() })?;
        Some(crate::backup::snapshot(&home, &paths).map_err(|e| ApplyError { code: "apply-failed", message: e.to_string() })?)
    };
    let mut rollback_ok = true;
    let outcome = (|| -> Result<Vec<String>, ApplyError> {
        if let Some(bytes) = &settings.new_bytes { settings_edit::write_settings_atomic(&settings_path, bytes)?; }
        let execution = match skills::run_plan(&plan, None) {
            Ok(run) => run,
            Err(mut e) => {
                if e.message.contains("; rollback: ") { rollback_ok = false; }
                if settings.new_bytes.is_some() {
                    if let Some(bytes) = &original {
                        if let Err(restore) = settings_edit::write_settings_atomic(&settings_path, bytes) {
                            rollback_ok = false;
                            e.message = format!("{}; settings rollback: {}", e.message, restore.message);
                        }
                    }
                }
                return Err(e);
            }
        };
        let remaining = match claude_drift(active, homes) {
            Ok(remaining) => remaining,
            Err(mut error) => {
                if let Err(rollback) = skills::rollback(execution) {
                    rollback_ok = false;
                    error.message = format!("{}; skills rollback: {}", error.message, rollback.message);
                }
                if settings.new_bytes.is_some() {
                    if let Some(bytes) = &original {
                        if let Err(rollback) = settings_edit::write_settings_atomic(&settings_path, bytes) {
                            rollback_ok = false;
                            error.message = format!("{}; settings rollback: {}", error.message, rollback.message);
                        }
                    }
                }
                return Err(error);
            }
        };
        skills::commit(execution);
        Ok(remaining)
    })();
    match outcome {
        Ok(remaining) => {
            let backup = match snapshot {
                Some(snapshot) => snapshot.finish().map_err(|e| ApplyError { code: "apply-failed", message: format!("backup: {e}") })?,
                None => None,
            };
            Ok(ApplyReport { backup, actions, remaining, tokens: skill_list_tokens(&skills_dir) })
        }
        Err(e) => {
            Err(settle_backup(snapshot, e, rollback_ok))
        }
    }
}

/// 쓰다가 실패한 apply 의 마무리(ds11c1 2회차): `rollback_ok`(되돌림이 모두 성공)면 백업을 지우고 `error` 를 그대로 돌려준다.
/// 아니면 백업을 남기고(`Snapshot::abort_if(false)`) 코드는 그대로, 메시지 끝(같은 줄)에 `backup kept <id>` 와 백업 폴더 경로를 덧붙인다.
/// 백업이 없던 apply(`None`)는 `error` 를 그대로 돌려준다. `apply_claude` 의 오류 경로가 이 함수를 쓴다.
pub fn settle_backup(snapshot: Option<crate::backup::Snapshot>, mut error: ApplyError, rollback_ok: bool) -> ApplyError {
    if let Some(snapshot) = snapshot {
        let id = snapshot.id().to_owned();
        if let Some(path) = snapshot.abort_if(rollback_ok) {
            let index = error.message.find('\n').unwrap_or(error.message.len());
            error.message.insert_str(index, &format!("; backup kept {id} at {}", path.display()));
        }
    }
    error
}

fn read_claude_state(home: &Path) -> Result<crate::host::HostState, ApplyError> {
    use crate::host::HostReader;
    let state = crate::host::claude::Claude.enabled(home);
    if let Some(message) = &state.error {
        return Err(ApplyError { code: "host-unreadable", message: message.clone() });
    }
    Ok(state)
}

fn claude_drift(active: &Active, homes: &Homes) -> Result<Vec<String>, ApplyError> {
    let state = read_claude_state(&homes.home)?;
    let expected = skills::enabled_lowercase(active);
    let mut extra = Vec::new();
    let mut missing = Vec::new();
    let mut disabled = Vec::new();
    let mut versions = Vec::new();
    for name in state.on.keys() {
        if !expected.contains(name) { extra.push(format!("extra claude:{name}")); }
    }
    for name in expected {
        let Some((_, skill)) = active.skills.iter().find(|(key, _)| key.to_lowercase() == name) else { continue };
        if !skill.hosts.keys().any(|h| h.eq_ignore_ascii_case("claude")) { continue; }
        if let Some(have) = state.on.get(&name) {
            if let Some(want) = crate::host::version(&homes.repo.join(&skill.source)).filter(|_| skill.source.starts_with("skills/") || skill.source.starts_with("plugins/")) {
                let have = have.as_deref().unwrap_or("unknown");
                if want != have { versions.push(format!("version-mismatch claude:{name} want={want} have={have}")); }
            }
        } else if state.off.contains(&name) { disabled.push(format!("disabled claude:{name}")); }
        else { missing.push(format!("missing claude:{name}")); }
    }
    extra.extend(missing); extra.extend(disabled); extra.extend(versions); Ok(extra)
}

/// 스킬 목록의 대략적인 토큰 수를 센다.
pub fn skill_list_tokens(skills_dir: &Path) -> usize {
    let mut bytes = 0;
    if let Ok(entries) = std::fs::read_dir(skills_dir) {
        for entry in entries.flatten() {
            if entry.path().is_dir() && !entry.file_name().to_string_lossy().starts_with('.') {
                if let Ok(text) = std::fs::read(entry.path().join("SKILL.md")) { bytes += text.len(); }
            }
        }
    }
    bytes.div_ceil(4)
}

/// `apply --restore <id>` 의 본체: `backup::restore` 를 부르고 `restore <id>` + `restored <상대경로>` 줄을 낸다. 종료 코드를 돌려준다.
/// 거절(`restore-*`)은 stderr `error[<code>]: <첫 줄>` 과 종료 1, stdout 은 비어 있다.
pub fn run_restore(home: &Path, id: &str) -> i32 {
    match crate::backup::restore(home, id) {
        Ok(paths) => {
            println!("restore {id}");
            for path in &paths { println!("restored {path}"); }
            0
        }
        Err(e) => {
            eprintln!("error[{}]: {}", e.code, e.message.lines().next().unwrap_or(""));
            1
        }
    }
}

/// `apply` 뒤의 인자를 해석하고 결과를 출력한다.
pub fn run(args: &[String]) -> i32 {
    let mut repo = PathBuf::from(".");
    let mut home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    let mut local = None;
    let mut now = chrono::Utc::now();
    let mut dry_run = false;
    let mut restore: Option<String> = None;
    let mut seen = std::collections::BTreeSet::new();
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if !seen.insert(arg.as_str()) { eprintln!("error[usage]: duplicate option"); return 2; }
        if arg == "--dry-run" { dry_run = true; continue; }
        if !matches!(arg.as_str(), "--host" | "--repo" | "--home" | "--local" | "--now" | "--restore") {
            eprintln!("error[usage]: unknown option"); return 2;
        }
        let Some(value) = iter.next().filter(|v| !v.starts_with("--")) else { eprintln!("error[usage]: missing value"); return 2; };
        match arg.as_str() {
            "--host" if value != "claude" => { eprintln!("error[usage]: unsupported host"); return 2; },
            "--repo" => repo = value.into(),
            "--home" => home = Some(value.into()),
            "--restore" => restore = Some(value.clone()),
            "--local" => local = Some(PathBuf::from(value)),
            "--now" => match chrono::DateTime::parse_from_rfc3339(value) {
                Ok(t) => now = t.with_timezone(&chrono::Utc),
                Err(_) => { eprintln!("error[usage]: invalid time"); return 2; }
            },
            _ => (),
        }
    }
    if restore.is_some() && ["--dry-run", "--host", "--repo", "--local", "--now"].iter().any(|option| seen.contains(option)) {
        eprintln!("error[usage]: --restore cannot be combined with other options except --home"); return 2;
    }
    let Some(home) = home.filter(|p| !p.as_os_str().is_empty() && p.is_dir()) else { eprintln!("error[home-missing]: home directory not found"); return 2; };
    if let Some(id) = restore { return run_restore(&home, &id); }
    let active = match crate::active::load(&repo, local.as_deref(), now) {
        Ok(v) => v,
        Err(e) => { eprintln!("error[{}]: {}", e.code(), e.message); return 2; }
    };
    let report = match apply_claude(&active, &Homes::new(home, repo), &ApplyOpt { dry_run, failpoint: None }) {
        Ok(r) => r,
        Err(e) => {
            let mut lines = e.message.lines();
            let message = lines.next().unwrap_or("");
            for line in lines { println!("{line}"); }
            eprintln!("error[{}]: {message}", e.code);
            return if e.code == "host-unreadable" { 2 } else { 1 };
        }
    };
    if let Some(id) = &report.backup { println!("backup {id}"); }
    for action in &report.actions { println!("{} {action}", if dry_run { "plan" } else { "apply" }); }
    if dry_run { if report.actions.is_empty() { println!("nochange"); } return 0; }
    println!("tokens claude {}", report.tokens);
    for drift in &report.remaining { println!("remaining {drift}"); }
    if !report.remaining.is_empty() { eprintln!("error[drift-remains]: differences remain"); return 1; }
    println!("{}", if report.actions.is_empty() { "nochange" } else { "ok" });
    0
}
