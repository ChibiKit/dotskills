// Fake jev.mjs for tests (JOURNAL_JEV_CMD points here). Plan from FAKE_JEV_PLAN (JSON):
//   { "exit": 3 }                                         → behave like "no key" (neither TYPESAFE_API_KEY nor OPENAI_API_KEY)
//   { "<id>": { "mode": [choice, conf], "after": [choice, conf] }, "*": {...} }
//   { "fallback": true, ... }                             → answer as if Jev ran out of credits and Decisions answered
// Every call is appended to FAKE_JEV_LOG (JSON lines: args + stdin state).
import fs from "node:fs";

const args = process.argv.slice(2);
const plan = JSON.parse(process.env.FAKE_JEV_PLAN || "{}");
const state = fs.readFileSync(0, "utf8");
if (process.env.FAKE_JEV_LOG) fs.appendFileSync(process.env.FAKE_JEV_LOG, JSON.stringify({ args, state }) + "\n");
if (plan.exit === 3) { console.log(JSON.stringify({ ok: false, error: "TYPESAFE_API_KEY 가 없다." })); process.exit(3); }
if (plan.exit === 1) { console.log(JSON.stringify({ ok: false, error: "boom" })); process.exit(1); }
const id = (args[1].match(/^Checklist item (\S+)/) || [])[1];
const opts = [];
for (let i = 0; i < args.length; i++) if (args[i] === "--option") opts.push(args[i + 1].split("=")[0]);
const kind = opts.includes("parallel") ? "mode" : "after";
const [choice, confidence] = (plan[id] || plan["*"] || {})[kind] || [opts[0], 0.9];
const fb = plan.fallback ? { backend: "decisions", fallback: { from: "jev", reason: "jev-credits", status: 402, message: "no credits" },
  notice: "Jev 크레딧이 부족해 이번 판단은 OpenAI Decisions API 로 대신했습니다. Jev 크레딧을 충전해 주세요(https://console.typesafe.ai/keys)." } : {};
console.log(JSON.stringify({ ok: true, answers: { q: { choice, confidence } }, ms: 1, ...fb }));
