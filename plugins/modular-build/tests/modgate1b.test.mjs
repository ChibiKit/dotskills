import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const plugin = fileURLToPath(new URL("../", import.meta.url));
const cli = "scripts/module-map.mjs";
const hook = "hooks-handlers/on-write.mjs";
const langMap = "lang-map.json";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "modgate1b-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(rel, contents) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    return file;
  }
  const cwd = path.join(root, "project");
  write("project/MODULE_MAP.md", "# MODULE MAP\n");
  for (const file of [cli, hook, langMap]) {
    const source = path.join(plugin, file);
    if (fs.existsSync(source)) write(file, fs.readFileSync(source));
  }
  function run(command, args, options) {
    const result = spawnSync(command, args, { cwd, encoding: "utf8", ...options });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return { code: result.status, stdout: result.stdout, stderr: result.stderr, output: result.stdout + result.stderr };
  }
  return {
    write,
    project: (rel, contents) => write("project/" + rel, contents),
    check: (...args) => run(process.execPath, [path.join(root, cli), "check", ...args]),
    command: (name, ...args) => run(process.execPath, [path.join(root, cli), name, ...args]),
    withPreload: (preload, name = "check") =>
      run(process.execPath, ["--require", preload, path.join(root, cli), name]),
    git: (...args) => {
      const result = run("git", args);
      assert.equal(result.code, 0, result.output);
      return result.output.trim();
    },
    hook: (file) => run(process.execPath, [path.join(root, hook)], {
      input: JSON.stringify(typeof file === "string" ? { tool_input: { file_path: file } } : file),
    }),
  };
}

function map(...files) {
  return "# MODULE MAP\n### `src` — 소스\n- 파일: " + files.map(f => "`" + f + "`").join(", ") + "\n";
}

test("추적 중인 미분류 텍스트와 UTF-8 경계만 경고합니다", t => {
  const f = fixture(t);
  f.project("src/main.py", "pass\n");
  f.project("MODULE_MAP.md", map("main.py"));
  f.project("note.zzz", "메모");
  f.project("README", "메모");
  f.project("boundary.zzz", "a".repeat(8191) + "한글");
  f.project("binary.zzz", Buffer.from([65, 0, 66]));
  f.project("legacy/note.zzz", "메모");
  f.project("cache/nested/note.zzz", "메모");
  f.project(".modular-build.json", JSON.stringify({ ignore: ["legacy/**"], skipDirs: ["cache"] }));
  f.git("init", "-q");
  f.git("add", ".");
  f.project("untracked.zzz", "메모");

  const normal = f.check();
  assert.equal(normal.code, 0, normal.output);
  assert.match(normal.output, /미분류 3건/);
  for (const name of ["note.zzz", "README", "boundary.zzz"]) {
    assert.ok(normal.output.split(/\r?\n/).some(line => line.trim() === name), normal.output);
  }
  assert.doesNotMatch(normal.output, /binary\.zzz|legacy\/|cache\/|untracked\.zzz/);
  const strict = f.check("--strict");
  assert.equal(strict.code, 1, strict.output);
  assert.match(strict.output, /미분류 3건/);
});

for (const git of [false, true]) {
  test(`${git ? "Git" : "walk"} 모드에서 init·sync·stat·check의 대상이 일치합니다`, t => {
    const f = fixture(t);
    const mapPath = f.project("MODULE_MAP.md", "");
    fs.unlinkSync(mapPath);
    f.project("src/main.py", "pass");
    f.project(".github/scripts/x.sh", "echo hi");
    if (git) {
      f.git("init", "-q");
      f.git("add", ".");
    }
    const init = f.command("init");
    assert.equal(init.code, 0, init.output);
    const initial = f.check();
    f.project("src/new.py", "pass");
    const sync = f.command("sync");
    assert.equal(sync.code, 0, sync.output);
    const result = f.check();
    assert.equal(initial.code, 0, initial.output);
    assert.equal(result.code, 0, result.output);
    assert.match(result.stdout, /지도와 실제가 일치/);
    const synced = fs.readFileSync(mapPath, "utf8");
    assert.equal(synced.includes("new.py"), !git);
    assert.doesNotMatch(synced, /x\.sh/);
    const stat = f.command("stat");
    assert.equal(stat.code, 0, stat.output);
    assert.equal(stat.stdout.includes("src/new.py"), !git);
    assert.doesNotMatch(stat.stdout, /x\.sh/);
    if (git) {
      f.git("add", "src/new.py");
      const afterAdd = f.command("sync");
      assert.equal(afterAdd.code, 0, afterAdd.output);
      assert.match(fs.readFileSync(mapPath, "utf8"), /new\.py/);
      const check = f.check();
      assert.equal(check.code, 0, check.output);
    }
  });
}

