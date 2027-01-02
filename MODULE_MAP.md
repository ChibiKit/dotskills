# Module map

[Graph hooks and watchdog](plugins/gortex/MODULE_MAP.md) · [Reference documentation (`docs/reference/`)](docs/reference/MODULE_MAP.md)

The installer calls `scripts/lib/engine.mjs` after plugin selection. Only native source builds call `preflight` in `scripts/lib/engine-toolchain.mjs`. Keep toolchain discovery independent of installation state and never select link.exe from PATH. `linkerFailure` translates known diagnostics before Cargo output is truncated. Tests use isolated compiler layouts and simulated process results.

### `benchmarks`
- 파일: `run-bench.mjs`, `tools.mjs`, `versions.mjs`

### `engine`
- 파일: `build.rs`

### `engine/src`
- 파일: `active.rs`, `check.rs`, `guard.rs`, `inject.rs`, `kind.rs`, `lib.rs`, `main.rs`, `nopy.rs`, `project.rs`, `scripts.rs`, `state.rs`, `triggers.rs`

### `engine/src/map`
- 파일: `check.rs`, `index.rs`, `mod.rs`, `parse.rs`, `tests.rs`
- 역할: `check.rs` 는 `dotskills map check [--recursive] [--strict]`. `module-map.mjs check` 와 출력·종료 코드가 같고, 한쪽만 고치면 `engine/tests/store/map_query.rs` 가 알린다.

### `engine/src/map/check`
- 파일: `map_file.rs`, `scan.rs`

### `engine/src/backup`
- 파일: `mod.rs`, `restore.rs`

### `engine/src/context`
- 파일: `command.rs`, `hook.rs`, `mod.rs`, `shell.rs`, `store.rs`

### `engine/src/context/compress`
- 파일: `config.rs`, `detect.rs`, `json.rs`, `logs.rs`, `markers.rs`, `mod.rs`, `scan.rs`, `text.rs`

### `engine/src/db`
- 파일: `build.rs`, `discover.rs`, `inputs.rs`, `mod.rs`, `skillmd.rs`, `tree_hash.rs`

### `engine/src/hook`
- `profile.rs` keeps mandatory guards active for all worker profiles. `Plan::Native` owns a boxed event. Session context is optional.
- 파일: `brief.rs`, `env_dump.rs`, `gate.rs`, `inline_code.rs`, `js.rs`, `mod.rs`, `normalize.rs`, `paths.rs`, `private_key.rs`, `profile.rs`, `records.rs`, `render.rs`, `scope.rs`, `state.rs`, `target.rs`, `text.rs`
- 역할: `dotskills hook <이벤트> --host <claude|codex|antigravity|opencode|grok>`. 볼 필요 없는 호출은 디스크를 열지 않고 넘기고, 결정 기억의 훅만 엔진에서 처리한다. 오류·시간 초과·알 수 없는 플러그인은 JS 훅으로 넘긴다.
- 켜기: `dotskills hook-mode rust`. 되돌리기: `dotskills hook-mode js` 한 줄이면 등록과 이미 열린 세션이 함께 JS 로 돌아간다. 한 세션만 바꾸려면 환경변수 `DOTSKILLS_HOOK_ENGINE=js|rust` 를 쓴다. 정하지 않으면 js 다.
- 규칙: 결정 기억의 규칙은 `plugins/decision-memory/lib` 와 두 벌이다. 한쪽을 고치면 `engine/tests/workflow/hook_differential.rs` 가 다른 쪽도 고치라고 알린다. 다섯 호스트의 입출력은 `tests/hook-golden-contract.json` 하나로 맞춘다.
- 환경변수 값 출력 차단: `env_dump.rs` 와 `plugins/decision-memory/lib/env-dump.mjs` 가 같은 규칙이다. 기록과 상관없이 언제나 막고 작업자도 막는다. 명령 목록은 `tests/env-dump-guard.test.mjs` 하나이며 두 쪽의 시험이 함께 읽는다.
- 개인키 본문 읽기 차단: `private_key.rs` 와 `plugins/decision-memory/lib/private-key.mjs` 가 같은 규칙이다. 읽기 도구의 경로와 셸의 읽기 명령을 보고 막으며, 훅 모드(js·rust)와 상관없이 돈다. 도구 이름을 더하면 `hooks.json` 의 matcher 와 `plugin-hooks-install.mjs` 의 Grok·Antigravity 목록에도 더한다. 막고 지나가는 명령의 목록은 `tests/private-key-guard.json` 하나이며 두 쪽의 시험이 함께 읽는다.
- 분할 계획: `env_dump.rs` 가 800줄에 닿으면 `private_key.rs` 와 함께 쓰는 낱말 나누기(`Splitter`·`pipelines`·`skip`·`plain`)를 떼어 낸다.

