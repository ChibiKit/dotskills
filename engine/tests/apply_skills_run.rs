// ds11a2 계약 시험 2/2: 스킬 설치·갱신·보관 **실행**과 되돌림(`run_plan`·`commit`·`rollback`)을 함수 단위로 고정한다.
// 계획 쪽(비교 트리·버전·`plan_skills`)은 apply_skills_fs.rs. 임시 폴더는 `target/tmp` 아래뿐이고 환경 변수를 읽거나 바꾸지 않는다.
// 구현 과제는 이 파일을 고칠 수 없다.
mod common;
mod skills_common;

use dotskills::host::claude_apply::skills::*;
use skills_common::*;
use std::cell::{Cell, RefCell};
use std::collections::BTreeSet;
use std::io;
use std::path::{Path, PathBuf};

fn set(names: &[&str]) -> BTreeSet<String> {
    names.iter().map(|s| (*s).to_owned()).collect()
}

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| (*s).to_owned()).collect()
}

fn mk(dir: &Path, rel: &str, bytes: &[u8]) {
    write_bytes(&dir.join(rel), bytes);
}

#[test]
fn fixture_run_produces_exact_tree() {
    let fx = Fx::new("run1");
    let (before, repo_before) = (fx.home_tree(), fx.repo_tree());
    let plan = fx.plan_ok();
    let run = run_plan(&plan, None).unwrap();
    commit(run);
    let mut want = without(&before, ".claude/skills/codemap");
    want = with_files(&want, ".claude/skills/codemap", &fixture_source_files(&repo_before, "codemap"));
    for f in ["heretic", "synced", "youtube-research"] {
        want = moved(&want, &format!(".claude/skills/{f}"), &format!(".claude/skills-archive/{f}"));
    }
    assert_eq!(fx.home_tree(), want, "갱신·보관 결과 트리(옛 파일·임시 항목 없음, 설정·숨김 폴더·파일 그대로)");
    assert!(readonly_set(&fx.home).is_empty(), "읽기 전용이던 옛 파일이 남지 않았다");
    assert_eq!(fx.repo_tree(), repo_before, "소스는 그대로");
    assert_no_tmp_leftovers(&fx.home);
    // 다시 계획하면 할 일이 없고, 빈 계획을 실행해도 아무것도 바뀌지 않는다.
    let again = fx.plan_ok();
    assert!(again.actions.is_empty() && again.steps.is_empty(), "{:?}", again.actions);
    let t = fx.home_tree();
    commit(run_plan(&again, None).unwrap());
    assert_eq!(fx.home_tree(), t);
}

#[test]
fn install_into_bare_home_copies_comparison_tree() {
    let fx = Fx::bare("run2");
    let src = fx.repo.join("skills/codemap");
    std::fs::create_dir_all(src.join("emptydir/sub")).unwrap(); // 빈 폴더는 복사되지 않는다
    mk(&src, "ro.txt", "읽기 전용 소스".as_bytes());
    set_readonly(&src.join("ro.txt"), true);
    let repo_before = fx.repo_tree();
    let ro_before = readonly_set(&fx.repo);
    let plan = fx.plan_ok();
    assert_eq!(plan.actions, strs(&["install-skill codemap", "install-skill dual-track"]));
    commit(run_plan(&plan, None).unwrap());
    let mut cm = fixture_source_files(&repo_before, "codemap");
    cm.push(("ro.txt".into(), "읽기 전용 소스".as_bytes().to_vec()));
    let dt = fixture_source_files(&repo_before, "dual-track");
    let want = with_files(&with_files(&Tree::new(), ".claude/skills/codemap", &cm), ".claude/skills/dual-track", &dt);
    assert_eq!(fx.home_tree(), want, "비교 트리만 복사(tests·reviews·node_modules·.git·빈 폴더 없음), 폴더는 새로 만든다");
    assert_eq!(fx.repo_tree(), repo_before);
    assert_eq!(readonly_set(&fx.repo), ro_before, "소스의 속성도 그대로");
    assert_no_tmp_leftovers(&fx.home);
    assert!(fx.plan_ok().actions.is_empty(), "설치한 것은 소스와 같다(멱등)");
}

