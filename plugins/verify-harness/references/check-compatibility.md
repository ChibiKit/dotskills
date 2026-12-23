# Check Agent Compatibility (실행·검증·문서 정합성 점검)

새 프로젝트에 진입하거나 `verify-harness`가 새 버전으로 업데이트된 직후 **1회** 실행합니다.

## 점검 절차

1. **기계적 스캔 먼저 실행**
   ```bash
   node "<verify-harness-root>/scripts/compat-scan.mjs" --cwd "<프로젝트 루트>"
   ```
   이 명령은 프로젝트 루트의 매니페스트(`package.json`, `Cargo.toml`, `pyproject.toml`, `pytest.ini`, `wrangler.toml`), 문서(`README.md`, `CLAUDE.md`, `AGENTS.md`, `MODULE_MAP.md`, `JOURNAL.md`), 검증 스킬(`.claude/skills/verify-*/SKILL.md`), 훅(`.githooks`) 존재 여부와 실행 가능한 명령을 요약합니다.

2. **세 가지 핵심 확인 (실제 실행으로 검증)**
   - **실행(Startup):** 문서(`README.md`, `CLAUDE.md`, `AGENTS.md`)에 적힌 기동/빌드 명령이 지금 이 체크아웃에서 실제로 도는가?
   - **검증(Validation):** 작은 수정 뒤 빠르게 돌려볼 테스트/린트/스모크 명령이 있는가? 문서에 적힌 경로·스크립트 이름이 실제 파일과 일치하는가?
   - **격리(Isolation):** 이미 돌고 있는 사용자 프로세스나 포트를 건드리지 않고 테스트용 포트·임시 데이터 디렉터리로 띄울 수 있는가?

3. **결과 기록 및 마킹**
   - 고칠 불일치가 있으면 바로 수정하거나 프로젝트 `CHECKLIST.md`에 등록합니다.
   - 프로젝트 전용 검증 스킬(`.claude/skills/verify-<app>/SKILL.md`)이 없으면 [create-verification.md](create-verification.md)를 따라 생성합니다.
   - 점검이 끝나면 반드시 아래 명령으로 이 버전의 1회 점검 완료를 기록한 뒤 본 작업을 시작합니다:
     ```bash
     node "<verify-harness-root>/scripts/compat-scan.mjs" --cwd "<프로젝트 루트>" --mark-done
     ```
