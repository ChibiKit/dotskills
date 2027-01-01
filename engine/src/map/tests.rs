//! Exercise extraction and persistence using disposable source trees.
use super::*;
use std::fs;
#[test]
fn multilingual() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let run = |args: &str| {
        let mut a: Vec<String> = args.split_whitespace().map(String::from).collect();
        a.extend([
            "--root".into(),
            root.display().to_string(),
            "--db".into(),
            root.join("test.db").display().to_string(),
        ]);
        execute(&a).unwrap()
    };
    fs::write(
        root.join("a.rs"),
        concat!(
            "//! Find entries\nuse std::collections::HashMap;\n",
            "pub async fn lookup() {}\n/* pub struct Fake; */"
        ),
    )
    .unwrap();
    fs::write(
        root.join("b.ts"),
        concat!(
            "#!/usr/bin/env node\n'use strict';\n/* eslint-disable */\n/** Find matches */\n",
            "import {x} from 'libx';\nexport interface Matches {}\n",
            "const s = `\nexport class Fake {}\n`;"
        ),
    )
    .unwrap();
    fs::write(
        root.join("c.py"),
        concat!(
            "\"\"\"Find records\nclass Fake:\n\"\"\"\n",
            "from util import foo\nasync def records(): pass"
        ),
    )
    .unwrap();
    for d in [".git", "target", "dist", "node_modules"] {
        fs::create_dir(root.join(d)).unwrap();
        fs::write(root.join(d).join("x.rs"), "//! Find excluded").unwrap();
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(root, root.join("loop")).unwrap();
    #[cfg(windows)]
    assert!(std::process::Command::new("cmd")
        .args(["/c", "mklink", "/J", "loop", "."])
        .current_dir(root)
        .status()
        .unwrap()
        .success());
    assert!(run("index").contains("updated=3"));
    assert!(run("index").contains("updated=0"));
    let output = run("query Find");
    assert_eq!(output.lines().count(), 3);
    assert!(output.len() < 800);
    for term in ["lookup", "Matches", "records", "HashMap", "libx", "util"] {
        assert!(
            run(&format!("query {term} --json")).contains("Find"),
            "{term}"
        );
    }
    assert!(run("query Fake").is_empty());
    fs::write(root.join("a.rs"), "//! New term").unwrap();
    fs::remove_file(root.join("b.ts")).unwrap();
    assert!(run("index").contains("updated=1"));
    assert!(run("query lookup").is_empty());
    assert!(run("query libx").is_empty());
    assert!(run("query New").contains("a.rs"));
    fs::write(
        root.join("api.ts"),
        concat!(
            "// Select routes\nexport const one=1;\nexport class Two {}\n",
            "export function three(){}\nexport type Endpoint = string;\n",
            "const x = require('router');"
        ),
    )
    .unwrap();
    run("index");
    assert!(run("query Endpoint").contains("Endpoint"));
    let json: serde_json::Value =
        serde_json::from_str(&run("query router --json --limit 1")).unwrap();
    assert_eq!(json[0]["dependencies"][0], "router");
    assert_eq!(json[0]["lines"], 6);
    assert_eq!(json[0]["symbols"].as_array().unwrap().len(), 4);
    let other = tempfile::tempdir().unwrap();
    assert!(execute(&[
        "index".into(),
        "--root".into(),
        other.path().display().to_string(),
        "--db".into(),
        root.join("test.db").display().to_string()
    ])
    .is_err());
    assert!(run("query Endpoint").contains("Endpoint"));
    fs::write(root.join("consumer.js"), "// Select routes\nimport 'Endpoint';\nexport const one=1;\nexport class Two {}\nexport function three(){}").unwrap();
    run("index");
    assert!(run("query Endpoint --limit 1").starts_with("api.ts"));
    let db = Connection::open(root.join("test.db")).unwrap();
    let journal: String = db
        .query_row("PRAGMA journal_mode", [], |r| r.get(0))
        .unwrap();
    assert_eq!(journal, "wal");
    db.execute_batch("INSERT INTO modules(modules) VALUES ('integrity-check')")
        .unwrap();
}

