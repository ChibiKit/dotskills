// 뼈대: 동작은 ds02 에서 구현한다.
use super::{HostReader, HostState};
use std::path::Path;

pub struct Codex;

impl HostReader for Codex {
    fn enabled(&self, home: &Path) -> HostState {
        let root = home.join(".codex");
        let mut state = HostState::default();
        super::scan(&root.join("skills"), &mut state, true);
        super::scan(&root.join("skills-archive"), &mut state, false);
        let path = root.join("config.toml");
        let result = super::config(&path).and_then(|text| {
            text.map(|s| {
                toml::from_str::<toml::Value>(&s).map_err(|e| format!("{}: {e}", path.display()))
            })
            .transpose()
        });
        match result {
            Ok(Some(value)) => {
                if let Some(plugins) = value.get("plugins").and_then(|v| v.as_table()) {
                    for (key, value) in plugins {
                        let (name, market) = key.rsplit_once('@').unwrap_or((key, ""));
                        let normalized = name.to_lowercase();
                        if value.get("enabled").and_then(|v| v.as_bool()) == Some(true) {
                            let cache = root.join("plugins/cache").join(market).join(name);
                            let best = std::fs::read_dir(cache)
                                .ok()
                                .into_iter()
                                .flatten()
                                .flatten()
                                .filter(|e| e.path().is_dir())
                                .map(|e| e.file_name().to_string_lossy().into_owned())
                                .max_by(|a, b| {
                                    let parts = |s: &str| {
                                        s.split('.')
                                            .map(|p| p.parse::<u64>().unwrap_or(0))
                                            .collect::<Vec<_>>()
                                    };
                                    parts(a).cmp(&parts(b)).then_with(|| a.cmp(b))
                                });
                            let slot = state.on.entry(normalized).or_insert(None);
                            if slot.is_none() {
                                *slot = best;
                            }
                        } else {
                            state.off.insert(normalized);
                        }
                    }
                }
            }
            Err(e) => state.error = Some(e),
            _ => {}
        }
        super::finish(&mut state);
        state
    }
}
