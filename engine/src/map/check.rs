//! Check MODULE_MAP.md files against the tree, with the same output and exit codes as module-map.mjs.
use super::{
    parse::{self, Language},
    Result,
};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf, MAIN_SEPARATOR_STR},
};

mod map_file;
mod scan;
use map_file::{parse as parse_map, MapFile, Module};
use scan::{dirname, entry_at, extension, settings, Checker, Inspected, Sources, MAP, NESTED_MAP};

/// `path.posix.normalize`: resolve `.` and `..` without touching the disk.
fn normalize(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|last| *last != "..") => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    if parts.is_empty() {
        ".".into()
    } else {
        parts.join("/")
    }
}
impl Checker {
    fn read_map(&mut self, rel: &str) -> Option<MapFile> {
        match fs::read(self.root.join(rel)) {
            Ok(bytes) => Some(parse_map(&String::from_utf8_lossy(&bytes))),
            Err(e) => {
                self.report(&rel.replace('/', MAIN_SEPARATOR_STR), &e);
                None
            }
        }
    }

    /// Compare one map with the sources below `base`. Returns whether it drifted.
    fn compare(&self, rel: &str, base: &Path, map: &MapFile, modules: &[&Module], sources: &Sources) -> Result<bool> {
        let (mut no_dir, mut no_file, mut unlisted) = (Vec::new(), Vec::new(), Vec::new());
        for module in modules {
            let dir = &module.dir;
            if entry_at(&base.join(dir))?.is_none() {
                no_dir.push(format!("{dir}{}", if module.deep { "/**" } else { "" }));
                continue;
            }
            if !module.lists_files {
                continue;
            }
            let real: Vec<&str> = sources.iter().filter_map(|(file, _)| module.relative(file)).collect();
            no_file.extend(module.files.iter().filter(|f| !real.contains(&f.as_str())).map(|f| format!("{dir}/{f}")));
            unlisted.extend(real.iter().filter(|f| !module.files.iter().any(|m| m == *f)).map(|f| format!("{dir}/{f}")));
        }
        let mut groups: Vec<(&str, Vec<&str>)> = Vec::new();
        for (file, _) in sources {
            let dir = dirname(file);
            match groups.iter_mut().find(|(known, _)| *known == dir) {
                Some((_, files)) => files.push(file),
                None => groups.push((dir, vec![file])),
            }
        }
        for (dir, files) in groups {
            if !modules.iter().any(|module| module.covers(dir)) {
                unlisted.extend(files.into_iter().map(String::from));
            }
        }
        let (soft, hard) = (self.settings.soft, self.settings.hard);
        let mut big: Vec<_> = sources.iter().filter_map(|(file, n)| n.filter(|n| *n > soft).map(|n| (n, file))).collect();
        big.sort_by_key(|(n, _)| std::cmp::Reverse(*n));
        let over: Vec<_> = big.iter().filter(|(n, _)| *n > hard).map(|(n, file)| format!("{n:>6}줄  {file}")).collect();

        println!("지도: {} · 모듈 {}개 · 소스 {}개", rel.replace('/', MAIN_SEPARATOR_STR), modules.len(), sources.len());
        let show = |label: &str, list: &[String]| {
            const SHOWN: usize = 12;
            if list.is_empty() {
                return;
            }
            println!("\n{label} ({})", list.len());
            for item in list.iter().take(SHOWN) {
                println!("  {item}");
            }
            if list.len() > SHOWN {
                println!("  … 외 {}개", list.len() - SHOWN);
            }
        };
        show("지도에 있으나 사라진 디렉터리", &no_dir);
        show("지도에 있으나 사라진 파일", &no_file);
        show("실제로 있으나 지도에 없음", &unlisted);
        show(&format!("hard({hard}줄) 초과 — 여기에 코드를 더 넣기 전에 분할"), &over);
        if big.len() > over.len() {
            println!("\nsoft({soft}줄) 초과 {}개 — 지도에 분할 계획을 적어라", big.len() - over.len());
        }
        if map.todo > 0 {
            println!("\n미기입 TODO {}개 — 책임/인터페이스/의존이 비면 지도가 아니다", map.todo);
        }
        let drift = no_dir.len() + no_file.len() + unlisted.len();
        if drift > 0 {
            println!("\n결과: 드리프트 {drift}건. 지도를 갱신하라.");
            return Ok(true);
        }
        Ok(false)
    }