#[test]
fn header_boundaries() {
    use parse::{intent, Language::*};
    assert_eq!(intent(Rust, "pub fn x() {}\n//! Too late"), "");
    assert_eq!(
        intent(
            Script,
            "\u{feff}// @ts-check\n/**\n * Line one\n * Line two\n */"
        ),
        "Line one"
    );
    assert_eq!(
        intent(
            Python,
            "#!/usr/bin/env python\n# coding: utf-8\n'''Summary'''"
        ),
        "Summary"
    );
    assert_eq!(
        intent(Script, "// Avoid duplicate reads"),
        "Avoid duplicate reads"
    );
    assert!(execute(&["query".into(), "test".into(), "--limit".into(), "0".into()]).is_err());
}

#[test]
fn shared_intents() {
    let cases: Vec<[String; 3]> =
        serde_json::from_str(include_str!("../../../tests/map-intents.json")).unwrap();
    for [ext, src, want] in cases {
        assert_eq!(
            parse::intent(parse::Language::from_ext(&ext).unwrap(), &src),
            want,
            "{src}"
        );
    }
}

#[test]
fn literal_boundaries() {
    use parse::{extract, Language::*};
    let rust = r####"
const C: char = '"';
pub unsafe extern "C" fn first() {}
const Q: char = '\'';
pub extern "C" fn second() {}
const B: u8 = b'"';
pub const unsafe fn third() {}
const TEXT: &str = r##" "#
pub struct Hidden;
"##;
pub fn fourth<'a>() {}
"####;
    assert_eq!(
        extract(Rust, rust).0,
        ["first", "second", "third", "fourth"]
    );
    let js = r#"
const ratio = x / y / z;
const re = /["']/;
export const one = 1;
const r = /[/"']/g;
export const two = 2;
const tpl = `outer ${`nested
export const hidden = 1;
`}`;
export function three() {}
"#;
    assert_eq!(extract(Script, js).0, ["one", "two", "three"]);
}

#[test]
fn grouped_dependencies_and_symbol_parts() {
    let tmp = tempfile::tempdir().unwrap();
    fs::write(
        tmp.path().join("a.rs"),
        "use rusqlite::{Connection, OpenFlags};\npub fn lookupEntry() {}\npub fn read_item() {}",
    )
    .unwrap();
    let mut db = Connection::open_in_memory().unwrap();
    index::build(&mut db, tmp.path(), b"test").unwrap();
    let hit: serde_json::Value =
        serde_json::from_str(&query(&db, &["lookupEntry"], 1, true).unwrap()).unwrap();
    assert_eq!(
        hit[0]["dependencies"],
        serde_json::json!(["rusqlite::{Connection, OpenFlags}"])
    );
    assert_eq!(
        hit[0]["symbols"],
        serde_json::json!(["lookupEntry", "read_item"])
    );
    for term in ["Entry", "item"] {
        assert!(query(&db, &[term], 1, false)
            .unwrap()
            .contains("lookupEntry"));
    }
    assert!(query(&db, &["absent"], 1, true).unwrap().is_empty());
}

// NTFS lists names case-insensitively, so mixed case exposes an unsorted walk there too.
#[test]
fn indexes_in_file_name_order() {
    let tmp = tempfile::tempdir().unwrap();
    fs::create_dir(tmp.path().join("C")).unwrap();
    for file in ["f.rs", "a.rs", "C/d.rs", "B.rs", "C/E.rs"] {
        fs::write(tmp.path().join(file), "pub struct Item;").unwrap();
    }
    let mut db = Connection::open_in_memory().unwrap();
    index::build(&mut db, tmp.path(), b"test").unwrap();
    let paths = db
        .prepare("SELECT path FROM manifest ORDER BY id")
        .unwrap()
        .query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(paths, ["B.rs", "C/E.rs", "C/d.rs", "a.rs", "f.rs"]);
}

#[cfg(windows)]
#[test]
fn locked_file_names_path_and_rolls_back() {
    use std::os::windows::fs::OpenOptionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("locked.rs");
    fs::write(&file, "pub struct Before;").unwrap();
    let mut db = Connection::open_in_memory().unwrap();
    index::build(&mut db, tmp.path(), b"test").unwrap();
    let _lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(file)
        .unwrap();
    let err = index::build(&mut db, tmp.path(), b"test").unwrap_err();
    assert!(err.to_string().contains("locked.rs"), "{err}");
    assert!(query(&db, &["Before"], 1, false)
        .unwrap()
        .contains("Before"));
}
