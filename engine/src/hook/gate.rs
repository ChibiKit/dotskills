//! 도구 호출 전 관문. 막는 등급은 세션에 한 번만 짧게 막고 나머지는 막지 않고 알린다.
//! `plugins/decision-memory/hooks-handlers/on-pretool.mjs` 와 `lib/{gate,related}.mjs` 의 짝이다.
use super::normalize::NormalizedHookEvent;
use super::paths::{project_id, repo_root};
use super::records::{Grader, Record, Store, Tier};
use super::render::Answer;
use super::scope::Scopes;
use super::state::{Seen, SessionState};
use super::target::CallTarget;
use super::text::{collapse, shorten};
use super::{Commit, Context, Failure};
use std::collections::HashSet;

const SHOWN_BLOCKS: usize = 3;
const LISTED_BLOCKS: usize = 20;
const SHOWN_ADVICE: usize = 5;
const TEXT_CHARS: usize = 160;
const ADVICE_BYTES: usize = 1024;

struct Graded {
    record: Record,
    tier: Tier,
    key: String,
}

fn scoped(store: &Store, scopes: &Scopes) -> Result<Vec<Graded>, Failure> {
    let grader = Grader::new(store);
    let mut found = Vec::new();
    for record in store.active()? {
        // 막는 등급이라 해도 걸리지 않을 기록은 등급을 매기지 않는다.
        if !scopes.contains(record.scope.as_deref(), &record.text, true) {
            continue;
        }
        let tier = grader.tier(&record)?;
        if tier.blocks() || scopes.contains(record.scope.as_deref(), &record.text, false) {
            found.push(Graded { key: record.key(), record, tier });
        }
    }
    Ok(found)
}

/// 3~5줄. 넘치는 기록은 마지막 줄에 번호로, 그것도 넘치면 건수로만 알린다.
fn denial(blocks: &[&Graded], dm: &str, cwd: &str) -> String {
    let mut lines = vec![format!(
        "이 호출에 걸린 치명 결정·정정 {}건을 먼저 확인하십시오. 같은 기록으로는 이 세션에서 다시 막지 않습니다.",
        blocks.len()
    )];
    for Graded { record, tier, .. } in blocks.iter().take(SHOWN_BLOCKS) {
        let why = match tier {
            Tier::Block(why) => why,
            Tier::Advise => "",
        };
        lines.push(format!("- {} #{} [{why}] {}", record.kind.label(), record.id, shorten(&record.text, TEXT_CHARS)));
    }
    let listed: Vec<_> = blocks.iter().take(LISTED_BLOCKS).map(|b| format!("{}:{}", b.record.kind.name(), b.record.id)).collect();
    let mut last = format!("어긋나지 않으면 그대로 다시 실행하십시오. 전문: node \"{dm}\" show {} --cwd \"{cwd}\"", listed.join(" "));
    if blocks.len() > SHOWN_BLOCKS {
        let rest = blocks.len() - SHOWN_BLOCKS;
        last.push_str(&format!(" 나머지 {rest}건은 막지 않고 차례로 알립니다. 찾기: node \"{dm}\" search \"<질의>\" --cwd \"{cwd}\""));
    }
    lines.push(last);
    lines.join("\n")
}

fn clip_bytes(text: &str, bytes: i64) -> String {
    if text.len() as i64 <= bytes {
        return text.to_owned();
    }
    let mut end = 0;
    for c in text.chars() {
        if (end + c.len_utf8() + '…'.len_utf8()) as i64 > bytes {
            break;
        }
        end += c.len_utf8();
    }
    format!("{}…", &text[..end])
}

fn related(records: &[&Graded]) -> String {
    let mut block = String::from("## 이미 정한 결정");
    for (index, Graded { record, .. }) in records.iter().enumerate() {
        let date: String = record.ts.chars().take(10).collect();
        let about: Vec<&str> = [date.as_str(), record.scope.as_deref().unwrap_or("")].into_iter().filter(|s| !s.is_empty()).collect();
        let quote = record.quote.as_deref().filter(|q| !q.is_empty()).map(|q| format!(" — 원문: \"{q}\"")).unwrap_or_default();
        let line = format!("- {} #{} ({}) {}{quote}", record.kind.label(), record.id, about.join(", "), record.text);
        // 앞의 긴 기록이 뒤의 자리를 빼앗지 않도록 남은 바이트를 남은 건수로 나눈다.
        let share = (ADVICE_BYTES as i64 - block.len() as i64).div_euclid((records.len() - index) as i64) - 1;
        block.push('\n');
        block.push_str(&clip_bytes(&collapse(&line), share));
    }
    block
}

