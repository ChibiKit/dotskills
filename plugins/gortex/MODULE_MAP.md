# gortex — 그래프 인텔리전스 연동 플러그인

### `hooks-handlers` — 라이프사이클 훅

- 책임: Claude Code·Codex·Antigravity 세션 시작 시 Gortex 데몬/저장소 추적을 비차단으로 준비하고, 추적 중인 대용량 소스(>400줄)의 무제한 통읽기를 선택적으로 차단하며 광역 검색 시 Gortex 우선 안내를 주입한다.
- 공개 인터페이스: `on-session-start.mjs` 와 `on-pretool.mjs` 가 표준 입력 JSON 을 받아 호스트별 포맷으로 응답하며, `gortex-env.mjs` 가 바이너리·저장소·줄 수 확인을 공유한다.
- 의존: 세션 시작 훅은 `scripts/watchdog.mjs`에서 쿨다운과 기동 설정을 읽고 점검을 별도 프로세스로 실행한다. 로컬 `gortex` 바이너리와 `GORTEX_CONFIG` 또는 Gortex 홈의 `config.yaml`을 사용한다.
- 금지: 빌드·테스트·문서(`.md`/`.json`/`.toml`)·줄 범위 지정 읽기를 막지 않는다. 훅에서 네트워크/색인을 기다리지 않는다.
- 등록 판정: `trackingState` 는 등록됨·미등록·알 수 없음을 가른다. 설정을 읽지 못하면 미등록으로 보지 않고, 새 등록은 `isGitRepository` 가 인정한 폴더에만 요청한다. 설정의 `repos` 는 `yaml-lite.mjs` 가 읽는다.
- 파일: `gortex-env.mjs`, `on-pretool.mjs`, `on-session-start.mjs`, `yaml-lite.mjs`

### `scripts` — 데몬 감시와 복구

- 책임: 세션 훅과 수동 실행이 같은 임계치·쿨다운·복구 순서를 쓴다.
- 공개 인터페이스: `watchdog.mjs`는 `cooling`, `daemonConfig`, `watchdog`, `limits`, `diagnose`, `command`, `daemonRows`를 내보낸다. CLI는 `--json`, `--force`, `--dry-run`, `--track <경로>`를 받는다.
- 복구 조건: 데몬이 없으면 기동만 한다. 상태 조회가 두 번 연속 실패하거나 실행 중인 데몬에서 이상을 확인한 경우에만 종료 후 인덱스를 정리한다.
- 인덱스 경고: `index_degraded`와 `index_health_error`는 `warnings`에만 기록한다. 읽지 못한 파일이 있어도 이 경고만으로 인덱스를 지우지 않는다.
- 의존: `hooks-handlers/gortex-env.mjs`와 로컬 Gortex CLI. Windows는 CIM, Unix는 ps로 현재 사용자 데몬만 조회한다.
- 금지: 실행 중인 데몬의 DB, memories, sidecar, MCP 클라이언트를 건드리지 않는다.
- 파일: `watchdog.mjs`

### `tests` — 훅 단위·프로토콜 시험

- 책임: Antigravity 와 Claude/Codex 훅 페이로드·선택적 차단·면제 조건을 검증한다.
- 공개 인터페이스: `node --test`로 훅과 데몬 복구를 검증한다.
- 의존: `hooks-handlers`, `scripts`.
- 금지: 실제 사용자 홈이나 데몬을 건드리지 않는다.
- 파일: `gortex-hooks.test.mjs`, `tracking.test.mjs`, `watchdog.test.mjs`
