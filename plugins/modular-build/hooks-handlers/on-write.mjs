#!/usr/bin/env node
/**
 * PostToolUse(Write|Edit) — 모듈 경계와 MODULE_MAP 드리프트를 쓰기 시점에 잡는다.
 *
 * 매 턴 주입하는 방식은 코딩과 무관한 세션에서도 비용을 물린다. 지도 갱신의 진짜 트리거는
 * "사용자가 말을 걸었을 때"가 아니라 "파일이 바뀌었을 때"다. 그래서 이 훅은 쓰기 이벤트에만 붙는다.
 *
 * 조용한 것이 기본이다. 위반이 없으면 아무것도 출력하지 않는다.
 * 잔소리가 잦으면 사람은 훅을 끈다.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadLangMap, sourceMatcher } from "../scripts/module-map.mjs";

const MAP_NAMES = ["MODULE_MAP.md", "docs/MODULE_MAP.md"];

// 예상 못 한 예외가 남아도 훅이 조용히 끝나도록 마지막 방어선을 둔다.
// 훅의 실패는 사용자 작업을 방해하지 않아야 한다.
process.on("uncaughtException", () => {
  try { process.stdout.write(JSON.stringify({ suppressOutput: true })); } catch {}
  process.exit(0);
});

const quiet = () => { process.stdout.write(JSON.stringify({ suppressOutput: true })); process.exit(0); };
if (process.env.DOTSKILLS_SKIP_HOOKS === "1") quiet();

// stdin 은 스트림으로 읽는다. `readFileSync(0)` 은 Claude Code 에서는 되지만 Codex 에서
// 훅이 조용히 아무것도 안 하는 원인이었다 — 호스트마다 자식 프로세스에 stdin 을 물리는
// 방식이 다르고, 파이프가 아직 안 열렸으면 동기 읽기가 던진다.
let input = "";
try {
  input = await new Promise(r => {
    let s = "";
    process.stdin.on("data", c => s += c);
    process.stdin.on("end", () => r(s));
    process.stdin.on("error", () => r(""));
  });
} catch {
  quiet();
}

let payload;
try { payload = JSON.parse(input || "{}"); } catch { quiet(); }

// 유효한 JSON이라고 값의 타입까지 맞는 것은 아니다. `{"tool_input":{"file_path":123}}` 하나로
// path.extname 이 ERR_INVALID_ARG_TYPE 을 던지고 훅이 exit 1 로 죽었다(적대적 리뷰에서 재현).
// 세션이 막히지는 않지만 그 쓰기의 경고가 통째로 사라진다.
const ti = payload?.tool_input ?? payload?.toolCall?.args ?? payload?.input;
const files = new Set();
if (payload?.tool_name === "apply_patch") {
  const patch = typeof ti === "string" ? ti : ti?.command ?? ti?.patch ?? ti?.patchText ?? ti?.input;
  if (typeof patch === "string") {
    for (const match of patch.matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/gm)) files.add(match[1].trim());
  }
} else {
  const file = payload?.tool_response?.filePath ?? ti?.file_path ?? ti?.filePath ?? ti?.path ??
    ti?.notebook_path ?? ti?.target_notebook ?? ti?.Path ?? ti?.TargetFile;
  if (typeof file === "string" && file.trim()) files.add(file);
}
if (!files.size) quiet();

let classify;
try {
  classify = loadLangMap();
} catch (error) {
  report([error.message]);
  process.exit(0);
}
const cwd = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
const notes = [...files].flatMap(file => inspect(path.resolve(cwd, file)));
if (!notes.length) quiet();
report(notes);

function inspect(filePath) {
  const CAPS = { soft: 400, hard: 800 };
  if (!fs.existsSync(filePath)) return [];

  // 프로젝트 루트: MODULE_MAP.md 또는 .git 을 위로 찾아 올라간다.
  function findRoot(start) {
    let dir = path.dirname(path.resolve(start));
    const stop = path.parse(dir).root;
    while (true) {
      for (const m of MAP_NAMES) if (fs.existsSync(path.join(dir, m))) return { root: dir, map: path.join(dir, m) };
      if (fs.existsSync(path.join(dir, ".git"))) return { root: dir, map: null };
      if (dir === stop) return { root: null, map: null };
      dir = path.dirname(dir);
    }
  }
  const { root, map } = findRoot(filePath);
  if (!root) return [];

  // 프로젝트별 임계와 소스 확장자 재정의
  let extOverride;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, ".modular-build.json"), "utf8"));
    if (Number.isFinite(cfg.soft)) CAPS.soft = cfg.soft;
    if (Number.isFinite(cfg.hard)) CAPS.hard = cfg.hard;
    extOverride = cfg.ext;
  } catch { /* 없으면 기본값 */ }
  try {
    if (!sourceMatcher(classify, extOverride)(path.basename(filePath))) return [];
  } catch (error) {
    return [error.message];
  }

  function lines(p) {
    const buf = fs.readFileSync(p);
    let n = 1;
    for (let i = 0; i < buf.length; i++) if (buf[i] === 10) n++;
    return n;
  }

  const rel = path.relative(root, path.resolve(filePath)).split(path.sep).join("/");
  const n = lines(filePath);
  const notes = [];

  if (n > CAPS.hard) {
    notes.push(`${rel} 가 ${n}줄로 hard 임계(${CAPS.hard})를 넘었다. 이 파일에 코드를 더 넣기 전에 분할하라. modular-build §B.`);
    // split.py 는 선택 확장이다. 훅은 파이썬을 찾거나 실행하지 않고, 있을 때 쓸 명령만 알려 준다.
    if (path.extname(filePath).toLowerCase() === ".py") {
      const sp = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "split.py");
      notes.push(`  파이썬 3.9+ 가 있으면 손으로 옮기지 말고 도구를 써라(선택). 계획: python "${sp}" plan "${filePath}" — 실행은 같은 명령의 apply (백업·검증·롤백 포함). 없으면 modular-build §B 대로 직접 나눠라.`);
    }
  } else if (n > CAPS.soft) {
    notes.push(`${rel} 가 ${n}줄로 soft 임계(${CAPS.soft})를 넘었다. 분할 계획을 MODULE_MAP 에 적어라.`);
  }

  if (map) {
    let text = "";
    try { text = fs.readFileSync(map, "utf8"); } catch { /* ignore */ }
    const base = path.posix.basename(rel);
    const dir = path.posix.dirname(rel);
    // 파일명만 지도 전체에서 찾으면 `index.ts`·`__init__.py`처럼 흔한 이름의 신규 누락을 놓친다.
    // 다른 모듈에 같은 이름이 하나라도 있으면 경고가 안 나갔다. 그래서 모듈 블록 안에서만 찾는다.
    // 블록 추출은 정규식으로 하지 않는다 — `m` 플래그의 `$` 가 첫 줄 끝에서 끊겨
    // 제목 한 줄만 잡히는 오탐을 실제로 냈다. 줄 단위가 짧고 확실하다.
    const found = (() => {
      if (!text) return null;
      const ls = text.split(/\r?\n/);
      for (let i = 0; i < ls.length; i++) {
        const m = ls[i].match(/^###\s+`([^`]+)`/);
        if (!m) continue;
        let d = m[1].replace(/\/+$/, "");
        const deep = d.endsWith("/**");
        if (deep) d = d.slice(0, -3).replace(/\/+$/, "");
        const hit = deep ? (dir === d || dir.startsWith(d + "/")) : dir === d;
        if (!hit) continue;
        let end = i + 1;
        while (end < ls.length && !/^###\s/.test(ls[end])) end++;
        return { block: ls.slice(i, end).join("\n"), root: d, deep };
      }
      return null;
    })();
    // `/**` 모듈은 파일 목록을 모듈 루트 기준 상대 경로로 적는다(`er/[sido].astro`).
    // basename 으로 찾으면 서브트리 모듈에서 전부 오탐이 난다 — 실제로 그랬다.
    const wanted = found
      ? (found.deep ? path.posix.relative(found.root, rel) : base)
      : base;
    const modBlock = found?.block ?? null;
    const listed = modBlock ? modBlock.includes(`\`${wanted}\``) : false;
    if (text && !listed) {
      const dirKnown = modBlock !== null;
      notes.push(dirKnown
        ? `${rel} 가 MODULE_MAP 의 \`${dir}\` 모듈에 등재돼 있지 않다. 파일 목록을 갱신하라.`
        : `${rel} 의 모듈 \`${dir}\` 가 MODULE_MAP 에 없다. 모듈 항목(책임/공개 인터페이스/의존/금지)을 추가하라.`);
    }
  } else {
    // 지도 자체가 없는 프로젝트는 hard 위반일 때만 알린다. 매번 권유하면 소음이다.
    if (n > CAPS.hard) {
      notes.push(`이 프로젝트에는 MODULE_MAP 이 없다. 도입: modular-build §D (module-map.mjs init).`);
    }
  }
  return notes;
}

function report(messages) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: "[modular-build]\n" + messages.map(s => "- " + s).join("\n"),
    },
    suppressOutput: true,
  }));
}
