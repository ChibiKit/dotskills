//! 문맥·지도·실행 상태·스킬 DB의 통합 시험. 새 시험 파일은 이 폴더에 두고 아래에 `mod` 로 적는다. 파일마다 크레이트를 만들지 않는다.

#[path = "../common/scratch.rs"]
mod scratch;
mod db_common;

mod context_mode;
mod context_store_size;
mod db_claim;
mod db_claim2;
mod db_claim3;
mod db_claim4;
mod db_claim5;
mod hub_core;
mod hub_intel;
mod hub_proof;
mod hub_reads;
mod hub_rules;
mod hub_search;
mod map_query;
mod proptest_http;
mod proptest_path;
mod runtime_db;
