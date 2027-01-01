//! 산출물 파일. 이름은 번호와 형식으로, 폴더는 데이터베이스마다 따로 정하고, 명령줄과 HTTP 가 같은 길로 쓰고 읽는다.
use super::{
    api::{id, Hub},
    reply::Response,
    request::Request,
    server::{bad, ApiError, ApiResult, ErrorKind},
    store::{HubStore, NewArtifact, ARTIFACT_DIR, DEFAULT_DB},
    types::*,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

/// 파일 하나의 상한.
pub const MAX_BYTES: usize = 20 * 1024 * 1024;
/// 부모 출처의 쿠키·토큰·API 에 닿지 못하게 하면서 목업의 스크립트는 돌게 한다.
pub const SANDBOX_CSP: &str = "sandbox allow-scripts; default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'";

/// 파일 내용 말고 부르는 쪽이 정하는 것. 해시와 크기는 내용에서 직접 잰다.
#[derive(Debug, Clone)]
pub struct ArtifactMeta {
    pub title: String,
    pub mime_type: ArtifactMime,
    pub issue_id: Option<IssueId>,
    pub spec_id: Option<SpecId>,
    pub created_by: String,
}

impl HubStore {
    pub fn save_artifact(&mut self, meta: &ArtifactMeta, content: &[u8]) -> HubResult<Artifact> {
        if content.len() > MAX_BYTES {
            return Err(too_large());
        }
        let new = NewArtifact {
            title: meta.title.clone(),
            mime_type: meta.mime_type,
            sha256: format!("{:x}", Sha256::digest(content)),
            size_bytes: content.len() as i64,
            issue_id: meta.issue_id,
            spec_id: meta.spec_id,
            created_by: meta.created_by.clone(),
        };
        let base = base(self.path());
        let folder = own_folder(self.path());
        let (mut written, mut taken) = (None, false);
        let added = self.add_artifact(&new, |row| {
            for folder in [ARTIFACT_DIR, &folder] {
                fs::create_dir_all(base.join(folder))?;
                confined(&base, folder)?;
            }
            let path = base.join(&row.rel_path);
            // 이미 있는 파일은 누구의 것인지 알 수 없다. 같은 폴더의 다른 데이터베이스나 커밋 전에 죽은 실행이 남겼을 수 있다.
            let mut file = fs::File::create_new(&path).map_err(|error| {
                taken = error.kind() == io::ErrorKind::AlreadyExists;
                if taken { HubError::Io { message: format!("{} already exists and this database did not record it, so it was kept; try again to save under the next free number", row.rel_path) } } else { error.into() }
            })?;
            written = Some(path);
            file.write_all(content)?;
            Ok(())
        });
        if let (Err(_), Some(path)) = (&added, written) {
            let _ = fs::remove_file(path);
        }
        if taken {
            // 충돌을 알린 뒤에도 같은 번호에서 계속 막히지 않게, 파일이 있는 번호를 지나간다.
            let folder = base.join(folder);
            self.skip_artifact_numbers(|id| ArtifactMime::ALL.iter().any(|mime| folder.join(file_name(id, *mime)).symlink_metadata().is_ok()))?;
        }
        added
    }

    /// 파일은 번호와 형식, 그리고 행에 적힌 폴더로 찾는다. 기록된 크기·해시와 다르면 다른 데이터베이스가 덮어쓴 것일 수 있어 내주지 않는다.
    pub fn read_artifact(&self, id: ArtifactId) -> HubResult<(Artifact, Vec<u8>)> {
        let artifact = self.get_artifact(id)?;
        let base = base(self.path());
        let missing = || HubError::not_found("artifact file", id);
        let folder = recorded_folder(&artifact);
        if !base.join(folder).is_dir() {
            return Err(missing());
        }
        confined(&base, folder)?;
        let path = self.artifact_path(&artifact);
        if !path.symlink_metadata().map_err(|_| missing())?.is_file() {
            return Err(HubError::InvalidPath { path: path.display().to_string(), problem: PathProblem::NotRegularFile });
        }
        let content = fs::read(path)?;
        if content.len() as i64 != artifact.size_bytes || format!("{:x}", Sha256::digest(&content)) != artifact.sha256 {
            return Err(HubError::Io {
                message: format!("the stored file of {id} does not match its recorded size and SHA-256; another database in the same folder may have replaced it"),
            });
        }
        Ok((artifact, content))
    }

    pub fn artifact_path(&self, artifact: &Artifact) -> PathBuf {
        base(self.path()).join(recorded_folder(artifact)).join(file_name(artifact.id, artifact.mime_type))
    }
}

/// 올릴 파일을 읽는다. 상한을 넘는 파일은 내용을 읽기 전에 거절하고, 읽는 사이 커지거나 길이를 알 수 없는 파일도 상한까지만 읽는다.
pub fn read_source(path: &Path) -> HubResult<Vec<u8>> {
    let file = fs::File::open(path)?;
    let length = file.metadata()?.len();
    if length > MAX_BYTES as u64 {
        return Err(too_large());
    }
    let mut content = Vec::with_capacity(length as usize + 1);
    file.take(MAX_BYTES as u64 + 1).read_to_end(&mut content)?;
    Ok(content)
}

fn too_large() -> HubError {
    InputProblem::ArtifactTooLarge { max_bytes: MAX_BYTES }.into()
}

fn base(db: &Path) -> PathBuf {
    match db.parent() {
        Some(dir) if !dir.as_os_str().is_empty() => dir.into(),
        Some(_) | None => ".".into(),
    }
}

fn file_name(id: ArtifactId, mime: ArtifactMime) -> String {
    format!("{id}.{}", mime.extension())
}

const OWN_PREFIX: &str = "db-";
const OWN_DIGITS: usize = 16;

/// 이 데이터베이스가 새 파일을 두는 폴더. 번호는 데이터베이스마다 따로 세므로 같은 폴더를 함께 쓰면 서로 덮어쓴다.
/// 기본 이름은 v2.0.0 과 같은 `hub-artifacts` 를, 다른 이름은 그 아래 파일 이름의 해시로 정한 폴더를 쓴다.
fn own_folder(db: &Path) -> String {
    let name = db.file_name().unwrap_or_default();
    if Path::new(DEFAULT_DB).file_name() == Some(name) {
        return ARTIFACT_DIR.into();
    }
    let hash = format!("{:x}", Sha256::digest(name.as_encoded_bytes()));
    format!("{ARTIFACT_DIR}/{OWN_PREFIX}{}", &hash[..OWN_DIGITS])
}

/// 행에 적을 경로.
pub(super) fn rel_path(db: &Path, id: ArtifactId, mime: ArtifactMime) -> String {
    format!("{}/{}", own_folder(db), file_name(id, mime))
}

/// 저장할 때 적어 둔 폴더. 데이터베이스의 이름이 바뀌어도 제 파일을 찾는다.
/// `own_folder` 가 만드는 꼴만 받아들이고, 다른 글자는 모두 v2.0.0 이 쓰던 `hub-artifacts` 로 본다.
fn recorded_folder(artifact: &Artifact) -> &str {
    let folder = artifact.rel_path.rsplit_once('/').map_or("", |(folder, _)| folder);
    let own = folder.strip_prefix(ARTIFACT_DIR).and_then(|rest| rest.strip_prefix('/')).and_then(|rest| rest.strip_prefix(OWN_PREFIX));
    match own {
        Some(hash) if hash.len() == OWN_DIGITS && hash.bytes().all(|byte| byte.is_ascii_hexdigit()) => folder,
        Some(_) | None => ARTIFACT_DIR,
    }
}

/// 저장 폴더가 링크로 바뀌어 다른 곳을 가리키면 거절한다.
fn confined(base: &Path, folder: &str) -> HubResult<()> {
    let dir = base.join(folder).canonicalize()?;
    if dir != base.canonicalize()?.join(folder) {
        return Err(HubError::InvalidPath {
            path: dir.display().to_string(),
            problem: PathProblem::FolderMoved,
        });
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Upload {
    issue_id: Option<IssueId>,
    spec_id: Option<SpecId>,
    title: String,
    mime_type: String,
    content_base64: String,
    #[serde(default)]
    created_by: String,
}

pub fn upload(request: &Request) -> ApiResult<(ArtifactMeta, Vec<u8>)> {
    let input: Upload = request.json()?;
    let mime_type = input.mime_type.parse().map_err(|e: HubError| ApiError::new(ErrorKind::UnsupportedMime, e.to_string()))?;
    let content = decode_base64(&input.content_base64).ok_or_else(|| bad("contentBase64 is not valid base64"))?;
    let Upload { title, issue_id, spec_id, created_by, .. } = input;
    Ok((ArtifactMeta { title, mime_type, issue_id, spec_id, created_by }, content))
}

pub fn raw(hub: &Hub, artifact: &str) -> ApiResult<Response> {
    let (artifact, content) = hub.store()?.read_artifact(id("artifact", artifact)?)?;
    let mime = artifact.mime_type;
    let (kind, scripted) = match mime {
        ArtifactMime::Html | ArtifactMime::Svg => (format!("{mime}; charset=utf-8"), true),
        // 마크다운은 화면에 글자 그대로 보여 준다. `text/markdown` 으로 내면 브라우저가 내려받기로 바꾼다.
        ArtifactMime::Json => (format!("{mime}; charset=utf-8"), false),
        ArtifactMime::Text | ArtifactMime::Markdown => ("text/plain; charset=utf-8".into(), false),
        ArtifactMime::Png | ArtifactMime::Jpeg | ArtifactMime::Webp => (mime.to_string(), false),
    };
    let response = Response::bytes(kind, content).header("Referrer-Policy", "no-referrer");
    Ok(if scripted { response.header("Content-Security-Policy", SANDBOX_CSP) } else { response })
}

/// 표준 알파벳, 패딩 필수(RFC 4648 4절). 공백과 남는 비트는 거절한다.
pub fn decode_base64(text: &str) -> Option<Vec<u8>> {
    let bytes = text.as_bytes();
    if !bytes.len().is_multiple_of(4) {
        return None;
    }
    let data = text.strip_suffix("==").or_else(|| text.strip_suffix('=')).unwrap_or(text).as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in data.chunks(4) {
        let mut bits = 0u32;
        for byte in chunk {
            let value = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => return None,
            };
            bits = bits << 6 | u32::from(value);
        }
        let spare = match chunk.len() {
            4 => 0,
            3 => 2,
            2 => 4,
            _ => return None,
        };
        if bits & ((1 << spare) - 1) != 0 {
            return None;
        }
        let whole = (bits >> spare).to_be_bytes();
        out.extend_from_slice(&whole[4 - (chunk.len() - 1)..]);
    }
    Some(out)
}
