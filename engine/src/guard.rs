// 뼈대: 공개 모양만 둔다. 동작은 dual-track 과제 ds03b 에서 구현한다.
use serde_json::{Map, Value};
use std::path::Path;

/// 판정 불가·설정 오류. `code` 는 `error[<code>]` 로 stderr 에 나온다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GuardError {
    pub code: &'static str,
    pub message: String,
}

/// `<저장소>/.dotskills/project.json`. 이 저장소의 구현 경로 규칙(정본 `active.json` 은 건드리지 않는다).
#[derive(Debug, Clone, PartialEq)]
pub struct ProjectConfig {
    pub version: u32,
    pub name: Option<String>,
    pub impl_paths: Vec<String>,
    pub exempt_paths: Vec<String>,
    pub contract_paths: Vec<String>,
    pub tools: Map<String, Value>,
}

impl ProjectConfig {
    /// 문법·키·자료형 검사. 오류 코드는 명세 `## 형식과 규칙`.
    pub fn parse(text: &str) -> Result<ProjectConfig, GuardError> {
        let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
            .map_err(|e| err("parse", e.to_string()))?;
        let node: JsonNode = serde_json::from_str(text.trim_start_matches('\u{feff}'))
            .map_err(|e| err("parse", e.to_string()))?;
        node.validate()?;
        let obj = value.as_object().ok_or_else(|| err("parse", "expected object"))?;
        for key in obj.keys() {
            if !["version", "name", "impl_paths", "exempt_paths", "contract_paths", "tools"].contains(&key.as_str()) {
                return Err(err("unknown-key", key));
            }
        }
        for key in ["version", "impl_paths"] {
            if !obj.contains_key(key) { return Err(err("missing-key", key)); }
        }
        if obj["version"].as_u64() != Some(1) { return Err(err("bad-version", "version")); }
        let patterns = |key: &str| -> Result<Vec<String>, GuardError> {
            let Some(v) = obj.get(key) else { return Ok(Vec::new()); };
            let list = v.as_array().ok_or_else(|| err("parse", key))?;
            list.iter().map(|v| v.as_str().filter(|s| !s.is_empty()).map(str::to_owned).ok_or_else(|| err("bad-pattern", key))).collect()
        };
        let name = obj.get("name").map(|v| v.as_str().map(str::to_owned).ok_or_else(|| err("parse", "name"))).transpose()?;
        let tools = obj.get("tools").map(|v| v.as_object().cloned().ok_or_else(|| err("parse", "tools"))).transpose()?.unwrap_or_default();
        Ok(ProjectConfig { version: 1, name, impl_paths: patterns("impl_paths")?, exempt_paths: patterns("exempt_paths")?, contract_paths: patterns("contract_paths")?, tools })
    }
    /// 구현 경로인가: impl 글롭에 걸리고 exempt 글롭에는 안 걸린다. 경로는 저장소 루트 기준 상대 경로(표기 자유).
    pub fn is_impl(&self, path: &str) -> bool {
        self.impl_paths.iter().any(|p| glob_match(p, path)) && !self.exempt_paths.iter().any(|p| glob_match(p, path))
    }
    /// `contract/<id>` 브랜치가 건드려도 되는 구현 경로인가(`contract_paths` 에 걸림).
    pub fn contract_may_touch(&self, path: &str) -> bool {
        self.contract_paths.iter().any(|p| glob_match(p, path))
    }
}

/// `<repo>/.dotskills/project.json` 읽기. 파일이 없으면 Ok(None)(= 이 저장소는 감시 대상이 아님), 있는데 못 읽거나 틀리면 Err.
pub fn load_project(repo: &Path) -> Result<Option<ProjectConfig>, GuardError> {
    match std::fs::read_to_string(repo.join(".dotskills/project.json")) {
        Ok(text) => ProjectConfig::parse(&text).map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err("parse", e.to_string())),
    }
}

