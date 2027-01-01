//! 백업·되돌리기와 그 소스 구조의 통합 시험. 새 시험 파일은 이 폴더에 두고 아래에 `mod` 로 적는다. 파일마다 크레이트를 만들지 않는다.

#[path = "../common/scratch.rs"]
mod scratch;
#[path = "../apply_common/mod.rs"]
mod apply_common;
mod backup_common;
#[path = "../common/mod.rs"]
mod common;

mod backup_lib;
mod restore;
mod safety;
mod safety2;
mod safety4;
mod safety5;
mod safety6;
mod safety7;
mod safety8;
mod structure;