    fn matched(&self, sources: &Sources) {
        let over = sources.iter().filter(|(_, n)| n.is_some_and(|n| n > self.settings.hard)).count();
        let debt = if over == 0 { String::new() } else { format!(" (단, hard 초과 {over}개는 부채로 남아 있다)") };
        println!("\n결과: 지도와 실제가 일치.{debt}");
    }

    fn check_root(&mut self, found: &Inspected) -> Result<bool> {
        if !found.unknown.is_empty() {
            println!("미분류 {}건", found.unknown.len());
            for rel in &found.unknown {
                println!("  {rel}");
            }
        }
        let mut main = None;
        for rel in [MAP, NESTED_MAP] {
            if main.is_none() && entry_at(&self.root.join(rel))?.is_some() {
                main = Some(rel);
            }
        }
        let Some(main) = main else {
            println!("MODULE_MAP.md 없음 ({})", self.root.display());
            println!("생성: node <plugin>/scripts/module-map.mjs init");
            return Ok(true);
        };
        let Some(map) = self.read_map(main) else { return Ok(true) };
        let modules: Vec<_> = map.modules.iter().collect();
        let failed = self.compare(main, &self.root, &map, &modules, &found.sources)?;
        let blocked = self.read_failures > 0 || (self.strict && !found.unknown.is_empty());
        if !failed && !blocked {
            self.matched(&found.sources);
        }
        Ok(failed || blocked)
    }

    fn check_all(&mut self, found: &Inspected) -> Result<bool> {
        let maps = &found.maps;
        let has = |file: &str| maps.iter().any(|map| map == file);
        let main = if has(MAP) { MAP } else { NESTED_MAP };
        let mut failures = 0;
        let mut fail = |file: &str, message: String| {
            println!("{file} — {message}");
            failures += 1;
        };
        if !has(main) {
            fail(MAP, "missing root map".into());
        }
        let mut edges: HashMap<&str, Vec<String>> = HashMap::new();
        for file in maps {
            let folder = dirname(file);
            let prefix = if file == main || folder == "." { String::new() } else { format!("{folder}/") };
            let Some(map) = self.read_map(file) else {
                failures += 1;
                continue;
            };
            let mut fail = |message: String| {
                println!("{file} — {message}");
                failures += 1;
            };
            let links = edges.entry(file).or_default();
            for link in &map.links {
                let target = normalize(&format!("{folder}/{link}"));
                if link.starts_with('/') || !has(&target) {
                    fail(format!("broken link {link}"));
                } else {
                    links.push(target);
                }
            }
            let mut local: Sources = Vec::new();
            for (name, count) in &found.sources {
                let Some(rel) = name.strip_prefix(&prefix) else { continue };
                let listed = map.modules.iter().any(|module| module.covers(dirname(rel)));
                // A child map may own a subtree without duplicating its entries in the parent.
                let delegated = !listed
                    && maps.iter().any(|other| {
                        let child = format!("{}/", dirname(other));
                        other != file && other != main && child.starts_with(&prefix) && name.starts_with(&child)
                    });
                if !delegated {
                    local.push((rel.to_owned(), *count));
                }
            }
            let base = self.root.join(&prefix);
            let mut safe = Vec::new();
            for module in &map.modules {
                if module.dir.split(['/', '\\']).any(|part| part == "..") || Path::new(&module.dir).has_root() || Path::new(&module.dir).is_absolute() {
                    fail(format!("invalid directory {}", module.dir));
                    continue;
                }
                safe.push(module);
                for (name, expected) in &module.intents {
                    let rel = normalize(&format!("{}/{name}", module.dir));
                    if !local.iter().any(|(file, _)| *file == rel) || (module.lists_files && !module.files.contains(name)) {
                        fail(format!("missing entry {rel}"));
                        continue;
                    }
                    let bytes = fs::read(base.join(&rel)).map_err(|e| format!("{rel}: {e}"))?;
                    let src = String::from_utf8_lossy(&bytes);
                    let lang = Language::from_ext(extension(&rel).trim_start_matches('.')).unwrap_or(Language::Script);
                    let actual = parse::intent(lang, &src);
                    if actual.is_empty() || actual != expected {
                        fail(format!("{rel} intent mismatch, source = {}", if actual.is_empty() { "(missing)" } else { actual }));
                    }
                }
            }
            let failed = self.compare(file, &base, &map, &safe, &local)? || self.read_failures > 0;
            if !failed {
                self.matched(&local);
            }
            failures += usize::from(failed);
        }
        let mut reached = vec![main];
        let mut at = 0;
        while let Some(file) = reached.get(at).copied() {
            at += 1;
            for link in edges.get(file).into_iter().flatten() {
                if !reached.contains(&link.as_str()) {
                    reached.push(link);
                }
            }
        }
        for file in maps.iter().filter(|file| !reached.contains(&file.as_str())) {
            println!("{file} — missing link from root");
            failures += 1;
        }
        println!("recursive maps={} failures={failures}", maps.len());
        Ok(failures > 0 || self.read_failures > 0 || (self.strict && !found.unknown.is_empty()))
    }
}

