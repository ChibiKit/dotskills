// 편집·위임 전에: 아직 전달하지 않은 결정·정정이 있으면 그 본문을 사유로 한 번 막는다.
import { defineHook } from '../lib/hook.mjs';
import { needsReadGate } from '../lib/tool-gate.mjs';

/** 디스크를 보지 않고 답한다. OpenCode 는 이것이 거짓이면 프로세스를 띄우지 않는다. */
export const wants = input => needsReadGate(input.tool_name, input.tool_input);

export const handle = defineHook(import.meta.url, async ({ input, cwd, session, agent }) => {
  if (!wants(input)) return null;
  // 대상이 아닌 호출이 대부분이라 DB 를 다루는 모듈은 필요할 때만 읽는다.
  const { readGate } = await import('../lib/read-gate.mjs');
  const child = session && agent;
  const { allow, reason, warning } = readGate({ cwd, session: child ? `${session}.${agent}` : session, parents: child ? [session] : input.parent_session_ids });
  if (warning) console.error(`경고: ${warning}`);
  return allow ? null : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
});
