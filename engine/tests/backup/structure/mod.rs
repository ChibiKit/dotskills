// ds11c1r 계약 시험 3/3: 백업 모듈 소스의 구조를 글자로 고정한다(정적 검사 7건, Windows·Linux 공통, 파일 시스템은 읽기만).
// 행동으로는 증명할 수 없는 "주변 권한 호출 없음"(R2) · "홈은 정확히 한 번 연다"(R1) · "손으로 만든 링크·경로 검사 없음" ·
// "임시 파일은 cap-tempfile 로 만들고 0600 으로 좁힌 뒤에만 `replace` 로 게시한다" · "손으로 만든 임시 이름 없음"을 소스 글자로 본다.
// 의존성 고정(cap-std·cap-tempfile 은 `[dependencies]`, tempfile 은 `[dev-dependencies]`)도 여기서 본다.
//
// GPT 98-D-PRE 의 우회(별칭 import · 공백으로 쪼갠 경로 · 한 번만 적힌 헬퍼를 두 번 호출 · `Dir::open_parent_dir`)는 모두 한 부류 — "`Dir` 핸들 밖으로 나가는 호출이 소스에 있다" — 의 변형이다.
// 그래서 반례 하나씩 막지 않고 검사를 부류로 올렸다: (1) 정규화기 (2) `use` 해석기 (3) 외부 이름 허용 목록 (4) `cap_std` 바깥으로 나가는 길 금지 (5) "한 번 연다"를 호출 지점이 아니라 호출 구조로 (6) 검사 도구 자체 시험.
// 검사 도구 자체를 나쁜 소스 모음으로 시험한다(`structure_checker_catches_every_bypass_form`): 나쁜 것은 반드시 걸리고 좋은 것은 반드시 통과한다.
// 모든 새 검사는 주석·문자열을 지우고 정규화한 소스(`check_source`) 위에서 한다. 기존 검사식(`BANNED` 목록 등)은 `check_source` 안의 보조 검사로 남아 있다.
//
// GPT 99-D-PRE2 의 시험 쪽 지적(2번·3번)도 같은 방식으로 부류째 닫았다(각 부류의 서로 다른 철자 둘 이상을 `structure_checker_catches_every_bypass_form` 의 나쁜 소스에, 대조를 좋은 소스에 넣었다):
//  - 경로의 주변 권한 메서드(`method:`) — 이름 추측이 아니라 허용 목록. 금지 집합 {exists·try_exists·is_dir·is_file·is_symlink·metadata·symlink_metadata·read_dir·read_link·canonicalize} 에서
//    UFCS(`Path::read_dir(p)`·`std::path::Path::metadata(p)`)는 무조건 금지, 인자 없는 `.m()` 는 받는 식이 파일 종류·파일 핸들 이름일 때만 통과(`p.metadata()`·`x.read_link()`·`dir.join(..).is_symlink()` 는 걸린다). 인자 있는 `Dir` 메서드는 통과.
//  - 매크로(`macro:`)·FFI(`ffi:`) — 정규화가 `include !(..)` 의 공백을 지운다. {include·include_str·include_bytes·env·option_env·asm·global_asm·concat_idents} 매크로와 소스 전체의 `unsafe`·`extern`·`#[link`·`#[path`·`#[macro_use` 를 막는다.
//  - 홈 열기의 반복(`open:`) — `open_ambient_dir(` 직접 호출 지점도 opener 호출과 같은 규칙(반복문·클로저 밖)으로 본다.
//  - 임시 파일 권한 순서(`perm:`) — `new → set_permissions(0o600)? → 첫 쓰기 → replace`. 쓴 뒤 chmod · `let _ =`/`.ok()`/`unwrap_or` 로 삼킨 결과 · 없음 · 다른 모드는 빨강이다.
//
// 정직한 한계(실행당 횟수는 정적으로 증명할 수 없다): "홈을 한 번 연다"는 호출 구조로 본다 — `open_ambient_dir(` 이 든 함수(`opener`)가 하나뿐이고, `opener` 를 부르는 곳은 모두
// 공개 함수 본문 안이며 본문 하나에서 최대 한 번이고 반복문·클로저 안이 아니다. 공개 함수가 비공개 도우미를 거쳐 `opener` 를 간접으로 여러 번 부르는 길이나 재귀는 이 검사가 못 본다.
// 그 호출 경로는 Claude 코드 읽기 검수의 필수 항목이다. `opener` 가 `open` 처럼 흔한 이름이면 같은 이름의 메서드 호출(`dir.open(..)`)도 호출로 세어 오탐할 수 있다(고유한 이름을 쓴다).
// 허용 목록 규칙으로 막는 것: `crate::backup::` 밖의 `crate::`·루트(`mod.rs`/`backup.rs`)의 `super::`·`super::super`·인라인 `mod x { }`·`extern crate`·`macro_rules!`, `std` 의 파일 시스템·환경·프로세스·OS 하위 경로.
// 백업 모듈은 `backup.rs` 한 파일이거나 `backup/` 아래 평평한 하위 모듈이다(1회차 BLOCKED: 851줄이 800줄 한도 초과). 모든 파일에 같은 성질을 적용한다.
// 파일 단위 규칙(`use:`·`path:`·`forbidden:`·`method:`·`macro:`·`ffi:`·`ambient:`·`hand:`·`escape:`)은 파일마다, 모듈 전체 규칙(`open:`·`perm:`·`ambient_authority()` 개수)은 이어 붙인 소스에서 판정한다. 구조 위반은 `module:`.
//
// 후보(dt/ds11c1 ebb35c8)에서 읽기로 본 바(실행한 것이 아니다): 후보는 `std::fs`·`store_link`·`canonical_home`·고정 임시 이름 `manifest.json.tmp` 를 쓰고 `cap_tempfile` 이 없으므로
// `backup_source_has_no_ambient_filesystem_access`·`..._opens_the_home_exactly_once`(`open_ambient_dir(` 가 0번)·`..._no_hand_rolled_link_or_path_checks`·`..._publishes_temp_files_only_after_setting_private_mode`·`..._uses_cap_tempfile_...` 5건이 빨강이다.
// `cargo_manifest_pins_cap_std_exactly`(Cargo.toml 의 고정은 계약에 이미 있음)와 `structure_checker_catches_every_bypass_form`(소스를 읽지 않는 도구 시험)은 후보에서도 초록이다.
// 새로 닫은 부류(`method:`·`macro:`·`ffi:`·`perm:`)는 후보에서 따로 빨강을 더하지 않는다 — 후보는 이미 위 5건에서 빨강이다(`std::fs`·`.exists()` 등). 새 부류의 정확성은 소스를 읽지 않는 자체 시험이 지킨다.
// 총 7건(이름·건수 불변: 새 시험을 만들지 않고 한 시험이 모음으로 돈다).
// 일반 사용자 실행은 소스 폴더를 못 읽을 수 있다(환경: 구조 시험은 root 또는 이 PC 에서 본다).
// 구현 과제는 이 파일을 고칠 수 없다.
#![allow(dead_code)]
use std::collections::BTreeSet;
use std::path::Path;
use lex::*;
use names::*;
use flow::*;
use calls::*;

