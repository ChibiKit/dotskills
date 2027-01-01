// node --test plugins/decision-memory/tests/project.test.mjs
// 검수 89 P2-1·2: 프로젝트 선택 규칙 통일(기록·검색·요약·진단·안내문) + 프로젝트 식별자(이름 + git 공통 디렉터리 해시).
// 규칙: 식별자 = 정규화한 이름 + "-" + sha256(git 공통 디렉터리 절대 경로, 소문자·구분자 통일) 앞 8자. 같은 저장소의 워크트리는 같은 프로젝트. git 밖이면 default.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DM = path.resolve(here, "..", "scripts", "dm.mjs");
const GUIDE = path.resolve(here, "..", "scripts", "dm-guide.mjs");
const LIB = pathToFileURL(path.resolve(here, "..", "lib", "project.mjs")).href;
const BASE = process.env.ACCEPT_TMP || os.tmpdir();
const mk = () => fs.mkdtempSync(path.join(BASE, "dmp-"));
const load = () => import(LIB);
const HOME = mk();
const env = (extra = {}) => {
  const e = { ...process.env, DOTSKILLS_HOME: HOME, HOME, USERPROFILE: HOME, ...extra };
  for (const k of ["DM_DB", "DUALTRACK_CODEX"]) if (!(k in extra)) delete e[k];
  return e;
};
const run = (file, args, cwd, extra) => {
  const r = spawnSync(process.execPath, [file, ...args], { encoding: "utf8", cwd, env: env(extra) });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const repo = (parent, name) => { const d = path.join(parent, name); fs.mkdirSync(path.join(d, ".git"), { recursive: true }); fs.writeFileSync(path.join(d, ".git", "HEAD"), "ref: refs/heads/main\n"); return d; };

test("이름 정규화가 같아도(project a / project+a) 식별자가 다르다", async () => {
  const { projectId } = await load();
  const base = mk();
  const a = projectId(repo(base, "project a")), b = projectId(repo(base, "project+a"));
  assert.match(a, /^project-a-[0-9a-f]{8}$/);
  assert.match(b, /^project-a-[0-9a-f]{8}$/);
  assert.notEqual(a, b);
  assert.match(a, /^[A-Za-z0-9._-]+$/);
});

test("같은 저장소는 하위 폴더에서도 같은 식별자, git 밖은 default, 식별자는 경로 해시를 따른다", async () => {
  const { projectId, gitCommonDir } = await load();
  const base = mk();
  const r = repo(base, "acmeapp");
  fs.mkdirSync(path.join(r, "src", "deep"), { recursive: true });
  assert.equal(projectId(path.join(r, "src", "deep")), projectId(r));
  assert.equal(projectId(mk()), "default");
  assert.equal(projectId(undefined), "default");
  assert.equal(projectId(""), "default");
  const common = gitCommonDir(r);
  const raw = fs.realpathSync.native(common).replace(/\\/g, "/").replace(/\/+$/, "");
  const norm = process.platform === "win32" || process.platform === "darwin" ? raw.toLowerCase() : raw;   // 대소문자 구분 환경은 원래 경로 그대로
  assert.equal(projectId(r), "acmeapp-" + crypto.createHash("sha256").update(norm).digest("hex").slice(0, 8));
});

test("워크트리는 git rev-parse --git-common-dir 과 같은 공통 디렉터리라 같은 프로젝트로 묶이고, 다른 저장소와는 섞이지 않는다", async () => {
  const { projectId, gitCommonDir } = await load();
  const base = mk();
  const main = path.join(base, "main-repo"), other = path.join(base, "other-repo"), wt = path.join(base, "wt-feature");
  const git = (cwd, ...args) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  fs.mkdirSync(main); fs.mkdirSync(other);
  git(main, "init", "-q"); git(main, "commit", "-q", "--allow-empty", "-m", "x");
  git(other, "init", "-q");
  git(main, "worktree", "add", "-q", wt, "-b", "feat");
  assert.equal(projectId(wt), projectId(main), "워크트리는 본 저장소와 같은 프로젝트");
  assert.notEqual(projectId(other), projectId(main));
  const viaGit = path.resolve(main, git(wt, "rev-parse", "--git-common-dir"));
  const viaGitAbs = path.isAbsolute(git(wt, "rev-parse", "--git-common-dir")) ? git(wt, "rev-parse", "--git-common-dir") : viaGit;
  assert.equal(fs.realpathSync.native(gitCommonDir(wt)).toLowerCase(), fs.realpathSync.native(viaGitAbs).toLowerCase(), "git 이 말하는 공통 디렉터리와 같다");
  assert.match(projectId(wt), /^main-repo-[0-9a-f]{8}$/, "이름은 워크트리 폴더가 아니라 본 저장소 이름");
});

test("dm.mjs project: 작업 폴더로 식별자를 출력한다", () => {
  const base = mk();
  const r = repo(base, "acmeapp");
  const out = run(DM, ["project"], r);
  assert.equal(out.code, 0, out.err);
  assert.match(out.out.trim(), /^acmeapp-[0-9a-f]{8}$/);
  assert.equal(run(DM, ["project"], mk()).out.trim(), "default");
  assert.equal(run(DM, ["project", "--cwd", r], mk()).out.trim(), out.out.trim());
});

test("안내문의 기록 명령 그대로 기록하면 같은 작업 폴더의 검색·요약·진단이 그것을 읽고, 다른 저장소에는 보이지 않는다", () => {
  const base = mk();
  const a = repo(base, "alpha"), b = repo(base, "beta");
  const printed = run(GUIDE, ["print", "--agent", "codex", "--cli", DM], a);
  assert.equal(printed.code, 0, printed.err);
  const line = printed.out.split("\n").find((l) => l.startsWith("node ") && l.includes(" add decision "));
  assert.ok(line, "안내문에 기록 명령이 있다");
  assert.ok(!line.includes("--project"), "안내문 명령은 --project 없이 그대로 쓴다");
  // 안내문 명령을 셸 없이 인자로 풀어 실행한다(자리표시자만 채움).
  const argv = [DM, "add", "decision", "--text", "안내문대로 기록한 결정 zebra", "--quote", "원문 zebra", "--scope", "alpha"];
  const rec = run(argv[0], argv.slice(1), a);
  assert.equal(rec.code, 0, rec.err);
  const idA = run(DM, ["project"], a).out.trim();
  assert.ok(fs.existsSync(path.join(HOME, "decision-memory", `${idA}.db`)), "alpha 의 프로젝트 DB 에 기록");
  assert.equal(fs.existsSync(path.join(HOME, "decision-memory", "default.db")), false, "default.db 로 가지 않는다");
  const search = run(DM, ["search", "zebra"], a);
  assert.match(search.out, /zebra/);
  const viaCwd = run(DM, ["search", "zebra", "--cwd", a], b);
  assert.match(viaCwd.out, /zebra/, "--cwd 로도 같은 프로젝트");
  assert.doesNotMatch(run(DM, ["search", "zebra"], b).out, /zebra/, "다른 저장소는 섞이지 않는다");
  assert.match(run(DM, ["brief", "--cwd", a], mk()).out, /zebra/, "요약(SessionStart·PostCompact)도 같은 프로젝트");
  assert.doesNotMatch(run(DM, ["brief", "--cwd", b], mk()).out, /zebra/);
  const doctor = run(GUIDE, ["doctor", "--agent", "codex", "--cwd", a], mk());
  const info = JSON.parse(doctor.out);
  assert.equal(info.project, idA);
  assert.equal(info.db, path.join(HOME, "decision-memory", `${idA}.db`));
  assert.equal(info.dbExists, true);
});

test("--project 를 명시하면 그것이 우선한다(작업 폴더와 무관)", () => {
  const a = repo(mk(), "alpha");
  const r = run(DM, ["--project", "manual", "add", "decision", "--text", "수동 프로젝트 기록 yak"], a);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(path.join(HOME, "decision-memory", "manual.db")));
  assert.match(run(DM, ["search", "yak", "--project", "manual"], mk()).out, /yak/);
  assert.equal(run(DM, ["--project", "..\\evil", "search", "x"], a).code, 1);
});

