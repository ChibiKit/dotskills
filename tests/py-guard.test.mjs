// node --test tests/py-guard.test.mjs
// py-guard 가 작업 폴더가 아니라 대상 파일의 프로젝트로 판정하는지, 예외·mode·자기 보호가 지켜지는지 확인한다.
// 호스트마다 다른 입력 모양은 plugins/verify-harness/tests 가 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createTempDir, removeTempDir } from "../scripts/lib/tmp-cleanup.mjs";
import { shellTargets } from "../plugins/verify-harness/scripts/policy-targets.mjs";
import { checkPythonPolicy, detectProjectKind, loadPyGuardConfig, shouldEnforcePyGuard } from "../plugins/verify-harness/scripts/py-guard.mjs";

const HOOK = fileURLToPath(new URL("../plugins/verify-harness/hooks-handlers/on-pre-write.mjs", import.meta.url));

/** 폴더 하나에 저장소들과 따로 떨어진 DOTSKILLS_HOME 을 만든다. `config` 가 없으면 설정 파일도 없다. */
function sandbox(t, files, config) {
  const root = createTempDir("dotskills-py-guard-");
  t.after(() => removeTempDir(root));
  const at = (...parts) => path.join(root, ...parts);
  for (const file of files) {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    if (file.endsWith("/")) fs.mkdirSync(at(file), { recursive: true }); else fs.writeFileSync(at(file), "");
  }
  const dotHome = at("home", ".dotskills");
  const configure = (value) => {
    fs.mkdirSync(dotHome, { recursive: true });
    fs.writeFileSync(path.join(dotHome, "py-allow.json"), typeof value === "string" ? value : JSON.stringify(value));
  };
  if (config) configure(config);
  const check = (payload) => checkPythonPolicy(payload, { dotHome });
  return {
    at, dotHome, configure, check,
    write: (file, cwd = "") => check({ tool_name: "Write", cwd: at(cwd), tool_input: { file_path: file, content: "x = 1" } }).deny,
    shell: (command, cwd = "") => check({ tool_name: "Bash", cwd: at(cwd), tool_input: { command } }).deny,
  };
}

const MONOREPO = ["docker/Cargo.toml", "docker/src/main.rs", "docker/apps/example-app/pyproject.toml", "docker/apps/example-app/src/main.py", "docker/apps/example-app2/old.py", "docker/tools/"];

test("이중 구조 저장소: 작업 폴더가 Rust 루트여도 Python 하위 프로젝트의 파일은 허용한다", (t) => {
  const box = sandbox(t, MONOREPO);
  for (const file of ["apps/example-app/src/main.py", "apps/example-app/not/yet/there/new.py", box.at("docker/apps/example-app/new.py")]) assert.equal(box.write(file, "docker"), false, file);
  assert.equal(box.shell("echo ok > apps/example-app/new.py", "docker"), false);
  assert.equal(box.shell("cd apps/example-app && python - <<'EOF'\nprint(1)\nEOF", "docker"), false);
  // 반대로 Python 폴더에서 불러도 Rust 쪽 파일은 막는다.
  for (const file of ["../../tools/new.py", box.at("docker/src/new.py")]) assert.equal(box.write(file, "docker/apps/example-app"), true, file);
  assert.equal(box.shell("cd ../.. && echo ok > tools/new.py", "docker/apps/example-app"), true);
  assert.equal(box.shell("cd nowhere; echo ok > tools/new.py", "docker"), true, "없는 폴더로는 옮겨지지 않는다");
});

test("모든 입력 모양에서 대상 경로로 판정한다", (t) => {
  const box = sandbox(t, MONOREPO);
  const inputs = {
    file_path: (file) => ({ tool_name: "Edit", tool_input: { file_path: file } }),
    path: (file) => ({ tool_name: "write", tool_input: { path: file } }),
    TargetFile: (file) => ({ toolCall: { name: "write_to_file", args: { TargetFile: file } } }),
    Path: (file) => ({ toolCall: { name: "edit_file", args: { Path: file } } }),
    patch: (file) => ({ tool_name: "apply_patch", tool_input: { command: `*** Begin Patch\n*** Update File: ${file}\n@@\n+x\n*** End Patch` } }),
  };
  for (const [name, payload] of Object.entries(inputs)) {
    for (const [file, deny] of [["apps/example-app/src/main.py", false], ["tools/new.py", true]]) assert.equal(box.check({ cwd: box.at("docker"), ...payload(file) }).deny, deny, `${name} ${file}`);
  }
  // 한 패치가 두 프로젝트를 건드리면 막아야 할 쪽이 이긴다.
  assert.equal(box.check({ cwd: box.at("docker"), tool_name: "apply_patch", tool_input: { command: "*** Add File: apps/example-app/a.py\n+x\n*** Add File: tools/b.py\n+x" } }).deny, true);
});

