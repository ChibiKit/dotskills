/**
 * 환경변수 값을 그대로 출력하는 셸 명령을 알아본다. 디스크와 환경변수를 보지 않고 명령의 글만 읽는다.
 * 엔진의 짝은 engine/src/hook/env_dump.rs 이고, 두 쪽은 tests/env-dump-guard.test.mjs 의 명령 목록으로 견준다.
 *
 * 막는 것: 거르지 않은 env·printenv·Get-ChildItem Env:·GetEnvironmentVariables(), 비밀 이름의 변수를 화면에 내는 echo·printf·Write-Output·printenv 등.
 * 넘기는 것: 이름이나 개수만 남기는 파이프, 존재 확인, 가린 값, 파일이나 다른 명령으로 넘기는 값, `env A=1 명령`.
 * shortcut: 실수로 찍는 것을 막는 그물이지 샌드박스가 아니다. `set`·`export -p`·다른 언어의 한 줄 코드(node -e 등)·스크립트 파일 안은 보지 않는다. 그쪽에서 새는 일이 보이면 넓힌다.
 */
export const GUIDANCE = '환경변수 값이 그대로 출력되는 명령이라 막았습니다. 값 대신 존재나 이름만 확인하십시오: `Test-Path Env:<NAME>`, `Get-ChildItem Env: | Select-Object Name`, `[ -n "$VAR" ]`.';

const SHELL_TOOLS = new Set(['bash', 'powershell', 'shell', 'shell_command', 'exec_command']);
// 호스트에 따라 Bash 라는 이름으로 PowerShell 명령이 온다.
const POWERSHELL = /\$env:|\$\{env:|\benv:|::GetEnv|\b(?:Write-(?:Output|Host)|Get-ChildItem)\b/i;
const MAX_DEPTH = 8;

const SECRET = /(?:^|_)(?:API_?KEY|TOKEN|PRIVATE_KEY|PASSWD)$|PASSWORD$|(?:^|_)SECRET/i;
// 일부만 적은 거르개는 비밀 이름까지 잡을 수 있다.
const SECRET_HINT = /KEY|TOKEN|SECRET|PASS|CRED|AUTH|PRIVATE|API$|(?:^|_)PAT$/i;
const VENDOR = /^(?:AWS|AZURE|ANTHROPIC|CLAUDE|OPENAI|GEMINI|GOOGLE|GITHUB|GITLAB|GH|HF|STRIPE|SLACK|TYPESAFE|DATABASE|DB|NPM)_?$/i;

const isSpace = c => c !== undefined && /\s/.test(c);
/** 역슬래시는 Windows 경로에도 쓰이므로 글자나 숫자 앞에서는 이스케이프로 보지 않는다. */
const escapes = (text, i, ps) => i + 1 < text.length && (ps ? text[i] === '`' : text[i] === '\\' && !/[A-Za-z0-9]/.test(text[i + 1]));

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
function skip(text, i, ps, depth = 0) {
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
function plain(word, ps) {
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
 * 명령을 파이프라인들로 나눈다. 단계마다 낱말(따옴표 그대로), 중괄호 안의 글, 표준 출력을 돌린 파일(to)을 적는다.
 * @returns {{words:string[], blocks:string[], to?:string}[][]}
 */
function pipelines(text, ps) {
  const all = [], marks = [];
  let stages = [], stage = { words: [], blocks: [] }, start = -1, redirect = '', i = 0;
  const endWord = () => {
    if (start < 0) return;
    const word = text.slice(start, i);
    start = -1;
    if (redirect === 'out') stage.to = plain(word, ps); else if (!redirect) stage.words.push(word);
    redirect = '';
  };
  const endStage = () => {
    endWord();
    redirect = '';
    if (stage.words.length) stages.push(stage);
    stage = { words: [], blocks: [] };
  };
  const endPipeline = () => { endStage(); if (stages.length) all.push(stages); stages = []; };
  while (i < text.length) {
    const c = text[i], next = text[i + 1];
    if (c === (ps ? '`' : '\\') && (next === '\n' || (next === '\r' && text[i + 2] === '\n'))) { endWord(); i += next === '\n' ? 2 : 3; }
    else if (c === '\n') {
      endWord();
      // 파이프 뒤의 줄바꿈은 파이프라인을 잇는다.
      if (stage.words.length || !stages.length) endPipeline();
      for (const mark of marks.splice(0)) i = heredocEnd(text, i, mark);
      if (text[i] === '\n') i++;
    } else if (isSpace(c)) { endWord(); i++; }
    else if (c === '#' && start < 0) { while (i < text.length && text[i] !== '\n') i++; }
    else if (c === '&' && next === '>') { endWord(); redirect = 'out'; i += text[i + 2] === '>' ? 3 : 2; }
    else if (c === '|' && next !== '|') { endStage(); i += next === '&' ? 2 : 1; }
    else if (c === ';' || c === '&' || c === '|' || c === ')' || c === '}') { endPipeline(); i += next === c && c !== ')' && c !== '}' ? 2 : 1; }
    else if (c === '<') {
      endWord();
      const mark = !ps && next === '<' && text[i + 2] !== '<' && heredocMark(text, i);
      if (mark) { marks.push(mark[2]); i += mark[0].length; } else { while (text[i] === '<') i++; redirect = 'in'; }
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
function executable(word, ps) {
  const file = plain(word, ps).toLowerCase(), base = file.split(/[\\/]/).at(-1).replace(/\.exe$/, '');
  return /^(?:env|printenv)$/.test(base) && /[\\/]/.test(file) && !/(?:^|[\\/])usr[\\/]bin[\\/]|^\/bin\//.test(file) ? '' : base;
}

/** 제어어·조건·대입·감싸는 명령을 건너뛴 자리부터. 값을 변수에 담는 PowerShell 문장은 출력하지 않으므로 빈 목록이다. */
function commandStart(words, ps) {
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
const dumped = (flow, ps) => !flow.some(({ to }) => to !== undefined && DISCARDED.test(to)) && !flow.slice(1).some(stage => keepsSafe(stage, ps));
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
    default: return false;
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

/** 셸 도구 호출이 환경변수 값을 그대로 내는지. */
export function dumpsEnv(tool, input) {
  const name = typeof tool === 'string' ? tool.toLowerCase() : '';
  if (!SHELL_TOOLS.has(name)) return false;
  let command = input?.command ?? input?.cmd, ps = name === 'powershell';
  if (Array.isArray(command)) {
    if (!command.every(word => typeof word === 'string')) return false;
    command = command.map(word => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)).join(' ');
  } else if (typeof command === 'string') ps ||= POWERSHELL.test(command);
  else return false;
  return printed(command, [], ps, 0);
}
