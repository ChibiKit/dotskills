//! 루프백 전용 HTTP/1.1 서버. 요청을 읽기 전에 Host·토큰·Origin·크기를 확인하고, 통과한 요청만 `api` 로 넘긴다.
//! 연결 하나에 요청 하나만 처리한다(`Connection: close`). SSE 연결만 오래 유지한다.
use super::{api, artifacts, guardrails, sse, types::HubError};
use serde::de::DeserializeOwned;
use serde_json::{json, Map, Value};
use std::{
    fmt,
    io::{self, Read, Write},
    net::{Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub const JSON_BODY_LIMIT: usize = 2 * 1024 * 1024;
pub const ARTIFACT_BODY_LIMIT: usize = 20 * 1024 * 1024;
const HEAD_LIMIT: usize = 16 * 1024;
const MAX_CONNECTIONS: usize = 128;
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
/// 막힌 읽기가 종료 신호를 확인하는 간격.
const TICK: Duration = Duration::from_millis(200);
const JSON: &str = "application/json; charset=utf-8";

pub type ApiResult<T> = Result<T, ApiError>;

/// 저장소에 닿기 전에 걸린 오류. 그 뒤의 오류는 `HubError` 의 코드를 그대로 쓴다.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorKind {
    BadRequest,
    CsrfInvalid,
    OriginForbidden,
    HostForbidden,
    NotFound,
    MethodNotAllowed,
    Timeout,
    LengthRequired,
    PayloadTooLarge,
    UnsupportedMime,
    HeadersTooLarge,
    Internal,
    Busy,
}

impl ErrorKind {
    pub fn parts(self) -> (u16, &'static str) {
        match self {
            Self::BadRequest => (400, "bad_request"),
            Self::CsrfInvalid => (403, "csrf_invalid"),
            Self::OriginForbidden => (403, "origin_forbidden"),
            Self::HostForbidden => (403, "host_forbidden"),
            Self::NotFound => (404, "not_found"),
            Self::MethodNotAllowed => (405, "method_not_allowed"),
            Self::Timeout => (408, "request_timeout"),
            Self::LengthRequired => (411, "length_required"),
            Self::PayloadTooLarge => (413, "payload_too_large"),
            Self::UnsupportedMime => (422, "unsupported_mime"),
            Self::HeadersTooLarge => (431, "headers_too_large"),
            Self::Internal => (500, "internal"),
            Self::Busy => (503, "busy"),
        }
    }
}

#[derive(Debug)]
pub struct ApiError {
    status: u16,
    /// 응답의 `error` 값. 명령줄이 내는 오류 JSON 과 꼴이 같다.
    error: Value,
}

impl ApiError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        let (status, code) = kind.parts();
        Self { status, error: json!({ "code": code, "message": message.into() }) }
    }

    /// 화면이 글을 만들 때 쓰는 값(`reason` 등)을 더한다.
    pub(super) fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.error[key] = value.into();
        self
    }

    pub fn message(&self) -> &str {
        self.error["message"].as_str().unwrap_or_default()
    }
}

pub fn bad(message: impl Into<String>) -> ApiError {
    ApiError::new(ErrorKind::BadRequest, message)
}

pub fn not_found(what: &str, id: &str) -> ApiError {
    let mut error = ApiError::new(ErrorKind::NotFound, format!("{what} not found: {id}"));
    error.error["entity"] = json!(what);
    error.error["id"] = json!(id);
    error
}

impl From<HubError> for ApiError {
    fn from(error: HubError) -> Self {
        let status = match &error {
            HubError::InvalidPath { .. } | HubError::InvalidInput(_) => 400,
            HubError::NotFound { .. } => 404,
            HubError::InvalidTransition { .. }
            | HubError::ClaimConflict(_)
            | HubError::CycleDetected { .. }
            | HubError::ImmutableNode { .. }
            | HubError::OpenRuleConflict { .. }
            | HubError::AlreadyResolved { .. }
            | HubError::StillContradicts { .. }
            | HubError::StaleBrief { .. } => 409,
            HubError::ProofRequired { .. } | HubError::BudgetTooSmall { .. } | HubError::VerifyFailed { .. } => 422,
            HubError::Io { .. } | HubError::Db { .. } => 500,
            HubError::Busy { .. } => 503,
        };
        Self { status, error: error.to_json() }
    }
}