mod lex;
mod names;
mod flow;
mod calls;
mod self_test;

// ---------------------------------------------------------------- 검사 묶음

/// (1)~(5) 와 보조 검사를 한 번에 돌려 위반 목록을 돌려준다. 위반 한 줄은 종류 표지로 시작한다:
/// `ambient:` · `hand:` (기존 보조 검사) · `use:` · `path:` · `forbidden:` · `escape:` · `open:` · `method:` · `macro:` · `ffi:` · `perm:`. 빈 목록이면 통과다.
/// 입력은 주석·문자열을 지우지 않은 원본 소스다(이 함수가 지운다). `open_ambient_dir(`·`ambient_authority()` 가 정확히 하나인지는 여기서 보지 않는다
/// (둘 이상만 위반; 정확히 하나는 `backup_source_opens_the_home_exactly_once` 가 센다).
fn check_source(raw: &str) -> Vec<String> {
    let mut v = file_violations(raw, None);
    v.extend(whole_violations(&normalize(&strip(raw))));
    v
}

/// 파일 하나에 적용하는 규칙(`ambient:`·`hand:`·`use:`·`path:`·`forbidden:`·`escape:`·`method:`·`macro:`·`ffi:`).
/// `ctx` 가 `None` 이면 단일 `backup.rs` 규칙(하위 모듈·`crate::`·`super::` 모두 금지), 있으면 모듈 안의 한 파일 규칙이다.
/// 파일끼리 `use` 로 들인 이름을 섞지 않는다(한 파일의 별칭이 다른 파일의 본문 경로를 통과시키지 못한다).
fn file_violations(raw: &str, ctx: Option<&ModCtx>) -> Vec<String> {
    let stripped = strip(raw);
    let norm = normalize(&stripped);
    let mut v = Vec::new();
    v.extend(aux_ambient(&stripped));
    v.extend(aux_hand_rolled(&stripped));
    let uses = use_spans(&norm);
    let mut imported: BTreeSet<String> = BTreeSet::new();
    if let Some(c) = ctx {
        // 선언된 하위 모듈 이름은 `use` 로 들인 이름과 같은 취급(본문 경로의 첫 성분으로 허용).
        imported.extend(c.declared.iter().cloned());
    }
    for (full, alias) in use_paths(&norm, &uses) {
        if let Some(why) = use_violation(&full, ctx) {
            v.push(format!("use: {full} ... {why}"));
        }
        let name = alias.unwrap_or_else(|| full.rsplit("::").next().unwrap_or("").to_owned());
        if !name.is_empty() && name != "*" {
            imported.insert(name);
        }
    }
    let mut blank = uses.clone();
    blank.extend(attr_spans(&norm));
    let body = blank_spans(&norm, &blank);
    v.extend(body_path_violations(&body, &imported, ctx));
    v.extend(forbidden_constructs_with(&norm, ctx.is_some_and(|c| c.is_root)).0);
    v.extend(escape_violations(&norm, &literals_of(raw)));
    v.extend(ambient_method_violations(&norm));
    v.extend(macro_violations(&norm));
    v.extend(ffi_violations(&norm));
    v
}

