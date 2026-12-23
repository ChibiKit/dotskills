// ds12b2 계약 시험 (1/3): `apply_codex` 흐름 — 동작 줄과 쓰기 순서·dry-run·두 번째 적용·중간 실패 되돌림.
// 규칙은 `.dualtrack/ds12b2/spec.md`. 모든 기대는 글자 리터럴이다. 실제 홈·저장소를 건드리지 않고 임시 폴더는 target/tmp 아래뿐이다.
// failpoint 는 `ApplyOpt.failpoint`(함수 포인터, 오류를 돌려주지 못한다)로 파일 시스템을 망가뜨리거나 관찰하는 데만 쓴다.
// 구현 과제는 이 파일을 고칠 수 없다.
mod apply_codex_common;
mod apply_common;
mod common;

use apply_codex_common::*;
use apply_common::{tree, write_text, Tree};
use dotskills::host::claude_apply::ApplyOpt;
use dotskills::host::codex_apply::toml_edit::{list_codex_plugins, PluginEntry};
use std::path::Path;
use std::sync::Mutex;

// ---------------------------------------------------------------- 관찰·망가뜨리기 지점

static LOG: Mutex<Vec<(String, String, String)>> = Mutex::new(Vec::new());

/// 지점마다 그 순간의 디스크 상태를 기록한다(홈 경로로 시험을 구분한다).
fn probe(point: &str, home: &Path) {
    let codex = home.join(".codex");
    let config = std::fs::read_to_string(codex.join("config.toml")).unwrap_or_default();
    let agents = std::fs::read_to_string(codex.join("AGENTS.md")).unwrap_or_default();
    let codemap = std::fs::read_to_string(codex.join("skills/codemap/SKILL.md")).unwrap_or_default();
    let snap = format!(
        "config_new={} agents_block={} codemap_new={}",
        config.contains("[plugins.\"superpowers@openai-curated\"]\nenabled = true"),
        agents.contains("dotskills:begin"),
        codemap.contains("코드 지도"),
    );
    LOG.lock().unwrap().push((home.to_string_lossy().into_owned(), point.to_owned(), snap));
}

fn logged(home: &Path) -> Vec<(String, String)> {
    let key = home.to_string_lossy().into_owned();
    LOG.lock().unwrap().iter().filter(|e| e.0 == key).map(|e| (e.1.clone(), e.2.clone())).collect()
}

/// 끝 드리프트 판정 직전에 config.toml 을 문법 오류로 바꾼다.
fn corrupt_config_before_drift(point: &str, home: &Path) {
    if point == "codex-before-drift" {
        std::fs::write(home.join(".codex/config.toml"), b"[plugins\n").unwrap();
    }
}

// ---------------------------------------------------------------- A·B 동작 줄·순서·바이트

#[test]
fn full_apply_orders_actions_and_writes_literal_config_agents_and_skill_trees() {
    let cx = Cx::seeded("flow-full");
    let before = cx.home_tree();
    let repo_before = cx.repo_tree();
    let report = cx.apply().expect("apply");
    assert_eq!(report.actions, full_actions());
    assert_eq!(report.backup, None);
    assert!(report.remaining.is_empty(), "{:?}", report.remaining);
    assert_eq!(report.tokens, 33);
    assert_eq!(read_text(&cx.config()), CONFIG_AFTER);
    assert_eq!(read_text(&cx.agents()), AGENTS_AFTER);
    assert_eq!(tree(&cx.skills().join("codemap"), false), want_codemap());
    assert_eq!(tree(&cx.skills().join("grill-me"), false), want_grill());
    assert_eq!(tree(&cx.archive().join("heretic"), false), want_heretic());
    assert!(!cx.skills().join("heretic").exists(), "목록 밖 스킬은 보관 폴더로 옮긴다");
    let after = cx.home_tree();
    for key in [".codex/skills/.trash/t.txt", ".codex/plugins/cache/dotskills/dual-track/1.3.3/marker.txt", ".codex/plugins/cache/openai-curated/superpowers/5.0.0/marker.txt"] {
        assert_eq!(after.get(key), before.get(key), "손대지 않는 항목: {key}");
    }
    assert!(residue(&after).is_empty(), "임시 흔적 0: {:?}", residue(&after));
    assert_eq!(cx.repo_tree(), repo_before, "저장소는 읽기만 한다");
}

