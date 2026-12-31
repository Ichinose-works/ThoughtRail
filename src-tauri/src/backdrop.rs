//! The picture behind the page is an appearance preference of this computer. It lives beside the other
//! app settings, never inside a library, so backups and exports do not carry it.
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{ipc::Response, AppHandle, Manager};

const MAX_BYTES: usize = 16 * 1024 * 1024;

fn picture_path(root: &Path, id: &str) -> Result<PathBuf, String> {
    if id.len() != 64 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("背景图片编号无效".into());
    }
    Ok(root.join(format!("{id}.jpg")))
}

fn save_at(root: &Path, bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > MAX_BYTES || !bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Err("背景图片数据无效".into());
    }
    let failed = |error: std::io::Error| format!("背景图片未能保存：{error}");
    let id = format!("{:x}", Sha256::digest(bytes));
    fs::create_dir_all(root).map_err(failed)?;
    let mut file = tempfile::NamedTempFile::new_in(root).map_err(failed)?;
    file.write_all(bytes).map_err(failed)?;
    file.as_file().sync_all().map_err(failed)?;
    file.persist(picture_path(root, &id)?)
        .map_err(|error| failed(error.error))?;
    Ok(id)
}

fn prune_at(root: &Path, keep: Option<&str>) -> Result<(), String> {
    let kept = keep.map(|id| picture_path(root, id)).transpose()?;
    let entries = match fs::read_dir(root) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        entries => entries.map_err(|error| error.to_string())?,
    };
    for path in entries.flatten().map(|entry| entry.path()) {
        if path.extension().is_some_and(|kind| kind == "jpg") && Some(&path) != kept.as_ref() {
            fs::remove_file(&path).map_err(|error| format!("旧背景图片未能删除：{error}"))?;
        }
    }
    Ok(())
}

async fn in_folder<T: Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let root = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?
        .join("backdrops");
    tauri::async_runtime::spawn_blocking(move || work(&root))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_backdrop(app: AppHandle, data_base64: String) -> Result<String, String> {
    in_folder(app, move |root| {
        let bytes = STANDARD
            .decode(data_base64)
            .map_err(|_| "背景图片数据无效".to_string())?;
        save_at(root, &bytes)
    })
    .await
}

#[tauri::command]
pub async fn read_backdrop(app: AppHandle, id: String) -> Result<Response, String> {
    in_folder(app, move |root| {
        fs::read(picture_path(root, &id)?)
            .map(Response::new)
            .map_err(|error| format!("背景图片无法读取：{error}"))
    })
    .await
}

/// Deletes every stored picture except the one in use.
#[tauri::command]
pub async fn prune_backdrops(app: AppHandle, keep: Option<String>) -> Result<(), String> {
    in_folder(app, move |root| prune_at(root, keep.as_deref())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pruning_keeps_the_picture_in_use_and_ids_cannot_leave_the_folder() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("backdrops");
        prune_at(&root, None).unwrap();
        let first = save_at(&root, b"\xFF\xD8\xFFfirst").unwrap();
        let second = save_at(&root, b"\xFF\xD8\xFFsecond").unwrap();
        assert!(save_at(&root, b"<svg>").is_err());
        let outside = home.path().join("app-icon.json");
        fs::write(&outside, "{}").unwrap();

        prune_at(&root, Some(&second)).unwrap();
        assert!(!picture_path(&root, &first).unwrap().exists());
        assert_eq!(
            fs::read(picture_path(&root, &second).unwrap()).unwrap(),
            b"\xFF\xD8\xFFsecond"
        );
        assert!(prune_at(&root, Some("../app-icon")).is_err());
        assert!(picture_path(&root, "../app-icon").is_err());
        assert!(outside.exists() && picture_path(&root, &second).unwrap().exists());
    }
}
