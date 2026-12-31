/**
 * master-prompt — 2단 마스터 프롬프트 배포.
 *
 * 상시 지시문은 이 모듈의 PRINCIPLES_BODY에서, 온디맨드 스킬은 저장소 `skills/master-prompt/`에서,
 * 웹 복붙본은 그 안의 `references/protocol.md`(영문 정본)에서 가져온다.
 *
 *   1층(상시 주입)  : 다섯 호스트의 글로벌 지시문 파일에 핵심 원칙을 마커 기반 멱등
 *                     블록으로 최상단에 배치·갱신한다. 기존 사용자 내용과 다른 마커
 *                     블록(예: censor_unlock-prevention)은 건드리지 않는다.
 *       - Claude Code  : ~/.claude/CLAUDE.md
 *       - Codex        : ~/.codex/AGENTS.md
 *       - Antigravity  : ~/.gemini/GEMINI.md
 *       - OpenCode     : ~/.config/opencode/AGENTS.md
 *       - Grok CLI     : <GROK_HOME|~/.grok>/AGENTS.md
 *   2층(온디맨드)   : `skills/master-prompt/` 를 공용 엔진 installStandaloneSkill 로
 *                     다섯 호스트의 skills/ 로 배치한다(task-observer·humanizer-ko 와 동일).
 *   웹 복붙본        : <DOTSKILLS_HOME|~/.dotskills>/MASTER_PROMPT.md 에 영문 정본
 *                     단일 파일을 멱등 동기화한다(ChatGPT/Claude/Gemini 웹 UI 복붙용).
 *
 * 절대 경로를 코드에 박지 않는다 — 홈·DOTSKILLS_HOME 은 인자/환경변수로 주입한다.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadLocalState } from "../dotskills-config.mjs";
import { grokHome } from "./hook-files.mjs";
import { ALL_HOSTS } from "./machine.mjs";
import { installStandaloneSkill } from "./standalone-skill-install.mjs";

const SKILL_NAME = "master-prompt";
const BEGIN = "<!-- BEGIN dotskills-master-principles -->";
const END = "<!-- END dotskills-master-principles -->";

// ---- 공통 전역 규칙 단일 원천 ----------------------------------------------
// 기존엔 하드코딩·내부환경·기억 규칙이 호스트마다 파일에 손으로 복붙돼 drift 가 생겼다
// (감사 결과: 육안검수·짐작 블록은 Codex 에 없고, 한국어 블록은 세 벌로 관리됨).
// 여기서 보안·기억 두 블록을 하나의 원천에서 마커 기반으로 멱등 생성·주입한다.
// 절대어("예외 없음")는 보안·비밀·하드코딩 방지에만 둔다. 일반 규칙은 근거가 있으면
// 기록 후 예외를 허용한다(master-prompt 원칙: hard rule 하나마다 모델이 둔해진다).
//
// 답변 언어 규칙은 넣지 않는다. 사용자마다 다르므로 각자의 전역 지시 파일이나 로컬 플러그인에 둔다.
const SEC_BEGIN = "<!-- BEGIN dotskills-security -->";
const SEC_END = "<!-- END dotskills-security -->";
// verify-harness 의 쓰기 훅(hardcode-check.mjs)과 겹쳐 보여도 줄이지 않는다. 그 훅은 문서·테스트·주석을 보지 않고, 끄면 아무것도 막지 않는다.
const SECURITY_BODY = [
  "# 보안·비밀·하드코딩·내부환경 (최상위 — 예외 없음)",
  "",
  "- 소스 코드·스크립트에 API 키·토큰·비밀번호, 개인 PC 절대 경로(사용자 홈·고정 드라이브 경로), 환경별 주소·포트·모델명·임계값을 하드코딩하지 않는다.",
  "- 모든 환경별 값(경로·포트·키·URL·설정)은 환경변수(`process.env`, `os.environ`, `$env:...`), 설정 파일, 또는 CLI 인자로 주입한다.",
  "- 테스트를 통과시키기 위해 기대값을 그대로 반환하거나 조건문으로 특정 입력만 우회하는 하드코딩을 금지한다.",
  "- 사용자에게 크리덴셜(연결 문자열·API 키·토큰·인증서·개인 키)·배포 대상·수동 작업을 요청하기 전에, 먼저 로컬 내부 환경(환경변수·설정·인증서 저장소·`JOURNAL.md` 등)을 직접 조사한다.",
].join("\n");

const MEM_BEGIN = "<!-- BEGIN dotskills-memory -->";
const MEM_END = "<!-- END dotskills-memory -->";
// {{AGENT}} 는 호스트별 worklog 작성자 이름으로 치환한다.
const MEMORY_BODY = [
  "# 기억·업무일지 (기본 규칙 — 근거가 있으면 기록 후 예외 허용)",
  "",
  "- 내장 자동 메모리(`MEMORY.md` 등) 대신 로컬 파일 기반 기억을 단일 원천으로 쓴다.",
  "- **프로젝트 내부 맥락:** 프로젝트 루트의 `JOURNAL.md`, `CHECKLIST.md`, `decision-memory`(`dm`)를 우선 읽고 갱신한다.",
  "- **날짜별·도구 간 작업 이력:** 다른 날짜·도구의 작업 맥락이 필요하면 `~/.dotskills/worklog/YYYY-MM-DD.md` (`node ~/.claude/skills/project-journal/scripts/worklog.mjs recent --days 3`)를 먼저 읽는다.",
  "- 중요한 작업 전환·마감 시 `node ~/.claude/skills/project-journal/scripts/worklog.mjs append --text \"<한 줄 요약>\" --agent {{AGENT}} --cwd \"<경로>\"` 로 메모를 남긴다.",
].join("\n");

// 짐작 금지 규율(범용 품질 규율).
const NG_BEGIN = "<!-- BEGIN dotskills-noguess -->";
const NG_END = "<!-- END dotskills-noguess -->";
const NOGUESS_BODY = [
  "# 짐작 금지 — 원인 분석 후 수정 (기본 규율 — 근거가 있으면 기록 후 예외 허용)",
  "",
  "- 이슈가 발생하면 짐작으로 고치지 말고 로그·진단·재측정으로 원인을 분석한 뒤 수정한다.",
  "- 짐작으로 구현하지 않는다. 사용자의 요구와 실제 조사 결과만으로 구현한다.",
].join("\n");

// 호스트별 worklog 작성자 이름.
const HOST_AGENT = { claude: "claude", codex: "codex", antigravity: "agy", opencode: "opencode", grok: "grok" };

// 손으로 복붙된 비마커 섹션 중 이 두 블록이 대체하는 것들의 정확한 헤딩.
// 헤딩이 정확히 일치할 때만 흡수한다(사용자가 헤딩을 바꿨으면 보존).
// "한국어 답변 상시 규칙"은 RULE.md(매 턴 주입)와 사실상 같은 짧은 중복이라 흡수한다.
// "한국어 출력 상시 규칙"(번역투·AI 관용구 제거 등 상세 humanize 지침)과 codemap 탐색
// 원칙은 RULE.md 에 없는 고유 내용이라 흡수하지 않고 보존한다.
const ABSORB_HEADINGS = [
  "# 하드코딩 금지 상시 규칙 (최상위 — 예외 없음)",
  "# 내부 환경 우선 조사 규율 (모든 에이전트 공통 — 무조건 적용, 예외 없음)",
  "# 기억·업무일지 공통 규칙 (Claude Code · Codex · Antigravity · OpenCode)",
  "# 한국어 답변 상시 규칙 (무조건 적용 — 예외 없음)",
  // 짐작 금지: 거짓 "강제 훅" 문구를 뺀 정본 블록(dotskills-noguess)이 대체한다.
  "# 짐작 금지 구현 규율 (모든 에이전트 공통 — 무조건 적용, 예외 없음)",
];
// 프로젝트 전용·일회성 규칙의 헤딩. 저장소에는 이름을 두지 않고 state/local.json 의 projectRuleHeadings 로 받는다.
// 기본은 건드리지 않는다. --prune-project-rules 일 때만 흡수하고 해당 프로젝트로 이관하라고 안내한다.

// The three lines after "Ruthless simplification" adapt Ponytail 5 (DietrichGebert/ponytail, MIT). See NOTICE.
const PRINCIPLES_BODY = [
  "## Core working principles (dotskills)",
  "",
  "- Intent over literal: prioritize recent user prompts; find the 10% north star behind what was typed, not the literal words.",
  "- Zoom out and fix root causes one level up — never layer patches on symptoms.",
  "- Ruthless simplification: prefer removing over adding; keep a single source of truth; eliminate dead branches and redundant abstractions.",
  "- Rust-style compile-time defense (make illegal states unrepresentable): even for small changes, encode invariants in types so invalid states fail to compile instead of relying only on runtime checks.",
  "- Rust: use newtypes for distinct units/IDs, typestate for lifecycle transitions, exhaustive `match` without wildcard `_`, and `#[must_use]` on results/guards; use `proptest` for invariants.",
  "- TypeScript: use branded types for distinct units/IDs, discriminated unions, and `never` checks for exhaustiveness.",
  "- Apply compile-time defense most strictly to money/billing, units/quantities, state transitions, and external/module boundaries. Avoid over-typing simple function-local math or one-off UI display values.",
  "- Compile-time defense follow-ups must not block urgent feature or hotfix PR merges; assign narrow asynchronous cleanup PRs only when capacity and RAM are available.",
  "- Choose the first solution that works: build nothing → reuse existing code → standard library → existing dependency → readable one-liner → minimal diff. Add no unrequested abstractions, options or dependencies.",
  "- Run at least one test or self-check for nontrivial logic (branches, loops, parsers, payments, security). Never skip trust boundary validation, data loss prevention or security checks.",
  "- Comment deliberate trade-offs as `shortcut: <limit>, <when to upgrade>`. End the report with 1–2 lines on skipped checks and remaining risks.",
  "- Prove, don't assume: run the obvious checks, inspect real outputs end-to-end, label every claim proven vs guessed.",
  "- Perfect a small slice end-to-end first, then scale.",
  "- AI/ML models (LLM, OCR, image, video, STT, embedding…): never choose from training memory. On the day you choose, query official docs and the Hugging Face/GitHub APIs and verify 4 gates: weights/API really exist · commercial license · hardware/unit cost · language/domain fit. Re-check models in use once a day for newer generations or price changes.",
  "- Treat these as thinking pointers, not a rigid checklist — do not turn one-off observations into permanent rules; before adding a rule, delete the stale or duplicate ones it replaces.",
  "- Delegate with the goal, how to verify it, and the boundaries; leave the steps to the worker.",
  "- Continuous Rolling QA: use idle capacity to run independent checks immediately while N+1 is being built or integrated. Switch to the latest integrated build as soon as it is ready, keep unaffected passes, and automatically carry over all unfinished checks and regression tests only.",
  "- Match review to risk: re-check a small fix once and stop. Give important changes a blind cross-review, at most 2 rounds; then log non-blocking leftovers as follow-ups and take unresolved blockers to the user.",
  "- When asked to audit, simplify, or rescue a messy/vibecoded project, load the `master-prompt` skill for the full protocol.",
].join("\n");

/** 파일의 주된 줄바꿈을 감지한다(없으면 LF). */
function detectEol(text) {
  return /\r\n/.test(text) ? "\r\n" : "\n";
}

