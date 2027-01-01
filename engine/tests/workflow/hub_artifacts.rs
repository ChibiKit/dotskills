//! 산출물 파일의 소유와 크기: 한 폴더에 둔 데이터베이스들, v2.0.0 이 남긴 파일, 너무 큰 입력, 확장자 판별.
use super::hub_cli::{run_cli, Hub};
use super::hub_server::{base64, Server};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

fn args(db: &Path, rest: &[&str]) -> Vec<String> {
    ["--db", db.to_str().unwrap(), "--json"].iter().chain(rest).map(|arg| (*arg).to_owned()).collect()
}

#[track_caller]
fn ok(db: &Path, rest: &[&str]) -> Value {
    serde_json::from_str(&run_cli(&args(db, rest)).unwrap_or_else(|error| panic!("{rest:?}: {error}"))).unwrap()
}

#[track_caller]
fn fails(db: &Path, rest: &[&str], code: &str) -> Value {
    let error: Value = serde_json::from_str(&run_cli(&args(db, rest)).unwrap_err()).unwrap();
    assert_eq!(error["code"], code, "{error}");
    error
}

#[track_caller]
fn add(db: &Path, name: &str, content: &[u8]) -> Value {
    let file = db.with_file_name(name);
    fs::write(&file, content).unwrap();
    ok(db, &["artifact", "add", "--title", name, "--file", file.to_str().unwrap()])
}

/// 이 데이터베이스로 서버를 켠다. 시험 폴더는 부른 쪽이 쥔다.
fn serve(db: &Path) -> Server {
    let db = db.to_owned();
    Server::with(move |config| config.db_path = db)
}

/// 기록된 크기·해시와 두 경로의 원본이 모두 `content` 와 같다.
#[track_caller]
fn intact(server: &Server, row: &Value, content: &[u8]) {
    assert_eq!(row["sizeBytes"], content.len());
    assert_eq!(row["sha256"], format!("{:x}", Sha256::digest(content)));
    for path in ["/artifacts", "/api/artifacts"] {
        let raw = server.get(&format!("{path}/{}/raw", row["id"].as_str().unwrap()));
        assert_eq!((raw.status, String::from_utf8_lossy(&raw.body)), (200, String::from_utf8_lossy(content)));
    }
}

#[test]
fn databases_in_one_folder_keep_their_own_files() {
    let dir = tempfile::tempdir().unwrap();
    let all: Vec<_> = [("first.sqlite", "alpha"), ("second.sqlite", "bravo-bravo"), ("hub.sqlite", "charlie")]
        .into_iter()
        .map(|(name, content)| {
            let db = dir.path().join(name);
            ok(&db, &["init"]);
            (db, content)
        })
        .collect();
    let rows: Vec<Value> = all.iter().map(|(db, content)| add(db, &format!("{content}.txt"), content.as_bytes())).collect();
    for ((db, content), row) in all.iter().zip(&rows) {
        assert_eq!(row["id"], "ART-1", "번호는 데이터베이스마다 따로 센다");
        let server = serve(db);
        intact(&server, row, content.as_bytes());
        let stored = dir.path().join(row["relPath"].as_str().unwrap());
        assert_eq!(fs::read_to_string(stored).unwrap(), *content, "행에 적힌 자리에 파일이 있다");
        // HTTP 로 더한 것도 같은 규칙을 쓴다.
        let more = server.post("/api/artifacts", json!({ "title": "more", "mimeType": "text/plain", "contentBase64": base64(format!("{content}!").as_bytes()) })).data();
        assert_eq!(more["id"], "ART-2");
        intact(&server, &more, format!("{content}!").as_bytes());
    }
    for ((db, content), row) in all.iter().zip(&rows) {
        intact(&serve(db), row, content.as_bytes());
    }
}

