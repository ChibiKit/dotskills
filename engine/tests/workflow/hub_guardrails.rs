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

/// 내용에서 정해지는 `version` 을 뺀 값.
fn without_version(mut view: Value) -> Value {
    let version = view.as_object_mut().unwrap().remove("version").unwrap();
    assert_eq!(version.as_str().unwrap().len(), 64);
    view
}

fn body(mode: &str) -> Value {
    json!({ "mode": mode, "blockPythonExec": true, "allowPaths": ["apps/example-app"] })
}

/// 모든 스위치가 같은 `hubWorkflowGuard`.
fn every(on: bool) -> Value {
    json!({ "enabled": on, "gates": { "issue": on, "spec": on, "freshness": on, "conflict": on } })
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
    assert_eq!(without_version(server.get()), json!({ "mode": "auto", "blockPythonExec": false, "allowPaths": [], "hubWorkflowGuard": every(true), "configPath": path, "exists": false }));
    assert!(!server.file().exists());

    let (status, reply) = server.put(&body("rust-only"));
    assert_eq!(status, 200, "{reply}");
    assert_eq!(without_version(reply["data"].clone()), json!({ "mode": "rust-only", "blockPythonExec": true, "allowPaths": ["apps/example-app"], "hubWorkflowGuard": every(true), "configPath": path, "exists": true }));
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
    let mut names: Vec<_> = fs::read_dir(server.file().parent().unwrap()).unwrap().map(|entry| entry.unwrap().file_name()).collect();
    names.sort();
    assert_eq!(names, ["py-allow.json", "py-allow.json.lock"], "임시 파일이 남지 않는다");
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

/// 구조체의 칸을 순서대로 적은 배열은 이름을 확인할 수 없다. 칸을 두 번 적은 것도 받지 않는다.
#[test]
fn only_an_object_with_each_field_once_is_saved() {
    let server = Server::new();
    server.write(r#"{"mode":"rust-only","blockPythonExec":true,"allowPaths":["apps/alfa"]}"#);
    let before = fs::read(server.file()).unwrap();
    for text in [
        r#"["auto",false,["apps/client"]]"#,
        r#"["auto",false,["apps/client"],null]"#,
        r#"{"mode":"auto","mode":"off","blockPythonExec":false,"allowPaths":[]}"#,
        r#"{"mode":"auto","blockPythonExec":false,"allowPaths":[],"baseVersion":1}"#,
        "null",
        r#""auto""#,
    ] {
        let (status, reply) = server.send("PUT", &server.token(), text);
        assert_eq!((status, &reply["error"]["code"]), (400, &json!("bad_request")), "{text}");
        assert_eq!(fs::read(server.file()).unwrap(), before, "{text}");
    }
}

#[test]
fn a_refused_limit_says_which_one_and_how_far() {
    let server = Server::new();
    let put = |paths: Value| server.put(&json!({ "mode": "auto", "blockPythonExec": false, "allowPaths": paths }));
    let paths = |n: usize| json!((0..n).map(|i| format!("apps/p{i}")).collect::<Vec<_>>());
    // 상한은 글자 수다. UTF-16 으로는 1,024 를 넘고 바이트로는 4,096 이다.
    assert_eq!(put(json!(["📁".repeat(1024)])).0, 200);
    assert_eq!(put(paths(200)).0, 200);
    for (paths, expected) in [
        (paths(201), json!({ "reason": "guardrails_too_many_paths", "maxPaths": 200, "count": 201 })),
        (json!(["📁".repeat(1025)]), json!({ "reason": "guardrails_path_too_long", "maxChars": 1024, "count": 1025 })),
        (json!(["a\tb"]), json!({ "reason": "guardrails_path_control" })),
    ] {
        let (status, reply) = put(paths);
        assert_eq!(status, 400);
        for (key, value) in expected.as_object().unwrap() {
            assert_eq!(&reply["error"][key], value, "{key}");
        }
    }
    assert_eq!(server.saved()["allowPaths"].as_array().unwrap().len(), 200);
}

/// 두 창이 같은 값을 읽은 뒤 차례로 저장한다.
/// 이 칸을 모르는 옛 화면과 새 화면이 같은 서버를 함께 쓴다.
#[test]
fn an_old_page_neither_sees_nor_resets_the_hub_switches() {
    let server = Server::new();
    server.write(r#"{"hubWorkflowGuard":{"gates":{"spec":false,"later":1e400},"note":"keep"},"mode":"auto"}"#);
    let mut guard = every(true);
    guard["gates"]["spec"] = json!(false);
    assert_eq!(server.get()["hubWorkflowGuard"], guard, "적지 않은 것은 켜진 것이다");
    let (status, reply) = server.put(&body("off"));
    assert_eq!((status, &reply["data"]["hubWorkflowGuard"]), (200, &guard), "{reply}");
    let text = fs::read_to_string(server.file()).unwrap();
    assert!(text.contains(r#""hubWorkflowGuard": {"gates":{"spec":false,"later":1e400},"note":"keep"}"#), "{text}");

    let seen = server.get()["version"].clone();
    let mut save = body("off");
    (save["hubWorkflowGuard"], save["baseVersion"]) = (every(false), seen.clone());
    let (status, reply) = server.put(&save);
    assert_eq!((status, &reply["data"]["hubWorkflowGuard"]), (200, &every(false)), "{reply}");
    let text = fs::read_to_string(server.file()).unwrap();
    assert!(text.contains(r#""later": 1e400"#) && text.contains(r#""note": "keep""#), "{text}");
    assert_eq!(server.put(&save).0, 409, "스위치만 바뀌어도 새 판이다");

    // 업데이트 전에 연 화면은 세 칸의 해시를 들고 있다. 새 스위치를 건드린 사람이 없을 때만 받아 준다.
    let old = |mode: &str| {
        let fields = json!({ "mode": mode, "blockPythonExec": true, "allowPaths": ["apps/example-app"] });
        format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(fields.to_string()))
    };
    let mut stale = body("off");
    stale["baseVersion"] = json!(old("off"));
    assert_eq!(server.put(&stale).0, 409);
    (save["hubWorkflowGuard"], save["baseVersion"]) = (every(true), json!(null));
    assert_eq!(server.put(&save).0, 200);
    assert_eq!(server.put(&stale).0, 200);
}

#[test]
fn hub_switches_must_be_whole_and_boolean() {
    let server = Server::new();
    let mut part = every(true);
    part["gates"].as_object_mut().unwrap().remove("spec");
    let mut typo = every(true);
    typo["gates"]["isue"] = json!(true);
    let mut text = every(true);
    text["enabled"] = json!("true");
    for bad in [json!(null), json!(true), json!([true, [true, true, true, true]]), part, typo, text] {
        let mut save = body("off");
        save["hubWorkflowGuard"] = bad.clone();
        assert_eq!(server.put(&save).0, 400, "{bad}");
    }
    assert!(!server.file().exists());
}

#[test]
fn a_save_over_settings_it_has_not_seen_is_refused() {
    let server = Server::new();
    let with = |mode: &str, paths: &[&str], base: &Value| json!({ "mode": mode, "blockPythonExec": false, "allowPaths": paths, "baseVersion": base });
    let seen = server.get()["version"].clone();
    let (status, first) = server.put(&with("auto", &["apps/today"], &seen));
    assert_eq!((status, &first["data"]["version"]), (200, &server.get()["version"]));
    assert_ne!(first["data"]["version"], seen);

    let (status, reply) = server.put(&with("rust-only", &[], &seen));
    assert_eq!((status, &reply["error"]["code"]), (409, &json!("settings_changed")), "{reply}");
    assert_eq!((&server.saved()["mode"], &server.saved()["allowPaths"]), (&json!("auto"), &json!(["apps/today"])));

    // 화면이 다루지 않는 칸만 바뀌었으면 충돌이 아니다. 기준을 밝히지 않은 요청은 예전처럼 저장한다.
    let mut file = server.saved();
    file["allowModules"] = json!(["pip"]);
    server.write(&file.to_string());
    assert_eq!(server.put(&with("rust-only", &["apps/today"], &first["data"]["version"])).0, 200);
    assert_eq!(server.saved()["allowModules"], json!(["pip"]));
    assert_eq!(server.put(&with("off", &[], &Value::Null)).0, 200);
}

/// 다른 허브 프로세스처럼 이 프로세스의 잠금을 모르는 쪽이 파일을 계속 바꾼다.
#[test]
fn the_reply_is_what_this_request_saved() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let (server, done) = (Server::new(), AtomicBool::new(false));
    assert_eq!(server.put(&body("auto")).0, 200);
    let wrong = std::thread::scope(|scope| {
        for writer in 0..2 {
            let (server, done) = (&server, &done);
            scope.spawn(move || {
                let temp = server.dir.path().join(format!("other-{writer}"));
                while !done.load(Ordering::Relaxed) {
                    fs::write(&temp, r#"{"mode":"off","blockPythonExec":false,"allowPaths":["other"]}"#).unwrap();
                    // 윈도우에서는 서버가 읽는 동안 바꿀 수 없다.
                    let _ = fs::rename(&temp, server.file());
                }
            });
        }
        let mut wrong = Vec::new();
        for n in 0..150 {
            let path = format!("apps/p{n}");
            let (status, reply) = server.put(&json!({ "mode": "always", "blockPythonExec": true, "allowPaths": [path] }));
            if status == 200 && (&reply["data"]["mode"], &reply["data"]["allowPaths"]) != (&json!("always"), &json!([path])) {
                wrong.push(reply);
            }
        }
        done.store(true, Ordering::Relaxed);
        wrong
    });
    assert!(wrong.is_empty(), "{} {:?}", wrong.len(), wrong.first());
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