/// 모듈 전체(이어 붙인 정규화 소스)에서 판정하는 규칙: 홈 열기 호출 구조(`open:`) · `ambient_authority(` 개수(`escape:`) · 임시 파일 권한 순서(`perm:`).
/// 함수 이름이 파일을 가로질러 하나로 합쳐지므로 홈 열기 함수는 모듈 전체에서 하나여야 한다.
fn whole_violations(norm: &str) -> Vec<String> {
    let mut v = authority_violations(norm);
    v.extend(open_structure(norm));
    v.extend(temp_publish_violations(norm));
    v
}

/// 모듈 파일 이름이 가리키는 자리: 단일 루트 · `mod.rs` 루트 · `backup/` 바로 아래 형제(이름) · 그 밖(하위 폴더·모듈 밖).
enum Slot {
    RootSingle,
    RootMod,
    Sibling(String),
    Other,
}

/// 파일 이름은 `src` 기준 상대 경로다: `backup.rs` · `backup/mod.rs` · `backup/<이름>.rs`.
fn slot_of(name: &str) -> Slot {
    if name == "backup.rs" {
        return Slot::RootSingle;
    }
    if name == "backup/mod.rs" {
        return Slot::RootMod;
    }
    if let Some(rest) = name.strip_prefix("backup/") {
        if let Some(stem) = rest.strip_suffix(".rs") {
            if !stem.is_empty() && !stem.contains('/') {
                return Slot::Sibling(stem.to_owned());
            }
        }
    }
    Slot::Other
}

