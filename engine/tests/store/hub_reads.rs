//! 저장소가 SQLite 에 실제로 묻는 것을 지켜보는 시험: 한 시점의 읽기와 댓글 찾기의 비용.
use dotskills::hub::store::*;
use dotskills::hub::types::*;
use rusqlite::ffi;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::ffi::{c_char, c_int, c_uint, c_void, CStr};
use std::sync::Once;

type Hook = (&'static str, Box<dyn FnOnce()>);

thread_local! {
    static WATCHED: Cell<bool> = const { Cell::new(false) };
    /// 표 전체를 훑은 걸음 수.
    static SCANNED: Cell<i64> = const { Cell::new(0) };
    /// 이 글로 시작하는 질의가 막 시작할 때 한 번 부른다.
    static BEFORE: RefCell<Option<Hook>> = const { RefCell::new(None) };
}

unsafe extern "C" fn trace(event: c_uint, _: *mut c_void, statement: *mut c_void, _: *mut c_void) -> c_int {
    let statement = statement.cast::<ffi::sqlite3_stmt>();
    if event == ffi::SQLITE_TRACE_PROFILE {
        let steps = ffi::sqlite3_stmt_status(statement, ffi::SQLITE_STMTSTATUS_FULLSCAN_STEP, 1);
        SCANNED.set(SCANNED.get() + i64::from(steps));
        return 0;
    }
    let sql = CStr::from_ptr(ffi::sqlite3_sql(statement)).to_string_lossy();
    let hook = BEFORE.with_borrow_mut(|hook| hook.take_if(|(start, _)| sql.starts_with(*start)));
    if let Some((_, run)) = hook {
        run();
    }
    0
}

unsafe extern "C" fn attach(db: *mut ffi::sqlite3, _: *mut *mut c_char, _: *const ffi::sqlite3_api_routines) -> c_int {
    if WATCHED.get() {
        ffi::sqlite3_trace_v2(db, ffi::SQLITE_TRACE_STMT | ffi::SQLITE_TRACE_PROFILE, Some(trace), std::ptr::null_mut());
    }
    ffi::SQLITE_OK
}

/// 이 스레드가 여기서 여는 연결만 지켜본다.
fn watched_hub() -> (tempfile::TempDir, HubStore) {
    static ATTACH: Once = Once::new();
    // SAFETY: 콜백은 프로그램이 끝날 때까지 살아 있는 함수이고, SQLite 가 준 포인터를 불린 동안에만 쓴다.
    ATTACH.call_once(|| assert_eq!(unsafe { ffi::sqlite3_auto_extension(Some(attach)) }, ffi::SQLITE_OK));
    let dir = tempfile::tempdir().unwrap();
    WATCHED.set(true);
    let store = HubStore::open_root(dir.path()).unwrap();
    WATCHED.set(false);
    (dir, store)
}

#[test]
fn a01_a_list_shows_one_moment() {
    let (dir, mut store) = watched_hub();
    let new = NewIssue { title: "T".into(), goal: "G".into(), ..NewIssue::default() };
    let id = store.create_issue(&new).unwrap().id;
    store.claim(id, "dev", &["src/*".into()], ClaimMode::Own).unwrap();
    store.transition_issue(id, IssueStatus::InProgress, "dev").unwrap();
    let list = |store: &HubStore| {
        let found = store.list_issue_summaries(IssueFilter::default()).unwrap();
        (found[0].issue.status, found[0].claims.len())
    };

    // 이슈를 읽은 뒤 소유 경로를 읽기 직전에 다른 연결이 취소를 끝낸다.
    let mut writer = HubStore::open_root(dir.path()).unwrap();
    let cancel = move || drop(writer.transition_issue(id, IssueStatus::Canceled, "dev").unwrap());
    BEFORE.set(Some(("SELECT * FROM claims", Box::new(cancel))));
    let during = list(&store);
    assert!(BEFORE.take().is_none(), "끼어들지 못했다");
    assert_eq!(during, (IssueStatus::InProgress, 1));
    assert_eq!(list(&store), (IssueStatus::Canceled, 0));
}

#[test]
fn e06_comment_lookups_grow_with_the_export_not_its_square() {
    let export = |comments: usize| {
        let all: Vec<Value> = (0..comments).map(|n| json!({ "id": format!("c{n}"), "body": format!("note {n}") })).collect();
        json!([{ "identifier": "T-1", "title": "Work", "comments": all }]).to_string().into_bytes()
    };
    let steps = |comments: usize| {
        let (_dir, mut store) = watched_hub();
        [1, 0].map(|fresh| {
            SCANNED.set(0);
            let report = store.import_linear(&export(comments), None, true).unwrap();
            assert_eq!((&report["issuesImported"], &report["commentsImported"]), (&json!(fresh), &json!(comments * fresh)));
            SCANNED.get()
        })
    };
    let (small, large) = (steps(200), steps(800));
    eprintln!("댓글 200: {small:?} 걸음, 800: {large:?} 걸음 (최초, 재이관)");
    for (small, large) in small.into_iter().zip(large) {
        assert!(large <= small * 5 && large <= 800 * 10, "댓글이 네 배일 때 {small} -> {large} 걸음");
    }
}
