import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// 프로젝트 식별자 규칙(기록·검색·요약·진단·가져오기·session-workflow 모두 이 한 함수를 쓴다):
//   식별자 = <git 공통 디렉터리 이름을 [A-Za-z0-9._-] 로 정규화한 것> + "-" + sha256(정규화한 git 공통 디렉터리 절대 경로)[0..8]
//   정규화 = realpath + '/' 구분자 + 끝 슬래시 제거 + (Windows·macOS 처럼 대소문자를 무시하는 플랫폼에서만) 소문자화
//   git 공통 디렉터리 = `git rev-parse --git-common-dir` 와 같은 값. 같은 저장소의 워크트리는 공통 디렉터리가 같아 같은 프로젝트로 묶인다.
//   git 밖이면 'default'.
// git 을 실행하지 않고 .git 파일만 읽는다(OpenCode 서버 안에서도 안전하고 빠르다).

function readText(file) {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** cwd 에서 위로 올라가며 .git 을 찾아 git 공통 디렉터리의 절대 경로를 돌려준다. 없으면 null. */
export function gitCommonDir(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return null;
  let dir = path.resolve(cwd);
  for (let i = 0; i < 64; i++) {
    const dotGit = path.join(dir, '.git');
    let stat = null;
    try { stat = fs.statSync(dotGit); } catch { /* 없음 */ }
    if (stat) {
      let gitDir = null;
      if (stat.isDirectory()) gitDir = dotGit;
      else if (stat.isFile()) {
        const match = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) || '');
        if (match) gitDir = path.resolve(dir, match[1].trim());
      }
      if (gitDir && isDir(gitDir)) {
        const common = readText(path.join(gitDir, 'commondir'));
        const resolved = common ? path.resolve(gitDir, common) : gitDir;
        return isDir(resolved) ? resolved : null;
      }
      return null;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** cwd 가 속한 저장소의 작업 폴더. 저장소 밖이면 cwd. */
export function repoRoot(cwd) {
  const start = path.resolve(cwd);
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return start;
  }
}

/** 파일 시스템이 대소문자를 구분하지 않는 플랫폼인가(Windows·macOS 기본). 그 밖(Linux 등)은 구분한다. */
export function isCaseInsensitivePlatform(platform = process.platform) {
  return platform === 'win32' || platform === 'darwin';
}

/**
 * 경로 비교·해시용 키. 실제 경로(realpath)로 풀고 구분자를 '/' 로 맞춘다.
 * 소문자화는 대소문자를 무시하는 플랫폼에서만 한다 — 구분하는 환경에서 /srv/Repo 와 /srv/repo 는 다른 저장소다.
 */
export function pathKey(p, { caseInsensitive = isCaseInsensitivePlatform() } = {}) {
  let real = p;
  try { real = fs.realpathSync.native(p); } catch { /* 그대로 */ }
  const key = path.resolve(real).replace(/\\/g, '/').replace(/\/+$/, '');
  return caseInsensitive ? key.toLowerCase() : key;
}

/** 프로젝트 식별자의 해시 부분(git 공통 디렉터리 경로 → 8자리). 시험이 플랫폼을 바꿔 부를 수 있게 분리했다. */
export function commonDirDigest(common, options) {
  return crypto.createHash('sha256').update(pathKey(common, options)).digest('hex').slice(0, 8);
}

/** 작업 폴더의 프로젝트 식별자. git 밖이면 'default'. */
export function projectId(cwd) {
  const common = gitCommonDir(cwd);
  if (!common) return 'default';
  const base = path.basename(common) === '.git' ? path.basename(path.dirname(common)) : path.basename(common).replace(/\.git$/i, '');
  let name = base.replace(/[^A-Za-z0-9._-]/g, '-');
  if (!name || name === '.' || name === '..') name = 'repo';
  const digest = commonDirDigest(common);
  return `${name}-${digest}`;
}

/** 명시한 --project 가 있으면 그대로, 없으면 작업 폴더(cwd, 기본 process.cwd())에서 정한다. */
export function resolveProject({ project, cwd } = {}) {
  if (project !== undefined && project !== null) return project;
  return projectId(cwd ?? process.cwd());
}
