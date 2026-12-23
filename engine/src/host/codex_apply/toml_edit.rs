// 뼈대(ds12a): `~/.codex/config.toml` 의 `[plugins]` 절만 바이트 단위로 고치는 순수 라이브러리. 새 크레이트는 더하지 않는다.
// 파싱 검증(문법·중복)은 `toml` 크레이트로 해도 되지만 쓰기는 글자 편집이다. 규칙은 `.dualtrack/ds12a/spec.md`.
use crate::host::claude_apply::ApplyError;
use std::collections::BTreeSet;

/// 바꿀 플러그인 키(`이름@마켓`, 파일에 적힌 대소문자 그대로)의 두 집합. 둘의 교집합이 있으면 `toml-input` 오류.
#[derive(Debug, Clone, Copy)]
pub struct PluginsInput<'a> {
    /// `enabled = true` 여야 하는 키(표가 없으면 새로 만든다).
    pub on: &'a BTreeSet<String>,
    /// `enabled = false` 여야 하는 키(config 에 이미 있는 것만 바꾼다; 표를 지우지도 새로 만들지도 않는다).
    pub off: &'a BTreeSet<String>,
}

/// [`plan_codex_plugins`] 의 출력.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TomlPlan {
    /// 새 바이트. 바꿀 것이 없으면 `None`(= changed=false, 다시 쓰지 않는다).
    pub new_bytes: Option<Vec<u8>>,
    /// 바뀐(값을 뒤집었거나 줄·표를 더한) 키, 키 바이트 순, 중복 없음.
    pub changed_keys: Vec<String>,
}

/// `[plugins]` 안의 항목 하나(파일 순서).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginEntry {
    /// 디코딩한 키.
    pub key: String,
    /// `enabled` 가 불리언이면 그 값, 없거나 불리언이 아니면 `None`.
    pub enabled: Option<bool>,
}

/// `bytes`(`None` = 파일 없음)를 검증하고 `[plugins]` 편집을 계획한다. 아무것도 쓰지 않는다.
pub fn plan_codex_plugins(bytes: Option<&[u8]>, input: &PluginsInput) -> Result<TomlPlan, ApplyError> {
    if !input.on.is_disjoint(input.off) {
        return Err(error("toml-input"));
    }
    let document = validated(bytes)?;
    if input.on.is_empty() && input.off.is_empty() {
        return Ok(TomlPlan { new_bytes: None, changed_keys: Vec::new() });
    }
    if let Some(plugins) = document.get("plugins") {
        let table = plugins.as_table().ok_or_else(|| error("toml-shape"))?;
        for key in input.on.union(input.off) {
            if let Some(value) = table.get(key) {
                let entry = value.as_table().ok_or_else(|| error("toml-shape"))?;
                if entry.get("enabled").is_some_and(|v| !v.is_bool()) {
                    return Err(error("toml-shape"));
                }
            }
        }
    }
    edit_plugins(bytes.unwrap_or_default(), &document, input)
}

#[derive(Default)]
struct Location {
    header_end: Option<usize>,
    last_end: usize,
    newline: &'static str,
    value: Option<(usize, usize)>,
    inline: Option<(usize, usize)>,
}

