/** 도구 호출이 무엇을 건드리는지 뽑는다. 디스크를 보지 않는다. */
const editors = new Set(['edit', 'write', 'multiedit', 'notebookedit', 'apply_patch', 'patch']);
const delegates = new Set(['agent', 'task', 'sendmessage', 'spawn_agent', 'send_input', 'resume_agent', 'followup_task', 'send_message', 'subagent']);
const shells = new Set(['bash', 'powershell', 'shell', 'shell_command', 'exec_command']);
const unquote = token => token?.replace(/^(["'])([\s\S]*)\1$/, '$2') ?? '';
const executableName = token => unquote(token).split(/[\\/]/).at(-1).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');

function shellPattern(escape, continuation, singleQuoteEscape) {
  const doubleQuote = String.raw`"(?:${escape}[^\r\n]|[^"])*?(?:"|$)`;
  const singleQuote = singleQuoteEscape ? "'(?:''|[^'])*(?:'|$)" : "'[^']*(?:'|$)";
  // 인자 안의 따옴표와 이스케이프된 연산자는 명령 경계에서 제외한다.
  const escapedWord = String.raw`${escape}[ \t"';&|(){}]`;
  const word = String.raw`(?:${doubleQuote}|${singleQuote}|${escapedWord}|[^\s"';&|(){}])+`;
  return new RegExp(String.raw`(?<skip>(?<=[ \t])${continuation}\r?\n|#[^\n]*)|(?<boundary>[;&|(){}\n])|(?<word>${word})`, 'g');
}

const bashPattern = shellPattern(String.raw`\\`, String.raw`\\`, false);
const powerShellPattern = shellPattern('`', '`', true);
const genericContinuation = '[\\\\`]';
const genericBashPattern = shellPattern(String.raw`\\`, genericContinuation, false);
const genericPowerShellPattern = shellPattern('`', genericContinuation, true);
const powerShellSyntax = /\$(?:env:|\?|\w+\s+=)|`["']|"[A-Za-z]:\\[^"\r\n]*\\"(?=[\s;&|)]|$)/;
const controlWords = /^(?:if|elif|else|then|do|while|until|!)$/;
const assignments = /^(?:[A-Za-z_]\w*|\$[\w:]+)=/;
const wrappers = new Map([
  ['nohup', []], ['time', ['-f', '--format', '-o', '--output']],
  ['timeout', ['-k', '--kill-after', '-s', '--signal']],
  ['env', ['-u', '--unset', '-C', '--chdir']],
  ['npx', ['-p', '--package']],
]);

function commandStart(tokens) {
  let i = 0;
  while (i < tokens.length) {
    if (controlWords.test(tokens[i]) || assignments.test(tokens[i])) {
      i++;
      continue;
    }
    if (/^\$[\w:]+$/.test(tokens[i]) && tokens[i + 1] === '=') {
      i += 2;
      continue;
    }
    const wrapper = executableName(tokens[i]);
    const options = wrappers.get(wrapper);
    if (!options) break;
    i++;
    while (unquote(tokens[i]).startsWith('-')) {
      const flag = unquote(tokens[i++]);
      if (flag === '--') break;
      if (options.includes(flag)) i++;
    }
    if (wrapper === 'timeout') i++;
  }
  return tokens.slice(i);
}

function* shellCommands(command, shell) {
  if (Array.isArray(command) && command.every(token => typeof token === 'string')) {
    yield commandStart(command);
  }
  if (typeof command !== 'string') return;
  let pattern = powerShellSyntax.test(command) ? genericPowerShellPattern : genericBashPattern;
  if (shell === 'bash') pattern = bashPattern;
  if (shell === 'powershell') pattern = powerShellPattern;
  let tokens = [];
  for (const { groups } of command.matchAll(pattern)) {
    if (groups.word) tokens.push(groups.word);
    if (groups.boundary && tokens.length) {
      yield commandStart(tokens);
      tokens = [];
    }
  }
  if (tokens.length) yield commandStart(tokens);
}

// 아무것도 바꾸지 않는 명령. 여기 없으면 바꿀 수 있다고 보고 결정을 확인한다.
const readers = new Set([
  'ls', 'dir', 'cat', 'type', 'head', 'tail', 'wc', 'pwd', 'cd', 'echo', 'printf', 'which', 'where', 'grep', 'rg', 'find', 'tree', 'stat', 'file', 'date', 'whoami', 'hostname', 'true', 'test', 'sleep', 'diff', 'jq',
  'get-content', 'get-childitem', 'get-item', 'get-command', 'get-process', 'get-location', 'select-string', 'select-object', 'where-object', 'measure-object', 'test-path', 'write-output', 'write-host', 'set-location',
]);
const gitReaders = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'blame', 'grep', 'describe']);
const writesAnyway = /`|\$\(|>|^-(?:delete|exec|execdir|ok|okdir|fls|fprint\w*)$|^--(?:output|pre)(?:=|$)/;
// 출력을 합치거나 버리는 것은 쓰기가 아니다.
const discarded = /\d?>&\d|(?:\d|&|\*)?>\s*(?:\/dev\/null|\$null|nul)\b/gi;

function onlyReads([first, ...rest]) {
  const executable = executableName(first), args = rest.map(unquote);
  if (args.some(arg => writesAnyway.test(arg))) return false;
  return readers.has(executable) || (executable === 'git' && gitReaders.has(args[0])) || (args.length === 1 && /^--(?:version|help)$/.test(args[0]));
}

const stringsIn = value => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(stringsIn) : [];
const PATCHED = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gm;

/**
 * commands: 명령마다 따옴표를 벗긴 낱말들. dir: 호출이 작업 폴더를 따로 적었으면 그 값.
 * @returns {{ paths: string[], texts: string[], commands: string[][], dir?: string } | null} 결정을 확인할 필요가 없는 호출이면 null
 */
export function callTarget(tool, input) {
  const name = typeof tool === 'string' ? tool.toLowerCase() : '';
  if (editors.has(name)) {
    const named = ['file_path', 'filePath', 'notebook_path', 'path'].map(key => input?.[key]).filter(value => typeof value === 'string' && value);
    // 패치는 본문에 경로가 있다. 다른 편집의 본문은 대상이 아니므로 보지 않는다.
    const patched = name.endsWith('patch') ? stringsIn(input).flatMap(text => [...text.matchAll(PATCHED)].map(([, file]) => file)) : [];
    return { paths: [...named, ...patched], texts: [], commands: [] };
  }
  if (delegates.has(name)) return { paths: [], texts: stringsIn(input), commands: [] };
  if (!shells.has(name)) return null;
  const command = input?.command ?? input?.cmd;
  const commands = [...shellCommands(typeof command === 'string' ? command.replace(discarded, ' ') : command, name)]
    .filter(tokens => tokens.length && !onlyReads(tokens)).map(tokens => tokens.map(unquote));
  return commands.length ? { paths: [], texts: [], commands, dir: [input.workdir, input.Cwd].find(value => typeof value === 'string' && value) } : null;
}
