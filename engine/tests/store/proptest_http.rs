//! 허브 HTTP 요청 읽기의 속성 시험. 읽는 함수는 밖에서 부를 수 없으므로 진짜 소켓으로 보낸다.
//! 처리하는 스레드가 패닉하면 답 없이 연결이 끊긴다. 그래서 바이트를 하나라도 보냈으면 온전한 상태 줄이 와야 한다.
use dotskills::hub::server::{start, ServerConfig, ServerHandle};
use proptest::prelude::*;
use proptest::test_runner::{TestCaseError, TestRunner};
use std::io::{Read, Write};
use std::net::{Shutdown, TcpStream};
use std::path::Path;
use std::time::Duration;

fn serve(dir: &Path) -> ServerHandle {
    start(ServerConfig::new(dir.join("hub.db"))).expect("서버 시작")
}

/// 그대로 보내고 쓰기를 닫은 뒤 답을 모두 읽는다.
fn exchange(server: &ServerHandle, raw: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut stream = TcpStream::connect(server.addr())?;
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    stream.write_all(raw)?;
    stream.shutdown(Shutdown::Write)?;
    let mut reply = Vec::new();
    stream.read_to_end(&mut reply)?;
    Ok(reply)
}

fn status(server: &ServerHandle, raw: &[u8]) -> Result<u16, TestCaseError> {
    let shown = String::from_utf8_lossy(raw).into_owned();
    let reply = exchange(server, raw).map_err(|error| TestCaseError::fail(format!("{error}: {shown:?}")))?;
    let text = String::from_utf8_lossy(&reply);
    let code = text.strip_prefix("HTTP/1.1 ").and_then(|rest| rest.get(..3)).and_then(|code| code.parse().ok());
    code.ok_or_else(|| TestCaseError::fail(format!("상태 줄이 없다: {text:?} <- {shown:?}")))
}

/// 시험마다 서버 하나를 띄워 여러 요청을 보내고, 끝난 뒤에도 그 서버가 답하는지 본다.
fn check<S: Strategy>(cases: u32, strategy: &S, test: impl Fn(&ServerHandle, S::Value) -> Result<(), TestCaseError>) {
    let scratch = tempfile::tempdir().expect("임시 폴더");
    let server = serve(scratch.path());
    let config = ProptestConfig { cases, failure_persistence: None, ..ProptestConfig::default() };
    let result = TestRunner::new(config).run(strategy, |value| test(&server, value));
    if let Err(error) = result {
        panic!("{error}");
    }
    let health = format!("GET /api/health HTTP/1.1\r\nHost: {}\r\n\r\n", server.addr());
    assert_eq!(status(&server, health.as_bytes()).expect("서버가 살아 있다"), 200);
    server.shutdown();
}

/// 요청에 나올 법한 조각과 깨진 바이트를 섞는다.
fn request_like() -> impl Strategy<Value = Vec<u8>> {
    let word = prop::sample::select(vec![
        "GET", "POST", "HEAD", "DELETE", " ", "  ", "/", "/api/specs", "/assets/app.js", "/%", "/%zz", "/%00", "/%ff", "/..%2f", "?", "a=%e", "&", "=", "+",
        " HTTP/1.1", " HTTP/9.9", "\r\n", "\r\n\r\n", "\n", "\r", "\0", "Host: ", "127.0.0.1", "Content-Length: ", "-1", "99999999999999999999999", "0", ":",
        "Transfer-Encoding: chunked", "Expect: 100-continue", "Origin: null", "가", "{\"title\":",
    ]);
    let piece = prop_oneof![4 => word.prop_map(|word| word.as_bytes().to_vec()), 1 => prop::collection::vec(any::<u8>(), 0..8)];
    prop::collection::vec(piece, 1..24).prop_map(|pieces| pieces.concat())
}

#[test]
fn malformed_bytes_always_get_an_answer() {
    let raw = prop_oneof![request_like(), prop::collection::vec(any::<u8>(), 1..256)];
    check(384, &raw, |server, raw| {
        prop_assume!(!raw.is_empty());
        let code = status(server, &raw)?;
        // 올바른 Host 를 모르고 보낸 요청이라 성공할 수 없다. 5xx 는 잘못된 입력이 안쪽까지 샜다는 뜻이다.
        prop_assert!((400..500).contains(&code), "{} <- {:?}", code, String::from_utf8_lossy(&raw));
        Ok(())
    });
}

#[test]
fn a_broken_head_on_a_valid_host_is_a_client_error() {
    let parts = (request_like(), "[ -~]{0,40}", prop::collection::vec(any::<u8>(), 0..32));
    check(256, &parts, |server, (junk, header, body)| {
        let addr = server.addr();
        let mut raw = format!("GET /api/none HTTP/1.1\r\nHost: {addr}\r\n{header}\r\n").into_bytes();
        raw.extend(junk);
        raw.extend(b"\r\n\r\n");
        raw.extend(body);
        let code = status(server, &raw)?;
        prop_assert!((400..500).contains(&code), "{} <- {:?}", code, String::from_utf8_lossy(&raw));
        Ok(())
    });
}

#[test]
fn encoded_paths_and_queries_reach_the_router() {
    let encode = |text: &str| text.bytes().map(|byte| format!("%{byte:02X}")).collect::<String>();
    let parts = ("[^\0]{1,12}", "[^\0]{0,12}", "[!#$%&'*+.^_`|~0-9A-Za-z-]{1,12}", "[ -~가-힣]{0,20}");
    check(256, &parts, |server, (segment, query, name, value)| {
        // 길이·인증처럼 따로 뜻이 있는 머리 이름은 뺀다.
        let name = format!("x-{name}");
        let (path, query) = (encode(&segment), encode(&query));
        let head = format!("GET /assets/{path}?{query}={query} HTTP/1.1\r\nHost: {}\r\n{name}: {value}\r\n\r\n", server.addr());
        // 올바른 요청이므로 400 이 아니라, 그런 파일이 없다는 답이 온다. `..` 나 `/` 를 풀어도 경로로 다시 읽지 않는다.
        prop_assert_eq!(status(server, head.as_bytes())?, 404, "{}", head);
        Ok(())
    });
}

#[test]
fn a_bad_percent_escape_is_rejected() {
    check(128, &"%([g-z][0-9a-f]|[0-9a-f][g-z]|[0-9a-f]|)", |server, escape| {
        for target in [format!("/assets/{escape}"), format!("/?q={escape}"), format!("/?{escape}=1")] {
            let head = format!("GET {target} HTTP/1.1\r\nHost: {}\r\n\r\n", server.addr());
            prop_assert_eq!(status(server, head.as_bytes())?, 400, "{}", target);
        }
        Ok(())
    });
}
