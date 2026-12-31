// ds11c1 계약 시험 5/5 (4회차 보강): GPT 94-D 반려(P1 1 · P2 3)를 시험으로 굳힌다.
// 부류: 복원 중 링크 스테이지(`<백업>/linkstage`)의 링크·예상 밖 항목 · 복원 중 비공개 파일의 권한 노출(생성 순간부터) ·
// 백업 폴더의 `manifest.json.tmp` 라는 이름의 항목(옛 판의 잔해·방해물)에 막히지 않고 그 항목을 건드리지도 않음(ds11c1r 정정: 임시 매니페스트는 cap-tempfile 무작위 이름) ·
// 변조된 복원 진행 기록(`progress`·`completed`·`active`).
// 모든 시험은 "원본(홈과 홈 밖) 불변 + 백업 보존" 을 확인한다. 거절한 복원은 백업을 소모하지 않는다.
// 링크가 필요한 시험은 이름이 `needs_link_` 로 시작한다(Windows 는 정션, 유닉스는 심볼릭 링크). 만들 수 없으면 `SKIP(...)` 를 출력하고 통과한다.
// 시험마다 빌드 출력 폴더(target) 아래 고유 이름의 가짜 홈을 쓴다. 실제 HOME·저장소를 건드리지 않는다.
// 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]
#![allow(dead_code)]
#![allow(unused_imports)]

use crate::apply_common;
use crate::apply_common::{code, err, tree, write_text, Tree};
use crate::common::sandbox;
use dotskills::backup::{backups_dir, restore, snapshot};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

/// 폴더 링크를 만든다: Windows 는 정션, 유닉스는 심볼릭 링크. 만들 수 없으면 false. `link` 는 아직 없어야 한다.
fn dir_link(link: &Path, target: &Path) -> bool {
    #[cfg(windows)]
    {
        apply_common::mk_junction(link, target);
        true
    }
    #[cfg(unix)]
    {
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(target, link).is_ok()
    }
}

/// 폴더 링크 자체만 지운다(대상 안은 건드리지 않는다).
fn remove_dir_link(link: &Path) {
    std::fs::remove_dir(link).or_else(|_| std::fs::remove_file(link)).unwrap();
}

/// 폴더 트리의 권한 비트(유닉스; 링크는 따라가지 않는다). Windows 는 빈 맵이다.
#[cfg(unix)]
fn modes(root: &Path) -> BTreeMap<String, u32> {
    use std::os::unix::fs::PermissionsExt;
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<String, u32>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let Ok(md) = std::fs::symlink_metadata(e.path()) else { continue };
            let rel = e.path().strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
            out.insert(rel, md.permissions().mode() & 0o7777);
            if md.is_dir() {
                walk(base, &e.path(), out);
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}

#[cfg(not(unix))]
fn modes(_root: &Path) -> BTreeMap<String, u32> {
    BTreeMap::new()
}

/// 파일 하나를 지울 수 없게 막는다. 풀려면 반환값을 버린다. 막을 수 없는 환경(유닉스 root)이면 None.
#[cfg(windows)]
struct Block(std::fs::File);

#[cfg(windows)]
fn block_removal(path: &Path) -> Option<Block> {
    use std::os::windows::fs::OpenOptionsExt;
    // 읽기만 공유한다: 다른 쪽이 읽을 수는 있지만 지우거나 쓸 수 없다(공유 위반).
    let file = std::fs::OpenOptions::new().read(true).share_mode(1).open(path).unwrap();
    Some(Block(file))
}

#[cfg(unix)]
struct Block {
    dir: PathBuf,
    mode: u32,
}

#[cfg(unix)]
impl Drop for Block {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&self.dir, std::fs::Permissions::from_mode(self.mode));
    }
}

#[cfg(unix)]
fn block_removal(path: &Path) -> Option<Block> {
    use std::os::unix::fs::PermissionsExt;
    let dir = path.parent().unwrap().to_path_buf();
    let mode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o7777;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
    let block = Block { dir: dir.clone(), mode };
    let probe = dir.join(".probe");
    if std::fs::File::create(&probe).is_ok() {
        let _ = std::fs::remove_file(&probe);
        return None; // root 는 권한을 무시한다: block 이 버려지며 권한이 돌아온다
    }
    Some(block)
}

