//! 이벤트가 빠짐없이 전해지는지 본다. 브라우저의 `EventSource` 가 프레임을 나누는 규칙을 그대로 흉내 낸다.
use super::hub_server::Server;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader},
    net::TcpStream,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

/// 브라우저가 내보내는 것 하나. `onmessage` 는 `name` 이 `message` 인 것만 받는다.
#[derive(Debug)]
struct Message {
    name: String,
    last_id: String,
    data: Value,
}

/// WHATWG HTML 의 이벤트 스트림 해석: `event` 가 없으면 `message`, `id` 가 없으면 앞의 값이 남고, `data` 가 없으면 내보내지 않는다.
struct EventSource {
    reader: BufReader<TcpStream>,
    last_id: String,
    /// `id:` 줄이 나온 차례.
    ids: Vec<i64>,
}

impl EventSource {
    fn open(server: &Server, query: &str) -> Self {
        Self { reader: server.subscribe(query, ""), last_id: String::new(), ids: Vec::new() }
    }

    fn next(&mut self) -> Message {
        let (mut name, mut data) = (String::new(), String::new());
        loop {
            let mut line = String::new();
            assert!(self.reader.read_line(&mut line).unwrap() > 0, "stream closed");
            let line = line.trim_end_matches('\n');
            if line.is_empty() {
                if data.is_empty() {
                    name.clear();
                    continue;
                }
                let name = if name.is_empty() { "message".into() } else { name };
                return Message { name, last_id: self.last_id.clone(), data: serde_json::from_str(&data).unwrap() };
            }
            match line.split_once(": ") {
                Some(("event", value)) => name = value.into(),
                Some(("data", value)) => data.push_str(value),
                Some(("id", value)) => {
                    self.last_id = value.into();
                    self.ids.push(value.parse().unwrap());
                }
                _ => {}
            }
        }
    }

    /// `seq` 의 이름 붙은 프레임까지 모은다.
    fn through(&mut self, seq: i64) -> Vec<Message> {
        let mut all = Vec::new();
        loop {
            let message = self.next();
            let done = message.name != "message" && message.data["seq"] == seq;
            all.push(message);
            if done {
                return all;
            }
        }
    }
}

fn seqs<'a>(messages: impl IntoIterator<Item = &'a Message>) -> Vec<i64> {
    messages.into_iter().map(|message| message.data["seq"].as_i64().unwrap()).collect()
}

#[test]
fn a_custom_kind_reaches_a_browser_even_when_it_is_the_last_event() {
    let server = Server::new();
    let mut page = EventSource::open(&server, "?sinceSeq=0");
    server.issue("first");
    let begun = Instant::now();
    // 다른 프로세스(명령줄)가 쓴다. 뒤따르는 이벤트는 없다.
    server.cli(&["event", "--agent", "QA", "--kind", "ci.report", "--summary", "custom tail"]);
    let all = page.through(2);
    assert!(begun.elapsed() < Duration::from_secs(3), "{:?}", begun.elapsed());

    // 이름을 모르는 화면은 onmessage 로 받는다. 내용은 목록 API 와 같다.
    let unnamed: Vec<&Message> = all.iter().filter(|message| message.name == "message").collect();
    assert_eq!(seqs(unnamed.iter().copied()), [1, 2]);
    assert_eq!(unnamed[1].data, server.get("/api/events?sinceSeq=1").data()[0]);
    assert_eq!((&unnamed[1].data["kind"], &unnamed[1].data["summary"]), (&json!("ci.report"), &json!("custom tail")));
    // 이름으로 듣던 쪽은 전과 같이 한 번씩 받는다.
    let named: Vec<(&str, &str)> = all.iter().filter(|message| message.name != "message").map(|message| (message.name.as_str(), message.last_id.as_str())).collect();
    assert_eq!(named, [("issue.created", "1"), ("ci.report", "2")]);
    assert_eq!(page.ids, [1, 2], "이벤트마다 id 는 한 번만 적는다");
}

#[test]
fn a_cut_between_the_two_frames_loses_nothing() {
    let server = Server::new();
    server.cli(&["event", "--agent", "QA", "--kind", "ci.report", "--summary", "s"]);
    // id 는 두 번째 프레임에만 있다. 사이에서 끊긴 브라우저는 앞의 id 로 다시 잇고 둘 다 받는다.
    let mut page = EventSource::open(&server, "?sinceSeq=0");
    let first = page.next();
    assert_eq!((first.name.as_str(), first.last_id.as_str()), ("message", ""));
    let second = page.next();
    assert_eq!((second.name.as_str(), second.last_id.as_str(), &second.data), ("ci.report", "1", &first.data));
}

/// 여러 줄 요약과 사용자 정의 종류를 섞은 이벤트 `total` 건.
fn fill(server: &Server, total: i64) {
    let db = server.db();
    db.execute_batch("BEGIN").unwrap();
    for n in 1..=total {
        let kind = if n % 7 == 0 { "ci.step" } else { "agent.log" };
        let sql = "INSERT INTO events(agent,kind,summary,payload_json,created_at) VALUES('qa',?1,?2,'{}','t')";
        db.execute(sql, [kind, &format!("line {n}\nsecond")]).unwrap();
    }
    db.execute_batch("COMMIT").unwrap();
}

