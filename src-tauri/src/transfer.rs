use crate::asset::{get_image_asset_at, parse_asset_markdown_references, verify_image_asset_file};
use crate::docx::parse_docx;
use crate::file_times::{apply_file_times, source_file_times, AppliedFileTimes, SourceFileTimes};
#[cfg(test)]
use crate::storage::initialize_vault_at;
use crate::storage::{
    assign_import_batch_to_aggregate_at, create_import_folder_in_transaction, now_millis,
    open_database, stage_import_documents_in_aggregate,
};
use chardetng::EncodingDetector;
use encoding_rs::{UTF_16BE, UTF_16LE};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::WebviewWindow;
use tempfile::NamedTempFile;
use uuid::Uuid;

fn default_convert_extensions() -> bool {
    true
}

#[derive(Clone, Copy)]
struct MarkdownOptions {
    convert_extensions: bool,
    /// Passages set aside in side drafts are left out unless asked for.
    include_set_aside: bool,
}

impl From<bool> for MarkdownOptions {
    fn from(convert_extensions: bool) -> Self {
        Self { convert_extensions, include_set_aside: false }
    }
}

const MAX_IMPORT_FILE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimestampPreservationReport {
    created_at: i64,
    modified_at: i64,
    creation_time_preserved: bool,
    modification_time_preserved: bool,
    message: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportTextInput {
    folder_id: String,
    allow_duplicates: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFolderInput {
    parent_folder_id: Option<String>,
    allow_duplicates: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItemReport {
    source_path: String,
    relative_path: Option<String>,
    file_name: String,
    source_kind: String,
    status: String,
    encoding: Option<String>,
    document_id: Option<String>,
    message: Option<String>,
    timestamps: Option<TimestampPreservationReport>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedFolderReport {
    source_path: String,
    relative_path: String,
    folder_id: String,
    name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    cancelled: bool,
    batch_id: Option<String>,
    aggregate_folder_id: Option<String>,
    aggregate_folder_name: Option<String>,
    batch_reused: bool,
    batch_started_at: Option<i64>,
    batch_reuse_expires_at: Option<i64>,
    aggregate_error: Option<String>,
    imported_document_ids: Vec<String>,
    source_root: Option<String>,
    root_folder_id: Option<String>,
    selected_count: usize,
    imported_count: usize,
    duplicate_count: usize,
    empty_count: usize,
    unsupported_count: usize,
    failed_count: usize,
    total_bytes: u64,
    elapsed_ms: i64,
    created_folders: Vec<ImportedFolderReport>,
    items: Vec<ImportItemReport>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxImportItemReport {
    source_path: String,
    file_name: String,
    status: String,
    document_id: Option<String>,
    message: Option<String>,
    character_count: usize,
    paragraph_count: usize,
    heading_count: usize,
    ignored_image_count: usize,
    timestamps: Option<TimestampPreservationReport>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxImportReport {
    cancelled: bool,
    batch_id: Option<String>,
    aggregate_folder_id: Option<String>,
    aggregate_folder_name: Option<String>,
    batch_reused: bool,
    batch_started_at: Option<i64>,
    batch_reuse_expires_at: Option<i64>,
    aggregate_error: Option<String>,
    imported_document_ids: Vec<String>,
    selected_count: usize,
    imported_count: usize,
    duplicate_count: usize,
    empty_count: usize,
    failed_count: usize,
    total_bytes: u64,
    total_characters: usize,
    total_paragraphs: usize,
    total_headings: usize,
    ignored_image_count: usize,
    elapsed_ms: i64,
    items: Vec<DocxImportItemReport>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMarkdownInput {
    #[serde(default = "default_convert_extensions")]
    convert_extensions: bool,
    #[serde(default)]
    include_set_aside: bool,
    document_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMarkdownReport {
    compatibility_notes: Vec<String>,
    cancelled: bool,
    path: Option<String>,
    size_bytes: u64,
    asset_count: usize,
    external_file_count: usize,
    asset_directory: Option<String>,
    timestamps: Option<TimestampPreservationReport>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMarkdownBatchInput {
    #[serde(default = "default_convert_extensions")]
    convert_extensions: bool,
    #[serde(default)]
    include_set_aside: bool,
    document_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMarkdownBatchItem {
    document_id: String,
    title: String,
    status: String,
    path: Option<String>,
    message: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMarkdownBatchReport {
    cancelled: bool,
    selected_count: usize,
    exported_count: usize,
    failed_count: usize,
    directory: Option<String>,
    items: Vec<ExportMarkdownBatchItem>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMarkdownScopeInput {
    #[serde(default = "default_convert_extensions")]
    convert_extensions: bool,
    #[serde(default)]
    include_set_aside: bool,
    kind: String,
    id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMarkdownScopeItem {
    document_id: String,
    title: String,
    status: String,
    path: Option<String>,
    relative_path: Option<String>,
    message: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMarkdownScopeReport {
    cancelled: bool,
    scope_kind: String,
    scope_label: String,
    selected_count: usize,
    exported_count: usize,
    failed_count: usize,
    created_directory_count: usize,
    root_directory: Option<String>,
    directory_issues: Vec<String>,
    items: Vec<ExportMarkdownScopeItem>,
}

#[derive(Debug)]
struct ExportWriteResult {
    compatibility_notes: Vec<String>,
    size_bytes: u64,
    asset_count: usize,
    external_file_count: usize,
    asset_directory: Option<PathBuf>,
    timestamps: TimestampPreservationReport,
}

#[derive(Debug, Clone)]
struct ExportScopeNode {
    name: String,
    document_ids: Vec<String>,
    children: Vec<ExportScopeNode>,
}

#[derive(Debug, Clone)]
struct ExportScopeFolder {
    id: String,
    parent_id: Option<String>,
    name: String,
}

struct DecodedImport {
    path: PathBuf,
    body: String,
    encoding: String,
    hash: String,
    timestamps: SourceFileTimes,
}

struct DecodedDocxImport {
    path: PathBuf,
    body: String,
    hash: String,
    character_count: usize,
    paragraph_count: usize,
    heading_count: usize,
    ignored_image_count: usize,
    timestamps: SourceFileTimes,
}

fn source_timestamp_report(timestamps: SourceFileTimes) -> TimestampPreservationReport {
    TimestampPreservationReport {
        created_at: timestamps.created_at,
        modified_at: timestamps.modified_at,
        creation_time_preserved: timestamps.creation_time_preserved,
        modification_time_preserved: timestamps.modification_time_preserved,
        message: timestamps.message,
    }
}

fn applied_timestamp_report(
    created_at: i64,
    modified_at: i64,
    outcome: AppliedFileTimes,
) -> TimestampPreservationReport {
    TimestampPreservationReport {
        created_at,
        modified_at,
        creation_time_preserved: outcome.creation_time_preserved,
        modification_time_preserved: outcome.modification_time_preserved,
        message: outcome.message,
    }
}

fn content_hash(body: &str) -> String {
    format!("{:x}", Sha256::digest(body.as_bytes()))
}

fn is_supported_text_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            extension.eq_ignore_ascii_case("txt") || extension.eq_ignore_ascii_case("md")
        })
        .unwrap_or(false)
}

fn is_supported_docx_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("docx"))
        .unwrap_or(false)
}

fn source_kind(path: &Path) -> String {
    path.extension()
        .and_then(|extension| extension.to_str())
        .filter(|extension| !extension.is_empty())
        .map(|extension| extension.to_ascii_lowercase())
        .unwrap_or_else(|| {
            if path.is_dir() {
                "folder".to_string()
            } else {
                "unknown".to_string()
            }
        })
}

fn relative_path(root: &Path, path: &Path) -> String {
    let Ok(relative) = path.strip_prefix(root) else {
        return path.to_string_lossy().replace('\\', "/");
    };
    if relative.as_os_str().is_empty() {
        return ".".to_string();
    }
    relative
        .components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

#[derive(Default)]
struct CollectedFolderImport {
    directories: Vec<PathBuf>,
    supported_files: Vec<PathBuf>,
    items: Vec<ImportItemReport>,
    total_bytes: u64,
}

fn collect_folder_entries(
    root: &Path,
    directory: &Path,
    is_root: bool,
    collected: &mut CollectedFolderImport,
) -> Result<(), String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if is_root => {
            return Err(format!("无法读取目录 {}：{error}", directory.display()))
        }
        Err(error) => {
            let mut item = failure_item(directory, "failed", format!("无法读取子目录：{error}"));
            item.relative_path = Some(relative_path(root, directory));
            collected.items.push(item);
            return Ok(());
        }
    };
    let mut sorted_entries = Vec::new();
    for entry in entries {
        match entry {
            Ok(entry) => sorted_entries.push(entry),
            Err(error) => {
                let mut item =
                    failure_item(directory, "failed", format!("无法读取目录项：{error}"));
                item.relative_path = Some(relative_path(root, directory));
                collected.items.push(item);
            }
        }
    }
    sorted_entries.sort_by_key(|entry| entry.path());

    for entry in sorted_entries {
        let path = entry.path();
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) => {
                let mut item = failure_item(&path, "failed", format!("无法读取文件属性：{error}"));
                item.relative_path = Some(relative_path(root, &path));
                collected.items.push(item);
                continue;
            }
        };
        if metadata.file_type().is_symlink() {
            let mut item = failure_item(
                &path,
                "unsupported",
                "为避免越过所选目录，符号链接未导入".to_string(),
            );
            item.source_kind = "symlink".to_string();
            item.relative_path = Some(relative_path(root, &path));
            collected.items.push(item);
        } else if metadata.is_dir() {
            collected.directories.push(path.clone());
            collect_folder_entries(root, &path, false, collected)?;
        } else if metadata.is_file() {
            collected.total_bytes = collected.total_bytes.saturating_add(metadata.len());
            if is_supported_text_path(&path) || is_supported_docx_path(&path) {
                collected.supported_files.push(path);
            } else {
                let mut item = failure_item(
                    &path,
                    "unsupported",
                    "当前只支持 TXT、Markdown 和 DOCX".to_string(),
                );
                item.relative_path = Some(relative_path(root, &path));
                collected.items.push(item);
            }
        }
    }
    Ok(())
}

fn collect_import_folder(directory: &Path) -> Result<CollectedFolderImport, String> {
    let mut collected = CollectedFolderImport::default();
    collected.directories.push(directory.to_path_buf());
    collect_folder_entries(directory, directory, true, &mut collected)?;
    collected.directories.sort_by(|left, right| {
        left.components()
            .count()
            .cmp(&right.components().count())
            .then_with(|| left.cmp(right))
    });
    collected.supported_files.sort();
    Ok(collected)
}

fn decode_text(bytes: &[u8]) -> Result<(String, String), String> {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let text = std::str::from_utf8(&bytes[3..])
            .map_err(|error| format!("UTF-8 BOM 后的内容无效：{error}"))?;
        return Ok((text.to_string(), "UTF-8 BOM".to_string()));
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (text, _, had_errors) = UTF_16LE.decode(&bytes[2..]);
        if had_errors {
            return Err("UTF-16 LE 内容损坏".to_string());
        }
        return Ok((text.into_owned(), "UTF-16 LE".to_string()));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (text, _, had_errors) = UTF_16BE.decode(&bytes[2..]);
        if had_errors {
            return Err("UTF-16 BE 内容损坏".to_string());
        }
        return Ok((text.into_owned(), "UTF-16 BE".to_string()));
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Ok((text.to_string(), "UTF-8".to_string()));
    }

    let mut detector = EncodingDetector::new();
    detector.feed(bytes, true);
    let encoding = detector.guess(None, true);
    let (text, _, had_errors) = encoding.decode(bytes);
    if had_errors {
        return Err(format!("无法无损解码，推测编码为 {}", encoding.name()));
    }
    if text.chars().filter(|character| *character == '\0').count() > text.chars().count() / 20 {
        return Err("内容包含过多空字符，可能不是文本文件".to_string());
    }
    Ok((text.into_owned(), encoding.name().to_string()))
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(crate::language::pick("未知文件", "Unknown file"))
        .to_string()
}

fn file_title(path: &Path) -> String {
    let title = path
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or(crate::language::pick("未命名想法", "Untitled idea"))
        .trim();
    let mut shortened: String = title.chars().take(120).collect();
    if shortened.trim().is_empty() {
        shortened = crate::language::pick("未命名想法", "Untitled idea").to_string();
    }
    shortened
}

fn failure_item(path: &Path, status: &str, message: String) -> ImportItemReport {
    ImportItemReport {
        source_path: path.to_string_lossy().into_owned(),
        relative_path: None,
        file_name: file_name(path),
        source_kind: source_kind(path),
        status: status.to_string(),
        encoding: None,
        document_id: None,
        message: Some(message),
        timestamps: None,
    }
}

fn prepare_import(
    path: &Path,
    import_timestamp: i64,
) -> Result<DecodedImport, Box<ImportItemReport>> {
    let metadata = fs::metadata(path).map_err(|error| {
        Box::new(failure_item(
            path,
            "failed",
            format!("无法读取文件属性：{error}"),
        ))
    })?;
    if metadata.len() > MAX_IMPORT_FILE_BYTES {
        return Err(Box::new(failure_item(
            path,
            "failed",
            format!("文件超过 {} MB 限制", MAX_IMPORT_FILE_BYTES / 1024 / 1024),
        )));
    }
    let bytes = fs::read(path).map_err(|error| {
        Box::new(failure_item(
            path,
            "failed",
            format!("无法读取文件：{error}"),
        ))
    })?;
    let (body, encoding) =
        decode_text(&bytes).map_err(|error| Box::new(failure_item(path, "failed", error)))?;
    if body.trim().is_empty() {
        return Err(Box::new(failure_item(
            path,
            "empty",
            "空白文件未导入".to_string(),
        )));
    }
    Ok(DecodedImport {
        path: path.to_path_buf(),
        hash: content_hash(&body),
        body,
        encoding,
        timestamps: source_file_times(&metadata, import_timestamp),
    })
}

fn folder_status(folder_id: &str) -> &'static str {
    if folder_id == "inbox" {
        "inbox"
    } else {
        "organized"
    }
}

fn ensure_folder_exists(transaction: &Transaction<'_>, folder_id: &str) -> Result<(), String> {
    if folder_id != "inbox" {
        Uuid::parse_str(folder_id).map_err(|_| "目标文件夹 UUID 无效".to_string())?;
    }
    let exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
            [folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法验证目标文件夹：{error}"))?;
    if exists {
        Ok(())
    } else {
        Err("目标文件夹不存在".to_string())
    }
}

fn import_text_paths_raw_at(
    vault_path: &Path,
    paths: &[PathBuf],
    input: &ImportTextInput,
) -> Result<ImportReport, String> {
    let started_at = now_millis()?;
    crate::storage::ensure_vault_ready_at(vault_path)?;

    let mut prepared = Vec::new();
    let mut items = Vec::new();
    for path in paths.iter().filter(|path| is_supported_text_path(path)) {
        match prepare_import(path, started_at) {
            Ok(decoded) => prepared.push(decoded),
            Err(item) => items.push(*item),
        }
    }

    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始批量导入事务：{error}"))?;
    ensure_folder_exists(&transaction, &input.folder_id)?;
    let mut known_hashes = HashSet::new();
    let mut next_sequence: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(sequence), -1) + 1 FROM documents WHERE folder_id = ?1",
            [&input.folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法计算导入顺序：{error}"))?;
    let timestamp = now_millis()?;

    for decoded in prepared {
        let duplicate_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM public_documents WHERE content_hash = ?1 AND status != 'trashed')",
                [&decoded.hash],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法检查重复内容：{error}"))?;
        let is_duplicate = duplicate_exists || !known_hashes.insert(decoded.hash.clone());
        if is_duplicate && !input.allow_duplicates {
            items.push(ImportItemReport {
                source_path: decoded.path.to_string_lossy().into_owned(),
                relative_path: None,
                file_name: file_name(&decoded.path),
                source_kind: source_kind(&decoded.path),
                status: "duplicate".to_string(),
                encoding: Some(decoded.encoding),
                document_id: None,
                message: Some("内容与想法库中的现有文档重复".to_string()),
                timestamps: None,
            });
            continue;
        }

        let id = Uuid::now_v7().to_string();
        let title = file_title(&decoded.path);
        let source_kind = decoded
            .path
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or("txt")
            .to_ascii_lowercase();
        let source_path = decoded.path.to_string_lossy().into_owned();
        let created_at = decoded.timestamps.created_at;
        let modified_at = decoded.timestamps.modified_at;
        transaction
            .execute_batch("SAVEPOINT import_text_item")
            .map_err(|error| format!("无法建立单篇导入保护点：{error}"))?;
        let write_result = (|| -> Result<(), String> {
            transaction
            .execute(
                "INSERT INTO documents (\
                    id, title, title_origin, body, status, document_type, folder_id, created_at, \
                    updated_at, content_hash, source_kind, source_path, imported_at, sequence\
                 ) VALUES (?1, ?2, 'temporary', ?3, ?4, '未分类', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    &id,
                    &title,
                    &decoded.body,
                    folder_status(&input.folder_id),
                    &input.folder_id,
                    created_at,
                    modified_at,
                    &decoded.hash,
                    &source_kind,
                    &source_path,
                    timestamp,
                    next_sequence
                ],
            )
            .map_err(|error| format!("无法导入 {}：{error}", decoded.path.display()))?;
            crate::asset::sync_document_asset_links(&transaction, &id, &decoded.body)?;
            transaction
                .execute(
                    "INSERT INTO revisions (id, document_id, created_at, reason, title, body, document_type, folder_id, body_hash) \
                     VALUES (?1, ?2, ?3, 'import', ?4, ?5, '未分类', ?6, ?7)",
                    params![
                        Uuid::now_v7().to_string(),
                        &id,
                        timestamp,
                        &title,
                        &decoded.body,
                        &input.folder_id,
                        &decoded.hash
                    ],
                )
                .map_err(|error| format!("无法记录导入历史：{error}"))?;
            Ok(())
        })();
        if let Err(message) = write_result {
            transaction
                .execute_batch("ROLLBACK TO import_text_item; RELEASE import_text_item")
                .map_err(|error| format!("无法回滚失败的单篇导入：{error}"))?;
            known_hashes.remove(&decoded.hash);
            let mut item = failure_item(&decoded.path, "failed", message);
            item.encoding = Some(decoded.encoding);
            items.push(item);
            continue;
        }
        transaction
            .execute_batch("RELEASE import_text_item")
            .map_err(|error| format!("无法完成单篇导入保护点：{error}"))?;
        next_sequence += 1;
        items.push(ImportItemReport {
            source_path,
            relative_path: None,
            file_name: file_name(&decoded.path),
            source_kind,
            status: "imported".to_string(),
            encoding: Some(decoded.encoding),
            document_id: Some(id),
            message: None,
            timestamps: Some(source_timestamp_report(decoded.timestamps)),
        });
    }

    let staged_document_ids = items
        .iter()
        .filter(|item| item.status == "imported")
        .filter_map(|item| item.document_id.clone())
        .collect::<Vec<_>>();
    if !staged_document_ids.is_empty() {
        stage_import_documents_in_aggregate(&transaction, &staged_document_ids, timestamp)
            .map_err(|error| format!("无法为导入文档建立必需总集归属：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交批量导入：{error}"))?;
    items.sort_by(|left, right| left.source_path.cmp(&right.source_path));
    let imported_count = items
        .iter()
        .filter(|item| item.status == "imported")
        .count();
    let duplicate_count = items
        .iter()
        .filter(|item| item.status == "duplicate")
        .count();
    let empty_count = items.iter().filter(|item| item.status == "empty").count();
    let failed_count = items.iter().filter(|item| item.status == "failed").count();
    let imported_document_ids = items
        .iter()
        .filter(|item| item.status == "imported")
        .filter_map(|item| item.document_id.clone())
        .collect::<Vec<_>>();
    let total_bytes = paths
        .iter()
        .filter_map(|path| fs::metadata(path).ok().map(|metadata| metadata.len()))
        .sum();
    Ok(ImportReport {
        cancelled: false,
        batch_id: None,
        aggregate_folder_id: None,
        aggregate_folder_name: None,
        batch_reused: false,
        batch_started_at: None,
        batch_reuse_expires_at: None,
        aggregate_error: None,
        imported_document_ids,
        source_root: None,
        root_folder_id: None,
        selected_count: paths.len(),
        imported_count,
        duplicate_count,
        empty_count,
        unsupported_count: 0,
        failed_count,
        total_bytes,
        elapsed_ms: now_millis()?.saturating_sub(started_at),
        created_folders: Vec::new(),
        items,
    })
}

fn finalize_import_report_at(vault_path: &Path, report: &mut ImportReport) {
    if report.imported_document_ids.is_empty() {
        return;
    }
    let assignment = now_millis().and_then(|timestamp| {
        assign_import_batch_to_aggregate_at(vault_path, &report.imported_document_ids, timestamp)
    });
    match assignment {
        Ok(assignment) => {
            report.batch_id = Some(assignment.batch_id);
            report.aggregate_folder_id = Some(assignment.aggregate_folder_id);
            report.aggregate_folder_name = Some(assignment.aggregate_folder_name);
            report.batch_reused = assignment.reused;
            report.batch_started_at = Some(assignment.started_at);
            report.batch_reuse_expires_at = Some(assignment.reuse_expires_at);
            debug_assert_eq!(
                assignment.assigned_document_ids,
                report.imported_document_ids
            );
        }
        Err(error) => report.aggregate_error = Some(error),
    }
}

fn import_text_paths_at(
    vault_path: &Path,
    paths: &[PathBuf],
    input: &ImportTextInput,
) -> Result<ImportReport, String> {
    let mut report = import_text_paths_raw_at(vault_path, paths, input)?;
    finalize_import_report_at(vault_path, &mut report);
    Ok(report)
}

fn cancelled_import_report() -> ImportReport {
    ImportReport {
        cancelled: true,
        batch_id: None,
        aggregate_folder_id: None,
        aggregate_folder_name: None,
        batch_reused: false,
        batch_started_at: None,
        batch_reuse_expires_at: None,
        aggregate_error: None,
        imported_document_ids: Vec::new(),
        source_root: None,
        root_folder_id: None,
        selected_count: 0,
        imported_count: 0,
        duplicate_count: 0,
        empty_count: 0,
        unsupported_count: 0,
        failed_count: 0,
        total_bytes: 0,
        elapsed_ms: 0,
        created_folders: Vec::new(),
        items: Vec::new(),
    }
}

fn docx_failure_item(
    path: &Path,
    status: &str,
    message: String,
    character_count: usize,
    paragraph_count: usize,
    heading_count: usize,
    ignored_image_count: usize,
) -> DocxImportItemReport {
    DocxImportItemReport {
        source_path: path.to_string_lossy().into_owned(),
        file_name: file_name(path),
        status: status.to_string(),
        document_id: None,
        message: Some(message),
        character_count,
        paragraph_count,
        heading_count,
        ignored_image_count,
        timestamps: None,
    }
}

fn prepare_docx_import(
    path: &Path,
    import_timestamp: i64,
) -> Result<DecodedDocxImport, Box<DocxImportItemReport>> {
    let metadata = fs::metadata(path).map_err(|error| {
        Box::new(docx_failure_item(
            path,
            "failed",
            format!("无法读取文件属性：{error}"),
            0,
            0,
            0,
            0,
        ))
    })?;
    let parsed = parse_docx(path)
        .map_err(|error| Box::new(docx_failure_item(path, "failed", error, 0, 0, 0, 0)))?;
    let character_count = parsed.body.chars().count();
    if parsed.body.trim().is_empty() {
        return Err(Box::new(docx_failure_item(
            path,
            "empty",
            "未提取到可导入的正文".to_string(),
            character_count,
            parsed.paragraph_count,
            parsed.heading_count,
            parsed.ignored_image_count,
        )));
    }
    Ok(DecodedDocxImport {
        path: path.to_path_buf(),
        hash: content_hash(&parsed.body),
        body: parsed.body,
        character_count,
        paragraph_count: parsed.paragraph_count,
        heading_count: parsed.heading_count,
        ignored_image_count: parsed.ignored_image_count,
        timestamps: source_file_times(&metadata, import_timestamp),
    })
}

fn import_docx_paths_raw_at(
    vault_path: &Path,
    paths: &[PathBuf],
    input: &ImportTextInput,
) -> Result<DocxImportReport, String> {
    let started_at = now_millis()?;
    crate::storage::ensure_vault_ready_at(vault_path)?;

    let mut prepared = Vec::new();
    let mut items = Vec::new();
    for path in paths {
        match prepare_docx_import(path, started_at) {
            Ok(decoded) => prepared.push(decoded),
            Err(item) => items.push(*item),
        }
    }

    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始 DOCX 批量迁移事务：{error}"))?;
    ensure_folder_exists(&transaction, &input.folder_id)?;
    let mut known_hashes = HashSet::new();
    let mut next_sequence: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(sequence), -1) + 1 FROM documents WHERE folder_id = ?1",
            [&input.folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法计算 DOCX 导入顺序：{error}"))?;
    let timestamp = now_millis()?;

    for decoded in prepared {
        let duplicate_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM public_documents WHERE content_hash = ?1 AND status != 'trashed')",
                [&decoded.hash],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法检查 DOCX 重复内容：{error}"))?;
        let is_duplicate = duplicate_exists || !known_hashes.insert(decoded.hash.clone());
        if is_duplicate && !input.allow_duplicates {
            items.push(docx_failure_item(
                &decoded.path,
                "duplicate",
                "提取出的正文与想法库中的现有文档重复".to_string(),
                decoded.character_count,
                decoded.paragraph_count,
                decoded.heading_count,
                decoded.ignored_image_count,
            ));
            continue;
        }

        let id = Uuid::now_v7().to_string();
        let title = file_title(&decoded.path);
        let source_path = decoded.path.to_string_lossy().into_owned();
        let created_at = decoded.timestamps.created_at;
        let modified_at = decoded.timestamps.modified_at;
        transaction
            .execute_batch("SAVEPOINT import_docx_item")
            .map_err(|error| format!("无法建立单篇 DOCX 导入保护点：{error}"))?;
        let write_result = (|| -> Result<(), String> {
            transaction
                .execute(
                    "INSERT INTO documents (\
                        id, title, title_origin, body, status, document_type, folder_id, created_at, \
                        updated_at, content_hash, source_kind, source_path, imported_at, sequence\
                     ) VALUES (?1, ?2, 'temporary', ?3, ?4, '未分类', ?5, ?6, ?7, ?8, 'docx', ?9, ?10, ?11)",
                    params![
                        &id,
                        &title,
                        &decoded.body,
                        folder_status(&input.folder_id),
                        &input.folder_id,
                        created_at,
                        modified_at,
                        &decoded.hash,
                        &source_path,
                        timestamp,
                        next_sequence
                    ],
                )
                .map_err(|error| format!("无法迁移 {}：{error}", decoded.path.display()))?;
            crate::asset::sync_document_asset_links(&transaction, &id, &decoded.body)?;
            transaction
                .execute(
                    "INSERT INTO revisions (id, document_id, created_at, reason, title, body, document_type, folder_id, body_hash) \
                     VALUES (?1, ?2, ?3, 'import', ?4, ?5, '未分类', ?6, ?7)",
                    params![
                        Uuid::now_v7().to_string(),
                        &id,
                        timestamp,
                        &title,
                        &decoded.body,
                        &input.folder_id,
                        &decoded.hash
                    ],
                )
                .map_err(|error| format!("无法记录 DOCX 导入历史：{error}"))?;
            Ok(())
        })();
        if let Err(message) = write_result {
            transaction
                .execute_batch("ROLLBACK TO import_docx_item; RELEASE import_docx_item")
                .map_err(|error| format!("无法回滚失败的单篇 DOCX 导入：{error}"))?;
            known_hashes.remove(&decoded.hash);
            items.push(docx_failure_item(
                &decoded.path,
                "failed",
                message,
                decoded.character_count,
                decoded.paragraph_count,
                decoded.heading_count,
                decoded.ignored_image_count,
            ));
            continue;
        }
        transaction
            .execute_batch("RELEASE import_docx_item")
            .map_err(|error| format!("无法完成单篇 DOCX 导入保护点：{error}"))?;
        next_sequence += 1;
        let message = (decoded.ignored_image_count > 0).then(|| {
            format!(
                "正文与标题已迁移；{} 张内嵌图片暂未导入",
                decoded.ignored_image_count
            )
        });
        items.push(DocxImportItemReport {
            source_path,
            file_name: file_name(&decoded.path),
            status: "imported".to_string(),
            document_id: Some(id),
            message,
            character_count: decoded.character_count,
            paragraph_count: decoded.paragraph_count,
            heading_count: decoded.heading_count,
            ignored_image_count: decoded.ignored_image_count,
            timestamps: Some(source_timestamp_report(decoded.timestamps)),
        });
    }

    let staged_document_ids = items
        .iter()
        .filter(|item| item.status == "imported")
        .filter_map(|item| item.document_id.clone())
        .collect::<Vec<_>>();
    if !staged_document_ids.is_empty() {
        stage_import_documents_in_aggregate(&transaction, &staged_document_ids, timestamp)
            .map_err(|error| format!("无法为 DOCX 导入文档建立必需总集归属：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交 DOCX 批量迁移：{error}"))?;
    items.sort_by(|left, right| left.source_path.cmp(&right.source_path));
    let imported_items: Vec<_> = items
        .iter()
        .filter(|item| item.status == "imported")
        .collect();
    let imported_count = imported_items.len();
    let total_characters = imported_items.iter().map(|item| item.character_count).sum();
    let total_paragraphs = imported_items.iter().map(|item| item.paragraph_count).sum();
    let total_headings = imported_items.iter().map(|item| item.heading_count).sum();
    let ignored_image_count = imported_items
        .iter()
        .map(|item| item.ignored_image_count)
        .sum();
    let duplicate_count = items
        .iter()
        .filter(|item| item.status == "duplicate")
        .count();
    let empty_count = items.iter().filter(|item| item.status == "empty").count();
    let failed_count = items.iter().filter(|item| item.status == "failed").count();
    let imported_document_ids = items
        .iter()
        .filter(|item| item.status == "imported")
        .filter_map(|item| item.document_id.clone())
        .collect::<Vec<_>>();
    let total_bytes = paths
        .iter()
        .filter_map(|path| fs::metadata(path).ok().map(|metadata| metadata.len()))
        .sum();
    Ok(DocxImportReport {
        cancelled: false,
        batch_id: None,
        aggregate_folder_id: None,
        aggregate_folder_name: None,
        batch_reused: false,
        batch_started_at: None,
        batch_reuse_expires_at: None,
        aggregate_error: None,
        imported_document_ids,
        selected_count: paths.len(),
        imported_count,
        duplicate_count,
        empty_count,
        failed_count,
        total_bytes,
        total_characters,
        total_paragraphs,
        total_headings,
        ignored_image_count,
        elapsed_ms: now_millis()?.saturating_sub(started_at),
        items,
    })
}

fn finalize_docx_import_report_at(vault_path: &Path, report: &mut DocxImportReport) {
    if report.imported_document_ids.is_empty() {
        return;
    }
    let assignment = now_millis().and_then(|timestamp| {
        assign_import_batch_to_aggregate_at(vault_path, &report.imported_document_ids, timestamp)
    });
    match assignment {
        Ok(assignment) => {
            report.batch_id = Some(assignment.batch_id);
            report.aggregate_folder_id = Some(assignment.aggregate_folder_id);
            report.aggregate_folder_name = Some(assignment.aggregate_folder_name);
            report.batch_reused = assignment.reused;
            report.batch_started_at = Some(assignment.started_at);
            report.batch_reuse_expires_at = Some(assignment.reuse_expires_at);
            debug_assert_eq!(
                assignment.assigned_document_ids,
                report.imported_document_ids
            );
        }
        Err(error) => report.aggregate_error = Some(error),
    }
}

fn import_docx_paths_at(
    vault_path: &Path,
    paths: &[PathBuf],
    input: &ImportTextInput,
) -> Result<DocxImportReport, String> {
    let mut report = import_docx_paths_raw_at(vault_path, paths, input)?;
    finalize_docx_import_report_at(vault_path, &mut report);
    Ok(report)
}

fn cancelled_docx_import_report() -> DocxImportReport {
    DocxImportReport {
        cancelled: true,
        batch_id: None,
        aggregate_folder_id: None,
        aggregate_folder_name: None,
        batch_reused: false,
        batch_started_at: None,
        batch_reuse_expires_at: None,
        aggregate_error: None,
        imported_document_ids: Vec::new(),
        selected_count: 0,
        imported_count: 0,
        duplicate_count: 0,
        empty_count: 0,
        failed_count: 0,
        total_bytes: 0,
        total_characters: 0,
        total_paragraphs: 0,
        total_headings: 0,
        ignored_image_count: 0,
        elapsed_ms: 0,
        items: Vec::new(),
    }
}

fn create_import_folder_tree_at(
    vault_path: &Path,
    source_root: &Path,
    directories: &[PathBuf],
    parent_folder_id: Option<&str>,
) -> Result<(Vec<ImportedFolderReport>, HashMap<PathBuf, String>), String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始建立导入目录事务：{error}"))?;
    let timestamp = now_millis()?;
    let mut created_folders = Vec::new();
    let mut folder_ids: HashMap<PathBuf, String> = HashMap::new();

    for directory in directories {
        let target_parent_id = if directory == source_root {
            parent_folder_id
        } else {
            let source_parent = directory
                .parent()
                .ok_or_else(|| format!("无法确定 {} 的父目录", directory.display()))?;
            Some(
                folder_ids
                    .get(source_parent)
                    .ok_or_else(|| format!("导入目录层级不完整：{}", directory.display()))?
                    .as_str(),
            )
        };
        let desired_name = directory
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(crate::language::pick("导入文件夹", "Imported folder"));
        let (folder_id, name) = create_import_folder_in_transaction(
            &transaction,
            desired_name,
            target_parent_id,
            timestamp,
        )?;
        folder_ids.insert(directory.clone(), folder_id.clone());
        created_folders.push(ImportedFolderReport {
            source_path: directory.to_string_lossy().into_owned(),
            relative_path: relative_path(source_root, directory),
            folder_id,
            name,
        });
    }

    transaction
        .commit()
        .map_err(|error| format!("无法提交导入目录结构：{error}"))?;
    Ok((created_folders, folder_ids))
}

fn append_group_failure(
    items: &mut Vec<ImportItemReport>,
    source_root: &Path,
    paths: &[PathBuf],
    message: &str,
) {
    for path in paths {
        let mut item = failure_item(path, "failed", message.to_string());
        item.relative_path = Some(relative_path(source_root, path));
        items.push(item);
    }
}

fn import_folder_at(
    vault_path: &Path,
    directory: &Path,
    input: &ImportFolderInput,
) -> Result<ImportReport, String> {
    let started_at = now_millis()?;
    let collected = collect_import_folder(directory)?;
    let (created_folders, folder_ids) = create_import_folder_tree_at(
        vault_path,
        directory,
        &collected.directories,
        input.parent_folder_id.as_deref(),
    )?;
    let root_folder_id = folder_ids.get(directory).cloned();
    let mut grouped_paths: BTreeMap<String, (Vec<PathBuf>, Vec<PathBuf>)> = BTreeMap::new();
    for path in &collected.supported_files {
        let parent = path
            .parent()
            .ok_or_else(|| format!("无法确定 {} 的目录", path.display()))?;
        let folder_id = folder_ids
            .get(parent)
            .ok_or_else(|| format!("没有为 {} 建立目标文件夹", path.display()))?
            .clone();
        let group = grouped_paths.entry(folder_id).or_default();
        if is_supported_docx_path(path) {
            group.1.push(path.clone());
        } else {
            group.0.push(path.clone());
        }
    }

    let mut items = collected.items;
    for (folder_id, (text_paths, docx_paths)) in grouped_paths {
        let target = ImportTextInput {
            folder_id,
            allow_duplicates: input.allow_duplicates,
        };
        if !text_paths.is_empty() {
            match import_text_paths_raw_at(vault_path, &text_paths, &target) {
                Ok(report) => {
                    for mut item in report.items {
                        item.relative_path =
                            Some(relative_path(directory, Path::new(&item.source_path)));
                        items.push(item);
                    }
                }
                Err(error) => append_group_failure(
                    &mut items,
                    directory,
                    &text_paths,
                    &format!("该目录中的文本导入失败：{error}"),
                ),
            }
        }
        if !docx_paths.is_empty() {
            match import_docx_paths_raw_at(vault_path, &docx_paths, &target) {
                Ok(report) => {
                    for item in report.items {
                        let statistics = format!(
                            "DOCX · {} 字 · {} 段 · {} 标题",
                            item.character_count, item.paragraph_count, item.heading_count
                        );
                        let message = item
                            .message
                            .map(|message| format!("{statistics} · {message}"))
                            .or(Some(statistics));
                        items.push(ImportItemReport {
                            relative_path: Some(relative_path(
                                directory,
                                Path::new(&item.source_path),
                            )),
                            source_path: item.source_path,
                            file_name: item.file_name,
                            source_kind: "docx".to_string(),
                            status: item.status,
                            encoding: None,
                            document_id: item.document_id,
                            message,
                            timestamps: item.timestamps,
                        });
                    }
                }
                Err(error) => append_group_failure(
                    &mut items,
                    directory,
                    &docx_paths,
                    &format!("该目录中的 DOCX 导入失败：{error}"),
                ),
            }
        }
    }

    items.sort_by(|left, right| left.source_path.cmp(&right.source_path));
    let imported_document_ids = items
        .iter()
        .filter(|item| item.status == "imported")
        .filter_map(|item| item.document_id.clone())
        .collect::<Vec<_>>();
    let imported_count = imported_document_ids.len();
    let duplicate_count = items
        .iter()
        .filter(|item| item.status == "duplicate")
        .count();
    let empty_count = items.iter().filter(|item| item.status == "empty").count();
    let unsupported_count = items
        .iter()
        .filter(|item| item.status == "unsupported")
        .count();
    let failed_count = items.iter().filter(|item| item.status == "failed").count();
    let mut report = ImportReport {
        cancelled: false,
        batch_id: None,
        aggregate_folder_id: None,
        aggregate_folder_name: None,
        batch_reused: false,
        batch_started_at: None,
        batch_reuse_expires_at: None,
        aggregate_error: None,
        imported_document_ids,
        source_root: Some(directory.to_string_lossy().into_owned()),
        root_folder_id,
        selected_count: collected.supported_files.len() + unsupported_count,
        imported_count,
        duplicate_count,
        empty_count,
        unsupported_count,
        failed_count,
        total_bytes: collected.total_bytes,
        elapsed_ms: now_millis()?.saturating_sub(started_at),
        created_folders,
        items,
    };
    finalize_import_report_at(vault_path, &mut report);
    Ok(report)
}

#[tauri::command]
pub async fn import_text_files(
    window: WebviewWindow,
    input: ImportTextInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<ImportReport, String> {
    crate::diagnostics::blocking_request(window, "import_text_files", diagnostic, move |root| {
        let Some(paths) = rfd::FileDialog::new()
            .set_title(crate::language::pick("导入 TXT / Markdown", "Import TXT / Markdown"))
            .add_filter(crate::language::pick("文本与 Markdown", "Text and Markdown"), &["txt", "md"])
            .pick_files()
        else {
            return Ok(cancelled_import_report());
        };
        import_text_paths_at(&root, &paths, &input)
    })
    .await
}

#[tauri::command]
pub async fn import_text_folder(
    window: WebviewWindow,
    input: ImportFolderInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<ImportReport, String> {
    crate::diagnostics::blocking_request(window, "import_text_folder", diagnostic, move |root| {
        let Some(directory) = rfd::FileDialog::new()
            .set_title(crate::language::pick("选择要递归导入的文件夹", "Choose a folder to import with its subfolders"))
            .pick_folder()
        else {
            return Ok(cancelled_import_report());
        };
        import_folder_at(&root, &directory, &input)
    })
    .await
}

#[tauri::command]
pub async fn import_docx_files(
    window: WebviewWindow,
    input: ImportTextInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<DocxImportReport, String> {
    crate::diagnostics::blocking_request(window, "import_docx_files", diagnostic, move |root| {
        let Some(paths) = rfd::FileDialog::new()
            .set_title(crate::language::pick("迁移 Word DOCX", "Import Word DOCX"))
            .add_filter(crate::language::pick("Word 文档", "Word documents"), &["docx"])
            .pick_files()
        else {
            return Ok(cancelled_docx_import_report());
        };
        import_docx_paths_at(&root, &paths, &input)
    })
    .await
}

fn is_windows_reserved_file_stem(value: &str) -> bool {
    let stem = value
        .split('.')
        .next()
        .unwrap_or(value)
        .trim_end_matches(['.', ' '])
        .to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    let bytes = stem.as_bytes();
    bytes.len() == 4 && matches!(&bytes[..3], b"COM" | b"LPT") && matches!(bytes[3], b'1'..=b'9')
}

fn safe_export_file_name(title: &str) -> String {
    let filler = crate::language::pick('＿', '_');
    let sanitized: String = crate::language::shown_title(title)
        .chars()
        .map(|character| {
            if character.is_control() {
                filler
            } else {
                match character {
                    '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => filler,
                    _ => character,
                }
            }
        })
        .take(120)
        .collect();
    let trimmed = sanitized.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        crate::language::pick("未命名想法.md", "Untitled idea.md").to_string()
    } else if is_windows_reserved_file_stem(trimmed) {
        format!("{filler}{trimmed}.md")
    } else {
        format!("{trimmed}.md")
    }
}

fn document_for_export(
    vault_path: &Path,
    document_id: &str,
) -> Result<(String, String, i64, i64), String> {
    export_source(vault_path, document_id, ExportAccess::Public)
}

#[derive(Clone, Copy)]
enum ExportAccess {
    Public,
    PrivatePanel,
}

fn export_source(
    vault_path: &Path,
    document_id: &str,
    access: ExportAccess,
) -> Result<(String, String, i64, i64), String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let (title, body, created_at, updated_at): (String, String, i64, i64) = connection
        .query_row(
            "SELECT title, body, created_at, updated_at FROM documents WHERE id = ?1 AND status != 'trashed'
             AND EXISTS (SELECT 1 FROM private_documents WHERE document_id=?1) = ?2",
            params![document_id, matches!(access, ExportAccess::PrivatePanel)],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待导出文档：{error}"))?
        .ok_or_else(|| "待导出文档不存在或已在回收站".to_string())?;
    let title = crate::paragraph_refs::redact_for_external(&connection, &title)?;
    Ok((title, body, created_at, updated_at))
}

pub(crate) fn write_atomic_file(target: &Path, bytes: &[u8], label: &str) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("{label}目标目录无效"))?;
    let mut temporary = NamedTempFile::new_in(parent)
        .map_err(|error| format!("无法创建{label}临时文件：{error}"))?;
    temporary
        .write_all(bytes)
        .map_err(|error| format!("无法写入{label}临时文件：{error}"))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| format!("无法同步{label}临时文件：{error}"))?;
    temporary
        .persist(target)
        .map_err(|error| format!("无法安全写入{label}：{}", error.error))?;
    Ok(())
}

#[cfg(test)]
fn export_document_at(
    vault_path: &Path,
    document_id: &str,
    target: &Path,
) -> Result<ExportWriteResult, String> {
    export_document_with_options_at(vault_path, document_id, target, false)
}

fn export_document_with_options_at(
    vault_path: &Path,
    document_id: &str,
    target: &Path,
    options: impl Into<MarkdownOptions>,
) -> Result<ExportWriteResult, String> {
    write_markdown(vault_path, document_id, target, options.into(), ExportAccess::Public)
}

fn write_markdown(
    vault_path: &Path,
    document_id: &str,
    target: &Path,
    options: MarkdownOptions,
    access: ExportAccess,
) -> Result<ExportWriteResult, String> {
    let resource_gate = crate::resource_maintenance::gate(vault_path)?;
    let _resources = resource_gate.read().map_err(|_| "资源正在维护，无法导出")?;
    let (_, mut body, created_at, modified_at) = export_source(vault_path, document_id, access)?;
    if !options.include_set_aside {
        let connection = open_database(vault_path)?;
        body = crate::storage::side_drafts::passages::visible(&connection, document_id, body)?;
    }
    let mut references = parse_asset_markdown_references(&body);
    let file_references = crate::file_snapshot::references(&body);
    let mut prepared_assets: Vec<(String, String, PathBuf, String)> = Vec::new();
    let mut seen_files = HashSet::new();
    let mut external_urls = std::collections::HashMap::new();
    for reference in file_references {
        let mut reference = reference;
        let snapshot = crate::file_snapshot::get_at(vault_path, &reference.asset_id)?;
        reference.asset_id = format!("file:{}", snapshot.id);
        if snapshot.content_state != "snapshot" {
            let url = reqwest::Url::from_file_path(Path::new(&snapshot.source_path))
                .map_err(|_| format!("文件 {} 的原路径无法导出", snapshot.file_name))?;
            external_urls.insert(reference.asset_id.clone(), format!("<{url}>"));
            references.push(reference);
            continue;
        }
        let source = crate::file_snapshot::verify_at(vault_path, &snapshot)?;
        if seen_files.insert(snapshot.id.clone()) {
            let safe_name: String = snapshot
                .file_name
                .chars()
                .map(|c| {
                    if c.is_control() || "<>:\"/\\|?*".contains(c) {
                        '_'
                    } else {
                        c
                    }
                })
                .collect();
            prepared_assets.push((
                reference.asset_id.clone(),
                snapshot.sha256,
                source,
                format!("{}__{}", snapshot.id, safe_name),
            ));
        }
        references.push(reference);
    }
    references.sort_by_key(|reference| reference.url_from);
    let asset_directory = if references
        .iter()
        .all(|reference| external_urls.contains_key(&reference.asset_id))
    {
        None
    } else {
        let stem = target
            .file_stem()
            .and_then(|value| value.to_str())
            .filter(|value| !value.trim().is_empty())
            .unwrap_or("ThoughtRail");
        Some(target.with_file_name(format!("{stem}.assets")))
    };

    let mut seen = HashSet::new();
    for reference in &references {
        if reference.asset_id.starts_with("file:") {
            continue;
        }
        if !seen.insert(reference.asset_id.clone()) {
            continue;
        }
        let asset = get_image_asset_at(vault_path, &reference.asset_id)?.ok_or_else(|| {
            format!(
                "正文引用的图片 {} 不在资源库中，已停止导出",
                reference.asset_id
            )
        })?;
        let source = verify_image_asset_file(vault_path, &asset)?;
        let extension = Path::new(&asset.relative_path)
            .extension()
            .and_then(|value| value.to_str())
            .map(str::to_owned)
            .ok_or_else(|| format!("图片资源 {} 缺少有效扩展名", asset.id))?;
        let name = format!("{}.{}", asset.sha256, extension);
        prepared_assets.push((asset.id, asset.sha256, source, name));
    }

    if let Some(directory) = &asset_directory {
        for (_, hash, _, name) in &prepared_assets {
            let destination = directory.join(name);
            if destination.exists() {
                let mut existing = fs::File::open(&destination)
                    .map_err(|error| format!("无法核对已有导出图片：{error}"))?;
                if crate::file_snapshot::hash_file(&mut existing)?.1 != *hash {
                    return Err(format!(
                        "导出目录中的 {} 与待导出图片冲突，未覆盖原文件",
                        destination.display()
                    ));
                }
            }
        }
        fs::create_dir_all(directory).map_err(|error| format!("无法创建导出图片目录：{error}"))?;
        for (_, hash, source, name) in &prepared_assets {
            crate::file_snapshot::export_copy(source, &directory.join(name), hash)?;
        }
    }

    let mut exported_body = body;
    for reference in references.iter().rev() {
        let replacement = if let Some(url) = external_urls.get(&reference.asset_id) {
            url.clone()
        } else {
            let directory_name = asset_directory
                .as_ref()
                .and_then(|directory| directory.file_name())
                .and_then(|value| value.to_str())
                .ok_or_else(|| "导出资源目录名称无法写入 Markdown".to_string())?;
            let (_, _, _, name) = prepared_assets
                .iter()
                .find(|(id, _, _, _)| *id == reference.asset_id)
                .ok_or_else(|| "导出图片清单不完整".to_string())?;
            // Escape URL path segments, including # and %, rather than treating
            // a legal Windows filename as a URL fragment or query.
            let mut url = reqwest::Url::parse("https://export.invalid/").expect("static URL");
            url.path_segments_mut()
                .expect("hierarchical URL")
                .extend([directory_name, name]);
            format!("<.{}>", url.path())
        };
        exported_body.replace_range(reference.url_from..reference.url_to, &replacement);
    }
    // Excerpts are plain text. The quoted source's attachments do not belong to this export.
    let connection = open_database(vault_path)?;
    exported_body = crate::paragraph_refs::expand_for_output(&connection, &exported_body)?;
    let compatibility_notes = if options.convert_extensions {
        let (converted, notes) = crate::markdown_compat::convert(&exported_body);
        exported_body = converted;
        notes
    } else {
        Vec::new()
    };
    write_atomic_file(target, exported_body.as_bytes(), "Markdown")?;
    let timestamps = applied_timestamp_report(
        created_at,
        modified_at,
        apply_file_times(target, created_at, modified_at),
    );
    Ok(ExportWriteResult {
        compatibility_notes,
        size_bytes: exported_body.len() as u64,
        asset_count: prepared_assets.len(),
        external_file_count: external_urls.len(),
        asset_directory,
        timestamps,
    })
}

fn external_export_message(count: usize) -> Option<String> {
    (count > 0).then(|| {
        format!("{count} 个文件仅保留外部原路径，未复制原文件；移动导出目录不会携带这些文件")
    })
}

fn unique_batch_export_target(
    directory: &Path,
    title: &str,
    used: &mut HashSet<String>,
) -> PathBuf {
    let safe_name = safe_export_file_name(title);
    let stem = safe_name.strip_suffix(".md").unwrap_or(&safe_name);
    for index in 1.. {
        let file_name = if index == 1 {
            format!("{stem}.md")
        } else {
            format!("{stem} ({index}).md")
        };
        let key = file_name.to_lowercase();
        let target = directory.join(&file_name);
        let asset_directory = directory.join(format!(
            "{}.assets",
            target
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or(stem)
        ));
        if used.insert(key) && !target.exists() && !asset_directory.exists() {
            return target;
        }
    }
    unreachable!()
}

fn safe_export_directory_name(name: &str) -> String {
    let filler = crate::language::pick('＿', '_');
    let sanitized: String = name
        .trim()
        .chars()
        .map(|character| {
            if character.is_control() {
                filler
            } else {
                match character {
                    '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => filler,
                    _ => character,
                }
            }
        })
        .take(120)
        .collect();
    let trimmed = sanitized.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        crate::language::pick("未命名文件夹", "Untitled folder").to_string()
    } else if is_windows_reserved_file_stem(trimmed) {
        format!("{filler}{trimmed}")
    } else {
        trimmed.to_string()
    }
}

fn unique_export_directory(parent: &Path, name: &str) -> PathBuf {
    let safe_name = safe_export_directory_name(name);
    for index in 1.. {
        let directory_name = if index == 1 {
            safe_name.clone()
        } else {
            format!("{safe_name} ({index})")
        };
        let target = parent.join(directory_name);
        if !target.exists() {
            return target;
        }
    }
    unreachable!()
}

fn folder_export_node(
    folder_id: &str,
    folders: &HashMap<String, ExportScopeFolder>,
    child_ids: &HashMap<Option<String>, Vec<String>>,
    document_ids: &HashMap<String, Vec<String>>,
    visiting: &mut HashSet<String>,
) -> Result<ExportScopeNode, String> {
    if !visiting.insert(folder_id.to_string()) {
        return Err("文件夹层级存在循环，无法安全导出".to_string());
    }
    let folder = folders
        .get(folder_id)
        .ok_or_else(|| "待导出的文件夹不存在".to_string())?;
    let mut children = Vec::new();
    for child_id in child_ids
        .get(&Some(folder_id.to_string()))
        .into_iter()
        .flatten()
    {
        children.push(folder_export_node(
            child_id,
            folders,
            child_ids,
            document_ids,
            visiting,
        )?);
    }
    visiting.remove(folder_id);
    Ok(ExportScopeNode {
        name: if folder.id == "inbox" {
            crate::language::name(crate::language::UNSORTED).to_string()
        } else {
            folder.name.clone()
        },
        document_ids: document_ids.get(folder_id).cloned().unwrap_or_default(),
        children,
    })
}

fn load_ordinary_export_tree(
    vault_path: &Path,
    selected_folder_id: Option<&str>,
) -> Result<(String, ExportScopeNode), String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut folder_statement = connection
        .prepare(
            "SELECT id, parent_id, name FROM folders \
             ORDER BY CASE WHEN id = 'inbox' THEN 0 ELSE 1 END, tree_rank, rank, id",
        )
        .map_err(|error| format!("无法准备文件夹导出清单：{error}"))?;
    let folders_list = folder_statement
        .query_map([], |row| {
            Ok(ExportScopeFolder {
                id: row.get(0)?,
                parent_id: row.get(1)?,
                name: row.get(2)?,
            })
        })
        .map_err(|error| format!("无法读取文件夹导出清单：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析文件夹导出清单：{error}"))?;
    drop(folder_statement);
    let folders: HashMap<String, ExportScopeFolder> = folders_list
        .iter()
        .cloned()
        .map(|folder| (folder.id.clone(), folder))
        .collect();
    let mut child_ids: HashMap<Option<String>, Vec<String>> = HashMap::new();
    for folder in &folders_list {
        if folder.id != "inbox" {
            child_ids
                .entry(folder.parent_id.clone())
                .or_default()
                .push(folder.id.clone());
        }
    }
    let mut document_statement = connection
        .prepare(
            "SELECT id, COALESCE(folder_id, 'inbox') FROM public_documents \
             WHERE status != 'trashed' ORDER BY tree_rank, sequence, updated_at DESC, id",
        )
        .map_err(|error| format!("无法准备文档导出清单：{error}"))?;
    let document_rows = document_statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| format!("无法读取文档导出清单：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析文档导出清单：{error}"))?;
    let mut document_ids: HashMap<String, Vec<String>> = HashMap::new();
    for (document_id, folder_id) in document_rows {
        document_ids.entry(folder_id).or_default().push(document_id);
    }

    if let Some(folder_id) = selected_folder_id {
        if folder_id != "inbox" {
            Uuid::parse_str(folder_id).map_err(|_| "文件夹 UUID 无效".to_string())?;
        }
        let node = folder_export_node(
            folder_id,
            &folders,
            &child_ids,
            &document_ids,
            &mut HashSet::new(),
        )?;
        return Ok((node.name.clone(), node));
    }

    let mut children = Vec::new();
    if folders.contains_key("inbox") {
        children.push(folder_export_node(
            "inbox",
            &folders,
            &child_ids,
            &document_ids,
            &mut HashSet::new(),
        )?);
    }
    for folder_id in child_ids.get(&None).into_iter().flatten() {
        children.push(folder_export_node(
            folder_id,
            &folders,
            &child_ids,
            &document_ids,
            &mut HashSet::new(),
        )?);
    }
    let root = ExportScopeNode {
        name: crate::language::pick("ThoughtRail 想法库", "ThoughtRail library").to_string(),
        document_ids: Vec::new(),
        children,
    };
    let expected_count = document_ids.values().map(Vec::len).sum::<usize>();
    if scope_document_count(&root) != expected_count {
        return Err("普通文件夹层级不完整，已停止整库导出以免遗漏文档".to_string());
    }
    Ok((crate::language::pick("ThoughtRail 想法库", "ThoughtRail library").to_string(), root))
}

