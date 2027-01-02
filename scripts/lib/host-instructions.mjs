/**
 * host-instructions — 다섯 호스트의 전역 지시 파일을 다루는 단일 원천: 어디에 있고, 무엇을 넣고, 어떻게 나눠 읽는가.
 *
 * 마커를 찾는 코드는 parseInstructionSegments 하나뿐이다. 설치·제거·진단·정리가 모두 이것을 쓴다.
 * ownership.mjs 가 master-prompt-install.mjs 를 부르고 그것이 여기를 부르므로, 두 파일을 여기서 부르지 않는다.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathKey } from "../dotskills-config.mjs";
import { codexHomes, uniqueDirs } from "./codex-homes.mjs";
import { grokHome } from "./hook-files.mjs";
import { ALL_HOSTS } from "./machine.mjs";
import { tomlValue } from "./toml-values.mjs";

// ---- dotskills 가 넣는 블록 ------------------------------------------------
// 절대어("예외 없음")는 보안·비밀·하드코딩 방지에만 둔다. 일반 규칙은 근거가 있으면
// 기록 후 예외를 허용한다(master-prompt 원칙: hard rule 하나마다 모델이 둔해진다).
// 답변 언어 규칙은 넣지 않는다. 사용자마다 다르므로 각자의 전역 지시 파일이나 로컬 플러그인에 둔다.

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

// verify-harness 의 쓰기 훅(hardcode-check.mjs)과 겹쳐 보여도 줄이지 않는다. 그 훅은 문서·테스트·주석을 보지 않고, 끄면 아무것도 막지 않는다.
const SECURITY_BODY = [
  "# 보안·비밀·하드코딩·내부환경 (최상위 — 예외 없음)",
  "",
  "- 소스 코드·스크립트에 API 키·토큰·비밀번호, 개인 PC 절대 경로(사용자 홈·고정 드라이브 경로), 환경별 주소·포트·모델명·임계값을 하드코딩하지 않는다.",
  "- 모든 환경별 값(경로·포트·키·URL·설정)은 환경변수(`process.env`, `os.environ`, `$env:...`), 설정 파일, 또는 CLI 인자로 주입한다.",
  "- 테스트를 통과시키기 위해 기대값을 그대로 반환하거나 조건문으로 특정 입력만 우회하는 하드코딩을 금지한다.",
  "- 사용자에게 크리덴셜(연결 문자열·API 키·토큰·인증서·개인 키)·배포 대상·수동 작업을 요청하기 전에, 먼저 로컬 내부 환경(환경변수·설정·인증서 저장소·`JOURNAL.md` 등)을 직접 조사한다.",
].join("\n");

// 짐작 금지 규율(범용 품질 규율).
const NOGUESS_BODY = [
  "# 짐작 금지 — 원인 분석 후 수정 (기본 규율 — 근거가 있으면 기록 후 예외 허용)",
  "",
  "- 이슈가 발생하면 짐작으로 고치지 말고 로그·진단·재측정으로 원인을 분석한 뒤 수정한다.",
  "- 짐작으로 구현하지 않는다. 사용자의 요구와 실제 조사 결과만으로 구현한다.",
].join("\n");

// {{AGENT}} 는 호스트별 worklog 작성자 이름으로 치환한다.
const MEMORY_BODY = [
  "# 기억·업무일지 (기본 규칙 — 근거가 있으면 기록 후 예외 허용)",
  "",
  "- 내장 자동 메모리(`MEMORY.md` 등) 대신 로컬 파일 기반 기억을 단일 원천으로 쓴다.",
  "- **프로젝트 내부 맥락:** 프로젝트 루트의 `JOURNAL.md`, `CHECKLIST.md`, `decision-memory`(`dm`)를 우선 읽고 갱신한다.",
  "- **날짜별·도구 간 작업 이력:** 다른 날짜·도구의 작업 맥락이 필요하면 `~/.dotskills/worklog/YYYY-MM-DD.md` (`node ~/.claude/skills/project-journal/scripts/worklog.mjs recent --days 3`)를 먼저 읽는다.",
  "- 중요한 작업 전환·마감 시 `node ~/.claude/skills/project-journal/scripts/worklog.mjs append --text \"<한 줄 요약>\" --agent {{AGENT}} --cwd \"<경로>\"` 로 메모를 남긴다.",
].join("\n");

/** 호스트별 worklog 작성자 이름. 화면에도 이 이름을 쓴다. */
const worklogRoots = { codex: "~/.codex/skills/", antigravity: "~/.gemini/config/skills/", opencode: "~/.config/opencode/skills/", grok: "~/.grok/skills/" };
function memoryBody(host, { home, env, journal = true } = {}) {
  if (!journal) return MEMORY_BODY.split("\n").filter(line => !line.includes("worklog.mjs")).join("\n");
  let root = worklogRoots[host] ?? "~/.claude/skills/";
  if (host === "grok" && env?.GROK_HOME) root = path.join(grokHome({ home, env }), "skills").split(path.sep).join("/") + "/";
  const script = root + "project-journal/scripts/worklog.mjs";
  return MEMORY_BODY.replaceAll("~/.claude/skills/project-journal/scripts/worklog.mjs", () => /\s/.test(script) ? JSON.stringify(script) : script)
    .replaceAll("{{AGENT}}", HOST_AGENT[host] ?? "claude");
}