### `engine/src/hub`
- `hub next --srpt [--spec ID] [--claim --agent NAME]` ranks and claims inside one transaction. A claimed fix stays in R1Fix. The loopback server keeps its connections warm for `POST /api/issues/next` and pushes status events with `payload.unblocked` over SSE. Reconnect with Last-Event-ID.
- `hub recall --query TEXT [--top N]` reads the local project database, journal and decision memory. `hub brief --issue ID --delta [--since SEQ] [--with-recall]` returns a fixed prefix and a page of changes. Continue with the returned cursor when more is true.
- Run `hub pregate --issue ID [--repo DIR] [--base SHA]` only for trusted tickets and repositories. The base must be an ancestor. By default Git uses the merge base with main or master. When there is no distinct branch point, the gate reports a warning and checks all commits from the empty tree. Review the verification command before invoking it. A blank ticket command inherits `verifyCmd` (string or glob-to-command map) in `.dotskills/hub.config.json`. Never expose command execution over HTTP.
- 파일: `api.rs`, `artifacts.rs`, `base.rs`, `brief.rs`, `budget.rs`, `checkpoint.rs`, `clash.rs`, `cli.rs`, `commit.rs`, `daemon.rs`, `dag.rs`, `delta_brief.rs`, `error.rs`, `fast_tests.rs`, `glob.rs`, `guardrails.rs`, `import_linear.rs`, `intel.rs`, `lexicon.rs`, `mod.rs`, `nfc.rs`, `nfc_tables.rs`, `pool.rs`, `pregate.rs`, `proof.rs`, `recall.rs`, `replay.rs`, `reply.rs`, `request.rs`, `routes.rs`, `scheduler.rs`, `schema.rs`, `server.rs`, `settings.rs`, `spec_cli.rs`, `sql.rs`, `sse.rs`, `store.rs`, `store_tx.rs`, `types.rs`
- 역할: `dotskills hub`. 명세·이슈·소유권·검수 증거를 `.dotskills/hub.sqlite` 한 파일에 둔다.
- 공개: `HubStore`(`store.rs`, 명세 판정은 `intel.rs`, 충돌을 설명하는 글은 `clash.rs`, 여덟 언어의 금지·허용 어휘는 `lexicon.rs`, 지시 요약은 `brief.rs`, 압축 직전 상태는 `checkpoint.rs`, 첨부 파일은 `artifacts.rs`, 옮겨 오기는 `import_linear.rs`), `cli::run_cli_with_serve`(서버는 콜백으로 받는다), `server::start`·`serve`(127.0.0.1 에서만 연다).
- 의존: `cli` 와 `server` → `api`·`sse` 가 같은 `store`·`intel`·`brief`·`checkpoint`·`artifacts` 를 부른다 → `sql` → `dag`·`types`·`error`. 표는 `schema.rs` 에만 있다.
- 낱말 견주기: 비슷한 명세 찾기는 조사를 넉넉히 떼고, 승인을 막는 규칙 충돌은 뜻이 분명한 조사만 떼어 통째로 견준다(`lexicon.rs` 의 `related` 와 `same_rule_word`). 둘을 합치지 않는다. 글은 `nfc.rs` 로 유니코드 전체에서 완성형(NFC)으로 바꾼 뒤(표는 `nfc_tables.rs`) 낱말로 나누고, 저장한 글은 적은 그대로 둔다.
- 검수 증거: `R2Pass` 와 `Done` 으로 옮길 수 있는지는 `proof.rs` 가 정한다. 가장 새 증거 뒤에 풀리지 않은 실패나 다른 커밋의 스탬프가 없고, 검수한 내용의 해시(`brief.rs` 의 `scope_hash`, 상태·담당·소유 같은 진행 상황은 뺀다)가 지금과 같아야 한다. 실패한 2차 검수는 새 `R2Pass` 로만 풀린다. 커밋은 `commit.rs` 가 확인한다. 16진수 7~64자리여야 하고 0 만 이어지면 안 된다. 허브의 작업 폴더나 데이터베이스가 Git 저장소 안에 있으면 그 저장소의 커밋만 받아 온전한 SHA 로 기록하고, 증거가 필요한 이동마다 다시 찾는다. Git 으로 확인하지 못하면 받지 않는다. 저장소 밖에서는 줄여 적은 값이 그 이슈에 적힌 서로 다른 커밋에 맞으면 새 증거를 받는다. 해시가 없는 옛 스탬프는 기록한 뒤로 이슈와 명세를 고친 이벤트가 없을 때만 받는다. 이슈 편집은 `issue.updated` 의 `scopeChanged` 가 거짓이면 세지 않는다. 그 칸이 없는 v2.0.2 까지의 편집과 이어진 명세의 편집은 담당자나 체크 표시만 바꿨어도 다시 검수해야 한다.
- 트랜잭션: `store_tx.rs` 에만 둔다. 실패하면 언제나 되돌리고, `together` 안의 실패는 묶음 전체를 되돌린다.
- 비슷한 명세: `intel.rs` 의 `similar` 는 보관하지 않은 명세를 모두 견준다. 색인은 순위에만 쓴다.
- 검색: 낱말 색인 `hub_fts` 와 세 글자 색인 `hub_fts_trigram` 을 트리거가 함께 채운다. 표를 바꾸면 `SCHEMA_VERSION` 을 올리고 `schema.rs` 의 `upgrade` 한 트랜잭션에서 옮긴다. 모르는 버전은 열지 않는다. 더하기만 하는 것(`idempotency` 표, 색인, `superseded_by`·`brief_scope_hash` 열)은 버전을 올리지 않고 열 때 확인한다.
- 설정: 한도·비율·기본 포트는 `settings.rs` 에만 적는다(환경변수 → `hub.config.json` → 기본값). 브리프 예산은 `budget.rs` 가 정한다. 주소·CSP·요청 크기는 보안 값이라 설정으로 열지 않는다.
- 훅 예외: `guardrails.rs` 가 `<DOTSKILLS_HOME>/py-allow.json` 을 읽고 쓴다(`hubWorkflowGuard` 칸의 뜻은 `workflow/config.rs`). 그 파일이 단일 원천이라 표에 두지 않고, 모르는 칸은 남긴다. 저장은 `py-allow.json.lock` 으로 한 번에 하나만 하고, 보낸 `baseVersion` 이 파일과 다르면 409 `settings_changed` 로 거절한다. 읽는 규칙과 `mode` 의 이름은 `plugins/verify-harness/scripts/py-guard.mjs` 와 같아야 한다.
- 요청 검사: Host·토큰·Origin·크기는 `server.rs` 가 본문을 읽기 전에 본다. 머리를 값으로 읽는 일은 `request.rs`, 응답과 멈춘 상대 끊기는 `reply.rs`, 같은 `Idempotency-Key` 의 재전송은 `replay.rs` 가 맡는다. 답은 그 쓰기와 같은 트랜잭션으로 `idempotency` 표에 7일 동안 남기고, 찾기 전에 기한이 지난 것부터 지운다. 서버는 켤 때 한 번만 표를 준비하고, 요청은 `pool.rs` 에서 쉬는 연결을 빌린다. `api.rs` 는 길 안내만 한다.
- 경로: 받는 경로와 메서드는 `routes.rs` 의 표 하나에만 적는다. 404·405·`Allow` 가 모두 여기서 나온다. 경로를 더하면 표와 `api.rs` 의 `route` 를 함께 고친다.
- 산출물: `hub.sqlite` 는 `hub-artifacts/`, 이름이 다른 데이터베이스는 그 아래 `db-<해시>/` 에 둔다. 기록에 없는 파일은 덮지 않는다(`artifacts.rs`).
- 화면과의 약속: 이벤트는 이름 없는 프레임 다음에 이름 있는 프레임으로 보내고, `EventSource` 가 따로 쓰는 `error`·`open`·`message` 는 이름 없이 한 번만 보낸다(`sse.rs`). 위치(`sinceSeq`·`Last-Event-ID`)를 밝히지 않은 구독은 최근 256건부터 받는다. `baseVersion` 을 보낸 노드 편집은 승인 전에도 명세의 판을 올린다. 판을 밝히지 않은 초안 편집은 판을 올리지 않으므로, `baseNodes`(블록 ID 마다 읽은 `updatedAt`)나 그 판의 개정과 견주어 알아낸다(`base.rs`). 명령줄의 `spec revise`·`approve`·`add-node` 는 같은 것을 `--base-version`·`--base-nodes` 로 받는다(`spec_cli.rs`). 무엇을 견줄지는 두 길 모두 `base.rs` 의 `Target` 이 정한다. 명세에 쓸 때는 밝힌 블록을 모두 견주고, 블록 하나에 쓸 때는 그 블록만 견준다. 블록의 `updatedAt` 은 고칠 때마다 반드시 커진다. `baseVersion`·`baseNodes`·`briefHash`·`Idempotency-Key` 는 선택이고, 확장자와 검수 판정 규칙은 `types.rs` 와 `ui/artifacts.js`·`ui/messages.js` 가 같아야 한다.
- 소유권 경로: 두 글롭이 겹치는지는 `glob.rs` 가 정한다. 중괄호와 문자 묶음은 정확히 견주고, 도구마다 달리 읽는 모양은 겹친다고 본다. 점이 든 이름은 저장소에 그 디렉터리가 있으면 디렉터리다.
- 읽기: 여러 번 나눠 읽는 공개 함수는 `HubStore::read` 로 감싸고, 그 안에서는 `&Connection` 을 받는 `sql.rs` 의 조각을 부른다.
- 옮겨 오기: 이슈는 저장하기 전에 `Entry` 로 읽는다. 생략·`null`·값은 `Given` 으로 가르고, 외부 ID 는 `reference` 하나로만 읽는다.
- 금지: `cli.rs` 나 서버에 SQL·상태 규칙을 두지 않는다. 규칙은 `HubStore` 에 넣어 명령줄과 API 가 함께 쓴다.
- 분할 계획: `store.rs` 가 800줄에 닿으면 산출물과 이벤트를, `cli.rs` 는 인자 읽기를, `import_linear.rs` 는 내보내기 읽기(`Given`·`Entry`·`ProjectKey`)를 떼어 낸다.

