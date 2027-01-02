import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isProjectDir, scanProject, writeState, readState, docRefMissing, existsUnder } from "../scripts/compat-scan.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");
const HOOK = path.join(PLUGIN_ROOT, "hooks-handlers", "on-session-start.mjs");

test("비프로젝트 폴더는 조용히 통과한다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vh-empty-"));
  try {
    assert.equal(isProjectDir(tmp), false);
    const res = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: "SessionStart", cwd: tmp }),
      env: { ...process.env, DOTSKILLS_STATE_DIR: tmp },
      encoding: "utf8",
    });
    assert.equal(res.status, 0);
    const out = JSON.parse(res.stdout);
    assert.equal(out.suppressOutput, true);
    assert.equal(out.hookSpecificOutput, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("docRefMissing: 런타임/하위 경로는 오탐하지 않고, 진짜 미존재만 불일치로 본다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vh-ref-"));
  try {
    // 플러그인 하위에만 있는 상대경로(hooks/hooks.json): 루트엔 없지만 하위엔 있다.
    fs.mkdirSync(path.join(tmp, "plugins", "demo", "hooks"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "plugins", "demo", "hooks", "hooks.json"), "{}");
    assert.equal(docRefMissing(tmp, "hooks/hooks.json"), false, "하위 상대경로를 미존재로 오탐");
    assert.equal(existsUnder(tmp, "hooks/hooks.json"), true);
    // 상태/런타임 디렉토리(.journal/*): 저장소에 없는 게 정상 — 불일치 아님.
    assert.equal(docRefMissing(tmp, ".journal/pending.md"), false);
    assert.equal(docRefMissing(tmp, ".journal/config.json"), false);
    // 진짜 미존재는 여전히 불일치.
    assert.equal(docRefMissing(tmp, "scripts/missing.mjs"), true);
    // 와일드카드·URL 은 대상 아님.
    assert.equal(docRefMissing(tmp, "plugins/*/x.mjs"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scanProject: README 의 런타임·하위 경로를 미존재로 오탐하지 않는다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vh-scan-"));
  try {
    fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "demo" }));
    fs.mkdirSync(path.join(tmp, "plugins", "demo", "hooks"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "plugins", "demo", "hooks", "hooks.json"), "{}");
    fs.writeFileSync(path.join(tmp, "README.md"),
      "흔적은 `.journal/pending.md` 에, 설정은 `.journal/config.json` 에 둔다. 훅은 `hooks/hooks.json` 에서 온다. 그러나 `scripts/missing.mjs` 는 없다.\n");
    const scan = scanProject(tmp);
    assert.ok(!scan.missingRefs.some(r => r.includes(".journal")), "런타임 경로 오탐");
    assert.ok(!scan.missingRefs.some(r => r.includes("hooks/hooks.json")), "하위 상대경로 오탐");
    assert.ok(scan.missingRefs.some(r => r.includes("scripts/missing.mjs")), "진짜 미존재를 놓침");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("프로젝트 첫 세션은 1회 점검 안내를 내고, --mark-done 이후에는 조용하다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vh-proj-"));
  const stateBase = fs.mkdtempSync(path.join(os.tmpdir(), "vh-state-"));
  try {
    fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "demo", scripts: { test: "node --test" } }));
    fs.writeFileSync(path.join(tmp, "README.md"), "Run `scripts/missing.mjs`.\n");
    assert.equal(isProjectDir(tmp), true);

    const scan = scanProject(tmp);
    assert.ok(scan.commands.some(c => c.includes("npm run test")));
    assert.ok(scan.missingRefs.some(r => r.includes("scripts/missing.mjs")));

    const env = { ...process.env, DOTSKILLS_STATE_DIR: stateBase };
    const first = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: "SessionStart", cwd: tmp }),
      env,
      encoding: "utf8",
    });
    assert.equal(first.status, 0);
    const firstOut = JSON.parse(first.stdout);
    assert.ok(firstOut.hookSpecificOutput?.additionalContext?.includes("1회 호환성 점검"));

    const oldEnv = process.env.DOTSKILLS_STATE_DIR;
    process.env.DOTSKILLS_STATE_DIR = stateBase;
    try {
      writeState(tmp, { cwd: tmp, checkedVersion: scan.version, checkedAt: new Date().toISOString() });
      assert.equal(readState(tmp)?.checkedVersion, scan.version);
    } finally {
      if (oldEnv === undefined) delete process.env.DOTSKILLS_STATE_DIR;
      else process.env.DOTSKILLS_STATE_DIR = oldEnv;
    }

    const second = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: "SessionStart", cwd: tmp }),
      env,
      encoding: "utf8",
    });
    assert.equal(second.status, 0);
    const secondOut = JSON.parse(second.stdout);
    assert.equal(secondOut.hookSpecificOutput, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(stateBase, { recursive: true, force: true });
  }
});

