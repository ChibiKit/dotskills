/** 결정·정정을 읽은 뒤에만 실행할 도구 호출인지. 편집·위임·깨우기와, 셸에서 작업을 새로 시작하는 명령이 대상이다. */
const gatedTools = new Set([
  'edit', 'write', 'multiedit', 'notebookedit', 'apply_patch', 'patch',
  'agent', 'task', 'sendmessage', 'spawn_agent', 'send_input', 'resume_agent', 'followup_task', 'send_message', 'subagent',
]);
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

const nodeValueFlags = new Set([
  '-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions',
  '--env-file', '--env-file-if-exists', '--inspect-port', '--title', '--icu-data-dir',
]);

function nodeScriptIndex(tokens) {
  for (let i = 1; i < tokens.length; i++) {
    const token = unquote(tokens[i]);
    if (token === '--') return i + 1;
    if (token === '-' || /^(?:-[ep]|--(?:eval|print|run)(?:=|$))/.test(token)) return tokens.length;
    if (!token.startsWith('-')) return i;
    if (nodeValueFlags.has(token)) i++;
  }
  return tokens.length;
}

const valuedFlags = new Set([
  '-c', '--config', '-C', '--cd', '-m', '--model', '-p', '--profile', '-s', '--sandbox',
  '-a', '--ask-for-approval', '--enable', '--disable', '--add-dir', '--log-level', '--port', '--hostname',
]);

function firstOperand(tokens, start) {
  for (let i = start; i < tokens.length; i++) {
    const token = unquote(tokens[i]);
    if (token === '--') return unquote(tokens[i + 1]);
    if (!token.startsWith('-')) return token;
    if (valuedFlags.has(token)) i++;
  }
  return '';
}

function startsNextStep(tokens) {
  const executable = executableName(tokens[0]);
  const step = /^(?:start|run|resume|land)$/;
  if (executable === 'track.mjs') return step.test(unquote(tokens[1]));
  if (executable === 'node') {
    const script = nodeScriptIndex(tokens);
    return executableName(tokens[script]) === 'track.mjs' && step.test(unquote(tokens[script + 1]));
  }
  if (/^opencode(?:-cli)?$/.test(executable)) return firstOperand(tokens, 1) === 'run';
  return executable === 'codex' && firstOperand(tokens, 1) === 'exec';
}

export function needsReadGate(tool, input) {
  const name = typeof tool === 'string' ? tool.toLowerCase() : '';
  if (gatedTools.has(name)) return true;
  return shells.has(name) && [...shellCommands(input?.command ?? input?.cmd, name)].some(startsNextStep);
}
