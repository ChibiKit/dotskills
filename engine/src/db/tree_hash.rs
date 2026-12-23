use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

fn collect(root: &Path, dir: &Path, files: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if [
            ".git",
            "node_modules",
            "__pycache__",
            ".pytest_cache",
            ".mypy_cache",
            ".ruff_cache",
            ".venv",
            ".cache",
            ".DS_Store",
            "Thumbs.db",
            ".skill-index.json",
            ".skill-sync.json",
            ".skill-sync.json.lock",
            ".in_use",
            ".dotskills.json",
            ".dotskills-verdict.json",
            ".archive-manifest.json",
        ]
        .contains(&name.as_str())
        {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() {
            if dir == root && (name == "tests" || name == "reviews") {
                continue;
            }
            collect(root, &path, files);
        } else if (kind.is_file() || kind.is_symlink())
            && !name.ends_with(".pyc")
            && !name.ends_with(".pyo")
        {
            if let Ok(relative) = path.strip_prefix(root) {
                files.push((relative.to_string_lossy().replace('\\', "/"), path.clone()));
            }
        }
    }
}

pub fn tree_hash(dir: &Path) -> String {
    let mut files = Vec::new();
    collect(dir, dir, &mut files);
    files.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    let mut hash = Sha256::new();
    for (relative, path) in files {
        let bytes = if path.is_symlink() {
            std::fs::read_link(&path)
                .map(|p| format!("symlink:{}", p.to_string_lossy()).into_bytes())
        } else {
            std::fs::read(&path)
        }
        .unwrap_or_else(|_| b"unreadable".to_vec());
        let normalized = if bytes.iter().take(8000).any(|b| *b == 0) {
            bytes
        } else {
            let mut out = Vec::with_capacity(bytes.len());
            let mut i = 0;
            while i < bytes.len() {
                if bytes[i] == b'\r' && bytes.get(i + 1) == Some(&b'\n') {
                    i += 1;
                }
                out.push(bytes[i]);
                i += 1;
            }
            out
        };
        hash.update(relative.as_bytes());
        hash.update([0]);
        hash.update(format!("{:x}", Sha256::digest(&normalized)).as_bytes());
        hash.update(b"\n");
    }
    format!("sha256:{:x}", hash.finalize())
}
