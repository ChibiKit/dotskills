/** review-request — 검수 요청서를 읽는다: 과제 id·[A] 줄·경로·커밋 범위, 그리고 그 범위의 실제 변경 파일. */
import { execFileSync } from "node:child_process";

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
// 폴더 이름이 든 경로 토큰. 드라이브 문자로 시작하는 경로와 주소(https://…)는 로컬 참조·링크라 뺀다(앞에 / : 단어 문자가 붙은 토큰은 잡지 않는다).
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