fn load_aggregate_export_tree(
    vault_path: &Path,
    selected_folder_id: Option<&str>,
) -> Result<(String, ExportScopeNode), String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut folder_statement = connection
        .prepare(
            "SELECT id, parent_id, name FROM aggregate_folders ORDER BY tree_rank, created_at, id",
        )
        .map_err(|error| format!("无法准备总集目录导出清单：{error}"))?;
    let folders_list = folder_statement
        .query_map([], |row| {
            Ok(ExportScopeFolder {
                id: row.get(0)?,
                parent_id: row.get(1)?,
                name: row.get(2)?,
            })
        })
        .map_err(|error| format!("无法读取总集目录导出清单：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析总集目录导出清单：{error}"))?;
    drop(folder_statement);
    let folders: HashMap<String, ExportScopeFolder> = folders_list
        .iter()
        .cloned()
        .map(|folder| (folder.id.clone(), folder))
        .collect();
    let mut child_ids: HashMap<Option<String>, Vec<String>> = HashMap::new();
    for folder in &folders_list {
        child_ids
            .entry(folder.parent_id.clone())
            .or_default()
            .push(folder.id.clone());
    }
    let mut member_statement = connection
        .prepare(
            "SELECT membership.document_id, membership.folder_id \
             FROM aggregate_memberships membership \
             JOIN public_documents document ON document.id = membership.document_id \
             WHERE document.status != 'trashed' \
             ORDER BY membership.tree_rank, membership.created_at, membership.document_id",
        )
        .map_err(|error| format!("无法准备总集文档导出清单：{error}"))?;
    let member_rows = member_statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| format!("无法读取总集文档导出清单：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析总集文档导出清单：{error}"))?;
    let mut document_ids: HashMap<String, Vec<String>> = HashMap::new();
    for (document_id, folder_id) in member_rows {
        document_ids.entry(folder_id).or_default().push(document_id);
    }

    if let Some(folder_id) = selected_folder_id {
        Uuid::parse_str(folder_id).map_err(|_| "总集目录 UUID 无效".to_string())?;
        let node = folder_export_node(
            folder_id,
            &folders,
            &child_ids,
            &document_ids,
            &mut HashSet::new(),
        )?;
        return Ok((node.name.clone(), node));
    }

    let mut children = Vec::new();
    for folder_id in child_ids.get(&None).into_iter().flatten() {
        children.push(folder_export_node(
            folder_id,
            &folders,
            &child_ids,
            &document_ids,
            &mut HashSet::new(),
        )?);
    }
    let root = ExportScopeNode {
        name: crate::language::pick("总集", "Anthologies").to_string(),
        document_ids: Vec::new(),
        children,
    };
    let expected_count = document_ids.values().map(Vec::len).sum::<usize>();
    if scope_document_count(&root) != expected_count {
        return Err("总集目录层级不完整，已停止导出以免遗漏文档".to_string());
    }
    Ok((crate::language::pick("总集", "Anthologies").to_string(), root))
}

