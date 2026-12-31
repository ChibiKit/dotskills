import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("unknown commands identify the typo and show a usable next command", () => {
  const result = spawnSync(process.execPath, ["scripts/cli.mjs", "guidd"], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /guidd/);
  assert.match(result.stderr, /dotskills <command>[\s\S]*guide\s+init \| check/);
});