test("프로젝트 성격: 가까운 마커가 이기고, 같은 폴더에서는 Cargo.toml 이 이긴다", (t) => {
  const markers = ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile", "uv.lock", "poetry.lock", ".venv/", "environment.yml", "environment.yaml", "conda-meta/"];
  const box = sandbox(t, ["rust/Cargo.toml", "rust/mixed/Cargo.toml", "rust/mixed/pyproject.toml", "plain/a.py", ...markers.map((name, n) => `rust/p${n}/${name}`)]);
  markers.forEach((name, n) => assert.equal(detectProjectKind(box.at(`rust/p${n}/deep/er`)), "python", name));
  assert.equal(detectProjectKind(box.at("rust/mixed")), "rust");
  assert.equal(detectProjectKind(box.at("rust/src")), "rust");
  assert.equal(detectProjectKind(box.at("plain")), "unknown");
});

test("기본 동작: 마커 없는 Python 폴더는 만들기·고치기·인라인 실행을 허용하고, Rust 저장소는 막는다", (t) => {
  const box = sandbox(t, ["scripts/old.py", "rust/Cargo.toml", "rust/old.py"]);
  for (const file of ["old.py", "new.py", "requirements.txt"]) assert.equal(box.write(file, "scripts"), false, file);
  for (const command of ["echo ok > new.py", "python -c 'print(1)'", "python old.py"]) assert.equal(box.shell(command, "scripts"), false, command);
  for (const file of ["old.py", "src/new.pyi", "pyproject.toml", "sub/uv.lock"]) assert.equal(box.write(file, "rust"), true, file);
  for (const command of ["echo ok > new.py", "python -c 'print(1)'", "rm Cargo.toml"]) assert.equal(box.shell(command, "rust"), true, command);
  assert.equal(box.shell("python old.py", "rust"), false, "blockPythonExec 는 기본으로 꺼져 있다");
  assert.equal(box.write("src/main.rs", "rust"), false);
});

test("allowPaths: 대상과 작업 폴더 양쪽에서 풀고, 이름이 앞부분만 같은 폴더는 맞지 않는다", (t) => {
  const box = sandbox(t, ["docker/Cargo.toml", "docker/apps/example-app/a.py", "docker/apps/example-app2/a.py"], { allowPaths: ["apps/example-app/"] });
  for (const cwd of ["docker", "", "docker/apps/example-app"]) {
    assert.equal(box.write(box.at("docker/apps/example-app/new.py"), cwd), false, `허용: ${cwd}`);
    for (const other of ["example-app2", "my-example-app", "example"]) assert.equal(box.write(box.at(`docker/apps/${other}/new.py`), cwd), true, `차단: ${other} ${cwd}`);
    assert.equal(box.write(box.at("docker/myapps/example-app/new.py"), cwd), true, `차단: myapps ${cwd}`);
  }
  assert.equal(box.write("apps/example-app/../other/new.py", "docker"), true, "..은 풀고 나서 본다");
  assert.equal(box.write("apps/example-app/pyproject.toml", "docker"), false, "허용한 폴더에는 마커도 만들 수 있다");
  assert.equal(box.shell("cd apps/example-app && python -c 'print(1)'", "docker"), false);

  box.configure({ allowPaths: ["apps\\example-app"] });
  assert.equal(box.write(box.at("docker/apps/example-app/new.py")), false, "역슬래시로 적은 예외");
  box.configure({ allowPaths: [box.at("docker/apps/example-app")] });
  assert.equal(box.write("apps/example-app/new.py", "docker"), false, "절대 경로 예외");
  assert.equal(box.write("apps/example-app2/new.py", "docker"), true);
  // `.` 은 작업 폴더만 뜻한다. 모든 파일의 예외가 되면 안 된다.
  box.configure({ allowPaths: ["."] });
  assert.equal(box.write(box.at("docker/new.py"), "docker/apps"), true);
  assert.equal(box.write("new.py", "docker/apps"), false);
  box.configure({ allowPaths: ["APPS/Example-App"] });
  assert.equal(box.write("apps/example-app/new.py", "docker"), process.platform !== "win32", "대소문자는 Windows 에서만 무시한다");
});

