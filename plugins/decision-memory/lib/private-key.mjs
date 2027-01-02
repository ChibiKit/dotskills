/**
 * 개인키 파일의 본문을 읽는 도구 호출을 알아본다. 디스크를 보지 않고 도구의 입력만 읽는다. 셸 명령은 env-dump.mjs 의 낱말 나누기로 읽는다.
 * 엔진의 짝은 engine/src/hook/private_key.rs 이고, 두 쪽은 tests/private-key-guard.json 의 목록으로 견준다.
 *
 * shortcut: 읽기 명령과 파일 이름이 명령의 글에 드러난 것만 막는다. 다른 이름으로 옮겨 적은 사본, 실행 중에 조립한 이름,
 * 스크립트 파일 안의 읽기는 알 수 없다. 그것까지 막아야 하면 파일 권한이나 샌드박스로 옮긴다.
 */
import { commandStart, escapes, executable, MAX_DEPTH, pipelines, plain, shellCommand, skip } from './env-dump.mjs';

const ENGLISH = 'Blocked: this call would read the contents of a private key file. Private keys must never enter the conversation. Use the public key (`.pub`) instead; listing, checking, deleting the file or changing its permissions is still allowed.';
const KOREAN = '개인키 파일의 본문을 읽는 호출이라 막았습니다. 개인키는 대화에 들어오면 안 됩니다. 공개키(`.pub`)만 사용하십시오. 목록·존재 확인·삭제·권한 변경은 그대로 할 수 있습니다.';

/** 막는 사유. DOTSKILLS_LANG 이 있으면 그것만 보고, 없으면 LC_ALL·LANG 가운데 하나라도 한국어면 한국어다. */
export function keyGuidance(env = process.env) {
  const korean = name => (env[name] ? env[name].toLowerCase().startsWith('ko') : undefined);
  return korean('DOTSKILLS_LANG') ?? (korean('LC_ALL') || korean('LANG')) ? KOREAN : ENGLISH;
}

const KEY_NAME = /^[^\n]+\.(?:key|pem|p12|pfx|jks|ppk|kdbx|pkcs8|p8)\**$|^id_(?:rsa|ed25519|ecdsa|dsa|xmss)$|^id_[a-z0-9]*[*?]+$/;
function trimEnd(text, chars) {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return text.slice(0, end);
}
/** 경로 하나가 개인키 파일인지. `:` 은 드라이브, `HEAD:파일`, `파일::$DATA` 를 가른다. Windows 는 이름 끝의 점과 공백을 버린다. */
const isKeyPath = path => path.split(/[\\/]/).at(-1).split(':').some(name => KEY_NAME.test(trimEnd(name, '. ').toLowerCase()));