impl From<io::Error> for ApiError {
    fn from(error: io::Error) -> Self {
        Self::new(ErrorKind::Internal, format!("io: {error}"))
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(error: serde_json::Error) -> Self {
        Self::new(ErrorKind::Internal, format!("json: {error}"))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Patch,
    Put,
    Delete,
}

impl Method {
    fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "GET" => Self::Get,
            "POST" => Self::Post,
            "PATCH" => Self::Patch,
            "PUT" => Self::Put,
            "DELETE" => Self::Delete,
            _ => return None,
        })
    }

    fn mutates(self) -> bool {
        match self {
            Self::Get => false,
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
        let mut body: Map<String, Value> = self.json()?;
        let hash = match body.remove("briefHash") {
            None | Some(Value::Null) => None,
            Some(Value::String(hash)) => Some(hash),
            Some(_) => return Err(bad("briefHash must be a string")),
        };
        let rest = serde_json::from_value(body.into()).map_err(|error| bad(format!("invalid JSON body: {error}")))?;
        Ok((rest, hash))
    }
}

#[derive(Debug)]
pub struct Response {
    status: u16,
    content_type: String,
    headers: Vec<(&'static str, String)>,
    body: Vec<u8>,
}

impl Response {
    pub fn ok(data: impl serde::Serialize) -> ApiResult<Self> {
        let body = serde_json::to_vec(&json!({ "ok": true, "data": serde_json::to_value(data)? }))?;
        Ok(Self::bytes(JSON, body))
    }

    pub fn bytes(content_type: impl Into<String>, body: Vec<u8>) -> Self {
        Self { status: 200, content_type: content_type.into(), headers: Vec::new(), body }
    }

    pub fn header(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.headers.push((name, value.into()));
        self
    }

    fn write(&self, mut out: impl Write) -> io::Result<()> {
        let mut head = format!(
            "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n",
            self.status, reason(self.status), self.content_type, self.body.len()
        );
        for (name, value) in &self.headers {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        head.push_str("\r\n");
        out.write_all(head.as_bytes())?;
        out.write_all(&self.body)?;
        out.flush()
    }
}

impl From<ApiError> for Response {
    fn from(error: ApiError) -> Self {
        let body = json!({ "ok": false, "error": error.error }).to_string().into_bytes();
        Self { status: error.status, ..Self::bytes(JSON, body) }
    }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        409 => "Conflict",
        411 => "Length Required",
        413 => "Payload Too Large",
        422 => "Unprocessable Content",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    }
}

const INDEX_HTML: &str = include_str!("ui/index.html");
const TOKEN_MARK: &str = "__DOTSKILLS_TOKEN__";
/// 화면은 같은 서버의 파일과 API 만 쓴다. 인라인 스크립트와 남의 프레임은 막는다.
const PAGE_CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

fn index(token: &CsrfToken) -> Response {
    Response::bytes("text/html; charset=utf-8", INDEX_HTML.replace(TOKEN_MARK, token.as_str()).into_bytes())
        .header("Content-Security-Policy", PAGE_CSP)
        .header("X-Frame-Options", "DENY")
        .header("Referrer-Policy", "same-origin")
}

fn asset(name: &str) -> ApiResult<Response> {
    let (mime, text) = match name {
        "styles.css" => ("text/css", include_str!("ui/styles.css")),
        "app.js" => ("text/javascript", include_str!("ui/app.js")),
        "i18n.js" => ("text/javascript", include_str!("ui/i18n.js")),
        "messages.js" => ("text/javascript", include_str!("ui/messages.js")),
        "specs.js" => ("text/javascript", include_str!("ui/specs.js")),
        "board.js" => ("text/javascript", include_str!("ui/board.js")),
        "artifacts.js" => ("text/javascript", include_str!("ui/artifacts.js")),
        "guardrails.js" => ("text/javascript", include_str!("ui/guardrails.js")),
        _ => return Err(not_found("asset", name)),
    };
    Ok(Response::bytes(format!("{mime}; charset=utf-8"), text.into()))
}

/// 화면의 언어 사전. 적힌 이름만 내주므로 경로로 해석되는 값이 없다.
fn locale(name: &str) -> ApiResult<Response> {
    let text = match name {
        "en.js" => include_str!("ui/locales/en.js"),
        "ko.js" => include_str!("ui/locales/ko.js"),
        "ja.js" => include_str!("ui/locales/ja.js"),
        "zh-CN.js" => include_str!("ui/locales/zh-CN.js"),
        "zh-TW.js" => include_str!("ui/locales/zh-TW.js"),
        "es.js" => include_str!("ui/locales/es.js"),
        "fr.js" => include_str!("ui/locales/fr.js"),
        "de.js" => include_str!("ui/locales/de.js"),
        _ => return Err(not_found("locale", name)),
    };
    Ok(Response::bytes("text/javascript; charset=utf-8", text.into()))
}

/// 실행마다 새로 만드는 32바이트 토큰(hex 64자). 값은 `Debug` 로 드러나지 않는다.
#[derive(Clone)]
pub struct CsrfToken(String);

impl fmt::Debug for CsrfToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("CsrfToken(..)")
    }
}

