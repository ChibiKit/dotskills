// node --test tests/property-parsers.test.mjs
// 지시 파일 분절과 TOML 이름 읽기의 속성 시험. 무작위 입력을 씨앗으로 만들어 언제나 같은 입력이 나온다.
// DOTSKILLS_PROPERTY_SEED 로 씨앗을, DOTSKILLS_PROPERTY_RUNS 로 횟수를 바꿔 더 넓게 찾을 수 있다.
import test from "node:test";
import assert from "node:assert/strict";
import { BLOCKS, joinSegments, parseInstructionSegments, renderBlock } from "../scripts/lib/host-instructions.mjs";
import { disableCodexPlugins } from "../scripts/lib/codex-homes.mjs";
import { tomlValue } from "../scripts/lib/toml-values.mjs";

const SEED = Number(process.env.DOTSKILLS_PROPERTY_SEED || 20270102), RUNS = Number(process.env.DOTSKILLS_PROPERTY_RUNS || 2000);

/** mulberry32. 시험에만 쓰는 작은 난수다. */
function random(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n) => Math.floor(next() * n), pick = (items) => items[int(items.length)];
  return { int, pick, chance: (p) => next() < p, list: (max, make) => Array.from({ length: int(max + 1) }, () => make()) };
}

/** 입력마다 검사하고, 실패하면 그 입력과 씨앗을 함께 알린다. */
function forAll(make, check) {
  for (let run = 0; run < RUNS; run++) {
    const input = make(random(SEED + run));
    try { check(input); } catch (error) { throw new Error(`씨앗 ${SEED + run}, 입력 ${JSON.stringify(input)}: ${error.message}`, { cause: error }); }
  }
}

const IDS = BLOCKS.map((block) => block.id);
const LINES = [
  ...IDS.slice(0, 2).flatMap((id) => [`<!-- BEGIN ${id} -->`, `<!-- END ${id} -->`]),
  "<!-- BEGIN other:tool -->", "<!-- END other:tool -->", "<!-- BEGIN 한글 블록 -->", "<!-- BEGIN -->", "<!-- BEGIN a", "    <!-- BEGIN x -->", "<!-- END x --> 뒤",
  "# 제목", "### h", "#태그", "문단", "===", "---", "- 목록", "> 인용", "\t들여쓰기", "", "  ", "```", "````js", "```a`b", "~~~", "   ~~~", "    ```", "\r", "\uFEFF", "\u00a0```", "\u2028", "😀",
];
const document = (r) => (r.chance(0.2) ? "\uFEFF" : "") + r.list(16, () => r.pick(LINES) + r.pick(["\n", "\n", "\r\n"])).join("") + (r.chance(0.5) ? r.pick(LINES) : "");

test("분절: 어떤 글이든 조각을 이으면 원문과 같고, 줄 번호는 앞에서부터 이어진다", () => {
  forAll(document, (raw) => {
    const parsed = parseInstructionSegments(raw);
    assert.equal(joinSegments(parsed), raw);
    let line = 1;
    for (const segment of parsed.segments) {
      assert.ok(segment.raw, "빈 조각은 없다");
      assert.equal(segment.line, line);
      if (segment.heading) assert.ok(segment.raw.startsWith(segment.heading));
      line += segment.raw.match(/[^\n]*\n|[^\n]+$/g).length;
    }
  });
});

test("분절: 손상된 마커가 있을 때만 issues 가 있고, 줄 번호는 그 조각을 가리킨다", () => {
  forAll(document, (raw) => {
    const { segments, issues } = parseInstructionSegments(raw);
    const expected = segments.filter((item) => item.kind === "broken").length + segments.filter((item, at) => item.duplicate && segments.findIndex((first) => first.kind === "owned" && first.id === item.id) !== at).length;
    assert.equal(issues.length, expected);
    for (const { line, marker } of issues) assert.ok(segments.some((item) => item.line === line && item.id === marker));
  });
});

test("분절: 블록은 혼자 떼어 읽어도 같은 블록 하나다", () => {
  forAll(document, (raw) => {
    for (const { kind, id, raw: block } of parseInstructionSegments(raw).segments) {
      if (!["owned", "retired", "foreign"].includes(kind)) continue;
      const { segments, issues } = parseInstructionSegments(block);
      assert.deepEqual([segments.length, segments[0].kind, segments[0].id, issues], [1, kind, id, []]);
    }
  });
});

test("분절: 우리 블록을 넣었다가 빼면 사용자의 글이 그대로 남는다", () => {
  const prose = LINES.filter((line) => !/BEGIN|END|```|~~~/.test(line));
  const make = (r) => { const text = () => r.list(6, () => r.pick(prose) + "\n").join(""); return { before: text(), after: text(), id: r.pick(IDS), eol: r.pick(["\n", "\r\n"]) }; };
  forAll(make, ({ before, after, id, eol }) => {
    const { bom, segments, issues } = parseInstructionSegments(before + renderBlock(id, "본문", eol) + eol + after);
    assert.deepEqual(issues, []);
    assert.equal(segments.filter((item) => item.kind === "owned" && item.id === id).length, 1);
    assert.equal(bom + segments.filter((item) => item.kind !== "owned").map((item) => item.raw).join(""), before + after);
  });
});

const CHARS = ["a", "B", "0", "-", "_", ".", " ", "#", "=", "[", "]", "{", "}", ",", "'", '"', "\\", "\t", "\n", "\b", "\f", "\r", "가", "é", "😀", "\u0000", "\u007f"];
const nameOf = (r) => Array.from({ length: 1 + r.int(6) }, () => r.pick(CHARS)).join("");
const SHORT = { "\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r", '"': '\\"', "\\": "\\\\" };
const hex = (code, width) => code.toString(16).padStart(width, "0");

/** 같은 이름을 TOML 이 허용하는 여러 표기 가운데 하나로 적는다. */
function encodeKey(r, name) {
  if (/^[A-Za-z0-9_-]+$/.test(name) && r.chance(0.4)) return name;
  if (!/['\u0000-\u0008\u000a-\u001f\u007f]/.test(name) && r.chance(0.4)) return `'${name}'`;
  return `"${[...name].map((char) => {
    const code = char.codePointAt(0), must = code < 0x20 || code === 0x7f || char === '"' || char === "\\";
    if (!must && r.chance(0.7)) return char;
    return r.pick([SHORT[char], code <= 0xffff ? `\\u${hex(code, 4)}` : undefined, `\\U${hex(code, 8)}`].filter(Boolean));
  }).join("")}"`;
}

