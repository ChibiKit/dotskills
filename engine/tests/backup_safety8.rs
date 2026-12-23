// bkp 계약 시험(ds11c1r 대체 과제 bkp1·bkp2 의 공통 계약, 유닉스 전용). 기존 시험·구조 시험·공용 도구는 한 줄도 바꾸지 않았다.
//
// 근거: `.dualtrack/ds11c1r/redesign-1110.md` §2 상태 표의 칸. 표의 "고정한 시험" 이 없던 칸마다 셀 하나(시험 하나)를 둔다.
// 셀 이름의 머리: `cell_c*` = 완료(completed) 경로 · `cell_a*` = 진행 중(active) 경로 · `cell_p*` = 대기(아직 손대지 않은) 경로.
//   C3  완료 폴더 안의 무관한 하위 파일이 읽히지 않아도(0000) 남은 복원을 막지 않는다.
//   C4  C3 인데 그 폴더 안에 "되돌아온 링크"(S4)가 있어 링크 자리를 근거로 읽어야 하는 경우. 링크 자리는 읽히므로 사람 손 없이 끝난다.
//   C7  (범위 선언) 링크 자리까지의 폴더가 탐색 불가(0000)면 근거를 못 읽는다 → `restore-conflict`, 홈 불변, 풀면 같은 id 로 완료.
//   A4  진행 중 폴더가 지우다 만 / 만들다 만 모양이어도 이어서 끝난다.
//   A5  진행 중 폴더의 내용이 옛 상태와 같고 권한만 다르면 권한까지 되돌려 끝난다.
//   A6  진행 중 폴더 안 0500 하위 폴더에 링크가 이미 되돌아와 있고 최상위 임시 모드가 0700 이다(5회차 반려 101-D 2번) → 사람 손 없이 끝나고 모드가 원복된다.
//   A7  A6 인데 내용도 덜 만들어진 경우.
//   A9  (범위 선언) 진행 중 경로가 읽히지 않으면(사용자 변경·잠금) `restore-failed`, 홈 불변, 풀면 같은 id 로 완료.
//   P5  대기 항목 폴더가 쓰기 불가(0500, 링크 없음)여도 지우고 되돌린다.
//   P6  (범위 선언) 대기 경로가 읽히지 않으면 `restore-conflict`(메시지에 `<경로>: `), 홈과 진행 기록 모두 불변(처음 시도·재시도 둘 다), 풀면 같은 id 로 완료.
// 거절 셀(C7·A9·P6)은 `Lab::refuse` 가 홈 지도(내용·권한·링크)와 `manifest.json` 내용을 함께 견준다.
// 권한을 무시하는 환경(유닉스 root)에서는 `SKIP(root-ignores-permissions)` 를 찍고 통과한다. 링크를 못 만들면 `SKIP(no-link-privilege)`.
// bkp1 의 끝 조건은 `cell_c` 로 시작하는 셀, bkp2 의 끝 조건은 이 파일 전부다. 구현 과제는 이 파일을 고칠 수 없다.
#![cfg(unix)]
#![allow(non_snake_case)]
#![allow(dead_code)]
#![allow(unused_imports)]
mod apply_common;
mod backup_common;
mod common;

use apply_common::{tree, write_text};
use backup_common::*;
use common::sandbox;
use dotskills::backup::{backups_dir, restore, BackupError};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};

// ---------------------------------------------------------------- 도구

fn chmod(p: &Path, mode: u32) {
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).unwrap();
}

fn mode_of(p: &Path) -> u32 {
    std::fs::symlink_metadata(p).unwrap().permissions().mode() & 0o7777
}

/// 권한을 무시하는 환경(root)인가: 0500 폴더에 파일을 만들 수 있으면 그렇다.
fn privileged(root: &Path) -> bool {
    let d = root.join("probe-priv");
    std::fs::create_dir_all(&d).unwrap();
    chmod(&d, 0o500);
    let writable = std::fs::File::create(d.join("x")).is_ok();
    chmod(&d, 0o700);
    let _ = std::fs::remove_dir_all(&d);
    writable
}