### `engine/src/hub/workflow`
- 파일: `config.rs`, `fingerprint.rs`, `freshness.rs`, `identity.rs`, `input.rs`, `messages.rs`, `mod.rs`, `ownership.rs`, `policy.rs`, `programs.rs`, `reader.rs`, `repair.rs`, `shell.rs`, `targets.rs`
- 역할: `dotskills hub guard-check --json`. 도구 호출이 이슈·명세·체크포인트·소유권과 맞는지 판정하는 한 곳이다. 종료 코드는 0(통과)과 2(거절)뿐이고, 허브가 없으면 데이터베이스를 열지 않는다.
- 흐름: `input`(계약) → `shell`·`programs`·`targets`(바꾸는 것) → `identity`(어느 이슈) → `policy`(Issue → Spec → Freshness → Conflict·Ownership) → `messages`(안내). `reader` 는 조회, `fingerprint`·`freshness` 는 체크포인트의 `syncV1` 대조, `repair` 는 `issue link-spec`·`issue set-owns` 다.
- 금지: 여기서 `HubStore::open` 을 부르지 않는다. WAL 전환과 표 만들기를 한다. `reader.rs` 만 읽기 전용으로 연다. `messages.json` 을 손으로 고치지 않는다.
- 분할 계획: `shell.rs` 는 PowerShell 읽기를, `programs.rs` 는 git 하위 명령을 떼어 낸다.

### `engine/src/hub/ui`
- 파일: `app.js`, `artifacts.js`, `board.js`, `guardrails.js`, `i18n.js`, `messages.js`, `specs.js`
- 역할: 엔진에 `include_str!` 로 들어가는 웹 화면. `index.html`·`styles.css` 와 함께 `server.rs` 가 내준다. 빌드 도구와 외부 자원을 쓰지 않는다.
- 금지: HTML 문자열을 만들지 않는다. 사용자 글은 언제나 텍스트 노드로 넣는다. 새 이벤트 종류는 `app.js` 의 `EVENT_KINDS` 에도 적는다(`tests/hub-ui-i18n.test.mjs` 가 확인한다).
- 실시간: 스트림은 탭 가운데 하나만 열고(Web Locks) 나머지는 그 탭에게서 받는다(BroadcastChannel). 이벤트를 받은 화면은 `ctx.refresher` 로 다시 읽는다. 겹쳐 읽지 않고, 실패하면 표시한 뒤 다시 읽는다.
- 다시 그리기: 내용이 같으면 그대로 두고(`ctx.redraw`), 다시 그려도 포커스가 돌아올 요소에는 `data-key` 를 단다. 저장하지 않은 글은 다른 곳의 변경으로 지우거나 몰래 저장하지 않는다. 기획서 화면의 쓰기는 모두 `specs.js` 의 `inTurn` 을 지나, 한 기획서의 저장이 순서대로 닿는다.
- 쓰기 계약: 기획서의 수정·개정과 블록의 수정·삭제는 화면이 보여 준 판(`baseVersion`)과 기대는 블록의 `baseNodes` 를(승인은 블록 전부), 이슈 경계의 수정은 서랍이 읽은 `briefHash` 를 보낸다. `STALE_BRIEF` 로 거절되면 쓰던 글을 남기고 알린다. 훅 예외는 읽은 판(`baseVersion`)을 보내고, `settings_changed` 로 거절되면 다시 읽어 내 변경만 합친 뒤 사람이 다시 저장하게 한다. 기획서·이슈·블록·개정·산출물을 만드는 요청은 폼마다 만든 `ctx.creation()` 으로 보내 재시도가 같은 `Idempotency-Key` 를 쓴다. 산출물 상한은 `/api/health` 의 `artifactLimit` 을 쓴다(`tests/hub-ui-contract.test.mjs` 와 `tests/hub-ui-writes.test.mjs` 가 확인한다).
- 서버의 말: 이벤트·규칙 충돌·오류·개정 메모는 `messages.js` 가 서버의 코드와 값으로 글을 만든다. 블록을 고친 개정은 메모의 글이 아니라 `nodeEdited` 로 알아본다. 영어 문장(`message`·`summary`)은 모르는 것에만 그대로 쓴다. 오류의 까닭을 더하면(`error.rs` 의 `reason`) 사전의 `errorDetail.` 에도 적는다(`tests/hub-ui-i18n.test.mjs` 가 확인한다).
- 언어: 화면 글은 코드에 적지 않고 `i18n.js` 의 `tr`·`trn`·`label` 로 쓴다. 이들은 함수를 돌려주고 `h()` 가 그 자리를 기억해, 언어를 바꾸면 화면을 다시 그리지 않고 글자만 바꾼다. 쓰던 글과 열린 서랍이 남는다.
- 분할 계획: `specs.js` 는 충돌 카드와 개정 이력을, `board.js` 는 이슈 서랍을, `app.js` 는 폼과 대화상자를 떼어 낸다.

