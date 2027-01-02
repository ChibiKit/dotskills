//! List the working files the way module-map.mjs does and sort them into sources, maps and unknown text.
use super::Result;
use regex::Regex;
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    process::Command,
};

const LANG_MAP: &str = include_str!("../../../../plugins/modular-build/lang-map.json");
const SETTINGS: &str = ".modular-build.json";
pub const MAP: &str = "MODULE_MAP.md";
pub const NESTED_MAP: &str = "docs/MODULE_MAP.md";

#[derive(Deserialize)]
struct LangMap {
    source: Vec<String>,
    data: Vec<String>,
    generated: Vec<String>,
    ignore: Vec<String>,
    names: HashMap<String, String>,
}

#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub soft: usize,
    pub hard: usize,
    skip_dirs: Vec<String>,
    ignore: Vec<String>,
    ext: Option<serde_json::Value>,
}
impl Default for Settings {
    fn default() -> Self {
        let skip = "node_modules .git __pycache__ dist build out .next .astro .venv venv coverage .pytest_cache .mypy_cache .ruff_cache vendor target logs backups";
        Self {
            soft: 400,
            hard: 800,
            skip_dirs: skip.split(' ').map(String::from).collect(),
            ignore: Vec::new(),
            ext: None,
        }
    }
}

pub fn settings(root: &Path) -> std::result::Result<Settings, i32> {
    let text = match fs::read_to_string(root.join(SETTINGS)) {
        Ok(text) => text,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Settings::default()),
        Err(e) => {
            eprintln!("파일 읽기 실패: {SETTINGS} — {e}");
            return Err(1);
        }
    };
    serde_json::from_str(&text).map_err(|e| {
        eprintln!(".modular-build.json 파싱 실패: {e}");
        2
    })
}

