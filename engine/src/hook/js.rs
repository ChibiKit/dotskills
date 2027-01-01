//! JS 훅으로 넘기기. 받은 입력을 그대로 전하고 답을 그대로 돌려준다.
use super::normalize::{Event, Host};
use super::Context;
use serde::de::IgnoredAny;
use std::ffi::OsString;
use std::io::Write;
use std::process::{Child, ChildStdin, Command, Stdio};

fn arguments(host: Host, event: Event, ctx: &Context) -> Vec<OsString> {
    let bridge = || ctx.dot.join("hooks").join("hook-bridge.mjs").into_os_string();
    let through = |name: &str| vec![bridge(), name.into(), event.name().into(), ctx.target.clone().into()];
    match (host, event) {
        // 이 둘은 다리를 거치지 않고 훅 파일을 바로 부른다. 설치기가 등록하는 명령과 같다.
        (Host::Claude | Host::Codex, Event::PreToolUse) => {
            vec![ctx.plugin().join("hooks-handlers").join("on-pretool.mjs").into_os_string()]
        }
        (Host::OpenCode, _) => through("run"),
        (Host::Claude | Host::Codex | Host::Antigravity | Host::Grok, _) => through(host.name()),
    }
}

/// 띄워 둔 JS. 입력을 받기 전까지는 기다리고, 입력 없이 버려지면 아무 일도 하지 않고 끝난다.
#[must_use]
pub struct Js(Child, ChildStdin);

impl Js {
    /// `extra` 는 다리에 더 주는 인자다. node 를 띄우지 못하면 `None`.
    /// shortcut: 시간 상한은 호스트의 것에 맡긴다. 끝나지 않는 훅이 남는 일이 보이면 여기서도 끊는다.
    pub fn start(host: Host, event: Event, ctx: &Context, extra: &[&str]) -> Option<Self> {
        let mut command = Command::new("node");
        // 다리가 엔진을 다시 부르지 않게 한다.
        command.args(arguments(host, event, ctx)).args(extra).env(super::MODE_ENV, "js");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().ok()?;
        let stdin = child.stdin.take()?;
        Some(Self(child, stdin))
    }

    /// 입력을 주고 JS 가 낸 글을 그대로 받는다. JSON 으로 읽지 못하는 답은 할 말이 없는 것으로 본다.
    pub fn answer(self, raw: &[u8]) -> Option<String> {
        let (child, mut stdin, raw) = (self.0, self.1, raw.to_vec());
        std::thread::spawn(move || {
            let _ = stdin.write_all(&raw);
        });
        let output = child.wait_with_output().ok()?;
        let text = String::from_utf8(output.stdout).ok()?;
        serde_json::from_str::<IgnoredAny>(&text).ok().map(|_| text)
    }
}

pub fn run(host: Host, event: Event, ctx: &Context, raw: &[u8]) -> Option<String> {
    Js::start(host, event, ctx, &[])?.answer(raw)
}
