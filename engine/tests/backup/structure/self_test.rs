//! 검사 도구가 우회 꼴을 잡고 바른 꼴을 통과시키는지 본다.
use super::*;

// ---------------------------------------------------------------- (6) 검사 도구 자체 시험

#[test]
fn structure_checker_catches_every_bypass_form() {
    // 나쁜 소스 모음(부류마다 서로 다른 철자 둘 이상)은 반드시 걸리고(기대한 종류 표지로), 좋은 소스 모음은 반드시 통과한다.
    // 소스는 컴파일되는 코드일 필요가 없다. 어느 원소가 틀렸는지 메시지에 인덱스와 이름을 적는다.
    strip_sanity();
    normalize_sanity();
    // 이름 · 소스 · 기대(Some(종류 표지) = 그 종류의 위반이 걸려야 한다 / None = 위반이 하나도 없어야 한다)
    let cases: Vec<(&str, &str, Option<&str>)> = vec![
        // ---- 나쁜 것: 별칭 import
        ("별칭 import: use std::{fs as io_fs}", r###"use std::{fs as io_fs};
fn f(p: &Path) { let _ = io_fs::read(p); }"###, Some("use:")),
        ("별칭 import: use std::fs as f", r###"use std::fs as f;
fn g(p: &Path) { let _ = f::read(p); }"###, Some("use:")),
        // ---- 나쁜 것: 공백·개행으로 쪼갠 경로
        ("쪼갠 경로: 공백 std :: fs :: read", r###"fn f(p: &Path) { let _ = std :: fs :: read(p); }"###, Some("path:")),
        ("쪼갠 경로: 개행 std\\n::fs\\n::write", r###"fn f(p: &Path, b: &[u8]) {
    let _ = std
        ::fs
        ::write(p, b);
}"###, Some("path:")),
        // ---- 나쁜 것: 중괄호 중첩·글롭·self
        ("중첩·글롭: use std::{io::{self}, fs::*}", r###"use std::{io::{self}, fs::*};"###, Some("use:")),
        ("중첩: use std::{fs::{File}}", r###"use std::{fs::{File}};"###, Some("use:")),
        // ---- 나쁜 것: 루트 별칭
        ("루트 별칭: extern crate std as s", r###"extern crate std as s;
fn f() {}"###, Some("forbidden:")),
        ("루트 별칭: use std as s", r###"use std as s;"###, Some("use:")),
        ("루트 별칭: use std::{self as s}", r###"use std::{self as s};"###, Some("use:")),
        // ---- 나쁜 것: 선행 ::
        ("선행 ::: ::std::fs::read", r###"fn f(p: &Path) { let _ = ::std::fs::read(p); }"###, Some("path:")),
        ("선행 ::: use ::std::fs", r###"use ::std::fs;"###, Some("use:")),
        // ---- 나쁜 것: use 없이 맨 모듈 이름
        ("맨 모듈 이름: fs::read", r###"fn f(p: &Path) { let _ = fs::read(p); }"###, Some("path:")),
        ("맨 모듈 이름: env::var", r###"fn f() { let _ = env::var("A"); }"###, Some("path:")),
        ("맨 모듈 이름: process::exit", r###"fn f() { process::exit(1); }"###, Some("path:")),
        // ---- 나쁜 것: 다른 모듈을 통한 접근
        ("다른 모듈: crate::state::write_atomic", r###"fn f(p: &Path, b: &[u8]) { crate::state::write_atomic(p, b); }"###, Some("path:")),
        ("다른 모듈: super::x::y", r###"fn f() { super::x::y(); }"###, Some("path:")),
        ("다른 모듈: mod 선언", r###"mod helper { pub fn w() {} }"###, Some("forbidden:")),
        // ---- 나쁜 것: 매크로 숨김
        ("매크로 숨김: macro_rules! 안의 std::fs", r###"macro_rules! m { () => { std::fs::read("x") }; }"###, Some("forbidden:")),
        ("매크로 숨김: include_str!", r###"fn f() { let _s = include_str!("a"); }"###, Some("escape:")),
        // ---- 나쁜 것: 바깥으로 나가는 cap_std 길
        ("cap_std 바깥: open_parent_dir", r###"fn f(dir: &Dir) { let _ = dir.open_parent_dir(ambient_authority()); }"###, Some("escape:")),
        ("cap_std 바깥: Dir::from_std_file", r###"fn f(f: File) { let _ = Dir::from_std_file(f); }"###, Some("escape:")),
        // ---- 나쁜 것: 원시 핸들
        ("원시 핸들: use std::os::fd::FromRawFd", r###"use std::os::fd::FromRawFd;"###, Some("use:")),
        ("원시 핸들: libc::open", r###"fn f() { unsafe { libc::open(); } }"###, Some("escape:")),
        // ---- 나쁜 것: 열기 구조 위반
        ("열기 구조: 헬퍼를 한 공개 함수에서 두 번", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
fn open(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
pub fn run(p: &Path) -> io::Result<()> { let _a = open(p)?; let _b = open(p)?; Ok(()) }"###, Some("open:")),
        ("열기 구조: 비공개 함수에서 호출", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
fn open(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
fn run(p: &Path) -> io::Result<()> { let _a = open(p)?; Ok(()) }"###, Some("open:")),
        ("열기 구조: for 루프 안에서 호출", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::{Path, PathBuf}};
fn open(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
pub fn run(ps: &[PathBuf]) -> io::Result<()> { for p in ps { let _d = open(p)?; } Ok(()) }"###, Some("open:")),
        ("열기 구조: 클로저 안에서 호출", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::{Path, PathBuf}};
fn open(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
pub fn run(ps: &[PathBuf]) { let _all: Vec<_> = ps.iter().map(|p| open(p)).collect(); }"###, Some("open:")),
        ("열기 구조: open_ambient_dir 을 두 함수에 적음", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub fn a(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
pub fn b(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }"###, Some("open:")),
        ("열기 구조: 한 공개 함수가 직접 두 번", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub fn run(p: &Path) -> io::Result<()> {
    let _a = Dir::open_ambient_dir(p, ambient_authority())?;
    let _b = Dir::open_ambient_dir(p, ambient_authority())?;
    Ok(())
}"###, Some("open:")),
        // ---- 나쁜 것: 경로의 주변 권한 메서드(부류: 허용 목록 밖의 받는 식 · UFCS)
        ("주변 메서드: Path::read_dir(p) UFCS", r###"use std::path::Path;
fn f(p: &Path) { let _ = Path::read_dir(p); }"###, Some("method:")),
        ("주변 메서드: std::path::Path::metadata(p) UFCS", r###"fn f(p: &std::path::Path) { let _ = std::path::Path::metadata(p); }"###, Some("method:")),
        ("주변 메서드: PathBuf::exists(p) UFCS", r###"use std::path::PathBuf;
fn f(p: &PathBuf) -> bool { PathBuf::exists(p) }"###, Some("method:")),
        ("주변 메서드: p.metadata()", r###"use std::path::Path;
fn f(p: &Path) -> bool { p.metadata().is_ok() }"###, Some("method:")),
        ("주변 메서드: x.read_link()", r###"use std::path::Path;
fn f(x: &Path) { let _ = x.read_link(); }"###, Some("method:")),
        ("주변 메서드: path.exists()", r###"use std::path::Path;
fn f(path: &Path) -> bool { path.exists() }"###, Some("method:")),
        ("주변 메서드: dir.join(..).is_symlink()", r###"use std::path::Path;
fn f(dir: &Path) -> bool { dir.join("a").is_symlink() }"###, Some("method:")),
        ("주변 메서드: 줄을 바꾼 entry.path().try_exists()", r###"use std::path::Path;
fn f(entry: &Path) -> bool {
    entry
        .join("a")
        . try_exists()
        .unwrap_or(false)
}"###, Some("method:")),
        // ---- 나쁜 것: 파일·환경을 여는 매크로 (식별자와 `!` 사이 공백·개행 포함)
        ("매크로: include !(\"helper.rs\")", r###"fn f() { let _s = include !("helper.rs"); }"###, Some("macro:")),
        ("매크로: include_str  !(\"a\")", r###"fn f() { let _s = include_str  !("a"); }"###, Some("macro:")),
        ("매크로: 개행으로 쪼갠 include_bytes", r###"fn f() {
    let _s = include_bytes
        !
        ("a");
}"###, Some("macro:")),
        ("매크로: env!(\"HOME\")", r###"fn f() { let _h = env!("HOME"); }"###, Some("macro:")),
        ("매크로: option_env !(\"HOME\")", r###"fn f() { let _h = option_env !("HOME"); }"###, Some("macro:")),
        // ---- 나쁜 것: C FFI · 원시 시스템 호출 (소스 전체에서 unsafe·extern·#[link·#[path·#[macro_use 금지)
        ("FFI: extern \"C\" 블록", r###"extern "C" { fn system(c: *const i8) -> i32; }"###, Some("ffi:")),
        ("FFI: unsafe 블록", r###"fn f() { unsafe { let _x = 1; } }"###, Some("ffi:")),
        ("FFI: #[link(name = \"c\")]", r###"#[link(name = "c")]
fn f() {}"###, Some("ffi:")),
        ("FFI: #[path = ..]", r###"#[path = "other.rs"]
fn f() {}"###, Some("ffi:")),
        ("FFI: # [macro_use] (공백)", r###"# [macro_use]
fn f() {}"###, Some("ffi:")),
        // ---- 나쁜 것: 홈 열기의 반복 (opener 를 거치지 않고 공개 함수가 직접 부르는 경우)
        ("열기 구조(직접): for 루프 안에서 open_ambient_dir", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::PathBuf};
pub fn run(ps: &[PathBuf]) -> io::Result<()> { for p in ps { let _d = Dir::open_ambient_dir(p, ambient_authority())?; } Ok(()) }"###, Some("open:")),
        ("열기 구조(직접): while 안에서 open_ambient_dir", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::PathBuf};
pub fn run(ps: &[PathBuf]) -> io::Result<()> {
    let mut it = ps.iter();
    while let Some(p) = it.next() { let _d = Dir::open_ambient_dir(p, ambient_authority())?; }
    Ok(())
}"###, Some("open:")),
        ("열기 구조(직접): 클로저 안에서 open_ambient_dir", r###"use cap_std::{ambient_authority, fs::Dir};
use std::path::PathBuf;
pub fn run(ps: &[PathBuf]) { let _all: Vec<_> = ps.iter().map(|p| Dir::open_ambient_dir(p, ambient_authority())).collect(); }"###, Some("open:")),
        // ---- 나쁜 것: R5a 순서 위반 (권한 설정 성공 → 첫 쓰기 → 게시)
        ("임시 파일 권한: 쓴 뒤에 chmod", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.write_all(bytes)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        ("임시 파일 권한: let _ = 로 결과 무시", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    let _ = temp.as_file().set_permissions(Permissions::from_mode(0o600));
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        ("임시 파일 권한: .ok() 로 결과 삼킴", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600)).ok();
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        ("임시 파일 권한: unwrap_or 로 결과 삼킴", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600)).unwrap_or(());
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        ("임시 파일 권한: set_permissions 없음", r###"use cap_std::fs::Dir;
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        ("임시 파일 권한: 모드가 0o600 이 아님", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o644))?;
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, Some("perm:")),
        // ---- 좋은 것
        ("좋은 것: cap_std 메서드", r###"use cap_std::fs::{Dir, OpenOptions};
fn f(dir: &Dir) -> bool {
    dir.symlink_metadata("a").is_ok() && dir.read_dir(".").is_ok() && dir.rename("a", dir, "b").is_ok()
}"###, None),
        ("좋은 것: 허용한 std 하위 경로", r###"use std::{collections::BTreeMap, io::{self, Write}, path::{Component, Path, PathBuf}};
fn f(m: &mut BTreeMap<String, u8>, w: &mut dyn Write) -> io::Result<()> { m.clear(); w.flush() }"###, None),
        ("좋은 것: 주석·문자열 안의 std::fs", r###"// std::fs::read(p)
/* use std::fs; */
fn f() {
    let _s = "std::fs::read(p)";
    let _t = r##"fs::write("##;
}"###, None),
        ("좋은 것: 메타데이터의 is_dir", r###"use cap_std::fs::Metadata;
fn f(meta: &Metadata) -> bool { meta.is_dir() && meta.is_file() }"###, None),
        ("좋은 것: 공개 함수 둘이 각자 한 번 opener 를 부름", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
fn open(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }
pub fn a(p: &Path) -> io::Result<()> { let _d = open(p)?; Ok(()) }
pub fn b(p: &Path) -> io::Result<()> { let _d = open(p)?; Ok(()) }"###, None),
        ("좋은 것: 공개 함수가 직접 한 번 엶", r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub fn snapshot(p: &Path) -> io::Result<()> { let _d = Dir::open_ambient_dir(p, ambient_authority())?; Ok(()) }"###, None),
        ("좋은 것: 속성·원시 타입 경로", r###"#[allow(clippy::needless_return)]
#[cfg(unix)]
fn f() -> u64 {
    let a = u64::MAX;
    let _s: Vec<String> = ["a"].iter().map(str::to_owned).collect::<Vec<_>>();
    a
}"###, None),
        // ---- 좋은 것 (대조): 허용 목록 안의 받는 식 · 인자 있는 Dir 메서드
        ("좋은 것: 메타데이터·파일 핸들·인자 있는 Dir 메서드", r###"use cap_std::fs::{Dir, File, Metadata};
use std::io;
fn f(meta: &Metadata, dir: &Dir, file: &File) -> io::Result<bool> {
    let size = file.metadata()?.len();
    let a = dir.metadata("a")?.is_dir();
    let b = dir.read_dir(".").is_ok();
    Ok(meta.is_dir() && a && b && size > 0)
}"###, None),
        ("좋은 것: 파일 종류 호출 결과의 is_dir", r###"use cap_std::fs::DirEntry;
use std::io;
fn f(entry: &DirEntry) -> io::Result<bool> { Ok(entry.file_type()?.is_dir() || entry.file_type()?.is_symlink()) }"###, None),
        ("좋은 것: as_file().set_permissions(0o600)? → write_all → replace", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, None),
        ("좋은 것: as_file_mut().set_permissions(..).map_err(..)? 가 첫 쓰기보다 앞", r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file_mut().set_permissions(Permissions::from_mode(0o600)).map_err(io::Error::from)?;
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###, None),
        ("좋은 것: if !(..) 와 != 는 매크로가 아님", r###"fn f(a: u8, b: u8) -> bool { if !(a == b) && a != b { return !(a > b); } false }"###, None),
    ];
    let mut problems = Vec::new();
    for (idx, (name, src, want)) in cases.iter().enumerate() {
        let found = check_source(src);
        // 회귀: 단일 `backup.rs` 로 `check_module` 에 넣어도 결과가 같아야 한다.
        let as_module = check_module(&[("backup.rs", src)]);
        if as_module != found {
            problems.push(format!("[{idx}] {name}: 단일 backup.rs 의 check_module 결과가 check_source 와 다르다: {as_module:?} vs {found:?}"));
        }
        match want {
            Some(tag) => {
                if !found.iter().any(|v| v.starts_with(*tag)) {
                    problems.push(format!("[{idx}] {name}: 나쁜 소스인데 `{tag}` 위반이 안 걸렸다 (걸린 것: {found:?})"));
                }
            }
            None => {
                if !found.is_empty() {
                    problems.push(format!("[{idx}] {name}: 좋은 소스인데 걸렸다: {found:?}"));
                }
            }
        }
    }
    problems.extend(module_shape_problems());
    assert!(problems.is_empty(), "{problems:#?}");
}

/// 모듈 형태 모음(`check_module`, 순수 함수): 이름 · 가짜 파일 모음(`src` 기준 상대 이름, 원문) · 반드시 걸려야 하는 종류 표지들(비어 있으면 위반이 하나도 없어야 한다).
/// 파일 이름은 `backup.rs` · `backup/mod.rs` · `backup/<이름>.rs`. 반환값은 어긋난 곳의 설명 목록.
pub(super) fn module_shape_problems() -> Vec<String> {
    // 반복되는 조각.
    const OPENER_FILE: &str = r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub(super) fn opener(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }"###;
    const PLAIN_FILE: &str = r###"use std::collections::BTreeMap;
pub fn load() -> BTreeMap<String, u8> { BTreeMap::new() }"###;
    const OPEN_A: &str = r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub fn a(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }"###;
    const OPEN_B: &str = r###"use cap_std::{ambient_authority, fs::Dir};
use std::{io, path::Path};
pub fn b(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }"###;
    const CALL_IN_FOR: &str = r###"mod fsops;
use std::{io, path::PathBuf};
pub fn restore(ps: &[PathBuf]) -> io::Result<()> { for p in ps { let _d = fsops::opener(p)?; } Ok(()) }"###;
    const CALL_IN_CLOSURE: &str = r###"mod fsops;
use std::path::PathBuf;
pub fn restore(ps: &[PathBuf]) { let _all: Vec<_> = ps.iter().map(|p| fsops::opener(p)).collect(); }"###;
    const CALL_TWICE: &str = r###"mod fsops;
use std::{io, path::Path};
pub fn restore(p: &Path) -> io::Result<()> { let _a = fsops::opener(p)?; let _b = fsops::opener(p)?; Ok(()) }"###;
    const CALL_ONCE: &str = r###"mod fsops;
use std::{io, path::Path};
pub fn restore(p: &Path) -> io::Result<()> { let _d = fsops::opener(p)?; Ok(()) }"###;
    const WRITE_THEN_CHMOD: &str = r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.write_all(bytes)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    temp.replace("manifest.json")?;
    Ok(())
}"###;
    const MACRO_WRITE_THEN_CHMOD: &str = r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    write!(temp, "{}", 1)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    temp.replace("manifest.json")?;
    Ok(())
}"###;
    const CHMOD_THEN_WRITE: &str = r###"use cap_std::fs::{Dir, Permissions};
use cap_tempfile::TempFile;
use std::io::{self, Write};
pub fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {
    let mut temp = TempFile::new(dir)?;
    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;
    temp.write_all(bytes)?;
    temp.replace("manifest.json")?;
    Ok(())
}"###;

    // (이름, 파일 모음, 반드시 걸려야 하는 표지들 — 비면 좋은 모음)
    type BoundaryCase<'a> = (&'a str, Vec<(&'a str, &'a str)>, Vec<&'a str>);
    let cases: Vec<BoundaryCase<'_>> = vec![
        // ---- 나쁜 것 (가) 인라인 mod
        ("(가) 인라인 mod: 루트의 mod x { }", vec![("backup/mod.rs", "mod x { pub fn f() {} }")], vec!["forbidden:"]),
        ("(가) 인라인 mod: 형제의 pub mod helper { }", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "pub mod helper { pub fn w() {} }")], vec!["forbidden:"]),
        // ---- (나) 파일이 없는 mod 선언
        ("(나) 없는 모듈 파일: mod missing;", vec![("backup/mod.rs", "mod missing;")], vec!["module:"]),
        ("(나) 없는 모듈 파일: pub(crate) mod gone; (다른 형제는 있음)", vec![("backup/mod.rs", "mod fsops;\npub(crate) mod gone;"), ("backup/fsops.rs", PLAIN_FILE)], vec!["module:"]),
        // ---- (다) 형제의 crate::host · crate::util
        ("(다) 형제의 use crate::host::x;", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "use crate::host::x;")], vec!["use:"]),
        ("(다) 형제의 use crate::{host::x};", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "use crate::{host::x};")], vec!["use:"]),
        ("(다) 형제의 본문 crate::util::read(p)", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "pub fn f(p: u8) { crate::util::read(p); }")], vec!["path:"]),
        ("(다) 루트의 본문 crate::host::write(p)", vec![("backup/mod.rs", "pub fn f(p: u8) { crate::host::write(p); }")], vec!["path:"]),
        // ---- (라) super::super
        ("(라) 형제의 use super::super::x;", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "use super::super::x;")], vec!["use:"]),
        ("(라) 형제의 본문 super::super::x::f()", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "pub fn g() { super::super::x::f(); }")], vec!["path:"]),
        // ---- (마) 루트의 super
        ("(마) 루트의 use super::x;", vec![("backup/mod.rs", "use super::x;")], vec!["use:"]),
        ("(마) 루트의 본문 super::x::f()", vec![("backup/mod.rs", "pub fn restore() { super::x::f(); }")], vec!["path:"]),
        // ---- (바) 형제에 숨은 std::fs
        ("(바) 형제의 std::fs::read(p)", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "pub fn f(p: &Path) { let _ = std::fs::read(p); }")], vec!["path:", "ambient:"]),
        ("(바) 형제의 use std::{fs as io_fs}", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "use std::{fs as io_fs};\npub fn f(p: &Path) { let _ = io_fs::read(p); }")], vec!["use:"]),
        ("(바) 형제의 공백으로 쪼갠 std :: fs :: write", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", "pub fn f(p: &Path) { let _ = std\n    ::fs\n    ::write(p, b); }")], vec!["path:"]),
        // ---- (사) 고아 파일
        ("(사) 고아: 어디서도 선언되지 않은 형제", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", PLAIN_FILE), ("backup/extra.rs", PLAIN_FILE)], vec!["module:"]),
        ("(사) 고아: 루트(mod.rs)가 없는 형제들", vec![("backup/fsops.rs", PLAIN_FILE)], vec!["module:"]),
        // ---- (아) 하위 폴더
        ("(아) 하위 폴더: backup/sub/x.rs", vec![("backup/mod.rs", "mod sub;"), ("backup/sub/x.rs", PLAIN_FILE)], vec!["module:"]),
        ("(아) 하위 폴더: sub/x.rs (모듈 밖 이름)", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", PLAIN_FILE), ("sub/x.rs", PLAIN_FILE)], vec!["module:"]),
        // ---- (자) open_ambient_dir 가 두 파일에 한 번씩 → 아래 `two_opens` 에서 따로 본다(open: 과 escape: 둘 다)
        // ---- (차) 다른 파일의 opener 를 반복문·클로저·두 번 부름
        ("(차) 반복문 안에서 fsops::opener(p)", vec![("backup/mod.rs", CALL_IN_FOR), ("backup/fsops.rs", OPENER_FILE)], vec!["open:"]),
        ("(차) 클로저 안에서 fsops::opener(p)", vec![("backup/mod.rs", CALL_IN_CLOSURE), ("backup/fsops.rs", OPENER_FILE)], vec!["open:"]),
        ("(차) 한 공개 함수가 fsops::opener(p) 를 두 번", vec![("backup/mod.rs", CALL_TWICE), ("backup/fsops.rs", OPENER_FILE)], vec!["open:"]),
        // ---- (카) 형제에서 쓴 뒤 chmod
        ("(카) 형제: write_all 뒤 set_permissions", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", WRITE_THEN_CHMOD)], vec!["perm:"]),
        ("(카) 형제: write! 뒤 set_permissions", vec![("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", MACRO_WRITE_THEN_CHMOD)], vec!["perm:"]),
        // ---- (타) backup.rs 와 backup/mod.rs 동시 존재
        ("(타) backup.rs 와 backup/mod.rs", vec![("backup.rs", PLAIN_FILE), ("backup/mod.rs", PLAIN_FILE)], vec!["module:"]),
        ("(타) backup.rs 와 backup/mod.rs 와 형제", vec![("backup.rs", "mod fsops;"), ("backup/mod.rs", "mod fsops;"), ("backup/fsops.rs", PLAIN_FILE)], vec!["module:"]),
        // ---- 좋은 것
        (
            "좋은 모듈: mod.rs(mod 둘 + fsops::opener 한 번) · fsops.rs(use super::·use crate::backup::· 홈 한 번) · manifest.rs(serde_json·sha2·std::collections)",
            vec![
                ("backup/mod.rs", "mod manifest;\nmod fsops;\nuse std::{io, path::Path};\npub fn restore(p: &Path) -> io::Result<()> {\n    let _d = fsops::opener(p)?;\n    let _m: Vec<manifest::Entry> = Vec::new();\n    let _l = manifest::load();\n    Ok(())\n}"),
                (
                    "backup/fsops.rs",
                    "use super::manifest::Entry;\nuse crate::backup::manifest::Entry as Wire;\nuse cap_std::{ambient_authority, fs::Dir};\nuse std::{io, path::Path};\npub(super) fn opener(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }\npub(super) fn count(e: &[Entry], w: &[Wire]) -> usize { e.len() + w.len() }",
                ),
                (
                    "backup/manifest.rs",
                    "use serde_json::Value;\nuse sha2::{Digest, Sha256};\nuse std::collections::BTreeMap;\npub struct Entry { pub name: String }\npub fn load() -> BTreeMap<String, Value> { BTreeMap::new() }",
                ),
            ],
            vec![],
        ),
        (
            "좋은 모듈: pub mod · pub(crate) mod · self::fsops::opener · use super::* · 임시 파일 권한 순서",
            vec![
                ("backup/mod.rs", "pub mod manifest;\npub(crate) mod fsops;\nuse std::{io, path::Path};\npub fn restore(p: &Path) -> io::Result<()> {\n    let _d = self::fsops::opener(p)?;\n    Ok(())\n}"),
                ("backup/fsops.rs", "use super::*;\nuse cap_std::{ambient_authority, fs::{Dir, Permissions}};\nuse cap_tempfile::TempFile;\nuse std::io::{self, Write};\npub(super) fn opener(p: &Path) -> io::Result<Dir> { Dir::open_ambient_dir(p, ambient_authority()) }\npub(super) fn publish(dir: &Dir, bytes: &[u8]) -> io::Result<()> {\n    let mut temp = TempFile::new(dir)?;\n    temp.as_file().set_permissions(Permissions::from_mode(0o600))?;\n    temp.write_all(bytes)?;\n    temp.replace(\"manifest.json\")?;\n    Ok(())\n}"),
                ("backup/manifest.rs", "use serde_json::Value;\npub fn parse(s: &str) -> Option<Value> { serde_json::from_str(s).ok() }"),
            ],
            vec![],
        ),
        ("좋은 모듈: 단일 backup.rs(기존 좋은 소스 그대로)", vec![("backup.rs", CHMOD_THEN_WRITE)], vec![]),
        ("좋은 모듈: 단일 backup.rs(공개 함수가 직접 한 번 엶)", vec![("backup.rs", OPEN_A)], vec![]),
        ("좋은 모듈: opener 를 한 번만 부르는 공개 함수(CALL_ONCE)", vec![("backup/mod.rs", CALL_ONCE), ("backup/fsops.rs", OPENER_FILE)], vec![]),
    ];
    let mut problems = Vec::new();
    for (idx, (name, files, want)) in cases.iter().enumerate() {
        let found = check_module(files);
        if want.is_empty() {
            if !found.is_empty() {
                problems.push(format!("[모듈 {idx}] {name}: 좋은 모듈인데 걸렸다: {found:?}"));
            }
        } else {
            for tag in want {
                if !found.iter().any(|v| v.starts_with(*tag)) {
                    problems.push(format!("[모듈 {idx}] {name}: 나쁜 모듈인데 `{tag}` 위반이 안 걸렸다 (걸린 것: {found:?})"));
                }
            }
        }
    }
    // (자) 홈 열기가 두 파일에 한 번씩: open: 과 escape:(ambient_authority 가 합쳐 둘) 둘 다 걸려야 한다. 철자 둘.
    let two_opens: Vec<(&str, Vec<(&str, &str)>)> = vec![
        ("(자) 홈 열기: mod.rs 와 형제에 한 번씩", vec![("backup/mod.rs", OPEN_B), ("backup/fsops.rs", OPEN_A)]),
        ("(자) 홈 열기: 형제 둘에 한 번씩", vec![("backup/mod.rs", "mod fsops;\nmod manifest;"), ("backup/fsops.rs", OPEN_A), ("backup/manifest.rs", OPEN_B)]),
    ];
    for (name, files) in &two_opens {
        // mod.rs 에 선언이 없는 첫 철자는 `module:`(고아)도 걸리지만 여기서 보는 것은 open:·escape: 이다.
        let found = check_module(files);
        for tag in ["open:", "escape:"] {
            if !found.iter().any(|v| v.starts_with(tag)) {
                problems.push(format!("[모듈] {name}: `{tag}` 위반이 안 걸렸다 (걸린 것: {found:?})"));
            }
        }
    }
    problems
}
