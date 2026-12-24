// push-worktree-cleanup 계약: 실제 임시 저장소 + bare 원격 + git worktree add 로 보호·정리·차단을 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { isExcludedPath, isFreeToMove, judgeWorktrees, runGit, snapshotProcesses } from "../scripts/worktree-safety.mjs";
import { loadProtectedPaths } from "../scripts/worktree-common.mjs";
import { findPushes, formatOutput, handlePostToolUse, handleStop, normalizePayload, stateFile, updateState } from "../scripts/push-worktree-cleanup.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = path.join(ROOT, "scripts", "push-worktree-cleanup.mjs");
const NO_PROCESSES = { snapshotProcesses: () => ({ ok: true, processes: [] }) };
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
const real = (p) => fs.realpathSync.native(p);

function fixture() {
  const base = real(createTempDir("push-wt-"));
  const repo = path.join(base, "repo");
  const remote = path.join(base, "remote.git");
  fs.mkdirSync(repo);
  git(base, "init", "-q", "--bare", "-b", "main", remote);
  git(repo, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.email", "test@example.com"], ["user.name", "Test"], ["core.autocrlf", "false"]]) git(repo, "config", k, v);
  fs.writeFileSync(path.join(repo, ".gitignore"), "target/\nnode_modules/\ntmp/\n.env*\n*.pem\n*.key\n*.db\n*.log\n*.pyc\nlocal/\ngen-*/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-qu", "origin", "main");
  const env = { DOTSKILLS_HOME: path.join(base, "dot") };
  const commit = (dir, file, text = file) => {
    fs.writeFileSync(path.join(dir, file), text);
    git(dir, "add", file);
    git(dir, "commit", "-qm", `add ${file}`);
  };
  const add = (name, { merged = true, parent = path.join(base, "wt") } = {}) => {
    const dir = path.join(parent, name);
    git(repo, "worktree", "add", "-q", "-b", `task/${name}`, dir);
    commit(dir, `${name}.txt`);
    if (merged) { git(repo, "merge", "-q", "--no-edit", `task/${name}`); git(repo, "push", "-q", "origin", "main"); }
    return dir;
  };
  const post = (command = "git push origin main", { cwd = repo, deps = NO_PROCESSES, extra = {} } = {}) =>
    handlePostToolUse({ session_id: "s1", cwd, tool_name: "Bash", tool_input: { command }, tool_response: { stdout: "", stderr: "" }, ...extra }, { env, deps });
  const stop = ({ cwd = repo, deps = NO_PROCESSES, extra = {} } = {}) => handleStop({ session_id: "s1", cwd, ...extra }, { env, deps });
  const judge = (opts = {}) => judgeWorktrees({ repoDir: repo, cwds: [repo], env, deps: NO_PROCESSES, ...opts });
  const reasonOf = (dir, opts) => judge(opts).kept.find((k) => path.resolve(k.path) === dir)?.reason;
  return { base, repo, env, add, commit, post, stop, judge, reasonOf, state: () => stateFile("s1", env), done: () => removeTempDir(base) || fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }) };
}
const branchExists = (repo, name) => git(repo, "branch", "--list", name) !== "";
/** 자동 정리가 실패한 상황(파일 잠금 등)을 만든다. 판정은 그대로 실제 git 이 한다. */
const removeFails = { ...NO_PROCESSES, git: (args, opts) => { if (args.includes("remove") && args.includes("worktree")) throw new Error("잠김"); return runGit(args, opts); } };

test("PostToolUse: 병합된 clean 워크트리(gitignore 된 target/ 포함)와 임시 브랜치를 지우고 메인은 둔다", () => {
  const f = fixture();
  try {
    const wt = f.add("done");
    fs.mkdirSync(path.join(wt, "target", "debug"), { recursive: true });
    fs.mkdirSync(path.join(wt, "target", ".journal"));
    fs.writeFileSync(path.join(wt, "target", "debug", "out.bin"), "x");
    const res = f.post();
    assert.deepEqual(res.removed.map((r) => [r.path, r.branchDeleted]), [[wt, true]]);
    assert.match(res.message, /1개를 정리했습니다/);
    assert.equal(fs.existsSync(wt), false);
    assert.equal(branchExists(f.repo, "task/done"), false);
    assert.equal(git(f.repo, "worktree", "list").split("\n").length, 1);
    assert.ok(fs.existsSync(path.join(f.repo, "done.txt")));
    assert.ok(branchExists(f.repo, "main"));
    assert.ok(fs.existsSync(f.state()));
    assert.equal(f.stop(), "", "메인만 남으면 막지 않는다");
    assert.equal(fs.existsSync(f.state()), false, "잔여물이 없으면 pushedRepo 를 해제한다");
  } finally { f.done(); }
});

test("보호: 미커밋·미추적·스테이징 변경은 지우지도 막지도 않는다(showUntrackedFiles=no 포함)", () => {
  const f = fixture();
  try {
    const edited = f.add("edited"), untracked = f.add("untracked"), staged = f.add("staged");
    fs.writeFileSync(path.join(edited, "edited.txt"), "changed");
    fs.writeFileSync(path.join(untracked, "precious.txt"), "keep me");
    fs.writeFileSync(path.join(staged, "staged.txt"), "changed");
    git(staged, "add", ".");
    git(f.repo, "config", "status.showUntrackedFiles", "no");
    assert.equal(git(untracked, "status", "--porcelain"), "", "기본 status 로는 미추적 파일이 보이지 않는 상황");
    for (const dir of [edited, untracked, staged]) assert.equal(f.reasonOf(dir), "dirty");
    assert.deepEqual(f.post().removed, []);
    assert.equal(f.stop(), "");
    assert.equal(fs.readFileSync(path.join(untracked, "precious.txt"), "utf8"), "keep me");
    assert.equal(fs.readFileSync(path.join(edited, "edited.txt"), "utf8"), "changed");
  } finally { f.done(); }
});

