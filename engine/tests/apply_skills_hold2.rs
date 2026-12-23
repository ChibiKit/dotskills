// ds11a2 계약 시험 보충(2회차 검수 반례): 보관 되돌림은 원래 자리가 비어 있을 때만 옮긴다, 소스의 `X:` 는 영문 한 글자 뒤 콜론만이다,
// 갱신 뒤 지우는 옛 폴더에 읽기 전용 하위 폴더가 있어도 임시 폴더가 남지 않는다, 보관은 폴더 이름 바꾸기라 안의 읽을 수 없는 항목은 막지 않는다.
// 기존 apply_skills_fs.rs · apply_skills_run.rs · apply_skills_hold1.rs · skills_common 은 그대로이고, 이 파일은 공용 도구를 가져다 쓰기만 한다.
// 임시 폴더는 `target/tmp` 아래뿐이고 환경 변수를 읽거나 바꾸지 않는다. 구현 과제는 이 파일을 고칠 수 없다.
mod common;
mod skills_common;

use common::sandbox;
use dotskills::host::claude_apply::skills::*;
use skills_common::*;
use std::io;
use std::path::Path;

fn sp(name: &str, source: &str) -> SkillSpec {
    SkillSpec {
        name: name.to_owned(),
        source: source.to_owned(),
    }
}

fn set(names: &[&str]) -> std::collections::BTreeSet<String> {
    names.iter().map(|s| (*s).to_owned()).collect()
}

fn norm(s: &str) -> String {
    s.replace('\\', "/")
}

/// 읽기 전용 속성·쓰기 금지·읽기 금지 폴더까지 풀고 지운다(시험 정리용; 실패해도 무시).
fn force_remove(p: &Path) {
    fn unlock(p: &Path) {
        let Ok(md) = std::fs::symlink_metadata(p) else { return };
        if md.file_type().is_symlink() {
            return;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o755));
        }
        if md.is_dir() {
            if let Ok(rd) = std::fs::read_dir(p) {
                for e in rd.flatten() {
                    unlock(&e.path());
                }
            }
        } else {
            #[allow(clippy::permissions_set_readonly_false)]
            {
                let mut perm = md.permissions();
                perm.set_readonly(false);
                let _ = std::fs::set_permissions(p, perm);
            }
        }
    }
    unlock(p);
    let _ = std::fs::remove_dir_all(p);
}

/// 보관 1건(heretic)만 계획되는 홈: 다른 보관 대상을 치우고 codemap 을 소스와 같게 맞춘다.
fn archive_only_fx(tag: &str) -> (Fx, SkillPlan, Tree) {
    let fx = Fx::new(tag);
    for f in ["youtube-research", "synced"] {
        force_remove(&fx.skills().join(f));
    }
    let cm = fx.skills().join("codemap");
    force_remove(&cm);
    for (rel, bytes) in fixture_source_files(&fx.repo_tree(), "codemap") {
        write_bytes(&cm.join(rel), &bytes);
    }
    let plan = fx.plan_ok();
    assert_eq!(plan.actions, vec!["archive-skill heretic".to_owned()], "시험 준비: 보관 1건만 있어야 한다");
    let heretic = tree(&fx.skills().join("heretic"));
    (fx, plan, heretic)
}

const FOREIGN: &str = "끼어든 파일";

/// 끼어든 파일이 바이트 그대로 남았고, 보관된 폴더도 바이트 그대로이며, 메시지에 보관 경로가 있는지 본다.
fn assert_foreign_and_archive_kept(fx: &Fx, err: &dotskills::host::claude_apply::ApplyError, heretic: &Tree) {
    assert_eq!(err.code, "apply-failed", "{err}");
    let orig = fx.skills().join("heretic");
    let md = std::fs::symlink_metadata(&orig).expect("원래 자리의 끼어든 파일이 사라졌다");
    assert!(md.is_file(), "원래 자리가 파일로 남아 있어야 한다(보관 폴더가 파일 위로 옮겨지면 안 된다)");
    assert_eq!(std::fs::read(&orig).unwrap(), FOREIGN.as_bytes(), "끼어든 파일이 바이트 그대로 남아야 한다");
    assert_eq!(tree(&fx.archive().join("heretic")), *heretic, "보관된 폴더가 바이트 그대로 남아야 한다");
    let msg = norm(&err.message);
    assert!(msg.contains("skills-archive/heretic"), "메시지에 보관 경로가 있어야 한다: {}", err.message);
}

#[test]
fn archive_rollback_does_not_overwrite_foreign_file_at_original_path() {
    let (fx, plan, heretic) = archive_only_fx("hold2-roll");
    let run = run_plan(&plan, None).unwrap();
    let orig = fx.skills().join("heretic");
    assert!(std::fs::symlink_metadata(&orig).is_err(), "시험 준비: 보관 뒤 원래 자리는 비어 있다");
    write_text(&orig, FOREIGN);
    let err = rollback(run).unwrap_err();
    assert_foreign_and_archive_kept(&fx, &err, &heretic);
}