### `engine/src/hub/ui/locales`
- 파일: `de.js`, `en.js`, `es.js`, `fr.js`, `ja.js`, `ko.js`, `zh-CN.js`, `zh-TW.js`
- 역할: 여덟 언어의 화면 글. 키와 `{자리표시}` 는 `en.js` 가 기준이고 `tests/hub-ui-i18n.test.mjs` 가 나머지와 대조한다. 언어를 더하면 `i18n.js` 의 `LOCALES` 와 `server.rs` 의 허용 목록에도 적는다.

### `engine/src/guard`
- 파일: `json.rs`, `ledger.rs`, `tests.rs`
- `json.rs`는 값과 중복 키를 한 번에 읽고, `ledger.rs`는 과제 장부를 명령마다 한 번만 읽는다.

### `engine/src/host`
- 파일: `claude.rs`, `claude_apply.rs`, `codex.rs`, `codex_apply.rs`, `codex_cli.rs`, `mod.rs`

### `engine/src/host/claude_apply`
- 파일: `settings_edit.rs`, `skills.rs`

### `engine/src/host/claude_apply/settings_edit`
- 파일: `json.rs`, `plan.rs`

### `engine/src/host/codex_apply`
- 파일: `agents_md.rs`, `file_io.rs`, `toml_edit.rs`

### `engine/src/runtime_db`
- 파일: `cli.rs`, `mod.rs`

### `engine/src/tmpclean`
- 파일: `auto.rs`, `config.rs`, `marker.rs`, `mod.rs`, `remove.rs`, `scan.rs`, `schema.rs`, `session_state.rs`, `settings.rs`

### `engine/src/vendor`
- 파일: `check.rs`, `git.rs`, `guard.rs`, `mod.rs`, `source.rs`, `update.rs`
- 역할: `dotskills vendor check|update`. 밖에서 가져온 스킬·플러그인을 `SOURCE.json` 에 적힌 원본과 대조하고 갱신한다. 이름과 달리 받아 온 의존성이 아니다.

### 엔진 통합 시험의 규칙
- 통합 시험 크레이트는 `<영역>/main.rs` 여섯 개뿐이다. 새 시험은 맞는 영역 폴더에 파일을 두고 그 `main.rs` 에 `mod` 로 적는다. `engine/tests/*.rs` 에 두면 파일마다 링크를 한 번 더 한다. `tests/engine-test-layout.test.mjs` 가 개수와 빠진 `mod` 를 본다.
- 한 크레이트의 시험은 한 프로세스에서 함께 돈다. 환경 변수를 바꾸는 시험은 `common::alone_in_process` 로 시작한다.

### `engine/tests/apply`
- 파일: `codex_cli.rs`, `codex_cli_args.rs`, `codex_drift.rs`, `codex_errors.rs`, `codex_flow.rs`, `codex_skills.rs`, `host_unreadable.rs`, `main.rs`, `settings_bytes.rs`, `settings_edit_big.rs`, `settings_edit_hold1.rs`, `settings_edit_hold2.rs`, `settings_edit_hold4.rs`, `settings_edit_io.rs`, `skills_fs.rs`, `skills_hold1.rs`, `skills_hold2.rs`, `skills_hold3.rs`, `skills_mode1.rs`, `skills_mode2.rs`, `skills_mode3.rs`, `skills_mode4.rs`, `skills_run.rs`
- 크레이트 하나. Claude·Codex 설정과 스킬 적용.

### `engine/tests/apply/apply_codex_common`
- 파일: `mod.rs`

### `engine/tests/apply/settings_edit`
- 파일: `hooks.rs`, `mod.rs`

### `engine/tests/apply/settings_edit_common`
- 파일: `mod.rs`

### `engine/tests/apply/skills_common`
- 파일: `mod.rs`

### `engine/tests/apply_common`
- 파일: `mod.rs`

### `engine/tests/backup`
- 파일: `backup_lib.rs`, `main.rs`, `restore.rs`, `safety.rs`, `safety2.rs`, `safety4.rs`, `safety5.rs`, `safety6.rs`, `safety7.rs`, `safety8.rs`
- 크레이트 하나. 백업·되돌리기.

### `engine/tests/backup/backup_common`
- 파일: `mod.rs`

### `engine/tests/backup/structure`
- 파일: `calls.rs`, `flow.rs`, `lex.rs`, `mod.rs`, `names.rs`, `self_test.rs`
- 백업 소스가 권한 밖 파일 접근을 쓰지 않는지 보는 검사기. `lex.rs`(글자) → `names.rs`(이름) → `flow.rs`·`calls.rs`(호출) → `mod.rs`(묶음과 시험), `self_test.rs`(검사기 자체 시험).

