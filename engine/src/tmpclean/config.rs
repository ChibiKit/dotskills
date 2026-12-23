use serde_json::Value;
use std::env;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const RWK_PREFIX: &str = "rwk-";
pub(super) const PREFIXES: &[&str] = &[
    "ds01-",
    "ds03-",
    "ds03b-",
    "ds03kill-",
    "ds03bkill-",
    "ds1-",
    "ds1r-",
    "ds13a-gen-",
    "dsctx-",
    "dsenf3-",
    "dsenf3s-",
    "dsledger1-",
    "dsrun1-",
    "dswire1-",
    "dm1-",
    "dm3-",
    "dm4b-",
    "dm4h-",
    "dm5-",
    "dm6-",
    "dm7-",
    "dm8i-",
    "dm8m-",
    "dm8r-",
    "dmp-",
    RWK_PREFIX,
    "h43-",
    "h55-",
    "h55b-",
    "h92a-",
    "h92f-pg-",
    "kr-",
    "korean-reply-",
    "doc-code-",
    "cmode1-",
    "codemap-check-",
    "codemap-install-",
    "codemap-test-",
    "swcodex1-",
    "swarm-test-",
    "skill-gate-",
    "skill-review-",
    "skill-route-",
    "skill-sync-test-",
    "gate-fx-",
    "vendad1-",
    "vendimp1-",
    "vendrea1-",
    "vendteach1-",
    "vendyt1-",
    "tconc1-",
    "dotskills-dryrun-",
    "dotskills-gate-",
    "dotskills-test-",
    "dt-",
    "collect-guard-",
    "copy-gemini-",
    "jev-",
    "chatwait-",
    "office-install-",
    "pj-",
    "spector-",
    "dni-strict-",
    "toolc17-",
    "split-test-",
];
/// 보호 목록을 따로 정하지 않은 PC 에서 쓰는 접두사. dotskills 가 직접 만드는 임시 폴더만 든다.
pub(super) const OWNED_PREFIXES: &[&str] = &[
    "dotskills-dryrun-",
    "dotskills-engine-",
    "dotskills-gate-",
    "dotskills-gortex-",
    "dotskills-test-",
];
pub(super) const STAGED_PREFIX: &str = ".tmpclean-";
// 검수 대기열 증거 파일(결정 #22). 후보 폴더 안에 하나라도 있으면 그 폴더는 지우지 않는다.
pub(super) const PROTECTED_EVIDENCE: [&str; 3] =
    ["events.log", "review-history.json", "*-reply.txt"];

// 보조 워크트리 정리(scripts/worktree-safety.mjs 의 DEFAULT_EXCLUDES)와 같은 목록이어야 한다.
// tests/tmpclean-worktree-parity.test.mjs 가 두 목록을 대조한다.
pub(super) const WORKTREE_EXCLUDES: [&str; 1] = ["cargo_target*"];

/// 영구 제외 이름 패턴: 기본 목록 + `DOTSKILLS_WORKTREE_EXCLUDE`(구분자 `;` `,` 줄바꿈).
pub(super) fn worktree_excludes() -> Vec<String> {
    let extra = env::var("DOTSKILLS_WORKTREE_EXCLUDE").unwrap_or_default();
    WORKTREE_EXCLUDES
        .into_iter()
        .chain(extra.split([';', ',', '\r', '\n']))
        .map(str::trim)
        .filter(|pattern| !pattern.is_empty())
        .map(str::to_owned)
        .collect()
}

fn is_reorg_test_folder(name: &str) -> bool {
    name.strip_prefix("reorg-")
        .and_then(|rest| rest.split_once("-test-"))
        .is_some_and(|(task, suffix)| !task.is_empty() && !suffix.is_empty())
}

pub(super) fn matches_default_prefix(name: &str) -> bool {
    PREFIXES.iter().any(|&prefix| name.starts_with(prefix)) || is_reorg_test_folder(name)
}

#[allow(dead_code)]
pub(super) fn is_dev_test_folder(mut name: &str) -> bool {
    // A cleanup interrupted after rename leaves the original name behind its process ID.
    while let Some(staged) = name.strip_prefix(STAGED_PREFIX) {
        let Some((pid, original)) = staged.split_once('-') else {
            return false;
        };
        if pid.parse::<u32>().is_err() {
            return false;
        }
        name = original;
    }
    name.starts_with(RWK_PREFIX)
        || is_reorg_test_folder(name)
        || PREFIXES
            .iter()
            .any(|&prefix| prefix.starts_with("dm") && name.starts_with(prefix))
}

