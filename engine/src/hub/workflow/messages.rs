//! 막은 까닭을 한 줄과 JSON 으로 바꾼다. 문구는 화면의 사전에서 뽑은 `messages.json` 이고, 명령의 문법은 번역하지 않는다.
//! `messages.json` 은 `scripts/lib/workflow-messages.mjs` 가 만든다.
use super::{
    input::Request,
    ownership::{Held, Mine},
    policy::{Gate, Passed, Reason, Source, Verdict},
    reader::BriefHash,
    targets::Unclear,
};
use crate::hub::{settings::Settings, types::*};
use serde_json::{json, Map, Value};
use std::{collections::BTreeMap, env, path::Path};

const TEXTS: &str = include_str!("messages.json");
const ENGLISH: &str = "en";

/// 화면의 `i18n.js` `matchLocale` 과 같은 규칙.
fn match_locale(tag: &str) -> Option<&'static str> {
    // `ko_KR.UTF-8@euro` 의 뒤쪽은 언어가 아니다.
    let tag = tag.split(['.', '@']).next().unwrap_or_default().to_lowercase().replace('_', "-");
    let mut parts = tag.split('-');
    let language = parts.next().unwrap_or_default();
    let rest: Vec<&str> = parts.collect();
    if language == "zh" {
        let region = || !rest.contains(&"hans") && rest.iter().any(|part| matches!(*part, "tw" | "hk" | "mo"));
        return Some(if rest.contains(&"hant") || region() { "zh-TW" } else { "zh-CN" });
    }
    ["en", "ko", "ja", "es", "fr", "de"].into_iter().find(|code| *code == language)
}

/// 호스트가 알려 준 언어 → `LC_ALL` → `LC_MESSAGES` → `LANG` → 영어.
fn locale(host: Option<&str>) -> &'static str {
    let env = ["LC_ALL", "LC_MESSAGES", "LANG"].into_iter().filter_map(|name| env::var(name).ok());
    host.map(str::to_owned).into_iter().chain(env).find_map(|tag| match_locale(&tag)).unwrap_or(ENGLISH)
}

struct Texts(BTreeMap<String, String>);

impl Texts {
    fn load(locale: &str) -> Self {
        let mut all: BTreeMap<String, BTreeMap<String, String>> = serde_json::from_str(TEXTS).expect("the embedded messages are checked by a test");
        Self(all.remove(locale).or_else(|| all.remove(ENGLISH)).unwrap_or_default())
    }

    /// `{이름}` 을 채운다. 터미널을 속이거나 줄을 늘리는 글자는 뺀다.
    fn fill(&self, key: &str, vars: &[(&str, &str)]) -> String {
        let mut out = String::new();
        let mut rest = self.0.get(key).map_or(key, String::as_str);
        while let Some((head, tail)) = rest.split_once('{') {
            out.push_str(head);
            let Some((name, tail)) = tail.split_once('}') else { break };
            let value = vars.iter().find(|(known, _)| *known == name).map_or("", |(_, value)| *value);
            out.extend(value.chars().filter(|c| !c.is_control()));
            rest = tail;
        }
        out + rest
    }
}

/// 까닭 하나의 안내.
struct Notice {
    /// `line` 의 `{code}`.
    code: &'static str,
    /// 사전의 키.
    text: &'static str,
    /// 검증한 ID 만 채운다. 꺾쇠는 사람이 정할 값이다.
    command: String,
    page: String,
    vars: Value,
}

impl Notice {
    fn new(code: &'static str, text: &'static str, command: impl Into<String>, page: impl Into<String>, vars: Value) -> Self {
        Self { code, text, command: command.into(), page: page.into(), vars }
    }

    fn issue(command: impl Into<String>, page: impl Into<String>, vars: Value) -> Self {
        Self::new("ISSUE", "issue", command, page, vars)
    }

    fn spec(command: impl Into<String>, page: impl Into<String>, vars: Value) -> Self {
        Self::new("SPEC", "spec", command, page, vars)
    }
}

