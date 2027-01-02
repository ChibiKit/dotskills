//! `dotskills hub guard-check`: 도구 호출이 허브의 이슈·명세·체크포인트·소유권과 맞는지 판정하는 한 곳.
//!
//! 호스트의 훅은 호출을 JSON 으로 넘기고 종료 코드만 본다(0 통과, 2 거절). 허브를 쓰지 않는 프로젝트에서는 데이터베이스를 열지 않는다.
//! `input` 은 입력 계약, `shell`·`programs`·`targets` 는 호출이 바꾸는 것, `identity` 는 어느 이슈인지, `policy` 는 게이트의 순서,
//! `reader` 는 읽기 전용 조회, `fingerprint`·`freshness` 는 체크포인트와의 대조, `ownership` 은 겹침, `config` 는 켜고 끄기, `messages` 는 안내, `repair` 는 고치는 명령이다.
pub mod config;
pub mod fingerprint;
pub mod freshness;
mod identity;
pub mod input;
mod messages;
pub mod ownership;
pub mod policy;
mod programs;
pub mod reader;
pub mod repair;
mod shell;
pub mod targets;

use super::{guardrails::GuardrailsFile, store::DEFAULT_DB};
use config::{Gates, WorkflowGuard};
use fingerprint::Repo;
use input::{Event, Request};
use policy::{judge, Basis, Case, Gate, Passed, Reason, Source, Verdict};
use std::{
    env, io,
    path::{Path, PathBuf},
};
use targets::{has_hub, place_all, real, Placed, Plan, Unclear};

const USAGE: &str = "usage: dotskills hub guard-check [--json] [--root <folder>] [--db <file>] < request.json";

#[derive(Debug, Default)]
struct Options {
    json: bool,
    root: Option<PathBuf>,
    db: Option<PathBuf>,
}

impl Options {
    fn parse(args: &[String]) -> Option<Self> {
        let mut out = Self::default();
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--json" => out.json = true,
                "--root" => out.root = Some(args.next()?.into()),
                "--db" => out.db = Some(args.next()?.into()),
                _ => return None,
            }
        }
        Some(out)
    }

    fn db(&self, root: &Path) -> PathBuf {
        self.db.clone().unwrap_or_else(|| root.join(DEFAULT_DB))
    }
}

/// `guard-check` 뒤의 인자를 받아 종료 코드를 돌려준다.
pub(super) fn run(args: &[String]) -> i32 {
    let Some(options) = Options::parse(args) else {
        eprintln!("{USAGE}");
        return 2;
    };
    // 도구 호출에 적힌 환경변수가 아니라 이 프로세스가 물려받은 것만 본다.
    if env::var_os("GUARD_OFF").is_some_and(|value| value == "1") {
        return 0;
    }
    let request = Request::read(io::stdin().lock());
    let (verdict, db) = check(&options, request.as_ref());
    // 세션의 포트는 세션의 프로젝트 것이다. 다른 프로젝트를 판정했으면 쓰지 않는다.
    let bound = request.as_ref().and_then(|request| request.port.filter(|_| options.db(&session(&options, request).1) == db));
    let answer = messages::answer(&verdict, request.as_ref(), &db, bound);
    if let (true, Some(json)) = (options.json, &answer.json) {
        println!("{json}");
    }
    if let Some(line) = &answer.line {
        eprintln!("{line}");
    }
    answer.code
}

/// 세션의 작업 폴더와 프로젝트의 루트.
fn session(options: &Options, request: &Request) -> (PathBuf, PathBuf) {
    let cwd = request.cwd.clone().or_else(|| request.project_root.clone()).unwrap_or_else(|| env::current_dir().unwrap_or_default());
    let root = options.root.clone().or_else(|| request.project_root.clone()).unwrap_or_else(|| {
        // 호스트가 루트를 알려 주지 않았다. 허브가 있는 가장 가까운 윗폴더로 본다.
        cwd.ancestors().find(|dir| matches!(has_hub(&dir.join(DEFAULT_DB)), Ok(true))).unwrap_or(&cwd).to_owned()
    });
    (cwd, root)
}

