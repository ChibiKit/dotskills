//! Local-only review gate. Verification commands run with the caller's privileges.
use super::{error::*, types::*};
use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, process::Command, sync::LazyLock};

pub(super) fn valid_head(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn git(root: &Path, args: &[&str]) -> HubResult<String> {
    let out = Command::new("git")
        .current_dir(root)
        .arg("--no-optional-locks")
        .args(args)
        .output()?;
    if !out.status.success() {
        return Err(HubError::invalid("PREGATE_GIT_FAILED"));
    }
    String::from_utf8(out.stdout).map_err(|_| HubError::invalid("PREGATE_UNREADABLE_DIFF"))
}

// Conflict detection is deliberately conservative. Authorization needs an exact match.
fn covers(pattern: &str, file: &str) -> bool {
    let mut re = String::from("^");
    let mut chars = pattern.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' if chars.next_if_eq(&'*').is_some() => {
                if chars.next_if_eq(&'/').is_some() {
                    re.push_str("(?:.*/)?")
                } else {
                    re.push_str(".*")
                }
            }
            '*' => re.push_str("[^/]*"),
            '?' => re.push_str("[^/]"),
            c => re.push_str(&regex::escape(&c.to_string())),
        }
    }
    re.push('$');
    Regex::new(&re).is_ok_and(|r| r.is_match(file))
}

static LEAK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:api[_-]?key|token|password|secret)\s*[:=]\s*['"]?[a-z0-9_./+~-]{8,}|(?:gh[pousr]_|github_pat_|sk-)[a-z0-9_-]{12,}|AKIA[A-Z0-9]{16}|[a-z]:[\\/]+users[\\/]|/(?:home|users)/[^/\s]+/|(?:^|\s)(?:printenv|Get-ChildItem\s+env:)(?:\s|$)"#).unwrap()
});

pub(super) fn check(issue: &Issue, file: &str, added: &str) -> HubResult<()> {
    if !issue.owns.iter().any(|p| covers(p.as_str(), file)) {
        return Err(HubError::invalid("PREGATE_OWNS_VIOLATION"));
    }
    if LEAK.is_match(added) {
        return Err(HubError::invalid("PREGATE_SECRET_LEAK"));
    }
    Ok(())
}

fn verify(root: &Path, issue: &Issue, files: &[&str]) -> HubResult<String> {
    if !issue.verify_cmd.trim().is_empty() {
        return Ok(issue.verify_cmd.clone());
    }
    let raw =
        fs::read(root.join(".dotskills/hub.config.json")).map_err(|_| HubError::invalid("PREGATE_VERIFY_MISSING"))?;
    let config: Value = serde_json::from_slice(&raw).map_err(|_| HubError::invalid("PREGATE_CONFIG_INVALID"))?;
    let cmd = &config["verifyCmd"];
    let value = cmd.as_str().or_else(|| {
        cmd.as_object()?
            .iter()
            .find(|(p, _)| files.iter().all(|f| covers(p, f)))?
            .1
            .as_str()
    });
    value
        .filter(|v| !v.trim().is_empty())
        .map(String::from)
        .ok_or_else(|| HubError::invalid("PREGATE_VERIFY_MISSING"))
}

pub(super) fn run(root: &Path, issue: &Issue, base: Option<&str>) -> HubResult<Value> {
    let status = git(
        root,
        &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"],
    )?;
    let mut rows = status.split('\0');
    let head = rows
        .next()
        .and_then(|s| s.strip_prefix("# branch.oid "))
        .filter(|s| valid_head(s))
        .ok_or_else(|| HubError::invalid("PREGATE_HEAD_INVALID"))?;
    if rows.any(|r| !r.is_empty() && !r.starts_with("# ")) {
        return Err(HubError::invalid("PREGATE_DIRTY"));
    }
    if base.is_some_and(|v| !valid_head(v)) {
        return Err(HubError::invalid("PREGATE_BASE_INVALID"));
    }
    let parent = format!("{head}^");
    let diff = git(
        root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-color",
            "--raw",
            "-z",
            "--patch",
            "-U0",
            base.unwrap_or(&parent),
            head,
            "--",
        ],
    )?;
    let (raw, patch) = diff
        .split_once("\0\0")
        .ok_or_else(|| HubError::invalid("PREGATE_EMPTY_DIFF"))?;
    let files = raw.split('\0').skip(1).step_by(2).collect::<Vec<_>>();
    if files.is_empty() {
        return Err(HubError::invalid("PREGATE_EMPTY_DIFF"));
    }
    for file in &files {
        check(issue, file, "")?;
    }
    if patch
        .lines()
        .any(|l| l.starts_with("Binary files ") || l.strip_prefix('+').is_some_and(|v| LEAK.is_match(v)))
    {
        return Err(HubError::invalid("PREGATE_SECRET_LEAK"));
    }
    let cmd = verify(root, issue, &files)?;
    #[cfg(windows)]
    let mut shell = {
        let mut c = Command::new("cmd");
        c.args(["/D", "/C"]);
        c
    };
    #[cfg(not(windows))]
    let mut shell = {
        let mut c = Command::new("sh");
        c.arg("-c");
        c
    };
    let out = shell.arg(cmd).current_dir(root).output()?;
    if !out.status.success() {
        return Err(HubError::invalid("PREGATE_VERIFY_FAILED"));
    }
    let digest = Sha256::new()
        .chain_update(out.stdout)
        .chain_update(out.stderr)
        .finalize();
    Ok(json!({"head":head,"LEAK_COUNT":0,"artifact_sha256":format!("{digest:x}"),"files":files.len()}))
}