/** 감지한 줄바꿈으로 1층 블록 문자열을 만든다. */
function buildBlock(eol) {
  return [BEGIN, PRINCIPLES_BODY, END].join("\n").replace(/\n/g, eol);
}

/**
 * 기존 내용을 훼손하지 않고 1층 블록을 삽입·갱신한다.
 *  - 블록이 이미 있으면 그 자리에서 내용만 교체한다(위치·나머지 내용 보존).
 *  - 없으면 파일 최상단에 붙인다(기존 내용은 그대로 아래로 내려간다).
 * 같은 입력이면 같은 출력을 돌려주므로 재실행 시 바이트가 같아 쓰기가 0이다.
 */
export function upsertPrinciplesBlock(content) {
  const eol = detectEol(content);
  const block = buildBlock(eol);
  const begin = content.indexOf(BEGIN);
  if (begin !== -1) {
    const end = content.indexOf(END, begin);
    if (end !== -1) {
      return content.slice(0, begin) + block + content.slice(end + END.length);
    }
  }
  if (content === "") return block + eol;
  return block + eol + eol + content;
}

/**
 * 마커로 감싼 블록 하나를 멱등 삽입·갱신한다.
 *  - 블록이 이미 있으면 그 자리에서 내용만 교체한다(위치·나머지 보존).
 *  - 없으면 anchor(예: principles END) 바로 뒤에, anchor 가 없으면 최상단에 붙인다.
 * 같은 입력이면 같은 출력이라 재실행 시 바이트가 같다.
 */
