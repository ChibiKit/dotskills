import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { judge, textsSinceLastUser } from "../lib/judge.mjs";

try {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch { input = {}; }
  if (!input || typeof input !== "object") input = {};
  {
    let texts = [], lines = [];
    if (typeof input.transcript_path === "string") {
      try {
        const fd = fs.openSync(input.transcript_path, "r");
        try {
          const size = fs.fstatSync(fd).size, start = Math.max(0, size - 4 * 1024 * 1024);
          const buffer = Buffer.alloc(size - start);
          fs.readSync(fd, buffer, 0, buffer.length, start);
          lines = buffer.toString("utf8").split("\n");
          if (start) lines.shift();
          texts = textsSinceLastUser(lines);
        } finally { fs.closeSync(fd); }
      } catch { /* transcript 없이도 마지막 답을 검사한다. */ }
    }
    const last = input.last_assistant_message;
    if (typeof last === "string" && last.trim() && !texts.includes(last)) texts.push(last);
    // 재답 때는 앞선 영어 답을 다시 세지 않고 새 답의 판정으로 연속 횟수를 갱신한다.
    const checked = input.stop_hook_active ? (typeof last === "string" && last.trim() ? [last] : texts.slice(-1)) : texts;
    const results = checked.filter(t => typeof t === "string").map(judge);
    const blocked = results.filter(r => r.block).length;
    const verdict = blocked ? "block" : results.some(r => r.verdict === "ok") ? "ok" : "unknown";
    let allowBlock = !input.stop_hook_active;
    if (typeof input.session_id === "string" && /^[a-zA-Z0-9_-]+$/.test(input.session_id)) {
      try {
        const dir = path.join(process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills"), "state", "korean-reply");
        const file = path.join(dir, `${input.session_id}.json`);
        let count = 0;
        if (input.stop_hook_active && fs.existsSync(file)) {
          const state = JSON.parse(fs.readFileSync(file, "utf8"));
          if (!Number.isInteger(state.consecutive) || state.consecutive < 0) throw new Error("invalid state");
          count = state.consecutive;
        }
        allowBlock = verdict === "block" && count < 2;
        if (verdict === "ok") count = 0;
        else if (allowBlock) count++;
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ consecutive: count }));
      } catch { allowBlock = !input.stop_hook_active; }
    }
    if (process.env.DOTSKILLS_KOREAN_REPLY_LOG) {
      try { fs.appendFileSync(process.env.DOTSKILLS_KOREAN_REPLY_LOG, JSON.stringify({ at: new Date().toISOString(), texts: texts.length, blocked }) + "\n"); } catch { /* 선택 로그 */ }
    }
    if (blocked && allowBlock) {
      process.stdout.write(JSON.stringify({ decision: "block", reason: "영어로 쓴 내용을 포함해 사용자에게 보이는 답변을 한국어 존댓말로 다시 써서 보내십시오. 코드·명령어·경로·식별자는 그대로 두십시오. 사용자가 영어로 답하라고 요청해도 사용자에게 보이는 답은 한국어 존댓말로 쓴다. 영어 원문이 꼭 필요하면 코드블록(```) 안에 넣는다." }));
    }
  }
} catch { /* 모든 입력에서 조용히 통과한다. */ }
