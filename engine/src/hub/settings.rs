//! 바꿀 수 있는 기본값. 환경변수 → 데이터베이스 옆의 `hub.config.json` → 여기 적힌 기본값 순으로 찾는다.
//!
//! 틀린 값은 없는 것으로 본다. 압축 직후의 브리프가 설정 오타로 사라지면 안 된다. 명령줄 인자의 틀린 값은 부른 쪽이 거절한다.
//! 루프백 주소·CSP·요청 크기·스키마 버전은 보안과 호환을 지키는 값이라 여기 두지 않는다.
use super::types::{HubError, HubResult};
use rusqlite::Connection;
use serde::{Serialize, Serializer};
use serde_json::Value;
use std::{num::NonZeroUsize, path::Path, str::FromStr};

const FILE: &str = "hub.config.json";

/// 모델이 한 번에 읽는 토큰 수. 0 일 수 없다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct ContextWindow(u64);

impl ContextWindow {
    /// 창 크기에 비율을 곱해 내린 값. 부동소수점을 거치지 않으므로 십진수로 계산한 값과 같고 창 크기를 넘지 않는다.
    #[must_use]
    pub fn share(self, ratio: Ratio) -> usize {
        let window = u128::from(self.0);
        let (mut share, mut digits) = (0u128, ratio.digits);
        // 낮은 자리부터 한 자리씩 곱하고 10 으로 나눈다. 도중에 내려도 마지막 값은 한 번에 내린 것과 같다.
        for _ in 0..ratio.scale {
            share = (share + digits % 10 * window) / 10;
            digits /= 10;
        }
        usize::try_from(share + digits * window).unwrap_or(usize::MAX)
    }

    /// 예산이 `tokens` 를 넘지 않는 가장 큰 창.
    #[must_use]
    pub(super) fn widest(tokens: usize, ratio: Ratio) -> Self {
        let (mut fits, mut over) = (1, u64::MAX);
        if Self(over).share(ratio) <= tokens {
            return Self(over);
        }
        while over - fits > 1 {
            let middle = fits + (over - fits) / 2;
            if Self(middle).share(ratio) <= tokens { fits = middle } else { over = middle }
        }
        Self(fits)
    }
}

impl FromStr for ContextWindow {
    type Err = HubError;
    fn from_str(text: &str) -> HubResult<Self> {
        let value = text.trim().parse().ok().filter(|n| *n > 0).map(Self);
        value.ok_or_else(|| HubError::invalid(format!("context window {text:?} must be a positive integer")))
    }
}

/// 0 보다 크고 1 이하인 비율. 적은 십진수 그대로 `digits / 10^scale` 로 두며, 끝자리 0 은 없다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ratio {
    digits: u128,
    scale: u32,
}

/// `u128` 에 언제나 들어가는 십진 자릿수.
/// shortcut: 유효 숫자가 이보다 많은 비율은 뒤를 버려 예산이 작아질 수만 있다. 그만큼 긴 비율이 필요해지면 큰 정수를 쓴다.
const DIGITS: usize = 38;

impl Ratio {
    #[must_use]
    pub fn get(self) -> f64 {
        format!("{}e-{}", self.digits, self.scale).parse().expect("digits and a power of ten are always a number")
    }

    /// `f64` 로 읽히는 십진수만 받는다. 범위는 반올림하지 않은 값으로 가린다.
    fn read(text: &str) -> Option<Self> {
        text.parse::<f64>().ok().filter(|ratio| *ratio > 0.0 && *ratio <= 1.0)?;
        let (number, power) = text.split_once(['e', 'E']).unwrap_or((text, "0"));
        let (whole, fraction) = number.split_once('.').unwrap_or((number, ""));
        let written = format!("{}{fraction}", whole.trim_start_matches('+'));
        let digits = written.trim_start_matches('0').trim_end_matches('0');
        let zeros = written.len() - written.trim_end_matches('0').len();
        let kept = digits.get(..DIGITS).unwrap_or(digits).trim_end_matches('0');
        let places = i64::try_from(fraction.len() + kept.len()).ok()? - i64::try_from(zeros + digits.len()).ok()?;
        let ratio = Self { digits: kept.parse().ok()?, scale: u32::try_from(places.checked_sub(power.parse().ok()?)?).ok()? };
        // 자릿수가 소수 자리보다 많으면 1 이상이고, 그중 1 만 받는다.
        (kept.len() <= ratio.scale as usize || ratio == Self { digits: 1, scale: 0 }).then_some(ratio)
    }
}

impl Serialize for Ratio {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_f64(self.get())
    }
}

impl FromStr for Ratio {
    type Err = HubError;
    fn from_str(text: &str) -> HubResult<Self> {
        Self::read(text.trim()).ok_or_else(|| HubError::invalid(format!("ratio {text:?} must be above 0 and at most 1")))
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
    brief_ratio: Ratio = "DOTSKILLS_HUB_BRIEF_RATIO", "briefBudgetRatio", Ratio { digits: 2, scale: 2 };
    brief_stamps: usize = "DOTSKILLS_HUB_BRIEF_STAMPS_LIMIT", "briefStampsLimit", 5;
    brief_events: u32 = "DOTSKILLS_HUB_BRIEF_EVENTS_LIMIT", "briefEventsLimit", 8;
    brief_artifacts: u32 = "DOTSKILLS_HUB_BRIEF_ARTIFACTS_LIMIT", "briefArtifactsLimit", 5;
    /// 이보다 많은 변경 파일은 개수만 남긴다. 전체 목록은 `git status` 가 안다.
    checkpoint_files: usize = "DOTSKILLS_HUB_CHECKPOINT_MAX_FILES", "checkpointMaxFiles", 50;
    similar_limit: NonZeroUsize = "DOTSKILLS_HUB_SIMILAR_LIMIT", "similarLimit", NonZeroUsize::MIN.saturating_add(4);
    /// 짧은 쪽 핵심어가 이만큼 겹치면 같은 일로 본다.
    min_overlap: Ratio = "DOTSKILLS_HUB_MIN_OVERLAP", "minOverlap", Ratio { digits: 5, scale: 1 };
    /// `--port` 를 주지 않았을 때 먼저 열어 보는 포트.
    port: u16 = "DOTSKILLS_HUB_PORT", "port", 4317;
}