struct Options {
    root: PathBuf,
    recursive: bool,
    strict: bool,
}
impl Options {
    /// `parseOptions` in module-map.mjs takes the same options and rejects the rest with the same words.
    fn parse(args: &[String]) -> std::result::Result<Self, String> {
        let (mut root, mut recursive, mut strict) = (None, false, false);
        let mut args = args.iter().map(String::as_str);
        while let Some(arg) = args.next() {
            match arg {
                "--recursive" => recursive = true,
                "--strict" => strict = true,
                "--root" => match args.next() {
                    Some(dir) if !dir.is_empty() && !dir.starts_with('-') => {
                        if root.replace(dir).is_some() {
                            return Err("--root 는 한 번만 적어야 합니다".into());
                        }
                    }
                    _ => return Err("--root 에 폴더를 적어야 합니다".into()),
                },
                _ => return Err(format!("알 수 없는 옵션: {arg}")),
            }
        }
        Ok(Self { root: root.unwrap_or(".").into(), recursive, strict })
    }
}

/// 0 when the maps match, 1 on drift or read failures, 2 on wrong arguments or broken settings.
pub(super) fn run(args: &[String]) -> i32 {
    let Options { root, recursive, strict } = match Options::parse(args) {
        Ok(options) => options,
        Err(problem) => {
            eprintln!("map check: {problem}\n사용법: map check [--root DIR] [--recursive] [--strict]");
            return 2;
        }
    };
    let root = match std::path::absolute(&root) {
        Ok(root) => root,
        Err(e) => {
            eprintln!("map: {e}");
            return 1;
        }
    };
    let settings = match settings(&root) {
        Ok(settings) => settings,
        Err(code) => return code,
    };
    let (mut read_failures, mut unknown) = (0, 0);
    let failed = Checker::new(root, settings, recursive, strict).and_then(|mut checker| {
        let found = checker.inspect();
        unknown = found.unknown.len();
        let failed = if recursive { checker.check_all(&found) } else { checker.check_root(&found) };
        read_failures = checker.read_failures;
        failed
    });
    if let Err(e) = &failed {
        eprintln!("{e}");
    }
    if failed.unwrap_or(true) {
        eprintln!("검사 실패: 읽기 실패 {read_failures}건 · 미분류 {unknown}건");
        return 1;
    }
    0
}
