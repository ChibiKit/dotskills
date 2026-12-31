//! 경로·프로젝트·작업자 판정. Node 의 `path.resolve` 와 `plugins/decision-memory/lib/{project,hook}.mjs` 의 규칙을 따른다.
use super::text;
use regex::Regex;
use serde_json::Value;
use std::path::{Path, PathBuf};

/// 절대 경로 하나를 뿌리(드라이브·공유·`/`)와 그 아래 이름들로 나눈 것.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Parts {
    root: String,
    names: Vec<String>,
}

const SEPARATORS: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
const SEPARATOR: &str = std::path::MAIN_SEPARATOR_STR;

/// 글을 (드라이브나 공유, 뿌리에서 시작하는지, 나머지) 로.
fn split_root(text: &str) -> (Option<String>, bool, &str) {
    let is_sep = |c: char| SEPARATORS.contains(&c);
    if cfg!(windows) {
        let mut chars = text.chars();
        if let (Some(drive), Some(':')) = (chars.next(), chars.next()) {
            if drive.is_ascii_alphabetic() {
                let rest = &text[2..];
                return (Some(format!("{drive}:")), rest.starts_with(is_sep), rest);
            }
        }
        if let Some(rest) = text.strip_prefix(is_sep).and_then(|t| t.strip_prefix(is_sep)) {
            let mut parts = rest.splitn(3, is_sep);
            if let (Some(server), Some(share)) = (parts.next(), parts.next()) {
                if !server.is_empty() && !share.is_empty() {
                    return (Some(format!(r"\\{server}\{share}")), true, parts.next().unwrap_or(""));
                }
            }
        }
    }
    (None, text.starts_with(is_sep), text)
}

fn walk(mut names: Vec<String>, rest: &str) -> Vec<String> {
    for name in rest.split(SEPARATORS) {
        match name {
            "" | "." => {}
            ".." => {
                names.pop();
            }
            name => names.push(name.to_owned()),
        }
    }
    names
}

fn parts(base: Option<&Parts>, text: &str) -> Parts {
    let (device, absolute, rest) = split_root(text);
    let inherited = || base.cloned().unwrap_or(Parts { root: String::new(), names: Vec::new() });
    match device {
        Some(root) if absolute => Parts { root, names: walk(Vec::new(), rest) },
        // `C:이름` 은 그 드라이브의 지금 폴더 기준이다. 다른 드라이브면 뿌리로 본다.
        Some(root) => {
            let base = inherited();
            let names = if base.root.eq_ignore_ascii_case(&root) { base.names } else { Vec::new() };
            Parts { root, names: walk(names, rest) }
        }
        None if absolute => Parts { root: inherited().root, names: walk(Vec::new(), rest) },
        None => {
            let base = inherited();
            Parts { names: walk(base.names, rest), root: base.root }
        }
    }
}

impl Parts {
    fn text(&self) -> String {
        format!("{}{SEPARATOR}{}", self.root, self.names.join(SEPARATOR))
    }
}

/// `path.resolve(base, text)`. `base` 는 절대 경로다.
pub fn resolve(base: &str, text: &str) -> String {
    parts(Some(&parts(None, base)), text).text()
}

/// `path.relative` 의 답이 `root` 안쪽이면 그 상대 경로(같은 곳이면 빈 글), 바깥이면 `None`.
pub fn inside(root: &str, full: &str) -> Option<String> {
    let (root, full) = (parts(None, root), parts(None, full));
    let same = |a: &str, b: &str| if cfg!(windows) { a.to_lowercase() == b.to_lowercase() } else { a == b };
    let within = same(&root.root, &full.root)
        && root.names.len() <= full.names.len()
        && root.names.iter().zip(&full.names).all(|(a, b)| same(a, b));
    let rest = within.then(|| full.names[root.names.len()..].join(SEPARATOR))?;
    // JS 는 `..` 로 시작하는 이름도 바깥으로 본다.
    (!rest.starts_with("..")).then_some(rest)
}

pub fn file_name(path: &str) -> String {
    parts(None, path).names.pop().unwrap_or_default()
}

pub fn slash(text: &str) -> String {
    text.replace('\\', "/")
}

/// 지금 폴더 기준의 절대 경로.
pub fn absolute(path: &str) -> String {
    let here = std::env::current_dir().map(|dir| dir.to_string_lossy().into_owned()).unwrap_or_default();
    resolve(&here, path)
}

/// 자신부터 뿌리까지.
fn ancestors(dir: &str) -> impl Iterator<Item = PathBuf> + '_ {
    Path::new(dir).ancestors().map(Path::to_path_buf)
}

/// 저장소의 작업 폴더. 저장소 밖이면 `cwd`. `cwd` 는 절대 경로다.
pub fn repo_root(cwd: &str) -> String {
    ancestors(cwd)
        .find(|dir| dir.join(".git").exists())
        .map_or_else(|| cwd.to_owned(), |dir| dir.to_string_lossy().into_owned())
}

fn read_trimmed(file: &Path) -> Option<String> {
    let text = std::fs::read(file).ok()?;
    Some(text::trim(&String::from_utf8_lossy(&text)).to_owned())
}

