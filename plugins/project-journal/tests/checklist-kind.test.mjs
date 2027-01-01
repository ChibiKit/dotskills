// node --test plugins/project-journal/tests/checklist-kind.test.mjs   (임시 폴더는 CHECKLIST_TMP 또는 OS 임시 폴더)
// ds04 계약 시험(node): `journal checklist add` 는 kind 가 없으면 거절하고, 읽는 쪽은 kind 를 Rust(`engine/src/kind.rs`)와 똑같이 읽는다.
// 공용 골든: engine/tests/golden/checklist_kind.md · checklist_kind.expected.json (Rust 시험 engine/tests/workflow/kind.rs 가 같은 파일을 쓴다).
// 구현 과제는 이 파일을 고칠 수 없다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseChecklist, KINDS, kindOf } from "../scripts/checklist.mjs";

const parent = process.env.CHECKLIST_TMP || process.env.ACCEPT_TMP || os.tmpdir();
fs.mkdirSync(parent, { recursive: true });
const base = fs.mkdtempSync(path.join(parent, "suite-"));
after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
const here = path.dirname(fileURLToPath(import.meta.url));
const journal = path.join(here, "..", "scripts", "journal.mjs");
const golden = name => fs.readFileSync(path.join(here, "..", "..", "..", "engine", "tests", "golden", name), "utf8");

const FIXTURE = [
  "# CHECKLIST — 알파 (2026-11-09)",
  "목표: 시험",
  "갱신: 2026-11-06 18:40",
  "",
  "## 엔진",
  "- [x] E01 RPG 번역 — kind: feature, mode: parallel",
  "- [~] E02 옛 항목 — mode: solo, after: E01",
  "",
].join("\n");