const BOARD: &str = "/#/board";
const LIST_ISSUES: &str = "dotskills hub issue list";
const CREATE_ISSUE: &str = "dotskills hub issue create --title \"<title>\" --goal \"<goal>\" --spec <SPEC-ID> --owns \"<scope>\"";

fn board(id: IssueId) -> String {
    format!("{BOARD}/{id}")
}

fn spec_page(id: SpecId) -> String {
    format!("/#/specs/{id}")
}

fn link_spec(id: IssueId) -> String {
    format!("dotskills hub issue link-spec {id} --spec <SPEC-ID> --brief-hash <HASH>")
}

fn set_owns(id: IssueId) -> String {
    format!("dotskills hub issue set-owns {id} --owns \"<scope>\" --brief-hash <HASH>")
}

fn move_issue(id: IssueId, to: IssueStatus) -> String {
    format!("dotskills hub issue move {id} --to {to}")
}

/// 명령의 `<HASH>`. 지시를 읽고 온 사람이 옮겨 적도록 명령에는 채우지 않는다.
fn hash(brief: &Option<BriefHash>) -> Option<&str> {
    brief.as_ref().map(BriefHash::as_str)
}

fn notice(reason: &Reason) -> Notice {
    match reason {
        Reason::NoIssue => Notice::issue(CREATE_ISSUE, BOARD, json!({ "detail": "NO_ISSUE" })),
        Reason::BadIssue => Notice::issue(LIST_ISSUES, BOARD, json!({ "detail": "BAD_ID" })),
        Reason::UnknownIssue(_) => Notice::issue(LIST_ISSUES, BOARD, json!({ "detail": "UNKNOWN_ID" })),
        Reason::Status(id, status) => {
            let command = match status {
                IssueStatus::Todo => move_issue(*id, IssueStatus::InProgress),
                IssueStatus::Canceled => move_issue(*id, IssueStatus::Todo),
                IssueStatus::R1Review | IssueStatus::R2Pass => move_issue(*id, IssueStatus::R1Fix),
                IssueStatus::Done => CREATE_ISSUE.to_owned(),
                // 이 두 상태는 막지 않는다.
                IssueStatus::InProgress | IssueStatus::R1Fix => format!("dotskills hub issue show {id}"),
            };
            Notice::issue(command, board(*id), json!({ "detail": "STATUS", "status": status }))
        }
        Reason::Ambiguous { candidates } => {
            Notice::new("AMBIGUOUS", "ambiguous", format!("{LIST_ISSUES} --status InProgress"), BOARD, json!({ "candidates": candidates }))
        }
        Reason::SpecMissing { issue, any: true, brief } => {
            Notice::spec(link_spec(*issue), board(*issue), json!({ "detail": "NOT_LINKED", "briefHash": hash(brief) }))
        }
        Reason::SpecMissing { issue: _, any: false, brief: _ } => {
            Notice::spec("dotskills hub spec create --title \"<title>\" --north-star \"<goal>\"", "/#/specs", json!({ "detail": "NO_SPECS" }))
        }
        Reason::SpecBroken(issue) => Notice::spec(link_spec(*issue), board(*issue), json!({ "detail": "BROKEN_LINK" })),
        Reason::SpecStatus { issue, spec, status, brief } => match status {
            SpecStatus::Archived => Notice::spec(link_spec(*issue), board(*issue), json!({ "detail": "ARCHIVED", "briefHash": hash(brief) })),
            SpecStatus::Draft | SpecStatus::Review | SpecStatus::Approved => {
                Notice::spec(format!("dotskills hub spec approve {spec}"), spec_page(*spec), json!({ "detail": "NOT_APPROVED", "status": status }))
            }
        },
        Reason::Stale { issue, spec, drift, checkpoint_at, last_work_at } => Notice::new(
            "FRESHNESS",
            "freshness",
            format!("dotskills hub checkpoint --issue {issue} --auto"),
            spec.map_or_else(|| board(*issue), spec_page),
            json!({ "detail": drift.code(), "checkpointAt": checkpoint_at, "lastWorkAt": last_work_at }),
        ),
        Reason::OpenConflict { id, source } => Notice::new(
            "CONFLICT",
            "conflict",
            format!("dotskills hub spec resolve-conflict {id} --action keep-existing --note \"<reason>\""),
            spec_page(*source),
            // 아직 합의하지 않았으면 이 명령부터 본다.
            json!({ "conflictId": id, "reviewCommand": "dotskills hub spec conflicts --status open" }),
        ),
        Reason::Owned { issue, brief, clash } => {
            let other = clash.other;
            let command = match (clash.held, clash.mine, issue) {
                (Held::Claimed, Mine::Declared | Mine::Written, Some(_) | None) => {
                    format!("dotskills hub claim --issue {other} --agent \"<owner>\" --release")
                }
                (Held::Declared, Mine::Declared, Some(issue)) => set_owns(*issue),
                // 내 선언을 줄여도 풀리지 않는다. 상대의 범위를 보고 합의해야 한다.
                (Held::Declared, Mine::Written, Some(_) | None) | (Held::Declared, Mine::Declared, None) => format!("dotskills hub issue show {other}"),
            };
            Notice::new("OWNERSHIP", "ownership", command, board(other), json!({ "otherIssue": other, "path": clash.path, "briefHash": hash(brief) }))
        }
        Reason::NoOwns { issue, brief } => {
            Notice::new("UNKNOWN_SCOPE", "unknownScope", set_owns(*issue), board(*issue), json!({ "detail": "NO_OWNS", "briefHash": hash(brief) }))
        }
        Reason::Unclear(why @ (Unclear::Scope | Unclear::Syntax | Unclear::CompoundCommit | Unclear::ManyRoots)) => {
            Notice::new("UNKNOWN_SCOPE", "unknownScope", "git status --short", BOARD, json!({ "detail": why.code() }))
        }
        Reason::Unreadable(Source::Hub) => Notice::new("UNREADABLE", "unreadable", LIST_ISSUES, BOARD, json!({ "detail": "HUB" })),
        Reason::Unreadable(Source::Git) => Notice::new("UNREADABLE", "unreadable", "git status", BOARD, json!({ "detail": "GIT" })),
        Reason::Timeout => Notice::new("TIMEOUT", "timeout", LIST_ISSUES, BOARD, json!({})),
        Reason::Malformed => Notice::new("MALFORMED", "malformed", "dotskills doctor", BOARD, json!({})),
    }
}

