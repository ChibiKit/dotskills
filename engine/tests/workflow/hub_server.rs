//! hub 서버를 실제 TCP 로 두드리는 시험. 요청은 바이트 그대로 보내 헤더·경로·크기 경계를 확인한다.
use dotskills::hub::{
    cli,
    server::{start, ServerConfig, ServerHandle, ARTIFACT_BODY_LIMIT, JSON_BODY_LIMIT},
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpStream,
    path::Path,
    sync::{Arc, Barrier},
    thread,
    time::{Duration, Instant},
};

const CSP: &str = "sandbox allow-scripts; default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'";

pub(super) struct Reply {
    pub(super) status: u16,
    pub(super) head: String,
    pub(super) body: Vec<u8>,
}

impl Reply {
    pub(super) fn header(&self, name: &str) -> Option<&str> {
        self.head.lines().filter_map(|line| line.split_once(": ")).find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value)
    }

    pub(super) fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_else(|error| panic!("{error}: {}", String::from_utf8_lossy(&self.body)))
    }

    #[track_caller]
    pub(super) fn data(&self) -> Value {
        let body = self.json();
        assert_eq!((self.status, &body["ok"]), (200, &json!(true)), "{body}");
        body["data"].clone()
    }

    #[track_caller]
    pub(super) fn fails(&self, status: u16, code: &str) -> Value {
        let body = self.json();
        assert_eq!((self.status, &body["ok"], &body["error"]["code"]), (status, &json!(false), &json!(code)), "{body}");
        assert!(body["error"]["message"].as_str().is_some_and(|message| !message.is_empty()));
        body["error"].clone()
    }
}

pub(super) struct Server {
    pub(super) handle: Option<ServerHandle>, // 연결을 쥐고 있으므로 폴더보다 먼저 멈춘다.
    pub(super) dir: tempfile::TempDir,
    pub(super) port: u16,
    pub(super) token: String,
}

impl Server {
    pub(super) fn new() -> Self {
        Self::with(|_| {})
    }

    pub(super) fn with(change: impl FnOnce(&mut ServerConfig)) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let (heartbeat, poll) = (Duration::from_millis(300), Duration::from_millis(50));
        let mut config = ServerConfig { heartbeat, poll, ..ServerConfig::new(dir.path().join(".dotskills/hub.sqlite")) };
        config.guardrails = dotskills::hub::guardrails::GuardrailsFile::in_home(&dir.path().join("home"));
        change(&mut config);
        let handle = start(config).unwrap_or_else(|error| panic!("{}", error.message()));
        Self { port: handle.addr().port(), token: handle.token().to_owned(), handle: Some(handle), dir }
    }

    pub(super) fn raw(&self, bytes: &[u8]) -> Reply {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        stream.write_all(bytes).unwrap();
        let mut all = Vec::new();
        stream.read_to_end(&mut all).unwrap();
        let split = all.windows(4).position(|window| window == b"\r\n\r\n").expect("response head");
        let head = String::from_utf8(all[..split].to_vec()).unwrap();
        Reply { status: head.split(' ').nth(1).unwrap().parse().unwrap(), head, body: all[split + 4..].to_vec() }
    }

    /// `extra` 는 `\r\n` 으로 끝나는 헤더 줄들.
    pub(super) fn send(&self, method: &str, path: &str, extra: &str, body: &str) -> Reply {
        self.raw(format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n{extra}Content-Length: {}\r\n\r\n{body}", self.port, body.len()).as_bytes())
    }

    pub(super) fn call(&self, method: &str, path: &str, body: Value) -> Reply {
        self.send(method, path, &format!("X-Dotskills-Token: {}\r\n", self.token), &body.to_string())
    }

    pub(super) fn get(&self, path: &str) -> Reply {
        self.send("GET", path, "", "")
    }

    pub(super) fn post(&self, path: &str, body: Value) -> Reply {
        self.call("POST", path, body)
    }

    pub(super) fn patch(&self, path: &str, body: Value) -> Reply {
        self.call("PATCH", path, body)
    }

    #[track_caller]
    pub(super) fn issue(&self, title: &str) -> String {
        id(&self.post("/api/issues", json!({ "title": title, "goal": "ship it" })).data())
    }

    /// 같은 저장소를 쓰는 명령줄.
    #[track_caller]
    pub(super) fn cli(&self, args: &[&str]) -> Value {
        let root = self.dir.path().to_str().unwrap();
        let args: Vec<String> = ["--root", root].iter().chain(args).chain(&["--json"]).map(|arg| (*arg).to_owned()).collect();
        let out = cli::run_cli_with_serve(&args, |_| unreachable!("serve")).unwrap_or_else(|error| panic!("{error}"));
        serde_json::from_str(&out).unwrap()
    }

    pub(super) fn db(&self) -> rusqlite::Connection {
        rusqlite::Connection::open(self.dir.path().join(".dotskills/hub.sqlite")).unwrap()
    }

    /// 헤더까지 읽은 SSE 연결.
    pub(super) fn subscribe(&self, query: &str, extra: &str) -> BufReader<TcpStream> {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        write!(stream, "GET /api/events/stream{query} HTTP/1.1\r\nHost: localhost:{}\r\n{extra}\r\n", self.port).unwrap();
        let mut reader = BufReader::new(stream);
        let mut head = String::new();
        while !head.ends_with("\r\n\r\n") {
            assert!(reader.read_line(&mut head).unwrap() > 0, "{head}");
        }
        for line in ["HTTP/1.1 200 OK", "Content-Type: text/event-stream; charset=utf-8", "Cache-Control: no-cache", "Connection: keep-alive", "X-Accel-Buffering: no"] {
            assert!(head.contains(line), "{head}");
        }
        reader
    }
}

#[track_caller]
pub(super) fn id(value: &Value) -> String {
    value["id"].as_str().unwrap_or_else(|| panic!("no id: {value}")).to_owned()
}

/// 다음 프레임의 (id, event, data). 하트비트는 건너뛴다.
pub(super) fn next_event(reader: &mut BufReader<TcpStream>) -> (i64, String, Value) {
    let (mut seq, mut kind, mut data) = (0, String::new(), Value::Null);
    loop {
        let mut line = String::new();
        assert!(reader.read_line(&mut line).unwrap() > 0, "stream closed");
        let line = line.trim_end();
        if let Some(value) = line.strip_prefix("id: ") {
            seq = value.parse().unwrap();
        } else if let Some(value) = line.strip_prefix("event: ") {
            kind = value.into();
        } else if let Some(value) = line.strip_prefix("data: ") {
            data = serde_json::from_str(value).unwrap();
        } else if line.is_empty() && seq > 0 {
            return (seq, kind, data);
        }
    }
}