for (const [operation, target] of [
  ["readdirSync", "locked"], ["readFileSync", "unreadable.py"], ["openSync", "unreadable.zzz"],
]) {
  test(`${target}의 ${operation} 오류 시 네 명령이 실패하고 지도는 그대로입니다`, t => {
    const f = fixture(t);
    f.project("locked/" + (target === "locked" ? "main.py" : target), "pass");
    f.project("src/main.py", "pass");
    const original = map("old.py");
    const mapPath = f.project("MODULE_MAP.md", original);
    const preload = f.write("deny.cjs", `
      const fs = require("node:fs");
      const path = require("node:path");
      const original = fs.${operation};
      fs.${operation} = (file, ...args) => {
        if (typeof file === "string" && path.basename(file) === ${JSON.stringify(target)}) {
          throw Object.assign(new Error("EACCES"), { code: "EACCES" });
        }
        return original(file, ...args);
      };
    `);
    for (const name of ["sync", "stat", "check", "init"]) {
      if (name === "init") fs.unlinkSync(mapPath);
      const result = f.withPreload(preload, name);
      assert.equal(result.code, 1, name + "\n" + result.output);
      assert.match(result.stderr, new RegExp(target + ".*EACCES"));
      if (name === "check") assert.match(result.stderr, /읽기 실패 1건.*미분류 0건/);
      if (name === "init") assert.equal(fs.existsSync(mapPath), false);
      else assert.equal(fs.readFileSync(mapPath, "utf8"), original);
    }
  });
}

test("지도 읽기 오류는 check와 sync에서 경로와 사유를 보고합니다", t => {
  const f = fixture(t);
  const original = map("old.py");
  const mapPath = f.project("MODULE_MAP.md", original);
  f.project("src/main.py", "pass");
  const preload = f.write("deny-map.cjs", `
    const fs = require("node:fs");
    const path = require("node:path");
    const original = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      if (typeof file === "string" && path.basename(file) === "MODULE_MAP.md") {
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      }
      return original(file, ...args);
    };
  `);
  for (const name of ["check", "sync"]) {
    const result = f.withPreload(preload, name);
    assert.equal(result.code, 1, result.output);
    assert.match(result.stderr, /MODULE_MAP\.md.*EACCES/);
    assert.equal(fs.readFileSync(mapPath, "utf8"), original);
  }
});

test("sync는 빈 파일 목록을 갱신하고 코드 블록 속 예시는 보존합니다", t => {
  const f = fixture(t);
  f.project("src/keep.txt", "");
  const example = ["```", "### `example`", "- 파일: `example.py`", "```"].join("\n");
  const mapPath = f.project("MODULE_MAP.md", example + "\n" + map("deleted.py"));
  const sync = f.command("sync");
  assert.equal(sync.code, 0, sync.output);
  assert.ok(fs.readFileSync(mapPath, "utf8").startsWith(example + "\n"));
  const check = f.check();
  assert.equal(check.code, 0, check.output);
});

test("손상된 Git 메타데이터에서 네 명령이 사유를 알리고 순회합니다", t => {
  const f = fixture(t);
  const mapPath = f.project("MODULE_MAP.md", "");
  fs.unlinkSync(mapPath);
  f.project(".git", "gitdir: missing");
  f.project("src/main.py", "pass");
  f.project("note.zzz", "메모");
  for (const name of ["init", "stat", "sync", "check"]) {
    const result = f.command(name);
    assert.equal(result.code, 0, name + "\n" + result.output);
    assert.equal(result.stderr.trim().split(/\r?\n/).length, 1);
    assert.match(result.stderr, /Git.*(?:missing|repository)/);
    if (name === "check") assert.match(result.stdout, /미분류 1건[\s\S]*note\.zzz/);
  }
  const strict = f.command("check", "--strict");
  assert.equal(strict.code, 1, strict.output);
  assert.match(strict.stderr, /읽기 실패 0건.*미분류 1건/);
});

