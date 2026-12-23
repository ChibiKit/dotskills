import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { ask, describe, hasKey, validConfidence } from "./providers.mjs";
import { resolveCachedModel } from "./model-resolver.mjs";

// ---- 검수 모델 ---------------------------------------------------------------
/**
 * 검수자는 Gemini Neon 계열(Antigravity CLI `agy`, 구독)의 최신 버전이다.
 * 고정 모델명 대신 계열과 effort 규칙만 두고, 실제 모델 slug 는 캐시(agy models 조회)에서 해석한다.
 */
export const REVIEW_TIERS = ["high", "xhigh"];
export const REVIEW_DEFAULT = "high";
export const REVIEW_MAP = {
  high: { family: "gemini-neon", effort: "high", use: "기본 검수" },
  xhigh: { family: "gemini-neon", effort: "xhigh", use: "안전 경계 과제의 승인 확인 판정" },
};

export function resolveReviewModel(tierKey) {
  const key = REVIEW_MAP[tierKey] ? tierKey : REVIEW_DEFAULT;
  if (key === "high" && process.env.JEV_REVIEW_HIGH_MODEL) return process.env.JEV_REVIEW_HIGH_MODEL;
  if (key === "xhigh" && process.env.JEV_REVIEW_XHIGH_MODEL) return process.env.JEV_REVIEW_XHIGH_MODEL;
  return resolveCachedModel("agy", key);
}
// 구독만 쓴다. 이 PC 사용자 환경에 두 키가 실제로 있어서 자식 프로세스에서 반드시 뺀다(API 키가 있으면 agy 가 키 요금을 쓸 수 있다).
export const REVIEW_CHILD_ENV_REMOVE = ["GEMINI_API_KEY", "GOOGLE_API_KEY"];

/**
 * 차단 대상 키 이름인가. Windows 환경 변수는 대소문자를 가리지 않으므로 `gemini_api_key`·`Google_Api_Key` 도 같은 키다 —
 * 어느 OS 에서든 대소문자를 가리지 않고 같게 처리한다(POSIX 에서 없는 이름을 더 지우는 것은 해가 없다).
 */
export function isBlockedEnvKey(name) {
  return REVIEW_CHILD_ENV_REMOVE.includes(String(name).toUpperCase());
}

/** agy 를 띄울 자식 환경: 부모 환경에서 API 키(대소문자 무시)를 뺀 사본. 원본은 바꾸지 않는다. */
export function reviewerEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!isBlockedEnvKey(k)) out[k] = v;
  return out;
}

/** 부르는 법. `-p` 는 프롬프트를 값으로 받으므로 args 뒤에 프롬프트를 마지막 인자로 붙인다. */
export function reviewerCommand(tierKey) {
  const m = REVIEW_MAP[tierKey];
  if (!m) throw new Error(`검수 등급을 모른다: ${tierKey} (${REVIEW_TIERS.join(" | ")})`);
  return { command: "agy", args: ["--model", resolveReviewModel(tierKey), "-p"], promptPosition: "last", childEnvRemove: [...REVIEW_CHILD_ENV_REMOVE] };
}

// ---- 안전 경계 판정 ------------------------------------------------------------
// 안전 경계([A] 부류)는 검수 기준의 네 부류다: 원본 손상(게임 폴더 쓰기·적용·복원·장부·삭제), 경로 탈출, 권한 우회, 민감정보 노출.
// 판정 근거의 순서(사용자 2026-11-20, 낱말만으로 판정하면 안전과 무관한 과제도 xhigh 로 가 구독 한도를 쓴다):
//   1) 요청서의 [A] 줄(지킬 약속·검수 요청 항목)과 제목(과제 요약)에 규칙 표가 걸리는가  2) 변경 경로가 안전 경로(쓰기 크레이트 등)인가
//   3) 정형 요청 = 실제 [A] 줄이 있는 요청뿐. 그 본문 낱말은 weak(참고)로만 적고 판정에 쓰지 않는다. [A] 줄이 없으면 본문 전체에 규칙 표를 걸되
//      일반 낱말(복원·장부·삭제)만 걸린 것은 모호해 Jev 가 판단하고, 판단이 없으면 보수적으로 올린다. 경로·safetyTasks 는 모든 요청에 적용한다.
//   표본(2026-11-20, 요청 897건, Jev 키 없이): 옛 방식 57.5% → 51.5%(일반 낱말 보수적 상향 225건 포함). Jev 정확도는 미측정.
const SAFETY_TARGET = "게임\\s*폴더|게임\\s*파일|게임\\s*데이터|원본\\s*파일|세이브|game\\s*(?:folder|dir(?:ectory)?|files?)|install\\s*dir|save\\s*data";
const SAFETY_ACTION = "쓰기|쓴다|씀|덮어|수정|적용|복원|롤백|삭제|지우|이동|패치|write|overwrite|apply|restore|rollback|delete|remove|move|patch";
export const SAFETY_RULES = [
  ["game-folder-write", new RegExp(`(?:${SAFETY_TARGET})[\\s\\S]{0,60}(?:${SAFETY_ACTION})|(?:${SAFETY_ACTION})[\\s\\S]{0,60}(?:${SAFETY_TARGET})`, "i")],
  ["apply-restore", /복원|롤백|되돌리|\brestore\b|\brollback\b|\brevert\b/i],
  ["ledger", /장부|\bledger\b|백업\s*기록|복원\s*기록/i],
  ["path-escape", /경로\s*탈출|경로\s*우회|path\s*(?:traversal|escape)|junction|심볼릭|symlink|reparse|링크를\s*따라/i],
  ["delete", /삭제|지운다|지우|\bdelete\b|\bunlink\b|\brmdir\b|remove_dir|rm\s+-rf|\bremove\s+(?:the\s+)?(?:folder|dir)/i],
  ["permission-bypass", /권한\s*(?:우회|상승|검사|확인|누락)|승인\s*(?:우회|위조)|인증\s*(?:우회|누락)|\bpermissions?\b|\bprivileges?\b|\bauthoriz|\bbypass\b/i],
  ["secret-exposure", /비밀\s*값|비밀\s*번호|민감\s*정보|개인\s*정보|\bsecrets?\b|\bcredentials?\b|자격\s*증명|\bapi[_\s-]?keys?\b|private[_\s-]?key|\bpassw(?:or)?d\b|\.env\b|(?:토큰|키).{0,12}(?:노출|유출)|(?:노출|유출).{0,12}(?:토큰|키)/i],
];

