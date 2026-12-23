use super::source::Source;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

pub struct Repo { pub dir: PathBuf, pub head: String }
impl Drop for Repo { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); } }
impl Repo {
    pub fn command(&self, args: &[&str]) -> std::io::Result<Output> {
        Command::new("git").current_dir(&self.dir).args(["-c", "core.autocrlf=false", "-c", "core.quotepath=false"]).args(args)
            .env("GIT_TERMINAL_PROMPT", "0").env_remove("GIT_DIR").env_remove("GIT_WORK_TREE").env_remove("GIT_INDEX_FILE").output()
    }
    pub fn text(&self, args: &[&str]) -> Option<String> {
        let o = self.command(args).ok()?;
        o.status.success().then(|| String::from_utf8_lossy(&o.stdout).trim().to_string())
    }
    pub fn open(s: &Source) -> Result<Self, &'static str> {
        let base = std::env::temp_dir();
        let mut dir = None;
        for n in 0..1000 {
            let p = base.join(format!("dotskills-vendor-{}-{n}", std::process::id()));
            if std::fs::create_dir(&p).is_ok() { dir = Some(p); break; }
        }
        let mut repo = Repo { dir: dir.ok_or("origin-unreachable")?, head: String::new() };
        repo.text(&["init", "-q"]).ok_or("origin-unreachable")?;
        let reference = s.branch.as_ref().map_or_else(|| "HEAD".to_string(), |b| format!("refs/heads/{b}"));
        if repo.text(&["fetch", "--no-tags", "--", &s.repo, &reference]).is_none() {
            // A missing branch and an unreachable repository are distinguished by the fetch error.
            let o = repo.command(&["ls-remote", "--", &s.repo, "HEAD"]).ok();
            return Err(if s.branch.is_some() && o.is_some_and(|x| x.status.success()) { "branch-missing" } else { "origin-unreachable" });
        }
        repo.head = repo.text(&["rev-parse", "FETCH_HEAD"]).ok_or("origin-unreachable")?;
        if repo.text(&["cat-file", "-e", &format!("{}^{{commit}}", s.commit)]).is_none() { return Err("pinned-commit-missing"); }
        if repo.text(&["rev-parse", &format!("{}:{}", s.commit, s.path)]).is_none() { return Err("pinned-path-missing"); }
        if repo.text(&["rev-parse", &format!("{}:{}", repo.head, s.path)]).is_none() { return Err("path-missing-upstream"); }
        Ok(repo)
    }
    pub fn tree(&self, rev: &str, path: &str) -> String { self.text(&["rev-parse", &format!("{rev}:{path}")]).unwrap_or_default() }
    pub fn same(&self, s: &Source) -> bool { self.tree(&s.commit, &s.path) == self.tree(&self.head, &s.path) }
    pub fn last_path_commit(&self, path: &str) -> String { self.text(&["log", "-1", "--format=%H", &self.head, "--", path]).unwrap_or_else(|| self.head.clone()) }
    pub fn checkout(&self, rev: &str, path: &str) -> Option<PathBuf> {
        self.text(&["checkout", "-q", rev, "--", path])?;
        Some(self.dir.join(Path::new(path)))
    }
}
