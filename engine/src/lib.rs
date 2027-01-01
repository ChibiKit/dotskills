pub mod active;
pub mod backup;
pub mod check;
pub mod context;
pub mod db;
pub mod guard;
pub mod hook;
pub mod host;
pub mod hub;
pub mod inject;
pub mod kind;
pub mod map;
pub mod nopy;
pub mod project;
pub mod runtime_db;
pub mod state;
pub mod tmpclean;
pub mod triggers;
pub mod vendor;
pub mod scripts;

// 개인 저장소에만 있는 모듈. 공개판에는 소스가 없고 build.rs 가 `dotskills_private` 를 켜지 않는다.
#[cfg(dotskills_private)]
pub mod checklist;
#[cfg(dotskills_private)]
pub mod contract;
#[cfg(dotskills_private)]
pub mod inbox;
#[cfg(dotskills_private)]
pub mod lint;
#[cfg(dotskills_private)]
pub mod office;
#[cfg(dotskills_private)]
pub mod relay;
#[cfg(dotskills_private)]
pub mod release_tests;
#[cfg(dotskills_private)]
pub mod track;
#[cfg(dotskills_private)]
pub mod watch;
#[cfg(dotskills_private)]
pub mod private_cli;
