/** hook-host — 훅 입력을 공통 꼴로 바꾸고, 어느 호스트가 보냈는지 가린다. */

/**
 * 훅 입력을 호스트 공통 형태로 정규화한다 (Claude/Codex snake_case + Antigravity toolCall camelCase).
 */
export function normalizeHookPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (payload.toolCall && typeof payload.toolCall === "object") {
    const args = payload.toolCall.args && typeof payload.toolCall.args === "object" ? payload.toolCall.args : {};
    return {
      shape: "camel",
      tool: String(payload.toolCall.name ?? "").trim(),
      input: args,
      cwd: typeof payload.cwd === "string" && payload.cwd.trim()
        ? payload.cwd
        : (Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : process.cwd()),
      inheritedModel: payload.inheritedModel ?? payload.modelName ?? null,
    };
  }
  const tool = String(payload.tool_name ?? payload.tool ?? "").trim();
  const input = payload.tool_input && typeof payload.tool_input === "object"
    ? payload.tool_input
    : (payload.input && typeof payload.input === "object" ? payload.input : null);
  return {
    shape: "snake",
    tool,
    input,
    cwd: typeof payload.cwd === "string" && payload.cwd.trim()
      ? payload.cwd
      : (payload.location?.directory || process.cwd()),
    inheritedModel: payload.inheritedModel ?? null,
  };
}

/**
 * stdin 입력 JSON의 형식·경로·고유 필드·실행 환경만으로 호스트를 자동 판정한다.
 * DOTSKILLS_HOST 환경변수나 payload.host 는 신뢰하지 않는다.
 * 판정이 애매하거나 형식·환경이 서로 모순되면 null 을 반환한다(fail-closed).
 */
export function inferHostFromPayload(payload, env = process.env) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;

  const hasCodexRuntimeEnv = Boolean(
    env?.CODEX_THREAD_ID ||
    env?.CODEX_SANDBOX ||
    env?.CODEX_CI ||
    env?.CODEX_MANAGED_BY_NPM ||
    env?.CODEX_MANAGED_PACKAGE_ROOT
  );
  const hasClaudeEnv = Boolean(env?.CLAUDECODE || env?.CLAUDE_CODE_ENTRYPOINT);

  // 1) Antigravity: camelCase toolCall 구조
  if (payload.toolCall && typeof payload.toolCall === "object") {
    if (payload.tool_name !== undefined || payload.tool_input !== undefined) return null;
    if (hasCodexRuntimeEnv || hasClaudeEnv) return null;
    if (typeof payload.transcriptPath === "string" && payload.transcriptPath.trim()) {
      if (!/(?:antigravity|(?:^|[\\/])agy-sessions(?:[\\/]|$))/i.test(payload.transcriptPath)) return null;
      return "antigravity";
    }
    if (payload.hookEventName !== undefined || payload.conversationId !== undefined || payload.modelName !== undefined) {
      return "antigravity";
    }
    return null;
  }

  // 2) Claude / Codex / Grok: snake_case tool_name + tool_input 구조
  if (typeof payload.tool_name === "string") {
    // Grok 은 모든 훅에 이 변수를 준다. 면제 대상이 아니므로 꾸며 넣어도 검사를 건너뛰지 못한다.
    if (env?.GROK_HOOK_EVENT) return "grok";
    if (payload.transcriptPath !== undefined || payload.conversationId !== undefined) return null;
    if (typeof payload.transcript_path === "string" && payload.transcript_path.trim()) {
      const tp = payload.transcript_path;
      const isClaude = /(?:^|[\\/])(?:\.claude|claude|claude-profiles)(?:[\\/]|$)/i.test(tp);
      const isCodex = /(?:^|[\\/])(?:\.codex|codex|codex-accounts)(?:[\\/]|$)/i.test(tp) || /[\\/]rollout-\d{4}-\d{2}-\d{2}T/i.test(tp);
      const isAgyPath = /(?:^|[\\/])(?:antigravity(?:-cli|-ide)?|agy-sessions)(?:[\\/]|$)/i.test(tp);
      if (isAgyPath && !isClaude && !isCodex) return null;
      if (isClaude && !isCodex) return hasCodexRuntimeEnv ? null : "claude";
      if (isCodex && !isClaude) return hasClaudeEnv ? null : "codex";
      // 경로만으로 호스트를 가릴 수 없으면 아래 고유 필드·실행 환경 단서로 이어진다
    }
    const hasCodexFields = (
      payload.approval_policy !== undefined ||
      payload.sandbox_policy !== undefined ||
      payload.sandbox_mode !== undefined ||
      payload.turn_id !== undefined ||
      payload.codex !== undefined
    );
    if (hasCodexFields) return hasClaudeEnv ? null : "codex";
    if (hasCodexRuntimeEnv && !hasClaudeEnv) return "codex";
    if (hasClaudeEnv && !hasCodexRuntimeEnv) return "claude";
    if (payload.permission_mode !== undefined && !hasCodexRuntimeEnv) return "claude";
    // transcript_path 도 고유 필드·실행 환경 단서도 없으면 Claude/Codex 구분 불가 -> 애매(차단)
    return null;
  }

  // 3) OpenCode execute.before: tool 문자열 + input 객체 (tool_name/toolCall 없음)
  if (typeof payload.tool === "string" && payload.input && typeof payload.input === "object") {
    if (payload.transcript_path !== undefined || payload.transcriptPath !== undefined) return null;
    return "opencode";
  }

  return null;
}
