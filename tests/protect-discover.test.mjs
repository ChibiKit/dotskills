import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { syncTmpcleanProtect } from "../scripts/lib/protect-discover.mjs";

test("syncTmpcleanProtect 는 rootCommit 일치 저장소가 여러 곳에 있어도 전부 찾아 protect 에 기록하고, 0개 탐지는 경고만 한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tmp-prot-"));
  try {
    const repoA = path.join(tmp, "scan", "copy1", "proj");
    const repoB = path.join(tmp, "scan", "copy2", "proj-bak");
    fs.mkdirSync(repoA, { recursive: true });
    execFileSync("git", ["init", "--quiet"], { cwd: repoA });
    execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: repoA });
    execFileSync("git", ["config", "user.name", "t"], { cwd: repoA });
    fs.writeFileSync(path.join(repoA, "a.txt"), "1");
    execFileSync("git", ["add", "a.txt"], { cwd: repoA });
    execFileSync("git", ["commit", "-m", "init", "--quiet"], { cwd: repoA });
    fs.cpSync(repoA, repoB, { recursive: true });
    const rootCommit = execFileSync("git", ["-C", repoA, "rev-list", "--max-parents=0", "HEAD"], { encoding: "utf8" }).trim();
    const fakeRoot = path.join(tmp, "dotskills");
    fs.mkdirSync(path.join(fakeRoot, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(fakeRoot, "scripts", "protect-targets.example.json"), JSON.stringify({ gitRootCommits: [], folderSignatures: [] }));

    const dotHome = path.join(tmp, "dot-home");
    fs.mkdirSync(dotHome, { recursive: true });
    fs.writeFileSync(
      path.join(dotHome, "protect-targets.json"),
      JSON.stringify({ gitRootCommits: [{ name: "proj", rootCommit }], folderSignatures: [] }),
    );
    const res = syncTmpcleanProtect({ root: fakeRoot, dotHome, scanRoots: [path.join(tmp, "scan")] });
    assert.ok(res.discovered.some(p => p.toLowerCase() === repoA.toLowerCase()));
    assert.ok(res.discovered.some(p => p.toLowerCase() === repoB.toLowerCase()));
    const cfg = JSON.parse(fs.readFileSync(path.join(dotHome, "tmp-clean.json"), "utf8"));
    assert.equal(cfg.protect.length, 2);

    // 이 PC 에 없는 규칙은 경고이고 기존 보호 목록은 남는다.
    const emptyScan = path.join(tmp, "empty-scan");
    fs.mkdirSync(emptyScan, { recursive: true });
    const none = syncTmpcleanProtect({ root: fakeRoot, dotHome, scanRoots: [emptyScan] });
    assert.equal(none.discovered.length, 0);
    assert.match(none.warnings[0], /찾지 못했습니다/);
    assert.equal(none.total, 2);

    // 규칙 파일이 아예 없는 새 PC 에서도 멈추지 않는다.
    const fresh = syncTmpcleanProtect({ root: path.join(tmp, "none"), dotHome: path.join(tmp, "fresh-home"), scanRoots: [emptyScan] });
    assert.deepEqual([fresh.added, fresh.warnings.length], [0, 0]);

    // 손상된 보호 목록은 덮어쓰지 않는다.
    fs.writeFileSync(path.join(dotHome, "tmp-clean.json"), "{ broken");
    assert.match(syncTmpcleanProtect({ root: fakeRoot, dotHome, scanRoots: [path.join(tmp, "scan")] }).warnings[0], /그대로 둡니다/);
    assert.equal(fs.readFileSync(path.join(dotHome, "tmp-clean.json"), "utf8"), "{ broken");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
