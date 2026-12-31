// ds03b 계약 시험 공용 도구: 임시 git 저장소 + 합성 원장 + 실제 dotskills 바이너리 실행.
// 계약의 일부라서 구현 과제가 고칠 수 없다. 실제 저장소·실제 원장·실제 홈은 어디서도 쓰지 않는다.
#![allow(dead_code)]

use crate::common::*;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

/// dotskills 자신과 비슷한 기본 설정(구현·면제 경로).
pub const DEFAULT_PROJECT: &str = r#"{
  "version": 1,
  "name": "demo",
  "impl_paths": ["engine/src/**", "hooks/**", "scripts/**", "plugins/*/scripts/**"],
  "exempt_paths": ["engine/tests/**", "docs/**", "CHECKLIST.md", "JOURNAL.md", ".journal/**", "reviews/**", ".dualtrack/**", ".dotskills/**", ".githooks/**", "*.md"],
  "contract_paths": []
}
"#;

pub struct Repo {
    pub root: PathBuf,
    /// 주 작업 트리(브랜치 main).
    pub dir: PathBuf,
    /// DOTSKILLS_HOME
    pub dsh: PathBuf,
}

pub fn bin_dir() -> PathBuf {
    Path::new(env!("CARGO_BIN_EXE_dotskills")).parent().unwrap().to_path_buf()
}

fn git_env(c: &mut Command, root: &Path) {
    c.env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", root.join("gitconfig"))
        .env("GIT_TERMINAL_PROMPT", "0")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE");
}

impl Repo {
    /// 커밋 하나(README.md · docs/a.md · engine/src/lib.rs · .dotskills/project.json)가 있는 main 브랜치 저장소. 훅 없음.
    pub fn new(tag: &str) -> Repo {
        let root = sandbox(tag);
        let r = Repo {
            dir: root.join("proj"),
            dsh: root.join("dsh"),
            root,
        };
        std::fs::create_dir_all(&r.dir).unwrap();
        std::fs::write(
            r.root.join("gitconfig"),
            "[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n",
        )
        .unwrap();
        r.git(&r.dir, &["init", "-q", "-b", "main"]);
        std::fs::write(r.dir.join(".git/info/exclude"), ".dualtrack/\n").unwrap();
        r.write(&r.dir, "README.md", "readme\n");
        r.write(&r.dir, "docs/a.md", "doc\n");
        r.write(&r.dir, "engine/src/lib.rs", "// base\n");
        r.write(&r.dir, ".dotskills/project.json", DEFAULT_PROJECT);
        r.git(&r.dir, &["add", "-A"]);
        r.git(&r.dir, &["commit", "-q", "-m", "init"]);
        r
    }

    pub fn git_try(&self, cwd: &Path, args: &[&str]) -> Output {
        let mut c = Command::new("git");
        c.current_dir(cwd).args(args);
        git_env(&mut c, &self.root);
        c.output().expect("run git")
    }

    pub fn git(&self, cwd: &Path, args: &[&str]) -> String {
        let o = self.git_try(cwd, args);
        assert!(o.status.success(), "git {args:?}: {}", text(&o.stderr));
        text(&o.stdout).trim().to_string()
    }

