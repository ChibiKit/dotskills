import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { renderBrief } from "../lib/brief.mjs";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const CLI = fileURLToPath(new URL("../scripts/dm.mjs", import.meta.url));
const BASE = os.tmpdir();
const PROJECT = "reorg-stop-dmem";
const QUERY = "배포대상";
const DECISION = "배포대상은 개발서버로 지정";
const DECISION_HEADING = "### 이미 정한 결정";
const CORRECTION_HEADING = /^### [^\n]*정정[^\n]*$/m;
const bytes = text => Buffer.byteLength(text, "utf8");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(BASE, "reorg-stop-dmem-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, DOTSKILLS_HOME: path.join(dir, "dotskills") };
  delete env.DM_DB;
  return { dir, env, db: path.join(env.DOTSKILLS_HOME, "decision-memory", `${PROJECT}.db`) };
}

function dm({ dir, env }, args, extraEnv) {
  const result = spawnSync(process.execPath, [CLI, "--project", PROJECT, ...args], {
    cwd: dir, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 15000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function add(f, kind, text, extra = []) {
  const link = kind === "correction" ? ["--enforce", CLI] : [];
  return JSON.parse(dm(f, ["add", kind, "--text", text, ...link, ...extra]));
}

function correctionSection(out) {
  assert.match(out, CORRECTION_HEADING);
  return out.slice(out.search(CORRECTION_HEADING)).split(/\n(?=### |검색: )/, 1)[0].trimEnd();
}

test("P2: brief는 활성 결정 앞에 정정 절을 두고 최신 정정부터 표시한다", t => {
  const f = fixture(t);
  add(f, "decision", DECISION);
  const older = "설정 기록에서 접속 경로 수정";
  const newer = "오류 기록에서 상태 코드 수정";
  add(f, "correction", older);
  add(f, "correction", newer);

  const out = dm(f, ["brief"]);
  const corrections = correctionSection(out);
  const decisionHeading = out.indexOf(DECISION_HEADING);
  assert.ok(decisionHeading > out.search(CORRECTION_HEADING), out);
  assert.ok(out.slice(decisionHeading).includes(DECISION), out);
  assert.ok(corrections.includes(newer) && corrections.includes(older), out);
  assert.ok(corrections.indexOf(newer) < corrections.indexOf(older), out);
});

test("P2: 정정이 없으면 brief는 대기와 결정의 번호·한 줄 요약만 정해진 모양으로 낸다", t => {
  const f = fixture(t);
  add(f, "decision", DECISION, ["--scope", "서버운영"]);
  const command = "node gate.mjs";
  add(f, "pending", "검수 대기", ["--command", command, "--pid", "4242", "--notify", "claude:fixture"]);
  const [pending] = JSON.parse(dm(f, ["list-pending"]));
  const [decision] = JSON.parse(dm(f, ["search", QUERY]));
  const expected = [
    "## 결정 기억 (decision-memory)",
    "### 대기 중",
    `- #${pending.id} ${command} (pid 4242, 알림 claude:fixture, ${pending.opened_at.slice(0, 10)})`,
    DECISION_HEADING,
    `- #${decision.id} ${decision.ts.slice(0, 10)} [서버운영] ${DECISION}`,
    `검색: node "${CLI}" search "<질의>" (번호로 전문 보기: show <번호>)`,
    "총 1건(결정 1·정정 0) 중 1건 표시",
  ].join("\n");
  const out = dm(f, ["brief"]);
  assert.ok(out.includes(DECISION), out);
  assert.doesNotMatch(out, CORRECTION_HEADING);
  assert.deepEqual(Buffer.from(out, "utf8"), Buffer.from(expected, "utf8"));
});

test("P2: 정정만 있으면 결정에 바이트를 남겨 두지 않고 정정을 표시한다", t => {
  const f = fixture(t);
  const limit = 600;
  const corrections = ["접속 경로", "실패 원인", "배포 설정"].map(label =>
    `${label} 수정. ${"변경 기록 확인과 검수 ".repeat(2).trimEnd()}`);
  for (const text of corrections) add(f, "correction", text, ["--grade", "normal"]);

  const out = dm(f, ["brief", "--max-bytes", String(limit)]);
  const section = correctionSection(out);
  assert.doesNotMatch(out, /^### (?![^\n]*정정)[^\n]+$/m);
  for (const text of corrections) assert.ok(section.includes(text), out);
  assert.ok(section.indexOf(corrections[2]) < section.indexOf(corrections[0]), out);
  assert.ok(bytes(section) > limit / 2, `정정 절 ${bytes(section)}바이트`);
  // 검색 안내 줄은 dm.mjs 경로가 짧을 때만 실린다. 저장소를 어디에 두어도 결과가 같아야 한다.
  const records = corrections.map((text, i) => ({ id: i + 1, ts: "2026-01-01T00:00:00.000Z", kind: "correction", text }));
  for (let length = 1; length <= limit; length++) {
    const brief = renderBrief({ records, maxBytes: limit, dmPath: "x".repeat(length) });
    assert.ok(corrections.every(text => brief.includes(text)) && bytes(brief) <= limit, `경로 ${length}자: ${brief}`);
  }
  assert.ok(bytes(out) <= limit, `상한 ${limit}바이트, 출력 ${bytes(out)}바이트`);
  assert.ok(!out.includes("\uFFFD"));
});

for (const [limit, flags] of [[2048, []], [600, ["--max-bytes", "600"]]]) {
  test(`P2: 결정과 정정이 많아도 ${limit}바이트 상한의 절반 안에 최신 정정을 먼저 싣는다`, t => {
    const f = fixture(t);
    for (let i = 1; i <= 12; i++) add(f, "decision", `배포 결정 ${i}번 ${"실행 순서와 확인 방법 ".repeat(30)}`);
    // 글이 거의 같으면 반복 위반으로 앞에 온다. 여기서는 등급이 같을 때의 순서를 본다.
    for (let i = 1; i <= 8; i++) add(f, "correction", `기존 기록 ${i}번 ${"실행 조건과 실패 원인 ".repeat(30)}`, ["--grade", "normal"]);
    const newest = "가장 최근에는 배포 설정을 수정함";
    add(f, "correction", newest);

    const out = dm(f, ["brief", ...flags]);
    const section = correctionSection(out);
    const decisionHeading = out.indexOf(DECISION_HEADING);
    assert.ok(decisionHeading > out.search(CORRECTION_HEADING), out);
    assert.match(out.slice(decisionHeading), /^- .*배포 결정 \d+번/m);
    assert.ok(section.includes(newest), out);
    assert.ok(bytes(section) <= limit / 2, `정정 절 ${bytes(section)}바이트`);
    assert.ok(bytes(out) <= limit, `상한 ${limit}바이트, 출력 ${bytes(out)}바이트`);
    assert.ok(!out.includes("\uFFFD"));
  });
}

test("P2: 아주 긴 정정 하나도 상한 안에서 잘린 한 줄로 표시한다", t => {
  const f = fixture(t);
  const limit = 240;
  add(f, "decision", DECISION);
  const start = "배포 설정 수정";
  const end = "기록의 마지막 문구";
  add(f, "correction", `${start} ${"세부 조건과 조치 내용 ".repeat(80)}${end}`);

  const out = dm(f, ["brief", "--max-bytes", String(limit)]);
  const section = correctionSection(out);
  const entries = section.split("\n").slice(1);
  assert.equal(entries.length, 1, section);
  assert.ok(entries[0].includes(start) && !entries[0].includes(end), section);
  assert.ok(bytes(section) <= limit / 2, `정정 절 ${bytes(section)}바이트`);
  assert.ok(bytes(out) <= limit, `상한 ${limit}바이트, 출력 ${bytes(out)}바이트`);
  assert.ok(!out.includes("\uFFFD"));
});

const READS = [["search", QUERY], ["list-pending"]];

for (const args of READS) {
  for (const via of ["DM_DB", "DOTSKILLS_HOME"]) {
    test(`B1: ${args[0]}는 ${via}에 DB가 없으면 빈 배열을 내고 파일이나 폴더를 만들지 않는다`, t => {
      const f = fixture(t);
      const db = via === "DM_DB" ? path.join(f.dir, "explicit", "memory.db") : f.db;
      const overrides = via === "DM_DB" ? { DM_DB: db } : {};
      assert.deepEqual(JSON.parse(dm(f, args, overrides)), []);
      assert.deepEqual(fs.readdirSync(f.dir), [], `빈 DB 또는 상위 폴더가 생성되었습니다: ${db}`);
    });
  }

  test(`B1: ${args[0]}는 기존 DB의 저널 모드를 변경하지 않는다`, t => {
    const f = fixture(t);
    add(f, "decision", DECISION);
    const conn = new DatabaseSync(f.db);
    try {
      assert.equal(conn.prepare("PRAGMA journal_mode=DELETE").get().journal_mode, "delete");
    } finally {
      conn.close();
    }
    const before = fs.readFileSync(f.db);
    const rows = JSON.parse(dm(f, args));
    assert.deepEqual(rows.map(row => row.text), args[0] === "search" ? [DECISION] : []);
    const after = new DatabaseSync(f.db, { readOnly: true });
    try {
      assert.equal(after.prepare("PRAGMA journal_mode").get().journal_mode, "delete");
    } finally {
      after.close();
    }
    assert.ok(fs.readFileSync(f.db).equals(before), "읽기 후 DB 내용이 달라졌습니다.");
  });
}

test("B2: add는 없던 DB를 만들고 search는 저장한 결정을 그대로 찾는다", t => {
  const f = fixture(t);
  assert.ok(!fs.existsSync(f.db));
  const quote = "배포대상은 개발서버로 해줘";
  const added = add(f, "decision", DECISION, ["--quote", quote, "--scope", "서버운영"]);
  assert.equal(added.kind, "decision");
  assert.ok(fs.statSync(f.db).isFile());

  const rows = JSON.parse(dm(f, ["search", QUERY]));
  assert.equal(rows.length, 1);
  const { kind, id, text, quote: original, scope, status } = rows[0];
  assert.deepEqual({ kind, id, text, original, scope, status }, {
    kind: "decision", id: added.id, text: DECISION, original: quote, scope: "서버운영", status: "active",
  });
  assert.deepEqual(JSON.parse(dm(f, ["search", "일치하지 않는 문구"])), []);
});
