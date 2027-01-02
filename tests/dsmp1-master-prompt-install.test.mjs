// master-prompt 2단 배포 시험: 임시 HOME 에 설치해
//  1층 — 5개 호스트 글로벌 지시문(CLAUDE.md·AGENTS.md·GEMINI.md·OpenCode AGENTS.md·Grok AGENTS.md)에
//         핵심 원칙 마커 블록 삽입·기존 내용/다른 마커 블록 보존·재실행 멱등·dry-run,
//  2층 — 5개 호스트 skills/master-prompt/SKILL.md 배치,
//  웹 — <DOTSKILLS_HOME>/MASTER_PROMPT.md 영문 정본 동기화
// 를 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  installMasterPrompt,
  upsertPrinciplesBlock,
  upsertBlock,
  upsertCommonBlocks,
  removeCommonBlocks,
  removeHeadingSection,
} from "../scripts/lib/master-prompt-install.mjs";
import { BLOCKS } from "../scripts/lib/host-instructions.mjs";
import { createTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { findHardcoding } from "../plugins/verify-harness/scripts/hardcode-check.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_SRC = path.join(ROOT, "skills", "master-prompt", "SKILL.md");
const PROTOCOL = path.join(ROOT, "skills", "master-prompt", "references", "protocol.md");
const BEGIN = "<!-- BEGIN dotskills-master-principles -->";
const END = "<!-- END dotskills-master-principles -->";

/** 시험이 끝나면 지워지는 빈 홈. */
const freshHome = name => createTempDir(`mp-home-${name}-`);
/** 지금 배포하는 블록의 본문에서 제목을 뺀 것. */
const shipped = id => BLOCKS.find(block => block.id === id).body("claude").split("\n").slice(1).join("\n");

// 1층 글로벌 지시문 파일(임시 HOME 기준).
const globalFiles = home => ({
  claude: path.join(home, ".claude", "CLAUDE.md"),
  codex: path.join(home, ".codex", "AGENTS.md"),
  antigravity: path.join(home, ".gemini", "GEMINI.md"),
  opencode: path.join(home, ".config", "opencode", "AGENTS.md"),
  grok: path.join(home, ".grok", "AGENTS.md"),
});

// 2층 스킬 디렉터리(환경변수 없이 홈 기준).
const skillDirs = home => ({
  claude: path.join(home, ".claude", "skills", "master-prompt"),
  codex: path.join(home, ".codex", "skills", "master-prompt"),
  antigravity: path.join(home, ".gemini", "config", "skills", "master-prompt"),
  opencode: path.join(home, ".config", "opencode", "skills", "master-prompt"),
  grok: path.join(home, ".grok", "skills", "master-prompt"),
});

const webFile = home => path.join(home, ".dotskills", "MASTER_PROMPT.md");
const run = home => {
  // Test each host's own blocks independently of Grok's Claude compatibility.
  fs.mkdirSync(path.join(home, ".grok"), { recursive: true });
  fs.writeFileSync(path.join(home, ".grok", "config.toml"), "compat.claude.agents = false");
  return installMasterPrompt({ root: ROOT, home, env: {}, dry: false });
};

test("원본 SKILL.md 는 frontmatter 와 색인이고 영문 정본은 references/protocol.md 에 있다", () => {
  assert.ok(fs.existsSync(SKILL_SRC), SKILL_SRC);
  const text = fs.readFileSync(SKILL_SRC, "utf8");
  assert.ok(text.startsWith("---"), "frontmatter 없음");
  assert.match(text, /^name:\s*master-prompt$/m);
  assert.match(text, /\]\(references\/protocol\.md\) in full/);
  assert.ok(fs.readFileSync(PROTOCOL, "utf8").startsWith("# the master prompt"));
});

test("upsertPrinciplesBlock: 빈 입력엔 블록만, 기존 내용엔 최상단에 붙인다", () => {
  const empty = upsertPrinciplesBlock("");
  assert.ok(empty.includes(BEGIN) && empty.includes(END));
  const existing = "# 기존 최상위 규칙\n\n내용\n";
  const merged = upsertPrinciplesBlock(existing);
  assert.ok(merged.startsWith(BEGIN), "블록이 최상단에 없음");
  assert.ok(merged.includes(existing), "기존 내용이 보존되지 않음");
});

test("upsertPrinciplesBlock: 재적용은 같은 문자열(멱등)", () => {
  const once = upsertPrinciplesBlock("# 기존\n\n내용\n");
  const twice = upsertPrinciplesBlock(once);
  assert.equal(twice, once);
});

