//! 같은 요청의 재전송: `Idempotency-Key` 가 같은 만들기 요청은 한 번만 실행하고 처음의 답을 다시 준다.
//!
//! 답은 그 쓰기와 같은 트랜잭션으로 데이터베이스에 남긴다. 서버를 다시 켜거나 같은 파일을 연 다른 서버로 보내도 한 번만 만든다.
use super::{
    request::Request,
    server::{bad, ApiResult},
    sql::timestamp,
    store::HubStore,
    types::HubResult,
};
use chrono::{Duration, SecondsFormat, Utc};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const HEADER: &str = "Idempotency-Key";
const MAX_KEY: usize = 255;
/// 답을 남겨 두는 기간. 이보다 늦은 재전송은 새 요청이다.
const KEPT_DAYS: i64 = 7;

/// 키와, 경로와 본문의 해시. 해시로 키를 다른 요청에 다시 쓴 것을 알아낸다.
pub struct Ticket {
    key: String,
    request: String,
}

/// 키를 단 요청의 결과.
#[must_use]
pub enum Once {
    /// 이번에 만들었거나 전에 만든 답.
    Answer(Value),
    /// 이 키로 다른 요청을 이미 처리했다.
    KeyTaken,
}

impl Ticket {
    /// 키를 달지 않은 요청은 `None` 이다.
    pub fn of(request: &Request) -> ApiResult<Option<Self>> {
        let mut keys = request.headers(HEADER);
        let Some(key) = keys.next() else { return Ok(None) };
        if keys.next().is_some() || key.is_empty() || key.len() > MAX_KEY {
            return Err(bad(format!("send one {HEADER} of 1 to {MAX_KEY} bytes")));
        }
        Ok(Some(Self { key: key.to_owned(), request: fingerprint(request) }))
    }

    pub fn taken() -> super::server::ApiError {
        bad(format!("this {HEADER} was used for a different request"))
    }
}

impl HubStore {
    /// 거절된 요청은 기억하지 않으므로 같은 키로 다시 보낼 수 있다. 답을 남기지 못하면 만든 것도 되돌린다.
    ///
    /// 쓰기 잠금을 먼저 쥔다. 거의 동시에 온 두 번째 요청은 어느 서버로 왔든 첫 답을 기다렸다가 그것을 받는다.
    pub fn once<T: Serialize>(&mut self, ticket: &Ticket, work: impl FnOnce(&mut Self) -> HubResult<T>) -> HubResult<Once> {
        self.together(|store| {
            // A pooled connection can outlive a schema change by another connection.
            store.conn.execute_batch(super::schema::IDEMPOTENCY)?;
            // 찾기 전에 지워야 기한이 지난 답이 다음 쓰기까지 살아남지 않는다.
            let old = (Utc::now() - Duration::days(KEPT_DAYS)).to_rfc3339_opts(SecondsFormat::Millis, true);
            store.conn.execute("DELETE FROM idempotency WHERE created_at<?1", [old])?;
            let sql = "SELECT request,answer_json FROM idempotency WHERE key=?1";
            let known = store.conn.query_row(sql, [&ticket.key], |r| Ok((r.get::<_, String>(0)?, super::sql::from_text(r, "answer_json")?))).optional()?;
            if let Some((request, answer)) = known {
                return Ok(if request == ticket.request { Once::Answer(answer) } else { Once::KeyTaken });
            }
            let answer = json!(work(store)?);
            store.conn.execute(
                "INSERT INTO idempotency(key,request,answer_json,created_at) VALUES(?1,?2,?3,?4)",
                params![ticket.key, ticket.request, answer.to_string(), timestamp(None)?],
            )?;
            Ok(Once::Answer(answer))
        })
    }
}

fn fingerprint(request: &Request) -> String {
    let mut hash = Sha256::new();
    for segment in &request.segments {
        hash.update((segment.len() as u64).to_le_bytes());
        hash.update(segment);
    }
    hash.update(u64::MAX.to_le_bytes());
    hash.update(&request.body);
    format!("{:x}", hash.finalize())
}
