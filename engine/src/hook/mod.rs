//! `dotskills hook <이벤트> --host <호스트> [--target <경로>]` — 다섯 호스트의 결정 기억 훅을 프로세스 하나로 처리한다.
//!
//! 1. [`classify`] 가 입력만 보고 볼 필요가 없는 호출을 거른다. 파일도 DB 도 열지 않는다.
//! 2. 남은 것은 여기서 처리한다. 오류·시간 초과·패닉이면 JS 훅에 입력을 그대로 넘긴다.
//! 3. JS 도 돌지 못하면 막지 않고 지나간다. 종료 코드 2 는 호스트가 거부로 읽으므로 개인키를 읽는 호출([`private_key`])에만 낸다.
//!
//! `--target` 은 등록된 명령의 마지막 인자다. 세션 시작의 Claude·Codex 는 스킬 폴더나 Codex 홈, 나머지는 `hooks.json` 이다.
//! 되돌리기: `dotskills hook-mode js`, 또는 환경변수 `DOTSKILLS_HOOK_ENGINE=js`.
mod brief;
mod env_dump;
pub mod profile;
mod gate;
mod inline_code;
mod js;
pub mod normalize;
pub mod paths;
mod private_key;
mod records;
pub mod render;
mod scope;
mod state;
pub mod target;
mod text;

use normalize::{Event, Host, NormalizedHookEvent};
use render::{render, Answer};
use serde_json::Value;
use state::PendingQueue;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};
use target::CallTarget;

/// 훅을 어느 쪽이 처리할지. `js` 면 엔진은 바로 JS 로 넘긴다.
pub const MODE_ENV: &str = "DOTSKILLS_HOOK_ENGINE";
/// `scripts/lib/hooks/mode.mjs` 가 이 답을 보고 엔진이 훅을 아는지 확인한다.
const CONTRACT: &str = "dotskills-hook 1";
const BUDGET: Duration = Duration::from_secs(2);
/// 쓰기를 시작한 뒤에는 JS 로 넘기면 같은 일을 두 번 하므로 더 기다린다.
const COMMIT_BUDGET: Duration = Duration::from_secs(4);
/// Claude 와 Grok 은 훅이 낸 글을 10,000자에서 자른다.
const CONTEXT_UNITS: usize = 9_800;

/// 여기서 처리하지 못한 까닭. JS 로 넘긴다.
#[derive(Debug)]
pub struct Failure(String);

impl<E: std::error::Error> From<E> for Failure {
    fn from(error: E) -> Self {
        Self(error.to_string())
    }
}

/// 시간이 지나 JS 로 넘긴 뒤에 늦게 끝난 쪽이 상태를 고치지 못하게 한다.
#[derive(Default)]
pub struct Commit(AtomicU8);

const RUNNING: u8 = 0;
const COMMITTING: u8 = 1;
const EXPIRED: u8 = 2;

impl Commit {
    /// 첫 쓰기 전에 부른다.
    pub fn begin(&self) -> Result<(), Failure> {
        match self.0.compare_exchange(RUNNING, COMMITTING, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) | Err(COMMITTING) => Ok(()),
            Err(_) => Err(Failure("시간 초과".into())),
        }
    }

    /// 아직 아무것도 쓰지 않았으면 참. 그 뒤의 `begin` 은 실패한다.
    fn expire(&self) -> bool {
        self.0.compare_exchange(RUNNING, EXPIRED, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }
}

/// 파일의 자리들.
#[derive(Clone)]
pub struct Context {
    pub dot: PathBuf,
    pub state: PathBuf,
    /// 등록된 명령에 적힌 글자 그대로.
    pub target: String,
    hooks_file: PathBuf,
}

