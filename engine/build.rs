use std::env;
use std::fmt::Write;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const ASSETS: &str = "../skills/office/assets";

fn office_asset(name: &str) -> bool {
    if name.starts_with("ldrig-") {
        return matches!(
            name,
            "ldrig-index.html"
                | "ldrig-app.css"
                | "ldrig-app.js"
                | "ldrig-rigger.js"
                | "ldrig-renderer.js"
                | "ldrig-runtime.js"
                | "ldrig-psd-worker.js"
                | "ldrig-ag-psd.min.js"
                | "ldrig-genericparts.js"
                | "ldrig-fixed-step.js"
                | "ldrig-eye_close.psd"
                | "ldrig-mouth_close.psd"
                | "ldrig-LICENSE.txt"
                | "ldrig-NOTICE.txt"
        );
    }
    name.ends_with(".png")
        || name.ends_with(".js")
        || name.ends_with(".json")
        || matches!(
            name.as_bytes(),
            [b'c', b'0'..=b'9', b'0'..=b'9', b'0'..=b'9', b'-', b'W' | b'K' | b'R', b'.', b'j', b'p', b'g']
        )
}

fn main() -> io::Result<()> {
    // 개인 저장소에만 있는 모듈이 놓여 있으면 함께 빌드한다.
    println!("cargo:rustc-check-cfg=cfg(dotskills_private)");
    println!("cargo:rerun-if-changed=src/private_cli.rs");
    if !Path::new("src/private_cli.rs").exists() {
        return Ok(());
    }
    println!("cargo:rustc-cfg=dotskills_private");
    println!("cargo:rerun-if-changed={ASSETS}");
    let mut names = Vec::new();
    match fs::read_dir(ASSETS) {
        Ok(entries) => {
            for entry in entries {
                let entry = entry?;
                let name = entry.file_name();
                if entry.file_type()?.is_file() {
                    if let Some(name) = name.to_str().filter(|n| office_asset(n)) {
                        names.push(name.to_owned());
                    }
                }
            }
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(err),
    }
    names.sort_unstable();
    let mut code = String::from("const ASSETS: &[(&str, &[u8])] = &[\n");
    for name in names {
        writeln!(code, "    ({name:?}, include_bytes!(concat!(env!(\"CARGO_MANIFEST_DIR\"), \"/{ASSETS}/\", {name:?}))),")
            .expect("문자열에 쓰기");
    }
    code.push_str("];\n");
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo 출력 폴더"));
    fs::write(out.join("office_assets.rs"), code)
}