#[test]
fn reading_the_gap_page_by_page_is_complete_and_ordered() {
    const TOTAL: i64 = 525;
    let server = Server::new();
    fill(&server, TOTAL);
    let page = |since: i64, limit: &str| -> Vec<i64> {
        let list = server.get(&format!("/api/events?sinceSeq={since}{limit}")).data();
        list.as_array().unwrap().iter().map(|event| event["seq"].as_i64().unwrap()).collect()
    };
    // `sinceSeq` 는 빼고 센다. 한 쪽은 언제나 바로 다음 번호부터 빈틈없이 이어진다.
    for limit in [1, 99, 100, 256, 1000] {
        let (mut last, mut seen) = (0, Vec::new());
        loop {
            let got = page(last, &format!("&limit={limit}"));
            assert!(got.len() <= limit);
            let full = got.len() == limit;
            last = got.last().copied().unwrap_or(last);
            seen.extend(got);
            if !full {
                break;
            }
        }
        assert_eq!(seen, (1..=TOTAL).collect::<Vec<_>>(), "limit={limit}");
    }
    assert_eq!(page(0, ""), (1..=100).collect::<Vec<_>>(), "기본은 오래된 것부터 100건");
    assert_eq!(page(TOTAL - 1, ""), [TOTAL]);
    for beyond in [TOTAL, TOTAL + 1, i64::MAX] {
        assert!(page(beyond, "").is_empty(), "{beyond}");
    }
    // 실패한 쪽을 같은 자리에서 다시 물으면 같은 답이 온다.
    assert_eq!((page(260, "&limit=5"), page(260, "&limit=5")), ((261..=265).collect(), (261..=265).collect()));
    for query in ["sinceSeq=-1", "sinceSeq=x", "sinceSeq=1.5", "sinceSeq=9223372036854775808", "limit=0", "limit=-1", "limit=1001", "limit=x"] {
        server.get(&format!("/api/events?{query}")).fails(400, "bad_request");
    }
}

#[test]
fn a_stream_resumed_anywhere_gives_both_kinds_of_listeners_every_event() {
    const TOTAL: i64 = 525;
    let server = Server::new();
    fill(&server, TOTAL);
    for since in [0, 256, 269, TOTAL - 1] {
        let mut source = EventSource::open(&server, &format!("?sinceSeq={since}"));
        let all = source.through(TOTAL);
        let expected: Vec<i64> = (since + 1..=TOTAL).collect();
        assert_eq!(source.ids, expected);
        assert_eq!(seqs(all.iter().filter(|message| message.name != "message")), expected, "named, since {since}");
        assert_eq!(seqs(all.iter().filter(|message| message.name == "message")), expected, "onmessage, since {since}");
    }
}

#[test]
fn events_written_while_reading_the_gap_are_neither_skipped_nor_reordered() {
    const WRITERS: usize = 4;
    const EACH: usize = 15;
    let server = Arc::new(Server::new());
    let writers: Vec<_> = (0..WRITERS)
        .map(|n| {
            let server = Arc::clone(&server);
            thread::spawn(move || (0..EACH).for_each(|i| drop(server.issue(&format!("{n}-{i}")))))
        })
        .collect();
    let (mut seen, mut last) = (Vec::new(), 0);
    let deadline = Instant::now() + Duration::from_secs(60);
    while seen.len() < WRITERS * EACH {
        assert!(Instant::now() < deadline, "{seen:?}");
        for event in server.get(&format!("/api/events?sinceSeq={last}&limit=7")).data().as_array().unwrap() {
            last = event["seq"].as_i64().unwrap();
            seen.push(last);
        }
    }
    writers.into_iter().for_each(|writer| writer.join().unwrap());
    assert_eq!(seen, (1..=(WRITERS * EACH) as i64).collect::<Vec<_>>());
}

/// `EventSource` 는 `error`·`open`·`message` 를 연결 상태와 기본 통로로 쓴다. 그 이름으로 보내면 화면이 연결을 끊거나 같은 이벤트를 두 번 받는다.
#[test]
fn a_kind_the_browser_cannot_listen_for_comes_once_without_a_name() {
    let server = Server::new();
    for kind in ["error", "open", "message"] {
        server.cli(&["event", "--agent", "qa", "--kind", kind, "--summary", "tail"]);
    }
    let odd = ["ci\nreport", "error\r", "\u{7}", ""];
    for kind in odd {
        let sql = "INSERT INTO events(agent,kind,summary,payload_json,created_at) VALUES('qa',?1,'s','{}','t')";
        server.db().execute(sql, [kind]).unwrap();
    }
    server.cli(&["event", "--agent", "qa", "--kind", "ci.report", "--summary", "end"]);

    let mut page = EventSource::open(&server, "?sinceSeq=0");
    let all = page.through(8);
    let (plain, paired) = all.split_at(all.len() - 2);
    let found: Vec<_> = plain.iter().map(|message| (message.name.as_str(), message.last_id.as_str(), message.data["kind"].as_str().unwrap())).collect();
    let expected = ["error", "open", "message"].into_iter().chain(odd).zip(["1", "2", "3", "4", "5", "6", "7"]);
    assert_eq!(found, expected.map(|(kind, id)| ("message", id, kind)).collect::<Vec<_>>());
    assert_eq!((paired[0].name.as_str(), paired[1].name.as_str()), ("message", "ci.report"), "다른 종류는 전과 같이 두 번 적는다");
    assert_eq!(page.ids, [1, 2, 3, 4, 5, 6, 7, 8]);
}
