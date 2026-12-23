use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SourceKind {
    RepoActive,
    HomeActive,
    RepoArchive,
    HomeArchive,
    MarketplaceCache,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::RepoActive => "repo-active",
            Self::HomeActive => "home-active",
            Self::RepoArchive => "repo-archive",
            Self::HomeArchive => "home-archive",
            Self::MarketplaceCache => "marketplace-cache",
        }
    }
    pub fn parse(text: &str) -> Option<SourceKind> {
        match text {
            "repo-active" => Some(Self::RepoActive),
            "home-active" => Some(Self::HomeActive),
            "repo-archive" => Some(Self::RepoArchive),
            "home-archive" => Some(Self::HomeArchive),
            "marketplace-cache" => Some(Self::MarketplaceCache),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceRoot {
    pub path: PathBuf,
    pub kind: SourceKind,
    pub host: Option<String>,
}

#[derive(Debug)]
pub(crate) struct Found {
    pub path: PathBuf,
    pub source: String,
    pub cache_version: Option<String>,
}

fn dirs(path: &std::path::Path) -> Vec<PathBuf> {
    let mut result: Vec<_> = std::fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    result.sort_by_key(|a| {
        a.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    });
    result
}

fn walk(
    path: &std::path::Path,
    depth: usize,
    seen: &mut std::collections::HashSet<PathBuf>,
    out: &mut Vec<PathBuf>,
) {
    if depth > 12 {
        return;
    }
    let Ok(real) = path.canonicalize() else {
        return;
    };
    if !seen.insert(real) {
        return;
    }
    let Ok(entries) = std::fs::read_dir(path) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name().to_string_lossy().into_owned());
    if let Some(entry) = entries
        .iter()
        .find(|e| e.file_name() == "SKILL.md" && e.path().is_file())
    {
        out.push(entry.path());
        return;
    }
    for entry in entries {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with('.') && name != "node_modules" && entry.path().is_dir() {
            walk(&entry.path(), depth + 1, seen, out);
        }
    }
}

#[derive(Eq, PartialEq)]
struct Semver {
    numbers: [u64; 3],
    pre: Option<String>,
}

fn semver(s: &str) -> Option<Semver> {
    let (core_pre, meta) = s.split_once('+').map_or((s, None), |(a, b)| (a, Some(b)));
    let valid = |x: &str| {
        !x.is_empty()
            && x.bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'.' || c == b'-')
    };
    if meta.is_some_and(|m| !valid(m)) {
        return None;
    }
    let (core, pre) = core_pre
        .split_once('-')
        .map_or((core_pre, None), |(a, b)| (a, Some(b)));
    if pre.is_some_and(|p| !valid(p)) {
        return None;
    }
    let parts: Vec<_> = core.split('.').collect();
    if parts.len() != 3
        || parts
            .iter()
            .any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    Some(Semver {
        numbers: [
            parts[0].parse().ok()?,
            parts[1].parse().ok()?,
            parts[2].parse().ok()?,
        ],
        pre: pre.map(str::to_owned),
    })
}

fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    match (semver(a), semver(b)) {
        (Some(a1), Some(b1)) => {
            let mut order = a1.numbers.cmp(&b1.numbers);
            if order == Ordering::Equal {
                order = match (&a1.pre, &b1.pre) {
                    (None, None) => Ordering::Equal,
                    (None, Some(_)) => Ordering::Greater,
                    (Some(_), None) => Ordering::Less,
                    (Some(x), Some(y)) => {
                        let mut result = Ordering::Equal;
                        let mut xs = x.split('.');
                        let mut ys = y.split('.');
                        loop {
                            match (xs.next(), ys.next()) {
                                (None, None) => break,
                                (None, Some(_)) => {
                                    result = Ordering::Less;
                                    break;
                                }
                                (Some(_), None) => {
                                    result = Ordering::Greater;
                                    break;
                                }
                                (Some(l), Some(r)) => {
                                    let ln = !l.is_empty() && l.bytes().all(|c| c.is_ascii_digit());
                                    let rn = !r.is_empty() && r.bytes().all(|c| c.is_ascii_digit());
                                    result = match (ln, rn) {
                                        (true, true) => {
                                            let l = l.trim_start_matches('0');
                                            let r = r.trim_start_matches('0');
                                            l.len().cmp(&r.len()).then_with(|| l.cmp(r))
                                        }
                                        (true, false) => Ordering::Less,
                                        (false, true) => Ordering::Greater,
                                        _ => l.cmp(r),
                                    };
                                    if result != Ordering::Equal {
                                        break;
                                    }
                                }
                            }
                        }
                        result
                    }
                };
            }
            order.then_with(|| a.cmp(b))
        }
        (Some(_), None) => Ordering::Greater,
        (None, Some(_)) => Ordering::Less,
        _ => a.cmp(b),
    }
}

pub(crate) fn discover(root: &SourceRoot) -> Vec<Found> {
    let mut result = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if root.kind != SourceKind::MarketplaceCache {
        let mut paths = Vec::new();
        walk(&root.path, 0, &mut seen, &mut paths);
        for path in paths {
            result.push(Found {
                path,
                source: root.kind.as_str().into(),
                cache_version: None,
            });
        }
    } else {
        for market in dirs(&root.path) {
            let market_name = market.file_name().unwrap().to_string_lossy();
            if market_name.starts_with('.') || market_name.starts_with("temp_git_") {
                continue;
            }
            for plugin in dirs(&market) {
                let plugin_name = plugin.file_name().unwrap().to_string_lossy();
                let versions = dirs(&plugin);
                if let Some(version) = versions.iter().max_by(|a, b| {
                    compare_versions(
                        &a.file_name().unwrap().to_string_lossy(),
                        &b.file_name().unwrap().to_string_lossy(),
                    )
                }) {
                    let name = version.file_name().unwrap().to_string_lossy().into_owned();
                    let mut paths = Vec::new();
                    walk(version, 3, &mut seen, &mut paths);
                    for path in paths {
                        result.push(Found {
                            path,
                            source: format!("marketplace-cache:{market_name}/{plugin_name}"),
                            cache_version: semver(&name).map(|_| name.clone()),
                        });
                    }
                }
            }
        }
    }
    result.sort_by_key(|a| a.path.to_string_lossy().replace('\\', "/"));
    result
}
