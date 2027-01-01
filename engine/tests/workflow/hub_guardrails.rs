//! `/api/guardrails` 를 실제 TCP 로 두드리는 시험. 설정 파일은 시험마다 다른 임시 폴더에 둔다.
use dotskills::hub::{
    guardrails::GuardrailsFile,
    server::{start, ServerConfig, ServerHandle},
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    net::TcpStream,
    path::PathBuf,
    time::Duration,
};

struct Server {
    dir: tempfile::TempDir,
    handle: ServerHandle,
}

impl Server {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let mut config = ServerConfig::new(dir.path().join("hub.sqlite"));
        config.guardrails = GuardrailsFile::in_home(&dir.path().join("home"));
        Self { handle: start(config).unwrap_or_else(|error| panic!("{}", error.message())), dir }
    }

    fn file(&self) -> PathBuf {
        self.dir.path().join("home").join("py-allow.json")
    }

    fn write(&self, text: &str) {
        fs::create_dir_all(self.file().parent().unwrap()).unwrap();
        fs::write(self.file(), text).unwrap();
    }

    fn saved(&self) -> Value {
        serde_json::from_slice(&fs::read(self.file()).unwrap()).unwrap()
    }

    /// `headers` 는 `\r\n` 으로 끝나는 줄들. 응답의 상태·머리·본문을 돌려준다.
    fn request(&self, method: &str, path: &str, headers: &str, body: &str) -> (u16, String, String) {
        let addr = self.handle.addr();
        let mut stream = TcpStream::connect(addr).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        write!(stream, "{method} {path} HTTP/1.1\r\nHost: {addr}\r\n{headers}Content-Length: {}\r\n\r\n{body}", body.len()).unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).unwrap();
        let (head, body) = reply.split_once("\r\n\r\n").unwrap();
        (head.split(' ').nth(1).unwrap().parse().unwrap(), head.to_owned(), body.to_owned())
    }

    fn send(&self, method: &str, headers: &str, body: &str) -> (u16, Value) {
        let (status, _, body) = self.request(method, "/api/guardrails", headers, body);
        (status, serde_json::from_str(&body).unwrap())
    }

    fn token(&self) -> String {
        format!("X-Dotskills-Token: {}\r\n", self.handle.token())
    }

    #[track_caller]
    fn get(&self) -> Value {
        let (status, body) = self.send("GET", "", "");
        assert_eq!(status, 200, "{body}");
        body["data"].clone()
    }

    fn put(&self, body: &Value) -> (u16, Value) {
        self.send("PUT", &self.token(), &body.to_string())
    }
}

fn body(mode: &str) -> Value {
    json!({ "mode": mode, "blockPythonExec": true, "allowPaths": ["apps/example-app"] })
}

#[test]
fn the_page_can_load_its_script() {
    let (status, head, body) = Server::new().request("GET", "/assets/guardrails.js", "", "");
    assert_eq!((status, body.as_str()), (200, include_str!("../../src/hub/ui/guardrails.js")));
    assert!(head.contains("Content-Type: text/javascript; charset=utf-8"), "{head}");
}

#[test]
fn a_missing_file_shows_the_defaults_and_is_not_created_by_reading() {
    let server = Server::new();
    let path = server.file().display().to_string();
    assert_eq!(server.get(), json!({ "mode": "auto", "blockPythonExec": false, "allowPaths": [], "configPath": path, "exists": false }));
    assert!(!server.file().exists());

    let (status, reply) = server.put(&body("rust-only"));
    assert_eq!(status, 200, "{reply}");
    assert_eq!(reply["data"], json!({ "mode": "rust-only", "blockPythonExec": true, "allowPaths": ["apps/example-app"], "configPath": path, "exists": true }));
    assert_eq!((server.get(), server.saved()), (reply["data"].clone(), body("rust-only")));
}

#[test]
fn saving_keeps_every_field_it_does_not_know() {
    let server = Server::new();
    let extra = json!({ "allowModules": ["pip"], "approvedBy": "user", "note": { "라벨": [1, 2.5, null] }, "big": 9_007_199_254_740_993_u64 });
    let mut old = extra.clone();
    old["scope"] = json!("always");
    old["allowPaths"] = json!(["old"]);
    server.write(&old.to_string());
    let seen = server.get();
    assert_eq!((&seen["mode"], &seen["allowPaths"], &seen["exists"]), (&json!("always"), &json!(["old"]), &json!(true)));

    for mode in ["off", "rust-only", "auto", "always"] {
        assert_eq!(server.put(&body(mode)).0, 200, "{mode}");
        let mut expected = extra.clone();
        for (key, value) in body(mode).as_object().unwrap() {
            expected[key] = value.clone();
        }
        expected["scope"] = json!(mode);
        assert_eq!(server.saved(), expected);
    }
    let names: Vec<_> = fs::read_dir(server.file().parent().unwrap()).unwrap().map(|entry| entry.unwrap().file_name()).collect();
    assert_eq!(names, ["py-allow.json"], "임시 파일이 남지 않는다");
}

