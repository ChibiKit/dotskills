use super::*;
use std::io;
#[cfg(unix)]
use cap_std::fs::{Permissions, PermissionsExt};

// ---------------------------------------------------------------- 복원

fn read_manifest(home: &Dir, dir: &Path) -> Option<Value> {
    let path = dir.join("manifest.json");
    if home.symlink_metadata(&path).ok()?.file_type().is_symlink() { return None; }
    let bytes = home.read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

struct Item {
    rel: String,
    parents: Vec<String>,
    before: Node,
    after: Node,
}

fn widen_above(home: &Dir, item: &Path, link: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        if let Some(parent) = link.parent() {
            if let Ok(relative) = parent.strip_prefix(item) {
                let mut ancestor = item.to_path_buf();
                let mode = home.symlink_metadata(&ancestor)?.permissions().mode();
                home.set_permissions(&ancestor, Permissions::from_mode(mode | 0o700))?;
                for component in relative.components() {
                    ancestor.push(component);
                    let mode = home.symlink_metadata(&ancestor)?.permissions().mode();
                    home.set_permissions(&ancestor, Permissions::from_mode(mode | 0o700))?;
                }
            }
        }
    }
    #[cfg(not(unix))]
    let _ = (home, item, link);
    Ok(())
}



/// 되돌린 경로 목록(홈 기준 상대 경로, `/` 구분, 바이트 순)을 돌려준다.
pub fn restore(home: &Path, id: &str) -> Result<Vec<String>, BackupError> {
    let home_dir = opener(home).map_err(restore_failed)?;
    let unknown = || error("restore-unknown-backup", format!("no such backup: {id:?}"));
    if !is_id(id) {
        return Err(unknown());
    }
    let backups = Path::new(".dotskills/backups");
    let dir = backups.join(id);
    if [Path::new(".dotskills"), backups, &dir].iter().any(|path| home_dir.symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())) {
        return Err(restore_failed("backup store is a link"));
    }
    match home_dir.symlink_metadata(&dir) {
        Ok(meta) if meta.is_dir() => {}
        _ => return Err(unknown()),
    }
    let mut manifest = match read_manifest(&home_dir, &dir) {
        Some(m) if m.get("format").and_then(Value::as_u64) == Some(1) && m.get("id").and_then(Value::as_str) == Some(id) && m.get("done").and_then(Value::as_bool) == Some(true) && m.get("restored").and_then(Value::as_bool).is_some() => m,
        _ => return Err(restore_failed("backup is incomplete or unreadable")),
    };
    let blob_dir = dir.join("blobs");
    if home_dir.symlink_metadata(&blob_dir).map_err(restore_failed)?.file_type().is_symlink() { return Err(restore_failed("blobs is a link")); }
    let mut items = Vec::new();
    for path in manifest.get("paths").and_then(Value::as_array).ok_or_else(|| restore_failed("manifest paths"))? {
        let rel = path.get("rel").and_then(Value::as_str).ok_or_else(|| restore_failed("manifest rel"))?;
        if !safe_rel(rel) || rel.split('/').next().is_some_and(|p| equal_part(p, ".dotskills")) {
            return Err(error("restore-conflict", format!("unsafe path in manifest: {rel}")));
        }
        let parents: Vec<String> = path
            .get("parents")
            .and_then(Value::as_array)
            .map(|list| list.iter().filter_map(Value::as_str).filter(|p| safe_rel(p)).map(str::to_owned).collect())
            .unwrap_or_default();
        let before = from_json(&home_dir, path.get("before").unwrap_or(&Value::Null), &blob_dir).map_err(restore_failed)?;
        let after = from_json(&home_dir, path.get("after").unwrap_or(&Value::Null), &blob_dir).map_err(restore_failed)?;
        items.push(Item { rel: rel.to_owned(), parents, before, after });
    }
    let retry = match manifest.get("progress") {
        None | Some(Value::Bool(false)) => false,
        Some(Value::Bool(true)) => true,
        _ => return Err(restore_failed("invalid progress")),
    };
    let mut completed: Vec<String> = Vec::new();
    if retry {
        let list = manifest.get("completed").and_then(Value::as_array).ok_or_else(|| restore_failed("invalid completed"))?;
        for value in list {
            let rel = value.as_str().ok_or_else(|| restore_failed("invalid completed"))?;
            if !items.iter().any(|item| item.rel == rel) || completed.iter().any(|s| s == rel) {
                return Err(restore_failed("invalid completed"));
            }
            completed.push(rel.to_owned());
        }
        if let Some(value) = manifest.get("active") {
            if !value.is_null() {
                let rel = value.as_str().ok_or_else(|| restore_failed("invalid active"))?;
                if !items.iter().any(|item| item.rel == rel) || completed.iter().any(|s| s == rel) {
                    return Err(restore_failed("invalid active"));
                }
            }
        }
    } else if manifest.get("completed").is_some() || manifest.get("active").is_some() || manifest.get("staged").is_some() {
        return Err(restore_failed("invalid progress fields"));
    }
    let stage = dir.join("linkstage");
    let expected = match manifest.get("staged") {
        None => None,
        Some(Value::Object(map)) if retry && map.iter().all(|(name, target)| !name.is_empty() && name.bytes().all(|b| b.is_ascii_digit()) && target.is_string()) => Some(map),
        _ => return Err(restore_failed("invalid linkstage record")),
    };
    if let Some(entries) = expected {
        let mut targets = Vec::new();
        for item in &items { link_targets(&item.before, &mut targets); }
        for value in entries.values() {
            let target = value.as_str().ok_or_else(|| restore_failed("invalid linkstage record"))?;
            let Some(index) = targets.iter().position(|t| t == target) else { return Err(restore_failed("invalid linkstage record")); };
            targets.remove(index);
        }
    }
    let mut pool: Vec<(String, PathBuf)> = Vec::new();
    match home_dir.symlink_metadata(&stage) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {},
        Err(e) => return Err(restore_failed(format!("linkstage: {e}"))),
        Ok(meta) if meta.file_type().is_dir() && !meta.file_type().is_symlink() => {
            for entry in home_dir.read_dir(&stage).map_err(|e| restore_failed(format!("linkstage: {e}")))? {
                let entry = entry.map_err(|e| restore_failed(format!("linkstage: {e}")))?;
                let name = entry.file_name();
                let target = name.to_str().and_then(|name| expected.and_then(|m| m.get(name))).and_then(Value::as_str).ok_or_else(|| restore_failed("unexpected linkstage entry"))?;
                let path = stage.join(&name);
                let meta = home_dir.symlink_metadata(&path).map_err(|e| restore_failed(format!("linkstage: {e}")))?;
                if !meta.file_type().is_symlink() || home_dir.read_link_contents(&path).map_err(|e| restore_failed(format!("linkstage: {e}")))? != Path::new(target) {
                    return Err(restore_failed("invalid linkstage entry"));
                }
                pool.push((target.to_owned(), path));
            }
        },
        Ok(_) => return Err(restore_failed("invalid linkstage")),
    }
    if manifest.get("restored").and_then(Value::as_bool) == Some(true) {
        return Err(error("restore-already-done", format!("already restored: {id}")));
    }
    // 끝나지 않은 백업은 최신 백업 계산에서 제외한다.
    let entries = home_dir.read_dir(backups).map_err(restore_failed)?;
    for entry in entries {
        let entry = entry.map_err(restore_failed)?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let file_type = entry.file_type().map_err(restore_failed)?;
        if !is_id(name) || name <= id || !file_type.is_dir() {
            continue;
        }
        if let Some(other) = read_manifest(&home_dir, &backups.join(name)) {
            if other.get("done").and_then(Value::as_bool) == Some(true) && other.get("restored").and_then(Value::as_bool) != Some(true) {
                return Err(error("restore-not-latest", format!("a newer backup exists: {name}")));
            }
        }
    }
    let mut seen: Vec<Vec<String>> = Vec::new();
    for item in &items {
        let parts: Vec<String> = item.rel.split('/').map(str::to_owned).collect();
        if seen.iter().any(|other| overlaps(other, &parts)) {
            return Err(error("restore-conflict", format!("overlapping path: {}", item.rel)));
        }
        seen.push(parts);
        if item.parents.iter().any(|p| !safe_rel(p) || !item.rel.starts_with(&format!("{p}/"))) {
            return Err(error("restore-conflict", format!("unsafe parent: {}", item.rel)));
        }
    }
    // apply 가 남긴 상태와 지금이 같은지 본다. 다르면 아무것도 바꾸지 않고 거절한다.
    let mut reusable: Vec<(String, String)> = expected.into_iter().flat_map(|map| map.iter()).filter_map(|(name, value)| {
        if pool.iter().any(|(_, path)| path == &stage.join(name)) { None } else { value.as_str().map(|target| (name.clone(), target.to_owned())) }
    }).collect();
    let mut arrived = Vec::new();
    let mut restage = Vec::new();
    for item in &items {
        let active = manifest.get("active").and_then(Value::as_str) == Some(&item.rel);
        if !active && !completed.contains(&item.rel) { continue; }
        if !active {
            let mut pending = vec![(&item.before, PathBuf::from(&item.rel))];
            while let Some((before, path)) = pending.pop() {
                match before {
                    Node::Link { target, .. } => {
                        if capture(&home_dir, &path).is_ok_and(|current| same_content(before, &current)) {
                            if let Some(i) = reusable.iter().position(|(_, value)| value == target) {
                                reusable.remove(i);
                                arrived.push(target.clone());
                            }
                        }
                    }
                    Node::Dir { kids, .. } => {
                        for (name, child) in kids { pending.push((child, path.join(name))); }
                    }
                    _ => {}
                }
            }
            continue;
        }
        let current = match capture(&home_dir, Path::new(&item.rel)) {
            Ok(current) => current,
            Err(e) => return Err(restore_failed(e)),
        };
        let mut pending = vec![(&item.before, &current, PathBuf::from(&item.rel))];
        while let Some((before, current, path)) = pending.pop() {
            match (before, current) {
                (Node::Link { target, .. }, Node::Link { .. }) if same_content(before, current) => {
                    if let Some(i) = reusable.iter().position(|(_, value)| value == target) {
                        let (name, _) = reusable.remove(i);
                        arrived.push(target.clone());
                        restage.push((name, target.clone(), path, PathBuf::from(&item.rel)));
                    }
                }
                (Node::Dir { kids: before, .. }, Node::Dir { kids: current, .. }) => {
                    for (name, child) in before {
                        if let Some(other) = current.get(name) { pending.push((child, other, path.join(name))); }
                    }
                }
                _ => {}
            }
        }
    }
    let mut conflicts = Vec::new();
    let mut staged: Vec<String> = pool.iter().map(|(target, _)| target.clone()).collect();
    staged.extend(arrived.iter().cloned());
    for item in &items {
        if completed.contains(&item.rel) { continue; }
        let current = capture(&home_dir, Path::new(&item.rel)).map_err(|e| error("restore-conflict", format!("{}: {e}", item.rel)))?;
        let active = retry && manifest.get("active").and_then(Value::as_str) == Some(&item.rel);
        let mut remaining = staged.clone();
        let after = partial(&current, &item.after, active, &mut remaining);
        let before = active && partial(&current, &item.before, true, &mut staged.clone());
        if !after && !before {
            conflicts.push(item.rel.clone());
        } else if after { staged = remaining; }
    }
    if !conflicts.is_empty() {
        return Err(error("restore-conflict", format!("changed since apply: {}", conflicts.join(", "))));
    }
    if !retry {
        manifest["progress"] = Value::Bool(true);
        manifest["completed"] = json!([]);
        manifest["staged"] = json!({});
        write_manifest(&home_dir, &manifest).map_err(|e| restore_failed(format!("{id}: {e}")))?;
    }
    if manifest.get("staged").is_none() { manifest["staged"] = json!({}); }
    if !restage.is_empty() {
        if home_dir.symlink_metadata(&stage).is_err() { private_dir(&home_dir, &stage).map_err(restore_failed)?; }
        for (name, target, path, item) in restage {
            let destination = stage.join(name);
            widen_above(&home_dir, &item, &path).map_err(restore_failed)?;
            home_dir.rename(path, &home_dir, &destination).map_err(restore_failed)?;
            if let Some(i) = arrived.iter().position(|value| value == &target) { arrived.remove(i); }
            pool.push((target, destination));
        }
    }
    // 거꾸로 되돌린다.
    let mut needed = Vec::new();
    for item in &items {
        link_targets(&item.before, &mut needed);
    }
    for (target, _) in &pool {
        if let Some(index) = needed.iter().position(|t| t == target) { needed.remove(index); }
    }
    for target in &arrived {
        if let Some(index) = needed.iter().position(|t| t == target) { needed.remove(index); }
    }
    if !needed.is_empty() {
        if home_dir.symlink_metadata(&stage).is_err() { private_dir(&home_dir, &stage).map_err(|e| restore_failed(format!("{id}: {e}")))?; }
        for item in &items {
            if completed.contains(&item.rel) { continue; }
            let path = Path::new(&item.rel);
            let current = capture(&home_dir, path).map_err(|e| restore_failed(format!("{id}: {e}")))?;
            take_links(&current, path, &mut needed, &stage, &mut pool, &mut manifest, &home_dir, &mut reusable).map_err(|e| restore_failed(format!("{id}: {e}")))?;
        }
    }
    for item in &items {
        if completed.contains(&item.rel) { continue; }
        let path = Path::new(&item.rel);
        manifest["active"] = json!(item.rel);
        write_manifest(&home_dir, &manifest).map_err(|e| restore_failed(format!("{id}: {e}")))?;
        remove_any(&home_dir, path).map_err(|e| restore_failed(format!("{id}: {}: {e}", item.rel)))?;
        if !matches!(item.before, Node::Missing) {
        if let Some(parent) = path.parent() {
            let mut ancestor = PathBuf::new();
            for component in parent.components() {
                ancestor.push(component);
                if home_dir.symlink_metadata(&ancestor).is_err() {
                    private_dir(&home_dir, &ancestor).map_err(|e| restore_failed(format!("{id}: {}: {e}", item.rel)))?;
                }
            }
        }
        build(&home_dir, path, &item.before, &mut pool).map_err(|e| restore_failed(format!("{id}: {}: {e}", item.rel)))?;
        }
        completed.push(item.rel.clone());
        manifest["completed"] = json!(completed);
        manifest["active"] = Value::Null;
        write_manifest(&home_dir, &manifest).map_err(|e| restore_failed(format!("{id}: {e}")))?;
    }
    let _ = remove_any(&home_dir, &stage);
    let mut parents: Vec<&String> = items.iter().flat_map(|item| item.parents.iter()).collect();
    parents.sort();
    parents.dedup();
    for parent in parents.into_iter().rev() {
        let _ = home_dir.remove_dir(parent);
    }
    manifest["restored"] = Value::Bool(true);
    write_manifest(&home_dir, &manifest).map_err(|e| restore_failed(format!("{id}: restored, but could not mark the backup: {e}")))?;
    let mut done: Vec<String> = items.into_iter().map(|item| item.rel).collect();
    done.sort();
    Ok(done)
}