fn err(code: &'static str, message: impl Into<String>) -> GuardError {
    GuardError { code, message: message.into() }
}

enum JsonNode { Scalar, Array(Vec<JsonNode>), Object(Vec<(String, JsonNode)>) }
impl<'de> serde::Deserialize<'de> for JsonNode {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = JsonNode;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("JSON") }
            fn visit_bool<E: serde::de::Error>(self, _: bool) -> Result<JsonNode, E> { Ok(JsonNode::Scalar) }
            fn visit_i64<E: serde::de::Error>(self, _: i64) -> Result<JsonNode, E> { Ok(JsonNode::Scalar) }
            fn visit_u64<E: serde::de::Error>(self, _: u64) -> Result<JsonNode, E> { Ok(JsonNode::Scalar) }
            fn visit_f64<E: serde::de::Error>(self, _: f64) -> Result<JsonNode, E> { Ok(JsonNode::Scalar) }
            fn visit_str<E: serde::de::Error>(self, _: &str) -> Result<JsonNode, E> { Ok(JsonNode::Scalar) }
            fn visit_unit<E: serde::de::Error>(self) -> Result<JsonNode, E> { Ok(JsonNode::Scalar) }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut a: A) -> Result<JsonNode, A::Error> {
                let mut v = Vec::new(); while let Some(x) = a.next_element()? { v.push(x); } Ok(JsonNode::Array(v))
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut a: A) -> Result<JsonNode, A::Error> {
                let mut v = Vec::new(); while let Some(x) = a.next_entry()? { v.push(x); } Ok(JsonNode::Object(v))
            }
        }
        d.deserialize_any(Visitor)
    }
}
impl JsonNode {
    fn validate(&self) -> Result<(), GuardError> {
        match self {
            Self::Scalar => Ok(()),
            Self::Array(items) => { for item in items { item.validate()?; } Ok(()) },
            Self::Object(items) => {
                let mut keys = std::collections::HashSet::new();
                for (key, _) in items { if !keys.insert(key) { return Err(err("duplicate-key", key)); } }
                for (_, value) in items { value.validate()?; } Ok(())
            }
        }
    }
}

/// 경로 표기 정규화: 역슬래시→`/`, 앞의 `./`·`/` 제거, 연속 `/` 하나로, `.`·`..` 는 글자 그대로 풀어서, 소문자.
/// 저장소 밖으로 나가는 경로(앞쪽 `..` 가 남음)는 빈 문자열.
pub fn normalize_path(p: &str) -> String {
    let text = p.replace('\\', "/").to_lowercase();
    let mut parts = Vec::new();
    for part in text.split('/') {
        match part {
            "" | "." => {},
            ".." => if parts.pop().is_none() { return String::new(); },
            _ => parts.push(part),
        }
    }
    parts.join("/")
}

/// 글롭 → 정규식 문자열(OpenCode 껍데기가 `new RegExp(s, "u")` 로 쓴다). 형식은 명세 표.
pub fn glob_to_regex(pattern: &str) -> String {
    let mut input = pattern.replace('\\', "/");
    if input.ends_with('/') { input.push_str("**"); }
    let normalized = normalize_path(&input);
    let parts: Vec<_> = normalized.split('/').collect();
    let mut out = String::from("^");
    for (i, part) in parts.iter().enumerate() {
        if i > 0 && parts[i-1] != "**" { out.push('/'); }
        if *part == "**" {
            if i + 1 == parts.len() { out.push_str(".+"); }
            else { out.push_str("(?:.+/)?"); }
        } else {
            for c in part.chars() {
                match c {
                    '*' => out.push_str("[^/]*"),
                    '?' => out.push_str("[^/]"),
                    '\\' | '^' | '$' | '.' | '|' | '+' | '(' | ')' | '[' | ']' | '{' | '}' => { out.push('\\'); out.push(c); },
                    _ => out.push(c),
                }
            }
        }
    }
    out.push('$'); out
}