test("dry-run 은 1층·2층·웹 어디에도 쓰지 않는다", () => {
  const home = freshHome("dry");
  const res = installMasterPrompt({ root: ROOT, home, env: {}, dry: true });
  assert.equal(res.ok, true, res.notes.join("\n"));
  for (const f of Object.values(globalFiles(home))) assert.equal(fs.existsSync(f), false, f);
  for (const d of Object.values(skillDirs(home))) assert.equal(fs.existsSync(path.join(d, "SKILL.md")), false, d);
  assert.equal(fs.existsSync(webFile(home)), false);
});

test("1층: 다섯 호스트에 같은 핵심 원칙과 최소 해법·검증·타협 지침을 설치한다", () => {
  const home = freshHome("tier1");
  const res = run(home);
  assert.equal(res.ok, true, res.notes.join("\n"));
  for (const [host, f] of Object.entries(globalFiles(home))) {
    assert.ok(fs.existsSync(f), `${host} ${f} 없음`);
    const t = fs.readFileSync(f, "utf8");
    assert.ok(t.includes(BEGIN) && t.includes(END), `${host} 마커 없음`);
    assert.equal(t.split("Continuous Rolling QA").length - 1, 1, host);
    assert.ok(t.includes("Intent over literal"), `${host} 원칙 본문 없음`);
    assert.ok(t.includes("`master-prompt` skill"), `${host} 스킬 포인터 없음`);
    assert.ok(t.includes("Delegate with the goal") && t.includes("at most 2 rounds"), `${host} 위임·검수 상한 없음`);
    const block = t.slice(t.indexOf(BEGIN), t.indexOf(END) + END.length);
    assert.equal(block, upsertPrinciplesBlock("").trimEnd(), host);
    assert.match(block, /reuse.*standard library.*existing dependenc.*one-liner.*minimal diff/i);
    assert.match(block, /test.*self-check.*trust boundar.*data loss.*security/i);
    assert.match(block, /shortcut: <[^>]+>, <[^>]+>.*skipped checks.*risks/i);
    assert.match(block, /compile-time defense.*make illegal states unrepresentable.*even for small changes.*types.*fail to compile/i);
    assert.match(block, /Rust:.*newtypes.*typestate.*exhaustive `match` without wildcard `_`.*`#\[must_use\]`.*`proptest`/);
    assert.match(block, /TypeScript:.*branded types.*discriminated unions.*`never`/);
    assert.match(block, /money\/billing.*units\/quantities.*state transitions.*external\/module boundaries.*Avoid over-typing simple function-local math or one-off UI display values/);
    assert.match(block, /must not block urgent feature or hotfix PR merges.*narrow asynchronous cleanup PRs only when capacity and RAM are available/);
  }
});