test("보호: 판정과 삭제 사이에 생긴 미추적 파일·새 커밋도 잃지 않는다", () => {
  const f = fixture();
  try {
    git(f.repo, "config", "status.showUntrackedFiles", "no");
    const late = f.add("late"), moved = f.add("moved");
    let probes = 0;
    const deps = { ...NO_PROCESSES, isFreeToMove: () => { if (++probes === 2) { fs.writeFileSync(path.join(late, "late-note.txt"), "x"); f.commit(moved, "new.txt"); } return true; } };
    const res = f.post(undefined, { deps });
    assert.deepEqual(res.removed, []);
    assert.equal(res.remaining.length, 2);
    assert.ok(fs.existsSync(path.join(late, "late-note.txt")));
    assert.ok(fs.existsSync(path.join(moved, "new.txt")));
  } finally { f.done(); }
});

test("보호: 미병합 커밋·원격 없는 저장소·머지 커밋은 남기고, 동등 반영(cherry-pick)·detached 병합은 지운다", () => {
  const f = fixture();
  try {
    const open = f.add("open", { merged: false });
    const picked = f.add("picked", { merged: false });
    f.commit(f.repo, "other.txt");
    git(f.repo, "cherry-pick", "task/picked");
    // 자기 커밋은 반영됐지만 머지 커밋(손으로 고친 내용이 있을 수 있음)이 원격에 없다.
    const merge = f.add("merge", { merged: false });
    f.commit(f.repo, "other2.txt"); // 부모가 같으면 cherry-pick 이 같은 해시가 되어 머지가 생기지 않는다.
    git(f.repo, "cherry-pick", "task/merge");
    git(merge, "merge", "-q", "--no-edit", "main");
    git(f.repo, "push", "-q", "origin", "main");
    const detached = f.add("detached");
    git(detached, "checkout", "-q", "--detach");
    assert.equal(git(merge, "rev-list", "--count", "--merges", "origin/main..HEAD"), "1");
    assert.equal(f.reasonOf(open), "unmerged");
    assert.equal(f.reasonOf(merge), "unmerged");
    const res = f.post();
    assert.deepEqual(res.removed.map((r) => r.name).sort(), ["detached", "picked"]);
    // git branch -d 는 해시가 다른 cherry-pick 을 미병합으로 본다. -D 를 쓰지 않으므로 브랜치는 남는다.
    assert.equal(res.removed.find((r) => r.name === "picked").branchDeleted, false);
    assert.ok(branchExists(f.repo, "task/picked"));
    assert.ok(fs.existsSync(open));
    assert.equal(f.stop(), "");

    const gone = f.add("localonly");
    git(f.repo, "remote", "remove", "origin");
    assert.equal(f.reasonOf(gone), "unmerged", "원격이 없으면 병합됐다고 증명할 수 없다");
  } finally { f.done(); }
});

test("보호: 피처 브랜치를 원격에 올리기만 한 것은 병합이 아니다. 통합 브랜치에 FF·merge·squash 로 들어간 뒤에만 정리한다", () => {
  const f = fixture();
  try {
    const dirs = Object.fromEntries(["ff", "merge", "squash", "open"].map((name) => {
      const dir = f.add(name, { merged: false });
      git(dir, "push", "-qu", "origin", `task/${name}`);
      return [name, dir];
    }));
    for (const dir of Object.values(dirs)) assert.equal(f.reasonOf(dir), "unmerged", dir);
    assert.deepEqual(f.post("git push -u origin task/open", { cwd: f.repo }).removed, []);
    assert.equal(f.stop(), "", "미병합 피처 브랜치로 종료를 막지 않는다");

    git(f.repo, "merge", "-q", "--ff-only", "task/ff");
    git(f.repo, "merge", "-q", "--no-ff", "--no-edit", "task/merge");
    git(f.repo, "merge", "-q", "--squash", "task/squash");
    git(f.repo, "commit", "-qm", "squash");
    for (const dir of Object.values(dirs)) assert.equal(f.reasonOf(dir), "unmerged", "로컬에서만 병합된 상태");
    git(f.repo, "push", "-q", "origin", "main");
    assert.deepEqual(f.post().removed.map((r) => r.name).sort(), ["ff", "merge", "squash"]);
    assert.equal(f.reasonOf(dirs.open), "unmerged");
  } finally { f.done(); }
});

test("병합 기준: origin/HEAD 가 가리키는 브랜치를 쓰고, 그 브랜치 자신의 워크트리는 자기 원격 사본으로 증명하지 않는다", () => {
  const f = fixture();
  try {
    const dev = f.add("dev", { merged: false }), topic = f.add("topic", { merged: false });
    git(topic, "merge", "-q", "--ff-only", "main");
    git(dev, "merge", "-q", "--no-edit", "task/topic");
    git(dev, "push", "-q", "origin", "task/dev");
    git(topic, "push", "-q", "origin", "task/topic");
    assert.equal(f.reasonOf(topic), "unmerged");
    git(f.repo, "remote", "set-head", "origin", "task/dev");
    assert.deepEqual(f.judge().removable.map((r) => r.name), ["topic"]);
    assert.equal(f.reasonOf(dev), "unmerged");
  } finally { f.done(); }
});

