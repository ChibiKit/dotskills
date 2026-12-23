// ds12b3 계약 시험 (2/2): `dotskills apply` 의 인자 문법·`--host` 분기·Claude 쪽 회귀. 이진을 자식 프로세스로 부른다.
// 규칙은 `.dualtrack/ds12b3/spec.md`. 모든 기대는 글자 리터럴이다. 실제 홈·저장소를 건드리지 않는다. 구현 과제는 이 파일을 고칠 수 없다.
mod apply_codex_common;
mod apply_common;
mod common;

use apply_codex_common::{strs, Cx};
use apply_common::{code, err, lines, write_text, Ax};
use common::{entry, local_doc};
use serde_json::json;
use std::path::Path;
use std::process::{Command, Output};

/// 부모 환경을 상속하지 않는 실행. `HOME`·`USERPROFILE` 은 미끼 폴더, `TEMP`·`TMP` 는 `<root>/tmp-env`.
fn dotskills(root: &Path, args: &[&str]) -> Output {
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
    c.output().expect("run dotskills")
}

fn cat<'a>(base: &[&'a str], more: &[&'a str]) -> Vec<&'a str> {
    let mut v = base.to_vec();
    v.extend_from_slice(more);
    v
}

// ---------------------------------------------------------------- B 사용 오류

#[test]
fn bad_command_lines_are_usage_errors_with_one_stderr_line_and_no_writes() {
    let cx = Cx::seeded("args-usage");
    let (r, h) = (cx.repo.to_str().unwrap(), cx.home.to_str().unwrap());
    let base = ["apply", "--host", "codex", "--repo", r, "--home", h];
    let cases: Vec<(&str, Vec<&str>)> = vec![
        ("restore 는 아직 없다", cat(&base, &["--restore", "20260101"])),
        ("help 도 모르는 옵션", cat(&base, &["--help"])),
        ("모르는 옵션", cat(&base, &["--bogus"])),
        ("위치 인자", cat(&base, &["extra"])),
        ("값이 필요한데 없음", cat(&base, &["--now"])),
        ("값이 -- 로 시작", vec!["apply", "--host", "codex", "--repo", r, "--home", "--dry-run"]),
        ("--dry-run 두 번", cat(&base, &["--dry-run", "--dry-run"])),
        ("--repo 두 번", cat(&base, &["--repo", r])),
        ("--host 두 번", cat(&base, &["--host", "codex"])),
    ];
    let before = cx.home_tree();
    let mut fails: Vec<String> = Vec::new();
    for (label, args) in &cases {
        let o = dotskills(&cx.root, args);
        if code(&o) != 2 {
            fails.push(format!("{label}: 종료 {} != 2 (stdout={:?} stderr={:?})", code(&o), lines(&o), err(&o)));
        }
        if !o.stdout.is_empty() {
            fails.push(format!("{label}: stdout 이 비어 있어야 한다: {:?}", lines(&o)));
        }
        if !err(&o).starts_with("error[usage]: ") || err(&o).lines().count() != 1 {
            fails.push(format!("{label}: stderr 는 `error[usage]: …` 한 줄이어야 한다: {:?}", err(&o)));
        }
        if cx.home_tree() != before {
            fails.push(format!("{label}: 사용 오류인데 홈이 바뀌었다"));
        }
    }
    assert!(fails.is_empty(), "{}", fails.join("\n"));
}

#[test]
fn invalid_time_missing_home_and_unloadable_repo_exit_2_with_their_codes() {
    let cx = Cx::seeded("args-invalid");
    let (r, h) = (cx.repo.to_str().unwrap(), cx.home.to_str().unwrap());
    let before = cx.home_tree();

    let o = dotskills(&cx.root, &["apply", "--host", "codex", "--repo", r, "--home", h, "--now", "yesterday"]);
    assert_eq!(code(&o), 2);
    assert_eq!(err(&o).trim_end(), "error[usage]: invalid time");
    assert!(o.stdout.is_empty());
    assert_eq!(cx.home_tree(), before);

    // 홈이 없거나 · 폴더가 아니거나 · 빈 글자.
    let nope = cx.root.join("no-such-home");
    let file = cx.root.join("home-is-a-file.txt");
    write_text(&file, "파일\n");
    for (label, home) in [("없는 경로", nope.to_str().unwrap()), ("파일", file.to_str().unwrap()), ("빈 글자", "")] {
        let o = dotskills(&cx.root, &["apply", "--host", "codex", "--repo", r, "--home", home]);
        assert_eq!(code(&o), 2, "{label}: {:?}", err(&o));
        assert!(err(&o).starts_with("error[home-missing]: "), "{label}: {:?}", err(&o));
        assert!(o.stdout.is_empty(), "{label}");
    }
    assert!(!nope.exists(), "없는 홈을 만들면 안 된다");

    // 정본을 읽지 못하면 로더의 코드가 그대로 나온다(active.json 없음 → io, 깨진 JSON → parse).
    let empty_repo = cx.root.join("empty-repo");
    std::fs::create_dir_all(&empty_repo).unwrap();
    let bad_repo = cx.root.join("bad-repo");
    write_text(&bad_repo.join("active.json"), "{");
    for (label, repo, want) in [("active.json 없음", &empty_repo, "error[io]: "), ("깨진 active.json", &bad_repo, "error[parse]: ")] {
        let o = dotskills(&cx.root, &["apply", "--host", "codex", "--repo", repo.to_str().unwrap(), "--home", h]);
        assert_eq!(code(&o), 2, "{label}: {:?}", err(&o));
        assert!(err(&o).starts_with(want), "{label}: {:?}", err(&o));
        assert!(o.stdout.is_empty(), "{label}");
    }
    assert_eq!(cx.home_tree(), before, "아무것도 쓰기 전에 난 오류는 홈이 그대로다");
}

// ---------------------------------------------------------------- A 분기

#[test]
fn other_host_values_keep_the_claude_unsupported_host_error() {
    let cx = Cx::seeded("args-host");
    let (r, h) = (cx.repo.to_str().unwrap(), cx.home.to_str().unwrap());
    let before = cx.home_tree();
    for host in ["opencode", "Codex", "codex2", "gemini"] {
        let o = dotskills(&cx.root, &["apply", "--host", host, "--repo", r, "--home", h]);
        assert_eq!(code(&o), 2, "{host}: stdout={:?} stderr={:?}", lines(&o), err(&o));
        assert_eq!(err(&o).trim_end(), "error[usage]: unsupported host", "{host}");
        assert!(o.stdout.is_empty(), "{host}");
        assert_eq!(cx.home_tree(), before, "{host}");
    }
}

// ---------------------------------------------------------------- B 옵션 순서 · --local · --now

#[test]
fn option_order_is_free_and_local_and_now_reach_the_plan() {
    let cx = Cx::fresh("args-order");
    apply_common::skill_at(&cx.repo.join("skills/extra"), "extra", "extra", None);
    cx.edit_active(|v| v["skills"]["extra"] = json!({ "source": "skills/extra", "hosts": { "codex": "skills-dir" }, "required": false, "triggers": [] }));
    let local = cx.root.join("active.local.json");
    write_text(&local, &local_doc(&[entry("extra", "session", "2026-11-08T09:00:00Z", Some("2026-11-09T00:00:00Z"))]));
    let (r, h, l) = (cx.repo.to_str().unwrap(), cx.home.to_str().unwrap(), local.to_str().unwrap());
    let plain = strs(&["plan enable-plugin superpowers@openai-curated", "plan update-agents-block", "plan install-skill codemap", "plan install-skill grill-me"]);
    let with_extra = strs(&[
        "plan enable-plugin superpowers@openai-curated",
        "plan update-agents-block",
        "plan install-skill codemap",
        "plan install-skill extra",
        "plan install-skill grill-me",
    ]);

    // 옵션을 뒤섞어도 같다(--host 가 맨 뒤여도 codex 로 간다).
    let a = dotskills(&cx.root, &["apply", "--dry-run", "--now", "2026-11-08T12:00:00Z", "--local", l, "--home", h, "--repo", r, "--host", "codex"]);
    let b = dotskills(&cx.root, &["apply", "--host", "codex", "--home", h, "--repo", r, "--local", l, "--now", "2026-11-08T12:00:00Z", "--dry-run"]);
    for (label, o) in [("a", &a), ("b", &b)] {
        assert_eq!(code(o), 0, "{label}: stdout={:?} stderr={:?}", lines(o), err(o));
        assert_eq!(lines(o), with_extra, "{label}");
    }
    // 만료 뒤의 --now 이면 로컬 항목이 빠지고, --local 이 없어도 빠진다.
    let c = dotskills(&cx.root, &["apply", "--host", "codex", "--repo", r, "--home", h, "--local", l, "--now", "2026-11-10T00:00:00Z", "--dry-run"]);
    let d = dotskills(&cx.root, &["apply", "--host", "codex", "--repo", r, "--home", h, "--now", "2026-11-08T12:00:00Z", "--dry-run"]);
    for (label, o) in [("c", &c), ("d", &d)] {
        assert_eq!(code(o), 0, "{label}: stdout={:?} stderr={:?}", lines(o), err(o));
        assert_eq!(lines(o), plain, "{label}");
    }
    assert!(cx.home_tree().is_empty(), "dry-run 만 돌렸으므로 홈은 비어 있다");
}

// ---------------------------------------------------------------- G 회귀

#[test]
fn claude_host_and_omitted_host_run_the_claude_flow_exactly_as_before() {
    let ax = Ax::new("cli-claude");
    let (r, h) = (ax.repo.to_str().unwrap(), ax.home.to_str().unwrap());
    let before = ax.home_tree();

    // dry-run: --host claude 와 host 생략의 출력이 같고, 전부 `plan ` 줄이다.
    let dry_claude = ax.apply(&["--dry-run"]);
    let dry_omitted = ax.raw(&["apply", "--repo", r, "--home", h, "--dry-run"]);
    assert_eq!(code(&dry_claude), 0, "{:?}", err(&dry_claude));
    assert_eq!(code(&dry_omitted), 0, "{:?}", err(&dry_omitted));
    let plan = lines(&dry_claude);
    assert!(!plan.is_empty() && plan.iter().all(|l| l.starts_with("plan ")), "{plan:?}");
    assert_eq!(lines(&dry_omitted), plan);
    assert_eq!(ax.home_tree(), before, "dry-run 은 아무것도 쓰지 않는다");

    // 실행(host 생략): 같은 동작 줄이 `apply ` 로 나오고, `tokens claude <N>` 다음 `ok`. Codex 쪽은 만들지 않는다.
    let run = ax.raw(&["apply", "--repo", r, "--home", h]);
    assert_eq!(code(&run), 0, "stdout={:?} stderr={:?}", lines(&run), err(&run));
    let mut out = lines(&run);
    // ds11c1: 쓴 것이 있으면 첫 줄이 `backup <id>` 다(그 아래는 이전과 같다).
    assert!(out.first().is_some_and(|l| l.strip_prefix("backup ").is_some_and(apply_common::is_backup_id)), "{out:?}");
    out.remove(0);
    let want_actions: Vec<String> = plan.iter().map(|l| l.replacen("plan ", "apply ", 1)).collect();
    assert_eq!(out[..want_actions.len()], want_actions[..], "{out:?}");
    assert_eq!(out.len(), want_actions.len() + 2, "{out:?}");
    assert!(out[out.len() - 2].starts_with("tokens claude "), "{out:?}");
    assert_eq!(out[out.len() - 1], "ok");
    assert!(!ax.home.join(".codex").exists(), "Claude 흐름이 .codex 를 만들면 안 된다");
    assert!(ax.drifts().is_empty(), "{:?}", ax.drifts());

    // 두 번째(--host claude): 동작 줄 없이 `tokens claude <N>` 다음 `nochange`.
    let again = ax.apply(&[]);
    assert_eq!(code(&again), 0, "stdout={:?} stderr={:?}", lines(&again), err(&again));
    let out = lines(&again);
    assert_eq!(out.len(), 2, "{out:?}");
    assert!(out[0].starts_with("tokens claude "), "{out:?}");
    assert_eq!(out[1], "nochange");
}
