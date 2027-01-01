/** isolate — 이 PC 의 다른 공급자 키나 로그인된 CLI 로 시험이 실제 모델을 부르지 않게 한다. 다른 모듈보다 먼저 불러온다. */
for (const key of Object.keys(process.env)) {
  if (/^(?:ANTHROPIC|GEMINI|XAI)_(?:API_KEY|BASE_URL)$|^JEV_(?:COMPAT|LITE|CLI|ASK|LLM)_|^JEV_CLI$/.test(key)) delete process.env[key];
}
delete process.env.DOTSKILLS_SKIP_HOOKS;
process.env.JEV_NO_CLI_FALLBACK = "1";
