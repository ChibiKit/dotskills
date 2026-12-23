// 뼈대(ds11a1): `settings.json` 을 글자 단위로 읽고·검증하고·계획하고·고치는 순수 라이브러리.
// apply 본체(ds11a3)는 이 함수들을 그대로 불러 쓴다. 규칙의 단일 진실은 `.dualtrack/ds11a1/spec.md` 와
// `engine/tests/apply_settings_edit*.rs` 다.
//
// 이 모듈은 환경 변수(`std::env`)·`TEMP`/`TMP`·현재 작업 폴더를 읽지 않고, `serde_json` 으로 설정을 다시 직렬화하지 않는다
// (바꾸는 부분 말고는 바이트가 그대로여야 하므로 글자 위치 추적기를 직접 쓴다).
use crate::host::claude_apply::ApplyError;
use std::collections::BTreeSet;
use std::path::Path;
mod json;
mod plan;

/// 계획에 필요한 바깥 입력(모두 빌린다).
#[derive(Debug, Clone, Copy)]
pub struct PlanInput<'a> {
    /// 정본 이름 집합 `E` (`Active::enabled()` 를 소문자로 만든 것).
    pub canon: &'a BTreeSet<String>,
    /// 홈 경로 문자열(`\` · `/` · MSYS `/e/…` 어느 모양이든 된다; 훅 판정 때 [`normalize_path`] 로 정규화한다).
    pub home: &'a str,
    /// `active.json` 의 `base_hooks` 이름 목록(영역 A 에서 남길 훅 줄기; 비교는 소문자).
    pub base_hooks: &'a [String],
    /// `~/.claude/skills/` 직계 폴더 이름의 소문자 집합("플러그인이 다른 수단으로 켜져 있음" 판정용).
    pub skill_dirs: &'a BTreeSet<String>,
}

/// [`plan_settings`] 의 출력.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsPlan {
    /// 동작 줄의 몸통(`apply `/`plan ` 접두어 없음): `enable-plugin <키>` · `disable-plugin <키>` · `remove-hook <이벤트> <훅 글자>`.
    /// 플러그인 줄(파일 순서)이 먼저, 훅 줄(파일 순서)이 그 뒤다.
    pub actions: Vec<String>,
    /// 새 바이트. 바꿀 것이 없으면 `None`(동작 줄도 비어 있다).
    pub new_bytes: Option<Vec<u8>>,
}

/// `<path>` 의 바이트를 읽는다. 파일이 없으면 `Ok(None)`(만들지 않는다). 읽을 수 없으면(폴더이거나 권한 없음 …)
/// `Err(settings-unparseable)`.
pub fn read_settings(path: &Path) -> Result<Option<Vec<u8>>, ApplyError> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(ApplyError { code: "settings-unparseable", message: e.to_string() }),
    }
}

/// 문법(`settings-unparseable`)과 모양(`settings-shape`)만 검사한다. 문법이 먼저다: 둘 다 틀리면 `settings-unparseable`.
pub fn validate_settings(bytes: &[u8]) -> Result<(), ApplyError> {
    plan::validate(bytes)
}

/// 설정 바이트(`None` = 파일 없음 = 빈 설정)를 검증하고 동작 줄과 새 바이트를 계획한다. 아무것도 쓰지 않는다.
/// 오류(`settings-unparseable` · `settings-shape`)는 계획 전에 난다.
pub fn plan_settings(bytes: Option<&[u8]>, input: &PlanInput) -> Result<SettingsPlan, ApplyError> {
    match bytes {
        Some(bytes) => plan::plan(bytes, input),
        None => Ok(SettingsPlan { actions: Vec::new(), new_bytes: None }),
    }
}