fn skip_root(root: &Path) -> bool {
    if privileged(root) {
        eprintln!("{SKIP_ROOT}");
        return true;
    }
    false
}

/// 읽기 실패에 강한 홈 지도: 종류·권한 비트·파일 바이트(읽을 수 없으면 `unreadable`)·링크 대상 글자. `.dotskills` 는 뺀다. 링크는 따라가지 않는다.
fn state(home: &Path) -> BTreeMap<String, String> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<String, String>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let rel = e.path().strip_prefix(base).unwrap().to_string_lossy().into_owned();
            if rel == ".dotskills" {
                continue;
            }
            let md = std::fs::symlink_metadata(e.path()).unwrap();
            let mode = md.permissions().mode() & 0o7777;
            if md.file_type().is_symlink() {
                let t = std::fs::read_link(e.path()).map(|t| t.to_string_lossy().into_owned()).unwrap_or_default();
                out.insert(rel, format!("L {t}"));
            } else if md.is_dir() {
                out.insert(rel.clone(), format!("D {mode:o}"));
                walk(base, &e.path(), out);
            } else {
                let data = match std::fs::read(e.path()) {
                    Ok(b) => format!("{b:?}"),
                    Err(_) => "unreadable".to_owned(),
                };
                out.insert(rel, format!("F {mode:o} {data}"));
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(home, home, &mut out);
    out
}

/// 샌드박스 전체를 지울 수 있게 되돌린다(폴더 0700 · 파일 0600). 링크는 따라가지 않는다.
fn thaw(p: &Path) {
    let Ok(md) = std::fs::symlink_metadata(p) else { return };
    if md.file_type().is_symlink() {
        return;
    }
    if md.is_dir() {
        let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o700));
        if let Ok(rd) = std::fs::read_dir(p) {
            for e in rd.flatten() {
                thaw(&e.path());
            }
        }
    } else {
        let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o600));
    }
}

/// 한 번 백업·apply·`finish` 한 가짜 홈. `pre` 는 apply 앞 홈 지도(권한 포함).
struct Lab {
    root: PathBuf,
    home: PathBuf,
    id: String,
    pre: BTreeMap<String, String>,
    expected: Vec<String>,
    /// 링크 대상 폴더(`<root>/tgt`)의 글자.
    tgt: String,
}

impl Drop for Lab {
    fn drop(&mut self) {
        thaw(&self.root);
    }
}

impl Lab {
    /// `before(root, home)` 가 apply 앞 홈을 만든다(링크를 못 만들면 false → None). `rels` 는 백업 경로(매니페스트 순서), `apply(root, home)` 가 apply 를 흉내 낸다.
    fn new(tag: &str, rels: &[&str], before: impl FnOnce(&Path, &Path) -> bool, apply: impl FnOnce(&Path, &Path)) -> Option<Lab> {
        let root = sandbox(tag);
        let home = root.join("home");
        write_text(&root.join("tgt/keep.txt"), "링크 대상 안\n");
        if !before(&root, &home) {
            return None;
        }
        let pre = state(&home);
        let paths: Vec<PathBuf> = rels.iter().map(|r| home.join(r)).collect();
        let snap = dotskills::backup::snapshot(&home, &paths).unwrap();
        let id = snap.id().to_owned();
        apply(&root, &home);
        assert_eq!(snap.finish().unwrap(), Some(id.clone()));
        let mut expected: Vec<String> = rels.iter().map(|s| s.to_string()).collect();
        expected.sort();
        let tgt = root.join("tgt").to_string_lossy().into_owned();
        Some(Lab { root, home, id, pre, expected, tgt })
    }

    fn manifest_path(&self) -> PathBuf {
        backups_dir(&self.home).join(&self.id).join("manifest.json")
    }

    fn manifest(&self) -> Value {
        serde_json::from_slice(&std::fs::read(self.manifest_path()).unwrap()).unwrap()
    }