test("on-pre-write 훅은 하드코딩 비밀키·개인 홈 경로를 차단하고 정상 코드는 통과시킨다", async () => {
  const pre = path.join(PLUGIN_ROOT, "hooks-handlers", "on-pre-write.mjs");
  const blocked = spawnSync(process.execPath, [pre], {
    input: JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: {
        file_path: "src/config.js",
        content: 'const KEY = "sk-1234567890abcdef1234567890abcdef";\n',
      },
    }),
    encoding: "utf8",
  });
  assert.equal(blocked.status, 0);
  const out = JSON.parse(blocked.stdout);
  assert.equal(out.hookSpecificOutput?.permissionDecision, "deny");

  const homeHit = spawnSync(process.execPath, [pre], {
    input: JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Edit",
      tool_input: {
        file_path: "src/paths.ts",
        new_string: 'const dir = "C:/Users/alice/work";\n',
      },
    }),
    encoding: "utf8",
  });
  assert.equal(homeHit.status, 0);
  assert.equal(JSON.parse(homeHit.stdout).hookSpecificOutput?.permissionDecision, "deny");

  const ok = spawnSync(process.execPath, [pre], {
    input: JSON.stringify({
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: {
        file_path: "src/config.js",
        content: "const KEY = process.env.API_KEY;\n",
      },
    }),
    encoding: "utf8",
  });
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout.trim(), "");
});

