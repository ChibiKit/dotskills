// checkDecisions 의 결과 캐시: 바뀐 것이 없으면 다시 계산하지 않고, 답이 달라질 수 있는 일이 하나라도 있으면 다시 계산한다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { checkDecisions } from "../lib/conflicts.mjs";
import { openStore } from "../lib/store.mjs";
import { withReceipt } from "../lib/receipts.mjs";

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), "dm-check-")), saved = process.env.DOTSKILLS_HOME;
after(() => {
  if (saved === undefined) delete process.env.DOTSKILLS_HOME; else process.env.DOTSKILLS_HOME = saved;
  fs.rmSync(BASE, { recursive: true, force: true });
});

let n = 0;
function fixture() {
  const base = path.join(BASE, String(++n)), cwd = path.join(base, "repo"), checklist = path.join(cwd, "CHECKLIST.md");
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true }); fs.writeFileSync(path.join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
  process.env.DOTSKILLS_HOME = path.join(base, "dot");
  const store = openStore(path.join(base, "d.db"));
  let looked = 0;
  const counting = { ...store, latest: (target) => { looked++; return store.latest(target); } };
  /** 결과와, 결정 DB 를 뒤져 계산했는지. */
  const check = (options) => { looked = 0; const result = checkDecisions(counting, cwd, options); return { result, computed: looked > 0 }; };
  // 방금 고친 파일은 캐시하지 않으므로 조금 지난 것으로 만든다.
  const edit = (text, ago = 5000) => { fs.writeFileSync(checklist, text); const at = new Date(Date.now() - ago); fs.utimesSync(checklist, at, at); };
  const decide = (text) => store.add("decision", { text }).id;
  const cached = () => { const dir = path.join(process.env.DOTSKILLS_HOME, "state", "decision-memory", "checks"); return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => path.join(dir, name)) : []; };
  return { base, cwd, checklist, store, check, edit, decide, cached };
}
const ids = ({ conflicts, invalid }) => [conflicts.map((item) => `${item.decision}>${item.latest.id}`), invalid.map((item) => item.decision)];

test("바뀐 것이 없으면 두 번째부터는 계산하지 않고 같은 답을 낸다", () => {
  const { check, edit, decide, store, cached } = fixture();
  decide("서버는 알파다"); store.supersede("1", { text: "서버는 베타다" });
  edit("- [ ] A01 서버 dm #1\n- [ ] A02 없는 번호 dm #9\n");
  const first = check(), second = check();
  assert.deepEqual([first.computed, second.computed], [true, false]);
  assert.deepEqual(second.result, first.result);
  assert.deepEqual(ids(second.result), [["1>2"], [9]]);
  assert.equal(cached().length, 1);
  assert.equal(check({ fresh: true }).computed, true, "사람이 부르는 dm check 는 언제나 다시 계산한다");
  store.close();
});

test("체크리스트를 고치거나 지우면 다시 계산한다", () => {
  const { check, edit, decide, checklist, store } = fixture();
  decide("하나"); decide("둘");
  edit("- [ ] A01 일 dm #1\n");
  check();
  edit("- [ ] A01 일 dm #7\n", 4000);
  assert.deepEqual(ids(check().result), [[], [7]], "시각이 바뀌면 크기가 같아도 다시 본다");
  const at = fs.statSync(checklist).mtime;
  fs.writeFileSync(checklist, "- [ ] A01 일 dm #7·#8\n"); fs.utimesSync(checklist, at, at);
  assert.deepEqual(ids(check().result), [[], [7, 8]], "시각을 되돌려도 크기가 다르면 다시 본다");
  fs.rmSync(checklist);
  assert.deepEqual(ids(check().result), [[], []]);
  store.close();
});

test("새 결정, 새 정정, 번호가 늘지 않는 연결도 모두 답을 바꾼다", () => {
  const { check, edit, decide, store } = fixture();
  decide("하나"); decide("둘"); decide("셋");
  edit("- [ ] A01 일 dm #1·#3·#4\n");
  assert.deepEqual(ids(check().result), [[], [4]]);
  decide("넷");
  assert.deepEqual(ids(check().result), [[], []], "없던 번호가 생겼다");
  store.link({ kind: "decision", id: 1 }, { kind: "decision", id: 2 });
  assert.deepEqual(ids(check().result), [["1>2"], []], "dm link 는 새 번호 없이 상태만 바꾼다");
  store.add("correction", { text: "셋은 틀렸다", replaces: { kind: "decision", id: 3 } });
  assert.deepEqual(ids(check().result), [["1>2", "3>1"], []]);
  assert.equal(check().computed, false);
  store.close();
});

