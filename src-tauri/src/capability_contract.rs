#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use serde_json::Value;

    const FULL_WINDOW_CAPABILITY: &str =
        include_str!("../capabilities/full-thought-rail-windows.json");
    const REQUIRED_WINDOWS: [&str; 2] = ["main", "workspace-*"];
    const REQUIRED_PERMISSIONS: [&str; 24] = [
        "core:app:allow-version",
        "core:event:allow-listen",
        "core:event:allow-unlisten",
        "core:window:allow-destroy",
        "core:window:allow-show",
        "core:window:allow-maximize",
        "core:window:allow-unmaximize",
        "core:window:allow-minimize",
        "core:window:allow-unminimize",
        "core:window:allow-set-fullscreen",
        "core:window:allow-current-monitor",
        "core:window:allow-set-size",
        "core:window:allow-is-maximized",
        "core:window:allow-is-minimized",
        "core:window:allow-is-fullscreen",
        "core:window:allow-is-visible",
        "core:window:allow-scale-factor",
        "core:window:allow-inner-size",
        "core:window:allow-outer-size",
        "core:window:allow-outer-position",
        "core:window:allow-available-monitors",
        "core:window:allow-primary-monitor",
        "core:window:allow-set-position",
        "core:window:allow-set-min-size",
    ];

    fn string_set(value: &Value, field: &str) -> BTreeSet<String> {
        value[field]
            .as_array()
            .unwrap_or_else(|| panic!("capability field `{field}` must be an array"))
            .iter()
            .map(|item| {
                item.as_str()
                    .unwrap_or_else(|| panic!("capability field `{field}` must contain strings"))
                    .to_string()
            })
            .collect()
    }

    fn window_pattern_matches(pattern: &str, label: &str) -> bool {
        pattern
            .strip_suffix('*')
            .map_or(pattern == label, |prefix| label.starts_with(prefix))
    }

    #[test]
    fn full_window_capability_covers_main_and_dynamic_workspace_windows() {
        let capability: Value =
            serde_json::from_str(FULL_WINDOW_CAPABILITY).expect("capability must be valid JSON");
        assert_eq!(capability["identifier"], "full-thought-rail-windows");

        let windows = string_set(&capability, "windows");
        let required = REQUIRED_WINDOWS
            .into_iter()
            .map(str::to_string)
            .collect::<BTreeSet<_>>();
        assert_eq!(windows, required, "capability window scope changed");
        assert!(windows.contains("main"));
        assert!(windows.iter().any(|pattern| window_pattern_matches(
            pattern,
            "workspace-018f0000-0000-7000-8000-000000000001"
        )));
    }

    #[test]
    fn full_window_capability_has_exactly_the_close_and_geometry_permissions() {
        let capability: Value =
            serde_json::from_str(FULL_WINDOW_CAPABILITY).expect("capability must be valid JSON");
        let permissions = string_set(&capability, "permissions");
        let required = REQUIRED_PERMISSIONS
            .into_iter()
            .map(str::to_string)
            .collect::<BTreeSet<_>>();
        assert_eq!(
            permissions, required,
            "capability must stay minimal and complete"
        );
        assert!(capability.get("remote").is_none());
    }

    #[test]
    fn configured_main_window_preserves_normal_defaults_and_never_enables_packaging() {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows = config["app"]["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 1);
        let main = &windows[0];
        assert_eq!(main["width"], 1400);
        assert_eq!(main["height"], 900);
        assert_eq!(main["minWidth"], 960);
        assert_eq!(main["minHeight"], 640);
        assert_eq!(main["resizable"], true);
        assert_eq!(main["dragDropEnabled"], false);
        assert_ne!(main["maximized"], true);
        assert_ne!(main["fullscreen"], true);
        assert_eq!(config["bundle"]["active"], false);
    }
}