test("py-guard: Claude·Codex·Antigravity에서 .py 생성/편집, 셸 .py 쓰기, 인라인 Python, py-allow.json 수정을 차단하고 Rust 및 .py 삭제는 허용한다", async (ctx) => {
  const rust = fs.mkdtempSync(path.join(os.tmpdir(), "py-rust-"));
  ctx.after(() => fs.rmSync(rust, { recursive: true, force: true }));
  fs.writeFileSync(path.join(rust, "Cargo.toml"), "[package]\n");
  const preWrite = path.join(PLUGIN_ROOT, "hooks-handlers", "on-pre-write.mjs");
  const preShell = path.join(PLUGIN_ROOT, "hooks-handlers", "on-pre-shell-py.mjs");
  const { checkPythonPolicy } = await import(new URL("../scripts/py-guard.mjs", import.meta.url).href);

  // 1) Claude/Codex Write(.py) 차단 + 사용자 요청 안내
  const pyWrite = spawnSync(process.execPath, [preWrite], {
    env: { ...process.env, DOTSKILLS_LOCALE: "ko" },
    input: JSON.stringify({
      cwd: rust,
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: { file_path: "tools/new_tool.py", content: "print(1)\n" },
    }),
    encoding: "utf8",
  });
  const pyWriteOut = JSON.parse(pyWrite.stdout);
  assert.equal(pyWriteOut.hookSpecificOutput?.permissionDecision, "deny");
  assert.match(pyWriteOut.hookSpecificOutput.permissionDecisionReason, /Rust/);
  assert.match(pyWriteOut.hookSpecificOutput.permissionDecisionReason, /사용자에게/);

  // 2) Antigravity write_to_file(.py) 차단 ({"decision":"deny"})
  const agyWrite = spawnSync(process.execPath, [preWrite], {
    input: JSON.stringify({
      cwd: rust,
      hookEventName: "PreToolUse",
      toolCall: { id: "a1", name: "write_to_file", args: { TargetFile: "src/helper.py", CodeContent: "x = 1" } },
    }),
    encoding: "utf8",
  });
  const agyWriteOut = JSON.parse(agyWrite.stdout);
  assert.equal(agyWriteOut.decision, "deny");
  assert.match(agyWriteOut.reason, /py-ban/);

  // 3) 셸(.py 리다이렉션 및 python -c) 차단
  const shRedir = spawnSync(process.execPath, [preShell], {
    input: JSON.stringify({
      cwd: rust,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: 'echo "print(1)" > tools/x.py' },
    }),
    encoding: "utf8",
  });
  assert.equal(JSON.parse(shRedir.stdout).hookSpecificOutput?.permissionDecision, "deny");

  const agyInline = spawnSync(process.execPath, [preShell], {
    input: JSON.stringify({
      cwd: rust,
      hookEventName: "PreToolUse",
      toolCall: { id: "a2", name: "run_command", args: { CommandLine: 'python -c "print(1)"' } },
    }),
    encoding: "utf8",
  });
  assert.equal(JSON.parse(agyInline.stdout).decision, "deny");

  // 4) Rust(.rs) 생성 및 apply_patch Delete File(.py) 는 허용
  assert.equal(checkPythonPolicy({ tool_name: "Write", tool_input: { file_path: "src/main.rs", content: "fn main() {}" } }).deny, false);
  assert.equal(checkPythonPolicy({ tool_name: "apply_patch", tool_input: { command: "*** Delete File: old/legacy.py\n" } }).deny, false);

  // 5) py-allow.json 직접 편집 차단 + 사용자 승인 파일 있을 때만 해당 경로 허용
  const tmpDot = fs.mkdtempSync(path.join(os.tmpdir(), "py-allow-"));
  fs.writeFileSync(path.join(tmpDot, "Cargo.toml"), "[package]\n");
  try {
    const allowFile = path.join(tmpDot, "py-allow.json");
    assert.equal(checkPythonPolicy({ tool_name: "Write", cwd: tmpDot, tool_input: { file_path: allowFile, content: "{}" } }, { dotHome: tmpDot }).deny, true);
    fs.writeFileSync(allowFile, JSON.stringify({ allowPaths: ["approved/script.py"], approvedBy: "user" }));
    assert.equal(checkPythonPolicy({ tool_name: "Write", cwd: tmpDot, tool_input: { file_path: "approved/script.py", content: "x=1" } }, { dotHome: tmpDot }).deny, false);
    assert.equal(checkPythonPolicy({ tool_name: "Write", cwd: tmpDot, tool_input: { file_path: "other/script.py", content: "x=1" } }, { dotHome: tmpDot }).deny, true);
  } finally {
    fs.rmSync(tmpDot, { recursive: true, force: true });
  }
});

