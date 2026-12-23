# 출처 (SOURCE)

- **원본**: One Skill to Rule Them All — task-observer
- **저장소**: https://github.com/rebelytics/one-skill-to-rule-them-all
- **저자**: Eoghan Henn and contributors (rebelytics.com)
- **원본 라이선스**: Creative Commons Attribution 4.0 International (CC BY 4.0)
  — 전문은 같은 디렉터리 `LICENSE`(원문 그대로, 수정 없음).
- **원본 참고 버전**: `skills/task-observer/SKILL.md` v3.15.4 (main 브랜치, 2026-12 열람).

## 이 사본의 성격

이 디렉터리는 원본을 그대로 옮긴 사본이 **아니다**. 원본의 *개념*(작업 중 생긴 마찰을
근거 있는 스킬 변경으로 바꾼다)을 dotskills 환경에 맞춰 **경량·온디맨드로 재작성**한
파생물이다. CC BY 4.0 의 저작자 표시 의무에 따라 저자·출처·라이선스를 `SKILL.md`
frontmatter·본문, 이 파일, 저장소 `NOTICE` 에 표기한다.

## 원본과 달라진 점 (변경 내역)

- **상시 감시 제거**: 원본의 세션 시작 스캔, 3턴마다 체크포인트, 전용 관찰 로그
  디렉터리(`skill-observations/`), `SessionStart` 훅, 매 턴 활성화 블록을 모두 뺐다.
  (dotskills 는 `korean-reply`·`dm`·`project-journal`·`gortex`·`modular-build` 가 이미
  매 턴 동작하므로 프롬프트 비대화·토큰 낭비를 피한다.)
- **저장소 재사용**: 원본이 새로 만드는 관찰 로그 대신, 이미 쌓인 기록만 읽는다 —
  `~/.dotskills/worklog/*.md`, 프로젝트 `JOURNAL.md`·`CHECKLIST.md`, decision-memory
  (`dm`), `~/.dotskills/state/skill-review-*.json`.
- **온디맨드화**: 사용자 요청 시 또는 주 1회 읽기 전용 리뷰로만 동작한다.
- **스크립트 미포함**: 원본의 12개 bash 스크립트(id 채번·스캔·아카이브 등)는 전용
  로그가 없으므로 포함하지 않는다. 절차는 `SKILL.md` 와 `references/weekly-review.md`
  의 문서로 대체했다.
- **문서 언어**: dotskills 다른 스킬과 맞춰 한국어로 작성했다.
- **승인 게이트 유지**: 원본의 "제안만, 사용자 승인 전 수정 금지" 원칙과 "같은 규칙 2회
  위반 → 구조적 차단" 원칙은 그대로 가져왔다.

## 재배포 시

이 저장소를 공개로 전환하거나 재배포할 경우 CC BY 4.0 에 따라 위 저작자 표시(저자·
원본 링크·라이선스)를 반드시 포함해야 한다.
