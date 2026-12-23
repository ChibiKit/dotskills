// node --test plugins/decision-memory/tests/secrets.test.mjs
// dm2 계약: lib/secrets.mjs — 저장 전 비밀값 마스킹 + 고엔트로피 잔여물 기록 거부. 순수 함수(파일·네트워크 없음).
// 시험 자료의 비밀값은 시드 고정 PRNG 로 실행 때 만든다(저장소에 비밀처럼 보이는 리터럴을 두지 않는다).
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MOD = pathToFileURL(path.resolve(here, "..", "lib", "secrets.mjs")).href;
const load = () => import(MOD);

// ---- 결정적 난수 ----
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const B64URL = ALNUM + "-_";
const HEX = "0123456789abcdef";
function str(r, n, set = ALNUM) {
  let s = "";
  for (let i = 0; i < n; i++) s += set[Math.floor(r() * set.length)];
  // 영문 대·소문자와 숫자가 모두 들도록 앞 3글자를 보정(진짜 키 모양). hex 집합은 그대로 둔다.
  return set === ALNUM || set === B64URL ? "Az4" + s.slice(3) : s;
}
const part = (r, n, set) => str(r, n, set);
const b64 = (r, n) => part(r, n, B64URL);
function jwt(r) {
  return `eyJ${b64(r, 34)}.eyJ${b64(r, 60)}.${b64(r, 43)}`;
}
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