fn load_tag_export_tree(
    vault_path: &Path,
    tag_name: &str,
) -> Result<(String, ExportScopeNode), String> {
    let trimmed = tag_name.trim();
    if trimmed.is_empty() {
        return Err("标签名称不能为空".to_string());
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let stored_name: String = connection
        .query_row("SELECT name FROM public_tags WHERE name = ?1", [trimmed], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|error| format!("无法读取标签：{error}"))?
        .ok_or_else(|| "待导出的标签不存在".to_string())?;
    let mut statement = connection
        .prepare(
            "SELECT document.id FROM document_tags relation \
             JOIN tags tag ON tag.id = relation.tag_id \
             JOIN public_documents document ON document.id = relation.document_id \
             WHERE tag.name = ?1 AND document.status != 'trashed' \
             ORDER BY document.updated_at DESC, document.id",
        )
        .map_err(|error| format!("无法准备标签导出清单：{error}"))?;
    let document_ids = statement
        .query_map([&stored_name], |row| row.get(0))
        .map_err(|error| format!("无法读取标签文档导出清单：{error}"))?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|error| format!("无法解析标签文档导出清单：{error}"))?;
    let label = format!("{} #{stored_name}", crate::language::pick("标签", "Tag"));
    Ok((
        label.clone(),
        ExportScopeNode {
            name: label,
            document_ids,
            children: Vec::new(),
        },
    ))
}

