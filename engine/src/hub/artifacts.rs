//! 산출물 파일. 이름은 번호와 형식으로만 정하고, 명령줄과 HTTP 가 같은 길로 쓰고 읽는다.
use super::{
    api::{id, Hub},
    server::{bad, ApiError, ApiResult, ErrorKind, Request, Response},
    store::{HubStore, NewArtifact, ARTIFACT_DIR},
    types::*,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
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
            return Err(HubError::invalid(format!("an artifact must not exceed {MAX_BYTES} bytes")));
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
        let mut written = None;
        let added = self.add_artifact(&new, |row| {
            fs::create_dir_all(base.join(ARTIFACT_DIR))?;
            confined(&base)?;
            let path = base.join(&row.rel_path);
            // 번호는 다시 쓰이지 않으므로, 이미 있는 파일은 커밋 전에 죽은 실행이 남긴 것이다.
            if path.symlink_metadata().is_ok() {
                fs::remove_file(&path)?;
            }
            let mut file = fs::File::create_new(&path)?;
            written = Some(path);
            file.write_all(content)?;
            Ok(())
        });
        if let (Err(_), Some(path)) = (&added, written) {
            let _ = fs::remove_file(path);
        }
        added
    }

    /// 저장된 경로 글자를 믿지 않고 번호와 형식으로 파일을 찾는다.
    pub fn read_artifact(&self, id: ArtifactId) -> HubResult<(Artifact, Vec<u8>)> {
        let artifact = self.get_artifact(id)?;
        let base = base(self.path());
        let missing = || HubError::not_found("artifact file", id);
        if !base.join(ARTIFACT_DIR).is_dir() {
            return Err(missing());
        }
        confined(&base)?;
        let path = self.artifact_path(&artifact);
        if !path.symlink_metadata().map_err(|_| missing())?.is_file() {
            return Err(HubError::InvalidPath { path: path.display().to_string(), reason: "not a regular file" });
        }
        Ok((artifact, fs::read(path)?))
    }
}

fn base(db: &Path) -> PathBuf {
    match db.parent() {
        Some(dir) if !dir.as_os_str().is_empty() => dir.into(),
        Some(_) | None => ".".into(),
    }
}

/// 저장 폴더가 링크로 바뀌어 다른 곳을 가리키면 거절한다.
fn confined(base: &Path) -> HubResult<()> {
    let dir = base.join(ARTIFACT_DIR).canonicalize()?;
    if dir != base.canonicalize()?.join(ARTIFACT_DIR) {
        return Err(HubError::InvalidPath {
            path: dir.display().to_string(),
            reason: "the artifact folder points somewhere else",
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
