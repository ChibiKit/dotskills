/** hook-files — 호스트 훅 설치기들이 함께 쓰는 JSON 병합·파일 복사·위치 탐색. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dotskillsHome, pathKey } from "../dotskills-config.mjs";

// 워크트리 정리 훅이 상대 경로로 불러오는 파일. 설정 스키마는 설치본에서 같은 폴더에 놓인다(dotskills-config.mjs 가 찾는 이름).
export const SHARED_HOOK_FILES = [
  ["scripts/worktree-common.mjs", "worktree-common.mjs"],
  ["scripts/protect-marker.mjs", "protect-marker.mjs"],
  ["scripts/dotskills-config.mjs", "dotskills-config.mjs"],
  ["schemas/config.v1.json", "dotskills-config.v1.json"],
];

export function readJsonOrEmpty(file) {
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const HOOK_FILE_NAMES = new Set(["hooks.json", "dotskills.json"]);
/** 훅 등록 파일은 ASCII 로만 적는다. Windows 의 cp949 콘솔과 파이프가 UTF-8 한글(statusMessage)을 다른 글자로 바꾼다. */
export const needsAscii = (file, text) => HOOK_FILE_NAMES.has(path.basename(file).toLowerCase()) && /[^\x00-\x7f]/.test(text);
/** 훅 등록 파일의 JSON 글이면 ASCII 가 아닌 글자를 \uXXXX 로 적는다. 읽는 쪽이 받는 값은 같다. */
export const asciiIfNeeded = (file, text) => (needsAscii(file, text) ? text.replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`) : text);
/** 호스트 설정 파일에 적을 JSON. */
export const hostJson = (file, value) => asciiIfNeeded(file, `${JSON.stringify(value, null, 2)}\n`);

const RENAME_TRIES = 5, RENAME_WAIT_MS = 40;
export function checkWriteTarget(file) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() && !fs.existsSync(file)) throw new Error("Broken link: " + file);
  let dir = path.dirname(target);
  while (!fs.existsSync(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir);
  if (!fs.statSync(dir).isDirectory()) throw new Error("Expected a directory: " + dir);
  fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
}

/**
 * 같은 폴더의 임시 파일에 쓴 뒤 바꿔 넣는다. 링크로 둔 설정 파일은 링크가 가리키는 파일을 바꾼다.
 * @param isCurrent 바꿔 넣기 직전마다 부른다. false 면 그사이 파일이 바뀐 것이라 쓰지 않는다
 * @returns {boolean} 바꿔 넣었는지
 */
export function writeTextAtomic(file, text, isCurrent = () => true) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file, fresh = `${target}.new-${process.pid}`;
  try {
    fs.writeFileSync(fresh, text, "utf8");
    if (process.platform !== "win32" && fs.existsSync(target)) fs.chmodSync(fresh, fs.statSync(target).mode & 0o777);
    for (let tries = 1; ; tries++) {
      if (!isCurrent()) return false;
      try { fs.renameSync(fresh, target); return true; } catch (error) {
        // Windows 에서는 호스트가 그 파일을 읽는 짧은 순간에 바꿔 넣기가 거절된다.
        if (tries === RENAME_TRIES || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAIT_MS * tries);
      }
    }
  } finally { fs.rmSync(fresh, { force: true }); }
}

export function writeJsonIfChanged(file, obj, dry) {
  const next = hostJson(file, obj), prev = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (prev === next) return false;
  if (!dry) writeTextAtomic(file, next);
  return true;
}

export function syncFile(src, dst, dry) {
  const sb = fs.readFileSync(src);
  const db = fs.existsSync(dst) ? fs.readFileSync(dst) : null;
  if (db && sb.equals(db)) return false;
  if (!dry) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, sb);
  }
  return true;
}

/** 우리가 놓지 않은 파일을 치우거나 덮기 전에 옮겨 둘 폴더. 부를 때마다 새 시각이다. */
export const disabledDir = (options) => path.join(dotskillsHome(options), "state", "disabled", new Date().toISOString().replace(/[:.]/g, "-"));

/** file 을 base 아래의 홈 기준 같은 자리에 복사한다. 홈 밖의 파일은 드라이브 글자부터 적는다. */
export function copyAside(file, base, home) {
  const rel = path.relative(home, file), target = path.join(base, rel.startsWith("..") || path.isAbsolute(rel) ? file.replace(/^[A-Za-z]:/, (drive) => drive[0]) : rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(file, target);
}

/** 명령이 names 가운데 어느 훅 파일을 실행하는지. 아니면 null. 이름은 폴더를 붙여 좁힐 수 있다(jev/hooks-handlers/x.mjs). */
export function hookNameIn(names) {
  const rules = names.map((name) => [name, new RegExp(`(?:^|[/"'\\s])${name.replaceAll(".", "\\.")}(?=$|["'\\s])`)]);
  return (command) => rules.find(([, rule]) => rule.test(String(command ?? "").replaceAll("\\", "/")))?.[0] ?? null;
}

/**
 * 훅 목록에서 우리 훅을 wanted 로 바꾼다. nameOf(command, 그 훅이 든 묶음) 는 우리 훅이면 이름, 아니면 null.
 * Codex 는 훅 신뢰를 목록 안의 자리 번호로 기억하므로, 이미 있는 묶음은 그 자리에서 바꾸고 없던 것만 뒤에 더한다.
 * 한 묶음에 섞인 다른 훅은 남기고, wanted 에 없거나 겹친 우리 훅은 뺀다.
 */
export function placeHooks(list, wanted, nameOf) {
  const hooksOf = (entry) => (Array.isArray(entry?.hooks) ? entry.hooks : [entry]);
  const waiting = new Map(wanted.map((entry) => [nameOf(hooksOf(entry)[0].command, entry), entry]));
  const placed = (Array.isArray(list) ? list : []).flatMap((entry) => {
    const names = hooksOf(entry).map((hook) => nameOf(hook?.command, entry));
    if (names.every((name) => name === null)) return [entry];
    if (names.includes(null)) return [{ ...entry, hooks: entry.hooks.filter((_, i) => names[i] === null) }];
    return names.flatMap((name) => {
      const next = waiting.get(name);
      return waiting.delete(name) ? [next] : [];
    });
  });
  return [...placed, ...waiting.values()];
}

/** OpenCode plugins 항목(file: 주소나 절대경로)이 가리키는 폴더를 견줄 때 쓰는 글. index.js 를 바로 적은 것도 그 폴더로 본다. 패키지 이름이면 null. */
export function openCodePluginKey(item) {
  if (typeof item !== "string") return null;
  try {
    const target = item.startsWith("file:") ? fileURLToPath(item) : item;
    if (!path.isAbsolute(target)) return null;
    return pathKey(path.basename(target).toLowerCase() === "index.js" ? path.dirname(target) : target);
  } catch { return null; }
}

/** plugins 목록에 pluginDir 을 한 번만 적어 돌려준다. 링크나 대소문자가 다르게 적힌 같은 폴더는 지금 표기 하나로 합친다. */
export function withOpenCodePlugin(list, pluginDir) {
  const items = Array.isArray(list) ? list : [], key = pathKey(pluginDir), same = (item) => openCodePluginKey(item) === key;
  const at = items.findIndex(same), rest = items.filter((item) => !same(item));
  return rest.toSpliced(at < 0 ? rest.length : at, 0, pathToFileURL(pluginDir).href);
}

/** 훅과 함께 쓰는 파일을 hooksDir 에 놓고 바뀐 경로를 돌려준다. 훅이 불러오는 파일을 먼저 놓는다. */
export function syncHookFiles({ root, hooksDir, names, dry }) {
  return [...SHARED_HOOK_FILES, ...names.map((name) => [`scripts/${name}`, name])]
    .map(([from, to]) => [path.join(root, from), path.join(hooksDir, to)])
    .filter(([from, to]) => syncFile(from, to, dry))
    .map(([, to]) => to);
}

/** Grok CLI 의 홈(GROK_HOME → ~/.grok). config.toml 은 쓰지 않는다. 사용자의 MCP 등록이 거기에 있다. 읽는 곳도 host-instructions.mjs 의 호환 설정 확인 하나뿐이다. */
export const grokHome = ({ home = os.homedir(), env = process.env } = {}) => (env.GROK_HOME ? path.resolve(env.GROK_HOME) : path.join(home, ".grok"));
/** Grok 은 hooks/ 의 모든 *.json 을 읽는다. 이 파일 하나만 쓰므로 사용자의 다른 훅 파일은 건드리지 않는다. */
export const grokHooksFile = (options) => path.join(grokHome(options), "hooks", "dotskills.json");

/**
 * Grok 훅 파일에서 nameOf 가 알아보는 훅을 events({ 이벤트: 묶음들 })로 바꾼다. 나머지 훅은 그대로 둔다.
 * @param configs 설정을 모으는 HostConfigPatch. 저장소 밖의 설치 단계는 이것 없이 불러 바로 쓴다
 * @returns {string|null} 바꾼 파일. 바꿀 것이 없으면 null
 */
export function placeGrokHooks({ home, env, dry, configs, events, nameOf }) {
  const file = grokHooksFile({ home, env });
  const change = (value) => {
    if (!value.hooks || typeof value.hooks !== "object") value.hooks = {};
    for (const [event, wanted] of Object.entries(events)) value.hooks[event] = placeHooks(value.hooks[event], wanted, nameOf);
  };
  if (configs) return configs.editJson(file, change).changed ? file : null;
  const value = readJsonOrEmpty(file);
  if (!value) throw new Error(`JSON 파싱 실패: ${file}`);
  change(value);
  return writeJsonIfChanged(file, value, dry) ? file : null;
}

/**
 * Antigravity 전역 설정 디렉토리(환경변수 → 표준 ~/.gemini/config)를 탐색한다.
 * (agy-customizations/SKILL.md 기준 전역 설정 위치는 ~/.gemini/config)
 */
export function discoverAgyConfigDirs({ home = os.homedir(), env = process.env } = {}) {
  const candidates = [];
  const seen = new Set();
  const add = (dir) => {
    if (!dir || !String(dir).trim()) return;
    const resolved = path.resolve(String(dir).trim());
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(resolved);
  };

  // 1순위: agy/gemini 환경변수
  for (const k of ["AGY_CONFIG_DIR", "ANTIGRAVITY_CONFIG_DIR", "GEMINI_CONFIG_DIR"]) {
    add(env[k]);
  }
  // 2순위: 홈 기준 표준 전역 설정 위치 (~/.gemini/config)
  if (home) add(path.join(home, ".gemini", "config"));

  return candidates;
}

// The individual installers stage registrations under the legacy key. Keep that
// representation inside the patch so retries replay the same migration.
export function stageOpenCode({ configs, file, dry }) {
  if (!fs.existsSync(file)) return () => {};
  configs.editJson(file, value => {
    for (const key of ["plugin", "plugins"]) {
      if (key in value && !Array.isArray(value[key])) throw new TypeError(file + ": expected an array for " + key);
    }
    value.plugins = [...new Set([...(value.plugin ?? []), ...(value.plugins ?? [])])];
    delete value.plugin;
  });
  return () => {
    const generated = new Map();
    const plugins = pathKey(path.join(path.dirname(file), "plugins"));
    configs.editJson(file, value => {
      for (const item of value.plugins) {
        const folder = openCodePluginKey(item);
        if (!folder || path.dirname(folder) !== plugins) continue;
        const index = path.join(folder, "index.js");
        if (!fs.existsSync(index) || !fs.lstatSync(index).isFile()) continue;
        const body = fs.readFileSync(index, "utf8");
        if (/dotskills\.context-mode|dotskills\.push-worktree-cleanup|export default openCodePlugin\(/.test(body)) generated.set(index, body);
      }
      const context = generated.has(path.join(plugins, "context-mode", "index.js"));
      value.plugin = value.plugins.filter(item => !context || item !== "context-mode");
      if (!value.plugin.length) delete value.plugin;
      delete value.plugins;
    });
    if (dry) return;
    // Both versions resolve the package entry. Adapt only the generated default
    // export and keep its setup implementation local to that package.
    for (const [index, body] of generated) {
      if (body.includes("export default async function server(")) continue;
      const module = body.replace(/^export default /m, "const plugin = ");
      if (module === body) throw new Error("Unsupported OpenCode module: " + index);
      if (!writeTextAtomic(index, module + "\nexport default " + server.toString() + "\n",
        () => fs.readFileSync(index, "utf8") === body)) throw new Error("Concurrent plugin edit: " + index);
    }
  };
}

// Serialized into each generated plugin. Both OpenCode releases accept the
// function form and expect mutations on the second argument of tool hooks.
async function server({ directory, client }) {
  const hooks = {};
  const session = client?.session;
  const request = id => ({ path: { id } });
  const setup = {
    location: { directory },
    tool: {
      hook(name, handle) {
        hooks["tool." + name] = async (input, output) => {
          const event = { ...input, input: output.args ?? input.args, output: output.output };
          await handle(event);
          if (name === "execute.after") output.output = event.output;
        };
      },
    },
    session: {
      async get({ sessionID }) {
        const info = (await session?.get(request(sessionID)))?.data;
        return { ...info, location: { directory: info?.directory ?? directory } };
      },
      async context({ sessionID }) {
        const messages = (await session.messages(request(sessionID))).data;
        return messages.map(({ info, parts }) => ({ id: info.id, type: info.role, content: parts }));
      },
      prompt({ sessionID, text }) {
        return session.promptAsync({ ...request(sessionID), body: { parts: [{ type: "text", text }] } });
      },
      hook(name, handle) {
        if (name === "prompt") hooks["chat.message"] = async ({ sessionID }, { parts }) => {
          const prompt = parts.find(part => part.type === "text");
          if (prompt) await handle({ sessionID, prompt });
        };
        if (name === "context") hooks["experimental.chat.system.transform"] = async (input, output) => {
          const event = { ...input, system: output.system };
          await handle(event);
          output.system.splice(0, output.system.length, ...event.system);
        };
        if (name === "compaction") hooks["experimental.session.compacting"] = async (input, output) => {
          const event = { ...input, system: output.context };
          await handle(event);
          output.context = event.system;
        };
      },
    },
    event: {
      subscribe({ types }) {
        const stream = new ReadableStream({
          start(controller) {
            hooks.event = async ({ event }) => {
              if (types.includes(event.type)) controller.enqueue({ data: event.properties });
            };
          },
        });
        return stream;
      },
    },
  };
  await plugin.setup(setup);
  return hooks;
}
