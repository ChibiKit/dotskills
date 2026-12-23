#!/usr/bin/env node
/**
 * privacy-gate — 공개 허용 목록의 파일에 개인정보·비공개 이름·시크릿이 0건인지 확인한다.
 *
 *   node scripts/privacy-gate.mjs                    허용 목록 검사(적중이 있으면 종료 1)
 *   node scripts/privacy-gate.mjs --require-terms    비공개 이름 목록이 없으면 실패(릴리스·공개 직전용)
 *   node scripts/privacy-gate.mjs --history          공개 저장소의 모든 커밋 작성자·메시지·태그까지 검사
 *   node scripts/privacy-gate.mjs --export <폴더>     검사를 통과하면 빈 폴더에 공개판을 만든다
 *
 * 적중한 값은 출력하지 않는다. 파일:줄 과 규칙 ID 만 적는다.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { repoScanner } from "./lib/privacy-scan.mjs";
import { publicFiles, readPublicPaths } from "./lib/public-manifest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const at = args.indexOf("--export"), target = at < 0 ? null : args[at + 1];
const flags = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
if ((at >= 0 && !target) || flags.some((flag) => !["--require-terms", "--history"].includes(flag))) {
  console.error("사용법: node scripts/privacy-gate.mjs [--require-terms] [--history] [--export <빈 폴더>]");
  process.exit(2);
}

const { scan, terms, errors } = repoScanner(ROOT);
if (errors.length) console.error(`사용자 설정을 읽지 못해 privacy 항목을 쓰지 않습니다: ${errors.join("; ")}`);
if (!terms.length) {
  console.error("비공개 이름 목록이 없습니다. 일반 형식만 검사합니다(PRIVACY_DENY_TERMS 로 지정할 수 있습니다).");
  if (flags.includes("--require-terms")) process.exit(1);
}
const files = publicFiles(ROOT, readPublicPaths(ROOT));
const hits = files.flatMap(({ file, data }) => scan(file, data));

if (flags.includes("--history")) {
  const git = (...argv) => execFileSync("git", ["-C", ROOT, ...argv], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  for (const commit of git("log", "--all", "--format=%H%x1f%an <%ae>%n%cn <%ce>%n%B%x1e").split("\x1e")) {
    const [id, text] = commit.trim().split("\x1f");
    if (text) hits.push(...scan(`commit ${id.slice(0, 12)}`, text));
  }
  hits.push(...scan("refs", git("for-each-ref", "--format=%(refname) %(contents)")));
}

for (const { file, line, rule } of hits) console.log(`${file}:${line}  ${rule}`);
console.log(`프라이버시 게이트: 파일 ${files.length}개, 이름 규칙 ${terms.length}개, 적중 ${hits.length}건`);
if (hits.length) process.exit(1);

if (target) {
  const out = path.resolve(target);
  if (fs.existsSync(out) && fs.readdirSync(out).length) { console.error(`빈 폴더가 아닙니다: ${out}`); process.exit(1); }
  for (const { file, data } of files) {
    const to = path.join(out, ...file.split("/"));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, data);
  }
  console.log(`공개판을 만들었습니다: ${out}`);
}
