// ds11c1 계약 시험 1/2: `apply` 의 백업과 `dotskills apply --restore <id>` (바이트 동일 복원 · 만든 것 제거 · id 검증 · 최신만 · 충돌 거절 · 정션 · 명령줄 규칙).
// 원본 ds11 의 7건을 착지한 현재 흐름(ds11a1~a3)에 맞춰 옮겼고 명령줄 규칙 1건을 더했다.
// 실제 HOME·저장소를 건드리지 않는다. 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]
mod apply_common;
mod common;

use apply_common::*;
use common::*;

fn first_line_is(o: &std::process::Output, want: &str) {
    assert_eq!(lines(o).first().map(String::as_str), Some(want), "{:?}", lines(o));
}

#[test]
fn restore_byte_identical() {
    let ax = Ax::new("c1");
    // 빈 폴더 · 0바이트 파일 · 한글 이름 · 읽기 전용 파일(갱신될 폴더 안)
    let heretic = ax.skills().join("heretic");
    std::fs::create_dir_all(heretic.join("빈 폴더/안쪽")).unwrap();
    write_bytes(&heretic.join("zero"), b"");
    write_text(&heretic.join("한글 파일.txt"), "내용\r\n둘째 줄\n");
    write_bytes(&heretic.join("binary.bin"), &[0, 255, 13, 10, 0, 1]);
    let ro = ax.skills().join("codemap/scripts/old.mjs");
    let original_permissions = std::fs::metadata(&ro).unwrap().permissions();
    let mut perm = original_permissions.clone();
    perm.set_readonly(true);
    std::fs::set_permissions(&ro, perm).unwrap();
    let before = ax.home_tree_wo_state();
    let o = ax.apply(&[]);
    assert_eq!(code(&o), 0, "readonly 파일이 든 폴더도 갱신돼야 한다: {}", err(&o));
    let id = backup_id_of(&o);
    assert_ne!(ax.home_tree_wo_state(), before);
    let r = ax.restore(&id);
    assert_eq!(code(&r), 0, "{}", err(&r));
    let l = lines(&r);
    assert_eq!(l[0], format!("restore {id}"));
    let want: Vec<String> = [
        ".claude/settings.json",
        ".claude/skills-archive",
        ".claude/skills/codemap",
        ".claude/skills/heretic",
        ".claude/skills/synced",
        ".claude/skills/youtube-research",
    ]
    .iter()
    .map(|p| format!("restored {p}"))
    .collect();
    assert_eq!(l[1..].to_vec(), want);
    assert_eq!(ax.home_tree_wo_state(), before, "되돌린 트리가 원래와 바이트까지 같아야 한다");
    assert!(!ax.lock().exists());
    std::fs::set_permissions(&ro, original_permissions).unwrap();
}

