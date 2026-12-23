// 뼈대: 동작은 ds02 에서 구현한다.
use super::{HostReader, HostState};
use std::path::Path;

pub struct Claude;

impl HostReader for Claude {
    fn enabled(&self, home: &Path) -> HostState {
        let root = home.join(".claude");
        let mut state = HostState::default();
        super::scan(&root.join("skills"), &mut state, true);
        super::scan(&root.join("skills-archive"), &mut state, false);
        let path = root.join("settings.json");
        let result = super::config(&path).and_then(|text| {
            text.map(|s| {
                serde_json::from_str::<serde_json::Value>(&s)
                    .map_err(|e| format!("{}: {e}", path.display()))
            })
            .transpose()
        });
        match result {
            Ok(Some(value)) => {
                if let Some(plugins) = value.get("enabledPlugins").and_then(|v| v.as_object()) {
                    for (key, value) in plugins {
                        let name = key
                            .rsplit_once('@')
                            .map_or(key.as_str(), |(name, _)| name)
                            .to_lowercase();
                        if value.as_bool() == Some(true) {
                            state.on.entry(name).or_insert(None);
                        } else {
                            state.off.insert(name);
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