const SKIP_LINK: &str = "SKIP(no-dir-symlink-privilege): 이 환경은 폴더 링크를 만들 수 없다";
const SKIP_ROOT: &str = "SKIP(root-ignores-permissions): 이 환경은 권한으로 쓰기를 막을 수 없다(유닉스 root); Windows 에서 실행된다";

/// 한 번 백업한 가짜 홈. `d/b.txt` 는 바뀐다.
/// `links == false`: `n/new.txt`(와 없던 `n`)를 apply 가 새로 만든다. 경로 = `d/b.txt` · `n/new.txt`.
/// `links == true`: 폴더 링크 `area/j` 를 apply 가 새 폴더 `archive` 안으로 옮긴다. 경로 = `d/b.txt` · `area/j` · `archive`.
/// 어느 경우든 첫 경로가 `d/b.txt` 이므로 그 파일을 막으면 복원은 링크를 옮겨 둔 뒤 첫 경로에서 멈춘다.
struct Lx {
    root: PathBuf,
    home: PathBuf,
    id: String,
    /// apply 앞 홈 트리(`.dotskills` 제외).
    pre: Tree,
    /// 복원이 돌려주는 경로 목록(바이트 순).
    expected: Vec<String>,
}

impl Lx {
    /// 폴더 링크를 만들 수 없으면 None.
    fn new(tag: &str, links: bool) -> Option<Lx> {
        let root = sandbox(tag);
        let home = root.join("home");
        write_text(&home.join("d/b.txt"), "옛 b\n");
        let target = root.join("tgt");
        write_text(&target.join("keep.txt"), "링크 대상 안\n");
        if links && !dir_link(&home.join("area/j"), &target) {
            return None;
        }
        let pre = tree(&home, true);
        let (paths, expected) = if links {
            (
                vec![home.join("d/b.txt"), home.join("area/j"), home.join("archive")],
                strs(&["archive", "area/j", "d/b.txt"]),
            )
        } else {
            (vec![home.join("d/b.txt"), home.join("n/new.txt")], strs(&["d/b.txt", "n/new.txt"]))
        };
        let snap = snapshot(&home, &paths).unwrap();
        let id = snap.id().to_owned();
        write_text(&home.join("d/b.txt"), "새 b\n");
        if links {
            std::fs::create_dir_all(home.join("archive")).unwrap();
            std::fs::rename(home.join("area/j"), home.join("archive/j")).unwrap();
        } else {
            write_text(&home.join("n/new.txt"), "새 n\n");
        }
        assert_eq!(snap.finish().unwrap(), Some(id.clone()));
        Some(Lx { root, home, id, pre, expected })
    }

    fn backup_dir(&self) -> PathBuf {
        backups_dir(&self.home).join(&self.id)
    }

    fn stage(&self) -> PathBuf {
        self.backup_dir().join("linkstage")
    }

    /// 홈 밖에 두는 미끼 폴더: 복원이 잘못 따라가면 지우거나 덮어쓸 파일 둘.
    fn outside(&self) -> PathBuf {
        let outside = self.root.join("outside");
        write_text(&outside.join("0"), "바깥 파일 0\n");
        write_text(&outside.join("1"), "바깥 파일 1\n");
        outside
    }

    /// 복원이 끝났을 때 기대하는 것: 반환 목록·홈이 apply 앞과 같음·링크 대상 안 불변.
    fn assert_restored(&self, done: Vec<String>, what: &str) {
        assert_eq!(done, self.expected, "{what}");
        assert_eq!(tree(&self.home, true), self.pre, "{what}: 복원한 트리가 apply 앞과 같아야 한다");
        assert_eq!(std::fs::read(self.root.join("tgt/keep.txt")).unwrap(), "링크 대상 안\n".as_bytes(), "{what}: 링크 대상 안은 그대로");
    }
}

// ---------------------------------------------------------------- P1: 링크 스테이지가 링크이거나 예상 밖 항목이 들어 있다