#[test]
fn update_replaces_whole_folder_even_with_readonly_files() {
    let fx = Fx::new("run3");
    let d = fx.skills().join("codemap");
    mk(&d, "node_modules/pkg/i.js", b"x");
    mk(&d, "tests/old_t.mjs", b"x");
    mk(&d, ".git/HEAD", b"x");
    mk(&d, "deep/dir/ro.txt", b"readonly");
    mk(&d, "README.local.md", b"local");
    set_readonly(&d.join("deep/dir/ro.txt"), true);
    let enabled = set(&["codemap", "dual-track", "heretic", "synced", "youtube-research"]);
    let plan = plan_skills(&fx.repo, &fx.home, &fx.specs(), &enabled).unwrap();
    assert_eq!(plan.actions, strs(&["update-skill codemap"]));
    let (before, repo_before) = (fx.home_tree(), fx.repo_tree());
    commit(run_plan(&plan, None).unwrap());
    let want = with_files(
        &without(&before, ".claude/skills/codemap"),
        ".claude/skills/codemap",
        &fixture_source_files(&repo_before, "codemap"),
    );
    assert_eq!(fx.home_tree(), want, "목적지 폴더를 통째로 교체: 옛 파일(제외 이름 포함)은 남지 않는다");
    assert!(readonly_set(&fx.home).is_empty());
    assert_no_tmp_leftovers(&fx.home);
}

#[test]
fn injected_failure_at_every_point_rolls_back() {
    // 깨끗한 실행의 failpoint 호출 순서와 경로를 고정한다.
    let log: RefCell<Vec<(String, PathBuf)>> = RefCell::new(vec![]);
    let fx = Fx::new("fp0");
    let plan = fx.plan_ok();
    {
        let fp = |p: &str, path: &Path| -> io::Result<()> {
            log.borrow_mut().push((p.to_owned(), path.to_path_buf()));
            Ok(())
        };
        commit(run_plan(&plan, Some(&fp)).unwrap());
    }
    let log = log.into_inner();
    let names: Vec<&str> = log.iter().map(|(p, _)| p.as_str()).collect();
    assert_eq!(
        names,
        [
            "before-update", "after-update", "before-archive", "after-archive", "before-archive", "after-archive",
            "before-archive", "after-archive"
        ]
    );
    let (cs, ar) = (fx.skills(), fx.archive());
    assert_eq!(log[0].1, cs.join("codemap"));
    assert_eq!(log[1].1, cs.join("codemap"));
    for (i, f) in [(2, "heretic"), (4, "synced"), (6, "youtube-research")] {
        assert_eq!(log[i].1, cs.join(f), "before-archive 는 옮길 폴더");
        assert_eq!(log[i + 1].1, ar.join(f), "after-archive 는 보관 목적지");
    }
    // 어느 호출에서 실패해도(Err) 홈은 시작 때와 바이트 단위로 같다(읽기 전용 속성 포함).
    for k in 0..log.len() {
        let fx = Fx::new(&format!("fp1-{k}"));
        let (before, ro) = (fx.home_tree(), readonly_set(&fx.home));
        let plan = fx.plan_ok();
        let n = Cell::new(0usize);
        let fp = |_p: &str, _path: &Path| -> io::Result<()> {
            let i = n.get();
            n.set(i + 1);
            if i == k {
                Err(io::Error::other("주입된 실패"))
            } else {
                Ok(())
            }
        };
        let err = run_plan(&plan, Some(&fp)).unwrap_err();
        assert_eq!(err.code, "apply-failed", "k={k}: {err}");
        assert_eq!(fx.home_tree(), before, "k={k}: 되돌리지 못한 것이 있다");
        assert_eq!(readonly_set(&fx.home), ro, "k={k}: 읽기 전용 속성이 바뀌었다");
        assert_no_tmp_leftovers(&fx.home);
        assert_eq!(fx.plan_ok().actions, plan.actions, "k={k}: 실패 뒤 다시 계획해도 같다");
    }
    // 설치(새 폴더) 단계에도 같은 규칙: 빈 홈에서 둘째 설치가 실패하면 만들었던 폴더까지 모두 사라진다.
    for k in 0..4 {
        let fx = Fx::bare(&format!("fp2-{k}"));
        let plan = fx.plan_ok();
        let n = Cell::new(0usize);
        let fp = |_p: &str, _path: &Path| -> io::Result<()> {
            let i = n.get();
            n.set(i + 1);
            if i == k {
                Err(io::Error::other("주입된 실패"))
            } else {
                Ok(())
            }
        };
        let err = run_plan(&plan, Some(&fp)).unwrap_err();
        assert_eq!(err.code, "apply-failed", "bare k={k}");
        assert!(fx.home_tree().is_empty(), "bare k={k}: 만든 폴더가 남았다: {:?}", fx.home_tree().keys());
    }
}

