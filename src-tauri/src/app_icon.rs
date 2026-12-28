use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const EDGE: u32 = 256;
const MAX_RECORD_BYTES: u64 = 1_600_000;
#[derive(Default)]
pub struct AppIconState(pub Mutex<()>);
#[derive(Serialize, Deserialize)]
struct IconRecord {
    version: u8,
    rgba: Option<Vec<u8>>,
}
#[derive(Deserialize)]
pub struct IconInput {
    rgba: Option<Vec<u8>>,
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AppIconInfo {
    preview: Option<String>,
}

fn record_path(root: &Path) -> PathBuf {
    root.join("app-icon.json")
}
fn read_rgba(root: &Path) -> Result<Option<Vec<u8>>, String> {
    let path = record_path(root);
    match fs::metadata(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取应用图标偏好：{error}")),
        Ok(info) if info.len() > MAX_RECORD_BYTES => {
            return Err("应用图标偏好过大，使用默认图标".into())
        }
        _ => {}
    }
    let record: IconRecord =
        serde_json::from_slice(&fs::read(path).map_err(|error| error.to_string())?)
            .map_err(|_| "应用图标偏好损坏，使用默认图标".to_string())?;
    if record.version != 1 {
        return Err("应用图标偏好版本不支持".into());
    }
    validate_rgba(record.rgba.as_deref())?;
    Ok(record.rgba)
}
fn validate_rgba(rgba: Option<&[u8]>) -> Result<(), String> {
    if rgba.is_some_and(|bytes| bytes.len() != (EDGE * EDGE * 4) as usize) {
        return Err("图标像素尺寸无效".into());
    }
    Ok(())
}
fn encode_png(rgba: &[u8]) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, EDGE, EDGE);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|error| error.to_string())?;
        writer
            .write_image_data(rgba)
            .map_err(|error| error.to_string())?;
    }
    Ok(bytes)
}
fn icon_info(rgba: Option<&[u8]>) -> Result<AppIconInfo, String> {
    Ok(AppIconInfo {
        preview: rgba
            .map(encode_png)
            .transpose()?
            .map(|bytes| format!("data:image/png;base64,{}", STANDARD.encode(bytes))),
    })
}
fn ico_path(root: &Path, rgba: &[u8]) -> PathBuf {
    root.join(format!("app-icon-{:x}.ico", Sha256::digest(rgba)))
}
fn persist_icon(root: &Path, rgba: Option<Vec<u8>>) -> Result<AppIconInfo, String> {
    validate_rgba(rgba.as_deref())?;
    fs::create_dir_all(root).map_err(|error| format!("无法创建图标配置目录：{error}"))?;
    if let Some(pixels) = &rgba {
        let png = encode_png(pixels)?;
        // ICO containing a 256px PNG, supported by the Windows Shell and shortcut icons.
        let mut ico = vec![0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 32, 0];
        ico.extend((png.len() as u32).to_le_bytes());
        ico.extend(22_u32.to_le_bytes());
        ico.extend(png);
        let path = ico_path(root, pixels);
        if !path.exists() {
            atomic_write(root, &path, &ico)?;
        }
    }
    let info = icon_info(rgba.as_deref())?;
    let record =
        serde_json::to_vec(&IconRecord { version: 1, rgba }).map_err(|error| error.to_string())?;
    atomic_write(root, &record_path(root), &record)?;
    Ok(info)
}
fn atomic_write(root: &Path, path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut temporary = tempfile::NamedTempFile::new_in(root).map_err(|error| error.to_string())?;
    temporary
        .write_all(bytes)
        .map_err(|error| error.to_string())?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    temporary
        .persist(path)
        .map_err(|error| format!("应用图标未能保存：{}", error.error))?;
    Ok(())
}
pub fn apply_to_window(window: &WebviewWindow) -> Result<(), String> {
    let app = window.app_handle();
    let root = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    let pixels = match read_rgba(&root) {
        Ok(pixels) => pixels,
        Err(error) => {
            eprintln!("{error}");
            None
        }
    };
    let icon = pixels
        .map(|rgba| tauri::image::Image::new_owned(rgba, EDGE, EDGE))
        .or_else(|| app.default_window_icon().cloned());
    if let Some(icon) = icon {
        window
            .set_icon(icon)
            .map_err(|error| format!("无法更新窗口图标：{error}"))?;
    }
    Ok(())
}
pub fn shortcut_icon_path(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    match read_rgba(&root)? {
        Some(rgba) => Ok(ico_path(&root, &rgba)),
        None => std::env::current_exe().map_err(|error| error.to_string()),
    }
}
#[tauri::command]
pub async fn get_app_icon(app: AppHandle) -> Result<AppIconInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = app
            .path()
            .app_config_dir()
            .map_err(|error| error.to_string())?;
        icon_info(read_rgba(&root)?.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn save_app_icon(app: AppHandle, input: IconInput) -> Result<AppIconInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppIconState>();
        let _guard = state.0.lock().map_err(|_| "应用图标更新正忙".to_string())?;
        let root = app
            .path()
            .app_config_dir()
            .map_err(|error| error.to_string())?;
        let info = persist_icon(&root, input.rgba)?;
        let mut failures = Vec::new();
        for window in app.webview_windows().values() {
            if let Err(error) = apply_to_window(window) {
                failures.push(error);
            }
        }
        app.emit("thoughtrail:app-icon-changed", ())
            .map_err(|error| error.to_string())?;
        if !failures.is_empty() {
            return Err(format!(
                "图标已保存，但部分窗口需重新打开：{}",
                failures.join("；")
            ));
        }
        Ok(info)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn durable_icon_retains_rgba_alpha_and_rejects_invalid_update_before_overwrite() {
        let root = tempfile::tempdir().unwrap();
        assert!(read_rgba(root.path()).unwrap().is_none());
        let mut rgba = vec![0; (EDGE * EDGE * 4) as usize];
        rgba[0..4].copy_from_slice(&[10, 20, 30, 128]);
        let info = persist_icon(root.path(), Some(rgba.clone())).unwrap();
        assert!(info.preview.unwrap().starts_with("data:image/png;base64,"));
        assert_eq!(read_rgba(root.path()).unwrap(), Some(rgba.clone()));
        let ico = fs::read(ico_path(root.path(), &rgba)).unwrap();
        assert_eq!(&ico[0..6], &[0, 0, 1, 0, 1, 0]);
        assert_eq!(&ico[22..30], b"\x89PNG\r\n\x1a\n");
        assert!(persist_icon(root.path(), Some(vec![1; 10])).is_err());
        assert_eq!(read_rgba(root.path()).unwrap(), Some(rgba));
        persist_icon(root.path(), None).unwrap();
        assert!(read_rgba(root.path()).unwrap().is_none());
        fs::write(record_path(root.path()), "broken").unwrap();
        assert!(read_rgba(root.path()).is_err());
    }
}