// ---- 검수 92 P2-c: 대소문자 구분 파일 시스템에서 경로를 소문자로 합치면 다른 저장소가 같은 프로젝트가 된다 ----
test("pathKey·commonDirDigest: 대소문자를 구분하는 환경에서는 /srv/Repo/.git 과 /srv/repo/.git 이 다른 식별자, 무시하는 환경에서는 같다", async () => {
  const { pathKey, commonDirDigest, isCaseInsensitivePlatform } = await load();
  const upper = "/zz-nosuch/Repo/.git", lower = "/zz-nosuch/repo/.git";
  assert.notEqual(commonDirDigest(upper, { caseInsensitive: false }), commonDirDigest(lower, { caseInsensitive: false }));
  assert.equal(commonDirDigest(upper, { caseInsensitive: true }), commonDirDigest(lower, { caseInsensitive: true }));
  assert.ok(pathKey(upper, { caseInsensitive: false }).includes("Repo"), "구분 환경은 원래 경로 그대로");
  assert.ok(!/[A-Z]/.test(pathKey(upper, { caseInsensitive: true }).replace(/^[A-Za-z]:/, "")), "무시 환경은 소문자");
  // 플랫폼 판정: Windows·macOS 만 무시, 나머지는 구분
  assert.equal(isCaseInsensitivePlatform("win32"), true);
  assert.equal(isCaseInsensitivePlatform("darwin"), true);
  assert.equal(isCaseInsensitivePlatform("linux"), false);
});
