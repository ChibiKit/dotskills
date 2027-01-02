/**
 * privacy-scan — 글 한 덩이에서 개인정보·시크릿 형식을 찾는다.
 *
 * 이 파일의 규칙은 누구에게나 맞는 형식뿐이다. 실제 비공개 이름은 여기 적지 않는다(적으면 그 자체가 유출이다).
 * 이름 목록은 환경변수 PRIVACY_DENY_TERMS, 개인 저장소의 overlay/privacy-terms.json, 사용자 설정 privacy.denyTerms 에서 받는다.
 * 결과에는 위치와 규칙 ID 만 담고 걸린 값은 담지 않는다.
 */
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../dotskills-config.mjs";

/** 문서와 시험이 쓰는 자리표시 사용자 이름. */
const PLACEHOLDER = "(?:<[^>]*>|\\$|%|\\*|\\.\\.\\.|(?:me|you|user|users|name|username|someone|example|alice|bob|test|tester|runner|public|other|x|u|a|b)(?![\\w-]))";
const patterns = JSON.parse(fs.readFileSync(new URL("./privacy-patterns.json", import.meta.url), "utf8"));
const SAFE_EMAIL = new RegExp(patterns.safeEmail, "i");
/** 따옴표 안의 값 전체가 환경변수 참조($NAME, ${NAME}, $env:NAME)인 것. */
const ENV_REFERENCE = new RegExp(patterns.envReference);
/** 따옴표 없는 값이 타입·함수 호출·속성 참조인 것. */
const CODE_EXPRESSION = new RegExp(patterns.codeExpression);
const EMAIL = new RegExp(String.raw`(?<![\w.+-])` + patterns.email, "gu");
/** 공개판의 공식 연락처. 이 주소와 글자까지 같은 이메일만 허용하고, 그 안의 이름을 다른 곳에서 허용하지는 않는다. */
const PUBLIC_CONTACT = patterns.contact;
/** 글 안에서 공식 연락처가 시작하는 자리. 경로 조각으로 쓰인 것은 연락처로 보지 않는다. */
const contactStarts = (text) => [...text.matchAll(EMAIL)].filter(({ 0: found, index }) => found === PUBLIC_CONTACT && !/[\\/]/.test(text.charAt(index - 1) + text.charAt(index + found.length))).map((match) => match.index);

const RULES = [
  { id: "user-home", find: new RegExp(String.raw`(?:${patterns.windowsHome}|(?<![\w.])${patterns.unixHome})(?!${PLACEHOLDER})[\w.\-\u0080-\uffff]+`, "giu") },
  // C:\Users 는 user-home 규칙이 본다. 시험은 합성 드라이브 경로를 쓴다. 실제 폴더 이름은 비공개 이름 목록이 잡는다.
  { id: "drive-path", skipTests: true, find: new RegExp(String.raw`(?<![A-Za-z0-9])(?!X:)(?!C:[\\/]+(?:Windows|Program Files|Users))(?![A-Z]:[\\/]+[nrt])` + patterns.drive, "gu") },
  { id: "email", find: EMAIL, allow: (text, options) => text === PUBLIC_CONTACT || SAFE_EMAIL.test(text) || options.allowEmails.includes(text) || !/\.[a-z]{2,}$/i.test(text) },
  { id: "secret", find: new RegExp(patterns.tokenPattern + "|" + patterns.keyHeader + String.raw`(?:\\[rn]|\s)*[A-Za-z0-9+/]{16}`, "gu"), allow: (text, { file }) => file !== "GUIDE.md" && isObviouslyFake(text) },
  { id: "secret", find: new RegExp(patterns.bareCredential, "giu"), allow: text => !/[0-9]/.test(text) || CODE_EXPRESSION.test(text) },
  { id: "secret", find: new RegExp(patterns.credential, "giu"),
    allow: (text, { file }) => ENV_REFERENCE.test(text) || /(?:["':])\$?\{\w+\}["'@]/.test(text) ||
      (isTest(file) && (/["'](?:dummy|mock|[a-z]{1,3})-(?:key|secret)["']$/i.test(text) ||
        /@(?:[\w.-]+\.)?example(?:[./:]|$)/i.test(text))) },
  { id: "session-id", find: /\b(?:orca_session_id:|sessions?[\\/])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, allow: isObviouslyFake },
];

/** 같은 글자나 이어지는 글자로 채운 시험값. 진짜 키는 이렇게 생기지 않는다. */
function isObviouslyFake(text) {
  const body = text.replace(/^[^_:/-]*[_:/-]/, "").toLowerCase();
  return /(.)\1{5}|012345|123456|abcdef|example|fake|dummy|test/.test(body) || new Set(body).size <= 6;
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 이름은 대소문자를 가리지 않는다. /…/ 로 감싸면 정규식이다. */
const termPattern = (term) => new RegExp(/^\/.+\/$/.test(term) ? term.slice(1, -1) : escape(term), "giu");

export function loadTerms({ root, env = process.env, configured = [] }) {
  const file = path.join(root, "overlay", "privacy-terms.json");
  const own = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).terms : [];
  const fromEnv = (env.PRIVACY_DENY_TERMS ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return [...new Set([...own, ...fromEnv, ...configured])];
}

const isTest = (file) => /(?:^|\/)tests?\//.test(file) || /\.test\.\w+$/.test(file);

/** @returns {(file:string, data:Buffer|string) => {file:string, line:number, rule:string}[]} */
export function createScanner({ terms = [], allowEmails = [] } = {}) {
  const inContact = (_, { contacts }, start, end) => contacts.some((at) => start >= at && end <= at + PUBLIC_CONTACT.length);
  const names = terms.map((term) => ({ id: "private-name", find: termPattern(term), allow: inContact }));
  return (file, data) => {
    const hits = [];
    const scan = (text, line, skip = false) => {
      const options = { file, allowEmails, contacts: contactStarts(text) };
      for (const rule of [...RULES, ...names]) {
        if (skip && rule.skipTests) continue;
        for (const match of text.matchAll(rule.find)) if (!rule.allow?.(match[0], options, match.index, match.index + match[0].length)) { hits.push({ file, line, rule: rule.id }); break; }
      }
    };
    scan(file, 0);
    // 바이너리도 라틴 문자열로 훑는다. 메타데이터에 이름이 남을 수 있다.
    const text = Buffer.isBuffer(data) ? data.toString(data.subarray(0, 8000).includes(0) ? "latin1" : "utf8") : data;
    text.split("\n").forEach((line, index) => scan(line, index + 1, isTest(file)));
    return hits;
  };
}

/** 이 저장소와 사용자 설정의 이름 목록·허용 이메일을 넣은 검사기. 게이트와 수집이 같은 규칙을 쓴다. */
export function repoScanner(root) {
  const local = path.join(root, ".dotskills", "config.json");
  const { config, errors } = loadConfig({ cwd: fs.existsSync(local) ? root : null });
  const terms = loadTerms({ root, configured: config.privacy.denyTerms });
  return { scan: createScanner({ terms, allowEmails: config.privacy.allowEmails }), terms, errors };
}