impl CsrfToken {
    fn generate() -> io::Result<Self> {
        let mut raw = [0u8; 32];
        os_random(&mut raw)?;
        Ok(Self(raw.iter().map(|byte| format!("{byte:02x}")).collect()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    fn matches(&self, given: &str) -> bool {
        ct_eq(self.0.as_bytes(), given.as_bytes())
    }
}

/// 길이는 비밀이 아니다. 내용은 다른 자리에서 멈추지 않고 끝까지 비교한다.
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && std::hint::black_box(a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y))) == 0
}

#[cfg(windows)]
fn os_random(out: &mut [u8; 32]) -> io::Result<()> {
    #[link(name = "bcrypt")]
    unsafe extern "system" {
        fn BCryptGenRandom(algorithm: *mut std::ffi::c_void, buffer: *mut u8, length: u32, flags: u32) -> i32;
    }
    const USE_SYSTEM_PREFERRED_RNG: u32 = 2;
    // SAFETY: 버퍼는 32바이트이고 호출이 끝날 때까지 살아 있다. 이 플래그에서는 algorithm 이 NULL 이어야 한다.
    let status = unsafe { BCryptGenRandom(std::ptr::null_mut(), out.as_mut_ptr(), 32, USE_SYSTEM_PREFERRED_RNG) };
    if status == 0 { Ok(()) } else { Err(io::Error::other(format!("BCryptGenRandom failed: {status:#x}"))) }
}

#[cfg(unix)]
fn os_random(out: &mut [u8; 32]) -> io::Result<()> {
    std::fs::File::open("/dev/urandom")?.read_exact(out)
}

/// 여는 포트. 0 이면 운영체제가 빈 포트를 고른다.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Port {
    /// 부른 쪽이 골랐다. 쓰는 중이면 실패한다.
    Exact(u16),
    /// 기본값이다. 다른 프로젝트의 허브 등이 쓰는 중이면 빈 포트로 연다.
    Preferred(u16),
}

impl Port {
    fn bind(self) -> io::Result<TcpListener> {
        let open = |port| TcpListener::bind((Ipv4Addr::LOCALHOST, port));
        match self {
            Self::Exact(port) => open(port),
            Self::Preferred(port) => open(port).or_else(|e| if e.kind() == io::ErrorKind::AddrInUse { open(0) } else { Err(e) }),
        }
    }
}

/// 바인드 주소는 고를 수 없다. 언제나 `127.0.0.1` 이다.
#[derive(Clone, Debug)]
pub struct ServerConfig {
    pub port: Port,
    /// 산출물은 이 파일 옆 `hub-artifacts` 에 둔다.
    pub db_path: PathBuf,
    pub guardrails: guardrails::GuardrailsFile,
    pub heartbeat: Duration,
    /// 다른 프로세스(CLI)가 쓴 이벤트를 SSE 가 확인하는 간격.
    pub poll: Duration,
    pub head_timeout: Duration,
    pub body_timeout: Duration,
}

