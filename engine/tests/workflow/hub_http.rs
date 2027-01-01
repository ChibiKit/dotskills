//! 요청과 응답의 경계: 나눠 온 머리, 메서드와 `Allow`, 본문 없는 `HEAD`, 멈춘 다운로드와 종료, 다시 켠 서버의 토큰.
use super::hub_server::{id, Server};
use dotskills::hub::{
    artifacts::{ArtifactMeta, MAX_BYTES},
    server::{start, Port, ServerConfig},
    store::HubStore,
    types::ArtifactMime,
};
use serde_json::json;
use std::{
    io::{Read, Write},
    net::TcpStream,
    thread,
    time::{Duration, Instant},
};

const HEAD_LIMIT: usize = 16 * 1024;

/// 구분자 앞까지 정확히 `length` 바이트인 요청을, 마지막 `late` 바이트만 늦게 보낸다.
fn split_head(server: &Server, length: usize, late: usize) -> u16 {
    let start = format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Pad: ", server.port);
    let request = format!("{start}{}\r\n\r\n", "a".repeat(length - start.len()));
    let (now, rest) = request.as_bytes().split_at(request.len() - late);
    let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
    stream.set_nodelay(true).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    stream.write_all(now).unwrap();
    if late > 0 {
        thread::sleep(Duration::from_millis(60));
        // 이미 거절했다면 쓰기가 실패할 수 있다. 상태 줄로 판정한다.
        let _ = stream.write_all(rest);
    }
    let mut line = [0u8; 12];
    stream.read_exact(&mut line).unwrap();
    String::from_utf8_lossy(&line[9..]).parse().unwrap()
}

