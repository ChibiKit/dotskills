// ds03b 계약 보충 1차: `project init` 이 중간에 실패했을 때의 롤백(B1 반려 P2).
// 후보는 훅을 0755 로 교체하지만(unix) 복구는 바이트만 다시 쓰고 오류도 버려(`let _ = fs::write`), 기존 0600 훅이 git config 실패 뒤에도 0755 로 남는다.
// 규칙(명세 "계약 보충 1차"): 실패하면 저장소가 **바이트·파일 권한(mode)·존재 여부**까지 원상이고(새로 만든 파일·폴더·임시 파일은 없음),
// 복구가 일부라도 못 되면 숨기지 않고 종료 코드 1 + `error[rollback-failed]` + 못 되돌린 경로 목록. 복구가 모두 되면 기존대로 종료 코드 2.
// 실패 주입(시험용 환경 변수 없이): (a) `.git/config.lock` 선점 → 마지막 단계 `git config core.hooksPath` 실패, (b) `CLAUDE.md` 자리에 폴더 → 교체 단계에서 실패.
// 플랫폼: unix 는 mode(0600 등), 윈도는 읽기 전용 속성으로 같은 의미를 본다. 구현 과제는 이 파일을 고칠 수 없다.
#![allow(non_snake_case)]
mod common;
mod gitrepo;

use common::*;
use gitrepo::*;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Output;

type Snap = BTreeMap<String, (Option<Vec<u8>>, u32)>;

/// `.git` 을 뺀 저장소 전체의 (상대 경로 → (바이트, 권한 비트)). 폴더는 바이트 None. 권한: unix mode&0o7777, 윈도 읽기 전용이면 1.
fn snap(root: &Path) -> Snap {
    fn walk(base: &Path, d: &Path, out: &mut Snap) {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            let p = e.path();
            if p.file_name().is_some_and(|n| n == ".git") {
                continue;
            }
            let rel = p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
            let md = std::fs::symlink_metadata(&p).unwrap();
            if md.is_dir() {
                out.insert(rel, (None, perm(&md)));
                walk(base, &p, out);
            } else {
                out.insert(rel, (Some(std::fs::read(&p).unwrap()), perm(&md)));
            }
        }
    }
    let mut m = Snap::new();
    walk(root, root, &mut m);
    m
}

#[cfg(unix)]
fn perm(md: &std::fs::Metadata) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    md.permissions().mode() & 0o7777
}
#[cfg(windows)]
fn perm(md: &std::fs::Metadata) -> u32 {
    md.permissions().readonly() as u32
}

/// 파일을 "보호된" 상태로 만든다: unix 는 mode, 윈도는 읽기 전용 속성.
fn protect(p: &Path, unix_mode: u32) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(p, std::fs::Permissions::from_mode(unix_mode)).unwrap();
    }
    #[cfg(windows)]
    {
        let _ = unix_mode;
        let mut perms = std::fs::metadata(p).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(p, perms).unwrap();
    }
}

/// 시험이 만든 읽기 전용 파일을 정리 단계에서 지울 수 있게 푼다.
fn unprotect_all(root: &Path) {
    fn walk(d: &Path) {
        if let Ok(rd) = std::fs::read_dir(d) {
            for e in rd.flatten() {
                let p = e.path();
                if let Ok(md) = std::fs::symlink_metadata(&p) {
                    let mut perms = md.permissions();
                    #[allow(clippy::permissions_set_readonly_false)]
                    perms.set_readonly(false);
                    let _ = std::fs::set_permissions(&p, perms);
                    if md.is_dir() {
                        walk(&p);
                    }
                }
            }
        }
    }
    walk(root);
}

const HOOK_OLD: &str = "#!/bin/sh\n# 내가 만든 훅\necho 내 훅\n";
const AGENTS_OLD: &str = "\u{feff}# 에이전트 규칙\r\n한글 줄\r\n마지막 줄(줄바꿈 없음)";

/// Repo::new(main, project.json 커밋됨) 위에 시나리오별 기존 파일을 깐다.
struct Pre {
    hook: Option<u32>,        // 기존 .githooks/pre-commit 의 unix mode (None = 없음)
    commit_msg: bool,         // 기존 .githooks/commit-msg (사용자 것)
    agents: Option<&'static str>,
    claude: Option<&'static str>,
    attrs: Option<&'static str>,
    githooks_dir: bool,       // 훅이 없어도 빈 .githooks 폴더가 있는가
}

