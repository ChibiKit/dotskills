#!/usr/bin/env node
/**
 * PostToolUse — 파일이 바뀌면 흔적을 한 줄 남긴다.
 *
 * 이것이 이 스킬에서 **모델의 협조가 필요 없는** 유일한 부분이다.
 * 모델이 기록을 잊어도, 컨텍스트가 넘쳐 대화가 날아가도, 무엇이 언제 바뀌었는지는 남는다.
 * 요약이 아니라 기록이라는 말의 실질이 여기 있다.
 *
 * 흔적은 프로젝트 안 `.journal/trace.jsonl` 에 쌓는다. Codex 훅이 샌드박스 안에서 돌아
 * 워크스페이스 밖에는 쓸 수 없기 때문이다. 기기별 파일은 `.journal/.gitignore` 로 커밋에서 뺀다.
 *
 * 어떤 입력에도 exit 0. 훅이 사용자 작업을 막으면 안 된다.
 */

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const done = () => { try { process.stdout.write(JSON.stringify({ suppressOutput: true })); } catch {} process.exit(0); };
process.on("uncaughtException", done);
if (process.env.DOTSKILLS_SKIP_HOOKS === "1") done();

let raw = "";
try { raw = await new Promise(r => { let s = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", c => s += c); process.stdin.on("end", () => r(s)); process.stdin.on("error", () => r("")); }); } catch { done(); }

let inp = {};
try { inp = JSON.parse(raw) || {}; } catch { done(); }

const ti = inp?.tool_input ?? inp?.toolCall?.args ?? inp?.input;
const files = new Set();
if (inp?.tool_name === "apply_patch") {
  const patch = typeof ti === "string" ? ti : ti?.command ?? ti?.patch ?? ti?.patchText ?? ti?.input;
  if (typeof patch === "string") {
    for (const match of patch.matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/gm)) files.add(match[1].trim());
  }
} else {
  const file = inp?.tool_response?.filePath ?? ti?.file_path ?? ti?.filePath ?? ti?.path ??
    ti?.notebook_path ?? ti?.target_notebook ?? ti?.Path ?? ti?.TargetFile;
  if (typeof file === "string" && file.trim()) files.add(file);
}
if (!files.size) done();

const here = path.dirname(fileURLToPath(import.meta.url));
let mod;
try { mod = await import(pathToFileURL(path.join(here, "..", "scripts", "journal.mjs")).href); } catch { done(); }
if (typeof mod.findRoot !== "function") done();

for (const file of files) try {
  const cwd = typeof inp.cwd === "string" ? inp.cwd : process.cwd();
  // 루트는 편집된 파일 기준으로 찾는다. cwd 밖의 파일을 고칠 때 그 파일의 프로젝트에 기록돼야 한다.
  const root = mod.findRoot(path.dirname(path.resolve(cwd, file)));
  if (mod.isIgnoredPath(root, path.resolve(cwd, file))) continue;   // 저널 자신·임시·도구 상태는 세지 않는다
  mod.trace(mod.paths(root), path.resolve(cwd, file), inp.tool_name || "edit", inp.session_id);
} catch { /* 무시 */ }

done();
