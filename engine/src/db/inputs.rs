use super::build::{BuildOptions, BuildStats, BuildWarning};
use sha2::{Digest, Sha256};
use std::path::Path;

fn claim_hook(env: &str, marker: &str, content: Option<&str>) {
    if let Some(dir) = std::env::var_os(env) {
        let dir = std::path::PathBuf::from(dir);
        if let Some(content) = content {
            let staging = dir.join(format!(".{marker}-{}", std::process::id()));
            if std::fs::write(&staging, content).is_ok() {
                let _ = std::fs::rename(&staging, dir.join(marker));
            }
        } else {
            let _ = std::fs::write(dir.join(marker), b"");
        }
        let start = std::time::Instant::now();
        while !dir.join("go").exists() && start.elapsed() < std::time::Duration::from_secs(10) {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
}

struct ClaimTemp(std::path::PathBuf, std::path::PathBuf);
impl Drop for ClaimTemp {
    fn drop(&mut self) {
        #[cfg(unix)]
        let same = {
            use std::os::unix::fs::MetadataExt;
            match (std::fs::metadata(&self.0), std::fs::metadata(&self.1)) {
                (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
                _ => false,
            }
        };
        #[cfg(not(unix))]
        let same = match (std::fs::canonicalize(&self.0), std::fs::canonicalize(&self.1)) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        };
        if !same { let _ = std::fs::remove_file(&self.0); }
    }
}

pub(super) fn claim_new_db(path: &Path) -> std::io::Result<Option<std::path::PathBuf>> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut target = path.to_path_buf();
    for _ in 0..40 {
        if let Ok(meta) = std::fs::symlink_metadata(&target) {
            if meta.file_type().is_symlink() {
                let link = std::fs::read_link(&target)?;
                target = target.parent().unwrap_or_else(|| Path::new("")).join(link);
                continue;
            }
            return Ok(None);
        }
        let parent = target.parent().unwrap_or_else(|| Path::new(""));
        let temp = loop {
            let name = format!(".claim-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
            let candidate = parent.join(&name);
            if target.file_name().is_some_and(|target_name| {
                target_name.to_string_lossy().trim_end_matches(['.', ' ']).eq_ignore_ascii_case(&name)
            }) { continue; }
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o644);
            }
            match options.open(&candidate) {
                Ok(file) => { drop(file); break ClaimTemp(candidate, target.clone()); }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        };
        claim_hook("DOTSKILLS_TEST_CLAIM_CREATED_HOOK_DIR", "created", temp.0.file_name().and_then(|n| n.to_str()));
        let link_result = match std::env::var("DOTSKILLS_TEST_CLAIM_LINK_ERROR").as_deref() {
            Ok("unsupported") => Err(std::io::ErrorKind::Unsupported.into()),
            Ok("denied") => Err(std::io::ErrorKind::PermissionDenied.into()),
            _ => std::fs::hard_link(&temp.0, &target),
        };
        match link_result {
            Ok(()) => {
                claim_hook("DOTSKILLS_TEST_CLAIM_HOOK_DIR", "claimed", None);
                std::fs::remove_file(&temp.0)?;
                return Ok(Some(target));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::other("too many symbolic links"))
}

// Bound nested values and their destruction, even for malformed input.
fn safe_depth(text: &str) -> bool {
    let mut depth = 0usize;
    let mut string = false;
    let mut escaped = false;
    for byte in text.bytes() {
        if string {
            if escaped { escaped = false; }
            else if byte == b'\\' { escaped = true; }
            else if byte == b'"' { string = false; }
        } else {
            match byte {
                b'"' => string = true,
                b'[' | b'{' => {
                    depth += 1;
                    if depth > 1100 { return false; }
                }
                b']' | b'}' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
    }
    true
}

// JSON.parse accepts arbitrary nesting, unpaired UTF-16 escapes and overflowing
// numbers. Parse containers here; serde_json still validates individual tokens.
struct JsonParser<'a> {
    text: &'a str,
    pos: usize,
}

impl JsonParser<'_> {
    fn whitespace(&mut self) {
        while matches!(self.text.as_bytes().get(self.pos), Some(b' ' | b'\n' | b'\r' | b'\t')) {
            self.pos += 1;
        }
    }

    fn string(&mut self) -> Option<String> {
        let bytes = self.text.as_bytes();
        let start = self.pos;
        self.pos += 1;
        let mut normalized = String::from("\"");
        let mut segment = self.pos;
        while self.pos < bytes.len() {
            match bytes[self.pos] {
                b'"' => {
                    normalized.push_str(&self.text[segment..=self.pos]);
                    self.pos += 1;
                    return serde_json::from_str(&normalized).ok();
                }
                b'\\' => {
                    if bytes.get(self.pos + 1) == Some(&b'u') && self.pos + 6 <= bytes.len() {
                        let hex = self.text.get(self.pos + 2..self.pos + 6)?;
                        let code = u16::from_str_radix(hex, 16).ok()?;
                        let paired = (0xd800..=0xdbff).contains(&code)
                            && self.text.get(self.pos + 6..self.pos + 8) == Some("\\u")
                            && self.text.get(self.pos + 8..self.pos + 12)
                                .and_then(|s| u16::from_str_radix(s, 16).ok())
                                .is_some_and(|v| (0xdc00..=0xdfff).contains(&v));
                        if paired {
                            self.pos += 12;
                        } else if (0xd800..=0xdfff).contains(&code) {
                            normalized.push_str(&self.text[segment..self.pos]);
                            normalized.push_str("\\ufffd");
                            self.pos += 6;
                            segment = self.pos;
                        } else {
                            self.pos += 6;
                        }
                    } else {
                        self.pos += 2;
                    }
                }
                _ => self.pos += 1,
            }
        }
        self.pos = start;
        None
    }

    fn value(&mut self) -> Option<serde_json::Value> {
        use serde_json::Value;
        enum Frame {
            Array(Vec<Value>, u8),
            Object(serde_json::Map<String, Value>, Option<String>, u8),
        }
        let mut stack: Vec<Frame> = Vec::new();
        let mut pending: Option<Value> = None;
        loop {
            if let Some(value) = pending.take() {
                match stack.last_mut() {
                    None => return Some(value),
                    Some(Frame::Array(values, state)) => { values.push(value); *state = 1; }
                    Some(Frame::Object(values, key, state)) => {
                        values.insert(key.take()?, value);
                        *state = 1;
                    }
                }
                continue;
            }
            self.whitespace();
            let byte = *self.text.as_bytes().get(self.pos)?;
            match stack.last_mut() {
                Some(Frame::Array(_, 1)) => match byte {
                    b']' => {
                        self.pos += 1;
                        if let Some(Frame::Array(values, _)) = stack.pop() { pending = Some(Value::Array(values)); }
                        continue;
                    }
                    b',' => { self.pos += 1; if let Some(Frame::Array(_, state)) = stack.last_mut() { *state = 2; } continue; }
                    _ => return None,
                },
                Some(Frame::Array(_, 0)) if byte == b']' => {
                    self.pos += 1;
                    if let Some(Frame::Array(values, _)) = stack.pop() { pending = Some(Value::Array(values)); }
                    continue;
                }
                Some(Frame::Object(_, _, state)) if *state != 4 => {
                    match (*state, byte) {
                        (0, b'}') | (1, b'}') => {
                            self.pos += 1;
                            if let Some(Frame::Object(values, _, _)) = stack.pop() { pending = Some(Value::Object(values)); }
                        }
                        (1, b',') => { self.pos += 1; *state = 2; }
                        (0 | 2, b'"') => {
                            let key = self.string()?;
                            if let Some(Frame::Object(_, slot, state)) = stack.last_mut() { *slot = Some(key); *state = 3; }
                        }
                        (3, b':') => { self.pos += 1; *state = 4; }
                        _ => return None,
                    }
                    continue;
                }
                _ => {}
            }
            match byte {
                b'[' => { self.pos += 1; stack.push(Frame::Array(Vec::new(), 0)); }
                b'{' => { self.pos += 1; stack.push(Frame::Object(serde_json::Map::new(), None, 0)); }
                b'"' => pending = Some(Value::String(self.string()?)),
                _ => {
                    let start = self.pos;
                    while let Some(c) = self.text.as_bytes().get(self.pos) {
                        if matches!(c, b' ' | b'\n' | b'\r' | b'\t' | b',' | b']' | b'}') { break; }
                        self.pos += 1;
                    }
                    let token = &self.text[start..self.pos];
                    if let Ok(value) = serde_json::from_str(token) {
                        pending = Some(value);
                        continue;
                    }
                    let number: f64 = token.parse().ok()?;
                    let unsigned = token.strip_prefix('-').unwrap_or(token);
                    let integer_end = unsigned.find(['.', 'e', 'E']).unwrap_or(unsigned.len());
                    let integer = &unsigned[..integer_end];
                    if integer.is_empty() || !integer.bytes().all(|b| b.is_ascii_digit())
                        || (integer.len() > 1 && integer.starts_with('0')) { return None; }
                    let mut valid = String::from("1");
                    valid.push_str(&unsigned[integer_end..]);
                    if let Some(exponent) = valid.find(['e', 'E']) {
                        let tail = valid[exponent + 1..].to_string();
                        valid.truncate(exponent + 1);
                        if let Some(digits) = tail.strip_prefix(['+', '-']) {
                            valid.push_str(&tail[..1]);
                            valid.push_str(&"0".repeat(digits.len()));
                        } else { valid.push_str(&"0".repeat(tail.len())); }
                    }
                    let _: Value = serde_json::from_str(&valid).ok()?;
                    pending = Some(serde_json::json!(if number == 0.0 { 0 } else { 1 }));
                }
            }
        }
    }
}

fn read_json(path: &Path) -> Option<serde_json::Value> {
    let bytes = std::fs::read(path).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    if !safe_depth(&text) { return None; }
    let mut parser = JsonParser { text: &text, pos: 0 };
    let value = parser.value()?;
    parser.whitespace();
    (parser.pos == text.len() && value.is_object()).then_some(value)
}

pub(super) fn plugin_version(skill_dir: &Path, root: &Path) -> Option<String> {
    let mut dir = Some(skill_dir);
    while let Some(path) = dir {
        for name in [".claude-plugin/plugin.json", ".codex-plugin/plugin.json"] {
            if let Some(value) = read_json(&path.join(name)) {
                    if let Some(version) = value
                        .get("version")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim_matches(super::skillmd::whitespace))
                        .filter(|v| !v.is_empty())
                    {
                        return Some(version.into());
                    }
            }
        }
        if path == root {
            break;
        }
        dir = path.parent();
    }
    None
}

pub(super) fn example_data(
    opts: &BuildOptions,
    stats: &mut BuildStats,
) -> Option<serde_json::Value> {
    let path = opts.dotskills_dir.as_ref()?.join("skill-examples.json");
    match std::fs::read(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        result => match result
            .ok()
            .and_then(|_| read_json(&path))
            .filter(|v| v.is_object())
        {
            Some(v) => Some(v),
            None => {
                stats.warnings.push(BuildWarning {
                    code: "examples-invalid".into(),
                    message: "예시 파일을 읽을 수 없습니다".into(),
                });
                None
            }
        },
    }
}
pub(super) fn examples(data: Option<&serde_json::Value>, name: &str, desc: &str) -> String {
    let Some(data) = data else {
        return "[]".into();
    };
    let Some(cur) = data
        .get("current_prompt_version")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    else {
        return "[]".into();
    };
    let Some(entry) = data.get(name) else {
        return "[]".into();
    };
    let digest = format!(
        "{:x}",
        Sha256::digest(serde_json::to_string(&[name, desc]).unwrap().as_bytes())
    );
    if entry.get("desc_hash").and_then(|v| v.as_str()) != Some(&digest)
        || entry.get("prompt_version").and_then(|v| v.as_str()) != Some(cur)
    {
        return "[]".into();
    }
    let values: Vec<_> = entry
        .get("examples")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str())
        .map(|s| s.trim_matches(super::skillmd::whitespace))
        .filter(|s| !s.is_empty())
        .take(5)
        .collect();
    serde_json::to_string(&values).unwrap()
}
fn truthy(v: Option<&serde_json::Value>) -> bool {
    match v {
        None | Some(serde_json::Value::Null) | Some(serde_json::Value::Bool(false)) => false,
        Some(serde_json::Value::String(s)) if s.is_empty() => false,
        Some(serde_json::Value::Number(n)) if n.as_f64() == Some(0.0) => false,
        _ => true,
    }
}
pub(super) fn spector(opts: &BuildOptions, hash: &str) -> Option<String> {
    let path = opts
        .dotskills_dir
        .as_ref()?
        .join("state/spector")
        .join(format!("{}.json", hash.strip_prefix("sha256:")?));
    let data = read_json(&path)?;
    let llm = data
        .get("llm")
        .filter(|v| v.is_object() && !truthy(v.get("error")));
    let verdict = llm.or_else(|| data.get("static"))?;
    if !verdict.is_object() || truthy(verdict.get("error")) {
        return None;
    }
    let value = verdict
        .get("recommendation")?
        .as_str()?
        .trim_matches(super::skillmd::whitespace);
    let mut result = String::new();
    let mut separator = false;
    for c in value.chars() {
        if super::skillmd::whitespace(c) || c == '-' {
            separator = true;
        } else {
            if separator {
                result.push('_');
                separator = false;
            }
            result.push(c.to_ascii_uppercase());
        }
    }
    if separator {
        result.push('_');
    }
    (!result.is_empty()).then_some(result)
}

pub(super) fn read_skill(path: &Path) -> std::io::Result<String> {
    std::fs::read_to_string(path)
}