/// v2.0.0 은 이름과 상관없이 모든 데이터베이스의 파일을 `hub-artifacts` 바로 아래에 두었다.
fn stored_by_v200(db: &Path, id: u32, content: &[u8]) {
    fs::create_dir_all(db.with_file_name("hub-artifacts")).unwrap();
    let path = format!("hub-artifacts/ART-{id}.txt");
    fs::write(db.parent().unwrap().join(&path), content).unwrap();
    let conn = rusqlite::Connection::open(db).unwrap();
    let row = (format!("ART-{id}"), path, format!("{:x}", Sha256::digest(content)), content.len() as i64);
    conn.execute("INSERT INTO artifacts(id,title,mime_type,rel_path,sha256,size_bytes,created_by,created_at) VALUES(?1,'old','text/plain',?2,?3,?4,'cli','t')", row).unwrap();
    conn.execute("INSERT INTO hub_meta(key,value) VALUES('last_id:ART',?1)", [id.to_string()]).unwrap();
}

#[test]
fn files_saved_by_an_older_version_are_still_read_and_never_replaced() {
    for name in ["hub.sqlite", "named.sqlite"] {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join(name);
        ok(&db, &["init"]);
        stored_by_v200(&db, 1, b"from v2.0.0");
        let old = ok(&db, &["artifact", "list"])[0].clone();
        let new = add(&db, "new.txt", b"new");
        assert_eq!(new["id"], "ART-2");
        {
            let server = serve(&db);
            intact(&server, &old, b"from v2.0.0");
            intact(&server, &new, b"new");
        }
        // 데이터베이스 이름을 바꿔도 행에 적힌 자리로 제 파일을 찾는다.
        let moved = dir.path().join("moved.sqlite");
        fs::rename(&db, &moved).unwrap();
        let server = serve(&moved);
        intact(&server, &old, b"from v2.0.0");
        intact(&server, &new, b"new");
    }
}

#[test]
fn a_file_replaced_by_another_database_is_refused_instead_of_served() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("first.sqlite");
    ok(&db, &["init"]);
    stored_by_v200(&db, 1, b"alpha");
    // v2.0.0 의 두 번째 데이터베이스가 덮어쓴 뒤의 모습이다.
    fs::write(dir.path().join("hub-artifacts/ART-1.txt"), "bravo-bravo").unwrap();
    let error = serve(&db).get("/artifacts/ART-1/raw").fails(500, "io_error");
    assert!(error["message"].as_str().unwrap().contains("ART-1"), "{error}");
}

#[test]
fn a_file_of_unknown_origin_is_kept_and_reported() {
    let h = Hub::init();
    let db = h.0.path().join(".dotskills/hub.sqlite");
    let folder = h.0.path().join(".dotskills/hub-artifacts");
    fs::create_dir(&folder).unwrap();
    let others = ["ART-1.txt", "ART-2.txt", "ART-3.html"];
    for name in others {
        fs::write(folder.join(name), "someone else's").unwrap();
    }
    let source = h.0.path().join("note.txt");
    fs::write(&source, "mine").unwrap();
    let save = ["artifact", "add", "--title", "note", "--file", source.to_str().unwrap()];
    let error = fails(&db, &save, "io_error");
    assert!(error["message"].as_str().unwrap().contains("ART-1.txt"), "{error}");
    assert_eq!(h.ok("artifact list"), json!([]), "충돌한 저장은 행을 남기지 않는다");
    // 한 번 알린 뒤에는 빈 번호로 저장된다. 남의 파일은 그대로다.
    let saved = ok(&db, &save);
    assert_eq!(fs::read(h.0.path().join(".dotskills").join(saved["relPath"].as_str().unwrap())).unwrap(), b"mine");
    for name in others {
        assert_eq!(fs::read(folder.join(name)).unwrap(), b"someone else's", "{name}");
    }
}

#[test]
fn a_source_that_is_too_large_is_refused_before_it_is_read() {
    const MAX: u64 = 20 * 1024 * 1024;
    let h = Hub::init();
    let db = h.0.path().join(".dotskills/hub.sqlite");
    let file = h.0.path().join("big.txt");
    let save = ["artifact", "add", "--title", "big", "--file", file.to_str().unwrap()];
    for size in [MAX + 1, 96 * 1024 * 1024] {
        let big = fs::File::create(&file).unwrap();
        big.set_len(size).unwrap();
        // Windows 에서는 잠근 파일을 다른 핸들로 읽을 수 없다. 내용을 읽으려 들면 `io_error` 가 난다.
        #[cfg(windows)]
        big.lock().unwrap();
        let error = fails(&db, &save, "invalid_input");
        assert_eq!((&error["reason"], &error["maxBytes"]), (&json!("artifact_too_large"), &json!(MAX)), "{size}");
    }
    fs::File::create(&file).unwrap().set_len(MAX).unwrap();
    assert_eq!(ok(&db, &save)["sizeBytes"], MAX, "상한과 같은 크기는 받는다");
}

