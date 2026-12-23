---
name: gortex
description: Gortex 코드 그래프(AST·호출자·영향도) MCP 및 훅 규율. 심볼 추적·영향 분석은 전체 파일 읽기보다 Gortex 도구(explore·analyze·change 또는 gortex query)를 먼저 쓰고, 경계·문서화는 modular-build(MODULE_MAP.md)와 함께 운용합니다.
version: 1.0.1
---

# Gortex — 그래프 기반 코드 탐색과 선택적 통읽기 차단

Gortex 는 저장소의 심볼·호출 관계·타입·영향 범위를 로컬 데몬 그래프에 색인하고, Claude Code·Codex CLI·Antigravity(Orca 포함)에 `compact`(`facade-v1`) MCP 표면과 라이프사이클 훅을 제공합니다.

## `modular-build` 와의 역할 분담

- **구조/경계·줄 수 규율 (`modular-build`)**: `MODULE_MAP.md` 의 모듈 책임·금지 규칙, 400/800줄 임계, `scripts/module-map.mjs check` 와 `on-write.mjs` 훅은 그대로 유지됩니다.
- **실시간 코드 그래프 (`gortex`)**: "누가 이 함수를 부르는가", "이 타입을 구현한 곳", "수정 시 영향 범위" 같은 구조 질의는 `MODULE_MAP` 을 읽은 뒤 Gortex MCP/CLI 로 즉시 조회합니다.

## 기본 작업 순서

1. **탐색**: `explore`(심볼·파일 위치 파악) 또는 `gortex query callers|usages|symbol` 로 정확한 파일과 줄 범위를 먼저 찾습니다.
2. **구간 읽기**: 400줄을 넘는 소스 파일은 줄 범위(`StartLine`/`EndLine` 또는 `offset`/`limit`)를 지정해 필요한 블록만 읽습니다.
3. **변경 전 영향 확인**: 여러 모듈이 얽힌 수정 전에는 `analyze` / `change`(`detect_changes`, `diff_context`)로 호출자·테스트 영향을 봅니다.
4. **문자열·오류 코드·주석 검색**: AST 가 색인하지 않는 리터럴 문구·로그 문자열·설정 키는 `rg` / `grep_search` 로 찾습니다.

## 대형 모노레포 팁

- 추적 제외가 필요한 로컬 산출물 폴더(`.dualtrack/`, 대용량 픽스처 등)가 있으면 저장소 루트 `.gortexignore` 로 제외해 초기 색인 시간과 RAM 을 줄입니다.
- 타입/시맨틱 분석 비용이 과할 때는 MCP 인자에 `--no-semantic` 을 추가해 구문/호출 그래프 위주로 가볍게 운용할 수 있습니다.
