/**
 * 환경변수 값을 그대로 출력하는 셸 명령을 알아본다. 디스크와 환경변수를 보지 않고 명령의 글만 읽는다.
 * 엔진의 짝은 engine/src/hook/env_dump.rs 이고, 두 쪽은 tests/env-dump-guard.test.mjs 의 명령 목록으로 견준다.
 *
 * 막는 것: 거르지 않은 env·printenv·Get-ChildItem Env:·GetEnvironmentVariables(), 비밀 이름의 변수를 화면에 내는 echo·printf·Write-Output·printenv 등.
 * node·bun·deno 의 -e·--eval·-p·--print(deno eval 포함)와 python·py 의 -c 에 적은 한 줄 코드도 읽어, 환경변수 전체나 비밀 이름의 값을 출력하면 막는다.
 * 넘기는 것: 이름이나 개수만 남기는 파이프와 식, 존재 확인, 가린 값, 파일이나 다른 명령으로 넘기는 값, `env A=1 명령`.
 * shortcut: 실수로 찍는 것을 막는 그물이지 샌드박스가 아니다. `set`·`export -p`·스크립트 파일 안·표준 입력으로 준 코드·그 밖의 언어는 보지 않는다.
 * 한 줄 코드는 돌려 보지 않고 대입과 반복만 따라간다. 모르는 함수에 넘긴 값은 출력으로 보지 않고, 코드 안에서 이름을 골라낸 목록은 전체로 본다. 어긋나는 일이 보이면 넓힌다.
 */
export const GUIDANCE = '환경변수 값이 그대로 출력되는 명령이라 막았습니다. 값 대신 존재나 이름만 확인하십시오: `Test-Path Env:<NAME>`, `Get-ChildItem Env: | Select-Object Name`, `[ -n "$VAR" ]`.';

