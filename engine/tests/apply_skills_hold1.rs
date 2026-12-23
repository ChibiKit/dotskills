// ds11a2 계약 시험 보충(1회차 검수 반례): 되돌림이 실패해도 옛 폴더의 유일한 사본을 지우지 않는다, 공개 항목의 doc 주석이 계약대로 붙어 있다.
// 기존 apply_skills_fs.rs · apply_skills_run.rs · skills_common 은 그대로이고, 이 파일은 공용 도구를 가져다 쓰기만 한다.
// 임시 폴더는 `target/tmp` 아래뿐이고 환경 변수를 읽거나 바꾸지 않는다. 구현 과제는 이 파일을 고칠 수 없다.
// unix 주입 변경(4회차): 옛 방식(설치 폴더 안 하위 폴더 0o555)은 remove_owned 가 권한을 풀고 지워 되돌림이 성공해 버렸다.
// 이제 목적지 부모(스킬 루트)의 쓰기를 막아 목적지 삭제가 실제로 EACCES 로 실패하게 하고, 주입이 듣는지 시험 안에서 확인한다.
mod common;
mod skills_common;

use dotskills::host::claude_apply::skills::*;
use skills_common::*;
use std::cell::RefCell;
use std::io;
use std::path::{Path, PathBuf};

/// 새 목적지 안의 파일 하나(Windows)를 잡거나 목적지 부모 폴더(unix)의 쓰기를 막아 목적지 삭제가 실패하게 한다.
#[cfg(windows)]
struct Hold(#[allow(dead_code)] std::fs::File);

#[cfg(windows)]
fn hold(dest: &Path) -> Option<Hold> {
    use std::os::windows::fs::OpenOptionsExt;
    let f = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(dest.join("SKILL.md"))
        .expect("독점으로 열기");
    Some(Hold(f))
}

#[cfg(windows)]
impl Hold {
    fn release(self) {}
}

#[cfg(unix)]
struct Hold(PathBuf);

#[cfg(unix)]
fn hold(dest: &Path) -> Option<Hold> {
    use std::os::unix::fs::PermissionsExt;
    // 목적지의 부모(스킬 루트) 쓰기를 막는다: 자식 삭제에는 부모의 쓰기 권한이 필요하고 구현의 remove_owned 는 부모를 chmod 하지 않는다.
    let d = dest.parent().expect("목적지의 부모").to_path_buf();
    std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o555)).expect("chmod 555");
    // 주입이 실제로 듣는지 확인한다(안 들으면 실패한다 — 건너뛰지 않는다; root 는 호출 전에 건너뛴다).
    let k = std::fs::create_dir(d.join(".hold-probe")).expect_err("부모 쓰기 차단이 듣지 않는다").kind();
    assert_eq!(k, io::ErrorKind::PermissionDenied, "부모 쓰기 차단 주입의 오류 종류");
    Some(Hold(d))
}

#[cfg(unix)]
impl Hold {
    fn release(self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
    }
}

/// unix 에서 root 이면 권한 검사가 듣지 않으므로 건너뛴다(그 밖의 환경은 건너뛰지 않는다).
fn skip_unix_root() -> bool {
    #[cfg(unix)]
    {
        let o = std::process::Command::new("id").arg("-u").output().expect("id -u");
        String::from_utf8_lossy(&o.stdout).trim() == "0"
    }
    #[cfg(not(unix))]
    {
        false
    }
}

/// 읽기 전용 속성·쓰기 금지 폴더까지 풀고 지운다(시험 정리용; 실패해도 무시).
fn force_remove(p: &Path) {
    fn unlock(p: &Path) {
        let Ok(md) = std::fs::symlink_metadata(p) else { return };
        if md.file_type().is_symlink() {
            return;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o755));
        }
        if md.is_dir() {
            if let Ok(rd) = std::fs::read_dir(p) {
                for e in rd.flatten() {
                    unlock(&e.path());
                }
            }
        } else {
            #[allow(clippy::permissions_set_readonly_false)]
            {
                let mut perm = md.permissions();
                perm.set_readonly(false);
                let _ = std::fs::set_permissions(p, perm);
            }
        }
    }
    unlock(p);
    let _ = std::fs::remove_dir_all(p);
}

/// `<home>/.claude` 바로 아래 `.dotskills-tmp-` 로 시작하는 항목들.
fn tmp_dirs(fx: &Fx) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(fx.claude()) else { return vec![] };
    let mut v: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with(".dotskills-tmp-"))
        .collect();
    v.sort();
    v
}

fn norm(s: &str) -> String {
    s.replace('\\', "/")
}

