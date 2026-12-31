//! 세션 시작에 싣는 결정 목록과 결정 충돌. `plugins/decision-memory/lib/{brief,conflicts}.mjs` 와 같은 글을 낸다.
use super::paths::{absolute, file_name, repo_root};
use super::records::{Kind, Pending, Record, Store, Tier};
use super::text::{one_line, shorten, trim};
use super::Failure;
use regex::Regex;
use std::path::Path;

const LINE_CHARS: usize = 140;
const MAX_BYTES: i64 = 2048;
const CONFLICT_ITEMS: usize = 3;
const CONFLICT_BYTES: usize = 400;

fn size(lines: &[String]) -> i64 {
    (lines.iter().map(String::len).sum::<usize>() + lines.len().saturating_sub(1)) as i64
}

/// `prefix + value + suffix` 를 `room` 바이트 안에 넣는다. 한 글자도 못 넣으면 `None`.
fn fit_line(prefix: &str, value: &str, suffix: &str, room: i64, limit: usize) -> Option<String> {
    let mut chars: Vec<char> = shorten(value, limit).chars().collect();
    let fixed = (prefix.len() + suffix.len()) as i64;
    let mut text: String = chars.iter().collect();
    while !chars.is_empty() && fixed + text.len() as i64 > room {
        chars.pop();
        let kept: String = chars.iter().collect();
        text = format!("{}…", kept.strip_suffix('…').unwrap_or(&kept));
    }
    (!chars.is_empty()).then(|| format!("{prefix}{text}{suffix}"))
}

struct Row<'a> {
    record: &'a Record,
    tier: Tier,
}

/// `heading` 아래에 들어가는 만큼의 기록. 한 건도 못 넣으면 빈 목록.
fn section(heading: &str, rows: &[&Row], room: i64, text_limit: Option<usize>) -> Vec<String> {
    let mut lines = vec![heading.to_owned()];
    for Row { record, tier } in rows {
        let left = room - size(&lines) - 1;
        let why = match tier {
            Tier::Block(why) => format!("[{why}] "),
            Tier::Advise => String::new(),
        };
        let scope = record.scope.as_deref().filter(|s| !s.is_empty());
        let scope = scope.map(|s| format!("[{}] ", shorten(s, if lines.len() > 1 { 40 } else { 12 }))).unwrap_or_default();
        let date: String = one_line(&record.ts).chars().take(10).collect();
        let text = text_limit.map_or_else(|| record.text.clone(), |limit| shorten(&record.text, limit));
        let Some(line) = fit_line(&format!("- #{} {date} {why}{scope}", record.id), &text, "", left, LINE_CHARS) else {
            break;
        };
        // 앞부분도 안 되게 잘리는 줄은 넣지 않는다. 첫 줄만은 줄여서라도 넣는다.
        if lines.len() > 1 && line.ends_with('…') && one_line(&text).chars().count() <= LINE_CHARS {
            break;
        }
        lines.push(line);
    }
    if lines.len() > 1 { lines } else { Vec::new() }
}

fn pending_section(open: &[Pending], room: i64) -> Vec<String> {
    let mut lines = vec!["### 대기 중".to_owned()];
    let omitted = |count: usize| format!("- 외 {count}건: list-pending 으로 전체 확인");
    for (i, row) in open.iter().enumerate() {
        let prefix = format!("- #{} ", row.id);
        let pid = row.pid.map(|pid| pid.to_string()).unwrap_or_default();
        let date: String = one_line(&row.opened_at).chars().take(10).collect();
        let suffix = format!(" (pid {}, 알림 {}, {date})", shorten(&pid, 20), shorten(row.notify.as_deref().unwrap_or(""), 40));
        let rest = open.len() - i - 1;
        let left = room - size(&lines) - 1 - if rest > 0 { omitted(rest).len() as i64 + 1 } else { 0 };
        let limit = 160_usize.saturating_sub(prefix.chars().count() + suffix.chars().count()).max(1);
        if let Some(line) = fit_line(&prefix, &row.command, &suffix, left, limit) {
            lines.push(line);
            continue;
        }
        let last = omitted(rest + 1);
        if size(&lines) + 1 + last.len() as i64 <= room {
            lines.push(last);
        }
        break;
    }
    if lines.len() > 1 { lines } else { Vec::new() }
}

/// 이 줄이 상한의 `1/share` 안이면 싣는다.
fn guide(text: String, share: i64) -> Vec<String> {
    if text.len() as i64 * share <= MAX_BYTES { vec![text] } else { Vec::new() }
}

