---
name: modular-build
description: 프로젝트를 강제로 모듈화하고 MODULE_MAP.md를 유지하는 규율. 새 기능을 구현하기 전, 파일이 커질 때, 모듈을 추가·이동·삭제할 때, "어디에 구현해야 하냐"·"이 파일 너무 크다"·"구조 좀 정리하자"·"모듈화 해줘"·"지도 갱신"이라고 할 때 실행한다. 큰 파일을 통째로 읽느라 낭비되는 토큰을 줄이고, 지도가 낡아 같은 조사를 반복하는 것을 기계적으로 차단한다.
---

# 강제 모듈화 (modular-build)

한 번의 변경이 읽어야 하는 코드량을 줄인다. 낡은 지도는 손해다.

- 코디네이터와 워커는 착수 전에 `JOURNAL.md`와 `MODULE_MAP.md`를 먼저 읽고, 마감 전에 두 파일이 최신인지 확인한다.
- 파일을 추가·이동·삭제했으면 지도를 고치고 `node ${CLAUDE_PLUGIN_ROOT}/scripts/module-map.mjs check` 를 통과시킨다. 이번 변경분이 실패하면 커밋하지 않는다.
- 설계 의도는 소스 첫 문서 주석 한 줄에 쓴다. `dotskills map index` 후 `dotskills map query 키워드`로 후보를 좁힌다. 하위 지도와 링크는 `node ${CLAUDE_PLUGIN_ROOT}/scripts/module-map.mjs check --recursive`로 검증한다.
- hard 800줄을 넘은 파일은 코드를 더 넣기 전에 나눈다.

때에 맞는 파일을 읽고 따른다. 그 안의 `CLAUDE_PLUGIN_ROOT` 는 `${CLAUDE_PLUGIN_ROOT}` 다.

| 때 | 파일 |
|---|---|
| 처음 쓸 때, 기록·코디네이터 점검, 금지 | [usage](references/usage.md) |
| §A 착수 전 위치, §B 경계·크기 | [boundaries](references/boundaries.md) |
| §C 지도 갱신, §D 신규 도입 | [map](references/map.md) |
| (선택, 파이썬 3.9+) 파이썬 파일 분할 실행 | [split](references/split.md) |
