// 설치 한 번에 호스트 설정 파일을 한 번만, 온전하게 쓰는지 본다. 사용자의 글과 결정 훅의 엔진 등록은 그대로 남아야 한다.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { HostConfigPatch } from "../scripts/lib/host-config-patch.mjs";
import { hostJson, writeTextAtomic } from "../scripts/lib/hook-files.mjs";
import { engineCodec, setHookEngine } from "../scripts/lib/hooks/mode.mjs";
import { installPluginHooks } from "../scripts/lib/plugin-hooks-install.mjs";
import { installTierGuardHooks } from "../scripts/lib/tier-guard-install.mjs";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { json, ROOT, sandbox, write } from "./support/hook-sandbox.mjs";

const temp = (run) => { const base = createTempDir("dotskills-test-patch-"); try { return run(base); } finally { removeTempDir(base); } };
/** run 이 도는 동안 바꿔 넣은 파일들. 설정은 모두 임시 파일을 거쳐 바꿔 넣으므로 이것이 쓴 횟수다. */
function renames(run) {
  const spy = mock.method(fs, "renameSync");
  try { run(); return spy.mock.calls.map((call) => call.arguments[1]); } finally { spy.mock.restore(); }
}

test("여러 단계가 고친 파일을 한 번에 바꿔 넣고, dry 면 쓰지 않는다", () => temp((base) => {
  const file = path.join(base, "settings.json");
  write(file, { model: "x" });
  const edit = (patch) => { for (const key of ["a", "b", "c"]) assert.equal(patch.editJson(file, (value) => { value[key] = 1; }).changed, true); };
  const dry = new HostConfigPatch({ dry: true });
  edit(dry);
  assert.deepEqual(renames(() => dry.commit()), []);
  assert.deepEqual(json(file), { model: "x" });
  const patch = new HostConfigPatch();
  edit(patch);
  assert.deepEqual(json(file), { model: "x" }, "commit 전에는 디스크를 바꾸지 않는다");
  assert.deepEqual(renames(() => assert.deepEqual(patch.commit().written, [file])), [fs.realpathSync(file)]);
  assert.deepEqual(json(file), { model: "x", a: 1, b: 1, c: 1 });
  assert.deepEqual(fs.readdirSync(base), ["settings.json"], "임시 파일을 남기지 않는다");
}));

test("뜻이 같으면 사용자의 줄바꿈과 들여쓰기를 건드리지 않고, 없는 파일을 만들지 않는다", () => temp((base) => {
  const file = path.join(base, "settings.json"), text = '{\r\n\t"model": "모델",\r\n\t"hooks": {}\r\n}';
  write(file, text);
  const patch = new HostConfigPatch(), change = (value) => { value.hooks = value.hooks ?? {}; };
  assert.equal(patch.editJson(file, change).changed, false);
  assert.equal(patch.editJson(path.join(base, "none.json"), () => {}).changed, false);
  assert.deepEqual(patch.commit().written, []);
  assert.equal(fs.readFileSync(file, "utf8"), text);
  assert.deepEqual(fs.readdirSync(base), ["settings.json"]);
}));

test("모으는 사이에 호스트가 고친 내용을 잃지 않는다", () => temp((base) => {
  const file = path.join(base, ".claude.json");
  write(file, { sessions: 1 });
  const patch = new HostConfigPatch();
  patch.editJson(file, (value) => { value.mcpServers = { ...value.mcpServers, ours: {} }; });
  write(file, { sessions: 2, mcpServers: { theirs: {} } });
  assert.equal(patch.commit().ok, true);
  assert.deepEqual(json(file), { sessions: 2, mcpServers: { theirs: {}, ours: {} } });
}));

/** 임시 파일을 쓸 때마다(= 바꿔 넣기 직전) between(몇 번째) 을 부른다. */
function beforeSwap(file, between, run) {
  const real = fs.writeFileSync, fresh = `${fs.realpathSync(file)}.new-`;
  let count = 0;
  const spy = mock.method(fs, "writeFileSync", (target, ...rest) => { real(target, ...rest); if (String(target).startsWith(fresh)) between(++count, (value) => real(file, JSON.stringify(value))); });
  try { return run(); } finally { spy.mock.restore(); }
}

test("바꿔 넣기 직전에 사용자가 고친 내용도 잃지 않고, 끝없이 바뀌면 덮지 않고 알린다", () => temp((base) => {
  const file = path.join(base, "settings.json"), patchOf = () => { const patch = new HostConfigPatch(); patch.editJson(file, (value) => { value.ours = 1; }); return patch; };
  write(file, { model: "x" });
  const once = beforeSwap(file, (n, save) => { if (n === 1) save({ model: "x", mine: 1 }); }, () => patchOf().commit());
  assert.deepEqual([once.ok, json(file)], [true, { model: "x", mine: 1, ours: 1 }]);

  // Windows 에서 바꿔 넣기가 한 번 거절되어 기다리는 사이의 수정도 같다.
  write(file, { model: "x" });
  const real = fs.renameSync, refused = Object.assign(new Error("사용 중"), { code: "EBUSY" });
  let refuse = true;
  const spy = mock.method(fs, "renameSync", (...args) => { if (refuse) { refuse = false; write(file, { model: "x", late: 1 }); throw refused; } return real(...args); });
  try { assert.equal(patchOf().commit().ok, true); } finally { spy.mock.restore(); }
  assert.deepEqual(json(file), { model: "x", late: 1, ours: 1 });

  write(file, { model: "x" });
  let last;
  const busy = beforeSwap(file, (n, save) => save(last = { model: "x", turn: n }), () => patchOf().commit());
  assert.equal(busy.ok, false);
  assert.match(busy.notes.join("\n"), /settings\.json.*계속/);
  assert.deepEqual(json(file), last);
  assert.deepEqual(fs.readdirSync(base), ["settings.json"]);
}));