pub fn decisions(store: &Store, cwd: &str, dm: &str) -> Result<String, Failure> {
    let mut open = store.open_pending()?;
    open.sort_by(|a, b| a.opened_at.cmp(&b.opened_at).then(a.id.cmp(&b.id)));
    let records = super::gate::graded(store)?;
    if open.is_empty() && records.is_empty() {
        return Ok(String::new());
    }
    let folder = file_name(&absolute(cwd)).to_lowercase();
    let here = |row: &Row| !folder.is_empty() && row.record.scope.as_deref().unwrap_or("").to_lowercase() == folder;
    let mut ranked: Vec<Row> = records.iter().map(|(record, tier)| Row { record, tier: *tier }).collect();
    ranked.sort_by(|a, b| {
        (b.tier.blocks().cmp(&a.tier.blocks()))
            .then(here(b).cmp(&here(a)))
            .then(b.record.ts.cmp(&a.record.ts))
            .then(b.record.id.cmp(&a.record.id))
    });
    let of = |kind: Kind| ranked.iter().filter(|row| row.record.kind == kind).collect::<Vec<_>>();
    let (corrections, chosen) = (of(Kind::Correction), of(Kind::Decision));
    let notice = |shown: usize| {
        if ranked.is_empty() {
            return Vec::new();
        }
        guide(format!("총 {}건(결정 {}·정정 {}) 중 {shown}건 표시", ranked.len(), chosen.len(), corrections.len()), 6)
    };
    let footer = guide(format!("검색: node \"{}\" search \"<질의>\" (번호로 전문 보기: show <번호>)", one_line(dm)), 4);

    // 실은 건수는 채운 뒤에 알 수 있다. 안내 줄의 자리를 가장 긴 숫자로 먼저 뗀다.
    let tail: i64 = footer.iter().chain(&notice(ranked.len())).map(|line| line.len() as i64 + 1).sum();
    let mut lines = vec!["## 결정 기억 (decision-memory)".to_owned()];
    let room = |lines: &[String]| MAX_BYTES - size(lines) - 1 - tail;
    let limit = if chosen.is_empty() { room(&lines) } else { room(&lines).min(MAX_BYTES / 2) };
    let correction_lines = section("### 최근 정정", &corrections, limit, None);
    if !open.is_empty() {
        // 대기 목록이 정정이나 결정의 첫 줄에 필요한 공간을 쓰지 않도록 한다.
        let first = if correction_lines.is_empty() {
            Vec::new()
        } else {
            section("### 이미 정한 결정", &chosen[..chosen.len().min(1)], room(&lines), Some(20))
        };
        let kept: i64 = [&correction_lines, &first].iter().filter(|part| !part.is_empty()).map(|part| size(part) + 1).sum();
        let waiting = pending_section(&open, room(&lines) - kept);
        lines.extend(waiting);
    }
    let mut shown = correction_lines.len().saturating_sub(1);
    lines.extend(correction_lines);
    let decision_lines = section("### 이미 정한 결정", &chosen, room(&lines), None);
    shown += decision_lines.len().saturating_sub(1);
    lines.extend(decision_lines);
    lines.extend(footer);
    lines.extend(notice(shown));
    Ok(if size(&lines) <= MAX_BYTES { trim(&lines.join("\n")).to_owned() } else { String::new() })
}

/// 글에 적힌 결정 번호. 본문의 `dm #171·#172` 와 속성 `dm: 15+172` 를 읽는다.
fn referenced(text: &str, reference: &Regex) -> Vec<i64> {
    let (mut ids, mut at) = (Vec::new(), 0);
    while let Some(found) = reference.find_at(text, at) {
        let before = text[..found.start()].chars().next_back();
        if before.is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '-')) {
            at = found.start() + 1;
            continue;
        }
        at = found.end();
        for digits in found.as_str().split(|c: char| !c.is_ascii_digit()) {
            // i64 를 넘는 번호는 기록일 수 없다.
            if let Ok(id) = digits.parse() {
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
        }
    }
    ids
}

/// 체크리스트의 끝나지 않은 항목이 가리키는 낡거나 없는 번호. 문제가 없으면 빈 글.
/// JS 는 답을 `state/decision-memory/checks/` 에 적어 두지만, 여기서는 매번 다시 견준다.
pub fn conflicts(store: &Store, cwd: &str) -> Result<String, Failure> {
    let checklist = Path::new(&repo_root(&absolute(cwd))).join("CHECKLIST.md");
    let Ok(text) = std::fs::read(checklist) else {
        return Ok(String::new());
    };
    let text = String::from_utf8_lossy(&text);
    let item = Regex::new(r"^- \[[ ~!]\] ([A-Z][A-Z0-9]*[0-9]+(?:[a-z][a-z0-9]*)?) (.+)$").expect("built-in pattern");
    let reference = r"(?i)dm(?:\s*#[0-9]+(?:\s*[+,·/]\s*#[0-9]+)*|:\s*#?[0-9]+(?:\+#?[0-9]+)*)".replace(r"\s", super::text::SPACE);
    let reference = Regex::new(&reference).expect("built-in pattern");
    let (mut fence, mut stale, mut invalid) = (false, Vec::new(), Vec::new());
    for line in text.trim_start_matches('\u{feff}').split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)) {
        let start = trim(line);
        if start.starts_with("```") || start.starts_with("~~~") {
            fence = !fence;
        }
        let Some(found) = item.captures(line).filter(|_| !fence) else {
            continue;
        };
        for id in referenced(&found[2], &reference) {
            let name = &found[1];
            match store.latest(Kind::Decision, id)? {
                None => invalid.push(format!("- {name}: dm #{id} 은 없는 결정 번호입니다. 번호를 고치십시오.")),
                Some((Kind::Decision, latest)) if latest == id => {}
                Some((Kind::Decision, latest)) => stale.push(format!(
                    "- {name}: dm #{id} 은 #{latest} 로 대체됨. 최신 결정에 맞춰 항목을 고치고 dm: {latest} 로 바꾸십시오."
                )),
                Some((Kind::Correction, latest)) => stale.push(format!(
                    "- {name}: dm #{id} 은 정정 #{latest} 로 대체됨. 정정에 맞춰 항목을 고치고 옛 번호를 지우십시오."
                )),
            }
        }
    }
    let lines: Vec<String> = stale.into_iter().chain(invalid).collect();
    if lines.is_empty() {
        return Ok(String::new());
    }
    let build = |shown: usize| {
        let mut all = vec!["## 결정 충돌".to_owned()];
        all.extend_from_slice(&lines[..shown]);
        if shown < lines.len() {
            all.push(format!("- 외 {}건: dm check 로 확인", lines.len() - shown));
        }
        all.join("\n")
    };
    let mut shown = lines.len().min(CONFLICT_ITEMS);
    while shown > 0 && build(shown).len() > CONFLICT_BYTES {
        shown -= 1;
    }
    Ok(build(shown))
}
