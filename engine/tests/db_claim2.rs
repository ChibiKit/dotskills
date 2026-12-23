// ds13a2 5회차(상한 예외 1회) GPT 67-D 반려 P1: `claim_new_db` 의 hard_link 실패 대체 경로를 없앤다.
// 구현 과제는 이 파일을 고칠 수 없다. 설계·환경 변수 정의는 `.dualtrack/ds13a2/spec.md` 의 "새 DB 소유권" 규칙과 5회차 보충 절.
//
// 배경: hard_link 가 AlreadyExists 외 오류(Unsupported·PermissionDenied 등)로 실패했을 때 옛 구현은 공개 DB 이름을 직접 create_new 로 열었다 닫았다.
// 그 핸들 close 는 같은 프로세스의 다른 연결(B)이 쥔 POSIX 잠금을 풀어 별도 프로세스(C)의 쓰기를 통과시킨다.
// 새 규칙: 공개 이름의 일반 핸들을 만들었다 닫는 경로는 어디에도 없다. hard_link 가 AlreadyExists 외 오류면 임시 이름을 지우고 `db-write` 로 끝난다.
//
// 시험 전용 실패 주입(명세 정의): 환경 변수 DOTSKILLS_TEST_CLAIM_LINK_ERROR 가 `unsupported` 면 hard_link 호출 대신 ErrorKind::Unsupported,
// `denied` 면 ErrorKind::PermissionDenied 를 낸 것으로 취급한다. 설정이 없으면 동작 불변.
//
// 이 파일의 시험은 환경 변수를 바꾸므로 전부 같은 Mutex 로 직렬화한다.
#![allow(unused_imports, dead_code)]
mod db_common;

use db_common::*;
use dotskills::db::{self};
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

static SERIAL: Mutex<()> = Mutex::new(());
const HOOK_ENV: &str = "DOTSKILLS_TEST_CLAIM_HOOK_DIR";
const LINK_ENV: &str = "DOTSKILLS_TEST_CLAIM_LINK_ERROR";

fn lock() -> std::sync::MutexGuard<'static, ()> {
    SERIAL.lock().unwrap_or_else(|e| e.into_inner())
}

fn claim_leftovers(dir: &Path) -> Vec<String> {
    listing(dir).into_iter().filter(|n| n.contains(".claim-")).collect()
}

/// 자식 프로세스로 `db build` 를 실행한다. inject 가 Some 이면 LINK_ENV 를 준다. 훅 환경 변수는 항상 뺀다.
fn run_build(w: &Work, inject: Option<&str>) -> std::process::Output {
    let (h, r, d) = (s(&w.home), s(&w.repo), s(&w.db));
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_dotskills"));
    cmd.args(["db", "build", "--home", &h, "--repo", &r, "--db", &d]).env_remove(HOOK_ENV).env_remove(LINK_ENV);
    if let Some(v) = inject {
        cmd.env(LINK_ENV, v);
    }
    cmd.output().expect("run dotskills")
}

/// 주입한 hard_link 실패가 `db-write` 계약(종료 1, `error[db-write]: ` 한 줄, stdout 비어 있음)으로 끝나고 아무것도 남기지 않는지 본다.
fn assert_db_write_and_nothing_left(w: &Work, out: &std::process::Output, what: &str) {
    let se = text(&out.stderr);
    assert_ne!(out.status.code(), Some(101), "{what}: 패닉이면 안 된다: {se:?}");
    assert_eq!(out.status.code(), Some(1), "{what}: db-write 는 종료 1 이어야 한다(대체 경로가 DB 를 만들어 성공하면 0): {se:?}");
    assert!(se.starts_with("error[db-write]: ") && se.lines().count() == 1, "{what}: {se:?}");
    assert_eq!(text(&out.stdout), "", "{what}");
    assert!(!w.db.exists(), "{what}: 공개 경로가 만들어지면 안 된다");
    let parent = w.db.parent().unwrap();
    if parent.exists() {
        assert!(claim_leftovers(parent).is_empty(), "{what}: .claim- 임시 이름이 남았다: {:?}", listing(parent));
        assert!(listing(parent).is_empty(), "{what}: 폴더에 아무것도 없어야 한다: {:?}", listing(parent));
    }
}

#[test]
fn link_error_unsupported_exits_with_db_write_and_leaves_nothing() {
    let _g = lock();
    std::env::remove_var(HOOK_ENV);
    std::env::remove_var(LINK_ENV);
    let w = Work::empty("ds13a2-claim2-unsupported");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let out = run_build(&w, Some("unsupported"));
    assert_db_write_and_nothing_left(&w, &out, "unsupported");
}

#[test]
fn link_error_denied_exits_with_db_write_and_leaves_nothing() {
    let _g = lock();
    std::env::remove_var(HOOK_ENV);
    std::env::remove_var(LINK_ENV);
    let w = Work::empty("ds13a2-claim2-denied");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let out = run_build(&w, Some("denied"));
    assert_db_write_and_nothing_left(&w, &out, "denied");
}