    /// 진행 기록 필드만 바꿔 쓴다(ds11c1 명세가 고정한 최상위 필드).
    fn progress(&self, completed: &[&str], active: Value, staged: Value) {
        let mut m = self.manifest();
        let map = m.as_object_mut().expect("매니페스트는 JSON 객체");
        map.insert("progress".to_owned(), json!(true));
        map.insert("completed".to_owned(), json!(completed));
        map.insert("active".to_owned(), active);
        map.insert("staged".to_owned(), staged);
        std::fs::write(self.manifest_path(), serde_json::to_vec(&m).unwrap()).unwrap();
    }

    fn stage(&self) -> PathBuf {
        backups_dir(&self.home).join(&self.id).join("linkstage")
    }

    fn make_stage(&self) -> PathBuf {
        let stage = self.stage();
        std::fs::DirBuilder::new().mode(0o700).create(&stage).unwrap();
        stage
    }

    fn stage_count(&self) -> usize {
        std::fs::read_dir(self.stage()).map(|rd| rd.flatten().count()).unwrap_or(0)
    }

    /// 복원 결과가 규약대로 끝난 것인가: 반환 목록 · 홈(내용·권한·링크)이 apply 앞과 같음 · 다시 부르면 `restore-already-done` · `linkstage` 비어 있음 · 링크 대상 안 불변.
    fn check_done(&self, r: Result<Vec<String>, BackupError>, what: &str) {
        let done = r.unwrap_or_else(|e| panic!("[{what}] 사람 손 없이(또는 원인을 푼 뒤) 같은 id 의 restore 로 끝나야 하는데 거절됐다: {e}"));
        assert_eq!(done, self.expected, "[{what}] 반환 목록");
        assert_eq!(state(&self.home), self.pre, "[{what}] 복원한 홈(내용·권한·링크)이 apply 앞과 같아야 한다");
        match restore(&self.home, &self.id) {
            Err(e) if e.code == "restore-already-done" => {}
            other => panic!("[{what}] 두 번째 복원이 restore-already-done 이 아니다: {other:?}"),
        }
        assert_eq!(self.stage_count(), 0, "[{what}] 끝난 뒤 linkstage 에 항목이 남았다");
        assert_eq!(std::fs::read(self.root.join("tgt/keep.txt")).unwrap(), "링크 대상 안\n".as_bytes(), "[{what}] 링크 대상 안은 그대로");
    }

    fn finished(&self, what: &str) {
        self.check_done(restore(&self.home, &self.id), what);
    }

    fn frozen(&self) -> (BTreeMap<String, String>, Value) {
        (state(&self.home), self.manifest())
    }

    /// 선언된 거절: 코드가 맞고 메시지에 `mention` 이 있고 홈·진행 기록이 그대로다.
    fn refuse(&self, what: &str, code: &str, mention: &str) {
        let before = self.frozen();
        let e = match restore(&self.home, &self.id) {
            Ok(done) => panic!("[{what}] 읽을 수 없는 항목이 있는데 복원이 성공했다(선언은 거절이다): {done:?}"),
            Err(e) => e,
        };
        assert_eq!(e.code, code, "[{what}] {e}");
        assert!(e.message.contains(mention), "[{what}] 메시지에 {mention:?} 가 있어야 한다: {}", e.message);
        assert_eq!(self.frozen(), before, "[{what}] 거절했는데 홈 또는 진행 기록이 바뀌었다");
    }
}

// ---------------------------------------------------------------- 고정물

/// 링크 없는 고정물. 경로 `d/b.txt` · `z`(폴더: `a.txt` · `s.txt` · `sub/x.txt`). apply 는 `d/b.txt`·`z/a.txt`·`z/sub/x.txt` 를 바꾼다(`z/s.txt` 는 그대로).
/// 모드는 umask 와 무관하게 폴더 0755 · 파일 0644 로 고정한다.
fn simple(tag: &str) -> Lab {
    Lab::new(
        tag,
        &["d/b.txt", "z"],
        |_, home| {
            write_text(&home.join("d/b.txt"), "옛 b\n");
            write_text(&home.join("z/a.txt"), "옛 a\n");
            write_text(&home.join("z/s.txt"), "옛 s\n");
            write_text(&home.join("z/sub/x.txt"), "옛 x\n");
            for f in ["d/b.txt", "z/a.txt", "z/s.txt", "z/sub/x.txt"] {
                chmod(&home.join(f), 0o644);
            }
            for d in ["d", "z", "z/sub"] {
                chmod(&home.join(d), 0o755);
            }
            true
        },
        |_, home| {
            write_text(&home.join("d/b.txt"), "새 b\n");
            write_text(&home.join("z/a.txt"), "새 a\n");
            write_text(&home.join("z/sub/x.txt"), "새 x\n");
        },
    )
    .unwrap()
}