/// 길이를 0 으로 알리고 끝없이 나오는 파일. 정해진 만큼만 읽어야 멈춘다.
#[cfg(target_os = "linux")]
#[test]
fn an_endless_source_is_cut_at_the_limit() {
    let h = Hub::init();
    let db = h.0.path().join(".dotskills/hub.sqlite");
    let error = fails(&db, &["artifact", "add", "--title", "zero", "--mime", "text/plain", "--file", "/dev/zero"], "invalid_input");
    assert_eq!(error["reason"], "artifact_too_large");
}

/// 화면의 `ui/artifacts.js` 와 맞출 시험값. 마지막 점 뒤가 확장자다. 점 앞이 비었거나 점이 없으면 확장자가 없다.
const NAMES: &[(&str, Option<&str>)] = &[
    ("page.html", Some("text/html")),
    ("운영.HTML", Some("text/html")),
    ("..md", Some("text/markdown")),
    ("a.", None),
    ("page.htm", None),
    ("운영.HTM", None),
    ("run.log", None),
    ("기록.LOG", None),
    ("note.TXT", Some("text/plain")),
    ("결과 😀.mD", Some("text/markdown")),
    ("photo.jpg", Some("image/jpeg")),
    ("photo.JPEG", Some("image/jpeg")),
    ("icon.Svg", Some("image/svg+xml")),
    ("a.png", Some("image/png")),
    ("a.webp", Some("image/webp")),
    ("data.json", Some("application/json")),
    ("archive.tar.md", Some("text/markdown")),
    (".config.json", Some("application/json")),
    (".md", None),
    (".log", None),
    (".HTM", None),
    ("txt", None),
    ("html", None),
    ("md.bak", None),
    ("a.markdown", None),
    ("a.js", None),
];

#[test]
fn the_type_follows_the_last_extension() {
    let h = Hub::init();
    let db = h.0.path().join(".dotskills/hub.sqlite");
    let mut wrong = Vec::new();
    for (name, expected) in NAMES {
        let file = h.0.path().join(name);
        fs::write(&file, "x").unwrap();
        let save = ["artifact", "add", "--title", "t", "--file", file.to_str().unwrap()];
        let found = match run_cli(&args(&db, &save)) {
            Ok(row) => serde_json::from_str::<Value>(&row).unwrap()["mimeType"].as_str().map(str::to_owned),
            Err(error) => {
                assert!(error.contains("invalid_mime"), "{name}: {error}");
                // 형식을 직접 적으면 이름은 보지 않는다.
                assert_eq!(ok(&db, &[save.as_slice(), &["--mime", "text/plain"]].concat())["mimeType"], "text/plain", "{name}");
                None
            }
        };
        if found.as_deref() != *expected {
            wrong.push((name, found));
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn a_file_whose_size_differs_from_its_record_is_refused() {
    let server = Server::new();
    let content = [7u8; 257];
    let row = server.post("/api/artifacts", json!({ "title": "t", "mimeType": "text/plain", "contentBase64": base64(&content) })).data();
    intact(&server, &row, &content);
    for size in [1, 256, 258, -257] {
        server.db().execute("UPDATE artifacts SET size_bytes=?1", [size]).unwrap();
        for path in ["/artifacts/ART-1/raw", "/api/artifacts/ART-1/raw"] {
            let raw = server.get(path);
            assert_eq!(raw.status, 500, "{path} with size_bytes={size}: {} bytes", raw.body.len());
            raw.fails(500, "io_error");
        }
    }
    server.db().execute("UPDATE artifacts SET size_bytes=257", []).unwrap();
    intact(&server, &row, &content);
}
