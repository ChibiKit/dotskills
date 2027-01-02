//! `py-allow.json` 의 `hubWorkflowGuard`. 저장과 화면은 `hub::guardrails` 가 맡고, 여기서는 이 칸의 뜻만 정한다.
use crate::hub::guardrails::Members;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const FIELD: &str = "hubWorkflowGuard";

/// 게이트마다 켜져 있는가. 적지 않은 것은 켜진 것이다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Map<String, Value>")]
pub struct Gates {
    pub issue: bool,
    pub spec: bool,
    pub freshness: bool,
    /// 명세 충돌과 경로 점유를 함께 켜고 끈다.
    pub conflict: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Map<String, Value>")]
pub struct WorkflowGuard {
    pub enabled: bool,
    pub gates: Gates,
}

impl Default for Gates {
    fn default() -> Self {
        Self { issue: true, spec: true, freshness: true, conflict: true }
    }
}

impl Default for WorkflowGuard {
    fn default() -> Self {
        Self { enabled: true, gates: Gates::default() }
    }
}

/// 화면이 보낸 값은 모든 칸이 있어야 하고 모르는 칸이 없어야 한다. 객체를 거치므로 배열이나 `null` 은 여기까지 오지 못한다.
fn take<const N: usize>(mut map: Map<String, Value>, names: [&str; N]) -> Result<[Value; N], String> {
    let found = names.map(|name| map.remove(name).unwrap_or_default());
    match (map.keys().next(), names.iter().zip(&found).find(|(_, value)| value.is_null())) {
        (Some(extra), _) => Err(format!("unknown field `{extra}` in {FIELD}")),
        (None, Some((name, _))) => Err(format!("{FIELD} needs `{name}`")),
        (None, None) => Ok(found),
    }
}

fn flag(value: &Value) -> Result<bool, String> {
    value.as_bool().ok_or_else(|| format!("{FIELD} accepts only true or false, not {value}"))
}

impl TryFrom<Map<String, Value>> for Gates {
    type Error = String;
    fn try_from(map: Map<String, Value>) -> Result<Self, String> {
        let [issue, spec, freshness, conflict] = take(map, ["issue", "spec", "freshness", "conflict"])?;
        Ok(Self { issue: flag(&issue)?, spec: flag(&spec)?, freshness: flag(&freshness)?, conflict: flag(&conflict)? })
    }
}

impl TryFrom<Map<String, Value>> for WorkflowGuard {
    type Error = String;
    fn try_from(map: Map<String, Value>) -> Result<Self, String> {
        let [enabled, gates] = take(map, ["enabled", "gates"])?;
        Ok(Self { enabled: flag(&enabled)?, gates: serde_json::from_value(gates).map_err(|e| e.to_string())? })
    }
}

/// 객체가 아니면 빈 것으로 본다.
fn object(parent: &Members, name: &str) -> Members {
    parent.raw(name).and_then(|raw| Members::parse(raw).ok()).unwrap_or_default()
}

impl WorkflowGuard {
    /// 파일의 뜻. 빠지거나 틀린 값 때문에 검사가 꺼지지 않는다.
    pub(in crate::hub) fn read(file: &Members) -> Self {
        let on = |from: &Members, name: &str| from.raw(name) != Some("false");
        let guard = object(file, FIELD);
        let gates = object(&guard, "gates");
        Self {
            enabled: on(&guard, "enabled"),
            gates: Gates {
                issue: on(&gates, "issue"),
                spec: on(&gates, "spec"),
                freshness: on(&gates, "freshness"),
                conflict: on(&gates, "conflict"),
            },
        }
    }

    /// 다섯 값만 바꾸고, 그 안의 모르는 칸은 적힌 글자 그대로 둔다.
    pub(in crate::hub) fn merge_into(self, file: &mut Members) -> serde_json::Result<()> {
        let mut guard = object(file, FIELD);
        let mut gates = object(&guard, "gates");
        let Gates { issue, spec, freshness, conflict } = self.gates;
        for (name, on) in [("issue", issue), ("spec", spec), ("freshness", freshness), ("conflict", conflict)] {
            gates.set_raw(name, on.to_string())?;
        }
        guard.set_raw("enabled", self.enabled.to_string())?;
        guard.set_raw("gates", gates.render(2))?;
        file.set_raw(FIELD, guard.render(1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn read(text: &str) -> WorkflowGuard {
        WorkflowGuard::read(&Members::parse(text).unwrap())
    }

    #[test]
    fn only_an_explicit_false_turns_a_gate_off() {
        for on in ["{}", r#"{"hubWorkflowGuard":null}"#, r#"{"hubWorkflowGuard":[]}"#, r#"{"hubWorkflowGuard":{"enabled":"false","gates":{"issue":0,"spec":null}}}"#] {
            assert_eq!(read(on), WorkflowGuard::default(), "{on}");
        }
        let guard = read(r#"{"hubWorkflowGuard":{"enabled": false,"gates":{"spec" : false}}}"#);
        assert_eq!(guard, WorkflowGuard { enabled: false, gates: Gates { spec: false, ..Gates::default() } });
    }

    #[test]
    fn the_page_must_send_every_switch_and_nothing_else() {
        let whole = json!(WorkflowGuard::default());
        assert_eq!(serde_json::from_value::<WorkflowGuard>(whole.clone()).unwrap(), WorkflowGuard::default());
        let gates = |edit: &dyn Fn(&mut Value)| {
            let mut value = whole.clone();
            edit(&mut value);
            value
        };
        for bad in [
            json!(null),
            json!([true, { "issue": true, "spec": true, "freshness": true, "conflict": true }]),
            json!({ "enabled": true }),
            gates(&|v| v["enabled"] = json!("true")),
            gates(&|v| v["gates"]["issue"] = json!(null)),
            gates(&|v| v["gates"] = json!([true, true, true, true])),
            gates(&|v| v["gates"]["isue"] = json!(true)),
            gates(&|v| v["extra"] = json!(1)),
        ] {
            assert!(serde_json::from_value::<WorkflowGuard>(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn saving_keeps_unknown_nested_members_as_written() {
        let mut file = Members::parse(r#"{"hubWorkflowGuard":{"note":1e400,"gates":{"later":"\u00e9","issue":true}},"z":1}"#).unwrap();
        let guard = WorkflowGuard { enabled: true, gates: Gates { issue: false, ..Gates::default() } };
        guard.merge_into(&mut file).unwrap();
        let text = file.to_text();
        assert!(text.contains(r#""note": 1e400"#) && text.contains(r#""later": "\u00e9""#), "{text}");
        let again = Members::parse(&text).unwrap();
        assert_eq!((WorkflowGuard::read(&again), again.to_text()), (guard, text));
    }
}