test("모을 때는 바꿀 것이 없던 고침도, 그 사이 파일이 바뀌면 모두 다시 적용한다", () => temp((base) => {
  const file = path.join(base, "settings.json"), names = ["a", "b", "c"], all = { hooks: { a: 1, b: 1, c: 1 } };
  const put = (patch, name) => patch.editJson(file, (value) => { value.hooks = { ...value.hooks, [name]: 1 }; }).changed;
  for (const extra of [[], ["d"]]) {
    write(file, all);
    const patch = new HostConfigPatch();
    assert.deepEqual([...names, ...extra].map((name) => put(patch, name)), [false, false, false, ...extra.map(() => true)]);
    write(file, { mine: 1 });
    assert.equal(patch.commit().ok, true);
    assert.deepEqual(json(file), { mine: 1, hooks: Object.fromEntries([...names, ...extra].map((name) => [name, 1])) });
  }
}));

test("쓰지 못한 설정 파일의 훅은 설치 목록에 적지 않고, 전에 적은 기록은 둔다", () => sandbox(async ({ base, dot, env, files, cli, tryCli }) => {
  const block = path.join(base, "block.mjs"), inFile = (file) => json(path.join(dot, "state", "install-manifest.json")).hooks.filter((item) => path.resolve(item.file) === file);
  write(block, 'import fs from "node:fs";\nconst real = fs.renameSync;\nfs.renameSync = (from, to) => { if (process.env.BLOCK_SETTINGS && String(to).endsWith("settings.json")) throw Object.assign(new Error("막힘"), { code: "EROFS" }); return real(from, to); };\n');
  env.NODE_OPTIONS = [env.NODE_OPTIONS, `--import=${pathToFileURL(block).href}`].filter(Boolean).join(" ");
  env.BLOCK_SETTINGS = "1";
  const before = fs.readFileSync(files.settings, "utf8"), failed = tryCli("install", "--host", "claude,codex");
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /오류: 설정을 쓰지 못했습니다.*막힘/);
  assert.equal(fs.readFileSync(files.settings, "utf8"), before);
  assert.deepEqual(inFile(files.settings), []);
  assert.ok(inFile(files.codex).length, "쓴 파일의 훅은 적는다");
  delete env.BLOCK_SETTINGS;
  cli("install", "--host", "claude,codex");
  const recorded = inFile(files.settings);
  assert.ok(recorded.length);
  env.BLOCK_SETTINGS = "1";
  write(files.settings, before);
  assert.equal(tryCli("install", "--host", "claude,codex").status, 1);
  assert.deepEqual(inFile(files.settings), recorded);
}));

