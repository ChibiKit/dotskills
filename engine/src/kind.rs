// 뼈대: 공개 모양만 둔다. 동작은 dual-track 과제 ds04 에서 구현한다.
// CHECKLIST.md 의 항목 파서(plugins/project-journal/scripts/checklist.mjs 의 parseChecklist 와 같은 규칙)와 `kind`.

/// 항목 종류. 문자열 표기는 소문자 여덟 개로 고정이다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Kind {
    Feature,
    Copy,
    Qa,
    Release,
    Desktop,
    Rust,
    Infra,
    Small,
}

impl Kind {
    pub const ALL: [Kind; 8] = [
        Kind::Feature,
        Kind::Copy,
        Kind::Qa,
        Kind::Release,
        Kind::Desktop,
        Kind::Rust,
        Kind::Infra,
        Kind::Small,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Feature => "feature",
            Self::Copy => "copy",
            Self::Qa => "qa",
            Self::Release => "release",
            Self::Desktop => "desktop",
            Self::Rust => "rust",
            Self::Infra => "infra",
            Self::Small => "small",
        }
    }

    /// 앞뒤 공백을 떼고 대소문자를 무시해 읽는다. 여덟 값이 아니면 None(빈 문자열 포함).
    pub fn parse(s: &str) -> Option<Kind> {
        Self::ALL
            .into_iter()
            .find(|k| k.as_str() == js_trim(s).to_lowercase())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Todo,
    Doing,
    Done,
    Blocked,
}

/// `kind` 를 읽을 때 생기는 경고. 코드는 `kind-missing`·`kind-invalid`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KindWarning {
    /// 속성에 `kind` 가 없다(옛 항목).
    Missing,
    /// `kind` 값이 여덟 개가 아니다(값을 그대로 담는다).
    Invalid(String),
}