// 안전 경로: 경로 토큰(폴더·파일 이름 조각)이 이 중 하나에 걸리면 안전 경계 과제다(게임 폴더 쓰기 크레이트 app-fsafe 등).
// 프로젝트별 추가는 <root>/.dotskills/review-tier.json 의 {"safetyPaths": ["정규식", ...], "ignorePaths": ["정규식", ...], "safetyTasks": ["과제 id 정규식", ...]}.
// safetyTasks 는 "이 과제군은 늘 안전 경계"(예: 게임 폴더 쓰기 크레이트 과제 ^fsafe)를 프로젝트가 직접 정하는 자리다.
export const SAFETY_PATH_PATTERNS = [
  ["safe-write", /(?:^|[\/_.-])(?:fsafe|fswrite|safe[_-]?write|atomic[_-]?write)(?:[\/_.-]|$)/i],
  ["vault", /(?:^|[\/_.-])(?:vault|secrets?|credentials?)(?:[\/_.-]|$)/i],
  ["ledger-backup", /(?:^|[\/_.-])(?:ledger|backup|restore|rollback)(?:[\/_.-]|$)/i],
];

/**
 * 프로젝트 설정(선택). 없으면 기본 표만 쓴다. 설정은 사람이 쓴 파일이라도 형식이 어긋나면 어긋난 칸·항목만 기본으로 돌리고 나머지는 지키며 error 로 알린다(최상위가 깨졌거나 객체가 아니면 통째로 기본 표):
 * 루트는 일반 객체, safetyPaths·ignorePaths·safetyTasks 는 있으면 비어 있지 않은 문자열의 배열이고, 정규식 문법이 맞아야 한다
 * (빈 문자열 정규식은 모든 경로에 맞아 기본 안전 경로 표를 통째로 무력화하므로 받지 않는다).
 */
