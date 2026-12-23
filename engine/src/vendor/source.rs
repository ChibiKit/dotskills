use serde::Deserialize;
use std::path::{Component, Path};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub schema: u32,
    pub repo: String,
    pub path: String,
    pub branch: Option<String>,
    pub commit: String,
    pub remove: Vec<String>,
    pub patches: Vec<String>,
    pub keep: Vec<String>,
}

fn relative(s: &str) -> bool {
    !s.is_empty() && !s.contains('\\') && Path::new(s).components().all(|c| matches!(c, Component::Normal(_))) && !s.contains(':')
}

pub fn load(name: &str, dir: &Path) -> Result<Source, &'static str> {
    let text = std::fs::read_to_string(dir.join("SOURCE.json")).map_err(|_| "source-json-missing")?;
    let s: Source = serde_json::from_str(&text).map_err(|_| "source-json-invalid")?;
    let prefix = format!("vendor-patches/{name}/");
    let valid = s.schema == 1 && !s.repo.trim().is_empty() && relative(&s.path)
        && s.commit.len() == 40 && s.commit.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && s.branch.as_ref().is_none_or(|b| !b.is_empty() && !b.starts_with('-'))
        && s.remove.iter().chain(&s.keep).all(|p| relative(p))
        && s.patches.iter().all(|p| {
            if !relative(p) || !p.starts_with(&prefix) || !p.ends_with(".patch") { return false; }
            let file = &p[prefix.len()..];
            let bytes = file.as_bytes();
            bytes.len() > 9 && bytes[0].is_ascii_digit() && bytes[1].is_ascii_digit() && bytes[2] == b'-' && !file.contains('/')
        });
    if !valid { return Err("source-json-invalid"); }
    let md = std::fs::read_to_string(dir.join("SOURCE.md")).map_err(|_| "source-md-missing")?;
    let re = regex::Regex::new(r"(?i)[0-9a-f]{40}").unwrap();
    if !re.find_iter(&md).any(|m| m.as_str() == s.commit) { return Err("source-md-mismatch"); }
    Ok(s)
}
