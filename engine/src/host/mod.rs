// 뼈대: 공개 모양만 둔다. 동작은 dual-track 과제 ds02 에서 구현한다.
// 호스트 어댑터는 읽기만 한다(A5·A3: 어떤 파일도 쓰지 않는다).
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

pub mod claude;
pub mod claude_apply;
pub mod codex;
pub mod codex_apply;
pub mod codex_cli;

/// 점검 대상 위치. `home` 은 사용자 홈(예: `~`), `repo` 는 저장소 루트다.
/// 호스트별 폴더는 `home` 에서 어댑터가 계산한다(`.claude`, `.codex`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Homes {
    pub home: PathBuf,
    pub repo: PathBuf,
}

impl Homes {
    pub fn new(home: impl Into<PathBuf>, repo: impl Into<PathBuf>) -> Self {
        Homes {
            home: home.into(),
            repo: repo.into(),
        }
    }
}

/// 한 호스트에서 읽은 켜짐 상태. 이름은 소문자로 정규화한다(RF-5).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HostState {
    /// 켜져 있는 항목: 소문자 이름 → 설치본 버전(알 수 있을 때만).
    pub on: BTreeMap<String, Option<String>>,
    /// 있지만 꺼져 있는 항목(소문자 이름): 플러그인 enabled=false, 또는 skills-archive 에만 있음.
    pub off: BTreeSet<String>,
    /// 설정 파일이 있는데 읽지 못함(JSON·TOML 문법, UTF-8 아님). 있으면 `on`·`off` 를 믿지 않는다.
    pub error: Option<String>,
}

pub trait HostReader {
    /// `home` 은 사용자 홈이다. 파일이 없으면 빈 상태(오류 아님), 있는데 못 읽으면 `error`.
    fn enabled(&self, home: &Path) -> HostState;
}

pub(crate) fn version(dir: &Path) -> Option<String> {
    let bytes = std::fs::read(dir.join(".claude-plugin/plugin.json")).ok()?;
    let value: serde_json::Value =
        serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes)).ok()?;
    value.get("version")?.as_str().map(str::to_owned)
}

pub(crate) fn scan(dir: &Path, state: &mut HostState, on: bool) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !name.starts_with('.') && entry.path().is_dir() {
                if on {
                    state
                        .on
                        .entry(name)
                        .or_insert_with(|| version(&entry.path()));
                } else {
                    state.off.insert(name);
                }
            }
        }
    }
}

pub(crate) fn finish(state: &mut HostState) {
    state.off.retain(|name| !state.on.contains_key(name));
}

pub(crate) fn config(path: &Path) -> Result<Option<String>, String> {
    match std::fs::read(path) {
        Ok(bytes) => String::from_utf8(bytes)
            .map(|s| Some(s.trim_start_matches('\u{feff}').to_owned()))
            .map_err(|e| format!("{}: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}