export function loadReviewConfig(root) {
  const file = path.join(root || process.cwd(), ".dotskills", "review-tier.json");
  const empty = { safety: [], ignore: [], tasks: [], repos: {}, ambiguous: "high" };
  const bad = msg => ({ ...empty, error: `${file}: ${msg}` });
  let j;
  try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return e.code === "ENOENT" ? empty : bad(e.message); }
  if (!j || typeof j !== "object" || Array.isArray(j)) return bad("최상위가 객체가 아니다");
  // 칸 하나·항목 하나가 틀려도 나머지 유효한 설정은 지킨다(dsjev1h: ambiguous 오타 하나가 safetyTasks·repos 까지 버리면 승인 뒤 xhigh 가 사라졌다).
  // 틀린 칸은 기본값으로 돌리고, 틀린 항목은 그 항목만 뺀다. 무엇을 버렸는지는 error 에 모아 알린다.
  const out = {}, errors = [];
  for (const [key, field] of [["safetyPaths", "safety"], ["ignorePaths", "ignore"], ["safetyTasks", "tasks"]]) {
    const v = j[key];
    out[field] = [];
    if (v === undefined) continue;
    if (!Array.isArray(v)) { errors.push(`${key} 는 비어 있지 않은 문자열의 배열이어야 한다`); continue; }
    for (const s of v) {
      if (typeof s !== "string" || !s.trim()) { errors.push(`${key} 항목 하나가 비어 있거나 문자열이 아니라 뺐다`); continue; }
      try { out[field].push(new RegExp(s, "i")); } catch (e) { errors.push(`${key} 정규식 오류로 항목 하나를 뺐다: ${e.message}`); }
    }
  }
  // repos: {"저장소 이름": "로컬 폴더"} — 요청서의 '저장소 X' 를 로컬 git 폴더로 잇는다(선택).
  // ambiguous: 애매한 요청(일반 낱말만 걸림·Jev 0.3~0.7·Jev 없음/실패)을 어떻게 다룰지. "high"(기본) = high 검수만, "confirm" = 승인 뒤 xhigh 확인(보수적).
  out.ambiguous = "high";
  if (j.ambiguous !== undefined) {
    if (j.ambiguous === "high" || j.ambiguous === "confirm") out.ambiguous = j.ambiguous;
    else errors.push('ambiguous 는 "high" 또는 "confirm" 이어야 한다(기본 high 로 둠)');
  }
  out.repos = {};
  if (j.repos !== undefined) {
    if (!j.repos || typeof j.repos !== "object" || Array.isArray(j.repos)) errors.push("repos 는 {저장소 이름: 로컬 폴더} 객체여야 한다");
    else for (const [k, v] of Object.entries(j.repos)) {
      if (typeof v === "string" && v.trim()) out.repos[k] = v;
      else errors.push(`repos 항목 '${k}' 의 로컬 폴더가 문자열이 아니라 뺐다`);
    }
  }
  if (errors.length) out.error = `${file}: ${errors.join("; ")}`;
  return out;
}

/**
 * 요청서의 커밋 범위(BASE..HEAD)와 저장소 이름을 찾는다(순수 함수). 범위가 없으면 null.
 * 요청서 글에 변경 경로가 안 적혀 있어도 실제 변경 파일을 git 으로 구하려는 것이다(fsafe1c: 안전 크레이트 변경이 요청서에 안 보여 high 만으로 승인됨).
 */
export function extractCommitRange(body) {
  const text = String(body ?? "");
  const m = text.match(/\b([0-9a-f]{7,40})(\.\.\.?)([0-9a-f]{7,40})\b/i);
  if (!m) return null;
  // 저장소 표기: '저장소 X'·'저장소: X'·'저장소：X'(전각)·'repo: X'. 여러 개면 설정(repos)이 아는 이름을 쓰려고 모두 돌려준다(repos).
  const names = [...text.matchAll(/(?:저장소|\brepo(?:sitory)?)\s*[:：]?\s+([\w.-]+\/[\w.-]+)|저장소\s*[:：]\s*([\w.-]+\/[\w.-]+)/gi)].map(x => x[1] || x[2]);
  const repo = names[0] || null;
  return { base: m[1], head: m[3], repo, ...(names.length > 1 ? { repos: [...new Set(names)] } : {}), ...(m[2] === "..." ? { threeDot: true } : {}) };
}

/**
 * 커밋 범위의 실제 변경 파일을 git 으로 구한다. 폴더는 설정의 repos[저장소 이름], 없으면 root(기본 현재 폴더)이고,
 * 그 폴더에서 BASE·HEAD 커밋이 실제로 있어야 쓴다(엉뚱한 저장소의 이름 없는 폴더를 믿지 않는다). 셸을 거치지 않고 해시는 16진수만 받는다.
 * 실패하면 {ok:false, reason} — 호출한 쪽이 요청서 글로 돌아간다.
 */
export function gitChangedFiles(range, config, root) {
  const known = (range.repos || [range.repo]).find(r => r && config.repos[r]);
  const dir = (known && config.repos[known]) || root || process.cwd();
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", timeout: 15000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  // NUL 구분(-z): 한글 같은 비 ASCII 이름이 따옴표·8진수 이스케이프로 나오지 않는다. 이름 바꿈은 --no-renames 로 앞 이름과 새 이름을 모두 낸다.
  const names = out => out.split("\0").map(s => s.trim()).filter(Boolean);
  try {
    git("cat-file", "-e", `${range.head}^{commit}`);   // diff 가 BASE 없음을 스스로 실패로 알린다. HEAD 확인은 엉뚱한 저장소를 빨리 거른다
    // 변경 파일 = 끝점끼리 비교 ∪ 갈라진 지점부터 HEAD 까지 ∪ 범위 안 커밋들이 건드린 파일. 갈라진 브랜치에서 두 쪽이 같은 내용으로 바꾼 파일도 놓치지 않으려는 것이다(과잉은 있어도 누락은 없게).
    const first = names(git("diff", "--name-only", "-z", "--no-renames", range.base, range.head, "--"));   // BASE 가 없으면 여기서 실패 → 요청서 글로
    const more = [   // 아래 둘은 보태기다: 공통 조상이 없는 등으로 실패해도 앞의 결과는 쓴다
      ["diff", "--name-only", "-z", "--no-renames", `${range.base}...${range.head}`, "--"],
      ["log", "--format=", "--name-only", "-z", "--no-renames", `${range.base}..${range.head}`, "--"],
    ].flatMap(a => { try { return names(git(...a)); } catch { return []; } });
    const files = [...new Set([...first, ...more])];
    return { ok: true, files, dir };
  } catch (e) {
    return { ok: false, reason: String(e.stderr || e.message || e).split(/\r?\n/)[0].slice(0, 160), dir };
  }
}