impl Context {
    fn new(dot: PathBuf, host: Host, event: Event, target: Option<String>) -> Self {
        let default = dot.join("decision-memory").join("hooks").join("hooks.json");
        let is_folder = event == Event::SessionStart && matches!(host, Host::Claude | Host::Codex);
        let hooks_file = target.as_ref().filter(|_| !is_folder).map_or(default, PathBuf::from);
        let target = target.unwrap_or_else(|| paths::slash(&hooks_file.to_string_lossy()));
        Self { state: dot.join("state"), dot, target, hooks_file }
    }

    /// 결정 기억 플러그인의 폴더.
    pub fn plugin(&self) -> PathBuf {
        self.hooks_file.parent().and_then(Path::parent).map(Path::to_path_buf).unwrap_or_default()
    }

    /// 여기서 처리할 줄 아는 플러그인인지. 나머지 보안 가드는 JS 로 돈다.
    fn is_decision_memory(&self) -> bool {
        self.plugin().file_name().is_some_and(|name| name == "decision-memory") && self.hooks_file.is_file()
    }

    fn dm_cli(&self) -> String {
        let file = self.plugin().join("scripts").join("dm.mjs");
        paths::real(&paths::absolute(&file.to_string_lossy()))
    }

    fn decision_db(&self, project: &str) -> PathBuf {
        paths::decision_db(&self.dot, project)
    }
}

/// 판정에 쓰는 환경. 호스트를 정하는 데는 쓰지 않는다.
#[derive(Debug, Clone, Copy, Default)]
pub struct Env {
    /// Codex 회차 작업자나 백지 검수 작업자.
    pub worker: bool,
    /// Grok 이 Claude 설정에 등록된 훅을 대신 돌리는 중이다. 거기서 낸 글은 버려진다.
    pub under_grok: bool,
}

impl Env {
    fn read() -> Self {
        let is = |name: &str, value: &str| std::env::var(name).is_ok_and(|v| v.trim() == value);
        Self {
            worker: is("DUALTRACK_CODEX", "1") || is("BLIND_AUDIT_WORKER", "1"),
            under_grok: std::env::var("GROK_HOOK_EVENT").is_ok_and(|v| !v.is_empty()),
        }
    }
}

/// 판단 도구(jev)가 띄운 CLI 안이라 어떤 훅도 일하지 말라는 표시. JS 훅도 같은 변수를 본다.
pub fn skipped() -> bool {
    std::env::var("DOTSKILLS_SKIP_HOOKS").is_ok_and(|v| v == "1")
}

/// 디스크를 봐야 하는 일.
#[derive(Debug)]
pub enum Work {
    /// 결정 목록.
    Start,
    /// Claude·Codex 의 세션 시작. 결정 목록은 여기서, 다른 플러그인의 글은 JS 에서 받아 잇는다.
    StartWithPlugins,
    Gate(CallTarget),
    /// 앞서 적어 둔 글을 꺼낸다.
    Deliver,
}

