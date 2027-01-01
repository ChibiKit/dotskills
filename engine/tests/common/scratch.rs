//! 시험의 임시 폴더를 시험이 끝나면 지운다. 실패한 시험의 것도 지운다.
//! 남겨서 살펴보려면 `DOTSKILLS_KEEP_TEST_TMP=1` 로 돌린다.
use std::cell::RefCell;
use std::path::{Path, PathBuf};

/// 시험 하나가 스레드 하나이므로, 스레드가 끝날 때 그 시험이 만든 폴더를 지운다.
struct Scratch(Vec<PathBuf>);

thread_local! { static MADE: RefCell<Scratch> = const { RefCell::new(Scratch(Vec::new())) }; }

pub fn remove_later(dir: &Path) {
    MADE.with_borrow_mut(|made| made.0.push(dir.to_owned()));
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if std::env::var_os("DOTSKILLS_KEEP_TEST_TMP").is_some() {
            return;
        }
        for dir in &self.0 {
            if std::fs::remove_dir_all(dir).is_err() {
                unlock(dir);
                let _ = std::fs::remove_dir_all(dir);
            }
        }
    }
}

/// 권한을 거두는 시험이 남긴 폴더도 지울 수 있게 한다. 링크는 따라가지 않는다.
#[cfg_attr(windows, allow(clippy::permissions_set_readonly_false))]
fn unlock(path: &Path) {
    let Ok(meta) = path.symlink_metadata() else { return };
    if meta.is_symlink() {
        return;
    }
    #[cfg(unix)]
    let open = <std::fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o700);
    #[cfg(windows)]
    let open = {
        let mut open = meta.permissions();
        open.set_readonly(false);
        open
    };
    let _ = std::fs::set_permissions(path, open);
    for entry in std::fs::read_dir(path).into_iter().flatten().flatten() {
        unlock(&entry.path());
    }
}

/// 시험이 실패해도 폴더가 남지 않는다.
#[test]
fn a_finished_test_leaves_no_scratch_folder() {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("scratch-{}", std::process::id()));
    let made = dir.clone();
    let ended = std::thread::spawn(move || {
        std::fs::create_dir_all(made.join("sub")).unwrap();
        remove_later(&made);
        std::fs::write(made.join("sub/big"), vec![0; 1_500_000]).unwrap();
        let mut locked = made.join("sub").metadata().unwrap().permissions();
        locked.set_readonly(true);
        std::fs::set_permissions(made.join("sub"), locked).unwrap();
        std::panic::resume_unwind(Box::new("시험 실패"));
    });
    assert!(ended.join().is_err());
    assert!(std::env::var_os("DOTSKILLS_KEEP_TEST_TMP").is_some() || !dir.exists(), "{}", dir.display());
}