fn edit_plugins(bytes: &[u8], document: &toml::Value, input: &PluginsInput) -> Result<TomlPlan, ApplyError> {
    use std::collections::BTreeMap;
    let source = std::str::from_utf8(bytes).map_err(|_| error("toml-unparseable"))?;
    let bom = if source.starts_with('\u{feff}') { 3 } else { 0 };
    let body = &source[bom..];
    let mut locations: BTreeMap<String, Location> = BTreeMap::new();
    let mut section = Vec::new();
    let mut root_inline = false;
    for (begin, end) in statements(body) {
        let raw = &body[begin..end];
        let leading = raw.len() - raw.trim_start().len();
        let line = &raw[leading..];
        if line.starts_with('#') || line.trim().is_empty() { continue; }
        if line.starts_with('[') {
            if let Some(close) = find_unquoted(line, b']') {
                section = key_path(&line[1..close]);
                if section.len() == 2 && section[0] == "plugins" {
                    let loc = locations.entry(section[1].clone()).or_default();
                    loc.header_end = Some(end);
                    loc.last_end = end;
                    loc.newline = if raw.ends_with("\r\n") { "\r\n" } else { "\n" };
                }
            }
            continue;
        }
        let Some(eq) = find_unquoted(line, b'=') else { continue; };
        let mut path = section.clone();
        path.extend(key_path(&line[..eq]));
        let value_start = begin + leading + eq + 1;
        let value_start = value_start + body[value_start..end].len() - body[value_start..end].trim_start().len();
        if path.len() == 1 && path[0] == "plugins" && body[value_start..].starts_with('{') { root_inline = true; }
        if path.len() < 2 || path[0] != "plugins" { continue; }
        if section.len() > 2 && section[0] == "plugins" { continue; }
        let loc = locations.entry(path[1].clone()).or_default();
        if section.len() == 2 && section[0] == "plugins" && section[1] == path[1] { loc.last_end = end; }
        if path.len() == 3 && path[2] == "enabled" {
            let length = if body[value_start..].starts_with("true") { 4 } else { 5 };
            loc.value = Some((value_start, value_start + length));
        } else if path.len() == 2 && body[value_start..].starts_with('{') {
            let value = &body[value_start..end];
            if let Some(close) = inline_close(&mask_comments(value)) { loc.inline = Some((value_start, value_start + close)); }
        }
    }
    let table = document.get("plugins").and_then(toml::Value::as_table);
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    let mut changed = BTreeSet::new();
    let mut missing = Vec::new();
    for key in input.on.union(input.off) {
        let want = input.on.contains(key);
        let entry = table.and_then(|t| t.get(key));
        let current = entry.and_then(|e| e.get("enabled")).and_then(toml::Value::as_bool);
        if current == Some(want) || (!want && current.is_none()) { continue; }
        if root_inline { return Err(error("toml-unsupported")); }
        if entry.is_none() { if want { missing.push(key); changed.insert(key.clone()); } continue; }
        let Some(loc) = locations.get(key) else {
            if want { missing.push(key); changed.insert(key.clone()); }
            continue;
        };
        if let Some((a,b)) = loc.value {
            edits.push((a,b, if want { "true" } else { "false" }.to_owned()));
        } else if let Some((a,b)) = loc.inline {
            let inner = &body[a+1..b];
            if let Some((start, finish)) = inline_enabled(&mask_comments(inner)) {
                edits.push((a+1+start,a+1+finish, if want { "true" } else { "false" }.to_owned()));
            } else if current.is_some() {
                return Err(error("toml-unsupported"));
            } else if want {
                if inner.contains('\n') { return Err(error("toml-unsupported")); }
                let trimmed = inner.trim_end();
                if trimmed.ends_with(',') { return Err(error("toml-unsupported")); }
                if trimmed.is_empty() { edits.push((a+1,b," enabled = true ".to_owned())); }
                else { let pos = a+1+trimmed.len(); edits.push((pos,pos,", enabled = true".to_owned())); }
            }
        } else if loc.header_end.is_some() && want {
            let pos = loc.last_end;
            let insertion = if pos > 0 && body.as_bytes()[pos-1] == b'\n' { format!("enabled = true{}", loc.newline) } else { format!("{}enabled = true", loc.newline) };
            edits.push((pos,pos,insertion));
        } else { return Err(error("toml-unsupported")); }
        changed.insert(key.clone());
    }
    if !missing.is_empty() {
        let crlf = body.as_bytes().windows(2).filter(|w| *w == b"\r\n").count();
        let lf = body.bytes().filter(|c| *c == b'\n').count() - crlf;
        let nl = if crlf > lf { "\r\n" } else { "\n" };
        let mut add = String::new();
        if !body.is_empty() {
            if !body.ends_with('\n') { add.push_str(nl); }
            let previous = body.strip_suffix('\n').unwrap_or(body).strip_suffix('\r').unwrap_or(body.strip_suffix('\n').unwrap_or(body));
            if !body.ends_with('\n') || !previous.rsplit('\n').next().unwrap_or("").trim().is_empty() { add.push_str(nl); }
        }
        for (i,key) in missing.iter().enumerate() {
            if i > 0 { add.push_str(nl); }
            add.push_str("[plugins.\""); add.push_str(&escape_key(key)); add.push_str("\"]"); add.push_str(nl);
            add.push_str("enabled = true"); add.push_str(nl);
        }
        edits.push((body.len(),body.len(),add));
    }
    if edits.is_empty() { return Ok(TomlPlan { new_bytes: None, changed_keys: Vec::new() }); }
    edits.sort_by_key(|e| e.0);
    let mut out = String::with_capacity(source.len());
    out.push_str(&source[..bom]);
    let mut pos = 0;
    for (a,b,replacement) in edits { out.push_str(&body[pos..a]); out.push_str(&replacement); pos = b; }
    out.push_str(&body[pos..]);
    // A difficult inline string can conceal a token from the byte scanner.
    // Never report success unless every requested change actually took effect.
    let result = validated(Some(out.as_bytes())).map_err(|_| error("toml-unsupported"))?;
    for key in &changed {
        let actual = result.get("plugins").and_then(|p| p.get(key))
            .and_then(|p| p.get("enabled")).and_then(toml::Value::as_bool);
        if actual != Some(input.on.contains(key)) { return Err(error("toml-unsupported")); }
    }
    Ok(TomlPlan { new_bytes: Some(out.into_bytes()), changed_keys: changed.into_iter().collect() })
}

