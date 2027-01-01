/**
 * 허브의 예외 설정 API(`PUT /api/guardrails`)는 사람이 쓰는 화면용이다. 에이전트가 명령으로 불러 예외를 스스로 늘리지 못하게 한다.
 * 실행하는 명령만 본다. 검색어·커밋 글·출력할 글에 적힌 명령은 막지 않는다. 구문을 읽지 못하면 막는다.
 */
const CLIENT = /\b(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|fetch|https?\.request)\b|\bhttps?\s+PUT\b/i;
const CLIENT_NAME = /^(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|https?)$/i;
/** 인자나 표준 입력으로 받은 글을 명령으로 실행한다. */
const SHELL = /^(?:(?:ba|z|da|k)?sh|pwsh|powershell|cmd|wsl|ssh|eval|iex|invoke-expression|source|\.)$/i;
const INTERPRETER = /^(?:node|deno|bun|tsx|python[\d.]*|py|ruby|perl|php)$/i;
const INLINE = /^(?:-[a-z]{0,2}[cepr]$|-[cepr]\W|--(?:eval|print)\b|eval$)/i;
/** 인자를 글로만 다룬다. git 은 아래 하위 명령일 때만 그렇다. */
const QUIET = /^(?:gh|rg|[ef]?grep|ag|ack|findstr|select-string|sls|echo|printf|write-host|write-output)$/i;
const QUIET_GIT = /^(?:grep|commit|log|show|diff|tag|notes)$/i;

const targets = text => /\/api\/guardrails\b/i.test(text) && /(?:\b|-X)PUT\b/i.test(text);

