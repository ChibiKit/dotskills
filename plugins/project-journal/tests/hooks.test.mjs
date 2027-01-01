// Stop 훅은 어떤 오류에도 조용히 끝나므로, 망가져도 알 수 없다. 실제로 이관하고 되돌리는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const STOP = fileURLToPath(new URL("../hooks-handlers/on-stop.mjs", import.meta.url));

test("Stop 훅은 끝난 항목을 옮기고, 기록이 뒤처지면 한 번 되돌린다", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "journal-stop-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".git")); fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  const stop = (input) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [STOP], { input: JSON.stringify({ cwd: root, session_id: "s", ...input }), encoding: "utf8", windowsHide: true });
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout);
  };
  const journal = path.join(root, "JOURNAL.md"), arch = path.join(root, ".journal");
  fs.writeFileSync(journal, "# JOURNAL\n\n## 지금\n- [x] 끝낸 일\n- [ ] 남은 일\n\n## 확정\n\n## 폐기\n");
  const moved = stop();
  assert.equal(moved.decision, undefined);
  assert.match(moved.systemMessage, /완료 1건/);
  assert.doesNotMatch(fs.readFileSync(journal, "utf8"), /끝낸 일/);
  assert.match(fs.readFileSync(journal, "utf8"), /남은 일/);
  assert.match(fs.readFileSync(path.join(arch, fs.readdirSync(arch).find((name) => name.startsWith("done-"))), "utf8"), /끝낸 일/);

  const later = Date.now() + 60_000;
  fs.writeFileSync(path.join(arch, "trace.jsonl"), Array.from({ length: 8 }, (_, i) => `${JSON.stringify({ t: later, f: `src/${i}.js` })}\n`).join(""));
  assert.equal(stop({ stop_hook_active: true }).decision, undefined, "되돌아온 턴은 다시 막지 않는다");
  const blocked = stop();
  assert.equal(blocked.decision, "block");
  assert.match(blocked.reason, /8건/);
  assert.equal(stop().decision, undefined, "같은 변경으로 두 번 막지 않는다");
});

test("PreCompact 는 pending.md 에 쓴 뒤에만 남겼다고 말한다 (B06)", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "journal-pending-")), arch = path.join(root, ".journal"), pending = path.join(arch, "pending.md");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, ".git")); fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.mkdirSync(arch);
  fs.writeFileSync(path.join(arch, "trace.jsonl"), `${JSON.stringify({ t: Date.now(), f: "report.txt" })}\n`);
  const compact = () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL("../hooks-handlers/on-compact.mjs", import.meta.url))], {
      input: JSON.stringify({ cwd: root, hook_event_name: "PreCompact" }), encoding: "utf8", windowsHide: true, env: { ...process.env, DOTSKILLS_SKIP_HOOKS: "" } });
    assert.equal(status, 0, stderr);
    return JSON.parse(stdout).systemMessage;
  };
  assert.match(compact(), /미기록 1건을 \.journal\/pending\.md 에 남겼다/);
  assert.match(fs.readFileSync(pending, "utf8"), /report\.txt/);
  fs.rmSync(pending);
  fs.mkdirSync(pending);
  const failed = compact();
  assert.match(failed, /미기록 1건을 .*저장하지 못했다\(E\w+\).*git status/);
  assert.doesNotMatch(failed, /남겼다/);
});