/// 링크가 폴더 `area` 안에 있는 고정물. 경로 `d/b.txt` · `area`(`local` 파일 · `j` 폴더 링크) · `archive`(apply 가 `area/j` 를 옮겨 놓는다; 처음엔 없음).
fn link_area(tag: &str) -> Option<Lab> {
    Lab::new(
        tag,
        &["d/b.txt", "area", "archive"],
        |root, home| {
            write_text(&home.join("d/b.txt"), "옛 b\n");
            write_text(&home.join("area/local"), "무관한 파일\n");
            chmod(&home.join("area/local"), 0o644);
            chmod(&home.join("area"), 0o755);
            dir_link(&home.join("area/j"), &root.join("tgt"))
        },
        |_, home| {
            write_text(&home.join("d/b.txt"), "새 b\n");
            std::fs::create_dir_all(home.join("archive")).unwrap();
            std::fs::rename(home.join("area/j"), home.join("archive/j")).unwrap();
        },
    )
}

/// S4(링크가 `area/j` 로 되돌아왔고 `d/b.txt`·`area` 는 `completed`, `archive` 는 아직 처리 전)로 만든다.
fn to_s4(lab: &Lab) {
    lab.make_stage();
    std::fs::rename(lab.home.join("archive/j"), lab.home.join("area/j")).unwrap();
    write_text(&lab.home.join("d/b.txt"), "옛 b\n");
    lab.progress(&["d/b.txt", "area"], Value::Null, json!({ "0": lab.tgt }));
}

/// 0500 하위 폴더 안에 링크가 있는 고정물. 경로 `area`(`a.txt` · `zz.txt` · `sub`(0500: `h.txt` · `j` 폴더 링크)) · `archive`(apply 가 `area/sub/j` 를 옮겨 놓는다; 처음엔 없음).
fn link_nested(tag: &str) -> Option<Lab> {
    Lab::new(
        tag,
        &["area", "archive"],
        |root, home| {
            write_text(&home.join("area/a.txt"), "a\n");
            write_text(&home.join("area/zz.txt"), "zz\n");
            write_text(&home.join("area/sub/h.txt"), "h\n");
            for f in ["area/a.txt", "area/zz.txt", "area/sub/h.txt"] {
                chmod(&home.join(f), 0o644);
            }
            if !dir_link(&home.join("area/sub/j"), &root.join("tgt")) {
                return false;
            }
            chmod(&home.join("area/sub"), 0o500);
            chmod(&home.join("area"), 0o755);
            true
        },
        |_, home| {
            let sub = home.join("area/sub");
            chmod(&sub, 0o700);
            std::fs::create_dir_all(home.join("archive")).unwrap();
            std::fs::rename(sub.join("j"), home.join("archive/j")).unwrap();
            chmod(&sub, 0o500);
        },
    )
}

/// 진행 중 폴더 `area` 가 링크를 되돌려 받은 직후 멈춘 모양: 링크가 `area/sub/j`(0500 안)에 와 있고 `area` 는 임시 모드 0700 이다. `complete == false` 면 `zz.txt` 가 아직 없다.
fn to_nested_active(lab: &Lab, complete: bool) {
    lab.make_stage();
    let sub = lab.home.join("area/sub");
    chmod(&sub, 0o700);
    std::fs::rename(lab.home.join("archive/j"), sub.join("j")).unwrap();
    chmod(&sub, 0o500);
    chmod(&lab.home.join("area"), 0o700);
    if !complete {
        std::fs::remove_file(lab.home.join("area/zz.txt")).unwrap();
    }
    lab.progress(&[], json!("area"), json!({ "0": lab.tgt }));
}