/// 새 바이트를 `path` 에 원자적으로 쓴다. 임시 파일은 `path` 와 같은 폴더에 만들고(`TEMP`/`TMP` 안 씀) 교체한다.
/// 현재 바이트가 이미 같으면 쓰지 않고 `Ok(false)`(수정 시각 그대로), 썼으면 `Ok(true)`.
/// 읽기 전용 속성 파일·없는 파일·없는 폴더·열려 있는 파일 …은 `Err(write-failed)` 이고, 대상은 그대로이며 임시 파일을 남기지 않는다.
/// 이 함수는 파일을 새로 만들지 않는다. 되돌릴 때도 원래 바이트로 이 함수를 다시 부른다.
pub fn write_settings_atomic(path: &Path, bytes: &[u8]) -> Result<bool, ApplyError> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let fail = |e: std::io::Error| ApplyError { code: "write-failed", message: e.to_string() };
    let old = std::fs::read(path).map_err(fail)?;
    if old == bytes { return Ok(false); }
    let resolved = std::fs::canonicalize(path).map_err(fail)?;
    let path = resolved.as_path();
    let meta = std::fs::metadata(path).map_err(fail)?;
    if !meta.is_file() || meta.permissions().readonly() {
        return Err(fail(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "target is not writable")));
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(7);
    }
    let target = options.open(path).map_err(fail)?;
    drop(target);
    let parent = path.parent().ok_or_else(|| fail(std::io::Error::other("missing parent")))?;
    let (temp, mut file) = loop {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".dotskills-{id}.tmp"));
        let mut temp_options = std::fs::OpenOptions::new();
        temp_options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            temp_options.mode(0o600);
        }
        match temp_options.open(&candidate) {
            Ok(file) => break (candidate, file),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(fail(e)),
        }
    };
    let result = (|| -> std::io::Result<()> {
        file.write_all(bytes)?;
        file.sync_all()?;
        file.set_permissions(meta.permissions())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if file.metadata()?.permissions().mode() & 0o7777 != meta.permissions().mode() & 0o7777 {
                return Err(std::io::Error::other("could not preserve file mode"));
            }
        }
        drop(file);
        replace_file(&temp, path)
    })();
    if result.is_err() { let _ = std::fs::remove_file(&temp); }
    result.map_err(fail)?;
    Ok(true)
}

#[cfg(windows)]
fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" { fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32; }
    let from: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    // Both pointers address NUL-terminated strings for the duration of the call.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 1 | 8) } == 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }
}

#[cfg(not(windows))]
fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> { std::fs::rename(from, to) }

/// 훅 글자 = `command` + (인자가 하나라도 있으면) 공백 하나 + `args` 를 공백 하나로 이은 것.
pub fn hook_text(command: &str, args: &[String]) -> String {
    if args.is_empty() { command.to_owned() } else { format!("{} {}", command, args.join(" ")) }
}

/// `command` 를 스페이스·탭으로 나눈다. `"…"` · `'…'` 안은 한 덩어리이고 따옴표는 뗀다(역슬래시는 이스케이프가 아니다; 닫히지 않은 따옴표는
/// 끝까지; 줄바꿈은 구분자가 아니다). 따옴표 조각은 이웃 글자와 한 토큰으로 이어진다.
pub fn split_command_tokens(command: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut token = String::new();
    let mut quote = None;
    let mut active = false;
    for c in command.chars() {
        if let Some(q) = quote {
            if c == q { quote = None; } else { token.push(c); }
        } else if c == '\"' || c == '\'' {
            quote = Some(c); active = true;
        } else if c == ' ' || c == '\t' {
            if active { result.push(std::mem::take(&mut token)); active = false; }
        } else { active = true; token.push(c); }
    }
    if active { result.push(token); }
    result
}

/// 토큰을 경로 마디 목록으로 정규화한다: `\`→`/`, 소문자, MSYS `/e/…`·`/e`→`e:`, 빈 마디·`.` 제거, `..` 접기.
/// 맨 위(드라이브 마디 `x:` 포함)를 넘으면 `None`.
pub fn normalize_path(token: &str) -> Option<Vec<String>> {
    normalize_units(&token.encode_utf16().collect::<Vec<_>>())?
        .into_iter().map(|part| String::from_utf16(&part).ok()).collect()
}