fn until(reader: &mut BufReader<TcpStream>, kind: &str) -> (i64, Value) {
    loop {
        let (seq, found, data) = next_event(reader);
        if found == kind {
            return (seq, data);
        }
    }
}

pub(super) fn base64(data: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    data.chunks(3)
        .flat_map(|chunk| {
            let bits = chunk.iter().enumerate().fold(0u32, |bits, (i, byte)| bits | u32::from(*byte) << (16 - 8 * i));
            (0..4).map(move |i| if i <= chunk.len() { char::from(ALPHABET[(bits >> (18 - 6 * i) & 63) as usize]) } else { '=' })
        })
        .collect()
}

#[test]
fn binds_only_to_loopback() {
    // 설정에 주소 칸이 없다. 명령줄의 `--host` 는 hub_cli 시험이 본다.
    let server = Server::new();
    assert!(server.handle.as_ref().unwrap().addr().ip().is_loopback());
    let health = server.get("/api/health").data();
    assert_eq!(health["version"], env!("CARGO_PKG_VERSION"));
    assert!(health["dbPath"].as_str().unwrap().ends_with("hub.sqlite") && health["uptimeMs"].is_u64());
    let mode: String = server.db().query_row("PRAGMA journal_mode", [], |row| row.get(0)).unwrap();
    assert_eq!(mode, "wal");
}

