//! Index source metadata and retrieve compact module summaries.
mod check;
mod index;
mod parse;
#[cfg(test)]
mod tests;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{env, fs, path::PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const USAGE: &str = "map index [--root DIR] [--db FILE] | map query WORD... [--root DIR] [--db FILE] [--limit N] [--json] [--with-guide] | map check [--root DIR] [--recursive] [--strict]";

#[derive(Serialize)]
struct Hit {
    path: String,
    lines: usize,
    intent: String,
    symbols: Vec<String>,
    dependencies: Vec<String>,
}
fn short(s: &str, n: usize) -> String {
    let mut it = s.chars().map(|c| if c.is_control() { ' ' } else { c });
    let mut out: String = it.by_ref().take(n).collect();
    if it.next().is_some() {
        out.push('…')
    }
    out
}
fn query(db: &Connection, words: &[&str], limit: usize, json: bool) -> Result<String> {
    let terms = words
        .iter()
        .flat_map(|w| w.split(|c: char| !c.is_alphanumeric()))
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{w}\"*"))
        .collect::<Vec<_>>();
    if terms.is_empty() {
        return Err(USAGE.into());
    }
    let hits = db
        .prepare(
            "SELECT path,lines,intent,symbols,deps FROM modules WHERE modules MATCH ?1
 ORDER BY bm25(modules,4,3,6,1),path LIMIT ?2",
        )?
        .query_map((terms.join(" AND "), limit), |r| {
            let symbols: String = r.get(3)?;
            Ok(Hit {
                path: r.get(0)?,
                lines: r.get(1)?,
                intent: r.get(2)?,
                symbols: symbols
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .split_whitespace()
                    .map(String::from)
                    .collect(),
                dependencies: r.get::<_, String>(4)?.lines().map(String::from).collect(),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if hits.is_empty() {
        return Ok(String::new());
    }
    if json {
        return Ok(serde_json::to_string(&hits)?);
    }
    Ok(hits
        .into_iter()
        .map(|h| {
            let intent = if h.intent.is_empty() {
                "—"
            } else {
                &h.intent
            };
            let mut names = h.symbols;
            names.sort_by_key(|name| !words.iter().any(|w| name.eq_ignore_ascii_case(w)));
            let symbols = names.into_iter().take(3).collect::<Vec<_>>().join(", ");
            let symbols = if symbols.is_empty() { "—" } else { &symbols };
            format!(
                "{} · {}L · {} · {}",
                short(&h.path, 90),
                h.lines,
                short(intent, 56),
                short(symbols, 42)
            )
        })
        .collect::<Vec<_>>()
        .join("\n"))
}

/// Store an option's value. Repeating the option is a usage error, so no value is silently dropped.
fn once<T>(slot: &mut Option<T>, value: T) -> Result<()> {
    if slot.replace(value).is_some() {
        return Err(USAGE.into());
    }
    Ok(())
}

fn execute(args: &[String]) -> Result<String> {
    let mut args = args.iter().map(String::as_str);
    let cmd = args.next().ok_or(USAGE)?;
    let searching = match cmd {
        "query" => true,
        "index" => false,
        _ => return Err(USAGE.into()),
    };
    let mut root = None;
    let mut db_path = None;
    let mut words = Vec::new();
    let mut limit = None;
    let mut json = false;
    let mut with_guide = false;
    while let Some(arg) = args.next() {
        match arg {
            "--root" => once(&mut root, PathBuf::from(args.next().ok_or(USAGE)?))?,
            "--db" => once(&mut db_path, PathBuf::from(args.next().ok_or(USAGE)?))?,
            "--json" if searching => json = true,
            "--with-guide" if searching => with_guide = true,
            "--limit" if searching => {
                let count = args.next().ok_or(USAGE)?.parse::<usize>().map_err(|_| USAGE)?;
                if !(1..=100).contains(&count) {
                    return Err(USAGE.into());
                }
                once(&mut limit, count)?;
            }
            word if searching && !word.starts_with('-') => words.push(word),
            _ => return Err(USAGE.into()),
        }
    }
    if searching && words.is_empty() {
        return Err(USAGE.into());
    }
    let (root, limit) = (root.unwrap_or_else(|| PathBuf::from(".")), limit.unwrap_or(3));
    if index::linked(&root.symlink_metadata()?) || !root.is_dir() {
        return Err("expected a regular root directory".into());
    }
    let root = root.canonicalize()?;
    let file = if let Some(path) = db_path {
        path
    } else {
        let home = env::var_os("DOTSKILLS_HOME")
            .map(PathBuf::from)
            .or_else(|| env::home_dir().map(|h| h.join(".dotskills")))
            .ok_or("specify --db")?;
        let dir = home.join("maps");
        if !searching {
            fs::create_dir_all(&dir)?
        }
        dir.join(format!(
            "{:x}.sqlite",
            Sha256::digest(root.as_os_str().as_encoded_bytes())
        ))
    };
    if let Ok(meta) = file.symlink_metadata() {
        if index::linked(&meta) || !meta.is_file() {
            return Err("unsafe map database".into());
        }
    }
    if searching && !file.try_exists()? {
        return Err("run dotskills map index first".into());
    }
    let flags = if searching {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE
    };
    let mut db = Connection::open_with_flags(file, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)?;
    db.execute_batch("PRAGMA trusted_schema=OFF")?;
    let populated: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema)", [], |r| {
        r.get(0)
    })?;
    let fingerprint = Sha256::digest(root.as_os_str().as_encoded_bytes()).to_vec();
    if populated {
        let owner: Vec<u8> = db
            .query_row("SELECT root FROM map_v1", [], |r| r.get(0))
            .map_err(|_| "expected a dotskills map database")?;
        if owner != fingerprint {
            return Err("map database belongs to a different root".into());
        }
    }
    if searching {
        if !populated {
            return Err("run map index first".into());
        }
        let mut output = query(&db, &words, limit, json)?;
        if with_guide
            && !json
            && !output.is_empty()
            && root
                .join("GUIDE.md")
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && !index::linked(&m))
        {
            output.push_str("\nGuide: GUIDE.md");
        }
        Ok(output)
    } else {
        index::build(&mut db, &root, &fingerprint)
    }
}

#[must_use]
pub fn run(args: &[String]) -> i32 {
    match args.first().map(String::as_str) {
        Some("check") => return check::run(&args[1..]),
        Some("--help" | "-h" | "help") => {
            println!("사용법: dotskills {USAGE}");
            return 0;
        }
        _ => {}
    }
    match execute(args) {
        Ok(s) => {
            if !s.is_empty() {
                println!("{s}")
            } else {
                eprintln!("map: no results. Run dotskills map index to refresh.")
            }
            0
        }
        Err(e) => {
            eprintln!("map: {e}");
            if e.to_string() == USAGE {
                2
            } else {
                1
            }
        }
    }
}