### `engine/tests/codex`
- 파일: `agents_fence_open.rs`, `agents_md.rs`, `agents_newline_vote.rs`, `agents_normalized_fence.rs`, `agents_text_fence.rs`, `edit_io.rs`, `file_io_alias.rs`, `main.rs`, `toml.rs`, `toml_inline_comments.rs`, `toml_list_shapes.rs`, `toml_list_strings.rs`, `toml_strings.rs`
- 크레이트 하나. `config.toml`·`AGENTS.md` 편집.

### `engine/tests/codex/codex_edit_common`
- 파일: `mod.rs`

### `engine/tests/common`
- 파일: `mod.rs`, `scratch.rs`
- `scratch.rs`: 시험이 만든 임시 폴더를 그 시험의 스레드가 끝날 때 지운다. `sandbox()` 는 모두 `remove_later` 에 맡긴다. 남겨서 보려면 `DOTSKILLS_KEEP_TEST_TMP=1`.

### `engine/tests/store`
- 파일: `context_store_size.rs`, `db_claim.rs`, `db_claim2.rs`, `db_claim3.rs`, `db_claim4.rs`, `db_claim5.rs`, `hub_core.rs`, `hub_intel.rs`, `hub_proof.rs`, `hub_reads.rs`, `hub_rules.rs`, `hub_search.rs`, `main.rs`, `map_query.rs`, `proptest_http.rs`, `proptest_path.rs`, `runtime_db.rs`
- 크레이트 하나. 문맥·지도·실행 상태·스킬 DB. `proptest_*.rs` 는 속성 시험이다.

### `engine/tests/store/context_mode`
- 파일: `compress.rs`, `mod.rs`, `shell.rs`

### `engine/tests/store/db_common`
- 파일: `mod.rs`

### `engine/tests/tmpclean`
- 파일: `auto.rs`, `core.rs`, `main.rs`, `pressure.rs`, `reviewq.rs`, `safe.rs`, `state_ttl.rs`
- 크레이트 하나. 임시 폴더 정리.

### `engine/tests/tmpclean/tmpclean_common`
- 파일: `mod.rs`

### `engine/tests/workflow`
- 파일: `hook_cli.rs`, `hook_differential.rs`, `hook_golden.rs`, `hub_artifacts.rs`, `hub_base_cli.rs`, `hub_brief.rs`, `hub_cli.rs`, `hub_commit.rs`, `hub_contract.rs`, `hub_feed.rs`, `hub_guard.rs`, `hub_guardrails.rs`, `hub_http.rs`, `hub_import.rs`, `hub_lifecycle.rs`, `hub_server.rs`, `hub_writes.rs`, `kind.rs`, `kind_id_suffix.rs`, `main.rs`, `private_key_guard.rs`, `project_init_rollback.rs`, `scripts_cli.rs`
- 크레이트 하나. 훅·점검표·프로젝트 시작.

### `engine/tests/workflow/gitrepo`
- 파일: `mod.rs`

### `engine/tests/workflow/hook_common`
- 파일: `mod.rs`

### `plugins/blind-audit/hooks-handlers`
- 파일: `on-pre-dispatch.mjs`

### `plugins/blind-audit/lib`
- 파일: `blind-worker.mjs`, `dm-record.mjs`
- `dm-record.mjs`는 잠긴 DB 를 기다리는 시간을 스스로 재려고 decision-memory 의 DB 를 읽기 전용으로 직접 연다. 표나 `status` 열을 바꾸면 함께 고친다.

### `plugins/blind-audit/scripts`
- 파일: `blind-audit.mjs`, `gates.mjs`

### `plugins/blind-audit/tests`
- 파일: `blind-audit.test.mjs`, `dm-record.test.mjs`, `handoff.test.mjs`

### `plugins/blind-audit/tests/support`
- 파일: `repo.mjs`

### `plugins/context-mode/hooks-handlers`
- 파일: `on-opencode-model-sync.mjs`

### `plugins/context-mode/tests`
- 파일: `hooks.test.mjs`, `install.test.mjs`

### `plugins/decision-memory/hooks-handlers`
- 파일: `on-pretool.mjs`, `on-prompt.mjs`, `on-session.mjs`, `on-stop.mjs`

### `plugins/decision-memory/lib`
- 파일: `backup.mjs`, `brief.mjs`, `conflicts.mjs`, `enforce.mjs`, `env-dump.mjs`, `gate.mjs`, `grade.mjs`, `guide.mjs`, `hook.mjs`, `import-md.mjs`, `locale.mjs`, `messages.mjs`, `overlap.mjs`, `private-key.mjs`, `project.mjs`, `receipts.mjs`, `related.mjs`, `schema.mjs`, `scope.mjs`, `secrets.mjs`, `signals.mjs`, `state-cleanup.mjs`, `store.mjs`, `tool-gate.mjs`
- 언어: `locale.mjs` 가 언어를 정하고(`DOTSKILLS_LANG`, 그다음 시스템 로캘, 기본 영어) `messages.mjs` 가 `dm` 의 글을 담는다. 훅이 넣는 글은 Rust 엔진과 글자까지 같아야 하므로 한국어로 둔다.

### `plugins/decision-memory/scripts`
- 파일: `dm-backup.mjs`, `dm-guide.mjs`, `dm-import.mjs`, `dm-maintain.mjs`, `dm.mjs`

### `plugins/decision-memory/tests`
- 파일: `agent-mail.mjs`, `backup.test.mjs`, `brief.test.mjs`, `check-cache.test.mjs`, `guide.test.mjs`, `hooks.test.mjs`, `i18n.test.mjs`, `import-md.test.mjs`, `maintenance.test.mjs`, `no-network.test.mjs`, `project.test.mjs`, `redact-wire.test.mjs`, `reorg-stop-dmem.test.mjs`, `reorg-wake-read.test.mjs`, `replaces-check.test.mjs`, `secrets.test.mjs`, `state-cleanup.test.mjs`, `store-cli.test.mjs`, `two-tier-r1.test.mjs`, `two-tier.test.mjs`