test("보호: 다시 만들 수 없는 무시 파일(.env·키·DB·로컬 설정)이 있으면 지우지도 막지도 않는다", () => {
  const f = fixture();
  try {
    const write = (dir, file, text = "x") => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
    const kept = { env: ".env", envlocal: "app/.env.local", pem: "tls.pem", key: "id.key", db: "data.db", local: "local/settings.json", mixed: "src/.env" };
    const dirs = Object.entries(kept).map(([name, file]) => { const dir = f.add(name); write(dir, file); return dir; });
    write(dirs.at(-1), "node_modules/x/index.js");
    // 이름이 산출물 폴더 같아도 추적 파일이 든 폴더는 소스다.
    const source = f.add("source", { merged: false });
    write(source, "build/make.sh"); git(source, "add", "."); git(source, "commit", "-qm", "build");
    write(source, "build/state.db");
    git(f.repo, "merge", "-q", "--no-edit", "task/source"); git(f.repo, "push", "-q", "origin", "main");
    // status 에 나오지 않는 수정
    const hidden = f.add("hidden");
    git(hidden, "update-index", "--skip-worktree", "hidden.txt");
    write(hidden, "hidden.txt", "로컬 설정");

    for (const dir of [...dirs, source]) assert.equal(f.reasonOf(dir), "ignored-user-files", dir);
    assert.equal(f.reasonOf(hidden), "dirty");
    assert.deepEqual(f.post().removed, []);
    assert.equal(f.stop(), "");
    for (const dir of [...dirs, source, hidden]) assert.ok(fs.existsSync(dir), dir);

    const built = f.add("built"), custom = f.add("custom");
    for (const file of ["target/a.bin", "node_modules/x/key.pem", "tmp/n.txt", "run.log", "__pycache__/a.pyc"]) write(built, file);
    write(custom, "gen-api/a.txt");
    assert.equal(f.reasonOf(custom), "ignored-user-files");
    f.env.DOTSKILLS_WORKTREE_SAFE_IGNORED = "gen-*";
    assert.deepEqual(f.post().removed.map((r) => r.name).sort(), ["built", "custom"]);
  } finally { f.done(); }
});

test("워크트리 밖을 가리키는 폴더 링크(junction)의 대상은 지워지지 않는다. 안을 가리키는 링크는 막지 않는다", () => {
  const f = fixture();
  try {
    const shared = path.join(f.base, "shared");
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, "keep.txt"), "x");
    const out = f.add("out"), inside = f.add("inside");
    fs.symlinkSync(shared, path.join(out, "node_modules"), "junction");
    fs.mkdirSync(path.join(inside, "node_modules", ".pnpm", "a"), { recursive: true });
    fs.symlinkSync(path.join(inside, "node_modules", ".pnpm", "a"), path.join(inside, "node_modules", "a"), "junction");
    const win = process.platform === "win32";
    fs.appendFileSync(path.join(f.repo, ".git", "info", "exclude"), "node_modules\n"); // POSIX 의 링크는 폴더 패턴에 맞지 않는다.
    assert.equal(f.reasonOf(out), win ? "links-outside" : undefined);
    assert.deepEqual(f.post().removed.map((r) => r.name).sort(), win ? ["inside"] : ["inside", "out"]);
    assert.ok(fs.existsSync(path.join(shared, "keep.txt")));
  } finally { f.done(); }
});

test("보호: 판정과 삭제 사이에 생긴 .env 도 지우지 않는다", () => {
  const f = fixture();
  try {
    const wt = f.add("race");
    let probes = 0;
    const deps = { ...NO_PROCESSES, isFreeToMove: () => { if (++probes === 2) fs.writeFileSync(path.join(wt, ".env"), "SECRET=1"); return true; } };
    const res = f.post(undefined, { deps });
    assert.deepEqual(res.removed, []);
    assert.match(res.remaining[0].error, /ignored-user-files/);
    assert.ok(fs.existsSync(path.join(wt, ".env")));
  } finally { f.done(); }
});

const writeLocal = (f, value) => {
  fs.mkdirSync(path.join(f.env.DOTSKILLS_HOME, "state"), { recursive: true });
  fs.writeFileSync(path.join(f.env.DOTSKILLS_HOME, "state", "local.json"), JSON.stringify(value));
};

test("보호 선언: 자신·안쪽·메인 저장소의 선언을 지키고, tmpclean 만의 선언은 막지 않는다", () => {
  const f = fixture();
  try {
    const own = f.add("own"), deep = f.add("deep"), other = f.add("other");
    fs.appendFileSync(path.join(f.repo, ".git", "info", "exclude"), ".dotskills*\n");
    fs.writeFileSync(path.join(own, ".dotskills-protect"), "");
    fs.mkdirSync(path.join(deep, "target", "keep"), { recursive: true });
    fs.writeFileSync(path.join(deep, "target", "keep", ".dotskills.json"), JSON.stringify({ worktreeCleanup: { protected: true } }));
    fs.mkdirSync(path.join(other, "target"));
    fs.writeFileSync(path.join(other, "target", ".dotskills.json"), JSON.stringify({ tmpclean: { protected: true } }));
    assert.equal(f.reasonOf(own), "protected-marker");
    assert.equal(f.reasonOf(deep), "protected-marker");
    assert.equal(f.reasonOf(other), undefined);
    fs.writeFileSync(path.join(f.repo, ".dotskills.json"), JSON.stringify({ worktreeCleanup: { protected: true } }));
    assert.equal(f.reasonOf(other), "protected-marker", "메인 저장소의 선언은 연결 워크트리에도 미친다");
    assert.deepEqual(f.post().removed, []);
  } finally { f.done(); }
});

test("판정 뒤에 생긴 보호 선언은 지우기 직전에 다시 본다", () => {
  const f = fixture();
  try {
    const wt = f.add("late");
    let probes = 0;
    const deps = { ...NO_PROCESSES, isFreeToMove: () => { if (++probes === 2) fs.writeFileSync(path.join(f.repo, ".dotskills-protect"), ""); return true; } };
    const res = f.post(undefined, { deps });
    assert.deepEqual(res.removed, []);
    assert.match(res.remaining[0].error, /보호 선언/);
    assert.ok(fs.existsSync(wt));
  } finally { f.done(); }
});