#[cfg(windows)]
#[test]
fn midway_failure_rolls_back_everything() {
    // 보관 단계 중간에서 실패하면(한 스킬 폴더 안 파일을 다른 핸들이 독점으로 열어 둠) 앞서 한 모든 일을 되돌린다:
    // 갱신된 codemap 과 앞서 옮긴 heretic·synced 가 원래대로, 임시 항목 없음.
    use std::os::windows::fs::OpenOptionsExt;
    let fx = Fx::new("excl");
    let held = fx.skills().join("youtube-research/SKILL.md"); // 보관 순서상 마지막
    let (before, ro) = (fx.home_tree(), readonly_set(&fx.home));
    let plan = fx.plan_ok();
    let guard = std::fs::OpenOptions::new().read(true).share_mode(0).open(&held).unwrap();
    let res = run_plan(&plan, None);
    drop(guard);
    let err = res.unwrap_err();
    assert_eq!(err.code, "apply-failed", "{err}");
    assert_eq!(fx.home_tree(), before, "되돌리지 못한 것이 있다");
    assert_eq!(readonly_set(&fx.home), ro);
    assert_no_tmp_leftovers(&fx.home);
    // 핸들을 놓은 뒤 다시 하면 정상으로 끝난다.
    commit(run_plan(&fx.plan_ok(), None).unwrap());
    assert!(fx.plan_ok().actions.is_empty());
}

#[test]
fn rollback_after_success_and_drop_is_commit() {
    // (a) 성공한 실행도 rollback 으로 통째로 되돌릴 수 있다.
    let fx = Fx::new("rb1");
    let (before, ro) = (fx.home_tree(), readonly_set(&fx.home));
    let run = run_plan(&fx.plan_ok(), None).unwrap();
    assert_ne!(fx.home_tree(), before, "실행은 홈을 바꾼다");
    rollback(run).unwrap();
    assert_eq!(fx.home_tree(), before);
    assert_eq!(readonly_set(&fx.home), ro);
    assert_no_tmp_leftovers(&fx.home);
    // 되돌린 뒤 다시 실행하면 처음과 같은 결과.
    commit(run_plan(&fx.plan_ok(), None).unwrap());
    let after = fx.home_tree();
    // (b) commit 하지 않고 버려도(drop) commit 과 같고 임시 항목이 남지 않는다.
    let fx2 = Fx::new("rb2");
    let run = run_plan(&fx2.plan_ok(), None).unwrap();
    drop(run);
    assert_eq!(fx2.home_tree(), after);
    assert_no_tmp_leftovers(&fx2.home);
}

