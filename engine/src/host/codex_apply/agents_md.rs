use crate::host::claude_apply::ApplyError;

const BEGIN: &str = "<!-- dotskills:begin humanize-codex -->";
const END: &str = "<!-- dotskills:end humanize-codex -->";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentsPlan {
    pub new_bytes: Option<Vec<u8>>,
}

fn error(code: &'static str) -> ApplyError {
    ApplyError { code, message: code.to_owned() }
}

fn update_fence(fence: &mut Option<(u8, usize)>, content: &str) {
    let indent = content.bytes().take_while(|&c| c == b' ').count();
    if indent <= 3 {
        let tail = &content.as_bytes()[indent..];
        if let Some(&ch @ (b'`' | b'~')) = tail.first() {
            let count = tail.iter().take_while(|&&c| c == ch).count();
            if count >= 3 {
                match *fence {
                    None => *fence = Some((ch, count)),
                    Some((open, n)) if open == ch && count >= n && tail[count..].iter().all(|&c| c == b' ' || c == b'\t') => *fence = None,
                    _ => {}
                }
            }
        }
    }
}

pub fn plan_agents_block(bytes: Option<&[u8]>, text: &str) -> Result<AgentsPlan, ApplyError> {
    if text.trim().is_empty() || text.contains('\0') || text.contains(BEGIN) || text.contains(END) {
        return Err(error("agents-input"));
    }
    let mut text_fence = None;
    for line in text.split_inclusive('\n') {
        let content = line.strip_suffix('\n').unwrap_or(line);
        let content = if line.ends_with('\n') { content.strip_suffix('\r').unwrap_or(content) } else { content };
        update_fence(&mut text_fence, content);
    }
    if text_fence.is_some() { return Err(error("agents-input")); }
    let bytes = bytes.unwrap_or_default();
    let original = std::str::from_utf8(bytes).map_err(|_| error("agents-encoding"))?;
    if original.contains('\0') { return Err(error("agents-encoding")); }
    let source = original.strip_prefix('\u{feff}').unwrap_or(original);
    let offset = original.len() - source.len();
    let mut markers = Vec::new();
    let mut fence: Option<(u8, usize)> = None;
    let mut pos = offset;
    for line in source.split_inclusive('\n') {
        let content = line.strip_suffix('\n').unwrap_or(line);
        let content = if line.ends_with('\n') { content.strip_suffix('\r').unwrap_or(content) } else { content };
        let trimmed = content.trim_matches([' ', '\t']);
        if trimmed == BEGIN || trimmed == END {
            if fence.is_some() { return Err(error("agents-markers")); }
            markers.push((trimmed == BEGIN, pos, pos + line.len()));
        }
        update_fence(&mut fence, content);
        pos += line.len();
    }
    let (before, after) = match markers.as_slice() {
        [] if fence.is_none() => (source.as_bytes(), &[][..]),
        [(true, _, start), (false, end, _)] if start <= end => {
            (&bytes[offset..*start], &bytes[*end..])
        }
        _ => return Err(error("agents-markers")),
    };
    let crlf = before.windows(2).chain(after.windows(2)).filter(|w| *w == b"\r\n").count();
    let lf = before.iter().chain(after.iter()).filter(|&&c| c == b'\n').count() - crlf;
    let nl = if crlf > lf { "\r\n" } else { "\n" };
    let body = text.trim_end_matches(['\r', '\n']).replace("\r\n", "\n").replace('\n', nl);
    let mut normalized_fence = None;
    let normalized_body = format!("{body}{nl}");
    for line in normalized_body.split_inclusive('\n') {
        let content = line.strip_suffix('\n').unwrap_or(line);
        let content = if line.ends_with('\n') { content.strip_suffix('\r').unwrap_or(content) } else { content };
        update_fence(&mut normalized_fence, content);
    }
    if normalized_fence.is_some() { return Err(error("agents-input")); }
    let mut out = original.to_owned();
    match markers.as_slice() {
        [] => {
            if fence.is_some() { return Err(error("agents-markers")); }
            if !source.is_empty() {
                if !source.ends_with('\n') { out.push_str(nl); }
                if !source.ends_with("\n\n") && !source.ends_with("\n\r\n") { out.push_str(nl); }
            }
            out.push_str(BEGIN); out.push_str(nl); out.push_str(&body); out.push_str(nl); out.push_str(END); out.push_str(nl);
        }
        [(true, _, start), (false, end, _)] if start <= end => {
            out.replace_range(*start..*end, &format!("{body}{nl}"));
        }
        _ => return Err(error("agents-markers")),
    }
    Ok(AgentsPlan { new_bytes: (out.as_bytes() != bytes).then(|| out.into_bytes()) })
}
