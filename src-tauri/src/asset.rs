#[cfg(test)]
use crate::storage::initialize_vault_at;
use crate::storage::{now_millis, open_database};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use tauri::{ipc::Response, WebviewWindow};
use tempfile::NamedTempFile;
use uuid::Uuid;

pub(crate) const ASSET_URI_PREFIX: &str = "thoughtrail-asset://";
const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportImageAssetInput {
    data_base64: String,
    file_name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadImageAssetInput {
    id: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredImageAsset {
    pub id: String,
    pub sha256: String,
    pub relative_path: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub created_at: i64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct AssetMarkdownReference {
    pub asset_id: String,
    pub alt: String,
    pub url_from: usize,
    pub url_to: usize,
}

#[derive(Clone, Copy)]
struct ImageKind {
    mime_type: &'static str,
    extension: &'static str,
}

fn detect_image_kind(bytes: &[u8]) -> Option<ImageKind> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some(ImageKind {
            mime_type: "image/png",
            extension: "png",
        })
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(ImageKind {
            mime_type: "image/jpeg",
            extension: "jpg",
        })
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some(ImageKind {
            mime_type: "image/gif",
            extension: "gif",
        })
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some(ImageKind {
            mime_type: "image/webp",
            extension: "webp",
        })
    } else {
        None
    }
}

pub(crate) fn checked_asset_path(
    vault_path: &Path,
    relative_path: &str,
) -> Result<PathBuf, String> {
    let relative = Path::new(relative_path);
    if relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
        || relative.components().next() != Some(Component::Normal("assets".as_ref()))
    {
        return Err("图片资源路径无效，已停止访问以保护想法库".to_string());
    }
    Ok(vault_path.join(relative))
}

fn asset_from_row(
    vault_path: &Path,
    id: String,
    sha256: String,
    relative_path: String,
    mime_type: String,
    size_bytes: i64,
    created_at: i64,
) -> Result<StoredImageAsset, String> {
    checked_asset_path(vault_path, &relative_path)?;
    Ok(StoredImageAsset {
        id,
        sha256,
        relative_path,
        mime_type,
        size_bytes,
        created_at,
    })
}

fn image_asset_by_sha256(
    connection: &Connection,
    vault_path: &Path,
    sha256: &str,
) -> Result<Option<StoredImageAsset>, String> {
    let row: Option<(String, String, String, String, i64, i64)> = connection
        .query_row(
            "SELECT id, sha256, relative_path, mime_type, size_bytes, created_at \
             FROM assets WHERE sha256 = ?1",
            [sha256],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("无法读取重复图片资源：{error}"))?;
    row.map(|(id, hash, relative, mime, size, created)| {
        asset_from_row(vault_path, id, hash, relative, mime, size, created)
    })
    .transpose()
}

pub(crate) fn parse_asset_markdown_references(body: &str) -> Vec<AssetMarkdownReference> {
    let bytes = body.as_bytes();
    let mut references = Vec::new();
    let mut cursor = 0;
    while cursor + 2 <= bytes.len() {
        let Some(relative_image_start) = body[cursor..].find("![") else {
            break;
        };
        let image_start = cursor + relative_image_start;
        let alt_start = image_start + 2;
        let alt_line = &body[alt_start
            ..body[alt_start..]
                .find('\n')
                .map(|offset| alt_start + offset)
                .unwrap_or(body.len())];
        let Some(relative_alt_end) = alt_line.find("](") else {
            cursor = alt_start;
            continue;
        };
        let alt_end = alt_start + relative_alt_end;
        let url_from = alt_end + 2;
        let url_line = &body[url_from
            ..body[url_from..]
                .find('\n')
                .map(|offset| url_from + offset)
                .unwrap_or(body.len())];
        let Some(relative_url_end) = url_line.find(')') else {
            cursor = url_from;
            continue;
        };
        // The display width is a Markdown title, not part of the asset URI. Export
        // rewrites only this URI span, preserving each occurrence's width verbatim.
        let reference_end = url_from + relative_url_end;
        let raw = &body[url_from..reference_end];
        let relative_uri_end = raw.find(' ').unwrap_or(raw.len());
        let suffix = &raw[relative_uri_end..];
        let valid_width = suffix
            .strip_prefix(" \"tr-width=")
            .and_then(|value| value.strip_suffix('"'))
            .is_some_and(|value| {
                !value.is_empty()
                    && value.len() <= 5
                    && value.bytes().all(|byte| byte.is_ascii_digit())
            });
        if !suffix.is_empty() && !valid_width {
            cursor = reference_end.saturating_add(1);
            continue;
        }
        let url_to = url_from + relative_uri_end;
        let url = &body[url_from..url_to];
        if let Some(asset_id) = url.strip_prefix(ASSET_URI_PREFIX) {
            if Uuid::parse_str(asset_id).is_ok() {
                references.push(AssetMarkdownReference {
                    asset_id: asset_id.to_string(),
                    alt: body[alt_start..alt_end].to_string(),
                    url_from,
                    url_to,
                });
            }
        }
        cursor = reference_end.saturating_add(1);
    }
    references
}

pub(crate) fn sync_document_asset_links(
    transaction: &Transaction<'_>,
    document_id: &str,
    body: &str,
) -> Result<(), String> {
    transaction
        .execute(
            "DELETE FROM document_assets WHERE document_id = ?1",
            [document_id],
        )
        .map_err(|error| format!("无法刷新文档图片关联：{error}"))?;
    let mut seen = HashSet::new();
    for reference in parse_asset_markdown_references(body) {
        if !seen.insert(reference.asset_id.clone()) {
            continue;
        }
        transaction
            .execute(
                "INSERT INTO document_assets (document_id, asset_id) \
                 SELECT ?1, id FROM assets WHERE id = ?2",
                params![document_id, reference.asset_id],
            )
            .map_err(|error| format!("无法记录文档图片关联：{error}"))?;
    }
    crate::file_snapshot::sync_links(transaction, document_id, body)?;
    crate::storage::side_drafts::passages::sync(transaction, document_id, body)?;
    crate::paragraph_refs::sync_source(transaction, document_id, body)
}

pub(crate) fn get_image_asset_at(
    vault_path: &Path,
    asset_id: &str,
) -> Result<Option<StoredImageAsset>, String> {
    Uuid::parse_str(asset_id).map_err(|_| "图片资源 UUID 无效".to_string())?;
    let connection = open_database(vault_path)?;
    let row: Option<(String, String, String, String, i64, i64)> = connection
        .query_row(
            "SELECT id, sha256, relative_path, mime_type, size_bytes, created_at \
             FROM assets WHERE id = ?1",
            [asset_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("无法读取图片资源：{error}"))?;
    row.map(|(id, hash, relative, mime, size, created)| {
        asset_from_row(vault_path, id, hash, relative, mime, size, created)
    })
    .transpose()
}

fn read_verified_image_asset_file(
    vault_path: &Path,
    asset: &StoredImageAsset,
) -> Result<(PathBuf, Vec<u8>), String> {
    let path = checked_asset_path(vault_path, &asset.relative_path)?;
    let bytes = fs::read(&path).map_err(|error| {
        format!(
            "图片资源 {} 无法读取（{}）：{error}",
            asset.id,
            path.display()
        )
    })?;
    if bytes.len() as i64 != asset.size_bytes
        || format!("{:x}", Sha256::digest(&bytes)) != asset.sha256
    {
        return Err(format!(
            "图片资源 {} 校验失败，已停止访问以避免使用损坏数据",
            asset.id
        ));
    }
    let Some(kind) = detect_image_kind(&bytes) else {
        return Err(format!("图片资源 {} 的文件格式已损坏", asset.id));
    };
    if kind.mime_type != asset.mime_type {
        return Err(format!("图片资源 {} 的类型记录不一致", asset.id));
    }
    Ok((path, bytes))
}

pub(crate) fn verify_image_asset_file(
    vault_path: &Path,
    asset: &StoredImageAsset,
) -> Result<PathBuf, String> {
    read_verified_image_asset_file(vault_path, asset).map(|(path, _)| path)
}

fn read_image_asset_at(vault_path: &Path, asset_id: &str) -> Result<Vec<u8>, String> {
    let gate = crate::resource_maintenance::gate(vault_path)?;
    let _guard = gate.read().map_err(|_| "无法保护编辑图片")?;
    let connection = open_database(vault_path)?;
    if !crate::resource_maintenance::public_resource(&connection, "image", asset_id)? {
        return Err(format!("图片资源 {asset_id} 不在当前想法库中"));
    }
    let asset = get_image_asset_at(vault_path, asset_id)?
        .ok_or_else(|| format!("图片资源 {asset_id} 不在当前想法库中"))?;
    crate::resource_maintenance::pin_import(vault_path, asset_id)?;
    read_verified_image_asset_file(vault_path, &asset).map(|(_, bytes)| bytes)
}

fn list_image_assets_at(vault_path: &Path) -> Result<Vec<StoredImageAsset>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut statement = connection
        .prepare(
            "SELECT id, sha256, relative_path, mime_type, size_bytes, created_at \
             FROM assets ORDER BY created_at ASC, id ASC",
        )
        .map_err(|error| format!("无法准备图片资源查询：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
            ))
        })
        .map_err(|error| format!("无法读取图片资源：{error}"))?;
    let mut assets = Vec::new();
    for row in rows {
        let (id, hash, relative, mime, size, created) =
            row.map_err(|error| format!("无法解析图片资源：{error}"))?;
        if crate::resource_maintenance::public_resource(&connection, "image", &id)? {
            assets.push(asset_from_row(vault_path, id, hash, relative, mime, size, created)?);
        }
    }
    Ok(assets)
}