/// 모르는 칸은 값을 해석하지 않고 적힌 글자 그대로 남긴다. 숫자를 f64 로 읽으면 자리가 깨진다.
#[test]
fn saving_keeps_unknown_values_byte_for_byte() {
    let server = Server::new();
    let kept = [
        r#""auditId": 18446744073709551617"#,
        r#""ratio": 0.1000000000000000055511151231257827"#,
        r#""huge": -1E+400"#,
        r#""nested": { "b" : [18446744073709551617, 1.0, 1e2],   "a":"}, \"mode\": \"off\"" }"#,
        r#""tex\u0074": "\u00e9\/\ud800""#,
        r#""empty": {}"#,
    ];
    let (front, back) = (kept[..3].join(","), kept[3..].join(" ,\n"));
    server.write(&format!(r#"{{{front}, "allowPaths": ["old"], "mode": "off", "mode": "always", {back}}}"#));
    assert_eq!(server.get()["mode"], json!("always"), "같은 이름이 둘이면 훅처럼 뒤의 것을 읽는다");
    for mode in ["rust-only", "auto"] {
        let (status, reply) = server.put(&body(mode));
        assert_eq!((status, &reply["data"]["mode"]), (200, &json!(mode)), "{reply}");
        let text = fs::read_to_string(server.file()).unwrap();
        for member in kept {
            assert!(text.contains(member), "{member}\n{text}");
        }
        assert_eq!(text.matches("\n  \"mode\": ").count(), 1, "{text}");
    }
}

/// 감사에서 나온 그대로의 재현.
#[test]
fn saving_keeps_a_number_wider_than_64_bits() {
    let server = Server::new();
    server.write(r#"{"auditId": 18446744073709551617}"#);
    assert_eq!(server.put(&body("auto")).0, 200);
    let text = fs::read_to_string(server.file()).unwrap();
    assert!(text.contains(r#""auditId": 18446744073709551617"#), "{text}");
}

#[test]
fn invalid_input_is_refused_and_changes_nothing() {
    let server = Server::new();
    server.write(r#"{"mode":"off"}"#);
    let with = |key: &str, value: Value| {
        let mut input = body("auto");
        input[key] = value;
        input
    };
    let mut cases = vec![json!([]), json!({}), json!({ "mode": "auto" }), with("extra", json!(1)), with("configPath", json!("elsewhere.json"))];
    cases.extend([json!("Always"), json!("on"), json!(""), json!(null), json!(1)].map(|mode| with("mode", mode)));
    cases.extend([json!("true"), json!(1), json!(null)].map(|flag| with("blockPythonExec", flag)));
    cases.extend([json!("a"), json!([""]), json!(["  "]), json!([1]), json!([null]), json!(["a\0b"]), json!(["a\nb"]), json!(["a\u{7f}"]), json!(["x".repeat(1025)]), json!(vec!["a"; 201])].map(|paths| with("allowPaths", paths)));
    for case in cases {
        let (status, reply) = server.put(&case);
        assert_eq!((status, &reply["error"]["code"]), (400, &json!("bad_request")), "{case}");
    }
    assert_eq!(server.send("PUT", &server.token(), "{broken").0, 400);
    for method in ["POST", "PATCH", "DELETE", "OPTIONS"] {
        let (status, head, _) = server.request(method, "/api/guardrails", &server.token(), "{}");
        assert_eq!(status, 405, "{method}");
        assert!(head.contains("Allow: GET, HEAD, PUT"), "{method}: {head}");
    }
    assert_eq!(server.saved(), json!({ "mode": "off" }));
}

#[test]
fn a_change_needs_the_token_and_this_origin() {
    let server = Server::new();
    let (token, text) = (server.token(), body("off").to_string());
    for (headers, code) in [
        (String::new(), "csrf_invalid"),
        ("X-Dotskills-Token: wrong\r\n".into(), "csrf_invalid"),
        (format!("{token}Origin: http://evil.example\r\n"), "origin_forbidden"),
        (format!("{token}Origin: null\r\n"), "origin_forbidden"),
        (format!("{token}Referer: http://evil.example/\r\n"), "origin_forbidden"),
    ] {
        let (status, reply) = server.send("PUT", &headers, &text);
        assert_eq!((status, &reply["error"]["code"]), (403, &json!(code)), "{headers}");
    }
    assert!(!server.file().exists());
    let origin = format!("{token}Origin: http://{}\r\n", server.handle.addr());
    assert_eq!(server.send("PUT", &origin, &text).0, 200);
}

#[test]
fn an_unreadable_file_is_reported_and_never_overwritten() {
    let server = Server::new();
    for text in ["{broken", "[]", ""] {
        server.write(text);
        for (status, reply) in [server.send("GET", "", ""), server.put(&body("off"))] {
            assert_eq!((status, &reply["error"]["reason"]), (500, &json!("guardrails_unreadable")), "{text}");
            assert_eq!(reply["error"]["path"], json!(server.file().display().to_string()));
        }
        assert_eq!(fs::read_to_string(server.file()).unwrap(), text);
    }
}

#[test]
fn readers_never_see_a_half_written_file() {
    let server = Server::new();
    assert_eq!(server.put(&body("auto")).0, 200);
    std::thread::scope(|scope| {
        for mode in ["off", "always"] {
            let server = &server;
            scope.spawn(move || {
                for count in 0..20 {
                    let paths: Vec<String> = (0..count * 5).map(|n| format!("apps/{n}")).collect();
                    assert_eq!(server.put(&json!({ "mode": mode, "blockPythonExec": false, "allowPaths": paths })).0, 200);
                }
            });
        }
        for _ in 0..40 {
            assert!(server.get()["exists"].as_bool().unwrap());
        }
    });
}