/// 판정과, 그 판정이 본 데이터베이스.
fn check(options: &Options, request: Option<&Request>) -> (Verdict, PathBuf) {
    let Some(request) = request else {
        let db = options.db(&options.root.clone().unwrap_or_else(|| env::current_dir().unwrap_or_default()));
        let verdict = match has_hub(&db) {
            Ok(false) => Verdict::Skipped,
            _ if !guard().enabled => Verdict::Skipped,
            Ok(true) => Verdict::Deny(Reason::Malformed),
            Err(_) => Verdict::Deny(Reason::Unreadable(Source::Hub)),
        };
        return (verdict, db);
    };
    let (cwd, root) = session(options, request);
    let db = options.db(&root);
    let known = has_hub(&db);
    let Some(work) = Work::of(request, &cwd) else { return (Verdict::Skipped, db) };
    let (verdict, db) = match work {
        Err(reason) if matches!(known, Ok(true)) => (Err(reason), db),
        Err(_) => return (Verdict::Skipped, db),
        Ok(work) => match scopes(&work, &root, &db, known) {
            Err(reason) => (Err(reason), db),
            Ok(scopes) => {
                let Some(first) = scopes.first() else { return (Verdict::Skipped, db) };
                let db = first.db.clone();
                let guard = guard();
                if !guard.enabled {
                    return (Verdict::Skipped, db);
                }
                (work.blocked(&scopes, guard.gates).map_or_else(|| all(&work, &scopes, guard.gates), Err), db)
            }
        },
    };
    let verdict = match verdict {
        Ok(passed) => Verdict::Allow(passed),
        Err(_) if !guard().enabled => Verdict::Skipped,
        Err(reason) => match (request.event, request.stop_hook_active) {
            (Event::PreToolUse | Event::Complete, _) | (Event::Stop, Some(false)) => Verdict::Deny(reason),
            // 다시 막으면 끝낼 수 없다. 재진입인지 알려 주지 않는 호스트는 `Complete` 로 따로 검사한다.
            (Event::Stop, Some(true) | None) => Verdict::Warn(reason),
        },
    };
    (verdict, db)
}

fn guard() -> WorkflowGuard {
    GuardrailsFile::from_env().workflow()
}

/// 검사할 것이 있는 호출.
struct Work<'a> {
    request: &'a Request,
    plan: Plan,
    /// 경로가 드러나지 않아도 세션의 프로젝트를 검사한다.
    whole: bool,
}

impl<'a> Work<'a> {
    /// 검사할 것이 없으면 `None`.
    fn of(request: &'a Request, cwd: &Path) -> Option<Result<Self, Reason>> {
        let work = match request.event {
            Event::PreToolUse => {
                let Some(name) = &request.tool_name else { return Some(Err(Reason::Malformed)) };
                let mut plan = input::plan(name, &request.tool_input, cwd);
                let others = plan.changes_files() || !plan.dispatches.is_empty() || plan.commits.len() > 1;
                if !plan.commits.is_empty() && others && plan.unclear.is_none() {
                    // 커밋이 담을 내용을 커밋 전에 대조할 수 없다.
                    plan.unclear(Unclear::CompoundCommit);
                }
                let whole = plan.unclear.is_some() || !plan.dispatches.is_empty();
                (!plan.is_empty()).then_some(Self { request, plan, whole })
            }
            Event::Stop | Event::Complete => {
                let mut plan = Plan::default();
                for call in request.work.iter().flatten() {
                    plan.merge(input::plan(&call.tool_name, &call.tool_input, cwd));
                }
                // 이력을 주지 않는 호스트는 무엇을 했는지 알 수 없어 통과시킨다. 이슈를 밝힌 명시 검사는 언제나 본다.
                let asked = request.event == Event::Complete || (request.issue_id.is_some() && request.work.is_none());
                let whole = asked || plan.unclear.take().is_some() || !plan.dispatches.is_empty();
                (whole || !plan.is_empty()).then_some(Self { request, plan, whole })
            }
        };
        work.map(Ok)
    }

    /// 게이트를 보기 전에 정해지는 거절.
    fn blocked(&self, scopes: &[Scope], gates: Gates) -> Option<Reason> {
        if self.request.event != Event::PreToolUse {
            return None;
        }
        let why = if scopes.len() > 1 { Some(Unclear::ManyRoots) } else { self.plan.unclear };
        why.map(Reason::Unclear).filter(|reason| match reason.gate() {
            Some(Gate::Issue) => gates.issue,
            Some(Gate::Spec) => gates.spec,
            Some(Gate::Freshness) => gates.freshness,
            Some(Gate::Conflict) => gates.conflict,
            None => true,
        })
    }
}

