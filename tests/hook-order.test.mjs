// Codex 는 훅 신뢰를 hooks.json 안의 자리 번호로 기억한다. 다시 설치해도 이미 있던 훅의 자리가 바뀌지 않아야 한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installContextModeHooks } from "../scripts/lib/context-mode-install.mjs";
import { hookNameIn, placeHooks } from "../scripts/lib/hook-files.mjs";
import { installPushCleanupHooks } from "../scripts/lib/push-cleanup-install.mjs";
import { installTierGuardHooks } from "../scripts/lib/tier-guard-install.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// 공개판에는 secreview 설치기가 없다. 있을 때만 함께 돌린다.
const SECREVIEW = new URL("../scripts/lib/secreview-cleanup-install.mjs", import.meta.url);
const secreview = fs.existsSync(SECREVIEW) ? (await import(SECREVIEW)).installSecreviewCleanupHooks : null;
const group = (command, matcher) => ({ ...(matcher && { matcher }), hooks: [{ type: "command", command }] });

/** 신뢰 기록의 키와 같은 모양: 이벤트:묶음:훅 → 명령. */
const positions = (hooks) => Object.fromEntries(Object.entries(hooks).flatMap(([event, groups]) => groups.flatMap((item, i) => item.hooks.map((hook, j) => [`${event}:${i}:${j}`, hook.command]))));

test("어떤 순서로 등록돼 있어도 다시 설치하면 신뢰한 자리에 같은 훅이 남는다", () => {
  const home = createTempDir("dotskills-test-order-"), codex = path.join(home, ".codex"), file = path.join(codex, "hooks.json");
  const read = () => JSON.parse(fs.readFileSync(file, "utf8")).hooks, write = (hooks) => fs.writeFileSync(file, JSON.stringify({ hooks }, null, 2) + "\n");
  const install = () => {
    const options = { root: ROOT, home, env: { PATH: "" }, hosts: ["codex"] };
    for (const step of [installTierGuardHooks, installPushCleanupHooks, installContextModeHooks, secreview].filter(Boolean)) {
      const result = step(options);
      assert.equal(result.ok, true, result.notes.join("\n"));
    }
  };
  try {
    fs.mkdirSync(codex);
    const engine = path.join(home, ".dotskills", "bin", process.platform === "win32" ? "dotskills.exe" : "dotskills");
    fs.mkdirSync(path.dirname(engine), { recursive: true });
    fs.writeFileSync(engine, "");
    write({});
    install();
    const fresh = read();
    assert.deepEqual(Object.keys(fresh).sort(), ["PostToolUse", "PreToolUse", "Stop"]);
    assert.equal(fresh.Stop.length, secreview ? 3 : 2);
    const stopAt = fresh.Stop.toReversed().findIndex((entry) => entry.hooks[0].command.includes("secreview-worktree-cleanup")) + 1;
    assert.equal(fresh.PostToolUse.length, 3);
    // 실제 PC 처럼 설치기가 만드는 순서와 반대이고, 앞뒤에 남의 훅이 있다.
    const mixed = Object.fromEntries(Object.entries(fresh).map(([event, groups]) => [event, [group("node first.mjs", "Read"), ...groups.toReversed(), group("node last.mjs")]]));
    write(mixed);
    const trusted = positions(mixed);
    if (secreview) assert.match(trusted[`Stop:${stopAt}:0`], /secreview-worktree-cleanup/);
    install();
    assert.deepEqual(positions(read()), trusted);
    install();
    assert.deepEqual(read(), mixed);
    // 명령이 바뀐 옛 등록은 그 자리에서 고치고, 빠진 훅만 뒤에 더한다.
    const old = structuredClone(mixed);
    old.PostToolUse[3].hooks[0].command = 'node "/old/hooks/push-worktree-cleanup.mjs" post';
    old.PostToolUse.splice(1, 1);
    write(old);
    install();
    const [first, missing, ...rest] = mixed.PostToolUse;
    assert.deepEqual(read(), { ...mixed, PostToolUse: [first, ...rest, missing] });
  } finally { removeTempDir(home); }
});

test("섞인 묶음의 다른 훅은 남기고, 겹치거나 더는 쓰지 않는 우리 훅은 뺀다", () => {
  const nameOf = hookNameIn(["jev/a.mjs", "a.mjs", "b.mjs"]);
  assert.deepEqual(["node \"C:\\x\\jev\\a.mjs\"", "node /y/a.mjs", "node /y/ba.mjs", undefined].map(nameOf), ["jev/a.mjs", "a.mjs", null, null]);
  const mixed = { matcher: "m", hooks: [{ command: "node /y/b.mjs" }, { command: "node mine.mjs" }] };
  const b = group("node /new/b.mjs");
  assert.deepEqual(placeHooks([mixed, group("node /y/a.mjs"), group("node mine.mjs")], [b], nameOf), [{ matcher: "m", hooks: [{ command: "node mine.mjs" }] }, group("node mine.mjs"), b]);
  assert.deepEqual(placeHooks([group("node /y/b.mjs"), group("node mine.mjs"), group("node /z/b.mjs")], [b], nameOf), [b, group("node mine.mjs")]);
  assert.deepEqual(placeHooks([{ type: "command", command: "node /y/b.mjs" }], [{ type: "command", command: "node /new/b.mjs" }], nameOf), [{ type: "command", command: "node /new/b.mjs" }]);
  assert.deepEqual(placeHooks(undefined, [b], nameOf), [b]);
});
