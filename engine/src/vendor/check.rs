use super::{error, git::Repo, source};
use serde_json::{json, Value};
use std::path::PathBuf;

pub fn run(skills: &[(String, PathBuf)], named: bool, json_output: bool) -> i32 {
    let mut rows: Vec<Value> = Vec::new();
    let mut counts = [0; 4];
    let mut code = 0;
    for (name, dir) in skills {
        if !dir.join("SOURCE.json").is_file() && !named {
            counts[3] += 1;
            rows.push(json!({"skill": name, "status":"unmanaged", "commit":null, "head":null, "commits":null, "files":[], "reason":null}));
            continue;
        }
        let s = match source::load(name, dir) { Ok(s) => s, Err(e) => { error(e, name); code = 1; continue; } };
        let repo = match Repo::open(&s) {
            Ok(r) => r,
            Err(reason) => {
                counts[2] += 1;
                if code != 1 { code = 4; }
                rows.push(json!({"skill":name,"status":"unknown","commit":s.commit,"head":null,"commits":null,"files":[],"reason":reason}));
                continue;
            }
        };
        let same = repo.same(&s);
        let mut files = Vec::new();
        let mut commits = None;
        if !same {
            let range = format!("{}..{}", s.commit, repo.head);
            commits = repo.text(&["rev-list", "--count", &range, "--", &s.path]).and_then(|n| n.parse::<usize>().ok());
            if let Some(diff) = repo.text(&["diff", "--name-status", "--no-renames", &s.commit, &repo.head, "--", &s.path]) {
                let prefix = format!("{}/", s.path);
                for line in diff.lines() {
                    if let Some((status, path)) = line.split_once('\t') { files.push(json!({"status":status,"path":path.strip_prefix(&prefix).unwrap_or(path)})); }
                }
            }
        }
        if same { counts[0] += 1; } else { counts[1] += 1; if code == 0 { code = 3; } }
        rows.push(json!({"skill":name,"status":if same {"up-to-date"} else {"outdated"},"commit":s.commit,"head":repo.head,"commits":commits,"files":files,"reason":null}));
    }
    if json_output { println!("{}", serde_json::to_string(&rows).unwrap()); }
    else {
        for row in &rows {
            let name = row["skill"].as_str().unwrap();
            let status = row["status"].as_str().unwrap();
            match status {
                "unmanaged" => println!("{name}\tunmanaged"),
                "unknown" => println!("{name}\tunknown\t{}", row["reason"].as_str().unwrap()),
                "up-to-date" => println!("{name}\tup-to-date\t{}", row["head"].as_str().unwrap()),
                _ => {
                    let files = row["files"].as_array().unwrap();
                    println!("{name}\toutdated\t{}\t커밋 {}\t파일 {}", row["head"].as_str().unwrap(), row["commits"], files.len());
                    for file in files { println!("  {}\t{}", file["status"].as_str().unwrap(), file["path"].as_str().unwrap()); }
                }
            }
        }
        println!("요약\tup-to-date {}\toutdated {}\tunknown {}\tunmanaged {}", counts[0], counts[1], counts[2], counts[3]);
    }
    code
}