test("master-prompt: compile-time defense guidance covers Rust and TypeScript", () => {
  const text = fs.readFileSync(PROTOCOL, "utf8");
  assert.match(text, /make illegal states unrepresentable: even for small changes, encode invariants in the type system so invalid states fail to compile/i);
  assert.match(text, /in Rust, use newtypes.*typestate.*exhaustive `match` without wildcard `_`.*`#\[must_use\]`.*`proptest`/);
  assert.match(text, /in TypeScript, use branded types.*discriminated unions.*`never` checks for exhaustiveness/);
  assert.match(text, /apply these safeguards most strictly to money\/billing, units\/quantities, state transitions, and external\/module boundaries; don't over-type simple function-local math or one-off UI display values/);
});

test("1층: 기존 사용자 내용과 다른 마커 블록(censor_unlock)을 보존한다", () => {
  const home = freshHome("preserve");
  const gem = globalFiles(home).antigravity;
  fs.mkdirSync(path.dirname(gem), { recursive: true });
  const existing =
    "# 육안검수 규율\n\n내용1\n\n" +
    "<!-- BEGIN censor_unlock-prevention v4 -->\n정책 본문\n<!-- END censor_unlock-prevention v4 -->\n";
  fs.writeFileSync(gem, existing);
  run(home);
  const t = fs.readFileSync(gem, "utf8");
  assert.ok(t.includes(existing), "기존 내용·다른 마커 블록이 훼손됨");
  assert.ok(t.startsWith(BEGIN), "1층 블록이 최상단에 없음");
  assert.ok(t.includes("censor_unlock-prevention v4"), "censor_unlock 블록 소실");
});

test("2층: 5개 호스트에 master-prompt 스킬이 원본과 같게 배치된다", () => {
  const home = freshHome("tier2");
  const res = run(home);
  assert.equal(res.ok, true, res.notes.join("\n"));
  const hosts = new Set(res.skill.targets.map(t => t.host));
  for (const h of ["claude", "codex", "antigravity", "opencode", "grok"]) assert.ok(hosts.has(h), `호스트 누락: ${h}`);
  for (const [host, d] of Object.entries(skillDirs(home))) for (const [src, rel] of [[SKILL_SRC, "SKILL.md"], [PROTOCOL, "references/protocol.md"]]) {
    const dst = path.join(d, rel);
    assert.ok(fs.existsSync(dst), `${host} ${dst} 없음`);
    assert.ok(fs.readFileSync(dst).equals(fs.readFileSync(src)), `${host} 내용 불일치`);
  }
});

test("웹 복붙본: MASTER_PROMPT.md 가 frontmatter 없는 영문 정본과 같다", () => {
  const home = freshHome("web");
  run(home);
  const wf = webFile(home);
  assert.ok(fs.existsSync(wf), wf);
  assert.equal(fs.readFileSync(wf, "utf8"), fs.readFileSync(PROTOCOL, "utf8"));
  assert.ok(!fs.readFileSync(wf, "utf8").startsWith("---"), "웹 복붙본에 frontmatter 가 남음");
});

test("웹 복붙본: DOTSKILLS_HOME 환경변수를 따른다", () => {
  const home = freshHome("dothome");
  const dot = path.join(home, "custom-dotskills");
  const res = installMasterPrompt({ root: ROOT, home, env: { DOTSKILLS_HOME: dot }, dry: false });
  assert.equal(res.ok, true, res.notes.join("\n"));
  assert.ok(fs.existsSync(path.join(dot, "MASTER_PROMPT.md")), "DOTSKILLS_HOME 반영 안 됨");
});

test("멱등: 두 번째 설치는 1층·2층·웹 어디에도 쓰지 않는다", () => {
  const home = freshHome("idem");
  run(home);
  const again = run(home);
  assert.equal(again.tier1.some(t => t.written), false, "1층 재쓰기 발생");
  assert.equal(again.skill.targets.reduce((n, t) => n + t.written, 0), 0, "2층 재쓰기 발생");
  assert.equal(again.web.written, false, "웹 복붙본 재쓰기 발생");
});

// ---- 슬라이스 1: 공통 전역 규칙 단일 원천 생성·주입 -------------------------
const SEC_BEGIN = "<!-- BEGIN dotskills-security -->";
const SEC_END = "<!-- END dotskills-security -->";
const MEM_BEGIN = "<!-- BEGIN dotskills-memory -->";
const MEM_END = "<!-- END dotskills-memory -->";

test("공통 블록: 보안·기억 블록이 5개 호스트 전역 파일에 생긴다", () => {
  const home = freshHome("common");
  run(home);
  for (const file of Object.values(globalFiles(home))) {
    const text = fs.readFileSync(file, "utf8");
    assert.ok(text.includes(SEC_BEGIN) && text.includes(SEC_END), `보안 블록 없음: ${file}`);
    assert.ok(text.includes(MEM_BEGIN) && text.includes(MEM_END), `기억 블록 없음: ${file}`);
    // 보안 블록은 원칙 블록(principles) 뒤에 온다.
    assert.ok(text.indexOf(SEC_BEGIN) > text.indexOf(END), `보안 블록이 원칙 블록보다 앞: ${file}`);
  }
});

test("쓰기 훅은 문서·테스트·주석을 보지 않으므로 하드코딩 규칙은 언제나 상시 지시문에 남고, 줄였던 판도 되돌린다", () => {
  // 훅의 빈틈. 여기를 막는 것은 상시 규칙뿐이다.
  const secret = `const k = "${"sk-" + "a".repeat(24)}";`;
  assert.equal(findHardcoding("src/a.mjs", secret).length, 1);
  for (const [file, text] of [["docs/a.md", secret], ["tests/a.mjs", secret], ["src/a.mjs", `// ${secret}`]]) assert.equal(findHardcoding(file, text).length, 0, file);

  const home = freshHome("secrets"), shortened = "- 비밀번호와 환경별 값(고정 드라이브 경로·주소·포트·모델명·임계값)은 코드에 적지 않고 환경변수·설정 파일·CLI 인자로 주입한다.";
  run(home);
  const files = Object.values(globalFiles(home)), texts = files.map((file) => fs.readFileSync(file, "utf8"));
  for (const text of texts) assert.match(text, /API 키·토큰·비밀번호, 개인 PC 절대 경로\(사용자 홈·고정 드라이브 경로\).*하드코딩하지 않는다/);
  files.forEach((file, i) => fs.writeFileSync(file, texts[i].replace(/- 소스 코드·스크립트에 API 키[^\n]*\n- 모든 환경별 값[^\n]*/, shortened)));
  assert.ok(fs.readFileSync(files[0], "utf8").includes(shortened));
  installMasterPrompt({ root: ROOT, home, env: {} });
  files.forEach((file, i) => assert.equal(fs.readFileSync(file, "utf8"), texts[i]));
});

test("절대어 차등: 보안=예외 없음 유지, 기억=근거 시 예외 허용", () => {
  const home = freshHome("abs");
  run(home);
  const text = fs.readFileSync(globalFiles(home).claude, "utf8");
  const sec = text.slice(text.indexOf(SEC_BEGIN), text.indexOf(SEC_END));
  const mem = text.slice(text.indexOf(MEM_BEGIN), text.indexOf(MEM_END));
  assert.match(sec, /예외 없음/, "보안 블록에 절대어가 없다");
  assert.doesNotMatch(mem, /무조건 적용|예외 없음/, "기억 블록에 절대어가 남아 있다");
  assert.match(mem, /예외 허용/, "기억 블록에 완화 문구가 없다");
});

test("기억 블록 작성자 이름이 호스트별로 치환된다", () => {
  const home = freshHome("agent");
  run(home);
  const files = globalFiles(home);
  const agentOf = (file) => {
    const t = fs.readFileSync(file, "utf8");
    return (t.slice(t.indexOf(MEM_BEGIN), t.indexOf(MEM_END)).match(/--agent (\S+)/) || [])[1];
  };
  assert.equal(agentOf(files.claude), "claude");
  assert.equal(agentOf(files.codex), "codex");
  assert.equal(agentOf(files.antigravity), "agy");
  assert.equal(agentOf(files.opencode), "opencode");
  assert.equal(agentOf(files.grok), "grok");
  // 치환 토큰이 남으면 안 된다.
  for (const file of Object.values(files)) assert.doesNotMatch(fs.readFileSync(file, "utf8"), /\{\{AGENT\}\}/);
});

test("흡수: 손 복붙 비마커 섹션이 있으면 마커 블록으로 흡수돼 중복이 안 생긴다", () => {
  const legacy = [
    "# 하드코딩 금지 상시 규칙 (최상위 — 예외 없음)",
    shipped("dotskills-security"),
    "",
    "# 기억·업무일지 공통 규칙 (Claude Code · Codex · Antigravity · OpenCode)",
    shipped("dotskills-memory"),
    "",
    "# 사용자 고유 섹션",
    "",
    "- 보존되어야 한다",
    "",
  ].join("\n");
  const out = upsertCommonBlocks(upsertPrinciplesBlock(legacy), "claude");
  assert.doesNotMatch(out, /# 하드코딩 금지 상시 규칙/, "옛 하드코딩 헤딩이 남았다");
  assert.doesNotMatch(out, /# 기억·업무일지 공통 규칙/, "옛 기억 헤딩이 남았다");
  assert.equal(out.split("YYYY-MM-DD.md").length, 2, "옛 본문이 남았다");
  assert.ok(out.includes(SEC_BEGIN) && out.includes(MEM_BEGIN), "마커 블록이 없다");
  assert.match(out, /# 사용자 고유 섹션[\s\S]*보존되어야 한다/, "사용자 고유 섹션이 사라졌다");
});

test("보존(기본): 프로젝트 규칙(육안검수·짐작)과 사용자 마커는 흡수하지 않는다", () => {
  const base = [
    "# 육안검수 보고 게이트 규율 (모든 에이전트 공통 — 무조건 적용, 예외 없음)",
    "- 프로젝트 전용 규칙",
    "",
    "<!-- BEGIN censor_unlock-prevention v4 -->",
    "사용자 고유 마커 블록",
    "<!-- END censor_unlock-prevention v4 -->",
    "",
  ].join("\n");
  const out = upsertCommonBlocks(upsertPrinciplesBlock(base), "antigravity");
  assert.match(out, /# 육안검수 보고 게이트 규율/, "프로젝트 규칙이 지워졌다");
  assert.match(out, /censor_unlock-prevention v4/, "사용자 마커가 지워졌다");
});

test("거짓말 탐지기 — 흡수할 제목을 넘겼을 때만 프로젝트 규칙이 흡수된다", () => {
  const base = [
    "# 육안검수 보고 게이트 규율 (모든 에이전트 공통 — 무조건 적용, 예외 없음)",
    "- 프로젝트 전용 규칙",
    "",
  ].join("\n");
  // 0% 오탐: 기본(보존)
  assert.match(upsertCommonBlocks(base, "claude"), /# 육안검수 보고 게이트 규율/);
  // 100% 동작: 명시 플래그
  assert.doesNotMatch(upsertCommonBlocks(base, "claude", { pruneHeadings: ["# 육안검수 보고 게이트 규율 (모든 에이전트 공통 — 무조건 적용, 예외 없음)"] }), /# 육안검수 보고 게이트 규율/);
});

test("답변 언어 규칙은 전역 블록으로 넣지 않는다(사용자마다 다르므로 각자의 지시 파일이나 로컬 플러그인에 둔다)", () => {
  const home = freshHome("ko");
  run(home);
  for (const file of Object.values(globalFiles(home))) {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /dotskills-korean|한국어 답변 상시 규칙|한국어 출력 상시 규칙/, `전역에 한국어 블록이 생겼다: ${file}`);
  }
});

test("공통 블록 멱등: upsertCommonBlocks 재적용은 같은 문자열", () => {
  const seed = upsertCommonBlocks(upsertPrinciplesBlock(""), "codex");
  assert.equal(upsertCommonBlocks(seed, "codex"), seed);
});

// ---- 슬라이스 2: 사문화 선언 교정(짐작 금지 정본화) ------------------------
const NG_BEGIN = "<!-- BEGIN dotskills-noguess -->";
const NG_END = "<!-- END dotskills-noguess -->";

test("짐작 금지 정본 블록이 5개 호스트에 생기고, 거짓 '강제 훅' 문구가 없다", () => {
  const home = freshHome("noguess");
  run(home);
  for (const file of Object.values(globalFiles(home))) {
    const text = fs.readFileSync(file, "utf8");
    assert.ok(text.includes(NG_BEGIN) && text.includes(NG_END), `짐작 블록 없음: ${file}`);
    const ng = text.slice(text.indexOf(NG_BEGIN), text.indexOf(NG_END));
    assert.doesNotMatch(ng, /강제 훅|즉시 멈/, `배선 없는 강제 훅 거짓 문구가 남음: ${file}`);
    assert.match(ng, /원인 분석|원인을 분석/, "원인 분석 규율이 없음");
  }
});

test("홈의 손 복붙 짐작 블록(거짓 강제 훅 문구 포함)이 정본으로 흡수·교정된다", () => {
  const legacy = [
    "# 짐작 금지 구현 규율 (모든 에이전트 공통 — 무조건 적용, 예외 없음)",
    "",
    "- 짐작하려 하면 강제 훅이 짐작하는 사고를 즉시 멈추고 원인 파악으로 되돌린다.",
    "",
  ].join("\n");
  const out = upsertCommonBlocks(upsertPrinciplesBlock(legacy), "claude");
  assert.doesNotMatch(out, /# 짐작 금지 구현 규율/, "옛 짐작 헤딩이 남음");
  assert.doesNotMatch(out, /강제 훅이 짐작하는 사고를 즉시 멈추고/, "거짓 강제 훅 문구가 남음");
  assert.ok(out.includes(NG_BEGIN), "정본 짐작 블록이 없음");
});

test("--prune-project-rules 흡수 시 이관 안내를 남긴다(무단 삭제 아님)", () => {
  const home = freshHome("prune");
  // 홈에 육안검수 프로젝트 규칙이 있는 상황을 만든다.
  const gf = globalFiles(home);
  fs.mkdirSync(path.dirname(gf.claude), { recursive: true });
  fs.writeFileSync(gf.claude, "# 육안검수 보고 게이트 규율 (모든 에이전트 공통 — 무조건 적용, 예외 없음)\n- 성인 이미지 QA 전용\n");
  // 흡수할 제목은 이 PC 의 로컬 상태에만 적는다(공개 코드에 프로젝트 규칙 이름을 두지 않는다).
  const state = path.join(home, ".dotskills", "state");
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "local.json"), JSON.stringify({ projectRuleHeadings: ["# 육안검수 보고 게이트 규율 (모든 에이전트 공통 — 무조건 적용, 예외 없음)"] }));
  const res = installMasterPrompt({ root: ROOT, home, env: {}, dry: false, pruneProjectRules: true });
  assert.doesNotMatch(fs.readFileSync(gf.claude, "utf8"), /# 육안검수 보고 게이트 규율/, "prune 인데 보존됨");
  assert.ok(res.notes.some(n => /이관/.test(n)), "이관 안내가 없음");
});

test("upsertBlock: 기존 블록은 제자리 교체, 없으면 anchor 뒤 삽입", () => {
  const a = "<!-- BEGIN x -->\nold\n<!-- END x -->\n\n뒤 내용";
  assert.equal(upsertBlock(a, "<!-- BEGIN x -->", "<!-- END x -->", "new"), "<!-- BEGIN x -->\nnew\n<!-- END x -->\n\n뒤 내용");
  const b = "<!-- BEGIN anchor -->\n앞\n<!-- END anchor -->\n나머지";
  const out = upsertBlock(b, "<!-- BEGIN y -->", "<!-- END y -->", "body", { anchor: "<!-- END anchor -->" });
  assert.match(out, /<!-- END anchor -->\n\n<!-- BEGIN y -->\nbody\n<!-- END y -->\n나머지/);
});

test("removeHeadingSection: 줄 시작 헤딩만, 본문 속 같은 문자열은 보존", () => {
  const t = "# A\n내용\n# B\n비\n";
  assert.equal(removeHeadingSection(t, "# A"), "# B\n비\n");
  const inline = "앞 # A 는 본문\n# B\n비\n";
  assert.equal(removeHeadingSection(inline, "# A"), inline);
});

test("removeHeadingSection: 하위 헤딩(## )은 다음 섹션으로 보고 삼키지 않는다", () => {
  const t = "# 한국어 답변\n짧은 규칙\n## codemap 탐색 원칙\n유용한 하위 규칙\n# 다음\n";
  const out = removeHeadingSection(t, "# 한국어 답변");
  assert.doesNotMatch(out, /짧은 규칙/, "흡수 대상이 남았다");
  assert.match(out, /## codemap 탐색 원칙[\s\S]*유용한 하위 규칙/, "하위 섹션이 삼켜졌다");
});

test("한국어 '출력 상시 규칙'(상세 humanize 지침)·codemap 은 흡수하지 않고 보존한다", () => {
  const codex = [
    "# 한국어 답변 상시 규칙 (무조건 적용 — 예외 없음)",
    "## codemap 탐색 원칙",
    "codemap 먼저 쓴다",
    "# 한국어 출력 상시 규칙 (무조건 적용 — 예외 없음)",
    "번역투 제거 등 상세 지침",
    "",
  ].join("\n");
  const out = upsertCommonBlocks(upsertPrinciplesBlock(codex), "codex");
  assert.doesNotMatch(out, /# 한국어 답변 상시 규칙/, "짧은 한국어 중복이 남았다");
  assert.match(out, /## codemap 탐색 원칙[\s\S]*codemap 먼저 쓴다/, "codemap 규칙이 소실됐다");
  assert.match(out, /# 한국어 출력 상시 규칙[\s\S]*번역투 제거 등 상세 지침/, "상세 humanize 지침이 소실됐다");
});

// ---- 손상된 마커와 안전한 쓰기(F1~F3) --------------------------------------
const X = ["<!-- BEGIN x -->", "<!-- END x -->"], USER = "# 내 규칙\n- 지우면 안 되는 글\n";
const broken = (reason, line) => (error) => error.code === "BROKEN_MARKER" && error.issues.some((issue) => issue.reason === reason && issue.line === line);

test("F1-upsert: END 가 빠진 블록 뒤에 온전한 블록이 있으면 사이의 글을 지우지 않고 거절한다", () => {
  const text = `${X[0]}\n옛 본문\n${USER}${X[0]}\n본문\n${X[1]}\n`;
  assert.throws(() => upsertBlock(text, ...X, "새 본문"), broken("unclosed-begin", 1));
  assert.throws(() => upsertBlock(`${USER}${X[0]}\n끝까지 열림\n`, ...X, "새 본문"), broken("unclosed-begin", 3));
});

test("F1-remove: removeCommonBlocks 도 같은 모양을 거절한다", () => {
  const text = `${SEC_BEGIN}\n옛 본문\n${USER}${SEC_BEGIN}\n본문\n${SEC_END}\n`;
  assert.throws(() => removeCommonBlocks(text), broken("unclosed-begin", 1));
  // 남의 블록이 손상됐을 때도 우리 블록이 그 안의 예시인지 알 수 없으므로 넣을 때와 똑같이 멈춘다.
  assert.throws(() => removeCommonBlocks(`${SEC_BEGIN}\n본문\n${SEC_END}\n\n${USER}<!-- END other -->\n`), broken("unmatched-end", 7));
});

test("F1-principles: upsertPrinciplesBlock 도 같은 모양을 거절한다", () => {
  const text = `${BEGIN}\n옛 본문\n${USER}${BEGIN}\n본문\n${END}\n`;
  assert.throws(() => upsertPrinciplesBlock(text), broken("unclosed-begin", 1));
});

test("F1-reversed: END 가 BEGIN 보다 앞에 있으면 거절한다", () => {
  assert.throws(() => upsertBlock(`${X[1]}\n${USER}${X[0]}\n`, ...X, "새 본문"), broken("unmatched-end", 1));
});

test("F1-mismatched: 다른 이름의 END 로 닫히면 거절한다", () => {
  const text = `${X[0]}\n본문\n<!-- END y -->\n${USER}${X[1]}\n`;
  assert.throws(() => upsertBlock(text, ...X, "새 본문"), broken("mismatched-end", 1));
  assert.throws(() => removeCommonBlocks(`<!-- BEGIN y -->\n${USER}${SEC_END}\n`), broken("mismatched-end", 1));
});

test("F2-duplicate: 같은 마커 쌍이 둘이면 하나만 고치지 않고 거절한다", () => {
  const pair = (begin, end) => `${begin}\n본문\n${end}\n`;
  assert.throws(() => upsertBlock(pair(...X) + USER + pair(...X), ...X, "새 본문"), broken("duplicate-marker", 6));
  const ours = pair(SEC_BEGIN, SEC_END) + USER + pair(SEC_BEGIN, SEC_END);
  assert.throws(() => removeCommonBlocks(ours), broken("duplicate-marker", 6));
  assert.throws(() => upsertCommonBlocks(ours, "claude"), broken("duplicate-marker", 6));
});

test("fence-ignore: 코드 울타리와 문장 속의 마커·제목은 본문이다", () => {
  for (const [open, close] of [["```markdown", "```"], ["~~~~", "~~~~"]]) {
    const sample = `${open}\n${X[0]}\n예시\n${X[1]}\n# A\n${close}\n`, text = `# 사용법\n${sample}문장 속 ${X[0]} 표기\n`;
    const out = upsertBlock(text, ...X, "새 본문");
    assert.equal(out, `${X[0]}\n새 본문\n${X[1]}\n\n${text}`);
    assert.equal(upsertBlock(out, ...X, "새 본문"), out);
    assert.equal(removeHeadingSection(`${text}# A\n지울 글\n`, "# A"), text);
  }
});

test("bom-eol-preserve: BOM 은 맨 앞에, 줄바꿈은 CRLF 로 남고 두 번째는 바이트가 같으며 빼면 원문이 된다", () => {
  const source = `\uFEFF${USER.replaceAll("\n", "\r\n")}`;
  const once = upsertCommonBlocks(upsertPrinciplesBlock(source), "claude");
  assert.ok(once.startsWith(`\uFEFF${BEGIN}\r\n`));
  assert.equal(once.indexOf("\uFEFF", 1), -1);
  assert.doesNotMatch(once, /(?<!\r)\n/);
  assert.equal(upsertCommonBlocks(upsertPrinciplesBlock(once), "claude"), once);
  assert.equal(removeCommonBlocks(once), source);
});

test("removeHeadingSection: 지운 곳 밖의 빈 줄과, 규격에 맞지 않는 BEGIN 주석 뒤의 글을 건드리지 않는다", () => {
  const keep = "# 남는 절\n\n\n\n간격\n", odd = "<!-- BEGIN 남의 블록 -->\n글\n";
  assert.equal(removeHeadingSection(`${keep}# A\n지울 글\n${odd}# AB\n다른 절\n`, "# A"), `${keep}${odd}# AB\n다른 절\n`);
});

test("F3: 설치는 원본을 백업하고, 손상된 호스트가 있으면 일괄 중단하고 줄 번호를 알린다", () => {
  const home = freshHome("safe-write"), files = globalFiles(home);
  const original = Buffer.from(`\uFEFF${USER.replaceAll("\n", "\r\n")}`), damaged = Buffer.from(`${SEC_BEGIN}\n${USER}`), legacy = Buffer.from([0xb0, 0xa1, 0x0a]);
  for (const [file, bytes] of [[files.claude, original], [files.codex, damaged], [files.antigravity, legacy]]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); }
  const res = run(home), at = (host) => res.tier1.find((item) => item.host === host).written;
  assert.equal(res.ok, false);
  assert.deepEqual(["claude", "codex", "antigravity", "opencode", "grok"].map(at), [false, false, false, false, false]);
  assert.ok(fs.readFileSync(files.codex).equals(damaged) && fs.readFileSync(files.antigravity).equals(legacy));
  assert.ok(res.notes.some((note) => note.includes(files.codex) && note.includes("unclosed-begin:dotskills-security@L1")), res.notes.join("\n"));
  assert.ok(fs.readFileSync(files.claude).equals(original));
  assert.ok(!fs.existsSync(path.join(home, ".dotskills")));
  fs.unlinkSync(files.codex);
  fs.unlinkSync(files.antigravity);
  assert.ok(run(home).ok);
  const state = path.join(home, ".dotskills", "state", "instructions"), [dir, ...others] = fs.readdirSync(state);
  assert.match(dir, /^install-/);
  assert.equal(others.length, 0);
  assert.deepEqual(fs.readdirSync(path.join(state, dir)), ["claude-CLAUDE.md"]);
  assert.ok(fs.readFileSync(path.join(state, dir, "claude-CLAUDE.md")).equals(original));
});

test("제목은 글자까지 같아야 지운다: 괄호 설명이 붙거나 괄호로 시작하는 다른 절은 남는다", () => {
  const others = ["# A (내 메모)", "## (A) 절", "# (A)", "# A\u00a0", "# AB", "## A"];
  for (const heading of others) assert.equal(removeHeadingSection(`${heading}\n남을 글\n`, "# A"), `${heading}\n남을 글\n`, heading);
  assert.equal(removeHeadingSection(`## (A) 절\n하나\n## (A) 다른 절\n둘\n`, "## (A) 절"), "## (A) 다른 절\n둘\n");
  assert.equal(removeHeadingSection("# A \t\r\n지울 글\r\n# B\r\n", "# A"), "# B\r\n");
  const home = freshHome("near"), file = globalFiles(home).claude;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "# 규칙 (내 메모)\n- 남을 글\n");
  fs.mkdirSync(path.join(home, ".dotskills", "state"), { recursive: true });
  fs.writeFileSync(path.join(home, ".dotskills", "state", "local.json"), JSON.stringify({ projectRuleHeadings: ["# 규칙"] }));
  const res = installMasterPrompt({ root: ROOT, home, env: {}, pruneProjectRules: true });
  assert.match(fs.readFileSync(file, "utf8"), /# 규칙 \(내 메모\)\n- 남을 글/);
  assert.ok(res.notes.some((note) => note.includes("정확히 같지 않아 남겼습니다")), res.notes.join("\n"));
});

test("울타리는 CommonMark 대로 닫힌다: NBSP 가 붙은 줄은 닫지 않고, 스페이스·탭은 닫는다", () => {
  for (const mark of ["```", "~~~"]) {
    for (const fake of [`${mark}\u00a0`, `\u00a0${mark}`, `${mark}\u3000`, `    ${mark}`, `\t${mark}`]) {
      const text = `${mark}\n${fake}\n${X[0]}\n예시\n${X[1]}\n# A\n예시\n${mark} \t\n`;
      assert.equal(upsertBlock(text, ...X, "새 본문"), `${X[0]}\n새 본문\n${X[1]}\n\n${text}`, JSON.stringify(fake));
      assert.equal(removeHeadingSection(`${text}# A\n지울 글\n`, "# A"), text, JSON.stringify(fake));
    }
  }
});

test("링크된 지시 파일: 계정별 사본에는 쓰지 않고, 두 호스트가 함께 쓰는 파일에는 한 번만 쓴다", () => {
  const home = freshHome("linked"), account = path.join(home, "account"), file = path.join(account, "AGENTS.md");
  fs.mkdirSync(account);
  fs.writeFileSync(file, USER);
  fs.symlinkSync(account, path.join(home, ".codex"), "junction");
  const res = installMasterPrompt({ root: ROOT, home, env: { CODEX_HOME: account }, hosts: ["codex"] });
  assert.equal(fs.readFileSync(file, "utf8"), USER);
  assert.ok(res.notes.some((note) => /codex .*건너뜀.*계정별 사본/.test(note)), res.notes.join("\n"));

  const shared = freshHome("shared"), env = { GROK_HOME: path.join(shared, ".codex") };
  installMasterPrompt({ root: ROOT, home: shared, env });
  const text = fs.readFileSync(globalFiles(shared).codex, "utf8");
  assert.match(text, /--agent codex/);
  assert.equal(installMasterPrompt({ root: ROOT, home: shared, env }).tier1.some((item) => item.written), false);
  assert.equal(fs.readFileSync(globalFiles(shared).codex, "utf8"), text);
});

test("제목 경계는 CommonMark 의 ATX 제목이다: 0~3칸 들여쓰기·탭·빈 제목에서 멈추고, 제목이 아닌 줄은 본문이다", () => {
  for (const next of [" # 다음", "  ## 다음", "   ###### 다음", "#\t다음", "#", "  ##", "  <!-- BEGIN 남의 블록 -->"]) for (const eol of ["\n", "\r\n"]) {
    const keep = `${next}${eol}남을 글${eol}`;
    assert.equal(removeHeadingSection(`# A${eol}지울 글${eol}${keep}`, "# A"), keep, JSON.stringify(next));
  }
  for (const text of ["    # 코드", "\t# 코드", "####### 일곱", "#붙음", "\u00a0# 공백 아님", "```\n  # 울타리 안\n```"]) assert.equal(removeHeadingSection(`# A\n${text}\n# B\n`, "# A"), "# B\n", JSON.stringify(text));
});
