# 체크리스트 쓰기

## 체크리스트 (`CHECKLIST.md`)

저널이 **근거**를 남긴다면 체크리스트는 **방향**을 잡는다 — 무엇이 남았고, 무엇을 지금 할 수 있는가.
git 저장소 루트의 `CHECKLIST.md` 하나를 쓴다. 형식:

```markdown
# CHECKLIST — 친구 알파 (2026-11-08)
목표: <한 줄>
갱신: 2026-11-06 18:40

## 엔진 지원
- [x] E01 RPG Maker MV/MZ 번역·적용·복원 — mode: parallel, evidence: 확정-1
- [~] E02 Ren'Py .rpyc 읽기 — mode: solo, after: E01, owner: codex
- [ ] I01 이미지 번역 Unity — mode: parallel, after: E02
- [!] S01 운영 배포 — blocked: 사용자 결정
```

상태는 `[ ]` 할 일 · `[~]` 진행 중 · `[x]` 완료 · `[!]` 막힘. ` — ` 뒤는 `키: 값` 을 `, ` 로 잇는다
(`mode` parallel|solo, `after` 선행 id 를 `+` 로, `owner`, `evidence`, `blocked`, `jev`).
항목이 아닌 줄은 손대지 않는다. **다음 실행 가능** = `[ ]` 중 `after` 가 모두 완료인 새 후보(`[!]` 막힘은 사용자 결정 대기 등이라 뺀다). `[~]` 진행 중 항목은 후보와 섞지 않고 **진행 중(이어서)** 묶음으로 따로 보인다(정렬 규칙은 같다).

```bash
J=~/.claude/skills/project-journal/scripts/journal.mjs
node $J checklist show [--all]                                   # 섹션별 진행·진행 중·막힘·다음 실행 가능
node $J checklist add "엔진 지원" "Unity 자산 읽기" --kind feature [--id E|E05] [--mode parallel|solo] [--after E01+E02]
node $J checklist start E02                                      # [~]
node $J checklist done E02 --evidence "pytest 12 passed"         # [x] 선행이 미완료면 거절 (--force)
node $J checklist block S01 --reason "사용자 결정"                # [!]
node $J checklist todo S01                                       # [ ] (막힘 사유는 지운다)
node $J checklist triage [E02 I01]                               # mode·after 를 Jev 에 묻는다
```

- id 를 안 주면 그 섹션 마지막 항목의 접두사로 다음 번호를 붙인다(`--id E` 는 접두사만 지정).
- 모든 쓰기는 `CHECKLIST.md.lock` 잠금 안에서 읽고-고치고-쓴다(10분 넘은 잠금은 낡은 것으로 치운다).
  고유한 임시 파일에 쓴 뒤 rename 하고, CRLF/LF·BOM 을 지킨다. 쓰면 `갱신:` 줄이 바뀐다.
- `triage` 는 mode 가 없는 할 일(또는 준 id)마다 Jev `choice` 를 두 번 부른다 — 병렬/단독, 그리고
  목록 안의 가장 이른 선행 항목(없으면 none). 체크리스트 전체가 state 로 나간다. **확신 0.5 이상일 때만**
  `mode:`·`after:` 를 쓰고 `jev: <답> <확신>` 을 남긴다. 낮으면 "Jev 판정 보류" 만 찍고 그대로 둔다.
  Jev 를 못 쓰면(키 없음·exit 3) 알리고 아무것도 바꾸지 않는다(exit 3). 추측하지 않는다.
- 세션 시작·압축 전후 훅이 진행 중·막힘·다음 실행 가능 3개를 짧게 넣는다. session-workflow 는 매 프롬프트에 넣는다.

**규칙.** 새 일·사용자가 말한 요구는 먼저 체크리스트에 항목으로 넣고, 끝나면 바로 완료로 바꾼다.
다음 할 일은 체크리스트의 '다음 실행 가능' 항목에서 고른다. 병렬/단독/순서는 triage(Jev)로 정하고
확신이 낮으면 직접 판단 근거를 남긴다. 서로 파일·브랜치·자원이 충돌하지 않는 병행 가능 작업은 `parallel-orchestration` 스킬을 따라 PC 자원(CPU·RAM·VRAM·디스크)과 다른 활성 세션을 점검하며(`orchestration` 스킬·멀티에이전트·워크트리 활용) 자동으로 병행 배치한다.
