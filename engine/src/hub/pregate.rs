//! Local-only review gate. Verification commands run with the caller's privileges.
use super::{error::*, glob::covers, types::*};
use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, fs, path::Path, process::Command, sync::LazyLock};

pub(super) fn valid_head(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn git(root: &Path, args: &[&str]) -> HubResult<String> {
    let out = Command::new("git")
        .current_dir(root)
        .env("LC_ALL", "C")
        .args([
            "--no-optional-locks",
            "--no-replace-objects",
            "-c",
            "log.showSignature=false",
        ])
        .args(args)
        .output()?;
    if !out.status.success() {
        return Err(HubError::invalid("PREGATE_GIT_FAILED"));
    }
    String::from_utf8(out.stdout).map_err(|_| HubError::invalid("PREGATE_UNREADABLE_DIFF"))
}

fn clean_head(root: &Path) -> HubResult<String> {
    let status = git(
        root,
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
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
    Ok(head.to_owned())
}

enum Base {
    Ancestor(String),
    EntireHistory(String),
}

fn resolve(root: &Path, head: &str, requested: Option<&str>) -> HubResult<Base> {
    let invalid = || HubError::invalid("PREGATE_BASE_INVALID");
    if let Some(base) = requested {
        if !valid_head(base) || git(root, &["merge-base", base, head]).map_err(|_| invalid())?.trim() != base {
            return Err(invalid());
        }
        return Ok(Base::Ancestor(base.to_owned()));
    }
    let refs = git(
        root,
        &[
            "for-each-ref",
            "--format=%(refname)",
            "refs/heads/main",
            "refs/heads/master",
            "refs/remotes/origin/main",
            "refs/remotes/origin/master",
        ],
    )?;
    for name in [
        "refs/heads/main",
        "refs/heads/master",
        "refs/remotes/origin/main",
        "refs/remotes/origin/master",
    ] {
        if !refs.lines().any(|r| r == name) {
            continue;
        }
        let base = git(root, &["merge-base", name, head]).map_err(|_| invalid())?;
        if !valid_head(base.trim()) {
            return Err(invalid());
        }
        if base.trim() != head {
            return Ok(Base::Ancestor(base.trim().into()));
        }
        break;
    }
    // No distinct branch point. A last-commit fallback would silently omit earlier changes.
    if git(root, &["rev-parse", "--is-shallow-repository"])?.trim() == "true" {
        return Err(invalid());
    }
    let tree = git(root, &["hash-object", "-t", "tree", "--stdin"])?;
    if !valid_head(tree.trim()) {
        return Err(invalid());
    }
    Ok(Base::EntireHistory(tree.trim().into()))
}

struct Privacy {
    secret: Regex,
    credential: Regex,
    drive: Regex,
    windows_home: Regex,
    unix_home: Regex,
    bare_credential: Regex,
    env_reference: Regex,
    code_expression: Regex,
    email: Regex,
    safe_email: Regex,
    contact: String,
}
static PRIVACY: LazyLock<Privacy> = LazyLock::new(|| {
    let patterns: Value =
        serde_json::from_str(include_str!("../../../scripts/lib/privacy-patterns.json")).expect("privacy patterns");
    let re = |name: &str, flags: &str| {
        Regex::new(&format!("{flags}{}", patterns[name].as_str().unwrap())).expect("shared privacy regex")
    };
    Privacy {
        secret: Regex::new(&format!(
            "{}|{}",
            patterns["tokenPattern"].as_str().unwrap(),
            patterns["keyHeader"].as_str().unwrap()
        ))
        .unwrap(),
        credential: re("credential", "(?i)"),
        drive: re("drive", "(?i)"),
        windows_home: re("windowsHome", "(?i)"),
        unix_home: re("unixHome", "(?i)"),
        bare_credential: re("bareCredential", "(?i)"),
        env_reference: re("envReference", ""),
        code_expression: re("codeExpression", ""),
        email: re("email", ""),
        safe_email: re("safeEmail", "(?i)"),
        contact: patterns["contact"].as_str().unwrap().into(),
    }
});
static ENV_DUMP: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:^|\s)(?:printenv|Get-ChildItem\s+env:)(?:\s|$)").unwrap());

fn leaks(line: &str) -> bool {
    let p = &*PRIVACY;
    let has_user = |m: regex::Match<'_>| line[m.end()..].starts_with(|c: char| c.is_alphanumeric() || c == '_');
    p.secret.is_match(line)
        || p.credential.find_iter(line).any(|m| !p.env_reference.is_match(m.as_str()))
        || ENV_DUMP.is_match(line)
        || p.bare_credential
            .find_iter(line)
            .any(|m| m.as_str().bytes().any(|c| c.is_ascii_digit()) && !p.code_expression.is_match(m.as_str()))
        || p.windows_home.find_iter(line).any(has_user)
        || p.unix_home.find_iter(line).any(|m| {
            !line[..m.start()].ends_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.')) && has_user(m)
        })
        || p.drive.find_iter(line).any(|m| {
            !line[..m.start()].ends_with(|c: char| c.is_ascii_alphanumeric())
                && !m.as_str().replace('\\', "/").to_lowercase().starts_with("c:/windows")
        })
        || p.email
            .find_iter(line)
            .any(|m| m.as_str() != p.contact && !p.safe_email.is_match(m.as_str()))
}

pub(super) fn check(issue: &Issue, file: &str, added: &str) -> HubResult<()> {
    if !issue.owns.iter().any(|p| covers(p.as_str(), file)) {
        return Err(HubError::invalid("PREGATE_OWNS_VIOLATION"));
    }
    if leaks(added) {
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

pub(super) fn run(root: &Path, issue: &Issue, requested: Option<&str>) -> HubResult<Value> {
    let head = clean_head(root)?;
    let (base, range, warning) = match resolve(root, &head, requested)? {
        Base::Ancestor(base) => {
            let range = format!("{base}..{head}");
            (base, range, None)
        }
        Base::EntireHistory(tree) => (
            tree,
            head.clone(),
            Some("No distinct main/master merge base; scanning all commits from the empty tree."),
        ),
    };
    // Inspect each commit, including changes reverted before HEAD. Only the first-parent
    // merge diff is needed because commits on merged branches are also enumerated.
    let log = |format: &str, mode: &str, option: &str| {
        git(
            root,
            &[
                "log",
                "--root",
                "--diff-merges=first-parent",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--no-notes",
                format,
                mode,
                option,
                &range,
                "--",
            ],
        )
    };
    let names = log("--format=", "--name-only", "-z")?;
    let files = names
        .split('\0')
        .filter(|s| !s.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    if files.is_empty() {
        return Err(HubError::invalid("PREGATE_EMPTY_DIFF"));
    }
    for file in &files {
        check(issue, file, "")?;
    }
    let patch = log("--format=%H", "--patch", "-U0")?;
    let mut count = 0;
    for line in patch.lines() {
        if valid_head(line) {
            count += 1;
        }
        if line.starts_with("Binary files ") {
            return Err(HubError::invalid("PREGATE_BINARY_FILE"));
        }
        if line.strip_prefix('+').is_some_and(leaks) {
            return Err(HubError::invalid("PREGATE_SECRET_LEAK"));
        }
    }
    if count == 0 {
        return Err(HubError::invalid("PREGATE_EMPTY_DIFF"));
    }
    let cmd = verify(root, issue, &files)?;
    #[cfg(windows)]
    let mut shell = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("cmd");
        c.args(["/D", "/S", "/C"]).raw_arg(format!("\"{cmd}\""));
        c
    };
    #[cfg(not(windows))]
    let mut shell = {
        let mut c = Command::new("sh");
        c.arg("-c").arg(cmd);
        c
    };
    let out = shell.current_dir(root).output()?;
    if !out.status.success() {
        return Err(HubError::invalid("PREGATE_VERIFY_FAILED"));
    }
    if clean_head(root)? != head {
        return Err(HubError::invalid("PREGATE_HEAD_CHANGED"));
    }
    let digest = Sha256::new()
        .chain_update(out.stdout)
        .chain_update(out.stderr)
        .finalize();
    let mut result = json!({"head":head,"base":base,"commitCount":count,"LEAK_COUNT":0,"artifact_sha256":format!("{digest:x}"),"files":files.len()});
    if let Some(warning) = warning {
        result["warning"] = json!(warning);
    }
    Ok(result)
}
