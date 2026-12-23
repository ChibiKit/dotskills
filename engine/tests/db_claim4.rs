// ds13a2m 반례 보충(GPT 69-D 반려 P1): 임시 후보 이름이 공개 DB 경로와 같을 때의 충돌.
// 구현 과제는 이 파일을 고칠 수 없다. 규칙은 `.dualtrack/ds13a2m/spec.md` 의 규칙 3과 "시험 전용 훅" 정의.
//
// 결함 3: 1회차 구현은 임시 이름을 `.claim-<PID>-<순번>` 으로 짓는다. 공개 DB 이름이 정확히 그 이름이면 임시 파일 생성이 곧 공개 이름 생성이다.
//         그 사이 다른 연결이 같은 경로에 사용자 표를 커밋하면, 자기 자신에 대한 hard_link 가 AlreadyExists 를 돌려주고
//         임시 이름 정리(ClaimTemp::drop)가 공개 DB 를 지워 커밋이 사라진다(종료 0). 일반 이름(skills.db)에서는 같은 순서에서 보존된다.
//         규칙: 후보가 심볼릭 링크를 따라간 최종 공개 경로와 같으면 그 후보를 만들지 않고 다음 순번으로 넘어가며,
//               어떤 경우에도 정리 단계가 공개 경로의 파일을 지우지 않는다.
//
// 시험 전용 훅(명세 정의): 환경 변수 DOTSKILLS_TEST_CLAIM_CREATED_HOOK_DIR 가 있으면 구현은 임시 파일을 create_new 로 만든 직후,
// hard_link 전에 그 폴더에 빈 파일 `created` 를 쓰고 파일 `go` 가 생길 때까지(최대 10초) 기다린다. 순서는 훅 대기로만 고정한다(슬립 경쟁 없음).
//
// 전부 유닉스 전용이다(`sh` 의 `$$` 와 `exec`, 심볼릭 링크를 쓴다). 임시 폴더는 db_common 의 Work 가 쓰는 target/tmp 아래만 쓴다.
#![allow(unused_imports, dead_code)]
mod db_common;

use db_common::*;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const CREATED_ENV: &str = "DOTSKILLS_TEST_CLAIM_CREATED_HOOK_DIR";

fn claim_leftovers(dir: &Path) -> Vec<String> {
    listing(dir).into_iter().filter(|n| n.starts_with(".claim-")).collect()
}

/// 자식 `db build` 를 훅을 주입해 띄운다. `db_expr` 는 `sh` 안에서 풀리는 DB 경로 조각(`$$` 는 exec 뒤 자식 PID 와 같다).
/// `pre` 는 exec 전에 sh 가 실행할 명령(없으면 빈 문자열). 다른 시험 훅은 뺀다.
fn spawn_child(w: &Work, hook: &Path, pre: &str, db_expr: &str) -> Child {
    let (h, r) = (s(&w.home), s(&w.repo));
    let bin = env!("CARGO_BIN_EXE_dotskills");
    let dir = s(w.db.parent().unwrap());
    // $1 = 폴더, $2 = 엔진 바이너리, $3 = home, $4 = repo
    let script = format!(
        "dir=\"$1\"; bin=\"$2\"; home=\"$3\"; repo=\"$4\"; cd \"$dir\" && {pre} exec \"$bin\" db build --home \"$home\" --repo \"$repo\" --db {db_expr}"
    );
    Command::new("sh")
        .args(["-c", &script, "sh", &dir, bin, &h, &r])
        .env_remove("DOTSKILLS_TEST_CLAIM_HOOK_DIR")
        .env_remove("DOTSKILLS_TEST_CLAIM_LINK_ERROR")
        .env(CREATED_ENV, hook)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn sh")
}

