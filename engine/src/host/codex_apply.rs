// 뼈대(ds12a): Codex 호스트 쓰기 쪽 라이브러리 단위. apply 흐름(스킬 설치·보관, 마켓플레이스 버전 비교, 백업·잠금, 명령줄)은 ds12b 몫이다.
// 규칙의 단일 진실은 `.dualtrack/ds12a/spec.md` 와 `engine/tests/codex_*.rs` 다. 공개 모양은 바꾸지 않는다.
pub mod agents_md;
pub mod file_io;
pub mod toml_edit;

// 뼈대(ds12b2): `apply_codex` 흐름. 본체는 Codex 가 채운다. 규칙의 단일 진실은 `.dualtrack/ds12b2/spec.md` 와
// `engine/tests/apply_codex_*.rs` 다. 공개 모양은 바꾸지 않는다.
use crate::active::Active;
use crate::host::claude_apply::{skills, ApplyError, ApplyOpt, ApplyReport};
use crate::host::{codex::Codex, HostReader, HostState, Homes};
use std::collections::BTreeSet;
use std::path::Path;

/// 정본에 맞춰 Codex 설정(`config.toml` 의 `[plugins]`)·`AGENTS.md` 관리 블록·스킬 폴더를 적용한다.
/// 쓰기 순서는 config.toml → AGENTS.md → 스킬이고, 중간에 실패하면 앞 단계를 되돌린다.
pub fn apply_codex(active: &Active, homes: &Homes, opt: &ApplyOpt) -> Result<ApplyReport, ApplyError> {
    let root = homes.home.join(".codex");
    let config_path = root.join("config.toml");
    let agents_path = root.join("AGENTS.md");
    let config = read_optional(&config_path)?;
    let agents = read_optional(&agents_path)?;
    let expected = skills::enabled_lowercase(active);
    let mut on = BTreeSet::new();
    let mut off = BTreeSet::new();
    for (name, skill) in &active.skills {
        if expected.contains(&name.to_lowercase()) && skill.hosts.get("codex").is_some_and(|v| v == "plugin") {
            if let Some(key) = skill.source.strip_prefix("marketplace:") { on.insert(key.to_owned()); }
        }
    }
    for entry in toml_edit::list_codex_plugins(config.as_deref())? {
        let name = toml_edit::plugin_name_lower(&entry.key);
        let plugin = active.skills.iter().find(|(key, _)| key.to_lowercase() == name)
            .is_some_and(|(_, skill)| skill.hosts.get("codex").is_some_and(|v| v == "plugin"));
        if entry.enabled == Some(true) && (!expected.contains(&name) || !plugin) { off.insert(entry.key); }
    }
    let config_plan = toml_edit::plan_codex_plugins(config.as_deref(), &toml_edit::PluginsInput { on: &on, off: &off })?;
    let agents_plan = agents_md::plan_agents_block(agents.as_deref(), "개발 과제에서는 humanize-korean 을 쓰지 않는다")?;
    read_state(&homes.home)?;
    let plan = skills::plan_skills_in(&homes.repo, &homes.home, ".codex", &skills::install_specs_for(active, "codex"), &expected)
        .map_err(|e| ApplyError { code: e.code, message: if e.diff.is_empty() { e.message } else { format!("{}\n{}", e.message, e.diff.join("\n")) } })?;
    let mut actions: Vec<String> = config_plan.changed_keys.iter().map(|key| format!("{}-plugin {key}", if on.contains(key) { "enable" } else { "disable" })).collect();
    if agents_plan.new_bytes.is_some() { actions.push("update-agents-block".into()); }
    actions.extend(plan.actions.iter().cloned());
    if opt.dry_run { return Ok(ApplyReport { backup: None, actions, remaining: vec![], tokens: 0 }); }
    let created = !root.exists();
    if created { std::fs::create_dir(&root).map_err(write_error)?; }
    let mut config_written = false;
    let mut agents_written = false;
    let result = (|| {
        if let Some(bytes) = &config_plan.new_bytes { file_io::write_codex_file(&config_path, bytes, true)?; config_written = true; }
        if let Some(f) = opt.failpoint { f("codex-before-agents", &homes.home); }
        if let Some(bytes) = &agents_plan.new_bytes { file_io::write_codex_file(&agents_path, bytes, true)?; agents_written = true; }
        if let Some(f) = opt.failpoint { f("codex-before-skills", &homes.home); }
        let run = skills::run_plan(&plan, None)?;
        if let Some(f) = opt.failpoint { f("codex-before-drift", &homes.home); }
        let remaining = match drift(active, homes, &expected) {
            Ok(value) => value,
            Err(mut error) => {
                if let Err(e) = skills::rollback(run) { error.message.push_str(&format!("; rollback: {}", e.message)); }
                return Err(error);
            }
        };
        skills::commit(run);
        Ok(remaining)
    })();
    match result {
        Ok(remaining) => Ok(ApplyReport { backup: None, actions, remaining, tokens: codex_skill_list_tokens(&homes.home) }),
        Err(mut error) => {
            if agents_written { restore(&agents_path, agents.as_deref(), &mut error); }
            if config_written { restore(&config_path, config.as_deref(), &mut error); }
            if created {
                if let Err(e) = std::fs::remove_dir(&root) {
                    if e.kind() != std::io::ErrorKind::NotFound && root.read_dir().is_ok_and(|mut d| d.next().is_none()) { error.message.push_str(&format!("; rollback: {e}")); }
                }
            }
            Err(error)
        }
    }
}

