// backup_safety5·backup_safety6 이 함께 쓰는 공용 도구(ds11c1r 계약). 이 폴더를 쓰는 시험 파일은 `mod apply_common; mod common; mod backup_common;` 를 모두 선언해야 한다.
// 구현 과제는 이 파일을 고칠 수 없다.
//
// 담긴 것: 링크 만들기·지우기(`dir_link`·`file_link`·`remove_link`) · 가짜 홈 고정물 `Fx`(경로 순서를 고르는 `new_ordered` 포함) ·
// 링크가 둘인 고정물(`new_multi`; 같은 대상 / 다른 대상) ·
// 링크 대상 글자까지 담은 트리(`tree_links`) · 링크 이동 실패 주입(`hold_link`; 주입이 정말 먹혔는지 스스로 확인한다) ·
// 주입한 실패가 일어나지 않고 성공하면 시험을 실패시키는 `expect_injected_failure`.
#![allow(dead_code)]
#![allow(unused_imports)]

use crate::apply_common::{self, tree, write_text, Tree};
use crate::common::sandbox;
use dotskills::backup::{backups_dir, snapshot, BackupError};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

pub const SKIP_LINK: &str = "SKIP(no-link-privilege): 이 환경은 링크를 만들 수 없다";
pub const SKIP_ROOT: &str = "SKIP(root-ignores-permissions): 이 환경은 이동 실패를 주입할 수 없다(유닉스 root); Windows 에서 실행된다";
/// 이동 실패 주입(`hold_link`)이 먹히지 않은 환경: 호출 시험은 복원을 부르기 전에 이것을 찍고 통과한다.
pub const SKIP_INJECT: &str = "SKIP(cannot-inject-failure): 이 환경은 이동 실패를 주입할 수 없다";

/// 폴더 링크: Windows 는 정션, 유닉스는 심볼릭 링크. 만들 수 없으면 false. `link` 는 아직 없어야 한다.
pub fn dir_link(link: &Path, target: &Path) -> bool {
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

/// 파일 링크: 유닉스는 심볼릭 링크, Windows 는 파일 심볼릭 링크(권한이 없으면 false).
pub fn file_link(link: &Path, target: &Path) -> bool {
    std::fs::create_dir_all(link.parent().unwrap()).unwrap();
    #[cfg(windows)]
    {
        std::os::windows::fs::symlink_file(target, link).is_ok()
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).is_ok()
    }
}

/// 링크(폴더·파일) 자체만 지운다. 대상 안은 건드리지 않는다.
pub fn remove_link(link: &Path) {
    std::fs::remove_file(link).or_else(|_| std::fs::remove_dir(link)).unwrap();
}

/// `links == true` 인 고정물에서 복원이 항목을 처리하는 순서(= 매니페스트 `paths` 순서).
/// `Default`: `[d/b.txt, area/j, archive]`. `ArchiveFirst`: `[d/b.txt, archive, area/j]`.
/// 복원은 매니페스트의 경로 순서대로 항목을 처리한다: `ArchiveFirst` 면 `archive` 가 먼저 지워지고(링크는 `linkstage` 로 갔다가) 그다음 `area/j` 에 되돌아온다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Order {
    Default,
    ArchiveFirst,
}

/// 가짜 홈 하나를 한 번 백업·apply·`finish` 한 상태.
/// `links == false`: 경로 `d/b.txt`(바뀜) · `n/new.txt`(새로 생김). 백업 안 blob 은 `b0`(옛 b) · `a0`(새 b) · `a1`(새 n).
/// `links == true`: 경로 `d/b.txt` · `area/j`(폴더 링크; apply 가 `archive/j` 로 옮김) · `archive`(순서는 `Order`).
pub struct Fx {
    pub root: PathBuf,
    pub home: PathBuf,
    pub id: String,
    /// apply 앞 홈 트리(`.dotskills` 제외).
    pub pre: Tree,
    /// 복원이 돌려주는 경로 목록(바이트 순).
    pub expected: Vec<String>,
}

impl Fx {
    /// 링크가 필요한데 만들 수 없으면 None. 경로 순서는 `Order::Default`.
    pub fn new(tag: &str, links: bool) -> Option<Fx> {
        Fx::new_ordered(tag, links, Order::Default)
    }