test("mode: off·rust-only·auto·always", (t) => {
  const box = sandbox(t, ["rust/Cargo.toml", "python/pyproject.toml", "plain/a.py"]);
  const expected = { off: [false, false, false], "rust-only": [true, false, false], auto: [true, false, false], always: [true, true, true] };
  for (const [mode, denied] of Object.entries(expected)) {
    for (const key of ["mode", "scope"]) {
      box.configure({ [key]: mode });
      assert.equal(loadPyGuardConfig({ dotHome: box.dotHome }).mode, mode);
      assert.deepEqual(["rust", "python", "plain"].map((dir) => box.write("new.py", dir)), denied, `${key}: ${mode}`);
    }
    assert.equal(shouldEnforcePyGuard(box.at("plain"), { mode }), mode === "always");
  }
});

test("blockPythonExec: 스크립트가 속한 프로젝트와 mode 로 판정하고, 기존 예외를 지킨다", (t) => {
  const box = sandbox(t, [...MONOREPO, "plain/a.py", "docker/tools/a.py"]);
  const run = (mode, config = {}) => {
    box.configure({ mode, blockPythonExec: true, ...config });
    return [["python tools/a.py", "docker"], ["python apps/example-app/src/main.py", "docker"], ["python a.py", "plain"], ["python -m http.server", "docker"]].map(([command, cwd]) => box.shell(command, cwd));
  };
  assert.deepEqual(run("off"), [false, false, false, false]);
  assert.deepEqual(run("rust-only"), [true, false, false, true]);
  assert.deepEqual(run("auto"), [true, false, true, true], "켠 사람의 기존 동작: 성격을 모르는 폴더도 막는다");
  assert.deepEqual(run("always"), [true, true, true, true]);
  assert.deepEqual(run("always", { allowPaths: ["tools", "apps/example-app"], allowModules: ["http.server"] }), [false, false, true, false]);
  assert.deepEqual(run("always", { blockPythonExec: false }), [false, false, false, false]);
  assert.equal(box.shell("python --version", "docker"), false);
});

test("도구가 받은 작업 폴더에서 실행 대상과 쓰기 대상을 푼다", (t) => {
  const box = sandbox(t, MONOREPO, { blockPythonExec: true });
  const app = "apps/example-app";
  const calls = (command, dir) => ({
    exec_command: { tool_name: "exec_command", tool_input: { cmd: command, workdir: dir } },
    shell_command: { tool_name: "shell_command", tool_input: { command, workdir: dir } },
    run_command: { toolCall: { name: "run_command", args: { CommandLine: command, Cwd: dir } } },
    bash: { tool_name: "Bash", tool_input: { command, cwd: dir } },
  });
  for (const [session, python, rust] of [["docker", app, "src"], ["docker", box.at("docker", app), box.at("docker/src")], ["docker/" + app, ".", "../../src"]]) {
    for (const command of ["python src/main.py", "python -c 'print(1)'", "echo ok > new.py", "touch new.py"]) {
      for (const [dir, deny] of [[python, false], [rust, true]]) {
        for (const [tool, payload] of Object.entries(calls(command, dir))) {
          assert.equal(box.check({ cwd: box.at(session), ...payload }).deny, deny, `${tool}: ${session} → ${dir}: ${command}`);
        }
      }
    }
  }
  // 작업 폴더 입력 뒤의 cd 는 그 폴더에서 이어 간다.
  assert.equal(box.check({ cwd: box.at("docker"), ...calls("cd example-app && python src/main.py", "apps").exec_command }).deny, false);
  assert.equal(box.check({ cwd: box.at("docker"), ...calls("cd ../.. && python src/main.py", app).exec_command }).deny, true);
});