impl KindWarning {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Missing => "kind-missing",
            Self::Invalid(_) => "kind-invalid",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChecklistItem {
    /// 파일에서 몇 번째 줄(0부터)인가.
    pub index: usize,
    pub status: Status,
    pub id: String,
    pub title: String,
    /// ` — ` 뒤 속성들, 파일 순서·중복 그대로.
    pub attrs: Vec<(String, String)>,
    pub after: Vec<String>,
    pub section: Option<String>,
    /// 읽은 종류. 없거나 이상하면 `Small`.
    pub kind: Kind,
    pub kind_warning: Option<KindWarning>,
}

impl ChecklistItem {
    /// 같은 키가 여럿이면 마지막 값.
    pub fn attr(&self, key: &str) -> Option<&str> {
        self.attrs
            .iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }
    /// `urgency: P0~P3` → 0~3, 없거나 모르는 값이면 2.
    pub fn urgency(&self) -> u8 {
        match self
            .attr("urgency")
            .map(|s| js_trim(s).to_ascii_uppercase())
            .as_deref()
        {
            Some("P0") => 0,
            Some("P1") => 1,
            Some("P3") => 3,
            _ => 2,
        }
    }
    /// project-journal 의 `renderItem` 과 같은 한 줄: `- [<표식>] <ID> <제목> — k: v, k: v`. 같은 키는 첫 위치에 마지막 값으로 합친다.
    pub fn render(&self) -> String {
        let mark = match self.status {
            Status::Todo => ' ',
            Status::Doing => '~',
            Status::Done => 'x',
            Status::Blocked => '!',
        };
        let mut out = format!("- [{mark}] {} {}", self.id, self.title);
        let mut attrs: Vec<(&str, &str)> = Vec::new();
        for (k, v) in &self.attrs {
            if let Some(pair) = attrs.iter_mut().find(|(key, _)| *key == k) {
                pair.1 = v;
            } else {
                attrs.push((k, v));
            }
        }
        if !attrs.is_empty() {
            out.push_str(" — ");
            out.push_str(
                &attrs
                    .iter()
                    .map(|(k, v)| format!("{k}: {v}"))
                    .collect::<Vec<_>>()
                    .join(", "),
            );
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Checklist {
    pub bom: bool,
    /// 파일에 `\r\n` 이 하나라도 있으면 `"\r\n"`, 아니면 `"\n"`.
    pub eol: String,
    pub title: Option<String>,
    pub goal: Option<String>,
    pub updated: Option<String>,
    pub items: Vec<ChecklistItem>,
}

/// 어떤 입력에도 패닉하지 않는다.
pub fn parse_checklist(text: &str) -> Checklist {
    let bom = text.starts_with('\u{feff}');
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut out = Checklist {
        bom,
        eol: if text.contains("\r\n") { "\r\n" } else { "\n" }.into(),
        title: None,
        goal: None,
        updated: None,
        items: Vec::new(),
    };
    let mut section: Option<String> = None;
    let mut fence = false;
    for (index, raw) in text.split_inclusive('\n').enumerate() {
        let line = if let Some(s) = raw.strip_suffix('\n') {
            s.strip_suffix('\r').unwrap_or(s)
        } else {
            raw
        };
        let leading = line.trim_start_matches(js_space);
        if leading.starts_with("```") || leading.starts_with("~~~") {
            fence = !fence;
            continue;
        }
        if fence {
            continue;
        }
        if let Some(name) = heading(line, "## ") {
            section = Some(name.to_string());
            continue;
        }
        if section.is_none() {
            if let (true, Some(name)) = (out.title.is_none(), heading(line, "# ")) {
                out.title = Some(name.to_string());
                continue;
            }
            if let (true, Some(v)) = (out.goal.is_none(), line.strip_prefix("목표:")) {
                out.goal = Some(js_trim(v).to_string());
                continue;
            }
            if let (true, Some(v)) = (out.updated.is_none(), line.strip_prefix("갱신:")) {
                out.updated = Some(js_trim(v).to_string());
                continue;
            }
        }
        let Some((status, id, body)) = item_line(line) else {
            continue;
        };
        let mut title = body.to_string();
        let mut attrs = Vec::new();
        if let Some((left, right)) = first_separator(body) {
            if let Some(a) = parse_attrs(right) {
                title = left.to_string();
                attrs = a;
            } else if let Some((before, a)) = right
                .rsplit_once(" — ")
                .and_then(|(before, last)| parse_attrs(last).map(|a| (before, a)))
            {
                title = format!("{left} — {before}");
                attrs = a;
            }
        }
        let value = attrs
            .iter()
            .rev()
            .find(|(k, _)| k == "kind")
            .map(|(_, v)| js_trim(v));
        let (kind, kind_warning) = match value {
            None => (Kind::Small, Some(KindWarning::Missing)),
            Some(v) => match Kind::parse(v) {
                Some(k) => (k, None),
                None => (Kind::Small, Some(KindWarning::Invalid(v.to_string()))),
            },
        };
        let after = attrs
            .iter()
            .rev()
            .find(|(k, _)| k == "after")
            .map(|(_, v)| {
                v.split('+')
                    .map(js_trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        out.items.push(ChecklistItem {
            index,
            status,
            id: id.to_string(),
            title,
            attrs,
            after,
            section: section.clone(),
            kind,
            kind_warning,
        });
    }
    out
}

/// 진행 중(`~`) 항목 하나를 고른다. 없으면 None. 규칙은 명세 표(urgency → 기다리는 항목 수 → 파일 순서).
pub fn pick_active_item(c: &Checklist) -> Option<&ChecklistItem> {
    let mut counts = std::collections::HashMap::<&str, usize>::new();
    for item in &c.items {
        if item.status != Status::Done {
            let mut seen = std::collections::HashSet::new();
            for id in &item.after {
                if seen.insert(id) {
                    *counts.entry(id).or_default() += 1;
                }
            }
        }
    }
    c.items
        .iter()
        .filter(|i| i.status == Status::Doing)
        .min_by_key(|i| {
            (
                i.urgency(),
                std::cmp::Reverse(*counts.get(i.id.as_str()).unwrap_or(&0)),
                i.index,
            )
        })
}

fn js_space(c: char) -> bool {
    c.is_whitespace() && c != '\u{85}' || c == '\u{feff}'
}
fn js_trim(s: &str) -> &str {
    s.trim_matches(js_space)
}
fn heading<'a>(line: &'a str, prefix: &str) -> Option<&'a str> {
    let raw = line.strip_prefix(prefix)?;
    let rest = raw.trim_start_matches(' ');
    if rest.is_empty() && !raw.is_empty() {
        return Some(&raw[..1]);
    }
    if rest.is_empty() || rest.contains(['\r', '\u{2028}', '\u{2029}']) {
        return None;
    }
    let trimmed = rest.trim_end_matches(js_space);
    if trimmed.is_empty() {
        rest.chars().next().map(|c| &rest[..c.len_utf8()])
    } else {
        Some(trimmed)
    }
}
fn item_line(line: &str) -> Option<(Status, &str, &str)> {
    if line.contains(['\r', '\u{2028}', '\u{2029}']) {
        return None;
    }
    let tail = line.strip_prefix("- [")?;
    let status = match tail.as_bytes().first()? {
        b' ' => Status::Todo,
        b'~' => Status::Doing,
        b'x' => Status::Done,
        b'!' => Status::Blocked,
        _ => return None,
    };
    let tail = tail.get(1..)?.strip_prefix("] ")?;
    let (id, body) = tail.split_once(' ')?;
    let suffix_start = id.bytes().position(|b| b.is_ascii_lowercase()).unwrap_or(id.len());
    let (base, suffix) = id.split_at(suffix_start);
    if base.len() < 2
        || !base.as_bytes()[0].is_ascii_uppercase()
        || !base.as_bytes().last()?.is_ascii_digit()
        || !base
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        || !suffix.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        || body.is_empty()
    {
        return None;
    }
    Some((status, id, body))
}
fn first_separator(body: &str) -> Option<(&str, &str)> {
    for (i, _) in body.match_indices(" — ") {
        let end = i + " — ".len();
        if i > 0 && end < body.len() {
            return Some((&body[..i], &body[end..]));
        }
    }
    None
}
fn parse_attrs(s: &str) -> Option<Vec<(String, String)>> {
    let mut out: Vec<(String, String)> = Vec::new();
    for piece in s.split(", ") {
        let pair = piece.split_once(':').and_then(|(key, rest)| {
            let mut b = key.bytes();
            if !b.next().is_some_and(|x| x.is_ascii_lowercase())
                || !b
                    .all(|x| x.is_ascii_lowercase() || x.is_ascii_digit() || x == b'_' || x == b'-')
            {
                return None;
            }
            if rest.is_empty() {
                Some((key, ""))
            } else {
                rest.strip_prefix(' ').map(|v| (key, v))
            }
        });
        if let Some((k, v)) = pair {
            out.push((k.into(), v.into()));
        } else if let Some((_, v)) = out.last_mut() {
            v.push_str(", ");
            v.push_str(piece);
        } else {
            return None;
        }
    }
    Some(out)
}
