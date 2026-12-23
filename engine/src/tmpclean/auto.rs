//! `tmp-clean --auto` 를 지금 돌릴지 정한다. 평소에는 쿨다운(4시간)마다, 정리 루트가 있는 드라이브가
//! 기준(80%)보다 차면 쿨다운을 기다리지 않고 돈다. 드라이브가 계속 차 있어도 최소 간격(30분)은 지킨다.
use chrono::{DateTime, TimeDelta, Utc};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const COOLDOWN_HOURS: (&str, u32) = ("DOTSKILLS_TMP_CLEAN_COOLDOWN_HOURS", 4);
const DISK_PERCENT: (&str, u32) = ("DOTSKILLS_TMP_CLEAN_DISK_PERCENT", 80);
const PRESSURE_MINUTES: (&str, u32) = ("DOTSKILLS_TMP_CLEAN_PRESSURE_MINUTES", 30);

pub(super) struct Policy {
    cooldown: TimeDelta,
    disk_percent: u32,
    pressure_interval: TimeDelta,
}

impl Policy {
    /// 값이 없거나 0 이상의 정수가 아니면 기본값을 쓴다.
    pub(super) fn new(env: impl Fn(&str) -> Option<String>) -> Self {
        let read = |(name, default): (&str, u32)| {
            env(name)
                .and_then(|value| value.trim().parse().ok())
                .unwrap_or(default)
        };
        Self {
            cooldown: TimeDelta::hours(read(COOLDOWN_HOURS).into()),
            disk_percent: read(DISK_PERCENT),
            pressure_interval: TimeDelta::minutes(read(PRESSURE_MINUTES).into()),
        }
    }

    pub(super) fn schedule(&self, last: Option<DateTime<Utc>>, now: DateTime<Utc>) -> Schedule {
        // 기록이 없거나 미래 시각(시계 오류)이면 돈다.
        let Some(elapsed) = last
            .map(|last| now.signed_duration_since(last))
            .filter(|elapsed| *elapsed >= TimeDelta::zero())
        else {
            return Schedule::Run;
        };
        if elapsed >= self.cooldown {
            Schedule::Run
        } else if elapsed >= self.pressure_interval {
            Schedule::IfDiskFull
        } else {
            Schedule::Wait
        }
    }

    /// 한 드라이브라도 기준을 넘었는가. 사용률을 읽지 못한 드라이브는 넘지 않은 것으로 본다.
    pub(super) fn disk_full<'a>(
        &self,
        roots: impl IntoIterator<Item = &'a Path>,
        usage: impl Fn(&Path) -> io::Result<Usage>,
    ) -> bool {
        roots
            .into_iter()
            .any(|root| usage(root).is_ok_and(|usage| usage.exceeds(self.disk_percent)))
    }
}

#[derive(Debug, PartialEq)]
pub(super) enum Schedule {
    Run,
    IfDiskFull,
    Wait,
}

pub(super) struct Usage {
    total: u64,
    free: u64,
}

impl Usage {
    fn exceeds(&self, percent: u32) -> bool {
        let used = self.total.saturating_sub(self.free);
        u128::from(used) * 100 > u128::from(self.total) * u128::from(percent)
    }
}

#[cfg(windows)]
pub(super) fn disk_usage(path: &Path) -> io::Result<Usage> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let (mut total, mut free) = (0, 0);
    // SAFETY: `wide` ends with NUL and both output pointers outlive the call; the caller quota is not requested.
    let ok =
        unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), std::ptr::null_mut(), &mut total, &mut free) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(Usage { total, free })
}

#[cfg(unix)]
pub(super) fn disk_usage(path: &Path) -> io::Result<Usage> {
    let stat = rustix::fs::statvfs(path)?;
    Ok(Usage {
        total: stat.f_blocks.saturating_mul(stat.f_frsize),
        free: stat.f_bfree.saturating_mul(stat.f_frsize),
    })
}

pub(super) fn last_run(path: &Path) -> Option<DateTime<Utc>> {
    let value: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    let last = DateTime::parse_from_rfc3339(value.get("lastRun")?.as_str()?).ok()?;
    Some(last.with_timezone(&Utc))
}

/// 자동 실행을 한 번에 하나로 묶는다. 다른 실행이 잡고 있으면 `None`.
/// 운영체제 잠금이라 프로세스가 죽으면 저절로 풀린다(파일은 남겨 둔다).
pub(super) fn lock(path: &Path) -> io::Result<Option<File>> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => Err(e),
    }
}

