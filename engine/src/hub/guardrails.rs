//! `py-guard` 훅의 예외 설정(`<DOTSKILLS_HOME>/py-allow.json`)을 화면에서 읽고 쓴다. 이 파일이 단일 원천이고 데이터베이스에는 두지 않는다.
//! 읽는 규칙은 `plugins/verify-harness/scripts/py-guard.mjs` 의 `loadPyGuardConfig` 와 같아야 한다.
//! 토큰·Origin·Host·본문 크기는 `server` 가 먼저 본다. 여기서는 값만 본다.
use super::server::{bad, ApiError, ApiResult, ErrorKind, Method, Request, Response};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    fs, io,
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

const FILE: &str = "py-allow.json";
const MAX_PATHS: usize = 200;
const MAX_PATH_CHARS: usize = 1024;
/// 읽고 고쳐 쓰는 동안 다른 요청이 끼어들지 못하게 한다.
static WRITING: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Mode {
    Off,
    RustOnly,
    #[default]
    Auto,
    Always,
}

/// 화면이 보내는 값. 세 칸을 모두 적어야 하고 모르는 칸은 받지 않는다.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Guardrails {
    mode: Mode,
    block_python_exec: bool,
    allow_paths: Vec<String>,
}

impl Guardrails {
    /// 훅이 읽는 것과 같은 뜻으로 읽는다. 옛 이름 `scope` 는 `mode` 가 없거나 틀렸을 때만 본다.
    fn read(file: &Map<String, Value>) -> Self {
        let mode = ["mode", "scope"].iter().find_map(|key| Mode::deserialize(file.get(*key)?).ok());
        let paths = file.get("allowPaths").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
        Self {
            mode: mode.unwrap_or_default(),
            block_python_exec: file.get("blockPythonExec").and_then(Value::as_bool).unwrap_or_default(),
            allow_paths: paths.map(str::trim).filter(|path| !path.is_empty()).map(str::to_owned).collect(),
        }
    }

    fn checked(mut self) -> ApiResult<Self> {
        if self.allow_paths.len() > MAX_PATHS {
            return Err(bad(format!("allowPaths must not have more than {MAX_PATHS} entries")));
        }
        for path in &mut self.allow_paths {
            if path.chars().any(char::is_control) {
                return Err(bad("allowPaths must not contain control characters"));
            }
            *path = path.trim().to_owned();
            if path.is_empty() || path.chars().count() > MAX_PATH_CHARS {
                return Err(bad(format!("each allowPaths entry must have 1 to {MAX_PATH_CHARS} characters")));
            }
        }
        Ok(self)
    }

    /// 여기서 다루지 않는 칸(`allowModules`, 사람이 적은 메모 등)은 그대로 둔다.
    fn merge_into(self, file: &mut Map<String, Value>) {
        // 옛 판의 훅은 `scope` 만 읽는다. 이미 적혀 있으면 두 값이 어긋나지 않게 함께 바꾼다.
        if file.contains_key("scope") {
            file.insert("scope".into(), json!(self.mode));
        }
        file.insert("mode".into(), json!(self.mode));
        file.insert("blockPythonExec".into(), json!(self.block_python_exec));
        file.insert("allowPaths".into(), json!(self.allow_paths));
    }
}

/// 설정 파일의 자리. 홈 폴더를 모르면 자리도 없고, 그때는 이 API 만 실패한다.
#[derive(Clone, Debug)]
pub struct GuardrailsFile(Option<PathBuf>);

impl GuardrailsFile {
    /// `home` 은 `DOTSKILLS_HOME` 에 해당하는 폴더다.
    #[must_use]
    pub fn in_home(home: &Path) -> Self {
        Self(std::path::absolute(home.join(FILE)).ok())
    }

    /// 훅과 같은 자리: `DOTSKILLS_HOME`, 없으면 `~/.dotskills`.
    #[must_use]
    pub fn from_env() -> Self {
        let dir = |name| std::env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
        let user = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        let home = dir("DOTSKILLS_HOME").or_else(|| Some(dir(user)?.join(".dotskills")));
        home.map_or(Self(None), |home| Self::in_home(&home))
    }

    fn path(&self) -> ApiResult<&Path> {
        self.0.as_deref().ok_or_else(|| ApiError::new(ErrorKind::Internal, "home folder not found; set DOTSKILLS_HOME"))
    }

    /// 없으면 `None`. 읽을 수 없는 내용을 빈 설정으로 여기면 저장할 때 사람의 설정을 지운다.
    fn load(&self) -> ApiResult<Option<Map<String, Value>>> {
        let path = self.path()?;
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        serde_json::from_slice(&bytes).map(Some).map_err(|error| {
            ApiError::new(ErrorKind::Internal, format!("{} is not a JSON object: {error}", path.display()))
                .with("reason", "guardrails_unreadable")
                .with("path", path.display().to_string())
        })
    }

