//! 사용자·프로젝트 설정(`config.json`)과 이 PC 만의 값(`state/local.json`, `state/machine.json`)을 읽는다.
//!
//! 우선순위와 안전 규칙은 `scripts/dotskills-config.mjs` 와 같다. 보호 목록은 모든 층의 합집합이고,
//! 프로젝트 설정은 보호를 더하거나 정리를 늦추거나 끌 수만 있다. 형식이 틀리면 호출자는 아무것도 지우지 않는다.
use super::config::{self, Root};
use super::{marker, schema};
use serde_json::Value;
use std::env;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

/// 보호 대상의 위치 지정자 중 경로가 아닌 것.
#[derive(Default)]
pub(super) struct Signatures {
    /// 이 이름들이 모두 들어 있는 폴더.
    pub(super) entries: Vec<Vec<String>>,
    /// 첫 커밋이 이것인 저장소.
    pub(super) root_commits: Vec<String>,
}

/// 이관 전 판이 코드에 갖고 있던 이름 규칙. 마커를 놓기 전까지 `state/local.json` 이 옛 보호를 유지한다.
#[derive(Default)]
pub(super) struct LocalNames {
    /// 두 정리기가 함께 쓰는 제외 패턴.
    pub(super) both: Vec<String>,
    /// tmpclean 만 쓰는 폴더 이름 패턴.
    pub(super) tmpclean: Vec<String>,
}

pub(super) struct Settings {
    pub(super) enabled: bool,
    pub(super) project_days: Option<u64>,
    pub(super) user_days: Option<u64>,
    pub(super) protect: Vec<String>,
    pub(super) signatures: Signatures,
    pub(super) roots: Vec<Root>,
    pub(super) local: LocalNames,
}

/// 없으면 `None`.
fn read_json(path: &Path) -> Result<Option<Value>, String> {
    let at = |e: &dyn std::fmt::Display| format!("{}: {e}", path.display());
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            return Ok(None);
        }
        Err(e) => return Err(at(&e)),
    };
    serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map(Some)
        .map_err(|e| at(&e))
}

fn read_config(path: &Path) -> Result<Option<Value>, String> {
    let Some(value) = read_json(path)? else {
        return Ok(None);
    };
    let errors = schema::validate(&value);
    if errors.is_empty() {
        Ok(Some(value))
    } else {
        Err(format!("{}: {}", path.display(), errors.join("; ")))
    }
}

/// 작업 폴더에서 위로 올라가며 처음 만나는 `.dotskills/config.json`. 저장소 경계를 넘지 않고 사용자 설정은 세지 않는다.
fn project_file(cwd: &Path, user_file: &Path) -> Option<PathBuf> {
    let same = |file: &Path| {
        fs::canonicalize(file).ok().is_some_and(|file| {
            fs::canonicalize(user_file).is_ok_and(|user_file| user_file == file)
        })
    };
    for dir in cwd.ancestors() {
        let file = dir.join(".dotskills").join("config.json");
        if file.exists() && !same(&file) {
            return Some(file);
        }
        if dir.join(".git").exists() {
            break;
        }
    }
    None
}

fn strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

fn local_names(path: &Path) -> Result<LocalNames, String> {
    let Some(value) = read_json(path)? else {
        return Ok(LocalNames::default());
    };
    let list = |key: &str| match value.get(key) {
        None => Ok(Vec::new()),
        Some(items) => items
            .as_array()
            .filter(|items| {
                items
                    .iter()
                    .all(|item| item.as_str().is_some_and(|s| !s.trim().is_empty()))
            })
            .map(|_| strings(Some(items)))
            .ok_or_else(|| format!("{}: {key} 는 문자열 배열이어야 합니다", path.display())),
    };
    if !value.is_object() {
        return Err(format!("{}: 객체여야 합니다", path.display()));
    }
    Ok(LocalNames {
        both: list("protectBoth")?,
        tmpclean: list("protectTmpclean")?,
    })
}