test("검색어·출력할 글·커밋 글에 적힌 Python 명령은 실행이 아니다", (t) => {
  const box = sandbox(t, MONOREPO, { blockPythonExec: true });
  const quiet = [
    `printf "%s" "python -c example"`,
    `git grep -n "python -m" README.md`,
    `echo "Use python -m pytest for this project"`,
    `echo Use python -m pytest`,
    `rg 'python -c' docs | head -5`,
    `git log --oneline --grep "python -c"`,
    `git commit -m "docs: explain python - <<EOF"`,
    `git commit -F - <<'EOF'\npython -c 'x'\nEOF`,
    `git status; echo "python tools/old.py"`,
  ];
  const live = [
    `python -c 'print(1)'`,
    `echo "start" && python -c 'print(1)'`,
    `echo "$(python -c 'print(1)')"`,
    `echo "python -c 'print(1)'" | sh`,
    `echo "python -c 1" | xargs -I{} bash -c {}`,
    `echo "python -c 1" > run.sh; sh run.sh`,
    `bash -c "python -c 'print(1)'"`,
    `rg --pre "python -c x" word`,
    `git -c core.pager="python -c x" log`,
    `echo "닫지 않은 따옴표; python -c 'print(1)'`,
    `echo a | python - `,
    `printf x; python - <<'EOF'\nprint(1)\nEOF`,
  ];
  for (const blockPythonExec of [false, true]) {
    box.configure({ blockPythonExec });
    for (const command of quiet) assert.equal(box.shell(command, "docker"), false, command);
    for (const command of live) assert.equal(box.shell(command, "docker"), true, command);
  }
  const ps = (command) => box.check({ tool_name: "PowerShell", cwd: box.at("docker"), tool_input: { command } }).deny;
  for (const command of [`Write-Output "python -c example"`, `Select-String -Pattern "python -m" README.md`]) assert.equal(ps(command), false, command);
  for (const command of [`Write-Output (python -c "print(1)")`, `Write-Output "python -c 1" | iex`]) assert.equal(ps(command), true, command);
});

test("기존 설정 파일: 옛 이름과 모르는 값, 깨진 파일", (t) => {
  const box = sandbox(t, ["rust/Cargo.toml"]);
  const load = (value) => { box.configure(value); const { mode, blockPythonExec, allowPaths, allowModules, corrupt } = loadPyGuardConfig({ dotHome: box.dotHome }); return [mode, blockPythonExec, allowPaths, allowModules, corrupt]; };
  const missing = loadPyGuardConfig({ dotHome: box.at("none") });
  assert.deepEqual([missing.mode, missing.blockPythonExec, missing.allowPaths, missing.corrupt], ["auto", false, [], false]);
  assert.deepEqual(load({ scope: "always", blockPythonExec: true, allowPaths: [" a ", ""], allowModules: ["pip"], approvedBy: "user" }), ["always", true, ["a"], ["pip"], false]);
  assert.equal(load({ mode: "off", scope: "always" })[0], "off", "새 이름이 이긴다");
  assert.equal(load({ mode: "typo", scope: "always" })[0], "always");
  assert.equal(load({ mode: "typo" })[0], "auto");
  assert.deepEqual(load("{broken"), ["always", true, [], [], true], "깨진 파일은 모두 막는다");
});

test("자기 보호: 어떤 mode·예외에서도 py-allow.json 은 도구로 고치지 못한다", (t) => {
  const box = sandbox(t, ["rust/Cargo.toml", "python/pyproject.toml"]);
  const file = path.join(box.dotHome, "py-allow.json");
  for (const config of [{ mode: "off" }, { mode: "always" }, { mode: "auto", allowPaths: [box.at(), box.dotHome, file] }]) {
    box.configure(config);
    for (const cwd of ["rust", "python"]) {
      assert.equal(box.write(file, cwd), true);
      assert.equal(box.write("../home/.dotskills/py-allow.json", cwd), true);
      for (const command of [`echo {} > "${file}"`, `rm "${file}"`, `mv other.json "${file}"`, `cd "${box.dotHome}" && echo {} > py-allow.json`]) assert.equal(box.shell(command, cwd), true, command);
      assert.equal(box.shell(`cat "${file}"`, cwd), false, "읽기는 된다");
    }
  }
  const { deny, reason } = box.check({ tool_name: "Edit", cwd: box.at("rust"), tool_input: { file_path: file } });
  assert.ok(deny);
  assert.match(reason, /py-allow-protected/);
});

