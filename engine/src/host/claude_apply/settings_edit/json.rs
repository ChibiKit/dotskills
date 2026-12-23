use std::collections::HashSet;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind { Object, Array, String, True, False, Other }
pub struct Node {
    pub kind: Kind,
    pub start: usize,
    pub value_start: usize,
    pub end: usize,
    pub key: Option<Vec<u16>>,
    pub text: Vec<u16>,
    pub children: Vec<usize>,
}
impl Node {
    pub fn string(&self) -> String { String::from_utf16_lossy(&self.text) }
}
struct Frame { id: usize, state: u8, keys: HashSet<Vec<u16>>, key: Option<Vec<u16>>, start: usize }
fn ws(b: &[u8], i: &mut usize) { while *i < b.len() && matches!(b[*i], b' ' | b'\t' | b'\r' | b'\n') { *i += 1; } }
fn string(b: &[u8], i: &mut usize) -> Result<Vec<u16>, ()> {
    if b.get(*i) != Some(&b'"') { return Err(()); }
    *i += 1;
    let mut out = Vec::new();
    let mut start = *i;
    loop {
        let c = *b.get(*i).ok_or(())?;
        if c == b'"' || c == b'\\' || c < 32 {
            let s = std::str::from_utf8(&b[start..*i]).map_err(|_| ())?;
            out.extend(s.encode_utf16());
            if c == b'"' { *i += 1; return Ok(out); }
            if c < 32 { return Err(()); }
            *i += 1;
            let esc = *b.get(*i).ok_or(())?; *i += 1;
            match esc {
                b'"' | b'\\' | b'/' => out.push(esc as u16),
                b'b' => out.push(8), b'f' => out.push(12), b'n' => out.push(10), b'r' => out.push(13), b't' => out.push(9),
                b'u' => {
                    let mut n = 0u16;
                    for _ in 0..4 { let c = *b.get(*i).ok_or(())?; *i += 1; n = n * 16 + (c as char).to_digit(16).ok_or(())? as u16; }
                    out.push(n);
                }
                _ => return Err(()),
            }
            start = *i;
        } else { *i += 1; }
    }
}
fn number(b: &[u8], i: &mut usize) -> Result<(), ()> {
    if b.get(*i) == Some(&b'-') { *i += 1; }
    match b.get(*i) { Some(b'0') => *i += 1, Some(b'1'..=b'9') => { *i += 1; while b.get(*i).is_some_and(u8::is_ascii_digit) { *i += 1; } }, _ => return Err(()) }
    if b.get(*i) == Some(&b'.') { *i += 1; let s = *i; while b.get(*i).is_some_and(u8::is_ascii_digit) { *i += 1; } if *i == s { return Err(()); } }
    if matches!(b.get(*i), Some(b'e' | b'E')) { *i += 1; if matches!(b.get(*i), Some(b'+' | b'-')) { *i += 1; } let s = *i; while b.get(*i).is_some_and(u8::is_ascii_digit) { *i += 1; } if *i == s { return Err(()); } }
    Ok(())
}
fn value(b: &[u8], i: &mut usize, nodes: &mut Vec<Node>, key: Option<Vec<u16>>, start: usize) -> Result<Option<Frame>, ()> {
    let value_start = *i;
    let c = *b.get(*i).ok_or(())?;
    let mut text = Vec::new();
    let kind = match c {
        b'{' => { *i += 1; Kind::Object }, b'[' => { *i += 1; Kind::Array },
        b'"' => { text = string(b, i)?; Kind::String },
        b't' if b.get(*i..*i+4) == Some(b"true") => { *i += 4; Kind::True },
        b'f' if b.get(*i..*i+5) == Some(b"false") => { *i += 5; Kind::False },
        b'n' if b.get(*i..*i+4) == Some(b"null") => { *i += 4; Kind::Other },
        b'-' | b'0'..=b'9' => { number(b, i)?; Kind::Other }, _ => return Err(()),
    };
    let id = nodes.len(); nodes.push(Node { kind, start, value_start, end: *i, key, text, children: Vec::new() });
    Ok(if matches!(kind, Kind::Object | Kind::Array) { Some(Frame { id, state: 0, keys: HashSet::new(), key: None, start: 0 }) } else { None })
}
pub fn parse(b: &[u8]) -> Result<Vec<Node>, ()> {
    std::str::from_utf8(b).map_err(|_| ())?;
    let mut i = if b.starts_with(&[0xef, 0xbb, 0xbf]) { 3 } else { 0 };
    ws(b, &mut i); let start = i; let mut nodes = Vec::new();
    let mut stack = Vec::new();
    if let Some(f) = value(b, &mut i, &mut nodes, None, start)? { stack.push(f); }
    while let Some(frame) = stack.last_mut() {
        ws(b, &mut i);
        let object = nodes[frame.id].kind == Kind::Object;
        let close = if object { b'}' } else { b']' };
        if frame.state == 0 || frame.state == 3 {
            if b.get(i) == Some(&close) && frame.state == 0 { i += 1; nodes[frame.id].end = i; stack.pop(); continue; }
            if object {
                frame.start = i; let key = string(b, &mut i)?;
                if !frame.keys.insert(key.clone()) { return Err(()); }
                frame.key = Some(key); ws(b, &mut i); if b.get(i) != Some(&b':') { return Err(()); } i += 1; ws(b, &mut i);
            } else { frame.start = i; }
            let parent = frame.id; let start = frame.start; let key = frame.key.take(); frame.state = 1;
            let child = nodes.len(); let next = value(b, &mut i, &mut nodes, key, start)?;
            nodes[parent].children.push(child);
            if let Some(f) = next { stack.push(f); }
        } else if b.get(i) == Some(&close) {
            i += 1; nodes[frame.id].end = i; stack.pop();
        } else if b.get(i) == Some(&b',') { i += 1; frame.state = 3; }
        else { return Err(()); }
    }
    ws(b, &mut i); if i != b.len() { return Err(()); } Ok(nodes)
}