/// 이 까닭이 말하는 이슈와 명세.
fn subject(reason: &Reason) -> Passed {
    let about = |issue: IssueId, spec: Option<SpecId>| Passed { issue: Some(issue), spec };
    match reason {
        Reason::UnknownIssue(id) | Reason::Status(id, _) | Reason::SpecBroken(id) => about(*id, None),
        Reason::SpecMissing { issue, .. } | Reason::NoOwns { issue, .. } => about(*issue, None),
        Reason::SpecStatus { issue, spec, .. } => about(*issue, Some(*spec)),
        Reason::Stale { issue, spec, .. } => about(*issue, *spec),
        Reason::OpenConflict { id: _, source } => Passed { issue: None, spec: Some(*source) },
        Reason::Owned { issue, .. } => Passed { issue: *issue, spec: None },
        Reason::NoIssue
        | Reason::BadIssue
        | Reason::Ambiguous { .. }
        | Reason::Unclear(_)
        | Reason::Unreadable(_)
        | Reason::Timeout
        | Reason::Malformed => Passed::default(),
    }
}

fn gate_name(gate: Gate) -> &'static str {
    match gate {
        Gate::Issue => "issue",
        Gate::Spec => "spec",
        Gate::Freshness => "freshness",
        Gate::Conflict => "conflict",
    }
}