/// 같은 프로세스의 연결 B 가 공개 이름을 열어 EXCLUSIVE 를 잡을 틈이 아예 없어야 한다: hard_link 가 실패하면(주입 `unsupported`)
/// 공개 이름은 만들어지지 않고 훅(공개 이름이 처음 생긴 직후 자리)에도 도달하지 않는다. 옛 구현은 대체 create_new 후 훅에 도달해 B 의 잠금을
/// close 로 풀 수 있는 창을 열었다. 도달하면 옛 구성 그대로 B·C 를 돌려 실제 새는 모습을 메시지에 담고 실패한다.
#[cfg(unix)]
#[test]
fn link_error_never_opens_public_name_with_plain_handle() {
    let _g = lock();
    let w = Work::empty("ds13a2-claim2-never-open");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let hook = w.root.join("hook");
    std::fs::create_dir_all(&hook).unwrap();
    std::env::set_var(HOOK_ENV, &hook);
    std::env::set_var(LINK_ENV, "unsupported");

    let (sources, dbp, opts) = (w.sources(), w.db.clone(), w.opts());
    let a = std::thread::spawn(move || db::build(&sources, &dbp, &opts));

    // A 가 끝나거나(정상: 훅에 가지 않고 db-write) 훅에 도달할 때까지 기다린다.
    let claimed = hook.join("claimed");
    let started = Instant::now();
    while !claimed.exists() && !a.is_finished() && started.elapsed() < Duration::from_secs(12) {
        std::thread::sleep(Duration::from_millis(10));
    }
    let reached = claimed.exists();
    let b = if reached {
        let c = Connection::open(&w.db).expect("B open");
        c.busy_timeout(Duration::from_millis(0)).unwrap();
        c.execute_batch("BEGIN EXCLUSIVE").expect("B 가 독점 잠금을 잡는다");
        Some(c)
    } else {
        None
    };
    std::fs::write(hook.join("go"), b"").unwrap(); // 도달했다면 A 를 풀어 준다
    let a_result = a.join().expect("A thread");
    std::env::remove_var(HOOK_ENV);
    std::env::remove_var(LINK_ENV);

    if let Some(b) = b {
        // 옛 구성: B 가 잠금을 쥔 채 A 가 핸들을 닫은 뒤 C 가 쓸 수 있는지 한 번 본다(진단 메시지용)
        let out = run_build(&w, None);
        let code = out.status.code();
        let _ = b.execute_batch("ROLLBACK");
        drop(b);
        panic!("hard_link 가 실패했는데 공개 DB 이름을 일반 핸들로 만들었다 닫았다(훅 도달): A={a_result:?}, B 잠금 뒤 C 종료 코드 {code:?}(1 이 아니면 잠금이 샜다)");
    }
    let e = a_result.expect_err("hard_link 실패는 db-write 오류다");
    assert_eq!(e.code, "db-write", "{e}");
    assert!(!w.db.exists(), "공개 경로가 만들어지면 안 된다");
    assert!(!claimed.exists(), "훅(공개 이름 생성 직후)에 도달하면 안 된다");
    let parent = w.db.parent().unwrap();
    if parent.exists() {
        assert!(claim_leftovers(parent).is_empty(), "{:?}", listing(parent));
    }

    // 대조: 주입을 뺀 같은 입력의 빌드는 성공한다(실패가 입력 탓이 아님)
    let ok = w.try_build().expect("주입 없는 빌드");
    assert_eq!(names(&w.db), ["alpha"], "{ok:?}");
}

/// [대조군] 주입 없음: 이미 있는 DB 는 소유 안 함(임시 이름도 없고 rebuilt_full=false), 끊어진 심볼릭 링크는 링크 대상 폴더에서 소유한다.
#[test]
fn link_already_exists_still_means_not_claimed_and_following_symlink() {
    let _g = lock();
    std::env::remove_var(HOOK_ENV);
    std::env::remove_var(LINK_ENV);
    let w = Work::empty("ds13a2-claim2-exists");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let first = w.build();
    assert!(!first.rebuilt_full, "{first:?}");
    put_skill(&w.repo, "skills/beta", "beta", "desc b");
    let second = w.build();
    assert_eq!((second.inserted, second.unchanged, second.rebuilt_full), (1, 1, false), "{second:?}");
    assert_eq!(listing(w.db.parent().unwrap()), ["skills.db"]);

    #[cfg(unix)]
    {
        let w2 = Work::empty("ds13a2-claim2-link");
        put_skill(&w2.repo, "skills/alpha", "alpha", "desc a");
        let real = w2.root.join("real").join("skills.db");
        std::fs::create_dir_all(real.parent().unwrap()).unwrap();
        std::fs::create_dir_all(w2.db.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&real, &w2.db).unwrap();
        let stats = w2.build();
        assert!(!stats.rebuilt_full, "{stats:?}");
        assert_eq!(names(&real), ["alpha"]);
        assert_eq!(listing(real.parent().unwrap()), ["skills.db"], "링크 대상 폴더에 임시 이름이 남지 않는다");
        assert_eq!(listing(w2.db.parent().unwrap()), ["skills.db"]);
        assert!(std::fs::symlink_metadata(&w2.db).unwrap().file_type().is_symlink(), "링크는 링크로 남는다");
    }
}

/// [대조군] 주입 없음: 새 경로 build 가 성공하고 폴더에 DB 하나뿐이다(임시 이름 없음).
#[test]
fn no_injection_new_db_still_builds_and_leaves_no_temp_names() {
    let _g = lock();
    std::env::remove_var(HOOK_ENV);
    std::env::remove_var(LINK_ENV);
    let w = Work::empty("ds13a2-claim2-clean");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let out = run_build(&w, None);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert_eq!(names(&w.db), ["alpha"]);
    assert_eq!(listing(w.db.parent().unwrap()), ["skills.db"]);
    assert!(claim_leftovers(w.db.parent().unwrap()).is_empty());
}
