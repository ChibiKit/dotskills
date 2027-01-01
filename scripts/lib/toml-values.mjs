/**
 * toml-values — TOML 글에서 이름 하나의 값을 적힌 그대로 읽는다. 구역·점 표기·인라인 표를 모두 같은 이름으로 본다.
 * 고치는 일은 하지 않는다. 문법이 틀린 글에서는 읽은 데까지만 본다.
 */

// 주석·여러 줄 글·한 줄 글·구두점·맨 낱말. 줄바꿈도 값의 끝을 정하므로 조각이다.
const TOKEN = /#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|[[\]{}=,.\n]|[^\s#"'[\]{}=,.]+/g;
const QUOTED = /^["']/;

/** @param {string[]} wanted 이름의 경로. @returns {string|undefined} 값의 글. 같은 이름이 둘이면 TOML 이 아니므로 앞의 것 */
export function tomlValue(text, wanted) {
  const tokens = (text.replace(/^\uFEFF/, "").match(TOKEN) ?? []).filter((token) => token[0] !== "#"), key = JSON.stringify(wanted);
  let at = 0, found;
  const path = () => {
    const names = [];
    for (; at < tokens.length && !/^[\]=\n,{}[]$/.test(tokens[at]); at++) if (tokens[at] !== ".") names.push(QUOTED.test(tokens[at]) ? tokens[at].slice(1, -1) : tokens[at]);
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