    /// `Fx::new` 와 같되 `links == true` 일 때 경로 순서를 고른다. `expected` 는 어느 순서든 바이트 정렬 목록이다.
    pub fn new_ordered(tag: &str, links: bool, order: Order) -> Option<Fx> {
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
            let paths = match order {
                Order::Default => vec![home.join("d/b.txt"), home.join("area/j"), home.join("archive")],
                Order::ArchiveFirst => vec![home.join("d/b.txt"), home.join("archive"), home.join("area/j")],
            };
            (paths, strs(&["archive", "area/j", "d/b.txt"]))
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
        Some(Fx { root, home, id, pre, expected })
    }

    /// 링크가 둘인 고정물: 경로 `d/b.txt` · `area/j1` · `area/j2`(폴더 링크; apply 가 `archive/j1`·`archive/j2` 로 옮김) · `archive`.
    /// 경로 순서는 `Order::Default` 면 `[d/b.txt, area/j1, area/j2, archive]`, `ArchiveFirst` 면 `[d/b.txt, archive, area/j1, area/j2]`.
    /// `same_target == true` 면 두 링크가 같은 대상(`tgt`)을 가리키고, false 면 서로 다른 대상(`tgt`·`tgt2`)을 가리킨다. `tgt/keep.txt`·`tgt2/keep.txt` 의 글자가 달라 링크가 어디로 이어지는지 읽어 알 수 있다.
    /// `expected` 는 `["archive", "area/j1", "area/j2", "d/b.txt"]`. 링크를 만들 수 없으면 None.
    pub fn new_multi(tag: &str, order: Order, same_target: bool) -> Option<Fx> {
        let root = sandbox(tag);
        let home = root.join("home");
        write_text(&home.join("d/b.txt"), "옛 b\n");
        let first = root.join("tgt");
        write_text(&first.join("keep.txt"), "링크 대상 안\n");
        let second = if same_target {
            first.clone()
        } else {
            let other = root.join("tgt2");
            write_text(&other.join("keep.txt"), "링크 대상 둘째 안\n");
            other
        };
        if !dir_link(&home.join("area/j1"), &first) || !dir_link(&home.join("area/j2"), &second) {
            return None;
        }
        let pre = tree(&home, true);
        let paths = match order {
            Order::Default => vec![home.join("d/b.txt"), home.join("area/j1"), home.join("area/j2"), home.join("archive")],
            Order::ArchiveFirst => vec![home.join("d/b.txt"), home.join("archive"), home.join("area/j1"), home.join("area/j2")],
        };
        let expected = strs(&["archive", "area/j1", "area/j2", "d/b.txt"]);
        let snap = snapshot(&home, &paths).unwrap();
        let id = snap.id().to_owned();
        write_text(&home.join("d/b.txt"), "새 b\n");
        std::fs::create_dir_all(home.join("archive")).unwrap();
        std::fs::rename(home.join("area/j1"), home.join("archive/j1")).unwrap();
        std::fs::rename(home.join("area/j2"), home.join("archive/j2")).unwrap();
        assert_eq!(snap.finish().unwrap(), Some(id.clone()));
        Some(Fx { root, home, id, pre, expected })
    }

    pub fn backup_dir(&self) -> PathBuf {
        backups_dir(&self.home).join(&self.id)
    }

    /// 복원이 링크를 옮겨 두는 곳(복원 중에만 생긴다).
    pub fn stage(&self) -> PathBuf {
        self.backup_dir().join("linkstage")
    }

    /// 복원이 끝났을 때 기대하는 것: 반환 목록 · 홈이 apply 앞과 같음 · 링크 대상 안 불변.
    pub fn assert_restored(&self, done: Vec<String>, what: &str) {
        assert_eq!(done, self.expected, "{what}");
        assert_eq!(tree(&self.home, true), self.pre, "{what}: 복원한 트리가 apply 앞과 같아야 한다");
        let keep = self.root.join("tgt/keep.txt");
        if keep.exists() {
            assert_eq!(std::fs::read(keep).unwrap(), "링크 대상 안\n".as_bytes(), "{what}: 링크 대상 안은 그대로");
        }
    }
}

/// 홈 밖 미끼 파일(복원·finish 가 링크를 따라가면 덮어쓰는 파일).
pub fn victim(root: &Path) -> (PathBuf, Vec<u8>) {
    let path = root.join("outside/victim.txt");
    let bytes = "홈 밖 미끼 파일: 한 바이트도 바뀌면 안 된다\n".as_bytes().to_vec();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, &bytes).unwrap();
    (path, bytes)
}