// ---------------------------------------------------------------- C 칸: 완료 경로

#[test]
fn cell_c3_completed_folder_with_an_unrelated_unreadable_child_does_not_block() {
    let lab = simple("c1r8-c3");
    if skip_root(&lab.root) {
        return;
    }
    // `z` 는 이미 옛 상태로 돌려놓아 `completed` 에 적혀 있고, 그 뒤 사용자가 안의 `s.txt` 를 읽을 수 없게 바꿨다(링크와 무관).
    let z = lab.home.join("z");
    write_text(&z.join("a.txt"), "옛 a\n");
    write_text(&z.join("sub/x.txt"), "옛 x\n");
    let s = z.join("s.txt");
    let orig = mode_of(&s);
    chmod(&s, 0o000);
    lab.progress(&["z"], Value::Null, json!({}));
    let r = restore(&lab.home, &lab.id);
    let kept = mode_of(&s);
    chmod(&s, orig); // 결과를 보기 전에 풀어 둔다
    lab.check_done(r, "C3");
    assert_eq!(kept, 0o000, "완료로 적힌 경로 안은 건드리지 않는다(사용자 몫)");
}

#[test]
fn cell_c4_completed_folder_with_a_returned_link_and_an_unrelated_unreadable_child_still_finishes() {
    let Some(lab) = link_area("c1r8-c4") else {
        eprintln!("{SKIP_LINK}");
        return;
    };
    if skip_root(&lab.root) {
        return;
    }
    to_s4(&lab);
    // `area` 는 완료(링크가 되돌아와 있다). 사용자가 안의 무관한 `local` 을 읽을 수 없게 바꿨다. 링크 자리 `area/j` 는 읽힌다.
    let local = lab.home.join("area/local");
    let orig = mode_of(&local);
    chmod(&local, 0o000);
    let r = restore(&lab.home, &lab.id);
    let kept = mode_of(&local);
    chmod(&local, orig);
    lab.check_done(r, "C4");
    assert_eq!(kept, 0o000, "완료로 적힌 경로 안의 무관한 파일은 건드리지 않는다");
}

#[test]
fn cell_c7_link_place_unreachable_is_a_conflict_that_changes_nothing_and_finishes_once_cleared() {
    let Some(lab) = link_area("c1r8-c7") else {
        eprintln!("{SKIP_LINK}");
        return;
    };
    if skip_root(&lab.root) {
        return;
    }
    to_s4(&lab);
    // 링크 자리 `area/j` 까지의 폴더 `area` 가 탐색 불가: 되돌아온 링크를 근거로 읽을 수 없다(선언: restore-conflict).
    let area = lab.home.join("area");
    let orig = mode_of(&area);
    chmod(&area, 0o000);
    lab.refuse("C7", "restore-conflict", "archive");
    chmod(&area, orig);
    lab.finished("C7 풀고 난 뒤");
}

// ---------------------------------------------------------------- A 칸: 진행 중 경로

#[test]
fn cell_a4_active_folder_half_removed_or_half_built_finishes() {
    for variant in ["half-removed", "half-built"] {
        let lab = simple(&format!("c1r8-a4-{variant}"));
        let z = lab.home.join("z");
        if variant == "half-removed" {
            // 지우다 만 apply 직후: 하위 폴더 `sub` 가 먼저 지워졌다.
            std::fs::remove_dir_all(z.join("sub")).unwrap();
        } else {
            // 만들다 만 옛 상태: 임시 모드 0700 이고 `sub` 가 아직 없다.
            std::fs::remove_dir_all(&z).unwrap();
            std::fs::DirBuilder::new().mode(0o700).create(&z).unwrap();
            write_text(&z.join("a.txt"), "옛 a\n");
            write_text(&z.join("s.txt"), "옛 s\n");
        }
        lab.progress(&[], json!("z"), json!({}));
        lab.finished(&format!("A4 {variant}"));
    }
}

