//! 바꿀 수 있는 기본값. 환경변수 → 데이터베이스 옆의 `hub.config.json` → 여기 적힌 기본값 순으로 찾는다.
//!
//! 틀린 값은 없는 것으로 본다. 압축 직후의 브리프가 설정 오타로 사라지면 안 된다. 명령줄 인자의 틀린 값은 부른 쪽이 거절한다.
//! 루프백 주소·CSP·요청 크기·스키마 버전은 보안과 호환을 지키는 값이라 여기 두지 않는다.
use super::types::{HubError, HubResult};
use regex::{Captures, Regex};
use rusqlite::Connection;
use serde::{de::IgnoredAny, Serialize, Serializer};
use serde_json::Value;
use std::{borrow::Cow, num::NonZeroUsize, path::Path, str::FromStr, sync::LazyLock};

const FILE: &str = "hub.config.json";

/// 모델이 한 번에 읽는 토큰 수. 0 일 수 없다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct ContextWindow(u64);

impl ContextWindow {
    /// 창 크기에 비율을 곱해 내린 값. 부동소수점을 거치지 않으므로 십진수로 계산한 값과 같고 창 크기를 넘지 않는다.
    #[must_use]
    pub fn share(self, ratio: &Ratio) -> usize {
        let share = match &ratio.0 {
            Decimal::One => self.0,
            Decimal::Below { zeros, digits } => {
                // 낮은 자리부터 한 자리씩 곱하고 10 으로 나눈다. 도중에 내려도 마지막 값은 한 번에 내린 것과 같다.
                let times = |share: u64, digit: u8| (u128::from(share) + u128::from(digit - b'0') * u128::from(self.0)) / 10;
                let share = digits.bytes().rev().fold(0, |share, digit| u64::try_from(times(share, digit)).expect("a share is below its window"));
                // `u64` 는 스무 자리를 넘지 않으므로 그보다 많이 나누면 언제나 0 이다.
                u32::try_from(*zeros).ok().and_then(|zeros| 10u64.checked_pow(zeros)).map_or(0, |power| share / power)
            }
        };
        usize::try_from(share).unwrap_or(usize::MAX)
    }