// Keep unpaired UTF-16 units distinct from actual replacement characters.
fn lower_units(units: &[u16]) -> Vec<u16> {
    let mut out = Vec::new();
    let mut valid = String::new();
    for item in char::decode_utf16(units.iter().copied()) {
        match item {
            Ok(c) => valid.push(c),
            Err(e) => {
                out.extend(valid.to_lowercase().encode_utf16());
                valid.clear();
                out.push(e.unpaired_surrogate());
            }
        }
    }
    out.extend(valid.to_lowercase().encode_utf16());
    out
}
fn units(s: &str) -> Vec<u16> { s.encode_utf16().collect() }
fn drive(part: &[u16]) -> bool {
    part.len() == 2 && (part[0] as u8).is_ascii_alphabetic() && part[0] <= 127 && part[1] == b':' as u16
}
fn absolute(path: &[u16]) -> bool {
    path.first().is_some_and(|c| *c == b'/' as u16 || *c == b'\\' as u16)
        || path.split(|c| *c == b'/' as u16 || *c == b'\\' as u16).next().is_some_and(drive)
}
fn normalize_units(token: &[u16]) -> Option<Vec<Vec<u16>>> {
    let path: Vec<u16> = lower_units(token).into_iter().map(|c| if c == b'\\' as u16 { b'/' as u16 } else { c }).collect();
    let msys = path.first() == Some(&(b'/' as u16)) && path.get(1).is_some_and(|c| *c <= 127 && (*c as u8).is_ascii_alphabetic())
        && (path.len() == 2 || path.get(2) == Some(&(b'/' as u16)));
    let mut parts: Vec<Vec<u16>> = Vec::new();
    for part in path.split(|c| *c == b'/' as u16) {
        if part.is_empty() || part == units(".") { continue; }
        if part == units("..") {
            if parts.is_empty() || (parts.len() == 1 && drive(&parts[0])) { return None; }
            parts.pop();
        } else if msys && parts.is_empty() { let mut p = part.to_vec(); p.push(b':' as u16); parts.push(p); }
        else { parts.push(part.to_vec()); }
    }
    Some(parts)
}
fn split_units(command: &[u16]) -> Vec<Vec<u16>> {
    let mut result = Vec::new(); let mut token = Vec::new(); let mut quote = None; let mut active = false;
    for &c in command {
        if let Some(q) = quote { if c == q { quote = None; } else { token.push(c); } }
        else if c == b'"' as u16 || c == b'\'' as u16 { quote = Some(c); active = true; }
        else if c == b' ' as u16 || c == b'\t' as u16 { if active { result.push(std::mem::take(&mut token)); active = false; } }
        else { active = true; token.push(c); }
    }
    if active { result.push(token); } result
}
fn hook_is_removed_units(command: &[u16], args: &[Vec<u16>], input: &PlanInput) -> bool {
    let Some(home) = normalize_units(&units(input.home)) else { return false; };
    split_units(command).into_iter().chain(args.iter().cloned()).any(|token| {
        if !absolute(&token) { return false; }
        let Some(path) = normalize_units(&token) else { return false; };
        if !path.starts_with(&home) { return false; }
        let tail = &path[home.len()..];
        if !home.is_empty() && tail.len() >= 3 && tail[0] == units(".claude") && tail[1] == units("hooks") {
            let mut stem = tail.last().expect("nonempty").as_slice();
            for ext in [".js", ".mjs", ".cjs", ".sh", ".ps1", ".cmd", ".bat", ".exe"] {
                let suffix = units(ext);
                if stem.ends_with(&suffix) { stem = &stem[..stem.len()-suffix.len()]; break; }
            }
            let suffix = units("-hook");
            if stem.ends_with(&suffix) { stem = &stem[..stem.len()-suffix.len()]; }
            return !(stem == units("dotskills") || stem.starts_with(&units("dotskills-")) || input.base_hooks.iter().any(|name| lower_units(&units(name)) == stem));
        }
        if tail.len() >= 4 && tail[0] == units(".claude") && tail[1] == units("skills") {
            return !input.canon.iter().any(|name| units(name) == tail[2]);
        }
        false
    })
}

/// ? ??? ?? ????.
pub fn hook_is_removed(command: &str, args: &[String], input: &PlanInput) -> bool {
    hook_is_removed_units(&units(command), &args.iter().map(|s| units(s)).collect::<Vec<_>>(), input)
}
