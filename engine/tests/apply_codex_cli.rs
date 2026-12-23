// ds12b3 계약 시험 (1/2): `dotskills apply --host codex` 의 동작·출력·종료 코드·격리. 이진을 자식 프로세스로 부른다.
// 규칙은 `.dualtrack/ds12b3/spec.md`. 모든 기대는 글자 리터럴이다. 실제 홈·저장소를 건드리지 않는다(`--home`·`--repo` 는 target 아래 가짜 폴더). 구현 과제는 이 파일을 고칠 수 없다.
mod apply_codex_common;
mod apply_common;
mod common;

use apply_codex_common::{read_text, strs, Cx, AGENTS_AFTER, CONFIG_AFTER};
use apply_common::{code, err, lines, tree, write_text};
use std::path::Path;
use std::process::{Command, Output};

/// 부모 환경을 상속하지 않는 실행. `HOME`·`USERPROFILE` 은 미끼 폴더(`<root>/decoy-home`), `TEMP`·`TMP` 는 `<root>/tmp-env`.
/// `env` 는 그 위에 덮는다(`None` 이면 변수를 지운다).
fn dotskills_env(root: &Path, args: &[&str], env: &[(&str, Option<&Path>)]) -> Output {
    let decoy = root.join("decoy-home");
    let tmp = root.join("tmp-env");
    std::fs::create_dir_all(&decoy).unwrap();
    std::fs::create_dir_all(&tmp).unwrap();
    let mut c = Command::new(env!("CARGO_BIN_EXE_dotskills"));
    c.args(args).env_clear();
    if let Some(v) = std::env::var_os("SystemRoot") {
        c.env("SystemRoot", v);
    }
    c.env("USERPROFILE", &decoy).env("HOME", &decoy).env("TEMP", &tmp).env("TMP", &tmp);
    for (key, value) in env {
        match value {
            Some(p) => {
                c.env(key, p);
            }
            None => {
                c.env_remove(key);
            }
        }
    }
    c.output().expect("run dotskills")
}

/// `dotskills apply --host codex --repo R --home H <extra>`
fn codex_env(cx: &Cx, extra: &[&str], env: &[(&str, Option<&Path>)]) -> Output {
    let mut a = vec!["apply", "--host", "codex", "--repo", cx.repo.to_str().unwrap(), "--home", cx.home.to_str().unwrap()];
    a.extend_from_slice(extra);
    dotskills_env(&cx.root, &a, env)
}

fn codex(cx: &Cx, extra: &[&str]) -> Output {
    codex_env(cx, extra, &[])
}

/// 시드 홈에 완전히 적용했을 때의 동작 줄 일곱 개(순서까지, 접두어는 실행 `apply `·dry-run `plan `).
const SEED_ACTIONS: [&str; 7] = [
    "disable-plugin rogue@evil-market",
    "enable-plugin superpowers@openai-curated",
    "disable-plugin teach@openai-curated",
    "update-agents-block",
    "update-skill codemap",
    "install-skill grill-me",
    "archive-skill heretic",
];

fn prefixed(prefix: &str, actions: &[&str]) -> Vec<String> {
    actions.iter().map(|a| format!("{prefix} {a}")).collect()
}

fn decoy_is_empty(cx: &Cx) -> bool {
    std::fs::read_dir(cx.root.join("decoy-home")).unwrap().count() == 0
}

// ---------------------------------------------------------------- A 분기 · C 출력 · E 종단

#[test]
fn apply_host_codex_writes_config_agents_and_skills_with_literal_output() {
    let cx = Cx::seeded("cli-full");
    let repo_before = cx.repo_tree();
    let o = codex(&cx, &[]);
    assert_eq!(code(&o), 0, "stdout={:?} stderr={:?}", lines(&o), err(&o));
    let mut want = prefixed("apply", &SEED_ACTIONS);
    want.extend(strs(&["tokens codex 33", "ok"]));
    assert_eq!(lines(&o), want, "동작 줄 순서: 플러그인 → 지침 → 스킬, 이어서 tokens, 끝 줄 ok");
    assert_eq!(err(&o), "");
    assert_eq!(read_text(&cx.config()), CONFIG_AFTER);
    assert_eq!(read_text(&cx.agents()), AGENTS_AFTER);
    assert_eq!(read_text(&cx.skills().join("grill-me/SKILL.md")), "---\nname: grill-me\ndescription: grill\n---\n본문 grill-me\n");
    assert_eq!(cx.repo_tree(), repo_before, "저장소는 읽기만 한다");
}

#[test]
fn second_apply_prints_tokens_and_nochange_and_writes_nothing() {
    let cx = Cx::seeded("cli-second");
    assert_eq!(code(&codex(&cx, &[])), 0);
    let before = cx.home_tree();
    let o = codex(&cx, &[]);
    assert_eq!(code(&o), 0, "stdout={:?} stderr={:?}", lines(&o), err(&o));
    assert_eq!(lines(&o), strs(&["tokens codex 33", "nochange"]));
    assert_eq!(err(&o), "");
    assert_eq!(cx.home_tree(), before);
}

