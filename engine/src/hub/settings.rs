//! 바꿀 수 있는 기본값. 환경변수 → 데이터베이스 옆의 `hub.config.json` → 여기 적힌 기본값 순으로 찾는다.
//!
//! 틀린 값은 없는 것으로 본다. 압축 직후의 브리프가 설정 오타로 사라지면 안 된다. 명령줄 인자의 틀린 값은 부른 쪽이 거절한다.
//! 루프백 주소·CSP·요청 크기·스키마 버전은 보안과 호환을 지키는 값이라 여기 두지 않는다.
use super::types::{HubError, HubResult};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use std::{num::NonZeroUsize, path::Path, str::FromStr};

const FILE: &str = "hub.config.json";

/// 모델이 한 번에 읽는 토큰 수. 0 일 수 없다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct ContextWindow(u64);

impl ContextWindow {
    #[must_use]
    pub fn share(self, ratio: Ratio) -> usize {
        (self.0 as f64 * ratio.0).floor() as usize
    }
}

impl FromStr for ContextWindow {
    type Err = HubError;
    fn from_str(text: &str) -> HubResult<Self> {
        let value = text.trim().parse().ok().filter(|n| *n > 0).map(Self);
        value.ok_or_else(|| HubError::invalid(format!("context window {text:?} must be a positive integer")))
    }
}

/// 0 보다 크고 1 이하인 비율.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Serialize)]
#[serde(transparent)]
pub struct Ratio(f64);

impl Ratio {
    #[must_use]
    pub fn get(self) -> f64 {
        self.0
    }
}

impl FromStr for Ratio {
    type Err = HubError;
    fn from_str(text: &str) -> HubResult<Self> {
        let value = text.trim().parse().ok().filter(|r| *r > 0.0 && *r <= 1.0).map(Self);
        value.ok_or_else(|| HubError::invalid(format!("ratio {text:?} must be above 0 and at most 1")))
    }
}

/// 환경변수와 설정 파일의 이름이 짝을 이룬다.
macro_rules! settings {
    ($($(#[$meta:meta])* $name:ident: $ty:ty = $env:literal, $key:literal, $default:expr;)+) => {
        impl Settings {
            $($(#[$meta])*
            #[must_use]
            pub fn $name(&self) -> $ty {
                self.find($env, $key).unwrap_or($default)
            })+
        }
    };
}

/// 설정 파일 한 번 읽은 것. 내용은 최상위나 `hub` 아래에 둔다.
#[derive(Debug, Clone, Default)]
pub struct Settings(Value);

impl Settings {
    /// 데이터베이스와 같은 폴더의 설정.
    #[must_use]
    pub fn beside(db: &Path) -> Self {
        let file = std::fs::read(db.with_file_name(FILE)).ok();
        let mut value: Value = file.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        Self(if value["hub"].is_object() { value["hub"].take() } else { value })
    }

    pub(super) fn of(conn: &Connection) -> Self {
        conn.path().map(|path| Self::beside(Path::new(path))).unwrap_or_default()
    }

    fn find<T: FromStr>(&self, env: &str, key: &str) -> Option<T> {
        let env = std::env::var(env).ok().and_then(|text| text.trim().parse().ok());
        env.or_else(|| self.0.get(key)?.to_string().parse().ok())
    }

    /// 모르면 없다. 어림한 크기를 쓰지 않는다.
    #[must_use]
    pub fn context_window(&self) -> Option<ContextWindow> {
        self.find("DOTSKILLS_CONTEXT_WINDOW", "contextWindow")
    }

    /// 규칙 충돌을 가릴 때 기본 어휘에 더할 금지하는 말.
    #[must_use]
    pub fn forbid_words(&self) -> Vec<String> {
        self.words("DOTSKILLS_HUB_FORBID_WORDS", "forbidWords")
    }

    /// 기본 어휘에 더할 허용하는 말.
    #[must_use]
    pub fn allow_words(&self) -> Vec<String> {
        self.words("DOTSKILLS_HUB_ALLOW_WORDS", "allowWords")
    }

    /// 다른 설정과 달리 환경변수와 설정 파일의 목록을 합친다.
    fn words(&self, env: &str, key: &str) -> Vec<String> {
        let env = std::env::var(env).unwrap_or_default();
        let file = self.0.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
        let all = env.split(',').chain(file).map(|word| word.trim().to_lowercase());
        all.filter(|word| !word.is_empty()).collect()
    }
}

settings! {
    /// 컨텍스트 가운데 브리프에 쓸 몫.
    brief_ratio: Ratio = "DOTSKILLS_HUB_BRIEF_RATIO", "briefBudgetRatio", Ratio(0.02);
    brief_stamps: usize = "DOTSKILLS_HUB_BRIEF_STAMPS_LIMIT", "briefStampsLimit", 5;
    brief_events: u32 = "DOTSKILLS_HUB_BRIEF_EVENTS_LIMIT", "briefEventsLimit", 8;
    brief_artifacts: u32 = "DOTSKILLS_HUB_BRIEF_ARTIFACTS_LIMIT", "briefArtifactsLimit", 5;
    /// 이보다 많은 변경 파일은 개수만 남긴다. 전체 목록은 `git status` 가 안다.
    checkpoint_files: usize = "DOTSKILLS_HUB_CHECKPOINT_MAX_FILES", "checkpointMaxFiles", 50;
    similar_limit: NonZeroUsize = "DOTSKILLS_HUB_SIMILAR_LIMIT", "similarLimit", NonZeroUsize::MIN.saturating_add(4);
    /// 짧은 쪽 핵심어가 이만큼 겹치면 같은 일로 본다.
    min_overlap: Ratio = "DOTSKILLS_HUB_MIN_OVERLAP", "minOverlap", Ratio(0.5);
    /// `--port` 를 주지 않았을 때 먼저 열어 보는 포트.
    port: u16 = "DOTSKILLS_HUB_PORT", "port", 4317;
}
