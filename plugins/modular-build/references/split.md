# 파이썬 파일 나누기

## 분할 실행 (파이썬)

**선택 확장이다.** modular-build 의 지도 검사와 쓰기 훅은 Node 만으로 돌고, `scripts/split.py` 만 파이썬 3.9 이상이 필요하다.
파이썬이 없으면 이 도구만 못 쓴다. 이때는 새로 설치하지 말고 [boundaries](boundaries.md) §B 의 경계대로 직접 나눈 뒤 테스트를 돌린다.
`python` 이 PATH 에 없으면 아래 명령의 `python` 자리에 실행 파일 경로를 쓴다(`python3`, Windows 는 `py -3` 도 된다).

알려주기만 하는 도구의 절감은 0 이다. `scripts/split.py` 는 직접 옮긴다.

```bash
python ${CLAUDE_PLUGIN_ROOT}/scripts/split.py plan   <file>             # 계획만. 파일을 안 건드린다
python ${CLAUDE_PLUGIN_ROOT}/scripts/split.py apply  <file> [--force]   # 실행 + 검증 + 실패 시 롤백
python ${CLAUDE_PLUGIN_ROOT}/scripts/split.py revert <file> [--yes]     # 마지막 백업으로 복구, 조각 폴더는 백업으로 옮김
```

**무엇도 영구 삭제하지 않는다.** 치우는 `<파일이름>_parts/` 는 언제나 같은 폴더의
`.modular-build-backup/<UTC 시각>-<파일이름>_parts/` 로 옮기고 그 경로를 출력한다.

- `apply` 는 원본을 `.modular-build-backup/<파일이름>.<시각>` 에 복사한 뒤 쓰고, `_parts/.modular-build-manifest.json` 에
  쓴 파일(조각 + shim)과 sha256 을 남긴다.
- `revert` 는 가장 최근 `.modular-build-backup/<파일이름>.<시각>` 으로 원본을 되돌리고, `_parts/` 를 위 백업 경로로 옮긴다
  (그 안에 되돌리기 전 shim 사본 `<파일이름>.shim` 도 둔다). `_parts/` 가 없으면 덮어쓰기 전 파일을
  `.modular-build-backup/<UTC 시각>-<파일이름>.before-revert` 로 남긴다.
- `revert` 는 매니페스트와 대조해 apply 뒤 고치거나 지우거나 더한 조각·shim 이 있으면 **거부하고(exit 1) 목록을 보여준다.**
  매니페스트가 없어도 거부한다. 그래도 되돌리려면 `--yes` — 그때도 조각은 백업으로 옮길 뿐 지우지 않는다.
- 백업 폴더는 자동으로 비우지 않는다. 필요 없어지면 직접 지운다.

`${CLAUDE_PLUGIN_ROOT}` 는 Claude Code 가 채운다(위 `module-map.mjs` 도 같다). Codex 에서는 플러그인 폴더
`~/.codex/plugins/cache/dotskills/modular-build/<버전>/` 아래의 `scripts/` 를 쓴다.

**먼저 `plan` 을 보고 나서 `apply` 하라.** 계획은 읽기 전용이라 비용이 없다.

- `--force`: 조각을 담을 `<파일이름>_parts/` 폴더가 이미 있을 때만 의미가 있다. 없으면 `apply` 는 덮어쓰지 않고 멈춘다.
  `--force` 는 그 폴더를 덮어쓰지 않고 통째로 `.modular-build-backup/<UTC 시각>-<파일이름>_parts/` 로 옮긴 뒤 새로 쓴다.
  쓰기가 실패하면 원본을 복원하고, 반쯤 쓴 조각은 `…_parts-failed/` 로 옮기고, 기존 조각은 백업에서 복사해 되살린다(백업 사본은 남는다).
- 종료 코드: 0 성공, 1 거부·쪼갤 경계 없음·검증 실패·`_parts` 가 이미 있음(--force 없이)·쓰기 실패(되돌림)·백업 없음(revert)·
  revert 대상 조각이 매니페스트와 다르거나 매니페스트 없음(--yes 없이), 2 사용법 오류·파일 없음.

두 방식을 쓴다. 서로 참조하지 않는 최상위 정의는 연결 요소 경계에서만 잘라 별도 모듈로
옮긴다 — 조각 사이에 import 가 생기지 않으니 순환 import 가 불가능하다. 600줄 넘는 클래스는
메서드 묶음을 믹스인으로 뺀다. 메서드끼리는 `self` 로 부르므로 이쪽이 오히려 더 안전하다.

원본 파일은 같은 이름을 그대로 내보내는 shim 으로 남는다. **부르는 쪽은 고칠 것이 없다.**

### 무엇을 보장하고 무엇을 보장하지 않나

쓰기 전에 문법, 최상위 이름 집합, 클래스별 메서드 집합, 옮긴 줄 수를 원본과 대조한다.
하나라도 어긋나면 **아무것도 쓰지 않는다.** 코드는 원문 그대로 옮기고, 쓰기 전에 원본을
`.modular-build-backup/` 에 남긴다.

런타임 동작은 보장하지 않는다. `apply` 뒤에 테스트를 돌려라.

`__file__` 은 원본 경로로 다시 묶는다. 조각이 한 단계 깊은 디렉터리에 놓이므로 그냥 두면
`Path(__file__).parent.parent` 류가 다른 곳을 가리킨다. `if __name__ == "__main__"` 블록은
shim 에 남는다 — 실행되는 파일이 거기이므로 그 자리가 원본과 같은 의미다. shim 의 import 는
상대·절대 두 형태를 두어 `python 파일.py` 직접 실행도 그대로 된다.

**바뀌는 것이 하나 있다. 클래스의 MRO 에 믹스인이 들어간다.** `__mro__` 나 `__bases__` 를
직접 읽는 코드가 있으면 결과가 달라진다.

거부하는 경우도 있다. 이름 맹글링(`self.__x`)을 쓰는 메서드는 옮기면 이름이 달라져 깨지므로
그 클래스는 손대지 않는다. 같은 이름의 최상위 정의가 여러 번 나오는 파일도 거부한다.

모듈 실행 시점에 필요한 정의는 옮기지 않고 `_common.py` 에 원래 순서대로 남긴다.
`DEFAULT = _read_default()` 처럼 대입이 함수를 부르면 그 함수가 먼저 정의돼 있어야 한다.

### 임계 조정

`SPLIT_BIG_CLASS`(기본 600) `SPLIT_TARGET`(600) `SPLIT_MIN`(80) `SPLIT_MIN_METHODS`(4)
환경변수로 덮는다. 기본값은 hard 800 과 짝을 이룬다 — 800 넘는 파일을 600 짜리 조각으로
나누면 모든 조각이 임계 아래로 내려간다.