/// 글롭 판정. 패턴·경로 모두 `normalize_path` 를 거친다(대소문자 구분 없음).
pub fn glob_match(pattern: &str, path: &str) -> bool {
    fn segment(p: &[char], s: &[char]) -> bool {
        if p.is_empty() { return s.is_empty(); }
        match p[0] {
            '*' => segment(&p[1..], s) || (!s.is_empty() && segment(p, &s[1..])),
            '?' => !s.is_empty() && segment(&p[1..], &s[1..]),
            c => !s.is_empty() && c == s[0] && segment(&p[1..], &s[1..]),
        }
    }
    fn parts(p: &[&str], s: &[&str]) -> bool {
        if p.is_empty() { return s.is_empty(); }
        if p[0] == "**" {
            if p.len() == 1 { return !s.is_empty() && s.iter().any(|x| !x.is_empty()); }
            return parts(&p[1..], s) || (!s.is_empty() && parts(p, &s[1..]));
        }
        !s.is_empty() && segment(&p[0].chars().collect::<Vec<_>>(), &s[0].chars().collect::<Vec<_>>()) && parts(&p[1..], &s[1..])
    }
    let mut pattern = pattern.replace('\\', "/");
    if pattern.ends_with('/') { pattern.push_str("**"); }
    let p = normalize_path(&pattern); let s = normalize_path(path);
    if p.is_empty() || s.is_empty() { return false; }
    parts(&p.split('/').collect::<Vec<_>>(), &s.split('/').collect::<Vec<_>>())
}

/// 커밋 메시지에서 `DT-Task: <id>` 트레일러의 id 들을 등장 순서대로(중복 제거). 규칙은 명세 표.
pub fn parse_trailers(message: &str) -> Vec<String> {
    let lines: Vec<_> = message.lines().filter(|line| !line.starts_with('#')).collect();
    let end = lines.iter().rposition(|line| !line.trim().is_empty()).map_or(0, |i| i + 1);
    let start = lines[..end].iter().rposition(|line| line.trim().is_empty()).map_or(0, |i| i + 1);
    let mut ids = Vec::new();
    for line in &lines[start..end] {
        let Some((key, value)) = line.split_once(':') else { continue; };
        if !key.eq_ignore_ascii_case("DT-Task") { continue; }
        let id = value.trim_matches([' ', '\t', '\r']);
        if id.bytes().next().is_some_and(|c| c.is_ascii_alphanumeric()) && id.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)) && !ids.iter().any(|x| x == id) { ids.push(id.to_string()); }
    }
    ids
}

/// `dotskills guard ...` 의 `guard` 뒤 인자를 받아 종료 코드(0 통과 / 1 거부 / 2 사용법·읽기 불가)를 돌려준다.
fn git(repo: &Path, args: &[&str]) -> Option<String> {
    let out = std::process::Command::new("git").current_dir(repo).args(args).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}
