import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const hostDirs = {
  CLAUDE_HOME: ".claude", CLAUDE_CONFIG_DIR: ".claude", CODEX_HOME: ".codex",
  AGY_CONFIG_DIR: ".gemini/config", ANTIGRAVITY_CONFIG_DIR: ".gemini/config", GEMINI_CONFIG_DIR: ".gemini/config",
  OPENCODE_CONFIG_DIR: ".config/opencode", GROK_HOME: ".grok",
};
const variables = ["DOTSKILLS_HOME", ...Object.keys(hostDirs)];
const assignment = new RegExp(
  "(?:^|[\\s;&|])(?:\\$env:)?(?:" + variables.join("|") + ")\\s*=|" +
  "(?:^|[\\s;&|])(?:(?:unset|setx)\\s+|(?:Set|Remove)-Item\\s+Env:)['\"]?(?:" + variables.join("|") + ")\\b", "i");

// Keep adjacent quoted and unquoted fragments in a single shell word.
export function shellWords(command) {
  return command.match(/2>&1|>>?|[;&|\r\n]|(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"';&|>])+|["']/g) ?? [];
}

const unquote = word => word.replace(/["']/g, "");
const binding = /^[A-Za-z_]\w*=/;

function invocation(tokens) {
  const args = tokens.map(unquote);
  const bindings = [];
  let wrapped = false;
  while (args.length) {
    if (binding.test(args[0])) bindings.push(args.shift());
    else if (/^(?:env|sudo|command|exec)$/i.test(args[0])) {
      if (args.shift() !== "env") wrapped = true;
      while (args[0]?.startsWith("-")) args.shift();
    } else break;
  }
  return { bindings, wrapped, args };
}

export function changesPolicyEnv(command, words = shellWords(command)) {
  const { bindings, wrapped, args } = invocation(words);
  const known = item => variables.includes(item.split("=")[0].toUpperCase());
  if (!assignment.test(command) && !bindings.some(known)) return false;
  if (wrapped || !bindings.length || !bindings.every(known)) return true;
  if (words.some(word => word !== "2>&1" && /[;&|\r\n<>()]|\x60|\$(?!PWD(?:\/|$))/.test(word))) return true;
  if (args.at(-1) === "2>&1") args.pop();
  if (args.some(arg => /^(?:--(?:fix|apply|write|restore|install|update|test-reporter-destination|import|require|eval|loader|experimental-loader|pre|output)|-[re])(?:=|$)/i.test(arg))) return true;
  const cmd = args.shift()?.toLowerCase();
  if (cmd === "node" && args[0] === "--test") return args.some(arg => /^-/.test(arg) && !/^--test(?:$|-(?:name-pattern|only|concurrency|timeout|reporter)(?:=|$))/.test(arg));
  if (cmd === "dotskills" || (cmd === "node" && /(?:^|[\\/])cli\.mjs$/i.test(args[0]))) {
    if (cmd === "node") args.shift();
    return !/^(?:--help|--version|help|version|status|doctor|list)$/i.test(args[0]) &&
      !(args[0] === "install" && args.includes("--dry-run"));
  }
  if (cmd === "git") return args[0] !== "status";
  return !/^(?:cat|type|get-content|ls|dir|pwd|printenv|rg)$/i.test(cmd);
}

/** Git Bash 가 쓰는 `/c/repo` 를 `C:/repo` 로 바꾼다. 그대로 풀면 `C:\c\repo` 가 되어 보호와 프로젝트 판정을 모두 비켜 간다. */
export function nativePath(file) {
  return process.platform === "win32" ? file.replace(/^\/([a-z])(?=\/|$)/i, "$1:/").replace(/^([a-z]:)\/\//i, "$1/") : file;
}

export function resolveTarget(file, cwd, dotHome) {
  const expanded = file.replace(/^~(?=[\\/])/, os.homedir())
    .replace(/^(?:\$(?:env:)?(\w+)|%(\w+)%)(?=[\\/])/i, (token, a, b) => {
      const name = (a || b).toUpperCase();
      if (name === "DOTSKILLS_HOME") return dotHome;
      if (name === "HOME" || name === "USERPROFILE") return os.homedir();
      return variables.includes(name) && process.env[name] || token;
    });
  return path.resolve(nativePath(cwd), nativePath(expanded));
}

// 설치 위치 아래에서만 보호한다. 같은 이름의 저장소 소스와 테스트 픽스처는 편집할 수 있다.
export function isPolicyTarget(target, dotHome) {
  const relative = root => path.relative(root, target).replaceAll("\\", "/");
  const dot = relative(dotHome);
  if (/^(?:local-plugins|plugins|skills)\/.+\/(?:hooks-handlers|hooks|scripts|py-guard\.json)(?:\/|$)/i.test(dot)) return true;
  if (/^(?:config\.json|py-guard\.json|py-allow\.json|hooks(?:\/|$)|opencode(?:\/|$))/i.test(dot)) return true;
  const roots = new Set(Object.entries(hostDirs).flatMap(([name, dir]) =>
    [path.join(os.homedir(), dir), process.env[name]].filter(Boolean)));
  for (const root of roots) {
    const file = relative(root);
    if (/^(?:settings(?:\.local)?\.json|hooks\.json|config\.toml|opencode\.jsonc?|hooks\/dotskills\.json)$/i.test(file)) return true;
    if (/^plugins\/dotskills-/i.test(file)) return true;
    if (/^(?:skills|plugins\/cache)\/.+\/(?:hooks-handlers|hooks|scripts|py-guard\.json)(?:\/|$)/i.test(file)) return true;
  }
  return false;
}

export function* patchTargets(value) {
  if (value && typeof value === "object") {
    for (const part of Object.values(value)) yield* patchTargets(part);
  } else if (typeof value === "string") {
    let source;
    for (const line of value.split(/\r?\n/)) {
      const match = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/.exec(line);
      if (!match) continue;
      const file = match[2].trim();
      if (match[1] === "Move to" && source) yield { file: source, remove: true };
      yield { file, remove: match[1] === "Delete File" };
      source = match[1] === "Update File" ? file : null;
    }
  }
}

// Both editors take the program as their first operand unless an option supplies it.
function inPlaceFiles(cmd, args) {
  const sed = cmd === "sed";
  const inplace = sed ? /^(?:--in-place(?:=|$)|-[Enrzsu]*i)/ : /^-[apnwl]*i/;
  const program = sed ? /^(?:-[Enrzsu]*[ef]|--(?:expression|file)(?:=|$))/ : /^-[apnwli]*[eE]/;
  let editing = false, scripted = false;
  const operands = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") { operands.push(...args.slice(i + 1)); break; }
    if (inplace.test(arg)) editing = true;
    if (program.test(arg)) {
      scripted = true;
      if (/^(?:--expression|--file|-[a-zA-Z]*[efE])$/.test(arg)) i++;
    } else if (arg && !arg.startsWith("-")) operands.push(arg);
  }
  return editing ? operands.slice(scripted ? 0 : 1) : [];
}

// shortcut: 정적 경로만 판정한다. 동적 셸 표현식까지 강제하려면 OS 권한으로 격리한다.
export function* shellTargets(command, cwd) {
  const words = Array.isArray(command) ? command : shellWords(command);
  let args = [];
  for (const word of [...words, ";"]) {
    if (!/^[;&|\r\n]$/.test(word)) { args.push(word); continue; }
    const tokens = args;
    args = [];
    const raw = [];
    for (let i = 0; i < tokens.length; i++) {
      if (/^>>?$/.test(tokens[i]) && tokens[i + 1]) yield { file: unquote(tokens[++i]) };
      else raw.push(tokens[i]);
    }
    const { args: positional } = invocation(raw);
    let cmd = positional.shift()?.toLowerCase();
    if (cmd === "git") cmd = positional.shift()?.toLowerCase();
    if (!cmd) continue;
    const files = positional.filter(s => s && !s.startsWith("-"));
    if (!files.length) continue;
    if (cmd === "sed" || cmd === "perl") {
      for (const file of inPlaceFiles(cmd, positional)) yield { file };
    } else if (/^(rm|del|erase|remove-item|unlink)$/.test(cmd)) {
      for (const file of files) yield { file, remove: true };
    } else if (/^(mv|move|move-item|ren|rename|rename-item|cp|copy|copy-item)$/.test(cmd)) {
      const dest = files.pop();
      const rename = /^(ren|rename|rename-item)$/.test(cmd);
      let dir = false;
      try { dir = fs.statSync(path.resolve(cwd, dest)).isDirectory(); } catch { /* 새 파일 */ }
      for (const src of files) {
        if (!/^(cp|copy|copy-item)$/.test(cmd)) yield { file: src, remove: true };
        const file = dir ? path.join(dest, path.basename(src)) : rename ? path.resolve(cwd, path.dirname(src), dest) : dest;
        yield { file };
      }
    } else if (/^(touch|tee)$/.test(cmd)) {
      for (const file of files) yield { file };
    } else if (/^(set-content|add-content|out-file|new-item|sc|ac)$/.test(cmd)) {
      const at = positional.findIndex(s => /^-(?:literalpath|path|filepath)$/i.test(s));
      yield { file: at < 0 ? files[0] : positional[at + 1] };
    }
  }
}
