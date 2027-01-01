//! Codex config.toml·AGENTS.md 편집의 통합 시험. 새 시험 파일은 이 폴더에 두고 아래에 `mod` 로 적는다. 파일마다 크레이트를 만들지 않는다.

#[path = "../common/scratch.rs"]
mod scratch;
mod codex_edit_common;

mod agents_fence_open;
mod agents_md;
mod agents_newline_vote;
mod agents_normalized_fence;
mod agents_text_fence;
mod edit_io;
mod file_io_alias;
mod toml;
mod toml_inline_comments;
mod toml_list_shapes;
mod toml_list_strings;
mod toml_strings;
