/** install-map — 홈의 어느 자리가 저장소의 어느 경로인지. install 은 저장소→홈, collect 는 홈→저장소로 쓴다. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// 스킬 폴더로 설치하는 플러그인. 프로젝트 전용 스킬은 그 저장소에 두므로 넣지 않는다.
const PLUGIN_DIRS = [
  "plugins/modular-build", "plugins/project-journal", "plugins/jev", "plugins/parallel-orchestration", "plugins/gortex",
  "plugins/verify-harness", "plugins/blind-audit", "plugins/context-mode", "plugins/maintenance",
];
// 훅 파일은 설치기(push-cleanup-install)가 놓는다. collect 만 이 매핑을 쓴다.
const HOOK_FILES = ["worktree-common.mjs", "worktree-safety.mjs", "push-worktree-cleanup.mjs", "protect-marker.mjs", "dotskills-config.mjs"];

const PRIVATE_FILE = path.join(ROOT, "overlay", "install-map.json");
const PRIVATE = fs.existsSync(PRIVATE_FILE) ? JSON.parse(fs.readFileSync(PRIVATE_FILE, "utf8")) : { both: [], installOnly: [], openCodePlugins: [] };

const SKILLS_DIR = ".claude/skills/";
const SKILLS = PLUGIN_DIRS.map((dir) => [SKILLS_DIR + path.posix.basename(dir), dir]);
const INSTALL = [...SKILLS, ...PRIVATE.both, ...PRIVATE.installOnly];
const COLLECT = [...SKILLS, ...HOOK_FILES.map((name) => [`.claude/hooks/${name}`, `scripts/${name}`, "maintenance"]), ...PRIVATE.both];

/** 설치기가 OpenCode plugins/ 에 만드는 폴더: [폴더 이름, index.js 가 우리 것임을 알리는 글, 주인 플러그인] */
export const OPENCODE_PLUGINS = [["context-mode", "context-mode-post-tool.mjs", "context-mode"], ["push-worktree-cleanup", "push-worktree-cleanup.mjs", "maintenance"], ["dotskills-decision-memory", "hook-bridge.mjs", "decision-memory"], ["dotskills-verify-harness", "hook-bridge.mjs", "verify-harness"], ...PRIVATE.openCodePlugins];

/** 저장소에 원본이 있는 스킬 이름(소문자). 같은 이름의 사본이 required-skills/ 에 있으면 옛 사본이 설치를 가로챈다. */
export const mappedSkillNames = () => COLLECT.filter(([dest]) => dest.startsWith(SKILLS_DIR)).map(([dest]) => path.posix.basename(dest));

const toHome = (home, rel) => path.join(home, ...rel.split("/"));

/** 홈 기준 설치 매핑 [홈의 자리, 저장소 경로, 주인 플러그인(없으면 언제나 설치)]. 활성 사본이 없고 보관 사본만 있으면 보관 사본 자리를 쓴다. */
export const installMap = (home = os.homedir()) => resolve(INSTALL, home);
export const collectMap = (home = os.homedir()) => resolve(COLLECT, home);

function resolve(entries, home) {
  return entries.map(([rel, repoPath, owner]) => {
    const active = toHome(home, rel);
    if (!rel.startsWith(SKILLS_DIR)) return [active, repoPath, owner];
    const archived = path.join(home, ".claude", "skills-archive", path.basename(active));
    return [!fs.existsSync(active) && fs.existsSync(archived) ? archived : active, repoPath, owner];
  });
}
