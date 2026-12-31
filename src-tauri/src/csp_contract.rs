use serde_json::Value;
use std::collections::BTreeSet;

fn config() -> Value {
    serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
}

fn sources(policy: &Value, directive: &str) -> BTreeSet<String> {
    policy[directive]
        .as_str()
        .unwrap()
        .split_whitespace()
        .map(str::to_owned)
        .collect()
}

#[test]
fn production_policy_denies_unneeded_resources_and_keeps_ipc_and_blob_images() {
    let config = config();
    let policy = &config["app"]["security"]["csp"];
    for directive in [
        "default-src",
        "object-src",
        "frame-src",
        "frame-ancestors",
        "base-uri",
        "form-action",
    ] {
        assert_eq!(policy[directive], "'none'", "{directive}");
    }
    assert_eq!(policy["script-src"], "'self'");
    assert_eq!(policy["font-src"], "'self'");
    assert_eq!(
        sources(policy, "connect-src"),
        BTreeSet::from(["ipc:".into(), "http://ipc.localhost".into()])
    );
    assert_eq!(
        sources(policy, "img-src"),
        BTreeSet::from(["'self'".into(), "blob:".into()])
    );
    // CodeMirror style-mod and React geometry/theme style attributes are required.
    assert_eq!(
        sources(policy, "style-src"),
        BTreeSet::from(["'self'".into(), "'unsafe-inline'".into()])
    );
    assert!(!policy.to_string().contains("unsafe-eval"));
}

#[test]
fn development_exceptions_are_only_refresh_preamble_and_fixed_loopback_hmr() {
    let config = config();
    let production = config["app"]["security"]["csp"].as_object().unwrap();
    let development = config["app"]["security"]["devCsp"].as_object().unwrap();
    assert_eq!(
        production.keys().collect::<Vec<_>>(),
        development.keys().collect::<Vec<_>>()
    );
    for (directive, value) in production {
        if !["script-src", "connect-src"].contains(&directive.as_str()) {
            assert_eq!(value, &development[directive], "{directive}");
        }
    }
    assert_eq!(development["script-src"], "'self' 'unsafe-inline'");
    assert_eq!(
        development["connect-src"],
        "ipc: http://ipc.localhost http://127.0.0.1:1420 ws://127.0.0.1:1420"
    );
    assert_eq!(config["build"]["devUrl"], "http://127.0.0.1:1420");
}

#[test]
fn csp_does_not_reenable_asset_protocol_or_disable_tauri_protection_or_packaging_gate() {
    let config = config();
    let security = &config["app"]["security"];
    assert!(security
        .get("dangerousDisableAssetCspModification")
        .is_none());
    assert!(security.get("dangerousRemoteDomainIpcAccess").is_none());
    assert_ne!(security["assetProtocol"]["enable"], true);
    assert_eq!(config["bundle"]["active"], false);
}

#[test]
fn generated_context_preserves_policy_and_hashes_embedded_production_scripts() {
    let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
    let security = &context.config().app.security;
    assert!(security.csp.is_some());
    assert!(security.dev_csp.is_some());
    if !tauri::is_dev() {
        let key = tauri::utils::assets::AssetKey::from("index.html");
        let html = context
            .assets()
            .get(&key)
            .expect("production HTML must be embedded");
        let html = String::from_utf8_lossy(&html);
        assert!(html.contains("/assets/"));
        assert!(!html.contains("/@vite/client"));
        // No static style nonce is injected: dynamic editor styles continue to
        // use the explicitly permitted style-src rather than an ignored fallback.
        assert!(!html.contains("<style"));
        assert!(context
            .assets()
            .csp_hashes(&key)
            .any(|hash| matches!(hash, tauri::utils::assets::CspHash::Script(_))));
    }
}

#[test]
fn authorized_release_overlay_only_enables_the_current_user_windows_installer() {
    let release: Value = serde_json::from_str(include_str!("../tauri.release.conf.json")).unwrap();
    let keys = release
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect::<BTreeSet<_>>();
    assert_eq!(keys, BTreeSet::from(["$schema", "bundle"]));
    // The release overlay must inherit the audited CSP, capabilities, identity
    // and frontend build from the base config without introducing another copy.
    assert_eq!(release["bundle"]["active"], true);
    assert_eq!(config()["identifier"], "com.thoughtrail.desktop");
    assert_eq!(config()["productName"], "ThoughtRail");
    assert_eq!(config()["version"], env!("CARGO_PKG_VERSION"));
    let package: Value = serde_json::from_str(include_str!("../../package.json")).unwrap();
    assert_eq!(config()["version"], package["version"]);
    assert_eq!(release["bundle"]["windows"]["allowDowngrades"], false);
    assert_eq!(release["bundle"]["targets"], serde_json::json!(["nsis"]));
    assert_eq!(
        release["bundle"]["icon"],
        serde_json::json!(["icons/icon.ico"])
    );
    assert_eq!(
        release["bundle"]["windows"]["nsis"]["installMode"],
        "currentUser"
    );
    assert_eq!(
        release["bundle"]["windows"]["nsis"]["languages"],
        serde_json::json!(["English", "SimpChinese"])
    );
}