/** `git commit`·`gh` 에 글로 넘기는 heredoc 의 본문을 뺀다. 구분자를 따옴표로 감싼 본문은 셸이 해석하지 않는다. */
function dropMessages(command) {
  const kept = [];
  let end;
  for (const line of command.split(/\r?\n/)) {
    if (end) {
      if (!end.test(line)) continue;
      end = undefined;
      kept.push(line.trimStart().replace(/^\w+/, ""));
      continue;
    }
    const [, before, , name] = /^(.*)<<-?\s*(['"])(\w+)\2\s*$/.exec(line) ?? [];
    const last = before?.split(/[;&|]/).pop() ?? "";
    const message = /^\s*gh\s/.test(last) || /^\s*git\s/.test(last) && /\scommit\s/.test(last);
    if (message && /^[^()]*(?:\$\(\s*cat\s*)?$/.test(last)) {
      end = new RegExp(`^\\s*${name}(?!\\w)`);
      kept.push(before);
    } else kept.push(line);
  }
  return kept.join("\n");
}

/** 셸마다 이스케이프 글자가 다르다. `expands` 는 작은따옴표 밖에서 명령을 실행해 값을 채우는 자리다. */
function dialect(escape, expands) {
  const quoted = `"(?:[^"${escape}]|${escape}[\\s\\S])*"|'[^']*'`;
  return {
    // 주석 | 파이프라인의 끝 | 같은 파이프라인의 다음 명령 | 낱말 | 짝이 없는 따옴표
    lexer: new RegExp(`(?<!\\S)#[^\\n]*|(\\|\\||&&?|[;\\n])|([|(){}])|((?:${quoted}|${escape}\\r?\\n|${escape}["'$;&|(){}\`\\\\]|>&|[^\\s"';&|(){}])+)|(["'])`, "g"),
    expands: word => expands.test(word.replace(new RegExp(quoted, "g"), part => part.startsWith("'") ? "" : part)),
  };
}
const BASH = dialect("\\\\", /(?<!\\)(?:\$\(|`)/);
const POWERSHELL = dialect("`", /(?<!`)\$\(/);

const unquote = word => word.replace(/["']/g, "");
/** 경로·확장자·대입(`X=`, `alias.x=!`)을 뗀 실행 파일 이름. */
const programName = word => unquote(word).replace(/^`|`$/g, "").replace(/^[\s\S]*[\\/=!]/, "").replace(/\.(?:exe|cmd)$/i, "");

/** 검색 명령이 인자로 받은 프로그램을 실행하는 옵션(`rg --pre`, `git grep -O`). */
const LAUNCHES = /^(?:--pre(?:=|$)|-O|--open-files-in-pager)/;

/** 명령 하나. `quiet` 는 인자를 글로만 다루는 명령이고 그 글은 `textAt` 번째 낱말부터다. `runs` 는 받은 글을 실행하는 명령이다. */
function describe(words) {
  const start = words.findIndex(word => !/^\w+=/.test(word));
  const names = words.map((word, at) => at !== start && /\s/.test(word) ? "" : programName(word));
  let quiet = QUIET.test(names[start] ?? "");
  let textAt = start;
  if (/^git$/i.test(names[start] ?? "")) {
    const sub = words.findIndex((word, at) => at > start && !word.startsWith("-") && !/^-[cC]$/.test(words[at - 1]));
    quiet = sub > 0 && QUIET_GIT.test(words[sub]) && !CLIENT.test(words.slice(start, sub).join(" "));
    textAt = sub;
  }
  const at = names.findIndex(name => INTERPRETER.test(name));
  const rest = at < 0 ? [] : words.slice(at + 1).map(unquote);
  const input = rest.findIndex(word => word.startsWith("<")); // 뒤는 표준 입력이다
  const runs = names.some(name => SHELL.test(name) || /^git$/i.test(name))
    || at >= 0 && (rest.some(word => INLINE.test(word)) || rest.slice(0, input < 0 ? undefined : input).every(word => word.startsWith("-")));
  return { words, text: words.join(" "), quiet, textAt, runs: runs && !quiet, client: !quiet && names.some(name => CLIENT_NAME.test(name)) };
}

function parse(command, { lexer }) {
  const pipelines = [[[]]];
  for (const { index, 1: end, 2: next, 3: word, 4: stray } of command.matchAll(lexer)) {
    if (stray) return null;
    if (end) pipelines.push([[]]);
    else if (next) pipelines.at(-1).push([]);
    else if (word) pipelines.at(-1).at(-1).push({ word, index });
  }
  return pipelines.map(pipeline => pipeline.filter(tokens => tokens.length)
    .map(tokens => ({ ...describe(tokens.map(({ word }) => word)), starts: tokens.map(({ index }) => index) })));
}

/** `> 파일` 로 쓴 글을 같은 명령의 다른 곳에서 쓰는지. */
function reused({ words }, others) {
  const at = words.findIndex(word => /^\d?>>?(?!&)/.test(word));
  if (at < 0) return false;
  const file = unquote(words[at].replace(/^\d?>>?/, "") || words[at + 1] || "").split(/[\\/]/).pop();
  return Boolean(file) && !/^(?:null|nul|\$null)$/i.test(file) && others.some(other => other.text.includes(file));
}

/** 글로만 다루는 명령이어도 그 글이 실행하는 명령으로 넘어가는지. */
const feeds = (one, pipeline, all) => pipeline.some(other => other.runs || other.client) || reused(one, all.filter(other => other !== one && !other.quiet));

/**
 * 명령에서 글로만 쓰이는 인자(검색어·커밋 글·출력할 글)를 같은 길이의 빈칸으로 지운다. 구문을 읽지 못하면 그대로 둔다.
 * 셸을 모르면 두 문법으로 읽은 결과를 모두 준다.
 */
export function withoutQuotedText(command, tool) {
  const code = dropMessages(command);
  return shellsOf(tool).map(shell => {
    const pipelines = parse(code, shell);
    if (!pipelines) return code;
    const all = pipelines.flat();
    let out = code;
    for (const pipeline of pipelines) {
      for (const one of pipeline) {
        if (!one.quiet || one.words.some(word => shell.expands(word) || LAUNCHES.test(unquote(word)))) continue;
        if (feeds(one, pipeline, all) || pipeline.some(other => other.words.some(word => /^(?:xargs|parallel)$/i.test(programName(word))))) continue;
        const from = one.starts[one.textAt], to = one.starts.at(-1) + one.words.at(-1).length;
        out = out.slice(0, from) + " ".repeat(to - from) + out.slice(to);
      }
    }
    return out;
  });
}

function callsApi(command, shell) {
  const pipelines = parse(command, shell);
  if (!pipelines) return CLIENT.test(command);
  const all = pipelines.flat();
  let live = false;
  let text = "";
  for (const pipeline of pipelines) {
    for (const one of pipeline) {
      // 글로만 다루는 명령도 그 글이 실행하는 명령으로 넘어가거나, 글 안에서 명령을 실행하면 빼지 않는다.
      const fed = one.quiet && feeds(one, pipeline, all);
      const expanded = one.words.filter(shell.expands);
      if (one.quiet && !fed && !expanded.length) continue;
      if (one.runs && one.text.includes("<<") && CLIENT.test(command)) return true; // 본문을 코드로 받는다
      const assigned = /^\$?[\w:]+=/.test(one.words[0]) || one.words[1] === "=";
      live ||= one.client || CLIENT.test(one.runs || fed || assigned ? one.text : expanded.join(" "));
      text += one.text + "\n";
    }
  }
  return live && targets(text);
}

const shellsOf = tool => tool === "bash" ? [BASH] : tool === "powershell" ? [POWERSHELL] : [BASH, POWERSHELL];

/** `tool` 로 셸을 안다. 모르는 도구면 두 문법 가운데 하나라도 걸리면 막는다. */
export function writesGuardrails(input, tool) {
  const command = Array.isArray(input) ? input.map(word => /[\s"';&|]/.test(word) ? `'${String(word).replaceAll("'", "")}'` : word).join(" ") : String(input ?? "");
  if (!targets(command)) return false;
  const code = dropMessages(command);
  return shellsOf(tool).some(shell => callsApi(code, shell));
}
