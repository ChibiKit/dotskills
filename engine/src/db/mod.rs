use std::ffi::OsString;
use std::io::Write;
pub mod build;
pub mod discover;
pub mod inputs;
pub mod skillmd;
pub mod tree_hash;
pub use build::{
    build, default_sources, BuildError, BuildOptions, BuildStats, BuildWarning, InvalidSkill,
    SCHEMA_VERSION,
};
pub use discover::{SourceKind, SourceRoot};

pub fn run(args: &[OsString]) -> i32 {
    match args.split_first() {
        Some((command, rest)) if command == "build" => build::run_build(rest),
        Some((command, _)) => {
            let _ = writeln!(std::io::stderr().lock(), "error[usage]: 알 수 없는 db 명령: {}", command.to_string_lossy());
            2
        }
        None => {
            let _ = writeln!(std::io::stderr().lock(), "error[usage]: db 하위 명령 없음");
            2
        }
    }
}
