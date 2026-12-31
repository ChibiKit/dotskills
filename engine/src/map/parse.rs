//! Read the first design sentence and extract declarations outside comments and literals.
use regex::Regex;
use std::sync::LazyLock;

#[derive(Clone, Copy)]
pub(super) enum Language {
    Rust,
    Script,
    Python,
}
impl Language {
    pub fn from_ext(ext: &str) -> Option<Self> {
        match ext {
            "rs" => Some(Self::Rust),
            "js" | "jsx" | "ts" | "tsx" | "mjs" | "cjs" | "mts" | "cts" => Some(Self::Script),
            "py" | "pyi" => Some(Self::Python),
            _ => None,
        }
    }
}

macro_rules! pattern {
    ($s:expr) => {{
        static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap());
        &*RE
    }};
}

pub(super) fn intent(lang: Language, src: &str) -> &str {
    let mut lines = src.trim_start_matches('\u{feff}').lines().map(str::trim);
    while let Some(line) = lines.next() {
        if line.is_empty() || line.starts_with("#!") {
            continue;
        }
        match lang {
            Language::Rust => match line.strip_prefix("//!").map(str::trim) {
                Some("") => continue,
                Some(text) => return text,
                None => return "",
            },
            Language::Python => {
                if line.starts_with('#') {
                    continue;
                }
                let line = line.strip_prefix(['r', 'R', 'u', 'U']).unwrap_or(line);
                for quote in ["\"\"\"", "'''"] {
                    if let Some(first) = line.strip_prefix(quote) {
                        for part in std::iter::once(first).chain(lines) {
                            let text = part.split(quote).next().unwrap_or_default().trim();
                            if !text.is_empty() || part.contains(quote) {
                                return text;
                            }
                        }
                        return "";
                    }
                }
                return "";
            }
            Language::Script => {
                if pattern!(r#"^["']use (strict|client|server)["'];?$"#).is_match(line) {
                    continue;
                }
                if let Some(text) = line.strip_prefix("//").map(str::trim) {
                    if text.is_empty()
                        || pattern!(r"^(?:eslint|@(?:no)?flow|@ts-|biome-|/\s*<reference)")
                            .is_match(text)
                    {
                        continue;
                    }
                    return text;
                }
                let Some(first) = line.strip_prefix("/*") else {
                    return "";
                };
                let doc = first.starts_with('*');
                for part in std::iter::once(first).chain(lines.by_ref()) {
                    let text = part
                        .split("*/")
                        .next()
                        .unwrap_or_default()
                        .trim_start_matches('*')
                        .trim();
                    if doc && !text.is_empty() {
                        return text;
                    }
                    if part.contains("*/") {
                        break;
                    }
                }
            }
        }
    }
    ""
}

// A slash after an operand is division. At expression start, skip the full
// regex, including escaped delimiters and slashes inside character classes.
fn slash_end(src: &str, start: usize) -> usize {
    let before = src[..start].trim_end();
    let word = before
        .rsplit(|c: char| !c.is_alphanumeric() && c != '_' && c != '$')
        .next();
    let expression = before.is_empty()
        || before.ends_with(|c| "=([{,:;!?&|>+-*%~^".contains(c))
        || matches!(
            word,
            Some("return" | "throw" | "case" | "yield" | "await" | "typeof" | "void")
        );
    if expression {
        let regex =
            pattern!(r"^/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/\\\[\r\n])+/[a-z]*");
        if let Some(token) = regex.find(&src[start..]) {
            return start + token.end();
        }
    }
    start + 1
}

fn template_tail(src: &str, cursor: usize, templates: &mut Vec<usize>) -> usize {
    for part in pattern!(r"(?s)\\.|`|\$\{").find_iter(&src[cursor..]) {
        if part.as_str().starts_with('\\') {
            continue;
        }
        if part.as_str() == "${" {
            templates.push(0);
        }
        return cursor + part.end();
    }
    src.len()
}

fn mask_range(bytes: &mut [u8]) {
    for b in bytes {
        if *b != b'\n' {
            *b = b' ';
        }
    }
}