#[test]
fn needs_link_restore_refuses_a_link_stage_that_leads_out_of_the_backup() {
    // 복원이 링크를 옮겨 두는 폴더 `<백업>/linkstage` 가 홈 밖 폴더로 가는 링크(유닉스 심볼릭 링크·Windows 정션)이고
    // 그 안(`0`)에 기존 파일이 있다. 링크를 따라 읽고 옮기고 덮어쓰면 바깥 파일이 사라진다. 쓰기 전에 거절해야 한다.
    for (variant, links) in [("plain", false), ("with-link", true)] {
        let Some(lx) = Lx::new(&format!("c1safe4-stagelink-{variant}"), links) else {
            eprintln!("{SKIP_LINK} ({variant})");
            return;
        };
        let outside = lx.outside();
        if !dir_link(&lx.stage(), &outside) {
            eprintln!("{SKIP_LINK} ({variant})");
            return;
        }
        let frozen = tree(&lx.root, false);
        let frozen_modes = modes(&lx.root);
        let e = restore(&lx.home, &lx.id).unwrap_err();
        assert_eq!(e.code, "restore-failed", "{variant}: {e}");
        assert_eq!(tree(&lx.root, false), frozen, "{variant}: 홈·홈 밖·백업 바이트가 바뀌면 안 된다");
        assert_eq!(modes(&lx.root), frozen_modes, "{variant}: 권한 비트도 그대로");
        assert_eq!(std::fs::read(outside.join("0")).unwrap(), "바깥 파일 0\n".as_bytes(), "{variant}: 홈 밖 파일은 그대로");
        assert_eq!(std::fs::read(outside.join("1")).unwrap(), "바깥 파일 1\n".as_bytes(), "{variant}: 홈 밖 파일은 그대로");
        // 거절은 백업을 소모하지 않는다: 링크를 치우면 같은 id 로 복원된다.
        remove_dir_link(&lx.stage());
        let done = restore(&lx.home, &lx.id).unwrap();
        lx.assert_restored(done, variant);
        assert_eq!(std::fs::read(outside.join("0")).unwrap(), "바깥 파일 0\n".as_bytes(), "{variant}: 복원 뒤에도 홈 밖은 그대로");
        assert_eq!(restore(&lx.home, &lx.id).unwrap_err().code, "restore-already-done", "{variant}");
    }
}

#[test]
fn needs_link_restore_refuses_unexpected_entries_in_the_link_stage() {
    // `linkstage` 는 복원이 직접 옮겨 둔 링크만 담는다. 처음 시도에서 이미 있는 항목은 모두 예상 밖이다:
    // 보통 파일 · 하위 폴더 · 링크 · `linkstage` 자체가 보통 파일인 경우. 모두 쓰기 전에 거절하고 아무것도 바꾸지 않는다.
    for variant in ["stage-is-a-file", "file", "folder", "link"] {
        let Some(lx) = Lx::new(&format!("c1safe4-stageentry-{variant}"), true) else {
            eprintln!("{SKIP_LINK} ({variant})");
            return;
        };
        let outside = lx.outside();
        let stage = lx.stage();
        match variant {
            "stage-is-a-file" => std::fs::write(&stage, "아무 파일\n").unwrap(),
            "file" => write_text(&stage.join("0"), "예상 밖 파일\n"),
            "folder" => write_text(&stage.join("0/x.txt"), "예상 밖 폴더\n"),
            _ => {
                std::fs::create_dir_all(&stage).unwrap();
                if !dir_link(&stage.join("0"), &outside) {
                    eprintln!("{SKIP_LINK} ({variant})");
                    continue;
                }
            }
        }
        let frozen = tree(&lx.root, false);
        let frozen_modes = modes(&lx.root);
        let e = restore(&lx.home, &lx.id).unwrap_err();
        assert_eq!(e.code, "restore-failed", "{variant}: {e}");
        assert_eq!(tree(&lx.root, false), frozen, "{variant}: 홈·홈 밖·백업 바이트가 바뀌면 안 된다");
        assert_eq!(modes(&lx.root), frozen_modes, "{variant}: 권한 비트도 그대로");
        assert_eq!(std::fs::read(outside.join("0")).unwrap(), "바깥 파일 0\n".as_bytes(), "{variant}");
        // 거절은 백업을 소모하지 않는다.
        match variant {
            "stage-is-a-file" => std::fs::remove_file(&stage).unwrap(),
            "link" => {
                remove_dir_link(&stage.join("0"));
                std::fs::remove_dir(&stage).unwrap();
            }
            _ => std::fs::remove_dir_all(&stage).unwrap(),
        }
        let done = restore(&lx.home, &lx.id).unwrap();
        lx.assert_restored(done, variant);
    }
}

