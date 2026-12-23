use super::{hook_is_removed_units, hook_text, ApplyError, PlanInput, SettingsPlan};
use super::json::{self, Kind, Node};
use std::collections::HashSet;

fn error(code: &'static str) -> ApplyError { ApplyError { code, message: format!("Invalid settings: {code}") } }
fn member(nodes: &[Node], id: usize, key: &str) -> Option<usize> {
    nodes[id].children.iter().copied().find(|&n| nodes[n].key.as_deref().is_some_and(|k| k.iter().copied().eq(key.encode_utf16())))
}
fn is(nodes: &[Node], id: usize, kind: Kind) -> Result<(), ApplyError> {
    if nodes[id].kind == kind { Ok(()) } else { Err(error("settings-shape")) }
}
fn shape(nodes: &[Node]) -> Result<(), ApplyError> {
    is(nodes, 0, Kind::Object)?;
    if let Some(p) = member(nodes, 0, "enabledPlugins") {
        is(nodes, p, Kind::Object)?;
        for &n in &nodes[p].children { if !matches!(nodes[n].kind, Kind::True | Kind::False) { return Err(error("settings-shape")); } }
    }
    if let Some(h) = member(nodes, 0, "hooks") {
        is(nodes, h, Kind::Object)?;
        for &event in &nodes[h].children {
            is(nodes, event, Kind::Array)?;
            for &group in &nodes[event].children {
                is(nodes, group, Kind::Object)?;
                let hooks = member(nodes, group, "hooks").ok_or_else(|| error("settings-shape"))?;
                is(nodes, hooks, Kind::Array)?;
                for &hook in &nodes[hooks].children {
                    is(nodes, hook, Kind::Object)?;
                    if member(nodes, hook, "type").is_some_and(|t| nodes[t].kind == Kind::String && nodes[t].string() == "command") {
                        let command = member(nodes, hook, "command").ok_or_else(|| error("settings-shape"))?;
                        is(nodes, command, Kind::String)?;
                        if let Some(args) = member(nodes, hook, "args") {
                            is(nodes, args, Kind::Array)?;
                            for &arg in &nodes[args].children { is(nodes, arg, Kind::String)?; }
                        }
                    }
                }
            }
        }
    }
    Ok(())
}
fn parse(bytes: &[u8]) -> Result<Vec<Node>, ApplyError> {
    let nodes = json::parse(bytes).map_err(|_| error("settings-unparseable"))?;
    shape(&nodes)?; Ok(nodes)
}
pub fn validate(bytes: &[u8]) -> Result<(), ApplyError> { parse(bytes).map(|_| ()) }
fn name(n: &Node) -> String { String::from_utf16_lossy(n.key.as_deref().unwrap_or_default()) }
fn plugin_name(n: &Node) -> Vec<u16> {
    let key = n.key.as_deref().unwrap_or_default();
    let end = key.iter().rposition(|&c| c == b'@' as u16).unwrap_or(key.len());
    let mut out = Vec::new();
    let mut valid = String::new();
    for decoded in char::decode_utf16(key[..end].iter().copied()) {
        match decoded {
            Ok(c) => valid.push(c),
            Err(e) => {
                out.extend(valid.to_lowercase().encode_utf16());
                valid.clear();
                out.push(e.unpaired_surrogate());
            }
        }
    }
    out.extend(valid.to_lowercase().encode_utf16());
    out
}
type Edit = (usize, usize, Vec<u8>);
fn remove(nodes: &[Node], container: usize, removed: &[bool], edits: &mut Vec<Edit>) {
    let children = &nodes[container].children;
    if removed.iter().all(|x| *x) {
        edits.push((nodes[container].value_start + 1, nodes[container].end - 1, Vec::new())); return;
    }
    let mut i = 0;
    while i < removed.len() {
        if !removed[i] { i += 1; continue; }
        let first = i; while i + 1 < removed.len() && removed[i + 1] { i += 1; }
        let last = i;
        let (start, end) = if first > 0 { (nodes[children[first - 1]].end, nodes[children[last]].end) }
            else { (nodes[children[first]].start, nodes[children[last + 1]].start) };
        edits.push((start, end, Vec::new())); i += 1;
    }
}
pub fn plan(bytes: &[u8], input: &PlanInput) -> Result<SettingsPlan, ApplyError> {
    let nodes = parse(bytes)?;
    let mut actions = Vec::new(); let mut edits: Vec<Edit> = Vec::new();
    if let Some(plugins) = member(&nodes, 0, "enabledPlugins") {
        let canon: HashSet<Vec<u16>> = input.canon.iter().map(|s| s.encode_utf16().collect()).collect();
        let skill_dirs: HashSet<Vec<u16>> = input.skill_dirs.iter().map(|s| s.encode_utf16().collect()).collect();
        let mut enabled = HashSet::new();
        for &id in &nodes[plugins].children {
            let n = plugin_name(&nodes[id]);
            if nodes[id].kind == Kind::True { enabled.insert(n); }
        }
        for &id in &nodes[plugins].children {
            let key = name(&nodes[id]); let n = plugin_name(&nodes[id]);
            let change = if nodes[id].kind == Kind::True && !canon.contains(&n) { Some(("disable-plugin", b"false".as_slice())) }
                else if nodes[id].kind == Kind::False && canon.contains(&n) && !skill_dirs.contains(&n) && !enabled.contains(&n) { enabled.insert(n); Some(("enable-plugin", b"true".as_slice())) } else { None };
            if let Some((action, replacement)) = change { actions.push(format!("{action} {key}")); edits.push((nodes[id].value_start, nodes[id].end, replacement.to_vec())); }
        }
    }
    if let Some(hooks) = member(&nodes, 0, "hooks") {
        let mut removed_events = Vec::new();
        for &event in &nodes[hooks].children {
            let mut removed_groups = Vec::new(); let mut event_edits = Vec::new();
            for &group in &nodes[event].children {
                let list = member(&nodes, group, "hooks").expect("validated hooks");
                let mut removed_hooks = Vec::new();
                for &hook in &nodes[list].children {
                    let command_type = member(&nodes, hook, "type").is_some_and(|t| nodes[t].kind == Kind::String && nodes[t].string() == "command");
                    let mut drop = false;
                    if command_type {
                        let command = nodes[member(&nodes, hook, "command").expect("validated command")].string();
                        let args: Vec<String> = member(&nodes, hook, "args").map(|a| nodes[a].children.iter().map(|&n| nodes[n].string()).collect()).unwrap_or_default();
                        let command_units = &nodes[member(&nodes, hook, "command").expect("validated command")].text;
                        let args_units: Vec<Vec<u16>> = member(&nodes, hook, "args").map(|a| nodes[a].children.iter().map(|&n| nodes[n].text.clone()).collect()).unwrap_or_default();
                        drop = hook_is_removed_units(command_units, &args_units, input);
                        if drop { actions.push(format!("remove-hook {} {}", name(&nodes[event]), hook_text(&command, &args))); }
                    }
                    removed_hooks.push(drop);
                }
                let all = !removed_hooks.is_empty() && removed_hooks.iter().all(|v| *v);
                if !all && removed_hooks.iter().any(|v| *v) { remove(&nodes, list, &removed_hooks, &mut event_edits); }
                removed_groups.push(all);
            }
            let all = !removed_groups.is_empty() && removed_groups.iter().all(|v| *v);
            if !all {
                if removed_groups.iter().any(|v| *v) { remove(&nodes, event, &removed_groups, &mut event_edits); }
                edits.extend(event_edits);
            }
            removed_events.push(all);
        }
        if removed_events.iter().any(|v| *v) { remove(&nodes, hooks, &removed_events, &mut edits); }
    }
    if edits.is_empty() { return Ok(SettingsPlan { actions, new_bytes: None }); }
    edits.sort_unstable_by_key(|e| e.0);
    let mut out = Vec::with_capacity(bytes.len()); let mut pos = 0;
    for (start, end, replacement) in edits { out.extend_from_slice(&bytes[pos..start]); out.extend_from_slice(&replacement); pos = end; }
    out.extend_from_slice(&bytes[pos..]);
    Ok(SettingsPlan { actions, new_bytes: Some(out) })
}
