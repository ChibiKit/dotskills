//! `schemas/config.v1.json` 하나로 설정을 검사한다. JS 쪽(`scripts/dotskills-config.mjs`)도 같은 파일을 쓴다.
//! 그 스키마가 쓰는 키워드만 알며, 모르는 키워드는 조용히 넘기지 않고 오류로 돌려준다.
use regex::Regex;
use serde_json::Value;

const SCHEMA: &str = include_str!("../../../schemas/config.v1.json");

/// 문제 목록. 비어 있으면 유효하다.
pub(super) fn validate(value: &Value) -> Vec<String> {
    if let Some(version) = value.get("version").and_then(Value::as_u64) {
        if version > 1 {
            return vec![format!(
                "config.version: 이 판이 모르는 상위 버전({version})입니다. dotskills 를 올려 주십시오"
            )];
        }
    }
    let root: Value = match serde_json::from_str(SCHEMA) {
        Ok(root) => root,
        Err(e) => return vec![format!("스키마를 읽을 수 없습니다: {e}")],
    };
    let mut errors = Vec::new();
    check(&root, value, "config", &root, &mut errors);
    absolute_paths(value, "config", &mut errors);
    errors
}

fn passes(schema: &Value, value: &Value, at: &str, root: &Value) -> bool {
    let mut found = Vec::new();
    check(schema, value, at, root, &mut found);
    found.is_empty()
}

fn has_type(name: &str, value: &Value) -> bool {
    match name {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        // JSON 의 3.0 도 정수다(JS 의 Number.isInteger 와 같다).
        "integer" => value.as_f64().is_some_and(|n| n.fract() == 0.0),
        _ => false,
    }
}

fn check(schema: &Value, value: &Value, at: &str, root: &Value, errors: &mut Vec<String>) {
    let Some(rules) = schema.as_object() else {
        errors.push(format!("{at}: 스키마가 객체가 아닙니다"));
        return;
    };
    if let Some(kind) = rules.get("type").and_then(Value::as_str) {
        if !has_type(kind, value) {
            errors.push(format!("{at}: {kind} 형식이어야 합니다"));
            return;
        }
    }
    let limit = |rule: &Value| rule.as_u64().unwrap_or(u64::MAX);
    for (key, rule) in rules {
        let failure = match key.as_str() {
            "$schema" | "$defs" | "title" | "description" | "default" | "then" | "type" => None,
            "$ref" => {
                let target = rule
                    .as_str()
                    .and_then(|r| r.strip_prefix('#'))
                    .and_then(|pointer| root.pointer(pointer));
                match target {
                    Some(target) => {
                        check(target, value, at, root, errors);
                        None
                    }
                    None => Some("스키마 참조를 찾을 수 없습니다"),
                }
            }
            "const" => (value != rule).then_some("허용하지 않는 값입니다"),
            "enum" => (!rule.as_array().is_some_and(|items| items.contains(value)))
                .then_some("허용하지 않는 값입니다"),
            "pattern" => match (rule.as_str().map(Regex::new), value.as_str()) {
                (_, None) => None,
                (Some(Ok(pattern)), Some(text)) => {
                    (!pattern.is_match(text)).then_some("허용하지 않는 형식입니다")
                }
                _ => Some("스키마의 정규식이 잘못됐습니다"),
            },
            "minLength" => value
                .as_str()
                .is_some_and(|s| (s.encode_utf16().count() as u64) < limit(rule))
                .then_some("비어 있습니다"),
            "minimum" => value
                .as_f64()
                .zip(rule.as_f64())
                .is_some_and(|(n, least)| n < least)
                .then_some("값이 너무 작습니다"),
            "minItems" => value
                .as_array()
                .is_some_and(|items| (items.len() as u64) < limit(rule))
                .then_some("항목이 부족합니다"),
            "items" => {
                for (i, item) in value.as_array().into_iter().flatten().enumerate() {
                    check(rule, item, &format!("{at}[{i}]"), root, errors);
                }
                None
            }
            "required" => {
                let missing = value.as_object().is_some_and(|object| {
                    rule.as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .any(|name| !object.contains_key(name))
                });
                missing.then_some("필요한 항목이 없습니다")
            }
            "properties" => {
                for (name, sub) in rule.as_object().into_iter().flatten() {
                    if let Some(item) = value.get(name) {
                        check(sub, item, &format!("{at}.{name}"), root, errors);
                    }
                }
                None
            }
            "additionalProperties" => {
                let known = rules.get("properties");
                for (name, item) in value.as_object().into_iter().flatten() {
                    if known.is_some_and(|known| known.get(name).is_some()) {
                        continue;
                    }
                    let at = format!("{at}.{name}");
                    if rule == &Value::Bool(false) {
                        errors.push(format!("{at}: 알 수 없는 항목입니다"));
                    } else {
                        check(rule, item, &at, root, errors);
                    }
                }
                None
            }
            "oneOf" => {
                let matched = rule
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|sub| passes(sub, value, at, root))
                    .count();
                (matched != 1).then_some("정확히 하나의 형태여야 합니다")
            }
            "if" => {
                if let Some(then) = rules.get("then").filter(|_| passes(rule, value, at, root)) {
                    check(then, value, at, root, errors);
                }
                None
            }
            _ => Some("스키마 키워드를 지원하지 않습니다"),
        };
        if let Some(message) = failure {
            errors.push(format!("{at}: {message}"));
        }
    }
}

fn is_absolute(text: &str) -> bool {
    let bytes = text.as_bytes();
    text.starts_with(['/', '\\', '~'])
        || text.starts_with("file:")
        || (bytes.len() > 1 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
}

/// 시크릿 형식은 저장·설치 때 JS 쪽이 거부한다. 여기서는 삭제 판단에 쓰일 수 있는 절대경로만 막는다.
fn absolute_paths(value: &Value, at: &str, errors: &mut Vec<String>) {
    match value {
        Value::String(text) if is_absolute(text) => {
            errors.push(format!("{at}: 절대경로는 넣을 수 없습니다"));
        }
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                absolute_paths(item, &format!("{at}[{i}]"), errors);
            }
        }
        Value::Object(object) => {
            for (name, item) in object {
                if is_absolute(name) {
                    errors.push(format!("{at}: 키에 절대경로는 넣을 수 없습니다"));
                }
                absolute_paths(item, &format!("{at}.{name}"), errors);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::Path};

    #[test]
    fn shared_vectors_match_the_js_validator() {
        let file =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/config-vectors.json");
        let spec: Value = serde_json::from_str(&fs::read_to_string(file).unwrap()).unwrap();
        let vectors = spec["vectors"].as_array().unwrap();
        assert!(!vectors.is_empty());
        for vector in vectors {
            // 시크릿 검사는 JS 쪽(저장·설치)에만 있다.
            if vector["only"] == "js" {
                continue;
            }
            let errors = validate(&vector["config"]);
            assert_eq!(
                errors.is_empty(),
                vector["valid"].as_bool().unwrap(),
                "{}: {errors:?}",
                vector["name"]
            );
        }
    }
}
