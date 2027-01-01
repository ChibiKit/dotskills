//! 브리프의 토큰 예산. 절대값을 정해 두지 않고 모델의 컨텍스트 크기에 비율을 곱한다.
use super::settings::{ContextWindow, Ratio, Settings};

/// 부른 쪽이 직접 준 값. 비우면 `Settings` 에서 찾는다.
#[derive(Debug, Clone, Copy, Default)]
pub struct BudgetRequest {
    pub tokens: Option<usize>,
    pub context_window: Option<ContextWindow>,
    pub ratio: Option<Ratio>,
    /// 꼭 남겨야 하는 내용이 예산을 넘으면 내보내지 않고 `budget_too_small` 로 거절한다.
    pub strict: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Budget {
    /// 부른 쪽이 토큰 수를 정했다.
    Fixed(usize),
    Dynamic { window: ContextWindow, ratio: Ratio },
    /// 컨텍스트 크기를 모른다. 덧붙는 내용은 최소로만 싣는다.
    Unknown,
}

impl BudgetRequest {
    #[must_use]
    pub fn resolve(&self, settings: &Settings) -> Budget {
        match (self.tokens, self.context_window.or_else(|| settings.context_window())) {
            (Some(tokens), _) => Budget::Fixed(tokens),
            (None, Some(window)) => Budget::Dynamic { window, ratio: self.ratio.unwrap_or_else(|| settings.brief_ratio()) },
            (None, None) => Budget::Unknown,
        }
    }
}

impl Budget {
    #[must_use]
    pub fn mode(self) -> &'static str {
        match self {
            Self::Fixed(_) => "fixed",
            Self::Dynamic { .. } => "dynamic",
            Self::Unknown => "unknown",
        }
    }

    #[must_use]
    pub fn tokens(self) -> Option<usize> {
        match self {
            Self::Fixed(tokens) => Some(tokens),
            Self::Dynamic { window, ratio } => Some(window.share(ratio)),
            Self::Unknown => None,
        }
    }

    #[must_use]
    pub fn window(self) -> Option<ContextWindow> {
        match self {
            Self::Dynamic { window, .. } => Some(window),
            Self::Fixed(_) | Self::Unknown => None,
        }
    }

    #[must_use]
    pub fn ratio(self) -> Option<Ratio> {
        match self {
            Self::Dynamic { ratio, .. } => Some(ratio),
            Self::Fixed(_) | Self::Unknown => None,
        }
    }
}