/// 허브를 쓰는 프로젝트 하나와, 그 안에서 바뀌는 것.
struct Scope {
    /// 링크를 푼 경로.
    root: PathBuf,
    db: PathBuf,
    placed: Placed,
    /// 세션의 프로젝트이고, 경로 밖의 일(위임·명시 검사)도 여기에 속한다.
    home: bool,
}

/// 이 호출이 건드리는 허브 프로젝트들. 허브가 없는 곳은 세지 않는다.
fn scopes(work: &Work<'_>, root: &Path, db: &Path, known: io::Result<bool>) -> Result<Vec<Scope>, Reason> {
    let root = real(root);
    // 읽을 수 없는 경로가 섞여 있어도 허브 프로젝트가 아니면 막지 않는다.
    let (placed, unclear) = match place_all(&root, &work.plan) {
        Ok(placed) => (placed, None),
        Err(why) => (Placed::default(), Some(why)),
    };
    let mut found = Vec::new();
    for dir in &placed.elsewhere {
        let placed = place_all(dir, &work.plan).map_err(Reason::Unclear)?;
        found.push(Scope { root: dir.clone(), db: dir.join(DEFAULT_DB), placed, home: false });
    }
    let here = work.whole || !placed.is_empty() || unclear.is_some();
    if here && known.map_err(|_| Reason::Unreadable(Source::Hub))? {
        if let Some(why) = unclear {
            return Err(Reason::Unclear(why));
        }
        found.insert(0, Scope { root, db: db.to_owned(), placed, home: work.whole });
    }
    Ok(found)
}

/// 모든 프로젝트가 통과해야 통과다. 첫 프로젝트의 이슈를 답한다.
fn all(work: &Work<'_>, scopes: &[Scope], gates: Gates) -> Result<Passed, Reason> {
    let mut first = None;
    for scope in scopes {
        let passed = one(work, scope, gates)?;
        first.get_or_insert(passed);
    }
    Ok(first.unwrap_or_default())
}

fn one(work: &Work<'_>, scope: &Scope, gates: Gates) -> Result<Passed, Reason> {
    let env_issue = env::var("DOTSKILLS_HUB_ISSUE").ok().filter(|id| !id.trim().is_empty());
    let ends = work.request.event != Event::PreToolUse;
    let repo = Repo::find(&scope.root);
    let needed = gates.freshness || ends || scope.placed.tree || scope.placed.commits;
    // git 을 기다리는 동안 읽기 트랜잭션을 잡지 않도록 먼저 읽는다.
    let basis = match &repo {
        _ if !needed => Basis::Unneeded,
        None => Basis::Unknown,
        Some(repo) => repo.capture(&scope.root, &scope.db).map_or(Basis::Unknown, Basis::Known),
    };
    let nothing = Placed::default();
    let case = |dispatch, placed| Case {
        request: work.request,
        env_issue: env_issue.as_deref(),
        gates,
        root: &scope.root,
        repo: repo.as_ref(),
        basis: &basis,
        dispatch,
        placed,
    };
    let dispatches = if scope.home { work.plan.dispatches.as_slice() } else { &[] };
    let mut cases: Vec<Case<'_>> = dispatches.iter().map(|dispatch| case(Some(dispatch), &nothing)).collect();
    if cases.is_empty() || !scope.placed.is_empty() {
        if ends {
            // 직접 고친 것이 있으면 완료는 그 일로 본다. 맡긴 일의 기준점은 내 수정으로 낡는 것이 당연하다.
            cases.clear();
        }
        cases.push(case(None, &scope.placed));
    }
    let judged = reader::read(&scope.db, |conn| {
        let mut passed = Passed::default();
        for case in &cases {
            match judge(conn, case)? {
                Ok(next) => passed = next,
                Err(reason) => return Ok(Err(reason)),
            }
        }
        Ok(Ok(passed))
    });
    judged.unwrap_or_else(|error| Err(error.into()))
}