#[test]
fn index_carries_a_fresh_token_and_assets_are_fixed() {
    let (a, b) = (Server::new(), Server::new());
    assert_ne!(a.token, b.token);
    assert!(a.token.len() == 64 && a.token.bytes().all(|byte| byte.is_ascii_hexdigit()));
    let index = a.get("/");
    let html = String::from_utf8(index.body.clone()).unwrap();
    assert_eq!((html.matches(&a.token).count(), html.contains("__DOTSKILLS_TOKEN__")), (1, false));
    assert_eq!((index.header("X-Frame-Options"), index.header("X-Content-Type-Options")), (Some("DENY"), Some("nosniff")));
    let policy = index.header("Content-Security-Policy").unwrap();
    assert!(policy.contains("default-src 'none'") && policy.contains("script-src 'self';") && policy.contains("frame-ancestors 'none'"), "{policy}");

    for (name, mime, source) in [
        ("styles.css", "text/css", include_str!("../../src/hub/ui/styles.css")),
        ("app.js", "text/javascript", include_str!("../../src/hub/ui/app.js")),
        ("i18n.js", "text/javascript", include_str!("../../src/hub/ui/i18n.js")),
        ("messages.js", "text/javascript", include_str!("../../src/hub/ui/messages.js")),
        ("specs.js", "text/javascript", include_str!("../../src/hub/ui/specs.js")),
        ("board.js", "text/javascript", include_str!("../../src/hub/ui/board.js")),
        ("artifacts.js", "text/javascript", include_str!("../../src/hub/ui/artifacts.js")),
    ] {
        let reply = a.get(&format!("/assets/{name}"));
        assert_eq!((reply.status, reply.header("Content-Type").unwrap()), (200, format!("{mime}; charset=utf-8").as_str()));
        assert_eq!(reply.header("X-Content-Type-Options"), Some("nosniff"));
        assert!(reply.body == source.as_bytes(), "{name}");
    }
    for name in ["en.js", "ko.js", "ja.js", "zh-CN.js", "zh-TW.js", "es.js", "fr.js", "de.js"] {
        let source = std::fs::read(format!("{}/src/hub/ui/locales/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let reply = a.get(&format!("/assets/locales/{name}"));
        assert_eq!((reply.status, reply.header("Content-Type"), reply.body == source), (200, Some("text/javascript; charset=utf-8"), true), "{name}");
    }
    for path in ["nope.js", "..%2F..%2FCargo.toml", "../Cargo.toml", "locales/pt.js", "locales/..%2Fapp.js", "locales/../app.js", "locales/", "locales/EN.js"] {
        a.get(&format!("/assets/{path}")).fails(404, "not_found");
    }
    for path in ["/nope", "/api/nope"] {
        a.get(path).fails(404, "not_found");
    }
}

#[test]
fn mutations_need_the_token_and_a_local_origin() {
    let server = Server::new();
    let (port, token) = (server.port, server.token.clone());
    let body = r#"{"title":"t","goal":"g"}"#;
    let post = |extra: &str| server.send("POST", "/api/issues", extra, body);
    let wrong = format!("{}{}", if token.starts_with('0') { '1' } else { '0' }, &token[1..]);
    for extra in [String::new(), "X-Dotskills-Token: \r\n".into(), format!("X-Dotskills-Token: {wrong}\r\n"), format!("X-Dotskills-Token: {}\r\n", &token[1..]), format!("X-Dotskills-Token: {token}\r\nX-Dotskills-Token: {token}\r\n")] {
        post(&extra).fails(403, "csrf_invalid");
    }
    for method in ["PATCH", "PUT", "DELETE"] {
        server.send(method, "/api/issues/HUB-1", "", "{}").fails(403, "csrf_invalid");
    }
    for origin in ["http://evil.example".into(), "null".into(), format!("http://127.0.0.1:{port}.evil.com"), format!("http://127.0.0.1:{port}@evil.com"), format!("https://127.0.0.1:{port}"), "http://127.0.0.1".into(), format!("http://127.0.0.1:{}", port ^ 1), format!("http://localhost.evil.com:{port}")] {
        post(&format!("X-Dotskills-Token: {token}\r\nOrigin: {origin}\r\n")).fails(403, "origin_forbidden");
        post(&format!("X-Dotskills-Token: {token}\r\nReferer: {origin}/page\r\n")).fails(403, "origin_forbidden");
    }
    post(&format!("X-Dotskills-Token: {token}\r\nOrigin: http://localhost:{port}\r\nReferer: http://evil.example/\r\n")).fails(403, "origin_forbidden");
    assert_eq!(server.get("/api/issues").data(), json!([]), "거절한 요청은 아무것도 만들지 않는다");

    post(&format!("x-dotskills-token: {token}\r\n")).data();
    post(&format!("X-Dotskills-Token: {token}\r\nORIGIN: http://127.0.0.1:{port}\r\nReferer: http://127.0.0.1:{port}/board?x=1\r\n")).data();
    post(&format!("X-Dotskills-Token: {token}\r\nOrigin: http://localhost:{port}\r\n")).data();

    // DNS rebinding: 외부 이름으로 온 요청에는 토큰이 든 화면도 주지 않는다.
    for host in ["evil.example".into(), format!("127.0.0.1:{port}.evil.com"), format!("evil.example:{port}")] {
        let reply = server.raw(format!("GET / HTTP/1.1\r\nHost: {host}\r\n\r\n").as_bytes());
        reply.fails(403, "host_forbidden");
        assert!(!String::from_utf8_lossy(&reply.body).contains(&token));
    }
}

#[test]
fn bodies_and_heads_are_bounded() {
    let server = Server::new();
    let auth = format!("X-Dotskills-Token: {}\r\n", server.token);
    let head = |path: &str, rest: &str| format!("POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n{auth}{rest}\r\n", server.port);
    // 본문을 다 보내도, 길이만 선언해도 거절한다.
    server.send("POST", "/api/issues", &auth, &" ".repeat(JSON_BODY_LIMIT + 1)).fails(413, "payload_too_large");
    for (path, length) in [("/api/issues", JSON_BODY_LIMIT + 1), ("/api/artifacts", ARTIFACT_BODY_LIMIT + 1)] {
        server.raw(head(path, &format!("Content-Length: {length}\r\n")).as_bytes()).fails(413, "payload_too_large");
    }
    server.raw(head("/api/issues", "Content-Length: 99999999999999999999999\r\n").as_bytes()).fails(413, "payload_too_large");
    let padded = format!("{{\"title\":\"t\",\"goal\":\"g\"}}{}", " ".repeat(JSON_BODY_LIMIT - 24));
    assert_eq!(padded.len(), JSON_BODY_LIMIT);
    server.send("POST", "/api/issues", &auth, &padded).data();

    server.raw(head("/api/issues", "Transfer-Encoding: chunked\r\n").as_bytes()).fails(411, "length_required");
    for rest in ["Transfer-Encoding: chunked\r\nContent-Length: 2\r\n", "Content-Length: 2\r\nContent-Length: 2\r\n", "Content-Length: +2\r\n", "Content-Length: -1\r\n", "Bad Header: x\r\n", "X: y\r\n folded\r\n"] {
        server.raw(head("/api/issues", rest).as_bytes()).fails(400, "bad_request");
    }
    server.raw(head("/api/issues", &format!("X-Pad: {}\r\n", "a".repeat(20_000))).as_bytes()).fails(431, "headers_too_large");
    server.raw(format!("TRACE / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", server.port).as_bytes()).fails(405, "method_not_allowed");
    for request in ["GET / HTTP/1.1\r\n\r\n".to_owned(), "nonsense\r\n\r\n".into(), format!("GET /%zz HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", server.port)] {
        server.raw(request.as_bytes()).fails(400, "bad_request");
    }
    server.send("POST", "/api/issues", &auth, "{broken").fails(400, "bad_request");
}

#[test]
fn slow_clients_are_cut_off() {
    let server = Server::with(|config| config.head_timeout = Duration::from_millis(400));
    let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
    let begun = Instant::now();
    // 계속 조금씩 보내도 전체 기한은 늘지 않는다.
    let mut writer = stream.try_clone().unwrap();
    let drip = thread::spawn(move || (0..60).take_while(|_| { thread::sleep(Duration::from_millis(50)); writer.write_all(b"G").is_ok() }).count());
    let mut reply = Vec::new();
    let _ = stream.read_to_end(&mut reply);
    assert!(String::from_utf8_lossy(&reply).starts_with("HTTP/1.1 408 "), "{}", String::from_utf8_lossy(&reply));
    assert!(begun.elapsed() < Duration::from_secs(4), "{:?}", begun.elapsed());
    drip.join().unwrap();
}

#[test]
fn artifacts_are_hashed_sandboxed_and_confined() {
    let server = Server::new();
    let issue = server.issue("mockup");
    let upload = |mime: &str, content: &str| server.post("/api/artifacts", json!({ "issueId": issue, "title": "x", "mimeType": mime, "contentBase64": content }));
    let html = b"<!doctype html><script>document.title='\xEC\x95\x88'</script>";
    let mut first = String::new();
    for (mime, ext, content, sandboxed) in [
        ("text/html", "html", html.as_slice(), true),
        ("image/svg+xml", "svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>", true),
        ("image/png", "png", b"\x89PNG\r\n\x1a\n\0\xff", false),
        ("image/jpeg", "jpg", b"\xff\xd8\xff", false),
        ("image/webp", "webp", b"RIFF", false),
        ("application/json", "json", b"{}", false),
        ("text/plain", "txt", b"", false),
        ("text/markdown", "md", b"# hi <script>alert(1)</script>", false),
    ] {
        // 마크다운은 그려지지 않는 글자로만 나간다.
        let served = if mime == "text/markdown" { "text/plain; charset=utf-8" } else { mime };
        let saved = upload(mime, &base64(content)).data();
        let name = id(&saved);
        assert_eq!(saved["sha256"], format!("{:x}", Sha256::digest(content)));
        assert_eq!((&saved["sizeBytes"], &saved["relPath"]), (&json!(content.len()), &json!(format!("hub-artifacts/{name}.{ext}"))));
        assert_eq!(std::fs::read(server.dir.path().join(".dotskills").join(saved["relPath"].as_str().unwrap())).unwrap(), content);
        for path in [format!("/api/artifacts/{name}/raw"), format!("/artifacts/{name}/raw")] {
            let raw = server.get(&path);
            assert_eq!((raw.status, raw.body.as_slice()), (200, content));
            assert!(raw.header("Content-Type").unwrap().starts_with(served));
            assert_eq!(raw.header("X-Content-Type-Options"), Some("nosniff"));
            assert_eq!(raw.header("Referrer-Policy"), Some("no-referrer"));
            assert_eq!(raw.header("Content-Security-Policy"), sandboxed.then_some(CSP));
        }
        if first.is_empty() {
            first = name;
        }
    }
    assert_eq!(server.get(&format!("/api/artifacts?issueId={issue}")).data().as_array().unwrap().len(), 8);
    assert_eq!(server.get("/api/artifacts?specId=SPEC-9").data(), json!([]));
    assert_eq!(server.get("/api/issues").data()[0]["artifactCount"], 8);

    for mime in ["application/javascript", "text/html; charset=utf-8", "TEXT/HTML", "", "image/gif"] {
        upload(mime, "").fails(422, "unsupported_mime");
    }
    for content in ["A", "AA", "AAA", "A===", "====", "AA=A", "AB==", "AAB=", "AA A", "AAAA\n", "AA-_", "\u{ac00}A"] {
        upload("text/plain", content).fails(400, "bad_request");
    }
    server.post("/api/artifacts", json!({ "issueId": "HUB-99", "title": "x", "mimeType": "text/plain", "contentBase64": "" })).fails(404, "not_found");

    std::fs::write(server.dir.path().join("secret.txt"), "secret").unwrap();
    for path in ["/api/artifacts/..%2F..%2Fsecret.txt/raw", "/artifacts/../../secret.txt/raw", "/artifacts/%2e%2e/raw"] {
        server.get(path).fails(404, "not_found");
    }
    let absolute = server.dir.path().join("secret.txt").to_string_lossy().into_owned();
    for stored in ["../../secret.txt", "hub-artifacts/..\\..\\secret.txt", "hub.sqlite", "hub-artifacts/x.txt:stream", &absolute] {
        server.db().execute("UPDATE artifacts SET rel_path = ?1 WHERE id = ?2", [stored, &first]).unwrap();
        assert!(server.get(&format!("/api/artifacts/{first}/raw")).body == html, "저장된 경로 글자는 읽을 파일을 바꾸지 못한다");
    }
    let file = server.dir.path().join(format!(".dotskills/hub-artifacts/{first}.html"));
    std::fs::remove_file(&file).unwrap();
    server.get(&format!("/api/artifacts/{first}/raw")).fails(404, "not_found");
    std::fs::create_dir(&file).unwrap();
    server.get(&format!("/api/artifacts/{first}/raw")).fails(400, "invalid_path");
}

#[test]
fn cli_and_http_share_one_artifact_store() {
    let server = Server::new();
    let file = server.dir.path().join("notes.md");
    std::fs::write(&file, "# plan\n<img src=x onerror=alert(1)>").unwrap();
    let added = server.cli(&["artifact", "add", "--title", "plan", "--mime", "text/markdown", "--file", file.to_str().unwrap()]);
    let listed = server.get("/api/artifacts").data();
    assert_eq!(listed[0], added, "두 길이 같은 행을 같은 꼴로 보여 준다");
    let raw = server.get(&format!("/artifacts/{}/raw", id(&added)));
    assert_eq!((raw.status, raw.body), (200, std::fs::read(&file).unwrap()));

    let uploaded = server.post("/api/artifacts", json!({ "title": "web", "mimeType": "text/plain", "contentBase64": "YWJj" })).data();
    assert_eq!(server.cli(&["artifact", "list"])[1], uploaded);
    let folder = |row: &Value| row["relPath"].as_str().unwrap().split_once('/').unwrap().0.to_owned();
    assert_eq!((folder(&added), folder(&uploaded)), ("hub-artifacts".into(), "hub-artifacts".into()));
}

#[test]
fn large_artifact_fits_under_its_own_limit() {
    let server = Server::new();
    let content = vec![7u8; 3 * 1024 * 1024];
    let saved = server.post("/api/artifacts", json!({ "title": "big", "mimeType": "image/png", "contentBase64": base64(&content) })).data();
    assert!(server.get(&format!("/artifacts/{}/raw", id(&saved))).body == content);
}

#[test]
fn specs_nodes_and_generated_issues() {
    let server = Server::new();
    let spec = server.post("/api/specs", json!({ "title": "Search", "northStar": "Find notes offline", "createdBy": "ana" })).data();
    assert_eq!((&spec["id"], &spec["status"], &spec["version"], &spec["createdBy"]), (&json!("SPEC-1"), &json!("draft"), &json!(1), &json!("ana")));
    let add = |kind: &str, title: &str, immutable: bool| server.post("/api/specs/SPEC-1/nodes", json!({ "kind": kind, "title": title, "body": "b", "immutable": immutable }));
    let (open, locked) = (id(&add("Requirement", "index notes", false).data()), id(&add("Decision", "sqlite", true).data()));
    add("Requirement", "rank results", false).data();
    add("Wish", "x", false).fails(400, "bad_request");
    add("Goal", "  ", false).fails(400, "invalid_input");

    server.patch(&format!("/api/nodes/{locked}"), json!({ "title": "other" })).fails(409, "immutable_node");
    server.call("DELETE", &format!("/api/nodes/{locked}"), json!({})).fails(409, "immutable_node");
    let edited = server.patch(&format!("/api/nodes/{open}"), json!({ "body": "fts", "priority": "p0" })).data();
    assert_eq!((&edited["body"], &edited["priority"], &edited["title"]), (&json!("fts"), &json!("p0"), &json!("index notes")));

    let generate = || server.post("/api/specs/SPEC-1/generate-issues", json!({})).data();
    let (first, second) = (generate(), generate());
    assert_eq!((first["created"].as_array().unwrap().len(), &first["skipped"]), (2, &json!(0)));
    assert_eq!((second["created"].as_array().unwrap().len(), &second["skipped"]), (0, &json!(2)));
    assert_eq!((&first["created"][0]["status"], &first["created"][0]["priority"], &first["created"][0]["goal"]), (&json!("Todo"), &json!("p0"), &json!("fts")));

    let extra = id(&add("NonGoal", "sync", false).data());
    server.call("DELETE", &format!("/api/nodes/{extra}"), json!({})).data();
    assert_ne!(id(&add("NonGoal", "sharing", false).data()), extra, "지운 번호를 다시 쓰지 않는다");

    server.patch("/api/specs/SPEC-1", json!({ "title": "Search v2", "status": "approved" })).fails(400, "invalid_input");
    server.patch("/api/specs/SPEC-1", json!({ "title": "Search v2", "author": "ana" })).data();
    let approved = server.patch("/api/specs/SPEC-1", json!({ "status": "approved", "author": "ana", "note": "go" })).data();
    assert_eq!((&approved["version"], &approved["status"], &approved["title"]), (&json!(3), &json!("approved"), &json!("Search v2")));
    server.patch("/api/specs/SPEC-1", json!({})).fails(400, "invalid_input");
    server.patch("/api/specs/SPEC-1", json!({ "status": "done" })).fails(400, "bad_request");
    server.patch("/api/specs/SPEC-9", json!({ "title": "x" })).fails(404, "not_found");
    let full = server.get("/api/specs/SPEC-1").data();
    assert_eq!((full["nodes"].as_array().unwrap().len(), full["linkedIssues"].as_array().unwrap().len()), (4, 2));
    let revisions = full["revisions"].as_array().unwrap();
    assert_eq!((revisions.len(), &revisions[2]["note"], &revisions[2]["snapshot"]["spec"]["title"]), (3, &json!("go"), &json!("Search v2")));
    assert_eq!(revisions[2]["snapshot"]["nodes"].as_array().unwrap().len(), 4);
    let listed = server.get("/api/specs").data();
    assert_eq!((&listed[0]["nodeCount"], &listed[0]["issueCount"], &listed[0]["northStar"]), (&json!(4), &json!(2), &json!("Find notes offline")));
    let events = server.get("/api/events?sinceSeq=0&limit=100").data();
    let kinds: Vec<&str> = events.as_array().unwrap().iter().map(|event| event["kind"].as_str().unwrap()).collect();
    assert!(kinds.contains(&"spec.updated") && kinds.contains(&"spec.approved"), "{kinds:?}");
    let page = server.get("/api/events?sinceSeq=1&limit=2").data();
    assert_eq!((page.as_array().unwrap().len(), &page[0]["seq"]), (2, &json!(2)));
    server.get("/api/events?limit=0").fails(400, "bad_request");
}

#[test]
fn issue_status_needs_legal_moves_and_proof() {
    let server = Server::new();
    let issue = server.issue("state");
    let path = format!("/api/issues/{issue}");
    let to = |status: &str| server.patch(&path, json!({ "status": status }));
    let stamp = |stage: &str, sha: &str, reviewer: &str, author: &str, verdict: &str| {
        server.post(&format!("{path}/stamps"), json!({ "stage": stage, "commitSha": sha, "testCmd": "cargo test", "testSummary": "ok", "reviewerModel": reviewer, "authorModel": author, "verdict": verdict })).data()
    };
    for status in ["R1Review", "R1Fix", "R2Pass", "Done"] {
        to(status).fails(409, "invalid_transition");
    }
    to("Paused").fails(400, "bad_request");
    to("Canceled").data();
    to("InProgress").fails(409, "invalid_transition");
    to("Todo").data();
    to("InProgress").data();
    to("R1Review").data();
    to("R2Pass").fails(422, "proof_required");
    stamp("R2Pass", "abc1234", "model-a", "model-a", "pass");
    to("R2Pass").fails(422, "proof_required");
    stamp("R2Pass", " ", "model-b", "model-a", "pass");
    stamp("R2Pass", "abc1234", "", "model-a", "pass");
    stamp("R2Pass", "abc1234", "model-b", "model-a", "fail");
    stamp("R1Pass", "abc1234", "model-b", "model-a", "pass");
    to("R2Pass").fails(422, "proof_required");
    assert_eq!(server.get(&path).data()["issue"]["status"], "R1Review", "막힌 전이는 상태를 바꾸지 않는다");
    to("R1Fix").data();
    stamp("R2Pass", "abc1234", "model-b", "model-a", "pass");
    assert_eq!(to("R2Pass").data()["status"], "R2Pass");
    to("Canceled").fails(409, "invalid_transition");
    to("Done").data();
    for body in [json!({ "status": "Todo" }), json!({ "status": "Done" })] {
        server.patch(&path, body).fails(409, "invalid_transition");
    }
    server.patch(&path, json!({ "title": "renamed" })).fails(400, "invalid_input");
    let full = server.get(&path).data();
    assert_eq!((&full["issue"]["status"], &full["issue"]["title"], full["stamps"].as_array().unwrap().len()), (&json!("Done"), &json!("state"), 6));

    // 스탬프 없이 R2Pass 로 들어온 기록(가져오기 등)은 DoneProof 가 있어야 끝난다.
    let imported = server.issue("imported");
    server.db().execute("UPDATE issues SET status = 'R2Pass' WHERE id = ?1", [&imported]).unwrap();
    let path = format!("/api/issues/{imported}");
    server.patch(&path, json!({ "status": "Done" })).fails(422, "proof_required");
    server.post(&format!("{path}/stamps"), json!({ "stage": "DoneProof", "commitSha": "abc1234", "testCmd": "t", "testSummary": "", "reviewerModel": "", "verdict": "pass" })).data();
    server.patch(&path, json!({ "status": "Done" })).data();
    assert_eq!(server.get("/api/issues?status=Done&specId=").data().as_array().unwrap().len(), 2);
    assert_eq!(server.get("/api/issues?status=Todo").data(), json!([]));
    server.get("/api/issues?status=todo").fails(400, "invalid_input");
}

#[test]
fn dependencies_stay_acyclic() {
    let server = Server::new();
    let (a, b, c) = (server.issue("a"), server.issue("b"), server.issue("c"));
    let set = |issue: &str, body: Value| server.patch(&format!("/api/issues/{issue}"), body);
    set(&b, json!({ "needs": [a] })).data();
    set(&c, json!({ "needs": [b] })).data();
    assert_eq!(server.get(&format!("/api/issues/{c}")).data()["issue"]["needs"], json!([b]));
    set(&a, json!({ "needs": [a] })).fails(409, "cycle_detected");
    set(&a, json!({ "needs": [c] })).fails(409, "cycle_detected");
    set(&a, json!({ "needs": ["HUB-99"] })).fails(404, "not_found");
    set(&b, json!({ "parentId": a })).data();
    set(&a, json!({ "parentId": b })).fails(409, "cycle_detected");
    assert_eq!(set(&b, json!({ "parentId": null })).data()["parentId"], Value::Null);
    server.post("/api/issues", json!({ "title": "self", "goal": "g", "needs": ["HUB-4"] })).fails(409, "cycle_detected");
}

#[test]
fn claims_conflict_only_on_real_overlap() {
    let server = Server::new();
    let (a, b) = (server.issue("a"), server.issue("b"));
    let claim = |issue: &str, pattern: &str, mode: &str| server.post(&format!("/api/issues/{issue}/claims"), json!({ "agent": format!("agent-{issue}"), "patterns": [pattern], "mode": mode }));
    let release = |issue: &str| server.call("DELETE", &format!("/api/issues/{issue}/claims"), json!({})).data();
    for (held, wanted, overlap) in [
        ("src/a.rs", "src/a.rs", true),
        (".\\src\\a.rs", "./src//a.rs", true),
        ("src/hub/*", "src/hub/store.rs", true),
        ("src/hub/*", "src/hub/ui/app.js", true),
        ("src/hub", "src/hub/store.rs", true),
        ("docs/v1.2", "docs/v1.2/a.md", true),
        ("src/**/mod.rs", "src/a/b/mod.rs", true),
        ("src/*.rs", "src/a*", true),
        ("**", "any/file", true),
        ("src/a.rs", "src/a.rs::main", true),
        ("src/a.rs::x", "src/a.rs::x", true),
        ("src/a.rs::x", "src/a.rs::y", false),
        ("src/a.rs", "src/ab.rs", false),
        ("src/hub", "src/hub2/x.rs", false),
        ("src/*.rs", "src/a.js", false),
        ("**/x.rs", "y.rs", false),
        ("src/?.rs", "src/ab.rs", false),
    ] {
        claim(&a, held, "own").data();
        let reply = claim(&b, wanted, "own");
        if overlap {
            let error = reply.fails(409, "claim_conflict");
            let found = &error["conflict"];
            assert_eq!((&found["conflicting_issue_id"], &found["conflicting_agent"]), (&json!(a), &json!(format!("agent-{a}"))), "{held} {wanted}");
            assert!(found["conflicting_pattern"].is_string() && found["requested_pattern"].is_string(), "{error}");
        } else {
            reply.data();
        }
        claim(&b, wanted, "read").data();
        release(&a);
        release(&b);
    }
    for pattern in ["../x", "a/../b", "a\\..\\b", "", "./", "/abs", "C:/abs", "a/{b"] {
        claim(&a, pattern, "own").fails(400, "invalid_path");
    }
    claim(&a, "x", "own").data();
    assert_eq!(claim(&a, "x", "own").data().as_array().unwrap().len(), 1, "다시 잡아도 한 건이다");
    // 여러 패턴 중 하나만 겹쳐도 아무것도 잡지 않고, 충돌 사실은 남긴다.
    server.post(&format!("/api/issues/{b}/claims"), json!({ "agent": "z", "patterns": ["free", "x/y"] })).fails(409, "claim_conflict");
    assert_eq!(server.get(&format!("/api/issues/{b}")).data()["claims"], json!([]));
    let detail = server.get(&format!("/api/issues/{b}")).data();
    let last = detail["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!((&last["kind"], &last["payload"]["conflicting_pattern"]), (&json!("claim.conflict"), &json!("x")));
    assert_eq!(server.call("DELETE", &format!("/api/issues/{a}/claims?agent=other"), json!({})).data()["released"], 0);
}

#[test]
fn racing_claims_have_exactly_one_winner() {
    const RACERS: usize = 12;
    let server = Arc::new(Server::new());
    let issues: Vec<String> = (0..RACERS).map(|index| server.issue(&format!("race {index}"))).collect();
    let gate = Arc::new(Barrier::new(RACERS));
    let racers: Vec<_> = issues
        .into_iter()
        .map(|issue| {
            let (server, gate) = (Arc::clone(&server), Arc::clone(&gate));
            thread::spawn(move || {
                gate.wait();
                let reply = server.post(&format!("/api/issues/{issue}/claims"), json!({ "agent": issue, "patterns": ["engine/src/hub/*"] }));
                if reply.status != 200 {
                    reply.fails(409, "claim_conflict");
                }
                reply.status
            })
        })
        .collect();
    let statuses: Vec<u16> = racers.into_iter().map(|racer| racer.join().unwrap()).collect();
    assert_eq!(statuses.iter().filter(|status| **status == 200).count(), 1, "{statuses:?}");
    let count = |sql: &str| server.db().query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
    assert_eq!(count("SELECT COUNT(*) FROM claims WHERE active = 1"), 1);
    assert_eq!(count("SELECT COUNT(*) FROM events WHERE kind = 'claim.conflict'"), RACERS as i64 - 1);
}

#[test]
fn brief_has_the_screen_shape_and_keeps_rules_within_budget() {
    let server = Server::new();
    server.post("/api/specs", json!({ "title": "브리프", "northStar": "짧게" })).data();
    for index in 0..30 {
        server.post("/api/specs/SPEC-1/nodes", json!({ "kind": "Requirement", "title": format!("요구 {index}"), "body": "설명 ".repeat(20) })).data();
    }
    let issue = id(&server.post("/api/issues", json!({ "title": "작업", "goal": "goal", "specId": "SPEC-1", "verifyCmd": "cargo test" })).data());
    let constraint = server.post(&format!("/api/issues/{issue}/constraints"), json!({ "title": "no retry loop", "body": "it hung", "createdBy": "bot" })).data();
    assert_eq!((&constraint["immutable"], &constraint["kind"], &constraint["issueId"]), (&json!(true), &json!("Constraint"), &json!(issue)));
    server.patch(&format!("/api/nodes/{}", id(&constraint)), json!({ "body": "fine" })).fails(409, "immutable_node");
    assert_eq!(server.get("/api/issues").data()[0]["constraintCount"], 1);
    server.patch("/api/specs/SPEC-1", json!({ "status": "approved" })).data();

    let path = format!("/api/issues/{issue}/brief");
    let brief = |query: &str| server.get(&format!("{path}{query}"));
    assert_eq!(brief("?contextWindow=60000&budgetRatio=0.02").data()["budgetTokens"], 1200);
    let mut seen = Vec::new();
    for budget in [1200, 32_000] {
        let view = brief(&format!("?budgetTokens={budget}")).data();
        let keys: Vec<&str> = view.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(keys, ["authority", "briefHash", "budgetMode", "budgetRatio", "budgetTokens", "compact", "contextWindow", "droppedSections", "issueId", "structured", "tokenCount", "truncated"]);
        let (compact, tokens) = (view["compact"].as_str().unwrap(), view["tokenCount"].as_u64().unwrap());
        assert_eq!((&view["authority"], &view["issueId"], &view["budgetTokens"]), (&json!("HUB-OVER-SUMMARY"), &json!(issue), &json!(budget)));
        assert!(compact.starts_with("[HUB-OVER-SUMMARY]") && compact.contains(view["briefHash"].as_str().unwrap()), "{compact}");
        assert!(tokens <= budget && tokens as usize == compact.len().div_ceil(4), "{budget}: {tokens}");
        assert!(compact.contains("no retry loop"), "제약은 예산이 모자라도 남는다");
        seen.push((view["briefHash"].clone(), view["truncated"].clone(), view["structured"]["nodes"].as_array().unwrap().len()));
    }
    assert_eq!(seen[0].0, seen[1].0, "예산은 해시에 영향을 주지 않는다");
    assert_eq!((&seen[0].1, &seen[1].1, seen[1].2), (&json!(true), &json!(false), 31));
    let error = brief("?budgetTokens=1&strictBudget=true").fails(422, "budget_too_small");
    assert!(brief("?budgetTokens=1").data()["compact"].as_str().unwrap().contains("no retry loop"));
    assert_eq!(error["brief_hash"], seen[0].0);
    for budget in ["0", "-1", "many"] {
        brief(&format!("?budgetTokens={budget}")).fails(400, "bad_request");
    }
}

#[test]
fn agents_see_only_approved_nodes_and_stale_briefs_are_refused() {
    let server = Server::new();
    server.post("/api/specs", json!({ "title": "Export", "northStar": "Share notes" })).data();
    let node = id(&server.post("/api/specs/SPEC-1/nodes", json!({ "kind": "Requirement", "title": "format", "body": "first wording" })).data());
    let issue = id(&server.post("/api/issues", json!({ "title": "t", "goal": "g", "specId": "SPEC-1" })).data());
    let path = format!("/api/issues/{issue}");
    let brief = || server.get(&format!("{path}/brief")).data();
    let approve = || server.patch("/api/specs/SPEC-1", json!({ "status": "approved" })).data();

    let draft = brief();
    assert_eq!((&draft["structured"]["spec"]["approved"], &draft["structured"]["nodes"]), (&json!(false), &json!([])));
    approve();
    let first = brief();
    assert!(first["compact"].as_str().unwrap().contains("first wording"));
    assert_ne!(first["briefHash"], draft["briefHash"]);
    assert_eq!(server.cli(&["brief", &issue])["brief_hash"], first["briefHash"], "명령줄과 화면이 같은 해시를 본다");

    server.patch("/api/specs/SPEC-1", json!({ "status": "review" })).data();
    server.patch(&format!("/api/nodes/{node}"), json!({ "body": "second wording" })).data();
    assert_eq!(brief()["briefHash"], first["briefHash"], "승인 전 수정은 에이전트에게 보이지 않는다");
    approve();
    let second = brief();
    assert!(second["compact"].as_str().unwrap().contains("second wording"));

    let stamp = |hash: &Value| server.post(&format!("{path}/stamps"), json!({ "stage": "R1Pass", "commitSha": "abc1234", "testCmd": "t", "testSummary": "ok", "reviewerModel": "", "verdict": "pass", "briefHash": hash }));
    let error = stamp(&first["briefHash"]).fails(409, "STALE_BRIEF");
    assert_eq!(error["brief_hash"], second["briefHash"]);
    server.patch(&path, json!({ "status": "InProgress", "briefHash": first["briefHash"] })).fails(409, "STALE_BRIEF");
    assert_eq!(server.get(&path).data()["issue"]["status"], "Todo");
    stamp(&second["briefHash"]).data();
    server.patch(&path, json!({ "status": "InProgress", "briefHash": second["briefHash"] })).data();
    server.patch(&path, json!({ "title": "x", "briefHash": 7 })).fails(400, "bad_request");
}

#[test]
fn rule_conflicts_block_approval_until_resolved() {
    let server = Server::new();
    let mut feed = server.subscribe("?sinceSeq=0", "");
    let propose = |title: &str, star: &str, nodes: Value| server.post("/api/specs/propose", json!({ "title": title, "northStar": star, "nodes": nodes, "createdBy": "ana" })).data();
    let base = propose("Offline engine", "Works without a network", json!([{ "kind": "Invariant", "title": "External dependencies", "body": "Never add an external dependency to the engine" }]));
    assert_eq!((&base["action"], &base["similar"], &base["conflicts"]), (&json!("created"), &json!([]), &json!([])));
    assert_eq!(until(&mut feed, "spec.proposed").1["specId"], "SPEC-1");
    let rule = id(&server.get("/api/specs/SPEC-1").data()["nodes"][0]);

    let clash = propose("Telemetry exporter", "Ship metrics to dashboards", json!([{ "kind": "Requirement", "title": "Client library", "body": "Allow one external dependency in the engine" }]));
    assert_eq!(clash["action"], "conflict_detected");
    let conflict = &clash["conflicts"][0];
    for (key, value) in [("id", json!("CONF-1")), ("sourceSpecId", json!("SPEC-2")), ("targetSpecId", json!("SPEC-1")), ("targetNodeId", json!(rule)), ("kind", json!("rule_conflict")), ("status", json!("open")), ("resolutionAction", json!("")), ("resolutionNote", json!("")), ("resolvedAt", Value::Null)] {
        assert_eq!(conflict[key], value, "{key}");
    }
    assert_eq!(until(&mut feed, "spec.proposed").1["payload"]["action"], "conflict_detected");
    assert_eq!(until(&mut feed, "conflict.detected").1["payload"]["conflictId"], "CONF-1");

    let approve = || server.patch("/api/specs/SPEC-2", json!({ "status": "approved" }));
    assert_eq!(approve().fails(409, "open_rule_conflict")["conflictIds"], json!(["CONF-1"]));
    let spec = server.get("/api/specs/SPEC-2").data()["spec"].clone();
    assert_eq!((&spec["status"], &spec["version"]), (&json!("draft"), &json!(1)));
    server.patch("/api/specs/SPEC-1", json!({ "status": "approved" })).data();

    let resolve = |conflict: &str, body: Value| server.post(&format!("/api/conflicts/{conflict}/resolve"), body);
    resolve("CONF-1", json!({ "action": "ignore", "note": "x" })).fails(400, "bad_request");
    resolve("CONF-1", json!({ "action": "supersede", "note": " " })).fails(400, "invalid_input");
    resolve("CONF-9", json!({ "action": "keep-existing", "note": "x" })).fails(404, "not_found");
    let resolved = resolve("CONF-1", json!({ "action": "supersede", "note": "metrics need it", "author": "ana" })).data();
    assert_eq!((&resolved["supersededNodeId"], &resolved["conflict"]["status"], &resolved["conflict"]["resolutionAction"]), (&json!(rule), &json!("resolved"), &json!("supersede")));
    assert!(resolved["conflict"]["resolvedAt"].is_string());
    assert_eq!(until(&mut feed, "conflict.resolved").1["payload"]["supersededNodeId"], json!(rule));
    resolve("CONF-1", json!({ "action": "keep-existing", "note": "again" })).fails(409, "already_resolved");
    assert_eq!(server.get("/api/specs/SPEC-1").data()["nodes"][0]["superseded"], true);
    assert_eq!(approve().data()["status"], "approved");
    until(&mut feed, "spec.approved");

    // 개정도 같은 검사를 거친다. 승인된 명세에 모순이 생기면 승인을 거둔다.
    server.post("/api/specs/SPEC-1/nodes", json!({ "kind": "NonGoal", "title": "Crash upload", "body": "" })).data();
    let revise = |body: Value| server.post("/api/specs/SPEC-2/revise", body);
    let revised = revise(json!({ "note": "scope", "author": "ana", "northStar": "Ship metrics locally", "addNodes": [{ "kind": "Requirement", "title": "Crash upload", "body": "Send crash reports nightly" }] })).data();
    assert_eq!((&revised["spec"]["version"], &revised["spec"]["status"], &revised["revision"]["note"]), (&json!(3), &json!("review"), &json!("scope")));
    assert_eq!(revised["conflicts"].as_array().unwrap().len(), 1, "{revised}");
    until(&mut feed, "spec.revised");
    approve().fails(409, "open_rule_conflict");
    resolve("CONF-2", json!({ "action": "amend", "note": "will fix" })).fails(400, "invalid_input");
    resolve("CONF-2", json!({ "action": "amend", "note": "will fix", "amendedText": "Upload crash reports weekly" })).fails(409, "still_contradicts");
    assert_eq!(server.get("/api/specs/SPEC-2").data()["spec"]["version"], 3);
    assert_eq!(resolve("CONF-2", json!({ "action": "keep-existing", "note": "will fix" })).data()["supersededNodeId"], Value::Null);
    let nodes = revised["revision"]["snapshot"]["nodes"].as_array().unwrap();
    let requirement = nodes.iter().find(|node| node["title"] == "Crash upload").map(id).unwrap();
    let again = revise(json!({ "note": "n", "updateNodes": [{ "id": requirement, "body": "Upload crash reports hourly" }] })).data();
    assert_eq!(again["conflicts"][0]["id"], "CONF-3", "고쳐도 모순이면 다시 연다");
    resolve("CONF-3", json!({ "action": "keep-existing", "note": "ok" })).data();
    assert_eq!(revise(json!({ "note": "n" })).data()["conflicts"], json!([]), "해소한 쌍을 그대로 다시 열지 않는다");
    approve().data();
    assert_eq!(server.get("/api/conflicts?specId=SPEC-2").data().as_array().unwrap().len(), 3);
    assert_eq!(server.get("/api/conflicts?status=open").data(), json!([]));

    // 노드를 따로 더해도 게이트를 비켜 가지 못한다.
    server.post("/api/specs/SPEC-2/nodes", json!({ "kind": "Requirement", "title": "Crash upload", "body": "On every start" })).data();
    assert_eq!(server.get("/api/specs/SPEC-2").data()["spec"]["status"], "review");
    approve().fails(409, "open_rule_conflict");
    revise(json!({ "author": "ana" })).fails(400, "bad_request");
    server.post("/api/specs/SPEC-1/revise", json!({ "note": "n", "updateNodes": [{ "id": requirement, "body": "x" }] })).fails(400, "invalid_input");
}

#[test]
fn near_duplicates_are_reported_instead_of_created() {
    let server = Server::new();
    let propose = |title: &str, force: bool| server.post("/api/specs/propose", json!({ "title": title, "northStar": "Find notes offline quickly", "forceNew": force })).data();
    assert_eq!(propose("Note search", false)["action"], "created");
    let found = propose("Notes search", false);
    assert_eq!((&found["action"], &found["similar"][0]["specId"], &found["spec"]), (&json!("similar_found"), &json!("SPEC-1"), &Value::Null));
    assert!(found["similar"][0]["diffSummary"].is_string() && found["similar"][0]["score"].is_f64());
    assert_eq!(server.get("/api/specs").data().as_array().unwrap().len(), 1);
    let forced = propose("Notes search", true);
    assert_eq!((&forced["action"], &forced["spec"]["id"]), (&json!("created"), &json!("SPEC-2")));
    let locked = server.post("/api/specs/SPEC-2/nodes", json!({ "kind": "Decision", "title": "d", "body": "b", "immutable": true })).data();
    server.post("/api/specs/SPEC-2/revise", json!({ "note": "n", "title": "changed", "updateNodes": [{ "id": id(&locked), "body": "x" }] })).fails(409, "immutable_node");
    assert_eq!(server.get("/api/specs/SPEC-2").data()["spec"]["title"], "Notes search", "실패한 개정은 통째로 되돌린다");
    for index in 0..7 {
        server.post("/api/specs", json!({ "title": format!("Notes {index}"), "northStar": "offline" })).data();
    }
    assert_eq!(propose("Notes", true)["similar"].as_array().unwrap().len(), 5);
    let other = server.post("/api/specs/propose", json!({ "title": "한국어 \"인용\" AND (* NEAR", "northStar": "printing" })).data();
    assert_eq!(other["action"], "created", "질의 문법 글자는 낱말로만 쓴다");
}

#[test]
fn sse_replays_then_pushes_live() {
    let server = Arc::new(Server::with(|config| {
        // 알림만으로 전달되는지 보려고 DB 확인 간격을 시험 시간보다 길게 둔다.
        config.poll = Duration::from_secs(60);
        config.heartbeat = Duration::from_secs(60);
    }));
    server.issue("before");
    let mut feed = server.subscribe("?sinceSeq=0", "");
    let (first, kind, data) = next_event(&mut feed);
    assert_eq!((first, kind.as_str(), &data["seq"], &data["issueId"]), (1, "issue.created", &json!(1), &json!("HUB-1")));
    let writer = Arc::clone(&server);
    let begun = Instant::now();
    let live = thread::spawn(move || writer.issue("live"));
    let (seq, data) = until(&mut feed, "issue.created");
    assert_eq!((seq, data["issueId"].as_str().unwrap()), (2, live.join().unwrap().as_str()));
    assert!(begun.elapsed() < Duration::from_secs(5));
    // 재연결한 브라우저는 옛 URL 과 마지막 id 를 함께 보낸다.
    server.issue("third");
    assert_eq!(next_event(&mut server.subscribe("?sinceSeq=0", "Last-Event-ID: 2\r\n")).0, 3);
    server.get("/api/events/stream?sinceSeq=x").fails(400, "bad_request");
}

#[test]
fn sse_heartbeats_sees_other_processes_and_stops_cleanly() {
    let mut server = Server::new();
    let mut feed = server.subscribe("", "");
    let mut line = String::new();
    feed.read_line(&mut line).unwrap();
    assert_eq!(line, ": heartbeat\n");
    // CLI 처럼 서버를 거치지 않고 쓴 이벤트. 종류에 든 줄바꿈이 프레임을 가르지 못하게 이름 없이 온다.
    server.db().execute("INSERT INTO events(agent, kind, summary, payload_json, created_at) VALUES('cli', 'agent.log' || char(10) || 'id: 99', 's', '{}', 't')", []).unwrap();
    let (seq, kind, data) = next_event(&mut feed);
    assert_eq!((seq, kind.as_str(), &data["kind"]), (1, "", &json!("agent.log\nid: 99")));

    let idle = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
    let begun = Instant::now();
    server.handle.take().unwrap().shutdown();
    assert!(begun.elapsed() < Duration::from_secs(3), "{:?}", begun.elapsed());
    feed.read_to_end(&mut Vec::new()).unwrap();
    assert!(TcpStream::connect_timeout(&([127, 0, 0, 1], server.port).into(), Duration::from_millis(500)).is_err());
    drop(idle);
    assert!(Path::new(&server.dir.path().join(".dotskills/hub.sqlite")).exists());
}
