const BEGIN = '<!-- decision-memory:begin -->';
const END = '<!-- decision-memory:end -->';

export function guideText({ agent, cliPath }) {
  const extra = {
    codex: '회차 작업자(DUALTRACK_CODEX=1)는 기록하지 않고 search로 읽기만 합니다. 주 에이전트가 기록합니다. 같은 DB를 쓰려면 DOTSKILLS_HOME(기본 ~/.dotskills) 또는 DM_DB가 같아야 합니다.',
    opencode: 'session-workflow 플러그인이 있으면 관련 결정이 프롬프트에 자동으로 붙습니다. 없으면 `search` 로 찾습니다. 기록은 같은 CLI를 사용합니다.',
    claude: '결정·정정을 말한 턴에 기록이 없으면 Stop 훅이 막습니다.',
  };
  if (!Object.hasOwn(extra, agent)) throw new Error('알 수 없는 agent입니다.');
  return `결정 기억 CLI: ${cliPath}
결정 기록 틀:
node "${cliPath}" add decision --text "<결정>" --quote "<원문>" --scope <범위>
--project 를 생략하면 명령을 실행한 작업 폴더의 git 저장소(워크트리 포함)에 해당하는 프로젝트 DB 에 기록되고, 같은 규칙으로 자동 검색·요약·진단이 읽습니다. 작업 폴더가 저장소 안이어야 합니다.
add correction에는 --enforce <장치 파일> 또는 --enforce-task <id> --enforce-test <시험 파일>이 필요합니다. 과제 저장소는 --enforce-repo <폴더>로 지정합니다.
문서나 사유를 근거로 남기려면 --enforce doc "<문서 경로>" 또는 --enforce none "<사유>"를 쓰세요.
add verification과 add failure도 같은 CLI를 씁니다.
add pending에는 --text와 --command를 쓰고 필요하면 --pid, --notify를 지정합니다.
close로 대기를 닫고 supersede --old로 결정을 교체합니다. search로 찾고 list-pending으로 대기를 확인합니다.
사용자 원문은 --quote에 그대로 넣습니다. 비밀값(키·토큰·접속 문자열)은 쓰지 않습니다. 기록이 거부되면 값을 빼고 다시 씁니다.
${extra[agent]}`;
}

export function wrapBlock(body) {
  return `${BEGIN}\n${body}\n${END}\n`;
}

export function applyBlock(fileText, body) {
  const newline = fileText.includes('\r\n') ? '\r\n' : '\n';
  const block = wrapBlock(body.replace(/\r\n|\r|\n/g, '\n')).replace(/\n/g, newline);
  const start = fileText.indexOf(BEGIN);
  if (start < 0) {
    const separator = !fileText ? '' : fileText.endsWith(newline + newline) ? '' : fileText.endsWith(newline) ? newline : newline + newline;
    return fileText + separator + block;
  }
  const end = fileText.indexOf(END, start + BEGIN.length);
  if (end < 0) throw new Error('표지 블록이 완성되지 않았습니다.');
  let after = end + END.length;
  if (fileText.startsWith('\r\n', after)) after += 2;
  else if (fileText.startsWith('\n', after)) after++;
  return fileText.slice(0, start) + block + fileText.slice(after);
}
