/** 사용자 발화에 결정이나 정정이 들어 있는지 낱말로 어림한다. 놓치거나 잘못 잡을 수 있어 막는 횟수에 상한을 둔다. */
const correction = prose => /(?:정정|하지\s*마|건드리지\s*마|쓰지\s*마|하지\s*말)/.test(prose)
  || /^(?:아니야|아냐|아니)(?=[\s,，.!:：;；])/u.test(prose);
const decision = prose => /(?:하자|가자|합시다|하도록\s*해|(?:으)?로\s*해줘|(?:으)?로\s*바꿔|하기로|앞으로|이제부터|금지|규칙으로|기억해|말고\s)/.test(prose);

/** 'correction' · 'decision' · null. 묻는 말과 코드 블록은 보지 않는다. */
export function signalOf(text) {
  const prose = text.slice(0, 600).replace(/```[\s\S]*?(?:```|$)/g, ' ').trim();
  if (prose.length < 4 || /(?:\?|까요|나요|인가요|니|냐|죠)\s*[.!。]*\s*$/.test(prose)) return null;
  return correction(prose) ? 'correction' : decision(prose) ? 'decision' : null;
}

/** 사용자가 쓴 글이 아닌 입력: 호스트가 넣은 알림, 훅이 이어서 시킨 글. */
export const isAutomatic = text => /^\s*(?:<|The server restarted while you were working\.|The following is a <SYSTEM_MESSAGE>|\[Message\] timestamp=|\[[^\]\n]*사용자가 쓴 글이 아님\])/.test(text);

// Orca 가 프롬프트로 넣는 글. 메일은 머리말에서 시작해 ─ 60개로 끝난다. 메일이 다른 메일을 인용할 수 있어 마지막 끝줄까지 한 덩어리로 본다.
const AUTOMATION = /^\s*\[Orca sent this automation run\./;
const MAILS = /^──── From: .* ────$(?:[\s\S]*^─{60}$|[\s\S]*)/m;
// 항목 메일의 보낸이는 Orca 만 쓸 수 있다. 소유자가 바꾼 항목이면 <<< >>> 안이 소유자의 말이다.
const OWNER_MAIL = /^──── From: ORCA:ITEMS \(orca:items\).* ────\nSubject: Your owner (?:(?!^──── From: )[\s\S])*/gm;
const QUOTED = /^<<<\n([\s\S]*?)\n>>>$/gm;
const NOTE = /^\[(?:Orca|Agent mail|Your (?:MEMORY|SOUL)\.md)\b.*(?:(?:\n(?:Added|Removed):)?\n<<<\n[\s\S]*?\n>>>(?:\n[^\n]*\]$)?)*/gm;

/** 프롬프트에서 사람이 쓴 글만 남긴다. 에이전트끼리 주고받은 메일과 Orca 의 안내는 결정·정정을 인용할 뿐이다. */
export function userText(prompt) {
  if (AUTOMATION.test(prompt)) return '';
  return prompt.replaceAll('\r\n', '\n')
    .replace(MAILS, mails => [...mails.matchAll(OWNER_MAIL)].flatMap(([mail]) => [...mail.matchAll(QUOTED)].map(([, said]) => said)).join('\n'))
    .replace(NOTE, '').trim();
}

export function recordingReason(signal, dm, cwd) {
  const command = `node "${dm}" add ${signal} --cwd "${cwd}" --text "<내용>" --quote "<사용자 원문>"`;
  const lines = signal === 'correction'
    ? ['사용자의 정정이 아직 기록되지 않았습니다. 기록한 뒤 마치십시오.', `${command} --enforce <장치 파일>`, '장치가 없으면 --enforce doc "<문서 경로>" 또는 --enforce none "<사유>" 를 쓰십시오.']
    : ['사용자의 결정이 아직 기록되지 않았습니다. 기록한 뒤 마치십시오.', command];
  return [...lines, '옛 결정을 바꾸는 내용이면 --replaces <번호> 를 붙이십시오. 어기면 막아야 할 규칙이면 --grade critical --scope "<경로나 명령>" 을 붙이십시오. 결정이나 정정이 아니면 그대로 마치십시오.'].join('\n');
}
