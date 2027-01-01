/**
 * toml-values — TOML 글에서 이름 하나의 값을 적힌 그대로 읽는다. 구역·점 표기·인라인 표를 모두 같은 이름으로 본다.
 * 고치는 일은 하지 않는다. 문법이 틀린 글에서는 읽은 데까지만 본다.
 */

// 주석·여러 줄 글·한 줄 글·구두점·맨 낱말. 줄바꿈도 값의 끝을 정하므로 조각이다.
const TOKEN = /#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|[[\]{}=,.\n]|[^\s#"'[\]{}=,.]+/g;
const ESCAPE = /\\(?:u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|(["\\btnfr]))/g;
const CONTROL = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r" };
/** 이름 하나. 큰따옴표 이름은 이스케이프를 풀고, 작은따옴표 이름은 글자 그대로다. 틀린 이스케이프는 남겨 둔다. */
const keyName = (token) => {
  if (token[0] === "'") return token.slice(1, -1);
  if (token[0] !== '"') return token;
  return token.slice(1, -1).replace(ESCAPE, (raw, short, long, char) => {
    if (char) return CONTROL[char] ?? char;
    const code = parseInt(short ?? long, 16);
    return code > 0x10ffff ? raw : String.fromCodePoint(code);
  });
};

/** @param {string[]} wanted 이름의 경로. @returns {string|undefined} 값의 글. 같은 이름이 둘이면 TOML 이 아니므로 앞의 것 */
export function tomlValue(text, wanted) {
  const tokens = (text.replace(/^\uFEFF/, "").match(TOKEN) ?? []).filter((token) => token[0] !== "#"), key = JSON.stringify(wanted);
  let at = 0, found;
  const path = () => {
    const names = [];
    for (; at < tokens.length && !/^[\]=\n,{}[]$/.test(tokens[at]); at++) if (tokens[at] !== ".") names.push(keyName(tokens[at]));
    return names;
  };
  const value = (name) => {
    if (tokens[at] === "{") {
      for (at++; at < tokens.length && tokens[at] !== "}";) if (/^[,\n]$/.test(tokens[at])) at++; else pair(name);
      at++;
    } else if (tokens[at] === "[") {
      for (at++; at < tokens.length && tokens[at] !== "]";) if (/^[,\n]$/.test(tokens[at])) at++; else value([...name, "[]"]);
      at++;
    } else {
      const from = at;
      while (at < tokens.length && !/^[,\n\]}]$/.test(tokens[at])) at++;
      if (JSON.stringify(name) === key) found ??= tokens.slice(from, at).join("");
      if (from === at && at < tokens.length) at++; // 값이 없는 잘못된 글에서도 앞으로 간다
    }
  };
  const pair = (section) => {
    const name = [...section, ...path()];
    if (tokens[at] === "=") { at++; value(name); } else at++;
  };
  for (let section = []; at < tokens.length && found === undefined;) {
    if (tokens[at] === "\n") at++;
    else if (tokens[at] === "[") {
      const isList = tokens[at + 1] === "[";
      at += isList ? 2 : 1;
      section = [...path(), ...(isList ? ["[]"] : [])];
      while (at < tokens.length && tokens[at] !== "\n") at++;
    } else pair(section);
  }
  return found;
}
