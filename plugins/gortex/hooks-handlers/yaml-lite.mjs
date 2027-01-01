/**
 * yaml-lite — 설정 파일을 읽을 만큼의 YAML 을 의존성 없이 읽는다: 블록·흐름형 목록과 표, 따옴표, 주석.
 * shortcut: 앵커·별칭·태그·여러 줄로 이어 쓴 글은 읽지 못하고 던진다. 그런 설정이 실제로 나오면 YAML 라이브러리로 바꾼다.
 */
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'[\]{},&*!|>%@`#][^:]*?)\s*:(?:\s+(.*))?$/;

function unsupported(text) { throw new SyntaxError(`읽지 못하는 YAML: ${text}`); }

/** 따옴표 밖에서, 줄 처음이나 공백 뒤에 온 # 부터가 주석이다. 따옴표는 값의 첫 글자일 때만 연다. */
function stripComment(line) {
  let quote = "", before = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = "";
    } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
    else if (/["']/.test(c) && /^[-:,[{]?$/.test(before)) quote = c;
    if (!/\s/.test(c)) before = c;
  }
  return line;
}

function scalar(text) {
  if (/^"/.test(text)) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(text)) unsupported(text);
    // 윈도우 경로를 이스케이프하지 않고 적은 설정은 적힌 글자 그대로 읽는다.
    try { return JSON.parse(text); } catch { return text.slice(1, -1); }
  }
  if (/^'/.test(text)) return /^'(?:[^']|'')*'$/.test(text) ? text.slice(1, -1).replaceAll("''", "'") : unsupported(text);
  return /^[&*!]/.test(text) ? unsupported(text) : text;
}

/** 흐름형 값 하나. 닫는 괄호까지 읽고, 모자라면 null 이라 부른 쪽이 다음 줄을 잇는다. */
function flow(text) {
  let at = 0;
  const skip = () => { while (/\s/.test(text[at] ?? "")) at++; };
  const word = (stop) => {
    skip();
    const quoted = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/.exec(text.slice(at))?.[0];
    const found = quoted ?? stop.exec(text.slice(at))?.[0] ?? "";
    at += found.length;
    return scalar(found.trim());
  };
  const value = () => {
    skip();
    const open = text[at], close = { "[": "]", "{": "}" }[open];
    if (!close) return word(/^[^,\]}]*/);
    const list = [], map = {};
    for (at++; ;) {
      skip();
      if (at >= text.length) return null;
      if (text[at] === close) { at++; return open === "[" ? list : map; }
      if (open === "[") list.push(value());
      else {
        const key = word(/^(?:[^,\]}:]|:(?=[^\s,\]}]))*/);
        skip();
        map[key] = text[at] === ":" ? (at++, value()) : null;
      }
      skip();
      if (text[at] === ",") at++;
      else if (at < text.length && text[at] !== close) unsupported(text);
    }
  };
  const depth = text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, "").replace(/[^[\]{}]/g, "");
  if (depth.replace(/[^[{]/g, "").length > depth.replace(/[^\]}]/g, "").length) return null;
  const result = value();
  skip();
  return at < text.length ? unsupported(text) : result;
}

export function parseYaml(source) {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/).map(stripComment).filter((line) => line.trim() && !/^(?:---|\.\.\.|%.*)\s*$/.test(line))
    .map((line) => ({ indent: /^ */.exec(line)[0].length, text: line.trim() }));
  let i = 0;
  const dashed = (line) => /^-(?:\s|$)/.test(line?.text ?? "");

  function inline(text, indent) {
    if (/^[|>][+-]?\d?[+-]?$/.test(text)) {
      const body = [];
      while (lines[i]?.indent > indent) body.push(lines[i++].text);
      return body.join("\n");
    }
    if (!/^[[{]/.test(text)) return scalar(text);
    for (;;) {
      const value = flow(text);
      if (value !== null) return value;
      if (i >= lines.length) unsupported(text);
      text += ` ${lines[i++].text}`;
    }
  }

  function node() {
    const { indent, text } = lines[i];
    if (dashed(lines[i])) {
      const list = [];
      while (lines[i]?.indent === indent && dashed(lines[i])) {
        const rest = lines[i].text.slice(1).trimStart();
        if (rest) { lines[i] = { indent: indent + lines[i].text.length - rest.length, text: rest }; list.push(node()); }
        else list.push(lines[++i]?.indent > indent ? node() : null);
      }
      return list;
    }
    if (!KEY.test(text)) { i++; return inline(text, indent); }
    const map = {};
    for (let found; lines[i]?.indent === indent && (found = KEY.exec(lines[i].text)); ) {
      const [, key, rest] = found;
      i++;
      const nested = lines[i]?.indent > indent || (lines[i]?.indent === indent && dashed(lines[i]));
      map[scalar(key)] = rest ? inline(rest, indent) : nested ? node() : null;
    }
    return map;
  }

  if (!lines.length) return null;
  const result = node();
  return i < lines.length ? unsupported(lines[i].text) : result;
}