test("설정: protectedPaths·enabled:false 를 지키고, 해석할 수 없는 설정에서는 지우지 않는다", () => {
  const f = fixture();
  try {
    const signed = f.add("signed"), plain = f.add("plain");
    fs.mkdirSync(path.join(signed, "target", "game", "assets"), { recursive: true });
    fs.writeFileSync(path.join(signed, "target", "game", "app.manifest"), "");
    const config = path.join(f.env.DOTSKILLS_HOME, "config.json");
    fs.mkdirSync(f.env.DOTSKILLS_HOME, { recursive: true });
    const write = (value) => fs.writeFileSync(config, typeof value === "string" ? value : JSON.stringify({ version: 1, ...value }));
    write({ protectedPaths: [{ signature: ["app.manifest", "assets"] }] });
    assert.equal(f.reasonOf(signed), "protected-config");
    assert.equal(f.reasonOf(plain), undefined);
    write({ protectedPaths: [{ gitRootCommit: git(f.repo, "rev-list", "--max-parents=0", "HEAD").trim() }] });
    assert.equal(f.reasonOf(plain), "protected-config");
    write({ worktreeCleanup: { enabled: false } });
    assert.equal(f.reasonOf(plain), "disabled");
    for (const broken of ["{ broken", JSON.stringify({ version: 1, typo: true })]) {
      write(broken);
      assert.equal(f.judge().ok, false);
      assert.deepEqual(f.post().removed, []);
    }
  } finally { f.done(); }
});

test("보호: 안쪽의 영구 제외 폴더·다른 저장소, tmp-clean 보호 경로와 같거나 그것을 품은 워크트리. 상위 항목은 세지 않는다", () => {
  const f = fixture();
  try {
    const cargo = f.add("cargo"), rl = f.add("rl"), clone = f.add("clone");
    const exact = f.add("exact"), holds = f.add("holds"), child = f.add("child"), nested = f.add("nested", { parent: f.repo });
    fs.mkdirSync(path.join(cargo, "target", "deep", "cargo_target_x"), { recursive: true });
    fs.mkdirSync(path.join(rl, "tmp", "big-project_v2"), { recursive: true });
    writeLocal(f, { protectBoth: ["big-project*"] });
    fs.mkdirSync(path.join(clone, "tmp"));
    git(clone, "init", "-q", "tmp/other");
    fs.mkdirSync(path.join(holds, "target", "keep"), { recursive: true });
    const config = path.join(f.env.DOTSKILLS_HOME, "tmp-clean.json");
    fs.mkdirSync(f.env.DOTSKILLS_HOME, { recursive: true });
    // 작업 드라이브 전체와 메인 체크아웃이 보호 목록에 있어도 자식 워크트리는 정리한다.
    fs.writeFileSync(config, JSON.stringify({ protect: [f.base, f.repo, path.dirname(child), exact, path.join(holds, "target", "keep")] }));
    for (const dir of [cargo, rl, exact, holds]) assert.equal(f.reasonOf(dir), "excluded", dir);
    assert.equal(f.reasonOf(clone), "nested-repository");
    assert.deepEqual(f.judge().removable.map((r) => r.path).sort(), [child, nested].sort());

    fs.writeFileSync(config, "{ broken");
    const res = f.post();
    assert.deepEqual(res.removed, []);
    assert.match(res.message, /보호 설정을 읽지 못함/);
    assert.equal(f.stop(), "");
  } finally { f.done(); }
});

test("메인 체크아웃에서 푸시하면 메인 아래에 놓인 자식 워크트리도 정리하고, 안쪽 워크트리는 바깥보다 먼저 지운다", () => {
  const f = fixture();
  try {
    const child = f.add("child", { parent: f.repo });
    const outer = f.add("outer", { parent: f.repo });
    const inner = f.add("inner", { parent: path.join(outer, "target") });
    const blockedOuter = f.add("blocked", { parent: f.repo });
    const busy = f.add("busy", { parent: path.join(blockedOuter, "target") });
    fs.writeFileSync(path.join(busy, "wip.txt"), "wip");
    const res = f.post("git push", { cwd: f.repo });
    assert.deepEqual(res.removed.map((r) => r.path).sort(), [child, inner, outer].sort());
    assert.equal(f.reasonOf(blockedOuter), "contains-worktree");
    assert.equal(fs.readFileSync(path.join(busy, "wip.txt"), "utf8"), "wip");

    // 안쪽을 지우지 못했으면 바깥도 지우지 않는다.
    const outer2 = f.add("outer2", { parent: f.repo });
    const inner2 = f.add("inner2", { parent: path.join(outer2, "target") });
    const deps = { ...NO_PROCESSES, git: (args, opts) => { if (args.includes("remove") && args.at(-1) === inner2) throw new Error("잠김"); return runGit(args, opts); } };
    assert.deepEqual(f.post("git push", { deps }).removed, []);
    assert.ok(fs.existsSync(path.join(inner2, "inner2.txt")) && fs.existsSync(path.join(outer2, "outer2.txt")));
  } finally { f.done(); }
});

test("보호: 영구 제외 패턴·환경변수 제외·현재 CWD·잠금·안쪽 워크트리", () => {
  const f = fixture();
  try {
    writeLocal(f, { protectBoth: ["big-project*"] });
    const rl = f.add("Big-Project_v2"), cargo = f.add("cargo_target_x"), inside = f.add("x", { parent: path.join(f.base, "cargo_target", "sub") });
    const custom = f.add("keep-me"), full = f.add("by-path"), here = f.add("here"), locked = f.add("locked");
    git(f.repo, "worktree", "lock", locked);
    f.env.DOTSKILLS_WORKTREE_EXCLUDE = `keep-*;${full}`;
    fs.mkdirSync(path.join(here, "target"));
    for (const dir of [rl, cargo, inside, custom, full]) assert.equal(f.reasonOf(dir), "excluded", dir);
    assert.equal(f.reasonOf(locked), "locked");
    for (const cwd of [here, path.join(here, "target")]) assert.equal(f.reasonOf(here, { cwds: [cwd] }), "current-cwd", cwd);
    assert.equal(f.reasonOf(here, { cwds: [path.dirname(here), f.repo] }), undefined, "상위 폴더에 있는 것은 사용 중이 아니다");
    assert.deepEqual(f.post(undefined, { cwd: here }).removed, []);
    assert.equal(f.stop({ cwd: here }), "");
    for (const dir of [rl, cargo, inside, custom, full, here, locked]) assert.ok(fs.existsSync(dir), dir);

    const outer = f.add("outer");
    fs.mkdirSync(path.join(outer, "target"));
    const inner = f.add("inner", { parent: path.join(outer, "target") });
    fs.writeFileSync(path.join(inner, "wip.txt"), "wip");
    assert.equal(f.reasonOf(outer), "contains-worktree");
  } finally { f.done(); }
  assert.equal(isExcludedPath("/work/my-cargo_target", {}), false, "패턴은 폴더 이름의 처음부터 맞춘다");
});