impl ServerConfig {
    pub fn new(db_path: impl Into<PathBuf>) -> Self {
        Self {
            port: Port::Exact(0),
            db_path: db_path.into(),
            guardrails: guardrails::GuardrailsFile::from_env(),
            heartbeat: Duration::from_secs(15),
            poll: Duration::from_secs(1),
            head_timeout: Duration::from_secs(10),
            body_timeout: Duration::from_secs(60),
        }
    }
}


struct Shared {
    hub: api::Hub,
    guardrails: guardrails::GuardrailsFile,
    token: CsrfToken,
    port: u16,
    head_timeout: Duration,
    body_timeout: Duration,
    stop: AtomicBool,
}

#[must_use = "dropping the handle stops the server"]
pub struct ServerHandle {
    addr: SocketAddr,
    shared: Arc<Shared>,
    accept: Option<JoinHandle<()>>,
}

impl ServerHandle {
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn url(&self) -> String {
        format!("http://{}/", self.addr)
    }

    pub fn token(&self) -> &str {
        self.shared.token.as_str()
    }

    /// 새 연결을 막고, 처리 중인 요청과 SSE 스레드가 끝날 때까지 기다린다.
    pub fn shutdown(mut self) {
        self.stop();
    }

    /// 다른 이유로 서버가 끝날 때까지 기다린다.
    pub fn wait(mut self) {
        if let Some(accept) = self.accept.take() {
            let _ = accept.join();
        }
    }

    fn stop(&mut self) {
        let Some(accept) = self.accept.take() else { return };
        self.shared.stop.store(true, Ordering::SeqCst);
        self.shared.hub.bus.close();
        // accept() 를 깨운다.
        let _ = TcpStream::connect_timeout(&self.addr, Duration::from_secs(1));
        let _ = accept.join();
    }
}

impl Drop for ServerHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// 서버를 시작하고 바로 돌아온다.
pub fn start(config: ServerConfig) -> ApiResult<ServerHandle> {
    let token = CsrfToken::generate()?;
    let hub = api::Hub::open(std::path::absolute(&config.db_path)?, config.heartbeat, config.poll)?;
    let listener = config.port.bind()?;
    let addr = listener.local_addr()?;
    let shared = Arc::new(Shared {
        hub,
        guardrails: config.guardrails,
        token,
        port: addr.port(),
        head_timeout: config.head_timeout,
        body_timeout: config.body_timeout,
        stop: AtomicBool::new(false),
    });
    let worker = Arc::clone(&shared);
    let accept = thread::Builder::new().name("hub-accept".into()).spawn(move || accept_loop(&listener, &worker))?;
    Ok(ServerHandle { addr, shared, accept: Some(accept) })
}

/// 프로세스가 끝날 때까지 서비스한다. 첫 줄에 실제로 연 주소를 적으므로 `--port 0` 으로 띄운 쪽이 읽어 쓸 수 있다.
pub fn serve(config: ServerConfig, open: bool) -> ApiResult<()> {
    let handle = start(config)?;
    let url = handle.url();
    let _ = writeln!(io::stdout().lock(), "dotskills hub: {url}");
    if open {
        if let Err(error) = open_browser(&url) {
            eprintln!("could not open a browser ({error}); open {url} yourself");
        }
    }
    handle.wait();
    Ok(())
}

fn open_browser(url: &str) -> io::Result<()> {
    let (program, args): (&str, &[&str]) = if cfg!(windows) {
        ("rundll32", &["url.dll,FileProtocolHandler"])
    } else if cfg!(target_os = "macos") {
        ("open", &[])
    } else {
        ("xdg-open", &[])
    };
    std::process::Command::new(program).args(args).arg(url).spawn().map(drop)
}

