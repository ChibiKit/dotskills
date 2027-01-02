//! 두 경로 글롭이 같은 파일을 가리킬 수 있는지. 대소문자를 가리지 않는 파일 시스템이 있으므로 가리지 않고 견준다.
//!
//! 정확히 알 수 없을 때는 겹친다고 본다. 겹침을 놓치는 것보다 한 번 더 막는 쪽이 안전하다.

/// `is_file` 은 그 쪽의 마지막 조각이 디렉터리가 아니라는 뜻이다.
///
/// `ok[i][j]` 는 a[i..] 와 b[j..] 가 겹치는지. 표로 풀어 `**` 가 많아도 시간이 폭발하지 않는다.
pub(super) fn paths_overlap((a, a_is_file): (&[&str], bool), (b, b_is_file): (&[&str], bool)) -> bool {
    // 한쪽이 먼저 끝나면 그쪽이 다른 쪽을 품은 디렉터리다.
    let mut ok = vec![vec![true; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            let skip_a = || ok[i][j + 1] && !(b_is_file && j + 1 == b.len());
            let skip_b = || ok[i + 1][j] && !(a_is_file && i + 1 == a.len());
            ok[i][j] = match (a[i] == "**", b[j] == "**") {
                (true, true) => ok[i + 1][j] || ok[i][j + 1],
                (true, false) => ok[i + 1][j] || skip_a(),
                (false, true) => ok[i][j + 1] || skip_b(),
                (false, false) => ok[i + 1][j + 1] && segments_overlap(a[i], b[j]),
            };
        }
    }
    ok[0][0]
}

/// `.md` 같은 확장자가 있어 파일로 보이는가. `**/*.rs` 와 `README.md` 를 겹치지 않게 한다.
/// shortcut: 아직 없는 경로는 이름으로 짐작한다. 점이 든 폴더를 만들기 전에 잡으려면 끝에 `/**` 를 붙인다.
pub(super) fn looks_like_file(path: &str) -> bool {
    let last = path.rsplit('/').next().unwrap_or(path);
    last.rsplit_once('.').is_some_and(|(stem, ext)| {
        !stem.is_empty() && ext.starts_with(|c: char| c.is_ascii_alphabetic()) && ext.chars().all(|c| c.is_ascii_alphanumeric())
    })
}

/// 글자 번호의 범위들. 겹치거나 순서가 섞여 있어도 된다.
type Ranges = Vec<(u32, u32)>;

const LAST: u32 = char::MAX as u32;

#[derive(Clone)]
enum Glob {
    Star,
    /// 이 가운데 한 글자.
    One(Ranges),
}

/// 중괄호를 풀었을 때의 경우의 수. 넘으면 그 중괄호를 `*` 로 넓게 읽는다.
const MAX_READINGS: usize = 32;

fn segments_overlap(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let (a, b) = (readings(a), readings(b));
    a.iter().any(|a| b.iter().any(|b| tokens_overlap(a, b)))
}

/// 중괄호의 선택지마다 글롭 하나.
fn readings(segment: &str) -> Vec<Vec<Glob>> {
    expand(segment).unwrap_or_else(|| vec![vec![Glob::Star]])
}

// Authorization must not widen a pattern when brace expansion exceeds the budget.
fn expand(segment: &str) -> Option<Vec<Vec<Glob>>> {
    let mut out: Vec<Vec<Glob>> = vec![Vec::new()];
    let mut rest = segment;
    while let Some(c) = rest.chars().next() {
        let (options, used) = match c {
            '*' => (vec![vec![Glob::Star]], 1),
            '?' => (vec![vec![Glob::One(vec![(0, LAST)])]], 1),
            '[' => class(rest).map_or_else(|| (vec![vec![letter(c)]], 1), |(token, used)| (vec![vec![token]], used)),
            '{' => match group(rest) {
                None => (vec![vec![letter(c)]], 1),
                Some((choices, used)) => {
                    let mut options = Vec::new();
                    for choice in choices {
                        options.extend(expand(choice)?);
                        if out.len() * options.len() > MAX_READINGS { return None; }
                    }
                    if options.is_empty() { return None; }
                    (options, used)
                }
            },
            c => (vec![c.to_lowercase().map(letter).collect()], c.len_utf8()),
        };
        out = out.iter().flat_map(|head| options.iter().map(move |tail| [head.as_slice(), tail.as_slice()].concat())).collect();
        rest = &rest[used..];
    }
    Some(out)
}