fn scope_document_count(node: &ExportScopeNode) -> usize {
    node.document_ids.len()
        + node
            .children
            .iter()
            .map(scope_document_count)
            .sum::<usize>()
}

fn concealed_export_ids(connection: &rusqlite::Connection) -> Result<HashSet<String>, String> {
    let mut statement = connection
        .prepare("SELECT document_id FROM private_documents")
        .map_err(|error| error.to_string())?;
    let rows = statement.query_map([], |row| row.get(0)).map_err(|error| error.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|error| error.to_string())
}

fn collect_failed_scope_documents(
    vault_path: &Path,
    node: &ExportScopeNode,
    message: &str,
    items: &mut Vec<ExportMarkdownScopeItem>,
) {
    for document_id in &node.document_ids {
        let title = document_for_export(vault_path, document_id)
            .map(|document| document.0)
            .unwrap_or_else(|_| crate::language::pick("无法读取的文档", "Unreadable document").to_string());
        items.push(ExportMarkdownScopeItem {
            document_id: document_id.clone(),
            title,
            status: "failed".to_string(),
            path: None,
            relative_path: None,
            message: Some(message.to_string()),
        });
    }
    for child in &node.children {
        collect_failed_scope_documents(vault_path, child, message, items);
    }
}

struct ScopeExportContext<'a> {
    vault_path: &'a Path,
    root_directory: &'a Path,
    options: MarkdownOptions,
}