#[test]
fn writes_happen_in_order_config_then_agents_then_skills_with_failpoints_between() {
    let cx = Cx::seeded("flow-order");
    let opt = ApplyOpt { dry_run: false, failpoint: Some(probe) };
    cx.apply_with(&opt).expect("apply");
    let got = logged(&cx.home);
    let want: Vec<(String, String)> = vec![
        ("codex-before-agents".to_owned(), "config_new=true agents_block=false codemap_new=false".to_owned()),
        ("codex-before-skills".to_owned(), "config_new=true agents_block=true codemap_new=false".to_owned()),
        ("codex-before-drift".to_owned(), "config_new=true agents_block=true codemap_new=true".to_owned()),
    ];
    assert_eq!(got, want);
    // dry-run 은 지점을 부르지 않는다.
    let dry = Cx::seeded("flow-order-dry");
    dry.apply_with(&ApplyOpt { dry_run: true, failpoint: Some(probe) }).expect("dry-run");
    assert!(logged(&dry.home).is_empty());
}

#[test]
fn fresh_home_apply_creates_only_the_files_it_needs() {
    let cx = Cx::fresh("flow-fresh");
    let report = cx.apply().expect("apply");
    assert_eq!(report.actions, fresh_actions());
    assert_eq!(report.remaining, strs(&["missing codex:dual-track"]));
    assert_eq!(report.tokens, 33);
    let config = std::fs::read(cx.config()).expect("config.toml 을 만든다");
    assert_eq!(
        list_codex_plugins(Some(&config)).unwrap(),
        vec![PluginEntry { key: "superpowers@openai-curated".to_owned(), enabled: Some(true) }]
    );
    assert_eq!(read_text(&cx.agents()), AGENTS_FRESH);
    assert_eq!(tree(&cx.skills().join("codemap"), false), want_codemap());
    assert_eq!(tree(&cx.skills().join("grill-me"), false), want_grill());
    assert!(!cx.archive().exists(), "보관할 것이 없으면 보관 폴더를 만들지 않는다");
    assert!(residue(&cx.home_tree()).is_empty());

    // 켤 플러그인이 정본에 없으면 config.toml 은 만들지 않는다. AGENTS.md 와 스킬은 만든다.
    let min = Cx::fresh("flow-fresh-min");
    min.remove_skill("superpowers");
    let report = min.apply().expect("apply");
    assert_eq!(report.actions, strs(&["update-agents-block", "install-skill codemap", "install-skill grill-me"]));
    assert!(!min.config().exists(), "바꿀 것이 없으면 config.toml 을 만들지 않는다");
    assert_eq!(read_text(&min.agents()), AGENTS_FRESH);
}

// ---------------------------------------------------------------- C dry-run

#[test]
fn dry_run_on_a_seeded_home_writes_nothing_and_plans_the_real_actions() {
    let real = Cx::seeded("flow-dry-real");
    let want = real.apply().expect("real run");
    let cx = Cx::seeded("flow-dry");
    let before = cx.home_tree();
    let repo_before = cx.repo_tree();
    let times = [mtime(&cx.config()), mtime(&cx.agents()), mtime(&cx.skills().join("codemap/SKILL.md"))];
    let report = cx.apply_with(&cx.dry()).expect("dry-run");
    assert_eq!(report.actions, want.actions);
    assert_eq!(report.actions, full_actions());
    assert_eq!(report.tokens, 0);
    assert_eq!(report.backup, None);
    assert!(report.remaining.is_empty());
    assert_eq!(cx.home_tree(), before, "dry-run 은 아무것도 바꾸지 않는다(임시 폴더 포함)");
    assert_eq!(cx.repo_tree(), repo_before);
    assert_eq!(times, [mtime(&cx.config()), mtime(&cx.agents()), mtime(&cx.skills().join("codemap/SKILL.md"))]);
}

#[test]
fn dry_run_leaves_a_home_without_a_codex_folder_untouched() {
    let cx = Cx::fresh("flow-dry-fresh");
    assert!(cx.home_tree().is_empty());
    let report = cx.apply_with(&cx.dry()).expect("dry-run");
    assert_eq!(report.actions, fresh_actions());
    assert_eq!(report.tokens, 0);
    assert_eq!(report.backup, None);
    assert!(!cx.codex().exists(), ".codex 폴더를 만들지 않는다");
    assert!(cx.home_tree().is_empty());
    assert_eq!(names(&cx.home), Vec::<String>::new());
}

// ---------------------------------------------------------------- E 두 번째 적용

