//! 같은 요청의 재전송: `Idempotency-Key` 가 같은 만들기 요청은 한 번만 실행하고 처음의 답을 다시 준다.
use super::{
    reply::Response,
    request::Request,
    server::{bad, ApiResult},
};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    sync::{Mutex, PoisonError},
};

const HEADER: &str = "Idempotency-Key";
const MAX_KEY: usize = 255;
/// shortcut: 최근 키만 메모리에 둔다. 서버를 다시 켜거나 그보다 많은 키가 지나가면 잊는다. 재시작을 넘겨 지켜야 하면 데이터베이스 표로 옮긴다.
const REMEMBERED: usize = 256;

struct Answer {
    key: String,
    /// 경로와 본문. 키를 다른 요청에 다시 쓴 것을 알아낸다.
    request: [u8; 32],
    response: Response,
}

#[derive(Default)]
pub struct Replays(Mutex<VecDeque<Answer>>);

impl Replays {
    /// 키가 없으면 그냥 실행한다. 거절된 요청은 기억하지 않으므로 같은 키로 다시 보낼 수 있다.
    ///
    /// 실행하는 동안 잠금을 쥔다. 거의 동시에 온 두 번째 요청은 첫 답을 기다렸다가 그것을 받는다.
    pub fn once(&self, request: &Request, work: impl FnOnce() -> ApiResult<Response>) -> ApiResult<Response> {
        let mut keys = request.headers(HEADER);
        let Some(key) = keys.next() else { return work() };
        if keys.next().is_some() || key.is_empty() || key.len() > MAX_KEY {
            return Err(bad(format!("send one {HEADER} of 1 to {MAX_KEY} bytes")));
        }
        let print = fingerprint(request);
        let mut answers = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(answer) = answers.iter().find(|answer| answer.key == key) {
            return if answer.request == print { Ok(answer.response.clone()) } else { Err(bad(format!("this {HEADER} was used for a different request"))) };
        }
        let response = work()?;
        if answers.len() == REMEMBERED {
            answers.pop_front();
        }
        answers.push_back(Answer { key: key.to_owned(), request: print, response: response.clone() });
        Ok(response)
    }
}

fn fingerprint(request: &Request) -> [u8; 32] {
    let mut hash = Sha256::new();
    for segment in &request.segments {
        hash.update((segment.len() as u64).to_le_bytes());
        hash.update(segment);
    }
    hash.update(u64::MAX.to_le_bytes());
    hash.update(&request.body);
    hash.finalize().into()
}