#[test]
fn blocked_destinations_fail_and_roll_back() {
    // (a) 설치 목적지 이름으로 **파일**이 있다: 폴더 목적지가 아니므로 계획은 install 이고 실행이 실패한다(먼저 한 설치도 되돌린다).
    let fx = Fx::bare("blk1");
    write_text(&fx.skills().join("dual-track"), "폴더가 아니라 파일");
    let before = fx.home_tree();
    let plan = fx.plan_ok();
    assert_eq!(plan.actions, strs(&["install-skill codemap", "install-skill dual-track"]));
    let err = run_plan(&plan, None).unwrap_err();
    assert_eq!(err.code, "apply-failed", "{err}");
    assert_eq!(fx.home_tree(), before);
    assert_no_tmp_leftovers(&fx.home);
    // (b) 보관 폴더 자리에 파일이 있다: 보관 단계가 실패하고 먼저 한 갱신도 되돌린다.
    let fx = Fx::new("blk2");
    write_text(&fx.archive(), "폴더가 아니라 파일");
    let (before, ro) = (fx.home_tree(), readonly_set(&fx.home));
    let plan = fx.plan_ok();
    assert_eq!(plan.actions[0], "update-skill codemap");
    let err = run_plan(&plan, None).unwrap_err();
    assert_eq!(err.code, "apply-failed", "{err}");
    assert_eq!(fx.home_tree(), before);
    assert_eq!(readonly_set(&fx.home), ro);
    assert_no_tmp_leftovers(&fx.home);
}

type Mutate = fn(&Fx);

#[test]
fn changes_between_plan_and_run_are_detected() {
    // 계획(판정)과 변경 사이에 다른 프로세스가 끼어든 것을 failpoint 로 흉내 낸다. 쓰기 전에 다시 읽어 판정한 값과 다르면
    // 쓰지 않고 되돌린 뒤 apply-failed. keep=true 면 끼어든 변경은 남아야 하고(우리가 지우지 않는다), false 면 우리가 쓴 결과와 함께 사라진다.
    struct Case {
        name: &'static str,
        fixture: fn(&str) -> Fx,
        point: &'static str,
        mutate: Mutate,
        keep: bool,
    }
    let cases = [
        Case {
            name: "dest-edited-before-update",
            fixture: Fx::new,
            point: "before-update",
            mutate: |fx| write_text(&fx.skills().join("codemap/scripts/user.txt"), "사용자 편집"),
            keep: true,
        },
        Case {
            name: "dest-appears-before-install",
            fixture: Fx::bare,
            point: "before-install",
            mutate: |fx| write_text(&fx.skills().join("codemap/mine.txt"), "남이 먼저 만든 폴더"),
            keep: true,
        },
        Case {
            name: "archive-slot-taken-before-archive",
            fixture: Fx::new,
            point: "before-archive",
            mutate: |fx| write_text(&fx.archive().join("heretic/keep.txt"), "남이 만든 보관 폴더"),
            keep: true,
        },
        Case {
            name: "source-edited-before-update",
            fixture: Fx::new,
            point: "before-update",
            mutate: |fx| write_text(&fx.repo.join("skills/codemap/scripts/map.mjs"), "계획 뒤에 바뀐 소스"),
            keep: true,
        },
        Case {
            name: "source-removed-before-install",
            fixture: Fx::bare,
            point: "before-install",
            mutate: |fx| std::fs::remove_dir_all(fx.repo.join("skills/codemap")).unwrap(),
            keep: true,
        },
        Case {
            name: "dest-tampered-after-update",
            fixture: Fx::new,
            point: "after-update",
            mutate: |fx| write_text(&fx.skills().join("codemap/injected.txt"), "쓴 직후 끼어든 파일"),
            keep: false,
        },
        Case {
            name: "dest-tampered-after-install",
            fixture: Fx::bare,
            point: "after-install",
            mutate: |fx| write_text(&fx.skills().join("codemap/injected.txt"), "쓴 직후 끼어든 파일"),
            keep: false,
        },
    ];
    for c in cases {
        let fx = (c.fixture)(&format!("toctou-{}", c.name));
        let reference = (c.fixture)(&format!("toctou-ref-{}", c.name));
        if c.keep {
            (c.mutate)(&reference);
        }
        let want = reference.home_tree();
        let want_ro = readonly_set(&reference.home);
        let plan = fx.plan_ok();
        let done = Cell::new(false);
        let fp = |p: &str, _path: &Path| -> io::Result<()> {
            if p == c.point && !done.get() {
                done.set(true);
                (c.mutate)(&fx);
            }
            Ok(())
        };
        let err = run_plan(&plan, Some(&fp)).unwrap_err();
        assert!(done.get(), "{}: 지점 {} 가 불리지 않았다", c.name, c.point);
        assert_eq!(err.code, "apply-failed", "{}: {err}", c.name);
        assert_eq!(fx.home_tree(), want, "{}", c.name);
        assert_eq!(readonly_set(&fx.home), want_ro, "{}", c.name);
        assert_no_tmp_leftovers(&fx.home);
    }
}

