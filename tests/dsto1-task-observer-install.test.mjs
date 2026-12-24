// task-observer 5개 호스트 배치 시험: 임시 HOME 에 설치해 Claude·Codex·Antigravity·OpenCode·Grok
// 다섯 곳 모두에 원본과 같은 내용이 깔리는지, 멱등·옛 파일 정리·dry-run 이 맞는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installTaskObserverSkill } from "../scripts/lib/task-observer-install.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = process.env.DOTSKILLS_TEST_TMP || os.tmpdir();
const SRC = path.join(ROOT, "skills", "task-observer");

const freshHome = name => {
  const home = path.join(TMP, `to-home-${name}-${process.pid}`);
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  return home;
};

// 임시 HOME 에서 다섯 호스트의 task-observer 디렉터리(환경변수 없이 홈 기준으로 해석).
const hostDirs = home => ({
  claude: path.join(home, ".claude", "skills", "task-observer"),
  codex: path.join(home, ".codex", "skills", "task-observer"),
  antigravity: path.join(home, ".gemini", "config", "skills", "task-observer"),
  opencode: path.join(home, ".config", "opencode", "skills", "task-observer"),
  grok: path.join(home, ".grok", "skills", "task-observer"),
});

const run = home => installTaskObserverSkill({ root: ROOT, home, env: {}, dry: false });

test("원본에 SKILL.md·LICENSE·SOURCE.md·references 가 있다", () => {
  for (const f of ["SKILL.md", "LICENSE", "SOURCE.md", "references/weekly-review.md"]) {
    assert.ok(fs.existsSync(path.join(SRC, ...f.split("/"))), f);
  }
});

test("dry-run 은 아무것도 쓰지 않는다", () => {
  const home = freshHome("dry");
  const res = installTaskObserverSkill({ root: ROOT, home, env: {}, dry: true });
  assert.equal(res.ok, true, res.notes.join("\n"));
  for (const dir of Object.values(hostDirs(home))) {
    assert.equal(fs.existsSync(path.join(dir, "SKILL.md")), false, dir);
  }
});

test("설치: 5개 호스트 모두에 원본과 같은 내용이 깔린다", () => {
  const home = freshHome("install");
  const res = run(home);
  assert.equal(res.ok, true, res.notes.join("\n"));
  // 호스트 다섯 종류가 모두 대상에 있다(antigravity 는 discoverAgyConfigDirs 가 하나 이상).
  const hosts = new Set(res.targets.map(t => t.host));
  for (const h of ["claude", "codex", "antigravity", "opencode", "grok"]) assert.ok(hosts.has(h), `호스트 누락: ${h}`);

  const srcFiles = ["SKILL.md", "LICENSE", "SOURCE.md", "references/weekly-review.md"];
  for (const dir of Object.values(hostDirs(home))) {
    for (const f of srcFiles) {
      const d = path.join(dir, ...f.split("/"));
      assert.ok(fs.existsSync(d), `${d} 없음`);
      assert.ok(fs.readFileSync(d).equals(fs.readFileSync(path.join(SRC, ...f.split("/")))), `${d} 내용 불일치`);
    }
    // LICENSE 는 BOM 없이 LF 그대로여야 한다(저장소 규약).
    const lic = fs.readFileSync(path.join(dir, "LICENSE"));
    assert.ok(!(lic[0] === 0xef && lic[1] === 0xbb && lic[2] === 0xbf), "LICENSE 에 BOM");
  }
});

test("멱등: 두 번째 설치는 아무 파일도 쓰지 않는다", () => {
  const home = freshHome("idem");
  run(home);
  const again = run(home);
  const totalWritten = again.targets.reduce((n, t) => n + t.written, 0);
  assert.equal(totalWritten, 0, again.notes.join("\n"));
});

test("원본에 없는 옛 파일은 지우고, 점(.) 기기별 상태 파일은 둔다", () => {
  const home = freshHome("prune");
  run(home);
  const claude = hostDirs(home).claude;
  const stale = path.join(claude, "stale-leftover.md");
  const dotState = path.join(claude, ".in_use");
  fs.writeFileSync(stale, "old\n");
  fs.writeFileSync(dotState, "x");
  run(home);
  assert.equal(fs.existsSync(stale), true, "설치기가 놓았다는 기록이 없으면 지우지 않는다");
  installTaskObserverSkill({ root: ROOT, home, env: {}, dry: false, isOwned: file => file === stale });
  assert.equal(fs.existsSync(stale), false, "옛 파일이 남았다");
  assert.equal(fs.existsSync(dotState), true, "기기별 점 파일이 지워졌다");
});
