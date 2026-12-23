// ds13a2 4회차 GPT 63-D 반려 P1: 새 DB 이름을 만드는 `claim_new_db` 가 같은 프로세스의 다른 연결 잠금을 풀면 안 된다.
// 구현 과제는 이 파일을 고칠 수 없다. 설계·훅 정의는 `.dualtrack/ds13a2/spec.md` 의 "새 DB 소유권" 규칙.
//
// 배경: POSIX(fcntl) 잠금은 프로세스 단위라서, 같은 프로세스가 같은 파일의 어떤 핸들이든 close 하면 그 프로세스가 그 파일에 쥔 **모든** 잠금이 풀린다.
// 새 DB 를 `create_new` 로 만들고 그 핸들을 drop 하면, 이미 같은 이름을 열어 `BEGIN EXCLUSIVE` 를 쥔 다른 연결(B)의 OS 잠금이 풀려
// 다른 프로세스(C)가 쓰기 잠금을 얻는다. 그래서 공개 DB 이름에 대해 이 프로세스는 일반 파일 핸들을 열어 둔 채 닫지 않는다
// (임시 이름에 create_new → 닫기 → hard_link 로 공개 이름 → 임시 이름 삭제).
//
// 시험 훅(명세 정의): 환경 변수 DOTSKILLS_TEST_CLAIM_HOOK_DIR 이 있으면 `claim_new_db` 는 **공개 DB 이름이 처음 생긴 직후,
// 이 함수가 가진 어떤 핸들도 닫기 전에** `<DIR>/claimed` 를 만들고 `<DIR>/go` 가 생길 때까지(최대 10초) 기다린 뒤 계속한다.
// hard_link 설계에서는 그 시점에 열린 핸들이 없고, 후퇴 경로(hard_link 불가 파일시스템)에서는 열린 핸들이 있다. 훅 자리는 핸들 닫기 **전**이 계약이다.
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

fn lock() -> std::sync::MutexGuard<'static, ()> {
    SERIAL.lock().unwrap_or_else(|e| e.into_inner())
}

fn claim_leftovers(dir: &Path) -> Vec<String> {
    listing(dir).into_iter().filter(|n| n.contains(".claim-")).collect()
}