test("TOML: 이름을 어떤 표기로 적어도 같은 값을 찾는다", () => {
  const make = (r) => {
    const path = Array.from({ length: 1 + r.int(3) }, () => nameOf(r)), keys = path.map((name) => encodeKey(r, name)), split = r.int(keys.length), dot = r.pick([".", " . "]);
    const head = keys.slice(0, split).join(dot), tail = keys.slice(split);
    // 구역 + 점 표기, 또는 그 이름을 인라인 표로 감싼 것.
    const pair = tail.length > 1 && r.chance(0.5) ? `${tail[0]} = { ${tail.slice(1).join(dot)} = "맞음" }` : `${tail.join(dot)} = "맞음"`;
    const noise = `# ${tail.join("").replace(/\n/g, "")} = "주석"\n`;
    return { path, text: `${r.chance(0.2) ? "\uFEFF" : ""}${noise}${head && `[${head}]\n`}${noise}${pair}${r.pick(["", "\n", " # 끝\n"])}` };
  };
  forAll(make, ({ path, text }) => {
    assert.equal(tomlValue(text, path), '"맞음"');
    assert.equal(tomlValue(text, [...path, "없음"]), undefined);
    assert.equal(tomlValue(text, [...path.slice(0, -1), `${path.at(-1)}x`]), undefined);
  });
});

test("TOML: 깨진 글에서도 던지거나 멈추지 않는다", () => {
  const pieces = ["[", "]", "[[", "{", "}", "=", ",", ".", '"', "'", '"""', "'''", "\\", "\\u", "\\uD83D", "\\UFFFFFFFF", "#", "\n", "\r\n", " ", "a", "b = 1", "\uFEFF", "가"];
  forAll((r) => r.list(30, () => r.pick(pieces)).join(""), (text) => {
    const value = tomlValue(text, ["a"]);
    assert.ok(value === undefined || typeof value === "string");
  });
});

test("TOML 고치기: 고른 플러그인만 꺼지고, 다시 고쳐도 같으며, 다른 키와 주석은 그대로다", () => {
  const make = (r) => {
    const sections = ["a", "b", "c-d"].flatMap((name) => ["dotskills", "other"].map((market) => ({ name, market }))).filter(() => r.chance(0.7));
    const noise = () => r.list(3, () => r.pick(["# enabled = true", "  # [plugins.\"a@dotskills\"]", "", "note = \"enabled = true\" # 메모", "enabled_at = true"]));
    const blocks = sections.map(({ name, market }) => {
      const id = `${name}@${market}`, quote = r.pick(['"', "'"]);
      const enabled = r.pick([null, "true", "false"]), lead = r.pick(["", "  "]), equals = r.pick([" = ", "=", "  =\t"]), tail = r.pick(["", " # 이유", "\t"]);
      return { id, mine: market === "dotskills", name, header: `${r.pick(["", " "])}[plugins.${quote}${id}${quote}]${r.pick(["", " # 구역"])}`, before: noise(), enabled, line: (value) => `${lead}enabled${equals}${value}${tail}`, after: noise() };
    });
    const other = ['[mcp_servers.x]', 'command = "enabled = true"', "enabled = true # 남의 것"];
    const order = r.chance(0.5), eol = r.pick(["\n", "\r\n"]), names = ["a", "b", "c-d"].filter(() => r.chance(0.5));
    /** 기대하는 글은 고치는 코드와 따로, 줄을 짜 맞춰 만든다. */
    const render = (off) => {
      const body = blocks.flatMap((b) => {
        const hit = off && b.mine && names.includes(b.name);
        return [b.header, ...(hit && b.enabled === null ? ["enabled = false"] : []), ...b.before, ...(b.enabled === null ? [] : [b.line(hit ? "false" : b.enabled)]), ...b.after];
      });
      return ['model = "m" # 모델', ...(order ? [...other, ...body] : [...body, ...other]), ""].join(eol);
    };
    return { names, blocks: blocks.map(({ id, mine, name, enabled }) => ({ id, mine, name, enabled })), before: render(false), expected: render(true) };
  };
  forAll(make, ({ names, blocks, before, expected }) => {
    const chosen = new Set(names), after = disableCodexPlugins(before, chosen);
    assert.equal(after, expected);
    assert.equal(disableCodexPlugins(after, chosen), after, "다시 고쳐도 같다");
    for (const { id, mine, name, enabled } of blocks) assert.equal(tomlValue(after, ["plugins", id, "enabled"]), mine && chosen.has(name) ? "false" : enabled ?? undefined, id);
    for (const key of [["model"], ["mcp_servers", "x", "command"], ["mcp_servers", "x", "enabled"]]) assert.equal(tomlValue(after, key), tomlValue(before, key), key.join("."));
  });
});
