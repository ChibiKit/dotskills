//! 실시간 전달. `events` 테이블이 원본이고 `EventBus` 는 "새 이벤트가 있다" 는 신호만 보낸다.
use super::{
    api::Hub,
    reply::Response,
    request::Request,
    server::{bad, ApiResult},
    types::Event,
};
use std::{
    io::{self, Write},
    sync::{Condvar, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

const BATCH: u32 = 256;
/// 위치를 밝히지 않은 구독자에게 먼저 보내는 최근 이벤트 수.
const RECENT: i64 = 256;

/// 구독을 시작하는 위치.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cursor {
    /// 이 번호 뒤를 빠짐없이.
    After(i64),
    /// 밝히지 않았다. 쌓인 기록 전부가 아니라 최근 것부터 보낸다. 처음부터 모두 받으려면 `sinceSeq=0` 을 적는다.
    Recent,
}

pub fn list(hub: &Hub, request: &Request) -> ApiResult<Response> {
    let seq = request.query_int("sinceSeq", 0, 0..=i64::MAX)?;
    let limit = request.query_int("limit", 100, 1..=1000)?;
    Response::ok(hub.store()?.events_since(seq, limit as u32)?)
}

#[derive(Default)]
struct BusState {
    latest: i64,
    closed: bool,
}

#[derive(Default)]
pub struct EventBus {
    state: Mutex<BusState>,
    changed: Condvar,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Wake {
    Advanced,
    TimedOut,
    Closed,
}

impl EventBus {
    fn lock(&self) -> MutexGuard<'_, BusState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn notify(&self, seq: i64) {
        let mut state = self.lock();
        state.latest = state.latest.max(seq);
        self.changed.notify_all();
    }

    pub fn close(&self) {
        self.lock().closed = true;
        self.changed.notify_all();
    }

    pub fn wait(&self, after: i64, timeout: Duration) -> Wake {
        let (state, _) = self
            .changed
            .wait_timeout_while(self.lock(), timeout, |state| !state.closed && state.latest <= after)
            .unwrap_or_else(PoisonError::into_inner);
        if state.closed {
            Wake::Closed
        } else if state.latest > after {
            Wake::Advanced
        } else {
            Wake::TimedOut
        }
    }
}

/// 재연결한 브라우저는 URL 은 그대로 두고 `Last-Event-ID` 로 마지막 위치를 알린다. 더 뒤쪽을 쓴다.
pub fn cursor(request: &Request) -> ApiResult<Cursor> {
    let since = request.query("sinceSeq").map(|_| request.query_int("sinceSeq", 0, 0..=i64::MAX)).transpose()?;
    let last = request.headers("last-event-id").next().filter(|id| !id.is_empty());
    let last = last.map(|id| id.parse().map_err(|_| bad("Last-Event-ID must be an integer"))).transpose()?;
    Ok(since.max(last).map_or(Cursor::Recent, Cursor::After))
}

/// `head_only`(`HEAD`)면 머리만 보내고 끝낸다.
pub fn stream(hub: &Hub, from: Cursor, mut out: impl Write, head_only: bool) -> io::Result<()> {
    let store = hub.store().map_err(io::Error::other)?;
    let mut last = match from {
        Cursor::After(seq) => seq,
        Cursor::Recent => store.latest_event_seq().map_err(io::Error::other)?.saturating_sub(RECENT),
    };
    out.write_all(
        b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\nX-Accel-Buffering: no\r\nX-Content-Type-Options: nosniff\r\n\r\n",
    )?;
    if head_only {
        return Ok(());
    }
    let mut written = Instant::now();
    loop {
        let events = store.events_since(last, BATCH).map_err(io::Error::other)?;
        let full = events.len() == BATCH as usize;
        for event in events {
            out.write_all(frame(&event)?.as_bytes())?;
            last = event.seq;
            written = Instant::now();
        }
        if written.elapsed() >= hub.heartbeat {
            out.write_all(b": heartbeat\n\n")?;
            written = Instant::now();
        }
        out.flush()?;
        let wait = if full { Duration::ZERO } else { hub.poll.min(hub.heartbeat.saturating_sub(written.elapsed())) };
        match hub.bus.wait(last, wait) {
            Wake::Closed => return Ok(()),
            Wake::Advanced | Wake::TimedOut => {}
        }
    }
}

/// 이벤트 하나를 같은 내용의 두 프레임으로 적는다. `EventSource` 는 이름 붙은 프레임을 그 이름으로 듣는 쪽에만 주므로,
/// 이름 없는 프레임이 있어야 `hub event --kind` 로 정한 모르는 종류도 `onmessage` 로 빠짐없이 받는다. 둘 다 듣는 쪽은 `seq` 로 한 번만 센다.
/// `id` 는 뒤 프레임에만 둔다. 둘 사이에서 끊기면 다시 이을 때 이 이벤트부터 온다.
/// 이름으로 쓸 수 없는 종류는 이름 없는 프레임 하나에 `id` 를 함께 적는다. 종류는 `data` 안의 `kind` 로 안다.
fn frame(event: &Event) -> io::Result<String> {
    let (seq, kind, data) = (event.seq, &event.kind, serde_json::to_string(event)?);
    Ok(if can_name(kind) { format!("data: {data}\n\nid: {seq}\nevent: {kind}\ndata: {data}\n\n") } else { format!("id: {seq}\ndata: {data}\n\n") })
}

/// `EventSource` 는 `error`·`open` 을 연결 상태에, `message` 를 이름 없는 프레임에 쓴다. 같은 이름으로 보내면 연결 오류로 읽히거나 두 번 받는다.
/// 줄바꿈 같은 제어 문자는 프레임을 가른다.
fn can_name(kind: &str) -> bool {
    !matches!(kind, "" | "error" | "open" | "message") && !kind.contains(char::is_control)
}
