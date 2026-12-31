/** python — 정적 import 와 문자열로 적은 경로를 그래프에 넣고, pytest 가 모으는 시험 파일을 고른다. */
import path from "node:path";
import { PROJECT_DOC, dirOf, join } from "./graph.mjs";
import { utf8 } from "./git.mjs";
import { scanPython } from "./lex.mjs";

const isPython = (file) => /\.pyi?$/.test(file);
export const isPythonTest = (file) => /^(?:test_.*|.*_test)\.py$/.test(path.posix.basename(file));
const NAME = "[\\p{L}\\p{N}\\p{M}_.]+";
const FROM = new RegExp(`(?:^|[;:])[ \\t]*from[ \\t]*(\\.*[ \\t]*(?:${NAME})?)[ \\t]*import\\b[ \\t]*(\\([^)]*\\)|[^\\n;]*)`, "gmu");
const IMPORT = /(?:^|[;:])[ \t]*import[ \t]+([^\n;]+)/gmu;
const DOTTED = new RegExp(`^${NAME}$`, "u");
const names = (text) => text.replace(/[()]/g, " ").split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean);

export function addPython({ graph, files, read, present }) {
  const sources = files.all.filter((file) => isPython(file) && present.has(file));
  const inside = (base) => [".py", ".pyi", "/__init__.py", "/__init__.pyi"].flatMap((end) => files.exact(base + end));
  const anywhere = (tail) => [".py", ".pyi", "/__init__.py", "/__init__.pyi"].flatMap((end) => files.endingWith(tail + end));

  /** 모듈과 그 상위 패키지의 __init__ 을 잇는다. import 하면 상위 패키지도 실행된다. */
  const link = (file, dotted, via = "import") => {
    const parts = dotted.split(".").filter(Boolean);
    let deepest = 0;
    for (let count = 1; count <= parts.length; count++) for (const to of anywhere(parts.slice(0, count).join("/"))) { graph.add(file, to, via); deepest = count; }
    return { found: deepest > 0, complete: deepest === parts.length };
  };

  for (const file of sources) {
    const { code, bare, strings } = scanPython(utf8(read(file)));
    // 줄 이음(\)을 같은 길이의 빈칸으로 바꿔 한 문장으로 본다.
    const flat = bare.replace(/\\\r?\n/g, (end) => " ".repeat(end.length));
    for (let dir = dirOf(file); ; dir = dirOf(dir)) { for (const init of files.exact(join(dir, "__init__.py"))) graph.add(file, init, "package"); if (!dir) break; }
    let known = true;
    for (const [, list] of flat.matchAll(IMPORT)) for (const name of names(list)) { const { found, complete } = link(file, name); if (found && !complete) known = false; }
    for (const [, source, list] of flat.matchAll(FROM)) {
      const from = source.replace(/\s/g, ""), dots = /^\.*/.exec(from)[0].length;
      if (!dots) {
        const { found, complete } = link(file, from);
        if (found && !complete) known = false;
        for (const name of names(list)) for (const to of anywhere(`${from.replaceAll(".", "/")}/${name}`)) graph.add(file, to, "import");
        continue;
      }
      const at = join(dirOf(file), "../".repeat(dots - 1) || "."), base = at === null ? null : join(at, from.slice(dots).replaceAll(".", "/") || ".");
      if (base === null) { known = false; continue; }
      const modules = from.length > dots ? inside(base) : files.exact(join(base, "__init__.py")), members = names(list).flatMap((name) => inside(join(base, name)));
      for (const to of [...modules, ...members]) graph.add(file, to, "import");
      if (!modules.length && !members.length) known = false;
    }
    for (const match of flat.matchAll(/\b(?:import_module|__import__)[ \t]*\(\s*/g)) {
      const literal = /^(["'])([^"'\n]*)\1\s*[,)]/.exec(code.slice(match.index + match[0].length));
      if (!literal || literal[2].startsWith(".")) known = false; else link(file, literal[2]);
    }
    for (const { value: text } of strings) {
      for (const [to, via] of files.mentioned(file, text, { folders: isPythonTest(file) })) if (isPythonTest(file) || text.includes("/") || !PROJECT_DOC.test(to)) graph.add(file, to, via);
      if (text.includes(".") && DOTTED.test(text)) link(file, text, "module reference");
    }
    if (!known) graph.opaque.add(file);
    // conftest.py 는 import 하지 않아도 그 아래 시험에 모두 적용된다.
    if (isPythonTest(file)) for (let dir = dirOf(file); ; dir = dirOf(dir)) { for (const conf of files.exact(join(dir, "conftest.py"))) graph.add(file, conf, "conftest"); if (!dir) break; }
  }
  return { units: sources.filter(isPythonTest).map((file) => ({ node: file, target: file })) };
}
