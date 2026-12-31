//! `tmp-clean --auto` 가 `<DOTSKILLS_HOME>/state` 의 끝난 세션 파일만 지우는지 본다.
mod tmpclean_common;

use std::fs;
use std::path::{Path, PathBuf};
use tmpclean_common::*;

const SESSION: &str = "0a1b2c3d-1111-4222-8333-444455556666";

fn put(b: &Box3, rel: &str, days: u64) -> PathBuf {
    let file = b.home.join("state").join(rel);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(&file, "{}").unwrap();
    set_mtime(&file, ago(days * DAY));
    file
}

fn clean(b: &Box3, env: &[(&str, &str)]) {
    let root = b.root.to_string_lossy().into_owned();
    let mut envs = vec![("ACCEPT_TMP", root.as_str())];
    envs.extend_from_slice(env);
    let o = b.run_env(&["--auto", "--now", NOW], &envs);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(out(&o).is_empty(), "조용히 끝난다: {}", out(&o));
}

#[test]
fn expired_session_files_go_and_everything_else_stays() {
    let b = box3("ttl1");
    let expired = [
        put(&b, &format!("any-plugin/{SESSION}.json"), 8),
        put(&b, &format!("any-plugin/{SESSION}.decision.json"), 8),
        put(&b, "any-plugin/ses_d354ba401ffezHUS5RtDftJDkv.json", 8),
        put(&b, "decision-memory/sessions/001b5e0ff933fa7e.json", 8),
        put(&b, "decision-memory/checks/001b5e0ff933fa7e.json", 8),
        put(&b, "decision-read/repo-12345678/aa.json", 8),
        put(&b, "decision-read/default/aa.json", 8),
        put(&b, "grok-context/16622f4c29408f0a22888fd5.json", 8),
    ];
    let kept = [
        // 지금 쓰는 세션
        put(&b, "any-plugin/active/0a1b2c3d-1111-4222-8333-444455558888.json", 30),
        put(&b, "any-plugin/0a1b2c3d-1111-4222-8333-444455557777.json", 6),
        put(&b, "decision-memory/sessions/11b5e0ff933fa7e0.json", 6),
        put(&b, "decision-read/repo-12345678/bb.json", 6),
        // 세션이 아닌 상태
        put(&b, "install-manifest.json", 400),
        put(&b, "local.json", 400),
        put(&b, "context/context.db", 400),
        put(&b, "decision-memory/last-backup/repo-12345678.json", 400),
        put(&b, "tier-records/12448f26d2c8.json", 400),
        put(&b, "review-plan/00da9f6df378b758f6c7e102339ae712.json", 400),
        put(&b, "disabled/2026-01-01T00-00-00-000Z/settings.json", 400),
        put(&b, &format!("disabled/{SESSION}.txt"), 400),
        put(&b, &format!("migrations/x/{SESSION}.json"), 400),
    ];
    clean(&b, &[]);
    for file in &expired {
        assert!(!file.exists(), "남음: {}", file.display());
    }
    for file in &kept {
        assert!(file.exists(), "지워짐: {}", file.display());
    }
}

