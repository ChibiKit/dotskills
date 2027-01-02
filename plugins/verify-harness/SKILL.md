---
name: verify-harness
description: "역방향 신뢰 피라미드(3~5단계) 보완 하네스. 릴리즈/업데이트 후 첫 세션에서 실행·검증 명령과 문서의 정합성을 1회 점검하고(check-agent-compatibility), 프로젝트별 런타임 검증 스킬(verify-*)을 생성·유지하며(create/maintain-verification-skill), 증거 없는 완료 선언을 막는다(prove-it-works)."
---

# verify-harness

**적대적 자가 검증** — 정상 경로가 통과하면 격리된 시험 환경에서 변경과 맞는 실패 조건을 고른다. 연속 클릭·동시 요청에도 한 번만 반영되는지, 취소 직후 재실행하거나 중단 후 재기동해도 이전 상태가 섞이지 않는지 확인한다. 기대값과 실제 상태, 재현 순서와 증거를 남긴다. 실행하지 못한 항목은 미검증으로 표시한다.

작업 범위가 불명확할 때만 [제품·디자인·보안 경계](references/boundaries.md)를 읽는다. 아래 훅이 없는 호스트에서도 자가 검증 절차는 같다.

에이전트에게 작업을 맡기기 전에 **실행·검증 경로와 문서가 실제 코드와 맞는지 확인**하고, **직접 실행한 증거로만 완료를 선언**하게 만드는 경량 검증 하네스입니다.
기존 `project-journal`, `modular-build`, `decision-memory`, `parallel-orchestration`, `gstack`과 역할을 나누어 겹치지 않게 동작합니다.

## 언제 무엇을 실행하는가

1. **릴리즈/업데이트 직후 1회 점검 (`check-agent-compatibility`)**
   - `SessionStart` 훅이 새 버전 기준 미점검 프로젝트를 감지하면 1회 점검을 안내합니다.
   - 기계적 스캔 실행:
     ```bash
     node "<verify-harness-root>/scripts/compat-scan.mjs" --cwd "<프로젝트>"
     ```
   - 상세 기준은 [check-compatibility.md](references/check-compatibility.md)를 따릅니다.
   - 점검을 마치고 문서·명령 불일치를 정리했으면 `--mark-done`으로 1회 점검 완료를 기록한 뒤 본 작업으로 들어갑니다:
     ```bash
     node "<verify-harness-root>/scripts/compat-scan.mjs" --cwd "<프로젝트>" --mark-done
     ```

2. **프로젝트 전용 검증 스킬 생성·갱신 (`create-verification-skill` / `maintain-verification-skill`)**
   - 현재 호스트의 프로젝트 스킬 폴더에 `verify-<project>/SKILL.md`가 없거나 구식이면 [create-verification.md](references/create-verification.md) 절차에 따라 생성·갱신합니다.
   - 단위 테스트뿐 아니라 **실제 앱 기동 → 사용자처럼 조작/요청 → 종료 코드·로그·스크린샷 등 증거 수집 → 정리**까지 포함합니다.

3. **증거 기반 완료 계약 (`prove-it-works`)**
   - 자율/야간 작업이나 기능 구현 완료 보고 전 [overnight-contract.md](references/overnight-contract.md)를 적용합니다.
   - 반복해서 겪은 실수는 문서 경고 한 줄로 끝내지 말고 테스트·린트·훅(`.githooks` / `release-gate`)으로 승격시킵니다.

4. **Rust 우선 구현 및 Python 강제 차단 (`py-guard`)**
   - 신규 기능 구현은 **Rust**가 기본이며, 외부에서 가져오는 툴도 Rust화가 불필요한 경우가 아닌 한 가급적 Rust로 이식합니다.
   - `PreToolUse` 훅과 OpenCode `execute.before`는 설치된 훅과 설정 파일, `py-allow.json`을 보호합니다. Rust 프로젝트 안에서는 새 Python 마커 생성과 `Cargo.toml` 삭제·이동, `.py`/`.pyi`/`.pyw` 작성과 인라인 Python 구현을 막습니다. 기존 마커는 `setup.py`도 수정할 수 있습니다.
   - 셸에서는 명령에 직접 적은 경로와 설정 환경변수 변경을 검사합니다. 동적으로 계산한 경로까지 제한하려면 운영체제 권한으로 격리하세요.
   - **적용 범위 (`mode`):** 작업 폴더가 아니라 고치는 파일의 폴더에서 위로 올라가며 가장 가까운 프로젝트 파일(`Cargo.toml` 또는 `pyproject.toml`·`requirements.txt`·`uv.lock`·`.venv` 등)로 판정합니다. `~/.dotskills/py-allow.json`의 `mode`에 `off`(끔), `rust-only`(Rust 프로젝트 안에서만), `auto`(기본값, `rust-only`와 같고 `blockPythonExec`를 켜면 프로젝트 파일이 없는 폴더의 실행도 차단), `always`(어디서나)를 적습니다. 옛 이름 `scope`도 계속 읽습니다.
   - **예외 경로 (`allowPaths`):** 상대 경로는 작업 폴더와 대상 파일의 모든 상위 폴더를 기준으로 풀어, `apps/example-app`는 어느 저장소에서든 그 폴더에만 맞습니다. 사람은 `dotskills hub serve` 화면의 **가드레일** 버튼에서도 고칠 수 있습니다.
   - **Python 실행 차단 (`blockPythonExec`):** `py-guard.json` 기본값은 `false`(꺼짐)이며, 전환 완료 후 `~/.dotskills/py-allow.json`에 `"blockPythonExec": true`, `"allowPaths": ["<ComfyUI_windows_portable>/ComfyUI"]`, 필요 시 `"allowModules": [...]`를 설정하면 확장자 무관 Python 실행(`python x.txt`, `python_embeded`로 비허용 스크립트 실행, `-m`, `cmd /c`, `powershell -c`, `.cmd`/`.bat`/`.ps1` 내부 호출 포함)까지 차단합니다. 인터프리터가 허용 경로에 있어도 실행 대상 스크립트/모듈 자체가 `allowPaths` 또는 `allowModules`에 없으면 차단됩니다(`allowPaths`에 상위 `E:/tools/ComfyUI` 전체를 넣으면 하위 `other-studio`까지 포함되므로 반드시 구체적 하위 경로만 지정).
   - **예외 절차:** Python 사용 예외가 꼭 필요한 경우 에이전트가 임의로 우회하지 말고 **사용자에게 직접 요청하여 승인을 받아야 합니다.**

5. **허브 작업 흐름 강제 (`hub-workflow-guard`)**
   - `.dotskills/hub.sqlite`가 있는 프로젝트에서만 돕니다. 수정·커밋·위임 전에 이슈, 승인된 명세, 최신 체크포인트, 소유권 충돌을 확인하고 어긋나면 막습니다. `Stop`에서는 한 번만 막습니다.
   - 막히면 안내에 적힌 복구 명령(`dotskills hub issue move`, `issue link-spec`, `issue set-owns`, `checkpoint --auto`)을 실행한 뒤 다시 시도합니다. 훅을 끄는 일은 사용자가 `dotskills hub serve` 화면의 가드레일에서 합니다.