test("같은 프로세스에서 설치해도 부른 쪽의 CODEX_HOME 이 남고, 직접 넘긴 CODEX_HOME 은 홈 밖이어도 쓴다", () => sandbox(async ({ base, home, env, work }) => {
  const outside = path.join(base, "account"), run = path.join(base, "run.mjs"), hooks = path.join(outside, "hooks.json");
  fs.mkdirSync(outside);
  write(run, `const { install } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, "scripts", "install.mjs")).href)});\nconst given = process.argv[2] === "given" ? { env: { ...process.env } } : undefined;\nif (given) delete process.env.CODEX_HOME;\nprocess.exitCode = await install(["--host", "codex", "--dry-run"], given);\nconsole.log("남은 값: " + process.env.CODEX_HOME);\n`);
  const go = (how) => { const r = spawnSync(process.execPath, [run, how], { env: { ...env, CODEX_HOME: outside }, cwd: work, encoding: "utf8", windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  const inherited = go("inherited");
  assert.ok(inherited.includes(`남은 값: ${outside}`), inherited);
  assert.ok(!inherited.includes(hooks), "물려받은 값은 임시 홈 밖을 고치지 않는다");
  assert.ok(go("given").includes(hooks));
}));

test("손상된 설정은 덮지 않고, 한 파일을 쓰지 못해도 나머지는 쓴다", () => temp((base) => {
  const [broken, list, blocked, fine] = ["broken.json", "list.json", "blocked.json", "fine.json"].map((name) => path.join(base, name));
  write(broken, "{ 깨진 글"); write(list, "[1]"); write(blocked, { keep: true }); write(fine, {});
  const patch = new HostConfigPatch(), set = (value) => { value.on = true; }, ran = [];
  for (const file of [broken, list]) assert.throws(() => patch.editJson(file, set), /파싱 실패/);
  for (const file of [blocked, fine]) { patch.editJson(file, set); patch.after(file, () => ran.push(file)); }
  const real = fs.renameSync, spy = mock.method(fs, "renameSync", (from, to) => { if (path.basename(to) === "blocked.json") throw Object.assign(new Error("막힘"), { code: "EROFS" }); return real(from, to); });
  let result;
  try { result = patch.commit(); } finally { spy.mock.restore(); }
  assert.equal(result.ok, false);
  assert.match(result.notes.join("\n"), /blocked\.json.*막힘/);
  assert.deepEqual([fs.readFileSync(broken, "utf8"), json(list), json(blocked), json(fine)], ["{ 깨진 글", [1], { keep: true }, { on: true }]);
  assert.deepEqual(ran, [fine], "쓰지 못한 파일의 뒷일은 하지 않는다");
  assert.equal(fs.readdirSync(base).length, 4);
}));

test("훅 등록 파일은 ASCII 로만 적고 읽은 값은 같다. 다른 설정의 한글은 그대로 둔다", () => temp((base) => {
  const value = { hooks: { Stop: [{ hooks: [{ type: "command", command: 'node "C:/홈/a.mjs"', statusMessage: "기록 확인 🙂 \"따옴표\" \\u" }] }] } };
  for (const name of ["hooks.json", "dotskills.json"]) {
    const text = hostJson(path.join(base, name), value);
    assert.match(text, /^[\x00-\x7f]*$/);
    assert.deepEqual(JSON.parse(text), value);
    // cp949 처럼 ASCII 만 같은 코드로 읽어도 뜻이 바뀌지 않는다.
    assert.deepEqual(JSON.parse(Buffer.from(text).toString("latin1")), value);
  }
  assert.match(hostJson(path.join(base, "settings.json"), value), /기록 확인/);
  // 전에 UTF-8 로 적은 훅 파일도 다음 설치에서 한 번 고친다.
  const file = path.join(base, "hooks.json"), patch = new HostConfigPatch();
  write(file, value);
  patch.editJson(file, () => {});
  assert.deepEqual(patch.commit().written, [file]);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /[^\x00-\x7f]/);
  assert.deepEqual(json(file), value);
}));

test("저장소가 싣는 훅 선언은 모두 ASCII 다", () => {
  for (const plugin of fs.readdirSync(path.join(ROOT, "plugins"))) {
    const dir = path.join(ROOT, "plugins", plugin, "hooks");
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir).filter((item) => item.endsWith(".json")) : []) {
      assert.doesNotMatch(fs.readFileSync(path.join(dir, name), "utf8"), /[^\x00-\x7f]/, `${plugin}/hooks/${name}: 한글은 \\uXXXX 로 적는다`);
      json(path.join(dir, name));
    }
  }
});

test("링크로 둔 설정은 링크를 남기고 가리키는 파일을 바꾼다", (t) => temp((base) => {
  const real = path.join(base, "dotfiles", "settings.json"), link = path.join(base, "settings.json");
  write(real, "{}");
  try { fs.symlinkSync(real, link, "file"); } catch (error) { if (error.code === "EPERM") return t.skip("이 계정은 파일 링크를 만들 수 없다"); throw error; }
  writeTextAtomic(link, "{\"a\":1}");
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.deepEqual(json(real), { a: 1 });
}));

test("엔진으로 돌리는 중에 설치하면 JS 로 되돌려 쓰지 않고, 엔진을 못 쓰면 모두 JS 로 돌린다", () => sandbox(async ({ env, home, files, dot, at }) => {
  write(at(".grok", "config.toml"), "");
  const plugins = [{ name: "decision-memory", dir: path.join(ROOT, "plugins", "decision-memory") }], all = [files.settings, files.agy, at(".grok", "hooks", "dotskills.json")];
  const install = (probe) => {
    const configs = new HostConfigPatch({ codec: engineCodec({ env, home, probe }) }), options = { root: ROOT, home, env, configs };
    installTierGuardHooks(options);
    const { records } = installPluginHooks({ ...options, plugins, recorded: [] });
    return { records, ...configs.commit() };
  };
  const first = install(() => true), js = all.map((file) => fs.readFileSync(file, "utf8"));
  setHookEngine("rust", { env, home, probe: () => true });
  const rust = all.map((file) => fs.readFileSync(file, "utf8"));
  assert.notDeepEqual(rust, js);
  const again = install(() => true);
  assert.deepEqual(again.written, [], "바뀐 것이 없으면 한 번도 쓰지 않는다");
  assert.deepEqual(all.map((file) => fs.readFileSync(file, "utf8")), rust);
  assert.deepEqual(again.records, first.records, "설치 목록에는 언제나 JS 꼴을 적는다");

  const fallen = install(() => false);
  assert.match(fallen.notes.join("\n"), /결정 훅은 JS 로 둡니다/);
  assert.deepEqual(all.map((file) => json(file)), js.map((text) => JSON.parse(text)));
  assert.equal(fs.readFileSync(path.join(dot, "state", "hook-engine"), "utf8"), "js\n");
}));
