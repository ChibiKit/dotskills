// 뼈대: 시험이 컴파일되도록 공개 모양만 둔다. 동작은 dual-track 과제 ds01 에서 구현한다.
use chrono::{DateTime, Utc};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Debug, Clone, PartialEq)]
pub enum When {
    Kind(String),
    Stage(String),
    PathGlob(String),
    PromptWords(Vec<String>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum How {
    Inject,
    SpecSection,
    GateCheck,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Trigger {
    pub when: When,
    pub how: How,
    pub target: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Skill {
    pub source: String,
    pub hosts: BTreeMap<String, String>,
    pub required: bool,
    pub triggers: Vec<Trigger>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Project {
    pub root: String,
    pub tools: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LocalEntry {
    pub name: String,
    pub scope: String,
    pub started: DateTime<Utc>,
    pub expires: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Warning {
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Active {
    pub core: Vec<String>,
    pub official: Vec<String>,
    pub base_hooks: Vec<String>,
    pub host_builtin: Vec<String>,
    pub projects: BTreeMap<String, Project>,
    pub skills: BTreeMap<String, Skill>,
    pub local: Vec<LocalEntry>,
    pub warnings: Vec<Warning>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ActiveError {
    pub code: &'static str,
    pub message: String,
}

impl ActiveError {
    pub fn code(&self) -> &'static str {
        self.code
    }
}

impl std::fmt::Display for ActiveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ActiveError {}

impl Active {
    pub fn enabled(&self) -> BTreeSet<String> {
        self.core
            .iter()
            .chain(&self.official)
            .cloned()
            .chain(self.local.iter().map(|e| e.name.clone()))
            .collect()
    }
}

pub fn load(repo: &Path, local: Option<&Path>, now: DateTime<Utc>) -> Result<Active, ActiveError> {
    let bytes = std::fs::read(repo.join("active.json")).map_err(|e| error("io", e.to_string()))?;
    let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
    let node: JsonNode =
        serde_json::from_slice(bytes).map_err(|e| error("parse", e.to_string()))?;
    let value = node.into_value(0, false)?;
    let root = object(&value)?;
    keys(
        root,
        &[
            "core",
            "official",
            "base_hooks",
            "host_builtin",
            "projects",
            "skills",
        ],
    )?;
    let mut active = Active {
        core: list(required(root, "core")?)?,
        official: list(required(root, "official")?)?,
        base_hooks: list(required(root, "base_hooks")?)?,
        host_builtin: list(required(root, "host_builtin")?)?,
        projects: BTreeMap::new(),
        skills: BTreeMap::new(),
        local: Vec::new(),
        warnings: Vec::new(),
    };
    for (name, value) in object(required(root, "projects")?)? {
        let p = object(value)?;
        keys(p, &["root", "tools"])?;
        let tools = match p.get("tools") {
            Some(v) => object(v)?
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
            None => BTreeMap::new(),
        };
        active.projects.insert(
            name.clone(),
            Project {
                root: string(required(p, "root")?)?.to_owned(),
                tools,
            },
        );
    }
    for (name, value) in object(required(root, "skills")?)? {
        let s = object(value)?;
        keys(s, &["source", "hosts", "required", "triggers"])?;
        let source = string(required(s, "source")?)?;
        if source.is_empty() {
            return Err(error("parse", "empty source"));
        }
        let host_obj = object(required(s, "hosts")?)?;
        if host_obj.is_empty() {
            return Err(error("bad-host", "hosts is empty"));
        }
        let mut hosts = BTreeMap::new();
        for (host, method) in host_obj {
            if !["claude", "codex"].contains(&host.as_str()) {
                return Err(error("bad-host", host));
            }
            let method = method
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| error("bad-host", host))?;
            hosts.insert(host.clone(), method.to_owned());
        }
        let required_flag = match s.get("required") {
            Some(v) => v
                .as_bool()
                .ok_or_else(|| error("parse", "required must be bool"))?,
            None => false,
        };
        let triggers = match s.get("triggers") {
            Some(v) => array(v)?
                .iter()
                .map(parse_trigger)
                .collect::<Result<Vec<_>, _>>()?,
            None => Vec::new(),
        };
        active.skills.insert(
            name.clone(),
            Skill {
                source: source.to_owned(),
                hosts,
                required: required_flag,
                triggers,
            },
        );
    }
    for skill in active.skills.values() {
        for trigger in &skill.triggers {
            if let Some(target) = &trigger.target {
                if !active.skills.contains_key(target) {
                    return Err(error("trigger-target-missing", target));
                }
            }
        }
    }
    if let Some(path) = local {
        merge_local(&mut active, path, now);
    }
    Ok(active)
}

type Map = serde_json::Map<String, serde_json::Value>;
fn error(code: &'static str, message: impl Into<String>) -> ActiveError {
    ActiveError {
        code,
        message: message.into(),
    }
}
fn object(v: &serde_json::Value) -> Result<&Map, ActiveError> {
    v.as_object()
        .ok_or_else(|| error("parse", "expected object"))
}
fn array(v: &serde_json::Value) -> Result<&Vec<serde_json::Value>, ActiveError> {
    v.as_array().ok_or_else(|| error("parse", "expected array"))
}
fn string(v: &serde_json::Value) -> Result<&str, ActiveError> {
    v.as_str().ok_or_else(|| error("parse", "expected string"))
}
fn required<'a>(m: &'a Map, key: &str) -> Result<&'a serde_json::Value, ActiveError> {
    m.get(key).ok_or_else(|| error("missing-key", key))
}
fn keys(m: &Map, allowed: &[&str]) -> Result<(), ActiveError> {
    for key in m.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(error("unknown-key", key));
        }
    }
    Ok(())
}
fn list(v: &serde_json::Value) -> Result<Vec<String>, ActiveError> {
    let mut seen = BTreeSet::new();
    let mut result = Vec::new();
    for item in array(v)? {
        let s = string(item)?.to_owned();
        if !seen.insert(s.clone()) {
            return Err(error("duplicate-entry", s));
        }
        result.push(s);
    }
    Ok(result)
}
fn parse_trigger(v: &serde_json::Value) -> Result<Trigger, ActiveError> {
    let t = object(v)?;
    keys(t, &["when", "how", "target"])?;
    let bad = || error("bad-trigger", "invalid trigger");
    let w = required(t, "when")?.as_object().ok_or_else(bad)?;
    if w.len() != 1 {
        return Err(bad());
    }
    let (kind, value) = w.iter().next().ok_or_else(bad)?;
    let nonempty = || {
        value
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .ok_or_else(bad)
    };
    let when = match kind.as_str() {
        "kind" => {
            let s = nonempty()?;
            if ![
                "feature", "copy", "qa", "release", "desktop", "rust", "infra", "small",
            ]
            .contains(&s.as_str())
            {
                return Err(bad());
            }
            When::Kind(s)
        }
        "stage" => When::Stage(nonempty()?),
        "path_glob" => When::PathGlob(nonempty()?),
        "prompt_words" => {
            let a = value.as_array().ok_or_else(bad)?;
            if a.is_empty() {
                return Err(bad());
            }
            When::PromptWords(
                a.iter()
                    .map(|v| {
                        v.as_str()
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned)
                            .ok_or_else(bad)
                    })
                    .collect::<Result<_, _>>()?,
            )
        }
        _ => return Err(bad()),
    };
    let how = match required(t, "how")?.as_str() {
        Some("inject") => How::Inject,
        Some("spec-section") => How::SpecSection,
        Some("gate-check") => How::GateCheck,
        _ => return Err(bad()),
    };
    let target = t.get("target").map(string).transpose()?.map(str::to_owned);
    Ok(Trigger { when, how, target })
}

// Retain object members until duplicates can be checked, including nested objects.
enum JsonNode {
    Scalar(serde_json::Value),
    Array(Vec<JsonNode>),
    Object(Vec<(String, JsonNode)>),
}
impl<'de> serde::Deserialize<'de> for JsonNode {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Visitor;
        impl<'de> serde::de::Visitor<'de> for Visitor {
            type Value = JsonNode;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a JSON value")
            }
            fn visit_bool<E: serde::de::Error>(self, v: bool) -> Result<JsonNode, E> {
                Ok(JsonNode::Scalar(v.into()))
            }
            fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<JsonNode, E> {
                Ok(JsonNode::Scalar(v.into()))
            }
            fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<JsonNode, E> {
                Ok(JsonNode::Scalar(v.into()))
            }
            fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<JsonNode, E> {
                Ok(JsonNode::Scalar(serde_json::json!(v)))
            }
            fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<JsonNode, E> {
                Ok(JsonNode::Scalar(v.into()))
            }
            fn visit_string<E: serde::de::Error>(self, v: String) -> Result<JsonNode, E> {
                Ok(JsonNode::Scalar(v.into()))
            }
            fn visit_unit<E: serde::de::Error>(self) -> Result<JsonNode, E> {
                Ok(JsonNode::Scalar(serde_json::Value::Null))
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut a: A,
            ) -> Result<JsonNode, A::Error> {
                let mut v = Vec::new();
                while let Some(x) = a.next_element()? {
                    v.push(x);
                }
                Ok(JsonNode::Array(v))
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut a: A,
            ) -> Result<JsonNode, A::Error> {
                let mut v = Vec::new();
                while let Some(x) = a.next_entry()? {
                    v.push(x);
                }
                Ok(JsonNode::Object(v))
            }
        }
        d.deserialize_any(Visitor)
    }
}
impl JsonNode {
    fn into_value(self, depth: usize, skills: bool) -> Result<serde_json::Value, ActiveError> {
        match self {
            Self::Scalar(v) => Ok(v),
            Self::Array(a) => Ok(serde_json::Value::Array(
                a.into_iter()
                    .map(|v| v.into_value(depth + 1, false))
                    .collect::<Result<_, _>>()?,
            )),
            Self::Object(items) => {
                let mut map = Map::new();
                for (key, value) in items {
                    if map.contains_key(&key) {
                        return Err(error(
                            if skills {
                                "duplicate-skill"
                            } else {
                                "duplicate-key"
                            },
                            key,
                        ));
                    }
                    let child_is_skills = depth == 0 && key == "skills";
                    map.insert(key, value.into_value(depth + 1, child_is_skills)?);
                }
                Ok(serde_json::Value::Object(map))
            }
        }
    }
}