    fn view(&self) -> ApiResult<Response> {
        let file = self.load()?;
        let mut view = json!(Guardrails::read(file.as_ref().unwrap_or(&Map::new())));
        view["configPath"] = json!(self.path()?.display().to_string());
        view["exists"] = json!(file.is_some());
        Response::ok(view)
    }

    fn save(&self, input: Guardrails) -> ApiResult<Response> {
        let input = input.checked()?;
        let _writing = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
        let mut file = self.load()?.unwrap_or_default();
        input.merge_into(&mut file);
        let mut text = serde_json::to_vec_pretty(&file)?;
        text.push(b'\n');
        replace(self.path()?, &text)?;
        self.view()
    }
}

/// 같은 폴더의 임시 파일에 다 쓴 뒤 이름을 바꾼다. 훅은 옛 내용이나 새 내용만 보고 반쯤 쓴 파일은 보지 않는다.
fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let temp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let write = || {
        let mut out = fs::File::create(&temp)?;
        out.write_all(bytes)?;
        out.sync_all()?;
        drop(out);
        fs::rename(&temp, path)
    };
    write().inspect_err(|_| {
        let _ = fs::remove_file(&temp);
    })
}

pub(super) fn route(file: &GuardrailsFile, request: &Request) -> ApiResult<Response> {
    match request.method {
        Method::Get => file.view(),
        Method::Put => file.save(request.json()?),
        Method::Post | Method::Patch | Method::Delete => Err(ApiError::new(ErrorKind::MethodNotAllowed, "use GET or PUT")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(value: Value) -> Guardrails {
        Guardrails::read(value.as_object().unwrap())
    }

    fn input(paths: Vec<String>) -> Guardrails {
        Guardrails { mode: Mode::Auto, block_python_exec: false, allow_paths: paths }
    }

    #[test]
    fn reads_like_the_hook() {
        assert_eq!(read(json!({})), input(vec![]));
        for (file, mode) in [
            (json!({ "scope": "always" }), Mode::Always),
            (json!({ "mode": "off", "scope": "always" }), Mode::Off),
            (json!({ "mode": "typo", "scope": "rust-only" }), Mode::RustOnly),
            (json!({ "mode": "typo" }), Mode::Auto),
            (json!({ "mode": 3 }), Mode::Auto),
        ] {
            assert_eq!(read(file.clone()).mode, mode, "{file}");
        }
        let file = read(json!({ "blockPythonExec": true, "allowPaths": [" apps/a ", "", 3] }));
        assert_eq!((file.block_python_exec, file.allow_paths), (true, vec!["apps/a".to_owned()]));
        assert!(!read(json!({ "blockPythonExec": "yes" })).block_python_exec);
    }

    #[test]
    fn bounds_the_paths() {
        let long = |n: usize| "가".repeat(n);
        for bad in [vec![String::new()], vec!["  ".into()], vec!["a\0b".into()], vec!["a\n".into()], vec![long(MAX_PATH_CHARS + 1)], vec!["a".into(); MAX_PATHS + 1]] {
            assert!(input(bad.clone()).checked().is_err(), "{bad:?}");
        }
        assert_eq!(input(vec![" apps/a ".into()]).checked().unwrap().allow_paths, ["apps/a"]);
        assert!(input(vec![long(MAX_PATH_CHARS); MAX_PATHS]).checked().is_ok());
    }

    #[test]
    fn keeps_unknown_fields_and_moves_an_old_scope_along() {
        let mut file = json!({ "scope": "always", "allowModules": ["pip"], "approvedBy": "user" }).as_object().unwrap().clone();
        input(vec!["a".into()]).merge_into(&mut file);
        assert_eq!(Value::from(file), json!({ "scope": "auto", "mode": "auto", "blockPythonExec": false, "allowPaths": ["a"], "allowModules": ["pip"], "approvedBy": "user" }));
        let mut file = Map::new();
        input(vec![]).merge_into(&mut file);
        assert!(!file.contains_key("scope"));
    }

    #[test]
    fn a_failed_write_keeps_the_old_file_and_leaves_no_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        // 폴더는 파일로 바꿔치기할 수 없으므로 이름 바꾸기가 실패한다.
        let target = dir.path().join(FILE);
        fs::create_dir(&target).unwrap();
        fs::write(target.join("keep"), "x").unwrap();
        assert!(replace(&target, b"{}").is_err());
        assert!(target.join("keep").exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
