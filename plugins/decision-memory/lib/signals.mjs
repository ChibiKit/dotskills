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
export const isAutomatic = text => /^\s*(?:<|The server restarted while you were working\.|\[[^\]\n]*사용자가 쓴 글이 아님\])/.test(text);

export function recordingReason(signal, dm, cwd) {
  const command = `node "${dm}" add ${signal} --cwd "${cwd}" --text "<내용>" --quote "<사용자 원문>"`;
  const lines = signal === 'correction'
    ? ['사용자의 정정이 아직 기록되지 않았습니다. 기록한 뒤 마치십시오.', `${command} --enforce <장치 파일>`, '장치가 없으면 --enforce doc "<문서 경로>" 또는 --enforce none "<사유>" 를 쓰십시오.']
    : ['사용자의 결정이 아직 기록되지 않았습니다. 기록한 뒤 마치십시오.', command];
  return [...lines, '옛 결정을 바꾸는 내용이면 --replaces <번호> 를 붙이십시오. 결정이나 정정이 아니면 그대로 마치십시오.'].join('\n');
}