    pub fn write(&self, cwd: &Path, rel: &str, content: &str) {
        let p = cwd.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, content.as_bytes()).unwrap();
    }

    pub fn stage(&self, cwd: &Path, rels: &[&str]) {
        let mut a = vec!["add", "-f", "--"];
        a.extend(rels);
        self.git(cwd, &a);
    }

    /// 파일들을 쓰고 스테이지한다.
    pub fn write_stage(&self, cwd: &Path, rels: &[&str]) {
        for r in rels {
            self.write(cwd, r, &format!("// {r}\n{}\n", rand_tag()));
        }
        self.stage(cwd, rels);
    }

    pub fn commit(&self, cwd: &Path, msg: &str) -> Output {
        self.git_try(cwd, &["commit", "-q", "-m", msg])
    }

    /// 훅을 건너뛰고(--no-verify) 커밋한다. 우회 시도를 흉내 낼 때만 쓴다.
    pub fn commit_nv(&self, cwd: &Path, msg: &str) -> String {
        self.git(cwd, &["commit", "-q", "--no-verify", "-m", msg]);
        self.git(cwd, &["rev-parse", "HEAD"])
    }

    pub fn head(&self, cwd: &Path) -> String {
        self.git(cwd, &["rev-parse", "HEAD"])
    }

    /// 합성 원장(주 작업 트리의 .dualtrack/tasks.json). 실제 원장과 같은 모양 `{tasks:{id:{id,state,...}}, rev}`.
    pub fn ledger(&self, tasks: &[(&str, &str)]) {
        let mut m = serde_json::Map::new();
        for (id, st) in tasks {
            m.insert(id.to_string(), serde_json::json!({ "id": id, "title": format!("{id} 과제"), "state": st, "created": "2026-11-09T00:00:00.000Z" }));
        }
        let body = serde_json::json!({ "tasks": m, "rev": 1 });
        self.write(&self.dir, ".dualtrack/tasks.json", &serde_json::to_string_pretty(&body).unwrap());
    }

    pub fn archive(&self, name: &str, tasks: &[(&str, &str)]) {
        let mut m = serde_json::Map::new();
        for (id, st) in tasks {
            m.insert(id.to_string(), serde_json::json!({ "id": id, "state": st }));
        }
        self.write(&self.dir, &format!(".dualtrack/archive/{name}"), &serde_json::to_string(&serde_json::json!({ "tasks": m })).unwrap());
    }

    /// `git worktree add -b <branch> <root>/<name>` — dual-track 이 만드는 `<저장소>-dt-<id>` 형제 폴더와 같은 모양.
    pub fn worktree(&self, branch: &str, name: &str) -> PathBuf {
        let p = self.root.join(name);
        self.git(&self.dir, &["worktree", "add", "-q", "-b", branch, p.to_str().unwrap()]);
        p
    }

    pub fn msgfile(&self, text: &str) -> PathBuf {
        let p = self.root.join(format!("msg-{}.txt", rand_tag()));
        std::fs::write(&p, text.as_bytes()).unwrap();
        p
    }

    fn cli_cmd(&self, cwd: &Path, args: &[&str]) -> Command {
        let decoy = self.root.join("decoy-home");
        let mut c = Command::new(env!("CARGO_BIN_EXE_dotskills"));
        c.args(args)
            .current_dir(cwd)
            .env("DOTSKILLS_HOME", &self.dsh)
            .env("USERPROFILE", &decoy)
            .env("HOME", &decoy);
        git_env(&mut c, &self.root);
        c
    }

    /// `dotskills <args>` 를 cwd 에서 실행한다.
    pub fn cli(&self, cwd: &Path, args: &[&str]) -> Output {
        self.cli_cmd(cwd, args).output().expect("run dotskills")
    }

    /// `git commit`(훅 포함) 을 실행한다. with_bin 이면 PATH 앞에 dotskills 바이너리 폴더를 둔다. 아니면 PATH 에서 그 폴더를 뺀다.
    pub fn commit_with_hooks(&self, cwd: &Path, msg: &str, with_bin: bool) -> Output {
        let bin = bin_dir();
        let orig = std::env::var_os("PATH").unwrap_or_default();
        // 바이너리가 없는 경우를 시험하려면 PATH 어디에도 dotskills 가 없어야 한다(이 PC 에 설치본이 있어도).
        let mut parts: Vec<PathBuf> = std::env::split_paths(&orig)
            .filter(|p| p != &bin && !p.join("dotskills.exe").exists() && !p.join("dotskills").exists())
            .collect();
        if with_bin {
            parts.insert(0, bin);
        }
        let decoy = self.root.join("decoy-home");
        let mut c = Command::new("git");
        c.current_dir(cwd)
            .args(["commit", "-q", "-m", msg])
            .env("PATH", std::env::join_paths(parts).unwrap())
            .env("DOTSKILLS_HOME", &self.dsh)
            .env("USERPROFILE", &decoy)
            .env("HOME", &decoy);
        git_env(&mut c, &self.root);
        c.output().expect("git commit")
    }
}

fn rand_tag() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    format!("{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst))
}

/// 거부: exit 1, stderr 에 `error[<code>]`, stdout 비어 있음.
pub fn assert_denied(o: &Output, code: &str) {
    assert_eq!(o.status.code(), Some(1), "stdout={} stderr={}", text(&o.stdout), text(&o.stderr));
    assert!(text(&o.stderr).contains(&format!("error[{code}]")), "stderr={}", text(&o.stderr));
    assert!(o.stdout.is_empty(), "stdout={}", text(&o.stdout));
}

/// 통과: exit 0, stdout·stderr 비어 있음(훅이 조용히 지나가야 한다).
pub fn assert_pass(o: &Output) {
    assert_eq!(o.status.code(), Some(0), "stdout={} stderr={}", text(&o.stdout), text(&o.stderr));
    assert!(o.stdout.is_empty() && o.stderr.is_empty(), "stdout={} stderr={}", text(&o.stdout), text(&o.stderr));
}