/** 검수 요청 파일 → {taskId, title, body}. 머리말(`TAB:`)·제목(`[검수 요청 …] …`)·본문. 과제 id 는 제목에서 글자와 숫자가 섞인 첫 낱말. */
export function parseReviewRequest(text) {
  const lines = String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  let i = 0;
  if (/^TAB:/i.test(lines[0] || "")) i = 1;
  const titleIdx = lines.findIndex((l, n) => n >= i && /^\[[^\]]*검수\s*요청[^\]]*\]/.test(l));
  const title = titleIdx === -1 ? "" : lines[titleIdx].trim();
  const body = lines.slice(titleIdx === -1 ? i : titleIdx + 1).join("\n").trim();
  let taskId = null;
  if (title) {
    const head = title.replace(/^\[[^\]]*\]\s*/, "").split(/\s[—–]\s/)[0];
    const words = head.split(/\s+/);
    // 글자와 숫자가 섞인 첫 낱말(dsjev1g). 없으면 하이픈으로 이은 이름(publish-threat-model-01)도 과제 id 로 읽는다 — 옛 꼴이 있으면 그것이 먼저다.
    taskId = words.find(w => /^[a-z][a-z0-9]*\d[a-z0-9]*$/i.test(w))
      || words.find(w => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/i.test(w) && /\d/.test(w)) || null;
  }
  return { taskId, title, body };
}