test("보호: 명령행·CWD 로 쓰는 프로세스가 있거나 조회에 실패하면 지우지 않는다", () => {
  const f = fixture();
  try {
    const wt = f.add("busy");
    const slash = wt.replace(/\\/g, "/");
    const withProc = (p) => ({ deps: { snapshotProcesses: () => ({ ok: true, processes: [{ pid: 999_999_1, ppid: 1, ...p }] }) } });
    assert.equal(f.reasonOf(wt, withProc({ commandLine: `anything --root "${slash}/src"` })), "active-process");
    assert.equal(f.reasonOf(wt, withProc({ commandLine: "opencode-cli", cwd: path.join(wt, "sub") })), "active-process");
    assert.equal(f.reasonOf(wt, withProc({ commandLine: `x ${slash}-other/file` })), undefined, "이름이 앞부분만 같은 폴더");
    // 방금 끝난 푸시 명령이 남는 자기 조상은 명령행으로는 세지 않지만, 그 CWD 는 센다.
    const own = { pid: process.pid, ppid: 1 };
    assert.equal(f.reasonOf(wt, withProc({ ...own, commandLine: `git -C ${slash} push` })), undefined);
    assert.equal(f.reasonOf(wt, withProc({ ...own, commandLine: "", cwd: wt })), "active-process");
    assert.equal(f.reasonOf(wt, withProc({ commandLine: "tail", cwd: f.base, files: [path.join(wt, "out.txt")] })), "active-process", "열린 파일");
    const broken = { snapshotProcesses: () => ({ ok: false, processes: [], error: "거부됨" }) };
    const res = f.post(undefined, { deps: broken });
    assert.deepEqual(res.removed, []);
    assert.match(res.message, /거부됨/);
    assert.equal(f.stop({ deps: broken }), "", "판정하지 못하면 막지 않는다");
    assert.ok(fs.existsSync(f.state()), "판정하지 못한 기록은 다음 종료 때 다시 본다");
    assert.ok(fs.existsSync(wt));
  } finally { f.done(); }
});

