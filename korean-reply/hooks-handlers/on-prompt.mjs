// 매 프롬프트에 언어 규칙(RULE.md)만 넣는다. 결정·체크리스트·점검 블록은 session-workflow 플러그인이 넣는다.
import fs from "node:fs";

try {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch { /* 입력을 못 읽어도 규칙은 넣는다. */ }
  if (input?.source !== "poll_event") {
    const rule = fs.readFileSync(new URL("../RULE.md", import.meta.url), "utf8").trim();
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: rule } }));
  }
} catch { /* 훅 실패는 사용자 작업을 막지 않는다. */ }