#[test]
fn second_apply_changes_nothing() {
    let cx = Cx::seeded("flow-second");
    cx.apply().expect("first apply");
    let tree1 = cx.home_tree();
    let files = [cx.config(), cx.agents(), cx.skills().join("codemap/SKILL.md"), cx.skills().join("grill-me/SKILL.md")];
    let times: Vec<_> = files.iter().map(|p| mtime(p)).collect();
    std::thread::sleep(std::time::Duration::from_millis(60));
    let report = cx.apply().expect("second apply");
    assert!(report.actions.is_empty(), "{:?}", report.actions);
    assert!(report.remaining.is_empty(), "{:?}", report.remaining);
    assert_eq!(report.backup, None);
    assert_eq!(report.tokens, 33);
    assert_eq!(cx.home_tree(), tree1);
    let again: Vec<_> = files.iter().map(|p| mtime(p)).collect();
    assert_eq!(times, again, "이미 정본대로인 파일은 다시 쓰지 않는다(수정 시각 불변)");
}

// ---------------------------------------------------------------- D 되돌림

#[test]
fn agents_write_failure_restores_config_bytes_and_leaves_skills_alone() {
    let cx = Cx::seeded("flow-ro-agents");
    let before = cx.home_tree();
    set_readonly(&cx.agents(), true);
    let result = cx.apply();
    set_readonly(&cx.agents(), false);
    let err = result.expect_err("읽기 전용 AGENTS.md 에는 쓸 수 없다");
    assert_eq!(err.code, "write-failed", "{err}");
    assert_eq!(read_text(&cx.config()), CONFIG_SEED, "이미 쓴 config.toml 을 되돌린다");
    assert_eq!(cx.home_tree(), before, "홈 전체가 시작과 바이트 동일");
}

#[test]
fn skill_step_failure_restores_config_agents_and_earlier_skill_changes() {
    let cx = Cx::seeded("flow-skill-fail");
    // grill-me 자리에 일반 파일이 있어 설치(마지막에서 두 번째 단계)가 실패한다. 그 앞의 codemap 갱신도 되돌아야 한다.
    write_text(&cx.skills().join("grill-me"), "폴더 자리를 막은 파일\n");
    let before = cx.home_tree();
    let err = cx.apply().expect_err("스킬 실행 실패");
    assert_eq!(err.code, "apply-failed", "{err}");
    assert_eq!(read_text(&cx.config()), CONFIG_SEED);
    assert_eq!(read_text(&cx.agents()), AGENTS_SEED);
    assert_eq!(cx.home_tree(), before, "홈 전체(스킬·보관·임시 흔적 포함)가 시작과 동일");
}

#[test]
fn drift_phase_failure_rolls_back_all_three_steps() {
    let cx = Cx::seeded("flow-drift-fail");
    let before = cx.home_tree();
    let opt = ApplyOpt { dry_run: false, failpoint: Some(corrupt_config_before_drift) };
    let err = cx.apply_with(&opt).expect_err("끝 판정이 config.toml 을 읽지 못한다");
    assert_eq!(err.code, "host-unreadable", "{err}");
    assert_eq!(cx.home_tree(), before, "망가진 config.toml 도 원래 바이트로 돌아온다");
}

#[test]
fn failure_on_a_fresh_home_removes_everything_including_the_codex_folder() {
    let cx = Cx::fresh("flow-fresh-fail");
    let opt = ApplyOpt { dry_run: false, failpoint: Some(corrupt_config_before_drift) };
    let err = cx.apply_with(&opt).expect_err("끝 판정 실패");
    assert_eq!(err.code, "host-unreadable", "{err}");
    let expected: Tree = Tree::new();
    assert_eq!(cx.home_tree(), expected, "새로 만든 파일·폴더, 그리고 .codex 폴더째 없다");
    assert!(!cx.codex().exists());
}

#[cfg(unix)]
#[test]
fn rollback_restores_file_modes_on_unix() {
    use std::os::unix::fs::PermissionsExt;
    let cx = Cx::seeded("flow-modes");
    std::fs::set_permissions(cx.config(), std::fs::Permissions::from_mode(0o600)).unwrap();
    std::fs::set_permissions(cx.agents(), std::fs::Permissions::from_mode(0o640)).unwrap();
    write_text(&cx.skills().join("grill-me"), "폴더 자리를 막은 파일\n");
    let err = cx.apply().expect_err("스킬 실행 실패");
    assert_eq!(err.code, "apply-failed", "{err}");
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o7777;
    assert_eq!(mode(&cx.config()), 0o600);
    assert_eq!(mode(&cx.agents()), 0o640);
    assert_eq!(read_text(&cx.config()), CONFIG_SEED);
    assert_eq!(read_text(&cx.agents()), AGENTS_SEED);
}