test("자기 보호: 허브의 예외 API 를 명령으로 불러 고치지 못한다", (t) => {
  const box = sandbox(t, ["plain/"], { mode: "off" });
  for (const command of ["curl -X PUT http://127.0.0.1:4317/api/guardrails -d '{}'", "Invoke-RestMethod -Method Put http://localhost:4317/api/guardrails", "node -e \"fetch('http://localhost:4317/api/guardrails', { method: 'PUT' })\""]) assert.equal(box.shell(command), true, command);
  for (const command of ["curl http://127.0.0.1:4317/api/guardrails", "git commit -m 'Add PUT /api/guardrails'", "node --test tests/hub-guardrails.test.mjs"]) assert.equal(box.shell(command), false, command);
});

test("자기 보호: 검색·출력·커밋 글에 적힌 허브 API 명령은 막지 않고, 실행하는 명령만 막는다", (t) => {
  const box = sandbox(t, ["plain/"], { mode: "off" });
  const url = "http://127.0.0.1:4317/api/guardrails";
  const call = `curl -X PUT ${url}`;
  const verdict = (tool_name, command) => box.check({ tool_name, cwd: box.at(), tool_input: { command } }).deny;
  const quoted = [
    "git grep -F 'curl -X PUT /api/guardrails'", `git -C repo grep -n "${call}" -- docs`, `rg '${call}' 2>/dev/null`, `LC_ALL=C grep -rn "${call}" . 2>&1 | head -5`,
    `git commit -m 'Block ${call}'`, `git add -A && git commit -m "Block ${call}; keep GET"`, `echo '${call}'`, `echo "${call}" > notes.md`, `gh pr create --body '${call}'`,
    `orca send --body 'Blocks ${call}'`, `node worklog.mjs append --text 'Blocks ${call}'`, "git grep 'PUT /api/guardrails' && curl http://127.0.0.1:4317/api/health", `# don't run ${call}\ngit status`,
  ];
  for (const command of quoted) for (const tool of ["Bash", "PowerShell", "shell"]) assert.equal(verdict(tool, command), false, `${tool}: ${command}`);
  assert.equal(verdict("Bash", `git commit -m "$(cat <<'EOF'\nDon't allow:\n${call}\nEOF\n)"`), false, "여러 줄 커밋 글");
  assert.equal(verdict("Bash", `git commit -m "Block \\\`${call}\\\`"`), false, "이스케이프한 백틱");
  assert.equal(verdict("PowerShell", `Select-String -Pattern '${call}' -Path *.md`), false);

  const executed = [
    call, `curl -XPUT ${url}`, `curl.exe "${url}" --request "PUT"`, `cd repo && /usr/bin/curl -X PUT '${url}'`, `sudo env A=1 curl -X PUT ${url}`, `wget --method=PUT ${url}`, `http PUT ${url}`,
    `iwr -Method Put ${url}`, `irm ${url} -Method Put`, `$r = Invoke-WebRequest -Uri "${url}" -Method PUT`, `git status; ${call}`, `git grep x || ${call}`, `echo '{}' | curl -X PUT -d '@-' ${url}`, `echo ${url} | xargs curl -X PUT`,
    `bash -c "${call}"`, `powershell -Command "irm -Method Put ${url}"`, `cmd /c "${call}"`, `eval '${call}'`, `echo '${call}' | bash`, `echo '${call}' > x.sh && bash x.sh`, `X='${call}'; eval $X`, `U=${url}; curl -X PUT $U`,
    `node --input-type=module -e "await fetch('${url}', { method: 'PUT' })"`, `echo "fetch('${url}', { method: 'PUT' })" | node`, `git -c alias.p='!${call}' p`, `echo 'unclosed ; ${call}`, `echo "$(${call})"`,
  ];
  for (const command of executed) for (const tool of ["Bash", "PowerShell", "shell"]) assert.equal(verdict(tool, command), true, `${tool}: ${command}`);
  for (const command of [`git commit -m "$(${call})"`, `git commit -m "\`${call}\`"`, `curl -X PUT \\\n  ${url}`, `bash <<'EOF'\n${call}\nEOF`, `node - <<'EOF'\nfetch('${url}', { method: 'PUT' })\nEOF`, `git commit -m "$(bash <<'EOF'\n${call}\nEOF\n)"`, `# don't\n${call} # don't`]) assert.equal(verdict("Bash", command), true, command);
  for (const command of [`irm -Method Put \`\n  ${url}`, `cd "C:\\a\\"; irm -Method Put "${url}"; cd "C:\\b\\"`, `& 'C:\\Program Files\\curl\\curl.exe' -X PUT ${url}`]) assert.equal(verdict("PowerShell", command), true, command);
  const started = performance.now();
  for (const part of ["git commit ", "gh <<'E'\n", "\"' ", "$(` "]) verdict("shell", part.repeat(5000) + call);
  assert.ok(performance.now() - started < 5000, "긴 명령에서 정규식이 멈추지 않는다");
  assert.equal(verdict("shell", ["bash", "-lc", call]), true, "배열로 온 명령");
  assert.equal(verdict("shell", ["git", "grep", call]), false);
});

