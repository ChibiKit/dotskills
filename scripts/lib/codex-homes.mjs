/**
 * codex-homes — 이 홈에서 쓰는 Codex 홈을 모두 찾는다: CODEX_HOME, ~/.codex, Orca 가 계정마다 만든 홈.
 *
 * 홈마다 config.toml(플러그인·훅 신뢰)과 hooks.json 이 따로라서 하나만 갱신하면 다른 홈에는 옛 훅이 남는다.
 * plugins·skills 는 링크로 ~/.codex 와 함께 쓰기도 한다. 그래서 캐시가 있다는 것만으로 그 홈에서 켜져 있다고 보지 않는다.
 */
import fs from "node:fs";
import path from "node:path";
import { pathKey } from "../dotskills-config.mjs";
import { isAccountHome } from "./hostless-env.mjs";

const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const isDirectory = (dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } };
const childrenOf = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
const isInside = (dir, parent) => { const rel = path.relative(pathKey(parent), pathKey(dir)); return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); };

/** 같은 폴더를 다르게 적은 것은 먼저 나온 표기 하나만 남긴다. */
export function uniqueDirs(dirs) {
  const seen = new Set();
  return dirs.filter((dir) => { const key = pathKey(dir); return !seen.has(key) && seen.add(key); });
}

/** 앱이 사용자별 자료를 두는 폴더. 임시 홈에서 돌 때는 그 홈 밖을 가리키는 환경변수를 믿지 않는다. */
function appDataDirs({ home, env, own }) {
  const [name, ...fallback] = { win32: ["APPDATA", "AppData", "Roaming"], darwin: [null, "Library", "Application Support"] }[process.platform] ?? ["XDG_CONFIG_HOME", ".config"];
  const set = name && env[name];
  return [...(set && (own || isInside(set, home)) ? [set] : []), path.join(home, ...fallback)];
}

/** 실제로 쓰는 홈만 고른다. 로그인도 플러그인도 없는 폴더는 Orca 가 틀만 만들어 둔 것이다. */
const inUse = (dir) => isFile(path.join(dir, "config.toml")) && (isFile(path.join(dir, "auth.json")) || isDirectory(path.join(dir, "plugins")));

function orcaHomes(options) {
  return appDataDirs(options).map((dir) => path.join(dir, "orca")).flatMap((orca) => [
    ...childrenOf(path.join(orca, "codex-accounts")).sort().map((account) => path.join(orca, "codex-accounts", account, "home")),
    path.join(orca, "codex-runtime-home", "home"),
  ]).filter(inUse);
}

/**
 * 첫 항목은 지금 쓰는 홈(CODEX_HOME, 없으면 ~/.codex)이고 아직 없어도 돌려준다. 나머지는 있는 것만이다.
 * 같은 폴더를 다르게 적은 것은 하나로 센다. 계정의 홈이 아닌 곳(시험용 임시 홈)에서는 그 홈 밖의 것을 찾지 않는다.
 */
export function codexHomes({ home, env = process.env }) {
  const own = isAccountHome(home), standard = path.join(home, ".codex");
  const primary = String(env.CODEX_HOME ?? "").trim() ? path.resolve(String(env.CODEX_HOME).trim()) : standard;
  const others = [standard, ...orcaHomes({ home, env, own }).filter((dir) => own || isInside(dir, home))].filter(isDirectory);
  return uniqueDirs([primary, ...others]);
}

const readToml = (dir) => { try { return fs.readFileSync(path.join(dir, "config.toml"), "utf8"); } catch { return null; } };
const PLUGIN_SECTION = /^[ \t]*\[plugins\.(?:"([^"\r\n]+)"|'([^'\r\n]+)')\][^\r\n]*(?:\r?\n(?![ \t]*\[)[^\r\n]*)*/gm;
const ENABLED = /^([ \t]*enabled[ \t]*=[ \t]*)(true|false)/m;

/** config.toml 에 켜져 있는 그 마켓플레이스의 플러그인 이름. */
export function enabledCodexPlugins(dir, marketplace = "dotskills") {
  return [...(readToml(dir) ?? "").matchAll(PLUGIN_SECTION)].filter(([section]) => ENABLED.exec(section)?.[2] !== "false")
    .map(([, a, b]) => a ?? b).filter((id) => id.endsWith(`@${marketplace}`)).map((id) => id.slice(0, -marketplace.length - 1));
}

/** 그 홈에서 dotskills 플러그인으로 훅이 도는지. 도는 훅을 hooks.json 에 또 적으면 두 번 돈다. */
export function hasCodexPlugin(dir, name) {
  if (!fs.existsSync(path.join(dir, "plugins", "cache", "dotskills", name))) return false;
  return readToml(dir) === null || enabledCodexPlugins(dir).includes(name);
}

/** 플러그인을 끈 config.toml 내용. 구역은 남겨 두므로 다시 `plugin add` 하면 켜진다. */
export function disableCodexPlugins(toml, names) {
  const newline = toml.includes("\r\n") ? "\r\n" : "\n";
  return toml.replace(PLUGIN_SECTION, (section, a, b) => {
    const id = a ?? b;
    if (!id.endsWith("@dotskills") || !names.has(id.slice(0, -"@dotskills".length))) return section;
    if (ENABLED.test(section)) return section.replace(ENABLED, "$1false");
    return section.replace(/^[^\r\n]*/, (header) => `${header}${newline}enabled = false`);
  });
}
