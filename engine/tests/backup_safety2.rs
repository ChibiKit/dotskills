// ds11c1 계약 시험 4/4 (2회차 보강 2차): 1차 보강이 막은 반례 5건의 "부류 전체"를 굳힌다.
// 부류: 매니페스트 경로 위조 · 백업 저장소 자체의 링크화 · 백업 파일·매니페스트 변조 · 복원 도중 실패와 재시도 ·
// 경로 별칭(비정규 표기·홈 별칭·대소문자) · 변화 없는 apply 의 반복.
// 모든 시험은 "원본(홈과 홈 밖) 불변 + 백업 보존" 을 확인한다. 거절한 복원은 백업을 소모하지 않는다.
// 링크가 필요한 시험은 이름이 `needs_link_` 로 시작한다. 링크를 만들 수 없는 환경은 `SKIP(...)` 를 출력하고 통과한다.
// (Windows 는 정션으로, 유닉스는 심볼릭 링크로 실행한다. 명세 "확인 명령" 의 WSL(root) 게이트에서 실제로 실행된다.)
// 시험마다 빌드 출력 폴더(target) 아래 고유 이름의 가짜 홈을 쓴다. 실제 HOME·저장소를 건드리지 않는다.
// 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]
#![allow(dead_code)]
mod apply_common;
mod common;

use apply_common::*;
use common::*;
use dotskills::backup::{backups_dir, restore, snapshot};
use serde_json::Value;
use std::path::{Path, PathBuf};