/** 낱말이 끝나는 글자. 공백도 여기에 든다. */
const DELIMITER = /[\s,{}()[\]=;|<>@"'`]/;
/** 글에 적힌 첫 개인키 경로. 공백이 든 경로 하나일 수도, `--in=파일`·`{a,b}` 처럼 여럿이 붙은 것일 수도 있다. */
const keyIn = text => (isKeyPath(text) ? text : text.split(DELIMITER).find(isKeyPath));

/** 셸 낱말을 따옴표 밖에서만 끊는다. 따옴표 안의 공백과 구두점은 파일 이름의 일부다. */
function argPieces(word, ps) {
  const pieces = [];
  let from = 0, i = 0;
  while (i < word.length) {
    if (escapes(word, i, ps)) i += 2;
    else if (word[i] === '"' || word[i] === "'") i = skip(word, i, ps);
    else {
      if (DELIMITER.test(word[i])) { pieces.push(word.slice(from, i)); from = i + 1; }
      i++;
    }
  }
  pieces.push(word.slice(from));
  return pieces;
}

const PATTERN_READERS = new Set(['sed', 'awk', 'gawk', 'mawk', 'grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls']);
/** 인자로 준 파일의 본문을 내는 명령. */
const READERS = new Set([...PATTERN_READERS, 'get-content', 'gc', 'cat', 'type', 'head', 'tail', 'less', 'more', 'strings', 'base64', 'certutil', 'openssl',
  'bat', 'batcat', 'tac', 'nl', 'xxd', 'od', 'hexdump', 'format-hex', 'fhx', 'cut', 'sort', 'diff']);
const INTERPRETER = /^(?:python|py|node|nodejs|bun|deno|perl|ruby)[0-9.]*$/;
const POSIX_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
/** 다른 명령을 인자로 받아 돌리는 명령. */
const CARRIERS = new Set(['env', 'find', 'xargs', 'ssh', 'docker', 'podman', 'kubectl', 'wsl', 'busybox', 'winpty']);
const runsOthers = name => READERS.has(name) || INTERPRETER.test(name) || POSIX_SHELLS.has(name);

/**
 * 값을 받는 옵션. pattern 은 찾을 글, program 은 찾을 글이나 프로그램을 담은 파일, filter 는 읽을 파일을 고르는 글, value 는 파일과 상관없는 값이다.
 * 값을 받지 않는 옵션을 여기에 적으면 뒤의 파일 이름을 값으로 삼켜 놓친다. grep 의 `--color` 처럼 `=` 로만 값을 받는 것도 적지 않는다.
 * sed 의 식은 `r 파일` 로 파일을 읽을 수 있어 program 이다.
 */
const GREP_OPTIONS = { short: { pattern: 'e', program: 'f', filter: '', value: 'ABCDdm' },
  long: { pattern: /^reg[a-z]*$/, program: /^file$/, filter: /^include$/, value: /^(?:(?:after-|before-)?context|max-count|label|binary-files|devices|directories|exclude(?:-from|-dir)?)$/ } };
const RG_OPTIONS = { short: { pattern: 'e', program: 'f', filter: 'g', value: 'ABCEMTtjmrd' },
  long: { pattern: /^regexp$/, program: /^file$/, filter: /^i?glob$/, value: /^(?:(?:after-|before-)?context|colors?|(?:field-)?context-separator|field-match-separator|dfa-size-limit|regex-size-limit|encoding|engine|hostname-bin|hyperlink-format|ignore-file|max-(?:columns|count|depth|filesize)|maxdepth|path-separator|pre|pre-glob|replace|sortr?|threads|type|type-(?:add|clear|not))$/ } };
const SED_OPTIONS = { short: { pattern: '', program: 'ef', filter: '', value: '' }, long: { pattern: /^$/, program: /^(?:exp[a-z]*|file)$/, filter: /^$/, value: /^$/ } };
const AWK_OPTIONS = { short: { pattern: 'e', program: 'f', filter: '', value: 'Fv' }, long: { pattern: /^source$/, program: /^file$/, filter: /^$/, value: /^(?:assign|field-separator)$/ } };
const KINDS = ['pattern', 'program', 'filter', 'value'];
const optionsOf = name => (name === 'rg' ? RG_OPTIONS : name === 'sed' ? SED_OPTIONS : name.endsWith('awk') ? AWK_OPTIONS : GREP_OPTIONS);

/** 찾을 글이나 프로그램을 뺀, 파일일 수 있는 인자의 자리. 파일의 본문을 읽지 않고 목록만 내는 명령이면 비어 있다. */
function filesOf(name, args) {
  if (name === 'select-string' || name === 'sls') return powerShellFiles(args);
  const options = optionsOf(name), files = [], named = [];
  let known = false, ended = false;
  const take = (kind, at) => {
    if (kind === 'pattern' || kind === 'program') known = true;
    if (kind !== 'pattern' && kind !== 'value' && at < args.length) files.push(at);
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (ended) named.push(i);
    else if (name === 'findstr' && /^\/\/?(?:[a-z]+$|[acdfg]:)/i.test(arg)) {
      if (/^\/+c:/i.test(arg)) take('pattern', i); else if (/^\/+g:/i.test(arg)) take('program', i); else if (/^\/+f:/i.test(arg)) take('filter', i);
    } else if (arg === '--') ended = true;
    else if (arg.startsWith('--')) {
      if (name === 'rg' && (arg === '--files' || arg === '--type-list')) return [];
      const [long] = arg.slice(2).split('=', 1), kind = KINDS.find(each => options.long[each].test(long));
      take(kind, kind && !arg.includes('=') ? ++i : i);
    } else if (arg.startsWith('-') && arg.length > 1) {
      for (let at = 1; at < arg.length; at++) {
        // sed 의 `-i` 뒤에 붙은 글은 백업 이름의 꼬리다.
        if (name === 'sed' && arg[at] === 'i') break;
        const kind = KINDS.find(each => options.short[each].includes(arg[at]));
        if (!kind) continue;
        take(kind, at + 1 < arg.length ? i : ++i);
        break;
      }
    } else named.push(i);
  }
  return [...files, ...(known ? named : named.slice(1))];
}

/** Select-String 의 인자에서 찾을 글을 뺀 자리. */
function powerShellFiles(args) {
  const out = [];
  let known = args.some(arg => /^-pattern(?::|$)/i.test(arg));
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (/^-pattern:?$/i.test(arg)) i++;
    else if (/^-pattern:/i.test(arg)) continue;
    else if (/^-(?:literal)?path$/i.test(arg)) { if (++i < args.length) out.push(i); }
    else if (arg.startsWith('-') || known) out.push(i);
    else known = true;
  }
  return out;
}