fn accept_loop(listener: &TcpListener, shared: &Arc<Shared>) {
    let mut workers: Vec<JoinHandle<()>> = Vec::new();
    while !shared.stop.load(Ordering::SeqCst) {
        let Ok((stream, _)) = listener.accept() else {
            thread::sleep(Duration::from_millis(20));
            continue;
        };
        if shared.stop.load(Ordering::SeqCst) {
            break;
        }
        workers.retain(|worker| !worker.is_finished());
        let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));
        if workers.len() >= MAX_CONNECTIONS {
            let _ = Response::from(ApiError::new(ErrorKind::Busy, "too many connections")).write(&stream);
            continue;
        }
        let state = Arc::clone(shared);
        if let Ok(worker) = thread::Builder::new().name("hub-conn".into()).spawn(move || handle(&state, &stream)) {
            workers.push(worker);
        }
    }
    for worker in workers {
        let _ = worker.join();
    }
}

fn handle(shared: &Shared, stream: &TcpStream) {
    let _ = stream.set_nodelay(true);
    let conn = Conn { stream, shared };
    let request = match conn.read_request() {
        Ok(Some(request)) => request,
        Ok(None) => return,
        Err(error) => {
            if Response::from(error).write(stream).is_ok() {
                conn.discard_unread();
            }
            return;
        }
    };
    let parts: Vec<&str> = request.segments.iter().map(String::as_str).collect();
    let result = match (request.method, parts.as_slice()) {
        (Method::Get, ["api", "events", "stream"]) => match sse::cursor(&request) {
            Ok(cursor) => {
                // 쓰기 오류는 구독자가 떠났다는 뜻이다.
                let _ = sse::stream(&shared.hub, cursor, stream);
                return;
            }
            Err(error) => Err(error),
        },
        (Method::Get, []) => Ok(index(&shared.token)),
        (Method::Get, ["assets", name]) => asset(name),
        (Method::Get, ["assets", "locales", name]) => locale(name),
        (Method::Get, ["artifacts", id, "raw"]) => artifacts::raw(&shared.hub, id),
        (_, ["api", "guardrails"]) => guardrails::route(&shared.guardrails, &request),
        (_, parts) => api::route(&shared.hub, &request, parts),
    };
    let _ = result.unwrap_or_else(Response::from).write(stream);
}

struct Conn<'a> {
    stream: &'a TcpStream,
    shared: &'a Shared,
}