/// 백업 모듈의 모든 파일(`(src 기준 상대 이름, 원문)`)을 판정한다. 순수 함수: 디스크를 읽지 않는다.
/// 모양은 두 가지뿐이다 — 단일 `backup.rs`(= `check_source` 와 결과가 같다), 또는 `backup/mod.rs` + 같은 폴더의 형제 파일들.
/// 구조 위반(`module:`): `backup.rs` 와 `backup/` 동시 존재 · 루트 없음 · 하위 폴더·모듈 밖 파일 · 루트가 선언한 `mod x;` 의 파일 없음 · 어디서도 선언되지 않은 고아 형제 파일.
/// 파일 단위 규칙은 파일마다, 홈 열기·권한 순서·`ambient_authority(` 개수는 이어 붙인 소스(루트 먼저, 나머지 이름순)에서 본다.
fn check_module(files: &[(&str, &str)]) -> Vec<String> {
    if files.len() == 1 && files[0].0 == "backup.rs" {
        return check_source(files[0].1);
    }
    let mut ordered: Vec<(&str, &str)> = files.to_vec();
    ordered.sort_by_key(|(n, _)| module_order(n));
    let mut v = Vec::new();
    let roots: Vec<&(&str, &str)> = ordered.iter().filter(|(n, _)| matches!(slot_of(n), Slot::RootSingle | Slot::RootMod)).collect();
    if roots.is_empty() {
        v.push("module: 루트(backup.rs 또는 backup/mod.rs)가 없다".to_owned());
    }
    if roots.len() > 1 {
        v.push("module: backup.rs 와 backup/mod.rs 가 함께 있다(둘 중 하나여야 한다, 컴파일러도 거절한다)".to_owned());
    }
    // 루트들이 선언한 하위 모듈 이름.
    let mut declared: BTreeSet<String> = BTreeSet::new();
    for (_, raw) in &roots {
        let (_, names) = forbidden_constructs_with(&normalize(&strip(raw)), true);
        declared.extend(names);
    }
    let mut siblings: BTreeSet<String> = BTreeSet::new();
    for (name, _) in &ordered {
        match slot_of(name) {
            Slot::Sibling(stem) => {
                siblings.insert(stem);
            }
            Slot::Other => v.push(format!("module: {name} 은 허용된 자리가 아니다(평평한 backup/<이름>.rs 만 허용, 하위 폴더·모듈 밖 파일 금지)")),
            _ => {}
        }
    }
    for d in &declared {
        if !siblings.contains(d) {
            v.push(format!("module: `mod {d};` 로 선언했지만 backup/{d}.rs 파일이 없다"));
        }
    }
    for s in &siblings {
        if !declared.contains(s) {
            v.push(format!("module: backup/{s}.rs 는 어느 파일에서도 `mod {s};` 로 선언되지 않았다(고아 파일, 컴파일되지 않는 곳에 숨길 수 있다)"));
        }
    }
    // 파일 단위 규칙.
    for (name, raw) in &ordered {
        let is_root = matches!(slot_of(name), Slot::RootSingle | Slot::RootMod);
        let ctx = ModCtx { declared: declared.clone(), is_root };
        for item in file_violations(raw, Some(&ctx)) {
            v.push(format!("{item} [파일: {name}]"));
        }
    }
    // 모듈 전체 규칙: 주석·문자열을 파일마다 지운 뒤 이어 붙여 정규화한다(한 파일의 열린 주석이 다음 파일을 삼키지 못하게).
    let joined = ordered.iter().map(|(_, raw)| strip(raw)).collect::<Vec<_>>().join("\n");
    v.extend(whole_violations(&normalize(&joined)));
    v
}

fn tagged(all: Vec<String>, tags: &[&str]) -> Vec<String> {
    all.into_iter().filter(|v| tags.iter().any(|t| v.starts_with(t))).collect()
}

// ---------------------------------------------------------------- 시험