test("UTF-8 끝 경계 8191·8192·8193바이트에서 미완성 문자와 NUL을 구별합니다", t => {
  const f = fixture(t);
  for (const length of [8191, 8192, 8193]) {
    const prefix = Buffer.from("boundary-" + "a".repeat(8187 - 9) + "한");
    const sample = Buffer.concat([prefix, Buffer.from("글")]).subarray(0, length);
    f.project(`text-${length}.zzz`, sample);
    f.project(`nul-${length}.zzz`, Buffer.concat([Buffer.alloc(length - 1, 65), Buffer.from([0])]));
  }
  const preload = f.write("utf8-boundary.cjs", `
    const includes = String.prototype.includes;
    String.prototype.includes = function (needle, ...args) {
      if (needle === "\\0" && this.startsWith("boundary-") && this.endsWith("\\uFFFD")) {
        throw new Error("NUL 검사에 미완성 UTF-8 문자가 남았습니다");
      }
      return includes.call(this, needle, ...args);
    };
  `);
  const result = f.withPreload(preload);
  assert.equal(result.code, 0, result.output);
  assert.match(result.stdout, /미분류 4건/);
  for (const length of [8191, 8192, 8193]) assert.match(result.stdout, new RegExp(`text-${length}\\.zzz`));
  assert.match(result.stdout, /nul-8193\.zzz/);
  assert.doesNotMatch(result.stdout, /nul-819[12]\.zzz/);
});

test("새 확장자와 파일명을 source로 분류하며 ext 재정의를 유지합니다", t => {
  const f = fixture(t);
  const files = ["script.PS1", "module.psm1", "build.sh", "build.bat", "build.cmd", "Makefile", "main.py"];
  for (const file of files) f.project("src/" + file, "\n");
  f.project("MODULE_MAP.md", map(...files));
  const normal = f.check("--strict");
  assert.equal(normal.code, 0, normal.output);
  assert.match(normal.output, /소스 7개/);

  f.project(".modular-build.json", JSON.stringify({ ext: [".PS1"] }));
  f.project("MODULE_MAP.md", map("script.PS1"));
  const override = f.check("--strict");
  assert.equal(override.code, 0, override.output);
  assert.match(override.output, /소스 1개/);
  assert.doesNotMatch(override.output, /미분류/);
  const python = f.project("src/main.py", "pass\n");
  assert.deepEqual(JSON.parse(f.hook(python).output), { suppressOutput: true });
});

for (const file of ["unreadable.zzz", "unreadable.py"]) {
  test(`${file} 읽기 오류는 종료 1입니다`, t => {
    const f = fixture(t);
    f.project("src/" + file, "메모");
    f.project("MODULE_MAP.md", file.endsWith(".py") ? map(file) : "# MODULE MAP\n");
    f.git("init", "-q");
    f.git("add", ".");
    const preload = f.write("deny.cjs", `
      const fs = require("node:fs");
      const path = require("node:path");
      for (const method of ["openSync", "readFileSync"]) {
        const original = fs[method];
        fs[method] = (file, ...args) => {
          if (typeof file === "string" && path.basename(file) === ${JSON.stringify(file)}) {
            throw Object.assign(new Error("EACCES"), { code: "EACCES" });
          }
          return original(file, ...args);
        };
      }
    `);
    const result = f.withPreload(preload);
    assert.equal(result.code, 1, result.output);
    assert.ok(result.output.includes(file), result.output);
    assert.match(result.output, /EACCES/);
  });
}

const valid = { version: 1, source: [".abc"], data: [".md"], generated: [], ignore: [], names: {} };

test("Git 검사는 인덱스와 작업 트리 양쪽의 일반 파일만 검사합니다", t => {
  const f = fixture(t);
  f.git("init", "-q");
  const source = f.project("src/main.py", "pass");
  const deleted = f.project("deleted.zzz", "메모");
  f.project("MODULE_MAP.md", map("main.py"));
  f.git("add", ".");
  const oid = f.git("hash-object", "-w", source);
  const directoryLink = path.join(path.dirname(source), "directory.zzz");
  const danglingLink = path.join(path.dirname(source), "dangling.zzz");
  fs.symlinkSync(path.dirname(source), directoryLink, "junction");
  if (process.platform === "win32") {
    f.project("src/dangling.zzz", "missing-target");
  } else {
    fs.symlinkSync("missing-target", danglingLink);
  }
  for (const name of ["directory.zzz", "dangling.zzz"]) {
    f.git("update-index", "--add", "--cacheinfo", `120000,${oid},src/${name}`);
  }
  fs.rmSync(deleted);
  f.project("src/untracked.py", "pass");
  for (const args of [[], ["--strict"]]) {
    const result = f.check(...args);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /소스 1개/);
    assert.doesNotMatch(result.output, /directory\.zzz|dangling\.zzz|deleted\.zzz|untracked\.py/);
  }
});

