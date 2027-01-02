//! `HubStore` 의 연결과 트랜잭션. 쓰기가 실패하면 언제나 되돌리고, 묶음(`together`) 안의 실패는 묶음 전체를 되돌린다.
use super::base::{Base, Unrecorded};
use super::intel::{self, Bump};
use super::schema;
use super::store::HubStore;
use super::types::*;
use rusqlite::{Connection, TransactionBehavior};
use std::path::{Path, PathBuf};

impl HubStore {
    /// 파일이 없으면 만들고, 표를 준비하거나 지금 판으로 올린다.
    pub fn open(path: impl AsRef<Path>) -> HubResult<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(dir) = path.parent().filter(|dir| !dir.as_os_str().is_empty()) {
            std::fs::create_dir_all(dir)?;
        }
        let mut conn = Connection::open(&path)?;
        schema::initialize(&mut conn)?;
        Ok(Self::new(conn, path))
    }

    /// 이미 준비된 파일에 연결만 더한다.
    pub(super) fn connect(path: &Path) -> HubResult<Self> {
        let conn = Connection::open(path)?;
        schema::configure(&conn)?;
        Ok(Self::new(conn, path.to_path_buf()))
    }

    fn new(conn: Connection, path: PathBuf) -> Self {
        Self { conn, path, base: None, unrecorded: None }
    }

    /// 거절하면서도 기록은 남겨야 할 때는 `T` 를 `HubResult` 로 두고 `Ok(Err(..))` 를 돌려준다.
    pub(super) fn write<T>(&mut self, work: impl FnOnce(&Connection) -> HubResult<T>) -> HubResult<T> {
        let base = self.base.take();
        let mut unrecorded = None;
        let out = self.commit(|tx| {
            let missed = base.as_ref().map(|base| base.check(tx)).transpose()?.flatten();
            let out = work(tx)?;
            // 입력이 틀렸으면 그것부터 알린다. 맞는 입력일 때만 겹친 편집을 탓한다.
            if let Some(Unrecorded(id)) = missed {
                unrecorded = Some(id);
                return Err(HubError::StaleBrief { current: String::new() });
            }
            Ok(out)
        });
        match unrecorded {
            None => out,
            // 지금 남기면 바깥 묶음과 함께 되돌려진다. 되돌린 뒤에 `together` 가 남긴다.
            Some(id) if !self.conn.is_autocommit() => {
                self.unrecorded = Some(id);
                out
            }
            Some(id) => Err(self.record_edits(id)),
        }
    }

    /// 판 없이 한 편집을 새 판으로 남긴다. 그래야 부른 쪽이 다시 읽은 것과 읽지 않은 것을 가릴 수 있다.
    fn record_edits(&mut self, id: SpecId) -> HubError {
        match self.commit(|tx| intel::record_edits(tx, id)) {
            Ok(current) => HubError::StaleBrief { current: current.to_string() },
            Err(error) => error,
        }
    }

    /// `together` 안에서는 그 트랜잭션의 한 부분이 된다.
    fn commit<T>(&mut self, work: impl FnOnce(&Connection) -> HubResult<T>) -> HubResult<T> {
        if self.conn.is_autocommit() {
            let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let out = work(&tx)?;
            tx.commit()?;
            Ok(out)
        } else {
            let part = self.conn.savepoint()?;
            let out = work(&part)?;
            part.commit()?;
            Ok(out)
        }
    }

    /// `work` 가 부르는 쓰기를 모두 남기거나 하나도 남기지 않는다. 오류든 패닉이든 커밋 실패든 모두 되돌린다.
    /// 다른 묶음 안에서 부르면 그 묶음의 한 부분이 되어, 실패해도 여기서 한 것만 되돌린다.
    pub(super) fn together<T>(&mut self, work: impl FnOnce(&mut Self) -> HubResult<T>) -> HubResult<T> {
        let outermost = self.conn.is_autocommit();
        let out = Group::begin(self)?.run(work);
        // 바깥 묶음이 남아 있으면 그쪽이 되돌린 뒤에 남긴다.
        let unrecorded = if outermost { self.unrecorded.take() } else { None };
        match unrecorded {
            Some(id) if out.is_err() => Err(self.record_edits(id)),
            _ => out,
        }
    }

    /// 판을 밝힌 노드 편집은 언제나 판을 올리므로 같은 판을 본 다음 편집이 걸린다.
    pub(super) fn bump(&self) -> Bump {
        if self.base.is_some() { Bump::Always } else { Bump::IfApproved }
    }

    /// `work` 의 첫 쓰기를, 읽은 뒤로 명세가 바뀌지 않았을 때만 한다. `base` 가 없으면 그냥 쓴다.
    pub fn at_version<T>(&mut self, base: Option<Base>, work: impl FnOnce(&mut Self) -> HubResult<T>) -> HubResult<T> {
        self.base = base;
        let out = work(self);
        self.base = None;
        out
    }

    /// 여러 번 나눠 읽어도 한 시점의 내용만 보게 한다.
    pub(super) fn read<T>(&self, work: impl FnOnce(&Connection) -> HubResult<T>) -> HubResult<T> {
        let tx = self.conn.unchecked_transaction()?;
        work(&tx)
    }
}