#[test]
fn cargo_manifest_pins_cap_std_exactly() {
    let text = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).expect("Cargo.toml");
    let mut section = String::new();
    let (mut cap_std, mut cap_tempfile, mut tempfile) = (false, false, false);
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            section = line.to_owned();
            continue;
        }
        let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
        if section == "[dependencies]" && compact == "cap-std=\"=4.0.3\"" {
            cap_std = true;
        }
        if section == "[dependencies]" && compact == "cap-tempfile=\"=4.0.3\"" {
            cap_tempfile = true;
        }
        if section == "[dev-dependencies]" && compact == "tempfile=\"=3.27.0\"" {
            tempfile = true;
        }
    }
    assert!(cap_std, "[dependencies] 에 cap-std = \"=4.0.3\" 이 있어야 한다");
    assert!(cap_tempfile, "[dependencies] 에 cap-tempfile = \"=4.0.3\" 이 있어야 한다");
    assert!(tempfile, "[dev-dependencies] 에 tempfile = \"=3.27.0\" 이 있어야 한다");
}

#[test]
fn backup_source_has_no_ambient_filesystem_access() {
    // 기존 `BANNED` 보조 검사(`ambient:`) + 외부 이름 허용 목록·별칭 추적·`cap_std` 바깥으로 나가는 길 금지(`use:`·`path:`·`forbidden:`·`escape:`).
    strip_sanity();
    // 경로의 주변 권한 메서드(`method:`)·파일을 여는 매크로(`macro:`)·FFI(`ffi:`)도 여기서 본다.
    // 모듈의 모든 파일에 적용한다(`module:` 은 모듈 구조 위반: 고아 파일·하위 폴더·없는 모듈 파일·`backup.rs` 와 `backup/` 동시 존재).
    let found = tagged(check_real_module(), &["ambient:", "use:", "path:", "forbidden:", "escape:", "method:", "macro:", "ffi:", "module:"]);
    assert!(found.is_empty(), "주변 권한으로 파일 시스템에 닿거나 Dir 핸들 밖으로 나가는 코드가 있다: {found:#?}");
}

#[test]
fn backup_source_opens_the_home_exactly_once() {
    let src = backup_source();
    assert_eq!(find_all(&src, "open_ambient_dir(").len(), 1, "open_ambient_dir( 는 정확히 한 군데에만 있어야 한다");
    assert_eq!(find_all(&src, "ambient_authority()").len(), 1, "ambient_authority() 는 정확히 한 군데에만 있어야 한다");
    // 호출 구조: opener 하나, 호출은 공개 함수 본문에서 최대 한 번, 반복문·클로저 밖.
    let found = tagged(check_real_module(), &["open:"]);
    assert!(found.is_empty(), "홈을 여는 호출 구조가 규칙을 어긴다: {found:#?}");
}

#[test]
fn backup_source_has_no_hand_rolled_link_or_path_checks() {
    // 후보(ds11c1 5회차)가 경로 문자열로 여는 검사에 쓴 이름들. 홈 밖·링크 이탈은 `Dir` 가 막는 것이지 우리가 검사하는 것이 아니다.
    let found = tagged(check_real_module(), &["hand:"]);
    assert!(found.is_empty(), "손으로 만든 링크·경로 검사의 흔적이 있다: {found:#?}");
}

/// `src[open..]` 의 `(` 바로 뒤부터 짝이 맞는 `)` 까지 최상위에 쉼표가 있는지. `.replace(a, b)` 같은 문자열 치환(인자 둘)과
/// `TempFile::replace(self, name)`(인자 하나)을 가르는 데 쓴다. 문자열·주석은 이미 지워진 소스를 받는다.
fn has_top_level_comma(src: &str, open: usize) -> bool {
    let mut depth = 0;
    for ch in src[open..].chars() {
        match ch {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => {
                depth -= 1;
                if depth <= 0 {
                    return false;
                }
            }
            ',' if depth == 1 => return true,
            _ => {}
        }
    }
    false
}