enum Verdict {
    Pass,
    Deny { reason: String, denied: Vec<String>, shown: Vec<String> },
    Advise { text: String, shown: Vec<String> },
}

/// `denied`: 이 세션이 이미 한 번 막힌 기록. `None` 이면 세션을 몰라 막지 않고 알리기만 한다.
fn decide(records: &[Graded], denied: Option<&HashSet<String>>, seen: &HashSet<String>, dm: &str, cwd: &str) -> Verdict {
    let keys = |list: &[&Graded]| list.iter().map(|g| g.key.clone()).collect::<Vec<_>>();
    if let Some(denied) = denied {
        let blocks: Vec<_> = records.iter().filter(|g| g.tier.blocks() && !denied.contains(&g.key)).collect();
        if !blocks.is_empty() {
            // 걸린 것을 모두 막은 것으로 적는다. 일부만 적으면 다시 실행할 때 나머지로 또 막는다.
            return Verdict::Deny {
                reason: denial(&blocks, dm, cwd),
                denied: keys(&blocks),
                shown: keys(&blocks[..blocks.len().min(SHOWN_BLOCKS)]),
            };
        }
    }
    let mut advice: Vec<_> = records.iter().filter(|g| !seen.contains(&g.key)).collect();
    advice.sort_by_key(|g| !g.tier.blocks());
    advice.truncate(SHOWN_ADVICE);
    if advice.is_empty() {
        return Verdict::Pass;
    }
    Verdict::Advise { text: related(&advice), shown: keys(&advice) }
}

pub fn run(call: &NormalizedHookEvent, target: &CallTarget, cwd: &str, ctx: &Context, commit: &Commit) -> Result<Answer, Failure> {
    let project = project_id(cwd);
    let Some(store) = Store::open(&ctx.decision_db(&project))? else {
        return Ok(Answer::Pass);
    };
    let at = super::paths::absolute(cwd);
    let records = scoped(&store, &Scopes::new(target, &at, &repo_root(&at), &project))?;
    if records.is_empty() {
        return Ok(Answer::Pass);
    }
    let dm = ctx.dm_cli();
    let Some(session) = &call.session else {
        return Ok(match decide(&records, None, &HashSet::new(), &dm, cwd) {
            Verdict::Advise { text, .. } => Answer::context(text),
            Verdict::Pass | Verdict::Deny { .. } => Answer::Pass,
        });
    };
    let (own, parents) = match &call.agent {
        Some(agent) => (format!("{}.{}", session.as_str(), agent.as_str()), vec![session.as_str()]),
        None => (session.as_str().to_owned(), call.parents.iter().map(|id| id.as_str()).collect()),
    };
    // 판정부터 저장까지 잠근다. 함께 온 호출이 같은 기록으로 두 번 막지 않는다. JS 훅과 같은 잠금 파일을 쓴다.
    let mut state = SessionState::lock(&ctx.state, &project, &own, &parents)?;
    let seen = state.seen()?;
    let verdict = decide(&records, Some(&state.denied()?), &seen.keys(), &dm, cwd);
    let (shown, denied, answer) = match verdict {
        Verdict::Pass => return Ok(Answer::Pass),
        Verdict::Deny { reason, denied, shown } => (shown, denied, Answer::Deny(reason)),
        Verdict::Advise { text, shown } => (shown, Vec::new(), Answer::context(text)),
    };
    commit.begin()?;
    // 적지 못한 채 막으면 같은 기록으로 끝없이 막는다. 적지 못하면 오류로 끝나 막지 않는다.
    state.record(&project, Seen::extend(seen, shown), &denied)?;
    Ok(answer)
}

/// 세션 시작 목록에 쓸 활성 기록과 등급.
pub fn graded(store: &Store) -> Result<Vec<(Record, Tier)>, Failure> {
    let grader = Grader::new(store);
    let mut all = Vec::new();
    for record in store.active()? {
        let tier = grader.tier(&record)?;
        all.push((record, tier));
    }
    Ok(all)
}
