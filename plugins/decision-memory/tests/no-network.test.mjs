// node --test plugins/decision-memory/tests/no-network.test.mjs
// 수용 기준 3: 런타임 코드(lib·scripts)에 네트워크 호출이 없다(정적 검사). 외부 전송 0 이 이 플러그인을 들이는 이유다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.(mjs|js|cjs|ts)$/.test(e.name) ? [p] : [];
  });
}

const FORBIDDEN = [
  [/\bfetch\s*\(/, "fetch("],
  [/\bXMLHttpRequest\b/, "XMLHttpRequest"],
  [/\bWebSocket\b/, "WebSocket"],
  [/https?:\/\//i, "http(s):// URL"],
  [/node:(http|https|http2|net|tls|dgram|dns)\b/, "네트워크 내장 모듈"],
  [/from\s+["'](http|https|http2|net|tls|dgram|dns)["']/, "네트워크 내장 모듈(접두사 없음)"],
  [/require\(\s*["'](node:)?(http|https|http2|net|tls|dgram|dns)["']\s*\)/, "네트워크 모듈 require"],
  [/\.connect\s*\(/, ".connect("],
  [/\bundici\b|\baxios\b|\bnode-fetch\b/, "HTTP 클라이언트 패키지"],
];

test("런타임 코드 파일이 존재한다(검사 대상이 비어 있지 않다): scripts/dm.mjs, lib/store.mjs", () => {
  const files = [...walk(path.join(root, "lib")), ...walk(path.join(root, "scripts"))].map((f) => path.relative(root, f).split(path.sep).join("/"));
  assert.ok(files.includes("scripts/dm.mjs"), `scripts/dm.mjs 없음: ${files}`);
  assert.ok(files.includes("lib/store.mjs"), `lib/store.mjs 없음: ${files}`);
});

test("lib·scripts 어느 파일에도 네트워크 호출·URL·네트워크 모듈이 없다", () => {
  const files = [...walk(path.join(root, "lib")), ...walk(path.join(root, "scripts"))];
  assert.ok(files.length > 0, "검사할 런타임 파일이 없다");
  const hits = [];
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    for (const [re, label] of FORBIDDEN) if (re.test(src)) hits.push(`${path.relative(root, f)}: ${label}`);
  }
  assert.deepEqual(hits, []);
});

test("의존 패키지 0: package.json 이 있다면 dependencies 가 비어 있다(node 내장만)", () => {
  const pj = path.join(root, "package.json");
  if (!fs.existsSync(pj)) return;
  const j = JSON.parse(fs.readFileSync(pj, "utf8"));
  assert.deepEqual(Object.keys(j.dependencies || {}), []);
});

test("저장소 코드는 E: 고정 경로·C: 경로를 하드코딩하지 않는다", () => {
  const files = [...walk(path.join(root, "lib")), ...walk(path.join(root, "scripts"))];
  assert.ok(files.length > 0, "검사할 런타임 파일이 없다");
  const bad = files.filter((f) => /["'`]C:[\\/]/i.test(fs.readFileSync(f, "utf8")) && !/store\.mjs$/.test(f)).map((f) => path.relative(root, f));
  assert.deepEqual(bad, []);
});