/// `tree` 는 링크를 `@`(대상은 안 봄)로만 적는다. 이 지도는 링크마다 `read_link` 값까지 담아 "링크가 가리키는 곳이 바뀌지 않았는지"를 본다.
/// 키는 `tree` 와 같은 상대 경로(`/` 구분), 값은 링크 대상 글자. 링크는 따라가지 않는다.
pub fn tree_links_skip(root: &Path, skip_dotskills: bool) -> BTreeMap<String, String> {
    fn walk(base: &Path, dir: &Path, skip: bool, out: &mut BTreeMap<String, String>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let rel = e.path().strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
            if skip && rel == ".dotskills" {
                continue;
            }
            let Ok(md) = std::fs::symlink_metadata(e.path()) else { continue };
            if md.file_type().is_symlink() {
                let target = match std::fs::read_link(e.path()) {
                    Ok(t) => t.to_string_lossy().into_owned(),
                    Err(err) => format!("<읽을 수 없음: {err}>"),
                };
                out.insert(rel, target);
            } else if md.is_dir() {
                walk(base, &e.path(), skip, out);
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, skip_dotskills, &mut out);
    out
}

/// `tree_links_skip(root, false)`: `.dotskills` 안의 링크까지 담는다.
pub fn tree_links(root: &Path) -> BTreeMap<String, String> {
    tree_links_skip(root, false)
}

/// 주입한 실패가 정말 일어났는지 본다. `Ok` 면 시험 실패(예상 밖 성공을 "건너뜀"으로 빠져나가지 않는다).
pub fn expect_injected_failure<T>(r: Result<T, BackupError>, what: &str) -> BackupError {
    match r {
        Err(e) => e,
        Ok(_) => panic!("{what}: 주입한 실패가 일어나지 않고 성공했다(예상 밖 성공)"),
    }
}

// ---------------------------------------------------------------- 링크 이동 실패 주입

/// 링크 이동(`rename`)을 막는다. 풀려면 반환값을 버린다.
/// `hold_link` 가 `Some` 을 주면 "이 환경에서 이동 실패 주입이 지원된다"는 확인이 끝난 것이다(막은 직후 스스로 확인한다). `None` 이면 호출 시험은
/// 복원을 부르기 전에 `SKIP_INJECT` 를 찍고 통과한다. `Some` 을 받은 뒤에는 어떤 `Ok` 도 시험 실패다(`expect_injected_failure`).
#[cfg(unix)]
pub struct Hold {
    dir: PathBuf,
    mode: u32,
}

#[cfg(unix)]
impl Drop for Hold {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&self.dir, std::fs::Permissions::from_mode(self.mode));
    }
}

/// 유닉스: `link` 가 든 폴더를 읽기 전용(0555)으로 만들어 링크를 다른 폴더로 옮기지 못하게 한다.
/// 확인: 그 폴더에 파일을 만들 수 없으면 막힌 것. 만들어지면(root 는 권한을 무시한다) None — hold 가 버려지며 권한이 돌아온다.
#[cfg(unix)]
pub fn hold_link(link: &Path) -> Option<Hold> {
    use std::os::unix::fs::PermissionsExt;
    let dir = link.parent().unwrap().to_path_buf();
    let mode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o7777;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
    let hold = Hold { dir: dir.clone(), mode };
    let probe = dir.join(".probe");
    if std::fs::File::create(&probe).is_ok() {
        let _ = std::fs::remove_file(&probe);
        return None;
    }
    Some(hold)
}

#[cfg(windows)]
pub struct Hold(std::fs::File);

/// Windows: 링크 자체를 삭제 공유 없이 열어 두면 이름 바꾸기(이동)가 공유 위반으로 실패한다.
/// 확인: 같은 폴더의 다른 이름으로 `rename` 해 보고(성공하면 되돌린다) 성공하면 막지 못한 것이므로 None.
#[cfg(windows)]
pub fn hold_link(link: &Path) -> Option<Hold> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_READ_ATTRIBUTES: u32 = 0x80;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    let file = std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(3) // 읽기·쓰기만 공유, 삭제(이름 바꾸기)는 공유하지 않는다
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(link)
        .ok()?;
    let probe_name = format!("{}.holdprobe", link.file_name().unwrap().to_string_lossy());
    let probe = link.with_file_name(probe_name);
    if std::fs::rename(link, &probe).is_ok() {
        std::fs::rename(&probe, link).unwrap();
        return None;
    }
    Some(Hold(file))
}