const OPENS = /open|read|load|exec|spawn|system|\b(?:run|file|cat)\b/i;
const HASH_STRINGS = /#[^\n]*|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|`[^`]*`/g, SLASH_STRINGS = /\/\/[^\n]*|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|`[^`]*`/g;
/** 한 줄 코드나 표준 입력으로 준 코드가 개인키 파일을 여는지. 글로 적은 이름만 보므로 `event.key` 같은 속성은 걸리지 않는다. */
function codeReads(name, source) {
  const code = source.replaceAll('readdir', ''), strings = /^(?:node|nodejs|bun|deno)$/.test(name) ? SLASH_STRINGS : HASH_STRINGS;
  return OPENS.test(code) && (code.match(strings) ?? []).some(found => keyIn(found.replace(/\{[^{}]*\}/g, '')) !== undefined);
}

/** 파이프로 넘긴 낱말을 코드로 읽는다. PowerShell 의 `@'…'@` 안에서는 따옴표가 글자다. */
const scriptOf = (word, ps) => (word.startsWith("@'") || word.startsWith('@"') ? trimEnd(word.slice(2), '@') : plain(word, ps));

/** `$이름 = 명령` 에서 명령만 남긴다. 변수에 담아도 본문을 읽은 것이다. */
function withoutAssignment(words) {
  const [first, sign, ...rest] = words;
  if (first === undefined) return words;
  const split = sign !== undefined && /^(?:\[[A-Za-z0-9_.[\]]+\])?\$[A-Za-z0-9_:{}]+$/.test(first);
  const value = split ? /^[+?]*=([\s\S]*)$/.exec(sign) : /^(?:\[[A-Za-z0-9_.[\]]+\])?\$[A-Za-z0-9_:{}]+[+?]*=([\s\S]*)$/.exec(first);
  return value ? [value[1], ...(split ? rest : words.slice(1))].filter((word, at) => at > 0 || word) : words;
}

