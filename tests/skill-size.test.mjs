// SKILL.md 는 스킬을 부를 때마다 통째로 읽힌다. 큰 본문은 references/ 로 나누고 색인만 남겼는지, 색인의 링크가 살아 있는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INDEX_BYTES = 2048, WHOLE_BYTES = 8192;
const skills = ["plugins", "skills"].flatMap((base) => fs.readdirSync(path.join(ROOT, base)).map((name) => path.join(ROOT, base, name))).filter((dir) => fs.existsSync(path.join(dir, "SKILL.md")));
const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8").replaceAll("\r\n", "\n");

test("SKILL.md 는 8KB 를 넘지 않고, 나눈 것의 색인은 2KB 이하다", () => {
  for (const dir of skills) assert.ok(Buffer.byteLength(read(dir, "SKILL.md")) <= WHOLE_BYTES, `${path.basename(dir)}: references/ 로 나누십시오`);
  for (const name of ["plugins/jev", "plugins/modular-build", "plugins/project-journal", "plugins/parallel-orchestration", "skills/master-prompt", "skills/impeccable"]) {
    const text = read(ROOT, name, "SKILL.md");
    assert.ok(Buffer.byteLength(text) <= INDEX_BYTES, `${name}: ${Buffer.byteLength(text)}`);
    assert.match(text, /^---\nname: [\w-]+\ndescription: .+\n/, name);
  }
});

test("색인과 참고 파일의 상대 링크가 모두 있고, 나눈 참고 파일은 색인에서 바로 갈 수 있다", () => {
  for (const dir of skills) {
    const folder = ["references", "reference"].map((name) => path.join(dir, name)).find((item) => fs.existsSync(item));
    const files = ["SKILL.md", ...(folder ? fs.readdirSync(folder).filter((name) => name.endsWith(".md")).map((name) => path.join(path.basename(folder), name)) : [])];
    for (const file of files) for (const [, link] of read(dir, file).matchAll(/\]\((?!https?:|#)([^)#\s]+\.md)(?:#[^)]*)?\)/g)) assert.ok(fs.existsSync(path.join(dir, path.dirname(file), link)), `${path.basename(dir)}/${file} → ${link}`);
  }
  for (const name of ["jev", "modular-build", "project-journal", "parallel-orchestration"]) {
    const index = read(ROOT, "plugins", name, "SKILL.md");
    for (const file of fs.readdirSync(path.join(ROOT, "plugins", name, "references"))) assert.ok(index.includes(`(references/${file})`), `${name}: ${file}`);
  }
});