// kind → 만드는 함수(r) → { secret(마스킹 뒤 사라져야 하는 값), text(본문 전체) }
const POS = {
  "anthropic-key": (r) => { const s = "sk-ant-api03-" + b64(r, 80); return { secret: s, text: `키는 ${s} 이고 다시 쓰지 마` }; },
  "openai-key": (r) => { const s = "sk-" + part(r, 48); return { secret: s, text: `OpenAI 쪽은 ${s}` }; },
  "github-token": (r) => { const s = "ghp_" + part(r, 36); return { secret: s, text: `git push 에 ${s} 를 썼다` }; },
  "github-token-fine": (r) => { const s = "github_pat_" + part(r, 22) + "_" + part(r, 59); return { secret: s, text: `토큰 ${s}.` }; },
  "aws-key": (r) => { const s = "AKIA" + part(r, 16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"); return { secret: s, text: `access key id ${s} 확인` }; },
  jwt: (r) => { const s = jwt(r); return { secret: s, text: `service_role 은 ${s} 다` }; },
  bearer: (r) => { const s = part(r, 40); return { secret: s, text: `curl -H "Authorization: Bearer ${s}" 로 호출` }; },
  pem: (r) => {
    const body = [0, 1, 2].map(() => b64(r, 64)).join("\n");
    const block = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
    return { secret: body.split("\n")[1], text: `파일 내용:\n${block}\n끝`, pemBody: body };
  },
  "pem-rsa": (r) => {
    const body = [0, 1].map(() => b64(r, 64)).join("\n");
    return { secret: body.split("\n")[0], text: `-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----` };
  },
  "conn-string": (r) => { const pw = part(r, 20); return { secret: pw, text: `DB 는 postgresql://postgres:${pw}@db.example.supabase.co:5432/postgres 이다` }; },
  "conn-string-mongo": (r) => { const pw = part(r, 18); return { secret: pw, text: `mongodb+srv://admin:${pw}@cluster0.example.net/app` }; },
  "conn-string-redis": (r) => { const pw = part(r, 22); return { secret: pw, text: `REDIS=redis://default:${pw}@cache.internal:6379` }; },
  "env-secret-key": (r) => { const v = part(r, 32); return { secret: v, text: `STRIPE_API_KEY=${v}` }; },
  "env-secret-secret": (r) => { const v = part(r, 30); return { secret: v, text: `export CLIENT_SECRET="${v}"` }; },
  "env-secret-token": (r) => { const v = part(r, 28); return { secret: v, text: `.env: SLACK_BOT_TOKEN=${v} 추가` }; },
  "env-secret-password": (r) => { const v = part(r, 14) + "!9"; return { secret: v, text: `password=${v} 로 접속` }; },
  "env-secret-password-colon": (r) => { const v = part(r, 16); return { secret: v, text: `db.password: ${v}` }; },
};
// 마스킹 표식에 들어갈 종류(접두 일치): 위 키의 앞부분
const KIND_OF = (k) => ["env-secret", "conn-string", "pem", "github-token"].find((p) => k.startsWith(p)) || k;

test("내보내기: redact 함수", async () => {
  const M = await load();
  assert.equal(typeof M.redact, "function");
});

test("양성 100%: 모든 종류·시드에서 비밀값이 사라지고 [REDACTED:<종류>] 표식이 든다, 거부되지 않는다", async () => {
  const { redact } = await load();
  let n = 0;
  const fails = [];
  for (const [name, make] of Object.entries(POS)) {
    for (const seed of SEEDS) {
      const c = make(rng(seed * 7919 + name.length));
      const out = redact(c.text);
      n++;
      const kind = KIND_OF(name);
      if (out.text.includes(c.secret)) fails.push(`${name}#${seed}: 비밀값 잔존`);
      else if (!out.text.includes(`[REDACTED:${kind}]`)) fails.push(`${name}#${seed}: 표식 [REDACTED:${kind}] 없음 → ${out.text.slice(0, 80)}`);
      else if (!out.kinds.includes(kind)) fails.push(`${name}#${seed}: kinds 에 ${kind} 없음`);
      else if (out.rejected) fails.push(`${name}#${seed}: 마스킹 뒤 거부됨 (${out.reason})`);
    }
  }
  assert.ok(n >= 170, `자료 수 ${n}`);
  assert.deepEqual(fails, []);
});

test("마스킹은 값만: 주변 한국어·변수명·호스트가 보존된다", async () => {
  const { redact } = await load();
  const r = rng(99);
  const pw = part(r, 20);
  const o1 = redact(`DB 는 postgresql://postgres:${pw}@db.example.supabase.co:5432/postgres 이다`).text;
  assert.ok(o1.startsWith("DB 는 postgresql://postgres") || o1.startsWith("DB 는 postgresql://"), o1);
  assert.ok(o1.includes("@db.example.supabase.co:5432/postgres 이다"), "호스트·경로 보존: " + o1);
  const v = part(r, 32);
  const o2 = redact(`STRIPE_API_KEY=${v} 를 쓴다`).text;
  assert.ok(o2.startsWith("STRIPE_API_KEY=[REDACTED:env-secret]"), o2);
  assert.ok(o2.endsWith(" 를 쓴다"), o2);
  const s = part(r, 40);
  const o3 = redact(`Authorization: Bearer ${s}`).text;
  assert.ok(o3.startsWith("Authorization: Bearer "), o3);
});

test("PEM 블록은 본문 전체가 지워진다(머리·꼬리 줄 포함 한 번에 한 표식)", async () => {
  const { redact } = await load();
  const c = POS.pem(rng(5));
  const o = redact(c.text);
  for (const line of c.pemBody.split("\n")) assert.ok(!o.text.includes(line), "PEM 본문 줄 잔존");
  assert.ok(o.text.startsWith("파일 내용:\n") && o.text.endsWith("\n끝"), "앞뒤 본문 보존: " + o.text);
  assert.equal((o.text.match(/\[REDACTED:pem\]/g) || []).length, 1);
});

test("한 문장에 비밀값이 여러 개여도 모두 마스킹, kinds 는 종류별 한 번(정렬)", async () => {
  const { redact } = await load();
  const r = rng(321);
  const a = "ghp_" + part(r, 36);
  const j = jwt(r);
  const e = part(r, 30);
  const o = redact(`토큰 ${a}, JWT ${j}, GITHUB_TOKEN=${e}`);
  for (const s of [a, j, e]) assert.ok(!o.text.includes(s));
  assert.deepEqual(o.kinds, [...new Set(o.kinds)].sort());
  for (const k of ["github-token", "jwt", "env-secret"]) assert.ok(o.kinds.includes(k), k);
});

test("멱등·순수: redact(redact(x)) 가 같고 거부 아님, 입력 문자열 불변, 같은 입력은 같은 출력", async () => {
  const { redact } = await load();
  const c = POS["anthropic-key"](rng(3));
  const once = redact(c.text);
  const twice = redact(once.text);
  assert.equal(twice.text, once.text);
  assert.equal(twice.rejected, false);
  assert.deepEqual(redact(c.text), once);
  assert.deepEqual(redact(""), { text: "", kinds: [], rejected: false, reason: null });
});

// ---- 음성(오탐 0): 정상 문장은 글자 하나 안 바뀌고 거부도 아니다 ----
const NEG_FIXED = [
  "에이전트 간 지시문은 짧은 문체(caveman 계열), 사용자 답은 그대로(사용자 2026-11-07)",
  "NAS 는 백업 전용이고 주 저장소로 쓰지 않는다. 사용자 결정 2026-10-25",
  "E:\\acmeapp\\acmeapp\\work\\friend1028\\build-record.md 를 읽었다",
  "E:\\work\\dotskills-contract-dm2\\plugins\\decision-memory\\tests\\secrets.test.mjs 한 파일만 돌린다",
  "plugins/decision-memory/scripts/dm-backup-restore-verification-notes 폴더를 만든다",
  "C:\\Users\\example\\AppData\\Local\\Temp\\opencode-cache-1234567890abcdef 는 쓰지 않는다",
  "커밋 313c5cfed 규칙: 번역 수리는 3사 모델(Claude·GPT·DeepSeek) 순환",
  "git rev-parse HEAD 결과 05c8c77 로 확인",
  "ANTHROPIC_API_KEY 환경 변수를 쓰고 값은 기록하지 않는다",
  "password 는 저장하지 않는다. token 과 secret 이라는 단어만 문서에 있다",
  "OPENAI_API_KEY= 비어 있으면 Jev 대체 경로로 간다",
  "API 키는 `sk-` 로 시작한다고만 적고 실제 값은 적지 않는다",
  "risk-adjusted-return-calculation-module-name 이라는 이름의 함수",
  "disk-usage-report-generation-for-monitoring 스크립트",
  "task-force-planning-session-notes-2026-11-07 문서",
  "https://github.com/example/acmeapp/commit/313c5cfed1234567890abcdef1234567890abcdef12 를 참고",
  "서버는 https://api.example.com/v1/users?limit=20 를 부른다",
  "postgresql://localhost:5432/postgres 는 자격 증명이 없는 주소다",
  "Bearer 토큰 방식으로 인증한다는 설명 문장",
  "uuid f47ac10b-58cc-4372-a567-0e02b2c3d479 는 작업 id 다",
  "normalizeSessionStartInjectionBlockForCompactEventHandlerFactory 라는 긴 식별자",
  "SELECT id, text FROM decisions WHERE status = 'active' ORDER BY ts DESC LIMIT 3;",
  "비밀번호 규칙: 12자 이상, 키 교체는 분기마다, 토큰 만료는 1시간",
  "-----BEGIN 과 -----END 라는 PEM 표지만 설명용으로 언급한다",
  "512MB 상한 프로필, 7.3GB 사고, 2026-11-07 17:39:28, 0x7ffd1234abcd",
  "한글만 아주 길게 이어지는 문장은 고엔트로피 판정 대상이 아니다 가나다라마바사아자차카타파하 가나다라마바사아자차카타파하",
];

test("음성 고정 자료: 정상 문장·경로·SHA·URL 은 글자 하나 안 바뀌고 거부되지 않는다", async () => {
  const { redact } = await load();
  const bad = [];
  for (const t of NEG_FIXED) {
    const o = redact(t);
    if (o.text !== t) bad.push(`변경됨: ${t.slice(0, 50)} → ${o.text.slice(0, 50)}`);
    if (o.rejected) bad.push(`거부됨(${o.reason}): ${t.slice(0, 50)}`);
    if (o.kinds.length) bad.push(`kinds=${o.kinds}: ${t.slice(0, 50)}`);
  }
  assert.deepEqual(bad, []);
});

test("음성 생성 자료: 40자 hex SHA·64자 sha256·소문자 hex 문자열은 오탐 0", async () => {
  const { redact } = await load();
  const bad = [];
  for (const seed of SEEDS.concat([11, 12, 13, 14, 15, 16, 17, 18, 19, 20])) {
    const r = rng(seed * 104729);
    const sha1 = str(r, 40, HEX).replace(/[^0-9a-f]/gi, "a").toLowerCase();
    const sha256 = (str(r, 32, HEX) + str(r, 32, HEX)).replace(/[^0-9a-f]/gi, "b").toLowerCase();
    for (const t of [`커밋 ${sha1} 검수`, `sha256 ${sha256} 일치`, `git show ${sha1}..${sha1.slice(0, 7)}`]) {
      const o = redact(t);
      if (o.text !== t || o.rejected || o.kinds.length) bad.push(t.slice(0, 60));
    }
  }
  assert.deepEqual(bad, []);
});

// ---- 거부: 마스킹 패턴에 안 걸린 고엔트로피 문자열 ----
test("고엔트로피 40자+ 문자열이 마스킹 뒤에도 남으면 rejected=true, reason='high-entropy'", async () => {
  const { redact } = await load();
  const bad = [];
  for (const seed of SEEDS) {
    const r = rng(seed * 31337);
    const blob = part(r, 44 + seed, B64URL);
    const o = redact(`내부 서비스 키는 ${blob} 라고 한다`);
    if (!o.rejected) bad.push(`거부 안 됨 seed=${seed}`);
    else if (o.reason !== "high-entropy") bad.push(`reason=${o.reason}`);
  }
  assert.deepEqual(bad, []);
});

test("마스킹으로 처리된 비밀값이 있어도 그 뒤에 다른 고엔트로피 잔여물이 있으면 거부, 없으면 통과", async () => {
  const { redact } = await load();
  const r = rng(77);
  const gh = "ghp_" + part(r, 36);
  const stray = part(r, 52, B64URL);
  assert.equal(redact(`${gh} 그리고 ${stray}`).rejected, true);
  assert.equal(redact(`${gh} 만 있다`).rejected, false);
});

test("40자 미만 임의 문자열·일반 영단어 열거는 거부하지 않는다", async () => {
  const { redact } = await load();
  const r = rng(5);
  for (let i = 0; i < 10; i++) {
    const t = `짧은 id ${part(r, 24)} 와 설명`;
    assert.equal(redact(t).rejected, false, t);
  }
});
