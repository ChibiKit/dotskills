use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillMd {
    pub name: String,
    pub desc: String,
    pub version: Option<String>,
}

pub(crate) fn whitespace(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn scalar(first: &str, rest: &[String]) -> Result<String, &'static str> {
    let block = matches!(first, ">" | ">+" | ">-" | "|" | "|+" | "|-");
    let mut parts = Vec::new();
    if !block {
        parts.push(first);
    }
    parts.extend(rest.iter().map(String::as_str));
    let joined = parts.join(" ");
    let mut result = joined
        .split(whitespace)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if result.starts_with('\'') || result.starts_with('"') {
        let quote = result.chars().next().unwrap();
        if result.len() < 2 || !result.ends_with(quote) {
            return Err("bad-yaml");
        }
        result = result[1..result.len() - 1]
            .trim_matches(whitespace)
            .to_string();
    }
    Ok(result)
}

pub fn parse_skill_md(text: &str) -> Result<SkillMd, &'static str> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.split('\n');
    let fence = |s: &str| {
        s.strip_suffix('\r')
            .unwrap_or(s)
            .trim_end_matches([' ', '\t'])
            == "---"
    };
    let Some(first) = lines.next() else {
        return Err("no-frontmatter");
    };
    if !fence(first) {
        return Err("no-frontmatter");
    }
    let mut boundary = first.len() + 1;
    let mut found_close = false;
    for line in text.split('\n').skip(1) {
        if boundary >= 65536 {
            break;
        }
        if fence(line) {
            found_close = true;
            break;
        }
        boundary += line.len() + 1;
    }
    if !found_close {
        return Err("unclosed-frontmatter");
    }
    let mut offset = first.len() + 1;
    let mut entries: HashMap<String, (String, Vec<String>)> = HashMap::new();
    let mut current: Option<String> = None;
    let mut closed = false;
    for raw in lines {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if fence(line) && offset < 65536 {
            closed = true;
            break;
        }
        if offset >= 65536 {
            break;
        }
        offset += raw.len() + 1;
        if line.starts_with('#') {
            continue;
        }
        if line.is_empty() || line.starts_with([' ', '\t']) {
            if !line.trim_matches(whitespace).is_empty() && current.is_none() {
                return Err("bad-yaml");
            }
            if let Some(key) = &current {
                entries
                    .get_mut(key)
                    .unwrap()
                    .1
                    .push(line.to_string());
            }
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            return Err("bad-yaml");
        };
        let mut chars = key.chars();
        if !chars
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            || !chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            || (!value.is_empty() && !value.starts_with([' ', '\t']))
            || entries.contains_key(key)
        {
            return Err("bad-yaml");
        }
        entries.insert(
            key.to_string(),
            (value.trim_start_matches([' ', '\t']).trim_end_matches(whitespace).to_string(), Vec::new()),
        );
        current = Some(key.to_string());
    }
    if !closed {
        return Err("unclosed-frontmatter");
    }
    let get = |key: &str| -> Result<String, &'static str> {
        match entries.get(key) {
            Some((a, b)) => scalar(a, b),
            None => Ok(String::new()),
        }
    };
    let name = get("name")?;
    let desc = get("description")?;
    let mut version = get("version")?;
    if version.is_empty() {
        if let Some((_, lines)) = entries.get("metadata") {
            'search: for line in lines {
                for piece in line.split(['\n', '\r', '\u{2028}', '\u{2029}']) {
                if let Some(value) = piece.trim_start_matches(whitespace).strip_prefix("version:") {
                    if value.starts_with([' ', '\t']) && value.chars().count() >= 2
                    {
                        version = scalar(value.trim_matches(whitespace), &[])?;
                        break 'search;
                    }
                }
                }
            }
        }
    }
    if name.is_empty() {
        return Err("no-name");
    }
    if name.chars().count() > 200
        || name
            .chars()
            .any(|c| c == '/' || c == '\\' || c <= '\u{1f}' || c == '\u{7f}')
    {
        return Err("bad-name");
    }
    Ok(SkillMd {
        name,
        desc,
        version: if version.is_empty() {
            None
        } else {
            Some(version)
        },
    })
}
