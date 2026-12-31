// 최신 모델 실사(4관문)와 하루 1회 점검 원칙이 상시 지시문·상세 절차·워커 지시서에 남아 있고, 상시 지시문이 다시 불어나지 않는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { upsertPrinciplesBlock } from "../scripts/lib/master-prompt-install.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replaceAll("\r\n", "\n");
// 상시 지시문은 모든 세션이 매번 읽는다. 넘으면 상한을 올리기 전에 낡은 줄을 먼저 뺀다.
const PRINCIPLES_BYTES = 3500;

test("상시 지시문은 모델을 기억으로 고르지 않고 당일 4관문을 확인하게 하며 상한을 지킨다", () => {
  const block = upsertPrinciplesBlock("");
  const lines = block.split("\n").filter((line) => line.startsWith("- AI/ML models"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /never choose from training memory.*On the day you choose.*official docs.*Hugging Face\/GitHub APIs/);
  assert.match(lines[0], /4 gates: weights\/API really exist · commercial license · hardware\/unit cost · language\/domain fit/);
  assert.match(lines[0], /once a day.*newer generations or price changes/);
  assert.ok(Buffer.byteLength(block) <= PRINCIPLES_BYTES, String(Buffer.byteLength(block)));
});

test("상세 절차에 4관문·사전 제외·비용 비교·하루 1회 점검이 있다", () => {
  const text = read("skills/master-prompt/references/protocol.md");
  const section = text.split("#### choosing ai/ml models: the 4 gates\n")[1]?.split("\n### ")[0];
  assert.ok(section);
  assert.deepEqual([...section.matchAll(/^(\d)\. ([^:]+):/gm)].map(([, n, name]) => `${n} ${name}`),
    ["1 it really exists", "2 commercial license", "3 hardware and unit cost", "4 language and domain fit"]);
  assert.match(section, /on the day you do the work.*official docs.*Hugging Face API.*GitHub API/);
  assert.match(section, /throw out paper-only models and non-commercial licenses first/);
  assert.match(section, /local \(.*\) and cloud \(.*\) side by side in the same unit/);
  assert.match(section, /daily checkpoint:.*newer generation, a price change or a shutdown notice/);
});

test("모델 선정·벤치마크 워커의 지시서는 4관문 실사를 반드시 요구한다", () => {
  const rule = read("plugins/parallel-orchestration/references/briefs.md").split("\n").find((line) => line.includes("조사 당일 기준 4관문 최신 모델 실사"));
  assert.match(rule ?? "", /모델 선정·벤치마크 워커.*반드시.*공식 문서와 Hugging Face·GitHub API.*실존.*라이선스.*단가.*적합성/);
});

test("워커 지시서 규율은 쓰고 있는 모델의 세대와 단가를 하루 1회 점검하게 한다", () => {
  const rule = read("plugins/parallel-orchestration/references/briefs.md").split("\n").find((line) => line.includes("일일 1회"));
  assert.match(rule ?? "", /프로젝트가 쓰는 모델.*일일 1회.*최신 세대.*단가/);
});