fn arrange(tag: &str, pre: &Pre) -> Repo {
    let r = Repo::new(tag);
    let d = &r.dir;
    if pre.hook.is_some() || pre.commit_msg || pre.githooks_dir {
        std::fs::create_dir_all(d.join(".githooks")).unwrap();
    }
    if let Some(mode) = pre.hook {
        r.write(d, ".githooks/pre-commit", HOOK_OLD);
        protect_if(&d.join(".githooks/pre-commit"), mode);
    }
    if pre.commit_msg {
        r.write(d, ".githooks/commit-msg", "#!/bin/sh\necho 내 commit-msg\n");
    }
    if let Some(a) = pre.agents {
        std::fs::write(d.join("AGENTS.md"), a.as_bytes()).unwrap();
    }
    if let Some(c) = pre.claude {
        std::fs::write(d.join("CLAUDE.md"), c.as_bytes()).unwrap();
    }
    if let Some(a) = pre.attrs {
        std::fs::write(d.join(".gitattributes"), a.as_bytes()).unwrap();
    }
    r
}

/// mode 가 0o644 면 보호하지 않는다(보통 파일). 그 밖의 값이면 보호.
fn protect_if(p: &Path, mode: u32) {
    if mode != 0o644 {
        protect(p, mode);
    }
}

fn init(r: &Repo) -> Output {
    r.cli(&r.root, &["project", "init", r.dir.to_str().unwrap()])
}

fn temp_leftovers(root: &Path) -> Vec<String> {
    snap(root).keys().filter(|k| k.contains("dotskills-tmp") || k.ends_with(".tmp")).cloned().collect()
}

#[derive(Clone, Copy, Debug)]
enum Inject {
    ConfigLock,
    DirInTheWay,
}

fn inject(r: &Repo, how: Inject) -> Option<PathBuf> {
    match how {
        Inject::ConfigLock => {
            let p = r.dir.join(".git/config.lock");
            std::fs::write(&p, b"").unwrap();
            Some(p)
        }
        Inject::DirInTheWay => {
            assert!(!r.dir.join("CLAUDE.md").exists());
            std::fs::create_dir_all(r.dir.join("CLAUDE.md")).unwrap();
            None
        }
    }
}

#[test]
fn failed_init_restores_bytes_mode_and_absence() {
    // 기존 상태 × 실패 주입 표. 어느 칸이든 실패한 init 의 뒤는 init 이전과 같다: 바이트·권한·없던 파일/폴더·임시 파일.
    let scenarios: Vec<(&str, Pre)> = vec![
        ("훅 0600 + AGENTS(BOM·CRLF·줄바꿈 없음)", Pre { hook: Some(0o600), commit_msg: false, agents: Some(AGENTS_OLD), claude: None, attrs: Some("*.sh text eol=lf\n"), githooks_dir: false }),
        ("훅 0700 + 사용자 commit-msg", Pre { hook: Some(0o700), commit_msg: true, agents: None, claude: None, attrs: None, githooks_dir: false }),
        ("훅 0644(보통) + CLAUDE.md 있음", Pre { hook: Some(0o644), commit_msg: false, agents: None, claude: Some("# CLAUDE\n\n기존 내용\n"), attrs: None, githooks_dir: false }),
        ("훅 없음·.githooks 폴더도 없음(전부 새로 만듦)", Pre { hook: None, commit_msg: false, agents: None, claude: None, attrs: None, githooks_dir: false }),
        ("훅 없음·빈 .githooks 폴더", Pre { hook: None, commit_msg: false, agents: Some(""), claude: None, attrs: Some(""), githooks_dir: true }),
        ("낡은 표식 블록이 든 AGENTS", Pre { hook: Some(0o600), commit_msg: false, agents: Some("앞\r\n<!-- dotskills:dual-track:begin -->\r\n옛 문구\r\n<!-- dotskills:dual-track:end -->\r\n뒤"), claude: None, attrs: None, githooks_dir: false }),
    ];
    for (name, pre) in &scenarios {
        for how in [Inject::ConfigLock, Inject::DirInTheWay] {
            if matches!(how, Inject::DirInTheWay) && pre.claude.is_some() {
                continue; // CLAUDE.md 가 이미 있으면 그 자리에 폴더를 둘 수 없다
            }
            let tag = format!("rb-{}-{how:?}", name.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>());
            let r = arrange(&tag, pre);
            let before = snap(&r.dir);
            inject(&r, how);
            let injected = snap(&r.dir);
            let o = init(&r);
            let after = snap(&r.dir);
            unprotect_all(&r.dir);
            let what = format!("{name} / {how:?}");
            assert_eq!(o.status.code(), Some(2), "{what}: 롤백이 모두 되면 종료 코드 2 — stdout={} stderr={}", text(&o.stdout), text(&o.stderr));
            assert!(text(&o.stderr).contains("error["), "{what}: {}", text(&o.stderr));
            assert!(o.stdout.is_empty(), "{what}: 실패한 init 은 stdout 에 아무것도 내지 않는다: {}", text(&o.stdout));
            assert_eq!(after, injected, "{what}: 저장소가 원상이 아니다(바이트·권한·존재 여부)");
            assert!(temp_leftovers(&r.dir).is_empty(), "{what}: 임시 파일이 남았다");
            assert!(!before.is_empty());
            // 이어서 core.hooksPath 도 설정되지 않았다.
            let cfg = r.git_try(&r.dir, &["config", "--local", "--get", "core.hooksPath"]);
            assert!(!cfg.status.success(), "{what}: core.hooksPath 가 설정됐다");
        }
    }
}