#[test]
fn needs_link_a_retry_uses_its_own_staged_link_but_refuses_a_swapped_one() {
    // 복원이 첫 경로(`d/b.txt`)에서 막혀 멈추면, 앞서 옮겨 둔 링크가 `linkstage` 에 남는다(옮겨 둔 것은 백업 안의 일).
    // 재시도는 그 링크를 쓰지만 사용자가 그 자리를 다른 링크로 바꿔 놓았으면 쓰기 전에 거절한다.
    let Some(lx) = Lx::new("c1safe4-stage-retry", true) else {
        eprintln!("{SKIP_LINK}");
        return;
    };
    let Some(guard) = block_removal(&lx.home.join("d/b.txt")) else {
        eprintln!("{SKIP_ROOT}");
        return;
    };
    let e = restore(&lx.home, &lx.id).unwrap_err();
    assert_eq!(e.code, "restore-failed", "{e}");
    drop(guard);
    let entries: Vec<PathBuf> = std::fs::read_dir(lx.stage()).map(|rd| rd.flatten().map(|e| e.path()).collect()).unwrap_or_default();
    if entries.len() == 1 {
        let entry = entries[0].clone();
        let held = lx.root.join("held-link");
        std::fs::rename(&entry, &held).unwrap();
        let outside = lx.outside();
        assert!(dir_link(&entry, &outside), "링크를 만들 수 있었는데 지금은 안 된다");
        let frozen = tree(&lx.root, false);
        let e = restore(&lx.home, &lx.id).unwrap_err();
        assert_eq!(e.code, "restore-failed", "바꿔치기한 스테이지 링크: {e}");
        assert_eq!(tree(&lx.root, false), frozen, "홈·홈 밖·백업이 바뀌면 안 된다");
        assert_eq!(std::fs::read(outside.join("0")).unwrap(), "바깥 파일 0\n".as_bytes());
        remove_dir_link(&entry);
        std::fs::rename(&held, &entry).unwrap();
    }
    let done = restore(&lx.home, &lx.id).unwrap();
    lx.assert_restored(done, "재시도");
    assert_eq!(restore(&lx.home, &lx.id).unwrap_err().code, "restore-already-done");
}

// ---------------------------------------------------------------- P2: 복원 중 비공개 파일의 권한 노출 (유닉스)

/// 비공개(0700 폴더·0600 파일) `vault` 를 한 번 백업하고 apply 로 통째로 바꾼다(바뀐 뒤에도 비공개).
/// 복원은 `vault` 를 지우고 옛 내용을 다시 만든다. `big` 바이트짜리 파일이 있어 쓰는 동안 시간이 걸린다.
#[cfg(unix)]
struct PrivateFx {
    root: PathBuf,
    home: PathBuf,
    id: String,
}

#[cfg(unix)]
fn private_fx(tag: &str, big: usize) -> PrivateFx {
    use std::os::unix::fs::PermissionsExt;
    let root = sandbox(tag);
    let home = root.join("home");
    let vault = home.join("vault");
    let chmod = |p: &Path, mode: u32| std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).unwrap();
    std::fs::create_dir_all(vault.join("sub")).unwrap();
    let bytes: Vec<u8> = (0..big).map(|i| (i % 251) as u8).collect();
    for (name, data) in [("big.bin", bytes.as_slice()), ("note.txt", "옛 메모\n".as_bytes()), ("sub/deep.txt", b"deep".as_slice())] {
        std::fs::write(vault.join(name), data).unwrap();
        chmod(&vault.join(name), 0o600);
    }
    chmod(&vault.join("sub"), 0o700);
    chmod(&vault, 0o700);
    let snap = snapshot(&home, std::slice::from_ref(&vault)).unwrap();
    let id = snap.id().to_owned();
    std::fs::remove_dir_all(&vault).unwrap();
    std::fs::create_dir_all(&vault).unwrap();
    std::fs::write(vault.join("new.txt"), "새\n").unwrap();
    chmod(&vault.join("new.txt"), 0o600);
    chmod(&vault, 0o700);
    assert_eq!(snap.finish().unwrap(), Some(id.clone()));
    PrivateFx { root, home, id }
}

