// 최신 결정 우선(--replaces·--by·겹침 후보)과 dm check(대체된 번호·없는 번호), 옛 DB 이관.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { referencedIds, renderConflicts } from "../lib/conflicts.mjs";
import { openStore } from "../lib/store.mjs";

// 이 시험은 한국어 문구를 견준다. 기계의 언어에 기대지 않는다.
process.env.DOTSKILLS_LANG = "ko";

const CLI = fileURLToPath(new URL("../scripts/dm.mjs", import.meta.url));

function fixture(checklist) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dm-replaces-")), db = path.join(cwd, "m.db");
  fs.mkdirSync(path.join(cwd, ".git")); fs.writeFileSync(path.join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.mkdirSync(path.join(cwd, "src"));
  const write = (text) => fs.writeFileSync(path.join(cwd, "CHECKLIST.md"), text);
  if (checklist) write(checklist);
  const raw = (...args) => spawnSync(process.execPath, [CLI, "--db", db, ...args], { cwd, encoding: "utf8", timeout: 20000 });
  const dm = (...args) => { const r = raw(...args); assert.equal(r.status, 0, r.stderr); return /^[[{]/.test(r.stdout) ? JSON.parse(r.stdout) : r.stdout; };
  const decide = (text, ...args) => dm("add", "decision", "--text", text, ...args);
  const correct = (text, ...args) => dm("add", "correction", "--text", text, "--enforce", "none", "시험", ...args);
  return { cwd, db, raw, dm, decide, correct, write };
}

test("결정 A→B→C: 검색과 요약에는 C 만 나오고 사슬 끝은 C 다", () => {
  const { db, dm, decide } = fixture();
  decide("배포서버는 알파로 한다");
  assert.deepEqual(decide("배포서버는 베타로 한다", "--replaces", "1").replaces, { kind: "decision", id: 1 });
  decide("배포서버는 감마로 한다", "--replaces", "#2");
  assert.deepEqual(dm("search", "배포서버").map((hit) => hit.id), [3]);
  const brief = dm("brief");
  assert.ok(brief.includes("감마") && !/알파|베타/.test(brief), brief);
  const store = openStore(db, { readOnly: true });
  try { assert.deepEqual(store.latest({ kind: "decision", id: 1 }), { kind: "decision", id: 3 }); } finally { store.close(); }
});

test("정정이 결정을 대체하면 그 결정은 검색·요약·읽기 관문 자료에서 빠지고, 정정끼리도 대체한다", () => {
  const { db, dm, decide, correct } = fixture();
  decide("취소하면 남은 예약은 돌려준다");
  correct("취소해도 예약은 돌려주지 않는다", "--replaces", "1");
  assert.deepEqual(dm("search", "예약은").map(({ kind, id }) => `${kind}:${id}`), ["correction:1"]);
  const [old] = dm("search", "예약은", "--all", "--kind", "decision");
  assert.deepEqual([old.status, old.superseded_by, old.superseded_by_kind], ["superseded", 1, "correction"]);
  correct("취소 규칙은 약관을 따른다", "--replaces", "correction:1");
  const store = openStore(db, { readOnly: true });
  try {
    assert.deepEqual(store.enforcementRecords().map(({ kind, id }) => `${kind}:${id}`), ["correction:2"]);
    assert.deepEqual(store.latest({ kind: "decision", id: 1 }), { kind: "correction", id: 2 });
  } finally { store.close(); }
  assert.ok(!dm("brief").includes("돌려주지 않는다"));
});

test("--replaces 가 틀리면 아무것도 기록하지 않는다", () => {
  const { raw, dm, decide } = fixture();
  decide("처음 결정"); decide("둘째 결정", "--replaces", "1");
  for (const target of ["1", "99", "correction:1", "abc", "0"]) {
    const r = raw("add", "decision", "--text", "잘못된 대체", "--replaces", target);
    assert.equal(r.status, 1, target);
    assert.match(r.stderr, /대체할 활성|지정해 주세요|양의 정수/, target);
  }
  assert.equal(raw("add", "failure", "--text", "x", "--replaces", "2").status, 2, "failure 는 --replaces 를 받지 않는다");
  assert.equal(dm("search", "결정", "--all").length, 2);
});

test("add 는 겹치는 활성 결정을 최대 3건 알려 주고, --by 로 나중에 이을 수 있다", () => {
  const { dm, raw, decide } = fixture("# 할 일\n\n- [ ] A01 번역 모델 비용 실측 정리\n- [x] A02 번역 모델 비용 실측 완료\n- [ ] A03 번역 모델 비용 확인 — dm: 1\n");
  for (const name of ["알파", "베타", "감마", "델타"]) decide(`번역 모델 기본값은 ${name} 으로 고정한다`);
  decide("커밋 메시지는 영어로 쓴다");
  const added = decide("번역 모델 기본값은 비용 실측 뒤 정한다");
  assert.equal(added.similar.length, 3);
  assert.ok(added.similar.every((item) => item.text.includes("번역 모델")) && !added.similar.some((item) => item.id === added.id));
  assert.match(added.hint, new RegExp(`--by ${added.id}`));
  assert.deepEqual(added.checklist.map((item) => item.id), ["A01"], "끝났거나 번호가 있는 항목은 묻지 않는다");
  assert.equal(decide("전혀 다른 주제").similar, undefined);
  dm("supersede", "--old", "4", "--by", String(added.id));
  assert.equal(dm("search", "델타").length, 0);
  assert.equal(raw("supersede", "--old", "4", "--by", String(added.id)).status, 1, "이미 대체된 결정");
  assert.equal(raw("supersede", "--old", "3", "--by", "3").status, 1);
  assert.equal(raw("supersede", "--old", "3", "--by", "2", "--text", "x").status, 1);
});

test("관련도가 비슷하면 최신 결정이 앞에 온다", () => {
  const { dm, decide } = fixture();
  decide("캐시 보관기간 하루"); decide("캐시 보관기간 이틀"); decide("캐시 보관기간 사흘");
  assert.deepEqual(dm("search", "캐시 보관기간").map((hit) => hit.id), [3, 2, 1]);
});

test("dm check: 끝나지 않은 항목의 대체된 번호와 없는 번호만 알리고, 아무것도 바꾸지 않는다", () => {
  const list = ["# 할 일", "", "- [ ] E01i 사전 구축(dm #1) 기준", "- [~] E02 묶음 — mode: solo, dm: 3+99", "- [x] E03 끝난 일 dm #1", "- [!] E04 정정된 일 dm #4", "- [ ] E05 최신 dm #3", "```", "- [ ] E06 예시 dm #1", "```", ""].join("\n");
  const { cwd, db, dm, decide, correct } = fixture(list);
  assert.equal(dm("check"), "", "DB 가 없으면 조용하다");
  assert.equal(fs.existsSync(db), false);
  decide("가"); decide("나", "--replaces", "1"); decide("다", "--replaces", "2"); decide("라");
  correct("마", "--replaces", "4");
  const before = fs.readFileSync(db);
  const result = dm("check", "--json", "--cwd", path.join(cwd, "src"));
  assert.deepEqual(result.conflicts, [
    { item: "E01i", line: 3, decision: 1, latest: { kind: "decision", id: 3 } },
    { item: "E04", line: 6, decision: 4, latest: { kind: "correction", id: 1 } },
  ]);
  assert.deepEqual(result.invalid, [{ item: "E02", line: 4, decision: 99 }]);
  assert.equal(dm("check").split("\n")[1], "- E01i: dm #1 은 #3 로 대체됨. 최신 결정에 맞춰 항목을 고치고 dm: 3 로 바꾸십시오.");
  assert.ok(before.equals(fs.readFileSync(db)));
  assert.equal(fs.readFileSync(path.join(cwd, "CHECKLIST.md"), "utf8"), list);
});

test("참조 표기: 결정 번호로 적은 것만 읽는다", () => {
  assert.deepEqual(referencedIds("dm #171·#172, dm#3 dm: 15+172 DM #7"), [171, 172, 3, 15, 7]);
  assert.deepEqual(referencedIds("이슈 #12, dm #5, 3건, admin #8, dm 정정 #9, gdm: 4"), [5]);
});

test("훅에 싣는 충돌 글은 3건·400바이트를 넘지 않고 나머지를 건수로 알린다", () => {
  const conflicts = Array.from({ length: 9 }, (_, i) => ({ item: `E0${i}`, decision: i + 1, latest: { kind: "decision", id: 100 + i } }));
  const text = renderConflicts({ conflicts, invalid: [] }, { maxItems: 3, maxBytes: 400 });
  assert.ok(Buffer.byteLength(text) <= 400 && text.startsWith("## 결정 충돌\n- E00"), text);
  assert.match(text, /외 [678]건/);
});

test("활성 정정에 연결한 파일이 없어지면 dm check 가 알린다", () => {
  const { cwd, dm } = fixture(), guard = path.join(cwd, "guard mjs dir");
  fs.mkdirSync(guard);
  fs.writeFileSync(path.join(guard, "g.mjs"), "x");
  dm("add", "correction", "--text", "장치 연결", "--enforce", path.join(guard, "g.mjs"));
  assert.equal(dm("check"), "");
  fs.rmSync(guard, { recursive: true });
  assert.match(dm("check"), /없어진 장치[\s\S]*정정 #1/);
});

/** 열을 더하기 전 판이 만든 DB. */
function oldDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE decisions (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, text TEXT NOT NULL, quote TEXT, scope TEXT, project TEXT, source_agent TEXT, status TEXT NOT NULL DEFAULT 'active', supersedes_id INTEGER, superseded_by INTEGER, ref TEXT);
    CREATE TABLE corrections (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, text TEXT NOT NULL, quote TEXT, ref TEXT, project TEXT, source_agent TEXT);
    CREATE TABLE pending (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, job_id TEXT, command TEXT NOT NULL, pid INTEGER, notify TEXT, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', opened_at TEXT NOT NULL, closed_at TEXT);
    CREATE VIRTUAL TABLE memory_fts USING fts5(kind UNINDEXED, record_id UNINDEXED, text, quote, scope, ref, tokenize='trigram');
    INSERT INTO decisions(ts,text,status,superseded_by) VALUES('2026-11-01','옛 결정 하나','superseded',2),('2026-11-02','옛 결정 둘','active',NULL);
    INSERT INTO corrections(ts,text) VALUES('2026-11-03','옛 정정 하나');
    INSERT INTO memory_fts VALUES('decision',1,'옛 결정 하나',NULL,NULL,NULL),('decision',2,'옛 결정 둘',NULL,NULL,NULL),('correction',1,'옛 정정 하나',NULL,NULL,NULL);`);
  db.close();
}

test("옛 DB: 읽기 전용 명령은 바꾸지 않고, 첫 기록 때 사본을 남긴 뒤 열만 더한다", () => {
  const { db, dm, correct } = fixture();
  oldDatabase(db);
  const columns = () => { const open = new DatabaseSync(db, { readOnly: true }); try { return open.prepare("PRAGMA table_info(corrections)").all().map((item) => item.name); } finally { open.close(); } };
  assert.ok(dm("brief").includes("옛 정정 하나"));
  assert.equal(dm("search", "정정 하나").length, 1);
  assert.equal(columns().includes("status"), false);
  correct("새 정정", "--replaces", "correction:1");
  assert.ok(columns().includes("status"));
  assert.deepEqual(dm("search", "정정").map((hit) => hit.text), ["새 정정"]);
  assert.deepEqual(dm("search", "결정", "--all").map((hit) => hit.text).sort(), ["옛 결정 둘", "옛 결정 하나"].sort());
  const copy = new DatabaseSync(`${db}.before-replaces.bak`, { readOnly: true });
  try { assert.equal(copy.prepare("SELECT text FROM corrections").all().length, 1); } finally { copy.close(); }
});

test("옛 DB 를 여러 프로세스가 함께 처음 열어도 모두 기록된다", async () => {
  const { cwd, db, dm } = fixture();
  oldDatabase(db);
  const codes = await Promise.all(Array.from({ length: 6 }, (_, i) => new Promise((resolve) => spawn(process.execPath, [CLI, "--db", db, "add", "decision", "--text", `동시기록 ${i}`], { cwd, stdio: "ignore" }).on("close", resolve))));
  assert.deepEqual(codes, [0, 0, 0, 0, 0, 0]);
  assert.equal(dm("search", "동시기록").length, 6);
  assert.deepEqual(fs.readdirSync(cwd).filter((name) => name.endsWith(".tmp")), []);
});