test("실제 프로세스: CWD 만 워크트리인 프로세스를 찾아 보호하고, 끝난 뒤 Stop 이 막으며, 정리하면 통과한다", async () => {
  const f = fixture();
  let child;
  try {
    const wt = f.add("live");
    child = spawn(process.execPath, ["-e", "console.log('up');setTimeout(()=>{},60000)"], { cwd: wt, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    await new Promise((r) => child.stdout.once("data", r));
    const snap = snapshotProcesses();
    assert.equal(snap.ok, true, snap.error);
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = path.join(f.base, "empty"); // 조회 명령이 없는 환경
      assert.equal(snapshotProcesses().ok, false);
    } finally { process.env.PATH = savedPath; }
    assert.ok(snap.processes.some((p) => p.pid === child.pid && real(p.cwd) === wt));
    if (process.platform === "win32") assert.equal(isFreeToMove(wt), false);

    const run = (event, payload) => {
      const r = spawnSync(process.execPath, [HOOK, event, "--host", "claude"], { input: JSON.stringify({ session_id: "cli", cwd: f.repo, ...payload }), env: { ...process.env, ...f.env }, encoding: "utf8", windowsHide: true });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    assert.deepEqual(run("post", { tool_name: "Bash", tool_input: { command: "git push" }, tool_response: { stdout: "", stderr: "ok" } }), {});
    assert.ok(fs.existsSync(path.join(wt, "live.txt")), "점유 중에는 파일 하나도 지우지 않는다");

    child.kill();
    await new Promise((r) => child.once("exit", r));
    const inGrok = (host, payload) => JSON.parse(spawnSync(process.execPath, [HOOK, "stop", "--host", host], { input: JSON.stringify({ session_id: "cli", cwd: f.repo, ...payload }), env: { ...process.env, ...f.env, GROK_HOOK_EVENT: "Stop" }, encoding: "utf8", windowsHide: true }).stdout);
    assert.deepEqual(inGrok("claude", { reason: "end_turn" }), {}, "Grok 이 함께 읽는 Claude 등록은 비켜선다");
    assert.deepEqual(inGrok("grok", { reason: "session_end" }), {}, "세션이 끝날 때의 Stop 은 이어서 시키지 않는다");
    const blocked = inGrok("grok", { reason: "end_turn" });
    assert.equal(run("stop", {}).decision, "block");
    assert.equal(blocked.decision, "block");
    assert.ok(blocked.reason.includes(wt));
    assert.ok(blocked.reason.includes(`worktree remove '${wt}'`));
    assert.ok(blocked.reason.includes("branch -d 'task/live'"));
    // 안내한 명령을 그대로 실행하면 풀린다.
    git(f.repo, "worktree", "remove", wt);
    git(f.repo, "branch", "-d", "task/live");
    assert.deepEqual(run("stop", {}), {});
    assert.equal(fs.existsSync(stateFile("cli", f.env)), false);
  } finally { child?.kill(); f.done(); }
});

test("Stop: 같은 목록은 정확히 2회 막고 3회째 통과한다. 다시 푸시해도 같은 목록은 새로 세지 않고, 목록이 바뀌면 다시 센다", () => {
  const f = fixture();
  try {
    f.add("a"); f.add("b");
    const push = () => f.post(undefined, { deps: removeFails });
    assert.equal(push().remaining.length, 2);
    assert.ok(f.stop());
    push();
    assert.ok(f.stop(), "2회째");
    push();
    assert.equal(f.stop(), "", "재푸시로 횟수가 초기화되지 않는다");
    assert.equal(f.stop(), "", "통과한 뒤에는 다시 막지 않는다");
    push();
    assert.equal(f.stop(), "");

    git(f.repo, "worktree", "remove", path.join(f.base, "wt", "a"));
    assert.equal(f.stop(), "", "통과한 저장소는 다시 푸시할 때까지 보지 않는다");
    push();
    assert.ok(f.stop());
    assert.ok(f.stop(), "목록이 바뀌었으므로 새로 2회");
    assert.equal(f.stop(), "");
    git(f.repo, "worktree", "remove", path.join(f.base, "wt", "b"));
    push();
    assert.equal(f.stop(), "");
    assert.equal(fs.existsSync(f.state()), false, "정리가 끝나면 pushedRepo 를 해제한다");
  } finally { f.done(); }
});

test("Stop 안내 명령: 경로·브랜치의 $()·백틱·작은따옴표가 실행되지 않는다", () => {
  const f = fixture();
  try {
    f.add("x$(echo${IFS}pwned)`id`it's");
    f.post(undefined, { deps: removeFails });
    const reason = f.stop();
    const commands = reason.split("\n").filter((l) => l.startsWith("  git "));
    assert.equal(commands.length, 3);
    assert.match(reason, /PowerShell 이 아니라 bash/);
    const bash = process.platform === "win32" ? path.join(git(f.repo, "--exec-path"), "..", "..", "..", "bin", "bash.exe") : "bash";
    const r = spawnSync(bash, ["-c", commands.join(" && ")], { encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(git(f.repo, "worktree", "list").split("\n").length, 1);
    assert.equal(git(f.repo, "branch", "--list", "task/*"), "");
  } finally { f.done(); }
});

test("상태 파일: 병렬 훅이 서로의 기록을 잃지 않고, 죽은 훅의 잠금에 막히지 않는다", async () => {
  const dir = real(createTempDir("push-state-"));
  try {
    const file = path.join(dir, "state", "s.json");
    const url = pathToFileURL(HOOK).href;
    const code = (i) => `const m = await import(${JSON.stringify(url)}); for (let n = 0; n < 10; n++) m.updateState(${JSON.stringify(file)}, (s) => { s.pushedRepo["${i}-" + n] = { root: "x" }; });`;
    const children = Array.from({ length: 5 }, (_, i) => spawn(process.execPath, ["--input-type=module", "-e", code(i)], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true }));
    const errors = await Promise.all(children.map((c) => new Promise((r) => { let e = ""; c.stderr.on("data", (d) => (e += d)); c.on("close", () => r(e)); })));
    assert.deepEqual(errors, ["", "", "", "", ""]);
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).pushedRepo).length, 50);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["s.json"], "임시 파일과 잠금을 남기지 않는다");

    fs.writeFileSync(`${file}.lock`, "");
    fs.utimesSync(`${file}.lock`, new Date(0), new Date(0));
    updateState(file, (s) => { s.pushedRepo = {}; });
    assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
  } finally { removeTempDir(dir) || fs.rmSync(dir, { recursive: true, force: true }); }
});

test("푸시한 저장소: -C·--git-dir 의 저장소를 기록하고 현재 폴더의 저장소로 오인하지 않는다", () => {
  const f = fixture(), other = fixture();
  try {
    const mine = f.add("mine"), theirs = other.add("theirs");
    const roots = () => Object.values(JSON.parse(fs.readFileSync(f.state(), "utf8")).pushedRepo).map((r) => r.root);
    for (const command of [`git -C "${other.repo}" push`, `git --git-dir="${path.join(other.repo, ".git")}" push`, `git -C "${other.base}" --git-dir repo/.git push`, `GIT_DIR="${path.join(other.repo, ".git")}" git push`]) {
      const res = f.post(command, { deps: removeFails });
      assert.deepEqual(res.remaining.map((r) => r.path), [theirs], command);
      assert.deepEqual(roots().map((r) => path.resolve(r)), [other.repo], command);
    }
    assert.equal(f.post('git -C "$REPO" push'), null, "알 수 없는 저장소는 기록하지 않는다");
    assert.ok(fs.existsSync(mine));
  } finally { f.done(); other.done(); }
});

test("Stop: 푸시 기록이 없거나, 다른 세션이거나, 사용자 취소면 막지 않는다", () => {
  const f = fixture();
  try {
    f.add("left");
    assert.equal(f.stop(), "");
    f.post(undefined, { deps: removeFails });
    assert.equal(handleStop({ session_id: "s2", cwd: f.repo }, { env: f.env, deps: NO_PROCESSES }), "");
    assert.equal(f.stop({ extra: { terminationReason: "USER_CANCELED" } }), "");
    assert.ok(f.stop({ extra: { terminationReason: "NO_TOOL_CALL" } }));
  } finally { f.done(); }
});

test("보호: 기준·상설 브랜치(main, wip-push 의 wip, 환경변수 추가분)를 체크아웃한 보조 워크트리", () => {
  const f = fixture();
  try {
    git(f.repo, "checkout", "-q", "-b", "work");
    f.env.DOTSKILLS_WORKTREE_BASE_BRANCHES = "release";
    const dirs = ["main", "wip", "release"].map((branch) => {
      const dir = path.join(f.base, "wt", `view-${branch}`);
      if (branch !== "main") git(f.repo, "branch", branch);
      git(f.repo, "worktree", "add", "-q", dir, branch);
      return dir;
    });
    for (const dir of dirs) assert.equal(f.reasonOf(dir), "base-branch", dir);
    assert.deepEqual(f.post().removed, []);
    assert.equal(f.stop(), "");
    assert.ok(branchExists(f.repo, "main"));
  } finally { f.done(); }
});