#[test]
fn archive_run_failure_does_not_overwrite_foreign_file_at_original_path() {
    let (fx, plan, heretic) = archive_only_fx("hold2-run");
    let orig = fx.skills().join("heretic");
    let fp = |p: &str, _path: &Path| -> io::Result<()> {
        if p == "after-archive" {
            write_text(&orig, FOREIGN);
            return Err(io::Error::other("주입된 실패"));
        }
        Ok(())
    };
    let res = run_plan(&plan, Some(&fp));
    let Err(err) = res else { panic!("콜백이 Err 를 냈으니 run_plan 은 실패해야 한다") };
    assert_foreign_and_archive_kept(&fx, &err, &heretic);
}

#[test]
fn archive_rollback_still_restores_when_original_is_empty() {
    // 대조군: 원래 자리가 비어 있으면 보관을 평소처럼 되돌린다.
    let (fx, plan, heretic) = archive_only_fx("hold2-ctrl");
    let before = fx.home_tree();
    let run = run_plan(&plan, None).unwrap();
    assert_eq!(tree(&fx.archive().join("heretic")), heretic);
    rollback(run).unwrap();
    assert_eq!(fx.home_tree(), before, "홈이 실행 전과 바이트 동일");
    assert_no_tmp_leftovers(&fx.home);
}

#[test]
fn source_colon_after_non_letter_is_not_a_drive() {
    let root = sandbox("ds11a2-hold2-drive");
    let (repo, home) = (root.join("repo"), root.join("home"));
    skill_at(&repo.join("skills/codemap"), "codemap", "c", Some("1.0"));
    // 영문 한 글자가 아닌 것 뒤의 콜론은 드라이브가 아니다: 소스 없음.
    for s in ["1:x", "_:x", "가:x"] {
        let r = plan_skills(&repo, &home, &[sp("codemap", s)], &set(&["codemap"]));
        assert_eq!(r.as_ref().err().map(|e| e.code), Some("source-missing"), "{s:?}");
    }
    // 대조군: 영문 한 글자 뒤 콜론은 드라이브로 보여 소스 형식 오류.
    for s in ["a:x", "Z:/x"] {
        let r = plan_skills(&repo, &home, &[sp("codemap", s)], &set(&["codemap"]));
        assert_eq!(r.as_ref().err().map(|e| e.code), Some("source-invalid"), "{s:?}");
    }
    assert!(!home.exists(), "소스 검사는 홈을 만들지 않는다");
}

#[cfg(unix)]
mod unix_only {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    /// root 이면 권한 검사가 듣지 않으므로 건너뛴다.
    fn skip_root() -> bool {
        let o = std::process::Command::new("id").arg("-u").output().expect("id -u");
        String::from_utf8_lossy(&o.stdout).trim() == "0"
    }

    fn tmp_dirs(fx: &Fx) -> Vec<PathBuf> {
        let Ok(rd) = std::fs::read_dir(fx.claude()) else { return vec![] };
        rd.flatten()
            .map(|e| e.path())
            .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with(".dotskills-tmp-"))
            .collect()
    }

    #[test]
    fn commit_removes_backup_with_readonly_subdirs() {
        if skip_root() {
            return;
        }
        let fx = Fx::new("hold2-ro");
        for f in ["heretic", "youtube-research", "synced"] {
            force_remove(&fx.skills().join(f));
        }
        let locked = fx.skills().join("codemap/locked");
        write_text(&locked.join("inner.txt"), "읽기 전용 폴더 안 파일\n");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
        let plan = fx.plan_ok();
        assert_eq!(plan.actions, vec!["update-skill codemap".to_owned()], "시험 준비: 갱신 1건만 있어야 한다");
        let run = run_plan(&plan, None).unwrap();
        commit(run);
        let left = tmp_dirs(&fx);
        let ok = left.is_empty();
        for t in &left {
            force_remove(t);
        }
        assert!(ok, "commit 뒤 임시 폴더가 남았다: {left:?}");
        assert_no_tmp_leftovers(&fx.home);
    }

    #[test]
    fn archive_moves_folder_with_unreadable_entries() {
        if skip_root() {
            return;
        }
        let fx = Fx::new("hold2-unread");
        let secret = fx.skills().join("heretic/data/x.txt");
        std::fs::set_permissions(&secret, std::fs::Permissions::from_mode(0o000)).unwrap();
        let plan = fx.plan_ok();
        assert!(plan.actions.contains(&"archive-skill heretic".to_owned()), "시험 준비: heretic 보관이 계획에 있어야 한다");
        let res = run_plan(&plan, None);
        let archived = fx.archive().join("heretic/data/x.txt");
        let ok = res.is_ok() && std::fs::symlink_metadata(&archived).is_ok() && std::fs::symlink_metadata(fx.skills().join("heretic")).is_err();
        let msg = res.as_ref().err().map(|e| e.to_string());
        if let Ok(run) = res {
            commit(run);
        }
        force_remove(&fx.archive());
        assert!(ok, "보관은 폴더 이름 바꾸기이므로 안의 읽을 수 없는 항목이 있어도 성공해야 한다: {msg:?}");
    }
}
