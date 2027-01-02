mod auto;
mod config;
mod marker;
mod remove;
mod scan;
mod schema;
mod session_state;
mod settings;

use chrono::{DateTime, SecondsFormat, Utc};
use auto::Schedule;
use config::{Root, OWNED_PREFIXES, PREFIXES, PROTECTED_EVIDENCE};
use scan::{Event, ScanRoot};
use serde_json::{json, Value};
use std::env;
use std::path::{Path, PathBuf};

const DEFAULT_DAYS: u64 = 3;
const USAGE: &str = "사용법: dotskills tmp-clean [--root DIR]... [--prefix NAME]... [--protect NAME]... [--config FILE] [--days N] [--now RFC3339] [--dry-run] [--json] [--auto]
       dotskills tmp-clean --list-prefixes | --list-protected | --check-protect DIR";

#[derive(Default)]
struct Options {
    roots: Vec<Root>,
    prefixes: Vec<String>,
    protect: Vec<String>,
    config: Option<PathBuf>,
    days: Option<u64>,
    now: Option<(DateTime<Utc>, String)>,
    dry_run: bool,
    json: bool,
    auto: bool,
}

impl Options {
    fn parse(argv: &[String]) -> Result<Self, String> {
        let mut options = Self::default();
        let mut args = argv.iter().map(String::as_str);
        while let Some(arg) = args.next() {
            match arg {
                "--dry-run" => options.dry_run = true,
                "--json" => options.json = true,
                "--auto" => options.auto = true,
                "--root" | "--prefix" | "--protect" | "--config" | "--days" | "--now" => {
                    let value = args
                        .next()
                        .filter(|s| config::valid_text(s) && !s.starts_with("--"))
                        .ok_or_else(|| format!("{arg}에 값이 필요합니다"))?;
                    match arg {
                        "--root" => options.roots.push(Root::new(value.into())),
                        "--prefix" => options.prefixes.push(value.to_lowercase()),
                        "--protect" => options.protect.push(value.into()),
                        "--config" => options.config = Some(value.into()),
                        "--days" => {
                            options.days = Some(
                                value
                                    .parse::<u64>()
                                    .ok()
                                    .filter(|&n| n > 0)
                                    .ok_or("--days는 1 이상 정수여야 합니다")?,
                            );
                        }
                        "--now" => {
                            let now = DateTime::parse_from_rfc3339(value)
                                .map_err(|e| format!("--now에 RFC3339 시각이 필요합니다: {e}"))?;
                            options.now = Some((now.with_timezone(&Utc), value.into()));
                        }
                        _ => unreachable!(),
                    }
                }
                _ => return Err(format!("알 수 없는 옵션: {arg}")),
            }
        }
        Ok(options)
    }
}

#[derive(Default)]
struct Report {
    removed: Vec<String>,
    would_remove: Vec<String>,
    skipped: Vec<Value>,
    errors: Vec<Value>,
}

impl Report {
    fn event(&mut self, path: &Path, event: Event, options: &Options) {
        let path = path.to_string_lossy();
        let line = match event {
            Event::Removed => {
                self.removed.push(path.to_string());
                format!("remove {path}")
            }
            Event::WouldRemove => {
                self.would_remove.push(path.to_string());
                format!("would-remove {path}")
            }
            Event::Skip(reason) => {
                self.skipped.push(json!({ "path": path, "reason": reason }));
                format!("skip {reason} {path}")
            }
            Event::Error(error) => {
                let message = error.to_string();
                self.errors
                    .push(json!({ "path": path, "message": message }));
                let line = format!("error {path}: {message}");
                if options.auto {
                    eprintln!("{line}");
                }
                line
            }
        };
        if !options.auto && !options.json {
            println!("{line}");
        }
    }

    fn finish(self, options: &Options, days: u64) -> i32 {
        let code = i32::from(!self.errors.is_empty());
        if options.auto {
            return code;
        }
        if options.json {
            println!(
                "{}",
                json!({
                    "dryRun": options.dry_run, "days": days,
                    "removed": self.removed, "wouldRemove": self.would_remove,
                    "skipped": self.skipped, "errors": self.errors,
                })
            );
        } else {
            println!(
                "tmp-clean: removed={} skipped={} errors={} dry-run={}",
                self.removed.len(),
                self.skipped.len(),
                self.errors.len(),
                options.dry_run
            );
        }
        code
    }
}

fn fail(kind: &str, message: &str) -> i32 {
    eprintln!("error[{kind}]: {message}");
    2
}

