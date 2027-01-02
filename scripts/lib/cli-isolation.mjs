/** Produce a launch plan only. The host must supply the guard implementations. */
import { BLOCKS, renderBlock, sha256 } from "./host-instructions.mjs";

export const mandatory = Object.freeze([
  "privkey-guard", "hub-workflow-guard", "env-dump", "hardcode-check", "py-guard", "worktree-safety",
]);

export function buildIsolatedLaunch({host, profile = "full", servers = [], skills = [], guards}) {
  if (host === "antigravity") host = "agy";
  if (!["claude","codex","agy","opencode","grok"].includes(host)) throw Error("unknown host");
  if (!["full","isolated","minimal"].includes(profile)) throw Error("unknown profile");
  const block = BLOCKS.find(b => b.id === "dotskills-security");
  let prompt = renderBlock(block.id, block.body(), "\n");
  if (profile === "isolated") prompt += "\nStay within assigned ownership. Run verification and report evidence and risks.";
  const env = {DOTSKILLS_PROFILE: profile, DOTSKILLS_SKIP_HOOKS:"0"};
  const plan = {host, profile, env, prompt, prefixHash:sha256(prompt), args:[], requiredGuards:mandatory};
  // A template without host registrations must never be treated as a runnable launch.
  // OpenCode needs a native plugin. A command-hook manifest alone cannot register it.
  plan.guardsBound = guards !== undefined && host !== "opencode";
  if (guards !== undefined) {
    const hooks = mandatory.map(name => {
      const command = guards?.[name];
      if (typeof command !== "string" || !command.trim() || command.includes("\0"))
        throw Error(`missing mandatory guard: ${name}`);
      return {type:"command", command};
    });
    if (plan.guardsBound) plan.hooks = {PreToolUse:[{hooks}]};
  }
  if (profile === "full") return plan;
  switch (host) {
    case "claude":
      plan.args = ["--tools", profile === "minimal" ? "" : "Read,Edit,Write,Bash,Glob,Grep",
        "--strict-mcp-config","--disable-slash-commands","--system-prompt",prompt];
      if (plan.hooks) plan.args.push("--settings", JSON.stringify({hooks:plan.hooks}));
      env.DISABLE_NON_ESSENTIAL_MODEL_CALLS = "1";
      break;
    case "codex":
      plan.thread = {ephemeral:true, personality:"none", baseInstructions:prompt, config:{
        notify:[], mcp_servers:Object.fromEntries(servers.map(name => [name,{enabled:false}])),
        skills:{config:skills.map(path => ({path,enabled:false}))},
      }};
      if (plan.hooks) plan.files = {"hooks.json":{hooks:plan.hooks}};
      plan.inventory = ["config/read","skills/list"];
      break;
    case "agy":
      env.AGY_PROFILE = profile;
      plan.files = {"mcp_config.json":{mcpServers:{}},"GEMINI.md":prompt};
      break;
    case "opencode":
      Object.assign(env,{OPENCODE_DISABLE_CLAUDE_CODE:"1",OPENCODE_DISABLE_EXTERNAL_SKILLS:"1",OPENCODE_DISABLE_AUTOUPDATE:"1"});
      plan.files = {"opencode/AGENTS.md":prompt,"opencode/opencode.json":{mcp:{}}};
      break;
    case "grok":
      for (const source of ["CLAUDE","CURSOR"]) for (const feature of ["MCPS","SKILLS","RULES","AGENTS"])
        env[`GROK_${source}_${feature}_ENABLED`] = "false";
      plan.args = ["--no-memory","--system-prompt-file","isolated-prompt.md"];
      plan.files = {"isolated-prompt.md":prompt};
      break;
  }
  if (plan.hooks && ["agy","grok"].includes(host)) plan.files["hooks.json"] = {hooks:plan.hooks};
  return plan;
}
