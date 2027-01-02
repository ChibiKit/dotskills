#!/usr/bin/env node
// 화면의 여덟 언어 사전에서 hub-workflow-guard 의 차단 문구만 뽑는다. 사전이 단일 원천이고, 뽑은 파일은 손으로 고치지 않는다.
//   node scripts/lib/workflow-messages.mjs --write   뽑은 파일을 다시 쓴다
//   node scripts/lib/workflow-messages.mjs --check   사전과 다르면 1 로 끝난다
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = new URL("../../", import.meta.url);
const LOCALES = new URL("engine/src/hub/ui/locales/", ROOT);
const PREFIX = "guardrails.workflow.block.";
/** 엔진은 모든 문구를, 훅 어댑터는 엔진을 부르지 못했을 때의 문구만 담는다. */
const TARGETS = [
  { file: new URL("engine/src/hub/workflow/messages.json", ROOT), keys: null },
  { file: new URL("plugins/verify-harness/scripts/hub-workflow-messages.json", ROOT), keys: ["unreadable", "timeout", "malformed", "line"] },
];

const holes = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();

/** `{ 언어: { 키: 문구 } }`. 키나 `{변수}` 가 영어와 다르면 던진다. */
export async function extract() {
  const out = {};
  const codes = fs.readdirSync(LOCALES).filter((name) => name.endsWith(".js")).map((name) => name.slice(0, -3)).sort();
  for (const code of codes) {
    const { default: dictionary } = await import(new URL(`${code}.js`, LOCALES));
    out[code] = Object.fromEntries(Object.entries(dictionary).filter(([key]) => key.startsWith(PREFIX)).map(([key, text]) => [key.slice(PREFIX.length), text]));
  }
  for (const [code, texts] of Object.entries(out)) {
    const shape = (dictionary) => JSON.stringify(Object.entries(dictionary).map(([key, text]) => [key, holes(text)]).sort());
    if (shape(texts) !== shape(out.en)) throw new Error(`${code}: keys or variables differ from en`);
  }
  return out;
}

/** 파일마다 있어야 할 글. */
export async function generated() {
  const all = await extract();
  return TARGETS.map(({ file, keys }) => {
    const pick = (texts) => (keys ? Object.fromEntries(keys.map((key) => [key, texts[key]])) : texts);
    const picked = Object.fromEntries(Object.entries(all).map(([code, texts]) => [code, pick(texts)]));
    return { path: fileURLToPath(file), text: `${JSON.stringify(picked, null, 2)}\n` };
  });
}

const read = (file) => { try { return fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n"); } catch { return null; } };

export const stale = async () => (await generated()).filter(({ path, text }) => read(path) !== text).map(({ path }) => path);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--write")) {
    for (const { path, text } of await generated()) fs.writeFileSync(path, text);
  } else if (process.argv.includes("--check")) {
    const old = await stale();
    if (old.length) { console.error(`out of date, run with --write:\n${old.join("\n")}`); process.exitCode = 1; }
  } else {
    console.error("usage: workflow-messages.mjs --write|--check");
    process.exitCode = 2;
  }
}