test("DB 를 직접 고쳐 중간 결정을 지우거나 건수가 같게 바꿔도 옛 답을 내지 않는다", () => {
  const { base, check, edit, decide, store } = fixture();
  const sql = (text) => { const db = new DatabaseSync(path.join(base, "d.db")); try { db.exec(text); } finally { db.close(); } };
  for (const text of ["하나", "둘", "셋", "넷", "다섯"]) decide(text);
  store.link({ kind: "decision", id: 1 }, { kind: "decision", id: 4 });
  edit("- [ ] A01 일 dm #1·#2·#3\n");
  assert.deepEqual(ids(check().result), [["1>4"], []]);
  assert.equal(check().computed, false);
  sql("DELETE FROM decisions WHERE id = 2");
  assert.deepEqual(ids(check().result), [["1>4"], [2]], "가장 큰 번호가 그대로여도 다시 본다");
  sql("UPDATE decisions SET superseded_by = 5 WHERE id = 1");
  assert.deepEqual(ids(check().result), [["1>5"], [2]], "대체된 건수가 같아도 다시 본다");
  sql("UPDATE decisions SET status = 'active' WHERE id = 1; UPDATE decisions SET status = 'superseded', superseded_by = 5 WHERE id = 3");
  assert.deepEqual(ids(check().result), [["3>5"], [2]]);
  // 지운 개수와 번호의 합까지 같게 만든다.
  sql("INSERT INTO decisions(id, ts, text) VALUES (2, 't', '둘'), (6, 't', '여섯'), (9, 't', '아홉'); DELETE FROM decisions WHERE id = 6");
  assert.deepEqual(ids(check().result), [["3>5"], []]);
  sql("INSERT INTO decisions(id, ts, text) VALUES (6, 't', '여섯'); DELETE FROM decisions WHERE id IN (2, 4)");
  assert.deepEqual(ids(check().result), [["3>5"], [2]]);
  assert.equal(check().computed, false);
  store.close();
});

test("방금 고친 체크리스트와 망가진 캐시는 믿지 않고, 캐시를 쓰지 못해도 답은 낸다", () => {
  const { check, edit, decide, cached, store } = fixture();
  decide("하나");
  edit("- [ ] A01 일 dm #5\n", 0);
  check();
  assert.deepEqual(cached(), [], "같은 시각에 또 고쳐질 수 있다");
  edit("- [ ] A01 일 dm #5\n");
  check();
  const [file] = cached();
  for (const broken of ["", "{", "null", "[]", JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), conflicts: 1 })]) {
    fs.writeFileSync(file, broken);
    assert.deepEqual(ids(check().result), [[], [5]], broken);
  }
  assert.equal(check().computed, false, "다시 계산한 답으로 고쳐 쓴다");
  fs.rmSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(path.dirname(file), "폴더가 아니다");
  assert.deepEqual(ids(check().result), [[], [5]]);
  store.close();
});

test("저장소와 DB 가 다르면 캐시도 따로다", () => {
  const a = fixture(), dot = process.env.DOTSKILLS_HOME;
  a.decide("하나"); a.edit("- [ ] A01 일 dm #2\n"); a.check();
  const b = fixture();
  process.env.DOTSKILLS_HOME = dot;
  b.decide("하나"); b.edit("- [ ] A01 일 dm #3\n");
  assert.deepEqual(ids(b.check().result), [[], [3]]);
  assert.deepEqual(ids(a.check().result), [[], [2]]);
  assert.equal(a.cached().length, 2);
  a.store.close(); b.store.close();
});

test("추가·본문 수정·스코프·승격·대체·삭제 뒤에는 옛 캐시가 한 번도 맞지 않는다", () => {
  const { base, check, edit, decide, store } = fixture();
  const sql = (text) => { const db = new DatabaseSync(path.join(base, "d.db")); try { db.exec(text); } finally { db.close(); } };
  decide("하나"); decide("둘"); store.add("correction", { text: "정정" });
  edit("- [ ] A01 일 dm #1\n");
  check();
  const decision = { kind: "decision", id: 1 }, correction = { kind: "correction", id: 1 };
  const changes = {
    "결정 추가": () => decide("셋"), "정정 추가": () => store.add("correction", { text: "정정 둘" }),
    "결정 본문": () => sql("UPDATE decisions SET text = '하나!' WHERE id = 1"), "정정 본문": () => sql("UPDATE corrections SET text = '정정!' WHERE id = 1"),
    "결정 승격": () => store.regrade(decision, { grade: "critical" }), "정정 승격": () => store.regrade(correction, { grade: "security" }),
    "스코프": () => store.regrade(decision, { grade: "critical", scope: "src/" }), "강등": () => store.regrade(decision, { grade: "normal" }),
    "대체": () => store.link(decision, { kind: "decision", id: 2 }), "정정 삭제": () => sql("DELETE FROM corrections WHERE id = 1"), "결정 삭제": () => sql("DELETE FROM decisions WHERE id = 3"),
  };
  const stale = Object.entries(changes).filter(([, change]) => {
    assert.equal(check().computed, false, "바꾸기 전에는 캐시가 맞는다");
    change();
    return !check().computed;
  }).map(([name]) => name);
  assert.deepEqual(stale, []);
  store.close();
});

test("막은 기록의 영수증은 쓰는 동안 오래된 파일로 보이지 않는다", () => {
  const { cwd, store } = fixture();
  store.close();
  withReceipt(cwd, "s", [], () => ({ denied: ["k"] }));
  const dir = path.join(process.env.DOTSKILLS_HOME, "state", "decision-read"), project = fs.readdirSync(dir)[0], file = path.join(dir, project, fs.readdirSync(path.join(dir, project))[0]);
  const old = new Date(Date.now() - 3 * 86_400_000);
  fs.utimesSync(file, old, old);
  withReceipt(cwd, "s", [], (denied) => { assert.deepEqual([...denied], ["k"]); return {}; });
  assert.ok(Date.now() - fs.statSync(file).mtimeMs < 60_000, "쓰고 있는 세션의 영수증이 청소되면 같은 기록으로 또 막게 된다");
});