/// 프로세스 밖으로 나가는 것.
#[derive(Debug)]
pub(super) struct Answer {
    pub code: i32,
    /// `--json` 일 때 표준 출력. 볼 것이 없었으면 없다.
    pub json: Option<Value>,
    /// 표준 오류의 한 줄.
    pub line: Option<String>,
}

pub(super) fn answer(verdict: &Verdict, request: Option<&Request>, db: &Path) -> Answer {
    let (reason, decision, code) = match verdict {
        Verdict::Skipped => return Answer { code: 0, json: None, line: None },
        Verdict::Allow(Passed { issue, spec }) => {
            let json = json!({ "decision": "allow", "gate": null, "reasonCode": null, "issueId": issue, "specId": spec, "vars": {} });
            return Answer { code: 0, json: Some(json), line: None };
        }
        Verdict::Warn(reason) => (reason, "warn", 0),
        Verdict::Deny(reason) => (reason, "deny", 2),
    };
    let texts = Texts::load(locale(request.and_then(|request| request.locale.as_deref())));
    let Notice { code: name, text, command, page, vars } = notice(reason);
    let mut vars: Map<String, Value> = vars.as_object().cloned().unwrap_or_default();
    let named: Vec<(&str, &str)> = vars.iter().filter_map(|(key, value)| Some((key.as_str(), value.as_str()?))).collect();
    let message = texts.fill(text, &named);
    // 이번에는 막지 않아도 무엇이 어긋났는지는 함께 알린다.
    let (shown, message) = match verdict {
        Verdict::Warn(_) => ("STOP_LIMIT", format!("{} {message}", texts.fill("stopLimit", &[]))),
        Verdict::Skipped | Verdict::Allow(_) | Verdict::Deny(_) => (name, message),
    };
    // 세션이 알려 준 포트가 없으면 설정에서 찾은 후보일 뿐이므로 그렇다고 밝힌다. 토큰은 싣지 않는다.
    let bound = request.and_then(|request| request.port);
    let url = format!("http://127.0.0.1:{}{page}", bound.unwrap_or_else(|| Settings::beside(db).port()));
    let line = texts.fill("line", &[("code", shown), ("reason", &message), ("command", &command), ("url", &url)]);
    vars.extend([("command".into(), json!(command)), ("url".into(), json!(url)), ("message".into(), json!(line))]);
    if bound.is_some() {
        vars.insert("portSource".into(), json!("session"));
    } else {
        vars.extend([("portSource".into(), json!("settings")), ("serveCommand".into(), json!("dotskills hub serve --open"))]);
    }
    let Passed { issue, spec } = subject(reason);
    let json = json!({ "decision": decision, "gate": reason.gate().map(gate_name), "reasonCode": name, "issueId": issue, "specId": spec, "vars": vars });
    Answer { code, json: Some(json), line: Some(line) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_language_like_the_page() {
        for (tag, code) in [
            ("ko_KR.UTF-8", Some("ko")),
            ("zh_HK", Some("zh-TW")),
            ("zh-Hans-TW", Some("zh-CN")),
            ("zh", Some("zh-CN")),
            ("DE-at@euro", Some("de")),
            ("C.UTF-8", None),
            ("", None),
        ] {
            assert_eq!(match_locale(tag), code, "{tag}");
        }
    }

    #[test]
    fn every_language_has_every_message() {
        let all: BTreeMap<String, BTreeMap<String, String>> = serde_json::from_str(TEXTS).unwrap();
        assert_eq!(all.keys().collect::<Vec<_>>(), ["de", "en", "es", "fr", "ja", "ko", "zh-CN", "zh-TW"]);
        assert!(all.values().all(|texts| texts.keys().eq(all[ENGLISH].keys())));
    }

    #[test]
    fn control_characters_never_reach_the_line() {
        let texts = Texts::load(ENGLISH);
        assert_eq!(texts.fill("ownership", &[("path", "a\n\u{1b}[31mb"), ("otherIssue", "HUB-1")]), "a[31mb is already owned by HUB-1.");
    }
}