/// 갱신 1건만 계획되는 홈(보관 대상 스킬을 모두 치운다).
fn update_only_fx(tag: &str) -> Fx {
    let fx = Fx::new(tag);
    for f in ["heretic", "youtube-research", "synced"] {
        force_remove(&fx.skills().join(f));
    }
    let plan = fx.plan_ok();
    assert_eq!(plan.actions, vec!["update-skill codemap".to_owned()], "시험 준비: 갱신 1건만 있어야 한다");
    fx
}

/// 되돌림이 실패한 오류가 임시 폴더를 가리키고, 그 안 `backup-*` 에 옛 트리가 바이트 그대로 남아 있는지 본다.
fn assert_old_folder_kept(fx: &Fx, err: &dotskills::host::claude_apply::ApplyError, old: &Tree) {
    assert_eq!(err.code, "apply-failed", "{err}");
    let tmps = tmp_dirs(fx);
    assert!(!tmps.is_empty(), "되돌림이 실패했는데 임시 폴더가 지워졌다: 옛 폴더의 유일한 사본이 사라졌다");
    let msg = norm(&err.message);
    assert!(msg.contains("rollback"), "메시지에 되돌림 실패가 드러나야 한다: {}", err.message);
    assert!(msg.contains(".dotskills-tmp-"), "메시지에 임시 폴더 경로가 없다: {}", err.message);
    assert!(
        tmps.iter().any(|t| msg.contains(&norm(&t.to_string_lossy()))),
        "메시지의 임시 폴더 경로가 실제 남은 폴더와 다르다: {} / {:?}",
        err.message,
        tmps
    );
    let mut found = false;
    for t in &tmps {
        let Ok(rd) = std::fs::read_dir(t) else { continue };
        for e in rd.flatten() {
            if e.file_name().to_string_lossy().starts_with("backup-") && tree(&e.path()) == *old {
                found = true;
            }
        }
    }
    assert!(found, "임시 폴더 안 backup-* 에 옛 비교 트리가 바이트 그대로 남아 있어야 한다: {tmps:?}");
}

#[test]
fn rollback_failure_in_run_keeps_old_folder_backup() {
    if skip_unix_root() {
        return;
    }
    let fx = update_only_fx("hold1-run");
    let old = tree(&fx.skills().join("codemap"));
    let plan = fx.plan_ok();
    let slot: RefCell<Option<Hold>> = RefCell::new(None);
    let fp = |p: &str, path: &Path| -> io::Result<()> {
        if p == "after-update" {
            *slot.borrow_mut() = hold(path);
            return Err(io::Error::other("주입된 실패"));
        }
        Ok(())
    };
    let res = run_plan(&plan, Some(&fp));
    let err = res.unwrap_err();
    assert_old_folder_kept(&fx, &err, &old);
    if let Some(h) = slot.borrow_mut().take() {
        h.release();
    }
    for t in tmp_dirs(&fx) {
        force_remove(&t);
    }
}

#[test]
fn rollback_failure_after_success_keeps_old_folder_backup() {
    if skip_unix_root() {
        return;
    }
    let fx = update_only_fx("hold1-after");
    let old = tree(&fx.skills().join("codemap"));
    let run = run_plan(&fx.plan_ok(), None).unwrap();
    let h = hold(&fx.skills().join("codemap"));
    let res = rollback(run);
    let err = res.unwrap_err();
    assert_old_folder_kept(&fx, &err, &old);
    if let Some(h) = h {
        h.release();
    }
    for t in tmp_dirs(&fx) {
        force_remove(&t);
    }
}

#[test]
fn clean_rollback_still_leaves_no_temp_items() {
    let fx = update_only_fx("hold1-clean");
    let (before, ro) = (fx.home_tree(), readonly_set(&fx.home));
    let run = run_plan(&fx.plan_ok(), None).unwrap();
    assert_ne!(fx.home_tree(), before, "실행은 홈을 바꾼다");
    rollback(run).unwrap();
    assert!(tmp_dirs(&fx).is_empty(), "되돌림이 모두 성공하면 임시 폴더가 없다");
    assert_no_tmp_leftovers(&fx.home);
    assert_eq!(fx.home_tree(), before, "홈이 실행 전과 바이트 동일");
    assert_eq!(readonly_set(&fx.home), ro);
}