fn persist_new_asset_file(path: &Path, bytes: &[u8]) -> Result<bool, String> {
    let parent = path
        .parent()
        .ok_or_else(|| "图片资源目录无效".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建图片资源目录：{error}"))?;
    match fs::read(path) {
        Ok(existing) if existing == bytes => return Ok(false),
        Ok(_) => return Err("图片资源散列路径已被不同内容占用，未覆盖原文件".to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("无法核对已有图片资源：{error}")),
    }
    let mut temporary =
        NamedTempFile::new_in(parent).map_err(|error| format!("无法创建图片临时文件：{error}"))?;
    temporary
        .write_all(bytes)
        .map_err(|error| format!("无法写入图片临时文件：{error}"))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| format!("无法同步图片临时文件：{error}"))?;
    match temporary.persist_noclobber(path) {
        Ok(_) => Ok(true),
        Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
            let existing = fs::read(path)
                .map_err(|read_error| format!("无法核对并发写入的图片资源：{read_error}"))?;
            if existing == bytes {
                Ok(false)
            } else {
                Err("图片资源散列路径已被不同内容占用，未覆盖原文件".to_string())
            }
        }
        Err(error) => Err(format!("无法安全保存图片资源：{}", error.error)),
    }
}

fn validate_deduplicated_asset(
    asset: &StoredImageAsset,
    relative_path: &str,
    mime_type: &str,
    size_bytes: i64,
) -> Result<(), String> {
    if asset.relative_path == relative_path
        && asset.mime_type == mime_type
        && asset.size_bytes == size_bytes
    {
        Ok(())
    } else {
        Err("重复图片的资源记录与内容散列不一致，已停止导入".to_string())
    }
}

