/**
 * yaml-subset — 워크플로 파일이 쓰는 만큼의 YAML 만 읽는 엄격한 파서. 의존성 없이 문법 오류를 잡으려고 둔다.
 *
 * 받는 것: 블록 맵·목록, 한 줄 글(맨 글·따옴표), 한 줄 목록 `[a, b]`, `|` 와 `>` 글(끝의 `-` 포함), 주석.
 * shortcut: 앵커·태그·여러 줄 맨 글·인라인 맵은 오류로 거절한다. 워크플로에 필요해지면 그때 더한다.
 */
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#&*!|>%@`[\]{},-][^"'#]*?)\s*:(?=\s|$)/;

export function parseYaml(text) {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  let at = 0;
  const fail = (why, line = at) => { throw new SyntaxError(`YAML ${line + 1}행: ${why}`); };
  const indentOf = (line) => /^ */.exec(line)[0].length;
  const isBlank = (line) => /^\s*(?:#.*)?$/.test(line);
  /** 다음 내용이 있는 줄로 간다. 그 줄의 들여쓰기, 끝이면 -1. */
  const next = () => {
    while (at < lines.length && isBlank(lines[at])) at++;
    if (at >= lines.length) return -1;
    if (/^\s*\t/.test(lines[at])) fail("들여쓰기에 탭을 쓸 수 없다");
    return indentOf(lines[at]);
  };

  function quoted(raw, line) {
    if (raw[0] === "'") return raw.slice(1, -1).replaceAll("''", "'");
    try { return JSON.parse(raw); } catch { return fail(`따옴표 글을 읽을 수 없다: ${raw}`, line); }
  }
  /** 값을 읽을 때는 이미 다음 줄로 넘어가 있다. */
  function scalar(raw) {
    const reject = (why) => fail(why, at - 1);
    const match = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*(?:\s#.*)?$/.exec(raw);
    if (match) return quoted(match[1], at - 1);
    if (/^["']/.test(raw)) reject(`닫히지 않은 따옴표: ${raw}`);
    const plain = raw.replace(/\s+#.*$/, "").trim();
    if (plain[0] === "[") {
      if (!plain.endsWith("]")) reject(`닫히지 않은 목록: ${plain}`);
      const inner = plain.slice(1, -1).trim(), items = inner ? inner.match(/\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+)/g) : [];
      return items.map((item) => scalar(item.trim() || reject(`빈 칸이 있는 목록: ${plain}`)));
    }
    if (/^[&*!%@`{}\]|>,]/.test(plain)) reject(`받지 않는 표기: ${plain}`);
    if (/:(?:\s|$)/.test(plain)) reject(`따옴표 없는 글에 ': ' 가 있다: ${plain}`);
    if (/^(?:null|~|)$/.test(plain)) return null;
    if (/^(?:true|false)$/.test(plain)) return plain === "true";
    return /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(plain) ? Number(plain) : plain;
  }
  function blockScalar(header, parent) {
    const style = /^([|>])(-?)\s*(?:#.*)?$/.exec(header) ?? fail(`받지 않는 글 머리: ${header}`), body = [];
    let indent = 0;
    for (; at < lines.length; at++) {
      const line = lines[at];
      if (!line.trim()) { body.push(""); continue; }
      const own = indentOf(line);
      if (own <= parent) break;
      indent ||= own;
      if (own < indent) fail("글의 들여쓰기가 첫 줄보다 얕다");
      body.push(line.slice(indent));
    }
    while (body.length && !body.at(-1)) body.pop();
    if (!body.length) fail("내용이 없는 글");
    return body.join(style[1] === "|" ? "\n" : " ") + (style[2] ? "" : "\n");
  }
  /** 키나 `-` 뒤의 값. 같은 줄에 없으면 더 들여쓴 블록이다. 목록은 키와 같은 깊이에 올 수 있다. */
  function value(rest, indent, listAtSameIndent) {
    if (/^[|>]/.test(rest)) return blockScalar(rest, indent);
    if (rest && !rest.startsWith("#")) return scalar(rest);
    const child = next();
    if (child > indent || (listAtSameIndent && child === indent && /^ *-(?: |$)/.test(lines[at]))) return block(child);
    return null;
  }
  function block(indent) {
    const isList = /^ *-(?: |$)/.test(lines[at]), out = isList ? [] : {};
    for (let own = next(); own >= indent; own = next()) {
      if (own > indent) fail("들여쓰기가 맞지 않는다");
      const line = lines[at].slice(indent);
      if (isList) {
        if (!/^-(?: |$)/.test(line)) break;
        const rest = line.slice(1), gap = indentOf(rest), body = rest.trim();
        if (KEY.test(body)) {
          // `- key: value` 는 그 자리에서 시작하는 맵이다.
          lines[at] = " ".repeat(indent + 1 + gap) + body;
          out.push(block(indent + 1 + gap));
        } else { at++; out.push(value(body, indent, false)); }
        continue;
      }
      if (/^-(?: |$)/.test(line)) fail("맵 안에 목록이 섞였다");
      const match = KEY.exec(line) ?? fail(`'키: 값' 이 아니다: ${line}`), key = /^["']/.test(match[1]) ? quoted(match[1]) : match[1];
      if (Object.hasOwn(out, key)) fail(`키가 두 번 나온다: ${key}`);
      at++;
      out[key] = value(line.slice(match[0].length).trim(), indent, true);
    }
    return out;
  }

  const first = next();
  if (first < 0) return null;
  const result = block(first);
  if (next() >= 0) fail("들여쓰기가 맞지 않는다");
  return result;
}