#[test]
fn existing_hook_mode_not_left_widened() {
    // 지적의 재현: 기존 0600 훅이 git config 실패 뒤에 0755 로 남는다. unix 는 mode 를, 윈도는 읽기 전용 속성을 지킨다.
    let pre = Pre { hook: Some(0o600), commit_msg: false, agents: Some(AGENTS_OLD), claude: None, attrs: None, githooks_dir: false };
    let r = arrange("rb-mode", &pre);
    let hook = r.dir.join(".githooks/pre-commit");
    #[cfg(unix)]
    let before_mode = {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(&hook).unwrap().permissions().mode() & 0o7777
    };
    assert_eq!(std::fs::read_to_string(&hook).unwrap(), HOOK_OLD);
    inject(&r, Inject::ConfigLock);
    let o = init(&r);
    assert_eq!(o.status.code(), Some(2), "{}", text(&o.stderr));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&hook).unwrap().permissions().mode() & 0o7777;
        assert_eq!(mode, before_mode, "기존 0600 훅이 {mode:o} 로 남았다(0755 로 넓어지면 안 된다)");
        assert_eq!(before_mode, 0o600);
    }
    #[cfg(windows)]
    {
        assert!(std::fs::metadata(&hook).unwrap().permissions().readonly(), "읽기 전용 속성이 사라졌다");
    }
    assert_eq!(std::fs::read_to_string(&hook).unwrap(), HOOK_OLD, "바이트도 원래대로");
    // 새로 만든 쪽: commit-msg 는 없던 것이라 남지 않는다.
    assert!(!r.dir.join(".githooks/commit-msg").exists());
    unprotect_all(&r.dir);
}

#[test]
fn rollback_failure_is_reported_not_hidden() {
    // 되돌릴 수 없는 파일(읽기 전용)이 있어도 복구 오류를 버리지 않는다. 불변식(어떤 구현이든):
    //  - 마지막 상태가 init 이전과 같으면: 종료 코드 2(깨끗한 실패)
    //  - 달라졌다면(복구 실패): 종료 코드 1, stderr 첫 줄 `error[rollback-failed]: …`, 못 되돌린 경로를 한 줄에 하나씩 두 칸 들여써 나열
    // 읽기 전용 AGENTS.md(갱신 대상)·읽기 전용 훅과 config.lock 주입을 함께 쓴다. root 로 도는 환경이거나 윈도처럼 교체 단계에서 먼저 막혀
    // 깨끗이 복구되는 환경에서는 첫 갈래가 성립한다(그것도 정상).
    let variants: Vec<(&str, Pre)> = vec![
        ("읽기 전용 AGENTS", Pre { hook: Some(0o644), commit_msg: false, agents: Some(AGENTS_OLD), claude: None, attrs: None, githooks_dir: false }),
        ("읽기 전용 훅", Pre { hook: Some(0o400), commit_msg: false, agents: Some(AGENTS_OLD), claude: None, attrs: None, githooks_dir: false }),
    ];
    for (name, pre) in &variants {
        let r = arrange(&format!("rb-fail-{}", name.len()), pre);
        if name.contains("AGENTS") {
            protect(&r.dir.join("AGENTS.md"), 0o444);
        }
        inject(&r, Inject::ConfigLock);
        let original = snap(&r.dir);
        let o = init(&r);
        let after = snap(&r.dir);
        let stderr = text(&o.stderr);
        let changed: Vec<&String> = original.keys().chain(after.keys()).filter(|k| original.get(*k) != after.get(*k)).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
        unprotect_all(&r.dir);
        assert_ne!(o.status.code(), Some(0), "{name}: 실패가 성공으로 보고됐다");
        if changed.is_empty() {
            assert_eq!(o.status.code(), Some(2), "{name}: 깨끗이 복구됐다면 종료 코드 2 — {stderr}");
        } else {
            assert_eq!(o.status.code(), Some(1), "{name}: 복구가 안 됐는데 종료 코드가 1 이 아니다 — 바뀐 것 {changed:?}\n{stderr}");
            assert!(stderr.lines().next().unwrap_or("").starts_with("error[rollback-failed]: "), "{name}: {stderr}");
            for k in &changed {
                if after.contains_key(*k) && !k.contains("dotskills-tmp") {
                    assert!(stderr.lines().any(|l| l == format!("  {k}")), "{name}: 못 되돌린 {k} 가 목록에 없다\n{stderr}");
                }
            }
        }
        assert!(o.stdout.is_empty(), "{name}: {}", text(&o.stdout));
    }
}