fn export_scope_node_contents(
    context: &ScopeExportContext<'_>,
    directory: &Path,
    node: &ExportScopeNode,
    items: &mut Vec<ExportMarkdownScopeItem>,
    directory_issues: &mut Vec<String>,
    created_directory_count: &mut usize,
) {
    let ScopeExportContext {
        vault_path,
        root_directory,
        options,
    } = *context;
    let mut used_names = HashSet::new();
    for document_id in &node.document_ids {
        let (title, _, _, _) = match document_for_export(vault_path, document_id) {
            Ok(document) => document,
            Err(error) => {
                items.push(ExportMarkdownScopeItem {
                    document_id: document_id.clone(),
                    title: crate::language::pick("无法读取的文档", "Unreadable document").to_string(),
                    status: "failed".to_string(),
                    path: None,
                    relative_path: None,
                    message: Some(error),
                });
                continue;
            }
        };
        let target = unique_batch_export_target(directory, &title, &mut used_names);
        match export_document_with_options_at(vault_path, document_id, &target, options)
        {
            Ok(result) => items.push(ExportMarkdownScopeItem {
                document_id: document_id.clone(),
                title,
                status: "exported".to_string(),
                path: Some(target.to_string_lossy().into_owned()),
                relative_path: target
                    .strip_prefix(root_directory)
                    .ok()
                    .map(|path| path.to_string_lossy().into_owned()),
                message: {
                    let mut notes = result.compatibility_notes;
                    notes.extend(external_export_message(result.external_file_count));
                    (!notes.is_empty()).then(|| notes.join("；"))
                },
            }),
            Err(error) => items.push(ExportMarkdownScopeItem {
                document_id: document_id.clone(),
                title,
                status: "failed".to_string(),
                path: None,
                relative_path: None,
                message: Some(error),
            }),
        }
    }

    let mut used_child_names = HashSet::new();
    for child in &node.children {
        let safe_name = safe_export_directory_name(&child.name);
        let mut index = 1;
        let child_directory = loop {
            let candidate_name = if index == 1 {
                safe_name.clone()
            } else {
                format!("{safe_name} ({index})")
            };
            if used_child_names.insert(candidate_name.to_lowercase()) {
                break directory.join(candidate_name);
            }
            index += 1;
        };
        if let Err(error) = fs::create_dir(&child_directory) {
            let relative = child_directory
                .strip_prefix(root_directory)
                .unwrap_or(&child_directory)
                .to_string_lossy();
            let message = format!("无法创建导出目录 {relative}：{error}");
            directory_issues.push(message.clone());
            collect_failed_scope_documents(vault_path, child, &message, items);
            continue;
        }
        *created_directory_count += 1;
        export_scope_node_contents(
            context,
            &child_directory,
            child,
            items,
            directory_issues,
            created_directory_count,
        );
    }
}

fn export_markdown_scope_at(
    vault_path: &Path,
    input: &ExportMarkdownScopeInput,
    parent_directory: &Path,
) -> Result<ExportMarkdownScopeReport, String> {
    let (scope_label, root_node) = match input.kind.as_str() {
        "library" => {
            if input.id.is_some() {
                return Err("整库导出不接受范围 ID".to_string());
            }
            load_ordinary_export_tree(vault_path, None)?
        }
        "folder" => load_ordinary_export_tree(
            vault_path,
            Some(
                input
                    .id
                    .as_deref()
                    .ok_or_else(|| "缺少文件夹 ID".to_string())?,
            ),
        )?,
        "aggregate" => load_aggregate_export_tree(vault_path, input.id.as_deref())?,
        "tag" => load_tag_export_tree(
            vault_path,
            input
                .id
                .as_deref()
                .ok_or_else(|| "缺少标签名称".to_string())?,
        )?,
        _ => return Err("不支持的导出范围".to_string()),
    };
    let selected_count = scope_document_count(&root_node);
    if selected_count > 10_000 {
        return Err("一次最多导出 10000 篇文档".to_string());
    }
    fs::create_dir_all(parent_directory).map_err(|error| format!("无法创建导出位置：{error}"))?;
    let root_directory = unique_export_directory(parent_directory, &root_node.name);
    fs::create_dir(&root_directory).map_err(|error| format!("无法创建范围导出目录：{error}"))?;
    let mut items = Vec::new();
    let mut directory_issues = Vec::new();
    let mut created_directory_count = 1;
    export_scope_node_contents(
        &ScopeExportContext {
            vault_path,
            root_directory: &root_directory,
            options: MarkdownOptions {
                convert_extensions: input.convert_extensions,
                include_set_aside: input.include_set_aside,
            },
        },
        &root_directory,
        &root_node,
        &mut items,
        &mut directory_issues,
        &mut created_directory_count,
    );
    // A window can deposit an earlier candidate while the remaining files are
    // being written. Its old name, path and ID must disappear from every receipt.
    let connection = open_database(vault_path)?;
    let concealed = concealed_export_ids(&connection)?;
    items.retain(|item| !concealed.contains(&item.document_id));
    if input.kind == "tag" && !concealed.is_empty() {
        let name = input.id.as_deref().unwrap_or("").trim();
        let visible: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM public_tags WHERE name=?1)", [name],
            |row| row.get(0)).map_err(|error| error.to_string())?;
        if !visible { return Err("导出范围已变化，请重新打开。".into()); }
    }
    let exported_count = items
        .iter()
        .filter(|item| item.status == "exported")
        .count();
    let failed_count = items.len().saturating_sub(exported_count);
    Ok(ExportMarkdownScopeReport {
        cancelled: false,
        scope_kind: input.kind.clone(),
        scope_label,
        selected_count: items.len(),
        exported_count,
        failed_count,
        created_directory_count,
        root_directory: Some(root_directory.to_string_lossy().into_owned()),
        directory_issues,
        items,
    })
}

#[cfg(test)]
fn export_documents_at(
    vault_path: &Path,
    document_ids: &[String],
    directory: &Path,
) -> Result<ExportMarkdownBatchReport, String> {
    export_documents_with_options_at(vault_path, document_ids, directory, false)
}

fn export_documents_with_options_at(
    vault_path: &Path,
    document_ids: &[String],
    directory: &Path,
    options: impl Into<MarkdownOptions>,
) -> Result<ExportMarkdownBatchReport, String> {
    let options = options.into();
    if document_ids.is_empty() {
        return Err("至少需要选择一篇文档".to_string());
    }
    if document_ids.len() > 10_000 {
        return Err("一次最多导出 10000 篇文档".to_string());
    }
    fs::create_dir_all(directory).map_err(|error| format!("无法创建导出目录：{error}"))?;
    let mut seen_ids = HashSet::new();
    let mut used_names = HashSet::new();
    let mut items = Vec::new();
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    for document_id in document_ids {
        if !seen_ids.insert(document_id.clone()) || crate::privacy::is_private(&connection, document_id)? {
            continue;
        }
        let (title, _, _, _) = match document_for_export(vault_path, document_id) {
            Ok(document) => document,
            Err(error) => {
                items.push(ExportMarkdownBatchItem {
                    document_id: document_id.clone(),
                    title: crate::language::pick("无法读取的文档", "Unreadable document").to_string(),
                    status: "failed".to_string(),
                    path: None,
                    message: Some(error),
                });
                continue;
            }
        };
        let target = unique_batch_export_target(directory, &title, &mut used_names);
        match export_document_with_options_at(vault_path, document_id, &target, options)
        {
            Ok(result) => items.push(ExportMarkdownBatchItem {
                document_id: document_id.clone(),
                title,
                status: "exported".to_string(),
                path: Some(target.to_string_lossy().into_owned()),
                message: {
                    let mut notes = result.compatibility_notes;
                    notes.extend(external_export_message(result.external_file_count));
                    (!notes.is_empty()).then(|| notes.join("；"))
                },
            }),
            Err(error) => items.push(ExportMarkdownBatchItem {
                document_id: document_id.clone(),
                title,
                status: "failed".to_string(),
                path: None,
                message: Some(error),
            }),
        }
    }
    let concealed = concealed_export_ids(&connection)?;
    items.retain(|item| !concealed.contains(&item.document_id));
    let exported_count = items
        .iter()
        .filter(|item| item.status == "exported")
        .count();
    let failed_count = items.len().saturating_sub(exported_count);
    Ok(ExportMarkdownBatchReport {
        cancelled: false,
        selected_count: items.len(),
        exported_count,
        failed_count,
        directory: Some(directory.to_string_lossy().into_owned()),
        items,
    })
}

#[tauri::command]
pub async fn export_document_markdown(
    window: WebviewWindow,
    input: ExportMarkdownInput,
) -> Result<ExportMarkdownReport, String> {
    crate::diagnostics::blocking(window.clone(), "export_document_markdown", move |vault_path| {
        markdown_save_dialog(&window, &vault_path, &input, None)
    })
    .await
}

#[tauri::command]
pub async fn export_private_document_markdown(
    window: WebviewWindow,
    token: String,
    document_id: String,
) -> Result<ExportMarkdownReport, String> {
    let vault_path = crate::privacy::check_session(&window, &token)?;
    tauri::async_runtime::spawn_blocking(move || {
        // The private panel has no side drafts and shows the whole text, so that is what it exports.
        let input = ExportMarkdownInput { document_id, convert_extensions: true, include_set_aside: true };
        markdown_save_dialog(&window, &vault_path, &input, Some(&token))
    })
    .await
    .map_err(|_| "导出未完成".to_string())?
}

fn markdown_save_dialog(
    window: &WebviewWindow,
    vault_path: &Path,
    input: &ExportMarkdownInput,
    private_token: Option<&str>,
) -> Result<ExportMarkdownReport, String> {
    let access = if private_token.is_some() {
        ExportAccess::PrivatePanel
    } else {
        ExportAccess::Public
    };
    let (title, _, _, _) = export_source(vault_path, &input.document_id, access)?;
    let Some(target) = rfd::FileDialog::new()
        .set_parent(window)
        .set_title(crate::language::pick("导出为 UTF-8 Markdown", "Export as UTF-8 Markdown"))
        .set_file_name(safe_export_file_name(&title))
        .add_filter("Markdown", &["md"])
        .save_file()
    else {
        return Ok(ExportMarkdownReport {
            cancelled: true,
            compatibility_notes: Vec::new(),
            path: None,
            size_bytes: 0,
            asset_count: 0,
            external_file_count: 0,
            asset_directory: None,
            timestamps: None,
        });
    };
    if let Some(token) = private_token {
        if crate::privacy::check_session(window, token)? != vault_path {
            return Err("当前窗口已经切换想法库".into());
        }
    }
    let result = write_markdown(
        vault_path,
        &input.document_id,
        &target,
        MarkdownOptions {
            convert_extensions: input.convert_extensions,
            include_set_aside: input.include_set_aside,
        },
        access,
    )?;
    if let Some(token) = private_token {
        crate::privacy::check_session(window, token)?;
    } else {
        let connection = open_database(vault_path)?;
        crate::privacy::require_public(&connection, &input.document_id)?;
    }
    Ok(ExportMarkdownReport {
        cancelled: false,
        compatibility_notes: result.compatibility_notes,
        path: Some(target.to_string_lossy().into_owned()),
        size_bytes: result.size_bytes,
        asset_count: result.asset_count,
        external_file_count: result.external_file_count,
        asset_directory: result
            .asset_directory
            .map(|path| path.to_string_lossy().into_owned()),
        timestamps: Some(result.timestamps),
    })
}

#[tauri::command]
pub async fn export_documents_markdown(
    window: WebviewWindow,
    input: ExportMarkdownBatchInput,
) -> Result<ExportMarkdownBatchReport, String> {
    crate::diagnostics::blocking(window, "export_documents_markdown", move |vault_path| {
        let Some(directory) = rfd::FileDialog::new()
            .set_title(crate::language::pick("选择批量 Markdown 导出目录", "Choose a folder for the Markdown files"))
            .pick_folder()
        else {
            return Ok(ExportMarkdownBatchReport {
                cancelled: true,
                selected_count: input.document_ids.len(),
                exported_count: 0,
                failed_count: 0,
                directory: None,
                items: Vec::new(),
            });
        };
        export_documents_with_options_at(
            &vault_path,
            &input.document_ids,
            &directory,
            MarkdownOptions {
                convert_extensions: input.convert_extensions,
                include_set_aside: input.include_set_aside,
            },
        )
    })
    .await
}