#[test]
fn dry_run_prints_plan_lines_only_and_writes_nothing() {
    let cx = Cx::seeded("cli-dry");
    let before = cx.home_tree();
    let o = codex(&cx, &["--dry-run"]);
    assert_eq!(code(&o), 0, "stdout={:?} stderr={:?}", lines(&o), err(&o));
    assert_eq!(lines(&o), prefixed("plan", &SEED_ACTIONS), "tokens·ok 줄은 없다");
    assert_eq!(err(&o), "");
    assert_eq!(cx.home_tree(), before);
}

#[test]
fn dry_run_on_a_fresh_home_plans_without_creating_the_codex_folder() {
    let cx = Cx::fresh("cli-dry-fresh");
    let o = codex(&cx, &["--dry-run"]);
    assert_eq!(code(&o), 0, "stdout={:?} stderr={:?}", lines(&o), err(&o));
    let want = strs(&["plan enable-plugin superpowers@openai-curated", "plan update-agents-block", "plan install-skill codemap", "plan install-skill grill-me"]);
    assert_eq!(lines(&o), want);
    assert!(!cx.codex().exists(), ".codex 폴더가 생기면 안 된다");
    assert!(cx.home_tree().is_empty(), "{:?}", cx.home_tree().keys().collect::<Vec<_>>());
}

#[test]
fn dry_run_on_a_synced_home_prints_only_nochange() {
    let cx = Cx::seeded("cli-dry-synced");
    assert_eq!(code(&codex(&cx, &[])), 0);
    let before = cx.home_tree();
    let o = codex(&cx, &["--dry-run"]);
    assert_eq!(code(&o), 0);
    assert_eq!(lines(&o), strs(&["nochange"]));
    assert_eq!(err(&o), "");
    assert_eq!(cx.home_tree(), before);
}

#[test]
fn remaining_differences_are_printed_and_exit_1_without_a_final_ok() {
    let cx = Cx::seeded("cli-remain");
    // 저장소 소스 플러그인(dual-track)의 설치본 캐시를 낡게 한다. apply 는 캐시를 설치하지 않으므로 차이가 남는다.
    std::fs::remove_dir_all(cx.cache().join("dotskills/dual-track/1.3.3")).unwrap();
    write_text(&cx.cache().join("dotskills/dual-track/1.3.0/marker.txt"), "캐시\n");
    let o = codex(&cx, &[]);
    assert_eq!(code(&o), 1, "stdout={:?} stderr={:?}", lines(&o), err(&o));
    let mut want = prefixed("apply", &SEED_ACTIONS);
    want.extend(strs(&["tokens codex 33", "remaining version-mismatch codex:dual-track want=1.3.3 have=1.3.0"]));
    assert_eq!(lines(&o), want, "끝 줄 ok·nochange 는 없다");
    assert_eq!(err(&o).trim_end(), "error[drift-remains]: differences remain");
    assert_eq!(read_text(&cx.config()), CONFIG_AFTER, "남은 차이가 있어도 쓴 것은 되돌리지 않는다");
}

// ---------------------------------------------------------------- D 오류 출력

#[test]
fn local_modification_prints_first_line_to_stderr_and_diff_lines_to_stdout() {
    let cx = Cx::seeded("cli-localmod");
    std::fs::remove_dir_all(cx.skills().join("codemap")).unwrap();
    apply_common::skill_at(&cx.skills().join("codemap"), "codemap", "코드 지도 codemap", Some("2.0.0"));
    write_text(&cx.skills().join("codemap/scripts/map.mjs"), "// 내가 고쳤다\n");
    write_text(&cx.skills().join("codemap/scripts/mine.mjs"), "내가 만든 파일\n");
    let before = cx.home_tree();
    for dry in [false, true] {
        let o = if dry { codex(&cx, &["--dry-run"]) } else { codex(&cx, &[]) };
        assert_eq!(code(&o), 1, "dry={dry}: stdout={:?} stderr={:?}", lines(&o), err(&o));
        assert_eq!(err(&o).trim_end(), "error[local-modification]: codemap", "dry={dry}");
        assert_eq!(lines(&o), strs(&["diff codemap ~ scripts/map.mjs", "diff codemap - scripts/mine.mjs"]), "dry={dry}");
        assert_eq!(cx.home_tree(), before, "dry={dry}: 아무것도 쓰기 전에 난 오류는 홈이 바이트까지 그대로다");
    }
}