// Keep byte offsets intact while excluding comments from structural scans.
fn mask_comments(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut masked = bytes.to_vec();
    let (mut i, mut quote, mut triple, mut comment) = (0, 0u8, false, false);
    while i < bytes.len() {
        let c = bytes[i];
        if comment {
            if c == b'\n' { comment = false; } else if c != b'\r' { masked[i] = b' '; }
        } else if quote != 0 {
            if quote == b'"' && c == b'\\' { i += 1; }
            else if c == quote {
                if triple {
                    if bytes.get(i..i + 3) == Some(&[quote, quote, quote]) {
                        while bytes.get(i + 1) == Some(&quote) { i += 1; }
                        quote = 0;
                    }
                } else { quote = 0; }
            }
        } else if c == b'#' {
            comment = true;
            masked[i] = b' ';
        } else if c == b'"' || c == b'\'' {
            quote = c;
            triple = bytes.get(i..i + 3) == Some(&[c, c, c]);
            if triple { i += 2; }
        }
        i += 1;
    }
    String::from_utf8(masked).expect("masking preserves UTF-8")
}

fn inline_enabled(inner: &str) -> Option<(usize, usize)> {
    for (offset, end) in inline_parts(inner) {
        let part = &inner[offset..end];
        if let Some(eq) = find_unquoted(part, b'=') {
            if key_path(&part[..eq]) == ["enabled"] {
                let tail = &part[eq+1..];
                let start = offset + eq + 1 + tail.len() - tail.trim_start().len();
                let len = if inner[start..].starts_with("true") { 4 } else if inner[start..].starts_with("false") { 5 } else { return None; };
                return Some((start,start+len));
            }
        }
    }
    None
}

fn inline_parts(inner: &str) -> Vec<(usize, usize)> {
    let bytes = inner.as_bytes();
    let (mut start, mut i, mut depth, mut quote, mut triple) = (0, 0, 0usize, 0u8, false);
    let mut result = Vec::new();
    while i < bytes.len() {
        let c = bytes[i];
        if quote != 0 {
            if quote == b'"' && c == b'\\' { i += 1; }
            else if c == quote {
                if triple {
                    if bytes.get(i..i + 3) == Some(&[quote, quote, quote]) {
                        while bytes.get(i + 1) == Some(&quote) { i += 1; }
                        quote = 0;
                    }
                } else { quote = 0; }
            }
        } else {
            match c {
                b'"' | b'\'' => { quote = c; triple = bytes.get(i..i + 3) == Some(&[c, c, c]); if triple { i += 2; } },
                b'[' | b'{' => depth += 1,
                b']' | b'}' => depth = depth.saturating_sub(1),
                b',' if depth == 0 => { result.push((start, i)); start = i + 1; },
                _ => {}
            }
        }
        i += 1;
    }
    result.push((start, bytes.len()));
    result
}