/// `<home>/.codex/skills` 의 대략적인 토큰 수(`claude_apply::skill_list_tokens` 와 같은 계산).
pub fn codex_skill_list_tokens(home: &Path) -> usize {
    crate::host::claude_apply::skill_list_tokens(&home.join(".codex/skills"))
}

fn read_optional(path: &Path) -> Result<Option<Vec<u8>>, ApplyError> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(ApplyError { code: "host-unreadable", message: e.to_string() }),
    }
}

fn write_error(e: std::io::Error) -> ApplyError { ApplyError { code: "write-failed", message: e.to_string() } }

fn restore(path: &Path, original: Option<&[u8]>, error: &mut ApplyError) {
    let result = match original {
        Some(bytes) => file_io::write_codex_file(path, bytes, true).map(|_| ()),
        None => std::fs::remove_file(path).map_err(write_error),
    };
    if let Err(e) = result { error.message.push_str(&format!("; rollback: {}", e.message)); }
}

fn read_state(home: &Path) -> Result<HostState, ApplyError> {
    let state = Codex.enabled(home);
    if let Some(message) = &state.error { return Err(ApplyError { code: "host-unreadable", message: message.clone() }); }
    Ok(state)
}

fn drift(active: &Active, homes: &Homes, expected: &BTreeSet<String>) -> Result<Vec<String>, ApplyError> {
    let state = read_state(&homes.home)?;
    let mut extra = Vec::new();
    let mut missing = Vec::new();
    let mut disabled = Vec::new();
    let mut versions = Vec::new();
    for name in state.on.keys() {
        if !expected.contains(name) { extra.push(format!("extra codex:{name}")); }
    }
    for name in expected {
        let Some((_, skill)) = active.skills.iter().find(|(key, _)| key.to_lowercase() == *name) else { continue };
        if !skill.hosts.keys().any(|h| h.eq_ignore_ascii_case("codex")) { continue; }
        if let Some(have) = state.on.get(name) {
            if let Some(want) = crate::host::version(&homes.repo.join(&skill.source)).filter(|_| skill.source.starts_with("skills/") || skill.source.starts_with("plugins/")) {
                let have = have.as_deref().unwrap_or("unknown");
                if want != have { versions.push(format!("version-mismatch codex:{name} want={want} have={have}")); }
            }
        } else if state.off.contains(name) { disabled.push(format!("disabled codex:{name}")); }
        else { missing.push(format!("missing codex:{name}")); }
    }
    extra.extend(missing); extra.extend(disabled); extra.extend(versions); Ok(extra)
}