### `plugins/gortex/hooks-handlers`
- 파일: `gortex-env.mjs`, `on-pretool.mjs`, `on-session-start.mjs`, `yaml-lite.mjs`

### `plugins/gortex/scripts`
- 파일: `watchdog.mjs`

### `plugins/gortex/tests`
- 파일: `gortex-hooks.test.mjs`, `tracking.test.mjs`, `watchdog.test.mjs`

### `plugins/jev/hooks-handlers`
- 파일: `on-pre-dispatch.mjs`

### `plugins/jev/scripts`
- 파일: `answer-check.mjs`, `ask-cache.mjs`, `backend.mjs`, `cli-adapters.mjs`, `cli-guard.mjs`, `cli-run.mjs`, `cli.mjs`, `credit.mjs`, `decisions.mjs`, `dispatch-args.mjs`, `fallback.mjs`, `hook-host.mjs`, `jev.mjs`, `lite-models.mjs`, `llm-api.mjs`, `llm-schema.mjs`, `llm-text.mjs`, `model-resolver.mjs`, `providers.mjs`, `retry-prompt.mjs`, `review-models.mjs`, `review-request.mjs`, `review-safety.mjs`, `review-store.mjs`, `review-tier.mjs`, `state-file.mjs`, `tier-brief.mjs`, `tier-guard.mjs`, `tier-records.mjs`, `tier-rules.mjs`, `tier-targets.mjs`, `tier.mjs`, `tiers.mjs`
- 진입점: `jev.mjs`(CLI 와 공개 이름), `providers.mjs`(`ask`), `review-tier.mjs`, `tier-guard.mjs`. 나머지는 이 넷이 부르는 부품이고, 모든 파일은 400줄 이하로 둔다.
- 질문: `backend.mjs`(백엔드 선택·신뢰도 출처), `llm-text.mjs`(비밀 가림·지시문) → `credit.mjs`(크레딧 부족 판정·알림), `decisions.mjs`(Decisions API 변환·호출) → `providers.mjs`. 세 백엔드의 답은 `answer-check.mjs` 가 질문과 맞는지 본다.
- 3~5순위: `lite-models.mjs`(최경량 모델), `llm-schema.mjs`(JSON 스키마·답 정규화) → `llm-api.mjs`(3순위), `cli-adapters.mjs`(CLI 별 인자)·`cli-run.mjs`(격리 실행·시간 초과, 4순위)·`cli-guard.mjs`(CLI 를 띄우고 프로세스 트리를 끝내는 별도 프로세스), `ask-cache.mjs` → `fallback.mjs`(사다리·강등 응답)
- 작업 등급: `tiers.mjs`(등급표·사용자 설정) → `tier-rules.mjs`(모델 없이 정하는 규칙) → `tier.mjs`(판정), `tier-targets.mjs`(호스트별 모델 배정), `tier-brief.mjs`(판정용 요약), `retry-prompt.mjs`
- 검수 등급: `review-models.mjs`, `review-request.mjs`(요청서·커밋 범위), `review-safety.mjs`(안전 규칙·프로젝트 설정), `review-store.mjs`(캐시·계획) → `review-tier.mjs`
- 난이도 가드: `tier-records.mjs`(설정·기록), `dispatch-args.mjs`(명령줄 읽기·비교), `hook-host.mjs`(호스트 판정) → `tier-guard.mjs`
- 명령줄: `cli.mjs`, `state-file.mjs`(밖으로 나갈 파일 읽기·비밀 파일 차단). 새 명령은 여기에 함수 하나로 더한다.

### `plugins/jev/tests`
- 파일: `decisions-credit.test.mjs`, `decisions.test.mjs`, `dsjev1g.test.mjs`, `dsjev1h-state.test.mjs`, `dsjev1h.test.mjs`, `ladder-api.test.mjs`, `ladder-cli.test.mjs`, `ladder-safety.test.mjs`, `model-override.test.mjs`, `model-refresh.test.mjs`, `pure.test.mjs`, `qa-track3.test.mjs`, `reorg_jevfix_a.test.mjs`, `review-tier-policy.test.mjs`, `review-tier.test.mjs`, `tier-brief.test.mjs`, `tier-guard-worker.test.mjs`, `tier-guard.test.mjs`
- `pure.test.mjs`는 프로세스를 띄우지 않고 순수 함수·공개 이름·줄 수 상한을 본다.

### `plugins/jev/tests/support`
- 파일: `decisions-env.mjs`, `dsjev1h-env.mjs`, `fake-cli.mjs`, `fake-keys.mjs`, `isolate.mjs`, `ladder-env.mjs`, `listen.mjs`, `review-tier-env.mjs`, `tier-guard-env.mjs`

### `plugins/maintenance/tests`
- 파일: `tmpc1-session-start.test.mjs`

### `plugins/modular-build/hooks-handlers`
- 파일: `on-write.mjs`

### `plugins/modular-build/scripts`
- 파일: `module-map.mjs`, `recursive.mjs`, `split.py`

### `plugins/modular-build/tests`
- 파일: `modgate1b.test.mjs`, `split-optional.test.mjs`, `split.test.mjs`

### `plugins/project-journal/hooks-handlers`
- 파일: `hub-brief.mjs`, `on-compact.mjs`, `on-session-start.mjs`, `on-stop.mjs`, `on-tool-use.mjs`

### `plugins/project-journal/lib`
- 파일: `decision-cli.mjs`
- `journal.mjs`는 `checklist.mjs`의 `runChecklistAsync`로 jev 의 `ask`를, `decision-cli.mjs`와 `plugins/blind-audit/lib/dm-record.mjs`는 decision-memory 의 `lib`를 같은 프로세스에서 부른다. `JOURNAL_JEV_CMD`나 `lib` 없는 `DM_CLI`일 때, 그리고 동기 함수 `jevChoice`·`triage`·`runChecklist`를 부를 때만 CLI 를 띄운다.

### `plugins/project-journal/scripts`
- 파일: `checklist.mjs`, `journal.mjs`, `worklog.mjs`