// [A] 줄은 줄 머리·목록 머리·표 셀 머리에 놓인 실제 점검 항목만 본다. 문장 속 참조('직전 HOLD([A] 0)'·'검수 기준([A]·[B])'·'A 부류 없음')는 아니다.
const A_LINE = /^\s*(?:[-*+]\s+|\d+[.)]\s+|>\s*|\|\s*)?\[A\]|^\s*(?:[-*+]\s+)?A\s*안전\s*(?:\||:|—|-|$)|^\s*\|(?:.*\|)?\s*A\s*안전\s*\||^\s*\[A\]\s*/;
// 폴더 이름이 든 경로 토큰. 드라이브 경로(E:/…)와 주소(https://…)는 로컬 참조·링크라 뺀다(앞에 / : 단어 문자가 붙은 토큰은 잡지 않는다).
const PATH_TOKEN = /(?<![\w:/.@-])(?:[\w.@-]+\/)+[\w.@-]+/g;
// a/b·0/1·Windows/Linux·owner/repo 같은 일반 슬래시 어구는 경로가 아니다: 마지막 조각에 확장자가 있거나 슬래시가 둘 이상이어야 경로로 본다.
const isPathLike = p => /\.[A-Za-z0-9]{1,8}$/.test(p) || (p.match(/\//g) || []).length >= 2;

/**
 * 이 줄이 실제 [A] 점검 항목인가. 굵은 글씨·강조 표시(`**`·`__`·백틱)를 벗기고 보며, 표(`| 1 | [A] | … |`)는 줄 앞쪽 칸(번호 칸 뒤 둘째·셋째 칸)의
 * 분류 칸이 `[A]`·`A` 면 맞다. 표 머리글(`| 항목 | A | B |`)처럼 앞 칸이 번호·짧은 식별자가 아니면 아니다. 문장 속 `[A]` 언급은 계속 제외한다.
 */
export function isALine(line) {
  const l = String(line).replace(/\*\*|__|`/g, "");
  if (A_LINE.test(l)) return true;
  if (!/^\s*\|/.test(l)) return false;
  const cells = l.trim().replace(/^\|/, "").split("|").map(c => c.trim());
  for (let i = 0; i < Math.min(cells.length, 3); i++) {
    if (cells.slice(0, i).some(c => !/^[A-Za-z0-9.#-]{1,8}$/.test(c))) return false;   // 앞 칸은 번호·짧은 식별자뿐이어야 한다
    if (/^\[A\](?:\s|$)/.test(cells[i]) || (i >= 1 && cells[i] === "A")) return true;
  }
  return false;
}

/** 요청 본문에서 [A] 줄과 경로 토큰을 뽑는다(순수 함수). */
export function extractReviewSignals(body) {
  const text = String(body ?? "");
  const aLines = text.split(/\r?\n/).filter(isALine);
  // 역슬래시 경로(crates\\app-fsafe\\src\\lib.rs)도 같은 표에 태우려고 슬래시로 바꿔서 뽑는다.
  const paths = [...new Set((text.replace(/\\/g, "/").match(PATH_TOKEN) || []).map(p => p.replace(/[.,;:)]+$/, "")).filter(isPathLike))];
  return { aLines, paths };
}

// 본문 낱말 규칙 중 명시적 경계(게임 폴더 쓰기·경로 탈출·권한 우회·민감정보 노출)는 강하고, 복원·장부·삭제는 어느 과제에나 나오는 일반 낱말이다.
const STRONG_BODY_RULES = new Set(["game-folder-write", "path-escape", "permission-bypass", "secret-exposure"]);

// "삭제 없음"·"삭제가 없다"·"복원하지 않는다"·"no deletion" 처럼 그 행위가 없다고 말하는 문구. 규칙 낱말로 보지 않는다(없다는 말만으로 xhigh 로 가지 않게).
// 실제 약속("삭제 없이 복원한다"의 복원, "복원 로직을 고쳤다")은 그대로 남는다. 부정은 낱말 바로 뒤의 짧은 꼴만 본다.
const NEGATED_PHRASE = new RegExp([
  "(?:삭제|복원|롤백|지우기|지움)\\s*(?:은|는|이|가|도|를|을)?\\s*(?:없(?:음|다|이|습니다|으며|고|는)|하지\\s*않(?:는다|음|습니다|고|으며|았)?|안\\s*(?:함|한다|합니다|하고)|0\\s*건)",
  "\\b(?:no|without|never|not)\\s+(?:any\\s+)?(?:delet(?:e|ion|ing)|restor(?:e|ation|ing)|rollback)\\b",
].join("|"), "gi");

function rulesOn(text) {
  const t = String(text).replace(NEGATED_PHRASE, " ");
  return SAFETY_RULES.filter(([, re]) => re.test(t)).map(([id]) => id);
}

/**
 * 상태 저장소 두 개(둘 다 ${DOTSKILLS_HOME}/state 아래). 서로 다른 일을 하므로 갈라 둔다(dsjev1h):
 *  - 캐시(review-tier-cache): 같은 요청을 승인 뒤 다시 판정할 때 Jev 에 같은 질문을 또 보내지 않으려는 **비용 절감**용이다. 없어도 판정은 맞아야 한다.
 *    키 = 질문 + 요약 + 요청 전문의 해시(검수 대상 SHA 포함) + 실제로 묻는 백엔드·모델·엔드포인트. 유효한 답(noul 0~1, 있으면 confidence 도 0~1)만 저장하고
 *    24시간 뒤·미래 시각·형식 오류·다른 백엔드의 항목은 받지 않는다. Jev 크레딧 부족으로 Decisions 가 대신 답한 것은 저장하지 않는다.
 *    JEV_CACHE=0 이나 --no-cache 면 쓰지 않는다.
 *  - 계획(review-plan): 첫 판정이 정한 **안전 경계 확인 의무**를 승인 단계로 넘기는 기록이다. 키 = 요청 전문 + 프로젝트 설정 + 루트. 승인 단계는 키·Jev 가 없거나
 *    실패해도 첫 판정의 확인 의무를 잃지 않는다(안전이 한번 정해지면 내려가지 않고 올라가기만 한다). 30일 뒤 만료.
 */
const REVIEW_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REVIEW_PLAN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const stateDir = sub => path.join(process.env.DOTSKILLS_HOME || path.join(os.homedir(), ".dotskills"), "state", sub);
const sha = parts => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const normRequest = text => String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
/** Jev 답(noul + 있으면 confidence)이 쓸 수 있는 꼴인가. 범위 밖 confidence 는 형식 오류다. */
export function validNoulAnswer(a) {
  return Boolean(a) && validConfidence(a.noul) && (a.confidence === undefined || validConfidence(a.confidence));
}
function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmpFile = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data));
  fs.renameSync(tmpFile, file);
}
const freshAt = (at, ttl) => typeof at === "number" && Number.isFinite(at) && at <= Date.now() + 60 * 1000 && Date.now() - at < ttl;

function reviewCacheFile(brief, reqKey) {
  const d = describe();
  return path.join(stateDir("review-tier-cache"), `${sha([SAFETY_QUESTION, brief, reqKey, d.backend, d.model, d.endpoint])}.json`);
}
function readReviewCache(brief, reqKey) {
  try {
    const j = JSON.parse(fs.readFileSync(reviewCacheFile(brief, reqKey), "utf8"));
    const d = describe();
    if (j && validNoulAnswer(j) && j.backend === d.backend && j.endpoint === d.endpoint && freshAt(j.at, REVIEW_CACHE_TTL_MS)) return j.noul;
  } catch { /* 없거나 깨짐 — 다시 묻는다 */ }
  return null;
}
function writeReviewCache(brief, reqKey, a) {
  try {
    const d = describe();
    atomicWrite(reviewCacheFile(brief, reqKey), { noul: a.noul, ...(a.confidence !== undefined ? { confidence: a.confidence } : {}), backend: d.backend, endpoint: d.endpoint, at: Date.now() });
  } catch { /* 캐시 실패가 판정을 막지 않는다 */ }
}

function reviewPlanFile(planKey) { return path.join(stateDir("review-plan"), `${planKey}.json`); }
function readReviewPlan(planKey) {
  try {
    const j = JSON.parse(fs.readFileSync(reviewPlanFile(planKey), "utf8"));
    if (j && typeof j === "object" && j.safety === true && Array.isArray(j.matched) && freshAt(j.at, REVIEW_PLAN_TTL_MS)) return j;
  } catch { /* 없거나 깨짐 — 첫 판정 기록이 없는 요청 */ }
  return null;
}
function writeReviewPlan(planKey, plan) {
  try { atomicWrite(reviewPlanFile(planKey), { ...plan, at: Date.now() }); } catch { /* 기록 실패가 판정을 막지 않는다 */ }
}
/** 프로젝트 설정 파일의 지문(없으면 "none"). 설정이 바뀌면 같은 요청도 새 판정이다. */
function configFingerprint(root) {
  try { return sha([fs.readFileSync(path.join(root || process.cwd(), ".dotskills", "review-tier.json"), "utf8")]); } catch { return "none"; }
}

/** 규칙 표로 문자열 하나의 안전 경계를 판정한다(순수 함수). */
export function safetyByRules(text) {
  const matched = rulesOn(text);
  return { safety: matched.length > 0, matched };
}

/** 안전 경로 판정(순수 함수): 경로 토큰 목록 → 걸린 {표 이름: [경로]}. config 의 ignorePaths 에 걸린 경로는 뺀다. */
export function safetyByPaths(paths, config = { safety: [], ignore: [] }) {
  const hit = {};
  for (const p of paths) {
    if (config.ignore.some(re => re.test(p))) continue;
    for (const [id, re] of SAFETY_PATH_PATTERNS) if (re.test(p)) (hit[`path:${id}`] ||= []).push(p);
    if (config.safety.some(re => re.test(p))) (hit["path:config"] ||= []).push(p);
  }
  return hit;
}

const SAFETY_QUESTION = "Does this review task change code that (1) writes, applies, restores or deletes files in a user's game folder or keeps a backup/restore ledger, "
  + "(2) could let a path escape its intended folder (path traversal, links, junctions), (3) bypasses a permission or approval check, "
  + "or (4) exposes secrets such as API keys, tokens, credentials or personal data?";

/**
 * 검수 모델을 정한다. 규칙 표와 경로 표가 먼저이고(기계로 가릴 수 있는 것은 모델에 묻지 않는다), 안 걸린 요청만 Jev 에게
 * noul(안전 경계인가) 로 한 번 묻는다. 모델 답은 믿지 않는 입력이라 0~1 유한수가 아니면 답 형식 오류(source fallback)다.
 * 키가 없거나 호출이 실패하거나 확신이 낮으면(0.7 미만) 안전 경계가 아닌 것으로 두고 source·note 에 그렇게 적는다.
 * 첫 검수는 항상 high 이고, 안전 경계 과제는 승인 뒤 xhigh 확인 판정이 필요하다.
 * afterApprove 가 true 면 "high 가 APPROVE 했다" 뒤의 단계를 답한다: 안전 경계면 xhigh, 아니면 확인 불필요(model null).
 * @returns {Promise<object>}
 */
export async function reviewTier(requestText, { taskId, afterApprove = false, securityAudit = false, useJev = true, useCache = true, usePlan = true, callOpts = {}, root } = {}) {
  const req = parseReviewRequest(requestText);
  const id = taskId || req.taskId;
  if (securityAudit) {
    const xhigh = resolveReviewModel("xhigh");
    return {
      taskId: id,
      safety: true,
      source: "security-audit",
      basis: "security-audit",
      matched: ["security-audit"],
      pathsSource: "text",
      model: xhigh,
      tier: "xhigh",
      confirmOnApprove: false,
      plan: { first: xhigh, confirm: null },
      reason: `보안 검수 직배정 — 최상위 검수 모델 ${xhigh} 로 바로 검수`,
      cli: reviewerCommand("xhigh"),
    };
  }
  const config = loadReviewConfig(root);
  const signals = extractReviewSignals(req.body);
  const aLines = signals.aLines;
  // 변경 경로: 요청서에 커밋 범위가 있고 git 이 답하면 실제 변경 파일이 요청서 글보다 우선한다(글에 안 적힌 안전 경로도 잡는다). 아니면 요청서 글의 경로.
  const range = extractCommitRange(req.body);
  const gitInfo = range ? gitChangedFiles(range, config, root) : null;
  const paths = gitInfo && gitInfo.ok ? gitInfo.files.map(p => p.replace(/\\/g, "/")) : signals.paths;
  // 정형 요청 = 실제 [A] 줄이 있는 요청뿐이다. 경로가 있다는 이유만으로 본문 규칙을 건너뛰면 일반 경로 하나로 안전 경계가 빠진다.
  const structured = aLines.length > 0;
  // 경로와 프로젝트 safetyTasks 는 정형·비정형 모두에서 항상 적용한다(--task 로 덮어쓴 id 포함).
  const fromPaths = Object.keys(safetyByPaths(paths, config));
  const fromTask = id && config.tasks.some(re => re.test(id)) ? ["task:config"] : [];
  const fromTitleAll = rulesOn(req.title);   // 제목은 정형·비정형 모두에서 직접 근거다(과제 요약)
  let matched, basis, weak = [], ambiguous = false, genericIds = [];
  if (structured) {
    // 제목은 사람이 쓴 과제 요약이라 [A] 줄·경로와 같은 급의 근거다(표본: 옛 형식 요청의 적용·복원·장부 과제는 제목에서만 드러난다).
    const fromA = rulesOn(aLines.join("\n"));
    const fromTitle = fromTitleAll;
    matched = [...new Set([...fromA, ...fromTitle, ...fromPaths, ...fromTask])];
    basis = [fromA.length ? "a-lines" : null, fromTitle.length ? "title" : null, fromPaths.length ? "paths" : null, fromTask.length ? "task" : null].filter(Boolean).join("+") || "structured-none";
    weak = rulesOn(`${req.title}\n${req.body}`).filter(x => !matched.includes(x));   // 본문 낱말: 참고만
  } else {
    // [A] 줄이 없는 요청: 본문 전체를 보되, 일반 낱말만 걸린 것은 모호하다(아래에서 Jev 가 판단하고, 판단 못 하면 보수적으로 올린다).
    const fromBody = rulesOn(`${req.title}\n${req.body}`);
    const strong = [...new Set([...fromBody.filter(x => STRONG_BODY_RULES.has(x)), ...fromTitleAll.filter(x => STRONG_BODY_RULES.has(x) || !STRONG_BODY_RULES.has(x))])];
    // 제목에 걸린 규칙(복원·장부·삭제 포함)은 모호로 강등하지 않는다: 제목은 과제 요약이므로 직접 근거다.
    genericIds = fromBody.filter(x => !STRONG_BODY_RULES.has(x) && !fromTitleAll.includes(x));
    matched = [...new Set([...strong, ...fromPaths, ...fromTask])];
    ambiguous = matched.length === 0 && genericIds.length > 0;
    basis = [strong.length ? "body" : null, fromPaths.length ? "paths" : null, fromTask.length ? "task" : null].filter(Boolean).join("+") || (ambiguous ? "body-generic" : "body-none");
  }
  let safety = matched.length > 0;
  let source = safety ? "rule" : "none";
  const notes = [];
  if (config.error) notes.push(`프로젝트 설정을 못 읽어 어긋난 칸·항목은 기본으로 쓰고 나머지는 지킴(${config.error})`);
  if (gitInfo && !gitInfo.ok) notes.push(`커밋 범위를 git 으로 확인하지 못해 요청서 글의 경로만 씀(${gitInfo.reason})`);
  let notice, jevBand = false, jevCached = false;
  if (!safety && useJev && hasKey()) {
    const brief = structured
      ? `task: ${req.title.slice(0, 200)}\nchecks requested ([A] lines):\n${aLines.join("\n").slice(0, 1500)}\nchanged paths: ${paths.slice(0, 40).join(", ")}`
      : `task: ${req.title.slice(0, 200)}\n${req.body.slice(0, 4000)}`;
    const cacheOn = useCache && String(process.env.JEV_CACHE ?? "").trim() !== "0";
    const reqKey = sha([normRequest(requestText)]);
    const cached = cacheOn ? readReviewCache(brief, reqKey) : null;
    let r, a;
    if (cached !== null) { r = { ok: true }; a = { noul: cached }; jevCached = true; }
    else {
      r = await ask({ ...callOpts, state: brief, questions: { safety: { type: "noul", instructions: SAFETY_QUESTION } } });
      if (r.notice) notice = r.notice;
      a = r.ok ? r.answers?.safety : null;
      // 저장은 설정한 백엔드가 직접 답한 유효한 답만: 크레딧 부족으로 Decisions 가 대신한 답·형식 오류 답은 저장하지 않는다.
      if (cacheOn && r.ok && !r.fallback && r.backend === describe().backend && validNoulAnswer(a)) writeReviewCache(brief, reqKey, a);
    }
    if (validNoulAnswer(a)) {
      // 참일 확률 0.7 이상만 안전 경계로 올린다. 0.3~0.7 은 애매해 올리지 않고 사실을 적는다.
      if (a.noul >= 0.7) { safety = true; source = "jev"; matched = ["jev-noul"]; basis = "jev"; }
      else { source = "jev"; if (a.noul > 0.3) jevBand = true; }   // 0.3~0.7 애매 구간(아래에서 ambiguous 정책으로 처리)
    } else {
      source = "fallback";
      notes.push(r.ok ? "Jev 답(noul·confidence)이 0~1 유한수가 아니라 형식 오류로 보고 규칙 표만 씀" : `Jev 답을 못 받아 규칙 표만 씀(${r.error || "답 형식 오류"})`);
    }
  }
  // 애매: 일반 낱말만 걸렸는데 Jev 가 명확히 낮다(0.3 이하)고 답하지 않은 경우(답 없음·실패·0.3~0.7). 정책 ambiguous: "high"(기본)면 high 검수만, "confirm" 이면 보수적으로 xhigh 확인.
  let isAmbiguous = false;
  if (ambiguous && !safety) {
    const clearlyLow = source === "jev" && !jevBand;
    if (clearlyLow) weak = genericIds;   // Jev 가 0.3 이하로 명확히 안전 경계가 아니라고 판단했다 — 일반 낱말은 참고만
    else if (config.ambiguous === "confirm") { safety = true; matched = genericIds; source = "rule"; notes.push("일반 낱말(복원·장부·삭제)만 걸렸고 Jev 판단이 명확하지 않아 보수적으로 안전 경계로 올림(설정 ambiguous=confirm)"); }
    else { isAmbiguous = true; weak = genericIds; notes.push("애매(일반 낱말만 걸렸고 Jev 판단이 명확하지 않음) — high 검수만, 승인 뒤 xhigh 확인 없음(설정 ambiguous=high; confirm 으로 바꾸면 확인)"); }
  } else if (jevBand && !safety) {
    notes.push(`Jev noul 이 애매 구간(0.3~0.7)이지만 규칙에 걸린 것이 없어 올리지 않음`);
  }
  // 첫 판정이 정한 안전 경계 확인 의무는 내려가지 않는다: 같은 요청(전문·설정·루트)의 계획에 safety 가 기록돼 있으면 이번 판정이 달라도(키 없음·--no-jev·Jev 실패) 안전 경계로 이어받는다.
  const planKey = sha([normRequest(requestText), configFingerprint(root), path.resolve(root || process.cwd())]);
  let inherited = false;
  if (usePlan) {
    // 이어받는 것은 승인 단계뿐이다. 첫 판정은 매번 새로 판정한다(이유·확인 계획이 그 판정의 것이어야 한다).
    const prior = afterApprove ? readReviewPlan(planKey) : null;
    if (prior && !safety) {
      safety = true; inherited = true; source = "plan"; basis = "first-stage-plan"; matched = prior.matched; isAmbiguous = false;
      notes.push(`첫 판정이 기록한 안전 경계 확인 의무(${prior.matched.join(", ")})를 이어받음`);
    }
  }
  const high = resolveReviewModel("high"), xhigh = resolveReviewModel("xhigh");
  const base = { taskId: id, safety, source, basis, matched, pathsSource: gitInfo && gitInfo.ok ? "git" : "text", ...(gitInfo && gitInfo.ok ? { changedFiles: gitInfo.files.length } : {}), ...(isAmbiguous ? { ambiguous: true } : {}), ...(jevCached ? { jevCached: true } : {}), ...(weak.length ? { weak } : {}), ...(notes.length ? { note: notes.join("; ") } : {}), ...(notice ? { notice } : {}) };
  // 판정 이유(reason)·확인 계획(confirmOnApprove·confirmModel)·실행 계획(plan)은 이 한 곳에서 같은 safety 로 만든다 — 서로 어긋날 수 없다.
  if (usePlan && safety && !afterApprove && !inherited) writeReviewPlan(planKey, { safety: true, matched, source, basis });
  const why = isAmbiguous ? "애매(일반 낱말만 걸렸고 Jev 판단이 명확하지 않음) — 기본 " + high + " 로만 검수" : `안전 경계 아님 — 기본 ${high} 로 검수`;
  if (!afterApprove) {
    const confirm = safety ? xhigh : null;
    return { ...base, model: high, tier: "high", confirmOnApprove: safety, ...(safety ? { confirmModel: xhigh } : {}),
      plan: { first: high, confirm },
      reason: safety ? `안전 경계 과제(${matched.join(", ")}) — ${high} 로 검수하고 APPROVE 면 착지 전 ${xhigh} 로 확인 판정` : why,
      cli: reviewerCommand("high") };
  }
  if (safety) {
    return { ...base, model: xhigh, tier: "xhigh", confirmOnApprove: false, plan: { first: xhigh, confirm: null },
      reason: `high 가 APPROVE 했고 안전 경계 과제(${matched.join(", ")}) — 착지 전 ${xhigh} 로 확인 판정`,
      cli: reviewerCommand("xhigh") };
  }
  return { ...base, model: null, tier: null, confirmOnApprove: false, plan: { first: null, confirm: null }, reason: isAmbiguous ? "애매 — high 검수만 받았으므로 추가 검수 불필요" : "안전 경계 아님 — 추가 검수 불필요", cli: null };
}