test("Git Bash 의 /c/… 경로도 같은 파일로 본다", { skip: process.platform !== "win32" && "Windows 경로다" }, (t) => {
  const box = sandbox(t, [...MONOREPO, "docker/tools/a.py"], { mode: "rust-only", blockPythonExec: true });
  const bash = (...parts) => box.at(...parts).replaceAll("\\", "/").replace(/^([A-Z]):/i, (_, drive) => `/${drive.toLowerCase()}`);
  for (const [dir, deny] of [["docker/tools", true], ["docker/apps/example-app", false]]) {
    for (const command of [`echo ok > ${bash(dir, "new.py")}`, `cd ${bash(dir)} && echo ok > new.py`, `python ${bash(dir, "a.py")}`]) assert.equal(box.shell(command), deny, command);
  }
  for (const command of [`echo {} > ${bash("home/.dotskills/py-allow.json")}`, `cd ${bash("home/.dotskills")} && echo {} > py-allow.json`]) assert.equal(box.shell(command), true, command);
  box.configure({ allowPaths: [bash("docker/tools")] });
  assert.equal(box.shell(`echo ok > ${bash("docker/tools/new.py")}`), false);
  assert.equal(box.write(box.at("docker/src/new.py"), ""), true);
});

test("설치된 훅도 DOTSKILLS_HOME 의 설정으로 같은 판정을 낸다", (t) => {
  const box = sandbox(t, MONOREPO);
  const hook = (file_path) => {
    const run = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name: "Write", cwd: box.at("docker"), tool_input: { file_path, content: "x = 1" } }), env: { ...process.env, DOTSKILLS_HOME: box.dotHome, DOTSKILLS_SKIP_HOOKS: "" }, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout ? JSON.parse(run.stdout).hookSpecificOutput.permissionDecision : "";
  };
  assert.deepEqual([hook("apps/example-app/new.py"), hook("tools/new.py")], ["", "deny"]);
  box.configure({ allowPaths: ["tools"] });
  assert.equal(hook("tools/new.py"), "");
});

