// 시험용 Codex: 플러그인 명령과 app-server 의 훅 목록·신뢰를 CODEX_HOME 의 config.toml 하나로 흉내 낸다.
// 실제 CLI(0.179.0)에서 확인한 동작만 따른다: enabled=false 인 플러그인도 installed 로 나오고, add 하면 다시 켜진다.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const home = process.env.CODEX_HOME, config = path.join(home, "config.toml"), args = process.argv.slice(2);
const read = () => (fs.existsSync(config) ? fs.readFileSync(config, "utf8") : "");
const cache = (name) => path.join(home, "plugins", "cache", "dotskills", name);
const plugins = () => [...read().matchAll(/^\[plugins\."([\w-]+)@dotskills"\]\nenabled = (true|false)/gm)].map(([, name, on]) => ({ name, on: on === "true" }));

function hooksOf(file, prefix, extra) {
  const events = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).hooks ?? {} : {};
  return Object.entries(events).flatMap(([event, groups]) => groups.flatMap((group, i) => (group.hooks ?? []).map((hook, j) => {
    const key = `${prefix}:${event}:${i}:${j}`, currentHash = createHash("sha256").update(JSON.stringify(hook)).digest("hex");
    return { key, currentHash, command: hook.command, isManaged: false, trustStatus: read().includes(`[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "${currentHash}"`) ? "trusted" : "untrusted", ...extra };
  })));
}
const hooks = () => [
  ...hooksOf(path.join(home, "hooks.json"), path.join(home, "hooks.json"), { source: "user" }),
  ...plugins().filter(({ on }) => on).flatMap(({ name }) => hooksOf(path.join(cache(name), "1", "hooks", "hooks.json"), `${name}@dotskills`, { source: "plugin", pluginId: `${name}@dotskills` })),
];

if (args[0] === "app-server") {
  createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === "config/batchWrite") for (const [key, { trusted_hash: hash }] of Object.entries(params.edits[0].value)) fs.appendFileSync(config, `\n[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "${hash}"\n`);
    process.stdout.write(`${JSON.stringify({ id, result: method === "hooks/list" ? { data: [{ hooks: hooks(), errors: [] }] } : {} })}\n`);
  });
} else if (args.slice(0, 3).join(" ") === "plugin marketplace upgrade") process.exitCode = read().includes(`[marketplaces.${args[3]}]`) ? 0 : 1;
else if (args.join(" ") === "plugin list") for (const { name, on } of plugins()) console.log(`${name}@dotskills  installed, ${on ? "enabled" : "disabled"}  1`);
else if (args.slice(0, 2).join(" ") === "plugin add") {
  const name = args[2].split("@")[0], source = path.join(ROOT, name === "korean-reply" ? name : `plugins/${name}`, "hooks");
  if (fs.existsSync(source)) fs.cpSync(source, path.join(cache(name), "1", "hooks"), { recursive: true });
  else fs.mkdirSync(cache(name), { recursive: true });
  const section = `[plugins."${name}@dotskills"]\nenabled = `, text = read();
  fs.writeFileSync(config, text.includes(section) ? text.replace(`${section}false`, `${section}true`) : `${text}\n${section}true\n`);
} else process.exitCode = 1;