const LISTED = /(?:\$\(|`)\s*rg\s[^)`]*--files\b/;
const STATIC_READ = /\]::(?:ReadAll(?:Text|Lines|Bytes)|ReadLines|Open(?:Read|Text)?)\(/i;

/** 명령의 글 하나. names 는 개인키 경로를 담은 변수의 이름이다. */
class Script {
  constructor(ps, depth = 0, names = new Map()) { Object.assign(this, { ps, depth, names }); }

  /** 안쪽의 글이 개인키를 읽는지. */
  readsInner(text, ps, item) {
    return new Script(ps, this.depth + 1, new Map([...this.names, ...(item === undefined ? [] : [['_', item]])])).reads(text);
  }

  reads(text) {
    if (this.depth > MAX_DEPTH) return false;
    this.remember(text);
    return pipelines(text, this.ps).some(stages => {
      let given; // 앞 단계들이 넘기는 개인키의 이름.
      return stages.some((stage, at) => {
        if (this.stageReads(stage, stages[at - 1], given)) return true;
        for (const word of stage.words) given ??= this.keyOf(word);
        return false;
      });
    });
  }

  /** 대입·반복·`while read` 가 개인키 경로를 담는 변수를 적는다. */
  remember(text) {
    const note = (name, value) => { const key = keyIn(value); if (key !== undefined) this.names.set(name, key); };
    for (const [, name, value] of text.matchAll(/(?:^|[\s;&({])\$?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^;\n|&]*)/g)) note(name, value);
    for (const [, name, value] of text.matchAll(/\b(?:for|foreach)\s*(?:\(\s*)?\$?([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([^;{\n]*)/gi)) note(name, value);
    for (const found of text.matchAll(/\|\s*while\s+(?:IFS=\S*\s+)?read\s+(?:-r\s+)?([A-Za-z_][A-Za-z0-9_]*)/g)) {
      const before = text.slice(0, found.index);
      note(found[1], before.slice(Math.max(...[';', '\n', '|'].map(mark => before.lastIndexOf(mark))) + 1));
    }
  }

  /** 따옴표를 벗긴 글에서 아는 변수를 담긴 경로로 바꾼다. */
  filled(word) {
    return plain(word, this.ps).replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?(?:\.(?:FullName|PSPath|Path|Name)\b)?/gi, (whole, name) => this.names.get(name) ?? whole);
  }

  /** 코드·파이프의 글에 적힌 개인키 경로. */
  keyOf(word) { return keyIn(this.filled(word)); }

  /** 파일 인자로 쓴 낱말 가운데 개인키 파일이 있는지. 낱말은 따옴표를 벗기지 않은 것이다. */
  anyFile(words) {
    return words.some(word => {
      const text = plain(word, this.ps);
      // `-g '!*.key'` 와 `--exclude=*.key` 는 읽지 않겠다는 말이다.
      if (/^(?:!|--exclude|--i?glob=!|-g!)/.test(text)) return false;
      // `"$(rg --files -g '*.key')"` 는 개인키의 이름을 넘긴다. 목록만 내므로 안쪽 명령으로는 막지 않는다.
      if (LISTED.test(text) && this.keyOf(word) !== undefined) return true;
      return isKeyPath(this.filled(word)) || argPieces(word, this.ps).some(piece => isKeyPath(this.filled(piece)));
    });
  }

  /** 파이프라인의 한 단계가 개인키를 읽는지. */
  stageReads(stage, previous, given) {
    return stage.inputs.some(file => !file.startsWith('(') && this.anyFile([file]))
      || stage.words.some(word => STATIC_READ.test(word) && this.keyOf(word) !== undefined)
      || [...stage.words, ...stage.inputs].some(word => this.substitutionReads(word))
      || stage.blocks.some(block => this.readsInner(block, this.ps, given))
      || this.commandReads(commandStart(withoutAssignment(stage.words), this.ps), stage, previous, given !== undefined);
  }

  /** 낱말 안의 `$(…)`·`(…)`·백틱 명령이 개인키를 읽는지. */
  substitutionReads(word) {
    const { ps } = this;
    let quoted = false;
    for (let i = 0; i < word.length;) {
      const c = word[i];
      if (escapes(word, i, ps)) i += 2;
      else if (c === '"') { quoted = !quoted; i++; }
      else if (c === "'" && !quoted) i = skip(word, i, ps);
      else if ((c === '(' && (!quoted || word[i - 1] === '$')) || (c === '`' && !ps)) {
        const end = skip(word, i, ps);
        if (this.readsInner(word.slice(i + 1, Math.max(i + 1, end - 1)), ps)) return true;
        i = end;
      } else i++;
    }
    return false;
  }

  /** 낱말들로 된 명령 하나가 개인키를 읽는지. given 은 앞 단계가 개인키의 이름을 넘기는지다. */
  commandReads(words, stage, previous, given) {
    if (!words.length) return false;
    const { ps } = this, rest = words.slice(1), name = executable(words[0], ps), args = rest.map(word => plain(word, ps));
    const after = flag => { const at = args.findIndex(arg => flag.test(arg)); return at < 0 ? undefined : args.slice(at + 1).join(' '); };
    if (name === 'return') return this.commandReads(rest, stage, previous, given);
    if (given && (name === 'get-content' || name === 'gc' || (ps && (name === 'cat' || name === 'type')))) return true;
    if (name === 'openssl') return this.anyFile(rest.filter((_, at) => !/^-(?:out|keyout)$/.test(args[at - 1] ?? '')));
    // `getline` 으로 여는 파일은 프로그램 안에 적는다.
    if (/^[gm]?awk$/.test(name) && args.some(arg => arg.includes('getline'))) return args.some(arg => this.keyOf(arg) !== undefined);
    if (PATTERN_READERS.has(name)) return this.anyFile(filesOf(name, args).map(at => rest[at]));
    if (READERS.has(name)) return this.anyFile(rest);
    if (INTERPRETER.test(name)) return this.interpreterReads(name, rest, stage, previous);
    if (POSIX_SHELLS.has(name)) {
      const at = args.findIndex(arg => /^-[a-z]*c$/.test(arg));
      return (at < 0 ? stage.texts : args.slice(at + 1, at + 2)).some(script => this.readsInner(script, false));
    }
    if (name === 'powershell' || name === 'pwsh') {
      const script = after(/^-c(?:ommand)?$/i) ?? (args.length && !args[0].startsWith('-') ? args.join(' ') : undefined);
      return script !== undefined && this.readsInner(script, true);
    }
    if (name === 'cmd') { const script = after(/^\/\/?[ck]$/i); return script !== undefined && this.readsInner(script, true); }
    if (name === 'eval' || name === 'iex' || name === 'invoke-expression') return this.readsInner(args.join(' '), ps);
    if (!CARRIERS.has(name)) return false;
    const at = rest.findIndex(word => runsOthers(executable(word, ps)));
    if (at >= 0) {
      const names = (name === 'find' || name === 'xargs') && READERS.has(executable(rest[at], ps));
      if ((names && (given || this.anyFile(rest.slice(0, at)))) || this.commandReads(rest.slice(at), stage, previous, false)) return true;
    }
    // `ssh 호스트 'cat 파일'` 처럼 명령을 글 하나로 주기도 한다.
    return args.some(arg => /\s/.test(arg) && this.readsInner(arg, false));
  }

  /** 인터프리터가 한 줄 코드·표준 입력의 코드로 개인키를 열거나, 스크립트에 그 경로를 넘기는지. */
  interpreterReads(name, words, stage, previous) {
    let isCode = false, started = false;
    for (const word of words) {
      const arg = plain(word, this.ps), joined = started ? null : /^(?:--(?:eval|print)=|-c)([\s\S]+)$/.exec(arg);
      if (isCode) {
        if (arg.startsWith('-')) continue;
        if (codeReads(name, arg)) return true;
        isCode = false; started = true;
      } else if (!started && (/^(?:-[A-Za-z]*[cep]|--eval|--print)$/.test(arg) || (name === 'deno' && arg === 'eval'))) isCode = true;
      else if (joined) {
        if (codeReads(name, joined[1])) return true;
        started = true;
      } else {
        if (this.anyFile([word])) return true;
        started ||= !arg.startsWith('-');
      }
    }
    // 스크립트를 주지 않으면 표준 입력을 코드로 돌린다.
    return !started && [...stage.texts, ...(previous?.words ?? []).map(word => scriptOf(word, this.ps))].some(code => codeReads(name, code));
  }
}

const READ_TOOLS = new Set(['read', 'read_file', 'read_many_files', 'view', 'view_file', 'hashline_read', 'grep']);
const SHELL_TOOLS = new Set(['bash', 'powershell', 'shell', 'shell_command', 'exec_command', 'run_command', 'run_shell_command', 'run_terminal_command', 'run_terminal_cmd']);
/** 읽기 도구의 입력에서 경로를 적는 칸. */
const PATH_FIELD = /^(?:filepath|paths?|absolutepath|targetfile|files?)$/;
const pathsOf = input => (input && typeof input === 'object' && !Array.isArray(input) ? Object.entries(input) : [])
  .filter(([name]) => PATH_FIELD.test(name.replaceAll('_', '').toLowerCase())).flatMap(([, value]) => value).filter(value => typeof value === 'string');

/** 도구 호출이 개인키 파일의 본문을 읽는지. */
export function readsPrivateKey(tool, input) {
  const name = typeof tool === 'string' ? tool.toLowerCase() : '';
  if (READ_TOOLS.has(name)) return pathsOf(input).some(isKeyPath);
  const call = SHELL_TOOLS.has(name) ? shellCommand(name, input) : null;
  return call !== null && new Script(call.ps).reads(call.command);
}