#[test]
fn link_folders_are_moved_as_links_not_followed() {
    let fx = Fx::new("lnk");
    let ext = fx.root.join("external target");
    write_text(&ext.join("keep.txt"), "남의 파일");
    write_text(&ext.join("sub/deep.txt"), "깊은 파일");
    mk_dir_link(&fx.skills().join("linked"), &ext);
    // 끊어진 링크는 폴더가 아니므로 건드리지 않는다.
    let gone = fx.root.join("gone");
    std::fs::create_dir_all(&gone).unwrap();
    mk_dir_link(&fx.skills().join("dangling"), &gone);
    std::fs::remove_dir_all(&gone).unwrap();
    let (before, ext_before) = (fx.home_tree(), tree(&ext));
    assert!(before.contains_key(".claude/skills/linked@"));
    let plan = fx.plan_ok();
    assert_eq!(
        plan.actions,
        strs(&[
            "update-skill codemap",
            "archive-skill heretic",
            "archive-skill linked",
            "archive-skill synced",
            "archive-skill youtube-research",
        ]),
        "링크 폴더도 보관 대상, 끊어진 링크는 아님"
    );
    commit(run_plan(&plan, None).unwrap());
    let t = fx.home_tree();
    assert!(t.contains_key(".claude/skills-archive/linked@"), "링크 자체를 옮긴다");
    assert!(!t.contains_key(".claude/skills/linked@"));
    assert!(!t.keys().any(|k| k.starts_with(".claude/skills-archive/linked/")), "링크 안으로 내려가지 않는다");
    assert!(t.contains_key(".claude/skills/dangling@"), "끊어진 링크는 그대로");
    assert_eq!(tree(&ext), ext_before, "링크 대상은 건드리지 않는다");
}

#[test]
fn library_reads_no_env_and_runs_no_external_tools() {
    // 라이브러리를 실제로 한 번 돌린 뒤(뼈대면 여기서 실패한다) 소스에 환경·임시 폴더·외부 명령 사용이 없는지 훑는다.
    let fx = Fx::new("scan");
    commit(run_plan(&fx.plan_ok(), None).unwrap());
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/host/claude_apply/skills.rs");
    let src = std::fs::read_to_string(path).unwrap();
    let code: String = src
        .lines()
        .filter(|l| !l.trim_start().starts_with("//"))
        .map(|l| l.split(" // ").next().unwrap_or(l))
        .collect::<Vec<_>>()
        .join("\n");
    for bad in [
        "std::env", "env::var", "env!(", "temp_dir", "TEMP", "\"TMP", "USERPROFILE", "\"HOME", "DUALTRACK", "CARGO_",
        "Command::new", "std::process", "robocopy", "xcopy", "powershell", "cmd.exe",
    ] {
        assert!(!code.contains(bad), "skills.rs 에 `{bad}` 가 있다(환경 변수·임시 폴더·외부 명령 금지)");
    }
}