/// 새 경로에서 빌드하는 도중 같은 프로세스의 다른 연결(B)이 `BEGIN EXCLUSIVE` 를 잡으면, 빌드의 소유권 확보 단계가 끝난 뒤에도 그 잠금이 살아 있다.
/// 현재 구현(create_new 후 drop)에는 훅이 없어 `claimed` 가 나타나지 않으므로 "훅에 도달하지 못함" 으로 실패한다.
#[cfg(unix)]
#[test]
fn claiming_new_db_keeps_other_connection_lock() {
    let _g = lock();
    let w = Work::empty("ds13a2-claim-lock");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let hook = w.root.join("hook");
    std::fs::create_dir_all(&hook).unwrap();
    std::env::set_var(HOOK_ENV, &hook);

    let (sources, dbp, opts) = (w.sources(), w.db.clone(), w.opts());
    let a = std::thread::spawn(move || db::build(&sources, &dbp, &opts));

    // B: 훅에서 멈춘 A 가 공개 이름을 만든 것을 보고 같은 경로를 열어 EXCLUSIVE 를 잡는다
    let claimed = hook.join("claimed");
    let started = Instant::now();
    while !claimed.exists() && started.elapsed() < Duration::from_secs(12) {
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
    std::fs::write(hook.join("go"), b"").unwrap(); // A 를 풀어 준다(도달 못 했어도 A 가 멈춰 있지 않게)
    let a_result = a.join().expect("A thread");
    std::env::remove_var(HOOK_ENV);
    assert!(reached, "claim_new_db 가 공개 DB 이름을 만든 직후(핸들을 닫기 전) 훅(DOTSKILLS_TEST_CLAIM_HOOK_DIR)에 도달하지 못했다: {a_result:?}");
    let b = b.unwrap();

    // A 의 빌드는 B 의 독점 잠금 때문에 db-busy 로 끝나도 된다. 어쨌든 잠금을 깨고 성공해서는 안 된다.
    if let Ok(stats) = &a_result {
        panic!("B 가 독점 잠금을 쥐고 있는데 A 의 빌드가 성공했다: {stats:?}");
    }

    // C: 별도 프로세스가 같은 DB 에 쓰기를 시도하면 **계속 막혀야** 한다(소유권 확보 단계가 B 의 OS 잠금을 풀었다면 여기서 성공해 버린다).
    let (h, r, d) = (s(&w.home), s(&w.repo), s(&w.db));
    for round in 0..3 {
        let out = Command::new(env!("CARGO_BIN_EXE_dotskills"))
            .args(["db", "build", "--home", &h, "--repo", &r, "--db", &d])
            .env_remove(HOOK_ENV)
            .output()
            .expect("run C");
        let se = text(&out.stderr);
        assert_eq!(out.status.code(), Some(1), "round {round}: C 는 막혀야 한다(종료 1): {se:?}");
        assert!(se.starts_with("error[db-busy]: ") && se.lines().count() == 1, "round {round}: {se:?}");
        assert_eq!(text(&out.stdout), "", "round {round}");
    }
    b.execute_batch("ROLLBACK").unwrap();
    drop(b);
    // B 가 놓은 뒤에는 같은 입력으로 성공하고 임시 이름이 남지 않는다
    let ok = w.try_build().expect("B 가 놓은 뒤의 빌드");
    assert_eq!(names(&w.db), ["alpha"], "{ok:?}");
    assert!(claim_leftovers(w.db.parent().unwrap()).is_empty(), "{:?}", listing(w.db.parent().unwrap()));
}

/// [대조군] 훅 없이 새 경로에서 빌드가 정상이고, 빌드 폴더에 `.claim-` 임시 이름이 하나도 남지 않는다(Windows 에서도 돈다).
/// 현재 구현은 임시 이름을 아예 만들지 않으므로 통과한다.
#[test]
fn new_path_build_leaves_no_claim_temp_names() {
    let _g = lock();
    std::env::remove_var(HOOK_ENV);
    let w = Work::empty("ds13a2-claim-clean");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let stats = w.build();
    assert!(!stats.rebuilt_full && stats.inserted == 1, "{stats:?}");
    assert_eq!(listing(w.db.parent().unwrap()), ["skills.db"], "빌드 폴더에는 DB 하나뿐이다");
    assert!(claim_leftovers(w.db.parent().unwrap()).is_empty());
    // 실패한 빌드(부모 자리가 파일)도 임시 이름을 남기지 않는다
    let blocker = w.root.join("blocker");
    write(&blocker, "file");
    let bad = blocker.join("skills.db");
    assert!(db::build(&w.sources(), &bad, &w.opts()).is_err());
    assert_eq!(listing(&w.root).iter().filter(|n| n.contains(".claim-")).count(), 0);
    // 폴더가 아직 없는 새 경로도 깨끗하다
    let deep = w.root.join("a/b/c/skills.db");
    db::build(&w.sources(), &deep, &w.opts()).expect("deep new path");
    assert_eq!(listing(deep.parent().unwrap()), ["skills.db"]);
}

/// [대조군] 이미 있는 DB 에 대한 빌드는 임시 이름을 만들지 않고 소유권도 없다(rebuilt_full 판정 불변: 증분이면 false).
#[test]
fn existing_db_build_makes_no_claim_name_and_keeps_rebuilt_full() {
    let _g = lock();
    std::env::remove_var(HOOK_ENV);
    let w = Work::empty("ds13a2-claim-existing");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let first = w.build();
    assert!(!first.rebuilt_full, "{first:?}");
    put_skill(&w.repo, "skills/beta", "beta", "desc b");
    let second = w.build();
    assert_eq!((second.inserted, second.unchanged, second.rebuilt_full), (1, 1, false), "{second:?}");
    assert_eq!(listing(w.db.parent().unwrap()), ["skills.db"]);
    // 스키마 버전이 0 이면 전체 재생성: 이 경우에만 rebuilt_full=true, 임시 이름은 여전히 없다
    open_rw(&w.db).execute_batch("PRAGMA user_version = 0;").unwrap();
    let third = w.build();
    assert!(third.rebuilt_full, "{third:?}");
    assert_eq!(listing(w.db.parent().unwrap()), ["skills.db"]);
}

/// [대조군] 끊어진 심볼릭 링크 DB 경로: 임시 이름은 **링크 대상 폴더**에 만들어지고 끝난 뒤 남지 않는다. 내용은 링크 대상에 만들어진다.
#[cfg(unix)]
#[test]
fn dangling_symlink_claim_uses_link_target_dir_and_leaves_nothing() {
    let _g = lock();
    std::env::remove_var(HOOK_ENV);
    let w = Work::empty("ds13a2-claim-link");
    put_skill(&w.repo, "skills/alpha", "alpha", "desc a");
    let real = w.root.join("real").join("skills.db");
    std::fs::create_dir_all(real.parent().unwrap()).unwrap();
    std::fs::create_dir_all(w.db.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&real, &w.db).unwrap();
    let stats = w.build();
    assert!(!stats.rebuilt_full, "{stats:?}");
    assert_eq!(names(&real), ["alpha"]);
    assert_eq!(listing(real.parent().unwrap()), ["skills.db"], "링크 대상 폴더에 임시 이름이 남지 않는다");
    assert_eq!(listing(w.db.parent().unwrap()), ["skills.db"], "링크가 있는 폴더에도 임시 이름이 남지 않는다");
    assert!(std::fs::symlink_metadata(&w.db).unwrap().file_type().is_symlink(), "링크는 링크로 남는다");
}