/// `git rev-parse --git-common-dir` 와 같은 값. git 을 실행하지 않고 `.git` 파일만 읽는다.
fn git_common_dir(cwd: &str) -> Option<String> {
    let dir = ancestors(cwd).take(64).find(|dir| dir.join(".git").exists())?;
    let dot_git = dir.join(".git");
    let git_dir = if dot_git.is_dir() {
        dot_git.to_string_lossy().into_owned()
    } else {
        let pointer = read_trimmed(&dot_git)?;
        let target = pointer.lines().find_map(|line| line.strip_prefix("gitdir:")).map(text::trim).filter(|t| !t.is_empty())?;
        resolve(&dir.to_string_lossy(), target)
    };
    if !Path::new(&git_dir).is_dir() {
        return None;
    }
    let common = match read_trimmed(&Path::new(&git_dir).join("commondir")).filter(|t| !t.is_empty()) {
        Some(common) => resolve(&git_dir, &common),
        None => git_dir,
    };
    Path::new(&common).is_dir().then_some(common)
}

/// 링크를 푼 실제 경로. Windows 의 `\\?\` 는 뗀다.
pub fn real(path: &str) -> String {
    let Ok(real) = std::fs::canonicalize(path) else {
        return path.to_owned();
    };
    let real = real.to_string_lossy();
    if let Some(share) = real.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{share}");
    }
    real.strip_prefix(r"\\?\").unwrap_or(&real).to_owned()
}

/// 작업 폴더의 프로젝트 식별자. git 밖이면 `default`.
pub fn project_id(cwd: &str) -> String {
    let Some(common) = git_common_dir(cwd) else {
        return "default".into();
    };
    let mut names = parts(None, &common).names;
    let last = names.pop().unwrap_or_default();
    let base = if last == ".git" {
        names.pop().unwrap_or_default()
    } else {
        let cut = last.len().saturating_sub(4);
        if last.get(cut..).is_some_and(|end| end.eq_ignore_ascii_case(".git")) { last[..cut].to_owned() } else { last }
    };
    // JS 는 UTF-16 단위마다 하나씩 바꾼다.
    let name: String = base
        .chars()
        .flat_map(|c| {
            let keep = c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-');
            std::iter::repeat_n(if keep { c } else { '-' }, if keep { 1 } else { c.len_utf16() })
        })
        .collect();
    let name = if matches!(name.as_str(), "" | "." | "..") { "repo".to_owned() } else { name };
    let key = slash(&real(&common));
    let key = key.trim_end_matches('/');
    let key = if cfg!(any(windows, target_os = "macos")) { key.to_lowercase() } else { key.to_owned() };
    format!("{name}-{}", text::hash(&key, 8))
}

fn wildcard(pattern: &str) -> Option<Regex> {
    let body: String = pattern
        .chars()
        .map(|c| match c {
            '*' => ".*".to_owned(),
            '?' => ".".to_owned(),
            c => regex::escape(&c.to_string()),
        })
        .collect();
    Regex::new(&format!("(?i)^{body}$")).ok()
}

/// 백지 검수 작업자는 이미 정한 결정을 보면 안 된다. 환경변수로 알린 작업자는 [`super::Env`] 가 먼저 거른다.
pub fn is_blind_worker(cwd: &str) -> bool {
    let mut patterns = vec!["secreview*".to_owned()];
    for dir in ancestors(cwd) {
        if dir.join(".blind-audit-worker").exists() {
            return true;
        }
        let profile = std::fs::read(dir.join(".dotskills").join("audit-profile.json")).ok();
        if let Some(profile) = profile.and_then(|text| serde_json::from_slice::<Value>(&text).ok()) {
            match profile.get("blindWorktreePattern") {
                Some(Value::String(one)) if !one.is_empty() => patterns = vec![one.clone()],
                Some(Value::Array(many)) => {
                    patterns = many.iter().filter_map(Value::as_str).filter(|p| !p.is_empty()).map(str::to_owned).collect();
                }
                _ => {}
            }
        }
        if dir.join(".git").exists() {
            break;
        }
    }
    let name = file_name(cwd);
    patterns.iter().filter_map(|p| wildcard(p)).any(|p| p.is_match(&name))
}

fn env_text(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

fn user_home() -> Option<String> {
    env_text(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
}

/// `DOTSKILLS_HOME`, 없으면 `~/.dotskills`. 상대 경로와 네트워크 경로는 JS 와 같이 받지 않는다.
pub fn dot_home() -> Option<PathBuf> {
    let home = match env_text("DOTSKILLS_HOME") {
        Some(home) => PathBuf::from(home),
        None => Path::new(&user_home()?).join(".dotskills"),
    };
    let shared = home.to_string_lossy();
    let shared = shared.starts_with(r"\\") || shared.starts_with("//");
    (home.is_absolute() && !shared).then_some(home)
}

/// 결정 DB 의 자리.
pub fn decision_db(dot: &Path, project: &str) -> PathBuf {
    match env_text("DM_DB") {
        Some(file) => file.into(),
        None => dot.join("decision-memory").join(format!("{project}.db")),
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn follows_node_path_rules() {
        let base = r"X:\Work\shop";
        for (text, want) in [
            ("a/b.ts", r"X:\Work\shop\a\b.ts"),
            ("../x", r"X:\Work\x"),
            ("/c/tmp", r"X:\c\tmp"),
            ("c:/Other/./y/", r"c:\Other\y"),
            ("Z:/z", r"Z:\z"),
            ("X:sub", r"X:\Work\shop\sub"),
            ("//host/share/f", r"\\host\share\f"),
            ("", base),
        ] {
            assert_eq!(resolve(base, text), want, "{text}");
        }
        assert_eq!(inside(base, r"x:\work\SHOP\a\B.ts").as_deref(), Some(r"a\B.ts"));
        assert_eq!(inside(base, base).as_deref(), Some(""));
        assert_eq!(inside(base, r"X:\Work\shopping\a"), None);
        assert_eq!(inside(base, r"c:\Work\shop\a"), None);
    }
}
