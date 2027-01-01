//! 응답 쓰기: 상태 줄과 헤더, 그리고 멈춘 상대를 끝없이 기다리지 않는 쓰기.
use super::server::ApiResult;
use serde_json::json;
use std::{
    io::{self, Write},
    net::TcpStream,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

pub(super) const JSON: &str = "application/json; charset=utf-8";
/// 상대가 한 바이트도 받지 않을 때 끊기까지의 시간.
const STALL: Duration = Duration::from_secs(10);
/// 조금씩만 받는 상대도 응답 하나를 이보다 오래 붙잡지 못한다. 이벤트 스트림에는 걸지 않는다.
const RESPONSE: Duration = Duration::from_secs(60);
/// 서버를 끌 때 보내던 응답을 마칠 시간.
const GRACE: Duration = Duration::from_secs(1);
/// 한 번에 건네는 크기. 운영체제가 응답을 통째로 받아 두면 상대가 멈춘 것을 알 수 없다.
const CHUNK: usize = 64 * 1024;

/// 막힌 쓰기에서도 종료 신호와 기한을 보는 소켓. 쓰는 동안만 소켓을 논블로킹으로 둔다.
///
/// 블로킹 쓰기의 제한 시간은 쓰지 않는다. Windows 는 시간이 지난 쓰기가 몇 바이트를 보냈는지 알려 주지 않아 이어 쓸 수 없다.
pub(super) struct Outbox<'a> {
    stream: &'a TcpStream,
    stop: &'a AtomicBool,
    deadline: Option<Instant>,
    /// 종료 신호를 처음 본 뒤에 정해진다.
    last_call: Option<Instant>,
}

impl<'a> Outbox<'a> {
    /// 이벤트 스트림. 언제까지 열어 둘지는 정하지 않는다.
    pub fn stream(stream: &'a TcpStream, stop: &'a AtomicBool) -> io::Result<Self> {
        Self::open(stream, stop, None)
    }

    /// 한 번에 끝나는 응답.
    pub fn response(stream: &'a TcpStream, stop: &'a AtomicBool) -> io::Result<Self> {
        Self::open(stream, stop, Some(Instant::now() + RESPONSE))
    }

    fn open(stream: &'a TcpStream, stop: &'a AtomicBool, deadline: Option<Instant>) -> io::Result<Self> {
        stream.set_nonblocking(true)?;
        Ok(Self { stream, stop, deadline, last_call: None })
    }

    fn expired(&mut self, begun: Instant) -> bool {
        let now = Instant::now();
        if self.stop.load(Ordering::SeqCst) && now >= *self.last_call.get_or_insert(now + GRACE) {
            return true;
        }
        now.duration_since(begun) >= STALL || self.deadline.is_some_and(|deadline| now >= deadline)
    }
}

impl Write for Outbox<'_> {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        let begun = Instant::now();
        let mut pause = Duration::from_millis(1);
        loop {
            if self.expired(begun) {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "the client did not take the response in time"));
            }
            match (&mut &*self.stream).write(&buffer[..buffer.len().min(CHUNK)]) {
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(pause);
                    pause = (pause * 2).min(Duration::from_millis(20));
                }
                done => return done,
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for Outbox<'_> {
    fn drop(&mut self) {
        let _ = self.stream.set_nonblocking(false);
    }
}

#[derive(Clone, Debug)]
pub struct Response {
    pub(super) status: u16,
    content_type: String,
    headers: Vec<(&'static str, String)>,
    body: Vec<u8>,
}

impl Response {
    pub fn ok(data: impl serde::Serialize) -> ApiResult<Self> {
        let body = serde_json::to_vec(&json!({ "ok": true, "data": serde_json::to_value(data)? }))?;
        Ok(Self::bytes(JSON, body))
    }

    pub fn bytes(content_type: impl Into<String>, body: Vec<u8>) -> Self {
        Self { status: 200, content_type: content_type.into(), headers: Vec::new(), body }
    }

    pub fn header(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.headers.push((name, value.into()));
        self
    }

    /// `head_only` 면 본문을 보내지 않는다. `Content-Length` 는 같은 `GET` 이 보낼 크기 그대로다(RFC 9110 9.3.2).
    pub(super) fn write(&self, mut out: impl Write, head_only: bool) -> io::Result<()> {
        let mut head = format!(
            "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n",
            self.status, reason(self.status), self.content_type, self.body.len()
        );
        for (name, value) in &self.headers {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        head.push_str("\r\n");
        out.write_all(head.as_bytes())?;
        if !head_only {
            out.write_all(&self.body)?;
        }
        out.flush()
    }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        409 => "Conflict",
        411 => "Length Required",
        413 => "Payload Too Large",
        422 => "Unprocessable Content",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    }
}