### `plugins/project-journal/tests`
- 파일: `checklist-kind.test.mjs`, `checklist.test.mjs`, `decisions-inject.test.mjs`, `decisions-installed-layout.test.mjs`, `direct-calls.test.mjs`, `fake-jev.mjs`, `hooks.test.mjs`, `worklog.test.mjs`

### `plugins/verify-harness/hooks-handlers`
- 파일: `on-hub-pretool.mjs`, `on-hub-stop.mjs`, `on-pre-shell-py.mjs`, `on-pre-write.mjs`, `on-session-start.mjs`

### `plugins/verify-harness/scripts`
- 파일: `compat-scan.mjs`, `guardrails-command.mjs`, `hardcode-check.mjs`, `hub-fallback.mjs`, `hub-turn-work.mjs`, `hub-workflow-guard.mjs`, `policy-targets.mjs`, `py-guard.mjs`
- `hub-workflow-guard.mjs`는 판정하지 않는다. 호출을 `dotskills hub guard-check --json` 에 넘기고 거절을 돌려준다. 허브가 없으면 엔진을 띄우지 않고, 허브가 있는데 답을 얻지 못하면 막는다. 그때의 안내 한 줄과 그 줄이 가리킬 허브는 다리(`scripts/hook-bridge.mjs`)와 함께 `hub-fallback.mjs`로 정한다. 깨진 stdin 과 정해진 한 줄이 아닌 안내도 여기서 막음으로 바꾼다. 이번 턴에 한 일은 `hub-turn-work.mjs`가 호스트의 기록에서 읽는다. `hub-workflow-messages.json`은 `scripts/lib/workflow-messages.mjs`가 만든다.
- `py-guard.mjs`는 대상 파일의 폴더에서 위로 올라가며 프로젝트를 판정하고, `policy-targets.mjs`에서 패치·셸 변경 경로와 설치 위치를 받아 공통 정책을 적용한다. `guardrails-command.mjs`는 셸 명령이 허브의 예외 API를 실제로 부르는지 판정하고, 실행되지 않는 인용 글을 가려 준다(`withoutQuotedText`). 셸이 도는 폴더는 `toolCwd` 로만 읽는다.

### `plugins/verify-harness/tests`
- 파일: `verify-harness.test.mjs`

### `scripts`
- 파일: `cli.mjs`, `codex-trust.mjs`, `dotskills-config.mjs`, `eval-gate.mjs`, `hook-bridge.mjs`, `install.mjs`, `migrate.mjs`, `privacy-gate.mjs`, `protect-marker.mjs`, `push-worktree-cleanup.mjs`, `test-all.mjs`, `worktree-common.mjs`, `worktree-safety.mjs`

### `scripts/commands`
- `worker config --host HOST --profile isolated|minimal|full` prints a plan without starting a host. Supply `--guards FILE` with a trusted JSON map from each required guard name to its command. OpenCode requires a separate native plugin and always reports unbound. An unbound template has `guardsBound: false`. The host must install the hooks before use. Pass every Codex server name and skill path from the host inventory with repeated `--server` and `--skill` flags.
- 파일: `context.mjs`, `dm.mjs`, `doctor.mjs`, `engine.mjs`, `guide.mjs`, `hook-mode.mjs`, `install.mjs`, `instructions.mjs`, `map.mjs`, `migrate.mjs`, `plugins.mjs`, `test-affected.mjs`, `uninstall.mjs`, `worker.mjs`
- 역할: 하위 명령 하나가 파일 하나다. `scripts/cli.mjs` 는 고른 명령만 불러온다. 정적 import 를 `cli.mjs` 에 더하지 않는다.
- 글: 화면 글은 `scripts/lib/cli-i18n.mjs` 의 `t(키)`, `--help` 는 `scripts/lib/cli-help.mjs` 에 영어와 한국어를 함께 적는다. 모르는 명령과 옵션은 `UsageError` 로 던져 2 로 끝낸다.

### `scripts/lib`
- `privacy-patterns.json` supplies portable patterns to the public scanner and the compiled Rust pregate. The prebuilt source hash includes this file. The public scanner allows documented examples.
- 파일: `cli-help.mjs`, `cli-i18n.mjs`, `cli-isolation.mjs`, `codex-homes.mjs`, `codex-launch.mjs`, `codex-sync.mjs`, `context-mode-install.mjs`, `copy-plugins.mjs`, `engine-prebuilt.mjs`, `engine-toolchain.mjs`, `engine.mjs`, `git-exclude.mjs`, `gortex-install.mjs`, `hook-files.mjs`, `host-config-patch.mjs`, `host-instructions.mjs`, `hostless-env.mjs`, `humanizer-ko-install.mjs`, `install-map.mjs`, `instruction-findings.mjs`, `instruction-plan.mjs`, `instruction-report.mjs`, `legacy-decision-hooks.mjs`, `local-defaults.mjs`, `machine.mjs`, `master-prompt-install.mjs`, `ownership.mjs`, `plugin-hooks-install.mjs`, `privacy-scan.mjs`, `protect-discover.mjs`, `public-manifest.mjs`, `push-cleanup-install.mjs`, `registry.mjs`, `shared-skill.mjs`, `standalone-skill-install.mjs`, `task-observer-install.mjs`, `tier-guard-install.mjs`, `tmp-cleanup.mjs`, `toml-values.mjs`, `workflow-hooks.mjs`, `workflow-messages.mjs`
- hub-workflow-guard: `workflow-hooks.mjs` 가 Codex·Antigravity·Grok 의 등록과 `doctor` 의 `hub guard` 점검을 맡는다. 이벤트와 matcher 는 `plugins/verify-harness/hooks/hooks.json` 에서 읽는다. `workflow-messages.mjs --write` 는 화면 사전(`guardrails.workflow.block.`)에서 엔진과 플러그인의 `messages.json` 을 뽑고, `--check` 는 어긋남을 알린다.
- 역할: 호스트 설정 파일은 `host-config-patch.mjs` 로만 고친다. 설치 한 번에 파일마다 한 번 쓴다. `shared-skill.mjs` 는 큰 스킬을 한 벌만 두고 호스트마다 정션을 만들며, 정션이 안 되면 복사한다.
- 전역 지시 파일: `host-instructions.mjs`(다섯 호스트의 위치와 읽는 순서, 넣는 블록, 마커 파서, 백업) → `master-prompt-install.mjs`(넣기·빼기), `instruction-findings.mjs`(진단) → `instruction-plan.mjs`(계획·적용·되돌리기) → `instruction-report.mjs`(화면과 JSON). `dotskills doctor --instructions` 는 읽기만 하고 정리하며 쓰는 것은 `dotskills instructions` 의 `--apply`(적용, 어긋나면 자동 되돌리기)와 `--restore`(기록한 백업으로 복원) 둘이다. 설치·제거를 포함해 지시 파일을 쓰는 모든 길은 `backupBytes` 로 백업을 확인하고 `fileGuard` 로 직전 해시를 견준다. `--restore` 는 이미 있는 백업의 해시를 확인해 쓴다.
- 금지: 마커를 `indexOf` 로 찾지 않는다. `parseInstructionSegments` 만 쓴다. `host-instructions.mjs` 에서 `ownership.mjs`·`master-prompt-install.mjs` 를 불러오지 않는다(순환). 계정별 사본(role `mirror`)과 링크를 거쳐 거기에 닿는 파일(`writable` 이 false)에는 쓰지 않는다.

