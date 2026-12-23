use crate::check::{Drift, Report};
use crate::inject::{render_alert, Host};
use chrono::{DateTime, SecondsFormat, Utc};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
pub const STATE_VERSION: u32 = 1;
pub const STALE_SECS: i64 = 86_400;
pub const MAX_DRIFTS: usize = 200;
pub fn state_path(home: &Path) -> PathBuf {
    home.join("state").join("drift.json")
}
pub fn to_state_json(report: &Report, now: DateTime<Utc>) -> serde_json::Value {
    let drifts: Vec<_> = report
        .drifts
        .iter()
        .take(MAX_DRIFTS)
        .map(|d| {
            let (kind, label, versions) = match d {
                Drift::Extra(n) => ("extra", n, None),
                Drift::Missing(n) => ("missing", n, None),
                Drift::Disabled(n) => ("disabled", n, None),
                Drift::VersionMismatch { name, want, have } => {
                    ("version_mismatch", name, Some((want, have)))
                }
            };
            let (host, name) = label.split_once(':').unwrap_or(("", label));
            let mut item = serde_json::json!({"host":host,"kind":kind,"name":name});
            if let Some((want, have)) = versions {
                item["want"] = want.as_str().into();
                item["have"] = have.as_str().into();
            }
            item
        })
        .collect();
    let warnings: Vec<_> = report
        .warnings
        .iter()
        .map(|w| serde_json::json!({"code":w.code,"name":w.name}))
        .collect();
    serde_json::json!({"version":STATE_VERSION,"checked_at":now.to_rfc3339_opts(SecondsFormat::Secs, true),"ok":report.drifts.is_empty(),"drift_count":report.drifts.len(),"drifts":drifts,"warnings":warnings,"blocks":{"claude":render_alert(report,Host::Claude),"codex":render_alert(report,Host::Codex)}})
}
pub fn write_state(path: &Path, report: &Report, now: DateTime<Utc>) -> std::io::Result<()> {
    use std::io::Write;
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let parent = path
        .parent()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "missing parent"))?;
    std::fs::create_dir_all(parent)?;
    let temp = parent.join(format!(
        ".drift-{}-{}.tmp",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        file.write_all(to_state_json(report, now).to_string().as_bytes())?;
        drop(file);
        std::fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}
