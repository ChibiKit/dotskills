//! Update the file manifest and matching FTS rows in one transaction.
use super::{
    parse::{self, Language},
    Result,
};
use rusqlite::{params, Connection, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, path::Path};

pub(super) fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

fn walk(
    root: &Path,
    dir: &Path,
    visit: &mut impl FnMut(&str, Language, &str) -> Result<()>,
) -> Result<()> {
    // read_dir order depends on the filesystem; sort so every OS assigns the same row ids.
    let mut items = fs::read_dir(dir)?.collect::<std::io::Result<Vec<_>>>()?;
    items.sort_by_key(|item| item.file_name());
    for item in items {
        let meta = item.metadata()?;
        if linked(&meta) {
            continue;
        }
        let path = item.path();
        if meta.is_dir() {
            let name = item.file_name().to_string_lossy().to_ascii_lowercase();
            if !matches!(
                name.as_str(),
                ".git"
                    | "node_modules"
                    | "target"
                    | "dist"
                    | ".venv"
                    | "__pycache__"
                    | "build"
                    | "coverage"
                    | ".next"
            ) {
                walk(root, &path, visit)?;
            }
        } else if meta.is_file() {
            let Some(lang) = path
                .extension()
                .and_then(|s| s.to_str())
                .and_then(|s| Language::from_ext(&s.to_ascii_lowercase()))
            else {
                continue;
            };
            let rel = path
                .strip_prefix(root)?
                .to_str()
                .ok_or("non-UTF8 path")?
                .replace(std::path::MAIN_SEPARATOR, "/");
            let bytes = fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            if let Ok(src) = std::str::from_utf8(&bytes) {
                if !src.contains('\0') {
                    visit(&rel, lang, src)?
                }
            }
        }
    }
    Ok(())
}

// FTS5 already splits underscores. Keep camel-case parts after the display names.
fn symbol_text(symbols: &[String]) -> String {
    let mut text = symbols.join(" ");
    text.push('\n');
    for name in symbols {
        let mut start = None;
        for (i, c) in name.char_indices() {
            if c.is_uppercase() && name[..i].ends_with(|p: char| p.is_lowercase() || p.is_numeric())
            {
                if let Some(from) = start {
                    text.push_str(&name[from..i]);
                    text.push(' ');
                }
                start = Some(i);
            }
        }
        if let Some(from) = start {
            text.push_str(&name[from..]);
            text.push(' ');
        }
    }
    text
}

pub(super) fn build(db: &mut Connection, root: &Path, fingerprint: &[u8]) -> Result<String> {
    db.execute_batch(
        "PRAGMA auto_vacuum=FULL; PRAGMA journal_mode=WAL; PRAGMA journal_size_limit=4194304;",
    )?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS map_v1(root BLOB PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS manifest(id INTEGER PRIMARY KEY,path TEXT UNIQUE,hash BLOB);
 CREATE VIRTUAL TABLE IF NOT EXISTS modules USING fts5(path,intent,symbols,deps,lines UNINDEXED);",
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO map_v1(root) VALUES (?)",
        [fingerprint],
    )?;
    let mut old = tx
        .prepare("SELECT path,id,hash FROM manifest")?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (r.get::<_, i64>(1)?, r.get::<_, Vec<u8>>(2)?),
            ))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let mut updated = 0;
    let mut total = 0;
    walk(root, root, &mut |path, lang, src| {
        total += 1;
        let hash = Sha256::new()
            .chain_update(b"map-v2\0")
            .chain_update(src)
            .finalize()
            .to_vec();
        if let Some((id, previous)) = old.remove(path) {
            if previous == hash {
                return Ok(());
            }
            tx.execute("DELETE FROM modules WHERE rowid=?", [id])?;
        }
        let (symbols, deps) = parse::extract(lang, src);
        let id: i64 = tx.query_row(
            "INSERT INTO manifest(path,hash) VALUES (?,?)
             ON CONFLICT(path) DO UPDATE SET hash=excluded.hash RETURNING id",
            params![path, hash],
            |r| r.get(0),
        )?;
        tx.execute(
            "INSERT INTO modules(rowid,path,intent,symbols,deps,lines) VALUES (?,?,?,?,?,?)",
            params![
                id,
                path,
                parse::intent(lang, src),
                symbol_text(&symbols),
                deps.join("\n"),
                src.lines().count()
            ],
        )?;
        updated += 1;
        Ok(())
    })?;
    for (id, _) in old.values() {
        tx.execute("DELETE FROM modules WHERE rowid=?", [id])?;
        tx.execute("DELETE FROM manifest WHERE id=?", [id])?;
    }
    if updated > 0 || !old.is_empty() {
        tx.execute_batch("INSERT INTO modules(modules) VALUES ('integrity-check')")?;
    }
    tx.commit()?;
    Ok(format!(
        "files={total} updated={updated} deleted={}",
        old.len()
    ))
}