test("py-guard blockPythonExec: 기본 false 는 기존 스크립트 실행을 허용하고, true 일 때는 확장자 무관·-m·cmd/powershell·배치 호출을 막되 allowPaths 만 허용한다", async () => {
  const preShell = path.join(PLUGIN_ROOT, "hooks-handlers", "on-pre-shell-py.mjs");
  const { checkPythonPolicy } = await import(new URL("../scripts/py-guard.mjs", import.meta.url).href);
  const tmpDot = fs.mkdtempSync(path.join(os.tmpdir(), "py-exec-"));
  const tmpWork = fs.mkdtempSync(path.join(os.tmpdir(), "py-work-"));
  try {
    // 1) 기본값(blockPythonExec: false): .txt/.py 실행은 아직 허용
    assert.equal(checkPythonPolicy({
      tool_name: "Bash",
      cwd: tmpWork,
      tool_input: { command: "python b19_alpha.txt" },
    }, { dotHome: tmpDot }).deny, false);

    // 2) blockPythonExec: true 활성화 + 구체적 하위 allowPaths / allowModules 설정
    const comfyRoot = path.join(tmpWork, "ComfyUI_windows_portable");
    const comfyServerDir = path.join(comfyRoot, "ComfyUI");
    const pyEmbedDir = path.join(comfyRoot, "python_embeded");
    const pyEmbedExe = path.join(pyEmbedDir, "python.exe");
    const studioDir = path.join(tmpWork, "sample-studio");
    fs.mkdirSync(comfyServerDir, { recursive: true });
    fs.mkdirSync(pyEmbedDir, { recursive: true });
    fs.mkdirSync(studioDir, { recursive: true });
    fs.writeFileSync(path.join(comfyServerDir, "main.py"), "print('ok')\n");
    fs.writeFileSync(path.join(comfyServerDir, "localmod.py"), "x=1\n");

    fs.writeFileSync(path.join(tmpDot, "py-allow.json"), JSON.stringify({
      blockPythonExec: true,
      allowPaths: [comfyServerDir, pyEmbedDir],
      allowModules: ["pip"],
    }));

    const envOn = { ...process.env, DOTSKILLS_HOME: tmpDot };
    const runShellHook = (payload) => spawnSync(process.execPath, [preShell], {
      input: JSON.stringify(payload),
      env: envOn,
      encoding: "utf8",
    });

    // 차단: 확장자 .txt 우회, python_embeded 로 비허용 스크립트/모듈/인라인 실행, -m, cmd /c, powershell -c, .ps1 배치
    for (const cmd of [
      "python b19_alpha.txt",
      `"${pyEmbedExe}" 08_recipes/b19_alpha.txt`,
      `"${pyEmbedExe}" "${path.join(studioDir, "b19_alpha.py")}"`,
      `"${pyEmbedExe}" -m http.server 8000`,
      `"${pyEmbedExe}" -c "print(1)"`,
      "python3 -m http.server 8000",
      'cmd /c "python b19_alpha.txt"',
      'powershell -Command "py -3 b19_alpha.txt"',
    ]) {
      const r = runShellHook({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: tmpWork, tool_input: { command: cmd } });
      assert.equal(JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision, "deny", `차단해야 함: ${cmd}`);
    }

    const ps1 = path.join(tmpWork, "run_helper.ps1");
    fs.writeFileSync(ps1, `"${pyEmbedExe}" 08_recipes/b19_alpha.txt\n`, "utf8");
    const agyBatch = runShellHook({
      hookEventName: "PreToolUse",
      toolCall: { id: "b1", name: "run_command", args: { CommandLine: `powershell -File "${ps1}"` } },
      cwd: tmpWork,
    });
    assert.equal(JSON.parse(agyBatch.stdout).decision, "deny", ".ps1 내부 python_embeded 우회 호출도 차단해야 함");

    // 허용: ComfyUI/main.py (대상이 allowPaths 아래), 대상 없는 python_embeded, allowModules, --version
    const allowedCmd = `"${pyEmbedExe}" "${path.join(comfyServerDir, "main.py")}"`;
    const okAllowed = runShellHook({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: tmpWork, tool_input: { command: allowedCmd } });
    assert.equal(okAllowed.stdout.trim(), "", "ComfyUI/main.py 는 allowPaths 아래라 허용해야 함");

    const okInterpOnly = runShellHook({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: tmpWork, tool_input: { command: `"${pyEmbedExe}"` } });
    assert.equal(okInterpOnly.stdout.trim(), "", "대상 없는 허용 인터프리터는 허용해야 함");

    const okModAllow = runShellHook({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: tmpWork, tool_input: { command: `"${pyEmbedExe}" -m pip --version` } });
    assert.equal(okModAllow.stdout.trim(), "", "allowModules 에 있는 모듈은 허용해야 함");

    const okModFile = runShellHook({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: comfyServerDir, tool_input: { command: `"${pyEmbedExe}" -m localmod` } });
    assert.equal(okModFile.stdout.trim(), "", "모듈 파일 위치가 allowPaths 아래면 허용해야 함");

    const okVer = runShellHook({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd: tmpWork, tool_input: { command: "python --version" } });
    assert.equal(okVer.stdout.trim(), "");
  } finally {
    fs.rmSync(tmpDot, { recursive: true, force: true });
    fs.rmSync(tmpWork, { recursive: true, force: true });
  }
});