fn merge_local(active: &mut Active, path: &Path, now: DateTime<Utc>) {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
        Err(_) => {
            warn(active, "local-corrupt");
            return;
        }
    };
    let parsed = serde_json::from_slice::<JsonNode>(&bytes)
        .ok()
        .and_then(|node| node.into_value(0, false).ok());
    let entries = parsed
        .as_ref()
        .and_then(|v| v.as_object())
        .filter(|o| o.len() == 1)
        .and_then(|o| o.get("entries"))
        .and_then(|v| v.as_array());
    let Some(entries) = entries else {
        warn(active, "local-corrupt");
        return;
    };
    for value in entries {
        let Some(entry) = local_entry(value) else {
            warn(active, "local-bad-entry");
            continue;
        };
        if !active.skills.contains_key(&entry.name)
            && !active.core.contains(&entry.name)
            && !active.official.contains(&entry.name)
        {
            warn(active, "local-unknown-name");
            continue;
        }
        if entry.scope != "session"
            && entry
                .scope
                .strip_prefix("task:")
                .is_none_or(|s| s.is_empty())
        {
            warn(active, "local-bad-scope");
            continue;
        }
        if entry.started > now {
            warn(active, "local-future-dated");
            continue;
        }
        if entry.expires.is_some_and(|t| t <= now) {
            continue;
        }
        active.local.push(entry);
    }
}
fn warn(active: &mut Active, code: &str) {
    active.warnings.push(Warning {
        code: code.to_owned(),
        message: code.to_owned(),
    });
}
fn local_entry(v: &serde_json::Value) -> Option<LocalEntry> {
    let o = v.as_object()?;
    if o.keys()
        .any(|k| !["name", "scope", "started", "expires"].contains(&k.as_str()))
    {
        return None;
    }
    let timestamp = |v: &serde_json::Value| {
        DateTime::parse_from_rfc3339(v.as_str()?)
            .ok()
            .map(|t| t.with_timezone(&Utc))
    };
    Some(LocalEntry {
        name: o.get("name")?.as_str()?.to_owned(),
        scope: o.get("scope")?.as_str()?.to_owned(),
        started: timestamp(o.get("started")?)?,
        expires: match o.get("expires") {
            Some(v) => Some(timestamp(v)?),
            None => None,
        },
    })
}
