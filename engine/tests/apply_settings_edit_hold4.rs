// ds11a1m 반례 보충 2회차(GPT 70-D 반려 P2): 쓰는 동안 임시 파일 노출.
// `write_settings_atomic` 이 만든 임시 파일(`.dotskills-*.tmp`)은 생성되는 순간부터 그룹·기타 비트도 특수 비트도 없어야 한다
// (umask 가 000·022 여도 마찬가지). 원본 모드는 쓰기·동기화 뒤에 복원된다. unix 전용.
// 시험 함수는 하나다: umask 는 프로세스 전체 상태라 조합을 순차로 돌려야 하고, 이 파일은 자기 프로세스에서만 돈다.
// 방식: 쓰기 스레드가 96 MiB 를 쓰는 동안 시험 본문이 폴더를 쉬지 않고 훑어 임시 파일의 모드를 기록한다.
// `target/tmp` 아래 임시 폴더만 쓴다. 구현 과제는 이 파일을 고칠 수 없다.
#![cfg(unix)]
mod settings_edit_common;

use dotskills::host::claude_apply::settings_edit::write_settings_atomic;
use settings_edit_common::*;
use std::collections::BTreeMap;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

unsafe extern "C" {
    fn umask(mask: u32) -> u32;
}

/// umask 를 바꾸고 버려질 때(패닉 포함) 원래 값으로 되돌린다.
struct UmaskGuard {
    original: u32,
}

impl UmaskGuard {
    fn new() -> UmaskGuard {
        // SAFETY: umask 는 인자 하나를 받는 libc 함수이고 실패하지 않는다.
        let original = unsafe { umask(0o022) } & 0o777;
        UmaskGuard { original }
    }
    fn set(&self, mask: u32) {
        // SAFETY: 위와 같다.
        unsafe { umask(mask) };
    }
}

impl Drop for UmaskGuard {
    fn drop(&mut self) {
        // SAFETY: 위와 같다.
        unsafe { umask(self.original) };
    }
}

fn mode_of(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & 0o7777
}

fn set_mode(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    assert_eq!(mode_of(path), mode, "시험 준비 실패: {mode:o} 로 바꾸지 못했다");
}

/// 폴더를 한 번 훑어 임시 파일(`.dotskills-*.tmp`)의 모드를 센다. 훑는 사이에 사라진 항목은 무시한다.
fn scan_temp_modes(dir: &Path, seen: &mut BTreeMap<u32, u64>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(".dotskills-") && name.ends_with(".tmp") {
            if let Ok(meta) = std::fs::symlink_metadata(entry.path()) {
                *seen.entry(meta.permissions().mode() & 0o7777).or_insert(0) += 1;
            }
        }
    }
}

#[test]
fn temp_file_is_never_wider_than_owner_rw_while_writing_under_every_umask() {
    let umask_guard = UmaskGuard::new();
    let root = sandbox("hold4-temp-mode");
    let new_bytes: Vec<u8> = vec![b'x'; 96 * 1024 * 1024];
    let mut failures = Vec::new();

    for mask in [0o000u32, 0o022, 0o077] {
        for mode in [0o600u32, 0o640, 0o644] {
            let tag = format!("umask {mask:03o} / 원본 {mode:o}");
            umask_guard.set(mask);
            let dir = root.join(format!("u{mask:03o}-m{mode:o}"));
            std::fs::create_dir(&dir).unwrap();
            set_mode(&dir, 0o755);
            let path = dir.join("settings.json");
            std::fs::write(&path, b"{\"a\": 1}").unwrap();
            set_mode(&path, mode);

            let mut seen: BTreeMap<u32, u64> = BTreeMap::new();
            let outcome = std::thread::scope(|scope| {
                let writer = scope.spawn(|| write_settings_atomic(&path, &new_bytes));
                // 쓰기 스레드가 시작되자마자 쉬지 않고 훑는다. 끝난 뒤 한 번 더 훑어 마지막 순간도 본다.
                while !writer.is_finished() {
                    scan_temp_modes(&dir, &mut seen);
                }
                scan_temp_modes(&dir, &mut seen);
                writer.join().expect("쓰기 스레드가 패닉했다")
            });

            // ① 임시 파일을 한 번도 못 봤다면 관찰 실패다(통과로 착각하지 않는다).
            if seen.is_empty() {
                failures.push(format!("[{tag}] 쓰는 동안 임시 파일을 한 번도 보지 못했다(관찰 실패)"));
            }
            // ② 본 모든 모드는 원본 모드가 가진 비트와 소유자 읽기·쓰기 비트(0600)만 가질 수 있다.
            //    (쓰기·동기화 뒤 교체 직전에 임시 파일에 원본 모드를 적용하는 것은 정상이다 — 원본보다 넓어지는 순간이 결함이다.)
            for (seen_mode, count) in &seen {
                if seen_mode & !(mode | 0o600) != 0 {
                    failures.push(format!("[{tag}] 임시 파일이 {seen_mode:o} 모드로 노출됐다(원본 {mode:o}보다 넓음, {count}번 관찰)"));
                }
            }
            // ③ 결과: 쓰기 성공, 원본 모드 복원, 새 내용, 임시 이름 잔존 없음.
            match outcome {
                Ok(true) => {}
                other => failures.push(format!("[{tag}] 반환값이 Ok(true) 가 아니다: {other:?}")),
            }
            let after = mode_of(&path);
            if after != mode {
                failures.push(format!("[{tag}] 쓴 뒤 모드가 {mode:o} 에서 {after:o} 로 바뀌었다"));
            }
            if std::fs::read(&path).unwrap() != new_bytes {
                failures.push(format!("[{tag}] 쓴 뒤 내용이 새 바이트와 다르다"));
            }
            let names = names_in(&dir);
            if names != vec!["settings.json".to_owned()] {
                failures.push(format!("[{tag}] 폴더에 다른 이름이 남았다: {names:?}"));
            }
            // 다음 조합 전에 디스크를 비운다.
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
    drop(umask_guard);
    assert!(failures.is_empty(), "{}건 실패:\n{}", failures.len(), failures.join("\n"));
}