function policy(t) {
  const { at, dotHome, shell } = sandbox(t, ["Cargo.toml"]);
  const put = (file_path, locale) => checkPythonPolicy({ cwd: at(), tool_name: "Write", tool_input: { file_path } }, { dotHome, locale });
  const seed = (name, text) => {
    const file = at(name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  return { put, shell, seed };
}
test("V2-06 hybrid package roots only", t => {
  const { put, seed } = policy(t);
  seed("pyproject.toml", '[tool.maturin]\npython-source = "bindings/py"\n');
  for (const dir of ["python", "tests", "bindings/py"]) assert.equal(put(dir + "/pkg/mod.py").deny, false);
  for (const dir of ["src", "pythonish", "bindings", "."]) assert.ok(put(dir + "/mod.py").deny);
});
test("V2-06 relative allowPaths are anchored", t => {
  const { put, seed } = policy(t);
  seed("home/.dotskills/py-allow.json", '{"allowPaths":["tools"]}');
  assert.equal(put("tools/a.py").deny, false);
  assert.ok(put("src/tools/a.py").deny);
});
test("V2-06 scoped inspection and tests allow no policy mutation", t => {
  const { shell } = policy(t);
  for (const cmd of ["dotskills doctor --json", "node scripts/cli.mjs --help", "node --test"]) {
    assert.equal(shell("DOTSKILLS_HOME=tmp " + cmd), false);
  }
  for (const cmd of ["rm home/.dotskills/config.json", "echo x > home/.dotskills/py-allow.json", "node --test ; rm home/.dotskills/config.json"]) {
    assert.ok(shell("DOTSKILLS_HOME=tmp " + cmd));
  }
});
test("V2-06 Rust default explains exceptions in English and Korean", t => {
  const { put } = policy(t);
  assert.match(put("src/a.py", "en").reason, /Rust.*Python.*Guardrails.*allowPaths/);
  assert.match(put("src/a.py", "ko").reason, /[가-힣].*Guardrails.*allowPaths/);
});

test("relative exceptions follow the repository across nested workspaces and outside cwd", t => {
  for (const cargo of [true, false]) {
    const box = sandbox(t, ["repo/.git/", "repo/apps/app/", ...cargo ? ["repo/Cargo.toml", "repo/apps/app/Cargo.toml"] : []],
      { mode: cargo ? "auto" : "always", allowPaths: ["apps/app"] });
    assert.equal(box.write("a.py", "repo/apps/app"), false);
    assert.equal(box.write(box.at("repo/apps/app/a.py")), false);
  }
});

test("nested cwd cannot rebase an exception", t => {
  const box = sandbox(t, ["Cargo.toml", "src/"], { allowPaths: ["tools"] });
  assert.ok(box.shell("touch tools/a.py", "src"));
});

test("hybrid Rust package declarations cannot be widened by edits", t => {
  const box = sandbox(t, ["Cargo.toml", "pyproject.toml"]);
  const content = '[tool.maturin]\npython-source = "src"';
  assert.ok(box.check({ cwd: box.at(), tool_name: "Write", tool_input: { file_path: "pyproject.toml", content } }).deny);
  assert.ok(box.shell("echo 'python-source = src' >> pyproject.toml"));
  fs.writeFileSync(box.at("pyproject.toml"), content);
  assert.ok(box.shell("cp replacement pyproject.toml"));
});

test("in-place sed and perl edits cannot change hybrid package roots", t => {
  const { shell, seed, put } = policy(t);
  seed("pyproject.toml", '[tool.maturin]\npython-source = "py"\n');
  assert.ok(put("src/a.py").deny);
  for (const cmd of ["sed -i", "sed -i.bak -e", "sed --in-place", "perl -pi -e", "perl -i.bak -pe"]) {
    const edit = cmd + " 's/py/src/' other.txt 'pyproject.toml'";
    assert.deepEqual([...shellTargets(edit)], [{ file: "other.txt" }, { file: "pyproject.toml" }]);
    assert.ok(shell(edit), cmd);
  }
  for (const cmd of ["sed 's/py/src/' pyproject.toml", "perl -pe 's/py/src/' pyproject.toml",
    "sed -i -e 's/py/src/' other.txt", "perl -pi -e 's/py/src/' other.txt"]) assert.equal(shell(cmd), false, cmd);
});

test("policy checks normalize quoted options, prefixes and wrappers", t => {
  const { shell } = policy(t);
  const file = "home/.dotskills/config.json";
  for (const cmd of ['DOTSKILLS_HOME=x node --test "--test-reporter-destination=' + file + '" --test-reporter=tap',
    'DOTSKILLS_HOME="a cat "q rm ' + file, "FOO=1 rm " + file, "sudo rm " + file,
    "DOTSKILLS_HOME=x NODE_OPTIONS=--import=./e.mjs node --test", "DOTSKILLS_HOME=x node --test -r ./e.cjs"]) assert.ok(shell(cmd), cmd);
});

test("scoped read-only inspection accepts safe shell forms", t => {
  const { shell } = policy(t);
  for (const cmd of ["git status", "rg foo", "node --test 2>&1", "dotskills install --dry-run", "node scripts/cli.mjs install --dry-run"])
    assert.equal(shell("DOTSKILLS_HOME=/tmp/x " + cmd), false, cmd);
  assert.equal(shell("DOTSKILLS_HOME=$PWD/t node --test"), false);
});
