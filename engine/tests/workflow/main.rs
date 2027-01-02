//! 훅·점검표·프로젝트 시작의 통합 시험. 새 시험 파일은 이 폴더에 두고 아래에 `mod` 로 적는다. 파일마다 크레이트를 만들지 않는다.

#[path = "../common/scratch.rs"]
mod scratch;
#[path = "../common/mod.rs"]
mod common;
mod gitrepo;
mod hook_common;

mod hook_cli;
mod hook_differential;
mod hook_golden;
mod hub_artifacts;
mod hub_base_cli;
mod hub_brief;
mod hub_commit;
mod hub_contract;
mod hub_feed;
mod hub_guard;
mod hub_guardrails;
mod hub_http;
mod hub_import;
mod hub_lifecycle;
mod hub_server;
mod hub_writes;
mod kind;
mod kind_id_suffix;
mod private_key_guard;
mod project_init_rollback;
mod scripts_cli;
mod hub_cli;
