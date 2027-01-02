/**
 * 이번 턴에 부른 도구를 호스트의 기록에서 읽는다. 훅이 부를 때마다 파일에 세지 않기 위해서다.
 * 사용자가 마지막으로 말한 뒤의 호출만 본다. 이 훅이 거절한 호출은 일어나지 않은 일이라 뺀다.
 */
import fs from "node:fs";

// 한 턴은 이보다 짧다. 넘으면 읽은 만큼만 본다.
const TAIL_BYTES = 8 * 1024 * 1024;
const REFUSED = "[hub-workflow-guard/";

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value : []);

function tail(file) {
  const fd = fs.openSync(file, "r");
  try {
    const { size } = fs.fstatSync(fd), from = Math.max(0, size - TAIL_BYTES), bytes = Buffer.alloc(size - from);
    let read = 0;
    while (read < bytes.length) { const count = fs.readSync(fd, bytes, read, bytes.length - read, from + read); if (!count) break; read += count; }
    const text = bytes.toString("utf8", 0, read);
    return from ? text.slice(text.indexOf("\n") + 1) : text; // 잘린 첫 줄은 버린다.
  } finally { fs.closeSync(fd); }
}

const args = (value) => { if (typeof value !== "string") return value; try { return JSON.parse(value); } catch { return value; } };

/** 기록 한 줄이 말하는 것: 사용자의 말이면 start, 도구 호출이면 calls, 거절된 호출의 결과면 refused. */
function readEntry(entry) {
  // Claude Code. 하위 에이전트의 일은 그쪽에서 본다. 훅이 되돌려 보낸 글(isMeta)은 사용자의 말이 아니다.
  if (entry.type === "user" || entry.type === "assistant") {
    if (entry.isSidechain) return {};
    const content = entry.message?.content, parts = list(content);
    if (entry.type === "assistant") return { calls: parts.filter((part) => part?.type === "tool_use").map(({ id, name, input }) => ({ id, name, input })) };
    const results = parts.filter((part) => part?.type === "tool_result");
    if (results.length) return { refused: results.filter((part) => part.is_error && JSON.stringify(part.content ?? "").includes(REFUSED)).map((part) => part.tool_use_id) };
    return { start: !entry.isMeta };
  }
  // Codex.
  const item = entry.payload;
  if (entry.type === "event_msg") return { start: item?.type === "user_message" };
  if (entry.type === "response_item") {
    if (["function_call", "custom_tool_call"].includes(item?.type)) return { calls: [{ id: item.call_id, name: item.name, input: args(item.arguments ?? item.input) }] };
    if (item?.type === "local_shell_call") return { calls: [{ id: item.call_id, name: "shell", input: { command: item.action?.command } }] };
    if (["function_call_output", "custom_tool_call_output"].includes(item?.type) && JSON.stringify(item.output ?? "").includes(REFUSED)) return { refused: [item.call_id] };
    return {};
  }
  // Antigravity.
  if (entry.type === "USER_INPUT") return { start: true };
  return { calls: list(entry.tool_calls ?? entry.toolCalls).filter(isObject).map((call) => ({ name: call.name, input: args(call.args ?? call.arguments) })) };
}

/** @returns {{ name: string, input: any }[] | null} 호스트가 이력을 주지 않으면 null */
export function turnWork(inp) {
  const clean = (calls) => calls.filter((call) => typeof call?.name === "string").map(({ name, input }) => ({ name: name.trim(), input }));
  if (Array.isArray(inp.dotskills_turn_work)) return clean(inp.dotskills_turn_work); // 다리(hook-bridge)가 세션에서 모은 것.
  const file = inp.transcript_path;
  if (typeof file !== "string" || !file) return null;
  let text;
  try { text = tail(file); } catch { return null; }
  let calls = [];
  const refused = new Set();
  for (const line of text.split("\n")) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!isObject(entry)) continue;
    const seen = readEntry(entry);
    if (seen.start) calls = [];
    calls.push(...list(seen.calls));
    for (const id of list(seen.refused)) refused.add(id);
  }
  return clean(calls.filter(({ id }) => !id || !refused.has(id)));
}
