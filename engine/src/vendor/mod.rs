mod check;
mod git;
mod guard;
mod source;
mod update;

use std::path::PathBuf;

pub fn run(args: &[String]) -> i32 {
    let Some(command) = args.first().map(String::as_str) else { return 2 };
    if command != "check" && command != "update" { return 2; }
    let mut root = PathBuf::from(".");
    let mut names = Vec::new();
    let mut json = false;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--root" if i + 1 < args.len() && !args[i + 1].starts_with('-') => { i += 1; root = PathBuf::from(&args[i]); }
            "--json" if command == "check" && !json => json = true,
            s if !s.starts_with('-') => names.push(s.to_string()),
            _ => return 2,
        }
        i += 1;
    }
    if command == "update" && names.len() != 1 { return 2; }
    if !root.join(".claude-plugin/marketplace.json").is_file() { error("root-invalid", &root.display().to_string()); return 1; }
    let root = if root.is_absolute() { root } else { match std::env::current_dir() { Ok(cwd) => cwd.join(root), Err(_) => { error("root-invalid", "root"); return 1; } } };
    let mut found = Vec::new();
    for base in ["skills", "plugins"] {
        if let Ok(entries) = std::fs::read_dir(root.join(base)) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() && (p.join("SOURCE.md").is_file() || p.join("SOURCE.json").is_file()) {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    found.push((name, p));
                }
            }
        }
    }
    found.sort_by(|a,b| a.0.cmp(&b.0));
    let named = !names.is_empty();
    for name in &names {
        if !found.iter().any(|v| &v.0 == name) { error("skill-not-found", name); return 1; }
    }
    if named { found.retain(|v| names.contains(&v.0)); }
    if command == "check" { check::run(&found, named, json) } else { update::run(&root, &found[0].0, &found[0].1) }
}

fn error(code: &str, message: &str) { eprintln!("error[{code}]: {message}"); }
