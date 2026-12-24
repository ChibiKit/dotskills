# 출처 (SOURCE)

- **원본**: humanizer-ko — 한국어 AI 글쓰기 티 제거 Claude Code 스킬
- **저장소**: https://github.com/IsaacEryn/humanizer-ko
- **저자**: IsaacEryn (한국어 재설계·`humanizer-ko`)
- **원저작**: Siqi Chen — [blader/humanizer](https://github.com/blader/humanizer)
  (humanizer-ko 가 한국어 전용으로 재설계한 상위 원본)
- **원본 라이선스**: MIT License
  — 전문은 같은 디렉터리 `LICENSE`(원문 그대로, 수정 없음).
  저작권 표시 두 줄: `Copyright (c) 2025 Siqi Chen`,
  `Copyright (c) 2026 IsaacEryn (Korean adaptation, humanizer-ko)`.
- **원본 참고 버전**: `SKILL.md` v1.5.1, `plugin.json` v1.5.1 (main 브랜치, 2026-12 `gh api` 로 열람).

## 이 사본의 성격

원본은 단일 모드(산문 교정) 온디맨드 스킬이다. 이 디렉터리는 원본을 dotskills 환경에
맞춰 **경량 온디맨드 2모드**로 재구성한 파생물이다. MIT 라이선스에 따라 저작권 표시와
라이선스 전문을 `LICENSE` 에 그대로 싣고, 저자·출처를 `SKILL.md` frontmatter·본문, 이
파일, 저장소 `NOTICE` 에 표기한다.

## 원본과 달라진 점 (변경 내역)

- **2모드로 재구성**:
  - **모드 A(산문·문서·랜딩·공지·보고서 교정)** — 원본 `SKILL.md` 본문(37개 패턴·판정
    지침·밀도 기준·오탐 방지·호출 모드·프로세스)을 `references/prose-patterns.md` 로
    **그대로 옮겼다**(frontmatter·메타만 떼고 상단에 출처 주석을 더함).
  - **모드 B(게임 번역·UI/대사 맞춤 교정)** — 원본에 없는 새 모드다.
    dotskills 가 직접 작성했고 프로젝트 전용 규칙은 `references/*-game-rules.md` 에 둔다. 게임 대사의 캐릭터별
    말투·제어 토큰·변수·줄바꿈·확정 용어집은 건드리지 않고, 이중 피동·직역 번역투·불필요한
    3인칭 대명사 반복만 다듬는 규칙과 프롬프트 주입용 요약 블록을 담는다.
- **상단 라우팅 `SKILL.md` 재작성**: 원본 본문을 그대로 두는 대신, 공통 원칙·모드 선택·작업
  루프만 담은 얇은 라우터로 새로 썼다. 상세는 `references/` 로 분리해 토큰을 아낀다.
- **장르 참고 파일은 원문 그대로**: `references/academic-papers.md`,
  `references/spoken-scripts.md` 는 원본을 그대로 옮겼다(내용 변경 없음, 줄바꿈만 저장소
  규약대로 LF 로 정규화).
- **상시 감시 없음**: 원본과 마찬가지로 `SessionStart` 훅·매 턴 주입을 쓰지 않는 온디맨드
  스킬이다. dotskills 의 다른 상시 스킬과 중복되지 않게 상시 활성화 블록을 넣지 않는다.
- **배치**: dotskills 설치기가 5개 호스트(Claude·Codex·Antigravity·OpenCode·Grok)의 스킬
  디렉터리로 민다(`scripts/lib/humanizer-ko-install.mjs`).

## 재배포 시

이 저장소를 공개로 전환하거나 재배포할 경우 MIT 라이선스에 따라 위 저작권 표시(Siqi
Chen · IsaacEryn)와 허가 문구(`LICENSE` 전문)를 반드시 포함해야 한다.
