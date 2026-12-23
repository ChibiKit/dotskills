// 뼈대: 공개 모양만 둔다. 동작은 dual-track 과제 dspyw1 에서 구현한다.

/// Python 소스 경로인가: 마지막 구성요소(`/`·`\` 모두 구분자)가 `.py`·`.pyi`·`.pyw`(대소문자 무시)로 끝나고 그 앞 이름이 비어 있지 않다.
/// 폴더 이름은 보지 않고 디스크도 보지 않는다(어휘 판정). `lint::is_python_path` 와 같은 규칙이다.
pub fn is_python_source(path: &str) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or("").to_lowercase();
    [".py", ".pyi", ".pyw"].iter().any(|suffix| name.strip_suffix(suffix).is_some_and(|stem| !stem.is_empty()))
}