for (const method of ["realpathSync", "readdirSync"]) {
  test(`walk의 ${method} 오류는 경로와 사유를 보고합니다`, t => {
    const f = fixture(t);
    f.project("locked/note.zzz", "메모");
    const preload = f.write("deny-dir.cjs", `
      const fs = require("node:fs");
      const path = require("node:path");
      const original = fs.${method};
      fs.${method} = (file, ...args) => {
        if (typeof file === "string" && path.basename(file) === "locked") {
          throw Object.assign(new Error("EACCES"), { code: "EACCES" });
        }
        return original(file, ...args);
      };
    `);
    const result = f.withPreload(preload);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /locked[^\r\n]*EACCES/);
  });
}

test("잘못된 ext 값은 CLI와 훅에서 설정 오류로 보고합니다", t => {
  const f = fixture(t);
  const file = f.project("src/main.py", "pass");
  f.project("MODULE_MAP.md", map("main.py"));
  for (const ext of [".py", [".py", 1], null]) {
    f.project(".modular-build.json", JSON.stringify({ ext }));
    const check = f.check();
    assert.equal(check.code, 1, check.output);
    assert.match(check.output, /\.modular-build\.json.*ext/);
    const output = JSON.parse(f.hook(file).output);
    assert.match(output.hookSpecificOutput?.additionalContext ?? "", /\.modular-build\.json.*ext/);
  }
});

test("상위 Git 저장소가 무시한 독립 프로젝트는 walk로 확인합니다", t => {
  const f = fixture(t);
  const parent = path.dirname(f.write(".gitignore", "/project/\n"));
  f.git("-C", parent, "init", "-q");
  f.project("src/main.py", "pass");
  f.project("MODULE_MAP.md", map("main.py"));
  f.project("note.zzz", "메모");
  const result = f.check();
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /소스 1개/);
  assert.match(result.output, /미분류 1건[\s\S]*note\.zzz/);
});

test("훅과 CLI가 같은 lang-map의 변경을 읽습니다", t => {
  const f = fixture(t);
  f.write(langMap, JSON.stringify(valid));
  const file = f.project("src/custom.ABC", "echo hi");
  f.project("src/old.py", "pass");
  assert.match(JSON.parse(f.hook(file).output).hookSpecificOutput?.additionalContext ?? "", /custom\.ABC/);
  f.project("MODULE_MAP.md", map("custom.ABC"));
  const result = f.check();
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /소스 1개/);
  assert.match(result.output, /미분류 1건[\s\S]*src\/old\.py/);

  const source = fs.readFileSync(path.join(plugin, hook), "utf8");
  assert.doesNotMatch(source, /["']\.(?:ps1|psm1|sh|bat|cmd|ts|tsx|js|mjs|cjs)["']/);
});

for (const [reason, contents] of [
  ["중복", JSON.stringify({ ...valid, data: [".abc"] })],
  ["version", JSON.stringify({ ...valid, version: 2 })],
  ["names", JSON.stringify({ ...valid, names: { Makefile: "other" } })],
  ["확장자", JSON.stringify({ ...valid, source: [".ABC"] })],
  ["손상", "{"],
  ["누락", null],
]) {
  test(`lang-map ${reason} 오류를 두 경로에서 알립니다`, t => {
    const f = fixture(t);
    if (contents === null) fs.rmSync(f.write(langMap, ""), { force: true });
    else f.write(langMap, contents);
    const file = f.project("src/main.py", "pass");
    f.project("MODULE_MAP.md", map("main.py"));
    const check = f.check();
    assert.equal(check.code, 1, check.output);
    assert.match(check.output, /lang-map\.json/);
    const output = JSON.parse(f.hook(file).output);
    assert.match(output.hookSpecificOutput?.additionalContext ?? "", /lang-map\.json/);
  });
}

test("패치로 바뀐 각 파일과 Antigravity 편집을 지도와 대조한다", t => {
  const f = fixture(t);
  f.project("src/a.js", "export {}");
  f.project("src/b.js", "export {}");
  const out = f.hook({ tool_name: "apply_patch", tool_input: {
    command: "*** Begin Patch\n*** Update File: src/a.js\n*** Add File: src/b.js\n*** End Patch",
  } });
  const notes = JSON.parse(out.stdout).hookSpecificOutput.additionalContext;
  assert.match(notes, /src\/a\.js/);
  assert.match(notes, /src\/b\.js/);
  assert.match(f.hook({ toolCall: { name: "edit_file", args: { Path: "src/a.js" } } }).stdout, /src\/a\.js/);
});
