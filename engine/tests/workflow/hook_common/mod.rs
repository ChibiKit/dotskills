//! 훅 시험의 임시 홈. 결정 기억 플러그인과 훅 다리를 설치된 자리에 놓고, 기록은 진짜 `dm` 저장소로 넣는다.
#![allow(dead_code)]
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

pub struct Sandbox {
    _base: tempfile::TempDir,
    pub dot: PathBuf,
    pub work: PathBuf,
    db: PathBuf,
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let next = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &next);
        } else {
            fs::copy(entry.path(), next).unwrap();
        }
    }
}

fn feed(mut command: Command, input: &[u8]) -> Output {
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    // 입력을 읽지 않고 끝나는 프로세스도 있다.
    let _ = child.stdin.take().unwrap().write_all(input);
    child.wait_with_output().unwrap()
}

fn seed(db: &Path, records: &Value) {
    const CODE: &str = r#"
import fs from "node:fs";
const [db, plugin, records] = JSON.parse(fs.readFileSync(0, "utf8"));
const { openStore } = await import(new URL("lib/store.mjs", plugin));
const store = openStore(db);
for (const { kind, ...data } of records) store.add(kind, data);
store.close();"#;
    let input = json!([db, format!("{}/", file_url(&repo("plugins/decision-memory"))), records]);
    let out = node(CODE, &input, |_| {});
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
}

pub fn repo(path: &str) -> PathBuf {
    PathBuf::from(slash(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())).join(path)
}

pub fn slash(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

pub fn file_url(path: &Path) -> String {
    format!("file:///{}", slash(path).trim_start_matches('/').replace(' ', "%20"))
}

pub fn node(code: &str, input: &Value, set: impl Fn(&mut Command)) -> Output {
    let mut command = Command::new("node");
    command.args(["--no-warnings", "--input-type=module", "-e", code]);
    set(&mut command);
    feed(command, input.to_string().as_bytes())
}

impl Sandbox {
    pub fn new(records: Value) -> Self {
        let base = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(base.path()).unwrap();
        let root = PathBuf::from(slash(&root).trim_start_matches("//?/"));
        let (dot, work, db) = (root.join("dot"), root.join("work"), root.join("m.db"));
        fs::create_dir_all(work.join(".git")).unwrap();
        copy(&repo("plugins/decision-memory"), &dot.join("decision-memory"));
        fs::create_dir_all(dot.join("hooks")).unwrap();
        fs::copy(repo("scripts/hook-bridge.mjs"), dot.join("hooks/hook-bridge.mjs")).unwrap();
        seed(&db, &records);
        Self { _base: base, dot, work, db }
    }

    pub fn state(&self) -> PathBuf {
        self.dot.join("state")
    }

    pub fn hooks(&self) -> String {
        slash(&self.dot.join("decision-memory/hooks/hooks.json"))
    }

    /// 시험하는 사람의 환경이 섞이지 않게 한다.
    pub fn env(&self, command: &mut Command) {
        for name in ["DUALTRACK_CODEX", "BLIND_AUDIT_WORKER", "GROK_HOOK_EVENT", "DOTSKILLS_HOOK_ENGINE", "DOTSKILLS_HOOK_TIMEOUT_MS"] {
            command.env_remove(name);
        }
        command.env("DOTSKILLS_HOME", &self.dot).env("DM_DB", &self.db).env("DOTSKILLS_HOOK_TRACE", "1").current_dir(&self.work);
    }

    pub fn raw(&self, host: &str, event: &str, target: &str, input: &[u8], set: &[(&str, &str)]) -> Output {
        let mut command = Command::new(env!("CARGO_BIN_EXE_dotskills"));
        self.env(&mut command);
        command.args(["hook", event, "--host", host, "--target", target]).envs(set.iter().copied());
        feed(command, input)
    }

    /// 결과를 견주는 시험에 준다. 엔진은 2초 안에 답하지 못하면 JS 로 넘기는데, PC 가 바쁘면 그것을 견주게 된다.
    pub const PATIENT: &[(&str, &str)] = &[("DOTSKILLS_HOOK_TIMEOUT_MS", "60000")];

    /// 낸 글 그대로와, 어느 길로 갔는지(`pass`, `native`, `js`).
    pub fn text_with(&self, host: &str, event: &str, input: &Value, set: &[(&str, &str)]) -> (String, String) {
        let folder = matches!((host, event), ("claude" | "codex", "SessionStart"));
        let target = if folder { slash(&self.dot.join("skills")) } else { self.hooks() };
        let out = self.raw(host, event, &target, input.to_string().as_bytes(), set);
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert_eq!(out.status.code(), Some(0), "{stderr}");
        // JS 로 넘어간 까닭이 시험의 출력에 남는다.
        eprint!("{}", stderr.lines().filter(|line| line.contains("JS 훅으로 넘깁니다")).map(|line| format!("{line}: {input}\n")).collect::<String>());
        let path = stderr.lines().rev().find_map(|line| line.strip_prefix("dotskills hook: ")?.split(' ').next().map(str::to_owned));
        (String::from_utf8(out.stdout).unwrap(), path.unwrap_or_default())
    }

    pub fn run_with(&self, host: &str, event: &str, input: &Value, set: &[(&str, &str)]) -> (Value, String) {
        let (text, path) = self.text_with(host, event, input, set);
        (serde_json::from_str(&text).unwrap(), path)
    }

    pub fn run(&self, host: &str, event: &str, input: &Value) -> (Value, String) {
        self.run_with(host, event, input, &[])
    }
}

/// 그 호스트의 형식으로 적은 편집 호출.
pub fn edit(host: &str, session: &str, work: &Path, file: &str) -> Value {
    let (cwd, file) = (slash(work), slash(&work.join(file)));
    match host {
        "antigravity" => json!({"conversationId": session, "workspacePaths": [cwd], "toolCall": {"name": "write_to_file", "args": {"TargetFile": file}}}),
        "opencode" => json!({"sessionID": session, "cwd": cwd, "tool": "edit", "input": {"filePath": file}}),
        "grok" => json!({"sessionId": session, "cwd": cwd, "toolName": "search_replace", "toolInput": {"file_path": file}}),
        "codex" => json!({"session_id": session, "cwd": cwd, "tool_name": "apply_patch", "tool_input": {"command": format!("*** Begin Patch\n*** Update File: {file}\n*** End Patch")}}),
        _ => json!({"session_id": session, "cwd": cwd, "tool_name": "Edit", "tool_input": {"file_path": file}}),
    }
}