/// 훅 폴더에 `created` 가 나타나길 기다린다. 자식이 먼저 끝나거나 12초가 지나면 false.
fn wait_created(hook: &Path, child: &mut Child) -> bool {
    let created = hook.join("created");
    let started = Instant::now();
    while !created.exists() && started.elapsed() < Duration::from_secs(12) {
        if child.try_wait().expect("try_wait").is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    created.exists()
}

fn release(hook: &Path) {
    std::fs::write(hook.join("go"), b"").unwrap();
}

/// 자식을 끝까지 기다려 출력을 받는다.
fn finish(child: Child) -> std::process::Output {
    child.wait_with_output().expect("wait child")
}

/// 폴더 안 `.claim-` 로 시작하는 이름들(공개 DB 이름이 `.claim-` 로 시작하는 시험에서 "그것 하나뿐"을 단정하는 데 쓴다).
fn claim_names(dir: &Path) -> Vec<String> {
    claim_leftovers(dir)
}

/// 자식 PID. `sh` 가 `exec` 하므로 엔진 프로세스의 `std::process::id()` 및 sh 의 `$$` 와 같다.
fn child_pid_from_listing(_dir: &Path, child: &Child) -> u32 {
    child.id()
}

/// A: 공개 DB 이름이 `.claim-<자식 PID>-0` (첫 후보와 같음). 임시 파일 생성 직후 훅에서 멈춘 사이, 시험이 같은 경로에 사용자 표를 커밋한다.
/// 1회차 구현은 hard_link 가 자기 자신에 AlreadyExists 를 내고 정리 단계가 공개 DB 를 지워 `notes` 가 사라진다(종료 0, 폴더에는 아무것도 없음).
#[cfg(unix)]
#[test]
fn candidate_equal_to_public_path_keeps_concurrent_user_commit() {
    let w = Work::empty("ds13a2m-claim4-collide");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let dir = w.db.parent().unwrap().to_path_buf();
    std::fs::create_dir_all(&dir).unwrap();
    let hook = w.root.join("hook");
    std::fs::create_dir_all(&hook).unwrap();

    let mut child = spawn_child(&w, &hook, "", "\"$dir/.claim-$$-0\"");
    let pid = child_pid_from_listing(&dir, &child);
    let public = dir.join(format!(".claim-{pid}-0"));
    let reached = wait_created(&hook, &mut child);
    if !reached {
        let _ = child.kill();
        let out = finish(child);
        panic!("임시 파일을 만든 직후 훅({CREATED_ENV})에 도달하지 못했다: 종료 {:?} {:?}", out.status.code(), text(&out.stderr));
    }
    // 시험이 같은 경로에 사용자 표를 만들고 커밋하고 연결을 닫는다.
    add_notes(&public, &["keep me"]);
    release(&hook);
    let out = finish(child);
    let se = text(&out.stderr);

    assert_ne!(out.status.code(), Some(101), "패닉: {se:?}");
    assert_eq!(out.status.code(), Some(0), "{se:?}");
    assert!(public.exists(), "공개 DB 가 사라졌다: 정리 단계가 공개 경로의 파일을 지웠다. 폴더 {:?}", listing(&dir));
    assert_eq!(note_rows(&public), vec![(1i64, "keep me".to_string())], "시험이 커밋한 사용자 표가 보존돼야 한다");
    assert_eq!(claim_names(&dir), [format!(".claim-{pid}-0")], "잔여 `.claim-` 이름은 공개 DB 하나뿐이어야 한다: {:?}", listing(&dir));
}

/// 대조군 C: 같은 흐름이되 DB 이름이 일반 이름(skills.db)이다. 1회차 구현도 통과한다.
#[cfg(unix)]
#[test]
fn ordinary_name_keeps_concurrent_user_commit() {
    let w = Work::empty("ds13a2m-claim4-ordinary");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let dir = w.db.parent().unwrap().to_path_buf();
    std::fs::create_dir_all(&dir).unwrap();
    let hook = w.root.join("hook");
    std::fs::create_dir_all(&hook).unwrap();

    let mut child = spawn_child(&w, &hook, "", "\"$dir/skills.db\"");
    let reached = wait_created(&hook, &mut child);
    if !reached {
        let _ = child.kill();
        let out = finish(child);
        panic!("훅({CREATED_ENV})에 도달하지 못했다: 종료 {:?} {:?}", out.status.code(), text(&out.stderr));
    }
    assert!(!w.db.exists(), "임시 파일만 있고 공개 이름은 아직 없어야 한다: {:?}", listing(&dir));
    add_notes(&w.db, &["keep me"]);
    release(&hook);
    let out = finish(child);
    let se = text(&out.stderr);

    assert_eq!(out.status.code(), Some(0), "{se:?}");
    assert_eq!(note_rows(&w.db), vec![(1i64, "keep me".to_string())], "일반 이름에서도 사용자 표가 보존돼야 한다");
    assert!(claim_names(&dir).is_empty(), "{:?}", listing(&dir));
    assert_eq!(listing(&dir), ["skills.db"]);
}

/// D: A 와 같은 이름이되 시험이 아무것도 커밋하지 않는다. 자식은 새 DB 를 소유하고 종료 0, 공개 DB 가 열리고 스키마가 있고 잔여는 공개 DB 하나뿐이다.
#[cfg(unix)]
#[test]
fn candidate_equal_to_public_path_without_competitor_builds_new_db() {
    let w = Work::empty("ds13a2m-claim4-solo");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let dir = w.db.parent().unwrap().to_path_buf();
    std::fs::create_dir_all(&dir).unwrap();
    let hook = w.root.join("hook");
    std::fs::create_dir_all(&hook).unwrap();

    let mut child = spawn_child(&w, &hook, "", "\"$dir/.claim-$$-0\"");
    let pid = child_pid_from_listing(&dir, &child);
    let public = dir.join(format!(".claim-{pid}-0"));
    let reached = wait_created(&hook, &mut child);
    if !reached {
        let _ = child.kill();
        let out = finish(child);
        panic!("훅({CREATED_ENV})에 도달하지 못했다: 종료 {:?} {:?}", out.status.code(), text(&out.stderr));
    }
    release(&hook);
    let out = finish(child);
    let se = text(&out.stderr);

    assert_ne!(out.status.code(), Some(101), "패닉: {se:?}");
    assert_eq!(out.status.code(), Some(0), "{se:?}");
    assert!(public.exists(), "공개 DB 가 있어야 한다: {:?}", listing(&dir));
    assert_eq!(names(&public), ["alpha"], "공개 DB 가 열리고 스키마와 행이 있어야 한다");
    assert_eq!(claim_names(&dir), [format!(".claim-{pid}-0")], "잔여 `.claim-` 이름은 공개 DB 하나뿐이어야 한다: {:?}", listing(&dir));
}

/// E: A 와 같되 DB 경로가 끊어진 심볼릭 링크(link.db → .claim-<자식 PID>-0)를 거친다. 최종 경로 기준으로 충돌을 배제해야 한다.
#[cfg(unix)]
#[test]
fn candidate_equal_to_final_path_via_dangling_symlink_keeps_concurrent_user_commit() {
    let w = Work::empty("ds13a2m-claim4-link");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let dir = w.db.parent().unwrap().to_path_buf();
    std::fs::create_dir_all(&dir).unwrap();
    let hook = w.root.join("hook");
    std::fs::create_dir_all(&hook).unwrap();

    // sh 가 exec 전에 `ln -s .claim-$$-0 link.db` 를 만든다. exec 이라 $$ 가 자식 PID 와 같다(링크 대상은 같은 폴더의 상대 이름).
    let mut child = spawn_child(&w, &hook, "ln -s \".claim-$$-0\" link.db &&", "\"$dir/link.db\"");
    let pid = child_pid_from_listing(&dir, &child);
    let public = dir.join(format!(".claim-{pid}-0"));
    let reached = wait_created(&hook, &mut child);
    if !reached {
        let _ = child.kill();
        let out = finish(child);
        panic!("훅({CREATED_ENV})에 도달하지 못했다: 종료 {:?} {:?}", out.status.code(), text(&out.stderr));
    }
    add_notes(&public, &["keep me"]);
    release(&hook);
    let out = finish(child);
    let se = text(&out.stderr);

    assert_ne!(out.status.code(), Some(101), "패닉: {se:?}");
    assert_eq!(out.status.code(), Some(0), "{se:?}");
    assert!(public.exists(), "링크 대상 DB 가 사라졌다: 정리 단계가 최종 공개 경로의 파일을 지웠다. 폴더 {:?}", listing(&dir));
    assert_eq!(note_rows(&public), vec![(1i64, "keep me".to_string())], "시험이 커밋한 사용자 표가 보존돼야 한다");
    assert!(std::fs::symlink_metadata(dir.join("link.db")).unwrap().file_type().is_symlink(), "링크는 링크로 남는다");
    assert_eq!(claim_names(&dir), [format!(".claim-{pid}-0")], "잔여 `.claim-` 이름은 링크 대상 하나뿐이어야 한다: {:?}", listing(&dir));
}