fn inline_close(value: &str) -> Option<usize> {
    let bytes = value.as_bytes();
    let (mut i, mut depth, mut quote, mut triple) = (0, 0usize, 0u8, false);
    while i < bytes.len() {
        let c = bytes[i];
        if quote != 0 {
            if quote == b'"' && c == b'\\' { i += 1; }
            else if c == quote {
                if triple {
                    if bytes.get(i..i + 3) == Some(&[quote, quote, quote]) {
                        while bytes.get(i + 1) == Some(&quote) { i += 1; }
                        quote = 0;
                    }
                } else { quote = 0; }
            }
        } else {
            match c {
                b'"' | b'\'' => { quote = c; triple = bytes.get(i..i + 3) == Some(&[c, c, c]); if triple { i += 2; } },
                b'{' => depth += 1,
                b'}' => { depth = depth.saturating_sub(1); if depth == 0 { return Some(i); } },
                _ => {}
            }
        }
        i += 1;
    }
    None
}

fn escape_key(key: &str) -> String {
    use std::fmt::Write;
    let mut out = String::new();
    for c in key.chars() {
        match c {
            '"' => out.push_str("\\\""), '\\' => out.push_str("\\\\"), '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"), '\r' => out.push_str("\\r"), '\u{8}' => out.push_str("\\b"), '\u{c}' => out.push_str("\\f"),
            c if c <= '\u{1f}' || c == '\u{7f}' => { let _ = write!(out, "\\u{:04X}", c as u32); },
            c => out.push(c),
        }
    }
    out
}

