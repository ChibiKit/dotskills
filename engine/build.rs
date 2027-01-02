use std::path::Path;

fn main() {
    // 개인 저장소에만 있는 모듈이 놓여 있으면 함께 빌드한다.
    println!("cargo:rustc-check-cfg=cfg(dotskills_private)");
    println!("cargo:rerun-if-changed=src/private_cli.rs");
    if Path::new("src/private_cli.rs").exists() {
        println!("cargo:rustc-cfg=dotskills_private");
    }
}