fn root(repo: &Path) -> Option<std::path::PathBuf> {
    git(repo, &["rev-parse", "--show-toplevel"]).map(|s| std::path::PathBuf::from(s.trim()))
}
fn main_root(repo: &Path) -> Option<std::path::PathBuf> {
    let dir = git(repo, &["rev-parse", "--git-common-dir"])?;
    let path = repo.join(dir.trim()).canonicalize().ok()?;
    Some(path.parent()?.to_path_buf())
}
fn task(repo: &Path, id: &str, audit: bool) -> Result<(), &'static str> {
    let main = main_root(repo).ok_or("ledger-unreadable")?;
    let dir = main.join(".dualtrack");
    let file = dir.join("tasks.json");
    let parse = |p: &Path| -> Option<Value> {
        let s = std::fs::read_to_string(p).ok()?;
        let v: Value = serde_json::from_str(s.trim_start_matches('\u{feff}')).ok()?;
        v.get("tasks")?.as_object()?;
        Some(v)
    };
    let data = if file.exists() { Some(parse(&file).ok_or("ledger-unreadable")?) } else { None };
    let mut found = data.as_ref().and_then(|v| v["tasks"].get(id)).cloned();
    if found.is_none() {
        if let Ok(entries) = std::fs::read_dir(dir.join("archive")) {
            for entry in entries.flatten() {
                if entry.path().extension().is_some_and(|x| x == "json") {
                    if let Some(v) = parse(&entry.path()) { if let Some(t) = v["tasks"].get(id) { found = Some(t.clone()); break; } }
                }
            }
        }
    }
    let state = found.ok_or("task-unknown")?;
    match state.get("state").and_then(Value::as_str) {
        Some("running" | "built" | "passed") => Ok(()),
        Some("landed") if audit => Ok(()),
        _ => Err("task-not-active"),
    }
}
fn contract_proof(repo: &Path, sha: &str) -> bool {
    let Some(main) = main_root(repo) else { return false; };
    let dir = main.join(".dualtrack");
    let parse = |p: &Path| -> Option<serde_json::Map<String, Value>> {
        let text = std::fs::read_to_string(p).ok()?;
        serde_json::from_str::<Value>(text.trim_start_matches('﻿')).ok()?.get("tasks")?.as_object().cloned()
    };
    let primary = dir.join("tasks.json");
    let mut tasks = if primary.exists() { match parse(&primary) { Some(t) => t, None => return false } } else { serde_json::Map::new() };
    if let Ok(entries) = std::fs::read_dir(dir.join("archive")) {
        for entry in entries.flatten() {
            if entry.path().extension().is_some_and(|x| x == "json") {
                if let Some(archive) = parse(&entry.path()) {
                    for (id, task) in archive { tasks.entry(id).or_insert(task); }
                }
            }
        }
    }
    for record in tasks.values() {
        if !matches!(record.get("state").and_then(Value::as_str), Some("spec" | "running" | "built" | "passed" | "landed")) { continue; }
        let Some(commits) = record.get("contractCommits").and_then(Value::as_array) else { continue; };
        if commits.iter().filter_map(Value::as_str).any(|commit| {
            commit.len() == 40 && commit.bytes().all(|b| b.is_ascii_hexdigit()) && commit.eq_ignore_ascii_case(sha)
        }) { return true; }
    }
    false
}
fn failure(code: &str, reason: &str, paths: &[String], exit: i32) -> i32 {
    eprintln!("error[{code}]: {reason}");
    for p in paths { eprintln!("  {p}"); }
    exit
}
fn select_paths(cfg: &ProjectConfig, text: &str) -> Vec<String> {
    text.split('\0').filter(|p| !p.is_empty() && cfg.is_impl(p)).map(str::to_string).collect()
}
fn args_options(args: &[String], names: &[&str]) -> Option<std::collections::HashMap<String,String>> {
    let mut result = std::collections::HashMap::new();
    let mut i = 0;
    while i < args.len() {
        if !names.contains(&args[i].as_str()) || i + 1 == args.len() || args[i+1].is_empty() || args[i+1].starts_with("--") { return None; }
        result.insert(args[i].clone(), args[i+1].clone()); i += 2;
    }
    Some(result)
}
pub fn run(args: &[String]) -> i32 {
    if args.first().is_some_and(|x| x == "--help" || x == "-h") || args.get(1).is_some_and(|x| x == "--help" || x == "-h") {
        println!("dotskills guard\n  commit | audit | edit | check | write-state"); return 0;
    }
    let Some(cmd) = args.first() else { return failure("usage", "guard command required", &[], 2); };
    let allowed: &[&str] = match cmd.as_str() {
        "commit" => &["--repo", "--msg-file"], "audit" => &["--repo", "--range"],
        "edit" => &["--path", "--cwd"], "check" => &["--repo"], "write-state" => &["--repo", "--now"],
        _ => return failure("usage", "unknown command", &[], 2),
    };
    if cmd == "audit" && args.iter().position(|arg| arg == "--range").is_some_and(|i| args.get(i + 1).is_none_or(|v| v.is_empty() || v.starts_with("--"))) {
        return failure("bad-range", "range required", &[], 2);
    }
    let Some(opts) = args_options(&args[1..], allowed) else { return failure("usage", "invalid arguments", &[], 2); };
    if cmd == "audit" && !opts.contains_key("--range") { return failure("bad-range", "range required", &[], 2); }
    if cmd == "edit" && !opts.contains_key("--path") { return failure("usage", "path required", &[], 2); }
    let cwd = std::env::current_dir().unwrap_or_default();
    let repo_arg = opts.get("--repo").map(std::path::PathBuf::from).unwrap_or(cwd);
    if cmd == "edit" { return edit(&opts); }
    if cmd == "write-state" { return write_state(&repo_arg, &opts); }
    if cmd == "check" { return check_install(&repo_arg); }
    let Some(repo) = root(&repo_arg) else { return failure("usage", "not a git repository", &[], 2); };
    let message = if cmd == "commit" {
        if let Some(file) = opts.get("--msg-file") {
            match std::fs::read_to_string(file) { Ok(s) => Some(s), Err(_) => return failure("usage", "message unreadable", &[], 2) }
        } else { None }
    } else { None };
    let cfg = match load_project(&repo) { Ok(Some(c)) => c, Ok(None) => return 0, Err(e) => return failure(e.code, &e.message, &[], 2) };
    if cmd == "commit" {
        if git(&repo, &["rev-parse", "--verify", "MERGE_HEAD"]).is_none() {
            let changes = git(&repo, &["diff", "--cached", "--name-status", "--no-renames", "-z"]).unwrap_or_default();
            let mut fields = changes.split('\0');
            let mut python_paths = Vec::new();
            while let (Some(status), Some(path)) = (fields.next(), fields.next()) {
                if status != "D" && crate::nopy::is_python_source(path) { python_paths.push(path.to_string()); }
            }
            if !python_paths.is_empty() { return failure("py-commit", "Python 파일은 만들거나 고칠 수 없습니다. Rust 로 구현하세요.", &python_paths, 1); }
        }
        let paths = select_paths(&cfg, &git(&repo, &["diff", "--cached", "--name-only", "--no-renames", "-z"]).unwrap_or_default());
        if paths.is_empty() { return 0; }
        if git(&repo, &["rev-parse", "--verify", "MERGE_HEAD"]).is_some() { return 0; }
        let Some(branch) = git(&repo, &["symbolic-ref", "--short", "HEAD"]) else { return failure("detached-head", "detached HEAD", &paths, 1); };
        let branch = branch.trim();
        if branch.starts_with("contract/") {
            let denied: Vec<_> = paths.into_iter().filter(|p| !cfg.contract_may_touch(p)).collect();
            return if denied.is_empty() { 0 } else { failure("contract-touches-impl", branch, &denied, 1) };
        }
        let Some(id) = branch.strip_prefix("dt/") else { return failure("impl-outside-dt", &format!("{branch}: implementation requires dt/<id>"), &paths, 1); };
        if let Err(code) = task(&repo, id, false) { return failure(code, branch, &paths, 1); }
        if let Some(msg) = message {
            let ids = parse_trailers(&msg);
            if ids.is_empty() { return failure("trailer-missing", branch, &paths, 1); }
            if ids.len() != 1 || ids[0] != id { return failure("trailer-mismatch", branch, &paths, 1); }
        }
        return 0;
    }
    if cmd == "audit" {
        let range = &opts["--range"];
        if !range.contains("..") { return failure("bad-range", "invalid range", &[], 2); }
        let Some(commits) = git(&repo, &["rev-list", "--reverse", range]) else { return failure("bad-range", "invalid range", &[], 2); };
        let mut result = 0;
        for sha in commits.lines() {
            let paths = select_paths(&cfg, &git(&repo, &["diff-tree", "--cc", "--root", "--no-commit-id", "--name-only", "-r", "--no-renames", "-z", sha]).unwrap_or_default());
            if paths.is_empty() { continue; }
            let ids = parse_trailers(&git(&repo, &["log", "-1", "--format=%B", sha]).unwrap_or_default());
            let err = if task(&repo, "", true) == Err("ledger-unreadable") { Some("ledger-unreadable") } else if ids.is_empty() { Some("trailer-missing") } else if ids.len() > 1 { Some("trailer-ambiguous") } else { task(&repo, &ids[0], true).err() };
            if let Some(code) = err {
                if contract_proof(&repo, sha) {
                    let denied: Vec<_> = paths.iter().filter(|p| !cfg.contract_may_touch(p)).cloned().collect();
                    if !denied.is_empty() { result = failure("audit-violation", &format!("{} contract-touches-impl", &sha[..12]), &denied, 1); }
                } else { result = failure("audit-violation", &format!("{} {code}", &sha[..12]), &paths, 1); }
            }
        }
        return result;
    }
    failure("usage", "command not implemented", &[], 2)
}
fn check_install(repo: &Path) -> i32 {
    let active = match crate::active::load(repo, None, chrono::Utc::now()) { Ok(a) => a, Err(e) => return failure(e.code, &e.message, &[], 2) };
    let home = std::env::var_os("DOTSKILLS_HOME").map(std::path::PathBuf::from).unwrap_or_else(|| std::path::PathBuf::from(std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).unwrap_or_default()).join(".dotskills"));
    let mut alerts = Vec::new();
    if !home.join("bin/dotskills").is_file() && !home.join("bin/dotskills.exe").is_file() { alerts.push("binary-missing".to_string()); }
    for (name, p) in active.projects {
        let root = Path::new(&p.root);
        if !root.is_dir() { alerts.push(format!("project-root-missing {name}")); continue; }
        if !root.join(".dotskills/project.json").is_file() { alerts.push(format!("project-json-missing {name}")); }
        if git(root, &["config", "--local", "--get", "core.hooksPath"]).is_none_or(|s| s.trim() != ".githooks") { alerts.push(format!("hookspath-missing {name}")); }
        for (path, expected) in [(".githooks/pre-commit", crate::project::PRE), (".githooks/commit-msg", crate::project::MSG)] {
            match std::fs::read(root.join(path)) { Err(_) => alerts.push(format!("hook-missing {name} {path}")), Ok(b) if b != expected.as_bytes() => alerts.push(format!("hook-modified {name} {path}")), _ => {} }
        }
    }
    if alerts.is_empty() { println!("ok"); 0 } else { println!("alert"); for a in alerts { println!("{a}"); } 1 }
}
fn edit(opts: &std::collections::HashMap<String,String>) -> i32 {
    let process_cwd = std::env::current_dir().unwrap_or_default();
    let cwd = opts.get("--cwd").map_or_else(|| process_cwd.clone(), |cwd| process_cwd.join(cwd));
    let mut target = std::path::PathBuf::new();
    for component in cwd.join(&opts["--path"]).components() {
        match component {
            std::path::Component::CurDir => {},
            std::path::Component::ParentDir => { target.pop(); },
            other => target.push(other.as_os_str()),
        }
    }
    let mut existing = target.as_path();
    while !existing.is_dir() { match existing.parent() { Some(p) => existing = p, None => return 0 } }
    let Some(repo) = root(existing) else { return 0; };
    let cfg = match load_project(&repo) { Ok(Some(c)) => c, Ok(None) => return 0, Err(e) => return failure(e.code, &e.message, &[], 2) };
    let Ok(repo_real) = repo.canonicalize() else { return 0; };
    let Ok(base) = existing.canonicalize() else { return 0; };
    let Ok(tail) = target.strip_prefix(existing) else { return 0; };
    let full = base.join(tail);
    let Ok(rel) = full.strip_prefix(&repo_real) else { return 0; };
    let relative = rel.to_string_lossy().replace('\\', "/");
    if crate::nopy::is_python_source(&relative) { return failure("py-edit", "Python 파일은 만들거나 고칠 수 없습니다. Rust 로 구현하세요.", &[relative], 1); }
    if !cfg.is_impl(&relative) { return 0; }
    let paths = vec![relative.clone()];
    let branch = git(&repo, &["symbolic-ref", "--short", "HEAD"]).unwrap_or_default();
    let branch = branch.trim();
    if branch.starts_with("contract/") && cfg.contract_may_touch(&relative) { return 0; }
    if main_root(&repo).and_then(|p| p.canonicalize().ok()).is_some_and(|p| p != repo_real) {
        if let Some(id) = branch.strip_prefix("dt/") {
            return match task(&repo, id, false) { Ok(()) => 0, Err(code) => failure(code, branch, &paths, 1) };
        }
    }
    failure("edit-outside-dt", branch, &paths, 1)
}
fn write_state(repo: &Path, opts: &std::collections::HashMap<String,String>) -> i32 {
    let now = match opts.get("--now") {
        Some(s) => match chrono::DateTime::parse_from_rfc3339(s) { Ok(t) => t.with_timezone(&chrono::Utc), Err(_) => return failure("usage", "invalid time", &[], 2) },
        None => chrono::Utc::now(),
    };
    let active = match crate::active::load(repo, None, now) { Ok(a) => a, Err(e) => return failure(e.code, &e.message, &[], 2) };
    let mut projects = Vec::new();
    for (name, p) in active.projects {
        let path = Path::new(&p.root);
        let Some(top) = root(path) else { continue; };
        if path.canonicalize().ok() != top.canonicalize().ok() { continue; }
        let Ok(Some(cfg)) = load_project(path) else { continue; };
        let mut worktrees = Vec::new();
        if let Some(list) = git(path, &["worktree", "list", "--porcelain"]) {
            for block in list.split("\n\n").skip(1) {
                let wt = block.lines().find_map(|l| l.strip_prefix("worktree "));
                let id = block.lines().find_map(|l| l.strip_prefix("branch refs/heads/dt/"));
                if let (Some(wt), Some(id)) = (wt,id) { if task(path,id,false).is_ok() { worktrees.push(serde_json::json!({"id":id,"path":wt.replace('\\',"/")})); } }
            }
        }
        worktrees.sort_by(|a,b| a["id"].as_str().cmp(&b["id"].as_str()));
        let convert = |items: &[String]| items.iter().map(|x| glob_to_regex(x)).collect::<Vec<_>>();
        projects.push(serde_json::json!({"name":name,"root":p.root.replace('\\',"/"),"impl_regex":convert(&cfg.impl_paths),"exempt_regex":convert(&cfg.exempt_paths),"contract_regex":convert(&cfg.contract_paths),"worktrees":worktrees}));
    }
    let home = std::env::var_os("DOTSKILLS_HOME").map(std::path::PathBuf::from).or_else(|| std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(|p| std::path::PathBuf::from(p).join(".dotskills")));
    let Some(home) = home else { return failure("usage", "home unavailable", &[], 2); };
    let dir = home.join("state");
    let dest = dir.join("guard.json");
    let temp = dir.join(format!("guard-{}.tmp", std::process::id()));
    let doc = serde_json::json!({"version":1,"written_at":now.to_rfc3339_opts(chrono::SecondsFormat::Secs,true),"projects":projects});
    if std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&temp, doc.to_string())).and_then(|_| std::fs::rename(&temp,&dest)).is_err() { return failure("usage", "state write failed", &[], 2); }
    println!("wrote {}", dest.display()); 0
}
