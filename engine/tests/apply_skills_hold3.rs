// ds11a2 계약 시험 보충(4회차, GPT 65-D 반려): 계획 단계의 스킬 폴더 읽기는 없는 폴더(NotFound)만 빈 목록으로 보고,
// 그 밖의 열거·항목 조회 실패는 빈 계획이나 일부 계획이 아니라 `skills-dir-unreadable` 계획 오류다. 오류일 때 홈은 바이트 그대로다.
// 기존 apply_skills_fs.rs · apply_skills_run.rs · apply_skills_hold1.rs · apply_skills_hold2.rs · skills_common 은 그대로이고, 이 파일은 공용 도구를 가져다 쓰기만 한다.
// 권한 시험은 unix 전용이고 root 이면 건너뛴다(root 는 권한 검사가 듣지 않는다). 임시 폴더는 `target/tmp` 아래뿐이고 환경 변수를 읽거나 바꾸지 않는다.
mod common;
mod skills_common;

#[allow(unused_imports)]
use dotskills::host::claude_apply::skills::*;
#[allow(unused_imports)]
use skills_common::*;

fn norm(s: &str) -> String {
    s.replace('\\', "/")
}

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| (*s).to_owned()).collect()
}

/// 계획이 오류여야 하는 홈에서 오류를 꺼낸다(성공이면 어떤 계획이 나왔는지 드러내며 실패).
fn plan_err(fx: &Fx) -> SkillPlanError {
    match fx.plan() {
        Ok(p) => panic!("계획이 성공했다(오류여야 한다): {:?}", p.actions),
        Err(e) => e,
    }
}

/// 열거 실패 오류의 모양: 코드 `skills-dir-unreadable`, 메시지에 스킬 폴더 경로, `diff` 는 비어 있다.
fn assert_unreadable_err(fx: &Fx, e: &SkillPlanError) {
    assert_eq!(e.code, "skills-dir-unreadable", "{e} {:?}", e.diff);
    let want = norm(&fx.skills().to_string_lossy());
    assert!(norm(&e.message).contains(&want), "메시지에 skills 폴더 경로가 없다: {} / {want}", e.message);
    assert!(e.diff.is_empty(), "diff 는 local-modification 에만 채운다: {:?}", e.diff);
}

/// 모든 플랫폼: skills 폴더가 아예 없으면(NotFound) 기존대로 빈 목록이다. 새 폴더 설치 계획이 나오고 홈에는 아무것도 쓰지 않는다.
#[test]
fn skills_dir_missing_is_still_empty_plan() {
    let both = strs(&["install-skill codemap", "install-skill dual-track"]);
    let fx = Fx::bare("hold3-missing");
    assert!(fx.home_tree().is_empty());
    assert_eq!(fx.plan_ok().actions, both, ".claude 도 없다");
    assert!(fx.home_tree().is_empty(), "계획이 아무것도 만들지 않는다");
    write_text(&fx.claude().join("settings.json"), "{}");
    let before = fx.home_tree();
    assert!(!fx.skills().exists());
    assert_eq!(fx.plan_ok().actions, both, ".claude 만 있다");
    assert_eq!(fx.home_tree(), before);
}

/// 모든 플랫폼: skills 가 폴더가 아니라 파일이면 NotFound 가 아닌 열거 실패(NotADirectory 등)다. 빈 목록으로 삼키지 않는다.
/// (기존 계약 시험에는 skills 자체가 파일인 경우의 기대가 없다. 파일인 것은 skills 안의 `dual-track` · `README.md` · skills-archive 뿐이다.)
#[test]
fn skills_path_is_a_file_is_plan_error() {
    let fx = Fx::bare("hold3-file");
    write_text(&fx.skills(), "폴더가 아니라 파일");
    let before = fx.home_tree();
    let e = plan_err(&fx);
    assert_unreadable_err(&fx, &e);
    assert_eq!(fx.home_tree(), before, "홈 바이트 보존");
    assert_no_tmp_leftovers(&fx.home);
}

