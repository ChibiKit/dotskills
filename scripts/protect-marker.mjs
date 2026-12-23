/**
 * protect-marker — 프로젝트가 스스로 적는 보호 선언을 읽는다.
 *
 *   .dotskills-protect                                     tmpclean·워크트리 정리 모두 보호(빈 파일 가능)
 *   .dotskills.json {"protect": true}                      둘 다 보호
 *   .dotskills.json {"tmpclean": {"protected": true}}      tmpclean 만 보호
 *   .dotskills.json {"worktreeCleanup": {"protected": true}} 워크트리 정리만 보호
 *   읽거나 해석할 수 없는 선언                               둘 다 보호
 *
 * 엔진의 engine/src/tmpclean/marker.rs 와 같은 규칙이며 tests/fixtures/protect-vectors.json 이 두 구현을 대조한다.
 * 선언은 보호를 더하기만 한다. false 는 다른 곳의 보호를 풀지 않는다.
 * 설치본은 worktree-safety.mjs 와 나란히 놓이므로 이 파일은 Node 내장 모듈만 쓴다.
 */
import fs from "node:fs";
import path from "node:path";

export const PROTECT_FILE = ".dotskills-protect";
export const DECLARATION_FILE = ".dotskills.json";
const MAX_DECLARATION_BYTES = 1024 * 1024;

const NONE = Object.freeze({ full: false, tmpclean: false, worktreeCleanup: false, disposable: false });
const FULL = Object.freeze({ full: true, tmpclean: true, worktreeCleanup: true, disposable: false });

/** 없으면 null. 있는지조차 알 수 없으면 예외. */
function lstatOrNull(file) {
  try { return fs.lstatSync(file); } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
    throw err;
  }
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function parseDeclaration(text) {
  const value = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!isObject(value)) return FULL;
  const flag = (holder, key) => {
    if (holder[key] === undefined) return false;
    if (typeof holder[key] !== "boolean") throw new Error(`${key} 는 불리언이어야 합니다`);
    return holder[key];
  };
  const section = (key) => {
    if (value[key] === undefined) return {};
    if (!isObject(value[key])) throw new Error(`${key} 는 객체여야 합니다`);
    return value[key];
  };
  const full = flag(value, "protect");
  const tmpclean = section("tmpclean");
  const tmpProtected = flag(tmpclean, "protected");
  const disposable = flag(tmpclean, "disposable");
  const worktree = flag(section("worktreeCleanup"), "protected");
  if (full) return FULL;
  return { full: false, tmpclean: tmpProtected, worktreeCleanup: worktree, disposable: disposable && !tmpProtected };
}

/** 폴더 하나가 직접 적은 선언. */
export function readDeclaration(dir) {
  try {
    if (lstatOrNull(path.join(dir, PROTECT_FILE))) return FULL;
    const file = path.join(dir, DECLARATION_FILE);
    const stat = lstatOrNull(file);
    if (!stat) return NONE;
    // 링크·폴더·지나치게 큰 파일은 해석하지 않고 보호한다.
    if (!stat.isFile() || stat.size > MAX_DECLARATION_BYTES) return FULL;
    return parseDeclaration(fs.readFileSync(file, "utf8"));
  } catch {
    return FULL;
  }
}

export const isMarkerName = (name) => [PROTECT_FILE, DECLARATION_FILE].includes(name.toLowerCase());

/**
 * .git 파일이 가리키는 공통 저장소의 루트(`git rev-parse --git-common-dir` 와 같은 값에서 얻는다).
 * .git 이 없거나 폴더면 null, 가리키는 곳을 풀 수 없으면 예외.
 */
export function commonRepositoryRoot(dir) {
  const dotGit = path.join(dir, ".git");
  const stat = lstatOrNull(dotGit);
  if (!stat || stat.isDirectory()) return null;
  const pointer = /^gitdir:[ \t]*(.+?)[ \t]*\r?$/m.exec(fs.readFileSync(dotGit, "utf8"));
  if (!pointer) throw new Error(`.git 파일을 해석할 수 없습니다: ${dotGit}`);
  const gitDir = path.resolve(dir, pointer[1]);
  if (!fs.statSync(gitDir).isDirectory()) throw new Error(`git 폴더가 아닙니다: ${gitDir}`);
  const commonFile = path.join(gitDir, "commondir");
  const common = lstatOrNull(commonFile) ? path.resolve(gitDir, fs.readFileSync(commonFile, "utf8").trim()) : gitDir;
  return path.basename(common).toLowerCase() === ".git" ? path.dirname(common) : common;
}

const merge = (a, b) => ({ tmpclean: a.tmpclean || b.tmpclean, worktreeCleanup: a.worktreeCleanup || b.worktreeCleanup });

function* ancestorsOf(dir) {
  for (let current = path.dirname(dir), last = dir; current !== last; last = current, current = path.dirname(current)) yield current;
}

/** 상위 폴더에서 물려받는 것: tmpclean 은 자기 보호 선언까지, 워크트리 정리는 완전 보호만. */
function inherited(dir) {
  let result = { tmpclean: false, worktreeCleanup: false };
  for (const parent of ancestorsOf(dir)) {
    const own = readDeclaration(parent);
    result = merge(result, { tmpclean: own.tmpclean, worktreeCleanup: own.full });
  }
  return result;
}

/** 폴더 자신·상위 폴더·공통 저장소 루트의 선언. 안쪽은 보지 않는다(안쪽은 지우는 쪽이 이미 전부 훑는다). */
export function outerProtection(target) {
  const dir = path.resolve(target);
  let result = merge(readDeclaration(dir), inherited(dir));
  for (const current of [dir, ...ancestorsOf(dir)]) {
    let main;
    try { main = commonRepositoryRoot(current); } catch { return { tmpclean: true, worktreeCleanup: true }; }
    if (main) result = merge(result, merge(readDeclaration(main), inherited(main)));
  }
  return result;
}

/** 안쪽 폴더의 선언까지 합친 최종 판정. 링크는 따라가지 않으며, 읽지 못한 폴더가 있으면 보호한다. */
export function protectionOf(target) {
  let result = outerProtection(target);
  const dirs = [path.resolve(target)];
  try {
    while (dirs.length && !(result.tmpclean && result.worktreeCleanup)) {
      const dir = dirs.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (isMarkerName(entry.name)) result = merge(result, readDeclaration(dir));
        else if (entry.isDirectory()) dirs.push(path.join(dir, entry.name));
      }
    }
  } catch {
    return { tmpclean: true, worktreeCleanup: true };
  }
  return result;
}
