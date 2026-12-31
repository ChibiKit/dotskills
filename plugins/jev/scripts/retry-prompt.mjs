/** retry-prompt — 같은 지시를 다시 맡길 때 붙이는 재시도 사유 줄. */

/** 재시도 사유 줄(한 줄, 앞뒤 공백 정리, 200자까지). 사유가 비면 null. 엔진 사다리(engine/src/hook/ladder.rs)가 읽는 꼴 그대로다. */
export function retryReasonLine(reason) {
  const text = String(reason ?? "").replace(/[\r\n\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  return text ? `재시도 사유: ${text}` : null;
}

/** 지시문 맨 앞에 재시도 사유 줄을 붙인다. 나머지 지시는 글자 하나 바꾸지 않는다(엔진은 첫 줄과 그 줄바꿈만 빼고 지시 해시를 구한다). */
export function withRetryReason(prompt, reason) {
  const line = retryReasonLine(reason);
  if (!line) throw new Error("재시도 사유가 비어 있다");
  return `${line}\n${prompt}`;
}
