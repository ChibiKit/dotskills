# CHECKLIST — kind 읽기 샘플 (2026-11-09)
목표: kind 읽기 규칙을 Rust 와 Node 가 똑같이 읽는지 고정한다
갱신: 2026-11-09 09:00

자유 메모 줄 — 항목이 아니므로 그대로 남는다
- [ ] ID 없는 줄은 항목이 아니다 — kind: feature
- [ ] Z01 섹션 밖 항목 — kind: qa

## 기능 (진행 중 여러 개)
- [~] F01 랜딩 화면 만들기 — kind: feature, mode: parallel, urgency: P1
- [ ] F02 카피 다듬기 — kind: copy, after: F01
- [x] F03 끝난 QA — kind: qa, evidence: a, b, c
- [!] F04 막힌 릴리스 — kind: release, blocked: 사용자 결정
- [~] F05 데스크톱 조작 — kind: desktop, urgency: P0
- [~] F06 러스트 엔진 — kind: rust
- [ ] F07 인프라 정리 — kind: infra
- [ ] F08 작은 일 — kind: small

## 옛 항목과 이상한 값
- [ ] O01 kind 없는 옛 항목 — mode: solo
- [~] O02 속성이 아예 없는 옛 항목
- [ ] O03 철자 틀림 — kind: featur
- [ ] O04 빈 값 — kind: 
- [ ] O05 대문자 — kind: FEATURE
- [ ] O06 앞뒤 공백 — kind:   copy  
- [ ] O07 같은 키 두 번 — kind: qa, kind: desktop
- [ ] O08 제목에 구분자 — 안에 — kind: feature
- [ ] O09 여러 값 — kind: feature copy
- [ ] O10 한글 값 — kind: 기능
- [ ] O11 쉼표 값 — kind: feature, mode: solo

## 경계
- [ ] B01 🚀 이모지와 한글 제목 ✓ — kind: copy
- [ ] B02 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 가나다라마바사 — kind: feature
- [ ] B03 중복 ID 첫째 — kind: qa
- [ ] B03 중복 ID 둘째 — kind: small
  - [ ] X01 들여쓴 줄은 항목이 아니다 — kind: feature
```
## 울타리 안 가짜 섹션
- [ ] C01 코드 울타리 안은 항목이 아니다 — kind: feature
```
- [ ] B04 울타리 뒤 항목 — kind: desktop
~~~
- [ ] C02 물결 울타리 안도 아니다
~~~
- [ ] B05 마지막 항목 — kind: release, owner: codex
- [ ] a01 소문자 ID 는 항목이 아니다 — kind: qa
- [ ] AB 숫자 없는 ID 도 아니다 — kind: qa
- [X] C09 대문자 표식도 아니다 — kind: qa
- [ ] C10
- [ ] A1B2 숫자 섞인 ID — kind: copy
- [ ] E10 제목 뒤 공백이 남는다  
- [ ] E11 붙은 구분자 —kind: qa
- [ ] E12 속성 값에 쉼표 — evidence: x, y, kind: qa
- [ ] E13 키 모양이 아닌 조각 — kind: qa, 설명 없는 조각, mode: solo