/// `path` 와 그 아래를 훑어 그룹·다른 사용자 권한 비트(0o077)가 있는 항목을 `bad` 에 모으고 본 항목 수를 돌려준다.
#[cfg(unix)]
fn observe(path: &Path, bad: &mut Vec<String>) -> u64 {
    use std::os::unix::fs::PermissionsExt;
    let Ok(md) = std::fs::symlink_metadata(path) else { return 0 };
    let mode = md.permissions().mode() & 0o7777;
    if mode & 0o077 != 0 && bad.len() < 20 {
        bad.push(format!("{} {:o}", path.display(), mode));
    }
    let mut seen = 1;
    if md.is_dir() {
        if let Ok(rd) = std::fs::read_dir(path) {
            for e in rd.flatten() {
                seen += observe(&e.path(), bad);
            }
        }
    }
    seen
}

#[test]
fn restored_private_files_are_never_wider_than_the_original_while_they_are_written() {
    // 원본이 0600(폴더 0700)인 비공개 항목은 복원 중 만들어지는 순간부터 소유자 전용이다: 파일 0600 · 폴더 0700 으로 만들고
    // 다 쓴 뒤에 원래 모드를 준다. 복원이 도는 동안 다른 스레드가 계속 모드를 훑어, 그룹·다른 사용자 비트가 한 번이라도
    // 보이면 실패한다. umask 가 000·022·077 어느 것이든 같다(복원은 `dotskills apply --restore` 로 자식 프로세스에서 돈다).
    // Windows 에서는 컴파일만 되고 본문은 건너뛴다(권한 비트가 없다).
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        for mask in ["000", "022", "077"] {
            let fx = private_fx(&format!("c1safe4-priv-{mask}"), 32 * 1024 * 1024);
            let vault = fx.home.join("vault");
            let stop = Arc::new(AtomicBool::new(false));
            let watcher = {
                let stop = Arc::clone(&stop);
                let vault = vault.clone();
                std::thread::spawn(move || {
                    let mut bad = Vec::new();
                    let mut seen = 0u64;
                    loop {
                        let last = stop.load(Ordering::SeqCst);
                        seen += observe(&vault, &mut bad);
                        if last {
                            break;
                        }
                        std::thread::yield_now();
                    }
                    (seen, bad)
                })
            };
            let o = Command::new("/bin/sh")
                .args(["-c", "umask \"$1\"; shift; exec \"$@\"", "sh", mask, env!("CARGO_BIN_EXE_dotskills")])
                .args(["apply", "--restore", &fx.id, "--home", fx.home.to_str().unwrap()])
                .env_clear()
                .output()
                .expect("run dotskills under sh");
            stop.store(true, Ordering::SeqCst);
            let (seen, bad) = watcher.join().unwrap();
            assert_eq!(code(&o), 0, "umask {mask}: {}", err(&o));
            assert!(seen > 0, "umask {mask}: 훑는 동안 vault 를 한 번도 못 봤다");
            assert!(bad.is_empty(), "umask {mask}: 복원 중 원본보다 넓은 권한이 보였다: {bad:?}");
            // 끝난 뒤에는 원래 모드다.
            let mode = |p: PathBuf| std::fs::metadata(p).unwrap().permissions().mode() & 0o7777;
            assert_eq!(mode(vault.clone()), 0o700, "umask {mask}: vault");
            assert_eq!(mode(vault.join("sub")), 0o700, "umask {mask}: vault/sub");
            assert_eq!(mode(vault.join("big.bin")), 0o600, "umask {mask}: big.bin");
            assert_eq!(mode(vault.join("note.txt")), 0o600, "umask {mask}: note.txt");
            assert_eq!(mode(vault.join("sub/deep.txt")), 0o600, "umask {mask}: deep.txt");
            assert_eq!(std::fs::metadata(vault.join("big.bin")).unwrap().len(), 32 * 1024 * 1024, "umask {mask}");
        }
    }
}