#[cfg(unix)]
mod unix_cases {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};

    /// unix 에서 root 이면 권한 검사가 듣지 않으므로 건너뛴다.
    fn skip_unix_root() -> bool {
        let o = std::process::Command::new("id").arg("-u").output().expect("id -u");
        String::from_utf8_lossy(&o.stdout).trim() == "0"
    }

    /// 만들어진 동안 폴더 권한을 바꿔 두고, 시험이 도중에 실패해도 drop 에서 0o755 로 되돌린다(임시 폴더 정리가 막히지 않게).
    struct Locked(PathBuf);

    impl Locked {
        fn new(dir: &Path, mode: u32) -> Locked {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode)).expect("chmod");
            Locked(dir.to_owned())
        }
    }

    impl Drop for Locked {
        fn drop(&mut self) {
            let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
        }
    }

    /// 보관 대상 `stale` 폴더(SKILL.md 포함)를 skills 안에 더한다. 이 폴더가 있는데 계획이 비면 안 된다는 것이 반례다.
    fn with_stale(tag: &str) -> Fx {
        let fx = Fx::new(tag);
        skill_at(&fx.skills().join("stale"), "stale", "목록 밖", None);
        assert!(fx.plan_ok().actions.contains(&"archive-skill stale".to_owned()), "시험 준비: stale 은 보관 대상이어야 한다");
        fx
    }

    /// skills 폴더를 열 수 없으면(`chmod 000`) 계획은 빈 계획이 아니라 오류이고, 홈은 그대로다.
    #[test]
    fn skills_root_unreadable_is_plan_error_and_keeps_home() {
        if skip_unix_root() {
            return;
        }
        let fx = with_stale("hold3-root");
        let (before, ro) = (fx.home_tree(), readonly_set(&fx.home));
        let lock = Locked::new(&fx.skills(), 0o000);
        assert!(std::fs::read_dir(fx.skills()).is_err(), "주입이 듣지 않는다: skills 를 열 수 있다");
        let e = plan_err(&fx);
        assert_unreadable_err(&fx, &e);
        // 계획이 오류이므로 이 홈에는 실행할 계획이 없다(run_plan 으로 넘어갈 수 없다).
        drop(lock);
        assert_eq!(fx.home_tree(), before, "홈 바이트 보존");
        assert_eq!(readonly_set(&fx.home), ro);
        assert_no_tmp_leftovers(&fx.home);
        assert!(!fx.archive().exists(), "계획이 보관 폴더를 만들었다");
    }

    /// skills 가 읽기만 되고 탐색이 안 되면(`0o444`) 목록은 열리지만 항목 조회(`metadata`)가 EACCES 로 실패한다.
    /// 일부 계획(조회된 항목만)도 빈 계획도 아니고 오류여야 한다.
    #[test]
    fn skills_entry_stat_failure_is_plan_error_and_keeps_home() {
        if skip_unix_root() {
            return;
        }
        let fx = with_stale("hold3-stat");
        let (before, ro) = (fx.home_tree(), readonly_set(&fx.home));
        let lock = Locked::new(&fx.skills(), 0o444);
        assert!(std::fs::read_dir(fx.skills()).is_ok(), "시험 준비: 목록은 열려야 한다");
        let k = std::fs::metadata(fx.skills().join("stale")).expect_err("주입이 듣지 않는다: 항목 조회가 성공했다").kind();
        assert_eq!(k, std::io::ErrorKind::PermissionDenied, "항목 조회 실패의 종류");
        let e = plan_err(&fx);
        assert_unreadable_err(&fx, &e);
        drop(lock);
        assert_eq!(fx.home_tree(), before, "홈 바이트 보존");
        assert_eq!(readonly_set(&fx.home), ro);
        assert_no_tmp_leftovers(&fx.home);
        assert!(!fx.archive().exists(), "계획이 보관 폴더를 만들었다");
    }

    /// 대조군: 끊어진 링크는 NotFound 이므로 기존대로 보관 대상에서 빠지고 계획은 성공한다.
    #[test]
    fn broken_symlink_entry_is_still_skipped() {
        let fx = Fx::new("hold3-dangling");
        let gone = fx.root.join("gone");
        std::fs::create_dir_all(&gone).unwrap();
        mk_dir_link(&fx.skills().join("dangling"), &gone);
        std::fs::remove_dir_all(&gone).unwrap();
        let before = fx.home_tree();
        assert!(before.contains_key(".claude/skills/dangling@"));
        let plan = fx.plan_ok();
        assert_eq!(
            plan.actions,
            strs(&["update-skill codemap", "archive-skill heretic", "archive-skill synced", "archive-skill youtube-research"]),
            "끊어진 링크는 보관 대상이 아니다"
        );
        assert_eq!(fx.home_tree(), before, "계획은 읽기만 한다");
    }
}