#[derive(Default)]
pub(super) struct Config {
    pub(super) days: Option<u64>,
    pub(super) protect: Vec<String>,
    pub(super) roots: Vec<Root>,
}

#[derive(Default)]
pub(super) struct Root {
    pub(super) path: PathBuf,
    pub(super) prefixes: Option<Vec<String>>,
    pub(super) all: bool,
    pub(super) days: Option<u64>,
}

impl Root {
    pub(super) fn new(path: PathBuf) -> Self {
        Self {
            path,
            ..Self::default()
        }
    }
}

pub(super) fn env_path(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

pub(super) fn home() -> Option<PathBuf> {
    env_path("DOTSKILLS_HOME").or_else(|| {
        env_path("USERPROFILE")
            .or_else(|| env_path("HOME"))
            .or_else(env::home_dir)
            .map(|p| p.join(".dotskills"))
    })
}

pub(super) fn temp_dir() -> PathBuf {
    ["TEMP", "TMP", "TMPDIR"]
        .into_iter()
        .find_map(env_path)
        .unwrap_or_else(env::temp_dir)
}

pub(super) fn default_roots() -> impl Iterator<Item = Root> {
    [
        "DOTSKILLS_TEST_TMP",
        "ACCEPT_TMP",
        "CHECKLIST_TMP",
        "DOC_CODE_TMP",
    ]
    .into_iter()
    .filter_map(env_path)
    .chain([temp_dir()])
    .map(Root::new)
}

pub(super) fn load(path: &Path, allow_missing: bool) -> Result<Config, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e)
            if allow_missing
                && e.kind() == io::ErrorKind::NotFound
                && fs::symlink_metadata(path)
                    .is_err_and(|e| e.kind() == io::ErrorKind::NotFound) =>
        {
            return Ok(Config::default());
        }
        Err(e) => return Err(e.to_string()),
    };
    let value: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let object = value.as_object().ok_or("설정은 JSON 객체여야 합니다")?;
    let roots = match object.get("roots") {
        Some(value) => value
            .as_array()
            .ok_or("roots는 배열이어야 합니다")?
            .iter()
            .map(parse_root)
            .collect::<Result<_, _>>()?,
        None => Vec::new(),
    };
    Ok(Config {
        days: days(object.get("days"))?,
        protect: strings(object.get("protect"), "protect")?.unwrap_or_default(),
        roots,
    })
}

fn parse_root(value: &Value) -> Result<Root, String> {
    let object = value
        .as_object()
        .ok_or("roots 항목은 JSON 객체여야 합니다")?;
    let path = object
        .get("path")
        .and_then(Value::as_str)
        .filter(|s| valid_text(s))
        .ok_or("roots 항목의 path에 경로가 필요합니다")?;
    let all = match object.get("all") {
        Some(value) => value.as_bool().ok_or("all은 불리언이어야 합니다")?,
        None => false,
    };
    Ok(Root {
        path: path.into(),
        prefixes: strings(object.get("prefixes"), "prefixes")?,
        all,
        days: days(object.get("days"))?,
    })
}

pub(super) fn valid_text(s: &str) -> bool {
    !s.is_empty() && !s.contains('\0')
}

fn days(value: Option<&Value>) -> Result<Option<u64>, String> {
    value
        .map(|value| {
            value
                .as_u64()
                .filter(|&n| n > 0)
                .ok_or_else(|| "days는 1 이상 정수여야 합니다".into())
        })
        .transpose()
}

fn strings(value: Option<&Value>, name: &str) -> Result<Option<Vec<String>>, String> {
    value
        .map(|value| {
            value
                .as_array()
                .ok_or_else(|| format!("{name}는 배열이어야 합니다"))?
                .iter()
                .map(|value| {
                    value
                        .as_str()
                        .filter(|s| valid_text(s))
                        .map(str::to_owned)
                        .ok_or_else(|| {
                            format!("{name} 항목에는 비어 있지 않은 문자열이 필요합니다")
                        })
                })
                .collect()
        })
        .transpose()
}
