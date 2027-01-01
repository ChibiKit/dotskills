//! `py-guard` 훅의 예외 설정(`<DOTSKILLS_HOME>/py-allow.json`)을 화면에서 읽고 쓴다. 이 파일이 단일 원천이고 데이터베이스에는 두지 않는다.
//! 읽는 규칙은 `plugins/verify-harness/scripts/py-guard.mjs` 의 `loadPyGuardConfig` 와 같아야 한다.
//! 토큰·Origin·Host·본문 크기는 `server` 가 먼저 본다. 여기서는 값만 본다.
use super::{
    reply::Response,
    request::{Method, Request},
    server::{bad, not_found, ApiError, ApiResult, ErrorKind},
};
use serde::{de::IgnoredAny, Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs, io,
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

const FILE: &str = "py-allow.json";
const MAX_PATHS: usize = 200;
const MAX_PATH_CHARS: usize = 1024;
/// 읽고 고쳐 쓰는 동안 이 프로세스의 다른 요청이 끼어들지 못하게 한다. 다른 프로세스는 `exclusive` 가 막는다.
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

/// 파일에 적힌 칸 하나. 이름표와 값은 적힌 글자 그대로라서, 값을 해석하면 깨지는 숫자도 그대로 다시 쓴다.
#[derive(Debug)]
struct Member {
    name: String,
    key: String,
    raw: String,
}

/// JSON 객체의 맨 바깥 칸들. 적힌 순서를 지킨다.
#[derive(Debug, Default)]
struct Members(Vec<Member>);

impl Members {
    fn parse(text: &str) -> serde_json::Result<Self> {
        // 모양은 여기서 모두 검사한다. 아래는 칸의 경계만 찾는다.
        serde_json::from_str::<HashMap<String, IgnoredAny>>(text)?;
        let mut rest = text.trim_start().strip_prefix('{').unwrap_or_default();
        let mut members = Vec::new();
        while let Some(key) = next_token(&mut rest)? {
            let raw = next_token(&mut rest)?.unwrap_or_default();
            members.push(Member { name: serde_json::from_str(key)?, key: key.to_owned(), raw: raw.to_owned() });
        }
        Ok(Self(members))
    }

    /// 같은 이름이 여럿이면 훅의 `JSON.parse` 처럼 뒤의 것이 이긴다.
    fn get(&self, name: &str) -> serde_json::Result<Option<Value>> {
        self.0.iter().rfind(|member| member.name == name).map(|member| serde_json::from_str(&member.raw)).transpose()
    }

    /// 있던 자리에 쓰고, 없으면 끝에 붙인다.
    fn set(&mut self, name: &str, value: &impl Serialize) -> serde_json::Result<()> {
        let raw = serde_json::to_string_pretty(value)?.replace('\n', "\n  ");
        let member = Member { name: name.to_owned(), key: serde_json::to_string(name)?, raw };
        let at = self.0.iter().position(|member| member.name == name).unwrap_or(self.0.len());
        self.0.retain(|member| member.name != name);
        self.0.insert(at, member);
        Ok(())
    }

    fn to_text(&self) -> String {
        let lines: Vec<_> = self.0.iter().map(|Member { key, raw, .. }| format!("  {key}: {raw}")).collect();
        format!("{{\n{}\n}}\n", lines.join(",\n"))
    }
}

/// 이미 검사한 객체 안에서 다음 이름이나 값을 글자 그대로 떼어 낸다. 객체가 끝나면 `None`.
fn next_token<'a>(rest: &mut &'a str) -> serde_json::Result<Option<&'a str>> {
    let text = rest.trim_start_matches([' ', '\t', '\r', '\n', ',', ':']);
    if text.starts_with('}') {
        return Ok(None);
    }
    let mut values = serde_json::Deserializer::from_str(text).into_iter::<IgnoredAny>();
    let found = values.next().transpose()?;
    let (token, after) = text.split_at(values.byte_offset());
    *rest = after;
    Ok(found.map(|_| token))
}