export function upsertBlock(content, begin, end, body, { anchor = "" } = {}) {
  const eol = detectEol(content);
  const block = [begin, body, end].join("\n").replace(/\n/g, eol);
  const b = content.indexOf(begin);
  if (b !== -1) {
    const e = content.indexOf(end, b);
    if (e !== -1) return content.slice(0, b) + block + content.slice(e + end.length);
  }
  if (anchor) {
    const a = content.indexOf(anchor);
    if (a !== -1) {
      const pos = a + anchor.length;
      return content.slice(0, pos) + eol + eol + block + content.slice(pos);
    }
  }
  if (content === "") return block + eol;
  return block + eol + eol + content;
}

/**
 * 손으로 복붙된 비마커 섹션을 제거한다(헤딩이 정확히 일치할 때만).
 * 섹션은 헤딩 줄부터 다음 `# ` 헤딩 또는 `<!-- BEGIN` 마커 직전까지로 본다.
 * 줄 시작에 있는 헤딩만 섹션으로 인정한다(본문 속 같은 문자열은 건드리지 않는다).
 */
export function removeHeadingSection(content, heading) {
  let from = 0;
  for (;;) {
    const idx = content.indexOf(heading, from);
    if (idx === -1) return content;
    if (idx === 0 || content[idx - 1] === "\n") {
      const rest = content.slice(idx + heading.length);
      // 섹션 끝은 다음 ATX 헤딩(어느 레벨이든) 또는 마커 직전이다. `## 하위 섹션`을
      // 삼키지 않도록 `#{1,6} ` 로 경계를 잡는다.
      const m = rest.match(/\r?\n(?=#{1,6} |<!-- BEGIN )/);
      const endAt = m ? idx + heading.length + m.index + m[0].length : content.length;
      const cut = content.slice(0, idx) + content.slice(endAt);
      return cut.replace(/(\r?\n){3,}/g, (s) => s.slice(0, s.length / 3 * 2));
    }
    from = idx + heading.length;
  }
}

/** 호스트별 기억 블록 본문(작성자 이름 치환). */
function memoryBodyFor(host) {
  return MEMORY_BODY.replace(/\{\{AGENT\}\}/g, HOST_AGENT[host] || "claude");
}

/**
 * 한 호스트 파일 내용에 보안·기억 공통 블록을 단일 원천에서 멱등 주입한다.
 *  - 먼저 손 복붙 비마커 섹션(ABSORB_HEADINGS)을 흡수한다(헤딩 정확 일치 시).
 *    pruneHeadings 로 받은 프로젝트 전용 규칙도 흡수한다.
 *  - 그다음 security·memory 블록을 principles 블록 뒤(없으면 최상단)에 둔다.
 *  - censor_unlock 등 그 밖의 사용자 마커·섹션은 건드리지 않는다.
 */
export function upsertCommonBlocks(content, host, { pruneHeadings = [] } = {}) {
  let out = content;
  for (const heading of [...ABSORB_HEADINGS, ...pruneHeadings]) out = removeHeadingSection(out, heading);
  out = upsertBlock(out, SEC_BEGIN, SEC_END, SECURITY_BODY, { anchor: END });
  out = upsertBlock(out, NG_BEGIN, NG_END, NOGUESS_BODY, { anchor: SEC_END });
  out = upsertBlock(out, MEM_BEGIN, MEM_END, memoryBodyFor(host), { anchor: NG_END });
  return out;
}

/** 이 모듈이 넣은 블록만 뺀다. 그 밖의 내용은 그대로 둔다. */
export function removeCommonBlocks(content) {
  let out = content;
  for (const [begin, end] of [[BEGIN, END], [SEC_BEGIN, SEC_END], [NG_BEGIN, NG_END], [MEM_BEGIN, MEM_END]]) {
    const from = out.indexOf(begin), to = out.indexOf(end, from);
    if (from !== -1 && to !== -1) out = out.slice(0, from) + out.slice(to + end.length).replace(/^(?:\r?\n){1,2}/, "");
  }
  return out;
}

/** 호스트별 전역 지시문 파일. */
export const globalInstructionFiles = ({ home, env }) => [
  ["claude", path.join(home, ".claude", "CLAUDE.md")],
  ["codex", path.join(home, ".codex", "AGENTS.md")],
  ["antigravity", path.join(home, ".gemini", "GEMINI.md")],
  ["opencode", path.join(home, ".config", "opencode", "AGENTS.md")],
  ["grok", path.join(grokHome({ home, env }), "AGENTS.md")],
];

/**
 * 2단 마스터 프롬프트를 로컬에 설치한다.
 * @param {{root:string, home?:string, env?:NodeJS.ProcessEnv, dry?:boolean}} opts
 * @returns {{ok:boolean, notes:string[], tier1:{host:string,file:string,written:boolean}[],
 *            skill:object, web:{file:string,written:boolean}}}
 */
export function installMasterPrompt({
  root,
  home = os.homedir(),
  env = process.env,
  dry = false,
  pruneProjectRules = false,
  hosts = ALL_HOSTS,
  isOwned,
} = {}) {
  const notes = [];
  let ok = true;

  const protocol = path.join(root, "skills", SKILL_NAME, "references", "protocol.md");
  if (!fs.existsSync(protocol)) {
    return {
      ok: false,
      notes: [`오류: ${SKILL_NAME} 원본이 없습니다(${protocol})`],
      tier1: [],
      skill: { ok: false, notes: [], targets: [] },
      web: { file: "", written: false },
    };
  }

  // ---- 1층: 다섯 호스트 글로벌 지시문 파일에 핵심 원칙 블록 삽입·갱신 ----
  const globalFiles = globalInstructionFiles({ home, env }).filter(([host]) => hosts.includes(host));
  const pruneHeadings = pruneProjectRules ? loadLocalState({ env, home }).projectRuleHeadings : [];
  const tier1 = [];
  for (const [host, file] of globalFiles) {
    try {
      const prev = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      const next = upsertCommonBlocks(upsertPrinciplesBlock(prev), host, { pruneHeadings });
      const written = next !== prev;
      if (written && !dry) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, next);
      }
      tier1.push({ host, file, written });
      if (written) notes.push(`${host} 핵심 원칙 블록 ${prev === "" ? "생성" : "갱신"}: ${file}`);
      if (pruneProjectRules) {
        const moved = pruneHeadings.filter(h => prev.includes(h));
        if (moved.length) notes.push(`${host}: 프로젝트 전용 규칙 ${moved.length}개를 전역에서 흡수함 — 해당 프로젝트 루트(예: 프로젝트의 CLAUDE.md·.dotskills)로 이관하십시오: ${moved.map(h => h.replace(/^#\s*/, "").split(" (")[0]).join(", ")}`);
      }
    } catch (e) {
      ok = false;
      tier1.push({ host, file, written: false });
      notes.push(`오류: ${host} 글로벌 지시문 블록 삽입 실패(${file}): ${e?.message || e}`);
    }
  }

  // ---- 2층: 온디맨드 스킬을 다섯 호스트 skills/ 로 배치(공용 엔진 재사용) ----
  const skill = installStandaloneSkill({ skillName: SKILL_NAME, root, home, env, dry, hosts, isOwned });
  if (!skill.ok) ok = false;
  for (const line of skill.notes) notes.push(line);

  // ---- 웹 복붙본: ~/.dotskills/MASTER_PROMPT.md 에 영문 정본 단일 파일 동기화 ----
  const dotHome = env.DOTSKILLS_HOME || path.join(home, ".dotskills");
  const webFile = path.join(dotHome, "MASTER_PROMPT.md");
  let webWritten = false;
  try {
    const body = fs.readFileSync(protocol, "utf8");
    const prev = fs.existsSync(webFile) ? fs.readFileSync(webFile, "utf8") : null;
    if (prev !== body) {
      webWritten = true;
      if (!dry) {
        fs.mkdirSync(path.dirname(webFile), { recursive: true });
        fs.writeFileSync(webFile, body);
      }
      notes.push(`웹 복붙본 ${prev === null ? "생성" : "갱신"}: ${webFile}`);
    }
  } catch (e) {
    ok = false;
    notes.push(`오류: 웹 복붙본 동기화 실패(${webFile}): ${e?.message || e}`);
  }

  if (!notes.length) notes.push(`${SKILL_NAME}: 1층·2층·웹 복붙본 모두 최신(변경 없음)`);
  return { ok, notes, tier1, skill, web: { file: webFile, written: webWritten } };
}
