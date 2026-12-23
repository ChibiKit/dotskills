// 보조 워크트리 정리(worktree-safety.mjs)와 tmp-clean(엔진)이 같은 영구 제외 목록을 쓰는지 대조한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DEFAULT_EXCLUDES } from "../scripts/worktree-safety.mjs";

test("영구 제외 목록이 엔진 tmp-clean 과 같다", () => {
  const rust = fs.readFileSync(new URL("../engine/src/tmpclean/config.rs", import.meta.url), "utf8");
  const list = rust.match(/const WORKTREE_EXCLUDES: \[&str; \d+\] = \[([^\]]*)\]/);
  assert.ok(list, "config.rs 에서 WORKTREE_EXCLUDES 를 찾지 못했다");
  assert.deepEqual([...list[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]), DEFAULT_EXCLUDES);
});