#[derive(Debug)]
pub enum Plan {
    Pass,
    /// 기록과 상관없이 언제나 막는 사유.
    Deny(&'static str),
    /// 개인키 파일의 본문을 읽는 호출. 사유와 함께 종료 코드 2 로 막는다.
    DenyPrivateKey,
    Native(Box<NormalizedHookEvent>, Work),
    Js,
}

/// 입력만 보고 할 일을 정한다. 파일·DB·프로세스를 쓰지 않는다.
pub fn classify(host: Host, event: Event, raw: &[u8], env: Env) -> Plan {
    let Some(call) = serde_json::from_slice(raw).ok().and_then(|v: Value| NormalizedHookEvent::from_payload(host, event, &v)) else {
        return Plan::Pass;
    };
    if event == Event::SessionStart && !profile::WorkerProfile::current().runs(profile::GuardTier::Optional) {
        return Plan::Pass;
    }
    if env.under_grok && matches!(host, Host::Claude | Host::Codex) {
        return Plan::Pass;
    }
    match event {
        Event::PreToolUse if call.tool.as_ref().is_some_and(private_key::reads_private_key) => Plan::DenyPrivateKey,
        Event::PreToolUse if call.source.as_deref() != Some("poll_event") && call.tool.as_ref().is_some_and(env_dump::dumps_env) => {
            Plan::Deny(env_dump::GUIDANCE)
        }
        Event::PreToolUse if skipped() || env.worker || call.source.as_deref() == Some("poll_event") => Plan::Pass,
        Event::PreToolUse => match call.tool.as_ref().and_then(target::call_target) {
            Some(target) => Plan::Native(Box::new(call), Work::Gate(target)),
            None => Plan::Pass,
        },
        Event::SessionStart => match host {
            Host::Claude | Host::Codex if env.worker => Plan::Js,
            Host::Claude | Host::Codex => Plan::Native(Box::new(call), Work::StartWithPlugins),
            Host::Antigravity | Host::OpenCode | Host::Grok if env.worker => Plan::Pass,
            Host::Antigravity | Host::OpenCode | Host::Grok => Plan::Native(Box::new(call), Work::Start),
        },
        // 적어 둔 글은 Grok 은 도구 결과에, Antigravity 는 다음 모델 호출에 붙인다.
        Event::PostToolUse if host == Host::Grok && call.session.is_some() => Plan::Native(Box::new(call), Work::Deliver),
        Event::PostToolUse => Plan::Pass,
        Event::PreInvocation if host != Host::Antigravity => Plan::Pass,
        // 사용자 발화 뒤의 첫 호출은 프롬프트 훅이 함께 돈다.
        Event::PreInvocation if call.invocation == 0 => Plan::Js,
        Event::PreInvocation if call.session.is_some() => Plan::Native(Box::new(call), Work::Deliver),
        Event::PreInvocation => Plan::Pass,
    }
}

fn cwd_of(call: &NormalizedHookEvent) -> String {
    call.cwd.clone().unwrap_or_else(|| paths::absolute(""))
}

fn start(call: &NormalizedHookEvent, ctx: &Context, commit: &Commit) -> Result<String, Failure> {
    let cwd = cwd_of(call);
    if call.source.as_deref() == Some("poll_event") || paths::is_blind_worker(&paths::absolute(&cwd)) {
        return Ok(String::new());
    }
    let store = records::Store::open(&ctx.decision_db(&paths::project_id(&paths::absolute(&cwd))))?;
    let (list, stale) = match &store {
        Some(store) => (brief::decisions(store, &cwd, &ctx.dm_cli())?, brief::conflicts(store, &cwd)?),
        None => Default::default(),
    };
    if let Some(session) = &call.session {
        let seen = if stale.is_empty() { Vec::new() } else { vec![text::hash(&stale, 16)] };
        state::reset_seen(&ctx.state, session.as_str(), seen, commit)?;
    }
    Ok(text::join(&[&list, &stale]))
}

/// 상한을 넘으면 마지막 줄 끝에서 자른 앞부분과 나머지.
fn cut(all: &str) -> (&str, &str) {
    let end = text::utf16_index(all, CONTEXT_UNITS);
    if end == all.len() {
        return (all, "");
    }
    all.split_at(all[..end].rfind('\n').map_or(end, |at| at + 1))
}

fn deliver(call: &NormalizedHookEvent, ctx: &Context, commit: &Commit) -> Result<Answer, Failure> {
    let queue = PendingQueue::new(&ctx.state, call, &ctx.target);
    let all = queue.take(commit)?.join("\n\n");
    let (now, later) = if call.host == Host::Grok { cut(&all) } else { (all.as_str(), "") };
    // 한 번에 다 못 전한 나머지는 그다음 도구 결과에 붙인다.
    queue.add(&[text::trim(later)], commit)?;
    Ok(Answer::context(text::trim(now).to_owned()))
}

fn native(call: &NormalizedHookEvent, work: &Work, ctx: &Context, commit: &Commit) -> Result<Answer, Failure> {
    match work {
        Work::StartWithPlugins => start(call, ctx, commit).map(Answer::context),
        Work::Start => {
            let text = start(call, ctx, commit)?;
            if call.host == Host::Grok {
                PendingQueue::new(&ctx.state, call, &ctx.target).add(&[&text], commit)?;
            }
            Ok(Answer::context(text))
        }
        Work::Gate(target) => {
            let cwd = cwd_of(call);
            if paths::is_blind_worker(&paths::absolute(&cwd)) {
                return Ok(Answer::Pass);
            }
            let answer = gate::run(call, target, &cwd, ctx, commit)?;
            if let (Host::Antigravity, Answer::Context(text)) = (call.host, &answer) {
                PendingQueue::new(&ctx.state, call, &ctx.target).add(&[text], commit)?;
            }
            Ok(answer)
        }
        Work::Deliver => deliver(call, ctx, commit),
    }
}

/// 되돌리기 스위치. 환경변수가 파일보다 앞선다.
fn wants_js(ctx: &Context) -> bool {
    let mode = std::env::var(MODE_ENV).ok().filter(|v| !v.is_empty());
    mode.or_else(|| std::fs::read_to_string(ctx.state.join("hook-engine")).ok()).is_some_and(|mode| mode.trim() == "js")
}

fn budget() -> Duration {
    let set = std::env::var("DOTSKILLS_HOOK_TIMEOUT_MS").ok().and_then(|v| v.parse().ok());
    set.map_or(BUDGET, Duration::from_millis)
}

/// 시간 안에 끝난 답. JS 로 넘겨야 하면 `Err`.
fn within_budget(call: Box<NormalizedHookEvent>, work: Work, ctx: &Context) -> Result<Answer, Failure> {
    let (send, receive) = mpsc::channel();
    let (commit, ctx) = (Arc::new(Commit::default()), ctx.clone());
    let shared = Arc::clone(&commit);
    let limit = budget();
    if limit.is_zero() {
        return Err(Failure("시간 초과".into()));
    }
    std::thread::spawn(move || {
        let _ = send.send(native(&call, &work, &ctx, &shared));
    });
    match receive.recv_timeout(limit) {
        Ok(result) => result,
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(Failure("패닉".into())),
        Err(mpsc::RecvTimeoutError::Timeout) if commit.expire() => Err(Failure("시간 초과".into())),
        // 이미 쓰고 있다. JS 로 넘기면 같은 글을 두 번 전하거나 영수증이 어긋난다.
        Err(mpsc::RecvTimeoutError::Timeout) => receive.recv_timeout(COMMIT_BUDGET).unwrap_or(Ok(Answer::Pass)),
    }
}

/// 다리에 줄 입력. 앞에 붙일 결정 목록의 길이를 적어, 다리가 남은 자리에 맞춰 허브 브리프를 줄이게 한다.
/// 다리의 글을 여기서 줄 끝에 맞춰 자르면 한 줄로 적은 목표와 제약이 통째로 빠진다.
fn with_used(raw: &[u8], ours: &str) -> Vec<u8> {
    let Ok(Value::Object(mut input)) = serde_json::from_slice(raw) else { return raw.to_vec() };
    input.insert("dotskills_context_used".into(), ours.encode_utf16().count().into());
    Value::Object(input).to_string().into_bytes()
}

/// 세션 시작의 두 글을 결정 목록부터 잇는다. 결정 목록은 2KB 남짓이라 다리가 줄여 준 글과 함께 상한 안에 든다.
fn merge_start(ours: &str, others: Option<String>) -> Answer {
    let others: Value = others.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    let theirs = others.pointer("/hookSpecificOutput/additionalContext").and_then(Value::as_str).unwrap_or("");
    let all = text::join(&[ours, theirs]);
    Answer::context(text::trim(cut(&all).0).to_owned())
}

/// 개인키를 읽는 호출의 답. 호스트는 종료 코드 2 와 stderr 를 읽는다.
/// 같은 사유를 출력에도 적는다. 등록된 명령이 `엔진 || node …` 꼴이면 뒤의 명령이 종료 코드를 0 으로 덮기 때문이다.
fn deny_private_key(host: Host, event: Event) -> (String, &'static str, i32) {
    let reason = private_key::guidance();
    eprintln!("{reason}");
    (render(host, event, &Answer::Deny(reason.to_owned())), "native", 2)
}

/// 답과, 어느 길로 갔는지와, 종료 코드.
fn respond(host: Host, event: Event, target: Option<String>, raw: &[u8]) -> (String, &'static str, i32) {
    let pass = || render(host, event, &Answer::Pass);
    let plan = classify(host, event, raw, Env::read());
    let (call, work) = match plan {
        Plan::Pass => return (pass(), "pass", 0),
        Plan::Deny(reason) => return (render(host, event, &Answer::Deny(reason.to_owned())), "native", 0),
        Plan::DenyPrivateKey => return deny_private_key(host, event),
        Plan::Native(call, work) => (Some(call), Some(work)),
        Plan::Js => (None, None),
    };
    let Some(dot) = paths::dot_home() else {
        return (pass(), "pass", 0);
    };
    let ctx = Context::new(dot, host, event, target);
    if let (Some(call), Some(work)) = (call, work) {
        if !wants_js(&ctx) && ctx.is_decision_memory() {
            let others = matches!(work, Work::StartWithPlugins).then(|| js::Js::start(host, event, &ctx, &["--briefed"]));
            match (within_budget(call, work, &ctx), others) {
                (Ok(Answer::Context(ours)), Some(others)) => {
                    return (render(host, event, &merge_start(&ours, others.and_then(|js| js.answer(&with_used(raw, &ours))))), "native", 0);
                }
                (Ok(Answer::Pass | Answer::Deny(_)), Some(others)) => {
                    return (others.and_then(|js| js.answer(raw)).unwrap_or_else(pass), "native", 0);
                }
                (Ok(answer), None) => return (render(host, event, &answer), "native", 0),
                (Err(Failure(why)), _) => eprintln!("dotskills hook: JS 훅으로 넘깁니다: {why}"),
            }
        }
    }
    (js::run(host, event, &ctx, raw).unwrap_or_else(pass), "js", 0)
}

pub fn run(args: &[OsString]) -> i32 {
    let started = Instant::now();
    let words: Vec<_> = args.iter().map(|arg| arg.to_string_lossy()).collect();
    if words.first().is_some_and(|word| word == "--contract") {
        println!("{CONTRACT}");
        return 0;
    }
    let value_of = |flag: &str| words.iter().position(|word| word == flag).and_then(|at| words.get(at + 1));
    let Some(host) = value_of("--host").and_then(|name| Host::parse(name)) else {
        eprintln!("usage: dotskills hook <event> --host claude|codex|antigravity|opencode|grok [--target PATH]");
        // 종료 코드 2 는 호스트가 거부로 읽는다.
        return 64;
    };
    let mut raw = Vec::new();
    let _ = std::io::stdin().lock().read_to_end(&mut raw);
    let (output, path, code) = match words.first().and_then(|name| Event::parse(name)) {
        Some(event) if event == Event::PreToolUse || !skipped() => respond(host, event, value_of("--target").map(|t| t.to_string()), &raw),
        // 건너뛰라고 했거나 맡지 않는 이벤트.
        _ => (render::nothing(host), "pass", 0),
    };
    let _ = std::io::stdout().lock().write_all(output.as_bytes());
    if std::env::var("DOTSKILLS_HOOK_TRACE").is_ok_and(|v| v == "1") {
        eprintln!("dotskills hook: {path} {}us", started.elapsed().as_micros());
    }
    code
}
#[cfg(test)]
#[test]
fn mandatory_profiles() {
    use profile::*;
    for p in [WorkerProfile::Isolated, WorkerProfile::Minimal, WorkerProfile::Full] {
        assert!(p.runs(GuardTier::Mandatory));
        assert_eq!(p.runs(GuardTier::Optional), p == WorkerProfile::Full);
    }
}
