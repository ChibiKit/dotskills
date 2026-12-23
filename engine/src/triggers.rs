// 뼈대: 공개 모양만 둔다. 동작은 dual-track 과제 ds04 에서 구현한다.
use crate::active::{Active, How, When};
use crate::inject::Host;
use crate::kind::{ChecklistItem, Kind, Status};

/// 진행 중 항목의 kind·프롬프트·활성 목록(`active.json` 의 triggers)으로 "## 이번 과제 필수 스킬 …" 블록을 만든다.
/// 맞는 스킬이 없거나 항목이 진행 중이 아니면 None. 읽기만 한다. 규칙은 명세.
pub fn required_block(
    item: &ChecklistItem,
    prompt: &str,
    active: &Active,
    _host: Host,
) -> Option<String> {
    if item.status != Status::Doing || item.kind == Kind::Small {
        return None;
    }
    let enabled = active.enabled();
    let suppress = matches!(item.kind, Kind::Rust | Kind::Infra);
    let paths = if suppress {
        Vec::new()
    } else {
        prompt_paths(prompt)
    };
    let mut lines = Vec::new();
    for (name, skill) in &active.skills {
        if !enabled.contains(name) {
            continue;
        }
        let mut reasons = Vec::new();
        for trigger in &skill.triggers {
            if trigger.how != How::Inject {
                continue;
            }
            let reason = match &trigger.when {
                When::Kind(k) if k == item.kind.as_str() => Some(format!("kind={k}")),
                When::PromptWords(words) if !suppress => words
                    .iter()
                    .find(|w| prompt_word_matches(prompt, w))
                    .map(|w| format!("낱말 \"{w}\"")),
                When::PathGlob(glob) if !suppress => paths
                    .iter()
                    .find(|p| crate::guard::glob_match(glob, p))
                    .map(|p| format!("경로 {}", clean_path(p))),
                _ => None,
            };
            if let Some(reason) = reason.filter(|r| !reasons.contains(r)) {
                reasons.push(reason);
            }
        }
        if !reasons.is_empty() {
            lines.push(format!("- {name}: {}", reasons.join(", ")));
        }
    }
    if lines.is_empty() {
        None
    } else {
        Some(format!("## 이번 과제 필수 스킬 (진행 중: {}, kind={})\n이 과제는 아래 스킬을 먼저 쓰세요. 쓰지 않을 이유가 있으면 이번 답변에서 사용자에게 한 줄로 알리세요.\n{}", item.id, item.kind.as_str(), lines.join("\n")))
    }
}

/// 프롬프트 낱말 판정(명세 표): 소문자·공백 정리 뒤 부분 문자열, 낱말이 ASCII 영숫자뿐이면 앞뒤가 영숫자가 아니어야 한다.
pub fn prompt_word_matches(prompt: &str, word: &str) -> bool {
    fn normalize(s: &str) -> String {
        s.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase()
    }
    let p = normalize(prompt);
    let w = normalize(word);
    if p.is_empty() || w.is_empty() {
        return false;
    }
    if !w.bytes().all(|b| b.is_ascii_alphanumeric() || b == b' ') {
        return p.contains(&w);
    }
    p.match_indices(&w).any(|(i, _)| {
        let bytes = p.as_bytes();
        (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
            && (i + w.len() == bytes.len() || !bytes[i + w.len()].is_ascii_alphanumeric())
    })
}

/// 프롬프트에서 경로처럼 보이는 조각을 등장 순서·중복 제거로 뽑는다(명세 표).
pub fn prompt_paths(prompt: &str) -> Vec<String> {
    let mut paths = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for token in prompt.split(|c: char| c.is_whitespace() || "`\"'()[]{}<>,;|".contains(c)) {
        let t = token.trim_end_matches(['.', ':', '!', '?']);
        if !(t.contains('/') || t.contains('\\'))
            || t.contains("://")
            || t.starts_with(['/', '\\'])
            || (t.len() >= 2 && t.as_bytes()[0].is_ascii_alphabetic() && t.as_bytes()[1] == b':')
            || t.chars().count() > 260
        {
            continue;
        }
        if seen.insert(t) {
            paths.push(t.to_string());
            if paths.len() == 64 {
                break;
            }
        }
    }
    paths
}

/// `dotskills required-block ...` 의 `required-block` 뒤 인자를 받아 종료 코드를 돌려준다. **항상 0**.
pub fn run(args: &[String]) -> i32 {
    let _ = execute(args);
    0
}

fn clean_path(path: &str) -> String {
    let chars: Vec<char> = path
        .chars()
        .map(|c| {
            if c <= '\u{1f}' || c == '\u{7f}' || c == '\u{2028}' || c == '\u{2029}' {
                '?'
            } else {
                c
            }
        })
        .collect();
    if chars.len() > 80 {
        chars[..79].iter().collect::<String>() + "…"
    } else {
        chars.iter().collect()
    }
}

fn execute(args: &[String]) -> Option<()> {
    use std::path::{Component, PathBuf};
    let mut opts = std::collections::HashMap::new();
    let mut it = args.iter();
    while let Some(key) = it.next() {
        if ![
            "--host",
            "--cwd",
            "--repo",
            "--prompt",
            "--prompt-file",
            "--local",
            "--now",
        ]
        .contains(&key.as_str())
        {
            return None;
        }
        let value = it
            .next()
            .filter(|s| !s.is_empty() && !s.starts_with("--"))?;
        opts.insert(key.as_str(), value.as_str());
    }
    let host = Host::parse(opts.get("--host")?)?;
    if opts.contains_key("--prompt") && opts.contains_key("--prompt-file") {
        return None;
    }
    let prompt = if let Some(file) = opts.get("--prompt-file") {
        std::fs::read_to_string(file)
            .ok()?
            .trim_start_matches('\u{feff}')
            .to_string()
    } else {
        opts.get("--prompt").copied().unwrap_or("").to_string()
    };
    let now = match opts.get("--now") {
        Some(s) => chrono::DateTime::parse_from_rfc3339(s)
            .ok()?
            .with_timezone(&chrono::Utc),
        None => chrono::Utc::now(),
    };
    let repo = opts.get("--repo").map(PathBuf::from).or_else(|| {
        std::env::var_os("DOTSKILLS_REPO")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    })?;
    let local = opts.get("--local").map(PathBuf::from);
    let active = crate::active::load(&repo, local.as_deref(), now).ok()?;
    let cwd = opts
        .get("--cwd")
        .map(PathBuf::from)
        .unwrap_or(std::env::current_dir().ok()?);
    let cwd = if cwd.is_absolute() {
        cwd
    } else {
        std::env::current_dir().ok()?.join(cwd)
    };
    let mut normalized = PathBuf::new();
    for component in cwd.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    let cwd = normalized;
    let root = cwd.ancestors().find(|p| p.join(".git").exists())?;
    let text = std::fs::read_to_string(root.join("CHECKLIST.md")).ok()?;
    let checklist = crate::kind::parse_checklist(&text);
    let item = crate::kind::pick_active_item(&checklist)?;
    if let Some(w) = &item.kind_warning {
        eprintln!("warning[{}]: {}", w.code(), item.id);
    }
    if let Some(block) = required_block(item, &prompt, &active, host) {
        println!("{block}");
    }
    Some(())
}
