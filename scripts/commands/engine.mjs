/** engine — Rust 엔진의 하위 명령을 그대로 부른다. 입출력과 종료 코드를 이어 준다. */
import { spawnSync } from "node:child_process";
import { t } from "../lib/cli-i18n.mjs";
import { engineFile, env, optionsOnly, UsageError, wordsOf } from "./context.mjs";

/** 엔진을 띄우지 못했을 때만 설치를 안내한다. 엔진이 돌았으면 종료 코드가 2 여도 그 오류는 엔진이 이미 알렸다. */
export function runEngine(command, args) {
  const file = env.DOTSKILLS_ENGINE || engineFile;
  const { error, status } = spawnSync(file, [command, ...args], { stdio: "inherit", windowsHide: true });
  if (!error) return status ?? 1;
  console.error(error.code === "ENOENT" ? t("engine.missing", { command, file }) : t("engine.cannotRun", { file, reason: error.code ?? error.message }));
  return 1;
}

/** action 이 아는 것이 아니면 고를 수 있는 것을 알린다. */
function requireAction(command, action, actions) {
  if (!actions.includes(action)) throw new UsageError(t("args.action", { command, actions: actions.join(", ") }));
}

/**
 * 허브의 명령과 옵션. 엔진은 모르는 명령과 옵션에 1 을 돌려주므로 여기서 먼저 걸러 2 로 맞춘다.
 * engine/src/hub/cli.rs 와 같아야 한다. guard-check 는 engine/src/hub/mod.rs 가 먼저 받으며, 거절이면 2 로 끝난다. tests/cli-help.test.mjs 가 견준다.
 */
export const HUB = {
  commands: {
    init: [], spec: ["create", "propose", "revise", "list", "show", "approve", "add-node", "conflicts", "resolve-conflict"],
    issue: ["list", "show", "create", "move", "link-spec", "set-owns", "add-constraint"], claim: [], event: [], stamp: [], artifact: ["list", "add"],
    brief: [], next: [], recall: [], pregate: [], checkpoint: [], "guard-check": [], "import-linear": [], serve: [],
  },
  switches: ["--json", "--auto", "--open", "--no-open", "--verify", "--release", "--checked", "--immutable", "--semantic", "--force-new", "--strict-budget", "--srpt", "--claim", "--delta", "--with-recall"],
  values: ["--root", "--db", "--issue", "--spec", "--agent", "--title", "--north-star", "--author", "--created-by", "--kind", "--body", "--priority", "--position",
    "--goal", "--parent", "--assignee", "--owns", "--reads", "--fails", "--needs", "--verify-cmd", "--to", "--status", "--brief-hash", "--summary", "--payload", "--stage", "--sha",
    "--test-cmd", "--test-summary", "--reviewer", "--artifact-sha256", "--verdict", "--notes", "--file", "--mime", "--format", "--budget-tokens", "--host", "--port", "--nodes-json",
    "--note", "--action", "--add-node", "--amended-text", "--context-window", "--budget-ratio", "--base-version", "--base-nodes",
    "--query", "--since", "--top", "--repo", "--base"],
};

/** hub — 명세·이슈·소유권·증거를 한 파일에 두는 작업 허브. */
export function hub(args) {
  if (args[0] !== "help") {
    const [command, action] = wordsOf(args, HUB);
    requireAction("hub", command, Object.keys(HUB.commands));
    if (HUB.commands[command].length) requireAction(`hub ${command}`, action, HUB.commands[command]);
  }
  return runEngine("hub", args);
}

/** engine/src/context/mod.rs 와 같아야 한다. 엔진은 search 의 검색어로 -x 꼴도 받는다. */
export const CONTEXT = {
  hook: { values: ["--host"] },
  search: { switches: ["--json"], values: ["--run", "--limit"], freeText: true },
  stats: { switches: ["--json"] },
  prune: { switches: ["--json"], values: ["--max-age-hours"] },
};

/** context — 저장한 명령 출력. 엔진은 모르는 옵션을 조용히 버리므로 먼저 거른다. */
export function context([action, ...rest]) {
  requireAction("context", action, Object.keys(CONTEXT));
  (action === "search" ? wordsOf : optionsOnly)(rest, CONTEXT[action]);
  return runEngine("context", [action, ...rest]);
}

/** engine/src/tmpclean/mod.rs 의 Options::parse 와 같아야 한다. */
export const TMP_CLEAN = { switches: ["--dry-run", "--json", "--auto"], values: ["--root", "--prefix", "--protect", "--config", "--days", "--now"] };

/** tmp-clean — 오래된 임시 폴더 정리. 묻기만 하는 세 옵션은 홀로 쓸 때만 엔진이 안다. 옵션의 값은 엔진이 확인한다. */
export function tmpClean(args) {
  const asks = args.length === 1 ? ["--list-prefixes", "--list-protected"].includes(args[0]) : args.length === 2 && args[0] === "--check-protect";
  if (!asks) optionsOnly(args, TMP_CLEAN);
  return runEngine("tmp-clean", args);
}
