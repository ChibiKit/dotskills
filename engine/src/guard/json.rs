//! 중복 키까지 한 번에 살피는 JSON 읽기. `serde_json::Value` 는 중복 키를 조용히 덮으므로, 같은 글을 읽는 동안 함께 기록한다.
use serde::de::{Deserialize, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Number, Value};

/// 읽은 값과 처음 만난 중복 키. 바깥 객체의 중복이 안쪽보다 먼저이고, 같은 깊이에서는 앞에 적힌 것이 먼저다.
pub(super) struct Checked {
    pub value: Value,
    pub duplicate_key: Option<String>,
}

/// 앞의 BOM 을 떼고 한 번 읽는다. 문법 오류는 중복 키보다 먼저다.
pub(super) fn parse(text: &str) -> serde_json::Result<Checked> {
    serde_json::from_str(text.trim_start_matches('\u{feff}'))
}

impl From<Value> for Checked {
    fn from(value: Value) -> Self {
        Checked { value, duplicate_key: None }
    }
}

impl<'de> Deserialize<'de> for Checked {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct CheckedVisitor;
        impl<'de> Visitor<'de> for CheckedVisitor {
            type Value = Checked;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("any valid JSON value") }
            fn visit_bool<E: Error>(self, v: bool) -> Result<Checked, E> { Ok(Value::Bool(v).into()) }
            fn visit_i64<E: Error>(self, v: i64) -> Result<Checked, E> { Ok(Value::from(v).into()) }
            fn visit_u64<E: Error>(self, v: u64) -> Result<Checked, E> { Ok(Value::from(v).into()) }
            fn visit_f64<E: Error>(self, v: f64) -> Result<Checked, E> { Ok(Number::from_f64(v).map_or(Value::Null, Value::Number).into()) }
            fn visit_str<E: Error>(self, v: &str) -> Result<Checked, E> { Ok(Value::from(v).into()) }
            fn visit_string<E: Error>(self, v: String) -> Result<Checked, E> { Ok(Value::String(v).into()) }
            fn visit_unit<E: Error>(self) -> Result<Checked, E> { Ok(Value::Null.into()) }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Checked, A::Error> {
                let (mut items, mut duplicate_key) = (Vec::new(), None);
                while let Some(item) = seq.next_element::<Checked>()? {
                    duplicate_key = duplicate_key.or(item.duplicate_key);
                    items.push(item.value);
                }
                Ok(Checked { value: Value::Array(items), duplicate_key })
            }
            fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Checked, A::Error> {
                let (mut map, mut own, mut inner) = (Map::new(), None, None);
                while let Some((key, item)) = entries.next_entry::<String, Checked>()? {
                    if own.is_none() && map.contains_key(&key) { own = Some(key.clone()); }
                    inner = inner.or(item.duplicate_key);
                    map.insert(key, item.value);
                }
                Ok(Checked { value: Value::Object(map), duplicate_key: own.or(inner) })
            }
        }
        d.deserialize_any(CheckedVisitor)
    }
}