#[test]
fn archive_rollback_failure_keeps_archived_folder() {
    let fx = Fx::new("hold1-arch");
    // 보관 1건만 계획되게: 다른 보관 대상을 치우고 codemap 을 소스와 같게 맞춘다.
    for f in ["youtube-research", "synced"] {
        force_remove(&fx.skills().join(f));
    }
    let cm = fx.skills().join("codemap");
    force_remove(&cm);
    for (rel, bytes) in fixture_source_files(&fx.repo_tree(), "codemap") {
        write_bytes(&cm.join(rel), &bytes);
    }
    let plan = fx.plan_ok();
    assert_eq!(plan.actions, vec!["archive-skill heretic".to_owned()], "시험 준비: 보관 1건만 있어야 한다");
    let heretic = tree(&fx.skills().join("heretic"));
    let run = run_plan(&plan, None).unwrap();
    let archived = fx.archive().join("heretic");
    assert_eq!(tree(&archived), heretic, "보관된 폴더 내용");
    // 원래 자리를 내용이 있는 폴더가 차지하면(남이 끼어든 경우) 보관 목적지에서 원래 자리로 옮기는 rename 이 어느 OS 에서나 막힌다.
    write_text(&fx.skills().join("heretic").join("끼어든 파일.txt"), "원래 자리를 차지한 폴더");
    let err = rollback(run).unwrap_err();
    assert_eq!(err.code, "apply-failed", "{err}");
    assert_eq!(tree(&archived), heretic, "보관된 폴더가 그대로 남아 내용 바이트 동일해야 한다(지워지지 않음)");
    let msg = norm(&err.message);
    assert!(
        msg.contains("skills-archive/heretic") || msg.contains("skills/heretic"),
        "되돌리지 못한 항목의 경로가 메시지에 있어야 한다: {}",
        err.message
    );
}

/// 항목 줄 바로 위의 `///` 줄들(속성 줄 `#[...]` 은 건너뛴다)을 위에서 아래 순서로 이은 글. 없으면 빈 글.
fn doc_above(lines: &[&str], idx: usize) -> String {
    let mut j = idx;
    while j > 0 && lines[j - 1].trim_start().starts_with("#[") {
        j -= 1;
    }
    let mut docs = vec![];
    while j > 0 && lines[j - 1].trim_start().starts_with("///") {
        docs.push(lines[j - 1].trim_start());
        j -= 1;
    }
    docs.reverse();
    docs.join("\n")
}

fn has_hangul(s: &str) -> bool {
    s.chars().any(|c| ('가'..='힣').contains(&c))
}

#[test]
fn skills_source_doc_comments_are_intact() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/host/claude_apply/skills.rs");
    let src = std::fs::read_to_string(path).unwrap();
    let lines: Vec<&str> = src.lines().collect();
    // ① 주석 줄에 깨진 글자(`?` 연속)가 없다(코드의 `x??` 는 합법이므로 주석 줄만 본다).
    for (i, l) in lines.iter().enumerate() {
        if l.trim_start().starts_with("//") {
            assert!(!l.contains("??"), "{}번째 줄에 `??` 가 있다(깨진 주석): {l}", i + 1);
        }
    }
    // ② 모든 공개 항목 바로 위에 `///` 가 있다.
    let kinds = ["pub fn ", "pub type ", "pub const ", "pub struct ", "pub enum "];
    let mut docs_of = std::collections::BTreeMap::new();
    for (i, l) in lines.iter().enumerate() {
        let t = l.trim_start();
        if !kinds.iter().any(|k| t.starts_with(k)) {
            continue;
        }
        let doc = doc_above(&lines, i);
        assert!(!doc.is_empty(), "{}번째 줄 공개 항목에 doc 주석이 없다: {t}", i + 1);
        docs_of.insert(t.to_owned(), doc);
    }
    let doc_of = |head: &str| -> String {
        docs_of
            .iter()
            .find(|(k, _)| k.starts_with(head))
            .map(|(_, d)| d.clone())
            .unwrap_or_else(|| panic!("`{head}` 항목을 찾지 못했다"))
    };
    // ③ 올바른 함수에 올바른 doc 이 붙어 있다.
    let cv = doc_of("pub fn compare_versions");
    assert!(cv.contains("마디"), "compare_versions 의 doc 에 `마디` 가 없다: {cv}");
    let ps = doc_of("pub fn plan_skills");
    assert!(ps.contains("쓰기 전 계획"), "plan_skills 의 doc 에 `쓰기 전 계획` 이 없다: {ps}");
    let rp = doc_of("pub fn run_plan");
    assert!(rp.contains("계획을 실행한다"), "run_plan 의 doc 에 `계획을 실행한다` 가 없다: {rp}");
    // ④ 한글 doc.
    for head in ["pub fn run_plan", "pub type Failpoint", "pub fn commit", "pub fn rollback"] {
        let d = doc_of(head);
        assert!(has_hangul(&d), "`{head}` 의 doc 에 한글이 없다: {d}");
    }
}