test("실패한 푸시·dry-run·푸시가 아닌 명령은 기록도 정리도 하지 않는다", () => {
  const f = fixture();
  try {
    const wt = f.add("stay");
    assert.equal(f.post('echo "git push"'), null);
    assert.equal(f.post("git push --dry-run"), null);
    for (const tool_response of [{ exit_code: 1 }, { interrupted: true }, { stderr: "error: failed to push some refs to 'x'" }, "Exit code: 1\n", { metadata: { exit: 128 } }, { backgroundTaskId: "b1" }]) {
      assert.equal(f.post(undefined, { extra: { tool_response } }), null, JSON.stringify(tool_response));
    }
    assert.equal(f.post(undefined, { extra: { error: "exit status 1" } }), null);
    assert.equal(fs.existsSync(f.state()), false);
    assert.ok(fs.existsSync(wt));
  } finally { f.done(); }
});

test("푸시 명령 인식", () => {
  const base = real(createTempDir("push-cmd-"));
  try {
    const sub = path.join(base, "sub dir");
    fs.mkdirSync(sub);
    const yes = [
      ["git push", base], ["git add . && git commit -m 'x; y' && git push origin HEAD:main 2>&1 | tail -5", base],
      [`git -C "${sub}" -c a.b=c push`, sub], [`cd "${sub}" && git push`, sub], ["GIT_SSH=x sudo git push -u origin main", base],
      ["$r = git push origin main", base], ["timeout 60 git push", base],
      ['bash -lc "git push origin main"', base], ["git commit -m \"$(cat <<'EOT'\nfix\nEOT\n)\"\ngit push", base],
      [["bash", "-lc", "git push"], base], ["pwsh -NoProfile -Command git push", base],
      ["my-push --branch main", base], [`E:\\tools\\my-push.exe --root "${sub}" --branch x`, sub], [`& "E:\\my tools\\my-push.exe" --branch x`, base],
      ["node scripts/my-push.mjs", base], ["npm run my-push", base], ["git push --no-verify", base],
      ["git fetch || exit 1; git push", base], ["git fetch || exit 1\ngit push", base], ["echo start; git push", base],
      [`git status && cd "${sub}" && git push`, sub], [`bash -c 'cd "${sub}" && git push'`, sub],
      ["git push origin ${BRANCH}", base], ["git push origin $(git branch --show-current)", base], ["<# note #> git push", base],
      [`git --git-dir="${sub}" push`, sub], [`git -C "${base}" --git-dir="sub dir" push`, sub], [`my-push --root="${sub}"`, sub],
    ];
    for (const [cmd, dir] of yes) assert.deepEqual(findPushes(cmd, base, { pushCommands: ["my-push"] }).pushDirs, [dir], String(cmd));
    assert.deepEqual(findPushes('cd "sub dir" && git push', sub).pushDirs, [sub], "호스트가 옮겨 간 뒤의 위치를 준 경우");
    const no = [
      "cd nowhere && git push",
      'echo "git push"', "echo git push", "git commit -m 'git push'", "git log --grep push", "git stash push", "git push -n", "git push --dry-run origin main",
      "git push origin main 2>&1 --dry-run", "my-push --dry-run", "# git push", "rg 'my-push' docs", "cat <<EOF > a.md\ngit push\nEOF", "$x = @'\ngit push\n'@", "git push --help",
      "true || git push", "true || cd x && git push", "true ||\n git push", "true || (echo a; git push)", "true || echo a |\n git push", "true || { git push; }", 'bash -c "true || git push"', "true || out=$(git push)",
      "git push --dry", "git push origin ${BRANCH} --dry-run", "git push origin $(git branch --show-current) -n", "git --help push",
      "echo 'x; git push; y'", 'echo "a \\"; git push"', 'echo "a `"; git push"', "echo a # ; git push", "<#\ngit push\n#>", 'git -C "$DIR" push', "git --git-dir=$X push", 'cd "$DIR" && git push', "my-push --root=$X",
      // 푸시가 실행됐는지, 어느 폴더에서 실행됐는지 종료 코드로 알 수 없는 형태
      '(cd "sub dir" && git status); git push', '(cd "sub dir" && git push)', "{ git push; }", "if ($?) { git push }", "(git fetch || exit 1) && git push", "out=$(git push 2>&1)",
      "false && git push; true", "false && git push\ntrue", "false && git push || true", "git push || echo failed", "git push; true", "git push & true", 'bash -c "false && git push; true"',
      'cd "sub dir"; git push', 'cd "sub dir" | cat && git push', "exit 0; git push", "eval x && git push", "export GIT_DIR=x && git push", "if false; then git push; fi", "! git push", "", undefined, null, 5,
    ];
    for (const cmd of no) assert.deepEqual(findPushes(cmd, base, { pushCommands: ["my-push"] }).pushDirs, [], String(cmd));
  } finally { removeTempDir(base) || fs.rmSync(base, { recursive: true, force: true }); }
});

test("복합 명령: 서브셸의 cd 를 푸시한 폴더로 오인하지 않고, 실행 여부가 가려진 푸시로는 정리를 시작하지 않는다", () => {
  const a = fixture(), b = fixture();
  try {
    const mine = a.add("mine"), other = b.add("other");
    for (const command of [`(cd "${b.repo}" && git status); git push`, "false && git push; true"]) {
      assert.equal(a.post(command), null, command);
      assert.equal(a.stop(), "", command);
    }
    assert.equal(fs.existsSync(a.state()), false);
    assert.ok(fs.existsSync(mine));
    assert.ok(fs.existsSync(other));
    assert.deepEqual(a.post(`cd "${b.repo}" && git push`).removed.map((r) => r.path), [other], "최상위 cd 는 그 저장소만 정리한다");
    assert.ok(fs.existsSync(mine));
  } finally { a.done(); b.done(); }
});