#[test]
fn the_head_limit_does_not_depend_on_how_tcp_splits_the_request() {
    let server = Server::new();
    let mut wrong = Vec::new();
    for late in [0, 1, 2, 3, 4, 5] {
        for (length, status) in [(HEAD_LIMIT - 2, 200), (HEAD_LIMIT - 1, 200), (HEAD_LIMIT, 200), (HEAD_LIMIT + 1, 431), (HEAD_LIMIT + 2, 431)] {
            let found = split_head(&server, length, late);
            if found != status {
                wrong.push(format!("{length} bytes, last {late} late: {found}"));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// 경로마다 받는 메서드. 서버의 표와 따로 적어 둘이 어긋나면 알린다.
const ROUTES: &[(&str, &str)] = &[
    ("/", "GET, HEAD"),
    ("/assets/app.js", "GET, HEAD"),
    ("/assets/locales/en.js", "GET, HEAD"),
    ("/artifacts/ART-1/raw", "GET, HEAD"),
    ("/api/health", "GET, HEAD"),
    ("/api/guardrails", "GET, HEAD, PUT"),
    ("/api/specs", "GET, HEAD, POST"),
    ("/api/specs/propose", "POST"),
    ("/api/specs/SPEC-1", "GET, HEAD, PATCH"),
    ("/api/specs/SPEC-1/revise", "POST"),
    ("/api/specs/SPEC-1/nodes", "POST"),
    ("/api/specs/SPEC-1/generate-issues", "POST"),
    ("/api/nodes/NODE-1", "PATCH, DELETE"),
    ("/api/conflicts", "GET, HEAD"),
    ("/api/conflicts/CONF-1/resolve", "POST"),
    ("/api/issues", "GET, HEAD, POST"),
    ("/api/issues/HUB-1", "GET, HEAD, PATCH"),
    ("/api/issues/HUB-1/claims", "POST, DELETE"),
    ("/api/issues/HUB-1/stamps", "POST"),
    ("/api/issues/HUB-1/constraints", "POST"),
    ("/api/issues/HUB-1/brief", "GET, HEAD"),
    ("/api/artifacts", "GET, HEAD, POST"),
    ("/api/artifacts/ART-1/raw", "GET, HEAD"),
    ("/api/events", "GET, HEAD"),
    ("/api/events/stream", "GET, HEAD"),
];

#[test]
fn a_known_path_answers_405_with_allow_and_an_unknown_path_404() {
    let server = Server::new();
    let auth = format!("X-Dotskills-Token: {}\r\n", server.token);
    for (path, allow) in ROUTES {
        for method in ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS", "TRACE"] {
            if allow.split(", ").any(|allowed| allowed == method) {
                // 스트림은 끝나지 않으므로 여기서 읽지 않는다.
                if *path != "/api/events/stream" {
                    let status = server.send(method, path, &auth, "{}").status;
                    assert!(status != 405 && status != 500, "{method} {path}: {status}");
                }
                continue;
            }
            let reply = server.send(method, path, &auth, "");
            reply.fails(405, "method_not_allowed");
            assert_eq!(reply.header("Allow"), Some(*allow), "{method} {path}");
        }
    }
    for path in ["/nope", "/api", "/api/nope", "/api/health/x", "/api/issues/HUB-1/nope", "/assets"] {
        for method in ["GET", "POST", "DELETE", "TRACE"] {
            let reply = server.send(method, path, &auth, "");
            reply.fails(404, "not_found");
            assert_eq!(reply.header("Allow"), None, "{method} {path}");
        }
    }
    // 토큰 없는 변경 요청은 경로를 알려 주기 전에 거절한다.
    server.send("POST", "/api/health", "", "").fails(403, "csrf_invalid");
}

#[test]
fn head_never_carries_a_body() {
    let server = Server::new();
    let host = format!("Host: 127.0.0.1:{}\r\n", server.port);
    for (path, allow) in ROUTES {
        let reply = server.send("HEAD", path, "", "");
        assert_eq!(reply.body.len(), 0, "HEAD {path}: {}", reply.head);
        if !allow.contains("HEAD") {
            assert_eq!((reply.status, reply.header("Allow")), (405, Some(*allow)), "HEAD {path}");
        } else if *path == "/api/events/stream" {
            assert_eq!((reply.status, reply.header("Content-Type")), (200, Some("text/event-stream; charset=utf-8")));
        } else {
            let full = server.get(path);
            assert_eq!((reply.status, reply.header("Content-Type")), (full.status, full.header("Content-Type")), "HEAD {path}");
        }
    }
    let sized = server.send("HEAD", "/assets/app.js", "", "");
    assert_eq!(sized.header("Content-Length").unwrap().parse::<usize>().unwrap(), server.get("/assets/app.js").body.len());
    // 경로를 고르기 전에 거절한 응답도 같다.
    for (request, status) in [
        (format!("HEAD /api/nope HTTP/1.1\r\n{host}\r\n"), 404),
        ("HEAD / HTTP/1.1\r\n\r\n".into(), 400),
        ("HEAD / HTTP/1.1\r\nHost: evil.example\r\n\r\n".into(), 403),
        (format!("HEAD / HTTP/1.1\r\n{host}Transfer-Encoding: chunked\r\n\r\n"), 411),
        (format!("HEAD / HTTP/1.1\r\n{host}X-Pad: {}\r\n\r\n", "a".repeat(20_000)), 431),
        (format!("HEAD /api/events?limit=0 HTTP/1.1\r\n{host}\r\n"), 400),
        (format!("HEAD /api/events/stream?sinceSeq=x HTTP/1.1\r\n{host}\r\n"), 400),
    ] {
        let reply = server.raw(request.as_bytes());
        assert_eq!((reply.status, reply.body.len()), (status, 0), "{}", reply.head);
    }
}

#[test]
fn shutdown_does_not_wait_for_a_stalled_download() {
    let mut server = Server::new();
    let mut store = HubStore::open(server.dir.path().join(".dotskills/hub.sqlite")).unwrap();
    let meta = ArtifactMeta { title: "big".into(), mime_type: ArtifactMime::Text, issue_id: None, spec_id: None, created_by: "qa".into() };
    let big = store.save_artifact(&meta, &vec![b'x'; MAX_BYTES]).unwrap();
    // 계속 읽는 쪽은 한 바이트도 빠짐없이 받는다.
    let whole = server.get(&format!("/artifacts/{}/raw", big.id));
    assert_eq!((whole.status, whole.body.len()), (200, MAX_BYTES));
    assert!(whole.body.iter().all(|byte| *byte == b'x'));

    let mut stalled: Vec<TcpStream> = (0..3)
        .map(|_| {
            let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
            write!(stream, "GET /artifacts/{}/raw HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", big.id, server.port).unwrap();
            let mut line = [0u8; 15];
            stream.read_exact(&mut line).unwrap();
            assert_eq!(&line, b"HTTP/1.1 200 OK");
            stream
        })
        .collect();
    // 서버가 보낼 수 있는 만큼 보내고 막힐 때까지 둔다.
    thread::sleep(Duration::from_millis(300));
    let begun = Instant::now();
    // `shutdown` 은 작업 스레드를 모두 거둔 뒤에 돌아온다.
    server.handle.take().unwrap().shutdown();
    let waited = begun.elapsed();
    println!("shutdown with 3 stalled downloads: {waited:?}");
    assert!(waited < Duration::from_secs(4), "{waited:?}");
    for stream in &mut stalled {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut rest = Vec::new();
        let _ = stream.read_to_end(&mut rest);
        assert!(rest.len() < MAX_BYTES, "전송이 막힌 적이 없어 이 시험이 아무것도 보지 못했다");
    }
}

#[test]
fn a_restarted_server_refuses_the_old_token_and_writes_nothing() {
    let mut server = Server::new();
    server.issue("before");
    let (port, old) = (server.port, server.token.clone());
    server.handle.take().unwrap().shutdown();
    let mut config = ServerConfig::new(server.dir.path().join(".dotskills/hub.sqlite"));
    config.port = Port::Exact(port);
    let again = start(config).unwrap_or_else(|error| panic!("{}", error.message()));
    server.token = again.token().to_owned();
    server.handle = Some(again);
    assert_ne!(server.token, old);

    // 열린 채 남은 탭이 보내는 요청.
    let origin = format!("X-Dotskills-Token: {old}\r\nOrigin: http://127.0.0.1:{port}\r\n");
    let events = server.get("/api/events").data();
    for (method, path, body) in [
        ("POST", "/api/issues", r#"{"title":"t","goal":"g"}"#),
        ("PATCH", "/api/issues/HUB-1", r#"{"title":"t"}"#),
        ("DELETE", "/api/issues/HUB-1/claims", "{}"),
        ("POST", "/api/artifacts", "{}"),
        ("POST", "/api/nope", "{}"),
    ] {
        for _ in 0..2 {
            let reply = server.send(method, path, &origin, body);
            let error = reply.fails(403, "csrf_invalid");
            assert!(error["message"].as_str().unwrap().contains("X-Dotskills-Token"), "{error}");
            assert!(!reply.head.contains(&server.token) && !String::from_utf8_lossy(&reply.body).contains(&server.token), "새 토큰을 거절 응답에 싣지 않는다");
        }
    }
    assert_eq!(server.get("/api/events").data(), events, "거절한 요청은 아무것도 남기지 않는다");
    // 읽기는 그대로 되고, 화면을 다시 읽으면 새 토큰으로 저장된다. 같은 저장소인지는 `dbPath` 로 안다.
    assert!(server.get("/api/health").data()["dbPath"].as_str().unwrap().ends_with("hub.sqlite"));
    assert!(String::from_utf8(server.get("/").body).unwrap().contains(&server.token));
    assert_eq!(id(&server.post("/api/issues", json!({ "title": "after", "goal": "g" })).data()), "HUB-2");
}

/// 도우미가 끝나면 거둬야 한다. Windows 에는 좀비가 없어 리눅스에서만 본다.
#[cfg(target_os = "linux")]
#[test]
fn the_browser_helper_is_reaped() {
    use std::{io::BufRead, os::unix::fs::PermissionsExt};
    let dir = tempfile::tempdir().unwrap();
    let (helper, mark) = (dir.path().join("xdg-open"), dir.path().join("opened"));
    std::fs::write(&helper, format!("#!/bin/sh\necho \"$1\" > '{}'\n", mark.display())).unwrap();
    std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut hub = std::process::Command::new(env!("CARGO_BIN_EXE_dotskills"))
        .args(["hub", "serve", "--open", "--port", "0", "--root"])
        .arg(dir.path())
        .env("PATH", format!("{}:/usr/bin:/bin", dir.path().display()))
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    std::io::BufReader::new(hub.stdout.take().unwrap()).read_line(&mut line).unwrap();
    let url = line.trim().strip_prefix("dotskills hub: ").unwrap().to_owned();
    let pid = hub.id().to_string();
    // /proc/<pid>/stat 은 `pid (이름) 상태 부모 …` 이다.
    let children = || -> Vec<String> {
        let stats = std::fs::read_dir("/proc").unwrap().flatten().filter_map(|entry| std::fs::read_to_string(entry.path().join("stat")).ok());
        stats.filter(|stat| stat.rsplit_once(") ").is_some_and(|(_, rest)| rest.split(' ').nth(1) == Some(pid.as_str()))).collect()
    };
    let deadline = Instant::now() + Duration::from_secs(5);
    while (!mark.exists() || !children().is_empty()) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(50));
    }
    let (left, opened) = (children(), std::fs::read_to_string(&mark));
    let port: u16 = url.trim_end_matches('/').rsplit(':').next().unwrap().parse().unwrap();
    let alive = TcpStream::connect(("127.0.0.1", port)).is_ok();
    hub.kill().unwrap();
    hub.wait().unwrap();
    assert_eq!(opened.unwrap().trim(), url);
    assert_eq!((left, alive), (Vec::new(), true));
}
