/** agent-mail — Orca 가 에이전트에게 프롬프트로 넣는 메일의 본보기. 모양은 실제 세션 기록에서 확인했다. */
export const mail = ({ from, type = "status", subject = "Re: 보고", body, payload }) => [
  `──── From: ${from} (${type}) ────`, `Subject: ${subject}`, body,
  ...(payload ? [`[Payload: ${JSON.stringify(payload)}]`] : []),
  "[Reply: orca orchestration reply --id msg_1 --body '...']", "─".repeat(60), "", "[Agent mail. Status never wakes: answer only what it asks.]",
].join("\n");

/** 소유자가 항목에 직접 쓴 답. 보낸이는 Orca 지만 <<< >>> 안은 사람의 글이다. */
export const itemMail = (text, payload = {}) => mail({
  from: "ORCA:ITEMS (orca:items)", subject: 'Your owner updated (item 1 "배포")',
  body: `Your owner changed item 1 "배포":\n- item 1 "배포": answered your question e1 (event e2):\n<<<\n${text}\n>>>\n\nCheck the item before acting.`,
  payload: { botItems: [{ number: 1, kind: "commented" }], ...payload },
});
