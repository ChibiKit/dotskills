//! 서버가 다시 쓰는 연결. 표는 파일을 처음 열 때만 준비하고, 요청은 쉬는 연결을 빌려 쓴다.
use super::schema;
use super::store::HubStore;
use super::types::HubResult;
use std::{
    ops::{Deref, DerefMut},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

/// 쉬게 두는 연결 수. 더 많은 요청이 겹치면 새로 열고 쓴 뒤에 닫는다.
const IDLE: usize = 4;

pub(super) struct Pool {
    path: PathBuf,
    idle: Mutex<Idle>,
}

struct Idle {
    file: FileId,
    stores: Vec<HubStore>,
}

/// 같은 파일인지 가리는 값. 파일이 없으면 `None`.
type FileId = Option<(u64, u64)>;

/// 유닉스는 열린 파일도 지우거나 바꿔치울 수 있다. 사라진 파일에 계속 쓰지 않도록 빌릴 때마다 견준다.
#[cfg(unix)]
fn file_id(path: &Path) -> FileId {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path).ok().map(|meta| (meta.dev(), meta.ino()))
}

/// 윈도우는 SQLite 가 연 파일을 지우거나 바꾸지 못하게 막으므로 있는지만 본다.
#[cfg(not(unix))]
fn file_id(path: &Path) -> FileId {
    path.is_file().then_some((0, 0))
}

impl Pool {
    pub(super) fn open(path: PathBuf) -> HubResult<Self> {
        let first = HubStore::open(&path)?;
        let idle = Idle { file: file_id(&path), stores: vec![first] };
        Ok(Self { path, idle: Mutex::new(idle) })
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    fn idle(&self) -> MutexGuard<'_, Idle> {
        self.idle.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 돌려받을 때까지 이 연결은 한 스레드만 쓴다.
    pub(super) fn lease(&self) -> HubResult<Lease<'_>> {
        let file = file_id(&self.path);
        let rested = {
            let mut idle = self.idle();
            if idle.file != file {
                idle.stores.clear();
                idle.file = file;
            }
            idle.stores.pop()
        };
        let ready = match (rested, file) {
            (Some(store), _) => Some(store),
            (None, Some(_)) => Some(HubStore::connect(&self.path)?),
            (None, None) => None,
        };
        // 다른 엔진이 파일을 바꾸거나 올렸으면 처음 열 때처럼 준비하거나 거절한다.
        let store = match ready {
            Some(store) if schema::is_current(&store.conn)? => store,
            _ => HubStore::open(&self.path)?,
        };
        Ok(Lease { pool: self, file, store: Some(store) })
    }
}

/// 빌린 연결. 사라질 때 돌려준다.
pub struct Lease<'a> {
    pool: &'a Pool,
    /// 빌릴 때의 파일. 그사이 바뀌었으면 돌려주지 않는다.
    file: FileId,
    /// `drop` 에서만 비운다.
    store: Option<HubStore>,
}

impl Deref for Lease<'_> {
    type Target = HubStore;
    fn deref(&self) -> &HubStore {
        self.store.as_ref().expect("a lease holds its store until it is dropped")
    }
}

impl DerefMut for Lease<'_> {
    fn deref_mut(&mut self) -> &mut HubStore {
        self.store.as_mut().expect("a lease holds its store until it is dropped")
    }
}

impl Drop for Lease<'_> {
    fn drop(&mut self) {
        // 패닉으로 버려졌거나 트랜잭션이 열린 연결은 다음 요청에 물려주지 않는다.
        let Some(store) = self.store.take().filter(|store| !std::thread::panicking() && store.conn.is_autocommit()) else { return };
        let mut idle = self.pool.idle();
        if idle.file == self.file && idle.stores.len() < IDLE {
            idle.stores.push(store);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_connection_is_reused_unless_it_was_left_dirty() {
        let dir = tempfile::tempdir().unwrap();
        let pool = Pool::open(dir.path().join("hub.sqlite")).unwrap();
        let mark = |lease: &Lease<'_>| lease.conn.execute_batch("CREATE TEMP TABLE mark(x)").unwrap();
        let marked = |lease: &Lease<'_>| lease.conn.prepare("SELECT * FROM temp.mark").is_ok();
        mark(&pool.lease().unwrap());
        let first = pool.lease().unwrap();
        assert!(marked(&first), "같은 연결을 다시 쓴다");
        assert!(!marked(&pool.lease().unwrap()), "빌려 간 동안에는 다른 연결을 준다");
        drop(first);

        let pool = Pool::open(dir.path().join("other.sqlite")).unwrap();
        let dirty = pool.lease().unwrap();
        mark(&dirty);
        dirty.conn.execute_batch("BEGIN").unwrap();
        drop(dirty);
        assert!(!marked(&pool.lease().unwrap()), "열린 트랜잭션은 물려주지 않는다");
        let crowd: Vec<_> = (0..IDLE + 3).map(|_| pool.lease().unwrap()).collect();
        drop(crowd);
        assert_eq!(pool.idle().stores.len(), IDLE);
    }
}