const SHELL_TOOLS = new Set(['bash', 'powershell', 'shell', 'shell_command', 'exec_command']);
// 호스트에 따라 Bash 라는 이름으로 PowerShell 명령이 온다.
const POWERSHELL = /\$env:|\$\{env:|\benv:|::GetEnv|\b(?:Write-(?:Output|Host)|Get-ChildItem)\b/i;
export const MAX_DEPTH = 8;

const SECRET = /(?:^|_)(?:API_?KEY|TOKEN|PRIVATE_KEY|PASSWD)$|PASSWORD$|(?:^|_)SECRET/i;
// 일부만 적은 거르개는 비밀 이름까지 잡을 수 있다.
const SECRET_HINT = /KEY|TOKEN|SECRET|PASS|CRED|AUTH|PRIVATE|API$|(?:^|_)PAT$/i;
const VENDOR = /^(?:AWS|AZURE|ANTHROPIC|CLAUDE|OPENAI|GEMINI|GOOGLE|GITHUB|GITLAB|GH|HF|STRIPE|SLACK|TYPESAFE|DATABASE|DB|NPM)_?$/i;

const isSpace = c => c !== undefined && /\s/.test(c);
/** 역슬래시는 Windows 경로에도 쓰이므로 글자나 숫자 앞에서는 이스케이프로 보지 않는다. */
export const escapes = (text, i, ps) => i + 1 < text.length && (ps ? text[i] === '`' : text[i] === '\\' && !/[A-Za-z0-9]/.test(text[i + 1]));

/** `<<` 자리의 heredoc 이 끝나는 표식. heredoc 이 아니면 null. */
const heredocMark = (text, i) => /^<<-?[ \t]*(["']?)([A-Za-z_][A-Za-z0-9_]*)(["']?)/.exec(text.slice(i, i + 200));
/** from 뒤의 줄들에서 mark 만 적힌 줄의 끝. */
function heredocEnd(text, from, mark) {
  let at = text.indexOf('\n', from);
  while (at !== -1) {
    const next = text.indexOf('\n', at + 1), line = text.slice(at + 1, next === -1 ? text.length : next);
    if (line.trim() === mark) return next === -1 ? text.length : next;
    at = next;
  }
  return text.length;
}

/** i 에서 시작하는 조각(따옴표·괄호·이스케이프·글자 하나) 다음 자리. 닫히지 않으면 글의 끝. */
export function skip(text, i, ps, depth = 0) {
  const c = text[i], end = text.length;
  if (escapes(text, i, ps)) return i + 2;
  if (ps && c === '@' && (text[i + 1] === '"' || text[i + 1] === "'") && /^\r?\n/.test(text.slice(i + 2, i + 4))) {
    const close = text.indexOf(`\n${text[i + 1]}@`, i);
    return close === -1 ? end : close + 3;
  }
  if (c === "'" || (c === '`' && !ps)) {
    const close = text.indexOf(c, i + 1);
    return close === -1 ? end : close + 1;
  }
  if (depth > MAX_DEPTH) return i + 1;
  if (c === '"') {
    for (i++; i < end && text[i] !== '"';) i = text[i] === '$' && text[i + 1] === '(' ? skip(text, i + 1, ps, depth + 1) : escapes(text, i, ps) ? i + 2 : i + 1;
    return Math.min(i + 1, end);
  }
  if (c === '(' || c === '{') {
    const close = c === '(' ? ')' : '}';
    for (i++; i < end && text[i] !== close;) {
      const mark = !ps && text[i] === '<' && text[i + 1] === '<' && text[i + 2] !== '<' && heredocMark(text, i);
      i = mark ? heredocEnd(text, i, mark[2]) : skip(text, i, ps, depth + 1);
    }
    return Math.min(i + 1, end);
  }
  return i + 1;
}

/** 따옴표를 벗긴 낱말. */
export function plain(word, ps) {
  let out = '', quote = '';
  for (let i = 0; i < word.length; i++) {
    const c = word[i];
    if (quote !== "'" && escapes(word, i, ps)) out += word[++i];
    else if (quote ? c === quote : c === '"' || c === "'") quote = quote ? '' : c;
    else out += c;
  }
  return out;
}

/**
 * 명령을 파이프라인들로 나눈다. 단계마다 낱말(따옴표 그대로), 중괄호 안의 글, `<` 로 받는 파일(따옴표 그대로), 표준 입력으로 준 글(heredoc 의 본문과 `<<<` 뒤의 낱말), 표준 출력을 돌린 파일(to)을 적는다.
 * @returns {{words:string[], blocks:string[], inputs:string[], texts:string[], to?:string}[][]}
 */
export function pipelines(text, ps) {
  const all = [], marks = [], empty = () => ({ words: [], blocks: [], inputs: [], texts: [] });
  // line 은 이 줄에서 시작한 첫 파이프라인의 자리다.
  let stages = [], stage = empty(), start = -1, redirect = '', line = 0, i = 0;
  const endWord = () => {
    if (start < 0) return;
    const word = text.slice(start, i);
    start = -1;
    if (redirect === 'out') stage.to = plain(word, ps); else if (!redirect) stage.words.push(word);
    else if (redirect === 'in') stage.inputs.push(word); else if (redirect === 'text') stage.texts.push(plain(word, ps));
    redirect = '';
  };
  const endStage = () => {
    endWord();
    redirect = '';
    if (stage.words.length || stage.inputs.length) stages.push(stage);
    stage = empty();
  };
  const endPipeline = () => { endStage(); if (stages.length) all.push(stages); stages = []; };
  while (i < text.length) {
    const c = text[i], next = text[i + 1];
    if (c === (ps ? '`' : '\\') && (next === '\n' || (next === '\r' && text[i + 2] === '\n'))) { endWord(); i += next === '\n' ? 2 : 3; }
    else if (c === '\n') {
      endWord();
      // 파이프 뒤의 줄바꿈은 파이프라인을 잇는다.
      if (stage.words.length || !stages.length) endPipeline();
      for (const mark of marks.splice(0)) {
        const end = heredocEnd(text, i, mark), body = text.slice(i, end);
        for (const each of [...all.slice(line).flat(), ...stages]) each.texts.push(body);
        i = end;
      }
      line = all.length;
      if (text[i] === '\n') i++;
    } else if (isSpace(c)) { endWord(); i++; }
    else if (c === '#' && start < 0) { while (i < text.length && text[i] !== '\n') i++; }
    else if (c === '&' && next === '>') { endWord(); redirect = 'out'; i += text[i + 2] === '>' ? 3 : 2; }
    else if (c === '|' && next !== '|') { endStage(); i += next === '&' ? 2 : 1; }
    else if (c === ';' || c === '&' || c === '|' || c === ')' || c === '}') { endPipeline(); i += next === c && c !== ')' && c !== '}' ? 2 : 1; }
    else if (c === '<') {
      endWord();
      const mark = !ps && next === '<' && text[i + 2] !== '<' && heredocMark(text, i);
      if (mark) { marks.push(mark[2]); i += mark[0].length; } else { const from = i; while (text[i] === '<') i++; redirect = { 1: 'in', 3: 'text' }[i - from] ?? 'err'; }
    } else if (c === '>') {
      const fd = start < 0 ? '' : text.slice(start, i);
      if (/^(?:\d|\*)$/.test(fd)) start = -1; else endWord();
      i += next === '>' ? 2 : 1;
      const copy = /^&(?:\d|-)/.exec(text.slice(i, i + 2));
      if (copy) { i += 2; redirect = ''; } else { if (text[i] === '&') i++; redirect = ['', '1', '*'].includes(fd) || !/^(?:\d|\*)$/.test(fd) ? 'out' : 'err'; }
    } else {
      if (start < 0) start = i;
      const end = skip(text, i, ps);
      if (c === '{' && text[i - 1] !== '$') stage.blocks.push(text.slice(i + 1, end - 1));
      i = end;
    }
  }
  endPipeline();
  return all;
}

const CONTROL = /^(?:if|elif|elseif|else|then|do|while|until|try|finally|!)$/i;
const CONDITION = /^(?:if|elseif|while|until|switch|foreach|for|catch|param)$/i;
const WRAPPERS = new Map([['sudo', ['-u', '-g']], ['nohup', []], ['time', ['-f', '-o']], ['timeout', ['-k', '-s']], ['command', []], ['exec', []], ['builtin', []], ['nice', ['-n']]]);

/** 실행 파일 이름. env·printenv 는 시스템의 것일 때만 그 이름으로 본다. */
export function executable(word, ps) {
  const file = plain(word, ps).toLowerCase(), base = file.split(/[\\/]/).at(-1).replace(/\.exe$/, '');
  return /^(?:env|printenv)$/.test(base) && /[\\/]/.test(file) && !/(?:^|[\\/])usr[\\/]bin[\\/]|^\/bin\//.test(file) ? '' : base;
}

/** 제어어·조건·대입·감싸는 명령을 건너뛴 자리부터. 값을 변수에 담는 PowerShell 문장은 출력하지 않으므로 빈 목록이다. */
export function commandStart(words, ps) {
  if (/^\$[\w:]+$/.test(words[0] ?? '') && /^[+?]*=/.test(words[1] ?? '')) return [];
  let i = 0;
  for (; i < words.length; i++) {
    const word = words[i];
    if (/^\$(?:[\w:]+|\{[\w:]+\})[+?]*=/.test(word)) return [];
    if (ps && CONDITION.test(word) && words[i + 1]?.startsWith('(')) { i++; continue; }
    if (CONTROL.test(word) || /^(?:if|elseif|while|until|switch|foreach|for|catch|param)\(/i.test(word) || /^[A-Za-z_]\w*\+?=/.test(word)) continue;
    const wrapper = executable(word, ps), values = WRAPPERS.get(wrapper);
    if (!values) break;
    if (wrapper === 'command' && /^-[vV]/.test(words[i + 1] ?? '')) return [];
    while (words[i + 1]?.startsWith('-')) if (values.includes(words[++i])) i++;
    if (wrapper === 'timeout') i++;
  }
  return words.slice(i);
}

/** 거르개가 비밀이 아닌 이름만 남기는지. `^NAME=` 은 그 이름만, 나머지는 세 글자 이상의 이름 조각이어야 한다. */
function safeFilter(pattern) {
  return pattern.split(/\\?\|/).every(part => {
    const exact = /^\^([A-Za-z_]\w*)=$/.exec(part), name = /^[\^(.*]*([A-Za-z]\w{2,})[)$=.*]*$/.exec(part)?.[1];
    return exact ? !SECRET.test(exact[1]) : name !== undefined && !SECRET_HINT.test(name) && !VENDOR.test(name);
  });
}

/** PowerShell 식이 이름만 쓰고 값은 길이로만 쓰는지. */
const namesOnly = text => {
  const rest = text.replace(/(?:\$_)?\.Value\.Length/gi, '');
  return /\.(?:Name|Key)\b/i.test(rest) && !/\.Value\b/i.test(rest) && !/\$_(?:[^.\w]|$)/.test(rest);
};

/** 글은 버리고 개수나 있는지만 남기는 단계인지. */
function countsOnly(stage, ps) {
  const [first, ...rest] = commandStart(stage.words, ps), args = rest.map(word => plain(word, ps));
  switch (first === undefined ? '' : executable(first, ps)) {
    case 'wc': case 'measure-object': case 'measure': case 'out-null': return true;
    case 'grep': case 'egrep': case 'rg': return args.some(arg => /^(?:-[A-Za-z]*[qc][A-Za-z]*|--quiet|--count)$/.test(arg));
    case 'select-string': case 'sls': return args.some(arg => /^-quiet$/i.test(arg));
    default: return false;
  }
}

/** 환경변수 목록을 받아 이름·개수·비밀이 아닌 줄만 남기는 단계인지. */
function keepsSafe(stage, ps) {
  const words = commandStart(stage.words, ps);
  if (!words.length) return false;
  const args = words.slice(1).map(word => plain(word, ps)), all = args.join(' ');
  const named = args.filter(arg => !arg.startsWith('-'));
  switch (executable(words[0], ps)) {
    case 'wc': case 'measure-object': case 'measure': case 'out-null': return true;
    case 'cut': return /-d ?=/.test(all) && /-f ?1(?:$|[^\d,-])/.test(all);
    case 'sed': return args.some(arg => /s[/|,#]=\.\*[/|,#]/.test(arg));
    case 'awk': case 'gawk': return /-F ?=/.test(all) && all.includes('$1') && !/\$0|\$[2-9]|\$NF|print\s*[;}]/.test(all);
    case 'grep': case 'egrep': case 'rg': case 'findstr': {
      const has = (short, long) => args.some(arg => arg === long || /^-[A-Za-z]+$/.test(arg) && arg.includes(short));
      if (has('q', '--quiet') || has('c', '--count')) return true;
      const patterns = named.filter(arg => !/^\/[a-z]$/i.test(arg));
      if (has('v', '--invert-match') || args.some(arg => /^\/v$/i.test(arg)) || !patterns.length) return false;
      return patterns.every(safeFilter) || (has('o', '--only-matching') && patterns.every(arg => /^\^\[\^=\][*+]$/.test(arg)));
    }
    case 'select-string': case 'sls':
      if (args.some(arg => /^-quiet$/i.test(arg))) return true;
      return named.length > 0 && !args.some(arg => /^-notmatch$/i.test(arg)) && named.every(safeFilter);
    case 'select-object': case 'select': case 'format-table': case 'ft': case 'format-list': case 'fl': {
      const fields = named.flatMap(arg => arg.split(',')).filter(Boolean);
      return fields.some(field => /^(?:name|key)$/i.test(field)) && fields.every(field => /^(?:name|key|\d+)$/i.test(field));
    }
    case 'foreach-object': case 'foreach': case '%': return /^(?:-MemberName )?(?:name|key)$/i.test(all) || namesOnly(words.slice(1).join(' '));
    case 'where-object': case 'where': case '?': {
      const text = words.slice(1).join(' '), patterns = [...text.matchAll(/-c?i?(?:like|match|eq)\s+["']([^"']*)["']/gi)].map(found => found[1]);
      return /\b(?:Name|Key)\b/i.test(text) && !/\bValue\b|-c?i?not|-c?i?ne\b|!/i.test(text) && patterns.length > 0 && patterns.every(safeFilter);
    }
    default: return false;
  }
}

const DISCARDED = /^(?:\/dev\/null|\$null|nul)$/i;
const ON_SCREEN = /^(?:\/dev\/(?:stdout|stderr|tty)|con)$/i;
/** 받은 글을 그대로 다시 내는 명령. */
const PASSES = new Set(['cat', 'tee', 'head', 'tail', 'sort', 'uniq', 'tr', 'base64', 'xxd', 'od', 'rev', 'out-string', 'out-host', 'write-output', 'write-host']);

/** 목록 전체를 내는 명령의 결과가 거르지 않고 남는지. */
const dumped = (flow, ps, safe = keepsSafe) => !flow.some(({ to }) => to !== undefined && DISCARDED.test(to)) && !flow.slice(1).some(stage => safe(stage, ps));
/** 값 하나가 화면까지 가는지. 파일이나 다른 명령으로 넘기는 것은 출력이 아니다. */
const shown = (flow, ps) => flow.every(({ to }) => to === undefined || ON_SCREEN.test(to))
  && flow.slice(1).every(({ words }) => !words.length || PASSES.has(executable(commandStart(words, ps)[0] ?? '', ps)));

/** 첫 단계의 안쪽 명령이 낸 글을 받는 단계들. 첫 단계는 돌린 파일만 남긴다. */
const received = ([{ to }, ...later]) => [{ words: [], blocks: [], to }, ...later];

const SAFE_MEMBER = /^\.(?:Name|Keys?|Count|Length)\b/i;

/** 출력할 글 안에 비밀 이름의 변수가 값 그대로 있는지. */
function reveals(word, flow, ps, depth) {
  let quoted = false;
  for (let i = 0; i < word.length;) {
    const c = word[i], rest = word.slice(i);
    if (escapes(word, i, ps)) { i += 2; continue; }
    if (c === '"') { quoted = !quoted; i++; continue; }
    if (c === "'" && !quoted) { i = skip(word, i, ps); continue; }
    const open = c === '$' && word[i + 1] === '(' ? i + 1 : (c === '(' && !quoted) || (c === '`' && !ps) ? i : -1;
    if (open >= 0) {
      const end = skip(word, open, ps);
      if (!SAFE_MEMBER.test(word.slice(end)) && printed(word.slice(open + 1, end - 1), received(flow), ps, depth + 1)) return true;
      i = end;
      continue;
    }
    if (c === '$') {
      const env = /^\$(?:env:(\w+)|\{env:(\w+)\})/i.exec(rest), name = env ? env[1] ?? env[2] : ps ? undefined
        : (/^\$([A-Z][A-Z0-9_]*)/.exec(rest) ?? /^\$\{([A-Z][A-Z0-9_]*)(?:\}|:?[-=?])/.exec(rest))?.[1];
      // 문자열 밖의 `.Length`·`.Substring(0, 4)` 는 값 그대로가 아니다.
      if (name && SECRET.test(name) && !(env && !quoted && /^[.[]/.test(rest.slice(env[0].length)))) return true;
    }
    i++;
  }
  return false;
}

// 한 줄 코드의 식이 내는 것. 뒤로 갈수록 많이 낸다. MAPPING 은 환경변수 객체 자체라 이름으로 고르거나 이름만 돌 수 있다.
const NOTHING = 0, ONE = 1, MAPPING = 2, VALUES = 3;
// shortcut: 한 줄 코드는 앞의 이만큼만 읽는다. 값마다 식을 훑어 길이의 제곱으로 느려지기 때문이다. 더 긴 코드에서 새면 훑기를 줄이고 늘린다.
const MAX_TOKENS = 4_000;

// 첫 묶음은 주석, 둘째 묶음은 문자열, 나머지는 낱말과 기호다.
const JS_TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|`(?:[^`\\]|\\[\s\S])*`?)|[A-Za-z0-9_$]+|\.\.\.|[=!]==?|=>|&&|\|\||\?\?|\?\.|\+=|[^ \t\r]/gu;
const PY_TOKEN = /(#[^\n]*)|([rRbBuUfF]{0,2}(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?))|[A-Za-z0-9_$]+|[=!]=|\+=|\*\*|[^ \t\r]/gu;
const JS_PART = /\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g, PY_PART = /\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g;
/** 괄호 앞에 와도 함수 이름이 아닌 낱말. */
const KEYWORD = /^(?:return|in|of|and|or|not|else|yield|await|case|is)$/;
/** 받은 값을 담아 돌려주는 함수. 여기에 없는 함수의 결과는 값으로 보지 않는다. */
const CARRIES = /^(?:stringify|inspect|entries|values|fromEntries|from|assign|freeze|structuredClone|String|Map|concat|btoa|map|flatMap|reduce|dict|list|sorted|set|tuple|reversed|enumerate|str|repr|format|pformat|dumps|join|b64encode)$/;
/** 파이썬에서 객체를 그대로 받으면 이름만 도는 함수. */
const ITERATES = /^(?:list|sorted|set|tuple|reversed|enumerate|join|map)$/;
/** 여러 값을 개수·자리·이름·참거짓으로 바꾸는 멤버. */
const COUNTS = /^(?:length|size|some|every|includes|has|keys|indexOf|lastIndexOf|findIndex|findLastIndex|__len__)$/;
/** 파이썬 map 에 그대로 넘기면 길이·자료형·참거짓이나 짝의 이름만 남기는 함수. */
const MEASURES = /^(?:len|type|bool|(?:operator\.)?itemgetter\(0\))$/;
const isCallback = token => token === '=>' || token === 'function';
/** 값 하나를 거의 그대로 돌려주는 메서드. 나머지(length·slice·startsWith 등)의 결과는 값 그대로가 아니다. */
const SAME_TEXT = /^(?:toString|valueOf|trim|strip|split|encode|decode|concat|upper|lower|toUpperCase|toLowerCase)$/;
const OPENS = /^[([{]$/, CLOSES = /^[)\]}]$/;

const isWord = token => /^[A-Za-z0-9_$]/.test(token ?? '');
const callable = token => isWord(token) && !KEYWORD.test(token);
/** 뒤의 `(`·`[` 가 호출이나 찾아보기인지. */
const isTarget = token => callable(token) || token === ')' || token === ']';

/** 코드를 조각으로 나눈다. 문자열은 앞에 `"` 를 붙여 적고, 글 안에 끼운 식은 괄호로 편다. `a['b']` 는 `a.b` 로 적는다. */
function tokenize(source, python) {
  const out = [];
  for (const [token, comment, literal] of source.matchAll(python ? PY_TOKEN : JS_TOKEN)) {
    if (comment) continue;
    if (out.at(-1) === '?.') { out.pop(); if (token !== '[' && token !== '(') out.push('.'); }
    if (literal) {
      const filled = python ? /^[a-z]*f/i.test(literal) : literal[0] === '`';
      const parts = filled ? [...literal.replaceAll('{{', '').matchAll(python ? PY_PART : JS_PART)] : [];
      if (parts.length) out.push('(', ...parts.flatMap(part => ['+', '(', ...tokenize(part[1], python), ')']), ')');
      else out.push(`"${literal.replace(/^[A-Za-z]*["'`]+|["'`]+$/g, '')}`);
    } else if (token === ']' && out.length > 2 && out.at(-1)[0] === '"' && out.at(-2) === '[' && isTarget(out.at(-3))) out.splice(-2, 2, '.', out.at(-1).slice(1));
    else out.push(token);
  }
  return out;
}

/** 한 줄 코드 하나. 괄호의 짝과 바깥 괄호, 환경변수가 담긴 변수의 이름을 안다. */
class Code {
  constructor(source, python) {
    Object.assign(this, { python, tokens: [], parent: [], pair: [], names: new Map() });
    const open = [];
    for (const token of tokenize(source, python).slice(0, MAX_TOKENS)) {
      const at = this.tokens.length;
      if (token === '\n' && open.length && this.tokens[open.at(-1)] !== '{') continue;
      if (CLOSES.test(token) && open.length) { this.pair[at] = open.pop(); this.pair[this.pair[at]] = at; }
      this.parent.push(open.at(-1) ?? -1);
      if (OPENS.test(token)) open.push(at);
      this.tokens.push(token === '\n' ? ';' : token);
    }
    for (const at of open) this.pair[at] = this.tokens.length;
    for (let at = 1; at < this.tokens.length; at++) this.remember(at);
  }

  after(open) { return Math.min(this.pair[open] + 1, this.tokens.length); }

  /** at 에서 끝나는 `a.b(c).d` 꼴의 첫 자리. */
  begin(at) {
    const { tokens, pair } = this;
    for (;;) {
      if (CLOSES.test(tokens[at])) at = pair[at] ?? at;
      if (at > 0 && /^[([]$/.test(tokens[at]) && isTarget(tokens[at - 1])) at--;
      else if (at > 1 && tokens[at - 1] === '.') at -= 2;
      else return at;
    }
  }

  /** from 부터 같은 깊이에서 stop 이 맞는 첫 자리. 없으면 to. */
  until(from, to, stop) {
    while (from < to && !stop.test(this.tokens[from])) from = OPENS.test(this.tokens[from]) ? this.after(from) : from + 1;
    return Math.min(from, to);
  }

  /** 이름으로 값 하나를 고를 때. 변수로 고르면 코드가 이름을 모두 도는지, 비밀 이름을 적었는지로 짐작한다. */
  chosen(key = '') {
    const { tokens } = this, secret = token => token[0] === '"' && SECRET.test(token.slice(1));
    if (key[0] === '"') return secret(key) ? ONE : NOTHING;
    const loops = tokens.some((_, at) => {
      if (this.mapping(at) !== MAPPING) return false;
      const start = this.begin(at), before = tokens[start - 1];
      return (/^(?:in|of)$/.test(before) && tokens.slice(Math.max(0, start - 5), start).includes('for')) || (tokens[at + 1] === '.' && tokens[at + 2] === 'keys')
        || (before === '(' && /^(?:keys|ownKeys|getOwnPropertyNames|list|sorted|set)$/.test(tokens[start - 2]));
    });
    return loops ? VALUES : tokens.some(secret) ? ONE : NOTHING;
  }

  /** at 의 낱말이 환경변수 객체이거나 거기서 온 변수일 때 내는 것. */
  mapping(at) {
    const { tokens, python } = this, token = tokens[at], owner = at > 1 && tokens[at - 1] === '.' ? tokens[at - 2] : undefined;
    if (python ? /^environb?$/.test(token) : token === 'env' && owner !== undefined && (/^(?:process|Bun)$/.test(owner)
      || (owner === ')' && /^"(?:node:)?process$/.test(tokens[at - 3])) || (owner === 'Deno' && /^(?:toObject|get)$/.test(tokens[at + 2])))) return MAPPING;
    return owner === undefined ? this.names.get(token) ?? NOTHING : NOTHING;
  }

  /** to 앞까지 붙은 `.이름`·`.메서드()`·`[자리]` 를 지난 뒤에 남는 것과 그 다음 자리. */
  follow(kind, at, to) {
    const { tokens, python } = this;
    while (kind && at < to && (tokens[at] === '[' || (tokens[at] === '.' && at + 1 < tokens.length))) {
      const index = tokens[at] === '[', member = index ? '' : tokens[at + 1], call = !index && tokens[at + 2] === '(';
      const end = index ? this.after(at) : call ? this.after(at + 2) : at + 2;
      if (kind === MAPPING) {
        if (index) kind = this.chosen(tokens[at + 1]);
        else if (!call) kind = SECRET.test(member) ? ONE : NOTHING;
        else if (/^(?:get|pop|setdefault|__getitem__)$/.test(member)) kind = this.chosen(tokens[at + 3]);
        else if (!/^(?:toObject|copy)$/.test(member)) kind = python && /^(?:items|values)$/.test(member) ? VALUES : NOTHING;
      } else if (kind === ONE) kind = SAME_TEXT.test(member) ? ONE : NOTHING;
      // 콜백이 무엇을 내는지는 그 안에서 따로 본다.
      else if (index ? tokens[at + 1] === '0' && tokens[at + 2] === ']' : COUNTS.test(member)
        || (/^(?:map|flatMap|forEach|reduce)$/.test(member) && tokens.slice(at + 3, end).some(isCallback))
        || (member === 'map' && tokens[at + 3] === 'Boolean' && tokens[at + 4] === ')')) kind = NOTHING;
      at = end;
    }
    return [kind, at];
  }

  /** 참·거짓이나 비교로만 쓰는 자리, 또는 반복 변수를 적은 자리인지. */
  tested(start, end, from, to) {
    const { tokens, python, pair } = this;
    if (start > from && /^(?:!|not|typeof|[=!]==?|if|elif|while|in|is|of)$/.test(tokens[start - 1])) return true;
    if (end < to && /^(?:&&|[=!]==?|=>|is|not|and|in|of|instanceof)$/.test(tokens[end])) return true;
    if (python) for (let at = start - 1; at >= 0 && (isWord(tokens[at]) || tokens[at] === ','); at--) if (tokens[at] === 'lambda') return true;
    if (!python) { const next = this.until(end, to, /^(?:[?,;:)\]}]|=>)$/); return next < to && tokens[next] === '?'; }
    for (let at = start - 1; at >= from; at--) {
      if (CLOSES.test(tokens[at])) at = pair[at] ?? at;
      else if (/^(?:if|elif|while)$/.test(tokens[at])) return true;
      else if (/^(?:[,;:([{]|else|for|in)$/.test(tokens[at])) return false;
    }
    return false;
  }

  /** from 부터 to 앞까지의 식을 출력하면 나오는 것. */
  leak(from, to) {
    let most = NOTHING;
    for (let at = from; at < to && most < VALUES;) {
      most = Math.max(most, this.reaches(at, from, to));
      // 모르는 함수의 괄호 안에서는 나오는 것이 없다.
      at = at > from && this.tokens[at] === '(' && callable(this.tokens[at - 1]) && !CARRIES.test(this.tokens[at - 1]) ? this.after(at) : at + 1;
    }
    return most;
  }

  /** at 의 낱말에서 나온 값이 바깥 함수들을 지나 식 끝까지 남는지. */
  reaches(at, from, to) {
    const { tokens, python, parent } = this;
    const getenv = python && /^getenvb?$/.test(tokens[at]) && tokens[at + 1] === '(';
    let [kind, end] = getenv ? this.follow(this.chosen(tokens[at + 2]), this.after(at + 1), to) : this.follow(this.mapping(at), at + 1, to);
    let start = kind ? this.begin(at) : at;
    while (kind) {
      const before = start > from ? tokens[start - 1] : '', names = python && kind === MAPPING;
      if (this.tested(start, end, from, to) || (names && before === '*')) return NOTHING;
      const open = parent[start];
      if (open < from) return kind;
      const bracket = tokens[open], callee = open > 0 && bracket !== '{' ? tokens[open - 1] : undefined;
      if (bracket === '[' && isTarget(callee)) return NOTHING;
      const called = bracket === '(' && callable(callee);
      if (called && (!CARRIES.test(callee) || (names && ITERATES.test(callee)) || this.converts(open, start))) return NOTHING;
      const whole = called ? /^(?:dict|assign|freeze|structuredClone)$/.test(callee) : bracket === '(' || (bracket === '{' && /^(?:\.\.\.|\*\*)$/.test(before));
      start = this.begin(open);
      [kind, end] = this.follow(kind === MAPPING && !whole ? VALUES : kind, this.after(open), to);
    }
    return NOTHING;
  }

  /** open 의 함수가 start 의 값들을 콜백에 넘기거나 길이·이름으로만 바꾸는지. 콜백이 무엇을 내는지는 그 안에서 따로 본다. */
  converts(open, start) {
    const { tokens, pair, python } = this, callee = tokens[open - 1], end = pair[open], lambda = python && tokens[open + 1] === 'lambda';
    const comma = this.until(lambda ? this.until(open + 1, end, /^:$/) + 1 : open + 1, end, /^,$/);
    if (!python) return callee === 'from' && start < comma && tokens.slice(comma, end).some(isCallback);
    return start > comma && ((lambda && /^(?:map|reduce)$/.test(callee)) || (callee === 'map' && MEASURES.test(tokens.slice(open + 1, comma).join(''))));
  }

  /** from 부터 to 앞까지에 값이 그대로 쓰인 자리가 있는지. 모르는 함수에 넘긴 것도 센다. */
  uses(from, to) {
    for (let at = from; at < to; at++) {
      const [kind, end] = this.follow(this.mapping(at), at + 1, to);
      if (kind && !this.tested(this.begin(at), end, from, to)) return true;
    }
    return false;
  }

  /** at 에서 시작하는 콜백이 환경변수 값을 받으면 그 매개변수(from 부터 to 앞까지)의 이름을 적는다. body 는 본문의 첫 자리다. */
  callback(at, from, to, body) {
    const { tokens, parent, pair, python } = this, open = parent[at];
    if (open < 1 || tokens[open] !== '(') return;
    const method = tokens[open - 1], end = pair[open], next = this.until(body, end, /^,$/);
    let source, last = next;
    if (python) {
      if (!/^(?:map|reduce)$/.test(method)) return;
      last = method === 'map' ? end : this.until(next + 1, end, /^,$/);
      source = [next + 1, last];
    } else if (open < 3 || tokens[open - 2] !== '.') return;
    else source = method === 'from' ? [open + 1, this.until(open + 1, end, /^,$/)] : [this.begin(open), open - 2];
    if (this.leak(...source) !== VALUES) return;
    if (method !== 'reduce') { this.receives(from, to); return; }
    // 모으는 변수는 첫 값 없이 시작하거나 본문이 값을 그대로 쓸 때만 값을 담는다.
    const comma = this.until(from, to, /^,$/);
    if (comma < to) this.receives(comma + 1, this.until(comma + 1, to, /^,$/));
    if (last >= end || this.uses(body, next)) this.receives(from, comma);
  }

  /** from 부터 to 앞까지 적은 변수 가운데 값을 받는 것. 환경변수 짝을 받는 `[k, v]` 는 뒤의 것이고 `[k]` 에는 없다. */
  receives(from, to) {
    const { tokens, python, names, pair } = this, open = python ? -1 : tokens.indexOf('[', from), paired = open >= 0 && open < to;
    const list = (paired ? tokens.slice(open + 1, pair[open]) : tokens.slice(from, to)).filter(token => token === ',' || (isWord(token) && !/^(?:const|let|var)$/.test(token)));
    const name = paired || python ? list.findLast(isWord) : list.find(isWord);
    if (name !== undefined && !(paired && !list.includes(','))) names.set(name, VALUES);
  }

  /** at 의 대입·반복·콜백이 환경변수를 변수에 담으면 그 이름을 적는다. */
  remember(at) {
    const { tokens, pair, names, python } = this, token = tokens[at], before = tokens[at - 1];
    if (token === '=' || token === '+=') {
      const end = this.until(at + 1, tokens.length, /^[,;)\]}]$/), kind = this.leak(at + 1, end);
      if (isWord(before) && !(at > 1 && tokens[at - 2] === '.')) { if (kind) names.set(before, kind); else if (token === '=' && end > at + 1) names.delete(before); }
      else if (before === '}' && !python) for (let i = (pair[at - 1] ?? at) + 1; i < at - 1; i++) {
        if (kind === MAPPING && SECRET.test(tokens[i]) && isWord(tokens[i])) names.set(tokens[i + 1] === ':' ? tokens[i + 2] : tokens[i], ONE);
        if (tokens[i] === 'env' && tokens[at + 1] === 'process' && end === at + 2) names.set('env', MAPPING);
      }
    } else if (token === 'in' || token === 'of') {
      let from = at - 1;
      while (from >= 0 && !/^(?:for|in|of|if|;)$/.test(tokens[from])) from--;
      if (from >= 0 && tokens[from] === 'for' && this.leak(at + 1, this.until(at + 1, tokens.length, /^(?:[:;)\]}]|if|for|else)$/)) === VALUES) this.receives(from + 1, at);
    } else if (token === '=>') {
      const from = before === ')' ? pair[at - 1] ?? at - 1 : at - 1;
      if (from < at - 1) this.callback(from, from + 1, at - 1, at + 1); else this.callback(from, from, at, at + 1);
    } else if (python ? token === 'lambda' : token === 'function') {
      const from = python ? at + 1 : this.until(at + 1, tokens.length, /^[(;]$/) + 1, to = python ? this.until(from, tokens.length, /^[:;]$/) : pair[from - 1];
      if (to !== undefined) this.callback(at, from, to, to + 1);
    }
  }

  /** at 의 낱말이 출력 함수면 그것이 내는 것. */
  prints(at) {
    const { tokens, parent, pair, python } = this, token = tokens[at], owner = at > 1 && tokens[at - 1] === '.' ? tokens[at - 2] : '', open = parent[at];
    if (python ? !/^(?:print|pprint|pp)$/.test(token) && !(/^(?:write|writelines)$/.test(token) && /^(?:stdout|stderr|buffer)$/.test(owner))
      : owner !== 'console' && !(/^(?:write|end)$/.test(token) && /^(?:stdout|stderr)$/.test(owner))) return NOTHING;
    if (tokens[at + 1] === '(') return this.leak(at + 2, pair[at + 1]);
    // 출력 함수 자체를 넘기는 `map(print, 값들)` 과 `값들.forEach(console.log)`.
    if (open < 3 || !(python ? tokens[at + 1] === ',' : tokens[open - 2] === '.')) return NOTHING;
    return (python ? this.leak(at + 2, pair[open]) : this.leak(this.begin(open), open - 2)) === VALUES ? VALUES : NOTHING;
  }

  /** 코드를 돌리면 화면에 나오는 것. evaluated 는 마지막 식의 값도 찍는 -p 다. */
  shows(evaluated) {
    const { tokens, parent } = this;
    let most = tokens.reduce((found, _, at) => Math.max(found, this.prints(at)), NOTHING), to = tokens.length;
    if (!evaluated) return most;
    while (to && tokens[to - 1] === ';') to--;
    let from = to;
    while (from && !(tokens[from - 1] === ';' && parent[from - 1] === -1)) from--;
    return Math.max(most, this.leak(from, to));
  }
}

/** 인터프리터의 인자로 준 한 줄 코드가 내는 것. 한 줄 코드가 아니면 NOTHING. */
function inlineShows(name, args) {
  const python = /^(?:python|py)[0-9.]*$/.test(name);
  if (!python && !/^(?:node|nodejs|bun|deno)$/.test(name)) return NOTHING;
  let evaluates = false, prints = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i], given = (python ? /^-[bBdEhiIOPqRsSuvVx]*c([\s\S]*)$/ : /^--(?:eval|print)=([\s\S]*)$/).exec(arg);
    if (given) return new Code(given[1] || (python && args[i + 1]) || '', python).shows(prints || arg.startsWith('--print'));
    if (!python && /^(?:-e|-p|-pe|--eval|--print)$/.test(arg)) { evaluates = true; prints ||= arg.includes('p'); }
    else if (name === 'deno' && arg === 'eval' && !evaluates) evaluates = true;
    else if ((python ? /^-[XW]$/ : /^(?:-r|-C|--(?:require|import|loader|experimental-loader|conditions|input-type|env-file|ext|config))$/).test(arg)) i++;
    else if (!arg.startsWith('-') || arg === '-' || (python && arg === '-m')) return evaluates ? new Code(arg, false).shows(prints) : NOTHING;
  }
  return NOTHING;
}

/** 낱말들로 된 명령 하나가 값을 내는지. flow 는 이 단계와 그 뒤의 단계들이다. */
function commandPrints(words, flow, ps, depth) {
  if (!words.length) return false;
  const [first] = words, args = words.slice(1).map(word => plain(word, ps)), alone = words.length === 1;
  const group = /^[$@]?\(/.exec(first);
  if (group && (ps || first[0] === '(')) {
    const end = skip(first, group[0].length - 1, ps);
    return alone && !SAFE_MEMBER.test(first.slice(end)) && printed(first.slice(group[0].length, end - 1), received(flow), ps, depth + 1);
  }
  const all = /^\[(?:System\.)?Environment\]::GetEnvironmentVariables\([^()]*\)(.*)$/i.exec(first);
  if (all) return alone && /^(?:\.Values|\.GetEnumerator\(\))?$/i.test(all[1]) && dumped(flow, ps);
  const single = /^\[(?:System\.)?Environment\]::GetEnvironmentVariable\(\s*["']([^"']+)["'][^()]*\)$/i.exec(first);
  if (single) return alone && SECRET.test(single[1]) && shown(flow, ps);
  // PowerShell 은 식 하나만 적어도 그 값을 낸다.
  if (ps && alone && /^"?\$(?:env:|\{env:)/i.test(first)) return shown(flow, ps) && reveals(first, flow, ps, depth);
  const name = executable(first, ps);
  switch (name) {
    case 'env': {
      let at = 0, clean = false;
      for (; at < args.length; at++) {
        const arg = args[at];
        if (/^(?:-S|--split-string|--help|--version)/.test(arg)) return false;
        if (arg === '-' || arg === '-i' || arg === '--ignore-environment') clean = true;
        else if (['-u', '-C', '--unset', '--chdir'].includes(arg)) at++;
        else if (!arg.startsWith('-') && !/^[A-Za-z_]\w*=/.test(arg)) break;
      }
      return at < args.length ? commandPrints(commandStart(words.slice(at + 1), ps), flow, ps, depth + 1) : !clean && dumped(flow, ps);
    }
    case 'printenv': {
      if (args.some(arg => /^--(?:help|version)$/.test(arg))) return false;
      const names = args.filter(arg => !arg.startsWith('-'));
      return names.length ? names.some(arg => SECRET.test(arg)) && shown(flow, ps) : dumped(flow, ps);
    }
    case 'get-childitem': case 'gci': case 'dir': case 'ls': case 'get-item': case 'gi':
    case 'get-content': case 'gc': case 'cat': case 'type': {
      const found = args.map(arg => /^(?:Microsoft\.PowerShell\.Core\\Environment::|env:)[\\/]?(.*)$/i.exec(arg)?.[1]).find(rest => rest !== undefined);
      if (found === undefined || args.some(arg => /^-name$/i.test(arg))) return false;
      if (/^(?:get-content|gc|cat|type)$/.test(name)) return SECRET.test(found) && shown(flow, ps);
      return (found === '' || (found.includes('*') ? !safeFilter(found) : SECRET.test(found))) && dumped(flow, ps);
    }
    case 'echo': case 'printf': case 'write-output': case 'write-host': case 'write':
      return shown(flow, ps) && words.slice(1).some(word => reveals(word, flow, ps, depth));
    case 'bash': case 'sh': case 'zsh': case 'dash': {
      const at = args.findIndex(arg => /^-[a-z]*c$/.test(arg));
      return at >= 0 && at + 1 < args.length && printed(args[at + 1], received(flow), false, depth + 1);
    }
    case 'powershell': case 'pwsh': {
      const at = args.findIndex(arg => /^-c(?:ommand)?$/i.test(arg));
      return (at >= 0 || !args[0]?.startsWith('-')) && printed(args.slice(at + 1).join(' '), received(flow), true, depth + 1);
    }
    default: {
      // 객체를 통째로 찍으면 한 줄에 여러 값이 섞이므로 줄을 고르는 거르개는 믿지 않는다.
      const kind = inlineShows(name, args);
      return kind === ONE ? shown(flow, ps) : kind !== NOTHING && dumped(flow, ps, countsOnly);
    }
  }
}

/** 글로 적은 명령이 값을 내는지. after 는 이 결과를 받는 바깥 단계들이다. */
function printed(text, after, ps, depth) {
  if (depth > MAX_DEPTH) return false;
  return pipelines(text, ps).some(stages => stages.some((stage, at) => {
    const words = commandStart(stage.words, ps), flow = [...stages.slice(at), ...after];
    if (!words.length) return false;
    // 중괄호 안의 명령도 그 자리에서 출력한다.
    return stage.blocks.some(block => printed(block, received(flow), ps, depth + 1)) || commandPrints(words, flow, ps, depth);
  }));
}

/** 셸 도구 호출의 명령과, 그것을 PowerShell 로 읽을지(ps). 읽지 못할 입력이면 null. name 은 소문자로 적은 도구 이름이다. */
export function shellCommand(name, input) {
  const command = input?.command ?? input?.cmd, ps = name === 'powershell';
  if (typeof command === 'string') return { command, ps: ps || POWERSHELL.test(command) };
  if (!Array.isArray(command) || !command.every(word => typeof word === 'string')) return null;
  return { command: command.map(word => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)).join(' '), ps };
}

/** 셸 도구 호출이 환경변수 값을 그대로 내는지. */
export function dumpsEnv(tool, input) {
  const name = typeof tool === 'string' ? tool.toLowerCase() : '', call = SHELL_TOOLS.has(name) ? shellCommand(name, input) : null;
  return call !== null && printed(call.command, [], call.ps, 0);
}