fn import_image_asset_at(
    vault_path: &Path,
    input: &ImportImageAssetInput,
) -> Result<StoredImageAsset, String> {
    let encoded = input.data_base64.trim();
    if encoded.is_empty() {
        return Err("没有收到图片内容".to_string());
    }
    if encoded.len() > (MAX_IMAGE_BYTES * 4 / 3 + 16) {
        return Err(format!(
            "图片超过 {} MB 限制",
            MAX_IMAGE_BYTES / 1024 / 1024
        ));
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "图片数据不是有效的 Base64".to_string())?;
    if bytes.is_empty() {
        return Err("空白图片不会被导入".to_string());
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(format!(
            "图片超过 {} MB 限制",
            MAX_IMAGE_BYTES / 1024 / 1024
        ));
    }
    let kind = detect_image_kind(&bytes).ok_or_else(|| {
        format!(
            "{} 不是受支持的 PNG、JPEG、GIF 或 WebP 图片",
            input.file_name.trim()
        )
    })?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let gate = crate::resource_maintenance::gate(vault_path)?;
    let _guard = gate.read().map_err(|_| "无法保护图片导入")?;
    let relative_path = format!(
        "assets/{}/{}/{}.{}",
        &hash[0..2],
        &hash[2..4],
        hash,
        kind.extension
    );
    let absolute_path = checked_asset_path(vault_path, &relative_path)?;
    let connection = open_database(vault_path)?;
    if let Some(existing) = image_asset_by_sha256(&connection, vault_path, &hash)? {
        validate_deduplicated_asset(
            &existing,
            &relative_path,
            kind.mime_type,
            bytes.len() as i64,
        )?;
        persist_new_asset_file(&absolute_path, &bytes)?;
        crate::resource_maintenance::pin_import(vault_path, &existing.id)?;
        return Ok(existing);
    }

    persist_new_asset_file(&absolute_path, &bytes)?;

    let id = Uuid::now_v7().to_string();
    let created_at = now_millis()?;
    connection
        .execute(
        "INSERT OR IGNORE INTO assets (id, sha256, relative_path, mime_type, size_bytes, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            id,
            hash,
            relative_path,
            kind.mime_type,
            bytes.len() as i64,
            created_at
        ],
    )
        .map_err(|error| format!("无法登记图片资源：{error}"))?;
    let stored = image_asset_by_sha256(&connection, vault_path, &hash)?
        .ok_or_else(|| "图片资源登记后无法读取".to_string())?;
    validate_deduplicated_asset(&stored, &relative_path, kind.mime_type, bytes.len() as i64)?;
    crate::resource_maintenance::pin_import(vault_path, &stored.id)?;
    Ok(stored)
}