/// Match a concrete Git path, never interpreting the filename as a second glob.
pub(super) fn covers(pattern: &str, file: &str) -> bool {
    let pattern = pattern.split_once("::").map_or(pattern, |(path, _)| path);
    if !pattern.contains(['*','?','[','{']) {
        let (p, f) = (pattern.to_lowercase(), file.to_lowercase());
        return p == f || f.strip_prefix(&p).is_some_and(|tail| tail.starts_with('/'));
    }
    let parts: Vec<_> = file.split('/').collect();
    let mut matched = vec![false; parts.len() + 1];
    matched[0] = true;
    for part in pattern.split('/') {
        if part == "**" {
            for i in 1..matched.len() { matched[i] |= matched[i-1]; }
        } else {
            let Some(options) = expand(part) else { return false; };
            for i in (1..matched.len()).rev() {
                matched[i] = matched[i-1] && {
                    let literal: Vec<_> = parts[i-1].to_lowercase().chars().map(letter).collect();
                    options.iter().any(|tokens| tokens_overlap(tokens, &literal))
                };
            }
            matched[0] = false;
        }
    }
    matched[parts.len()]
}

fn letter(c: char) -> Glob {
    Glob::One(vec![(c as u32, c as u32)])
}

/// `{a,b}` 의 선택지와 길이. 쉼표가 없거나 `[` 가 든 것은 도구마다 달리 읽으므로 선택지를 비워 둔다.
fn group(text: &str) -> Option<(Vec<&str>, usize)> {
    let (mut depth, mut from, mut choices) = (0, 1, Vec::new());
    for (at, c) in text.char_indices() {
        match c {
            '{' => depth += 1,
            ',' if depth == 1 => {
                choices.push(&text[from..at]);
                from = at + 1;
            }
            '}' if depth == 1 => {
                let plain = !choices.is_empty() && !text[..at].contains('[');
                choices.push(&text[from..at]);
                return Some((if plain { choices } else { Vec::new() }, at + 1));
            }
            '}' => depth -= 1,
            _ => {}
        }
    }
    None
}

/// `[a-z]`, `[!a]`, `[^a]`. 닫히지 않았으면 그냥 글자다.
fn class(text: &str) -> Option<(Glob, usize)> {
    if text.contains("[:") {
        // `[[:alpha:]]` 같은 이름은 풀지 않는다.
        return Some((Glob::Star, text.len()));
    }
    let inner = &text[1..];
    let negated = inner.starts_with(['!', '^']);
    let start = 1 + usize::from(negated);
    // 맨 앞의 `]` 는 글자다.
    let first = text[start..].chars().next()?.len_utf8();
    let end = start + first + text[start + first..].find(']')?;
    let chars: Vec<char> = text[start..end].chars().collect();
    let (mut ranges, mut at, mut unsure) = (Ranges::new(), 0, false);
    while at < chars.len() {
        let (low, high, step) = match chars.get(at + 1..at + 3) {
            Some(&['-', high]) => (chars[at], high, 3),
            _ => (chars[at], chars[at], 1),
        };
        at += step;
        // 뒤집힌 범위와, 대소문자를 글자마다 옮겨야 하는 범위는 넓게 읽는다.
        unsure |= low > high || (low != high && !high.is_ascii());
        let (low, high) = (low as u32, high as u32);
        ranges.push((low, high));
        for (from, to) in [('a', 'A'), ('A', 'a')] {
            let (first, last) = (low.max(from as u32), high.min(from as u32 + 25));
            if first <= last {
                ranges.push((first - from as u32 + to as u32, last - from as u32 + to as u32));
            }
        }
        if low == high && low > 127 {
            let c = char::from_u32(low)?;
            ranges.extend(c.to_lowercase().chain(c.to_uppercase()).map(|c| (c as u32, c as u32)));
        }
    }
    let ranges = if unsure { vec![(0, LAST)] } else if negated { complement(ranges) } else { ranges };
    Some((Glob::One(ranges), end + 1))
}

fn complement(mut ranges: Ranges) -> Ranges {
    ranges.sort_unstable();
    let (mut out, mut next) = (Ranges::new(), 0);
    for (low, high) in ranges {
        if low > next {
            out.push((next, low - 1));
        }
        next = next.max(high + 1);
    }
    if next <= LAST {
        out.push((next, LAST));
    }
    out
}

fn tokens_overlap(a: &[Glob], b: &[Glob]) -> bool {
    let mut ok = vec![vec![false; b.len() + 1]; a.len() + 1];
    for i in (0..=a.len()).rev() {
        for j in (0..=b.len()).rev() {
            ok[i][j] = match (a.get(i), b.get(j)) {
                (None, None) => true,
                (Some(Glob::Star), y) => ok[i + 1][j] || (y.is_some() && ok[i][j + 1]),
                (x, Some(Glob::Star)) => ok[i][j + 1] || (x.is_some() && ok[i + 1][j]),
                (Some(Glob::One(x)), Some(Glob::One(y))) => {
                    ok[i + 1][j + 1] && x.iter().any(|(low, high)| y.iter().any(|(from, to)| low <= to && from <= high))
                }
                (None, Some(Glob::One(_))) | (Some(Glob::One(_)), None) => false,
            };
        }
    }
    ok[0][0]
}
