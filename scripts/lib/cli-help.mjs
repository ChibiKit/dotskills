/** cli-help — `dotskills <명령> --help` 의 글. 키는 명령 이름이고, hub 의 묶음은 "hub spec" 처럼 적는다. 언어는 cli-i18n 의 규칙(영어 기본)을 따른다. */
import { createTranslator } from "./cli-i18n.mjs";

export const HELP = {
  install: {
    en: `dotskills install [--with a,b] [--without c] [--host claude] [--dry-run] [--force]

  Installs the enabled plugins, hooks and the native engine for the agents found on this computer.

  --with a,b      also enable these plugins for this run
  --without c     leave these plugins out of this run
  --host NAME     install only for claude, codex, antigravity, opencode or grok
  --dry-run       show what would change and write nothing
  --force         overwrite files that are newer than this copy
  --skip-gortex-download, --prune-project-rules
  --restore-prev-engine --reason TEXT   go back to the previous engine`,
    ko: `dotskills install [--with a,b] [--without c] [--host claude] [--dry-run] [--force]

  켠 플러그인과 훅, 네이티브 엔진을 이 PC 에서 찾은 에이전트에 설치한다.

  --with a,b      이번 실행에만 이 플러그인도 켠다
  --without c     이번 실행에만 이 플러그인을 뺀다
  --host NAME     claude, codex, antigravity, opencode, grok 가운데 그 호스트에만 설치한다
  --dry-run       무엇을 바꿀지만 보이고 쓰지 않는다
  --force         이 사본보다 새 파일도 덮어쓴다
  --skip-gortex-download, --prune-project-rules
  --restore-prev-engine --reason TEXT   이전 엔진으로 되돌린다`,
  },
  uninstall: {
    en: `dotskills uninstall [--dry-run] [--purge-data]

  Removes only the files and registrations that the installer placed.

  --dry-run       show what would be removed and write nothing
  --purge-data    also delete the data folder (decisions, work log, settings)`,
    ko: `dotskills uninstall [--dry-run] [--purge-data]

  설치기가 놓은 파일과 등록만 지운다.

  --dry-run       무엇을 지울지만 보이고 쓰지 않는다
  --purge-data    데이터 폴더(결정 기록·업무일지·설정)도 지운다`,
  },
  doctor: {
    en: `dotskills doctor     [--json] [--discover | --instructions]

  Checks the settings, hosts, engine, installed files, hooks and plugins. Exits with 1 if a check fails.

  --json          print the result as JSON
  --discover      search this computer again for hosts and repositories
  --instructions  check only the global instruction files and write nothing`,
    ko: `dotskills doctor     [--json] [--discover | --instructions]

  설정·호스트·엔진·설치한 파일·훅·플러그인을 점검한다. 실패한 점검이 있으면 1 로 끝난다.

  --json          결과를 JSON 으로 낸다
  --discover      이 PC 의 호스트와 저장소를 다시 찾는다
  --instructions  전역 지시 파일만 점검하고 아무것도 쓰지 않는다`,
  },
  instructions: {
    en: `dotskills instructions  [--dry-run] [--only R1,R2]   preview the cleanup of the global instruction files
             --apply --only R1,R2 --plan HASH | --restore ID`,
    ko: `dotskills instructions  [--dry-run] [--only R1,R2]   전역 지시 파일의 정리를 미리 본다
             --apply --only R1,R2 --plan HASH | --restore ID`,
  },
  map: {
    en: `dotskills map <command>

  index       [--root DIR] [--db FILE]   index the modules
  query       <keywords...> [--root DIR] [--db FILE] [--limit N] [--json] [--with-guide]
  check       [--root DIR] [--recursive] [--strict]   compare MODULE_MAP.md with the files on disk`,
    ko: `dotskills map <command>

  index       [--root DIR] [--db FILE]   모듈을 색인한다
  query       <keywords...> [--root DIR] [--db FILE] [--limit N] [--json] [--with-guide]
  check       [--root DIR] [--recursive] [--strict]   MODULE_MAP.md 를 디스크의 파일과 맞춰 본다`,
  },
  worker: {
    en: `dotskills worker config --host HOST --profile full|isolated|minimal [--server NAME]... [--skill PATH]... [--guards FILE]

  Prints the launch plan of a worker as JSON and starts nothing.

  --host NAME     claude, codex, antigravity, opencode or grok
  --profile NAME  full, isolated or minimal
  --server NAME   a Codex MCP server to turn off; repeat for each
  --skill PATH    a Codex skill to turn off; repeat for each
  --guards FILE   JSON that maps every required guard to its command`,
    ko: `dotskills worker config --host HOST --profile full|isolated|minimal [--server NAME]... [--skill PATH]... [--guards FILE]

  작업자를 띄울 계획을 JSON 으로 보이고 아무것도 실행하지 않는다.

  --host NAME     claude, codex, antigravity, opencode, grok
  --profile NAME  full, isolated, minimal
  --server NAME   끌 Codex MCP 서버. 여러 번 적을 수 있다
  --skill PATH    끌 Codex 스킬. 여러 번 적을 수 있다
  --guards FILE   필수 가드마다 명령을 적은 JSON`,
  },
  hub: {
    en: `dotskills hub <command> [--root DIR | --db FILE] [--json]

  init        create the hub database
  next        [--srpt] [--spec ID] [--claim --agent NAME]   show or claim the next ready issue
  recall      --query TEXT [--top N]   search the hub, JOURNAL.md and decision memory
  pregate     --issue ID [--repo DIR] [--base SHA]   check ownership and leaks, then run the verification command of a trusted issue
  spec        create, propose, revise and approve specs    (dotskills hub spec --help)
  issue       create and move issues                       (dotskills hub issue --help)
  claim       --issue ID --agent NAME [--owns PATHS] [--reads PATHS] [--release]
  stamp       --issue ID --stage R1Pass|R1Fail|R2Pass|R2Fail|DoneProof --sha SHA --test-cmd CMD --test-summary TEXT --reviewer MODEL
              [--author MODEL] [--verdict pass|fail] [--artifact-sha256 HASH] [--notes TEXT] [--brief-hash HASH]
  artifact    list [--issue ID] [--spec ID] | add --file FILE --title TEXT [--mime TYPE] [--issue ID] [--spec ID]
  brief       [ISSUE | --agent NAME] [--format compact|json] [--budget-tokens N] [--context-window N] [--budget-ratio R] [--strict-budget]
  brief       --issue ID --delta [--since SEQ] [--with-recall]   show only what changed
  checkpoint  [ISSUE] --auto | --note TEXT [--agent NAME]
  guard-check [--json]   used by the hooks: judge the tool call given as JSON on standard input. Exits 2 when it is refused
  event       --agent NAME --kind KIND --summary TEXT [--issue ID] [--spec ID] [--payload JSON]
  import-linear  --file FILE [--spec ID] [--verify]
  serve       [--port N] [--open | --no-open]   open the web UI, reachable from this computer only

  The blocks of a spec are described in dotskills hub node --help.`,
    ko: `dotskills hub <command> [--root DIR | --db FILE] [--json]

  init        허브 DB 를 만든다
  next        [--srpt] [--spec ID] [--claim --agent NAME]   바로 시작할 수 있는 다음 이슈를 보거나 맡는다
  recall      --query TEXT [--top N]   허브·JOURNAL.md·결정 기억에서 찾는다
  pregate     --issue ID [--repo DIR] [--base SHA]   소유권과 유출을 보고, 믿는 이슈의 검증 명령을 실행한다
  spec        기획서를 만들고, 제안하고, 고치고, 승인한다    (dotskills hub spec --help)
  issue       이슈를 만들고 옮긴다                           (dotskills hub issue --help)
  claim       --issue ID --agent NAME [--owns PATHS] [--reads PATHS] [--release]
  stamp       --issue ID --stage R1Pass|R1Fail|R2Pass|R2Fail|DoneProof --sha SHA --test-cmd CMD --test-summary TEXT --reviewer MODEL
              [--author MODEL] [--verdict pass|fail] [--artifact-sha256 HASH] [--notes TEXT] [--brief-hash HASH]
  artifact    list [--issue ID] [--spec ID] | add --file FILE --title TEXT [--mime TYPE] [--issue ID] [--spec ID]
  brief       [ISSUE | --agent NAME] [--format compact|json] [--budget-tokens N] [--context-window N] [--budget-ratio R] [--strict-budget]
  brief       --issue ID --delta [--since SEQ] [--with-recall]   바뀐 것만 본다
  checkpoint  [ISSUE] --auto | --note TEXT [--agent NAME]
  guard-check [--json]   훅이 쓴다. 표준 입력의 JSON 으로 받은 도구 호출을 판정하고, 거절이면 2 로 끝난다
  event       --agent NAME --kind KIND --summary TEXT [--issue ID] [--spec ID] [--payload JSON]
  import-linear  --file FILE [--spec ID] [--verify]
  serve       [--port N] [--open | --no-open]   이 PC 에서만 열리는 웹 화면을 띄운다

  기획서의 블록은 dotskills hub node --help 에서 설명한다.`,
  },
  "hub spec": {
    en: `dotskills hub spec <command> [--root DIR | --db FILE] [--json]

  list        list every spec
  show        SPEC
  create      --title TEXT --north-star TEXT [--created-by NAME]
  propose     --title TEXT --north-star TEXT [--nodes-json JSON|FILE] [--add-node JSON|FILE] [--force-new] [--semantic]
  revise      SPEC --note TEXT [--title TEXT] [--north-star TEXT] [--nodes-json JSON|FILE] [--add-node JSON|FILE]
  approve     SPEC [--note TEXT]
  add-node    SPEC --kind KIND --title TEXT --body TEXT [--priority P] [--position N] [--checked] [--immutable]
  conflicts   [--spec SPEC] [--status STATUS]
  resolve-conflict  CONFLICT --action supersede|keep-existing|amend --note TEXT [--amended-text TEXT]

  --base-version N, --base-nodes JSON|FILE   for revise, approve and add-node: fail when the spec changed after you read it`,
    ko: `dotskills hub spec <command> [--root DIR | --db FILE] [--json]

  list        기획서를 모두 본다
  show        SPEC
  create      --title TEXT --north-star TEXT [--created-by NAME]
  propose     --title TEXT --north-star TEXT [--nodes-json JSON|FILE] [--add-node JSON|FILE] [--force-new] [--semantic]
  revise      SPEC --note TEXT [--title TEXT] [--north-star TEXT] [--nodes-json JSON|FILE] [--add-node JSON|FILE]
  approve     SPEC [--note TEXT]
  add-node    SPEC --kind KIND --title TEXT --body TEXT [--priority P] [--position N] [--checked] [--immutable]
  conflicts   [--spec SPEC] [--status STATUS]
  resolve-conflict  CONFLICT --action supersede|keep-existing|amend --note TEXT [--amended-text TEXT]

  --base-version N, --base-nodes JSON|FILE   revise, approve, add-node 에 쓴다. 읽은 뒤에 기획서가 바뀌었으면 실패한다`,
  },
  "hub issue": {
    en: `dotskills hub issue <command> [--root DIR | --db FILE] [--json]

  list        [--status STATUS] [--spec SPEC]   list issues
  show        ISSUE
  create      --title TEXT --goal TEXT [--spec SPEC] [--parent ISSUE] [--priority P] [--assignee NAME]
              [--owns PATHS] [--reads PATHS] [--needs ISSUES] [--fails LIST] [--verify-cmd CMD]
  move        ISSUE --to STATUS [--brief-hash HASH]
  link-spec   ISSUE --spec SPEC --brief-hash HASH
  set-owns    ISSUE --owns PATHS --brief-hash HASH
  add-constraint  ISSUE --title TEXT --body TEXT`,
    ko: `dotskills hub issue <command> [--root DIR | --db FILE] [--json]

  list        [--status STATUS] [--spec SPEC]   이슈를 본다
  show        ISSUE
  create      --title TEXT --goal TEXT [--spec SPEC] [--parent ISSUE] [--priority P] [--assignee NAME]
              [--owns PATHS] [--reads PATHS] [--needs ISSUES] [--fails LIST] [--verify-cmd CMD]
  move        ISSUE --to STATUS [--brief-hash HASH]
  link-spec   ISSUE --spec SPEC --brief-hash HASH
  set-owns    ISSUE --owns PATHS --brief-hash HASH
  add-constraint  ISSUE --title TEXT --body TEXT`,
  },
  "hub node": {
    en: `Nodes are the blocks of a spec. There is no "dotskills hub node" command; use these:

  dotskills hub spec show SPEC               show a spec and its nodes
  dotskills hub spec add-node SPEC --kind KIND --title TEXT --body TEXT [--priority P] [--position N] [--checked] [--immutable]
  dotskills hub spec propose|revise ... --nodes-json JSON|FILE --add-node JSON|FILE
  dotskills hub issue add-constraint ISSUE --title TEXT --body TEXT

  KIND          Goal, Requirement, Invariant, AcceptanceCheck, NonGoal, Constraint or Decision
  --priority    p0, p1, normal or low
  --immutable   the node can no longer be edited`,
    ko: `노드는 기획서를 이루는 블록이다. "dotskills hub node" 라는 명령은 없고 다음을 쓴다:

  dotskills hub spec show SPEC               기획서와 그 노드를 본다
  dotskills hub spec add-node SPEC --kind KIND --title TEXT --body TEXT [--priority P] [--position N] [--checked] [--immutable]
  dotskills hub spec propose|revise ... --nodes-json JSON|FILE --add-node JSON|FILE
  dotskills hub issue add-constraint ISSUE --title TEXT --body TEXT

  KIND          Goal, Requirement, Invariant, AcceptanceCheck, NonGoal, Constraint, Decision
  --priority    p0, p1, normal, low
  --immutable   더는 고칠 수 없는 노드로 만든다`,
  },
  context: {
    en: `dotskills context <command>

  search      <query> [--run ID] [--limit N] [--json]   search the stored command output
  stats       [--json]
  prune       [--max-age-hours N] [--json]   delete old runs
  hook        [--host NAME]   called by the agents; reads the event from standard input`,
    ko: `dotskills context <command>

  search      <query> [--run ID] [--limit N] [--json]   저장한 명령 출력을 찾는다
  stats       [--json]
  prune       [--max-age-hours N] [--json]   오래된 실행을 지운다
  hook        [--host NAME]   에이전트가 부른다. 표준 입력에서 이벤트를 읽는다`,
  },
  "tmp-clean": {
    en: `dotskills tmp-clean [--dry-run] [--json] [--auto] [--root DIR]... [--prefix TEXT]... [--protect DIR]... [--days N] [--config FILE] [--now TIME]
dotskills tmp-clean --list-prefixes | --list-protected | --check-protect DIR

  Deletes old temporary folders left by agents and tests.

  --dry-run       show what would be deleted and delete nothing
  --days N        delete only folders older than N days
  --protect DIR   never delete this folder`,
    ko: `dotskills tmp-clean [--dry-run] [--json] [--auto] [--root DIR]... [--prefix TEXT]... [--protect DIR]... [--days N] [--config FILE] [--now TIME]
dotskills tmp-clean --list-prefixes | --list-protected | --check-protect DIR

  에이전트와 시험이 남긴 오래된 임시 폴더를 지운다.

  --dry-run       무엇을 지울지만 보이고 지우지 않는다
  --days N        N 일보다 오래된 폴더만 지운다
  --protect DIR   이 폴더는 지우지 않는다`,
  },
  guide: {
    en: `dotskills guide init | check [--root DIR]

  init        create a GUIDE.md template
  check       check the sections and size of GUIDE.md and look for private data`,
    ko: `dotskills guide init | check [--root DIR]

  init        GUIDE.md 틀을 만든다
  check       GUIDE.md 의 절과 크기를 확인하고 비공개 정보를 찾는다`,
  },
  "eval-gate": {
    en: `dotskills eval-gate [--base REF] [--head REF] [--dry-run] [--json]

  Runs the evaluation tests of the areas changed between two git revisions.`,
    ko: `dotskills eval-gate [--base REF] [--head REF] [--dry-run] [--json]

  두 git 시점 사이에 바뀐 영역의 평가 시험을 실행한다.`,
  },
  "test-affected": {
    en: `dotskills test-affected [--base REF] [--head REF] [--root DIR] [--explain] [--json]

  Shows which tests a change needs and runs nothing. Selects every test when it cannot be sure.`,
    ko: `dotskills test-affected [--base REF] [--head REF] [--root DIR] [--explain] [--json]

  바뀐 것에 필요한 시험만 보여 주고 실행하지는 않는다. 확신할 수 없으면 전체를 고른다.`,
  },
  enable: {
    en: "dotskills enable <plugin>\n\n  Turns a plugin on in the settings. Run dotskills install to apply it.",
    ko: "dotskills enable <plugin>\n\n  플러그인을 켠다고 설정에 적는다. dotskills install 을 실행하면 적용된다.",
  },
  disable: {
    en: "dotskills disable <plugin>\n\n  Turns a plugin off and removes its files and registrations.",
    ko: "dotskills disable <plugin>\n\n  플러그인을 끄고 그 파일과 등록을 지운다.",
  },
  migrate: {
    en: "dotskills migrate [--dry-run | --apply | --rollback ID] [--json]\n\n  Moves settings and state from an older version. Writes nothing without --apply.",
    ko: "dotskills migrate [--dry-run | --apply | --rollback ID] [--json]\n\n  옛 판의 설정과 상태를 옮긴다. --apply 가 없으면 아무것도 쓰지 않는다.",
  },
  "hook-mode": {
    en: "dotskills hook-mode [js | rust]\n\n  Shows or changes what handles the decision hooks. js returns to the JavaScript bridge at once.",
    ko: "dotskills hook-mode [js | rust]\n\n  결정 훅을 처리하는 쪽을 보이거나 바꾼다. js 는 곧바로 JS 다리로 되돌린다.",
  },
};

const text = createTranslator(HELP);

/** 묶음의 도움말이 있으면 그것을, 없으면 명령의 도움말을 준다. */
export const helpFor = (command, [topic] = []) => text(Object.hasOwn(HELP, `${command} ${topic}`) ? `${command} ${topic}` : command);