/// 화면이 보내는 값. 세 칸을 모두 적어야 하고 모르는 칸은 받지 않는다.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Save {
    mode: Mode,
    block_python_exec: bool,
    allow_paths: Vec<String>,
    /// 어느 값을 보고 고쳤는지(`version`). 없으면 견주지 않고 바꾼다.
    #[serde(default)]
    base_version: Option<String>,
}

impl Save {
    /// 구조체는 이름 없이 순서대로 적은 배열로도 읽히므로 객체인지 먼저 본다.
    fn read(request: &Request) -> ApiResult<Self> {
        request.json::<Map<String, Value>>()?;
        request.json()
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Guardrails {
    mode: Mode,
    block_python_exec: bool,
    allow_paths: Vec<String>,
}

impl Guardrails {
    /// 훅이 읽는 것과 같은 뜻으로 읽는다. 옛 이름 `scope` 는 `mode` 가 없거나 틀렸을 때만 본다.
    fn read(file: &Members) -> serde_json::Result<Self> {
        let modes = [file.get("mode")?, file.get("scope")?];
        let paths = file.get("allowPaths")?;
        let paths = paths.as_ref().and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
        Ok(Self {
            mode: modes.iter().flatten().find_map(|value| Mode::deserialize(value).ok()).unwrap_or_default(),
            block_python_exec: file.get("blockPythonExec")?.and_then(|value| value.as_bool()).unwrap_or_default(),
            allow_paths: paths.map(str::trim).filter(|path| !path.is_empty()).map(str::to_owned).collect(),
        })
    }

    fn checked(mut self) -> ApiResult<Self> {
        let count = self.allow_paths.len();
        if count > MAX_PATHS {
            return Err(bad(format!("allowPaths must not have more than {MAX_PATHS} entries"))
                .with("reason", "guardrails_too_many_paths")
                .with("maxPaths", MAX_PATHS)
                .with("count", count));
        }
        for path in &mut self.allow_paths {
            if path.chars().any(char::is_control) {
                return Err(bad("allowPaths must not contain control characters").with("reason", "guardrails_path_control"));
            }
            *path = path.trim().to_owned();
            let chars = path.chars().count();
            if path.is_empty() {
                return Err(bad("an allowPaths entry must not be empty"));
            }
            if chars > MAX_PATH_CHARS {
                return Err(bad(format!("each allowPaths entry must have at most {MAX_PATH_CHARS} characters"))
                    .with("reason", "guardrails_path_too_long")
                    .with("maxChars", MAX_PATH_CHARS)
                    .with("count", chars));
            }
        }
        Ok(self)
    }

    /// 화면이 고치는 세 값만 견준다. 다른 칸이 바뀐 것은 저장할 때 그대로 남으므로 충돌이 아니다.
    fn version(&self) -> String {
        format!("{:x}", Sha256::digest(json!(self).to_string()))
    }

    /// 여기서 다루지 않는 칸(`allowModules`, 사람이 적은 메모 등)은 그대로 둔다.
    fn merge_into(&self, file: &mut Members) -> serde_json::Result<()> {
        // 옛 판의 훅은 `scope` 만 읽는다. 이미 적혀 있으면 두 값이 어긋나지 않게 함께 바꾼다.
        if file.0.iter().any(|member| member.name == "scope") {
            file.set("scope", &self.mode)?;
        }
        file.set("mode", &self.mode)?;
        file.set("blockPythonExec", &self.block_python_exec)?;
        file.set("allowPaths", &self.allow_paths)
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
    fn load(&self) -> ApiResult<Option<(Guardrails, Members)>> {
        let path = self.path()?;
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let unreadable = |error: &dyn std::fmt::Display| {
            ApiError::new(ErrorKind::Internal, format!("{} is not a JSON object: {error}", path.display()))
                .with("reason", "guardrails_unreadable")
                .with("path", path.display().to_string())
        };
        let text = std::str::from_utf8(&bytes).map_err(|error| unreadable(&error))?;
        let parsed = Members::parse(text).and_then(|file| Ok((Guardrails::read(&file)?, file)));
        parsed.map(Some).map_err(|error| unreadable(&error))
    }

    fn view(&self) -> ApiResult<Response> {
        let file = self.load()?;
        let exists = file.is_some();
        self.show(&file.map(|(settings, _)| settings).unwrap_or_default(), exists)
    }

    fn show(&self, settings: &Guardrails, exists: bool) -> ApiResult<Response> {
        let mut view = json!(settings);
        view["version"] = json!(settings.version());
        view["configPath"] = json!(self.path()?.display().to_string());
        view["exists"] = json!(exists);
        Response::ok(view)
    }

    fn save(&self, Save { mode, block_python_exec, allow_paths, base_version }: Save) -> ApiResult<Response> {
        let input = Guardrails { mode, block_python_exec, allow_paths }.checked()?;
        let _writing = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
        let _others = exclusive(self.path()?)?;
        let (now, mut file) = self.load()?.unwrap_or_default();
        if base_version.is_some_and(|seen| seen != now.version()) {
            return Err(ApiError::new(ErrorKind::SettingsChanged, "the settings changed after they were read; read them again before saving"));
        }
        input.merge_into(&mut file)?;
        replace(self.path()?, file.to_text().as_bytes())?;
        // 다시 읽으면 그사이 다른 쪽이 저장한 값을 이 요청의 답으로 줄 수 있다.
        self.show(&input, true)
    }
}

/// 같은 설정을 쓰는 다른 허브(프로젝트마다 하나씩 뜬다)와 차례를 지킨다. 돌려준 파일을 닫으면 풀린다.
/// 설정 파일은 이름을 바꿔치기하므로 잠글 수 없어 곁의 빈 파일을 잠그고, 지우면 두 쪽이 다른 파일을 잠글 수 있어 남겨 둔다.
fn exclusive(path: &Path) -> io::Result<fs::File> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let file = fs::File::options().create(true).truncate(false).write(true).open(path.with_extension("json.lock"))?;
    file.lock()?;
    Ok(file)
}

/// 같은 폴더의 임시 파일에 다 쓴 뒤 이름을 바꾼다. 훅은 옛 내용이나 새 내용만 보고 반쯤 쓴 파일은 보지 않는다.
fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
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

/// 받는 메서드는 `routes` 의 표가 먼저 거른다.
pub(super) fn route(file: &GuardrailsFile, request: &Request) -> ApiResult<Response> {
    match request.method {
        Method::Get => file.view(),
        Method::Put => file.save(Save::read(request)?),
        Method::Post | Method::Patch | Method::Delete | Method::Unknown => Err(not_found("route", "/api/guardrails")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(value: Value) -> Guardrails {
        Guardrails::read(&Members::parse(&value.to_string()).unwrap()).unwrap()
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
        let mut file = Members::parse("\t{\"scope\":\"always\" , \"allowModules\":[ \"pip\"],\r\n\"auditId\":18446744073709551617}\n").unwrap();
        input(vec!["a".into()]).merge_into(&mut file).unwrap();
        let expected = r#"{
  "scope": "auto",
  "allowModules": [ "pip"],
  "auditId": 18446744073709551617,
  "mode": "auto",
  "blockPythonExec": false,
  "allowPaths": [
    "a"
  ]
}
"#;
        assert_eq!(file.to_text(), expected);
        assert_eq!(Members::parse(expected).unwrap().to_text(), expected, "다시 읽고 써도 같다");
        let mut file = Members::parse("{}").unwrap();
        input(vec![]).merge_into(&mut file).unwrap();
        assert_eq!(file.get("scope").unwrap(), None);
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