#[test]
fn cleanup_waits_for_the_cooldown_and_honours_the_off_switch() {
    let b = box3("ttl2");
    let old = put(&b, &format!("p/{SESSION}.json"), 8);
    let o = b.run_env(&["--auto", "--dry-run", "--now", NOW], &[]);
    assert!(code(&o) == 0 && old.exists(), "미리 보기는 지우지 않는다");
    clean(&b, &[("DOTSKILLS_TMP_CLEAN", "0")]);
    assert!(old.exists(), "끄면 아무것도 지우지 않는다");
    fs::write(b.state_file(), format!(r#"{{"lastRun":"{NOW}"}}"#)).unwrap();
    clean(&b, &[("DOTSKILLS_TMP_CLEAN_DISK_PERCENT", "100")]);
    assert!(old.exists(), "쿨다운 안에는 폴더를 훑지 않는다");
    fs::remove_file(b.state_file()).unwrap();
    clean(&b, &[]);
    assert!(!old.exists());
}

#[test]
fn the_ttl_can_be_changed_and_bad_values_fall_back_to_seven_days() {
    let b = box3("ttl3");
    let (six, eight) = (put(&b, "grok-context/a.json", 6), put(&b, "grok-context/b.json", 8));
    clean(&b, &[("DOTSKILLS_STATE_TTL_DAYS", "30")]);
    assert!(six.exists() && eight.exists());
    fs::remove_file(b.state_file()).unwrap();
    clean(&b, &[("DOTSKILLS_STATE_TTL_DAYS", "0")]);
    assert!(six.exists() && !eight.exists());
}

/// 폴더 연결(Windows 는 정션)을 만든다.
fn link_dir(link: &Path, target: &Path) {
    fs::create_dir_all(link.parent().unwrap()).unwrap();
    // mklink 은 / 를 옵션으로 읽는다.
    #[cfg(windows)]
    let native = |path: &Path| path.to_string_lossy().replace('/', "\\");
    #[cfg(windows)]
    let made = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(native(link)).arg(native(target)).output().unwrap().status.success();
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(target, link).is_ok();
    assert!(made);
}

/// 연결을 따라가면 state 밖의 파일이 지워진다. 이름이 정해진 폴더와 그 부모, state 자신도 마찬가지다.
#[test]
fn linked_folders_are_not_followed() {
    for (i, (link, inside)) in [
        ("state/linked", ""),
        ("state/decision-memory/sessions", ""),
        ("state/decision-memory/checks", ""),
        ("state/decision-memory", "sessions"),
        ("state/grok-context", ""),
        ("state/review-tier-cache", ""),
        ("state/decision-read", "project"),
        ("state/decision-read/project", ""),
        ("state", "grok-context"),
    ]
    .into_iter()
    .enumerate()
    {
        let b = box3(&format!("ttl4-{i}"));
        let outside = b.base.join("outside");
        let target = outside.join(inside).join(format!("{SESSION}.json"));
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&target, "{}").unwrap();
        set_mtime(&target, ago(30 * DAY));
        link_dir(&b.home.join(link), &outside);
        clean(&b, &[]);
        assert!(target.exists(), "연결 밖의 파일이 지워짐: {link}");
    }
}

/// 한 플러그인에라도 최근 활동·잠금·활성 표시가 있는 세션은, 다른 플러그인에 둔 오래된 파일도 남긴다.
#[test]
fn every_file_of_an_active_session_stays() {
    // 결정 기억은 세션 ID 의 해시(앞 16자, 영수증은 전체)를 이름으로 쓴다.
    let hash = {
        use sha2::{Digest, Sha256};
        Sha256::digest(SESSION).iter().map(|b| format!("{b:02x}")).collect::<String>()
    };
    let signals = [
        (format!("other/{SESSION}.json"), 1),
        (format!("other/{SESSION}.log"), 1),
        (format!("other/{SESSION}.json.lock"), 30),
        (format!("other/{SESSION}.lock"), 30),
        (format!("other/active/{SESSION}.json"), 30),
        (format!("decision-memory/sessions/{}.json", &hash[..16]), 1),
        (format!("decision-read/repo-1/{hash}.json"), 1),
    ];
    for (i, (signal, days)) in signals.iter().enumerate() {
        let b = box3(&format!("ttl5-{i}"));
        put(&b, signal, *days);
        let old = [
            put(&b, &format!("any-plugin/{SESSION}.json"), 30),
            put(&b, &format!("any-plugin/{SESSION}.decision.json"), 30),
            put(&b, &format!("decision-memory/sessions/{}.json.x.tmp", &hash[..16]), 30),
            put(&b, &format!("decision-read/repo-2/{hash}.json"), 30),
        ];
        let ended = put(&b, "any-plugin/0a1b2c3d-1111-4222-8333-444455557777.json", 30);
        clean(&b, &[]);
        for file in &old {
            assert!(file.exists(), "{signal}: 지워짐 {}", file.display());
        }
        assert!(!ended.exists(), "{signal}: 끝난 세션은 지운다");
    }
}

/// 세션 ID 의 모양이 달라도 활성 표시가 있으면, 해시로 이름 지은 결정 기억·영수증·Grok 대기 글을 남긴다.
#[test]
fn an_active_marker_protects_hashed_files_of_any_session_id() {
    use sha2::{Digest, Sha256};
    let hash = |id: &str| Sha256::digest(id).iter().map(|b| format!("{b:02x}")).collect::<String>();
    for (i, (session, marker)) in [
        (SESSION, format!("p/active/{SESSION}")),
        (SESSION, format!("active/{SESSION}.json")),
        ("thread-7", "p/active/thread-7".into()),
        ("thread-7", "p/active/thread-7.json".into()),
        ("conv.2026.7", "p/active/conv.2026.7".into()),
        ("conv.2026.7", "p/active/conv.2026.7.json".into()),
        ("conv.2026.7", "p/conv.2026.7.lock".into()),
    ]
    .into_iter()
    .enumerate()
    {
        let b = box3(&format!("ttl6-{i}"));
        put(&b, &marker, 30);
        let files = |id: &str| {
            let hash = hash(id);
            [
                put(&b, &format!("decision-memory/sessions/{}.json", &hash[..16]), 30),
                put(&b, &format!("decision-read/repo-1/{hash}.json"), 30),
                put(&b, &format!("grok-context/{}.0123456789abcdef01234567.json", &hash[..16]), 30),
            ]
        };
        let (kept, ended) = (files(session), files("ended-session"));
        clean(&b, &[]);
        for file in &kept {
            assert!(file.exists(), "{marker}: 지워짐 {}", file.display());
        }
        for file in &ended {
            assert!(!file.exists(), "{marker}: 남음 {}", file.display());
        }
    }
}

/// 실측용: 세션 파일 37,801개. cargo test --release --test tmpclean_state_ttl -- --ignored --nocapture
#[test]
#[ignore]
fn measure_a_large_state_folder() {
    let b = box3("ttlbig");
    let dir = b.home.join("state").join("p");
    fs::create_dir_all(&dir).unwrap();
    for i in 0..37_801u32 {
        let file = dir.join(format!("{i:08x}-1111-4222-8333-444455556666.json"));
        fs::write(&file, "{}").unwrap();
        set_mtime(&file, ago(if i % 20 == 0 { DAY } else { 8 * DAY }));
    }
    let count = || fs::read_dir(&dir).unwrap().count();
    let before = count();
    let at = std::time::Instant::now();
    clean(&b, &[]);
    println!("state files: {before} -> {} in {:?}", count(), at.elapsed());
    let at = std::time::Instant::now();
    clean(&b, &[("DOTSKILLS_TMP_CLEAN_DISK_PERCENT", "100")]);
    println!("second run inside the cooldown: {:?}", at.elapsed());
}
