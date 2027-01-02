//! Local, read-only BM25; keep snippets small enough for a worker brief.
use super::{error::*, store::HubStore};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    env, fs,
    path::{Path, PathBuf},
};

fn terms(query: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for word in query.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()) {
        out.insert(word.to_owned());
        if !word.is_ascii() {
            let chars = word.chars().collect::<Vec<_>>();
            for size in [2, 3] {
                for w in chars.windows(size) {
                    out.insert(w.iter().collect());
                }
            }
        }
    }
    out
}

fn collect(conn: &Connection, sql: &str, docs: &mut Vec<(String, String)>) -> HubResult<()> {
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        docs.push((r.get(0)?, r.get(1)?))
    }
    Ok(())
}

fn memory(root: &Path) -> Option<PathBuf> {
    let home = env::var_os("DOTSKILLS_HOME")
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|p| p.join(".dotskills")))?;
    let root = if root.file_name().is_some() {
        root.to_owned()
    } else {
        root.canonicalize().ok()?
    };
    let project = root.file_name()?.to_str()?;
    Some(home.join("decision-memory").join(format!("{project}.db")))
}

pub(super) fn search(store: &HubStore, root: &Path, query: &str, top: usize) -> HubResult<Vec<Value>> {
    search_with_memory(store, root, query, top, memory(root))
}

pub(super) fn search_with_memory(
    store: &HubStore,
    root: &Path,
    query: &str,
    top: usize,
    memory: Option<PathBuf>,
) -> HubResult<Vec<Value>> {
    let mut docs = Vec::new();
    collect(&store.conn,"SELECT 'hub:'||kind,title||' '||body FROM nodes WHERE superseded=0 AND kind IN ('Invariant','Constraint','Decision') ORDER BY rowid",&mut docs)?;
    collect(&store.conn,"SELECT 'hub:'||kind,summary FROM events WHERE kind IN ('stamp.recorded','constraint.added','spec.updated') ORDER BY seq DESC LIMIT 400",&mut docs)?;
    if let Some(path) = memory.filter(|p| p.is_file()) {
        let dm = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        for (source, table) in [("dm:decision", "decisions"), ("dm:correction", "corrections")] {
            // A database written by an older version has no status column: every row is active.
            let sql = format!("SELECT EXISTS(SELECT 1 FROM pragma_table_info('{table}') WHERE name='status')");
            let active = if dm.query_row(&sql, [], |r| r.get(0))? { " WHERE status='active'" } else { "" };
            collect(&dm, &format!("SELECT '{source}',text FROM {table}{active}"), &mut docs)?;
        }
        collect(&dm, "SELECT 'dm:failure',text FROM failures", &mut docs)?;
    }
    let journal = root.join("JOURNAL.md");
    if journal.is_file() {
        for part in fs::read_to_string(journal)?.split("\n## ") {
            docs.push(("journal".into(), part.trim().into()));
        }
    }
    Ok(rank(&docs, query, top))
}

pub(super) fn rank(docs: &[(String, String)], query: &str, top: usize) -> Vec<Value> {
    let terms = terms(&query.to_lowercase());
    let n = docs.len() as f64;
    if terms.is_empty() || docs.is_empty() {
        return vec![];
    }
    let mut df = vec![0.; terms.len()];
    let mut total = 0;
    let mut matches = Vec::new();
    for (source, text) in docs {
        let text_lower = text.to_lowercase();
        let len = text_lower.split_whitespace().count().max(1);
        total += len;
        let mut counts = Vec::new();
        for (i, term) in terms.iter().enumerate() {
            let tf = text_lower.matches(term).count();
            if tf > 0 {
                df[i] += 1.;
                counts.push((i, tf as f64));
            }
        }
        if !counts.is_empty() {
            matches.push((source, text, len, counts))
        }
    }
    let avg = total as f64 / n;
    let mut scored = Vec::new();
    for (source, text, len, counts) in matches {
        let k = 1.2 * (0.25 + 0.75 * len as f64 / avg);
        let boost = if matches!(source.as_str(), "dm:failure" | "dm:correction" | "hub:Constraint") {
            1.35
        } else {
            1.
        };
        let score = boost
            * counts
                .into_iter()
                .map(|(i, tf)| ((n + 1.) / (df[i] + 0.5)).ln() * tf * 2.2 / (tf + k))
                .sum::<f64>();
        scored.push((score, source, text));
    }
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    scored
        .into_iter()
        .take(top.min(3))
        .map(|(_, source, text)| {
            let mut snippet = text.chars().take(110).collect::<String>();
            while snippet.len() > 220 || serde_json::to_string(&snippet).unwrap().len() > 250 {
                snippet.pop();
            }
            json!({"source":source,"text":snippet})
        })
        .collect()
}