/// 열려 있는 묶음. 커밋하지 못하고 사라지면 되돌린다.
struct Group<'a> {
    store: &'a mut HubStore,
    end: &'static str,
    undo: &'static str,
    open: bool,
}

impl<'a> Group<'a> {
    fn begin(store: &'a mut HubStore) -> HubResult<Self> {
        let (begin, end, undo) = if store.conn.is_autocommit() {
            ("BEGIN IMMEDIATE", "COMMIT", "ROLLBACK")
        } else {
            ("SAVEPOINT hub_group", "RELEASE hub_group", "ROLLBACK TO hub_group; RELEASE hub_group")
        };
        store.conn.execute_batch(begin)?;
        Ok(Self { store, end, undo, open: true })
    }

    fn run<T>(mut self, work: impl FnOnce(&mut HubStore) -> HubResult<T>) -> HubResult<T> {
        let out = work(self.store)?;
        self.store.conn.execute_batch(self.end)?;
        self.open = false;
        Ok(out)
    }
}

impl Drop for Group<'_> {
    fn drop(&mut self) {
        // 디스크가 찼을 때처럼 SQLite 가 먼저 되돌렸으면 더 할 것이 없다.
        if self.open && !self.store.conn.is_autocommit() {
            let _ = self.store.conn.execute_batch(self.undo);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::store::{NewIssue, IssueFilter};
    use std::panic::{catch_unwind, AssertUnwindSafe};

    fn add(store: &mut HubStore, title: &str) -> HubResult<Issue> {
        store.create_issue(&NewIssue { title: title.into(), ..NewIssue::default() })
    }

    fn titles(store: &HubStore) -> Vec<String> {
        store.list_issues(IssueFilter::default()).unwrap().into_iter().map(|issue| issue.title).collect()
    }

    fn refuse<T>() -> HubResult<T> {
        Err(HubError::invalid("no"))
    }

    fn hub() -> (HubStore, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        (HubStore::open_root(dir.path()).unwrap(), dir)
    }

    #[test]
    fn a_group_that_fails_or_panics_leaves_nothing() {
        let (mut store, _dir) = hub();
        let failed: HubResult<()> = store.together(|store| add(store, "a").and_then(|_| refuse()));
        assert_eq!(failed.unwrap_err().code(), "invalid_input");
        let panicked = catch_unwind(AssertUnwindSafe(|| store.together(|store| -> HubResult<()> { add(store, "b").map(|_| panic!("stop")) })));
        assert!(panicked.is_err());
        assert!(store.conn.is_autocommit(), "열린 트랜잭션이 남지 않는다");
        assert!(titles(&store).is_empty());
        assert_eq!(store.latest_event_seq().unwrap(), 0);
        store.together(|store| add(store, "c")).unwrap();
        assert_eq!(titles(&store), ["c"]);
    }

    #[test]
    fn a_group_inside_a_group_undoes_only_itself() {
        let (mut store, _dir) = hub();
        store
            .together(|store| {
                add(store, "outer")?;
                let inner: HubResult<()> = store.together(|store| add(store, "inner").and_then(|_| refuse()));
                assert!(inner.is_err());
                store.together(|store| add(store, "kept"))
            })
            .unwrap();
        assert_eq!(titles(&store), ["outer", "kept"]);
        let all: HubResult<()> = store.together(|store| store.together(|store| add(store, "gone")).and_then(|_| refuse()));
        assert!(all.is_err());
        assert_eq!(titles(&store), ["outer", "kept"], "안쪽이 끝났어도 바깥이 실패하면 함께 되돌린다");
    }
}