    /// 예산이 `tokens` 를 넘지 않는 가장 큰 창.
    #[must_use]
    pub(super) fn widest(tokens: usize, ratio: &Ratio) -> Self {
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

/// 0 보다 크고 1 이하인 비율. 적은 십진수를 자릿수와 상관없이 그대로 둔다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ratio(Decimal);

#[derive(Debug, Clone, PartialEq, Eq)]
enum Decimal {
    One,
    /// `0.` 뒤에 0 이 `zeros` 개, 그 뒤에 `digits`. `digits` 는 숫자뿐이고 0 으로 시작하거나 끝나지 않는다.
    Below { zeros: u64, digits: Cow<'static, str> },
}

impl Ratio {
    /// 가장 가까운 `f64`. 너무 작아 0 이 될 값은 가장 작은 양수로 적어 범위를 지킨다.
    #[must_use]
    pub fn get(&self) -> f64 {
        match &self.0 {
            Decimal::One => 1.0,
            Decimal::Below { zeros, digits } => {
                let nearest: f64 = format!("0.{digits}e-{zeros}").parse().expect("digits and a power of ten are always a number");
                nearest.max(f64::from_bits(1))
            }
        }
    }

    /// 쓰는 법은 `f64` 와 같고, 범위는 반올림하지 않은 값으로 가린다.
    fn read(text: &str) -> Option<Self> {
        text.parse::<f64>().ok()?;
        let (number, power) = text.split_once(['e', 'E']).unwrap_or((text, "0"));
        let (whole, fraction) = number.split_once('.').unwrap_or((number, ""));
        let whole = whole.strip_prefix('+').unwrap_or(whole);
        let written = format!("{whole}{fraction}");
        // `-1`·`inf`·`NaN` 도 `f64` 로는 읽힌다.
        if !written.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let digits = written.trim_start_matches('0');
        // 첫 유효 숫자 앞에서 잰 소수점의 자리. 지수가 `i64` 를 넘으면 끝값으로 두어도 범위 판정과 곱이 같다.
        let moved = i64::try_from(whole.len()).ok()? - i64::try_from(written.len() - digits.len()).ok()?;
        let power = power.parse().unwrap_or(if power.starts_with('-') { i64::MIN } else { i64::MAX });
        let point = moved.saturating_add(power);
        match digits.trim_end_matches('0') {
            "" => None,
            "1" if point == 1 => Some(Self(Decimal::One)),
            digits if point <= 0 => Some(Self(Decimal::Below { zeros: point.unsigned_abs(), digits: digits.to_owned().into() })),
            _ => None,
        }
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
pub struct Settings {
    /// 숫자 자리는 모두 0 이다. 숫자인지만 알려 주고 값은 `literals` 에 있다.
    values: Value,
    /// 같은 내용인데 숫자가 파일에 적힌 글자 그대로다. `f64` 로 읽으면 반올림되거나, 너무 큰 수 하나 때문에 파일을 통째로 잃는다.
    literals: Value,
}

/// JSON 의 문자열 또는 숫자. 문자열을 함께 찾아야 그 안의 숫자를 건너뛴다.
static TOKEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""(?:[^"\\]|\\.)*"|[-0-9][-+.0-9eE]*"#).expect("the pattern is fixed"));

/// 문자열 밖의 숫자를 바꿔 적는다. 올바른 JSON 에만 쓴다.
fn map_numbers(json: &str, write: impl Fn(&str) -> String) -> String {
    TOKEN.replace_all(json, |found: &Captures| if found[0].starts_with('"') { found[0].to_owned() } else { write(&found[0]) }).into_owned()
}

impl Settings {
    /// 데이터베이스와 같은 폴더의 설정.
    #[must_use]
    pub fn beside(db: &Path) -> Self {
        std::fs::read_to_string(db.with_file_name(FILE)).ok().and_then(|text| Self::read(&text)).unwrap_or_default()
    }

    fn read(text: &str) -> Option<Self> {
        // 값을 만들지 않고 문법만 본다. 숫자의 모양도 가리지만 크기는 따지지 않는다.
        let _: IgnoredAny = serde_json::from_str(text).ok()?;
        let parse = |text: String| -> Option<Value> {
            let mut value: Value = serde_json::from_str(&text).ok()?;
            Some(if value["hub"].is_object() { value["hub"].take() } else { value })
        };
        Some(Self { values: parse(map_numbers(text, |_| "0".into()))?, literals: parse(map_numbers(text, |number| format!("\"{number}\"")))? })
    }

    pub(super) fn of(conn: &Connection) -> Self {
        conn.path().map(|path| Self::beside(Path::new(path))).unwrap_or_default()
    }

    fn find<T: FromStr>(&self, env: &str, key: &str) -> Option<T> {
        let env = std::env::var(env).ok().and_then(|text| text.trim().parse().ok());
        env.or_else(|| self.values.get(key)?.is_number().then(|| self.literals[key].as_str()?.parse().ok())?)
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
        let file = self.values.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
        let all = env.split(',').chain(file).map(|word| word.trim().to_lowercase());
        all.filter(|word| !word.is_empty()).collect()
    }
}

settings! {
    /// 컨텍스트 가운데 브리프에 쓸 몫.
    brief_ratio: Ratio = "DOTSKILLS_HUB_BRIEF_RATIO", "briefBudgetRatio", Ratio(Decimal::Below { zeros: 1, digits: Cow::Borrowed("2") });
    brief_stamps: usize = "DOTSKILLS_HUB_BRIEF_STAMPS_LIMIT", "briefStampsLimit", 5;
    brief_events: u32 = "DOTSKILLS_HUB_BRIEF_EVENTS_LIMIT", "briefEventsLimit", 8;
    brief_artifacts: u32 = "DOTSKILLS_HUB_BRIEF_ARTIFACTS_LIMIT", "briefArtifactsLimit", 5;
    /// 이보다 많은 변경 파일은 개수만 남긴다. 전체 목록은 `git status` 가 안다.
    checkpoint_files: usize = "DOTSKILLS_HUB_CHECKPOINT_MAX_FILES", "checkpointMaxFiles", 50;
    similar_limit: NonZeroUsize = "DOTSKILLS_HUB_SIMILAR_LIMIT", "similarLimit", NonZeroUsize::MIN.saturating_add(4);
    /// 짧은 쪽 핵심어가 이만큼 겹치면 같은 일로 본다.
    min_overlap: Ratio = "DOTSKILLS_HUB_MIN_OVERLAP", "minOverlap", Ratio(Decimal::Below { zeros: 0, digits: Cow::Borrowed("5") });
    /// `--port` 를 주지 않았을 때 먼저 열어 보는 포트.
    port: u16 = "DOTSKILLS_HUB_PORT", "port", 4317;
}