// ---- 슬라이스 3: py-guard 스코프 한정(거짓말 탐지기) --------------------------
test("py-guard 스코프: 일반 Python 프로젝트와 미상 폴더는 .py 작성 허용, Rust 는 차단, scope 오버라이드", async () => {
  const { checkPythonPolicy, detectProjectKind, shouldEnforcePyGuard } = await import(new URL("../scripts/py-guard.mjs", import.meta.url).href);
  const pySrc = "a" + ".py";
  const mk = (marker) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg-"));
    if (marker) fs.writeFileSync(path.join(dir, marker), marker === "Cargo.toml" ? "[package]\n" : "x\n");
    return dir;
  };
  const py = mk("pyproject.toml"), pyReq = mk("requirements.txt"), rust = mk("Cargo.toml"), bare = mk(null);
  const dotAlways = fs.mkdtempSync(path.join(os.tmpdir(), "pg-always-"));
  fs.writeFileSync(path.join(dotAlways, "py-allow.json"), JSON.stringify({ scope: "always" }));
  const dotOff = fs.mkdtempSync(path.join(os.tmpdir(), "pg-off-"));
  fs.writeFileSync(path.join(dotOff, "py-allow.json"), JSON.stringify({ scope: "off" }));
  try {
    assert.equal(detectProjectKind(py), "python");
    assert.equal(detectProjectKind(rust), "rust");
    assert.equal(detectProjectKind(bare), "unknown");

    const writePy = (cwd, opts) => checkPythonPolicy({ tool_name: "Write", cwd, tool_input: { file_path: pySrc, content: "x=1" } }, opts);

    // 0% 오탐: 일반 Python 프로젝트에서 정상 .py 작성 통과
    assert.equal(writePy(py).deny, false, "Python 프로젝트 .py 작성이 오탐 차단됨(pyproject)");
    assert.equal(writePy(pyReq).deny, false, "Python 프로젝트 .py 작성이 오탐 차단됨(requirements)");
    // 0% 오탐: Python 프로젝트에서 셸 .py 쓰기도 통과
    assert.equal(checkPythonPolicy({ tool_name: "bash", cwd: py, tool_input: { command: "echo x > " + pySrc } }).deny, false, "Python 프로젝트 셸 .py 쓰기 오탐");

    // 100% 차단: Rust 프로젝트에서 .py 작성 차단(rust-anything 맥락)
    assert.equal(writePy(rust).deny, true, "Rust 프로젝트에서 .py 작성이 통과됨");
    // 0% 오탐: 마커 없는 작은 Python 폴더에서도 통과
    assert.equal(writePy(bare).deny, false, "미상 디렉토리 .py 작성이 오탐 차단됨");

    // scope=always: Python 프로젝트여도 차단
    assert.equal(writePy(py, { dotHome: dotAlways }).deny, true, "scope always 인데 허용됨");
    assert.equal(shouldEnforcePyGuard(py, { scope: "always" }), true);
    // scope=off: Rust 프로젝트여도 허용
    assert.equal(writePy(rust, { dotHome: dotOff }).deny, false, "scope off 인데 차단됨");
    assert.equal(shouldEnforcePyGuard(rust, { scope: "off" }), false);
  } finally {
    for (const d of [py, pyReq, rust, bare, dotAlways, dotOff]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("다섯 호스트에 Python 마커와 설치 설정 보호를 일관되게 적용한다", async t => {
  const { checkPythonPolicy } = await import("../scripts/py-guard.mjs");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vh-policy-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const dotHome = path.join(cwd, "dot");
  fs.writeFileSync(path.join(cwd, "Cargo.toml"), "");
  const markers = ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile", "poetry.lock"];
  const tools = {
    Claude: file_path => ({ tool_name: "Edit", tool_input: { file_path } }),
    Codex: file => ({ tool_name: "apply_patch", tool_input: { patch: "*** Add File: " + file } }),
    Antigravity: Path => ({ toolCall: { name: "write_file", args: { Path } } }),
    OpenCode: filePath => ({ tool: "write", input: { filePath } }),
    Grok: path => ({ tool_name: "write", tool_input: { path } }),
    Shell: file => ({ tool_name: "exec_command", tool_input: { cmd: "echo ok > " + file } }),
  };
  function expect(files, deny) {
    for (const file of files) for (const [host, payload] of Object.entries(tools)) {
      assert.equal(checkPythonPolicy({ cwd, ...payload(file) }, { dotHome }).deny, deny, host + " " + file);
    }
  }
  expect(markers, true);
  for (const file of markers) fs.writeFileSync(path.join(cwd, file), "");
  expect(markers, false);
  expect(["~/.claude/settings.json", "~/.codex/hooks.json", "~/.gemini/config/hooks.json",
    "~/.config/opencode/opencode.json", "~/.grok/hooks/dotskills.json", "dot/hooks/hook-bridge.mjs", "dot/py-guard.json"], true);
});

test("호스트별 쓰기와 셸 입력에 같은 정책을 적용한다", t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vh-write-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  // .py도 하드코딩 검사까지 도달하도록 Python 구현 금지만 해제한다.
  const dot = path.join(home, "dot");
  fs.mkdirSync(dot);
  fs.writeFileSync(path.join(dot, "py-allow.json"), JSON.stringify({ scope: "off" }));
  function run(payload, handler = "on-pre-write.mjs") {
    const result = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, "hooks-handlers", handler)], {
      input: JSON.stringify({ cwd: home, ...payload }),
      env: { ...process.env, DOTSKILLS_HOME: dot, DOTSKILLS_LOCALE: "ko", CODEX_HOME: path.join(home, "host") }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout ? JSON.parse(result.stdout) : null;
  }
  const token = 'key = "sk-' + "fake".repeat(7) + '"';
  const patch = body => "*** Begin Patch\n" + body + "\n*** End Patch";
  const check = tool_input => run({ tool_name: "apply_patch", tool_input })?.hookSpecificOutput;
  const js = patch("*** Add File: src/key.js\n+" + token);
  for (const input of [{ command: js }, { patch: js }, { input: js }, js]) {
    assert.equal(check(input)?.permissionDecision, "deny");
  }
  assert.equal(check({ command: patch("*** Update File: src/key.js\n@@\n+++ " + token) }).permissionDecision, "deny");
  const moved = patch("*** Add File: note.md\n+ok\n*** Update File: old.txt\n*** Move to: src/key.py\n@@\n+" + token);
  assert.match(check({ command: moved.replaceAll("\n", "\r\n") }).permissionDecisionReason, /key\.py.*하드코딩/);
  assert.equal(check({ patch: patch('*** Update File: settings.json\n@@\n+{"dir":"/Users/someone/work"}') }).permissionDecision, "deny");
  const policy = patch("*** Update File: dot/py-allow.json\n@@\n+{}");
  for (const input of [{ command: policy }, policy]) {
    assert.match(check(input).permissionDecisionReason, /py-allow-protected/);
  }
  assert.equal(check({ command: patch("*** Update File: src/key.js\n+++ " + token + "\n@@\n-" + token +
    "\n " + token + "\n+const key = process.env.KEY\n*** Add File: note.md\n+" + token + "\n*** Delete File: old.py") }), undefined);

  for (const [name, fields] of [
    ["write_file", { Content: token }], ["edit_file", { Replacement: token }],
    ["edit_file", { Edits: [{ Replacement: "ok" }, { Replacement: token }] }],
  ]) {
    assert.equal(run({ toolCall: { name, args: { Path: "src/key.js", ...fields } } })?.decision, "deny");
  }
  assert.equal(run({ toolCall: { name: "write_file", args: { Path: "src/key.js", Content: "const x = 1" } } }), null);

  const tool = (tool_name, tool_input) => ({ tool_name, tool_input });
  for (const [host, payload] of [
    ["Claude", (file_path, content) => tool("Write", { file_path, content })],
    ["Codex", (file, text) => tool("apply_patch", { command: patch("*** Add File: " + file + "\n+" + text) })],
    ["Antigravity", (Path, Replacement) => ({ toolCall: { name: "edit_file", args: { Path, Edits: [{ Replacement }] } } })],
    ["OpenCode", (filePath, newString) => tool("multiedit", { filePath, edits: [{ newString }] })],
    ["OpenCode patch", (file, text) => tool("apply_patch", { patchText: patch("*** Add File: " + file + "\n+" + text) })],
    ["Grok", (path, contents) => tool("write", { path, contents })],
  ]) {
    for (const [file, content, expected] of [
      ["sample.js", token, true], ["sample.py", token, true],
      ["settings.json", '{"dir":"/Users/someone/work"}', true],
      ["dot/py-allow.json", "{}", true], ["sample.js", "const key = process.env.KEY", false],
    ]) {
      const out = run(payload(file, content));
      assert.equal((out?.decision ?? out?.hookSpecificOutput?.permissionDecision) === "deny", expected, host + " " + file);
    }
  }
  for (const [name, args, expected] of [
    ["Bash", { command: "echo '" + token + "' > sample.js" }, true],
    ["shell_command", { command: "cat > sample.js <<'EOF'\n" + token + "\nEOF" }, true],
    ["exec_command", { cmd: "printf '%s' '" + token + "' | tee sample.js" }, true],
    ["PowerShell", { command: "Set-Content -Path settings.json -Value '{\"dir\":\"/Users/someone/work\"}'" }, true],
    ["PowerShell", { command: "'" + token + "' | Out-File -FilePath sample.js" }, true],
    ["Bash", { command: "echo '{}' > dot/py-allow.json" }, true],
    ["Bash", { command: "echo 'const key = process.env.KEY' > sample.js" }, false],
    ["Bash", { command: "echo '" + token + "'" }, false],
    ["PowerShell", { command: "Get-Content settings.json" }, false],
  ]) {
    const out = run(tool(name, args), "on-pre-shell-py.mjs");
    assert.equal(out?.hookSpecificOutput?.permissionDecision === "deny", expected, name);
  }

  fs.unlinkSync(path.join(dot, "py-allow.json"));
  fs.writeFileSync(path.join(home, "Cargo.toml"), "");
  const cases = [
    tool("Write", { file_path: "pyproject.toml" }),
    tool("Edit", { file_path: "requirements.txt" }),
    tool("apply_patch", patch("*** Add File: setup.py\n+x")),
    { toolCall: { name: "write_file", args: { Path: "setup.cfg" } } },
    { toolCall: { name: "edit_file", args: { Path: "Pipfile" } } },
    tool("exec_command", { cmd: "echo ok > poetry.lock" }),
  ];
  function reason(payload) {
    const out = run(payload, payload.tool_name === "exec_command" ? "on-pre-shell-py.mjs" : "on-pre-write.mjs");
    if (!out) return "";
    assert.equal(out.decision ?? out.hookSpecificOutput.permissionDecision, "deny");
    return out.reason ?? out.hookSpecificOutput.permissionDecisionReason;
  }
  const shell = cmd => reason(tool("exec_command", { cmd }));
  for (const payload of cases) assert.match(reason(payload), /마커.*사용자.*py-allow\.json/);
  for (const cmd of ["touch sub/requirements.txt", "cp temp setup.cfg", "mv temp 'dir with spaces/Pipfile'",
    "Rename-Item -Path temp -NewName setup.py", "New-Item -ItemType File -Path poetry.lock",
    "mv temp result.py", "Copy-Item temp result.pyw", "echo ok | tee pyproject.toml",
    "DOTSKILLS_HOME=other node app", "$env:DOTSKILLS_HOME = 'other'"]) assert.match(shell(cmd), /사용자/, cmd);
  for (const cmd of ["cat requirements.txt", "echo DOTSKILLS_HOME", "cp setup.cfg sample.cfg", "touch setup.py.txt"]) {
    assert.equal(shell(cmd), "", cmd);
  }
  fs.writeFileSync(path.join(home, "Cargo.toml"), "");
  assert.match(reason(tool("apply_patch", { patch: "*** Delete File: Cargo.toml" })), /Cargo/);
  assert.match(shell("mv Cargo.toml old"), /Cargo/);
  fs.writeFileSync(path.join(home, "setup.py"), "");
  assert.equal(reason(tool("Edit", { file_path: "setup.py" })), "");
  assert.equal(shell("echo ok >> setup.py"), "");
  fs.unlinkSync(path.join(home, "Cargo.toml"));
  for (const file of ["pyproject.toml", "requirements.txt", "setup.cfg", "Pipfile", "poetry.lock"]) {
    fs.writeFileSync(path.join(home, file), "");
  }
  for (const payload of cases) assert.equal(reason(payload), "");
  for (const file of ["dot/py-allow.json", "dot/config.json", "host/hooks.json", "host/config.toml",
    "dot/plugins/verify-harness/py-guard.json", "dot/plugins/jev/hooks-handlers/on-pre-dispatch.mjs",
    "host/skills/verify-harness/py-guard.json", "host/skills/jev/hooks-handlers/on-pre-dispatch.mjs"]) {
    assert.match(reason(tool("Write", { file_path: file })), /사용자/, file);
    assert.match(reason(tool("apply_patch", { patch: "*** Delete File: " + file })), /사용자/, file);
    assert.match(shell("rm " + file), /사용자/, file);
  }
  assert.equal(reason(tool("Write", { file_path: "plugins/verify-harness/py-guard.json" })), "");
  assert.equal(reason(tool("Edit", { file_path: "plugins/jev/hooks-handlers/on-pre-dispatch.mjs" })), "");
});

test("hub-workflow-guard: 허브가 있으면 엔진이 없을 때 편집과 완료를 막고, 허브가 없으면 조용하다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vh-hub-"));
  try {
    fs.mkdirSync(path.join(tmp, ".git"));
    const env = { ...process.env, DOTSKILLS_HOME: path.join(tmp, "home"), DOTSKILLS_BIN: path.join(tmp, "none") };
    for (const name of ["GUARD_OFF", "CLAUDE_PROJECT_DIR", "DOTSKILLS_SKIP_HOOKS"]) delete env[name];
    const run = (name, input) => {
      const res = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, "hooks-handlers", `${name}.mjs`)], { input: JSON.stringify({ cwd: tmp, ...input }), env, encoding: "utf8" });
      assert.equal(res.status, 0, res.stderr);
      return res.stdout;
    };
    const edit = { tool_name: "Edit", tool_input: { file_path: "a.js" } }, done = { stop_hook_active: false, dotskills_turn_work: [{ name: "Edit", input: {} }] };
    assert.deepEqual([run("on-hub-pretool", edit), run("on-hub-stop", done)], ["", ""]);
    fs.mkdirSync(path.join(tmp, ".dotskills"));
    fs.writeFileSync(path.join(tmp, ".dotskills", "hub.sqlite"), "");
    assert.equal(JSON.parse(run("on-hub-pretool", edit)).hookSpecificOutput.permissionDecision, "deny");
    assert.equal(JSON.parse(run("on-hub-stop", done)).decision, "block");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
