// Codex 쪽 dotskills 갱신 (2026-11-07): install 이 Codex 마켓플레이스 사본을 최신으로 올리고 설치된 dotskills 플러그인을
// 다시 깐다. 이전에는 "codex plugin add …" 를 출력만 해서 Codex 가 korean-reply 1.0.0 등 옛 버전에 멈춰 있었다.
// 마켓플레이스 갱신은 ~\.codex\.tmp\marketplaces\ 아래에서 checkout 하므로 Windows 경로 한도를 넘을 수 있다 → 이 실행에만 git core.longpaths=true 를 환경 변수로 넣는다(전역 설정은 바꾸지 않음).

/** GIT_CONFIG_COUNT 방식으로 core.longpaths=true 를 더한 환경. 기존 GIT_CONFIG_* 항목은 그대로 둔다. */
export function longPathEnv(env = process.env) {
  const out = { ...env };
  const n = /^\d+$/.test(String(env.GIT_CONFIG_COUNT ?? "")) ? Number(env.GIT_CONFIG_COUNT) : 0;
  out[`GIT_CONFIG_KEY_${n}`] = "core.longpaths";
  out[`GIT_CONFIG_VALUE_${n}`] = "true";
  out.GIT_CONFIG_COUNT = String(n + 1);
  return out;
}

/** `codex plugin list` 출력에서 `<이름>@<마켓플레이스>  installed` 줄의 이름(정렬, 중복 없음). */
export function installedPlugins(listOutput, marketplace = "dotskills") {
  const names = new Set();
  const re = new RegExp(`^\\s*([A-Za-z0-9][A-Za-z0-9._-]*)@${marketplace.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+installed\\b`, "i");
  for (const line of String(listOutput ?? "").split(/\r?\n/)) {
    const m = re.exec(line);
    if (m) names.add(m[1]);
  }
  return [...names].sort();
}

/**
 * 순서: marketplace upgrade → plugin list → (설치된 것 + always) 각각 plugin add.
 * run(argv, env) → { status, stdout, stderr } 를 주입받는다(시험용). 던지지 않고 결과를 돌려준다.
 * dry 면 upgrade·add 를 실행하지 않고 계획만 돌려준다(list 는 읽기라 실행한다).
 */
export function syncCodexPlugins({ run, marketplace = "dotskills", always = ["korean-reply"], exclude = new Set(), dry = false, env = process.env }) {
  const steps = [], warnings = [];
  const genv = longPathEnv(env);
  const exec = argv => {
    steps.push(argv.join(" "));
    try { return run(argv, genv) || { status: 1, stdout: "", stderr: "" }; }
    catch (e) { return { status: 1, stdout: "", stderr: String(e?.message || e) }; }
  };
  if (dry) steps.push(`(예정) plugin marketplace upgrade ${marketplace}`);
  else {
    const up = exec(["plugin", "marketplace", "upgrade", marketplace]);
    if (up.status !== 0) {
      warnings.push(`Codex 마켓플레이스 ${marketplace} 갱신 실패: ${String(up.stderr || up.stdout).trim().split(/\r?\n/).slice(-1)[0] || "원인 미상"}`);
      return { steps, warnings, added: [] };
    }
  }
  const list = exec(["plugin", "list"]);
  if (list.status !== 0) {
    warnings.push(`codex plugin list 실패 — 플러그인 재설치를 건너뜁니다: ${String(list.stderr || "").trim().split(/\r?\n/).slice(-1)[0] || `종료 코드 ${list.status}`}`);
    return { steps, warnings, added: [] };
  }
  const names = [...new Set([...installedPlugins(list.stdout, marketplace), ...always])]
    .filter(name => !exclude.has(name.toLowerCase())).sort();
  const added = [];
  for (const name of names) {
    if (dry) { steps.push(`(예정) plugin add ${name}@${marketplace}`); continue; }
    const r = exec(["plugin", "add", `${name}@${marketplace}`]);
    if (r.status === 0) added.push(name);
    else warnings.push(`codex plugin add ${name}@${marketplace} 실패: ${String(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-1)[0] || "원인 미상"}`);
  }
  return { steps, warnings, added };
}