// shortcut: lexical declarations only, use a grammar for macro expansion or scope resolution.
pub(super) fn extract(lang: Language, src: &str) -> (Vec<String>, Vec<String>) {
    let (tokens, decl, dep) = match lang {
        Language::Rust => (
            pattern!(
                r##"(?s)//[^\n]*|/\*.*?\*/|'(?:\\.|[^'\\\n])'|\b[bc]?r(#*)"|"(?:\\.|[^"\\])*""##
            ),
            pattern!(
                r"(?m)^\s*pub\s+(?:(?:async|unsafe|const|extern)\s+)*(?:fn|struct|enum|trait|type|mod|const|static|union)\s+(\w+)"
            ),
            pattern!(r"(?m)^\s*(?:pub\s+)?use\s+([^;]+);"),
        ),
        Language::Python => (
            pattern!(r#"(?s)#[^\n]*|""".*?"""|'''.*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'"#),
            pattern!(r"(?m)^(?:async\s+)?(?:def|class)\s+([^\W_]\w*)"),
            pattern!(r"(?m)^[ \t]*(?:from[ \t]+([\w.]+)|import[ \t]+([\w., \t]+))"),
        ),
        Language::Script => (
            pattern!(
                r#"(?s)//[^\n]*|/\*.*?\*/|[`{}/]|(?:\b(?:from|import)\s*|\b(?:require|import)\s*\(\s*)["']([^"'\r\n]+)["']|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'"#
            ),
            pattern!(
                r"(?m)^\s*export\s+(?:(?:default|async|declare|abstract)\s+)*(?:function\s*\*?|class|const|let|var|type|interface|enum)\s+([\w$]+)"
            ),
            pattern!(r"(?m)^\s*export\s*\{([^}]+)\}"),
        ),
    };
    let mut deps = Vec::new();
    let mut code = src.as_bytes().to_vec();
    let mut cursor = 0;
    // Stack entries count braces inside nested template interpolations.
    let mut templates: Vec<usize> = Vec::new();
    let mut outer = 0;
    while let Some(cap) = tokens.captures_at(src, cursor) {
        let token = cap.get(0).unwrap();
        let start = token.start();
        cursor = token.end();
        match lang {
            Language::Rust => {
                if let Some(hashes) = cap.get(1) {
                    let end = format!("\"{}", hashes.as_str());
                    cursor = src[cursor..]
                        .find(&end)
                        .map_or(src.len(), |n| cursor + n + end.len());
                }
            }
            Language::Script => {
                let mut template = false;
                match token.as_str() {
                    "`" => {
                        if templates.is_empty() {
                            outer = start;
                        }
                        template = true;
                    }
                    "{" | "}" if templates.is_empty() => continue,
                    "{" | "}" => {
                        let depth = templates.last_mut().unwrap();
                        if token.as_str() == "{" {
                            *depth += 1;
                        } else if *depth > 0 {
                            *depth -= 1;
                        } else {
                            templates.pop();
                            template = true;
                        }
                    }
                    "/" => cursor = slash_end(src, start),
                    _ => {
                        if templates.is_empty() {
                            if let Some(d) = cap.get(1) {
                                deps.push(d.as_str().to_owned());
                            }
                        }
                    }
                }
                if template {
                    cursor = template_tail(src, cursor, &mut templates);
                    if templates.is_empty() {
                        mask_range(&mut code[outer..cursor]);
                        continue;
                    }
                }
            }
            Language::Python => {}
        }
        mask_range(&mut code[start..cursor]);
    }
    let code = std::str::from_utf8(&code).expect("whole UTF-8 tokens masked");
    let mut symbols: Vec<_> = decl.captures_iter(code).map(|c| c[1].to_owned()).collect();
    for c in dep.captures_iter(code) {
        let value = c.iter().skip(1).flatten().next().unwrap().as_str();
        match lang {
            Language::Script => symbols.extend(
                value
                    .split(',')
                    .filter_map(|s| s.split_whitespace().last())
                    .map(String::from),
            ),
            Language::Rust => deps.push(value.split_whitespace().collect::<Vec<_>>().join(" ")),
            Language::Python => deps.extend(
                value
                    .split(',')
                    .filter_map(|s| s.split_whitespace().next())
                    .map(String::from),
            ),
        }
    }
    (symbols, deps)
}