#[test]
fn a_restore_that_dies_while_writing_leaves_nothing_wider_than_the_original() {
    // 쓰기 실패 경로: 자식 프로세스의 파일 크기 상한(`ulimit -f`)을 작게 걸어 큰 파일을 쓰다가 실패(또는 신호로 종료)하게 한다.
    // 쓰다 만 파일과 폴더가 남아도 그룹·다른 사용자 비트가 없어야 한다(생성 순간부터 0600 · 폴더 0700).
    // 실패 뒤의 재시도 동작은 이 시험이 보지 않는다. Windows 에서는 본문을 건너뛴다.
    #[cfg(unix)]
    {
        use std::process::Command;
        for mask in ["000", "022", "077"] {
            let size = 4 * 1024 * 1024;
            let fx = private_fx(&format!("c1safe4-privfail-{mask}"), size);
            let vault = fx.home.join("vault");
            let o = Command::new("/bin/sh")
                .args(["-c", "umask \"$1\"; shift; ulimit -f 256; exec \"$@\"", "sh", mask, env!("CARGO_BIN_EXE_dotskills")])
                .args(["apply", "--restore", &fx.id, "--home", fx.home.to_str().unwrap()])
                .env_clear()
                .output()
                .expect("run dotskills under sh");
            assert!(!o.status.success(), "umask {mask}: 파일 크기 상한 때문에 복원이 실패해야 한다(시험 환경이 상한을 걸지 못했다): {}", err(&o));
            let mut bad = Vec::new();
            observe(&vault, &mut bad);
            assert!(bad.is_empty(), "umask {mask}: 쓰다 만 항목이 원본보다 넓은 권한이다: {bad:?}");
            if let Ok(md) = std::fs::metadata(vault.join("big.bin")) {
                assert!(md.len() < size as u64, "umask {mask}: 쓰다 만 파일이어야 한다(길이 {})", md.len());
            }
        }
    }
}

// ---------------------------------------------------------------- P2: 매니페스트 임시 파일

