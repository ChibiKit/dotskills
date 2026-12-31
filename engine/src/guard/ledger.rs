//! 과제 장부(`.dualtrack/tasks.json`)와 보관 장부(`archive/*.json`). 한 번 연 장부는 같은 명령 안에서 다시 읽지 않는다.
use serde_json::{Map, Value};
use std::cell::OnceCell;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

type Tasks = Map<String, Value>;

pub(super) struct Ledger {
    primary: Tasks,
    archive_dir: PathBuf,
    /// 본 장부에서 못 찾았을 때만 읽는다. 읽지 못한 보관 파일은 건너뛴다.
    archives: OnceCell<Vec<Tasks>>,
}

fn read_tasks(path: &Path) -> Option<Tasks> {
    let text = std::fs::read_to_string(path).ok()?;
    let Value::Object(mut root) = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()? else { return None; };
    match root.remove("tasks") { Some(Value::Object(tasks)) => Some(tasks), _ => None }
}

impl Ledger {
    /// 본 장부가 없으면 빈 장부로 보고, 있는데 읽지 못하면 오류다.
    pub fn open(repo: &Path) -> Result<Ledger, &'static str> {
        Self::open_dir(&super::main_root(repo).ok_or("ledger-unreadable")?.join(".dualtrack"))
    }

    pub(super) fn open_dir(dir: &Path) -> Result<Ledger, &'static str> {
        let file = dir.join("tasks.json");
        let primary = if file.exists() { read_tasks(&file).ok_or("ledger-unreadable")? } else { Tasks::new() };
        Ok(Ledger { primary, archive_dir: dir.join("archive"), archives: OnceCell::new() })
    }

    fn archives(&self) -> &[Tasks] {
        self.archives.get_or_init(|| {
            let Ok(entries) = std::fs::read_dir(&self.archive_dir) else { return Vec::new(); };
            entries.flatten().map(|entry| entry.path()).filter(|path| path.extension().is_some_and(|x| x == "json")).filter_map(|path| read_tasks(&path)).collect()
        })
    }

    /// 과제가 일하는 중인가. `audit` 이면 착지한 과제도 받는다.
    pub fn check(&self, id: &str, audit: bool) -> Result<(), &'static str> {
        let task = self.primary.get(id).or_else(|| self.archives().iter().find_map(|tasks| tasks.get(id))).ok_or("task-unknown")?;
        match task.get("state").and_then(Value::as_str) {
            Some("running" | "built" | "passed") => Ok(()),
            Some("landed") if audit => Ok(()),
            _ => Err("task-not-active"),
        }
    }

    /// `sha` 가 어느 과제의 계약 커밋인가. 같은 id 가 여러 장부에 있으면 앞의 장부 것만 본다.
    pub fn proves_contract(&self, sha: &str) -> bool {
        let mut seen = HashSet::new();
        std::iter::once(&self.primary).chain(self.archives()).flatten().filter(|(id, _)| seen.insert(id.as_str())).any(|(_, record)| {
            matches!(record.get("state").and_then(Value::as_str), Some("spec" | "running" | "built" | "passed" | "landed"))
                && record.get("contractCommits").and_then(Value::as_array).is_some_and(|commits| commits.iter().filter_map(Value::as_str).any(|commit| {
                    commit.len() == 40 && commit.bytes().all(|b| b.is_ascii_hexdigit()) && commit.eq_ignore_ascii_case(sha)
                }))
        })
    }
}
