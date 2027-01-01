import "./support/isolate.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

process.env.JEV_MODEL_AUTO_REFRESH = "0";   // 시험이 실제 공급자의 모델 목록을 조회하지 않게 한다
const HERE = path.dirname(fileURLToPath(import.meta.url));
const JEV_CLI = path.resolve(HERE, "..", "scripts", "jev.mjs");

test("JEV_MODELS_FILE 과 JEV_REVIEW_HIGH_MODEL / XHIGH 로 덮어쓴 모델이 실제로 쓰인다", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jev-ovr-"));
  try {
    const modelsFile = path.join(tmp, "jev-models.json");
    fs.writeFileSync(modelsFile, JSON.stringify({
      codex: { standard: { model: "custom-codex-model", effort: "high" } },
      claude: { standard: { model: "custom-claude-model" } },
    }), "utf8");
    const specFile = path.join(tmp, "spec.md");
    fs.writeFileSync(specFile, "tier: standard\n간단한 기능 수정", "utf8");
    const safetyFile = path.join(tmp, "safety.md");
    fs.writeFileSync(safetyFile, "인증 권한 검사 및 .githooks/pre-commit 수정", "utf8");

    const env = {
      ...process.env,
      JEV_MODELS_FILE: modelsFile,
      JEV_REVIEW_HIGH_MODEL: "custom-review-high",
      JEV_REVIEW_XHIGH_MODEL: "custom-review-xhigh",
      TYPESAFE_API_KEY: "",
      OPENAI_API_KEY: "",
    };

    const tierRes = spawnSync(process.execPath, [JEV_CLI, "tier", "--state-file", specFile], { env, encoding: "utf8" });
    assert.equal(tierRes.status, 0, tierRes.stderr);
    const tierJson = JSON.parse(tierRes.stdout);
    assert.equal(tierJson.codex.model, "custom-codex-model");
    assert.equal(tierJson.codex.effort, "high");
    assert.equal(tierJson.claude.model, "custom-claude-model");

    const revHigh = spawnSync(process.execPath, [JEV_CLI, "review-tier", specFile, "--no-jev"], { env, encoding: "utf8" });
    assert.equal(revHigh.status, 0, revHigh.stderr);
    assert.equal(JSON.parse(revHigh.stdout).model, "custom-review-high");

    const revXhigh = spawnSync(process.execPath, [JEV_CLI, "review-tier", safetyFile, "--no-jev"], { env, encoding: "utf8" });
    assert.equal(revXhigh.status, 0, revXhigh.stderr);
    assert.equal(JSON.parse(revXhigh.stdout).confirmModel, "custom-review-xhigh");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("잘못된 JSON 일 때 JEV_MODELS_FILE 지정 시 오류 중단, 미지정(DOTSKILLS_HOME) 시 stderr 경고", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jev-bad-"));
  try {
    const badFile = path.join(tmp, "jev-models.json");
    fs.writeFileSync(badFile, "{ invalid json", "utf8");

    const explicitEnv = { ...process.env, JEV_MODELS_FILE: badFile };
    const r1 = spawnSync(process.execPath, [JEV_CLI, "check"], { env: explicitEnv, encoding: "utf8" });
    assert.notEqual(r1.status, 0, "JEV_MODELS_FILE 지정 시 오류로 멈춰야 한다");
    assert.ok(r1.stderr.includes("읽지 못했습니다"), r1.stderr);

    const homeEnv = { ...process.env, DOTSKILLS_HOME: tmp, TYPESAFE_API_KEY: "dummy-key" };
    delete homeEnv.JEV_MODELS_FILE;
    const r2 = spawnSync(process.execPath, [JEV_CLI, "check"], { env: homeEnv, encoding: "utf8" });
    assert.equal(r2.status, 0, `미지정 시 기본값으로 동작해 exit 0이어야 한다 (stderr=${r2.stderr})`);
    assert.ok(r2.stderr.includes("읽지 못했습니다"), "미지정 시에도 stderr 에 경고해야 한다");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

import { pickLatestAgyModels, pickLatestClaudeFamilies, pickLatestOpenAiFamilies, refreshModelCache, resolveCachedModel } from "../scripts/model-resolver.mjs";

test("더 상위 모델이 있으면 기존 모델을 쓰지 않고 최신 모델을 선택한다", () => {
  const agy = pickLatestAgyModels("gemini-4-neon-high\ngemini-4-neon-xhigh\ngemini-5-neon-high\ngemini-5-neon-xhigh\ngemini-5-carbon-high\n");
  assert.deepEqual(agy, { high: "gemini-5-neon-high", xhigh: "gemini-5-neon-xhigh" });

  const openai = pickLatestOpenAiFamilies(["gpt-6-luna", "gpt-6.1-luna", "gpt-6.2-sol", "gpt-6.3-sol", "gpt-6.3-sol-healthcare", "gpt-6.2-astra"]);
  assert.deepEqual(openai, { luna: "gpt-6.1-luna", sol: "gpt-6.3-sol", astra: "gpt-6.2-astra" });

  const claude = pickLatestClaudeFamilies(["claude-haiku-4-5", "claude-sonnet-4-6", "claude-opus-4-8", "claude-fable-5", "claude-fable-5-2"]);
  assert.deepEqual(claude, {
    haiku: "claude-haiku-4-5",
    sonnet: "claude-sonnet-4-6",
    opus: "claude-opus-4-8",
    fable: "claude-fable-5-2",
    top: "claude-fable-5-2",
  });
});

test("모델 조회 실패 시 캐시가 있으면 경고 후 캐시를 쓰고, 캐시조차 없으면 오류를 던진다", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jev-cache-fail-"));
  const prevCache = process.env.JEV_MODEL_CACHE_FILE;
  try {
    const cachePath = path.join(tmp, "cache.json");
    process.env.JEV_MODEL_CACHE_FILE = cachePath;
    // 캐시도 없고 조회도 실패하면 오류
    await assert.rejects(
      () => refreshModelCache({
        agyRunner: () => { throw new Error("agy down"); },
        fetchFn: async () => { throw new Error("openai down"); },
        file: cachePath,
      }),
      /캐시도 없습니다/,
    );
    assert.throws(() => resolveCachedModel("openai", "luna"), /캐시가 없습니다/);

    // 기존 캐시가 있으면 조회 실패 시 경고 후 캐시 유지
    fs.writeFileSync(cachePath, JSON.stringify({ updatedAt: "2026-12-01", agy: { high: "gemini-4-neon-high", xhigh: "gemini-4-neon-xhigh" }, openai: { luna: "gpt-6-luna" } }));
    const res = await refreshModelCache({
      agyRunner: () => { throw new Error("agy down"); },
      fetchFn: async () => { throw new Error("openai down"); },
      file: cachePath,
    });
    assert.equal(res.cache.agy.high, "gemini-4-neon-high");
    assert.ok(res.warnings.length > 0);
  } finally {
    if (prevCache === undefined) delete process.env.JEV_MODEL_CACHE_FILE;
    else process.env.JEV_MODEL_CACHE_FILE = prevCache;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