pub fn dirname(rel: &str) -> &str {
    rel.rsplit_once('/').map_or(".", |(dir, _)| dir)
}
pub fn basename(rel: &str) -> &str {
    rel.rsplit('/').next().unwrap_or(rel)
}
pub fn extension(name: &str) -> String {
    match name.rfind('.') {
        Some(at) if at > 0 => name[at..].to_lowercase(),
        _ => String::new(),
    }
}
fn glob(pattern: &str) -> Result<Regex> {
    let part = |s: &str| {
        s.split('*')
            .map(regex::escape)
            .collect::<Vec<_>>()
            .join("[^/]*")
    };
    let body = pattern.split("**").map(part).collect::<Vec<_>>().join(".*");
    Ok(Regex::new(&format!("^{body}$"))?)
}
pub fn entry_at(path: &Path) -> std::io::Result<Option<fs::Metadata>> {
    match path.symlink_metadata() {
        Ok(meta) => Ok(Some(meta)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub struct Checker {
    pub root: PathBuf,
    pub settings: Settings,
    ignore: Vec<Regex>,
    kinds: HashMap<String, bool>,
    names: HashMap<String, bool>,
    only: Option<HashSet<String>>,
    recursive: bool,
    pub strict: bool,
    pub read_failures: usize,
}

/// Files in listing order. A count is missing when the file could not be read.
pub type Sources = Vec<(String, Option<usize>)>;

pub struct Inspected {
    pub sources: Sources,
    pub maps: Vec<String>,
    pub unknown: Vec<String>,
}

impl Checker {
    pub fn new(root: PathBuf, settings: Settings, recursive: bool, strict: bool) -> Result<Self> {
        let lang: LangMap = serde_json::from_str(LANG_MAP)?;
        let others = [lang.data, lang.generated, lang.ignore].concat();
        let kinds = lang.source.into_iter().map(|ext| (ext, true));
        let only = match &settings.ext {
            None => None,
            Some(value) => {
                let list: Vec<String> = serde_json::from_value(value.clone())
                    .map_err(|_| ".modular-build.json 설정 오류: ext는 문자열 배열이어야 합니다.")?;
                Some(list.iter().map(|ext| ext.to_lowercase()).collect())
            }
        };
        Ok(Self {
            ignore: settings.ignore.iter().map(|g| glob(g)).collect::<Result<_>>()?,
            kinds: kinds.chain(others.into_iter().map(|ext| (ext, false))).collect(),
            names: lang.names.into_iter().map(|(name, kind)| (name, kind == "source")).collect(),
            root,
            settings,
            only,
            recursive,
            strict,
            read_failures: 0,
        })
    }

    /// Whether the name is source, or None when the language map does not know it.
    fn classify(&self, name: &str) -> Option<bool> {
        self.names.get(name).or_else(|| self.kinds.get(&extension(name))).copied()
    }
    fn is_source(&self, name: &str) -> bool {
        match &self.only {
            Some(list) => list.contains(&extension(name)),
            None => self.classify(name) == Some(true),
        }
    }

    pub fn report(&mut self, rel: &str, error: &std::io::Error) {
        self.read_failures += 1;
        eprintln!("파일 읽기 실패: {rel} — {error}");
    }

    fn ignored(&self, rel: &str) -> bool {
        self.ignore.iter().any(|re| re.is_match(rel))
    }
    fn excluded_dir(&self, rel: &str) -> bool {
        let name = basename(rel);
        // A vendor folder below `src` is the project's own module. module-map.mjs has the same rule.
        let own = name == "vendor" && dirname(rel).split('/').any(|part| part == "src");
        name.starts_with('.') || (!own && self.settings.skip_dirs.iter().any(|dir| dir == name)) || self.ignored(rel)
    }
    fn excluded(&self, rel: &str) -> bool {
        if rel == SETTINGS || basename(rel) == ".git" || self.ignored(rel) {
            return true;
        }
        let mut dir = dirname(rel);
        while dir != "." {
            if self.excluded_dir(dir) {
                return true;
            }
            dir = dirname(dir);
        }
        false
    }

    fn walk(&mut self, dir: &str, out: &mut Vec<String>) {
        let entries = fs::read_dir(self.root.join(dir)).and_then(|list| list.collect::<std::io::Result<Vec<_>>>());
        let entries = match entries {
            Ok(entries) => entries,
            Err(e) => return self.report(if dir.is_empty() { "." } else { dir }, &e),
        };
        // Each filesystem lists in its own order; module-map.mjs sorts by UTF-16 code units too.
        let mut entries: Vec<_> = entries.into_iter().map(|entry| (entry.file_name().to_string_lossy().into_owned(), entry)).collect();
        entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
        for (name, entry) in entries {
            let rel = if dir.is_empty() { name } else { format!("{dir}/{name}") };
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => {
                    if !self.excluded_dir(&rel) {
                        self.walk(&rel, out);
                    }
                }
                Ok(_) => out.push(rel),
                Err(e) => self.report(&rel, &e),
            }
        }
    }

    fn git(&self, args: &[&str]) -> Result<String> {
        let out = Command::new("git").args(args).current_dir(&self.root).output()?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned().into());
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }

    /// Tracked files, plus unignored new files for the recursive check. None outside a repository.
    fn indexed(&self) -> Result<Option<Vec<String>>> {
        let mut dir = self.root.as_path();
        while entry_at(&dir.join(".git"))?.is_none() {
            let Some(parent) = dir.parent() else { return Ok(None) };
            dir = parent;
        }
        let top = fs::canonicalize(self.git(&["rev-parse", "--show-toplevel"])?.trim_end_matches(['\r', '\n']))?;
        let here = fs::canonicalize(&self.root)?;
        let Ok(from_top) = here.strip_prefix(&top) else { return Ok(None) };
        let listed = self.git(&["ls-files", "--cached", "--stage", "-z", "--", "."])?;
        if !from_top.as_os_str().is_empty() && listed.is_empty() {
            return Ok(None);
        }
        let mut files: Vec<String> = listed
            .split('\0')
            .filter(|entry| entry.starts_with("100644 ") || entry.starts_with("100755 "))
            .filter_map(|entry| Some(entry.split_once('\t')?.1.to_owned()))
            .collect();
        if self.recursive {
            let added = self.git(&["ls-files", "--others", "--exclude-standard", "-z", "--", "."])?;
            files.extend(added.split('\0').filter(|file| !file.is_empty()).map(String::from));
        }
        Ok(Some(files))
    }

    /// An indexed file may have become a link or a directory in the working tree.
    fn is_working_file(&self, rel: &str) -> std::io::Result<bool> {
        for (at, _) in rel.match_indices('/') {
            if !entry_at(&self.root.join(&rel[..at]))?.is_some_and(|meta| meta.is_dir()) {
                return Ok(false);
            }
        }
        Ok(entry_at(&self.root.join(rel))?.is_some_and(|meta| meta.is_file()))
    }

    fn scan(&mut self) -> Vec<String> {
        let indexed = self.indexed().unwrap_or_else(|e| {
            let detail = e.to_string().lines().collect::<Vec<_>>().join(" ");
            eprintln!("Git 목록 조회 실패, 디렉터리 순회: {detail}");
            None
        });
        let listed = indexed.unwrap_or_else(|| {
            let mut out = Vec::new();
            self.walk("", &mut out);
            out
        });
        let mut seen = HashSet::new();
        let mut files = Vec::new();
        for rel in listed {
            if self.excluded(&rel) {
                continue;
            }
            match self.is_working_file(&rel) {
                Ok(true) if seen.insert(rel.clone()) => files.push(rel),
                Ok(_) => {}
                Err(e) => self.report(&rel, &e),
            }
        }
        files
    }

    fn is_text(&mut self, rel: &str) -> bool {
        const SAMPLE: u64 = 8192;
        let mut bytes = Vec::new();
        let read = fs::File::open(self.root.join(rel)).and_then(|file| file.take(SAMPLE).read_to_end(&mut bytes));
        if let Err(e) = read {
            self.report(rel, &e);
            return false;
        }
        !bytes.contains(&0)
    }

    pub fn inspect(&mut self) -> Inspected {
        let mut found = Inspected { sources: Vec::new(), maps: Vec::new(), unknown: Vec::new() };
        for rel in self.scan() {
            let name = basename(&rel);
            if name == MAP {
                found.maps.push(rel.clone());
            }
            if self.is_source(name) {
                let count = match fs::read(self.root.join(&rel)) {
                    Ok(bytes) => Some(1 + bytes.iter().filter(|b| **b == b'\n').count()),
                    Err(e) => {
                        self.report(&rel, &e);
                        None
                    }
                };
                found.sources.push((rel, count));
            } else if self.classify(name).is_none() && self.is_text(&rel) {
                found.unknown.push(rel);
            }
        }
        found.unknown.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        found
    }
}
