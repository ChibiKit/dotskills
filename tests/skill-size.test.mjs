// SKILL.md 는 스킬을 부를 때마다 통째로 읽힌다. 큰 본문은 references/ 로 나누고 색인만 남겼는지, 색인의 링크가 살아 있는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INDEX_BYTES = 2048, WHOLE_BYTES = 8192;
function directories(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => path.join(dir, entry.name));
}
const skills = directories(path.join(ROOT, "skills"));
for (const plugin of directories(path.join(ROOT, "plugins"))) {
  const nested = path.join(plugin, "skills");
  if (fs.existsSync(nested)) skills.push(...directories(nested));
  const manifest = path.join(plugin, ".claude-plugin", "plugin.json");
  const registered = fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, "utf8")).skills?.includes("./");
  if (registered || fs.existsSync(path.join(plugin, "SKILL.md"))) skills.push(plugin);
}
/** 머리말과 본문을 나눈다. 닫는 --- 가 없으면 본문의 가로줄을 닫는 줄로 잘못 보지 않도록, 머리말은 키와 들여쓴 줄만 받는다. */
function parseSkill(text) {
  const match = /^---\n((?:(?:[\w-]+:|[ \t]+\S).*\n)+)---[ \t]*(?:\n|$)/.exec(text);
  if (!match) return null;
  const body = text.slice(match[0].length);
  return body.split("\n").some(line => line.trim() && !/^\s*#/.test(line)) ? { header: match[1] } : null;
}
const read = (...parts) => fs.readFileSync(path.join(...parts), "utf8").replaceAll("\r\n", "\n");

test("skill frontmatter identifies the directory and describes the skill", () => {
  assert.ok(skills.length);
  for (const dir of skills) {
    assert.ok(fs.lstatSync(path.join(dir, "SKILL.md")).isFile(), dir);
    const { header } = parseSkill(read(dir, "SKILL.md")) ?? assert.fail(`${dir}: 닫는 --- 와 본문이 있어야 합니다`);
    assert.ok(header.split("\n").includes(`name: ${path.basename(dir)}`), dir);
    assert.match(header, /^description: (?!["']{2}$|#|null$|~$)\S.*$/m, dir);
  }
});

test("닫는 --- 가 없거나 본문이 빈 SKILL.md 는 거부한다", () => {
  const header = "---\nname: x\ndescription: y\n";
  assert.ok(parseSkill(header + "---\n\n# X\n\nBody\n"));
  for (const text of [header, header + "\n# X\n\nBody\n", header + "\n# X\n\nBody\n\n---\n\nMore\n", header + "# X\nBody\n---\nMore\n", header + "---", header + "---\n", header + "---\n \n\t\n", header + "---\n\n# X\n"]) assert.equal(parseSkill(text), null, JSON.stringify(text));
});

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
    for (const file of files) for (const [, link] of read(dir, file).matchAll(/\]\((?!https?:|#)([^)#\s]+)(?:#[^)]*)?\)/g)) assert.ok(fs.existsSync(path.join(dir, path.dirname(file), link)), `${path.basename(dir)}/${file} → ${link}`);
  }
  for (const name of ["jev", "modular-build", "project-journal", "parallel-orchestration"]) {
    const index = read(ROOT, "plugins", name, "SKILL.md");
    for (const file of fs.readdirSync(path.join(ROOT, "plugins", name, "references"))) assert.ok(index.includes(`(references/${file})`), `${name}: ${file}`);
  }
});
