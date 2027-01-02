//! 요청 읽기: 머리를 형식 있는 값으로 바꾼다. 연결·시간·권한은 `server` 가 본다.
use super::base::SeenNodes;
type SeenBase = (i64, Option<SeenNodes>);
use super::server::{bad, ApiResult};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Patch,
    Put,
    Delete,
    /// 어느 경로도 받지 않는 메서드. 경로 표(`routes`)에서 걸러져 처리하는 쪽에 닿지 않는다.
    Unknown,
}

impl Method {
    /// `HEAD` 는 `GET` 으로 처리하고 본문만 보내지 않는다(`is_head`).
    fn parse(text: &str) -> Self {
        match text {
            "GET" | "HEAD" => Self::Get,
            "POST" => Self::Post,
            "PATCH" => Self::Patch,
            "PUT" => Self::Put,
            "DELETE" => Self::Delete,
            _ => Self::Unknown,
        }
    }

    /// `Allow` 헤더에 적는 이름.
    pub(super) fn allow(self) -> &'static str {
        match self {
            Self::Get => "GET, HEAD",
            Self::Post => "POST",
            Self::Patch => "PATCH",
            Self::Put => "PUT",
            Self::Delete => "DELETE",
            Self::Unknown => "",
        }
    }

    pub(super) fn mutates(self) -> bool {
        match self {
            Self::Get | Self::Unknown => false,
            Self::Post | Self::Patch | Self::Put | Self::Delete => true,
        }
    }
}

#[derive(Debug)]
pub struct Request {
    pub method: Method,
    /// 디코딩한 경로 조각. 조각 안의 `/` 나 `..` 는 구분자로 다시 해석하지 않는다.
    pub segments: Vec<String>,
    query: Vec<(String, String)>,
    headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Request {
    pub fn headers<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a str> {
        self.headers.iter().filter(move |(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
    }

    /// 빈 값(`?status=`)은 없는 것으로 본다.
    pub fn query(&self, name: &str) -> Option<&str> {
        self.query.iter().find(|(key, value)| key == name && !value.is_empty()).map(|(_, value)| value.as_str())
    }

    pub fn query_int(&self, name: &str, default: i64, range: std::ops::RangeInclusive<i64>) -> ApiResult<i64> {
        let Some(raw) = self.query(name) else { return Ok(default) };
        raw.parse().ok().filter(|value| range.contains(value)).ok_or_else(|| bad(format!("{name} must be an integer in {range:?}")))
    }

    pub fn json<T: DeserializeOwned>(&self) -> ApiResult<T> {
        let body: &[u8] = if self.body.is_empty() { b"{}" } else { &self.body };
        serde_json::from_slice(body).map_err(|error| bad(format!("invalid JSON body: {error}")))
    }

    /// 어느 브리프를 보고 보낸 요청인지(`briefHash`)를 떼어 내고 나머지를 읽는다.
    pub fn json_with_brief<T: DeserializeOwned>(&self) -> ApiResult<(T, Option<String>)> {
        self.json_without("briefHash", |value| value.as_str().map(str::to_owned).ok_or_else(|| bad("briefHash must be a string")))
    }

    /// 명세의 어느 판(`baseVersion`)과 어느 노드(`baseNodes`, ID 마다 `updatedAt`)를 보고 고친 요청인지를 떼어 내고 나머지를 읽는다.
    pub fn json_with_base<T: DeserializeOwned>(&self) -> ApiResult<(T, Option<SeenBase>)> {
        let mut body: Map<String, Value> = self.json()?;
        let version = take(&mut body, "baseVersion", |value| {
            value.as_i64().filter(|version| *version >= 1).ok_or_else(|| bad("baseVersion must be a positive integer"))
        })?;
        let nodes = take(&mut body, "baseNodes", |value| {
            let seen = value.as_object().and_then(|nodes| nodes.iter().map(|(id, at)| Some((id.parse().ok()?, at.as_str()?.to_owned()))).collect());
            seen.ok_or_else(|| bad("baseNodes must map node ids to their updatedAt"))
        })?;
        match (version, nodes) {
            (None, Some(_)) => Err(bad("baseNodes goes with baseVersion")),
            (version, nodes) => Ok((rest(body)?, version.map(|version| (version, nodes)))),
        }
    }

    fn json_without<T: DeserializeOwned, F>(&self, field: &str, read: impl FnOnce(&Value) -> ApiResult<F>) -> ApiResult<(T, Option<F>)> {
        let mut body: Map<String, Value> = self.json()?;
        let found = take(&mut body, field, read)?;
        Ok((rest(body)?, found))
    }
}

/// 없거나 `null` 인 필드는 보내지 않은 것이다.
fn take<F>(body: &mut Map<String, Value>, field: &str, read: impl FnOnce(&Value) -> ApiResult<F>) -> ApiResult<Option<F>> {
    body.remove(field).filter(|value| !value.is_null()).as_ref().map(read).transpose()
}

fn rest<T: DeserializeOwned>(body: Map<String, Value>) -> ApiResult<T> {
    serde_json::from_value(body.into()).map_err(|error| bad(format!("invalid JSON body: {error}")))
}

/// 머리를 다 읽지 못했거나 잘못된 요청에도 답해야 하므로 받은 바이트에서 바로 본다.
pub(super) fn is_head(received: &[u8]) -> bool {
    received.starts_with(b"HEAD ")
}

pub(super) fn parse_head(raw: &[u8]) -> ApiResult<Request> {
    let text = std::str::from_utf8(raw).map_err(|_| bad("request head is not UTF-8"))?;
    let mut lines = text.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    if text.split("\r\n").any(|line| line.contains(|c: char| c.is_control() && c != '\t')) {
        return Err(bad("control character in the request head"));
    }
    let [method, target, version] = request_line.split(' ').collect::<Vec<_>>()[..] else {
        return Err(bad("malformed request line"));
    };
    if !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return Err(bad("unsupported HTTP version"));
    }
    let method = Method::parse(method);
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let path = path.strip_prefix('/').ok_or_else(|| bad("request target must start with /"))?;
    let segments = if path.is_empty() { Vec::new() } else { path.split('/').map(|part| decode(part, false)).collect::<ApiResult<_>>()? };
    let query = query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            Ok((decode(key, true)?, decode(value, true)?))
        })
        .collect::<ApiResult<_>>()?;
    let headers = lines
        .map(|line| {
            let (name, value) = line.split_once(':').ok_or_else(|| bad("malformed header"))?;
            // 이름 앞뒤 공백과 줄 접기는 프록시마다 해석이 달라 거절한다.
            if name.is_empty() || !name.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)) {
                return Err(bad("malformed header name"));
            }
            Ok((name.to_owned(), value.trim().to_owned()))
        })
        .collect::<ApiResult<_>>()?;
    Ok(Request { method, segments, query, headers, body: Vec::new() })
}

fn decode(text: &str, plus_is_space: bool) -> ApiResult<String> {
    let mut out = Vec::with_capacity(text.len());
    let mut bytes = text.bytes();
    while let Some(byte) = bytes.next() {
        out.push(match byte {
            b'%' => {
                let mut digit = || bytes.next().and_then(|byte| char::from(byte).to_digit(16));
                match (digit(), digit()) {
                    (Some(high), Some(low)) => (high * 16 + low) as u8,
                    _ => return Err(bad("invalid percent encoding")),
                }
            }
            b'+' if plus_is_space => b' ',
            other => other,
        });
    }
    String::from_utf8(out).ok().filter(|text| !text.contains('\0')).ok_or_else(|| bad("percent encoding is not valid UTF-8 text"))
}
