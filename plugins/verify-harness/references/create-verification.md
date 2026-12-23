# Create / Maintain Verification Skill

단위 테스트를 넘어, **실제 사용자처럼 앱을 기동·조작·관찰해 동작을 증명**하는 프로젝트 로컬 스킬(`.claude/skills/verify-<project>/SKILL.md`)을 만듭니다.

## 1. 프로젝트 스캔 (사용자에게 묻기 전에 코드에서 찾기)

- **표면(Surface):** 웹 UI, CLI/TUI, 데스크톱 GUI, HTTP API, 백그라운드 워커 중 무엇인가?
- **기동(Run):** 로컬 실행 명령, 필수 환경변수, 포트, 시드 데이터.
- **조작(Drive):** 기존 E2E/테스트(`pytest`, `cargo test`, Playwright, `curl`/Invoke-RestMethod, Orca browser 등)를 우선 활용하고, 없으면 가장 단순한 자동화 경로를 택한다.
- **관찰(Observe):** 종료 코드, 응답 본문, 로그, 생성된 파일/스크린샷, DB 상태 중 무엇으로 성공을 증명하는가?
- **격리(Isolate):** 실행 중인 사용자 세션·포트·DB를 덮어쓰지 않도록 별도 포트·임시 데이터 디렉터리를 지정한다. 격리가 불가능하면 스킬에 명시해 이중 실행을 막는다.

## 2. 생성할 파일 위치와 형식

- 경로: `<프로젝트>/.claude/skills/verify-<project>/SKILL.md`
- frontmatter(`name`, `description`) 필수.
- 다음 에이전트가 처음 읽고도 바로 따라 할 수 있게 **실제 명령어·포트·성공 판정 기준·정리(cleanup)** 를 구체적으로 적습니다.
- 추측으로 명령을 적지 말고, 작성 직후 **최소 1회 실제로 실행해 통과를 확인**한 뒤 저장합니다.

## 3. 유지보수 (`maintain-verification-skill`)

- 새 엔드포인트·UI 화면·CLI 옵션·실행 스크립트가 추가되거나 기존 명령이 바뀌면 같은 PR/작업 안에서 `verify-<project>/SKILL.md`도 함께 갱신합니다.