#[test]
fn a_leftover_manifest_temp_entry_does_not_block_a_later_attempt() {
    // ds11c1r 정정: 임시 매니페스트는 cap-tempfile 무작위 이름이다. 고정 이름의 방해물은 재시도를 막지 않고 건드려지지도 않는다(P-1·P-2).
    // (P-1) 백업 폴더에 `manifest.json.tmp` 라는 이름의 항목(폴더·보통 파일)이 있어도 `restore`·`finish` 는 막히지 않는다(성공한다).
    // (P-2) 그 항목은 구현이 읽지도 바꾸지도 않는다(종류·바이트 그대로; 옛 판이 남긴 잔해일 수 있다).
    // (a) 복원: 그 이름 자리에 폴더(방해물)가 있어도 성공하고, 폴더는 비어 있는 채 그대로 남는다.
    {
        let fx = Lx::new("c1safe4-tmp-dir", false).unwrap();
        let tmp = fx.backup_dir().join("manifest.json.tmp");
        std::fs::create_dir(&tmp).unwrap();
        let done = restore(&fx.home, &fx.id).unwrap_or_else(|e| panic!("(a) 방해물 폴더에 막혔다: {e}"));
        fx.assert_restored(done, "(a)");
        assert!(std::fs::symlink_metadata(&tmp).is_ok_and(|m| m.is_dir()), "(a) 방해물 폴더는 그대로 폴더여야 한다");
        assert!(std::fs::read_dir(&tmp).unwrap().next().is_none(), "(a) 방해물 폴더는 비어 있어야 한다");
        assert_eq!(restore(&fx.home, &fx.id).unwrap_err().code, "restore-already-done", "(a)");
    }
    // (b) 복원: 앞선 실패가 남긴 보통 파일이 있어도 성공하고, 파일은 바이트 그대로다.
    {
        let fx = Lx::new("c1safe4-tmp-file", false).unwrap();
        let tmp = fx.backup_dir().join("manifest.json.tmp");
        std::fs::write(&tmp, b"{ half-written").unwrap();
        let done = restore(&fx.home, &fx.id).unwrap_or_else(|e| panic!("(b) 남은 파일에 막혔다: {e}"));
        fx.assert_restored(done, "(b)");
        assert_eq!(std::fs::read(&tmp).unwrap(), b"{ half-written", "(b) 남은 파일은 바이트 그대로여야 한다");
    }
    // (c) finish: 남은 보통 파일이 있어도 `finish` 가 성공하고 그 백업을 복원할 수 있다. 파일은 바이트 그대로다.
    {
        let root = sandbox("c1safe4-tmp-finish");
        let home = root.join("home");
        write_text(&home.join("a.txt"), "옛 a\n");
        let snap = snapshot(&home, &[home.join("a.txt")]).unwrap();
        let id = snap.id().to_owned();
        let tmp = backups_dir(&home).join(&id).join("manifest.json.tmp");
        std::fs::write(&tmp, b"stale").unwrap();
        write_text(&home.join("a.txt"), "새 a\n");
        assert_eq!(snap.finish().unwrap(), Some(id.clone()), "(c)");
        assert_eq!(std::fs::read(&tmp).unwrap(), b"stale", "(c) 남은 파일은 바이트 그대로여야 한다");
        assert_eq!(restore(&home, &id).unwrap(), strs(&["a.txt"]), "(c)");
        assert_eq!(std::fs::read(home.join("a.txt")).unwrap(), "옛 a\n".as_bytes(), "(c)");
    }
    // (d) finish: 그 이름 자리에 폴더가 있어도 `finish` 는 성공(`Some(id)`)하고, 백업 폴더가 남아 있어 복원할 수 있다.
    {
        let root = sandbox("c1safe4-tmp-finish-dir");
        let home = root.join("home");
        write_text(&home.join("a.txt"), "옛 a\n");
        let snap = snapshot(&home, &[home.join("a.txt")]).unwrap();
        let id = snap.id().to_owned();
        let dir = backups_dir(&home).join(&id);
        let tmp = dir.join("manifest.json.tmp");
        std::fs::create_dir(&tmp).unwrap();
        write_text(&home.join("a.txt"), "새 a\n");
        assert_eq!(snap.finish().unwrap_or_else(|e| panic!("(d) 방해물 폴더에 막혔다: {e}")), Some(id.clone()), "(d)");
        assert!(dir.is_dir(), "(d) 백업 폴더가 남아 있어야 한다");
        assert!(std::fs::symlink_metadata(&tmp).is_ok_and(|m| m.is_dir()), "(d) 방해물 폴더는 그대로 폴더여야 한다");
        assert_eq!(restore(&home, &id).unwrap(), strs(&["a.txt"]), "(d)");
        assert_eq!(std::fs::read(home.join("a.txt")).unwrap(), "옛 a\n".as_bytes(), "(d)");
    }
}

// ---------------------------------------------------------------- P2: 변조된 복원 진행 기록

/// 매니페스트 최상위 필드를 고친다(`None` 이면 지운다). 고정물은 `Lx::new(_, false)`: 등록된 경로 = `d/b.txt` · `n/new.txt`.
fn patched(fx: &Lx, ops: &[(&str, Option<Value>)]) {
    let path = fx.backup_dir().join("manifest.json");
    let mut v: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let map = v.as_object_mut().expect("매니페스트는 JSON 객체");
    for (key, value) in ops {
        match value {
            Some(value) => {
                map.insert((*key).to_owned(), value.clone());
            }
            None => {
                map.remove(*key);
            }
        }
    }
    std::fs::write(&path, serde_json::to_vec(&v).unwrap()).unwrap();
}

