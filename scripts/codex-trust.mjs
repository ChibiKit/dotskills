#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import os from "node:os";
import path from "node:path";
import { findCodex, codexCommand } from "./lib/codex-launch.mjs";
import { confineHostEnv } from "./lib/hostless-env.mjs";

confineHostEnv();

function options(args) {
  const result = { marketplace: "dotskills", timeout: 60000, dry: false, exclude: new Set(), commands: new Set() };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--dry-run") { result.dry = true; continue; }
    if (!["--codex-home", "--marketplace", "--codex-bin", "--timeout-ms", "--exclude-plugin", "--trust-command"].includes(arg) || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error("옵션이 올바르지 않습니다");
    const value = args[++i];
    if (arg === "--codex-home") result.home = value;
    if (arg === "--marketplace") result.marketplace = value;
    if (arg === "--codex-bin") result.bin = value;
    if (arg === "--exclude-plugin") result.exclude.add(value.toLowerCase());
    if (arg === "--trust-command") result.commands.add(value);
    if (arg === "--timeout-ms") {
      if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2147483647) throw new Error("시간 상한이 올바르지 않습니다");
      result.timeout = Number(value);
    }
  }
  result.home = path.resolve(result.home || process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
  return result;
}

class Server {
  constructor(command, home, timeout) {
    this.pending = new Map();
    this.id = 0;
    this.deadline = Date.now() + timeout;
    this.proc = spawn(command.file, command.args, {
      env: { ...process.env, CODEX_HOME: home }, stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true, detached: process.platform !== "win32",
    });
    this.exited = false;
    this.done = new Promise(resolve => this.proc.once("exit", () => { this.exited = true; resolve(); }));
    this.proc.on("error", () => this.fail("Codex 실행에 실패했습니다"));
    this.proc.on("exit", () => this.fail("app-server가 일찍 종료됐습니다"));
    this.proc.stdin.on("error", () => this.fail("app-server 입력에 실패했습니다"));
    this.proc.stderr.resume();
    createInterface({ input: this.proc.stdout }).on("line", line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (!message || typeof message !== "object" || Array.isArray(message)) {
        this.fail("app-server JSON-RPC 메시지 형식 오류");
        return;
      }
      if (message.method || !this.pending.has(message.id)) return;
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error || !("result" in message)) pending.reject(new Error("app-server JSON-RPC 오류"));
      else pending.resolve(message.result);
    });
  }
  fail(reason) {
    this.failure = reason;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(reason)); }
    this.pending.clear();
  }
  request(method, params) {
    if (this.failure) return Promise.reject(new Error(this.failure));
    const remaining = this.deadline - Date.now();
    if (remaining <= 0) return Promise.reject(new Error("app-server 시간 초과"));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("app-server 시간 초과")); }, remaining);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }
  notify(method) { this.proc.stdin.write(JSON.stringify({ method, params: {} }) + "\n"); }
  async close() {
    const pid = this.proc.pid;
    if (!pid) return;
    if (process.platform === "win32") {
      // stdin을 닫으면 부모가 먼저 끝날 수 있으므로 살아 있는 트리를 먼저 종료한다.
      const taskkill = path.join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "taskkill.exe");
      const killed = await new Promise(resolve => {
        const killer = spawn(taskkill, ["/T", "/F", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
        let settled = false;
        const finish = ok => { if (!settled) { settled = true; clearTimeout(timer); resolve(ok); } };
        const timer = setTimeout(() => { killer.kill(); finish(false); }, 4500);
        killer.once("error", () => finish(false));
        killer.once("exit", code => finish(code === 0));
      });
      this.proc.stdin.end();
      if (!killed) {
        try { this.proc.kill(); } catch {}
        throw new Error(`app-server 트리 종료를 확인하지 못했습니다: PID ${pid}`);
      }
    } else {
      this.proc.stdin.end();
      try { process.kill(-pid, "SIGTERM"); } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
      try { process.kill(-pid, "SIGKILL"); } catch {}
    }
    if (!this.exited) await Promise.race([this.done, new Promise(resolve => setTimeout(resolve, 4000))]);
    if (!this.exited) throw new Error(`app-server 종료를 확인하지 못했습니다: PID ${pid}`);
    if (process.platform !== "win32") {
      try { process.kill(-pid, 0); throw new Error(`app-server 트리 종료를 확인하지 못했습니다: PID ${pid}`); }
      catch (error) { if (error.code !== "ESRCH") throw error; }
    }
  }
}

