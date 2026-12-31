//! Read the strict MODULE_MAP.md format: module headings, file lists, intents and map links.
use regex::Regex;
use std::sync::LazyLock;

pub struct Module {
    pub dir: String,
    /// `dir/**` owns every folder below it.
    pub deep: bool,
    pub lists_files: bool,
    pub files: Vec<String>,
    pub intents: Vec<(String, String)>,
}

impl Module {
    pub fn covers(&self, dir: &str) -> bool {
        dir == self.dir || (self.deep && dir.strip_prefix(&self.dir).is_some_and(|rest| rest.starts_with('/')))
    }
    /// The path as this module lists it, or None when the file belongs elsewhere.
    pub fn relative<'a>(&self, file: &'a str) -> Option<&'a str> {
        let (dir, name) = file.rsplit_once('/').unwrap_or((".", file));
        if !self.covers(dir) {
            return None;
        }
        if !self.deep {
            return Some(name);
        }
        Some(file.strip_prefix(&self.dir).and_then(|rest| rest.strip_prefix('/')).unwrap_or(file))
    }
}

pub struct MapFile {
    pub modules: Vec<Module>,
    /// Relative links to other maps. External URLs are left out.
    pub links: Vec<String>,
    pub todo: usize,
}

macro_rules! pattern {
    ($s:expr) => {{
        static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new($s).unwrap());
        &*RE
    }};
}

/// Drop inline code. A run of backticks closes at the next run at least as long.
fn prose(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(at) = rest.find('`') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let run = rest.len() - rest.trim_start_matches('`').len();
        let end = (1..=run).rev().find_map(|n| rest[n..].find(&rest[..n]).map(|close| n + close + n));
        match end {
            Some(end) => rest = &rest[end..],
            None => {
                out.push('`');
                rest = &rest[1..];
            }
        }
    }
    out + rest
}

pub fn parse(text: &str) -> MapFile {
    let mut map = MapFile { modules: Vec::new(), links: Vec::new(), todo: text.matches("TODO").count() };
    // Examples inside code fences are not declarations.
    let mut fenced = false;
    for line in text.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)) {
        if pattern!(r"^\s*(?:```|~~~)").is_match(line) {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        let links = pattern!(r"(?:\]\(\s*|^\s*\[[^\]]+\]:\s*)<?([^\s)#>]*MODULE_MAP\.md)(?:[>#\s)]|$)");
        for found in links.captures_iter(&prose(line)) {
            if !pattern!(r"^[A-Za-z]+://").is_match(&found[1]) {
                map.links.push(found[1].to_owned());
            }
        }
        if let Some(found) = pattern!(r"^###\s+`([^`]+)`").captures(line) {
            let dir = found[1].trim_end_matches('/');
            let (dir, deep) = match dir.strip_suffix("/**") {
                Some(dir) => (dir.trim_end_matches('/'), true),
                None => (dir, false),
            };
            map.modules.push(Module { dir: dir.into(), deep, lists_files: false, files: Vec::new(), intents: Vec::new() });
            continue;
        }
        let Some(module) = map.modules.last_mut() else { continue };
        if let Some(found) = pattern!(r"^-\s*(?i:의도|intent):\s*`([^`]+)`\s*(.*)$").captures(line) {
            module.intents.push((found[1].to_owned(), found[2].trim().to_owned()));
        }
        if let Some(found) = pattern!(r"^-\s*파일:\s*(.*)$").captures(line) {
            module.lists_files = true;
            let names = pattern!(r"`([^`]+)`").captures_iter(found.get(1).map_or("", |list| list.as_str()));
            module.files.extend(names.map(|name| name[1].split('(').next().unwrap_or_default().trim().to_owned()));
        }
    }
    map
}