#[test]
fn backup_source_publishes_temp_files_only_after_setting_private_mode() {
    // cap-tempfile 의 임시 파일 기본 모드는 `0666 & !umask` 다. 계약은 0600 이므로 만든 직후·바이트를 쓰기 전·게시(`replace`) 앞에서
    // `set_permissions(0o600)` 으로 좁혀야 한다. 게시 뒤에 좁히면 그 사이 다른 사용자가 열 수 있다(대표 결함 D6').
    // 행동으로는 게시 순간의 창을 잡을 수 없으므로 순서를 글자로 고정한다: `TempFile::new(` → (`set_permissions` + `0o600`) → `.replace(`.
    // 본 검사는 이 시험 끝의 `perm:` 검사(R5a)다: 권한 설정이 성공(전파)해야 하고 첫 쓰기가 그 뒤여야 한다. 아래 앞 절은 보조(존재만 본다).
    // 유닉스 전용 코드(`#[cfg(unix)]` 안)도 글자로 센다. 인자가 둘인 `.replace(a, b)`(문자열 치환)는 게시가 아니므로 건너뛴다.
    let src = backup_source();
    let news = find_all(&src, "TempFile::new(");
    assert!(!news.is_empty(), "TempFile::new( 로 임시 파일을 만들어야 한다");
    let publishes: Vec<usize> = find_all(&src, ".replace(")
        .into_iter()
        .filter(|&at| !has_top_level_comma(&src, at + ".replace".len()))
        .collect();
    assert!(!publishes.is_empty(), "임시 파일을 .replace( 로 게시해야 한다");
    let mut bad = Vec::new();
    for at in publishes {
        let Some(&made) = news.iter().rev().find(|&&n| n < at) else {
            bad.push(format!(".replace( 줄 {} 앞에 TempFile::new( 가 없다", line_of(&src, at)));
            continue;
        };
        let between = &src[made..at];
        for needle in ["0o600", "set_permissions"] {
            if !between.contains(needle) {
                bad.push(format!(
                    "줄 {} 의 .replace( 앞, 줄 {} 의 TempFile::new( 와의 사이에 {needle} 가 없다(만들고 → 권한 → 게시 순서)",
                    line_of(&src, at),
                    line_of(&src, made)
                ));
            }
        }
    }
    assert!(bad.is_empty(), "{bad:?}");
    // R5a: 권한 설정 성공 → 첫 쓰기 → 게시.
    let order = tagged(check_real_module(), &["perm:"]);
    assert!(order.is_empty(), "임시 파일의 권한 설정이 첫 쓰기보다 앞서 성공해야 한다: {order:#?}");
}

#[test]
fn backup_source_uses_cap_tempfile_not_hand_rolled_temp_names() {
    // 고정 임시 이름(`manifest.json.tmp`)이 앞선 실패의 잔해·같은 이름의 폴더·링크로 재시도를 막던 부류(94-D P2)를,
    // 이름이 무작위인 cap-tempfile 로 바꿔 구조째 없앤다. 손으로 임시 이름을 만든 흔적이 다시 생기면 그 부류가 돌아온 것이다.
    let src = backup_source();
    assert!(
        !find_all(&src, "use cap_tempfile").is_empty() || !find_all(&src, "cap_tempfile::").is_empty(),
        "cap_tempfile 을 써야 한다(use cap_tempfile 또는 cap_tempfile::)"
    );
    let mut found = Vec::new();
    if src.contains("tmp_name") {
        found.push("tmp_name (줄 ".to_owned() + &line_of(&src, src.find("tmp_name").unwrap()).to_string() + ")");
    }
    // 문자열 리터럴은 주석·문자열을 지운 소스에서는 보이지 않으므로, 줄 주석만 뺀 원본에서 본다.
    let literals = backup_source_with_literals();
    for needle in [".tmp\"", "with_extension(\"tmp\")", "manifest.json.tmp"] {
        if let Some(at) = literals.find(needle) {
            found.push(format!("{needle} (원본 줄 {})", line_of(&literals, at)));
        }
    }
    assert!(found.is_empty(), "손으로 만든 임시 이름의 흔적이 있다: {found:?}");
}