#[cfg(test)]
pub(crate) fn import_image_asset_for_test(
    vault_path: &Path,
    data_base64: &str,
    file_name: &str,
) -> Result<StoredImageAsset, String> {
    import_image_asset_at(
        vault_path,
        &ImportImageAssetInput {
            data_base64: data_base64.to_string(),
            file_name: file_name.to_string(),
        },
    )
}

#[tauri::command]
pub async fn list_image_assets(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<StoredImageAsset>, String> {
    crate::diagnostics::blocking_request(window, "list_image_assets", diagnostic, move |root| {
        list_image_assets_at(&root)
    })
    .await
}

#[tauri::command]
pub async fn import_image_asset(
    window: WebviewWindow,
    input: ImportImageAssetInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredImageAsset, String> {
    crate::diagnostics::blocking_request(window, "import_image_asset", diagnostic, move |root| {
        import_image_asset_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn read_image_asset(
    window: WebviewWindow,
    input: ReadImageAssetInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Response, String> {
    crate::diagnostics::blocking_request(window, "read_image_asset", diagnostic, move |root| {
        let bytes = read_image_asset_at(&root, &input.id)?;
        Ok(Response::new(bytes))
    })
    .await
}

/// The picture this process last put on the system clipboard with 「复制图片」.
/// Pasting it into the same library while the clipboard still holds it reuses
/// the original asset and its width instead of importing a re-encoded copy.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CopiedImage {
    asset_id: String,
    alt: String,
    width: Option<u32>,
}

struct CopiedImageRecord {
    root: PathBuf,
    image: CopiedImage,
    sequence: u32,
}

static COPIED_IMAGE: std::sync::Mutex<Option<CopiedImageRecord>> = std::sync::Mutex::new(None);

/// Changes whenever any program writes or empties the clipboard.
#[cfg(windows)]
fn clipboard_sequence() -> Option<u32> {
    let value = unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() };
    (value != 0).then_some(value)
}
#[cfg(not(windows))]
fn clipboard_sequence() -> Option<u32> {
    None
}

fn remember_copied_image_at(
    root: &Path,
    image: CopiedImage,
    sequence: Option<u32>,
) -> Result<(), String> {
    if Uuid::parse_str(&image.asset_id).is_err()
        || image.alt.contains([']', '\n', '\r'])
        || image.alt.chars().count() > 1000
        || image.width.is_some_and(|width| !(1..=4096).contains(&width))
    {
        return Err("复制的图片记录无效".into());
    }
    let record = match sequence {
        Some(sequence) => Some(CopiedImageRecord {
            root: fs::canonicalize(root).map_err(|error| error.to_string())?,
            image,
            sequence,
        }),
        None => None,
    };
    *COPIED_IMAGE.lock().map_err(|_| "无法记录复制的图片")? = record;
    Ok(())
}

/// The copied picture when the clipboard is unchanged since the copy, the
/// pasting window is bound to the same library and the asset is still there and
/// public. Anything else returns none and the paste imports as before.
fn copied_image_for_paste_at(
    root: &Path,
    sequence: Option<u32>,
) -> Result<Option<CopiedImage>, String> {
    let (copied_root, image) = {
        let slot = COPIED_IMAGE.lock().map_err(|_| "无法读取复制的图片")?;
        match slot.as_ref() {
            Some(record) if sequence == Some(record.sequence) => {
                (record.root.clone(), record.image.clone())
            }
            _ => return Ok(None),
        }
    };
    if fs::canonicalize(root).ok().as_deref() != Some(copied_root.as_path()) {
        return Ok(None);
    }
    let gate = crate::resource_maintenance::gate(root)?;
    let _guard = gate.read().map_err(|_| "无法保护图片粘贴")?;
    let connection = open_database(root)?;
    if !crate::resource_maintenance::public_resource(&connection, "image", &image.asset_id)? {
        return Ok(None);
    }
    let Some(asset) = get_image_asset_at(root, &image.asset_id)? else {
        return Ok(None);
    };
    if verify_image_asset_file(root, &asset).is_err() {
        return Ok(None);
    }
    // Like an import: keep the asset until the pasted reference is saved.
    crate::resource_maintenance::pin_import(root, &asset.id)?;
    Ok(Some(image))
}

#[tauri::command]
pub async fn remember_copied_image(
    window: WebviewWindow,
    image: CopiedImage,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<(), String> {
    crate::diagnostics::blocking_request(window, "remember_copied_image", diagnostic, move |root| {
        remember_copied_image_at(&root, image, clipboard_sequence())
    })
    .await
}

#[tauri::command]
pub async fn copied_image_for_paste(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Option<CopiedImage>, String> {
    crate::diagnostics::blocking_request(window, "copied_image_for_paste", diagnostic, move |root| {
        copied_image_for_paste_at(&root, clipboard_sequence())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE_PIXEL_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const ONE_PIXEL_GIF: &str = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";

    fn test_vault(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("thoughtrail-assets-{name}-{}", Uuid::now_v7()))
    }

    fn png_input() -> ImportImageAssetInput {
        ImportImageAssetInput {
            data_base64: ONE_PIXEL_PNG.to_string(),
            file_name: "像素.png".to_string(),
        }
    }

    #[test]
    fn privacy_direct_image_reads_and_listing_require_a_visible_copy_of_the_reference() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("images.idea-vault");
        let image = import_image_asset_at(&vault, &png_input()).unwrap();
        let body = format!("![独有图片](thoughtrail-asset://{})", image.id);
        let doc = crate::storage::create_document_at(&vault, &body).unwrap();
        let db = open_database(&vault).unwrap();
        db.execute("INSERT INTO private_documents VALUES(?1,1)", [&doc.id]).unwrap();
        assert!(list_image_assets_at(&vault).unwrap().is_empty());
        assert!(read_image_asset_at(&vault, &image.id).is_err());
        crate::storage::create_document_at(&vault, &body).unwrap();
        assert_eq!(list_image_assets_at(&vault).unwrap().len(),1);
        assert!(read_image_asset_at(&vault, &image.id).is_ok());
    }

    #[test]
    fn a_copied_image_is_reused_only_in_its_library_while_the_clipboard_still_holds_it() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("copy.idea-vault");
        let other = root.path().join("other.idea-vault");
        let image = import_image_asset_at(&vault, &png_input()).unwrap();
        import_image_asset_at(&other, &png_input()).unwrap();
        let body = format!("![原图](thoughtrail-asset://{} \"tr-width=480\")", image.id);
        let doc = crate::storage::create_document_at(&vault, &body).unwrap();
        let copied = CopiedImage { asset_id: image.id.clone(), alt: "原图".into(), width: Some(480) };
        remember_copied_image_at(&vault, copied.clone(), Some(7)).unwrap();
        assert_eq!(copied_image_for_paste_at(&vault, Some(7)).unwrap(), Some(copied.clone()));
        // Anything copied since, another library, or no clipboard reading: import as before.
        assert_eq!(copied_image_for_paste_at(&vault, Some(8)).unwrap(), None);
        assert_eq!(copied_image_for_paste_at(&vault, None).unwrap(), None);
        assert_eq!(copied_image_for_paste_at(&other, Some(7)).unwrap(), None);
        // A picture only a private document still shows is not linked into another document.
        let db = open_database(&vault).unwrap();
        db.execute("INSERT INTO private_documents VALUES(?1,1)", [&doc.id]).unwrap();
        assert_eq!(copied_image_for_paste_at(&vault, Some(7)).unwrap(), None);
        db.execute("DELETE FROM private_documents WHERE document_id=?1", [&doc.id]).unwrap();
        assert_eq!(copied_image_for_paste_at(&vault, Some(7)).unwrap(), Some(copied.clone()));
        // A missing file falls back to the clipboard's bytes.
        fs::remove_file(checked_asset_path(&vault, &image.relative_path).unwrap()).unwrap();
        assert_eq!(copied_image_for_paste_at(&vault, Some(7)).unwrap(), None);
        // Invalid records are refused; without a clipboard reading nothing is kept.
        assert!(remember_copied_image_at(&vault, CopiedImage { width: Some(0), ..copied.clone() }, Some(9)).is_err());
        assert!(remember_copied_image_at(&vault, CopiedImage { alt: "a]b".into(), ..copied.clone() }, Some(9)).is_err());
        remember_copied_image_at(&vault, copied, None).unwrap();
        assert!(COPIED_IMAGE.lock().unwrap().is_none());
    }

    #[test]
    fn imports_and_deduplicates_images_by_content() {
        let root = test_vault("dedupe");
        let vault = root.join("vault.idea-vault");
        let first = import_image_asset_at(&vault, &png_input()).expect("image should import");
        let second = import_image_asset_at(&vault, &png_input()).expect("duplicate should resolve");
        assert_eq!(first.id, second.id);
        assert!(checked_asset_path(&vault, &first.relative_path)
            .unwrap()
            .is_file());
        assert_eq!(list_image_assets_at(&vault).unwrap().len(), 1);
        let connection = open_database(&vault).unwrap();
        let count: i64 = connection
            .query_row("SELECT COUNT(*) FROM assets", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reads_verified_bytes_without_serializing_the_absolute_path() {
        let root = test_vault("scoped-read");
        let vault = root.join("vault.idea-vault");
        let asset = import_image_asset_at(&vault, &png_input()).expect("image should import");
        let expected = STANDARD.decode(ONE_PIXEL_PNG).unwrap();

        assert_eq!(read_image_asset_at(&vault, &asset.id).unwrap(), expected);
        let serialized = serde_json::to_value(&asset).unwrap();
        assert!(serialized.get("absolutePath").is_none());
        assert_eq!(serialized["id"], asset.id);

        fs::write(
            checked_asset_path(&vault, &asset.relative_path).unwrap(),
            b"corrupted image",
        )
        .unwrap();
        assert!(read_image_asset_at(&vault, &asset.id)
            .unwrap_err()
            .contains("校验失败"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn identical_asset_uuid_reads_only_from_the_calling_windows_library() {
        let root = test_vault("same-uuid-library-scope");
        let first_vault = root.join("first.idea-vault");
        let second_vault = root.join("second.idea-vault");
        let first_asset = import_image_asset_at(&first_vault, &png_input()).unwrap();
        let second_asset = import_image_asset_at(
            &second_vault,
            &ImportImageAssetInput {
                data_base64: ONE_PIXEL_GIF.to_string(),
                file_name: "像素.gif".to_string(),
            },
        )
        .unwrap();
        let first_info = initialize_vault_at(&first_vault).unwrap();
        let second_info = initialize_vault_at(&second_vault).unwrap();
        let second_connection = open_database(&second_vault).unwrap();
        second_connection
            .execute(
                "UPDATE assets SET id = ?1 WHERE id = ?2",
                params![first_asset.id, second_asset.id],
            )
            .unwrap();
        drop(second_connection);

        let registry = crate::library_registry::LibraryRegistry::default();
        registry
            .bind_window("main", &first_vault, &first_info.vault_id, &first_info.name)
            .unwrap();
        registry
            .bind_window(
                "other-library",
                &second_vault,
                &second_info.vault_id,
                &second_info.name,
            )
            .unwrap();

        let shared_id = first_asset.id;
        let first_bytes = read_image_asset_at(
            &registry.library_root_for_window("main").unwrap(),
            &shared_id,
        )
        .unwrap();
        let second_bytes = read_image_asset_at(
            &registry.library_root_for_window("other-library").unwrap(),
            &shared_id,
        )
        .unwrap();
        assert_eq!(first_bytes, STANDARD.decode(ONE_PIXEL_PNG).unwrap());
        assert_eq!(second_bytes, STANDARD.decode(ONE_PIXEL_GIF).unwrap());
        assert_ne!(first_bytes, second_bytes);

        fs::write(
            checked_asset_path(&first_vault, &first_asset.relative_path).unwrap(),
            b"corrupted first library asset",
        )
        .unwrap();
        assert!(read_image_asset_at(&first_vault, &shared_id).is_err());
        assert_eq!(
            read_image_asset_at(&second_vault, &shared_id).unwrap(),
            STANDARD.decode(ONE_PIXEL_GIF).unwrap()
        );
        assert!(registry.release_window("main").unwrap());
        assert!(registry.release_window("other-library").unwrap());
        assert_eq!(registry.counts().unwrap(), (0, 0));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn concurrent_identical_imports_share_one_record_and_keep_the_file() {
        let root = test_vault("concurrent-dedupe");
        let vault = root.join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let worker_count = 12;
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(worker_count));
        let handles = (0..worker_count)
            .map(|_| {
                let vault = vault.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    import_image_asset_at(&vault, &png_input())
                })
            })
            .collect::<Vec<_>>();
        let imported = handles
            .into_iter()
            .map(|handle| handle.join().unwrap().unwrap())
            .collect::<Vec<_>>();

        assert!(imported.iter().all(|asset| asset.id == imported[0].id));
        let assets = list_image_assets_at(&vault).unwrap();
        assert_eq!(assets.len(), 1);
        assert!(checked_asset_path(&vault, &assets[0].relative_path)
            .unwrap()
            .is_file());
        verify_image_asset_file(&vault, &assets[0]).unwrap();
        let connection = open_database(&vault).unwrap();
        let count: i64 = connection
            .query_row("SELECT COUNT(*) FROM assets", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_spoofed_and_oversized_image_data() {
        let root = test_vault("invalid");
        let invalid = ImportImageAssetInput {
            data_base64: STANDARD.encode(b"not really a png"),
            file_name: "伪装.png".to_string(),
        };
        let error = import_image_asset_at(&root.join("vault.idea-vault"), &invalid)
            .expect_err("spoofed image should fail");
        assert!(error.contains("不是受支持"));

        let oversized = ImportImageAssetInput {
            data_base64: "A".repeat(MAX_IMAGE_BYTES * 4 / 3 + 32),
            file_name: "过大.png".to_string(),
        };
        assert!(
            import_image_asset_at(&root.join("vault.idea-vault"), &oversized)
                .unwrap_err()
                .contains("超过")
        );
    }

    #[test]
    fn parses_only_internal_markdown_image_destinations() {
        let first = Uuid::now_v7().to_string();
        let second = Uuid::now_v7().to_string();
        let body = format!(
            "普通链接 [图片]({ASSET_URI_PREFIX}{first})\n![中文说明]({ASSET_URI_PREFIX}{first})\n![另一个]({ASSET_URI_PREFIX}{second})\n`![代码]({ASSET_URI_PREFIX}{second})`"
        );
        let references = parse_asset_markdown_references(&body);
        assert_eq!(references.len(), 3);
        assert_eq!(references[0].asset_id, first);
        assert_eq!(references[0].alt, "中文说明");
        assert_eq!(references[1].asset_id, second);

        let malformed_then_valid = format!("![未闭合\n![有效]({ASSET_URI_PREFIX}{first})");
        let recovered = parse_asset_markdown_references(&malformed_then_valid);
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].alt, "有效");
    }

    #[test]
    fn synchronizes_document_links_without_rejecting_missing_assets() {
        let root = test_vault("links");
        let vault = root.join("vault.idea-vault");
        let asset = import_image_asset_at(&vault, &png_input()).unwrap();
        let document = crate::storage::create_document_at(&vault, "初始正文").unwrap();
        let mut connection = open_database(&vault).unwrap();
        let transaction = connection.transaction().unwrap();
        let missing = Uuid::now_v7();
        sync_document_asset_links(
            &transaction,
            &document.id,
            &format!(
                "![有效]({ASSET_URI_PREFIX}{} \"tr-width=320\")\n![缺失]({ASSET_URI_PREFIX}{missing})",
                asset.id
            ),
        )
        .unwrap();
        transaction.commit().unwrap();
        let count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM document_assets WHERE document_id = ?1",
                [&document.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }
}