test("보호 설정(tmp-clean.json): 형식이 틀리면 정리를 보류하고, 삭제 직전에도 다시 확인한다", () => {
  const f = fixture();
  try {
    const wt = f.add("held");
    const file = path.join(f.env.DOTSKILLS_HOME, "tmp-clean.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const bad of ["[]", "null", '"x"', "{ broken", '{"protect":"x"}', '{"protect":null}', '{"protect":["x",5]}', '{"protect":[""]}']) {
      fs.writeFileSync(file, bad);
      assert.throws(() => loadProtectedPaths({ env: f.env }), /보호 설정/, bad);
      assert.equal(f.judge().ok, false, bad);
      assert.deepEqual(f.post().removed, [], bad);
    }
    // 판정은 통과했고, 삭제 직전에 설정이 깨지거나 보호 대상이 된 경우.
    for (const late of ["[]", JSON.stringify({ protect: [wt] })]) {
      fs.writeFileSync(file, "{}");
      let probes = 0;
      const deps = { ...NO_PROCESSES, isFreeToMove: () => { if (++probes === 2) fs.writeFileSync(file, late); return true; } };
      const res = f.post(undefined, { deps });
      assert.equal(probes, 2);
      assert.deepEqual([res.removed, res.remaining.length], [[], 1], late);
    }
    assert.ok(fs.existsSync(path.join(wt, "held.txt")));
    fs.writeFileSync(file, '{"protect":[]}');
    assert.equal(f.post().removed.length, 1);
  } finally { f.done(); }
});

test("보호: .env.log 와 tmp/·out/ 안의 비밀 파일. 패키지 캐시 안의 *.key 와 비밀 없는 tmp/ 는 막지 않는다", () => {
  const f = fixture();
  try {
    f.commit(f.repo, ".gitignore", fs.readFileSync(path.join(f.repo, ".gitignore"), "utf8") + "out/\n.tmp/\n*.p12\n*.pfx\n");
    git(f.repo, "push", "-q", "origin", "main");
    const put = (name, rel) => {
      const dir = f.add(name);
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), "x");
      return dir;
    };
    const secret = [".env.log", "tmp/.env", "tmp/a/b/.env.local", ".tmp/x.pem", "out/x.key", "x.p12", "x.pfx"].map((rel, i) => put(`secret${i}`, rel));
    const cache = ["node_modules/pkg/test.key", "target/x.pem", "tmp/note.txt", "x.log"].map((rel, i) => put(`cache${i}`, rel));
    for (const dir of secret) assert.equal(f.reasonOf(dir), "ignored-user-files", dir);
    assert.deepEqual(f.post().removed.map((r) => r.path).sort(), cache.sort());
    for (const dir of secret) assert.ok(fs.existsSync(dir));
  } finally { f.done(); }
});

test("보호: 영구 제외 이름의 안쪽 링크(junction)는 떼지 않고 워크트리를 남긴다", () => {
  const f = fixture();
  try {
    const wt = f.add("linked");
    const link = path.join(wt, "target", "cargo_target_x");
    fs.mkdirSync(path.join(wt, "target", "real"), { recursive: true });
    fs.symlinkSync(path.join(wt, "target", "real"), link, "junction");
    assert.equal(f.reasonOf(wt), "excluded");
    assert.deepEqual(f.post().removed, []);
    assert.ok(fs.lstatSync(link).isSymbolicLink());
  } finally { f.done(); }
});

test("호스트별 입력과 출력 형식", () => {
  const cwd = ROOT;
  const agy = normalizePayload({ conversationId: "c-1", workspacePaths: [cwd], toolCall: { name: "run_command", args: { CommandLine: "git push", Cwd: path.join(cwd, "scripts") } } });
  assert.deepEqual([agy.command, agy.session, agy.cwd, agy.shellCwd], ["git push", "c-1", cwd, path.join(cwd, "scripts")]);
  const oc = normalizePayload({ sessionID: "ses_1", cwd, args: { command: "git push" }, output: { output: "", metadata: { exit: 0 } } });
  assert.deepEqual([oc.command, oc.session, oc.succeeded], ["git push", "ses_1", true]);
  const grok = (exit_code, tool_input = {}) => normalizePayload({ session_id: "g-1", cwd, tool_name: "run_terminal_command", tool_input: { command: "git push", ...tool_input }, tool_response: { type: "Bash", exit_code, output_for_prompt: "" } }).succeeded;
  assert.deepEqual([grok(0), grok(1), grok(0, { is_background: true })], [true, false, false]);
  assert.match(normalizePayload({ session_id: "../../evil" }).session, /^[0-9a-f]{32}$/);
  assert.deepEqual(formatOutput("stop", "claude", "m"), { decision: "block", reason: "m" });
  assert.deepEqual(formatOutput("stop", "codex", "m"), { decision: "block", reason: "m" });
  assert.deepEqual(formatOutput("stop", "antigravity", "m"), { decision: "continue", reason: "m" });
  assert.deepEqual(formatOutput("post", "antigravity", "m"), {});
  assert.deepEqual(formatOutput("stop", "opencode", "m"), { message: "m" });
  assert.equal(formatOutput("post", "claude", "m").hookSpecificOutput.additionalContext, "m");
  for (const input of ["", "not json", "{}", "null", '{"tool_input":{"command":123}}', '{"session_id":5}']) {
    for (const event of ["post", "stop", "bogus"]) {
      const r = spawnSync(process.execPath, [HOOK, event], { input, encoding: "utf8", windowsHide: true });
      assert.deepEqual([r.status, r.stdout.trim()], [0, "{}"], `${event} ${input}`);
    }
  }
});
