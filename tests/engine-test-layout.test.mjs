// 엔진 통합 시험은 영역별 크레이트 여섯 개로만 링크한다. 새 파일이 크레이트를 늘리거나, mod 로 적히지 않아 조용히 안 도는 일을 막는다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("../engine/tests/", import.meta.url));
const MAX_CRATES = 6;
const read = (file) => fs.readFileSync(file, "utf8");
const crates = fs.readdirSync(DIR).filter((name) => fs.existsSync(path.join(DIR, name, "main.rs")));

test("통합 시험 크레이트는 여섯 개를 넘지 않는다", () => {
  assert.deepEqual(fs.readdirSync(DIR).filter((name) => name.endsWith(".rs")), [], "engine/tests 바로 아래의 .rs 는 저마다 크레이트가 된다. 영역 폴더로 옮긴다");
  assert.ok(crates.length <= MAX_CRATES, crates.join(", "));
});

test("영역 폴더의 모든 파일이 mod 로 이어져 있다", () => {
  const reached = new Set();
  const visit = (file) => {
    if (reached.has(file)) return;
    reached.add(file);
    const root = ["main.rs", "mod.rs"].includes(path.basename(file)) ? path.dirname(file) : file.slice(0, -3);
    for (const [, custom, name] of read(file).matchAll(/^(?:#\[path = "([^"]+)"\]\r?\n)?mod (\w+);/gm)) {
      const found = (custom ? [path.join(path.dirname(file), custom)] : [path.join(root, `${name}.rs`), path.join(root, name, "mod.rs")]).find((item) => fs.existsSync(item));
      assert.ok(found, `${file}: mod ${name}`);
      visit(path.normalize(found));
    }
  };
  for (const name of crates) visit(path.join(DIR, name, "main.rs"));
  const all = fs.readdirSync(DIR, { recursive: true }).filter((name) => name.endsWith(".rs")).map((name) => path.join(DIR, name));
  assert.deepEqual(all.filter((file) => !reached.has(file)), []);
});