#[test]
fn cell_a5_active_folder_with_the_right_content_but_other_permissions_gets_them_back() {
    let lab = simple("c1r8-a5");
    let z = lab.home.join("z");
    write_text(&z.join("a.txt"), "옛 a\n");
    write_text(&z.join("sub/x.txt"), "옛 x\n");
    chmod(&z.join("a.txt"), 0o600);
    chmod(&z.join("sub"), 0o700);
    chmod(&z, 0o700);
    lab.progress(&[], json!("z"), json!({}));
    lab.finished("A5");
}

#[test]
fn cell_a6_active_folder_with_a_returned_link_inside_a_0500_child_finishes_by_itself() {
    let Some(lab) = link_nested("c1r8-a6") else {
        eprintln!("{SKIP_LINK}");
        return;
    };
    if skip_root(&lab.root) {
        return;
    }
    to_nested_active(&lab, true);
    lab.finished("A6");
}

#[test]
fn cell_a7_same_as_a6_but_the_folder_is_not_fully_built_yet() {
    let Some(lab) = link_nested("c1r8-a7") else {
        eprintln!("{SKIP_LINK}");
        return;
    };
    if skip_root(&lab.root) {
        return;
    }
    to_nested_active(&lab, false);
    lab.finished("A7");
}

#[test]
fn cell_a9_active_path_that_cannot_be_read_is_refused_unchanged_and_finishes_once_cleared() {
    for variant in ["file", "folder-child"] {
        let lab = simple(&format!("c1r8-a9-{variant}"));
        if skip_root(&lab.root) {
            return;
        }
        let victim = if variant == "file" {
            // `d/b.txt` 는 옛 내용으로 돌아와 있고(active) 읽을 수 없게 바뀌었다.
            write_text(&lab.home.join("d/b.txt"), "옛 b\n");
            lab.progress(&[], json!("d/b.txt"), json!({}));
            lab.home.join("d/b.txt")
        } else {
            // `z` 가 옛 모양으로 거의 돌아왔고(active) 안의 `s.txt` 를 읽을 수 없게 바뀌었다.
            write_text(&lab.home.join("z/a.txt"), "옛 a\n");
            write_text(&lab.home.join("z/sub/x.txt"), "옛 x\n");
            lab.progress(&[], json!("z"), json!({}));
            lab.home.join("z/s.txt")
        };
        let orig = mode_of(&victim);
        chmod(&victim, 0o000);
        lab.refuse(&format!("A9 {variant}"), "restore-failed", "");
        chmod(&victim, orig);
        lab.finished(&format!("A9 {variant} 풀고 난 뒤"));
    }
}

// ---------------------------------------------------------------- P 칸: 대기 경로

#[test]
fn cell_p5_pending_folder_that_is_read_only_is_removed_and_rebuilt() {
    let lab = simple("c1r8-p5");
    if skip_root(&lab.root) {
        return;
    }
    // apply 직후의 `z` 와 그 하위 폴더가 쓰기 불가(0500). 링크는 없다.
    chmod(&lab.home.join("z/sub"), 0o500);
    chmod(&lab.home.join("z"), 0o500);
    lab.finished("P5");
}

#[test]
fn cell_p6_pending_path_that_cannot_be_read_is_a_conflict_that_changes_nothing_and_finishes_once_cleared() {
    // (읽을 수 없는 곳, 재시도인가): 처음 시도 둘 + 재시도(앞선 시도가 시작 표시를 남긴 뒤) 하나.
    for (variant, retry) in [("file", false), ("folder-child", false), ("file", true)] {
        let lab = simple(&format!("c1r8-p6-{variant}-{retry}"));
        if skip_root(&lab.root) {
            return;
        }
        if retry {
            lab.progress(&[], Value::Null, json!({}));
        }
        let (victim, mention) = if variant == "file" { (lab.home.join("d/b.txt"), "d/b.txt: ") } else { (lab.home.join("z/s.txt"), "z: ") };
        let orig = mode_of(&victim);
        chmod(&victim, 0o000);
        let what = format!("P6 {variant} retry={retry}");
        lab.refuse(&what, "restore-conflict", mention);
        chmod(&victim, orig);
        lab.finished(&format!("{what} 풀고 난 뒤"));
    }
}