pub fn run(argv: &[String]) -> i32 {
    if let [arg] = argv {
        match arg.as_str() {
            "--help" | "-h" | "help" => {
                println!("{USAGE}");
                return 0;
            }
            "--list-prefixes" => {
                for prefix in PREFIXES {
                    println!("{prefix}");
                }
                return 0;
            }
            "--list-protected" => {
                let mut configured = Vec::new();
                if let Some(home) = config::home() {
                    if let Ok(cfg) = config::load(&home.join("tmp-clean.json"), true) {
                        configured = cfg.protect;
                    }
                    if let Ok(layers) = settings::load(&home, env::current_dir().ok().as_deref()) {
                        configured.extend(layers.protect);
                        configured.extend(layers.local.tmpclean);
                        configured.extend(layers.local.both);
                    }
                }
                for entry in configured
                    .iter()
                    .map(String::as_str)
                    .chain(PROTECTED_EVIDENCE)
                    .chain(config::worktree_excludes().iter().map(String::as_str))
                {
                    println!("{entry}");
                }
                return 0;
            }
            _ => {}
        }
    }
    if let [flag, path] = argv {
        if flag == "--check-protect" {
            let path = PathBuf::from(path);
            if !path.is_dir() {
                return fail("usage", "--check-protect 에 있는 폴더가 필요합니다");
            }
            let path = std::path::absolute(&path).unwrap_or(path);
            let verdict = marker::verdict(&path);
            println!(
                "{}",
                json!({ "tmpclean": verdict.tmpclean, "worktreeCleanup": verdict.worktree_cleanup })
            );
            return 0;
        }
    }
    let mut options = match Options::parse(argv) {
        Ok(options) => options,
        Err(e) => return fail("usage", &e),
    };
    if options.auto && (crate::hook::skipped() || env::var_os("DOTSKILLS_TMP_CLEAN").is_some_and(|s| s == "0")) {
        return 0;
    }
    let (now, timestamp) = options.now.take().unwrap_or_else(|| {
        let now = Utc::now();
        (now, now.to_rfc3339_opts(SecondsFormat::AutoSi, true))
    });
    let Some(home) = config::home() else {
        return fail(
            "tmp-clean-config",
            "DOTSKILLS_HOME 또는 홈 폴더를 찾지 못했습니다",
        );
    };
    let current_dir = env::current_dir().ok();
    // 설정을 해석하지 못하면 무엇이 보호 대상인지 모르므로 아무것도 지우지 않는다.
    let layers = match settings::load(&home, current_dir.as_deref()) {
        Ok(layers) => layers,
        Err(e) => return fail("tmp-clean-config", &e),
    };
    if options.auto && !layers.enabled {
        return 0;
    }
    let state = home.join("state").join("tmp-clean.json");
    let policy = auto::Policy::new(|name| env::var(name).ok());
    let mut only_if_disk_full = false;
    let mut _lock = None;
    if options.auto {
        // 잠금을 잡은 뒤에 기록을 읽어야 동시에 시작한 훅들이 같은 기록을 보고 모두 도는 일이 없다.
        match auto::lock(&home.join("tmp-clean.lock")) {
            Ok(None) => return 0,
            Ok(held) => _lock = held,
            Err(e) => return fail("tmp-clean-lock", &e.to_string()),
        }
        match policy.schedule(auto::last_run(&state), now) {
            Schedule::Run if options.dry_run => {}
            Schedule::Run => {
                let ttl = session_state::ttl(|name| env::var(name).ok());
                session_state::clean(&home.join("state"), now.into(), ttl);
            }
            Schedule::IfDiskFull => only_if_disk_full = true,
            Schedule::Wait => return 0,
        }
    }
    let default_config = home.join("tmp-clean.json");
    let config_path = options.config.as_deref().unwrap_or(&default_config);
    let settings = match config::load(config_path, options.config.is_none()) {
        Ok(settings) => settings,
        Err(e) => {
            return fail(
                "tmp-clean-config",
                &format!("{}: {e}", config_path.display()),
            );
        }
    };
    // 보호 목록을 정하지 않은 PC 에서는 dotskills 가 직접 만드는 임시 폴더만 후보로 삼는다.
    let owned_only = settings.protect.is_empty() && options.protect.is_empty();
    let roots = if options.roots.is_empty() {
        // A configured rule takes precedence over an environment root for the same directory.
        settings
            .roots
            .into_iter()
            .map(|mut root| {
                root.all &= !owned_only || marker::declaration(&root.path).disposable;
                root
            })
            .chain(layers.roots)
            .chain(config::default_roots())
            .collect()
    } else {
        std::mem::take(&mut options.roots)
    };
    let roots = match scan::prepare(roots) {
        Ok(roots) => roots,
        Err(e) => return fail("tmp-clean-root", &e),
    };
    if only_if_disk_full
        && !policy.disk_full(roots.iter().filter_map(ScanRoot::path), auto::disk_usage)
    {
        return 0;
    }
    let protected = scan::Protection::new(
        settings
            .protect
            .into_iter()
            .chain(layers.protect)
            .chain(std::mem::take(&mut options.protect)),
    )
    .matching(layers.local.tmpclean, layers.signatures)
    .excluding(
        config::worktree_excludes()
            .into_iter()
            .chain(layers.local.both)
            .collect(),
        current_dir,
    );
    let configured_days = layers.user_days.or(settings.days).unwrap_or(DEFAULT_DAYS);
    // 프로젝트 설정은 기다리는 날을 늘릴 수만 있다.
    let project_days = layers.project_days.unwrap_or(0);
    let days = options.days.unwrap_or(configured_days.max(project_days));
    let owned: Vec<String> = OWNED_PREFIXES.iter().map(|&s| s.into()).collect();
    let mut report = Report::default();
    for mut root in roots {
        let root_days = options
            .days
            .or(root.options.days.map(|n| n.max(project_days)))
            .unwrap_or(days);
        let configured = root
            .options
            .prefixes
            .as_ref()
            .map(|items| items.iter().map(|s| s.to_lowercase()).collect::<Vec<_>>());
        let prefixes = if options.prefixes.is_empty() {
            configured
                .as_deref()
                .or(owned_only.then_some(owned.as_slice()))
        } else {
            root.options.all = false;
            Some(options.prefixes.as_slice())
        };
        scan::run(
            &root,
            prefixes,
            root_days,
            now,
            &protected,
            options.dry_run,
            |path, event| report.event(path, event, &options),
        );
    }
    if !options.dry_run {
        if let Err(e) = auto::record(
            &state,
            &timestamp,
            report.removed.len(),
            report.skipped.len(),
            report.errors.len(),
        ) {
            report.event(&state, Event::Error(e), &options);
        }
    }
    report.finish(&options, days)
}
