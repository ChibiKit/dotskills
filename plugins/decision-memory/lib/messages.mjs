/** dm 명령이 사람에게 보이는 글. 훅이 넣는 글은 엔진(Rust)과 한 글자까지 같아야 해서 언어를 'ko' 로 못 박아 부른다. */
import { createTranslator } from './locale.mjs';

export const MESSAGES = {
  'cli.error': { en: 'Error: {message}', ko: '오류: {message}' },
  'cli.failed': { en: 'The command could not be completed.', ko: '명령을 처리하지 못했습니다.' },
  'cli.duplicateOption': { en: 'An option may be given only once.', ko: '같은 옵션을 여러 번 지정할 수 없습니다.' },
  'cli.badOption': { en: 'Unknown option or missing option value: {option}', ko: '옵션 또는 옵션 값이 올바르지 않습니다: {option}' },
  'cli.badCommand': { en: 'Unknown command, or an option this command does not take: {command}', ko: '명령 또는 옵션이 올바르지 않습니다: {command}' },
  'cli.badArguments': { en: 'Wrong number of arguments for this command.', ko: '명령의 인자가 올바르지 않습니다.' },
  'cli.maxBytes': { en: '--max-bytes must be an integer of at least 200.', ko: '--max-bytes 는 200 이상의 정수여야 합니다.' },
  'cli.byWithContent': { en: '--by points to an existing record, so it cannot be combined with new content.', ko: '--by는 이미 있는 기록을 가리키므로 새 내용과 함께 쓸 수 없습니다.' },
  'cli.similarHint': { en: 'If this replaces an older decision, link them with dm supersede --old <number> --by {by}.', ko: '바뀐 옛 결정이 있으면 dm supersede --old <번호> --by {by} 로 잇습니다.' },
  'cli.usage': {
    en: `dm <command> [--db FILE | --project ID] [--cwd DIR]

  add decision|correction|verification|failure|pending  --text TEXT [--quote TEXT] [--scope SCOPE] [--ref REF] [--agent claude|codex|opencode]
              decision, correction: [--replaces NUMBER] [--grade normal|critical|security|destructive]
              correction: --enforce FILE | --enforce doc FILE | --enforce none REASON
                          | --enforce-task ID --enforce-test FILE [--enforce-repo DIR]
              pending:    --command COMMAND [--pid PID] [--notify TEXT] [--job ID]
  search      <query> [--limit N] [--kind KIND] [--all]
  show        <number | correction:number>...
  supersede   --old NUMBER (--by NUMBER | --text TEXT [--quote TEXT] [--scope SCOPE])
  grade       <number> <grade> [--scope SCOPE]
  check       [--json]   find open checklist items that cite a replaced decision
  brief       [--max-bytes N]
  list-pending | close <id>
  project     print the project ID of the working directory`,
    ko: `dm <command> [--db FILE | --project ID] [--cwd DIR]

  add decision|correction|verification|failure|pending  --text 글 [--quote 원문] [--scope 범위] [--ref 근거] [--agent claude|codex|opencode]
              decision, correction: [--replaces 번호] [--grade normal|critical|security|destructive]
              correction: --enforce 파일 | --enforce doc 파일 | --enforce none 사유
                          | --enforce-task ID --enforce-test 파일 [--enforce-repo DIR]
              pending:    --command 명령 [--pid PID] [--notify 글] [--job ID]
  search      <질의> [--limit N] [--kind 종류] [--all]
  show        <번호 | correction:번호>...
  supersede   --old 번호 (--by 번호 | --text 글 [--quote 원문] [--scope 범위])
  grade       <번호> <등급> [--scope 범위]
  check       [--json]   대체된 결정을 아직 가리키는 열린 체크리스트 항목을 찾는다
  brief       [--max-bytes N]
  list-pending | close <id>
  project     작업 폴더의 프로젝트 식별자를 낸다`,
  },

  'kind.decision': { en: 'decision', ko: '결정' },
  'kind.correction': { en: 'correction', ko: '정정' },
  'grade.critical': { en: 'critical', ko: '치명' },
  'grade.security': { en: 'security', ko: '보안' },
  'grade.destructive': { en: 'destructive', ko: '파괴' },
  'grade.repeat': { en: 'repeated violation', ko: '반복 위반' },
  'label.replaced': { en: 'The record to replace', ko: '대체할 기록' },
  'label.shown': { en: 'The record to show', ko: '볼 기록' },
  'label.graded': { en: 'The record to grade', ko: '등급을 바꿀 기록' },
  'label.query': { en: 'The search query', ko: '검색어' },
  'label.limit': { en: 'The result limit', ko: '검색 개수' },
  'label.text': { en: 'The text', ko: '내용' },
  'label.command': { en: 'The command', ko: '명령' },
  'label.pendingId': { en: 'The pending ID', ko: '대기 ID' },

  'store.secret': { en: 'Not recorded: the text contains something that looks like a secret (high-entropy).', ko: '비밀값처럼 보이는 문자열 때문에 기록하지 않았습니다 (high-entropy).' },
  'store.pathMissing': { en: 'Give a database path.', ko: 'DB 경로를 지정해 주세요.' },
  'store.pathUnc': { en: 'UNC paths are not supported.', ko: 'UNC 경로는 사용할 수 없습니다.' },
  'store.pathRelative': { en: 'The database path must be absolute.', ko: 'DB 경로는 절대 경로여야 합니다.' },
  'store.project': { en: 'The project name is not valid.', ko: '프로젝트 이름이 올바르지 않습니다.' },
  'store.required': { en: '{label} is required.', ko: '{label}을 입력해 주세요.' },
  'store.grade': { en: 'The grade must be one of {grades}.', ko: '등급은 {grades} 가운데 하나여야 합니다.' },
  'store.positive': { en: '{label} must be a positive integer.', ko: '{label}은 양의 정수여야 합니다.' },
  'store.target': { en: '{label} must be a decision number or correction:<number>.', ko: '{label}은 결정 번호나 correction:<번호>로 지정해 주세요.' },
  'store.searchKind': { en: 'The search kind is not valid.', ko: '검색 종류가 올바르지 않습니다.' },
  'store.recordKind': { en: 'The record kind is not valid.', ko: '기록 종류가 올바르지 않습니다.' },
  'store.agent': { en: 'The agent is not valid.', ko: '에이전트가 올바르지 않습니다.' },
  'store.inactive.replaced': { en: 'There is no active {kind} to replace.', ko: '대체할 활성 {kind}이 없습니다.' },
  'store.inactive.replacing': { en: 'There is no active {kind} to replace it with.', ko: '대체한 활성 {kind}이 없습니다.' },
  'store.inactive.graded': { en: 'There is no active {kind} to grade.', ko: '등급을 바꿀 활성 {kind}이 없습니다.' },
  'store.cannotReplace': { en: 'Only a decision or a correction can replace another record.', ko: '결정과 정정만 다른 기록을 대체할 수 있습니다.' },
  'store.sameRecord': { en: 'A record cannot replace itself.', ko: '같은 기록으로 대체할 수 없습니다.' },
  'store.noPending': { en: 'There is no open pending item with that ID.', ko: '열린 대기 항목이 없습니다.' },
  'schema.copy': { en: 'Stopped: could not copy the decision database before changing it ({copy}): {reason}', ko: '결정 DB 를 바꾸기 전 사본을 만들지 못해 멈췄습니다({copy}): {reason}' },

  'enforce.fileMissing': { en: '--{option} needs a file.', ko: '--{option}에 파일을 지정해 주세요.' },
  'enforce.notRegular': { en: '--{option} needs an existing regular file.', ko: '--{option}에는 존재하는 일반 파일을 지정해 주세요.' },
  'enforce.noRepo': { en: 'No repository found for --enforce-task. Give --enforce-repo.', ko: '--enforce-task의 저장소를 찾을 수 없습니다. --enforce-repo를 지정해 주세요.' },
  'enforce.testOutside': { en: '--enforce-test needs a test file inside the repository.', ko: '--enforce-test에는 저장소 안의 시험 파일을 지정해 주세요.' },
  'enforce.ledger': { en: 'The task ledger for --enforce-task cannot be read.', ko: '--enforce-task의 과제 원장을 읽을 수 없습니다.' },
  'enforce.taskClosed': { en: '--enforce-task needs an open task.', ko: '--enforce-task에는 열린 과제를 지정해 주세요.' },
  'enforce.testUnused': { en: 'The check and gate of the task do not run the --enforce-test file.', ko: '--enforce-test 파일을 과제의 check 또는 gate에서 찾을 수 없습니다.' },
  'enforce.exactlyOne': { en: 'Give exactly one of --enforce and --enforce-task.', ko: '--enforce와 --enforce-task 중 하나만 지정해 주세요.' },
  'enforce.needsTask': { en: '--enforce-test and --enforce-repo go together with --enforce-task.', ko: '--enforce-test와 --enforce-repo는 --enforce-task와 함께 지정해 주세요.' },
  'enforce.reason': { en: '--enforce none needs a reason.', ko: '--enforce none에 사유를 지정해 주세요.' },
  'enforce.device': { en: 'The --enforce file must be a script, an executable or a hook file.', ko: '--enforce에 지정한 파일은 장치 파일 형식이어야 합니다.' },

  'check.missingHeading': { en: '## Missing enforcement files', ko: '## 없어진 장치' },
  'check.missingFile': { en: '- correction #{id}: linked file is missing {file}', ko: '- 정정 #{id}: 연결한 파일이 없음 {file}' },
  'check.heading': { en: '## Decision conflicts', ko: '## 결정 충돌' },
  'check.byDecision': { en: '- {item}: dm #{decision} was replaced by #{id}. Update the item to the latest decision and change it to dm: {id}.', ko: '- {item}: dm #{decision} 은 #{id} 로 대체됨. 최신 결정에 맞춰 항목을 고치고 dm: {id} 로 바꾸십시오.' },
  'check.byCorrection': { en: '- {item}: dm #{decision} was replaced by correction #{id}. Update the item to match and remove the old number.', ko: '- {item}: dm #{decision} 은 정정 #{id} 로 대체됨. 정정에 맞춰 항목을 고치고 옛 번호를 지우십시오.' },
  'check.invalid': { en: '- {item}: dm #{decision} does not exist. Fix the number.', ko: '- {item}: dm #{decision} 은 없는 결정 번호입니다. 번호를 고치십시오.' },
  'check.more': { en: '- {count} more: see dm check', ko: '- 외 {count}건: dm check 로 확인' },

  'brief.heading': { en: '## Decision memory (decision-memory)', ko: '## 결정 기억 (decision-memory)' },
  'brief.pending': { en: '### Pending', ko: '### 대기 중' },
  'brief.pendingNotify': { en: 'notify', ko: '알림' },
  'brief.pendingMore': { en: '- {count} more: see list-pending', ko: '- 외 {count}건: list-pending 으로 전체 확인' },
  'brief.corrections': { en: '### Recent corrections', ko: '### 최근 정정' },
  'brief.decisions': { en: '### Decisions already made', ko: '### 이미 정한 결정' },
  'brief.search': { en: 'Search: node "{dm}" search "<query>" (full text by number: show <number>)', ko: '검색: node "{dm}" search "<질의>" (번호로 전문 보기: show <번호>)' },
  'brief.total': { en: 'Showing {shown} of {total} (decisions: {decisions}, corrections: {corrections})', ko: '총 {total}건(결정 {decisions}·정정 {corrections}) 중 {shown}건 표시' },

  'guide.agent': { en: 'Unknown agent.', ko: '알 수 없는 agent입니다.' },
  'guide.marker': { en: 'The marker block is not closed.', ko: '표지 블록이 완성되지 않았습니다.' },
  'guide.option': { en: 'The options are not valid.', ko: '옵션이 올바르지 않습니다.' },
  'guide.command': { en: 'The command is not valid.', ko: '명령이 올바르지 않습니다.' },
  'guide.noPath': { en: 'No path was given.', ko: '경로가 없습니다.' },
  'guide.notFile': { en: 'Give the path of a file.', ko: '파일 경로를 지정해 주세요.' },
  'guide.noCli': { en: 'The CLI file does not exist.', ko: 'CLI 파일이 없습니다.' },
  'guide.codex': {
    en: 'Round workers (DUALTRACK_CODEX=1) do not record; they only read with search. The main agent records. To share one database, DOTSKILLS_HOME (default ~/.dotskills) or DM_DB must match.',
    ko: '회차 작업자(DUALTRACK_CODEX=1)는 기록하지 않고 search로 읽기만 합니다. 주 에이전트가 기록합니다. 같은 DB를 쓰려면 DOTSKILLS_HOME(기본 ~/.dotskills) 또는 DM_DB가 같아야 합니다.',
  },
  'guide.opencode': {
    en: 'Related decisions are attached to prompts automatically. Use `search` when you need more. Record with the same CLI.',
    ko: '관련 결정은 프롬프트에 자동으로 붙습니다. 더 필요하면 `search` 로 찾습니다. 기록은 같은 CLI를 사용합니다.',
  },
  'guide.claude': { en: 'The Stop hook blocks a turn in which a decision or correction was stated but not recorded.', ko: '결정·정정을 말한 턴에 기록이 없으면 Stop 훅이 막습니다.' },
  'guide.body': {
    en: `Decision memory CLI: {cli}
To record a decision:
node "{cli}" add decision --text "<decision>" --quote "<original words>" --scope <scope>
Without --project, the record goes to the project database of the git repository (worktrees included) that holds the working directory. The working directory must be inside the repository.
add correction needs --enforce <enforcement file>, or --enforce-task <id> --enforce-test <test file>. Name the repository of the task with --enforce-repo <dir>.
To rely on a document or a reason instead, use --enforce doc "<document path>" or --enforce none "<reason>".
add verification and add failure use the same CLI.
add pending takes --text and --command, and optionally --pid and --notify.
Replace an old decision with add --replaces <number> or with supersede. check finds outdated numbers.
list-pending shows pending items and close closes them. search finds records.
Put the user's own words in --quote unchanged. Never write secrets (keys, tokens, connection strings). If a record is refused, remove the value and write it again.
{extra}`,
    ko: `결정 기억 CLI: {cli}
결정 기록 틀:
node "{cli}" add decision --text "<결정>" --quote "<원문>" --scope <범위>
--project 를 생략하면 작업 폴더의 git 저장소(워크트리 포함)에 해당하는 프로젝트 DB 에 기록됩니다. 작업 폴더가 저장소 안이어야 합니다.
add correction에는 --enforce <장치 파일> 또는 --enforce-task <id> --enforce-test <시험 파일>이 필요합니다. 과제 저장소는 --enforce-repo <폴더>로 지정합니다.
문서나 사유를 근거로 남기려면 --enforce doc "<문서 경로>" 또는 --enforce none "<사유>"를 쓰세요.
add verification과 add failure도 같은 CLI를 씁니다.
add pending에는 --text와 --command를 쓰고 필요하면 --pid, --notify를 지정합니다.
옛 결정은 add의 --replaces <번호>나 supersede로 대체합니다. check로 낡은 번호를 찾습니다.
대기는 list-pending으로 보고 close로 닫습니다. 기록은 search로 찾습니다.
사용자 원문은 --quote에 그대로 넣습니다. 비밀값(키·토큰·접속 문자열)은 쓰지 않습니다. 기록이 거부되면 값을 빼고 다시 씁니다.
{extra}`,
  },

  'import.noFile': { en: 'Give a file.', ko: '파일을 지정해 주세요.' },
  'import.dbWithRoute': { en: '--db and --route cannot be used together.', ko: '--db 와 --route 는 함께 쓸 수 없습니다.' },
  'import.envWithRoute': { en: '--route cannot be used while DM_DB is set. Unset DM_DB or drop --route.', ko: 'DM_DB 가 설정되어 있으면 --route 를 쓸 수 없습니다. DM_DB 를 해제하거나 --route 를 빼 주세요.' },
  'import.routeForm': { en: '--route must look like <scope>=<project-id>.', ko: '--route 는 <scope>=<project-id> 형식이어야 합니다.' },
  'import.routeTwice': { en: 'The same scope cannot be routed twice.', ko: '같은 scope 를 여러 번 지정할 수 없습니다.' },
  'import.failed': { en: 'The import could not be completed.', ko: '가져오기를 처리하지 못했습니다.' },
  'maintain.date': { en: 'The date is not valid.', ko: '날짜가 올바르지 않습니다.' },
  'maintain.statePath': { en: 'The state file path is not valid.', ko: '상태 파일 경로가 올바르지 않습니다.' },
  'backup.pathMissing': { en: 'Path is required', ko: '경로를 지정해 주세요' },
  'backup.pathUnc': { en: 'UNC path is not allowed', ko: 'UNC 경로는 사용할 수 없습니다' },
  'backup.pathRelative': { en: 'Absolute path is required', ko: '절대 경로여야 합니다' },
  'backup.date': { en: 'Invalid date', ko: '날짜가 올바르지 않습니다' },
  'backup.keep': { en: 'keep must be a positive integer', ko: 'keep 은 양의 정수여야 합니다' },
  'backup.noSource': { en: 'Source database is missing', ko: '원본 DB 가 없습니다' },
  'backup.verify': { en: 'Backup verification failed: {reason}', ko: '사본 검증에 실패했습니다: {reason}' },
  'backup.exists': { en: 'Destination already exists', ko: '대상 파일이 이미 있습니다' },
  'backup.changed': { en: 'Backup changed during restore', ko: '복원하는 동안 사본이 바뀌었습니다' },
  'backup.missingValue': { en: 'Missing value for {option}', ko: '값이 없습니다: {option}' },
  'backup.unknownOption': { en: 'Unknown option: {option}', ko: '알 수 없는 옵션: {option}' },
  'backup.unknownCommand': { en: 'Unknown command', ko: '알 수 없는 명령' },
  'backup.runUsage': { en: 'run requires --db', ko: 'run 에는 --db 가 필요합니다' },
  'backup.listUsage': { en: 'list requires --dest and --name', ko: 'list 에는 --dest 와 --name 이 필요합니다' },
  'backup.verifyUsage': { en: 'verify requires a backup file', ko: 'verify 에는 사본 파일이 필요합니다' },
  'backup.restoreUsage': { en: 'restore requires a backup file and --to', ko: 'restore 에는 사본 파일과 --to 가 필요합니다' },
  'backup.denied': { en: 'Backup storage is not allowed under {root} (backupDenyRoots in state/local.json).', ko: '{root} 아래에는 사본을 둘 수 없습니다 (보관 금지 정책: state/local.json 의 backupDenyRoots)' },
};

export const t = createTranslator(MESSAGES);

/** 사람이 고칠 수 있는 오류. CLI 는 이 오류의 글만 보이고, 나머지는 "처리하지 못했습니다" 로 줄인다. */
export class DmError extends Error {
  constructor(key, params, { code, usage = false } = {}) {
    super(t(key, params));
    if (code) this.code = code;
    /** 명령을 잘못 쓴 것이면 참. 종료 코드가 1 이 아니라 2 다. */
    this.usage = usage;
  }
}
