// ds12b2 계약 시험 (3/3): `apply_codex` 의 계획 단계 오류(쓰기 전 같은 코드로 실패, 전부 아니면 전무)와 소스 파일 검사.
// 규칙은 `.dualtrack/ds12b2/spec.md`. 모든 기대는 글자 리터럴이다. 실제 홈·저장소를 건드리지 않는다. 구현 과제는 이 파일을 고칠 수 없다.
mod apply_codex_common;
mod apply_common;
mod common;

use apply_codex_common::*;
use apply_common::{skill_at, write_text};

type Mutate = fn(&Cx);

fn broken_toml(cx: &Cx) {
    std::fs::write(cx.config(), b"[plugins\n").unwrap();
}
fn wrong_shape(cx: &Cx) {
    std::fs::write(cx.config(), b"plugins = 1\n").unwrap();
}
fn config_is_a_folder(cx: &Cx) {
    std::fs::remove_file(cx.config()).unwrap();
    std::fs::create_dir_all(cx.config()).unwrap();
}
fn lone_begin_marker(cx: &Cx) {
    std::fs::write(cx.agents(), "# x\n<!-- dotskills:begin humanize-codex -->\n끝 마커가 지워졌다\n").unwrap();
}
fn agents_not_utf8(cx: &Cx) {
    std::fs::write(cx.agents(), b"\xFF\xFEabc").unwrap();
}
fn source_folder_gone(cx: &Cx) {
    std::fs::remove_dir_all(cx.repo.join("skills/grill-me")).unwrap();
}
fn source_escapes_repo(cx: &Cx) {
    cx.edit_active(|v| v["skills"]["grill-me"]["source"] = serde_json::json!("../outside"));
}
fn codemap_edited_at_same_version(cx: &Cx) {
    std::fs::remove_dir_all(cx.skills().join("codemap")).unwrap();
    skill_at(&cx.skills().join("codemap"), "codemap", "코드 지도 codemap", Some("2.0.0"));
    write_text(&cx.skills().join("codemap/scripts/map.mjs"), "// 내가 고쳤다\n");
    write_text(&cx.skills().join("codemap/scripts/mine.mjs"), "내가 만든 파일\n");
}

#[test]
fn planning_errors_fail_before_any_write_with_the_same_code_in_dry_run() {
    let table: Vec<(&str, Mutate, &str)> = vec![
        ("toml-unparseable", broken_toml as Mutate, "toml-unparseable"),
        ("toml-shape", wrong_shape as Mutate, "toml-shape"),
        ("config-is-a-folder", config_is_a_folder as Mutate, "host-unreadable"),
        ("agents-markers", lone_begin_marker as Mutate, "agents-markers"),
        ("agents-encoding", agents_not_utf8 as Mutate, "agents-encoding"),
        ("source-missing", source_folder_gone as Mutate, "source-missing"),
        ("source-invalid", source_escapes_repo as Mutate, "source-invalid"),
        ("local-modification", codemap_edited_at_same_version as Mutate, "local-modification"),
    ];
    let mut fails: Vec<String> = Vec::new();
    for (i, (label, mutate, code)) in table.iter().enumerate() {
        for dry in [false, true] {
            let cx = Cx::seeded(&format!("err-{i}-{dry}"));
            mutate(&cx);
            let home_before = cx.home_tree();
            let repo_before = cx.repo_tree();
            let opt = if dry { cx.dry() } else { dotskills::host::claude_apply::ApplyOpt::default() };
            match cx.apply_with(&opt) {
                Ok(r) => fails.push(format!("{label} dry={dry}: 오류여야 하는데 성공 {:?}", r.actions)),
                Err(e) => {
                    if e.code != *code {
                        fails.push(format!("{label} dry={dry}: 코드 {} != {code} ({})", e.code, e.message));
                    }
                }
            }
            if cx.home_tree() != home_before {
                fails.push(format!("{label} dry={dry}: 오류인데 홈이 바뀌었다(설정·지침·스킬·임시 흔적)"));
            }
            if cx.repo_tree() != repo_before {
                fails.push(format!("{label} dry={dry}: 저장소가 바뀌었다"));
            }
        }
    }
    assert!(fails.is_empty(), "{}", fails.join("\n"));
}

#[test]
fn local_modification_message_carries_diff_lines_after_the_first_line() {
    for dry in [false, true] {
        let cx = Cx::seeded(&format!("err-diff-{dry}"));
        codemap_edited_at_same_version(&cx);
        let before = cx.home_tree();
        let opt = if dry { cx.dry() } else { dotskills::host::claude_apply::ApplyOpt::default() };
        let err = cx.apply_with(&opt).expect_err("로컬 수정은 정지");
        assert_eq!(err.code, "local-modification");
        assert_eq!(
            err.message,
            "codemap\ndiff codemap ~ scripts/map.mjs\ndiff codemap - scripts/mine.mjs",
            "첫 줄은 막힌 스킬 이름, 이어서 diff 줄(claude_apply 와 같은 형식)"
        );
        assert_eq!(cx.home_tree(), before, "dry={dry}: 설정·지침·다른 스킬도 쓰지 않는다");
        // 사용자가 직접 고친 부분을 되돌리면 정지가 풀리고 나머지가 적용된다.
        std::fs::remove_file(cx.skills().join("codemap/scripts/mine.mjs")).unwrap();
        write_text(&cx.skills().join("codemap/scripts/map.mjs"), "export const map = 1;\n");
        let report = cx.apply_with(&cx.dry()).expect("정지가 풀렸다");
        assert!(report.actions.contains(&"install-skill grill-me".to_owned()), "{:?}", report.actions);
        assert!(!report.actions.iter().any(|a| a.contains("codemap")), "같은 버전·같은 내용이면 동작 없음: {:?}", report.actions);
    }
}

#[test]
fn codex_apply_source_is_one_file_that_stays_inside_the_codex_home() {
    let src = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/host/codex_apply.rs")).expect("read codex_apply.rs");
    let code: String = src.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
    for banned in ["std::env", "temp_dir", "process::Command", ".claude", "plan_skills(", "install_specs(", "claude::Claude"] {
        assert!(!code.contains(banned), "codex_apply.rs 코드에 `{banned}` 가 있다(환경 변수·자식 프로세스·Claude 쪽 경로는 쓰지 않는다)");
    }
    for needed in [
        "plan_codex_plugins",
        "list_codex_plugins",
        "plan_agents_block",
        "write_codex_file",
        "install_specs_for",
        "plan_skills_in",
        "\".codex\"",
        "codex::Codex",
    ] {
        assert!(code.contains(needed), "codex_apply.rs 코드에 `{needed}` 가 없다(부품을 엮는 흐름이어야 한다)");
    }
}
