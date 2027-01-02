//! Only advisory context depends on the worker profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkerProfile {
    Full,
    Minimal,
    Isolated,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GuardTier {
    Mandatory,
    Optional,
}

impl WorkerProfile {
    pub fn current() -> Self {
        match std::env::var("DOTSKILLS_PROFILE").as_deref() {
            Ok("minimal") => Self::Minimal,
            Ok("isolated") => Self::Isolated,
            _ => Self::Full,
        }
    }
    #[must_use]
    pub const fn runs(self, tier: GuardTier) -> bool {
        match tier {
            GuardTier::Mandatory => true,
            GuardTier::Optional => matches!(self, Self::Full),
        }
    }
}
const _: () = {
    assert!(WorkerProfile::Isolated.runs(GuardTier::Mandatory));
    assert!(WorkerProfile::Minimal.runs(GuardTier::Mandatory));
    assert!(WorkerProfile::Full.runs(GuardTier::Mandatory));
};