impl Conn<'_> {
    /// 짧게 나눠 읽으며 전체 기한과 종료 신호를 지킨다. 조금씩 보내는 연결도 기한을 늘리지 못한다.
    fn read_some(&self, buffer: &mut [u8], deadline: Instant) -> ApiResult<usize> {
        loop {
            if self.shared.stop.load(Ordering::SeqCst) {
                return Err(ApiError::new(ErrorKind::Busy, "server is shutting down"));
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(ApiError::new(ErrorKind::Timeout, "request was not received in time"));
            }
            self.stream.set_read_timeout(Some(left.clamp(Duration::from_millis(1), TICK)))?;
            match (&mut &*self.stream).read(buffer) {
                Ok(count) => return Ok(count),
                Err(error) if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted) => {}
                Err(error) => return Err(error.into()),
            }
        }
    }

    /// 아무것도 보내지 않고 닫은 연결은 `None`.
    fn read_request(&self) -> ApiResult<Option<Request>> {
        let deadline = Instant::now() + self.shared.head_timeout;
        let mut data = Vec::new();
        let mut chunk = [0u8; 16 * 1024];
        let head_end = loop {
            let count = self.read_some(&mut chunk, deadline)?;
            if count == 0 {
                return if data.is_empty() { Ok(None) } else { Err(bad("connection closed inside the request head")) };
            }
            let from = data.len().saturating_sub(3);
            data.extend_from_slice(&chunk[..count]);
            let end = data[from..].windows(4).position(|window| window == b"\r\n\r\n").map(|at| from + at);
            if end.unwrap_or(data.len()) > HEAD_LIMIT {
                return Err(ApiError::new(ErrorKind::HeadersTooLarge, "request head is too large"));
            }
            if let Some(end) = end {
                break end;
            }
        };
        let mut request = parse_head(&data[..head_end])?;
        let length = self.authorize(&request)?;
        let mut body = data.split_off(head_end + 4);
        if length > body.len() && request.headers("expect").any(|value| value.eq_ignore_ascii_case("100-continue")) {
            (&mut &*self.stream).write_all(b"HTTP/1.1 100 Continue\r\n\r\n")?;
        }
        let deadline = Instant::now() + self.shared.body_timeout;
        // `length` 는 이미 상한 이하다. 선언보다 많이 온 바이트는 버린다.
        while body.len() < length {
            let want = chunk.len().min(length - body.len());
            let count = self.read_some(&mut chunk[..want], deadline)?;
            if count == 0 {
                return Err(bad("connection closed inside the request body"));
            }
            body.extend_from_slice(&chunk[..count]);
        }
        body.truncate(length);
        request.body = body;
        Ok(Some(request))
    }

    /// 본문을 읽기 전에 거절할 것을 모두 거절하고, 읽어도 되는 본문 길이를 돌려준다.
    fn authorize(&self, request: &Request) -> ApiResult<usize> {
        let hosts: Vec<&str> = request.headers("host").collect();
        match hosts.as_slice() {
            // DNS rebinding 으로 온 요청은 Host 가 외부 이름이다. 읽기 요청도 막아야 토큰이 새지 않는다.
            [host] if self.is_local(host) => {}
            [_] => return Err(ApiError::new(ErrorKind::HostForbidden, "Host must be the loopback address of this server")),
            _ => return Err(bad("exactly one Host header is required")),
        }
        if request.method.mutates() {
            let tokens: Vec<&str> = request.headers("x-dotskills-token").collect();
            if !matches!(tokens.as_slice(), [token] if self.shared.token.matches(token)) {
                return Err(ApiError::new(ErrorKind::CsrfInvalid, "X-Dotskills-Token is missing or wrong"));
            }
            let origin_ok = request.headers("origin").all(|origin| origin.strip_prefix("http://").is_some_and(|host| self.is_local(host)));
            let referer_ok = request.headers("referer").all(|referer| {
                referer.strip_prefix("http://").is_some_and(|rest| self.is_local(rest.split(['/', '?', '#']).next().unwrap_or_default()))
            });
            if !origin_ok || !referer_ok {
                return Err(ApiError::new(ErrorKind::OriginForbidden, "Origin and Referer must be this server"));
            }
        }
        let lengths: Vec<&str> = request.headers("content-length").collect();
        if request.headers("transfer-encoding").next().is_some() {
            return Err(if lengths.is_empty() {
                ApiError::new(ErrorKind::LengthRequired, "Transfer-Encoding is not supported; send Content-Length")
            } else {
                bad("Transfer-Encoding and Content-Length cannot be combined")
            });
        }
        let limit = if request.method == Method::Post && request.segments == ["api", "artifacts"] { ARTIFACT_BODY_LIMIT } else { JSON_BODY_LIMIT };
        let too_large = || ApiError::new(ErrorKind::PayloadTooLarge, format!("request body exceeds {limit} bytes"));
        match lengths.as_slice() {
            [] => Ok(0),
            [raw] if !raw.is_empty() && raw.bytes().all(|byte| byte.is_ascii_digit()) => {
                // 숫자뿐인데 넘치면 상한보다 큰 값이다.
                raw.parse::<usize>().ok().filter(|length| *length <= limit).ok_or_else(too_large)
            }
            _ => Err(bad("invalid Content-Length")),
        }
    }

    /// `127.0.0.1:<port>.evil.com` 같은 값이 통과하지 않도록 전체를 비교한다.
    fn is_local(&self, authority: &str) -> bool {
        let port = self.shared.port;
        ["127.0.0.1", "localhost"].iter().any(|host| {
            authority.eq_ignore_ascii_case(&format!("{host}:{port}")) || (port == 80 && authority.eq_ignore_ascii_case(host))
        })
    }

    /// 읽지 않은 본문이 남은 채 닫으면 RST 가 나가 상대가 오류 응답을 잃는다. 잠깐 버리며 읽는다.
    fn discard_unread(&self) {
        let _ = self.stream.shutdown(Shutdown::Write);
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut sink = [0u8; 16 * 1024];
        while matches!(self.read_some(&mut sink, deadline), Ok(count) if count > 0) {}
    }
}

fn parse_head(raw: &[u8]) -> ApiResult<Request> {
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
    let method = Method::parse(method).ok_or_else(|| ApiError::new(ErrorKind::MethodNotAllowed, "method is not supported"))?;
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