/// `[plugins]` 의 항목을 파일 순서로 돌려준다(`None` = 파일 없음 = 빈 목록). 검증 규칙은 [`plan_codex_plugins`] 와 같다.
pub fn list_codex_plugins(bytes: Option<&[u8]>) -> Result<Vec<PluginEntry>, ApplyError> {
    let document = validated(bytes)?;
    let Some(plugins) = document.get("plugins") else { return Ok(Vec::new()); };
    let table = plugins.as_table().ok_or_else(|| error("toml-shape"))?;
    let source = std::str::from_utf8(bytes.unwrap_or_default()).map_err(|_| error("toml-unparseable"))?.trim_start_matches('\u{feff}');
    let masked = mask_comments(source);
    let mut entries = Vec::with_capacity(table.len());
    let mut seen = BTreeSet::new();
    let mut section = Vec::new();
    for (start, end) in statements(&masked) {
        let statement = masked[start..end].trim();
        if statement.starts_with('[') {
            if let Some(close) = find_unquoted(statement, b']') {
                let open = if statement.starts_with("[[") { 2 } else { 1 };
                section = key_path(&statement[open..close]);
            }
        } else if let Some(eq) = find_unquoted(statement, b'=') {
            let mut path = section.clone();
            path.extend(key_path(&statement[..eq]));
            if path == ["plugins"] {
                let value = statement[eq+1..].trim_start();
                if let Some(inner) = inline_close(value).and_then(|end| value.get(1..end)) {
                    for (a, b) in inline_parts(inner) {
                        let part = &inner[a..b];
                        if let Some(equal) = find_unquoted(part, b'=') {
                            let keys = key_path(&part[..equal]);
                            if let Some(key) = keys.first() {
                                if seen.insert(key.clone()) {
                                    if let Some(value) = table.get(key) {
                                        entries.push(PluginEntry { key: key.clone(), enabled: value.as_table().and_then(|v| v.get("enabled")).and_then(toml::Value::as_bool) });
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if path.len() >= 2 && path[0] == "plugins" {
                let key = &path[1];
                if seen.insert(key.clone()) {
                    if let Some(value) = table.get(key) {
                        entries.push(PluginEntry { key: key.clone(), enabled: value.as_table().and_then(|v| v.get("enabled")).and_then(toml::Value::as_bool) });
                    }
                }
            }
        }
        if section.len() >= 2 && section[0] == "plugins" {
            let key = &section[1];
            if seen.insert(key.clone()) {
                if let Some(value) = table.get(key) {
                    entries.push(PluginEntry { key: key.clone(), enabled: value.as_table().and_then(|v| v.get("enabled")).and_then(toml::Value::as_bool) });
                }
            }
        }
    }
    Ok(entries)
}

// Boundaries of complete top-level statements, retaining byte offsets.
fn statements(source: &str) -> Vec<(usize, usize)> {
    let b = source.as_bytes();
    let (mut start, mut i, mut depth) = (0, 0, 0usize);
    let (mut quote, mut triple, mut comment) = (0u8, false, false);
    let mut out = Vec::new();
    while i < b.len() {
        let c = b[i];
        if comment { if c == b'\n' { comment = false; } }
        else if quote != 0 {
            if quote == b'"' && c == b'\\' { i += 1; }
            else if c == quote {
                if triple { if b.get(i..i+3) == Some(&[quote, quote, quote]) { while b.get(i + 1) == Some(&quote) { i += 1; } quote = 0; } }
                else { quote = 0; }
            }
        } else {
            match c {
                b'#' => comment = true,
                b'"' | b'\'' => { quote = c; triple = b.get(i..i+3) == Some(&[c,c,c]); if triple { i += 2; } },
                b'[' | b'{' => depth += 1,
                b']' | b'}' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
        if c == b'\n' && quote == 0 && depth == 0 { out.push((start, i + 1)); start = i + 1; }
        i += 1;
    }
    if start < b.len() { out.push((start, b.len())); }
    out
}

fn find_unquoted(s: &str, needle: u8) -> Option<usize> {
    let b = s.as_bytes();
    let (mut i, mut quote) = (0, 0u8);
    while i < b.len() {
        let c = b[i];
        if quote != 0 { if quote == b'"' && c == b'\\' { i += 1; } else if c == quote { quote = 0; } }
        else if c == needle { return Some(i); }
        else if c == b'"' || c == b'\'' { quote = c; }
        i += 1;
    }
    None
}

fn key_path(s: &str) -> Vec<String> {
    let mut path = Vec::new();
    let mut rest = s;
    loop {
        let n = find_unquoted(rest, b'.').unwrap_or(rest.len());
        let part = rest[..n].trim();
        let key = if part.starts_with('"') || part.starts_with('\'') {
            let doc = format!("{part} = 0");
            toml::from_str::<toml::Table>(&doc).ok().and_then(|t| t.keys().next().cloned()).unwrap_or_default()
        } else { part.to_owned() };
        path.push(key);
        if n == rest.len() { break; }
        rest = &rest[n+1..];
    }
    path
}

fn error(code: &'static str) -> ApplyError {
    ApplyError { code, message: code.to_owned() }
}

fn validated(bytes: Option<&[u8]>) -> Result<toml::Value, ApplyError> {
    let bytes = bytes.unwrap_or_default();
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    let source = std::str::from_utf8(bytes).map_err(|_| error("toml-unparseable"))?;
    if source.contains('\0') || source.contains('\u{feff}') || excessive_nesting(source) {
        return Err(error("toml-unparseable"));
    }
    toml::from_str(source).map_err(|_| error("toml-unparseable"))
}

// Limit nesting before invoking the recursive parser, including on a small stack.
fn excessive_nesting(source: &str) -> bool {
    let bytes = source.as_bytes();
    let (mut i, mut depth) = (0, 0usize);
    let mut quote = 0u8;
    let mut triple = false;
    let mut comment = false;
    while i < bytes.len() {
        let c = bytes[i];
        if comment {
            if c == b'\n' { comment = false; }
        } else if quote != 0 {
            if quote == b'"' && c == b'\\' { i += 1; }
            else if c == quote {
                if triple {
                    if bytes.get(i..i + 3) == Some(&[quote, quote, quote]) { while bytes.get(i + 1) == Some(&quote) { i += 1; } quote = 0; }
                } else { quote = 0; }
            }
        } else {
            match c {
                b'#' => comment = true,
                b'"' | b'\'' => {
                    quote = c;
                    triple = bytes.get(i..i + 3) == Some(&[c, c, c]);
                    if triple { i += 2; }
                }
                b'[' | b'{' => { depth += 1; if depth > 128 { return true; } }
                b']' | b'}' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
        i += 1;
    }
    false
}

/// `Codex::enabled`(읽기 쪽)가 쓰는 이름 정규화: 마지막 `@` 앞 전체(없으면 키 전체)를 `to_lowercase`.
pub fn plugin_name_lower(key: &str) -> String {
    key.rsplit_once('@').map_or(key, |(name, _)| name).to_lowercase()
}
