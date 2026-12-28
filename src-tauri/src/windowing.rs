use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use uuid::Uuid;

use crate::library_registry::LibraryRegistry;

const WORKSPACE_WINDOW_PREFIX: &str = "workspace-";
const DEFAULT_WINDOW_WIDTH: f64 = 1400.0;
const DEFAULT_WINDOW_HEIGHT: f64 = 900.0;
const MINIMUM_WINDOW_WIDTH: f64 = 960.0;
const MINIMUM_WINDOW_HEIGHT: f64 = 640.0;
const MAXIMUM_WINDOW_WIDTH: f64 = 7680.0;
const MAXIMUM_WINDOW_HEIGHT: f64 = 4320.0;
pub const VAULT_CHANGED_EVENT: &str = "thoughtrail-vault-changed";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWorkspaceWindowInput {
    startup_arguments: Option<Vec<String>>,
    window_id: Option<String>,
    initial_document_id: Option<String>,
    #[serde(default)]
    new_document: bool,
    width: Option<f64>,
    height: Option<f64>,
    x: Option<f64>,
    y: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWorkspaceWindowReceipt {
    label: String,
    window_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastVaultChangeInput {
    document_id: Option<String>,
    kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultChangePayload {
    library_id: String,
    source_window_uuid: String,
    source_window_label: String,
    target_binding_generation: u64,
    sequence: u64,
    document_id: Option<String>,
    kind: String,
}

fn validate_vault_change_kind(kind: &str) -> Result<(), String> {
    match kind {
        "body" | "title" | "organization" | "move" | "trash" | "restore" | "delete" | "library"
        | "aiQueue" => Ok(()),
        _ => Err("想法库变更事件类型无效".to_string()),
    }
}

fn workspace_window_label(window_id: &str) -> Result<String, String> {
    Uuid::parse_str(window_id).map_err(|_| "窗口 UUID 无效".to_string())?;
    Ok(format!("{WORKSPACE_WINDOW_PREFIX}{window_id}"))
}

fn new_workspace_window_identity() -> Result<(String, String), String> {
    let window_id = Uuid::now_v7().to_string();
    let label = workspace_window_label(&window_id)?;
    Ok((window_id, label))
}

fn workspace_window_url(
    initial_document_id: Option<&str>,
    new_document: bool,
) -> Result<String, String> {
    if new_document {
        if initial_document_id.is_some() {
            return Err("新建空白想法不能同时指定初始文档".to_string());
        }
        return Ok("index.html?window=workspace&newDocument=1".to_string());
    }
    match initial_document_id {
        Some(document_id) => {
            Uuid::parse_str(document_id).map_err(|_| "初始文档 UUID 无效".to_string())?;
            Ok(format!(
                "index.html?window=workspace&initialDocumentId={document_id}"
            ))
        }
        None => Ok("index.html?window=workspace".to_string()),
    }
}

fn is_only_app_window(window_count: usize) -> bool {
    window_count <= 1
}

fn workspace_window_size(width: Option<f64>, height: Option<f64>) -> (f64, f64) {
    match (width, height) {
        (Some(width), Some(height))
            if width.is_finite()
                && height.is_finite()
                && (MINIMUM_WINDOW_WIDTH..=MAXIMUM_WINDOW_WIDTH).contains(&width)
                && (MINIMUM_WINDOW_HEIGHT..=MAXIMUM_WINDOW_HEIGHT).contains(&height) =>
        {
            (width.round(), height.round())
        }
        _ => (DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT),
    }
}

fn valid_screen_position(x: Option<f64>, y: Option<f64>) -> Option<tauri::PhysicalPosition<i32>> {
    match (x, y) {
        (Some(x), Some(y))
            if x.is_finite()
                && y.is_finite()
                && x.abs() <= 1_000_000.0
                && y.abs() <= 1_000_000.0 =>
        {
            Some(tauri::PhysicalPosition::new(
                x.round() as i32,
                y.round() as i32,
            ))
        }
        _ => None,
    }
}

fn clamp_physical_position(
    position: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    area: &tauri::PhysicalRect<i32, u32>,
) -> tauri::PhysicalPosition<i32> {
    tauri::PhysicalPosition::new(
        position.x.clamp(
            area.position.x,
            area.position.x + area.size.width.saturating_sub(size.width) as i32,
        ),
        position.y.clamp(
            area.position.y,
            area.position.y + area.size.height.saturating_sub(size.height) as i32,
        ),
    )
}

fn unoccupied_position(
    requested: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    area: &tauri::PhysicalRect<i32, u32>,
    occupied: &[tauri::PhysicalPosition<i32>],
    step: i32,
) -> tauri::PhysicalPosition<i32> {
    let first = clamp_physical_position(requested, size, area);
    let free = |p: &tauri::PhysicalPosition<i32>| {
        occupied.iter().all(|q| {
            (i64::from(q.x) - i64::from(p.x)).abs() >= 8
                || (i64::from(q.y) - i64::from(p.y)).abs() >= 8
        })
    };
    if free(&first) {
        return first;
    }
    let max_x = area.position.x + area.size.width.saturating_sub(size.width) as i32;
    let max_y = area.position.y + area.size.height.saturating_sub(size.height) as i32;
    let step = step.max(16);
    for radius in 1..=occupied.len().saturating_add(1) {
        let delta = step.saturating_mul(radius.min(i32::MAX as usize) as i32);
        for (dx, dy) in [
            (delta, delta),
            (delta, -delta),
            (-delta, delta),
            (-delta, -delta),
            (0, -delta),
            (delta, 0),
            (-delta, 0),
            (0, delta),
        ] {
            let candidate = tauri::PhysicalPosition::new(
                first.x.saturating_add(dx),
                first.y.saturating_add(dy),
            );
            if candidate.x >= area.position.x
                && candidate.x <= max_x
                && candidate.y >= area.position.y
                && candidate.y <= max_y
                && free(&candidate)
            {
                return candidate;
            }
        }
    }
    // Edge clamping can collapse a diagonal; search the available title-bar grid.
    for y in (area.position.y..=max_y).step_by(step as usize) {
        for x in (area.position.x..=max_x).step_by(step as usize) {
            let candidate = tauri::PhysicalPosition::new(x, y);
            if free(&candidate) {
                return candidate;
            }
        }
    }
    first
}

fn place_workspace_window(
    child: &WebviewWindow,
    parent: &WebviewWindow,
    width: f64,
    height: f64,
    requested: Option<tauri::PhysicalPosition<i32>>,
) -> tauri::Result<()> {
    let parent_monitor = parent.current_monitor()?.or(parent.primary_monitor()?);
    let Some(fallback) = parent_monitor else {
        return Ok(());
    };
    let parent_position = parent.outer_position()?;
    let position = requested.unwrap_or_else(|| {
        tauri::PhysicalPosition::new(
            parent_position
                .x
                .saturating_add((32.0 * fallback.scale_factor()) as i32),
            parent_position
                .y
                .saturating_add((32.0 * fallback.scale_factor()) as i32),
        )
    });
    let monitor = parent
        .available_monitors()?
        .into_iter()
        .find(|monitor| {
            let area = monitor.work_area();
            position.x >= area.position.x
                && position.y >= area.position.y
                && i64::from(position.x) < i64::from(area.position.x) + i64::from(area.size.width)
                && i64::from(position.y) < i64::from(area.position.y) + i64::from(area.size.height)
        })
        .unwrap_or(fallback);
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    child.set_position(clamp_physical_position(position, child.outer_size()?, area))?;
    let inner = child.inner_size()?;
    let outer = child.outer_size()?;
    let frame_width = outer.width.saturating_sub(inner.width);
    let frame_height = outer.height.saturating_sub(inner.height);
    let available_width = area.size.width.saturating_sub(frame_width).max(1);
    let available_height = area.size.height.saturating_sub(frame_height).max(1);
    let client = tauri::PhysicalSize::new(
        ((width * scale).round() as u32).min(available_width),
        ((height * scale).round() as u32).min(available_height),
    );
    child.set_min_size(Some(tauri::LogicalSize::new(
        MINIMUM_WINDOW_WIDTH.min(f64::from(available_width) / scale),
        MINIMUM_WINDOW_HEIGHT.min(f64::from(available_height) / scale),
    )))?;
    child.set_size(client)?;
    let occupied: Vec<_> = child
        .app_handle()
        .webview_windows()
        .values()
        .filter(|window| window.label() != child.label())
        .filter_map(|window| window.outer_position().ok())
        .collect();
    child.set_position(unoccupied_position(
        position,
        tauri::PhysicalSize::new(client.width + frame_width, client.height + frame_height),
        area,
        &occupied,
        (32.0 * scale).round() as i32,
    ))?;
    Ok(())
}

fn workspace_launch_url(
    document_id: Option<&str>,
    creating: bool,
    target: Option<crate::library_catalog::LibraryStartupRequest>,
) -> Result<String, String> {
    let new_document = creating
        || target
            .as_ref()
            .is_some_and(|request| request.options.new_document);
    let mut url = workspace_window_url(document_id, new_document)?;
    if let Some(mut target) = target {
        let mut route = tauri::Url::parse(&format!("https://thoughtrail.invalid/{url}"))
            .map_err(|error| error.to_string())?;
        if let Some(path) = target.path {
            route.query_pairs_mut().append_pair("libraryPath", &path);
        }
        if let Some(id) = target.library_id {
            route.query_pairs_mut().append_pair("libraryId", &id);
        }
        target.options.normalize_new_document(new_document);
        if let Some(path) = target.options.folder_path {
            route
                .query_pairs_mut()
                .append_pair("startupFolderPath", &path);
        }
        if let Some(mode) = target.options.mode {
            route.query_pairs_mut().append_pair("startupMode", &mode);
        }
        if let Some(sidebar) = target.options.sidebar {
            route
                .query_pairs_mut()
                .append_pair("startupSidebar", &sidebar);
        }
        url = format!("index.html?{}", route.query().unwrap_or(""));
    }
    Ok(url)
}

#[tauri::command]
pub async fn open_workspace_window(
    app: AppHandle,
    window: WebviewWindow,
    input: OpenWorkspaceWindowInput,
) -> Result<OpenWorkspaceWindowReceipt, String> {
    let (window_id, label) = if let Some(id) = input.window_id {
        Uuid::parse_str(&id).map_err(|_| "新窗口 UUID 无效".to_string())?;
        let label = format!("{WORKSPACE_WINDOW_PREFIX}{id}");
        if app.get_webview_window(&label).is_some() {
            return Err("新窗口 UUID 已被使用".to_string());
        }
        (id, label)
    } else {
        new_workspace_window_identity()?
    };
    let target = input
        .startup_arguments
        .as_ref()
        .map(|args| crate::library_catalog::parse_startup_request(args.iter()))
        .transpose()?;
    let explicit_target = target
        .as_ref()
        .is_some_and(|target| target.path.is_some() || target.library_id.is_some());
    let url = workspace_launch_url(
        input.initial_document_id.as_deref(),
        input.new_document,
        target,
    )?;
    let (width, height) = workspace_window_size(input.width, input.height);
    let position = valid_screen_position(input.x, input.y);
    let registry = app.state::<LibraryRegistry>();
    let context = if explicit_target {
        None
    } else {
        Some(registry.inherit_window(window.label(), &label, &window_id)?)
    };

    // `App` maps to `build.devUrl` while developing and to the bundled entry
    // point after release. This command must remain async: Tauri documents a
    // WebView2 deadlock when dynamic windows are built in synchronous commands.
    let build_result = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title(
            context
                .as_ref()
                .map(|context| context.window_title())
                .unwrap_or_else(|| "ThoughtRail".to_string()),
        )
        .inner_size(width, height)
        .min_inner_size(MINIMUM_WINDOW_WIDTH, MINIMUM_WINDOW_HEIGHT)
        .resizable(true)
        .visible(false)
        .disable_drag_drop_handler()
        .build();
    let child = match build_result {
        Ok(child) => child,
        Err(error) => {
            let cleanup_error = registry.release_window(&label).err();
            return Err(match cleanup_error {
                Some(cleanup_error) => format!(
                    "无法创建 ThoughtRail 新窗口：{error}；同时无法释放预留绑定：{cleanup_error}"
                ),
                None => format!("无法创建 ThoughtRail 新窗口：{error}"),
            });
        }
    };
    crate::webview_health::install(&child);
    if let Err(error) = place_workspace_window(&child, &window, width, height, position) {
        eprintln!("新窗口位置恢复失败，保留系统默认位置：{error}");
    }
    if let Err(error) = crate::app_icon::apply_to_window(&child) {
        eprintln!("{error}");
    }
    if let Err(error) = child.show() {
        let _ = child.destroy();
        let _ = registry.release_window(&label);
        return Err(format!("无法显示 ThoughtRail 新窗口：{error}"));
    }
    if let Err(error) = child.set_focus() {
        eprintln!("新窗口已打开，但无法立即获得焦点：{error}");
    }

    Ok(OpenWorkspaceWindowReceipt { label, window_id })
}

#[tauri::command]
pub async fn is_last_app_window(app: AppHandle) -> bool {
    is_only_app_window(app.webview_windows().len())
}

#[tauri::command]
pub async fn broadcast_vault_change(
    app: AppHandle,
    window: WebviewWindow,
    input: BroadcastVaultChangeInput,
) -> Result<(), String> {
    if let Some(document_id) = input.document_id.as_deref() {
        Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    }
    validate_vault_change_kind(&input.kind)?;
    broadcast_change_from_label(&app, window.label(), input)
}

pub(crate) fn broadcast_library_refresh(app: &AppHandle, label: &str) -> Result<(), String> {
    broadcast_change_from_label(
        app,
        label,
        BroadcastVaultChangeInput {
            document_id: None,
            kind: "library".to_string(),
        },
    )
}

fn broadcast_change_from_label(
    app: &AppHandle,
    label: &str,
    input: BroadcastVaultChangeInput,
) -> Result<(), String> {
    let route = app.state::<LibraryRegistry>().next_event_route(label)?;
    let mut failures = Vec::new();
    for target in route.targets {
        let Some(target_window) = app.get_webview_window(&target.window_label) else {
            // A binding is reserved before a dynamic WebView is built. A change
            // during that short interval is reconciled by the new window's
            // initial load, so it must not turn a successful data write into an
            // event error or release the reservation.
            continue;
        };
        let payload = VaultChangePayload {
            library_id: route.library_id.clone(),
            source_window_uuid: route.source_window_id.clone(),
            source_window_label: label.to_string(),
            target_binding_generation: target.binding_generation,
            sequence: route.sequence,
            document_id: input.document_id.clone(),
            kind: input.kind.clone(),
        };
        if let Err(error) = target_window.emit(VAULT_CHANGED_EVENT, payload) {
            failures.push(format!("{}：{error}", target.window_label));
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!("无法通知部分同库窗口刷新：{}", failures.join("；")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_window_label_uses_the_window_uuid_only() {
        let id = "018f0000-0000-7000-8000-000000000001";
        assert_eq!(
            workspace_window_label(id).unwrap(),
            "workspace-018f0000-0000-7000-8000-000000000001"
        );
        assert!(workspace_window_label("not-a-uuid").is_err());
    }

    #[test]
    fn repeated_open_requests_receive_distinct_window_identities() {
        let first = new_workspace_window_identity().unwrap();
        let second = new_workspace_window_identity().unwrap();
        assert_ne!(first, second);
        assert!(first.1.starts_with(WORKSPACE_WINDOW_PREFIX));
        assert!(second.1.starts_with(WORKSPACE_WINDOW_PREFIX));
    }

    #[test]
    fn workspace_window_route_keeps_the_initial_document_optional() {
        let document_id = "018f0000-0000-7000-8000-000000000002";
        assert_eq!(
            workspace_window_url(Some(document_id), false).unwrap(),
            format!("index.html?window=workspace&initialDocumentId={document_id}")
        );
        assert_eq!(
            workspace_window_url(None, false).unwrap(),
            "index.html?window=workspace"
        );
        assert_eq!(
            workspace_window_url(None, true).unwrap(),
            "index.html?window=workspace&newDocument=1"
        );
        assert!(workspace_window_url(Some(document_id), true).is_err());
        assert!(workspace_window_url(Some("not-a-uuid"), false).is_err());
    }

    #[test]
    fn launch_routes_preserve_library_identity_and_presentation_before_page_load() {
        let target = crate::library_catalog::parse_startup_request([
            "ThoughtRail",
            r"--library-path=C:\Libraries\Test.idea-vault",
            "--mode=flow",
            "--sidebar=hide",
            "--folder-path=父/子",
        ])
        .unwrap();
        let url = workspace_launch_url(None, true, Some(target)).unwrap();
        let parsed = tauri::Url::parse(&format!("https://fixture.invalid/{url}")).unwrap();
        let pairs: std::collections::HashMap<_, _> = parsed.query_pairs().into_owned().collect();
        assert_eq!(pairs.get("newDocument").unwrap(), "1");
        assert_eq!(pairs.get("startupMode").unwrap(), "quick");
        assert_eq!(pairs.get("startupSidebar").unwrap(), "hide");
        assert_eq!(pairs.get("startupFolderPath").unwrap(), "父/子");
        assert_eq!(
            pairs.get("libraryPath").unwrap(),
            r"C:\Libraries\Test.idea-vault"
        );
        let flow =
            crate::library_catalog::parse_startup_request(["ThoughtRail", "--mode=flow"]).unwrap();
        assert!(workspace_launch_url(
            Some("018f0000-0000-7000-8000-000000000001"),
            false,
            Some(flow)
        )
        .unwrap()
        .contains("startupMode=flow"));
    }

    #[test]
    fn last_app_window_query_counts_full_windows() {
        assert!(is_only_app_window(1));
        assert!(!is_only_app_window(2));
        assert!(!is_only_app_window(4));
    }

    #[test]
    fn complete_windows_use_only_valid_remembered_normal_sizes() {
        assert_eq!(
            workspace_window_size(Some(1280.4), Some(801.6)),
            (1280.0, 802.0)
        );
        assert_eq!(
            workspace_window_size(Some(800.0), Some(500.0)),
            (1400.0, 900.0)
        );
        assert_eq!(
            workspace_window_size(Some(f64::NAN), Some(820.0)),
            (1400.0, 900.0)
        );
        assert_eq!(workspace_window_size(None, None), (1400.0, 900.0));
    }

    #[test]
    fn workspace_positions_support_negative_monitors_and_reject_invalid_numbers() {
        assert_eq!(
            valid_screen_position(Some(-2100.4), Some(-100.6)),
            Some(tauri::PhysicalPosition::new(-2100, -101))
        );
        for value in [f64::NAN, f64::INFINITY, -f64::INFINITY, 1_000_001.0] {
            assert!(valid_screen_position(Some(value), Some(0.0)).is_none());
            assert!(valid_screen_position(Some(0.0), Some(value)).is_none());
        }
        assert!(valid_screen_position(None, Some(1.0)).is_none());
    }

    #[test]
    fn workspace_outer_rect_stays_inside_negative_and_small_work_areas() {
        let area = tauri::PhysicalRect {
            position: tauri::PhysicalPosition::new(-2560, -200),
            size: tauri::PhysicalSize::new(2560, 1400),
        };
        assert_eq!(
            clamp_physical_position(
                tauri::PhysicalPosition::new(-2400, -150),
                tauri::PhysicalSize::new(1500, 1000),
                &area
            ),
            tauri::PhysicalPosition::new(-2400, -150)
        );
        assert_eq!(
            clamp_physical_position(
                tauri::PhysicalPosition::new(-100, 900),
                tauri::PhysicalSize::new(1500, 1000),
                &area
            ),
            tauri::PhysicalPosition::new(-1500, 200)
        );
        assert_eq!(
            clamp_physical_position(
                tauri::PhysicalPosition::new(-9999, -9999),
                tauri::PhysicalSize::new(4000, 2000),
                &area
            ),
            area.position
        );
    }

    #[test]
    fn vault_change_kinds_are_closed_to_known_authoritative_changes() {
        for kind in [
            "body",
            "title",
            "organization",
            "move",
            "trash",
            "restore",
            "delete",
            "library",
            "aiQueue",
        ] {
            assert!(validate_vault_change_kind(kind).is_ok());
        }
        assert!(validate_vault_change_kind("unknown").is_err());
        assert!(validate_vault_change_kind("").is_err());
    }

    #[test]
    fn cascading_windows_wrap_at_the_edge_without_complete_overlap() {
        let area = tauri::PhysicalRect {
            position: tauri::PhysicalPosition::new(-1920, 0),
            size: tauri::PhysicalSize::new(1920, 1080),
        };
        let size = tauri::PhysicalSize::new(1400, 900);
        let edge = tauri::PhysicalPosition::new(-1400, 180);
        let mut occupied = vec![edge];
        for _ in 0..8 {
            let next = unoccupied_position(edge, size, &area, &occupied, 32);
            assert!(!occupied.contains(&next));
            assert!(next.x >= -1920 && next.x <= -1400 && next.y >= 0 && next.y <= 180);
            occupied.push(next);
        }
    }
}
