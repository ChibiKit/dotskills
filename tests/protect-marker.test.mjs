// 보호 선언 판정. 엔진(engine/src/tmpclean/marker.rs)과 같은 벡터를 통과해야 한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { protectionOf } from "../scripts/protect-marker.mjs";

const { vectors } = JSON.parse(fs.readFileSync(new URL("./fixtures/protect-vectors.json", import.meta.url), "utf8"));
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { cwd, stdio: "pipe", windowsHide: true });

for (const vector of vectors) test(`공용 벡터: ${vector.name}`, () => {
  const base = createTempDir("dotskills-test-marker-");
  try {
    const at = (rel) => path.join(base, rel);
    if (vector.repository) {
      const main = at(vector.repository.main), linked = at(vector.repository.worktree);
      fs.mkdirSync(main, { recursive: true });
      git(main, "init", "--quiet");
      git(main, "commit", "--quiet", "--allow-empty", "-m", "init");
      fs.mkdirSync(path.dirname(linked), { recursive: true });
      git(main, "worktree", "add", "--quiet", "--detach", linked);
    }
    for (const dir of vector.dirs ?? []) fs.mkdirSync(at(dir), { recursive: true });
    for (const [rel, content] of Object.entries(vector.files ?? {})) {
      fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
      fs.writeFileSync(at(rel), content);
    }
    assert.deepEqual(protectionOf(at(vector.candidate)), vector.expect);
  } finally { removeTempDir(base); }
});
