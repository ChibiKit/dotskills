# 출처 (SOURCE)

- **원본**: impeccable — https://github.com/pbakaus/impeccable (Apache-2.0, 전문은 `LICENSE`)
- **커밋**: `fb46cc6e356253a5d9945c4e3667c20c3d699cc8` 의 `.claude/skills/impeccable` (스킬 4.9.1, 엔진 0.1.24)
- **원본의 제3자 고지**: `NOTICE.md` 를 원문 그대로 둔다. ios·android 참고 문서가 ehmo 의
  platform-design-skills(MIT)에서 왔다는 내용이다.

## 뺀 파일

- `reference/`: `generate.md`, `hooks.md`, `live-setup.md`, `live.md`
- `scripts/`: `live-browser-dom.js`, `live-browser-ignores.js`, `live-browser-session.js`,
  `live-browser.js`, `modern-screenshot.umd.js`

원본의 하위 에이전트 정의와 엔진 실행 파일도 싣지 않는다.

## 고친 파일

Apache-2.0 4(b)에 따라 고친 파일마다 고쳤다는 표시를 적었다.

- `SKILL.md`: 훅·live·generate 안내를 빼고 `Local rules` 와 회사 디자인 참고 안내를 더했다. 본문은 `reference/guide.md`,
  `reference/commands.md`, `reference/local-rules.md` 로 옮기고 여기에는 2KB 이하의 색인만 둔다.
- `reference/craft.md`, `reference/operate.md`: 옮긴 본문을 가리키게 링크만 바꿨다.
- `reference/`: `audit.md`, `colorize.md`, `critique.md`, `doctor.md`, `init.md`, `layout.md`, `polish.md`,
  `routing.md`, `typeset.md` 를 훅·live·CDP 연결 없이 쓰도록 고쳤다.
- `reference/adapt.native.md`, `reference/audit.native.md`: 접는 기기를 부르는 말만 바꿨다. 지침은 같다.
- `reference/extract.md`, `reference/harden.md`, `reference/optimize.md`: 불필요한 공백만 지웠다.
- `scripts/impeccable`, `scripts/impeccable.cmd`: `IMPECCABLE_BIN` 을 포함한 모든 엔진을
  실행할 때마다 `engine-checksums.txt` 의 sha256 과 맞춰 본다. 원본은 `.verified` 표식이 맞으면 캐시 검사를
  건너뛰지만 이 사본은 표식을 쓰지 않는다. PATH 와 현재 폴더에서는 엔진을 찾지 않는다.
- `scripts/command-metadata.json`: `live`, `generate` 항목과 live 언급을 지웠다. JSON 에는 주석을 달 수 없어 여기에만 적는다.

## 더한 파일

- `reference/brand-references.md`: 유명 기업 디자인을 찾아 참고하는 방법. dotskills 가 직접 썼다.
  [VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md)(MIT, Copyright (c) 2026 VoltAgent,
  커밋 `990a5dcc995de6690a4af28ad65c2cad0b2eb475` 를 확인)를 찾아 쓰는 법을 설명할 뿐 그 파일은 싣지 않는다.
  134개 가운데 50개는 재배포와 공개 저장소 게시를 금지하는 getdesign.md License 를 따로 적고 있다.
- `SOURCE.md`, `dotskills.plugin.json`, `LICENSE`(원본 저장소 루트에서 복사), `NOTICE.md`(같음)

## 엔진

첫 실행 때 실행기가 원본 릴리스에서 약 22MB 엔진을 받아 sha256 을 확인하고 `IMPECCABLE_HOME`(기본
`~/.impeccable`)에 둔다. 설치만으로는 아무것도 받지 않는다. 시스템 드라이브에 쓰면 안 되는 PC 에서는
`IMPECCABLE_HOME` 을 먼저 지정한다. `scripts/data/font-index.json`(1.1MB)은 엔진의 글꼴 찾기가 읽는다.

## 원본과 견주기

원본 커밋을 받아 `diff -r <원본>/.claude/skills/impeccable skills/impeccable` 을 실행한다.