### `scripts/lib/affected`
- 파일: `git.mjs`, `graph.mjs`, `js.mjs`, `lex.mjs`, `plan.mjs`, `python.mjs`, `rust.mjs`
- 역할: `dotskills test-affected` 의 판정. `git.mjs`(변경과 파일 묶음) → `rust.mjs`·`js.mjs`·`python.mjs`(언어마다 의존을 `graph.mjs` 에 넣음) → `plan.mjs`(사유와 고른 시험). `lex.mjs` 는 JS·Python 의 주석과 문자열을 가린다.
- 규칙: 확신할 수 없으면 전체를 고른다. 새 언어나 설정 파일은 `plan.mjs` 의 공유 설정 목록에도 적는다.

### `scripts/lib/hooks`
- 파일: `mode.mjs`, `normalize.mjs`
- 역할: `mode.mjs` 는 결정 훅의 등록을 엔진과 JS 사이에서 바꾼다. `normalize.mjs` 는 `scripts/hook-bridge.mjs` 에 있는 공통 입출력 계약의 입구다.

### `skills/daily-simplify`
- 파일: `filter.mjs`

### `skills/impeccable/scripts`
- 파일: `impeccable`, `impeccable.cmd`

### `tests`
- 파일: `atomic-engine-replace.test.mjs`, `brief-cli.test.mjs`, `chrome-support.test.mjs`, `ci-workflows.test.mjs`, `cli-guidance.test.mjs`, `cli-help.test.mjs`, `cli-isolation.test.mjs`, `cli-lazy.test.mjs`, `cli.test.mjs`, `codex-sync.test.mjs`, `daily-simplify.test.mjs`, `decision-two-tier-hosts.test.mjs`, `dotskills-config.test.mjs`, `dsinst1-tier-engine.test.mjs`, `dsinstfix1-tier-engine.test.mjs`, `dsmp1-master-prompt-install.test.mjs`, `dsto1-task-observer-install.test.mjs`, `engine-install-restore.test.mjs`, `engine-install.test.mjs`, `engine-prebuilt.test.mjs`, `engine-prev.test.mjs`, `engine-reuse.test.mjs`, `engine-test-layout.test.mjs`, `engine-toolchain.test.mjs`, `env-dump-guard.test.mjs`, `eval-gate-rust.test.mjs`, `eval-gate.test.mjs`, `fake-cargo.cjs`, `gortex-install.test.mjs`, `grok-host.test.mjs`, `guide.test.mjs`, `hook-golden-contract.test.mjs`, `hook-golden-mode.test.mjs`, `hook-inprocess.test.mjs`, `hook-order.test.mjs`, `hook-skip.test.mjs`, `host-config-patch.test.mjs`, `host-instructions.test.mjs`, `hub-guardrails.test.mjs`, `hub-hook-reinject.test.mjs`, `hub-live.test.mjs`, `hub-ui-contract.test.mjs`, `hub-ui-i18n.test.mjs`, `hub-ui-narrow.test.mjs`, `hub-ui-track2b.test.mjs`, `hub-ui-writes.test.mjs`, `hub-ui.test.mjs`, `impeccable-skill.test.mjs`, `install-preserved-same-version.test.mjs`, `install-sync.test.mjs`, `instruction-preserve.test.mjs`, `local-plugin-hooks.test.mjs`, `migrate.test.mjs`, `model-check-discipline.test.mjs`, `module-map-recursive.test.mjs`, `orchestration-compile-defense.test.mjs`, `plugin-disable.test.mjs`, `plugin-hooks-install.test.mjs`, `privacy-gate.test.mjs`, `private-key-guard.test.mjs`, `property-parsers.test.mjs`, `protect-discover.test.mjs`, `protect-marker.test.mjs`, `push-worktree-cleanup.test.mjs`, `py-guard.test.mjs`, `registry.test.mjs`, `shared-skill.test.mjs`, `skill-size.test.mjs`, `tconc1-test-all.test.mjs`, `test-affected-imports.test.mjs`, `test-affected-node.test.mjs`, `test-affected.test.mjs`, `tmpc1-test-all.test.mjs`, `tmpclean-worktree-parity.test.mjs`

### `tests/hub-workflow-guard`
- 파일: `adapter.test.mjs`, `bridge.test.mjs`, `install.test.mjs`, `latency.mjs`, `live.test.mjs`, `support.mjs`
- 역할: 훅 쪽의 시험. 판정은 `engine/tests/workflow/hub_guard.rs` 가 본다. `live.test.mjs` 는 `DOTSKILLS_HUB_LIVE_ENGINE` 이 있을 때 실제 엔진으로 잇는다. `latency.mjs` 는 시험이 아니라 손으로 부르는 측정이다.

### `tests/support`
- 파일: `affected-repo.mjs`, `chrome.mjs`, `count-spawns.cjs`, `fake-codex.mjs`, `fake-engine.mjs`, `hook-sandbox.mjs`, `hub-mock.mjs`, `yaml-subset.mjs`
