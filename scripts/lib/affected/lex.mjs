/**
 * lex — 주석과 문자열을 가린 소스. 정규식으로 import 를 찾을 때 주석·문자열 속 글을 코드로 잘못 보지 않게 한다.
 * code 는 주석만, bare 는 문자열 내용까지 빈칸으로 바꾼 글이고 위치는 원문과 같다. strings 는 문자열의 내용과 시작 위치다.
 */
const blank = (text) => text.replace(/[^\n]/g, " ");
const BEFORE_REGEX = /^(?:return|typeof|case|in|of|delete|void|throw|new|else|do|yield|await|instanceof|default)$/;

/** 따옴표 양쪽을 모두 문자열로 본다. 어디가 문자열인지 확신할 수 없을 때 빠뜨리지 않으려고 쓴다. */
const quoted = (text) => text.split(/["'`]/).filter((part) => part && !part.includes("\n")).map((value) => ({ value, at: -1 }));

export function scanJs(text) {
  const code = [], bare = [], strings = [], braces = [];
  let i = 0, last = "";
  const put = (end, kind) => {
    const part = text.slice(i, end);
    code.push(kind === "comment" ? blank(part) : part);
    bare.push(kind ? blank(part) : part);
    i = end;
  };
  /** 템플릿의 글 부분을 읽는다. ${ 를 만나면 그 안은 다시 코드다. */
  const template = () => {
    let end = i;
    while (end < text.length && text[end] !== "`" && !text.startsWith("${", end)) end += text[end] === "\\" ? 2 : 1;
    if (end >= text.length) return false;
    strings.push({ value: text.slice(i, end), at: i });
    put(end, "string");
    if (text[i] === "`") { put(i + 1); last = "`"; } else { put(i + 2); braces.push(0); last = "{"; }
    return true;
  };
  while (i < text.length) {
    const char = text[i];
    if (/\s/.test(char)) { put(i + 1); continue; }
    if (text.startsWith("//", i)) { const end = text.indexOf("\n", i); put(end < 0 ? text.length : end, "comment"); continue; }
    if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return { code: text, bare: text, strings: quoted(text) };
      put(end + 2, "comment"); continue;
    }
    if (char === '"' || char === "'") {
      const match = /(["'])((?:\\[\s\S]|(?!\1)[^\\\n])*)\1/y; match.lastIndex = i;
      const found = match.exec(text);
      // 닫히지 않은 따옴표는 JSX 의 글자다.
      if (!found) { put(i + 1); last = char; continue; }
      strings.push({ value: found[2], at: i + 1 });
      put(i + 1); put(i + found[2].length, "string"); put(i + 1); last = char; continue;
    }
    if (char === "`") { put(i + 1); if (!template()) return { code: text, bare: text, strings: quoted(text) }; continue; }
    if (char === "}" && braces.at(-1) === 0) { braces.pop(); put(i + 1); if (!template()) return { code: text, bare: text, strings: quoted(text) }; continue; }
    if (braces.length && (char === "{" || char === "}")) braces[braces.length - 1] += char === "{" ? 1 : -1;
    if (char === "/" && (!/[\p{L}\p{N}_$)\]}"'`]$/u.test(last) || BEFORE_REGEX.test(last))) {
      const match = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/y; match.lastIndex = i;
      const found = match.exec(text);
      if (found) { put(i + found[0].length, "string"); last = ")"; continue; }
    }
    const word = /[\p{L}\p{N}_$]+/uy; word.lastIndex = i;
    last = word.exec(text)?.[0] ?? char;
    put(i + last.length);
  }
  return braces.length ? { code: text, bare: text, strings: quoted(text) } : { code: code.join(""), bare: bare.join(""), strings };
}

export function scanPython(text) {
  const code = [], bare = [], strings = [];
  const token = /#[^\n]*|("""|'''|"|')/g;
  let at = 0;
  for (let match; (match = token.exec(text));) {
    const plain = text.slice(at, match.index);
    code.push(plain); bare.push(plain);
    if (!match[1]) { code.push(blank(match[0])); bare.push(blank(match[0])); at = token.lastIndex; continue; }
    let end = token.lastIndex;
    const quote = match[1];
    while (end < text.length && !text.startsWith(quote, end)) {
      if (quote.length === 1 && text[end] === "\n") throw new Error("unterminated Python string");
      end += text[end] === "\\" ? (text.startsWith("\r\n", end + 1) ? 3 : 2) : 1;
    }
    if (end >= text.length) throw new Error("unterminated Python string");
    const body = text.slice(token.lastIndex, end);
    strings.push({ value: body, at: token.lastIndex });
    code.push(quote + body + quote); bare.push(quote + blank(body) + quote);
    at = token.lastIndex = end + quote.length;
  }
  code.push(text.slice(at)); bare.push(text.slice(at));
  return { code: code.join(""), bare: bare.join(""), strings };
}
