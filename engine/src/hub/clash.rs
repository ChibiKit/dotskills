//! 규칙 충돌을 설명하는 글. 저장은 한 줄 글로 하고, 내보낼 때 다시 나눠 화면이 제 언어로 쓰게 한다.
//! v2.0.0 이 남긴 충돌과 이벤트도 같은 꼴이라 옮기지 않아도 나뉜다.
use super::types::*;
use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleClash {
    pub source_text: String,
    pub rule_kind: NodeKind,
    pub rule_id: NodeId,
    pub rule_text: String,
}

const VERB: &str = "\" contradicts ";

impl fmt::Display for RuleClash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "\"{}{VERB}{} {} \"{}\"", self.source_text, self.rule_kind, self.rule_id, self.rule_text)
    }
}

impl RuleClash {
    /// `Display` 를 거꾸로 읽는다. 손으로 쓴 글처럼 꼴이 다르면 `None`.
    pub fn parse(summary: &str) -> Option<Self> {
        let inner = summary.strip_prefix('"')?.strip_suffix('"')?;
        inner.match_indices(VERB).find_map(|(at, verb)| {
            let (kind, rest) = inner[at + verb.len()..].split_once(' ')?;
            let (id, rule_text) = rest.split_once(" \"")?;
            Some(Self {
                source_text: inner[..at].into(),
                rule_kind: kind.parse().ok()?,
                rule_id: id.parse().ok()?,
                rule_text: rule_text.into(),
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_summary_reads_back_as_the_same_clash() {
        for (source, rule) in [("a: b", "c"), ("say \"hi\"", "\"quoted\""), ("x\" contradicts y", "z"), ("", ""), ("한국어\n둘째 줄", "規則")] {
            let clash = RuleClash {
                source_text: source.into(),
                rule_kind: NodeKind::Invariant,
                rule_id: NodeId::from_number(7),
                rule_text: rule.into(),
            };
            assert_eq!(RuleClash::parse(&clash.to_string()), Some(clash));
        }
    }

    #[test]
    fn other_text_is_left_alone() {
        for text in ["", "\"", "note", "\"a\" contradicts Rule NODE-1 \"b\"", "\"a\" contradicts Invariant SPEC-1 \"b\"", "\"a\" contradicts Invariant NODE-1"] {
            assert_eq!(RuleClash::parse(text), None, "{text}");
        }
    }
}
