//! Claude·Codex 설정과 스킬을 적용하는 흐름의 통합 시험. 새 시험 파일은 이 폴더에 두고 아래에 `mod` 로 적는다. 파일마다 크레이트를 만들지 않는다.

#[path = "../common/scratch.rs"]
mod scratch;
mod apply_codex_common;
#[path = "../apply_common/mod.rs"]
mod apply_common;
#[path = "../common/mod.rs"]
mod common;
mod settings_edit_common;
mod skills_common;

mod codex_cli;
mod codex_cli_args;
mod codex_drift;
mod codex_errors;
mod codex_flow;
mod codex_skills;
mod host_unreadable;
mod settings_bytes;
mod settings_edit;
mod settings_edit_big;
mod settings_edit_hold1;
mod settings_edit_hold2;
mod settings_edit_hold4;
mod settings_edit_io;
mod skills_fs;
mod skills_hold1;
mod skills_hold2;
mod skills_hold3;
mod skills_mode1;
mod skills_mode2;
mod skills_mode3;
mod skills_mode4;
mod skills_run;