#[tauri::command]
pub async fn export_markdown_scope(
    window: WebviewWindow,
    input: ExportMarkdownScopeInput,
) -> Result<ExportMarkdownScopeReport, String> {
    crate::diagnostics::blocking(window, "export_markdown_scope", move |vault_path| {
        let Some(directory) = rfd::FileDialog::new()
            .set_title(crate::language::pick("选择可读 Markdown 导出位置", "Choose where to export readable Markdown"))
            .pick_folder()
        else {
            return Ok(ExportMarkdownScopeReport {
                cancelled: true,
                scope_kind: input.kind,
                scope_label: String::new(),
                selected_count: 0,
                exported_count: 0,
                failed_count: 0,
                created_directory_count: 0,
                root_directory: None,
                directory_issues: Vec::new(),
                items: Vec::new(),
            });
        };
        export_markdown_scope_at(&vault_path, &input, &directory)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as IoWrite;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn test_vault(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("thoughtrail-transfer-{name}-{}", Uuid::now_v7()))
    }

    fn write_source(directory: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        fs::create_dir_all(directory).expect("source directory should be created");
        let path = directory.join(name);
        fs::write(&path, bytes).expect("source should be written");
        path
    }

    #[cfg(windows)]
    fn set_test_file_times(path: &Path, created_at: i64, modified_at: i64) {
        let outcome = apply_file_times(path, created_at, modified_at);
        assert!(
            outcome.creation_time_preserved,
            "creation time should be writable: {:?}",
            outcome.message
        );
        assert!(
            outcome.modification_time_preserved,
            "modification time should be writable: {:?}",
            outcome.message
        );
    }

    fn inbox_input(allow_duplicates: bool) -> ImportTextInput {
        ImportTextInput {
            folder_id: "inbox".to_string(),
            allow_duplicates,
        }
    }

    fn folder_input(parent_folder_id: Option<String>, allow_duplicates: bool) -> ImportFolderInput {
        ImportFolderInput {
            parent_folder_id,
            allow_duplicates,
        }
    }

    #[test]
    fn sanitizes_windows_device_names_and_control_characters_for_export() {
        assert_eq!(safe_export_file_name("CON"), "＿CON.md");
        assert_eq!(safe_export_file_name("nul.notes"), "＿nul.notes.md");
        assert_eq!(safe_export_file_name("COM1"), "＿COM1.md");
        assert_eq!(safe_export_file_name("lpt9"), "＿lpt9.md");
        assert_eq!(safe_export_file_name("COM0"), "COM0.md");
        assert_eq!(safe_export_file_name("制表\t换行\n"), "制表＿换行＿.md");
    }

    fn write_docx_source(directory: &Path, name: &str, body: &str) -> PathBuf {
        fs::create_dir_all(directory).expect("source directory should be created");
        let path = directory.join(name);
        let file = fs::File::create(&path).expect("DOCX source should be created");
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default();
        writer.start_file("[Content_Types].xml", options).unwrap();
        IoWrite::write_all(
            &mut writer,
            br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#,
        )
        .unwrap();
        writer.start_file("word/document.xml", options).unwrap();
        IoWrite::write_all(
            &mut writer,
            format!(
                r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>迁移标题</w:t></w:r></w:p><w:p><w:r><w:t>{body}</w:t></w:r></w:p></w:body></w:document>"#
            )
            .as_bytes(),
        )
        .unwrap();
        writer.finish().unwrap();
        path
    }

    #[test]
    fn imports_utf8_gbk_and_utf16_without_changing_sources() {
        let root = test_vault("encodings");
        let source = root.join("sources");
        let utf8 = write_source(&source, "UTF8.txt", "中文 UTF-8".as_bytes());
        let (gbk_bytes, _, _) = encoding_rs::GBK.encode("中文 GBK");
        let gbk = write_source(&source, "GBK.txt", &gbk_bytes);
        let utf16_body: Vec<u8> = "中文 UTF-16"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        let mut utf16_bytes = vec![0xFF, 0xFE];
        utf16_bytes.extend(utf16_body);
        let utf16 = write_source(&source, "UTF16.txt", &utf16_bytes);
        let originals = [
            fs::read(&utf8).expect("utf8 source should read"),
            fs::read(&gbk).expect("gbk source should read"),
            fs::read(&utf16).expect("utf16 source should read"),
        ];

        let report = import_text_paths_at(
            &root.join("vault.idea-vault"),
            &[utf8.clone(), gbk.clone(), utf16.clone()],
            &inbox_input(false),
        )
        .expect("mixed encodings should import");
        assert_eq!(report.imported_count, 3);
        let connection = open_database(&root.join("vault.idea-vault")).unwrap();
        let mut statement = connection.prepare("SELECT title, blank_draft_number, blank_draft_recyclable FROM documents ORDER BY title").unwrap();
        let imported = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, bool>(2)?,
                ))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(
            imported,
            vec![
                ("GBK".into(), None, false),
                ("UTF16".into(), None, false),
                ("UTF8".into(), None, false)
            ]
        );
        drop(statement);
        drop(connection);
        assert_eq!(fs::read(utf8).expect("utf8 should remain"), originals[0]);
        assert_eq!(fs::read(gbk).expect("gbk should remain"), originals[1]);
        assert_eq!(fs::read(utf16).expect("utf16 should remain"), originals[2]);
        fs::remove_dir_all(root).expect("test data should be removable");
    }

    #[cfg(windows)]
    #[test]
    fn preserves_created_and_modified_times_through_import_and_export() {
        const CREATED_AT: i64 = 946_684_800_123;
        const MODIFIED_AT: i64 = 978_307_200_456;

        let root = test_vault("timestamp-round-trip");
        let source = root.join("sources");
        let imported = write_source(&source, "时间保真.txt", "时间不会丢失".as_bytes());
        set_test_file_times(&imported, CREATED_AT, MODIFIED_AT);
        let vault = root.join("vault.idea-vault");

        let report =
            import_text_paths_at(&vault, std::slice::from_ref(&imported), &inbox_input(false))
                .expect("timestamped source should import");
        let item = &report.items[0];
        let timestamps = item
            .timestamps
            .as_ref()
            .expect("import should report timestamps");
        assert!(timestamps.creation_time_preserved);
        assert!(timestamps.modification_time_preserved);
        assert_eq!(timestamps.created_at, CREATED_AT);
        assert_eq!(timestamps.modified_at, MODIFIED_AT);
        let document_id = item.document_id.as_deref().unwrap();

        let connection = open_database(&vault).unwrap();
        let stored: (i64, i64, i64) = connection
            .query_row(
                "SELECT created_at, updated_at, imported_at FROM documents WHERE id = ?1",
                [document_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(stored.0, CREATED_AT);
        assert_eq!(stored.1, MODIFIED_AT);
        assert!(stored.2 > MODIFIED_AT);
        drop(connection);
        let untouched_source_times = source_file_times(&fs::metadata(&imported).unwrap(), -1);
        assert_eq!(untouched_source_times.created_at, CREATED_AT);
        assert_eq!(untouched_source_times.modified_at, MODIFIED_AT);

        let target = root.join("时间保真.md");
        let exported = export_document_at(&vault, document_id, &target)
            .expect("timestamped document should export");
        assert!(exported.timestamps.creation_time_preserved);
        assert!(exported.timestamps.modification_time_preserved);
        let exported_times = source_file_times(&fs::metadata(&target).unwrap(), -1);
        assert_eq!(exported_times.created_at, CREATED_AT);
        assert_eq!(exported_times.modified_at, MODIFIED_AT);

        fs::remove_dir_all(root).expect("test data should be removable");
    }

    #[test]
    fn reports_duplicates_and_can_import_them_when_requested() {
        let root = test_vault("duplicates");
        let source = root.join("sources");
        let first = write_source(&source, "first.txt", "相同正文".as_bytes());
        let second = write_source(&source, "second.md", "相同正文".as_bytes());
        let vault = root.join("vault.idea-vault");
        let skipped = import_text_paths_at(
            &vault,
            &[first.clone(), second.clone()],
            &inbox_input(false),
        )
        .expect("duplicate report should succeed");
        assert_eq!(skipped.imported_count, 1);
        assert_eq!(skipped.duplicate_count, 1);
        let allowed = import_text_paths_at(&vault, &[second], &inbox_input(true))
            .expect("explicit duplicate import should succeed");
        assert_eq!(allowed.imported_count, 1);
        fs::remove_dir_all(root).expect("test data should be removable");
    }

    #[test]
    fn recursively_imports_supported_files_preserves_empty_folders_and_reports_one_batch() {
        let root = test_vault("recursive-folder");
        let source_root = root.join("sources").join("故事包");
        let nested = source_root.join("章节");
        let empty = source_root.join("空目录");
        fs::create_dir_all(&empty).unwrap();
        let root_text = write_source(&source_root, "总览.txt", "总览正文".as_bytes());
        let nested_markdown = write_source(&nested, "片段.md", "#片段\n\n正文".as_bytes());
        let nested_docx = write_docx_source(&nested, "旧稿.docx", "旧稿正文");
        let broken_docx = write_source(&nested, "损坏.docx", b"not-a-docx");
        let unsupported = write_source(&source_root, "略过.png", b"not-an-image");
        let original_sources = [
            fs::read(&root_text).unwrap(),
            fs::read(&nested_markdown).unwrap(),
            fs::read(&nested_docx).unwrap(),
            fs::read(&broken_docx).unwrap(),
            fs::read(&unsupported).unwrap(),
        ];
        let vault = root.join("vault.idea-vault");

        let report = import_folder_at(&vault, &source_root, &folder_input(None, false))
            .expect("recursive folder import should continue after one bad document");
        assert_eq!(report.imported_count, 3);
        assert_eq!(report.failed_count, 1);
        assert_eq!(report.unsupported_count, 1);
        assert_eq!(report.selected_count, 5);
        assert_eq!(report.created_folders.len(), 3);
        assert_eq!(report.imported_document_ids.len(), 3);
        assert!(report.batch_id.is_some());
        assert!(report.aggregate_folder_id.is_some());
        assert!(report.aggregate_folder_name.is_some());
        assert!(!report.batch_reused);
        assert!(report.aggregate_error.is_none());
        assert_eq!(
            report.source_root.as_deref(),
            Some(source_root.to_string_lossy().as_ref())
        );
        assert_eq!(
            report
                .created_folders
                .iter()
                .map(|folder| folder.relative_path.as_str())
                .collect::<HashSet<_>>(),
            HashSet::from([".", "章节", "空目录"])
        );
        assert!(report.items.iter().any(|item| {
            item.relative_path.as_deref() == Some("章节/片段.md")
                && item.status == "imported"
                && item.source_kind == "md"
        }));
        assert!(report.items.iter().any(|item| {
            item.relative_path.as_deref() == Some("章节/旧稿.docx")
                && item.status == "imported"
                && item.source_kind == "docx"
        }));
        assert!(report.items.iter().any(|item| {
            item.relative_path.as_deref() == Some("略过.png") && item.status == "unsupported"
        }));

        let root_folder_id = report.root_folder_id.as_deref().unwrap();
        let nested_folder_id = report
            .created_folders
            .iter()
            .find(|folder| folder.relative_path == "章节")
            .map(|folder| folder.folder_id.as_str())
            .unwrap();
        let empty_folder_id = report
            .created_folders
            .iter()
            .find(|folder| folder.relative_path == "空目录")
            .map(|folder| folder.folder_id.as_str())
            .unwrap();
        let connection = open_database(&vault).unwrap();
        let root_parent: Option<String> = connection
            .query_row(
                "SELECT parent_id FROM folders WHERE id = ?1",
                [root_folder_id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(root_parent.is_none());
        let nested_parent: String = connection
            .query_row(
                "SELECT parent_id FROM folders WHERE id = ?1",
                [nested_folder_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(nested_parent, root_folder_id);
        let empty_documents: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM documents WHERE folder_id = ?1",
                [empty_folder_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(empty_documents, 0);
        let nested_documents: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM documents WHERE folder_id = ?1",
                [nested_folder_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(nested_documents, 2);
        let aggregate_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM aggregate_memberships WHERE folder_id = ?1",
                [report.aggregate_folder_id.as_deref().unwrap()],
                |row| row.get(0),
            )
            .unwrap();
        let batch_document_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM import_batch_documents WHERE batch_id = ?1",
                [report.batch_id.as_deref().unwrap()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(aggregate_count, 3);
        assert_eq!(batch_document_count, 3);
        drop(connection);

        let second = import_folder_at(&vault, &source_root, &folder_input(None, true))
            .expect("same source folder should use a numbered sibling instead of merging");
        assert_eq!(second.created_folders[0].name, "故事包 (2)");
        assert_ne!(second.root_folder_id, report.root_folder_id);
        assert_eq!(second.batch_id, report.batch_id);
        assert_eq!(second.aggregate_folder_id, report.aggregate_folder_id);
        assert!(second.batch_reused);
        let connection = open_database(&vault).unwrap();
        let reused_counts: (i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM aggregate_memberships WHERE folder_id = ?1), \
                    (SELECT COUNT(*) FROM import_batch_documents WHERE batch_id = ?2)",
                params![
                    second.aggregate_folder_id.as_deref().unwrap(),
                    second.batch_id.as_deref().unwrap()
                ],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(reused_counts, (6, 6));
        drop(connection);
        assert_eq!(fs::read(root_text).unwrap(), original_sources[0]);
        assert_eq!(fs::read(nested_markdown).unwrap(), original_sources[1]);
        assert_eq!(fs::read(nested_docx).unwrap(), original_sources[2]);
        assert_eq!(fs::read(broken_docx).unwrap(), original_sources[3]);
        assert_eq!(fs::read(unsupported).unwrap(), original_sources[4]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn recursive_import_without_success_keeps_empty_structure_but_has_no_batch() {
        let root = test_vault("recursive-empty-batch");
        let source_root = root.join("sources").join("只有空目录");
        fs::create_dir_all(source_root.join("空")).unwrap();
        write_source(&source_root, "跳过.bin", b"unsupported");

        let report = import_folder_at(
            &root.join("vault.idea-vault"),
            &source_root,
            &folder_input(None, false),
        )
        .unwrap();
        assert_eq!(report.imported_count, 0);
        assert_eq!(report.unsupported_count, 1);
        assert_eq!(report.created_folders.len(), 2);
        assert!(report.batch_id.is_none());
        assert!(report.imported_document_ids.is_empty());
        assert!(report.aggregate_folder_id.is_none());
        assert!(!report.batch_reused);
        assert!(report.aggregate_error.is_none());
        let connection = open_database(&root.join("vault.idea-vault")).unwrap();
        let aggregate_counts: (i64, i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM import_batches), \
                    (SELECT COUNT(*) FROM aggregate_folders), \
                    (SELECT COUNT(*) FROM aggregate_memberships)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(aggregate_counts, (0, 0, 0));
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn recursive_import_can_use_an_explicit_ordinary_parent_folder() {
        let root = test_vault("recursive-parent");
        let vault = root.join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let mut connection = open_database(&vault).unwrap();
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let (parent_id, _) = create_import_folder_in_transaction(
            &transaction,
            "导入目标",
            None,
            now_millis().unwrap(),
        )
        .unwrap();
        transaction.commit().unwrap();
        drop(connection);
        let source_root = root.join("sources").join("子树");
        write_source(&source_root, "内容.txt", "保留父级".as_bytes());

        let report = import_folder_at(
            &vault,
            &source_root,
            &folder_input(Some(parent_id.clone()), false),
        )
        .unwrap();
        let imported_root_id = report.root_folder_id.as_deref().unwrap();
        let connection = open_database(&vault).unwrap();
        let actual_parent: String = connection
            .query_row(
                "SELECT parent_id FROM folders WHERE id = ?1",
                [imported_root_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(actual_parent, parent_id);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn one_database_write_failure_does_not_rollback_other_imported_documents() {
        let root = test_vault("per-item-savepoint");
        let source = root.join("sources");
        let rejected = write_source(&source, "拒绝.txt", "会触发测试约束".as_bytes());
        let accepted = write_source(&source, "保留.txt", "仍应成功导入".as_bytes());
        let vault = root.join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let connection = open_database(&vault).unwrap();
        connection
            .execute_batch(
                "CREATE TRIGGER reject_one_test_import BEFORE INSERT ON documents \
                 WHEN NEW.title = '拒绝' BEGIN SELECT RAISE(FAIL, 'test rejection'); END;",
            )
            .unwrap();
        drop(connection);

        let report = import_text_paths_at(&vault, &[rejected, accepted], &inbox_input(false))
            .expect("one rejected row should stay inside its savepoint");
        assert_eq!(report.imported_count, 1);
        assert_eq!(report.failed_count, 1);
        assert_eq!(report.imported_document_ids.len(), 1);
        assert!(report.batch_id.is_some());
        assert!(report.aggregate_error.is_none());
        let connection = open_database(&vault).unwrap();
        let stored: i64 = connection
            .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
            .unwrap();
        let revisions: i64 = connection
            .query_row("SELECT COUNT(*) FROM revisions", [], |row| row.get(0))
            .unwrap();
        assert_eq!(stored, 1);
        assert_eq!(revisions, 1);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn aggregate_assignment_failure_rolls_back_import_instead_of_creating_unowned_documents() {
        let root = test_vault("aggregate-finalization-failure");
        let source = root.join("sources");
        let accepted = write_source(&source, "已导入.txt", "正文必须保留".as_bytes());
        let vault = root.join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let connection = open_database(&vault).unwrap();
        connection
            .execute_batch(
                "CREATE TRIGGER reject_aggregate_membership_for_test \
                 BEFORE INSERT ON aggregate_memberships \
                 BEGIN SELECT RAISE(FAIL, 'aggregate test rejection'); END;",
            )
            .unwrap();
        drop(connection);

        let error = import_text_paths_at(&vault, &[accepted], &inbox_input(false))
            .expect_err("必需总集归属失败时，导入事务不能留下无归属文档");
        assert!(error.contains("无法为导入文档建立必需总集归属"));
        assert!(error.contains("无法保存文档总集归属"));
        let connection = open_database(&vault).unwrap();
        let counts: (i64, i64, i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM documents), \
                    (SELECT COUNT(*) FROM import_batches), \
                    (SELECT COUNT(*) FROM aggregate_folders), \
                    (SELECT COUNT(*) FROM aggregate_memberships)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(counts, (0, 0, 0, 0));
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn imports_four_hundred_files_and_preserves_each_source() {
        let root = test_vault("four-hundred");
        let source = root.join("sources");
        let mut paths = Vec::new();
        for index in 0..400 {
            paths.push(write_source(
                &source,
                &format!("想法-{index:03}.txt"),
                format!("第 {index} 个想法\n\n保持原文件不变").as_bytes(),
            ));
        }
        let report =
            import_text_paths_at(&root.join("vault.idea-vault"), &paths, &inbox_input(false))
                .expect("400-file import should succeed");
        assert_eq!(report.imported_count, 400);
        assert_eq!(report.failed_count, 0);
        assert!(report.aggregate_error.is_none());
        let connection = open_database(&root.join("vault.idea-vault")).unwrap();
        let aggregate_folder_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM aggregate_folders", [], |row| {
                row.get(0)
            })
            .unwrap();
        let aggregate_membership_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM aggregate_memberships", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(aggregate_folder_count, 1);
        assert_eq!(aggregate_membership_count, 400);
        drop(connection);
        println!("400-file import elapsed: {} ms", report.elapsed_ms);
        assert!(paths.iter().all(|path| fs::read_to_string(path)
            .expect("source should remain readable")
            .contains("保持原文件不变")));
        fs::remove_dir_all(root).expect("test data should be removable");
    }

    #[test]
    fn migrates_docx_into_the_vault_with_source_metadata_and_report() {
        #[cfg(windows)]
        const CREATED_AT: i64 = 1_009_843_200_111;
        #[cfg(windows)]
        const MODIFIED_AT: i64 = 1_041_379_200_222;

        let root = test_vault("docx-migration");
        let source = root.join("sources");
        let docx = write_docx_source(&source, "旧长篇.docx", "中文与日本語正文");
        #[cfg(windows)]
        set_test_file_times(&docx, CREATED_AT, MODIFIED_AT);
        let original = fs::read(&docx).unwrap();
        let vault = root.join("vault.idea-vault");

        let report = import_docx_paths_at(&vault, std::slice::from_ref(&docx), &inbox_input(false))
            .expect("DOCX migration should succeed");
        assert_eq!(report.imported_count, 1);
        assert!(report.batch_id.is_some());
        assert!(report.aggregate_folder_id.is_some());
        assert!(report.aggregate_folder_name.is_some());
        assert!(!report.batch_reused);
        assert!(report.aggregate_error.is_none());
        assert_eq!(report.total_headings, 1);
        assert_eq!(report.items[0].character_count, 20);
        assert_eq!(fs::read(&docx).unwrap(), original);
        let duplicate =
            import_docx_paths_at(&vault, std::slice::from_ref(&docx), &inbox_input(false))
                .expect("repeated DOCX migration should report a duplicate");
        assert_eq!(duplicate.imported_count, 0);
        assert_eq!(duplicate.duplicate_count, 1);
        assert_eq!(duplicate.items[0].character_count, 20);
        assert!(duplicate.batch_id.is_none());
        assert!(duplicate.aggregate_folder_id.is_none());

        let connection = open_database(&vault).unwrap();
        let (title, body, source_kind, source_path, created_at, updated_at): (
            String,
            String,
            String,
            String,
            i64,
            i64,
        ) = connection
            .query_row(
                "SELECT title, body, source_kind, source_path, created_at, updated_at FROM documents WHERE id = ?1",
                [report.items[0].document_id.as_deref().unwrap()],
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
            .unwrap();
        let persisted_batch: (i64, i64) = connection
            .query_row(
                "SELECT invocation_count, \
                    (SELECT COUNT(*) FROM import_batch_documents document \
                     WHERE document.batch_id = batch.id) \
                 FROM import_batches batch WHERE id = ?1",
                [report.batch_id.as_deref().unwrap()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(persisted_batch, (1, 1), "零成功导入不得延长批次");
        assert_eq!(title, "旧长篇");
        assert_eq!(body, "######迁移标题\n\n中文与日本語正文");
        assert_eq!(source_kind, "docx");
        assert_eq!(source_path, docx.to_string_lossy());
        #[cfg(windows)]
        {
            assert_eq!(created_at, CREATED_AT);
            assert_eq!(updated_at, MODIFIED_AT);
            let timestamps = report.items[0].timestamps.as_ref().unwrap();
            assert!(timestamps.creation_time_preserved);
            assert!(timestamps.modification_time_preserved);
        }
        #[cfg(not(windows))]
        let _ = (created_at, updated_at);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn exports_exact_utf8_markdown_body() {
        let root = test_vault("export");
        let source = root.join("sources");
        let body = "#标题\n\n日本語と中文[^设定]\n\n[^设定]: 第一段说明。\n    连续行。\n\n    第二段。\n\n[^保留]: 未被引用也不删除。";
        let imported = write_source(&source, "导出测试.md", body.as_bytes());
        let vault = root.join("vault.idea-vault");
        let report = import_text_paths_at(&vault, &[imported], &inbox_input(false))
            .expect("source should import");
        let document_id = report.items[0]
            .document_id
            .as_deref()
            .expect("import should return document id");
        let target = root.join("exported.md");
        let exported =
            export_document_at(&vault, document_id, &target).expect("export should succeed");
        assert_eq!(exported.asset_count, 0);
        assert!(exported.asset_directory.is_none());
        assert_eq!(
            fs::read_to_string(target).expect("export should be UTF-8"),
            body
        );
        fs::remove_dir_all(root).expect("test data should be removable");
    }

    #[test]
    fn batch_export_never_overwrites_existing_or_same_title_files() {
        let root = test_vault("batch-export-unique");
        let vault = root.join("vault.idea-vault");
        let first = crate::storage::create_document_at(&vault, "相同标题\n第一篇").unwrap();
        let second = crate::storage::create_document_at(&vault, "相同标题\n第二篇").unwrap();
        let directory = root.join("exports");
        fs::create_dir_all(&directory).unwrap();
        let first_title = document_for_export(&vault, &first.id).unwrap().0;
        let existing = directory.join(safe_export_file_name(&first_title));
        fs::write(&existing, "不得覆盖").unwrap();

        let report = export_documents_at(
            &vault,
            &[first.id.clone(), second.id.clone(), first.id.clone()],
            &directory,
        )
        .unwrap();
        assert_eq!(report.selected_count, 2);
        assert_eq!(report.exported_count, 2);
        assert_eq!(report.failed_count, 0);
        assert_eq!(fs::read_to_string(&existing).unwrap(), "不得覆盖");
        let exported_paths = report
            .items
            .iter()
            .map(|item| PathBuf::from(item.path.as_ref().unwrap()))
            .collect::<Vec<_>>();
        assert_ne!(exported_paths[0], exported_paths[1]);
        assert!(exported_paths.iter().all(|path| path.exists()));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn privacy_scopes_and_explicit_export_keep_sources_and_attachments_separate() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let file = write_source(root.path(), "仅私密文件名.txt", "仅私密文件内容".as_bytes());
        let snapshot = crate::file_snapshot::import_at(&vault, &file).unwrap();
        let hidden_body = format!("仅私密正文\n[附件](thoughtrail-file://{})", snapshot.id);
        let hidden = crate::storage::create_document_at(&vault, &hidden_body).unwrap().id;
        let anchor = Uuid::now_v7().to_string();
        let visible = crate::storage::create_document_at(&vault, &format!("公开正文 [[tr-ref:{anchor}]]")).unwrap().id;
        let db = open_database(&vault).unwrap();
        db.execute("UPDATE documents SET title='仅私密标题' WHERE id=?1", [&hidden]).unwrap();
        db.execute("INSERT INTO paragraph_refs(id,document_id,excerpt,start_byte,end_byte) VALUES(?1,?2,'仅私密摘录',0,3)", params![anchor, hidden]).unwrap();
        db.execute("INSERT INTO private_documents VALUES(?1,1)", [&hidden]).unwrap();
        let tag = Uuid::now_v7().to_string();
        db.execute("INSERT INTO tags(id,name,normalized_name,created_at,updated_at) VALUES(?1,'共同标签','共同标签',1,1)", [&tag]).unwrap();
        for id in [&hidden, &visible] {
            db.execute("INSERT INTO document_tags(document_id,tag_id,source,locked,created_at) VALUES(?1,?2,'manual',1,1)", params![id,tag]).unwrap();
        }
        let denied = root.path().join("refused.md");
        assert!(export_document_at(&vault, &hidden, &denied).is_err());
        assert!(!denied.exists());
        let batch = export_documents_at(&vault, &[hidden.clone(),visible.clone()], &root.path().join("batch")).unwrap();
        assert_eq!(batch.selected_count, 1);
        assert_eq!(batch.items[0].document_id, visible);

        for (kind, id) in [("library",None), ("folder",Some("inbox")), ("aggregate",None), ("tag",Some("共同标签"))] {
            let report = export_markdown_scope_at(&vault, &ExportMarkdownScopeInput {
                kind:kind.into(), id:id.map(str::to_string), convert_extensions:true, include_set_aside:false,
            }, &root.path().join(kind)).unwrap();
            assert_eq!(report.exported_count, 1, "{kind}");
            assert_eq!(report.items[0].document_id, visible);
            let markdown = PathBuf::from(report.items[0].path.as_ref().unwrap());
            assert_eq!(fs::read_to_string(&markdown).unwrap(), "公开正文 〔私密引用〕");
            assert_eq!(fs::read_dir(markdown.parent().unwrap()).unwrap().count(), 1, "{kind}");
            let receipt = serde_json::to_string(&report).unwrap();
            assert!(!receipt.contains(&hidden) && !receipt.contains("仅私密"));
        }
        let target = root.path().join("明确另存.md");
        let written = write_markdown(&vault, &hidden, &target, true.into(), ExportAccess::PrivatePanel).unwrap();
        assert_eq!(written.asset_count, 1);
        let file = fs::read_dir(written.asset_directory.unwrap()).unwrap().next().unwrap().unwrap();
        assert!(file.file_name().to_string_lossy().ends_with("仅私密文件名.txt"));
        assert_eq!(fs::read_to_string(file.path()).unwrap(), "仅私密文件内容");
        assert!(write_markdown(&vault, &visible, &target, true.into(), ExportAccess::PrivatePanel).is_err());
        let incoming = write_source(root.path(), "来自用户的已有文字.md", hidden_body.as_bytes());
        assert_eq!(import_text_paths_at(&vault, &[incoming], &inbox_input(false)).unwrap().imported_count, 1);
    }

    #[test]
    fn ordinary_scope_and_whole_library_export_preserve_tree_and_export_each_document_once() {
        let root = test_vault("ordinary-scope-export");
        let vault = root.join("vault.idea-vault");
        let inbox_document =
            crate::storage::create_document_at(&vault, "未整理文档\n正文").unwrap();
        let parent_document =
            crate::storage::create_document_at(&vault, "父目录文档\n正文").unwrap();
        let child_document =
            crate::storage::create_document_at(&vault, "子目录文档\n正文").unwrap();
        let parent_id = Uuid::now_v7().to_string();
        let child_id = Uuid::now_v7().to_string();
        let empty_id = Uuid::now_v7().to_string();
        let connection = open_database(&vault).unwrap();
        let timestamp = now_millis().unwrap();
        connection
            .execute(
                "INSERT INTO folders (id, parent_id, name, rank, created_at, updated_at, tree_rank) \
                 VALUES (?1, NULL, '故事', 'b0', ?2, ?2, 1)",
                params![parent_id, timestamp],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO folders (id, parent_id, name, rank, created_at, updated_at, tree_rank) \
                 VALUES (?1, ?2, '章节', 'a0', ?3, ?3, 0)",
                params![child_id, parent_id, timestamp],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO folders (id, parent_id, name, rank, created_at, updated_at, tree_rank) \
                 VALUES (?1, ?2, '空目录', 'b0', ?3, ?3, 1)",
                params![empty_id, parent_id, timestamp],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE documents SET folder_id = ?1, status = 'organized' WHERE id = ?2",
                params![parent_id, parent_document.id],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE documents SET folder_id = ?1, status = 'organized' WHERE id = ?2",
                params![child_id, child_document.id],
            )
            .unwrap();
        drop(connection);

        let selected_report = export_markdown_scope_at(
            &vault,
            &ExportMarkdownScopeInput {
                convert_extensions: false,
                include_set_aside: false,
                kind: "folder".to_string(),
                id: Some(parent_id.clone()),
            },
            &root.join("folder-export"),
        )
        .unwrap();
        assert_eq!(selected_report.selected_count, 2);
        assert_eq!(selected_report.exported_count, 2);
        assert_eq!(selected_report.failed_count, 0);
        let selected_root = PathBuf::from(selected_report.root_directory.unwrap());
        assert!(selected_root.join("无标题 2.md").exists());
        assert!(selected_root.join("章节").join("无标题 3.md").exists());
        assert!(selected_root.join("空目录").is_dir());

        let library_parent = root.join("library-export");
        let input = ExportMarkdownScopeInput {
            convert_extensions: false,
            include_set_aside: false,
            kind: "library".to_string(),
            id: None,
        };
        let library_report = export_markdown_scope_at(&vault, &input, &library_parent).unwrap();
        assert_eq!(library_report.selected_count, 3);
        assert_eq!(library_report.exported_count, 3);
        assert_eq!(
            library_report
                .items
                .iter()
                .map(|item| item.document_id.as_str())
                .collect::<HashSet<_>>()
                .len(),
            3
        );
        let library_root = PathBuf::from(library_report.root_directory.unwrap());
        assert!(library_root.join("未整理").join("无标题 1.md").exists());
        assert!(library_root.join("故事").join("无标题 2.md").exists());
        assert!(library_root
            .join("故事")
            .join("章节")
            .join("无标题 3.md")
            .exists());

        let second_report = export_markdown_scope_at(&vault, &input, &library_parent).unwrap();
        assert!(PathBuf::from(second_report.root_directory.unwrap())
            .file_name()
            .unwrap()
            .to_string_lossy()
            .ends_with("(2)"));
        assert!(inbox_document.id != parent_document.id);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn aggregate_and_tag_scope_exports_use_their_own_projection() {
        let root = test_vault("projected-scope-export");
        let vault = root.join("vault.idea-vault");
        let first = crate::storage::create_document_at(&vault, "总集上层\n正文").unwrap();
        let second = crate::storage::create_document_at(&vault, "总集下层\n正文").unwrap();
        let connection = open_database(&vault).unwrap();
        let aggregate_root_id: String = connection
            .query_row(
                "SELECT folder_id FROM aggregate_memberships WHERE document_id = ?1",
                [&first.id],
                |row| row.get(0),
            )
            .unwrap();
        connection
            .execute(
                "UPDATE aggregate_folders SET name = '批次上层' WHERE id = ?1",
                [&aggregate_root_id],
            )
            .unwrap();
        let aggregate_child_id = Uuid::now_v7().to_string();
        let tag_id = Uuid::now_v7().to_string();
        let timestamp = now_millis().unwrap();
        connection
            .execute(
                "INSERT INTO aggregate_folders \
                 (id, parent_id, name, sort_mode, tree_rank, created_at, updated_at) \
                 VALUES (?1, ?2, '批次下层', 'manual', 0, ?3, ?3)",
                params![aggregate_child_id, aggregate_root_id, timestamp],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE aggregate_memberships SET folder_id = ?1 WHERE document_id = ?2",
                params![aggregate_child_id, second.id],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO tags (id, name, normalized_name, created_at, updated_at) \
                 VALUES (?1, '列车', '列车', ?2, ?2)",
                params![tag_id, timestamp],
            )
            .unwrap();
        for document_id in [&first.id, &second.id] {
            connection
                .execute(
                    "INSERT INTO document_tags (document_id, tag_id, source, locked, created_at) \
                     VALUES (?1, ?2, 'manual', 1, ?3)",
                    params![document_id, tag_id, timestamp],
                )
                .unwrap();
        }
        drop(connection);

        let aggregate_report = export_markdown_scope_at(
            &vault,
            &ExportMarkdownScopeInput {
                convert_extensions: false,
                include_set_aside: false,
                kind: "aggregate".to_string(),
                id: None,
            },
            &root.join("aggregate-export"),
        )
        .unwrap();
        assert_eq!(aggregate_report.exported_count, 2);
        let aggregate_root = PathBuf::from(aggregate_report.root_directory.unwrap());
        assert!(aggregate_root.join("批次上层").join("无标题 1.md").exists());
        assert!(aggregate_root
            .join("批次上层")
            .join("批次下层")
            .join("无标题 2.md")
            .exists());

        let tag_report = export_markdown_scope_at(
            &vault,
            &ExportMarkdownScopeInput {
                convert_extensions: false,
                include_set_aside: false,
                kind: "tag".to_string(),
                id: Some("列车".to_string()),
            },
            &root.join("tag-export"),
        )
        .unwrap();
        assert_eq!(tag_report.exported_count, 2);
        let tag_root = PathBuf::from(tag_report.root_directory.unwrap());
        assert!(tag_root.join("无标题 1.md").exists());
        assert!(tag_root.join("无标题 2.md").exists());
        assert_eq!(fs::read_dir(&tag_root).unwrap().count(), 2);

        let connection = open_database(&vault).unwrap();
        let ordinary_folders: Vec<String> = connection
            .prepare("SELECT folder_id FROM documents ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(ordinary_folders, vec!["inbox", "inbox"]);
        drop(connection);
        fs::remove_dir_all(root).unwrap();
    }

    fn exported_file_links(body: &str, markdown: &Path) -> Vec<PathBuf> {
        let base = reqwest::Url::from_file_path(markdown).unwrap();
        body.split("](<")
            .skip(1)
            .map(|part| {
                base.join(part.split('>').next().unwrap())
                    .unwrap()
                    .to_file_path()
                    .unwrap()
            })
            .collect()
    }

    #[test]
    fn portable_single_and_library_exports_keep_media_and_external_dependency_after_directory_move()
    {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("中文 # 100%.txt");
        fs::write(&source, "完整资源正文").unwrap();
        let snapshot = crate::file_snapshot::import_at(&vault, &source).unwrap();
        let image = crate::asset::import_image_asset_for_test(&vault,"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","test.png").unwrap();
        let original = root.path().join("大型 # 文件.bin");
        fs::File::create(&original)
            .unwrap()
            .set_len(2 * 1024 * 1024)
            .unwrap();
        crate::storage::open_database(&vault)
            .unwrap()
            .execute(
                "UPDATE resource_preferences SET snapshot_limit_bytes=1048576",
                [],
            )
            .unwrap();
        let linked = crate::file_snapshot::import_at(&vault, &original).unwrap();
        assert_eq!(linked.content_state, "pathOnly");
        let expected_original = reqwest::Url::from_file_path(&linked.source_path)
            .unwrap()
            .to_file_path()
            .unwrap();
        fs::remove_file(&original).unwrap(); // Export must not read or recopy it.
        let body = format!("![图片](thoughtrail-asset://{})\n[快照](thoughtrail-file://{})\n[仅路径](thoughtrail-file://{})",image.id,snapshot.id,linked.id);
        let doc = crate::storage::create_document_at(&vault, &body).unwrap();
        let single = root.path().join("single");
        fs::create_dir(&single).unwrap();
        let target = single.join("中文 # 100%.md");
        let report = export_document_at(&vault, &doc.id, &target).unwrap();
        assert_eq!(report.asset_count, 2);
        assert_eq!(report.external_file_count, 1);
        let moved = root.path().join("moved-single");
        fs::rename(&single, &moved).unwrap();
        let relocated = moved.join(target.file_name().unwrap());
        let exported = fs::read_to_string(&relocated).unwrap();
        let links = exported_file_links(&exported, &relocated);
        assert_eq!(links[2], expected_original);
        assert!(!links[2].exists());
        assert_eq!(fs::read(&links[1]).unwrap(), fs::read(&source).unwrap());
        assert!(links[0].is_file());
        assert!(exported.contains("%23"));
        assert!(exported.contains("%25"));
        let parent = root.path().join("scope");
        fs::create_dir(&parent).unwrap();
        let batch = export_markdown_scope_at(
            &vault,
            &ExportMarkdownScopeInput {
                convert_extensions: false,
                include_set_aside: false,
                kind: "library".into(),
                id: None,
            },
            &parent,
        )
        .unwrap();
        assert_eq!(batch.exported_count, 1);
        assert_eq!(batch.failed_count, 0);
        assert!(batch.items[0]
            .message
            .as_ref()
            .unwrap()
            .contains("外部原路径"));
        let scope_root = PathBuf::from(batch.root_directory.unwrap());
        let moved_scope = root.path().join("moved-library");
        fs::rename(&scope_root, &moved_scope).unwrap();
        let relocated = moved_scope.join(batch.items[0].relative_path.as_ref().unwrap());
        let links = exported_file_links(&fs::read_to_string(&relocated).unwrap(), &relocated);
        assert!(links[0].is_file());
        assert_eq!(fs::read(&links[1]).unwrap(), fs::read(&source).unwrap());
        assert_eq!(links[2], expected_original);
        assert_eq!(document_for_export(&vault, &doc.id).unwrap().1, body);
    }

    #[test]
    fn file_snapshot_export_copies_complete_resources_with_names_and_rejects_damage() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("中文 原稿.txt");
        fs::write(&source, "原始全文\n第二行").unwrap();
        let snapshot = crate::file_snapshot::import_at(&vault, &source).unwrap();
        let image = crate::asset::import_image_asset_for_test(&vault, "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "test.png").unwrap();
        let body = format!("中文[原稿](thoughtrail-file://{})\n![图](thoughtrail-asset://{} \"tr-width=120\")\n[再引用](thoughtrail-file://{})", snapshot.id, image.id, snapshot.id);
        let document = crate::storage::create_document_at(&vault, &body).unwrap();
        let target = root.path().join("export.md");
        let report = export_document_at(&vault, &document.id, &target).unwrap();
        assert_eq!(report.asset_count, 2);
        let exported = fs::read_to_string(&target).unwrap();
        assert!(!exported.contains("thoughtrail-file://"));
        assert!(!exported.contains("thoughtrail-asset://"));
        assert!(exported.contains("tr-width=120"));
        let links = exported_file_links(&exported, &target);
        assert_eq!(
            links
                .iter()
                .filter(|path| path
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .ends_with("__中文 原稿.txt"))
                .count(),
            2
        );
        assert!(links.iter().all(|path| path.is_file()));
        let copy = report
            .asset_directory
            .unwrap()
            .join(format!("{}__中文 原稿.txt", snapshot.id));
        assert_eq!(fs::read(&copy).unwrap(), fs::read(&source).unwrap());
        fs::write(vault.join(&snapshot.relative_path), "damaged").unwrap();
        let failed = root.path().join("failed.md");
        assert!(export_document_at(&vault, &document.id, &failed).is_err());
        assert!(!failed.exists());
    }

    #[test]
    fn exports_images_to_a_sibling_directory_and_rewrites_links() {
        let root = test_vault("export-images");
        let vault = root.join("vault.idea-vault");
        let image = crate::asset::import_image_asset_for_test(
            &vault,
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "像素.png",
        )
        .unwrap();
        let document = crate::storage::create_document_at(
            &vault,
            &format!("图片如下：\n\n![像素](thoughtrail-asset://{} \"tr-width=320\")\n![再次](thoughtrail-asset://{} \"tr-width=480\")", image.id, image.id),
        )
        .unwrap();
        let target = root.join("带图导出.md");
        let exported = export_document_at(&vault, &document.id, &target).unwrap();
        assert_eq!(exported.asset_count, 1);
        let directory = exported.asset_directory.unwrap();
        let exported_body = fs::read_to_string(&target).unwrap();
        assert!(!exported_body.contains("thoughtrail-asset://"));
        let links = exported_file_links(&exported_body, &target);
        assert_eq!(links.len(), 2);
        assert!(links
            .iter()
            .all(|path| path.parent() == Some(directory.as_path()) && path.is_file()));
        assert!(exported_body.contains("\"tr-width=320\")"));
        assert!(exported_body.contains("\"tr-width=480\")"));
        assert_eq!(fs::read_dir(directory).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    fn verify_compatible_exports(root: &Path) -> PathBuf {
        let vault = root.join("M23编辑验收.idea-vault");
        let image = crate::asset::import_image_asset_for_test(&vault, "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "验收.png").unwrap();
        let source = format!("M23 验收正文\n_下划线_ __双线__ **粗体** *斜体* ~~删除线~~\n```绿色 **粗体** _下划线_```\n分隔线之前\n---\n<details>\n<summary>折叠验收</summary>\n\n块内文字与图片\n![图片](thoughtrail-asset://{})\n\n脚注[^1]\n\n[^1]: 说明第一段\n    第二段\n\n</details>\n末尾 cat cat", image.id);
        let document = crate::storage::create_document_at(&vault, &source).unwrap();
        let original = document_for_export(&vault, &document.id).unwrap().1;
        for enabled in [true, false] {
            let target = root.join(format!("单篇-{enabled}.md"));
            let result =
                export_document_with_options_at(&vault, &document.id, &target, enabled).unwrap();
            let text = fs::read_to_string(&target).unwrap();
            assert_eq!(result.asset_count, 1);
            assert!(!text.contains("thoughtrail-asset://"));
            assert!(text.contains(if enabled {
                "<u>下划线</u>"
            } else {
                "_下划线_"
            }));
            assert_eq!(result.compatibility_notes.len(), usize::from(enabled));
            assert!(exported_file_links(&text, &target)
                .iter()
                .all(|path| path.is_file()));
            for kind in ["folder", "library"] {
                let report = export_markdown_scope_at(
                    &vault,
                    &ExportMarkdownScopeInput {
                        convert_extensions: enabled,
                        include_set_aside: false,
                        kind: kind.to_string(),
                        id: (kind == "folder").then(|| "inbox".to_string()),
                    },
                    &root.join(format!("范围-{enabled}-{kind}")),
                )
                .unwrap();
                assert_eq!(report.failed_count, 0);
                assert_eq!(report.exported_count, 1);
                let target = PathBuf::from(report.items[0].path.as_ref().unwrap());
                let output = fs::read_to_string(&target).unwrap();
                assert!(output.contains(if enabled {
                    "<u>下划线</u>"
                } else {
                    "_下划线_"
                }));
                assert!(exported_file_links(&output, &target)
                    .iter()
                    .all(|path| path.is_file()));
            }
        }
        assert_eq!(
            document_for_export(&vault, &document.id).unwrap().1,
            original
        );
        vault
    }

    #[test]
    fn compatible_exports_share_options_keep_original_and_copy_assets() {
        let root = tempfile::tempdir().unwrap();
        verify_compatible_exports(root.path());
    }

    #[test]
    #[ignore = "Creates explicitly selected isolated native acceptance data; never overwrites"]
    fn create_m23_acceptance_library() {
        let root = PathBuf::from(
            std::env::var("THOUGHTRAIL_M23_FIXTURE").expect("explicit target required"),
        );
        assert!(!root.exists());
        fs::create_dir_all(&root).unwrap();
        let vault = verify_compatible_exports(&root);
        for index in 0..30 {
            crate::storage::create_document_at(
                &vault,
                &format!(
                    "定位验收 {index}\n{}",
                    "普通光标换行验收 abcdefghijklmnop\n".repeat(if index % 3 == 0 {
                        80
                    } else {
                        3
                    })
                ),
            )
            .unwrap();
        }
        println!("Native acceptance: {}", vault.display());
    }

    #[test]
    fn refuses_to_export_when_an_internal_image_is_missing() {
        let root = test_vault("export-missing-image");
        let vault = root.join("vault.idea-vault");
        let missing = Uuid::now_v7();
        let document = crate::storage::create_document_at(
            &vault,
            &format!("![缺失](thoughtrail-asset://{missing})"),
        )
        .unwrap();
        let target = root.join("不应生成.md");
        let error = export_document_at(&vault, &document.id, &target).unwrap_err();
        assert!(error.contains("不在资源库"));
        assert!(!target.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn exports_leave_out_passages_set_aside_unless_they_are_asked_for() {
        let directory = tempfile::tempdir().unwrap();
        let vault = directory.path().join("vault");
        let doc = crate::storage::create_document_at(&vault, "甲段\n\n乙段\n\n丙段").unwrap();
        let db = open_database(&vault).unwrap();
        db.execute_batch(&format!(
            "INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at) VALUES('s','{0}','一稿','',1,0,0);
             INSERT INTO side_passages(id,document_id,side_id,start_at,end_at,tail,text) VALUES('p','{0}','s',4,6,2,'乙段')",
            doc.id
        ))
        .unwrap();
        let target = directory.path().join("稿.md");
        let export = |include_set_aside| {
            let options = MarkdownOptions { convert_extensions: false, include_set_aside };
            export_document_with_options_at(&vault, &doc.id, &target, options).unwrap();
            fs::read_to_string(&target).unwrap()
        };
        assert_eq!(export(false), "甲段\n\n丙段");
        assert_eq!(export(true), "甲段\n\n乙段\n\n丙段");
    }
}