async function list(server) {
  const result = await server.request("hooks/list", { cwds: [path.resolve(process.cwd())] });
  if (!Array.isArray(result?.data) || !result.data.length) throw new Error("훅 목록이 없습니다");
  const hooks = [];
  const errors = [];
  for (const entry of result.data) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || !Array.isArray(entry.hooks) || !Array.isArray(entry.errors)) throw new Error("훅 목록이 올바르지 않습니다");
    for (const error of entry.errors) errors.push(`${error?.message ?? "훅 오류"} ${error?.path ?? ""}`);
  }
  if (errors.length) throw new Error(errors.join("; "));
  for (const entry of result.data) {
    for (const h of entry.hooks) {
      if (!h || typeof h !== "object" || Array.isArray(h)) throw new Error("훅 항목이 올바르지 않습니다");
      for (const field of ["key", "currentHash"]) {
        if (typeof h[field] !== "string" || !h[field]) throw new Error(`훅 ${field} 필드가 올바르지 않습니다`);
      }
      if (h.pluginId != null && typeof h.pluginId !== "string") throw new Error("훅 pluginId 필드가 올바르지 않습니다");
      for (const field of ["source", "trustStatus"]) {
        if (typeof h[field] !== "string") throw new Error(`훅 ${field} 필드가 올바르지 않습니다`);
      }
      if (typeof h.isManaged !== "boolean") throw new Error("훅 isManaged 필드가 올바르지 않습니다");
      hooks.push(h);
    }
  }
  return hooks;
}

async function main() {
  const opts = options(process.argv.slice(2));
  const bin = findCodex(opts.bin);
  if (!bin) throw new Error("Codex를 찾지 못했습니다");
  const server = new Server(codexCommand(bin, ["app-server"]), opts.home, opts.timeout);
  try {
    await server.request("initialize", { clientInfo: { name: "dotskills-trust", version: "1.0.0" } });
    server.notify("initialized");
    const hooks = await list(server);
    const targets = hooks.filter(h => h.isManaged === false &&
      (h.trustStatus === "untrusted" || h.trustStatus === "modified") && (
        (h.source === "plugin" && typeof h.pluginId === "string" && h.pluginId.endsWith(`@${opts.marketplace}`) && !opts.exclude.has(h.pluginId.toLowerCase())) ||
        (h.source === "user" && typeof h.command === "string" && (opts.commands.has(h.command) || /on-(?:pre-(?:dispatch|write|shell-py)|hub-(?:pretool|stop))\.mjs/.test(h.command)))
      ));
    for (const h of targets) console.log(h.key);
    if (!targets.length || opts.dry) return 0;
    const value = Object.fromEntries(targets.map(h => {
      const [hash, contentHash] = String(h.currentHash).split("/");
      return [h.key, contentHash ? { trusted_hash: hash, trusted_content_hash: contentHash } : { trusted_hash: hash }];
    }));
    await server.request("config/batchWrite", { edits: [{ keyPath: "hooks.state", value, mergeStrategy: "upsert" }], reloadUserConfig: true });
    const after = await list(server);
    let failed = false;
    for (const target of targets) {
      const current = after.find(h => h.key === target.key);
      const reason = !current ? "목록에서 사라짐" : current.pluginId !== target.pluginId ? "플러그인 변경" :
        current.currentHash !== target.currentHash ? "해시 변경" : current.trustStatus !== "trusted" ? "신뢰되지 않음" : "";
      if (reason) { console.error(`${target.key}: ${reason}`); failed = true; }
    }
    return failed ? 1 : 0;
  } finally { await server.close(); }
}

main().then(code => process.exit(code), error => { console.error(`오류: ${String(error.message).replace(/[\r\n]+/g, " ")}`); process.exit(2); });
