import test from "node:test";
import assert from "node:assert/strict";
import { buildIsolatedLaunch, mandatory } from "../scripts/lib/cli-isolation.mjs";
for (const host of ["claude","codex","agy","opencode","grok"]) {
  test(host, () => {
    for (const profile of ["isolated","minimal","full"]) {
      const plan = buildIsolatedLaunch({host, profile, servers:["personal"], skills:["local"]});
      assert.match(plan.prompt, /BEGIN dotskills-security/);
      assert.ok(Buffer.byteLength(plan.prompt) <= 1600);
      assert.deepEqual(plan.requiredGuards, ["privkey-guard","hub-workflow-guard","env-dump","hardcode-check","py-guard","worktree-safety"]);
      assert.ok(Object.isFrozen(mandatory));
      if (profile === "full") continue;
      assert.equal(plan.env.DOTSKILLS_PROFILE, profile);
      if (host === "codex") {
        assert.equal(plan.thread.ephemeral, true);
        assert.equal(plan.thread.config.mcp_servers.personal.enabled,false);
        assert.equal(plan.thread.config.skills.config[0].enabled,false);
      }
      if (host === "claude") assert.ok(plan.args.includes("--strict-mcp-config"));
    }
  });
}

test("missing guards fail closed and host commands stay attached", () => {
  const commands = Object.fromEntries(mandatory.map(name => [name, "run " + name]));
  for (const profile of ["full","minimal","isolated"]) {
    for (const name of mandatory) {
      assert.throws(() => buildIsolatedLaunch({host:"claude",profile,guards:{...commands,[name]:false}}), /mandatory/);
    }
    const plan = buildIsolatedLaunch({host:"claude",profile,guards:commands});
    assert.deepEqual(plan.hooks.PreToolUse[0].hooks.map(h => h.command), Object.values(commands));
  }
});

test("OpenCode does not claim an uninstalled plugin", () => {
  const guards = Object.fromEntries(mandatory.map(name => [name,"run " + name]));
  for (const profile of ["full","minimal","isolated"]) {
    assert.equal(buildIsolatedLaunch({host:"opencode",profile,guards}).guardsBound,false);
  }
});