/// `${HOME}/keep` 같은 표기를 이 PC 의 경로로 푼다. 환경변수가 없으면 `None`.
fn portable_path(text: &str, home: &Path) -> Option<PathBuf> {
    let (name, tail) = text.strip_prefix("${")?.split_once('}')?;
    let mut base = match name {
        "HOME" => env::home_dir()?,
        "TEMP" => config::temp_dir(),
        "DOTSKILLS_HOME" => home.to_owned(),
        name => config::env_path(name.strip_prefix("env:")?)?,
    };
    base.extend(tail.split('/').filter(|part| !part.is_empty()));
    Some(base)
}

/// 설치기와 `doctor` 가 `state/machine.json` 에 적어 둔 저장소 중 첫 커밋이 같은 것.
fn repositories(home: &Path, root_commit: &str) -> Vec<PathBuf> {
    // 자동 감지 결과라 손상돼도 다시 만들 수 있다. 읽지 못하면 정리 루트가 줄어들 뿐이다.
    let machine = read_json(&home.join("state").join("machine.json"))
        .ok()
        .flatten()
        .unwrap_or_default();
    machine["repositories"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|repo| repo["rootCommit"] == root_commit)
        .filter_map(|repo| repo["path"].as_str().map(PathBuf::from))
        .collect()
}

fn extra_roots(value: &Value, home: &Path) -> Vec<Root> {
    let mut roots = Vec::new();
    for item in value["tmpClean"]["extraRoots"].as_array().into_iter().flatten() {
        let paths = if let Some(text) = item["path"].as_str() {
            portable_path(text, home).into_iter().collect()
        } else if let Some(commit) = item["gitRootCommit"].as_str() {
            repositories(home, commit)
        } else {
            // signature 는 보호 대상을 찾는 방법이다. 지울 곳을 이름만으로 넓히지 않는다.
            Vec::new()
        };
        for mut path in paths {
            for part in item["relative"].as_str().unwrap_or("").split('/') {
                match part {
                    "" | "." => {}
                    ".." => {
                        path.pop();
                    }
                    part => path.push(part),
                }
            }
            let prefixes = item.get("prefixes").map(|list| strings(Some(list)));
            roots.push(Root {
                // 접두사를 적지 않았으면 폴더 스스로 disposable 이라고 선언한 때만 전부 정리한다.
                all: prefixes.is_none() && marker::declaration(&path).disposable,
                path,
                prefixes,
                days: None,
            });
        }
    }
    roots
}

pub(super) fn load(home: &Path, cwd: Option<&Path>) -> Result<Settings, String> {
    let user_file = home.join("config.json");
    let user = read_config(&user_file)?.unwrap_or_default();
    let project = match cwd.and_then(|cwd| project_file(cwd, &user_file)) {
        Some(file) => read_config(&file)?.unwrap_or_default(),
        None => Value::Null,
    };
    let mut settings = Settings {
        enabled: [&user, &project]
            .iter()
            .all(|layer| layer["tmpClean"]["enabled"] != false),
        project_days: project["tmpClean"]["days"].as_u64(),
        user_days: user["tmpClean"]["days"].as_u64(),
        protect: Vec::new(),
        signatures: Signatures::default(),
        roots: extra_roots(&user, home),
        local: local_names(&home.join("state").join("local.json"))?,
    };
    for item in [&user, &project]
        .into_iter()
        .filter_map(|layer| layer["protectedPaths"].as_array())
        .flatten()
    {
        if let Some(path) = item["path"].as_str() {
            // 이 PC 에 없는 환경변수는 보호할 곳도 없다(doctor 가 경고한다).
            settings.protect.extend(
                portable_path(path, home).map(|path| path.to_string_lossy().into_owned()),
            );
        } else if let Some(commit) = item["gitRootCommit"].as_str() {
            settings.signatures.root_commits.push(commit.to_owned());
        } else {
            settings
                .signatures
                .entries
                .push(strings(item.get("signature")));
        }
    }
    Ok(settings)
}