#[test]
fn restore_removes_what_apply_created() {
    let ax = Ax::new("c2");
    std::fs::remove_dir_all(ax.skills().join("dual-track")).unwrap(); // 설치(새로 만듦)
    assert!(!ax.archive().exists()); // 보관 폴더도 새로 만듦
    let before = ax.home_tree_wo_state();
    let o = ax.apply(&[]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert!(lines(&o).contains(&"apply install-skill dual-track".to_string()), "{:?}", lines(&o));
    assert!(ax.skills().join("dual-track/SKILL.md").exists());
    let id = backup_id_of(&o);
    assert_eq!(code(&ax.restore(&id)), 0);
    assert_eq!(ax.home_tree_wo_state(), before);
    assert!(!ax.skills().join("dual-track").exists());
    assert!(!ax.archive().exists());
}

#[test]
fn restore_unknown_or_malformed_id() {
    let ax = Ax::new("c3");
    let o = ax.apply(&[]);
    let id = backup_id_of(&o);
    let after_apply = ax.home_tree();
    let bad: Vec<String> = vec![
        "nope".into(),
        "".into(),
        "..".into(),
        "../x".into(),
        "..\\x".into(),
        format!("{id}/.."),
        format!("{id}\\..\\{id}"),
        format!("{id} "),
        format!(" {id}"),
        id.to_lowercase(),
        id.replace("-", "_"),
        "C:\\Windows".into(),
        "00000009-20260101T000000Z".into(), // 형식은 맞지만 없는 백업
        "1-20260101T000000Z".into(),
        "0000000a-20260101T000000Z".into(),
    ];
    for b in bad {
        let r = ax.restore(&b);
        assert_eq!(code(&r), 1, "{b:?}: stdout={} stderr={}", text(&r.stdout), err(&r));
        assert!(has_error_code(&r, "restore-unknown-backup"), "{b:?}: {}", err(&r));
        assert_eq!(ax.home_tree(), after_apply, "{b:?}: 아무것도 바뀌면 안 된다");
    }
}

#[test]
fn restore_only_latest_unrestored() {
    let ax = Ax::new("c4");
    let before0 = ax.home_tree_wo_state();
    let id1 = backup_id_of(&ax.apply(&[]));
    assert!(id1.starts_with("00000001-"), "{id1}");
    // 두 번째 apply 가 할 일을 만든다(목록 밖 스킬 하나).
    skill_at(&ax.skills().join("zzz"), "zzz", "목록 밖", None);
    let mutated = ax.home_tree_wo_state();
    let id2 = backup_id_of(&ax.apply(&[]));
    assert!(id2.starts_with("00000002-"), "{id2}");
    let full = ax.home_tree();
    // 최신이 아닌 것은 거절
    let r = ax.restore(&id1);
    assert_eq!(code(&r), 1);
    assert!(has_error_code(&r, "restore-not-latest"), "{}", err(&r));
    assert_eq!(ax.home_tree(), full);
    // 최신은 된다 → 두 번째 apply 직전 상태
    assert_eq!(code(&ax.restore(&id2)), 0);
    assert_eq!(ax.home_tree_wo_state(), mutated);
    // 같은 백업을 또 되돌리지 않는다(이미 되돌린 백업은 "최신 아님" 보다 "이미 되돌림" 이 먼저다)
    let again = ax.restore(&id2);
    assert_eq!(code(&again), 1);
    assert!(has_error_code(&again, "restore-already-done"), "{}", err(&again));
    // 이제 첫 번째가 최신(되돌리지 않은 것 중) → 된다
    assert_eq!(code(&ax.restore(&id1)), 0);
    let mut want = before0.clone();
    want.insert(".claude/skills/zzz/".into(), vec![]);
    want.insert(".claude/skills/zzz/SKILL.md".into(), std::fs::read(ax.skills().join("zzz/SKILL.md")).unwrap());
    assert_eq!(ax.home_tree_wo_state(), want);
}

#[test]
fn restore_refuses_when_state_changed_after_apply() {
    type Mutate = fn(&Ax);
    let cases: Vec<(&str, Mutate)> = vec![
        ("settings-edited", |ax| {
            let t = ax.settings_text().replace("\"theme\": \"dark\"", "\"theme\": \"light\"");
            write_text(&ax.settings(), &t);
        }),
        ("archived-dir-deleted", |ax| {
            std::fs::remove_dir_all(ax.archive().join("heretic")).unwrap();
        }),
        ("original-location-reoccupied", |ax| {
            write_text(&ax.skills().join("heretic/x.txt"), "다시 생김\n");
        }),
        ("installed-file-edited", |ax| {
            write_text(&ax.skills().join("codemap/scripts/map.mjs"), "// 사용자 수정\n");
        }),
        ("installed-dir-deleted", |ax| {
            std::fs::remove_dir_all(ax.skills().join("codemap")).unwrap();
        }),
    ];
    for (name, mutate) in cases {
        let ax = Ax::new(&format!("c5-{name}"));
        let id = backup_id_of(&ax.apply(&[]));
        mutate(&ax);
        let after = ax.home_tree();
        let r = ax.restore(&id);
        assert_eq!(code(&r), 1, "{name}: {}", text(&r.stdout));
        assert!(has_error_code(&r, "restore-conflict"), "{name}: {}", err(&r));
        assert_eq!(ax.home_tree(), after, "{name}: 거절하면 아무것도 바뀌면 안 된다");
    }
    // 사용자가 수정을 되돌리면 같은 백업으로 복원된다(거절이 백업을 소모하지 않는다).
    let ax = Ax::new("c5-retry");
    let before = ax.home_tree_wo_state();
    let id = backup_id_of(&ax.apply(&[]));
    let applied = ax.settings_text();
    write_text(&ax.settings(), &applied.replace("\"theme\": \"dark\"", "\"theme\": \"light\""));
    assert_eq!(code(&ax.restore(&id)), 1);
    write_text(&ax.settings(), &applied);
    assert_eq!(code(&ax.restore(&id)), 0);
    assert_eq!(ax.home_tree_wo_state(), before);
}

#[test]
fn backup_id_sequence_and_ignored_names() {
    let ax = Ax::new("c6");
    let o = ax.apply(&[]);
    let id1 = backup_id_of(&o);
    assert!(is_backup_id(&id1) && id1.starts_with("00000001-"), "{id1}");
    // 시퀀스는 폴더 이름의 앞 8자리 최댓값 + 1. 형식이 아닌 이름은 무시한다.
    std::fs::create_dir_all(ax.backups().join("00000007-20200101T000000Z")).unwrap();
    std::fs::create_dir_all(ax.backups().join("junk")).unwrap();
    std::fs::create_dir_all(ax.backups().join("00000099-20200101T000000")).unwrap(); // 끝 Z 없음 → 형식 아님
    skill_at(&ax.skills().join("zzz"), "zzz", "목록 밖", None);
    let id2 = backup_id_of(&ax.apply(&[]));
    assert!(is_backup_id(&id2) && id2.starts_with("00000008-"), "{id2}");
    skill_at(&ax.skills().join("zzz"), "zzz", "목록 밖", None);
    let id3 = backup_id_of(&ax.apply(&[]));
    assert!(id3.starts_with("00000009-"), "{id3}");
    assert!(id1 < id2 && id2 < id3);
    // 변화 0 인 실행과 dry-run 은 백업을 만들지 않는다.
    let n = ax.backup_ids().len();
    assert_eq!(code(&ax.apply(&[])), 0);
    assert_eq!(code(&ax.apply(&["--dry-run"])), 0);
    assert_eq!(ax.backup_ids().len(), n);
    first_line_is(&ax.apply(&[]), &format!("tokens claude {}", dotskills::host::claude_apply::skill_list_tokens(&ax.skills())));
}

#[cfg(windows)]
#[test]
fn restore_junction_moves_back_and_target_stays() {
    let ax = Ax::new("c7");
    let target = ax.root.join("outside/linked-target");
    skill_at(&target, "linked", "바깥", None);
    write_text(&target.join("f.txt"), "바깥 파일\n");
    mk_junction(&ax.skills().join("linked"), &target);
    let target_before = tree(&target, false);
    let before = ax.home_tree_wo_state();
    let id = backup_id_of(&ax.apply(&[]));
    assert_eq!(code(&ax.restore(&id)), 0);
    assert_eq!(ax.home_tree_wo_state(), before, "정션이 원래 자리에 정션으로 돌아와야 한다");
    assert!(before.contains_key(".claude/skills/linked@"));
    assert_eq!(tree(&target, false), target_before, "링크 대상 내용이 바뀌었다");
    assert!(!ax.archive().exists());
}

#[test]
fn restore_command_line_rules() {
    let ax = Ax::new("c8");
    let id_owned = backup_id_of(&ax.apply(&[]));
    let id: &str = id_owned.as_str();
    let after = ax.home_tree();
    let home: &str = ax.home.to_str().unwrap();
    let repo: &str = ax.repo.to_str().unwrap();
    let cases: Vec<(&str, Vec<&str>)> = vec![
        ("값 없음", vec!["apply", "--restore"]),
        ("값이 -- 로 시작", vec!["apply", "--restore", "--home", home]),
        ("--restore 두 번", vec!["apply", "--restore", id, "--restore", id, "--home", home]),
        ("--dry-run 과 함께", vec!["apply", "--restore", id, "--dry-run", "--home", home]),
        ("--repo 와 함께", vec!["apply", "--restore", id, "--repo", repo, "--home", home]),
        ("--host 와 함께", vec!["apply", "--restore", id, "--host", "claude", "--home", home]),
        ("--local 과 함께", vec!["apply", "--restore", id, "--local", "x.json", "--home", home]),
        ("--now 와 함께", vec!["apply", "--restore", id, "--now", "2026-11-08T12:00:00Z", "--home", home]),
        ("위치 인자", vec!["apply", "--restore", id, "extra", "--home", home]),
        ("--home 두 번", vec!["apply", "--restore", id, "--home", home, "--home", home]),
    ];
    for (name, args) in cases {
        let o = ax.raw(&args);
        assert_eq!(code(&o), 2, "{name}: stdout={} stderr={}", text(&o.stdout), err(&o));
        assert!(has_error_code(&o, "usage"), "{name}: {}", err(&o));
        assert!(o.stdout.is_empty(), "{name}: 사용 오류는 stdout 이 비어 있다: {}", text(&o.stdout));
        assert_eq!(ax.home_tree(), after, "{name}: 아무것도 바뀌면 안 된다");
    }
    // 홈이 없으면(--home 을 안 주면 환경 변수 홈은 존재하지 않는 미끼 폴더) home-missing(2), 아무것도 만들지 않는다.
    let o = ax.raw(&["apply", "--restore", id]);
    assert_eq!(code(&o), 2, "{}", err(&o));
    assert!(has_error_code(&o, "home-missing"), "{}", err(&o));
    assert!(!ax.root.join("decoy-home").exists());
    let nope = ax.root.join("nope");
    let o = ax.raw(&["apply", "--restore", id, "--home", nope.to_str().unwrap()]);
    assert_eq!(code(&o), 2, "{}", err(&o));
    assert!(has_error_code(&o, "home-missing"), "{}", err(&o));
    assert_eq!(ax.home_tree(), after);
    // 올바른 호출은 정본(--repo)이 없어도 된다: 저장소를 읽지 않는다.
    std::fs::remove_file(ax.repo.join("active.json")).unwrap();
    let o = ax.raw(&["apply", "--restore", id, "--home", home]);
    assert_eq!(code(&o), 0, "{}", err(&o));
    assert_eq!(lines(&o)[0], format!("restore {id}"));
}