#[test]
fn restore_rejects_a_tampered_progress_record_before_writing() {
    // 복원 진행 기록(명세 "복원 진행 기록"): 매니페스트 최상위의 `progress`(bool) · `completed`(등록된 경로 문자열의 배열; `progress == true` 일 때 필수) ·
    // `active`(없음 · null · 등록된 경로 문자열). `progress` 가 `true` 가 아니면 `completed`·`active` 는 없어야 하고, `active` 는 `completed` 에 없어야 하며
    // `completed` 에 중복은 없다. 어긋나면 쓰기 전에 `restore-failed` — 패닉하지 않고, 홈·홈 밖·백업 바이트를 바꾸지 않는다.
    // 거절은 백업을 소모하지 않는다: 원래 매니페스트로 되돌리면 같은 id 로 복원된다.
    let t = Some(json!(true));
    type FieldCase<'a> = (&'a str, Vec<(&'a str, Option<Value>)>);
    let rows: Vec<FieldCase<'_>> = vec![
        ("completed 없음", vec![("progress", t.clone())]),
        ("completed 가 false (GPT 94-D)", vec![("progress", t.clone()), ("completed", Some(json!(false)))]),
        ("completed 가 객체", vec![("progress", t.clone()), ("completed", Some(json!({})))]),
        ("completed 원소가 문자열 아님", vec![("progress", t.clone()), ("completed", Some(json!([1])))]),
        ("completed 에 등록되지 않은 경로", vec![("progress", t.clone()), ("completed", Some(json!(["unregistered.txt"])))]),
        ("completed 에 홈 밖을 가리키는 경로", vec![("progress", t.clone()), ("completed", Some(json!(["../victim.txt"])))]),
        ("completed 중복", vec![("progress", t.clone()), ("completed", Some(json!(["d/b.txt", "d/b.txt"])))]),
        ("active 에 등록되지 않은 경로", vec![("progress", t.clone()), ("completed", Some(json!([]))), ("active", Some(json!("unregistered.txt")))]),
        ("active 가 숫자", vec![("progress", t.clone()), ("completed", Some(json!([]))), ("active", Some(json!(7)))]),
        ("active 가 completed 에도 있음", vec![("progress", t.clone()), ("completed", Some(json!(["d/b.txt"]))), ("active", Some(json!("d/b.txt")))]),
        ("progress 가 문자열", vec![("progress", Some(json!("yes"))), ("completed", Some(json!([])))]),
        ("progress 없이 completed 만", vec![("completed", Some(json!(["d/b.txt"])))]),
        ("progress=false 인데 active", vec![("progress", Some(json!(false))), ("active", Some(json!("d/b.txt")))]),
    ];
    assert!(rows.len() >= 5);
    for (n, (label, ops)) in rows.iter().enumerate() {
        let fx = Lx::new(&format!("c1safe4-progress-{n}"), false).unwrap();
        let victim = fx.root.join("victim.txt");
        write_text(&victim, "홈 밖 파일\n");
        let original = std::fs::read(fx.backup_dir().join("manifest.json")).unwrap();
        patched(&fx, ops);
        let frozen = tree(&fx.root, false);
        let frozen_modes = modes(&fx.root);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| restore(&fx.home, &fx.id)));
        let result = result.unwrap_or_else(|_| panic!("[{label}] 변조된 진행 기록에서 패닉했다"));
        let e = result.expect_err(label);
        assert_eq!(e.code, "restore-failed", "[{label}] {e}");
        assert_eq!(tree(&fx.root, false), frozen, "[{label}] 홈·홈 밖·백업(매니페스트 포함) 어느 것도 바뀌면 안 된다");
        assert_eq!(modes(&fx.root), frozen_modes, "[{label}] 권한 비트도 그대로");
        assert_eq!(std::fs::read(&victim).unwrap(), "홈 밖 파일\n".as_bytes(), "[{label}]");
        // 거절은 백업을 소모하지 않는다.
        std::fs::write(fx.backup_dir().join("manifest.json"), &original).unwrap();
        let done = restore(&fx.home, &fx.id).unwrap();
        fx.assert_restored(done, label);
    }
    // 대조: 올바른 모양의 진행 기록(아무것도 돌려놓지 않은 재시도 상태)은 거절하지 않고 끝까지 복원한다.
    let valid: Vec<FieldCase<'_>> = vec![
        ("completed 만", vec![("progress", t.clone()), ("completed", Some(json!([])))]),
        ("active=null", vec![("progress", t.clone()), ("completed", Some(json!([]))), ("active", Some(Value::Null))]),
    ];
    for (n, (label, ops)) in valid.iter().enumerate() {
        let fx = Lx::new(&format!("c1safe4-progress-ok-{n}"), false).unwrap();
        patched(&fx, ops);
        let done = restore(&fx.home, &fx.id).unwrap_or_else(|e| panic!("[{label}] 올바른 진행 기록을 거절했다: {e}"));
        fx.assert_restored(done, label);
    }
}