#[test]
fn rerun_after_failure_succeeds_and_is_idempotent() {
    // 실패한 init 이 임시 파일·반쯤 쓴 파일을 남기지 않았으므로, 원인을 치운 뒤 다시 돌리면 성공하고 세 번째는 변화 0.
    let pre = Pre { hook: Some(0o600), commit_msg: false, agents: Some(AGENTS_OLD), claude: None, attrs: Some("*.sh text eol=lf\n"), githooks_dir: false };
    let r = arrange("rb-rerun", &pre);
    let lock = inject(&r, Inject::ConfigLock).unwrap();
    assert_eq!(init(&r).status.code(), Some(2));
    unprotect_all(&r.dir);
    std::fs::remove_file(lock).unwrap();
    let o = init(&r);
    assert_eq!(o.status.code(), Some(0), "{}", text(&o.stderr));
    let lines: Vec<String> = text(&o.stdout).lines().map(|s| s.to_string()).collect();
    assert_eq!(lines.last().map(String::as_str), Some("set core.hooksPath"), "{lines:?}");
    assert!(lines.iter().any(|l| l == "updated .githooks/pre-commit") && lines.iter().any(|l| l == "created .githooks/commit-msg"));
    let after_first = snap(&r.dir);
    let o3 = init(&r);
    assert_eq!(o3.status.code(), Some(0));
    assert!(text(&o3.stdout).lines().all(|l| l.starts_with("unchanged")), "{}", text(&o3.stdout));
    assert_eq!(snap(&r.dir), after_first, "세 번째 실행은 변화 0");
    assert!(temp_leftovers(&r.dir).is_empty());
}

#[test]
fn rollback_errors_not_swallowed_in_source() {
    // 윈도에서는 위 동작 시험이 후보에서도 통과할 수 있으므로(읽기 전용이면 교체 단계에서 먼저 막힘), "복구 오류를 버리는 코드"를 정적으로도 막는다.
    // 규칙: project.rs 의 주석을 뺀 코드에서 파일 시스템 호출의 Result 를 `let _ =` 로 버리거나 `.ok();` 로 삼키지 않는다.
    let src = std::fs::read_to_string(repo_root().join("engine/src/project.rs")).unwrap();
    let code: String = {
        let mut out = String::new();
        let mut it = src.lines();
        for l in &mut it {
            let t = l.trim_start();
            if t.starts_with("//") {
                continue;
            }
            out.push_str(l);
            out.push('\n');
        }
        out
    };
    let bad: Vec<&str> = code
        .lines()
        .filter(|l| {
            let t = l.trim();
            (t.starts_with("let _ =") && (t.contains("fs::") || t.contains("remove_") || t.contains("set_permissions")))
                || (t.ends_with(".ok();") && (t.contains("fs::") || t.contains("remove_") || t.contains("set_permissions")))
        })
        .collect();
    assert!(bad.is_empty(), "복구 중 오류를 버리는 줄: {bad:?}");
}