function repo(text = FIXTURE) {
  const dir = fs.mkdtempSync(path.join(base, "pj-kind-"));
  fs.mkdirSync(path.join(dir, ".git")); fs.writeFileSync(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(path.join(dir, "CHECKLIST.md"), text);
  return dir;
}
const run = (dir, args) => spawnSync(process.execPath, [journal, "checklist", ...args], { cwd: dir, encoding: "utf8" });
const bytes = dir => fs.readFileSync(path.join(dir, "CHECKLIST.md"));
const KIND_LIST = "feature|copy|qa|release|desktop|rust|infra|small";
const rows = text => parseChecklist(text).items.map(it => ({ index: it.index, id: it.id, status: it.status, title: it.title, section: it.section, ...kindOf(it) }));

test("add_without_kind_exit1: kind 가 없으면 거절하고 파일은 한 바이트도 안 바뀐다", () => {
  const dir = repo();
  const before = bytes(dir);
  for (const args of [
    ["add", "엔진", "새 항목"],
    ["add", "엔진", "새 항목", "--mode", "solo", "--after", "E01"],
    ["add", "새 섹션", "새 항목", "--id", "Q"],
    ["add", "엔진", "새 항목", "--kind"], // 값이 없음
  ]) {
    const r = run(dir, args);
    assert.equal(r.status, 1, `${args.join(" ")}: ${r.stderr}`);
    assert.equal(r.stdout, "");
    if (args.at(-1) !== "--kind") assert.ok(r.stderr.includes(`거절: kind 가 필요하다 (--kind ${KIND_LIST})`), r.stderr);
    assert.deepEqual(bytes(dir), before);
  }
  // 도움말에 --kind 가 나온다(인자 없이 부르면 사용법, 종료 코드 2).
  const u = run(dir, []);
  assert.equal(u.status, 2);
  assert.ok(u.stderr.includes("--kind"), u.stderr);
  assert.ok(fs.readFileSync(path.join(here, "..", "references", "checklist.md"), "utf8").includes("--kind"), "references/checklist.md 의 checklist add 설명에 --kind");
  assert.deepEqual(fs.readdirSync(dir).sort(), [".git", "CHECKLIST.md"], "잠금·임시 파일이 남지 않는다");
});

test("add_kind_table: 대소문자·공백은 정규화해 저장하고, 여덟 값이 아니면 거절한다", () => {
  const ok = [["feature", "feature"], ["FEATURE", "feature"], ["Copy", "copy"], ["  qa  ", "qa"], ["release", "release"], ["DESKTOP", "desktop"], ["rust", "rust"], ["Infra", "infra"], ["small", "small"]];
  for (const [given, stored] of ok) {
    const dir = repo();
    const r = run(dir, ["add", "엔진", "새 항목", "--kind", given]);
    assert.equal(r.status, 0, `${JSON.stringify(given)}: ${r.stderr}`);
    assert.ok(bytes(dir).toString("utf8").includes(`- [ ] E03 새 항목 — kind: ${stored}\n`), bytes(dir).toString("utf8"));
  }
  const missing = ["", " ", "\t"]; // 비었음 = 없는 것과 같다
  const invalid = ["featur", "features", "feature copy", "feature,copy", "기능", "small\nfeature", "--mode", "kind: feature", "f", "feature2"];
  for (const given of [...missing, ...invalid]) {
    const dir = repo();
    const before = bytes(dir);
    const r = run(dir, ["add", "엔진", "새 항목", "--kind", given]);
    assert.equal(r.status, 1, `${JSON.stringify(given)}: ${r.stdout}`);
    if (missing.includes(given)) assert.ok(r.stderr.includes(`거절: kind 가 필요하다 (--kind ${KIND_LIST})`), r.stderr);
    else assert.ok(r.stderr.includes(`거절: kind 는 ${KIND_LIST} 중 하나: `), `${JSON.stringify(given)} ${r.stderr}`);
    assert.deepEqual(bytes(dir), before);
  }
});

test("add_attr_order_and_roundtrip: 속성 순서는 kind → mode → after 이고 다시 읽으면 같은 kind", () => {
  const dir = repo();
  const r = run(dir, ["add", "엔진", "러스트 엔진", "--kind", "rust", "--mode", "solo", "--after", "E01"]);
  assert.equal(r.status, 0, r.stderr);
  const text = bytes(dir).toString("utf8");
  assert.ok(text.includes("- [ ] E03 러스트 엔진 — kind: rust, mode: solo, after: E01\n"), text);
  assert.equal(kindOf(parseChecklist(text).items.find(i => i.id === "E03")).kind, "rust");
  // 다른 명령(start/done)이 kind 를 지우지 않는다.
  assert.equal(run(dir, ["start", "E03"]).status, 0);
  assert.ok(bytes(dir).toString("utf8").includes("- [~] E03 러스트 엔진 — kind: rust, mode: solo, after: E01\n"));
});

test("kind_of_matches_shared_golden: Rust 와 같은 골든을 같은 결과로 읽는다(LF·CRLF·BOM)", () => {
  assert.deepEqual(KINDS, ["feature", "copy", "qa", "release", "desktop", "rust", "infra", "small"]);
  const md = golden("checklist_kind.md");
  const want = JSON.parse(golden("checklist_kind.expected.json"));
  const p = parseChecklist(md);
  assert.deepEqual({ title: p.title, goal: p.goal, updated: p.updated, bom: p.bom, eol: p.eol }, { title: want.title, goal: want.goal, updated: want.updated, bom: want.bom, eol: want.eol });
  assert.deepEqual(rows(md), want.items);
  for (const variant of [md.replace(/\n/g, "\r\n"), "﻿" + md, "﻿" + md.replace(/\n/g, "\r\n")]) {
    assert.deepEqual(rows(variant).map(({ index, ...r }) => r), want.items.map(({ index, ...r }) => r));
    const q = parseChecklist(variant);
    assert.equal(q.bom, variant.startsWith("﻿"));
    assert.equal(q.eol, variant.includes("\r\n") ? "\r\n" : "\n");
  }
});

test("old_item_reads_small_warns: 옛 항목은 small + kind-missing, 값이 이상하면 small + kind-invalid. 쓰기는 옛 항목을 건드리지 않는다", () => {
  const dir = repo();
  const items = Object.fromEntries(rows(bytes(dir).toString("utf8")).map(r => [r.id, r]));
  assert.deepEqual([items.E01.kind, items.E01.warning], ["feature", null]);
  assert.deepEqual([items.E02.kind, items.E02.warning], ["small", "kind-missing"]);
  const oldLine = "- [~] E02 옛 항목 — mode: solo, after: E01";
  assert.equal(run(dir, ["add", "엔진", "새 항목", "--kind", "qa"]).status, 0);
  const text = bytes(dir).toString("utf8");
  assert.ok(text.includes(oldLine + "\n"), "옛 항목 줄은 그대로");
  const after = Object.fromEntries(rows(text).map(r => [r.id, r]));
  assert.equal(after.E02.warning, "kind-missing");
  assert.equal(after.E03.kind, "qa");
  // 직접 만든 이상한 값.
  const odd = rows("## x\n- [ ] A01 철자 — kind: featur\n- [ ] A02 빈 값 — kind: \n- [ ] A03 대문자 — kind: COPY\n");
  assert.deepEqual(odd.map(r => [r.kind, r.warning]), [["small", "kind-invalid"], ["small", "kind-invalid"], ["copy", null]]);
});

test("RF5_hangul_checklist_add_roundtrip: BOM+CRLF+한글·이모지 체크리스트에 add 해도 다른 바이트는 그대로, 새 줄은 CRLF", () => {
  const text = "﻿" + FIXTURE.replace("E02 옛 항목", "E02 🚀 옛 항목 ✓ 한글").replace(/\n/g, "\r\n");
  const dir = repo(text);
  const r = run(dir, ["add", "엔진", "카피 다듬기 ✨", "--kind", "COPY"]);
  assert.equal(r.status, 0, r.stderr);
  const raw = bytes(dir);
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const out = raw.subarray(3).toString("utf8");
  assert.ok(!/[^\r]\n/.test(out), "모든 줄이 CRLF");
  const expect = text.slice(1)
    .replace(/갱신: [^\r]+/, out.match(/갱신: [^\r]+/)[0])
    .replace("- [~] E02 🚀 옛 항목 ✓ 한글 — mode: solo, after: E01\r\n", "- [~] E02 🚀 옛 항목 ✓ 한글 — mode: solo, after: E01\r\n- [ ] E03 카피 다듬기 ✨ — kind: copy\r\n");
  assert.equal(out, expect);
  const again = rows(out).find(i => i.id === "E03");
  assert.deepEqual([again.title, again.kind, again.warning], ["카피 다듬기 ✨", "copy", null]);
});