export const HOST_AGENT = { claude: "claude", codex: "codex", antigravity: "agy", opencode: "opencode", grok: "grok" };

/** 넣는 순서대로 적는다. 뒤의 블록은 앞 블록 바로 아래에 놓인다. */
export const BLOCKS = [
  { id: "dotskills-master-principles", body: () => PRINCIPLES_BODY },
  { id: "dotskills-security", body: () => SECURITY_BODY },
  { id: "dotskills-noguess", body: () => NOGUESS_BODY },
  { id: "dotskills-memory", body: memoryBody },
];
const OWNED = new Set(BLOCKS.map((block) => block.id));
/** 예전에 쓰였고 지금은 넣지 않는 dotskills 블록. */
const RETIRED = new Set(["dotskills-korean"]);

export const beginMarker = (id) => `<!-- BEGIN ${id} -->`;
export const endMarker = (id) => `<!-- END ${id} -->`;
/** 마커로 감싼 블록. 마지막 줄바꿈은 붙이지 않는다. */
export const renderBlock = (id, body, eol) => [beginMarker(id), body, endMarker(id)].join("\n").replace(/\r?\n/g, eol);

// ---- 파서 ------------------------------------------------------------------
// 스페이스 네 칸이나 탭으로 들여쓴 줄은 코드 예시거나 앞 문단의 글이다. 거기 적힌 마커와 제목은 본문이다.
// 이름은 비어 있지 않으면 무엇이든 받는다(한글·콜론 포함). 모르는 이름의 바깥 블록도 열어야 그 속의 예시를 우리 블록으로 보지 않는다.
const MARKER = /^ {0,3}<!--[ \t]+(BEGIN|END)[ \t]+(?![ \t]|\s*-->)((?:(?!-->)[^\r\n])+)(?<![ \t])[ \t]+-->[ \t]*$/;
// CommonMark: 울타리 앞은 스페이스 0~3칸뿐이고, 닫는 줄 뒤에는 스페이스와 탭만 온다. NBSP 같은 다른 공백은 글자다.
const FENCE = /^ {0,3}(`{3,}|~{3,})([^]*)$/;
// 마커 규격에 맞지 않는 BEGIN 주석도 남의 블록일 수 있다. 앞 절에 붙여 함께 지우지 않도록 여기서 나눈다.
// CommonMark 의 ATX 제목: 스페이스 0~3칸, # 1~6개, 그 뒤는 스페이스·탭이나 줄 끝.
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/, BEGIN_LIKE = /^ {0,3}<!-- BEGIN /;
// Setext 제목: 바로 위 문단 전체가 제목이 된다. 목록·인용·주석 줄은 문단을 시작하지 않는다.
// CommonMark 는 목록에 이어 쓴 줄을 목록으로 보지만, 여기서는 제목으로 나눈다. 덜 지우는 쪽이 안전하다.
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/, NOT_PARAGRAPH = /^(?: {0,3}(?:[-+*](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|>|<!--)|[ \t]*$)/, INDENTED = /^(?: {4}| {0,3}\t)/;

/** 글의 첫 줄바꿈. 없으면 빈 글. */
export const firstEol = (raw) => /\r?\n/.exec(raw)?.[0] ?? "";
/** 마커 줄에서 이름을 꺼낸다. 마커가 아니면 null. */
export const markerId = (line) => MARKER.exec(line)?.[2] ?? null;

/**
 * 지시 파일을 줄 단위로 나눈다. 언제나 bom + segments 의 raw 를 이으면 원문과 같다.
 *
 * kind: owned(우리 블록) · retired(옛 우리 블록) · foreign(남의 블록) · manual(마커 밖의 글, 제목마다 하나) · broken(짝이 맞지 않는 마커)
 * issues 가 비어 있지 않으면 어디까지가 블록인지 알 수 없으므로 파일을 고치지 않는다.
 * 코드 울타리와 들여쓴 코드 안의 마커와 제목은 본문이다. heading 은 raw 의 맨 앞 그대로다(Setext 면 밑줄까지).
 * prose 는 raw 에서 코드 울타리를 뺀 글이다. 예시로 적은 명령을 지시로 읽지 않도록 진단은 이것을 본다.
 * shortcut: 들여쓴 코드는 prose 에 남는다. 목록 속의 글과 가리려면 목록 깊이를 알아야 한다. 오탐이 보이면 Markdown 파서를 쓴다.
 * @returns {{bom:string, eol:string, segments:{kind:string, id?:string, heading?:string, line:number, raw:string, prose:string, duplicate?:boolean, reason?:string}[],
 *            issues:{reason:"unclosed-begin"|"unmatched-end"|"mismatched-end"|"duplicate-marker", marker:string, line:number}[]}}
 */
export function parseInstructionSegments(raw) {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "", body = raw.slice(bom.length);
  const segments = [], issues = [];
  // paragraph 는 지금 조각에서 이어지고 있는 문단의 자리다. 밑줄이 오면 거기서부터 새 제목이다.
  let open = null, manual = null, fence = null, paragraph = null, line = 0;
  const broken = (reason, segment) => {
    segments.push({ kind: "broken", ...segment, reason });
    issues.push({ reason, marker: segment.id, line: segment.line });
  };
  // 마지막 줄에 줄바꿈이 없어도, 줄 안에 \r 만 있어도 글자를 잃지 않게 \n 으로만 자른다.
  for (const lineRaw of body.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const text = lineRaw.replace(/\r?\n$/, ""), ticks = FENCE.exec(text);
    line += 1;
    let marker = null, isHeading = false, starts = false;
    const isCode = Boolean(fence || (ticks && !(ticks[1][0] === "`" && ticks[2].includes("`")))), prose = isCode ? "" : lineRaw;
    if (fence) {
      if (ticks && ticks[1][0] === fence.char && ticks[1].length >= fence.length && /^[ \t]*$/.test(ticks[2])) fence = null;
    } else if (isCode) {
      // ``` 뒤에 ` 가 또 있으면 울타리가 아니라 한 줄짜리 코드다.
      fence = { char: ticks[1][0], length: ticks[1].length };
    } else {
      marker = MARKER.exec(text);
      isHeading = HEADING.test(text);
      starts = isHeading || BEGIN_LIKE.test(text);
    }
    if (marker?.[1] === "BEGIN") {
      if (open) broken("unclosed-begin", open);
      manual = paragraph = null;
      open = { id: marker[2], line, raw: lineRaw, prose };
    } else if (open) {
      open.raw += lineRaw;
      open.prose += prose;
      if (!marker) continue;
      const { id } = open;
      if (marker[2] === id) segments.push({ kind: OWNED.has(id) ? "owned" : RETIRED.has(id) ? "retired" : "foreign", ...open });
      else broken("mismatched-end", open);
      open = null;
    } else if (marker) {
      manual = paragraph = null;
      broken("unmatched-end", { id: marker[2], line, raw: lineRaw, prose });
    } else {
      if (!manual || starts) segments.push(manual = { kind: "manual", line, raw: "", prose: "", ...(isHeading && { heading: text }) });
      const isUnderline = paragraph && !isCode && UNDERLINE.test(text);
      if (isUnderline) {
        const { raw: at, prose: from, line: first } = paragraph, title = { kind: "manual", line: first, raw: manual.raw.slice(at), prose: manual.prose.slice(from) };
        if (at) { manual.raw = manual.raw.slice(0, at); manual.prose = manual.prose.slice(0, from); segments.push(title); } else segments[segments.length - 1] = title;
        manual = title;
        manual.heading = manual.raw + text;
      }
      if (isCode || starts || isUnderline || NOT_PARAGRAPH.test(text)) paragraph = null;
      else if (!INDENTED.test(text)) paragraph ??= { raw: manual.raw.length, prose: manual.prose.length, line };
      manual.raw += lineRaw;
      manual.prose += prose;
    }
  }
  if (open) broken("unclosed-begin", open);
  const seen = new Map();
  for (const segment of segments) {
    if (segment.kind !== "owned") continue;
    const first = seen.get(segment.id);
    if (!first) { seen.set(segment.id, segment); continue; }
    first.duplicate = segment.duplicate = true;
    issues.push({ reason: "duplicate-marker", marker: segment.id, line: segment.line });
  }
  return { bom, eol: body.includes("\r\n") ? "\r\n" : "\n", segments, issues };
}

export const joinSegments = ({ bom, segments }) => bom + segments.map((segment) => segment.raw).join("");

/** 마커가 손상되어 사용자 글과 블록을 가를 수 없다. 이 오류가 나면 파일은 그대로다. */
export class BrokenMarkerError extends Error {
  constructor(issues, file = "") {
    super(`손상·중복 마커가 있어 지시 파일을 수정할 수 없습니다(${issues.map((issue) => `${issue.reason}:${issue.marker}@L${issue.line}`).join(", ")})`);
    this.name = "BrokenMarkerError";
    this.code = "BROKEN_MARKER";
    this.file = file;
    this.issues = issues;
  }
}

// ---- 읽기와 백업 -----------------------------------------------------------
export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** 지시 파일의 바이트와 조각. 없으면 null. UTF-8 이 아니면 다시 쓸 때 글자가 깨지므로 issues 로 알린다. */
export function readInstructionFile(file) {
  let bytes;
  try { bytes = fs.readFileSync(file); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  const text = bytes.toString("utf8"), parsed = parseInstructionSegments(text);
  if (!Buffer.from(text, "utf8").equals(bytes)) parsed.issues.unshift({ reason: "invalid-utf8", marker: "-", line: 1 });
  return { bytes, text, sha256: sha256(bytes), ...parsed };
}

/** 지금 파일이 그 해시인지. 없는 파일은 null 로 견준다. */
export const hasHash = (file, expected) => (fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null) === expected;

const isLink = (file) => { try { return fs.lstatSync(file).isSymbolicLink(); } catch { return false; } };

/**
 * 바꿔 넣기 직전에 부를 검사. 실제 파일이 real 그대로이고 내용이 그 해시면 true 다.
 * 그사이 링크가 다른 파일로 바뀌었거나, 끊어진 링크라 바꿔 넣으면 링크가 사라질 때도 false 다.
 */
export function fileGuard(file, expected, real = pathKey(file)) {
  return () => pathKey(file) === real && (fs.existsSync(file) || !isLink(file)) && hasHash(file, expected);
}

/** 적용 기록과 백업을 두는 폴더. */
export const instructionStateDir = (dotHome, id) => path.join(dotHome, "state", "instructions", id);
/** 기록 폴더의 이름. 되돌리기가 받는 ID 이기도 하다. */
export const stateId = (now = new Date()) => now.toISOString().replace(/[:.]/g, "-");

/** 원본 바이트를 dir 에 남기고 다시 읽어 해시를 견준다. 다르면 예외를 내므로, 지시 파일을 쓰기 전에 부른다. */
export function backupBytes(dir, name, bytes) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, name);
  fs.writeFileSync(target, bytes, { flag: "wx" });
  if (!hasHash(target, sha256(bytes))) throw new Error(`백업을 다시 읽으니 원본과 다릅니다: ${target}`);
  return target;
}

// ---- 호스트가 읽는 파일 -----------------------------------------------------
/** 호스트별 전역 지시문 파일. */
export const globalInstructionFiles = ({ home, env }) => {
  const files = {
    claude: path.join(home, ".claude", "CLAUDE.md"),
    codex: path.join(home, ".codex", "AGENTS.md"),
    antigravity: path.join(home, ".gemini", "GEMINI.md"),
    opencode: path.join(home, ".config", "opencode", "AGENTS.md"),
    grok: path.join(grokHome({ home, env }), "AGENTS.md"),
  };
  return ALL_HOSTS.map((host) => [host, files[host]]);
};

/** Orca 가 만들고 되돌려 놓는 폴더. 여기 있는 지시 파일은 고치지 않는다. */
const ORCA_MANAGED = /(?:^|\/)orca\/(?:codex-accounts|codex-runtime-home|claude-profiles|acp-instructions-folders)\//i;

/**
 * 호스트마다 무엇을 어떤 순서로 읽는지. role 이 source 이고 writable 인 것만 고친다. mirror(계정별 사본)는 견주기만 한다.
 * 링크를 따라가면 계정별 사본이나 Orca 의 파일에 닿는 source 는 writable 이 false 다.
 * 읽는 순서와 한도는 2027-01-01 의 각 호스트 공식 문서 기준이다. 호스트 판이 바뀌면 다시 확인한다.
 */
export function instructionSources({ home, env }) {
  const files = Object.fromEntries(globalInstructionFiles({ home, env })), beside = (file, name) => path.join(path.dirname(file), name);
  // 같은 실제 파일을 둘이 가리키면 링크가 아닌 쪽이 주인이다. 주인이 원본이면 그 사본은 따로 세지 않는다.
  const owns = (file) => !isLink(file) && !isLink(path.dirname(file)), codexKey = pathKey(files.codex);
  const mirrors = uniqueDirs(codexHomes({ home, env }).map((dir) => path.join(dir, "AGENTS.md")).filter((file) => fs.existsSync(file) && (pathKey(file) !== codexKey || (owns(file) && !owns(files.codex)))));
  const mirrorKeys = new Set(mirrors.filter(owns).map(pathKey));
  const isWritable = (file) => {
    const key = pathKey(file), inHome = path.relative(pathKey(home), key), real = inHome.startsWith("..") || path.isAbsolute(inHome) ? key : inHome;
    const outside = relative => path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep);
    if (outside(inHome) && (!outside(path.relative(home, file)) || isLink(file) || isLink(path.dirname(file)))) return false;
    if (isLink(file)) {
      try { if (!fs.statSync(file).isFile()) return false; } catch { return false; }
    }
    return !mirrorKeys.has(key) && !ORCA_MANAGED.test(real.replaceAll("\\", "/"));
  };
  const sources = [
    { host: "claude", role: "source", file: files.claude, reads: "always" },
    { host: "codex", role: "source", file: files.codex, reads: "first-nonempty", overriddenBy: beside(files.codex, "AGENTS.override.md"), limitBytes: 32_768 },
    ...mirrors.map((file) => ({ host: "codex", role: "mirror", file, of: files.codex })),
    { host: "antigravity", role: "source", file: files.antigravity, reads: "merge", limitBytes: 24_000 },
    { host: "opencode", role: "source", file: files.opencode, reads: "first-existing", fallback: files.claude },
    { host: "grok", role: "source", file: files.grok, reads: "merge", alsoReads: [files.claude], compatConfig: beside(files.grok, "config.toml") },
  ];
  return sources.map((source) => ({ ...source, writable: source.role === "source" && isWritable(source.file) }));
}

/** Grok 설정에서 Claude 지시 읽기를 껐는지(compat.claude.agents = false). 읽기만 하고 쓰지 않는다. */
export function claudeCompatOff(file) {
  try { return tomlValue(fs.readFileSync(file, "utf8"), ["compat", "claude", "agents"]) === "false"; } catch { return false; }
}

/**
 * 호스트마다 고유 파일(directFiles)과 실제로 읽는 파일(effectiveFiles). 있는 파일만 담는다.
 * @param read 경로 → readInstructionFile 의 결과. 한 번 읽은 것을 함께 쓰려고 받는다
 */
export function resolveReads(sources, read = readInstructionFile) {
  const exists = (file) => read(file) !== null;
  // 읽지 못한 override 는 비어 있는지 알 수 없다. 쓰이는 것으로 보고 손상을 알린다.
  const isActive = (file) => { const doc = file && read(file); return Boolean(doc && (doc.issues.length || doc.text.trim())); };
  return sources.filter((source) => source.role === "source").map((source) => {
    const { file, reads, overriddenBy, fallback, alsoReads, compatConfig } = source;
    const own = isActive(overriddenBy) ? overriddenBy : file;
    const wanted = reads === "first-existing" && !exists(file) ? [fallback] : [own, ...(alsoReads && !claudeCompatOff(compatConfig) ? alsoReads : [])];
    return { ...source, directFiles: [overriddenBy, file].filter((target) => target && exists(target)), effectiveFiles: wanted.filter(exists) };
  });
}