pub(super) fn record(
    path: &Path,
    now: &str,
    removed: usize,
    skipped: usize,
    errors: usize,
) -> io::Result<()> {
    let dir = path.parent().expect("state directory");
    fs::create_dir_all(dir)?;
    let value = json!({ "lastRun": now, "removed": removed, "skipped": skipped, "errors": errors });
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temp = dir.join(format!(".tmp-clean-{}-{stamp}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temp)?;
    let written = file.write_all(value.to_string().as_bytes());
    drop(file);
    let result = written.and_then(|()| fs::rename(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(hours: i64, minutes: i64) -> (Option<DateTime<Utc>>, DateTime<Utc>) {
        let now = DateTime::from_timestamp(1_795_262_400, 0).unwrap();
        let elapsed = TimeDelta::hours(hours) + TimeDelta::minutes(minutes);
        (Some(now - elapsed), now)
    }

    fn policy(vars: &[(&str, &str)]) -> Policy {
        Policy::new(|name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
    }

    /// `schedule` 과 `disk_full` 을 `mod.rs` 와 같은 순서로 합친 결과.
    fn runs(
        policy: &Policy,
        (last, now): (Option<DateTime<Utc>>, DateTime<Utc>),
        used: u64,
    ) -> bool {
        match policy.schedule(last, now) {
            Schedule::Run => true,
            Schedule::Wait => false,
            Schedule::IfDiskFull => policy.disk_full([Path::new("root")], |_| {
                Ok(Usage {
                    total: 100,
                    free: 100 - used,
                })
            }),
        }
    }

    #[test]
    fn default_cooldown_is_four_hours() {
        let policy = policy(&[]);
        assert!(!runs(&policy, at(3, 59), 10));
        assert!(runs(&policy, at(4, 0), 10));
        assert_eq!(policy.schedule(None, at(0, 0).1), Schedule::Run);
        assert_eq!(
            policy.schedule(at(-1, 0).0, at(0, 0).1),
            Schedule::Run,
            "미래 기록은 믿지 않는다"
        );
    }

    #[test]
    fn disk_above_eighty_percent_skips_the_cooldown() {
        let policy = policy(&[]);
        assert!(!runs(&policy, at(1, 0), 79));
        assert!(!runs(&policy, at(1, 0), 80), "80% 를 넘어야 한다");
        assert!(runs(&policy, at(1, 0), 81));
    }

    #[test]
    fn a_disk_that_stays_full_does_not_rerun_on_every_hook() {
        let policy = policy(&[]);
        assert!(!runs(&policy, at(0, 0), 99));
        assert!(!runs(&policy, at(0, 29), 99));
        assert!(runs(&policy, at(0, 30), 99));
    }

    #[test]
    fn environment_overrides_every_threshold() {
        let policy = policy(&[
            (COOLDOWN_HOURS.0, "10"),
            (DISK_PERCENT.0, " 50 "),
            (PRESSURE_MINUTES.0, "5"),
        ]);
        assert!(!runs(&policy, at(9, 59), 50));
        assert!(runs(&policy, at(10, 0), 0));
        assert!(runs(&policy, at(0, 5), 51));
        assert!(!runs(&policy, at(0, 4), 51));
    }

    #[test]
    fn invalid_environment_values_fall_back_to_defaults() {
        let policy = policy(&[
            (COOLDOWN_HOURS.0, "-1"),
            (DISK_PERCENT.0, "many"),
            (PRESSURE_MINUTES.0, ""),
        ]);
        assert!(!runs(&policy, at(3, 59), 80));
        assert!(runs(&policy, at(1, 0), 81));
        assert!(!runs(&policy, at(0, 29), 81));
    }

    #[test]
    fn any_full_drive_counts_and_unreadable_drives_do_not() {
        let policy = policy(&[]);
        let usage = |root: &Path| match root.to_str() {
            Some("full") => Ok(Usage {
                total: 1000,
                free: 1,
            }),
            Some("gone") => Err(io::Error::other("없는 드라이브")),
            _ => Ok(Usage {
                total: 1000,
                free: 900,
            }),
        };
        assert!(policy.disk_full(["ok", "gone", "full"].map(Path::new), usage));
        assert!(!policy.disk_full(["ok", "gone"].map(Path::new), usage));
        assert!(!Usage { total: 0, free: 0 }.exceeds(80));
        assert!(Usage {
            total: u64::MAX,
            free: 0
        }
        .exceeds(99));
    }

    #[test]
    fn reads_the_real_drive() {
        let usage = disk_usage(&std::env::temp_dir()).unwrap();
        assert!(usage.total > 0 && usage.free <= usage.total);
        assert!(!usage.exceeds(100));
        assert!(disk_usage(Path::new("no-such-dir/none")).is_err());
    }

    #[test]
    fn only_one_automatic_run_holds_the_lock() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("home").join("tmp-clean.lock");
        let held = lock(&path).unwrap();
        assert!(held.is_some());
        assert!(lock(&path).unwrap().is_none());
        drop(held);
        assert!(lock(&path).unwrap().is_some(), "끝나면 다음 실행이 잡는다");
    }
}
