//! 임시 폴더 정리의 통합 시험. 새 시험 파일은 이 폴더에 두고 아래에 `mod` 로 적는다. 파일마다 크레이트를 만들지 않는다.

#[path = "../common/scratch.rs"]
mod scratch;
mod tmpclean_common;

mod auto;
mod core;
mod pressure;
mod reviewq;
mod safe;
mod state_ttl;
