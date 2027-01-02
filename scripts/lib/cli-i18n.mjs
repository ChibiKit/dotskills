/**
 * cli-i18n — `dotskills` 명령이 사람에게 보이는 글의 목록. 기본은 영어이고, DOTSKILLS_LANG 이나 시스템 로케일이 한국어면 한국어다.
 * 언어를 고르는 규칙은 따로 설치되는 decision-memory 에 한 벌만 두고 여기서 가져온다. 언어를 더하려면 그 LANGS 와 아래 항목마다 글을 더한다.
 */
import { createTranslator, resolveLang } from "../../plugins/decision-memory/lib/locale.mjs";

export { createTranslator, incompleteKeys, LANGS, resolveLang, wantsHelp } from "../../plugins/decision-memory/lib/locale.mjs";

export const MESSAGES = {
  "cli.usage": {
    en: `dotskills <command>

  install    [--with a,b] [--without c] [--host claude] [--dry-run]
  map        index | query <keywords...> [--root DIR] [--db FILE] [--with-guide]
             check [--recursive] [--strict] [--root DIR]
  worker     config --host HOST --profile full|isolated|minimal [--server NAME] [--skill PATH] [--guards FILE]
  hub        init | next | recall | pregate | spec | issue | claim | stamp | artifact | brief | checkpoint | event | import-linear [--root DIR]
             serve [--port N] [--no-open]   open the web UI, reachable from this computer only
  context    search | stats | prune   stored command output
  tmp-clean  [--dry-run] [--days N]   delete old temporary folders
  dm         add | search | show | supersede | check | brief   decision memory
  guide      init | check [--root DIR]
  eval-gate  [--base REF] [--head REF] [--dry-run] [--json]
  test-affected  [--base REF] [--head REF] [--root DIR] [--explain] [--json]
             only shows which tests to run; selects every test when it cannot be sure
  enable     <plugin>
  disable    <plugin>
  doctor     [--json] [--discover | --instructions]
  instructions  [--dry-run] [--only R1,R2]   preview the cleanup of the global instruction files
             --apply --only R1,R2 --plan HASH | --restore ID
  uninstall  [--dry-run] [--purge-data]
  migrate    [--dry-run | --apply | --rollback <id>] [--json]
  hook-mode  [js | rust]   js returns the decision hooks to the JavaScript bridge at once
  --version

  Run dotskills <command> --help for details. Set DOTSKILLS_LANG to en or ko to choose the language.`,
    ko: `dotskills <command>

  install    [--with a,b] [--without c] [--host claude] [--dry-run]
  map        index | query <keywords...> [--root DIR] [--db FILE] [--with-guide]
             check [--recursive] [--strict] [--root DIR]
  worker     config --host HOST --profile full|isolated|minimal [--server NAME] [--skill PATH] [--guards FILE]
  hub        init | next | recall | pregate | spec | issue | claim | stamp | artifact | brief | checkpoint | event | import-linear [--root DIR]
             serve [--port N] [--no-open]   이 PC 에서만 열리는 웹 화면을 띄운다
  context    search | stats | prune   저장한 명령 출력
  tmp-clean  [--dry-run] [--days N]   오래된 임시 폴더를 지운다
  dm         add | search | show | supersede | check | brief   결정 기억
  guide      init | check [--root DIR]
  eval-gate  [--base REF] [--head REF] [--dry-run] [--json]
  test-affected  [--base REF] [--head REF] [--root DIR] [--explain] [--json]
             고를 시험만 보여 준다. 확신할 수 없으면 전체를 고른다
  enable     <plugin>
  disable    <plugin>
  doctor     [--json] [--discover | --instructions]
  instructions  [--dry-run] [--only R1,R2]   전역 지시 파일의 정리를 미리 본다
             --apply --only R1,R2 --plan HASH | --restore ID
  uninstall  [--dry-run] [--purge-data]
  migrate    [--dry-run | --apply | --rollback <id>] [--json]
  hook-mode  [js | rust]   js 는 결정 훅을 곧바로 JS 다리로 되돌린다
  --version

  명령마다 자세한 것은 dotskills <command> --help 로 본다. 언어는 DOTSKILLS_LANG 에 en 이나 ko 를 적어 고른다.`,
  },
  "cli.unknownCommand": { en: "Unknown command: {command}", ko: "알 수 없는 명령: {command}" },

  "args.unknownOption": { en: "Unknown option: {option}", ko: "알 수 없는 옵션: {option}" },
  "args.unknownArgument": { en: "Unknown argument: {names}", ko: "알 수 없는 인자: {names}" },
  "args.oneName": { en: "Give exactly one name", ko: "이름 하나를 적어 주십시오" },
  "args.needsValue": { en: "{option} needs a value", ko: "{option} 에 값을 적어 주십시오" },
  "args.once": { en: "{option} may be given only once", ko: "{option} 은(는) 한 번만 적습니다" },
  "args.exclusive": { en: "{a} and {b} cannot be used together", ko: "{a} 와 {b} 는 함께 쓸 수 없습니다" },
  "args.action": { en: "dotskills {command} needs one of: {actions}", ko: "dotskills {command} 에는 다음 가운데 하나가 필요합니다: {actions}" },
  "args.revision": { en: "Provide one git revision per --base and --head.", ko: "--base 와 --head 에는 git 시점을 하나씩 적어 주십시오." },
  "args.revisionRoot": { en: "Provide one git revision per --base and --head, and a directory for --root.", ko: "--base 와 --head 에는 git 시점을 하나씩, --root 에는 폴더를 적어 주십시오." },

  "engine.missing": { en: "The native engine needed by dotskills {command} is not installed ({file}). Run dotskills install.", ko: "dotskills {command} 에 필요한 네이티브 엔진이 없습니다({file}). dotskills install 을 실행하십시오." },
  "engine.cannotRun": { en: "The native engine could not be run ({file}): {reason}. Run dotskills install to replace it.", ko: "네이티브 엔진을 실행하지 못했습니다({file}): {reason}. dotskills install 로 다시 놓으십시오." },

  "install.restoreUsage": { en: "Usage: --restore-prev-engine --reason <reason>", ko: "사용법: --restore-prev-engine --reason <이유>" },
  "install.badOption": { en: "Unknown or conflicting option: {option}", ko: "알 수 없거나 충돌하는 옵션: {option}" },
  "install.badConfig": { en: "Nothing was changed because the settings have problems:", ko: "설정에 문제가 있어 아무것도 바꾸지 않았습니다:" },
  "install.projectConfig": { en: "Also applying the project settings: {file}", ko: "프로젝트 설정을 함께 적용합니다: {file}" },
  "install.hosts": { en: "Hosts: {hosts}", ko: "호스트: {hosts}" },
  "install.noHosts": { en: "none found (choose with --host)", ko: "찾지 못함(--host 로 지정할 수 있습니다)" },
  "install.plugins": { en: "Plugins: {names}", ko: "플러그인: {names}" },
  "install.skippedPlugin": { en: "  skipped: {name} ({reason})", ko: "  건너뜀: {name} ({reason})" },
  "install.disabledCleanup": { en: "Cleaned up disabled plugins: files removed {files} · moved to the backup folder {moved} · settings {settings}", ko: "끈 플러그인 정리: 파일 {files}개, 보관 폴더로 옮긴 파일 {moved}개, 설정 {settings}곳" },
  "install.movedTo": { en: "  moved to: {dir}", ko: "  옮긴 곳: {dir}" },
  "install.droppedCleanup": { en: "Cleaned up local plugins taken out of the settings ({names}): files {files} · settings {settings}", ko: "설정에서 뺀 로컬 플러그인 정리({names}): 파일 {files}개, 설정 {settings}곳" },
  "install.retired": { en: "Note: {name} is no longer part of this repository. The installed copy was left in place. To keep using it, put the source in ~/.dotskills/local-plugins/{name} and list it under localPlugins.", ko: "알림: {name} 은(는) 이제 이 저장소에 없습니다. 설치본은 그대로 두었습니다. 계속 쓰려면 ~/.dotskills/local-plugins/{name} 에 원본을 두고 localPlugins 에 적으십시오." },
  "install.localSkipped": { en: "Skipping a local plugin: {line}", ko: "로컬 플러그인을 건너뜁니다: {line}" },
  "install.copied": { en: "Installed: files {written} · skipped because identical or specific to this computer {skipped}", ko: "설치: 파일 {written}개 · 동일하거나 기기별이라 건너뜀 {skipped}개" },
  "install.newer": { en: "Files skipped because the local copy is newer: {count} (overwrite with --force)", ko: "로컬이 더 새것이라 건너뛴 파일 {count}개 (덮어쓰려면 --force)" },
  "install.moreNotes": { en: "  … and {count} more", ko: "  … 외 {count}건" },
  "install.noCodex": { en: "Codex was not found, so its plugin update and hook trust are skipped.", ko: "Codex 를 찾지 못해 Codex 플러그인 갱신과 훅 신뢰를 건너뜁니다." },
  "install.codexHome": { en: "Codex home: {dir}", ko: "Codex 홈: {dir}" },
  "install.codexSynced": { en: "Codex {marketplace} plugins updated: {names}", ko: "Codex {marketplace} 플러그인 갱신: {names}" },
  "install.none": { en: "none", ko: "없음" },
  "install.warning": { en: "Warning: {line}", ko: "경고: {line}" },
  "install.trustFailed": { en: "Warning: the Codex hooks could not be trusted ({dir}). The installation continues.", ko: "경고: Codex 훅 신뢰에 실패했습니다({dir}). 설치는 계속합니다." },
  "install.trustOthers": { en: "Hooks from other marketplaces are not trusted. Trust them yourself with /hooks in Codex if you need them.", ko: "다른 마켓플레이스 훅은 신뢰하지 않습니다. 필요하면 Codex 에서 /hooks 로 직접 신뢰하십시오." },
  "install.protect": { en: "Protected paths for tmpclean: new {added} · total {total} ({file})", ko: "tmpclean 보호 경로 탐색: 신규 {added}개, 누적 {total}개 ({file})" },
  "install.notice": { en: "Note: {line}", ko: "알림: {line}" },
  "install.modelsSkipped": { en: "Skipped refreshing the jev model cache: {reasons}", ko: "jev 최신 모델 캐시 갱신 건너뜀: {reasons}" },
  "install.modelsDone": { en: "Refreshed the jev model cache", ko: "jev 최신 모델 캐시 갱신 완료" },
  "install.modelsFailed": { en: "Warning: the jev model cache could not be refreshed ({reason})", ko: "경고: jev 모델 캐시 갱신 실패 ({reason})" },
  "install.foreign": { en: "Files that were there before the installation are not recorded as ours: {count}. Uninstall leaves them in place.", ko: "설치 전부터 있던 파일 {count}개는 소유 목록에 적지 않습니다. uninstall 해도 파일은 남습니다." },
  "install.nextSession": { en: "The changes apply from the next session. Hooks are read when a session starts.", ko: "다음 세션부터 반영됩니다. 훅은 세션을 시작할 때 읽힙니다." },

  "uninstall.noManifest": { en: "there is no installation list, so this folder cannot be confirmed as belonging to dotskills", ko: "설치 목록이 없어 이 폴더가 dotskills 의 것인지 확인할 수 없습니다" },
  "uninstall.shared": { en: "installations in other homes use this folder too: {homes}", ko: "다른 홈의 설치본도 이 폴더를 씁니다: {homes}" },
  "uninstall.holdsFolders": { en: "it contains the home, temporary or working folder", ko: "홈·임시 폴더·작업 폴더를 품고 있습니다" },
  "uninstall.isRepository": { en: "it is a git repository", ko: "git 저장소입니다" },
  "uninstall.refused": { en: "The data was not deleted: {reason} ({dir})", ko: "데이터를 지우지 않습니다: {reason} ({dir})" },
  "uninstall.cacheLinked": { en: "The engine build cache is a link, so it was left alone: {dir}", ko: "엔진 빌드 캐시가 링크라 지우지 않습니다: {dir}" },
  "uninstall.cacheRemoved": { en: "Removed the engine build cache: {dir}", ko: "엔진 빌드 캐시를 지움: {dir}" },
  "uninstall.kept": { en: "Kept: decision records, work logs and settings in {dir} (delete them too with --purge-data)", ko: "남겨 둠: {dir} 의 결정 기록·업무일지·설정 (함께 지우려면 --purge-data)" },
  "uninstall.purged": { en: "Deleted the data folder: {dir}", ko: "데이터 폴더를 지움: {dir}" },

  "report.planned": { en: "[planned] ", ko: "[예정] " },
  "report.removed": { en: "Removed: files {files} · settings with registrations taken out {settings}", ko: "지움: 파일 {files}개 · 등록을 뺀 설정 {settings}곳" },
  "report.setting": { en: "  settings: {file}", ko: "  설정: {file}" },
  "report.kept": { en: "  kept because you changed it: {file}", ko: "  고친 파일이라 남김: {file}" },
  "report.moved": { en: "  plugin files from before the installation moved ({count}): {dir}", ko: "  설치 전부터 있던 플러그인 파일 {count}개를 옮김: {dir}" },
  "report.backup": { en: "  copy of the settings before the change: {dir}", ko: "  고치기 전 설정 사본: {dir}" },
  "report.problem": { en: "  problem: {line}", ko: "  문제: {line}" },

  "doctor.noConfig": { en: "no settings file (using defaults)", ko: "설정 파일 없음(기본값 사용)" },
  "doctor.configError": { en: "{line} — automatic cleanup stays off until this is fixed", ko: "{line} — 고칠 때까지 자동 정리를 멈춥니다" },
  "doctor.reserved": { en: "{name} is reserved and does not change anything yet", ko: "{name} 은(는) 형식만 정해 둔 항목이라 아직 동작을 바꾸지 않습니다" },
  "doctor.noHosts": { en: "no hosts found", ko: "찾은 호스트가 없습니다" },
  "doctor.machine": { en: "{os}, RAM {memory}GB, drives {drives}, {repositories} repositories", ko: "{os}, RAM {memory}GB, 드라이브 {drives}, 저장소 {repositories}개" },
  "doctor.noEngine": { en: "no engine (tmp-clean and context are off)", ko: "엔진 없음(tmp-clean·context 꺼짐)" },
  "doctor.canBuild": { en: " — dotskills install will build it", ko: " — dotskills install 이 빌드합니다" },
  "doctor.engineFails": { en: "cannot run: {file}", ko: "실행하지 못함: {file}" },
  "doctor.noManifest": { en: "no installation list. Run dotskills install", ko: "설치 목록이 없습니다. dotskills install 을 실행하십시오" },
  "doctor.filesGone": { en: "installed files missing: {count}. Run dotskills install to put them back", ko: "설치한 파일 {count}개가 없습니다. dotskills install 로 다시 놓으십시오" },
  "doctor.files": { en: "{count} files", ko: "파일 {count}개" },
  "doctor.badJson": { en: "could not read the JSON: {file}", ko: "JSON 을 읽지 못했습니다: {file}" },
  "doctor.noHooks": { en: "no hooks registered ({file}). Run dotskills install", ko: "등록된 훅이 없습니다({file}). dotskills install 을 실행하십시오" },
  "doctor.hookFileGone": { en: "a hook calls a file that does not exist: {file}. Run dotskills install to put it back", ko: "훅이 부르는 파일이 없습니다: {file}. dotskills install 로 다시 놓으십시오" },
  "doctor.hooks": { en: "{count} hooks. In an interactive session they run only after you trust the folder with /hooks-trust", ko: "훅 {count}개. 대화형 세션에서는 /hooks-trust 로 폴더를 신뢰해야 돕니다" },
  "doctor.residue": { en: "places where it is still present: {count} ({first}). Run dotskills disable {name}", ko: "아직 {count}곳에 남아 있습니다({first}). dotskills disable {name} 을 실행하십시오" },
  "doctor.notHere": { en: "not on this computer: {path}", ko: "이 PC 에 없습니다: {path}" },
  "doctor.noRepository": { en: "repository not found: {commit}", ko: "저장소를 찾지 못했습니다: {commit}" },
  "doctor.tryDiscover": { en: " (use --discover to search again)", ko: " (--discover 로 다시 찾을 수 있습니다)" },

  "guide.action": { en: "Run dotskills guide init or dotskills guide check [--root DIR]", ko: "dotskills guide init 이나 dotskills guide check [--root DIR] 로 실행하십시오" },
  "guide.exists": { en: "GUIDE.md already exists. Edit it in place.", ko: "GUIDE.md 가 이미 있습니다. 그 파일을 고치십시오." },
  "guide.created": { en: "Created GUIDE.md. Replace the prompts and run dotskills guide check.", ko: "GUIDE.md 를 만들었습니다. 안내 문장을 채우고 dotskills guide check 를 실행하십시오." },
  "guide.notRegular": { en: "Expected a regular GUIDE.md of at most {limit} bytes. If missing, run dotskills guide init.", ko: "{limit} 바이트 이하의 일반 파일 GUIDE.md 가 필요합니다. 없으면 dotskills guide init 을 실행하십시오." },
  "guide.privacyConfig": { en: "Fix privacy configuration before checking GUIDE.md.", ko: "GUIDE.md 를 검사하기 전에 privacy 설정을 고치십시오." },
  "guide.unfinished": { en: "Replace all generated prompts in GUIDE.md with project details.", ko: "GUIDE.md 에 남은 안내 문장을 모두 프로젝트 내용으로 바꾸십시오." },
  "guide.missing": { en: "Add nonempty sections: {sections}", ko: "내용이 있는 절을 더하십시오: {sections}" },

  "hookMode.forced": { en: " (environment variable DOTSKILLS_HOOK_ENGINE)", ko: " (환경변수 DOTSKILLS_HOOK_ENGINE)" },
  "hookMode.choose": { en: "Give js or rust, not {mode}", ko: "js 나 rust 를 적어 주십시오: {mode}" },
  "hookMode.changed": { en: "Decision hooks: {mode} (registrations changed: {count})", ko: "결정 훅: {mode} (등록 {count}개를 바꿈)" },
  "hookMode.file": { en: "  {count}: {file}", ko: "  {count}개: {file}" },
  "hookMode.stuck": { en: "Stopped: could not return the hook registrations to JS: {problems}", ko: "훅 등록을 JS 로 되돌리지 못해 멈췄습니다: {problems}" },
  "hookMode.staysJs": { en: "The decision hooks stay on JS: {reason}", ko: "결정 훅은 JS 로 둡니다: {reason}" },
  "hookMode.noEngine": { en: "The engine is missing or too old to handle hooks ({file}). Update it with dotskills install. The hooks were not changed.", ko: "엔진이 없거나 훅을 처리하지 못하는 판입니다({file}). dotskills install 로 엔진을 갱신하십시오. 훅은 바꾸지 않았습니다." },
  "hookMode.cannotHandle": { en: "the engine cannot handle hooks ({file})", ko: "엔진이 훅을 처리하지 못합니다({file})" },
  "hookMode.unchanged": { en: "The hooks were not changed.", ko: "훅은 바꾸지 않았습니다." },

  "plugins.unknown": { en: "Unknown plugin: {name} (available: {names})", ko: "알 수 없는 플러그인: {name} (가능한 이름: {names})" },
  "plugins.thisHome": { en: "{file}, this home only", ko: "{file}, 이 홈에만 적용" },
  "plugins.on": { en: "{name}: on ({saved})", ko: "{name}: 켬 ({saved})" },
  "plugins.off": { en: "{name}: off ({saved})", ko: "{name}: 끔 ({saved})" },
  "plugins.restored": { en: "  put back the registration removed when it was turned off: {file}", ko: "  끌 때 뺀 등록을 되돌림: {file}" },
  "plugins.stillNeeds": { en: "  still needs: {line}", ko: "  아직 필요한 것: {line}" },
  "plugins.network": { en: "  this plugin connects to: {hosts}", ko: "  이 플러그인은 밖으로 접속합니다: {hosts}" },
  "plugins.apply": { en: "Run dotskills install to apply it.", ko: "dotskills install 을 실행하면 적용됩니다." },

  "registry.nameMismatch": { en: "{file}: name differs from the folder name", ko: "{file}: name 이 폴더 이름과 다릅니다" },
  "registry.duplicate": { en: "{file}: another plugin already has this name", ko: "{file}: 같은 이름의 플러그인이 이미 있습니다" },
  "registry.unknownHost": { en: "Unknown host: {name} (available: {names})", ko: "알 수 없는 호스트: {name} (가능한 이름: {names})" },
  "registry.coreName": { en: "has the same name as a core plugin", ko: "코어 플러그인과 이름이 같습니다" },
  "registry.listedTwice": { en: "is listed twice in the settings", ko: "설정에 두 번 적혀 있습니다" },
  "registry.noSkill": { en: "has no SKILL.md ({dir})", ko: "SKILL.md 가 없습니다({dir})" },
  "registry.clash": { en: "tries to replace existing commands: {commands}", ko: "이미 있는 명령을 덮으려 합니다: {commands}" },
  "registry.modified": { en: "not used because it has changed files ({dir})", ko: "고친 파일이 있어 쓰지 않습니다({dir})" },
  "registry.notFetched": { en: "not downloaded yet. Run dotskills install", ko: "아직 내려받지 않았습니다. install 을 실행하십시오" },
  "registry.occupied": { en: "does not overwrite an existing folder ({dir})", ko: "이미 있는 폴더를 덮어쓰지 않습니다({dir})" },

  "instructions.onlyEmpty": { en: "Give an ID with --only", ko: "--only 에 ID 를 적어 주십시오" },
  "instructions.restoreAlone": { en: "--restore takes a single ID and no other options", ko: "--restore 에는 적용 ID 하나만 적습니다" },
  "instructions.applyNeeds": { en: "--apply needs both --only and --plan. Run the preview first", ko: "--apply 에는 --only 와 --plan 이 모두 필요합니다. 먼저 미리 보기를 실행하십시오" },
  "instructions.planNeeds": { en: "--plan goes together with --apply", ko: "--plan 은 --apply 와 함께 씁니다" },
  "instructions.restored": { en: "restored", ko: "되돌림" },
  "instructions.unchanged": { en: "already the same as the original", ko: "이미 원본과 같음" },
  "instructions.preserved-modified": { en: "left alone because it was changed after applying", ko: "적용 뒤 고친 파일이라 그대로 둠" },
  "instructions.preserved-relinked": { en: "left alone because its link points to another file than when applied", ko: "링크가 적용할 때와 다른 파일을 가리켜 그대로 둠" },
  "instructions.preserved-unmanaged": { en: "left alone because it is not a managed instruction file now", ko: "지금 관리하는 지시 파일이 아니라 그대로 둠" },
  "instructions.howToApply": { en: "Nothing was written. To apply: dotskills instructions --apply --only {only} --plan {hash}", ko: "아무것도 쓰지 않았습니다. 적용: dotskills instructions --apply --only {only} --plan {hash}" },
  "instructions.details": { en: "Details: dotskills doctor --instructions", ko: "자세히: dotskills doctor --instructions" },
  "instructions.confirm": { en: "Apply? [y/N] ", ko: "적용할까요? [y/N] " },
  "instructions.cancelled": { en: "Cancelled. Nothing was written.", ko: "취소했습니다. 아무것도 쓰지 않았습니다." },
  "instructions.applied": { en: "Applied. Files changed: {count}. To undo: dotskills instructions --restore {id}", ko: "적용함: 파일 {count}개. 되돌리려면 dotskills instructions --restore {id}" },

  "plan.stale": { en: "PLAN_STALE: {why}. Nothing was written. Run the preview again", ko: "PLAN_STALE: {why}. 아무것도 쓰지 않았습니다. 미리 보기를 다시 실행하십시오" },
  "plan.noSuchId": { en: "No such ID: {ids}", ko: "없는 ID 입니다: {ids}" },
  "plan.manual": { en: "These cannot be fixed automatically and need your decision: {ids}", ko: "자동으로 고칠 수 없어 직접 정해야 하는 항목입니다: {ids}" },
  "plan.verify": { en: "After writing, the parts that were not selected differ from the plan", ko: "쓴 뒤 다시 읽으니 고르지 않은 내용이 계획과 다릅니다" },
  "plan.differs": { en: "the plan you saw differs from the current one", ko: "본 계획과 지금 계획이 다릅니다" },
  "plan.fileChanged": { en: "a file changed while applying", ko: "적용하는 사이 파일이 바뀌었습니다" },
  "plan.recordExists": { en: "A record with this ID already exists: {id}", ko: "같은 적용 기록이 이미 있습니다: {id}" },
  "plan.preserved": { en: "Stopped applying. Files that changed in the meantime were left as they are (preserved-modified): {files}. The originals are in {dir}", ko: "적용을 멈췄습니다. 그사이 바뀐 파일은 덮지 않고 그대로 두었습니다(preserved-modified): {files}. 원본은 {dir} 에 있습니다" },
  "plan.undone": { en: "Could not apply, so the originals were restored: {reason}", ko: "적용하지 못해 원본으로 되돌렸습니다: {reason}" },
  "plan.noRecord": { en: "No record with this ID: {id}", ko: "적용 기록이 없습니다: {id}" },
  "plan.badBackup": { en: "Not restored because a backup differs from its record: {file}", ko: "백업이 기록과 달라 되돌리지 않습니다: {file}" },

  "finding.dupEffective": { en: "dotskills blocks repeated across files read together: {count}", ko: "함께 읽는 파일들에 dotskills 블록 {count}개가 겹칩니다" },
  "finding.conflictAgent": { en: "different worklog authors (--agent): {count}", ko: "worklog 작성자(--agent)가 {count}가지로 갈립니다" },
  "finding.bloat": { en: "the instruction file is at {percent}% of the limit", ko: "지시 파일이 한도의 {percent}% 입니다" },
  "finding.mirrorDrift": { en: "an account copy differs from the original", ko: "계정별 사본이 원본과 다릅니다" },
  "finding.brokenMarker": { en: "broken markers: {count} ({reason} L{line})", ko: "손상된 마커 {count}곳: {reason} L{line}" },
  "finding.conflictPriority": { en: "external blocks that claim top priority: {count}", ko: "외부 블록 {count}개가 최우선을 주장합니다" },
  "finding.claimMissingHook": { en: "enforced hooks named but not registered: {count}", ko: "강제 훅이라 적었으나 등록이 없는 곳 {count}곳" },
  "finding.staleBlock": { en: "dotskills blocks that differ from this version: {count}", ko: "dotskills 블록 {count}개가 지금 판과 다릅니다" },
  "finding.retiredBlock": { en: "retired dotskills blocks still present: {count}", ko: "은퇴한 dotskills 블록 {count}개가 남아 있습니다" },
  "finding.orphanWhole": { en: "sections that explain a retired tool: {count}", ko: "은퇴한 도구를 안내하는 절 {count}곳" },
  "finding.orphanPartial": { en: "sections that mention a retired tool: {count}", ko: "은퇴한 도구를 언급하는 절 {count}곳" },
  "finding.orphanSkill": { en: "skills called but not in the active folder: {count}", ko: "활성 폴더에 없는 스킬 {count}개를 부릅니다" },
  "finding.legacySection": { en: "old shared rule sections (check your additions): {count}", ko: "예전 공통 규칙의 절 {count}곳(직접 더한 내용 확인)" },
  "finding.dupTopic": { en: "sections that repeat the same text: {count}", ko: "같은 글이 되풀이된 절 {count}곳" },
  "finding.topicVariants": { en: "groups with the same title but different text: {count}", ko: "제목이 같고 내용이 다른 절 {count}쌍" },
  "finding.dupSection": { en: "sections repeated in several host files: {count}", ko: "여러 호스트 파일에 같은 절 {count}개가 있습니다" },

  "view.summary": { en: "broken {fail} · warnings {warn} · notes {info}. Details: dotskills doctor --instructions", ko: "손상 {fail} · 주의 {warn} · 참고 {info}. 자세히: dotskills doctor --instructions" },
  "view.clean": { en: "no duplicates or conflicts", ko: "중복·충돌 없음" },
  "view.canClean": { en: "can clean {size}", ko: "정리 가능 {size}" },
  "view.canSelect": { en: "select to clean {size}", ko: "골라서 정리 {size}" },
  "view.manual": { en: "by hand", ko: "수동 안내" },
  "view.blocked": { en: "fix markers first", ko: "마커부터 고치기" },
  "view.host": { en: "host", ko: "호스트" },
  "view.files": { en: "files", ko: "파일" },
  "view.direct": { en: "direct", ko: "직접" },
  "view.effective": { en: "read", ko: "유효" },
  "view.limit": { en: "limit", ko: "한도" },
  "view.foreign": { en: "other", ko: "외부" },
  "view.own": { en: "own", ko: "수동" },
  "view.status": { en: "state", ko: "상태" },
  "view.advice": { en: "Suggestions (nothing was changed)", ko: "추천 (아무것도 바꾸지 않았습니다)" },
  "view.nothing": { en: "Nothing to fix.", ko: "고칠 것이 없습니다." },
  "view.more": { en: "{count} more   ", ko: "외 {count}건   " },
  "view.seeJson": { en: "Details: --json", ko: "자세히: --json" },
  "view.preview": { en: "   Preview the cleanup: dotskills instructions --only {id}", ko: "   정리 미리 보기: dotskills instructions --only {id}" },
  "view.replace": { en: "replace", ko: "교체" },
  "view.remove": { en: "remove", ko: "제거" },
  "view.onlySelected": { en: "Sections you wrote are cleaned only when selected: {ids} (name them with --only)", ko: "직접 쓴 절이라 골라야만 정리하는 항목: {ids} (--only 로 적어 주십시오)" },
  "view.noCandidates": { en: "There is nothing to clean.", ko: "정리할 수 있는 항목이 없습니다." },
  "view.hash": { en: "Plan hash: {hash}", ko: "계획 해시: {hash}" },

  "migrate.rollbackAlone": { en: "--rollback takes a single migration ID and no other options", ko: "--rollback 에는 이관 ID 하나만 적습니다" },
  "migrate.restored": { en: "Restored files: {count}", ko: "되돌림: 파일 {count}개" },
  "migrate.kept": { en: "  left alone because it was changed after the migration: {file}", ko: "  이관 뒤 고친 파일이라 그대로 둠: {file}" },
  "migrate.notRestored": { en: "The decision databases and the old name rules (state/local.json) are not rolled back. Their backups are in the migration record folder.", ko: "결정 기록 DB 와 옛 이름 규칙(state/local.json)은 되돌리지 않습니다. 백업은 이관 기록 폴더에 있습니다." },
  "migrate.pending": { en: "Changes to make: {count}. Nothing was written. Run dotskills migrate --apply to apply them.", ko: "바꿀 것 {count}건. 아무것도 쓰지 않았습니다. 적용하려면 dotskills migrate --apply 를 실행하십시오." },
  "migrate.applied": { en: "Applied. Changes: {count}. To undo: dotskills migrate --rollback {id}", ko: "적용함: {count}건. 되돌리려면 dotskills migrate --rollback {id}" },
  "migrate.nothing": { en: "Nothing to change.", ko: "바꿀 것이 없습니다." },
  "migrate.nameRule": { en: "name rule {pattern}", ko: "이름 규칙 {pattern}" },
  "migrate.noNameMatch": { en: "no folder matches the name rule", ko: "이름 규칙에 맞는 폴더가 없음" },
  "migrate.noNameMatchKept": { en: "no folder matches the name rule (the old rule stays in state/local.json and keeps protecting)", ko: "이름 규칙에 맞는 폴더가 없음(옛 규칙은 state/local.json 에 남아 계속 보호)" },
  "migrate.noProtected": { en: "the protected folder of tmp-clean.json does not exist", ko: "tmp-clean.json 의 보호 폴더가 없음" },
  "migrate.protectList": { en: "protect list of tmp-clean.json", ko: "tmp-clean.json 보호 목록" },
  "migrate.targetRepository": { en: "protect-targets.json repository {name}", ko: "protect-targets.json 저장소 {name}" },
  "migrate.noTargetRepository": { en: "the repository of protect-targets.json is not on this computer", ko: "protect-targets.json 의 저장소가 이 PC 에 없음" },
  "migrate.noRoot": { en: "the cleanup root of tmp-clean.json does not exist", ko: "tmp-clean.json 의 정리 루트가 없음" },
  "migrate.allRoot": { en: "cleanup root with all in tmp-clean.json", ko: "tmp-clean.json 의 all 정리 루트" },
  "migrate.rootNotPortable": { en: "This cleanup root has no portable form and stays in tmp-clean.json: {dir}", ko: "정리 루트를 옮길 수 있는 표기로 바꾸지 못해 tmp-clean.json 에 그대로 둡니다: {dir}" },
  "migrate.rootDays": { en: "This cleanup root keeps files for a different number of days and stays in tmp-clean.json: {dir} ({days} days)", ko: "정리 루트의 보존 일수가 달라 tmp-clean.json 에 그대로 둡니다: {dir} ({days}일)" },
  "migrate.badConfig": { en: "The new settings are not valid: {errors}", ko: "새 설정이 올바르지 않습니다: {errors}" },
  "migrate.orphans": { en: "Database side files without a main file. They were there before the migration and are not deleted: {files}", ko: "본 파일 없이 남은 DB 보조 파일입니다. 이관 전부터 있던 것이라 지우지 않습니다: {files}" },
  "migrate.remote": { en: "Network and optical drives were not searched: {drives}. Name them in DOTSKILLS_PROTECT_SCAN_ROOTS if needed", ko: "네트워크·광학 드라이브는 훑지 않았습니다: {drives}. 필요하면 DOTSKILLS_PROTECT_SCAN_ROOTS 로 지정하십시오" },
  "migrate.tierHome": { en: "There is another copy of the engine ({dir}). install updates it to the same version", ko: "엔진 사본이 따로 있습니다({dir}). install 이 같은 판으로 갱신합니다" },
  "migrate.conflict": { en: "Not marked as disposable because it is declared protected: {path}", ko: "보호 선언이 있어 정리 허용(disposable)을 적지 않습니다: {path}" },
  "migrate.visible": { en: "A marker may show up in git status: {line}", ko: "마커가 git status 에 보일 수 있습니다: {line}" },
  "migrate.kind.protect": { en: "{file} (protects from both tmpclean and worktree cleanup)", ko: "{file} (tmpclean·워크트리 정리 모두 보호)" },
  "migrate.kind.tmpclean": { en: '{file} {"tmpclean":{"protected":true}} (protects from tmpclean only)', ko: '{file} {"tmpclean":{"protected":true}} (tmpclean 만 보호)' },
  "migrate.kind.disposable": { en: '{file} {"tmpclean":{"disposable":true}} (everything inside may be cleaned)', ko: '{file} {"tmpclean":{"disposable":true}} (안을 전부 정리해도 되는 폴더)' },
  "migrate.status.create": { en: "to create", ko: "만들 것" },
  "migrate.status.merge": { en: "to add to the existing file", ko: "기존 파일에 더할 것" },
  "migrate.status.already": { en: "already there", ko: "이미 있음" },
  "migrate.status.conflict": { en: "skipped", ko: "건너뜀" },
  "migrate.status.denied": { en: "no write permission, skipped", ko: "쓰기 권한 없음, 건너뜀" },
  "migrate.places": { en: "{what} — {count}", ko: "{what} — {count}곳" },
  "migrate.denied": { en: "Folders skipped because the marker cannot be written — {count}. tmp-clean.json, protect-targets.json and state/local.json keep protecting them, so do not delete those files", ko: "마커를 쓸 권한이 없어 건너뛰는 폴더 — {count}곳. tmp-clean.json·protect-targets.json·state/local.json 이 계속 보호하므로 지우지 마십시오" },
  "migrate.signatures": { en: "Protected by the folder shape rules in the settings", ko: "설정의 폴더 모양 규칙으로 보호" },
  "migrate.covered": { en: "Folders already covered by another marker — {count}", ko: "다른 마커가 이미 덮는 폴더 — {count}곳" },
  "migrate.missing": { en: "Not on this computer — {count}", ko: "이 PC 에 없는 것 — {count}건" },
  "migrate.excludes": { en: "Exclude lists per repository that hide the markers from git status (not committed) — {count}", ko: "마커를 git status 에서 숨길 저장소별 제외 목록(커밋되지 않음) — {count}곳" },
  "migrate.toAdd": { en: "  [to add] {file}  ({names})", ko: "  [더할 것] {file}  ({names})" },
  "migrate.seed": { en: "Old name rules {file}: to add ({names})", ko: "옛 이름 규칙 {file}: 심을 것 ({names})" },
  "migrate.configChanged": { en: "Settings file {file}: to change", ko: "설정 파일 {file}: 바꿀 것" },
  "migrate.configSame": { en: "Settings file {file}: no change", ko: "설정 파일 {file}: 그대로" },
  "migrate.data": { en: "Data that stays in place: decision databases {databases}, work logs {worklogs}", ko: "옮기지 않는 데이터: 결정 기록 DB {databases}개, 업무일지 {worklogs}개" },
  "migrate.note": { en: "Note: {line}", ko: "알림: {line}" },
  "migrate.integrity": { en: "The backup failed its integrity check ({file}): {result}", ko: "백업 무결성 검사 실패({file}): {result}" },
  "migrate.recordExists": { en: "A migration record with this ID already exists: {id}", ko: "같은 이관 기록이 이미 있습니다: {id}" },
  "migrate.exposed": { en: "Some folders protected before would lose their protection: {dirs}", ko: "새 판정이 보호하지 못하는 옛 보호 폴더가 있습니다: {dirs}" },
  "migrate.undone": { en: "The migration failed and was rolled back (files: {count}): {reason}", ko: "이관에 실패해 되돌렸습니다(파일 {count}개): {reason}" },
  "migrate.badId": { en: "Not a migration ID: {id}", ko: "이관 ID 형식이 아닙니다: {id}" },
  "migrate.noRecord": { en: "No migration record with this ID: {id} (available: {known})", ko: "이관 기록이 없습니다: {id} (있는 것: {known})" },
  "migrate.none": { en: "none", ko: "없음" },
};

const catalog = createTranslator(MESSAGES);
/** 지금 언어의 글. 언어는 부를 때마다 환경변수에서 정한다. */
export const t = (key, params) => catalog(key, params, resolveLang());
