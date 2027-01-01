/**
 * git-exclude — 보호 마커가 저장소의 미추적 파일로 보이지 않게 <git-common-dir>/info/exclude 에 적을 내용을 정한다.
 * 이 파일은 커밋되지 않고 연결 워크트리도 함께 쓴다. 여기서는 읽기만 하고, 쓰는 것은 부르는 쪽이 한다.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// git 훅 안에서 돌면 GIT_DIR 같은 변수가 남아 다른 저장소를 본다.
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, ...args], { env: gitEnv(), encoding: "utf8", timeout: 20_000, windowsHide: true });
  if (r.error) throw r.error;
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

function insideRepository(dir) {
  for (let current = path.resolve(dir); ; current = path.dirname(current)) {
    const marker = path.join(current, ".git");
    if (fs.existsSync(path.join(marker, "HEAD")) || fs.statSync(marker, { throwIfNoEntry: false })?.isFile()) return true;
    if (path.dirname(current) === current) return false;
  }
}

/** 이 파일을 만들면 미추적으로 보일 저장소의 exclude 경로. 저장소 밖이거나 이미 무시하면 null, 이미 추적하면 예외. */
function excludeFileFor(file) {
  const dir = path.dirname(file), name = path.basename(file);
  if (!insideRepository(dir)) return null;
  const tree = git(dir, "rev-parse", "--is-inside-work-tree", "--git-common-dir");
  if (tree.status !== 0) throw new Error(tree.err.split(/\r?\n/)[0]);
  const [inside, common] = tree.out.split(/\r?\n/);
  if (inside !== "true") return null;
  if (git(dir, "ls-files", "--error-unmatch", "--", name).status === 0) throw new Error("이미 추적 중인 파일이라 고치면 변경으로 보입니다");
  const ignored = git(dir, "check-ignore", "-q", "--", name);
  if (ignored.status > 1) throw new Error(ignored.err.split(/\r?\n/)[0]);
  if (ignored.status === 0) return null;
  const target = path.join(path.resolve(dir, common), "info", "exclude");
  try { return fs.realpathSync.native(target); } catch { return target; }
}

/**
 * @param {string[]} files 만들 마커 파일들
 * @returns {{changes:{file:string, names:string[], text:string}[], problems:string[]}} exclude 파일마다 하나. 이미 적힌 이름은 넣지 않는다.
 */
export function planExcludes(files) {
  const wanted = new Map(), problems = [];
  for (const file of files) {
    try {
      const target = excludeFileFor(file);
      if (target) wanted.set(target, new Set([...(wanted.get(target) ?? []), path.basename(file)]));
    } catch (error) { problems.push(`${file}: ${error.message}`); }
  }
  const changes = [];
  for (const [file, names] of wanted) {
    const raw = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0), before = raw.toString("utf8");
    // 다른 인코딩의 주석이 있으면 다시 쓰면서 깨진다.
    if (!Buffer.from(before, "utf8").equals(raw)) { problems.push(`${file}: UTF-8 이 아니라 고치지 않습니다`); continue; }
    const lines = new Set(before.split(/\r?\n/).map((line) => line.trimEnd()));
    const add = [...names].filter((name) => !lines.has(name)).sort();
    if (!add.length) { problems.push(`${file}: 이미 적혀 있으나 다른 규칙이 다시 드러냅니다`); continue; }
    const newline = before.includes("\r\n") ? "\r\n" : "\n";
    changes.push({ file, names: add, text: `${before}${before && !before.endsWith("\n") ? newline : ""}${add.join(newline)}${newline}` });
  }
  return { changes, problems };
}
