/** review-safety — 안전 경계 규칙 표와 프로젝트 설정(.dotskills/review-tier.json). */
import fs from "node:fs";
import path from "node:path";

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

// 본문 낱말 규칙 중 명시적 경계(게임 폴더 쓰기·경로 탈출·권한 우회·민감정보 노출)는 강하고, 복원·장부·삭제는 어느 과제에나 나오는 일반 낱말이다.
export const STRONG_BODY_RULES = new Set(["game-folder-write", "path-escape", "permission-bypass", "secret-exposure"]);

// "삭제 없음"·"삭제가 없다"·"복원하지 않는다"·"no deletion" 처럼 그 행위가 없다고 말하는 문구. 규칙 낱말로 보지 않는다(없다는 말만으로 xhigh 로 가지 않게).
// 실제 약속("삭제 없이 복원한다"의 복원, "복원 로직을 고쳤다")은 그대로 남는다. 부정은 낱말 바로 뒤의 짧은 꼴만 본다.
const NEGATED_PHRASE = new RegExp([
  "(?:삭제|복원|롤백|지우기|지움)\\s*(?:은|는|이|가|도|를|을)?\\s*(?:없(?:음|다|이|습니다|으며|고|는)|하지\\s*않(?:는다|음|습니다|고|으며|았)?|안\\s*(?:함|한다|합니다|하고)|0\\s*건)",
  "\\b(?:no|without|never|not)\\s+(?:any\\s+)?(?:delet(?:e|ion|ing)|restor(?:e|ation|ing)|rollback)\\b",
].join("|"), "gi");

export function rulesOn(text) {
  const t = String(text).replace(NEGATED_PHRASE, " ");
  return SAFETY_RULES.filter(([, re]) => re.test(t)).map(([id]) => id);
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