#[test]
fn config_errors_map_to_exit_codes_and_leave_the_home_untouched() {
    // 문법이 깨진 config.toml → 코드 toml-unparseable, 종료 1.
    let cx = Cx::seeded("cli-err-toml");
    std::fs::write(cx.config(), b"[plugins\n").unwrap();
    let before = cx.home_tree();
    let o = codex(&cx, &[]);
    assert_eq!(code(&o), 1, "stdout={:?} stderr={:?}", lines(&o), err(&o));
    assert!(err(&o).starts_with("error[toml-unparseable]: "), "{:?}", err(&o));
    assert_eq!(err(&o).lines().count(), 1, "{:?}", err(&o));
    assert_eq!(cx.home_tree(), before);

    // 읽을 수 없는 호스트 상태(config.toml 이 폴더) → host-unreadable, 종료 2.
    let cx = Cx::seeded("cli-err-unreadable");
    std::fs::remove_file(cx.config()).unwrap();
    std::fs::create_dir_all(cx.config()).unwrap();
    let before = cx.home_tree();
    let o = codex(&cx, &[]);
    assert_eq!(code(&o), 2, "stdout={:?} stderr={:?}", lines(&o), err(&o));
    assert!(err(&o).starts_with("error[host-unreadable]: "), "{:?}", err(&o));
    assert_eq!(cx.home_tree(), before);
}

// ---------------------------------------------------------------- F 격리 · B 홈 기본값

#[test]
fn codex_run_neither_reads_nor_writes_claude_tree_and_ignores_the_temp_environment() {
    let a = Cx::seeded("cli-iso-a");
    let b = Cx::seeded("cli-iso-b");
    for cx in [&a, &b] {
        write_text(&cx.home.join(".claude/settings.json"), "{ 깨진 설정");
        write_text(&cx.home.join(".claude/skills/decoy/SKILL.md"), "미끼\n");
    }
    let claude_before = tree(&a.home.join(".claude"), false);
    let oa = codex(&a, &[]);
    let gone = b.root.join("no-such-tmp");
    let ob = codex_env(&b, &[], &[("TEMP", Some(gone.as_path())), ("TMP", Some(gone.as_path())), ("TMPDIR", Some(gone.as_path()))]);
    for (label, o) in [("a", &oa), ("b", &ob)] {
        assert_eq!(code(o), 0, "{label}: stdout={:?} stderr={:?}", lines(o), err(o));
    }
    assert_eq!(lines(&oa), lines(&ob), "임시 폴더 환경 변수가 존재하지 않는 경로여도 결과가 같다");
    assert_eq!(a.home_tree(), b.home_tree());
    assert_eq!(tree(&a.home.join(".claude"), false), claude_before, "깨진 .claude 설정과 스킬 미끼는 읽지도 쓰지도 않는다");
    assert!(!gone.exists(), "존재하지 않는 임시 폴더를 만들면 안 된다");
}

#[test]
fn home_option_beats_the_environment_and_the_environment_falls_back_userprofile_then_home() {
    // --home 이 USERPROFILE·HOME(미끼)을 이긴다.
    let a = Cx::fresh("cli-home-opt");
    let o = codex(&a, &[]);
    assert_eq!(code(&o), 1, "stdout={:?} stderr={:?}", lines(&o), err(&o));
    assert!(lines(&o).contains(&"remaining missing codex:dual-track".to_string()), "빈 홈에서 저장소 소스 플러그인 캐시는 apply 가 만들지 않는다: {:?}", lines(&o));
    assert!(a.config().exists());
    assert!(decoy_is_empty(&a), "미끼 홈에는 아무것도 생기면 안 된다");

    // --home 없이: USERPROFILE 이 HOME 보다 먼저.
    let b = Cx::fresh("cli-home-userprofile");
    let args = ["apply", "--host", "codex", "--repo", b.repo.to_str().unwrap()];
    let o = dotskills_env(&b.root, &args, &[("USERPROFILE", Some(b.home.as_path()))]);
    assert_eq!(code(&o), 1, "stdout={:?} stderr={:?}", lines(&o), err(&o));
    assert!(lines(&o).contains(&"remaining missing codex:dual-track".to_string()), "빈 홈에서 저장소 소스 플러그인 캐시는 apply 가 만들지 않는다: {:?}", lines(&o));
    assert!(b.config().exists(), "USERPROFILE 홈에 적용돼야 한다");
    assert!(decoy_is_empty(&b), "HOME(미끼)은 USERPROFILE 이 있으면 쓰지 않는다");

    // USERPROFILE 이 없으면 HOME.
    let c = Cx::fresh("cli-home-home");
    let args = ["apply", "--host", "codex", "--repo", c.repo.to_str().unwrap()];
    let o = dotskills_env(&c.root, &args, &[("USERPROFILE", None), ("HOME", Some(c.home.as_path()))]);
    assert_eq!(code(&o), 1, "stdout={:?} stderr={:?}", lines(&o), err(&o));
    assert!(lines(&o).contains(&"remaining missing codex:dual-track".to_string()), "빈 홈에서 저장소 소스 플러그인 캐시는 apply 가 만들지 않는다: {:?}", lines(&o));
    assert!(c.config().exists(), "HOME 홈에 적용돼야 한다");
    assert!(decoy_is_empty(&c));
}