fn strs(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

/// 폴더 링크를 만든다: Windows 는 정션, 유닉스는 심볼릭 링크. 만들 수 없으면 false. `link` 는 아직 없어야 한다.
fn dir_link(link: &Path, target: &Path) -> bool {
    #[cfg(windows)]
    {
        mk_junction(link, target);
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

/// 매니페스트 JSON 안에서 `rel` 문자열 필드가 `from` 인 객체를 모두 `to` 로 바꾼다. 바꾼 개수.
fn rewrite_rel(v: &mut Value, from: &str, to: &str) -> usize {
    match v {
        Value::Object(map) => {
            let mut n = 0;
            if let Some(Value::String(s)) = map.get_mut("rel") {
                if s == from {
                    *s = to.to_owned();
                    n += 1;
                }
            }
            for (_, child) in map.iter_mut() {
                n += rewrite_rel(child, from, to);
            }
            n
        }
        Value::Array(items) => items.iter_mut().map(|c| rewrite_rel(c, from, to)).sum(),
        _ => 0,
    }
}

/// 매니페스트 안의 모든 `rel` 문자열(바이트 순).
fn rel_list(v: &Value) -> Vec<String> {
    fn walk(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::Object(map) => {
                if let Some(Value::String(s)) = map.get("rel") {
                    out.push(s.clone());
                }
                for child in map.values() {
                    walk(child, out);
                }
            }
            Value::Array(items) => {
                for child in items {
                    walk(child, out);
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(v, &mut out);
    out.sort();
    out
}

/// 백업 폴더 안의 보통 파일(최상위 `manifest.json` 제외), 경로 순. 내용 바이트를 담는 저장소 파일들이다.
fn backup_files(dir: &Path) -> Vec<PathBuf> {
    fn walk(base: &Path, d: &Path, out: &mut Vec<PathBuf>) {
        let Ok(rd) = std::fs::read_dir(d) else { return };
        for e in rd.flatten() {
            let md = std::fs::symlink_metadata(e.path()).unwrap();
            if md.is_dir() {
                walk(base, &e.path(), out);
            } else if md.is_file() && e.path() != base.join("manifest.json") {
                out.push(e.path());
            }
        }
    }
    let mut out = Vec::new();
    walk(dir, dir, &mut out);
    out.sort();
    out
}

/// 한 번 백업한 가짜 홈. `a.txt`·`d/b.txt` 는 바뀌고 `n/new.txt` 는 apply 가 새로 만든다(`n` 도 없었다).
/// 홈 밖에는 `victim.txt` 가 있고 그 바이트는 `a.txt` 의 apply 직후와 같다(내용만 비교하고 따라가 쓰면 덮어쓴다).
struct Fx {
    root: PathBuf,
    home: PathBuf,
    id: String,
    /// apply 앞 홈 트리(`.dotskills` 제외).
    pre: Tree,
}

impl Fx {
    fn new(tag: &str) -> Fx {
        let root = sandbox(tag);
        let home = root.join("home");
        write_text(&home.join("a.txt"), "옛 a\n");
        write_text(&home.join("d/b.txt"), "옛 b\n");
        write_text(&root.join("victim.txt"), "새 a\n");
        let pre = tree(&home, true);
        let paths = vec![home.join("a.txt"), home.join("d/b.txt"), home.join("n/new.txt")];
        let snap = snapshot(&home, &paths).unwrap();
        let id = snap.id().to_owned();
        write_text(&home.join("a.txt"), "새 a\n");
        write_text(&home.join("d/b.txt"), "새 b\n");
        write_text(&home.join("n/new.txt"), "새 n\n");
        assert_eq!(snap.finish().unwrap(), Some(id.clone()));
        Fx { root, home, id, pre }
    }

    fn backup_dir(&self) -> PathBuf {
        backups_dir(&self.home).join(&self.id)
    }

    fn manifest_path(&self) -> PathBuf {
        self.backup_dir().join("manifest.json")
    }

    fn manifest_bytes(&self) -> Vec<u8> {
        std::fs::read(self.manifest_path()).unwrap()
    }

    fn manifest(&self) -> Value {
        serde_json::from_slice(&self.manifest_bytes()).unwrap()
    }

    fn set_manifest(&self, v: &Value) {
        std::fs::write(self.manifest_path(), serde_json::to_vec(v).unwrap()).unwrap();
    }

    /// 거절된 뒤에도 백업이 소모되지 않았음을 보인다: 원래 매니페스트(와 파일)를 되돌리면 같은 id 로 복원된다.
    fn assert_restores_cleanly(&self) {
        let done = restore(&self.home, &self.id).unwrap();
        assert_eq!(done, strs(&["a.txt", "d/b.txt", "n/new.txt"]));
        assert_eq!(tree(&self.home, true), self.pre, "복원한 트리가 apply 앞과 같아야 한다");
    }
}

// ---------------------------------------------------------------- 부류 1: 매니페스트 경로 위조

#[test]
fn restore_refuses_forged_manifest_paths() {
    let probe = Fx::new("c1safe2-forge-probe");
    let victim = probe.root.join("victim.txt");
    let forged: Vec<String> = vec![
        "../victim.txt".to_owned(),
        "..\\victim.txt".to_owned(),
        "d/../../victim.txt".to_owned(),
        fwd(&victim),
        victim.display().to_string(),
        "/etc/passwd".to_owned(),
        "C:victim.txt".to_owned(),
        "C:/victim.txt".to_owned(),
        "\\\\server\\share\\victim.txt".to_owned(),
        "//server/share/victim.txt".to_owned(),
        String::new(),
        ".".to_owned(),
        "./a.txt".to_owned(),
        "a.txt/".to_owned(),
        ".dotskills".to_owned(),
        ".dotskills/x".to_owned(),
        ".dotskills/backups/zzz".to_owned(),
        ".dotskills/../a.txt".to_owned(),
    ];
    for (n, bad) in forged.iter().enumerate() {
        let fx = Fx::new(&format!("c1safe2-forge-{n}"));
        let original = fx.manifest_bytes();
        let mut v = fx.manifest();
        assert_eq!(rewrite_rel(&mut v, "a.txt", bad), 1, "매니페스트에 rel 필드가 있어야 한다");
        fx.set_manifest(&v);
        let frozen = tree(&fx.root, false);
        let frozen_victim = std::fs::read(fx.root.join("victim.txt")).unwrap();
        let e = restore(&fx.home, &fx.id).unwrap_err();
        assert_eq!(e.code, "restore-conflict", "rel {bad:?}: {e}");
        assert_eq!(tree(&fx.root, false), frozen, "rel {bad:?}: 홈·홈 밖·백업 표시 어느 것도 바뀌면 안 된다");
        assert_eq!(std::fs::read(fx.root.join("victim.txt")).unwrap(), frozen_victim, "rel {bad:?}: 홈 밖 파일은 그대로");
        // 거절은 백업을 소모하지 않는다.
        std::fs::write(fx.manifest_path(), &original).unwrap();
        fx.assert_restores_cleanly();
        assert_eq!(std::fs::read(fx.root.join("victim.txt")).unwrap(), frozen_victim, "rel {bad:?}: 복원 뒤에도 홈 밖은 그대로");
    }
}

// ---------------------------------------------------------------- 부류 2: 백업 저장소 자체의 링크화

#[test]
fn needs_link_snapshot_refuses_a_backup_store_that_is_a_link() {
    for variant in ["dotskills", "backups"] {
        let root = sandbox(&format!("c1safe2-store-snap-{variant}"));
        let home = root.join("home");
        let outside = root.join("outside");
        write_text(&home.join("a.txt"), "옛\n");
        std::fs::create_dir_all(&outside).unwrap();
        let made = if variant == "dotskills" {
            dir_link(&home.join(".dotskills"), &outside)
        } else {
            std::fs::create_dir_all(home.join(".dotskills")).unwrap();
            dir_link(&home.join(".dotskills").join("backups"), &outside)
        };
        if !made {
            eprintln!("SKIP(no-dir-symlink-privilege): 이 환경은 폴더 링크를 만들 수 없다 ({variant})");
            return;
        }
        let frozen_home = tree(&home, false);
        let frozen_outside = tree(&outside, false);
        let e = snapshot(&home, &[home.join("a.txt")]).unwrap_err();
        assert_eq!(e.code, "backup-failed", "{variant}: {e}");
        assert_eq!(tree(&home, false), frozen_home, "{variant}: 거절하면 홈은 그대로(링크도 그대로)");
        assert_eq!(tree(&outside, false), frozen_outside, "{variant}: 링크 너머(홈 밖)에는 아무것도 만들지 않는다");
        assert!(frozen_outside.is_empty(), "{variant}: {frozen_outside:?}");
        assert_eq!(std::fs::read(home.join("a.txt")).unwrap(), "옛\n".as_bytes());
    }
}

#[test]
fn needs_link_restore_refuses_a_backup_store_that_is_a_link() {
    // 정상 백업을 만든 뒤 저장소의 한 마디(.dotskills · backups · 백업 폴더)를 홈 밖으로 옮기고 그 자리에 링크를 둔다.
    for variant in ["dotskills", "backups", "id"] {
        let fx = Fx::new(&format!("c1safe2-store-restore-{variant}"));
        let moved = fx.root.join("moved");
        std::fs::create_dir_all(&moved).unwrap();
        let spot = match variant {
            "dotskills" => fx.home.join(".dotskills"),
            "backups" => backups_dir(&fx.home),
            _ => fx.backup_dir(),
        };
        let stored = moved.join("store");
        std::fs::rename(&spot, &stored).unwrap();
        if !dir_link(&spot, &stored) {
            std::fs::rename(&stored, &spot).unwrap();
            eprintln!("SKIP(no-dir-symlink-privilege): 이 환경은 폴더 링크를 만들 수 없다 ({variant})");
            return;
        }
        let frozen_home = tree(&fx.home, false);
        let frozen_moved = tree(&moved, false);
        let e = restore(&fx.home, &fx.id).unwrap_err();
        assert_eq!(e.code, "restore-failed", "{variant}: {e}");
        assert_eq!(tree(&fx.home, false), frozen_home, "{variant}: 홈은 그대로");
        assert_eq!(tree(&moved, false), frozen_moved, "{variant}: 홈 밖으로 옮겨 간 백업에 복원 표시도 남기지 않는다");
        // 링크를 치우고 제자리로 돌려 놓으면 같은 id 로 복원된다.
        remove_dir_link(&spot);
        std::fs::rename(&stored, &spot).unwrap();
        fx.assert_restores_cleanly();
    }
}

// ---------------------------------------------------------------- 부류 3: 백업 파일·매니페스트 변조

#[test]
fn restore_rejects_tampered_or_missing_backup_files_before_writing() {
    // 내용 바이트를 담는 저장소 파일(매니페스트 말고 백업 폴더 안의 모든 파일) 하나라도 바뀌었거나 사라졌으면
    // 복원은 아무것도 쓰기 전에 `restore-failed` 로 거절한다. 바이트 하나, 길이 하나라도 다르면 걸려야 한다(해시).
    let count = backup_files(&Fx::new("c1safe2-blob-probe").backup_dir()).len();
    assert!(count >= 2, "바뀐 파일의 옛·직후 바이트가 백업에 있어야 한다: {count}");
    for variant in ["flip", "truncate", "extend", "delete"] {
        for index in 0..count {
            let fx = Fx::new(&format!("c1safe2-blob-{variant}-{index}"));
            let files = backup_files(&fx.backup_dir());
            assert_eq!(files.len(), count);
            let target = files[index].clone();
            let original = std::fs::read(&target).unwrap();
            assert!(!original.is_empty(), "{target:?}");
            let mut changed = original.clone();
            match variant {
                "flip" => changed[0] ^= 0x01,
                "truncate" => {
                    changed.pop();
                }
                "extend" => changed.push(b'x'),
                _ => {}
            }
            if variant == "delete" {
                std::fs::remove_file(&target).unwrap();
            } else {
                std::fs::write(&target, &changed).unwrap();
            }
            let frozen = tree(&fx.root, false);
            let e = restore(&fx.home, &fx.id).unwrap_err();
            assert_eq!(e.code, "restore-failed", "{variant} #{index} {target:?}: {e}");
            assert_eq!(tree(&fx.root, false), frozen, "{variant} #{index}: 쓰기 전에 거절해 홈이 그대로여야 한다(백업 표시 포함)");
            std::fs::write(&target, &original).unwrap();
            fx.assert_restores_cleanly();
        }
    }
}

#[test]
fn restore_rejects_a_damaged_manifest_before_writing() {
    let probe = Fx::new("c1safe2-manifest-probe");
    let half = probe.manifest_bytes().len() / 2;
    assert!(half > 0);
    for (n, variant) in ["truncated", "empty", "array", "null", "object", "garbage", "deleted"].iter().enumerate() {
        let fx = Fx::new(&format!("c1safe2-manifest-{n}"));
        let original = fx.manifest_bytes();
        match *variant {
            "truncated" => std::fs::write(fx.manifest_path(), &original[..original.len() / 2]).unwrap(),
            "empty" => std::fs::write(fx.manifest_path(), b"").unwrap(),
            "array" => std::fs::write(fx.manifest_path(), b"[]").unwrap(),
            "null" => std::fs::write(fx.manifest_path(), b"null").unwrap(),
            "object" => std::fs::write(fx.manifest_path(), b"{}").unwrap(),
            "garbage" => std::fs::write(fx.manifest_path(), [0u8, 255, 13, 10, 0, 1, 2]).unwrap(),
            _ => std::fs::remove_file(fx.manifest_path()).unwrap(),
        }
        let frozen = tree(&fx.root, false);
        let e = restore(&fx.home, &fx.id).unwrap_err();
        assert_eq!(e.code, "restore-failed", "{variant}: {e}");
        assert_eq!(tree(&fx.root, false), frozen, "{variant}: 홈은 그대로");
        std::fs::write(fx.manifest_path(), &original).unwrap();
        fx.assert_restores_cleanly();
    }
}

// ---------------------------------------------------------------- 부류 4: 복원 도중 실패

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

#[test]
fn restore_that_fails_midway_keeps_the_backup_and_a_retry_finishes_the_job() {
    let fx = Fx::new("c1safe2-midway");
    let blocked = fx.home.join("d/b.txt");
    let Some(guard) = block_removal(&blocked) else {
        eprintln!("SKIP(root-ignores-permissions): 이 환경은 권한으로 쓰기를 막을 수 없다(유닉스 root); Windows 에서 실행된다");
        return;
    };
    let e = restore(&fx.home, &fx.id).unwrap_err();
    assert_eq!(e.code, "restore-failed", "{e}");
    assert!(e.message.contains(&fx.id), "오류 메시지에 백업 ID 가 있어야 한다: {}", e.message);
    assert_eq!(std::fs::read(&blocked).unwrap(), "새 b\n".as_bytes(), "막힌 파일은 apply 직후 그대로");
    assert!(fx.manifest_path().is_file() && fx.backup_dir().is_dir(), "실패해도 백업은 남는다");
    drop(guard);
    // 이미 돌려놓은 것은 그대로 두고 다음 `restore` 가 끝낸다: "복원됨" 표시가 없어 `restore-already-done` 이 아니다.
    let done = restore(&fx.home, &fx.id).unwrap();
    assert_eq!(done, strs(&["a.txt", "d/b.txt", "n/new.txt"]), "재시도는 백업의 모든 경로를 돌려준다");
    assert_eq!(tree(&fx.home, true), fx.pre, "재시도가 끝나면 홈이 백업 시점(apply 앞) 상태다");
    assert_eq!(std::fs::read(fx.root.join("victim.txt")).unwrap(), "새 a\n".as_bytes());
    assert_eq!(restore(&fx.home, &fx.id).unwrap_err().code, "restore-already-done");
}

// ---------------------------------------------------------------- 부류 4 (3회차): 재시도도 "apply 가 남긴 상태와 같은가" 를 지킨다

/// 복원을 `d/b.txt` 에서 실패시킨 뒤 막은 것을 풀어 돌려준다. 막을 수 없는 환경(유닉스 root)이면 None.
/// 두 번째 값 = 아직 복원되지 않은 경로(실패한 `d/b.txt` 포함)와 그 apply 직후 글자. 어느 경로부터 되돌리는지는 구현이 정한다:
/// 실패 뒤에도 apply 직후 바이트 그대로인 경로를 "아직 복원되지 않음" 으로 본다.
fn fail_midway(tag: &str) -> Option<(Fx, Vec<(&'static str, &'static str)>)> {
    let fx = Fx::new(tag);
    let guard = block_removal(&fx.home.join("d/b.txt"))?;
    let e = restore(&fx.home, &fx.id).unwrap_err();
    assert_eq!(e.code, "restore-failed", "{e}");
    drop(guard);
    let mut pending = vec![("d/b.txt", "새 b\n")];
    for (rel, after) in [("a.txt", "새 a\n"), ("n/new.txt", "새 n\n")] {
        if std::fs::read(fx.home.join(rel)).ok().as_deref() == Some(after.as_bytes()) {
            pending.push((rel, after));
        }
    }
    Some((fx, pending))
}

#[test]
fn a_retry_after_a_failed_restore_still_refuses_paths_changed_since_apply() {
    // 첫 시도가 지키는 "apply 직후와 다르면 거절" 을 재시도도 지킨다. 아직 복원되지 않은 경로(`completed` 에 없는 경로)를
    // 사용자가 apply 직후도 백업 시점도 아닌 값으로 바꾸거나(실패한 경로 포함) 지우면(실패한 경로는 제외: 아래 시험) 재시도는
    // 아무것도 바꾸지 않고 `restore-conflict` 다. 변경을 되돌리면 같은 id 로 이어서 끝난다.
    for variant in ["other-bytes", "deleted"] {
        for index in 0..3 {
            let Some((fx, pending)) = fail_midway(&format!("c1safe2-retry-conflict-{variant}-{index}")) else {
                eprintln!("SKIP(root-ignores-permissions): 이 환경은 권한으로 쓰기를 막을 수 없다(유닉스 root); Windows 에서 실행된다");
                return;
            };
            assert!(pending.len() >= 2, "실패한 경로 말고도 아직 복원되지 않은 경로가 있어야 한다: {pending:?}");
            if index >= pending.len() {
                break;
            }
            let (rel, after) = pending[index];
            if variant == "deleted" && rel == "d/b.txt" {
                continue; // 실패한 경로가 없어진 상태는 허용한다(아래 시험)
            }
            let target = fx.home.join(rel);
            if variant == "deleted" {
                std::fs::remove_file(&target).unwrap();
            } else {
                write_text(&target, "제3의 값\n");
            }
            let manifest = fx.manifest_bytes();
            let frozen = tree(&fx.root, false);
            let e = restore(&fx.home, &fx.id).unwrap_err();
            assert_eq!(e.code, "restore-conflict", "{variant} {rel}: {e}");
            assert!(e.message.contains(rel), "{variant} {rel}: 메시지에 다른 경로를 적는다: {}", e.message);
            assert_eq!(tree(&fx.root, false), frozen, "{variant} {rel}: 홈·홈 밖·백업 어느 것도 바뀌면 안 된다");
            assert_eq!(fx.manifest_bytes(), manifest, "{variant} {rel}: 거절은 백업 표시를 바꾸지 않는다");
            // 변경을 치우면(apply 직후 글자로 되돌리면) 같은 id 로 이어서 끝난다.
            write_text(&target, after);
            let done = restore(&fx.home, &fx.id).unwrap();
            assert_eq!(done, strs(&["a.txt", "d/b.txt", "n/new.txt"]), "{variant} {rel}");
            assert_eq!(tree(&fx.home, true), fx.pre, "{variant} {rel}: 끝나면 홈이 apply 앞과 같다");
            assert_eq!(restore(&fx.home, &fx.id).unwrap_err().code, "restore-already-done", "{variant} {rel}");
        }
    }
}

#[test]
fn a_retry_accepts_the_failed_path_in_a_state_the_failed_attempt_could_have_left() {
    // 실패한 한 경로(`d/b.txt`)만 apply 직후(위 시험)·백업 시점·없음 가운데 하나여도 이어서 끝낸다:
    // 실패한 시도가 지우다 말았거나 만들다 말았거나 이미 옛 상태로 돌려놓았을 수 있다.
    for variant in ["rebuilt-old", "removed"] {
        let Some((fx, _)) = fail_midway(&format!("c1safe2-retry-partial-{variant}")) else {
            eprintln!("SKIP(root-ignores-permissions): 이 환경은 권한으로 쓰기를 막을 수 없다(유닉스 root); Windows 에서 실행된다");
            return;
        };
        let target = fx.home.join("d/b.txt");
        if variant == "removed" {
            std::fs::remove_file(&target).unwrap();
        } else {
            write_text(&target, "옛 b\n");
        }
        let done = restore(&fx.home, &fx.id).unwrap();
        assert_eq!(done, strs(&["a.txt", "d/b.txt", "n/new.txt"]), "{variant}");
        assert_eq!(tree(&fx.home, true), fx.pre, "{variant}: 끝나면 홈이 apply 앞과 같다");
        assert_eq!(restore(&fx.home, &fx.id).unwrap_err().code, "restore-already-done", "{variant}");
    }
}

// ---------------------------------------------------------------- 부류 5: 경로 별칭

fn plain_home(tag: &str) -> PathBuf {
    let home = sandbox(tag).join("home");
    write_text(&home.join("sub/file.txt"), "옛\n");
    write_text(&home.join("other.txt"), "그대로\n");
    home
}

/// `home_arg`/`file_arg` 표기로 snapshot → 쓰기 → finish → restore. (매니페스트의 rel 목록, 복원 목록, 홈 트리).
fn exercise(home_arg: &Path, file_arg: &Path, real_home: &Path) -> (Vec<String>, Vec<String>, Tree) {
    let snap = snapshot(home_arg, &[file_arg.to_path_buf()]).unwrap();
    let id = snap.id().to_owned();
    write_text(&real_home.join("sub/file.txt"), "새\n");
    assert_eq!(snap.finish().unwrap(), Some(id.clone()));
    let bytes = std::fs::read(backups_dir(real_home).join(&id).join("manifest.json")).unwrap();
    let manifest: Value = serde_json::from_slice(&bytes).unwrap();
    let rels = rel_list(&manifest);
    let restored = restore(home_arg, &id).unwrap();
    (rels, restored, tree(real_home, true))
}

#[test]
fn snapshot_treats_dot_and_extra_separators_like_the_plain_path() {
    let plain = plain_home("c1safe2-spell-plain");
    let want = exercise(&plain, &plain.join("sub/file.txt"), &plain);
    assert_eq!(want.0, strs(&["sub/file.txt"]));
    assert_eq!(want.1, strs(&["sub/file.txt"]));
    // `.`·중복 구분자·끝 구분자는 정규 표기와 같은 매니페스트·같은 복원 결과를 낸다.
    for (n, (home_form, file_form)) in [
        ("{h}/.", "{h}/sub/file.txt"),
        ("{h}/", "{h}/sub/file.txt"),
        ("{h}", "{h}/./sub/./file.txt"),
        ("{h}", "{h}//sub//file.txt"),
        ("{h}/./", "{h}/./sub/file.txt"),
    ]
    .iter()
    .enumerate()
    {
        let home = plain_home(&format!("c1safe2-spell-{n}"));
        let h = home.display().to_string();
        let got = exercise(&PathBuf::from(home_form.replace("{h}", &h)), &PathBuf::from(file_form.replace("{h}", &h)), &home);
        assert_eq!(got, want, "표기 {home_form} / {file_form}");
    }
    // `..` 성분은 (정규화하지 않고) 거절한다: 기존 규칙. 아무것도 남기지 않는다.
    let home = plain_home("c1safe2-spell-dotdot");
    let h = home.display().to_string();
    let e = snapshot(&home, &[PathBuf::from(format!("{h}/sub/../sub/file.txt"))]).unwrap_err();
    assert_eq!(e.code, "backup-failed", "{e}");
    assert!(!home.join(".dotskills").exists());
}

#[test]
fn needs_link_a_home_reached_through_a_link_gives_the_same_backup_and_writes_nothing_outside() {
    let direct = plain_home("c1safe2-alias-direct");
    let want = exercise(&direct, &direct.join("sub/file.txt"), &direct);
    let real = plain_home("c1safe2-alias-real");
    let root = real.parent().unwrap().to_path_buf();
    write_text(&root.join("decoy/keep.txt"), "건드리지 마\n");
    let alias = root.join("alias");
    if !dir_link(&alias, &real) {
        eprintln!("SKIP(no-dir-symlink-privilege): 이 환경은 폴더 링크를 만들 수 없다");
        return;
    }
    let outside_of_home = |t: &Tree| -> Tree { t.iter().filter(|(k, _)| !k.starts_with("home/")).map(|(k, v)| (k.clone(), v.clone())).collect() };
    let before = outside_of_home(&tree(&root, false));
    let got = exercise(&alias, &alias.join("sub/file.txt"), &real);
    assert_eq!(got, want, "별칭으로 넘겨도 정규 경로와 같은 매니페스트·복원 결과");
    assert_eq!(outside_of_home(&tree(&root, false)), before, "홈 밖(별칭 자신과 이웃 폴더)에는 아무것도 쓰지 않는다");
    assert_eq!(std::fs::read(root.join("decoy/keep.txt")).unwrap(), "건드리지 마\n".as_bytes());
}

#[test]
fn case_only_path_differences_overlap_on_windows() {
    // 유닉스에서는 본문이 비어 통과한다(대소문자만 다른 이름은 다른 이름이다).
    #[cfg(windows)]
    {
        let home = sandbox("c1safe2-case").join("home");
        write_text(&home.join("Area/f.txt"), "x\n");
        if !home.join("area").exists() {
            eprintln!("SKIP(case-sensitive-directory): 이 폴더는 대소문자를 구분한다");
            return;
        }
        // 파일 시스템이 대소문자를 구분하지 않으면 `Area` 와 `area` 는 같은 경로다: 겹침으로 거절하고 중복 기록하지 않는다.
        for (a, b) in [("Area", "area"), ("Area/f.txt", "area"), ("area/f.txt", "AREA/F.TXT")] {
            let e = snapshot(&home, &[home.join(a), home.join(b)]).unwrap_err();
            assert_eq!(e.code, "backup-failed", "{a} / {b}: {e}");
            assert!(!home.join(".dotskills").exists(), "{a} / {b}: 아무것도 남기지 않는다");
        }
        // 백업 저장소 이름도 대소문자를 가리지 않는다.
        let e = snapshot(&home, &[home.join(".DotSkills").join("x")]).unwrap_err();
        assert_eq!(e.code, "backup-failed", "{e}");
        assert!(!home.join(".dotskills").exists());
        assert_eq!(std::fs::read(home.join("Area/f.txt")).unwrap(), "x\n".as_bytes());
    }
}

// ---------------------------------------------------------------- 부류 6: 반복 apply

#[test]
fn a_second_apply_with_no_change_keeps_only_the_first_backup_restorable() {
    let ax = Ax::new("c1safe2-repeat");
    let before = ax.home_tree_wo_state();
    let first = ax.apply(&[]);
    assert_eq!(code(&first), 0, "{}", err(&first));
    let id1 = backup_id_of(&first);
    let after_first = ax.home_tree_wo_state();
    assert_ne!(after_first, before);
    // 두 번째는 변화 0: 백업 줄도 새 백업도 없다.
    let second = ax.apply(&[]);
    assert_eq!(code(&second), 0, "{}", err(&second));
    let l = lines(&second);
    assert!(l.first().is_some_and(|x| x.starts_with("tokens claude ")), "{l:?}");
    assert_eq!(l.last().map(String::as_str), Some("nochange"), "{l:?}");
    assert!(!l.iter().any(|x| x.starts_with("backup ")), "{l:?}");
    assert_eq!(ax.backup_ids(), vec![id1.clone()], "백업은 첫 번째만 있다");
    assert_eq!(ax.home_tree_wo_state(), after_first);
    // 첫 번째 백업이 복원되고 홈이 apply 앞과 같다.
    let r = ax.restore(&id1);
    assert_eq!(code(&r), 0, "{}", err(&r));
    assert_eq!(lines(&r).first().cloned(), Some(format!("restore {id1}")));
    assert_eq!(ax.home_tree_wo_state(), before);
    // 같은 백업을 또 되돌리면 되돌릴 것이 없다는 오류다(`restore-already-done`), 아무것도 안 바뀐다.
    let frozen = ax.home_tree();
    let again = ax.restore(&id1);
    assert_eq!(code(&again), 1);
    assert!(has_error_code(&again, "restore-already-done"), "{}", err(&again));
    assert!(lines(&again).is_empty(), "{:?}", lines(&again));
    assert_eq!(ax.home_tree(), frozen);
    // 복원 뒤 다시 apply 하면 새 백업이 생기고(번호는 이어진다), 옛 백업은 계속 `restore-already-done` 이다.
    let third = ax.apply(&[]);
    assert_eq!(code(&third), 0, "{}", err(&third));
    let id3 = backup_id_of(&third);
    assert!(id3.starts_with("00000002-"), "{id3}");
    let old = ax.restore(&id1);
    assert!(has_error_code(&old, "restore-already-done"), "{}", err(&old));
    let r3 = ax.restore(&id3);
    assert_eq!(code(&r3), 0, "{}", err(&r3));
    assert_eq!(ax.home_tree_wo_state(), before);
}
