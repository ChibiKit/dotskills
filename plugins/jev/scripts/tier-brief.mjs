/** tier-brief — 등급을 물을 때 명세 전문 대신 보내는 짧은 요약을 만든다. 모두 순수 함수다. */

const BRIEF_RISK = [
  ["money/credits", /credit|크레딧|결제|과금|price|가격|refund|환불|wallet|billing/i],
  ["auth/security", /auth|oauth|token|secret|비밀|인증|login|로그인|보안|security/i],
  ["data migration", /migration|마이그레이션|schema|스키마/i],
  ["concurrency/locks", /mutex|lock|잠금|concurren|race|동시/i],
  ["deploy/prod", /deploy|배포|production|live/i],
  ["perf/cache", /cache|캐시|perf|성능|speed|속도/i],
];

/**
 * 셸 한 줄을 인자 단위로 읽는다(순수 함수): 작은·큰따옴표로 묶은 인자는 한 토큰(따옴표 없이), `&&`·`||`·`;`·`|` 는 명령을 가르는 연산자 토큰({op})이다.
 * 정규식으로 낱말을 긁으면 따옴표 경로·하이픈 시험 이름·같은 이름의 시험이 어긋난다(dsjev1h).
 */
export function shellSegments(text) {
  const segs = [[]];
  for (const m of String(text ?? "").matchAll(/"([^"]*)"|'([^']*)'|(&&|\|\||[;|\n])|([^\s"';|&]+|&)/g)) {
    if (m[3] !== undefined) { if (segs[segs.length - 1].length) segs.push([]); continue; }
    segs[segs.length - 1].push(m[1] ?? m[2] ?? m[4]);
  }
  return segs.filter(s => s.length);
}
const toolIs = (tok, re) => re.test(String(tok).replace(/\\/g, "/").split("/").pop());

/** 게이트(또는 check)에서 바꿀 파일(allowed-paths 도구의 인자)과 시험을 읽는다(순수 함수). */
export function parseGateTokens(gate, check) {
  const files = [], gateTests = [], checkTests = [];
  const testsOf = (segs, out, skipAllowed) => {
    for (const seg of segs) {
      const ai = seg.findIndex(tok => toolIs(tok, /^(?:[a-z]+-)?allowed[-_]paths(?:\.py|\.exe)?$/i));
      if (ai !== -1) { if (skipAllowed) { files.push(...seg.slice(ai + 2)); continue; } }
      // 시험 파일 경로(.py·.ts·.mjs·.rs)
      for (const tok of seg) for (const m of tok.replace(/\\/g, "/").matchAll(/tests\/[\w/.-]+\.(?:py|ts|mjs|rs)/g)) out.push(m[0]);
      // cargo test: 크레이트(-p/--package/--manifest-path)와 --test 대상을 쌍으로 센다. 대상이 없으면 크레이트 단위 한 건.
      const ci = seg.findIndex(tok => toolIs(tok, /^cargo(?:\.exe)?$/i));
      if (ci === -1) continue;
      const rest = seg.slice(ci + 1);
      const ti = rest.findIndex(x => !x.startsWith("+") && !x.startsWith("-"));
      if (ti === -1 || rest[ti] !== "test") continue;
      const args = rest.slice(ti + 1);
      const end = args.indexOf("--");
      const own = end === -1 ? args : args.slice(0, end);   // -- 뒤는 시험 하니스 인자(필터·--nocapture)다
      const pkgs = [], targets = [];
      let manifest = null;
      for (let i = 0; i < own.length; i++) {
        const x = own[i];
        const val = () => own[++i];
        let m;
        if (x === "-p" || x === "--package") { const v = val(); if (v) pkgs.push(v); }
        else if ((m = x.match(/^--package=(.+)$/)) || (m = x.match(/^-p(.+)$/))) pkgs.push(m[1]);
        else if (x === "--manifest-path") manifest = val();
        else if ((m = x.match(/^--manifest-path=(.+)$/))) manifest = m[1];
        else if (x === "--test") { const v = val(); if (v) targets.push(v); }
        else if ((m = x.match(/^--test=(.+)$/))) targets.push(m[1]);
      }
      const fromManifest = manifest ? ((String(manifest).replace(/\\/g, "/").match(/([\w.-]+)\/Cargo\.toml$/) || [])[1] || "workspace") : null;
      const crates = pkgs.length ? pkgs : [fromManifest || "workspace"];
      if (targets.length) for (const c of crates) for (const tg of targets) out.push(`${c}:${tg}`);
      else for (const c of crates) out.push(`cargo:${c}`);
    }
  };
  testsOf(shellSegments(gate), gateTests, true);
  if (check) testsOf(shellSegments(check), checkTests, false);
  return { files, tests: [...new Set(check ? checkTests : gateTests)] };
}

/**
 * 등급 판정용 짧은 영어 브리프(순수 함수). 명세 전문 대신 보낸다 — 입력 토큰 ~95% 감소, 긴 명세의 답 실패 방지.
 * 제목, 바꿀 파일(allowed_paths 에서 spec.md·MODULE_MAP.md 제외, 개수+최대 12), 수용 시험(check, 없으면 gate 의 시험 파일 개수+최대 8 이름),
 * 위험 단어(명세에서 감지), 명세 크기.
 * @param {{id?:string, title?:string, gate?:string, check?:string}} t  작업 장부 항목
 * @param {string} spec  명세 전문
 */
export function buildTierBrief(t = {}, spec = "") {
  // 바꿀 파일: 옛 Python 게이트(allowed_paths.py <기점> 경로…)와 Rust 게이트(<접두>-allowed-paths[.exe] <기점> 경로…) 모두 인자 단위로 읽는다(따옴표 경로 포함).
  // 시험: check 가 있으면 check, 없으면 gate 에서. 시험 파일 경로·cargo test 의 크레이트:--test 대상 쌍·--test 없는 cargo test 는 크레이트 단위 한 건.
  const parsed = parseGateTokens(String(t.gate || ""), String(t.check || ""));
  const files = parsed.files.filter(p => !/(^|[\\/])spec\.md$/.test(p) && !/(^|[\\/])MODULE_MAP\.md$/.test(p) && !/^\.dualtrack[\\/]/.test(p));
  const tests = parsed.tests;
  const risks = BRIEF_RISK.filter(([, re]) => re.test(spec)).map(([n]) => n);
  return [
    `task: ${String(t.title || t.id || "").replace(/\s+/g, " ").slice(0, 160)}`,
    `change files (${files.length}): ${files.slice(0, 12).join(", ")}${files.length > 12 ? ", ..." : ""}`,
    `acceptance tests (${tests.length}): ${tests.slice(0, 8).map(p => p.split("/").pop()).join(", ")}${tests.length > 8 ? ", ..." : ""}`,
    `risk words in spec: ${risks.join(", ") || "none"}`,
    `spec size: ${spec.length} chars`,
  ].join("\n");
}
