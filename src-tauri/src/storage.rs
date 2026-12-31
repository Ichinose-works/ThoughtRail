use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::WebviewWindow;
use tauri::{AppHandle, Manager};
use tempfile::NamedTempFile;
use uuid::Uuid;

use crate::library_registry::LibraryRegistry;

#[cfg(test)]
#[path = "blank_draft_tests.rs"]
mod blank_draft_tests;
#[cfg(test)]
#[path = "privacy_storage_tests.rs"]
mod privacy_storage_tests;

pub(crate) const SCHEMA_VERSION: i64 = 38;

pub(crate) mod aggregate_merge;
mod readiness;

pub(crate) fn ensure_vault_ready_at(path: &Path) -> Result<(), String> {
    readiness::ensure(path)
}
pub(crate) fn invalidate_vault_readiness(path: &Path) {
    readiness::invalidate(path);
}
#[path = "storage/document_moves.rs"]
pub(crate) mod document_moves;
#[path = "draft_lifecycle.rs"]
pub(crate) mod draft_lifecycle;
pub(crate) mod folder_actions;
#[path = "storage/folder_creation.rs"]
pub(crate) mod folder_creation;
pub(crate) mod folder_documents;
pub(crate) mod organization;
pub(crate) mod recovery_bodies;
pub(crate) mod side_drafts;
pub(crate) const MANIFEST_VERSION: i64 = 2;
const VAULT_DIRECTORY_EXTENSION: &str = "idea-vault";
const MAX_VAULT_NAME_CHARACTERS: usize = 80;
const PERIODIC_REVISION_INTERVAL_MS: i64 = 5 * 60 * 1000;
pub(crate) const IMPORT_BATCH_REUSE_WINDOW_MS: i64 = 10 * 60 * 1000;

const MIGRATION_1: &str = r#"
CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES folders(id),
    name TEXT NOT NULL,
    rank TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

INSERT INTO folders (id, parent_id, name, rank, created_at, updated_at)
VALUES ('inbox', NULL, '收件箱', 'a0', unixepoch('subsec') * 1000, unixepoch('subsec') * 1000);

CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    title_origin TEXT NOT NULL CHECK (title_origin IN ('temporary', 'ai', 'manual')),
    title_locked INTEGER NOT NULL DEFAULT 0 CHECK (title_locked IN (0, 1)),
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'inbox' CHECK (status IN ('inbox', 'organized', 'trashed')),
    document_type TEXT NOT NULL DEFAULT '未分类',
    type_locked INTEGER NOT NULL DEFAULT 0 CHECK (type_locked IN (0, 1)),
    folder_id TEXT REFERENCES folders(id),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    trashed_at INTEGER,
    content_hash TEXT NOT NULL,
    source_kind TEXT,
    source_path TEXT,
    imported_at INTEGER,
    sequence INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX documents_status_updated_idx ON documents(status, updated_at DESC);
CREATE INDEX documents_folder_updated_idx ON documents(folder_id, updated_at DESC);

CREATE TABLE revisions (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    document_type TEXT NOT NULL,
    folder_id TEXT
);

CREATE INDEX revisions_document_created_idx ON revisions(document_id, created_at DESC);
"#;

const MIGRATION_2: &str = r#"
CREATE TABLE document_view_states (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    anchor INTEGER NOT NULL DEFAULT 0 CHECK (anchor >= 0),
    head INTEGER NOT NULL DEFAULT 0 CHECK (head >= 0),
    scroll_top REAL NOT NULL DEFAULT 0 CHECK (scroll_top >= 0),
    updated_at INTEGER NOT NULL
);
"#;

const MIGRATION_3: &str = r#"
ALTER TABLE folders ADD COLUMN sort_mode TEXT NOT NULL DEFAULT 'manual'
    CHECK (sort_mode IN ('manual', 'updated', 'created', 'title'));
"#;

const MIGRATION_4: &str = r#"
CREATE TABLE folder_flow_view_states (
    folder_id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    anchor_offset REAL NOT NULL,
    updated_at INTEGER NOT NULL
);
"#;

const MIGRATION_5: &str = r#"
CREATE TABLE title_revisions (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    title TEXT NOT NULL
);

CREATE INDEX title_revisions_document_created_idx
    ON title_revisions(document_id, created_at DESC);

INSERT OR IGNORE INTO title_revisions (id, document_id, created_at, reason, title)
SELECT id, document_id, created_at, reason, title
FROM revisions
WHERE reason IN ('before_ai_title', 'before_manual_title');
"#;

const MIGRATION_6: &str = r#"
CREATE TABLE polish_candidates (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'rejected', 'superseded')),
    original_body TEXT NOT NULL,
    original_text TEXT NOT NULL,
    revised_text TEXT NOT NULL,
    selection_start INTEGER NOT NULL CHECK (selection_start >= 0),
    selection_end INTEGER NOT NULL CHECK (selection_end >= selection_start),
    summary TEXT NOT NULL,
    confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    polish_strength TEXT NOT NULL CHECK (polish_strength IN ('minimal', 'light', 'balanced')),
    elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms >= 0),
    applied_body TEXT,
    resolved_at INTEGER
);

CREATE INDEX polish_candidates_document_status_created_idx
    ON polish_candidates(document_id, status, created_at DESC);
"#;

const MIGRATION_7: &str = r#"
ALTER TABLE documents ADD COLUMN series_name TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN series_locked INTEGER NOT NULL DEFAULT 0
    CHECK (series_locked IN (0, 1));

CREATE TABLE tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE tag_aliases (
    id TEXT PRIMARY KEY,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    alias TEXT NOT NULL,
    normalized_alias TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
);

CREATE TABLE document_tags (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('manual', 'ai')),
    locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (document_id, tag_id)
);

CREATE INDEX document_tags_tag_document_idx ON document_tags(tag_id, document_id);

CREATE TABLE organization_revisions (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    document_type TEXT NOT NULL,
    type_locked INTEGER NOT NULL CHECK (type_locked IN (0, 1)),
    series_name TEXT NOT NULL,
    series_locked INTEGER NOT NULL CHECK (series_locked IN (0, 1)),
    tags_json TEXT NOT NULL
);

CREATE INDEX organization_revisions_document_created_idx
    ON organization_revisions(document_id, created_at DESC);
"#;

const MIGRATION_8: &str = r#"
CREATE TABLE tag_merge_revisions (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    source_tag_id TEXT NOT NULL,
    target_tag_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    source_normalized_name TEXT NOT NULL,
    source_created_at INTEGER NOT NULL,
    source_aliases_json TEXT NOT NULL,
    links_json TEXT NOT NULL,
    affected_document_count INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'undone')),
    undone_at INTEGER
);

CREATE INDEX tag_merge_revisions_created_idx
    ON tag_merge_revisions(created_at DESC);
"#;

const MIGRATION_9: &str = r#"
CREATE TABLE document_embedding_chunks (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
    model TEXT NOT NULL,
    source_hash TEXT NOT NULL,
    start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
    end_offset INTEGER NOT NULL CHECK (end_offset >= start_offset),
    dimensions INTEGER NOT NULL CHECK (dimensions > 0),
    snippet TEXT NOT NULL,
    vector_json TEXT NOT NULL,
    indexed_at INTEGER NOT NULL,
    PRIMARY KEY (document_id, chunk_index)
);

CREATE INDEX document_embedding_chunks_model_idx
    ON document_embedding_chunks(model, document_id);
"#;

const MIGRATION_10: &str = r#"
CREATE TABLE document_trash_origins (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    folder_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('inbox', 'organized')),
    sequence INTEGER NOT NULL,
    folder_path_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

INSERT INTO document_trash_origins (
    document_id, folder_id, status, sequence, folder_path_json, created_at
)
SELECT id,
       COALESCE(folder_id, 'inbox'),
       CASE WHEN COALESCE(folder_id, 'inbox') = 'inbox' THEN 'inbox' ELSE 'organized' END,
       sequence,
       '[]',
       COALESCE(trashed_at, updated_at)
FROM documents
WHERE status = 'trashed';

ALTER TABLE tag_merge_revisions ADD COLUMN source_name_alias_id TEXT;
ALTER TABLE tag_merge_revisions ADD COLUMN source_name_alias_created_at INTEGER;
"#;

const MIGRATION_11: &str = r#"
CREATE TABLE assets (
    id TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL UNIQUE CHECK (length(sha256) = 64),
    relative_path TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    created_at INTEGER NOT NULL
);

CREATE TABLE document_assets (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    PRIMARY KEY (document_id, asset_id)
);

CREATE INDEX document_assets_asset_document_idx
    ON document_assets(asset_id, document_id);
"#;

const MIGRATION_12: &str = r#"
ALTER TABLE revisions ADD COLUMN body_hash TEXT NOT NULL DEFAULT '';

CREATE INDEX revisions_document_body_hash_idx
    ON revisions(document_id, body_hash);

CREATE TABLE revision_occurrences (
    id TEXT PRIMARY KEY,
    revision_id TEXT NOT NULL REFERENCES revisions(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    title TEXT NOT NULL,
    document_type TEXT NOT NULL,
    folder_id TEXT
);

CREATE INDEX revision_occurrences_revision_created_idx
    ON revision_occurrences(revision_id, created_at DESC);
"#;

const MIGRATION_13: &str = r#"
CREATE TABLE ai_queue_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
    updated_at INTEGER NOT NULL
);

INSERT INTO ai_queue_state (id, paused, updated_at)
VALUES (1, 0, unixepoch('subsec') * 1000);

CREATE TABLE ai_job_batches (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL CHECK (source IN ('manual', 'import')),
    created_at INTEGER NOT NULL
);

CREATE TABLE ai_jobs (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES ai_job_batches(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    document_rank INTEGER NOT NULL CHECK (document_rank >= 0),
    task_rank INTEGER NOT NULL CHECK (task_rank >= 0),
    kind TEXT NOT NULL CHECK (kind IN ('title', 'polish', 'organization')),
    status TEXT NOT NULL CHECK (status IN (
        'queued', 'running', 'awaiting_review', 'applied', 'rejected', 'failed', 'skipped'
    )),
    provider TEXT NOT NULL CHECK (provider IN ('ollama', 'openai', 'gemini', 'claude')),
    model TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '{}',
    source_content_hash TEXT,
    source_updated_at INTEGER,
    source_title TEXT,
    result_json TEXT,
    error TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    UNIQUE(batch_id, document_id, kind)
);

CREATE INDEX ai_jobs_status_order_idx
    ON ai_jobs(status, created_at, batch_id, document_rank, task_rank);
CREATE INDEX ai_jobs_document_created_idx
    ON ai_jobs(document_id, created_at DESC);

ALTER TABLE polish_candidates ADD COLUMN ai_job_id TEXT REFERENCES ai_jobs(id) ON DELETE SET NULL;
"#;

const MIGRATION_14: &str = r#"
ALTER TABLE ai_job_batches ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'continuous'
    CHECK (execution_mode IN ('continuous', 'review_gated'));
"#;

const MIGRATION_15: &str = r#"
CREATE TABLE collections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    source_kind TEXT NOT NULL CHECK (source_kind IN ('folder', 'tag')),
    source_folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
    source_tag_id TEXT REFERENCES tags(id) ON DELETE SET NULL,
    source_label TEXT NOT NULL,
    sort_mode TEXT NOT NULL DEFAULT 'manual'
        CHECK (sort_mode IN ('manual', 'updated', 'created', 'title')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK (
        (source_kind = 'folder' AND source_tag_id IS NULL) OR
        (source_kind = 'tag' AND source_folder_id IS NULL)
    )
);

CREATE TABLE collection_items (
    collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    rank INTEGER NOT NULL CHECK (rank >= 0),
    PRIMARY KEY (collection_id, document_id)
);

CREATE INDEX collection_items_collection_rank_idx
    ON collection_items(collection_id, rank, document_id);

CREATE TABLE tag_merge_collection_origins (
    revision_id TEXT NOT NULL REFERENCES tag_merge_revisions(id) ON DELETE CASCADE,
    collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    PRIMARY KEY (revision_id, collection_id)
);
"#;

const MIGRATION_16: &str = r#"
CREATE TABLE document_relations (
    id TEXT PRIMARY KEY,
    from_document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    to_document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    relation_type TEXT NOT NULL
        CHECK (relation_type IN ('sequel_of', 'derived_from', 'related_to')),
    created_at INTEGER NOT NULL,
    CHECK (from_document_id != to_document_id),
    CHECK (relation_type != 'related_to' OR from_document_id < to_document_id),
    UNIQUE (from_document_id, to_document_id, relation_type)
);

CREATE INDEX document_relations_from_created_idx
    ON document_relations(from_document_id, created_at, id);
CREATE INDEX document_relations_to_created_idx
    ON document_relations(to_document_id, created_at, id);
"#;

const MIGRATION_17: &str = r#"
ALTER TABLE folders ADD COLUMN tree_rank INTEGER NOT NULL DEFAULT 0 CHECK (tree_rank >= 0);
ALTER TABLE documents ADD COLUMN tree_rank INTEGER NOT NULL DEFAULT 0 CHECK (tree_rank >= 0);

-- The previous sidebar rendered documents before child folders. Preserve that
-- visible order while introducing one shared rank space per parent.
UPDATE documents AS document
SET tree_rank = (
    SELECT COUNT(*)
    FROM documents AS sibling
    WHERE sibling.folder_id = document.folder_id
      AND sibling.status != 'trashed'
      AND (
          sibling.sequence < document.sequence OR
          (sibling.sequence = document.sequence AND sibling.id < document.id)
      )
)
WHERE document.status != 'trashed';

UPDATE documents
SET tree_rank = sequence
WHERE status = 'trashed';

UPDATE folders AS folder
SET tree_rank =
    CASE WHEN folder.parent_id IS NULL THEN 0 ELSE (
        SELECT COUNT(*) FROM documents AS document
        WHERE document.folder_id = folder.parent_id AND document.status != 'trashed'
    ) END +
    (
        SELECT COUNT(*)
        FROM folders AS sibling
        WHERE sibling.parent_id IS folder.parent_id
          AND sibling.id != 'inbox'
          AND (
              sibling.rank < folder.rank OR
              (sibling.rank = folder.rank AND sibling.name < folder.name) OR
              (sibling.rank = folder.rank AND sibling.name = folder.name AND sibling.id < folder.id)
          )
    )
WHERE folder.id != 'inbox';

CREATE INDEX folders_parent_tree_rank_idx
    ON folders(parent_id, tree_rank, id);
CREATE INDEX documents_folder_tree_rank_idx
    ON documents(folder_id, status, tree_rank, id);

CREATE TRIGGER folders_tree_rank_after_insert
AFTER INSERT ON folders
WHEN NEW.id != 'inbox'
BEGIN
    UPDATE folders
    SET tree_rank = 1 + COALESCE((
        SELECT MAX(tree_rank) FROM (
            SELECT tree_rank FROM folders
            WHERE parent_id IS NEW.parent_id AND id != NEW.id AND id != 'inbox'
            UNION ALL
            SELECT tree_rank FROM documents
            WHERE NEW.parent_id IS NOT NULL
              AND folder_id = NEW.parent_id
              AND status != 'trashed'
        )
    ), -1)
    WHERE id = NEW.id;
END;

CREATE TRIGGER folders_tree_rank_after_parent_update
AFTER UPDATE OF parent_id ON folders
WHEN NEW.id != 'inbox' AND OLD.parent_id IS NOT NEW.parent_id
BEGIN
    UPDATE folders
    SET tree_rank = 1 + COALESCE((
        SELECT MAX(tree_rank) FROM (
            SELECT tree_rank FROM folders
            WHERE parent_id IS NEW.parent_id AND id != NEW.id AND id != 'inbox'
            UNION ALL
            SELECT tree_rank FROM documents
            WHERE NEW.parent_id IS NOT NULL
              AND folder_id = NEW.parent_id
              AND status != 'trashed'
        )
    ), -1)
    WHERE id = NEW.id;
END;

CREATE TRIGGER documents_tree_rank_after_insert
AFTER INSERT ON documents
WHEN NEW.status != 'trashed'
BEGIN
    UPDATE documents
    SET tree_rank = 1 + COALESCE((
        SELECT MAX(tree_rank) FROM (
            SELECT tree_rank FROM documents
            WHERE folder_id = NEW.folder_id AND status != 'trashed' AND id != NEW.id
            UNION ALL
            SELECT tree_rank FROM folders
            WHERE parent_id = NEW.folder_id AND id != 'inbox'
        )
    ), -1)
    WHERE id = NEW.id;
END;

CREATE TRIGGER documents_tree_rank_after_folder_update
AFTER UPDATE OF folder_id ON documents
WHEN NEW.status != 'trashed'
 AND OLD.status != 'trashed'
 AND OLD.folder_id IS NOT NEW.folder_id
BEGIN
    UPDATE documents
    SET tree_rank = 1 + COALESCE((
        SELECT MAX(tree_rank) FROM (
            SELECT tree_rank FROM documents
            WHERE folder_id = NEW.folder_id AND status != 'trashed' AND id != NEW.id
            UNION ALL
            SELECT tree_rank FROM folders
            WHERE parent_id = NEW.folder_id AND id != 'inbox'
        )
    ), -1)
    WHERE id = NEW.id;
END;
"#;

const MIGRATION_18: &str = r#"
CREATE TABLE aggregate_folders (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES aggregate_folders(id) ON DELETE CASCADE,
    name TEXT NOT NULL UNIQUE,
    sort_mode TEXT NOT NULL DEFAULT 'manual'
        CHECK (sort_mode IN ('manual', 'updated', 'created', 'title')),
    tree_rank INTEGER NOT NULL DEFAULT 0 CHECK (tree_rank >= 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX aggregate_folders_parent_tree_rank_idx
    ON aggregate_folders(parent_id, tree_rank, id);

CREATE TABLE aggregate_settings (
    singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
    capacity_limit INTEGER NOT NULL DEFAULT 20
        CHECK (capacity_limit BETWEEN 1 AND 10000),
    active_folder_id TEXT REFERENCES aggregate_folders(id) ON DELETE SET NULL,
    root_sort_mode TEXT NOT NULL DEFAULT 'manual'
        CHECK (root_sort_mode IN ('manual', 'updated', 'created', 'title')),
    updated_at INTEGER NOT NULL
);

INSERT INTO aggregate_settings (
    singleton_id, capacity_limit, active_folder_id, root_sort_mode, updated_at
) VALUES (1, 20, NULL, 'manual', unixepoch('subsec') * 1000);

CREATE TABLE aggregate_memberships (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    folder_id TEXT NOT NULL REFERENCES aggregate_folders(id) ON DELETE CASCADE,
    tree_rank INTEGER NOT NULL DEFAULT 0 CHECK (tree_rank >= 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX aggregate_memberships_folder_tree_rank_idx
    ON aggregate_memberships(folder_id, tree_rank, document_id);
"#;

const MIGRATION_19: &str = r#"
CREATE TABLE import_batches (
    id TEXT PRIMARY KEY,
    aggregate_folder_id TEXT REFERENCES aggregate_folders(id) ON DELETE SET NULL,
    started_at INTEGER NOT NULL,
    last_success_at INTEGER NOT NULL,
    invocation_count INTEGER NOT NULL DEFAULT 1 CHECK (invocation_count >= 1)
);

CREATE INDEX import_batches_last_success_idx
    ON import_batches(last_success_at DESC, id DESC);

CREATE TABLE import_batch_documents (
    batch_id TEXT NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (batch_id, document_id)
);

CREATE INDEX import_batch_documents_document_idx
    ON import_batch_documents(document_id, batch_id);
"#;

const MIGRATION_21: &str = r#"
CREATE TABLE embedding_index_maintenance (
    singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
    last_check_local_date TEXT NOT NULL DEFAULT '',
    last_check_model TEXT NOT NULL DEFAULT '',
    last_check_core_version INTEGER NOT NULL DEFAULT 0 CHECK (last_check_core_version >= 0),
    state TEXT NOT NULL DEFAULT 'idle'
        CHECK (state IN ('idle', 'updating', 'up_to_date', 'updated', 'failed')),
    started_at INTEGER,
    finished_at INTEGER,
    successful_model TEXT NOT NULL DEFAULT '',
    successful_core_version INTEGER NOT NULL DEFAULT 0 CHECK (successful_core_version >= 0),
    last_success_at INTEGER,
    last_error TEXT
);

INSERT INTO embedding_index_maintenance (singleton_id) VALUES (1);
"#;

const MIGRATION_22: &str = r#"
ALTER TABLE documents ADD COLUMN blank_draft_number INTEGER CHECK (blank_draft_number > 0);
ALTER TABLE documents ADD COLUMN blank_draft_recyclable INTEGER NOT NULL DEFAULT 0
    CHECK (blank_draft_recyclable IN (0, 1));
CREATE UNIQUE INDEX documents_blank_draft_number_idx ON documents(blank_draft_number);

CREATE TABLE blank_draft_sequence (
    singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
    next_number INTEGER NOT NULL CHECK (next_number > 0)
);
INSERT INTO blank_draft_sequence VALUES (1, 1);

-- Old documents keep NULL/0. Eligibility is recorded at creation, never inferred
-- from an old title or history; later undo cannot restore it.
CREATE TRIGGER blank_draft_metadata_operation
AFTER UPDATE OF title, title_origin, title_locked, folder_id, status,
    document_type, type_locked, series_name, series_locked ON documents
WHEN OLD.blank_draft_recyclable = 1
BEGIN
    UPDATE documents SET blank_draft_recyclable = 0 WHERE id = NEW.id;
END;

CREATE TRIGGER blank_draft_document_tags_insert
AFTER INSERT ON document_tags
BEGIN
    UPDATE documents SET blank_draft_recyclable = 0
    WHERE id IN (NEW.document_id);
END;

CREATE TRIGGER blank_draft_document_tags_update
AFTER UPDATE ON document_tags
BEGIN
    UPDATE documents SET blank_draft_recyclable = 0
    WHERE id IN (OLD.document_id, NEW.document_id);
END;

CREATE TRIGGER blank_draft_document_tags_delete
AFTER DELETE ON document_tags
BEGIN
    UPDATE documents SET blank_draft_recyclable = 0
    WHERE id IN (OLD.document_id);
END;

CREATE TRIGGER blank_draft_document_relations_insert
AFTER INSERT ON document_relations
BEGIN
    UPDATE documents SET blank_draft_recyclable = 0
    WHERE id IN (NEW.from_document_id, NEW.to_document_id);
END;

CREATE TRIGGER blank_draft_document_relations_update
AFTER UPDATE ON document_relations
BEGIN
    UPDATE documents SET blank_draft_recyclable = 0
    WHERE id IN (OLD.from_document_id, OLD.to_document_id, NEW.from_document_id, NEW.to_document_id);
END;

CREATE TRIGGER blank_draft_document_relations_delete
AFTER DELETE ON document_relations
BEGIN
    UPDATE documents SET blank_draft_recyclable = 0
    WHERE id IN (OLD.from_document_id, OLD.to_document_id);
END;

CREATE TRIGGER blank_draft_collection_items_insert
AFTER INSERT ON collection_items
BEGIN
    UPDATE documents SET blank_draft_recyclable = 0
    WHERE id IN (NEW.document_id);
END;

CREATE TRIGGER blank_draft_collection_items_update
AFTER UPDATE ON collection_items
BEGIN
    UPDATE documents SET blank_draft_recyclable = 0
    WHERE id IN (OLD.document_id, NEW.document_id);
END;

CREATE TRIGGER blank_draft_collection_items_delete
AFTER DELETE ON collection_items
BEGIN
    UPDATE documents SET blank_draft_recyclable = 0
    WHERE id IN (OLD.document_id);
END;
"#;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultManifest {
    format: String,
    #[serde(default = "legacy_manifest_version")]
    manifest_version: i64,
    schema_version: i64,
    vault_id: String,
    #[serde(default)]
    name: String,
    created_at: i64,
    minimum_app_version: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub(crate) path: String,
    pub(crate) manifest_version: i64,
    pub(crate) schema_version: i64,
    pub(crate) vault_id: String,
    pub(crate) name: String,
    pub(crate) document_count: i64,
}

#[derive(Clone, Debug)]
pub(crate) struct ExistingVaultIdentity {
    pub(crate) library_id: String,
    pub(crate) name: String,
    pub(crate) canonical_root: PathBuf,
    pub(crate) requires_upgrade: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredFolder {
    id: String,
    parent_id: Option<String>,
    name: String,
    rank: String,
    sort_mode: String,
    tree_rank: i64,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFolderInput {
    name: String,
    parent_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameFolderInput {
    id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveDocumentInput {
    document_id: String,
    folder_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetFolderSortModeInput {
    folder_id: String,
    sort_mode: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorderDocumentsInput {
    folder_id: String,
    ordered_document_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorderDocumentsReceipt {
    folder_id: String,
    document_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorderFoldersInput {
    parent_id: Option<String>,
    ordered_folder_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorderFoldersReceipt {
    parent_id: Option<String>,
    folder_count: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryTreeItemInput {
    kind: String,
    id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveLibraryTreeItemInput {
    item: LibraryTreeItemInput,
    target_parent_id: Option<String>,
    ordered_items: Vec<LibraryTreeItemInput>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveLibraryTreeItemReceipt {
    item_kind: String,
    item_id: String,
    source_parent_id: Option<String>,
    target_parent_id: Option<String>,
    target_item_count: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryTreeScopeSnapshotInput {
    parent_id: Option<String>,
    sort_mode: String,
    ordered_items: Vec<LibraryTreeItemInput>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoLibraryTreeScopesInput {
    expected_scopes: Vec<LibraryTreeScopeSnapshotInput>,
    restore_scopes: Vec<LibraryTreeScopeSnapshotInput>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoLibraryTreeScopesReceipt {
    restored_scope_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoFolderRenameInput {
    folder_id: String,
    expected_name: String,
    expected_parent_id: Option<String>,
    expected_updated_at: i64,
    restore_name: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoDocumentTitleInput {
    document_id: String,
    expected_title: String,
    expected_title_origin: String,
    expected_title_locked: bool,
    expected_updated_at: i64,
    restore_title: String,
    restore_title_origin: String,
    restore_title_locked: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoCreatedFolderInput {
    folder_id: String,
    expected_name: String,
    expected_parent_id: Option<String>,
    expected_updated_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoCreatedFolderReceipt {
    folder_id: String,
    expected_parent_scope: LibraryTreeScopeSnapshotInput,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecreateFolderSnapshotInput {
    id: String,
    name: String,
    parent_id: Option<String>,
    sort_mode: String,
    tree_rank: i64,
    created_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedoCreatedFolderInput {
    folder: RecreateFolderSnapshotInput,
    expected_parent_scope: LibraryTreeScopeSnapshotInput,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckedTrashDocumentVersion {
    document_id: String,
    expected_updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreTrashedDocumentsCheckedInput {
    documents: Vec<CheckedTrashDocumentVersion>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StoredCollection {
    id: String,
    name: String,
    source_kind: String,
    source_id: Option<String>,
    source_label: String,
    source_available: bool,
    sort_mode: String,
    ordered_document_ids: Vec<String>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCollectionInput {
    name: String,
    source_kind: String,
    source_value: String,
    #[serde(default)]
    ordered_document_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameCollectionInput {
    id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetCollectionSortModeInput {
    collection_id: String,
    sort_mode: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorderCollectionDocumentsInput {
    collection_id: String,
    ordered_document_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorderCollectionDocumentsReceipt {
    collection_id: String,
    document_count: usize,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AggregateSettings {
    capacity_limit: i64,
    active_folder_id: Option<String>,
    root_sort_mode: String,
    updated_at: i64,
}

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredAggregateFolder {
    id: String,
    parent_id: Option<String>,
    name: String,
    sort_mode: String,
    tree_rank: i64,
    direct_document_count: i64,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredAggregateMembership {
    document_id: String,
    folder_id: String,
    tree_rank: i64,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregateSnapshot {
    root_id: String,
    root_name: String,
    settings: AggregateSettings,
    folders: Vec<StoredAggregateFolder>,
    memberships: Vec<StoredAggregateMembership>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAggregateFolderInput {
    name: Option<String>,
    parent_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameAggregateFolderInput {
    id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetAggregateCapacityInput {
    capacity_limit: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetAggregateSortModeInput {
    folder_id: Option<String>,
    sort_mode: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorderAggregateDocumentsInput {
    folder_id: String,
    ordered_document_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveAggregateTreeItemInput {
    item: LibraryTreeItemInput,
    expected_source_parent_id: Option<String>,
    target_parent_id: Option<String>,
    ordered_items: Vec<LibraryTreeItemInput>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssignDocumentToAggregateInput {
    document_id: String,
    folder_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregateAssignmentReceipt {
    document_id: String,
    folder_id: String,
    previous_folder_id: Option<String>,
    created_folder: bool,
    changed: bool,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportBatchAssignmentReceipt {
    pub(crate) batch_id: String,
    pub(crate) aggregate_folder_id: String,
    pub(crate) aggregate_folder_name: String,
    pub(crate) reused: bool,
    pub(crate) started_at: i64,
    pub(crate) last_success_at: i64,
    pub(crate) reuse_expires_at: i64,
    pub(crate) assigned_document_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAggregateFolderReceipt {
    id: String,
    removed_folder_count: i64,
    removed_membership_count: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredDocumentRelation {
    id: String,
    from_document_id: String,
    to_document_id: String,
    relation_type: String,
    direction: String,
    related_document_id: String,
    related_title: String,
    related_status: String,
    created_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateDocumentRelationInput {
    from_document_id: String,
    to_document_id: String,
    relation_type: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FolderFlowViewState {
    folder_id: String,
    document_id: String,
    anchor_offset: f64,
    updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveFolderFlowViewStateInput {
    folder_id: String,
    document_id: String,
    anchor_offset: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteFolderReceipt {
    id: String,
    moved_document_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredDocument {
    pub(crate) id: String,
    draft_visible: bool,
    temporary_draft: bool,
    proposed_title: Option<String>,
    title: String,
    title_origin: String,
    title_locked: bool,
    body: String,
    folder_id: String,
    kind: String,
    type_locked: bool,
    series_name: String,
    series_locked: bool,
    tags: Vec<String>,
    status: String,
    created_at: i64,
    updated_at: i64,
    sequence: i64,
    tree_rank: i64,
    view_state: DocumentViewState,
    /// Passages of the body that are set aside in side drafts.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    passages: Vec<side_drafts::passages::Passage>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DocumentViewState {
    document_id: String,
    anchor: i64,
    head: i64,
    scroll_top: f64,
    updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDocumentViewStateInput {
    document_id: String,
    anchor: i64,
    head: i64,
    scroll_top: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyAiTitleInput {
    document_id: String,
    title: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyManualTitleInput {
    document_id: String,
    title: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManualOrganizationInput {
    document_id: String,
    document_type: String,
    type_locked: bool,
    series_name: String,
    series_locked: bool,
    tags: Vec<String>,
}

/// `base` is what the editing window had read: whatever was left as it was follows the stored document.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditManualOrganizationInput {
    #[serde(flatten)]
    edited: UpdateManualOrganizationInput,
    base: Option<UpdateManualOrganizationInput>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddManualTagsInput {
    document_id: String,
    tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyAiOrganizationInput {
    document_id: String,
    expected_updated_at: i64,
    expected_snapshot_token: String,
    document_type: Option<String>,
    series_name: Option<String>,
    tags: Vec<String>,
    #[serde(default)]
    ai_job_id: Option<String>,
    #[serde(default)]
    force: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiOrganizationPreparation {
    document: StoredDocument,
    snapshot_token: String,
}

#[derive(Debug, Serialize)]
struct AiOrganizationSnapshotTag {
    id: String,
    name: String,
    normalized_name: String,
    source: String,
    locked: bool,
    created_at: i64,
}

#[derive(Debug, Serialize)]
struct AiOrganizationSnapshot {
    id: String,
    title: String,
    title_origin: String,
    title_locked: bool,
    body_hash: String,
    folder_id: String,
    status: String,
    document_type: String,
    type_locked: bool,
    series_name: String,
    series_locked: bool,
    updated_at: i64,
    tags: Vec<AiOrganizationSnapshotTag>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationTagSnapshot {
    name: String,
    source: String,
    locked: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizationRevisionEntry {
    id: String,
    document_id: String,
    created_at: i64,
    reason: String,
    document_type: String,
    type_locked: bool,
    series_name: String,
    series_locked: bool,
    tags: Vec<OrganizationTagSnapshot>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredTag {
    id: String,
    name: String,
    aliases: Vec<String>,
    document_count: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeTagsInput {
    source_tag_id: String,
    target_tag_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameTagInput {
    tag_id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTagAliasInput {
    tag_id: String,
    alias: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagMergeRevisionEntry {
    id: String,
    created_at: i64,
    source_name: String,
    target_name: String,
    affected_document_count: i64,
    status: String,
    undone_at: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct TagLinkSnapshot {
    source: String,
    locked: bool,
    created_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TagMergeDocumentSnapshot {
    document_id: String,
    source_link: Option<TagLinkSnapshot>,
    target_link: Option<TagLinkSnapshot>,
    merged_link: TagLinkSnapshot,
    merged_updated_at: i64,
    #[serde(default = "default_organized_status")]
    status_before_merge: String,
}

fn default_organized_status() -> String {
    "organized".to_string()
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredTagAliasSnapshot {
    id: String,
    alias: String,
    normalized_alias: String,
    created_at: i64,
}

struct StoredTagMergeSnapshot {
    created_at: i64,
    source_tag_id: String,
    target_tag_id: String,
    source_name: String,
    source_normalized_name: String,
    source_created_at: i64,
    source_name_alias_id: Option<String>,
    source_name_alias_created_at: Option<i64>,
    aliases_json: String,
    links_json: String,
    affected_document_count: i64,
    status: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TrashFolderSnapshot {
    id: String,
    name: String,
}

#[derive(Clone, Debug)]
struct TrashOriginSnapshot {
    folder_id: String,
    status: String,
    sequence: i64,
    folder_path: Vec<TrashFolderSnapshot>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyAiPolishInput {
    document_id: String,
    expected_body: String,
    new_body: String,
    candidate_id: Option<String>,
    #[serde(default)]
    ai_job_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcknowledgePolishCandidateInput {
    document_id: String,
    candidate_id: String,
    #[serde(default)]
    ai_job_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePolishCandidateInput {
    id: String,
    document_id: String,
    original_body: String,
    original_text: String,
    revised_text: String,
    selection_start: i64,
    selection_end: i64,
    summary: String,
    confidence: f64,
    provider: String,
    model: String,
    polish_strength: String,
    elapsed_ms: i64,
    #[serde(default)]
    ai_job_id: Option<String>,
    #[serde(default)]
    ai_job_attempt_count: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReapplyPolishCandidateInput {
    candidate_id: String,
    new_body: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPolishCandidate {
    id: String,
    document_id: String,
    created_at: i64,
    status: String,
    original_body: String,
    original_text: String,
    revised_text: String,
    selection_start: i64,
    selection_end: i64,
    summary: String,
    confidence: f64,
    provider: String,
    model: String,
    polish_strength: String,
    elapsed_ms: i64,
    applied_body: Option<String>,
    resolved_at: Option<i64>,
    ai_job_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateDocumentInput {
    body: String,
    folder_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDocumentInput {
    id: String,
    body: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDocumentCheckedInput {
    id: String,
    body: String,
    expected_body: String,
    #[serde(default)]
    force: bool,
    /// Where this window's editor holds the passages set aside.
    #[serde(default)]
    passages: Vec<side_drafts::passages::Position>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveReceipt {
    passages: Vec<side_drafts::passages::Passage>,
    visibility_changed: bool,
    id: String,
    updated_at: i64,
    content_hash: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchReplaceDocumentInput {
    document_id: String,
    expected_body: String,
    new_body: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchReplaceDocumentsInput {
    documents: Vec<BatchReplaceDocumentInput>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchReplaceDocumentReceipt {
    document_id: String,
    updated_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchReplaceDocumentsReceipt {
    document_count: usize,
    documents: Vec<BatchReplaceDocumentReceipt>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentIdInput {
    id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreRevisionInput {
    document_id: String,
    revision_id: String,
    expected_body: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreTitleRevisionInput {
    document_id: String,
    revision_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOrganizationRevisionInput {
    document_id: String,
    revision_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionEntry {
    id: String,
    document_id: String,
    created_at: i64,
    reason: String,
    title: String,
    body: String,
    kind: String,
    folder_id: String,
    occurrences: Vec<RevisionOccurrence>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionOccurrence {
    id: String,
    created_at: i64,
    reason: String,
    title: String,
    kind: String,
    folder_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PermanentDeleteReceipt {
    document_id: String,
    deleted_asset_count: usize,
    retained_shared_asset_count: usize,
    asset_cleanup_warning: Option<String>,
}

#[derive(Clone)]
struct RevisionSnapshotRow {
    id: String,
    document_id: String,
    created_at: i64,
    reason: String,
    title: String,
    body: String,
    kind: String,
    folder_id: String,
    body_hash: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleRevisionEntry {
    id: String,
    document_id: String,
    created_at: i64,
    reason: String,
    title: String,
}

pub(crate) fn now_millis() -> Result<i64, String> {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("系统时间无效：{error}"))?;
    i64::try_from(duration.as_millis()).map_err(|_| "系统时间超出支持范围".to_string())
}

pub(crate) fn content_hash(body: &str) -> String {
    format!("{:x}", Sha256::digest(body.as_bytes()))
}

pub(crate) fn validate_ai_title(value: &str) -> Result<String, String> {
    let title = value.trim();
    // Chinese, Japanese and Korean take two places, so a title holds 40 of their characters or 80 Latin letters.
    let length: usize = title
        .chars()
        .map(|character| if character < '\u{1100}' { 1 } else { 2 })
        .sum();
    if length == 0 {
        return Err("标题不能为空".to_string());
    }
    if length > 80 {
        return Err("标题不能超过 40 个字符".to_string());
    }
    if title.chars().any(char::is_control) || title.contains(['\n', '\r']) {
        return Err("标题必须是单行文字".to_string());
    }
    Ok(title.to_string())
}

pub(crate) fn default_vault_path(app: &AppHandle) -> Result<PathBuf, String> {
    let documents = app
        .path()
        .document_dir()
        .map_err(|error| format!("无法定位文档目录：{error}"))?;
    let [chinese, english] = crate::language::DEFAULT_LIBRARY.map(|name| {
        documents
            .join("ThoughtRail")
            .join(format!("{name}.{VAULT_DIRECTORY_EXTENSION}"))
    });
    Ok(match (chinese.exists(), english.exists()) {
        (true, false) => chinese,
        (false, true) => english,
        _ => crate::language::pick(chinese, english),
    })
}

pub(crate) fn bound_vault_path(window: &WebviewWindow) -> Result<PathBuf, String> {
    window
        .app_handle()
        .state::<LibraryRegistry>()
        .library_root_for_window(window.label())
}

pub(crate) fn bound_library_id(window: &WebviewWindow) -> Result<String, String> {
    window
        .app_handle()
        .state::<LibraryRegistry>()
        .library_id_for_window(window.label())
}

const fn legacy_manifest_version() -> i64 {
    1
}

fn default_vault_name(vault_path: &Path) -> String {
    vault_path
        .file_stem()
        .and_then(|value| value.to_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(crate::language::name(crate::language::DEFAULT_LIBRARY))
        .chars()
        .take(MAX_VAULT_NAME_CHARACTERS)
        .collect()
}

pub(crate) fn validate_vault_name(value: &str) -> Result<String, String> {
    let name = value.trim();
    if name.is_empty() {
        return Err("想法库名称不能为空".to_string());
    }
    if name.chars().count() > MAX_VAULT_NAME_CHARACTERS {
        return Err(format!(
            "想法库名称不能超过 {MAX_VAULT_NAME_CHARACTERS} 个字符"
        ));
    }
    if name.chars().any(char::is_control) {
        return Err("想法库名称不能包含控制字符".to_string());
    }
    Ok(name.to_string())
}

pub(crate) fn rename_vault_manifest_at(
    vault_path: &Path,
    expected_library_id: &str,
    expected_current_name: &str,
    new_name: &str,
) -> Result<bool, String> {
    Uuid::parse_str(expected_library_id).map_err(|_| "预期想法库 UUID 无效".to_string())?;
    let expected_current_name = validate_vault_name(expected_current_name)?;
    let new_name = validate_vault_name(new_name)?;
    let manifest_path = vault_path.join("manifest.json");
    let text = fs::read_to_string(&manifest_path)
        .map_err(|error| format!("无法读取想法库清单：{error}"))?;
    let manifest: VaultManifest =
        serde_json::from_str(&text).map_err(|error| format!("想法库清单损坏：{error}"))?;
    let (mut manifest, requires_normalization) = normalize_manifest(vault_path, manifest)?;
    if requires_normalization {
        return Err("想法库清单需要先完成升级，不能在改名事务中隐式修改".to_string());
    }
    if manifest.vault_id != expected_library_id {
        return Err("想法库清单 UUID 与当前窗口绑定不一致".to_string());
    }
    if manifest.name != expected_current_name {
        return Err("想法库名称已被其他窗口或外部程序修改".to_string());
    }
    if manifest.name == new_name {
        return Ok(false);
    }
    manifest.name = new_name.clone();
    persist_manifest(vault_path, &manifest)?;

    let verification_result = (|| -> Result<(), String> {
        let verification = fs::read_to_string(&manifest_path)
            .map_err(|error| format!("想法库清单已提交，但无法重新读取验证：{error}"))?;
        let verification: VaultManifest = serde_json::from_str(&verification)
            .map_err(|error| format!("想法库清单已提交，但重新读取时发现损坏：{error}"))?;
        if verification.vault_id != expected_library_id || verification.name != new_name {
            return Err("想法库清单改名后的身份验证失败".to_string());
        }
        Ok(())
    })();
    if let Err(error) = verification_result {
        manifest.name = expected_current_name;
        if let Err(rollback_error) = persist_manifest(vault_path, &manifest) {
            return Err(format!("{error}；同时无法恢复旧清单名称：{rollback_error}"));
        }
        return Err(format!("{error}；已恢复旧清单名称"));
    }
    Ok(true)
}

fn normalize_manifest(
    vault_path: &Path,
    mut manifest: VaultManifest,
) -> Result<(VaultManifest, bool), String> {
    if manifest.format != "ThoughtRailIdeaVault" {
        return Err("目标目录不是 ThoughtRail 想法库".to_string());
    }
    if manifest.manifest_version < 1 {
        return Err("想法库清单版本无效".to_string());
    }
    if manifest.manifest_version > MANIFEST_VERSION {
        return Err(format!(
            "想法库清单版本 {} 高于当前应用支持的 {}",
            manifest.manifest_version, MANIFEST_VERSION
        ));
    }
    if manifest.schema_version > SCHEMA_VERSION {
        return Err(format!(
            "想法库数据库版本 {} 高于当前应用支持的 {}",
            manifest.schema_version, SCHEMA_VERSION
        ));
    }
    Uuid::parse_str(&manifest.vault_id).map_err(|_| "想法库清单中的库 UUID 无效".to_string())?;

    let mut changed = false;
    if manifest.name.trim().is_empty() {
        if manifest.manifest_version >= 2 {
            return Err("想法库清单中的库名称无效".to_string());
        }
        manifest.name = default_vault_name(vault_path);
        changed = true;
    } else {
        let normalized_name = validate_vault_name(&manifest.name)?;
        if normalized_name != manifest.name {
            manifest.name = normalized_name;
            changed = true;
        }
    }
    if manifest.manifest_version < MANIFEST_VERSION {
        manifest.manifest_version = MANIFEST_VERSION;
        changed = true;
    }
    Ok((manifest, changed))
}

fn persist_manifest(vault_path: &Path, manifest: &VaultManifest) -> Result<(), String> {
    let manifest_path = vault_path.join("manifest.json");
    let serialized = serde_json::to_string_pretty(manifest)
        .map_err(|error| format!("无法生成想法库清单：{error}"))?;
    let mut temporary = NamedTempFile::new_in(vault_path)
        .map_err(|error| format!("无法创建想法库清单临时文件：{error}"))?;
    temporary
        .write_all(serialized.as_bytes())
        .map_err(|error| format!("无法写入想法库清单：{error}"))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| format!("无法同步想法库清单：{error}"))?;
    temporary
        .persist(&manifest_path)
        .map_err(|error| format!("无法提交想法库清单：{}", error.error))?;
    Ok(())
}

fn load_or_create_manifest(vault_path: &Path) -> Result<(VaultManifest, bool), String> {
    let manifest_path = vault_path.join("manifest.json");
    if manifest_path.exists() {
        let text = fs::read_to_string(&manifest_path)
            .map_err(|error| format!("无法读取想法库清单：{error}"))?;
        let manifest: VaultManifest =
            serde_json::from_str(&text).map_err(|error| format!("想法库清单损坏：{error}"))?;
        return normalize_manifest(vault_path, manifest);
    }

    let manifest = VaultManifest {
        format: "ThoughtRailIdeaVault".to_string(),
        manifest_version: MANIFEST_VERSION,
        schema_version: SCHEMA_VERSION,
        vault_id: Uuid::now_v7().to_string(),
        name: default_vault_name(vault_path),
        created_at: now_millis()?,
        minimum_app_version: "0.0.1".to_string(),
    };
    persist_manifest(vault_path, &manifest)?;
    Ok((manifest, false))
}

fn new_vault_manifest(library_id: &str, name: &str) -> Result<VaultManifest, String> {
    Uuid::parse_str(library_id).map_err(|_| "新想法库 UUID 无效".to_string())?;
    Ok(VaultManifest {
        format: "ThoughtRailIdeaVault".to_string(),
        manifest_version: MANIFEST_VERSION,
        schema_version: SCHEMA_VERSION,
        vault_id: library_id.to_string(),
        name: validate_vault_name(name)?,
        created_at: now_millis()?,
        minimum_app_version: "0.0.1".to_string(),
    })
}

fn ensure_existing_empty_directory(path: &Path) -> Result<(), String> {
    if !path.is_dir() {
        return Err("新想法库目标必须是已经存在的空文件夹".to_string());
    }
    let mut entries = fs::read_dir(path).map_err(|error| format!("无法检查目标文件夹：{error}"))?;
    match entries.next() {
        None => Ok(()),
        Some(Ok(_)) => Err("新想法库只能创建在空文件夹中".to_string()),
        Some(Err(error)) => Err(format!("无法检查目标文件夹内容：{error}")),
    }
}

#[track_caller]
pub(crate) fn open_database(
    vault_path: &Path,
) -> Result<crate::diagnostics::DatabaseConnection, String> {
    let result =
        crate::diagnostics::open_tracked(vault_path, std::panic::Location::caller(), || {
            crate::diagnostics::measure("database.open", || open_database_inner(vault_path))
        });
    if result.is_err() {
        invalidate_vault_readiness(vault_path);
    }
    result
}

fn open_database_inner(vault_path: &Path) -> Result<Connection, String> {
    use crate::diagnostics::sql;
    let connection = sql("database.connect", || {
        Connection::open(vault_path.join("vault.sqlite3"))
    })
    .map_err(|e| format!("无法打开想法库数据库：{e}"))?;
    sql("database.busy_timeout", || {
        connection.busy_timeout(std::time::Duration::from_secs(5))
    })
    .map_err(|e| format!("无法设置数据库等待时间：{e}"))?;
    sql("database.foreign_keys", || {
        connection.execute_batch("PRAGMA foreign_keys = ON;")
    })
    .map_err(|e| format!("无法启用数据库可靠性设置：{e}"))?;
    // Keep the existing WAL/FULL policy. Timings identify the actual failing pragma.
    let journal_mode: String = sql("database.journal_probe", || {
        connection.query_row("PRAGMA journal_mode;", [], |row| row.get(0))
    })
    .map_err(|e| format!("无法启用数据库可靠性设置：{e}"))?;
    if !journal_mode.eq_ignore_ascii_case("wal") {
        let mode: String = sql("database.enable_wal", || {
            connection.query_row("PRAGMA journal_mode = WAL;", [], |row| row.get(0))
        })
        .map_err(|e| format!("无法启用数据库可靠性设置：{e}"))?;
        if !mode.eq_ignore_ascii_case("wal") {
            return Err(format!(
                "无法启用数据库可靠性设置：数据库拒绝 WAL 模式（当前为 {mode}）"
            ));
        }
    }
    sql("database.synchronous_full", || {
        connection.execute_batch("PRAGMA synchronous = FULL;")
    })
    .map_err(|e| format!("无法启用数据库可靠性设置：{e}"))?;
    Ok(connection)
}

fn apply_migrations(connection: &mut Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_migrations (\
                version INTEGER PRIMARY KEY,\
                applied_at INTEGER NOT NULL\
            );",
        )
        .map_err(|error| {
            crate::diagnostics::sqlite_error("apply_migrations", &error);
            format!("无法初始化迁移记录：{error}")
        })?;

    let current_version: i64 = connection
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .map_err(|error| {
            crate::diagnostics::sqlite_error("apply_migrations", &error);
            format!("无法读取数据库版本：{error}")
        })?;

    if current_version > SCHEMA_VERSION {
        return Err(format!(
            "想法库版本 {current_version} 高于当前应用支持的 {SCHEMA_VERSION}"
        ));
    }

    if current_version < 1 {
        run_migration(connection, 1, MIGRATION_1)?;
    }
    if current_version < 2 {
        run_migration(connection, 2, MIGRATION_2)?;
    }
    if current_version < 3 {
        run_migration(connection, 3, MIGRATION_3)?;
    }
    if current_version < 4 {
        run_migration(connection, 4, MIGRATION_4)?;
    }
    if current_version < 5 {
        run_migration(connection, 5, MIGRATION_5)?;
    }
    if current_version < 6 {
        run_migration(connection, 6, MIGRATION_6)?;
    }
    if current_version < 7 {
        run_migration(connection, 7, MIGRATION_7)?;
    }
    if current_version < 8 {
        run_migration(connection, 8, MIGRATION_8)?;
    }
    if current_version < 9 {
        run_migration(connection, 9, MIGRATION_9)?;
    }
    if current_version < 10 {
        run_migration(connection, 10, MIGRATION_10)?;
    }
    if current_version < 11 {
        run_migration(connection, 11, MIGRATION_11)?;
    }
    if current_version < 12 {
        run_revision_grouping_migration(connection)?;
    }
    if current_version < 13 {
        run_migration(connection, 13, MIGRATION_13)?;
    }
    if current_version < 14 {
        run_migration(connection, 14, MIGRATION_14)?;
    }
    if current_version < 15 {
        run_migration(connection, 15, MIGRATION_15)?;
    }
    if current_version < 16 {
        run_migration(connection, 16, MIGRATION_16)?;
    }
    if current_version < 17 {
        run_migration(connection, 17, MIGRATION_17)?;
    }
    if current_version < 18 {
        run_migration(connection, 18, MIGRATION_18)?;
    }
    if current_version < 19 {
        run_migration(connection, 19, MIGRATION_19)?;
    }
    if current_version < 20 {
        run_required_aggregate_membership_migration(connection)?;
    }
    if current_version < 21 {
        run_migration(connection, 21, MIGRATION_21)?;
    }
    if current_version < 22 {
        run_migration(connection, 22, MIGRATION_22)?;
    }
    if current_version < 23 {
        run_migration(connection, 23, draft_lifecycle::MIGRATION_23)?;
    }
    if current_version < 24 {
        run_migration(connection, 24, crate::file_snapshot::MIGRATION_24)?;
    }
    if current_version < 25 {
        run_migration(connection, 25, folder_creation::MIGRATION_25)?;
    }
    if current_version < 26 {
        run_migration(connection, 26, crate::semantic_search::MIGRATION_26)?;
    }
    if current_version < 27 {
        run_migration(connection, 27, crate::file_snapshot::MIGRATION_27)?;
    }
    if current_version < 28 {
        run_migration(connection, 28, organization::MIGRATION_28)?;
    }
    if current_version < 29 {
        run_migration(connection, 29, folder_documents::MIGRATION)?;
    }
    if current_version < 30 {
        run_migration(connection, 30, draft_lifecycle::NUMBER_MIGRATION)?;
    }
    if current_version < 31 {
        run_migration(connection, 31, side_drafts::MIGRATION)?;
    }
    if current_version < 32 {
        run_migration(connection, 32, crate::paragraph_refs::MIGRATION)?;
    }
    if current_version < 33 {
        run_migration(connection, 33, crate::privacy::MIGRATION)?;
    }
    if current_version < 34 {
        run_migration(connection, 34, crate::settings_transfer::MIGRATION)?;
    }
    if current_version < 35 {
        run_migration(connection, 35, draft_lifecycle::NAMED_DRAFT_MIGRATION)?;
    }
    if current_version < 36 {
        run_migration(connection, 36, side_drafts::history::MIGRATION)?;
    }
    if current_version < 37 {
        run_migration(connection, 37, side_drafts::archive::MIGRATION)?;
    }
    if current_version < 38 {
        run_migration(connection, 38, side_drafts::passages::MIGRATION)?;
    }
    Ok(())
}

fn installed_schema_version(connection: &Connection) -> Result<i64, String> {
    let ledger_exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master \
             WHERE type = 'table' AND name = 'schema_migrations')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| {
            crate::diagnostics::sqlite_error("database.sqlite", &error);
            format!("无法检查数据库迁移记录：{error}")
        })?;
    if !ledger_exists {
        return Ok(0);
    }
    connection
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .map_err(|error| {
            crate::diagnostics::sqlite_error("installed_schema_version", &error);
            format!("无法读取数据库版本：{error}")
        })
}

fn run_migration(connection: &mut Connection, version: i64, sql: &str) -> Result<(), String> {
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始数据库迁移：{error}"))?;
    transaction
        .execute_batch(sql)
        .map_err(|error| format!("数据库迁移 {version} 失败：{error}"))?;
    transaction
        .execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![version, now_millis()?],
        )
        .map_err(|error| format!("无法记录数据库迁移 {version}：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交数据库迁移 {version}：{error}"))
}

fn run_revision_grouping_migration(connection: &mut Connection) -> Result<(), String> {
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始数据库迁移 12：{error}"))?;
    transaction
        .execute_batch(MIGRATION_12)
        .map_err(|error| format!("数据库迁移 12 失败：{error}"))?;
    let revisions = {
        let mut statement = transaction
            .prepare("SELECT id, body FROM revisions")
            .map_err(|error| format!("无法准备正文历史哈希迁移：{error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| format!("无法读取待迁移正文历史：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析待迁移正文历史：{error}"))?;
        rows
    };
    for (revision_id, body) in revisions {
        transaction
            .execute(
                "UPDATE revisions SET body_hash = ?1 WHERE id = ?2",
                params![content_hash(&body), revision_id],
            )
            .map_err(|error| format!("无法写入正文历史内容哈希：{error}"))?;
    }
    transaction
        .execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (12, ?1)",
            [now_millis()?],
        )
        .map_err(|error| format!("无法记录数据库迁移 12：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交数据库迁移 12：{error}"))
}

fn run_required_aggregate_membership_migration(connection: &mut Connection) -> Result<(), String> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始数据库迁移 20：{error}"))?;
    transaction
        .execute(
            "UPDATE documents SET folder_id = 'inbox', \
                status = CASE WHEN status = 'organized' THEN 'inbox' ELSE status END \
             WHERE folder_id IS NULL",
            [],
        )
        .map_err(|error| format!("无法补齐文档的未整理归属：{error}"))?;
    let missing_document_ids = {
        let mut statement = transaction
            .prepare(
                "SELECT document.id FROM documents document \
                 LEFT JOIN aggregate_memberships membership \
                    ON membership.document_id = document.id \
                 WHERE membership.document_id IS NULL \
                 ORDER BY document.created_at, document.id",
            )
            .map_err(|error| format!("无法准备总集归属迁移：{error}"))?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| format!("无法读取待补齐总集归属的文档：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析待补齐总集归属的文档：{error}"))?;
        rows
    };
    assign_documents_to_fresh_aggregate_folders(
        &transaction,
        &missing_document_ids,
        now_millis()?,
    )?;
    transaction
        .execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (20, ?1)",
            [now_millis()?],
        )
        .map_err(|error| format!("无法记录数据库迁移 20：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交数据库迁移 20：{error}"))
}

pub(crate) fn initialize_vault_at(vault_path: &Path) -> Result<VaultInfo, String> {
    crate::diagnostics::library(vault_path);
    crate::diagnostics::measure("library.initialize", || readiness::initialize(vault_path))
}

fn initialize_vault_inner(vault_path: &Path) -> Result<VaultInfo, String> {
    crate::diagnostics::measure("library.directories", || {
        fs::create_dir_all(vault_path.join("assets"))
            .map_err(|error| format!("无法创建资源目录：{error}"))?;
        fs::create_dir_all(vault_path.join("backups"))
            .map_err(|error| format!("无法创建备份目录：{error}"))?;
        fs::create_dir_all(vault_path.join("logs"))
            .map_err(|error| format!("无法创建日志目录：{error}"))?;
        Ok(())
    })?;
    let (mut manifest, mut manifest_changed) =
        crate::diagnostics::measure("library.manifest", || load_or_create_manifest(vault_path))?;

    let database_path = vault_path.join("vault.sqlite3");
    if database_path.is_file() {
        let (source, installed_version) =
            crate::diagnostics::measure("library.schema_probe", || {
                let source = crate::diagnostics::open_file(
                    &database_path,
                    Some(vault_path),
                    "working_preflight",
                    std::panic::Location::caller(),
                    || {
                        crate::diagnostics::sql("library.preflight_connect", || {
                            Connection::open(&database_path)
                        })
                        .map_err(|e| format!("无法打开迁移前数据库：{e}"))
                    },
                )?;
                crate::diagnostics::sql("library.preflight_timeout", || {
                    source.busy_timeout(std::time::Duration::from_secs(5))
                })
                .map_err(|e| format!("无法设置迁移前数据库等待时间：{e}"))?;
                let version = installed_schema_version(&source)?;
                Ok((source, version))
            })?;
        if installed_version > SCHEMA_VERSION {
            return Err(format!(
                "想法库版本 {installed_version} 高于当前应用支持的 {SCHEMA_VERSION}"
            ));
        }
        if installed_version > 0 && installed_version < SCHEMA_VERSION {
            crate::diagnostics::measure("library.migration_backup", || {
                crate::backup::create_migration_backup_at(
                    vault_path,
                    &source,
                    installed_version,
                    SCHEMA_VERSION,
                )
            })?;
        }
    }

    let mut connection = open_database(vault_path)?;
    crate::diagnostics::measure("library.migrations", || apply_migrations(&mut connection))?;
    crate::diagnostics::measure("library.draft_protection", || {
        crate::window_sessions::adopt_drafts(
            &connection,
            vault_path,
            &manifest.vault_id,
            draft_lifecycle::session_id(),
        )?;
        draft_lifecycle::protect_abandoned_sessions(&connection)
    })?;
    crate::diagnostics::measure("library.trash_backfill", || {
        backfill_trash_origin_paths(&mut connection)
    })?;
    if manifest.schema_version != SCHEMA_VERSION {
        manifest.schema_version = SCHEMA_VERSION;
        manifest_changed = true;
    }
    if manifest_changed {
        persist_manifest(vault_path, &manifest)?;
    }
    let document_count = crate::diagnostics::sql("library.document_count", || {
        connection.query_row(
            "SELECT COUNT(*) FROM public_documents WHERE status != 'trashed' AND draft_visible = 1",
            [],
            |row| row.get(0),
        )
    })
    .map_err(|error| format!("无法统计文档：{error}"))?;

    Ok(VaultInfo {
        path: vault_path.to_string_lossy().into_owned(),
        manifest_version: manifest.manifest_version,
        schema_version: SCHEMA_VERSION,
        vault_id: manifest.vault_id,
        name: manifest.name,
        document_count,
    })
}

pub(crate) fn create_vault_at_empty_path(
    vault_path: &Path,
    library_id: &str,
    name: &str,
) -> Result<VaultInfo, String> {
    ensure_existing_empty_directory(vault_path)?;
    let manifest = new_vault_manifest(library_id, name)?;
    let parent = vault_path
        .parent()
        .ok_or_else(|| "新想法库目标没有有效父目录".to_string())?;
    let staging = tempfile::Builder::new()
        .prefix(".thoughtrail-create-")
        .tempdir_in(parent)
        .map_err(|error| format!("无法创建新想法库暂存目录：{error}"))?;
    persist_manifest(staging.path(), &manifest)?;
    let staged = initialize_vault_at(staging.path())?;
    if staged.vault_id != manifest.vault_id || staged.name != manifest.name {
        return Err("新想法库暂存身份发生变化".to_string());
    }

    ensure_existing_empty_directory(vault_path)?;
    publish_staged_vault_into_existing_directory(staging.path(), vault_path)?;
    let published = initialize_vault_at(vault_path)?;
    if published.vault_id != manifest.vault_id || published.name != manifest.name {
        return Err("发布后的新想法库身份与创建请求不一致".to_string());
    }
    Ok(published)
}

fn publish_staged_vault_into_existing_directory(
    staging_path: &Path,
    vault_path: &Path,
) -> Result<(), String> {
    let mut entries = fs::read_dir(staging_path)
        .map_err(|error| format!("无法读取新想法库暂存目录：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法读取新想法库暂存内容：{error}"))?;
    // The manifest is the public commit marker. Move it last so an interrupted
    // publication is never mistaken for a complete, openable library.
    entries.sort_by_key(|entry| entry.file_name() == std::ffi::OsStr::new("manifest.json"));

    let mut moved = Vec::with_capacity(entries.len());
    for entry in entries {
        let source = entry.path();
        let destination = vault_path.join(entry.file_name());
        if let Err(error) = fs::rename(&source, &destination) {
            let mut rollback_errors = Vec::new();
            for (published, original) in moved.into_iter().rev() {
                if let Err(rollback_error) = fs::rename(&published, &original) {
                    rollback_errors.push(rollback_error.to_string());
                }
            }
            return if rollback_errors.is_empty() {
                Err(format!("无法发布新想法库：{error}"))
            } else {
                Err(format!(
                    "无法发布新想法库：{error}；同时无法完整回滚暂存内容：{}",
                    rollback_errors.join("；")
                ))
            };
        }
        moved.push((destination, source));
    }
    Ok(())
}

pub(crate) fn inspect_existing_vault_at(
    vault_path: &Path,
) -> Result<ExistingVaultIdentity, String> {
    if !vault_path.is_dir() {
        return Err("想法库路径不存在或不是文件夹".to_string());
    }
    let manifest_path = vault_path.join("manifest.json");
    if !manifest_path.is_file() {
        return Err("目标文件夹缺少 ThoughtRail manifest.json；不会自动创建空库".to_string());
    }
    let text = fs::read_to_string(&manifest_path)
        .map_err(|error| format!("无法读取想法库清单：{error}"))?;
    let manifest: VaultManifest =
        serde_json::from_str(&text).map_err(|error| format!("想法库清单损坏：{error}"))?;
    let (manifest, manifest_requires_upgrade) = normalize_manifest(vault_path, manifest)?;
    let database_path = vault_path.join("vault.sqlite3");
    if !database_path.is_file() {
        return Err("目标文件夹缺少想法库数据库；不会自动创建空库".to_string());
    }
    let connection = crate::diagnostics::open_file(
        &database_path,
        Some(vault_path),
        "working_readonly_inspection",
        std::panic::Location::caller(),
        || {
            crate::diagnostics::sql("library.inspect_connect", || {
                Connection::open_with_flags(
                    &database_path,
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                )
            })
            .map_err(|error| format!("无法只读检查想法库数据库：{error}"))
        },
    )?;
    let installed_version = installed_schema_version(&connection)?;
    if installed_version > SCHEMA_VERSION {
        return Err(format!(
            "想法库版本 {installed_version} 高于当前应用支持的 {SCHEMA_VERSION}"
        ));
    }
    let canonical_root =
        fs::canonicalize(vault_path).map_err(|error| format!("无法解析想法库规范路径：{error}"))?;
    Ok(ExistingVaultIdentity {
        library_id: manifest.vault_id,
        name: manifest.name,
        canonical_root,
        requires_upgrade: manifest_requires_upgrade
            || installed_version < SCHEMA_VERSION
            || manifest.schema_version != SCHEMA_VERSION,
    })
}

fn stored_document_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredDocument> {
    let id: String = row.get(0)?;
    Ok(StoredDocument {
        id: id.clone(),
        title: row.get(1)?,
        body: row.get(2)?,
        folder_id: row.get(3)?,
        kind: row.get(4)?,
        title_origin: row.get(9)?,
        title_locked: row.get(10)?,
        type_locked: row.get(11)?,
        series_name: row.get(12)?,
        series_locked: row.get(13)?,
        tags: Vec::new(),
        status: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        sequence: row.get(8)?,
        tree_rank: row.get(18)?,
        draft_visible: row.get(19)?,
        temporary_draft: row.get(20)?,
        proposed_title: row.get(21)?,
        view_state: DocumentViewState {
            document_id: id,
            anchor: row.get(14)?,
            head: row.get(15)?,
            scroll_top: row.get(16)?,
            updated_at: row.get(17)?,
        },
        passages: Vec::new(),
    })
}

fn attach_side_passages(
    connection: &Connection,
    documents: &mut [StoredDocument],
) -> Result<(), String> {
    if let [document] = documents {
        document.passages =
            side_drafts::passages::of_document(connection, &document.id, &document.body)?;
        return Ok(());
    }
    let mut passages = side_drafts::passages::of_documents(
        connection,
        documents
            .iter()
            .map(|document| (document.id.as_str(), document.body.as_str())),
    )?;
    for document in documents {
        document.passages = passages.remove(&document.id).unwrap_or_default();
    }
    Ok(())
}

fn attach_document_tags(
    connection: &Connection,
    documents: &mut [StoredDocument],
) -> Result<(), String> {
    if documents.is_empty() {
        return Ok(());
    }
    let mut tags_by_document: HashMap<String, Vec<String>> = HashMap::new();
    let mut statement = connection
        .prepare(
            "SELECT dt.document_id, t.name FROM document_tags dt \
             JOIN tags t ON t.id = dt.tag_id WHERE dt.document_id IN (SELECT id FROM public_documents) ORDER BY t.name COLLATE NOCASE, t.id",
        )
        .map_err(|error| format!("无法准备文档标签查询：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| format!("无法读取文档标签：{error}"))?;
    for row in rows {
        let (document_id, tag_name) = row.map_err(|error| format!("无法解析文档标签：{error}"))?;
        tags_by_document
            .entry(document_id)
            .or_default()
            .push(tag_name);
    }
    for document in documents {
        document.tags = tags_by_document.remove(&document.id).unwrap_or_default();
    }
    Ok(())
}

pub(crate) fn get_document(
    connection: &Connection,
    document_id: &str,
) -> Result<StoredDocument, String> {
    let document = connection
        .query_row(
            "SELECT d.id, d.title, d.body, COALESCE(d.folder_id, 'inbox'), d.document_type, d.status, d.created_at, d.updated_at, d.sequence, \
                    d.title_origin, d.title_locked, d.type_locked, d.series_name, d.series_locked, \
                    COALESCE(v.anchor, 0), COALESCE(v.head, 0), COALESCE(v.scroll_top, 0), COALESCE(v.updated_at, 0), d.tree_rank, d.draft_visible, (d.blank_draft_recyclable = 1 AND d.draft_closed = 0), CASE WHEN d.title_origin='temporary' AND d.title_locked=0 AND d.proposed_body_hash=d.content_hash THEN d.proposed_title END \
             FROM public_documents d LEFT JOIN document_view_states v ON v.document_id = d.id WHERE d.id = ?1",
            [document_id],
            stored_document_from_row,
        )
        .optional()
        .map_err(|error| { crate::diagnostics::sqlite_error("get_document", &error); format!("无法读取文档：{error}") })?
        .ok_or_else(|| "文档不存在".to_string())?;
    let mut documents = vec![document];
    attach_document_tags(connection, &mut documents)?;
    attach_side_passages(connection, &mut documents)?;
    Ok(documents.remove(0))
}

fn list_documents_at(vault_path: &Path) -> Result<Vec<StoredDocument>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut statement = connection
        .prepare(
            "SELECT d.id, d.title, d.body, COALESCE(d.folder_id, 'inbox'), d.document_type, d.status, d.created_at, d.updated_at, d.sequence, \
                    d.title_origin, d.title_locked, d.type_locked, d.series_name, d.series_locked, \
                    COALESCE(v.anchor, 0), COALESCE(v.head, 0), COALESCE(v.scroll_top, 0), COALESCE(v.updated_at, 0), d.tree_rank, d.draft_visible, (d.blank_draft_recyclable = 1 AND d.draft_closed = 0), CASE WHEN d.title_origin='temporary' AND d.title_locked=0 AND d.proposed_body_hash=d.content_hash THEN d.proposed_title END \
             FROM public_documents d LEFT JOIN document_view_states v ON v.document_id = d.id \
             WHERE d.status != 'trashed' ORDER BY d.updated_at DESC, d.id DESC",
        )
        .map_err(|error| { crate::diagnostics::sqlite_error("list_documents_at", &error); format!("无法准备文档查询：{error}") })?;
    let rows = statement
        .query_map([], stored_document_from_row)
        .map_err(|error| {
            crate::diagnostics::sqlite_error("list_documents_at", &error);
            format!("无法读取文档：{error}")
        })?;
    let mut documents = rows.collect::<Result<Vec<_>, _>>().map_err(|error| {
        crate::diagnostics::sqlite_error("list_documents_at", &error);
        format!("无法解析文档：{error}")
    })?;
    drop(statement);
    attach_document_tags(&connection, &mut documents)?;
    attach_side_passages(&connection, &mut documents)?;
    Ok(documents)
}

fn get_active_document_at(vault_path: &Path, document_id: &str) -> Result<StoredDocument, String> {
    crate::diagnostics::document(document_id);
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let document = get_document(&connection, document_id)?;
    if document.status == "trashed" {
        return Err("文档不在当前列表".to_string());
    }
    crate::diagnostics::document_result("document.read", "read_result", document.updated_at);
    Ok(document)
}

fn validate_folder_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("文件夹名称不能为空".to_string());
    }
    if trimmed.chars().count() > 80 {
        return Err("文件夹名称不能超过 80 个字符".to_string());
    }
    Ok(trimmed.to_string())
}

fn stored_folder_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredFolder> {
    Ok(StoredFolder {
        id: row.get(0)?,
        parent_id: row.get(1)?,
        name: row.get(2)?,
        rank: row.get(3)?,
        sort_mode: row.get(4)?,
        tree_rank: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn list_folders_at(vault_path: &Path) -> Result<Vec<StoredFolder>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut statement = connection
        .prepare(
            "SELECT id, parent_id, name, rank, sort_mode, tree_rank, created_at, updated_at \
                  FROM folders ORDER BY tree_rank, rank, name, id",
        )
        .map_err(|error| format!("无法准备文件夹查询：{error}"))?;
    let rows = statement
        .query_map([], stored_folder_from_row)
        .map_err(|error| format!("无法读取文件夹：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析文件夹：{error}"))
}

fn capture_folder_path(
    transaction: &Transaction<'_>,
    folder_id: &str,
) -> Result<Vec<TrashFolderSnapshot>, String> {
    if folder_id == "inbox" {
        return Ok(Vec::new());
    }
    let mut reversed_path = Vec::new();
    let mut current_id = Some(folder_id.to_string());
    let mut visited = HashSet::new();
    while let Some(id) = current_id {
        if id == "inbox" {
            break;
        }
        if !visited.insert(id.clone()) {
            return Err("文件夹层级存在循环，无法保存回收位置".to_string());
        }
        let folder: Option<(Option<String>, String)> = transaction
            .query_row(
                "SELECT parent_id, name FROM folders WHERE id = ?1",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("无法读取回收位置文件夹：{error}"))?;
        let Some((parent_id, name)) = folder else {
            return Err("原文件夹不存在，无法保存完整回收位置".to_string());
        };
        reversed_path.push(TrashFolderSnapshot { id, name });
        current_id = parent_id;
    }
    reversed_path.reverse();
    Ok(reversed_path)
}

fn backfill_trash_origin_paths(connection: &mut Connection) -> Result<(), String> {
    let missing_paths = {
        let mut statement = connection
            .prepare(
                "SELECT document_id, folder_id FROM document_trash_origins \
                 WHERE folder_id != 'inbox' AND folder_path_json = '[]'",
            )
            .map_err(|error| {
                crate::diagnostics::sqlite_error("backfill_trash_origin_paths", &error);
                format!("无法准备回收位置补全：{error}")
            })?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| {
                crate::diagnostics::sqlite_error("backfill_trash_origin_paths", &error);
                format!("无法读取待补全回收位置：{error}")
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| {
                crate::diagnostics::sqlite_error("backfill_trash_origin_paths", &error);
                format!("无法解析待补全回收位置：{error}")
            })?;
        rows
    };
    if missing_paths.is_empty() {
        return Ok(());
    }
    let transaction = connection.transaction().map_err(|error| {
        crate::diagnostics::sqlite_error("backfill_trash_origin_paths", &error);
        format!("无法开始回收位置补全事务：{error}")
    })?;
    for (document_id, folder_id) in missing_paths {
        let folder_path = capture_folder_path(&transaction, &folder_id)?;
        let path_json = serde_json::to_string(&folder_path)
            .map_err(|error| format!("无法编码回收位置路径：{error}"))?;
        transaction
            .execute(
                "UPDATE document_trash_origins SET folder_path_json = ?1 WHERE document_id = ?2",
                params![path_json, document_id],
            )
            .map_err(|error| {
                crate::diagnostics::sqlite_error("backfill_trash_origin_paths", &error);
                format!("无法补全回收位置路径：{error}")
            })?;
    }
    transaction.commit().map_err(|error| {
        crate::diagnostics::sqlite_error("backfill_trash_origin_paths", &error);
        format!("无法提交回收位置补全：{error}")
    })
}

fn preserve_trashed_folder_origins_before_delete(
    transaction: &Transaction<'_>,
    folder_id: &str,
    timestamp: i64,
) -> Result<(), String> {
    let folder_path = capture_folder_path(transaction, folder_id)?;
    let path_json = serde_json::to_string(&folder_path)
        .map_err(|error| format!("无法编码待删除文件夹路径：{error}"))?;
    transaction
        .execute(
            "UPDATE document_trash_origins SET folder_path_json = ?1 \
             WHERE folder_id = ?2 AND folder_path_json = '[]'",
            params![path_json, folder_id],
        )
        .map_err(|error| format!("无法补全待删除文件夹回收位置：{error}"))?;
    transaction
        .execute(
            "INSERT OR IGNORE INTO document_trash_origins (document_id, folder_id, status, \
             sequence, folder_path_json, created_at) \
             SELECT id, ?1, 'organized', sequence, ?2, COALESCE(trashed_at, ?3) \
             FROM documents WHERE folder_id = ?1 AND status = 'trashed'",
            params![folder_id, path_json, timestamp],
        )
        .map_err(|error| format!("无法保存待删除文件夹回收位置：{error}"))?;
    Ok(())
}

fn load_trash_origin(
    transaction: &Transaction<'_>,
    document_id: &str,
) -> Result<TrashOriginSnapshot, String> {
    let stored: Option<(String, String, i64, String)> = transaction
        .query_row(
            "SELECT folder_id, status, sequence, folder_path_json \
             FROM document_trash_origins WHERE document_id = ?1",
            [document_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取回收位置：{error}"))?;
    if let Some((folder_id, status, sequence, path_json)) = stored {
        let folder_path = serde_json::from_str(&path_json)
            .map_err(|error| format!("回收位置路径损坏：{error}"))?;
        return Ok(TrashOriginSnapshot {
            folder_id,
            status,
            sequence,
            folder_path,
        });
    }
    let (folder_id, sequence): (String, i64) = transaction
        .query_row(
            "SELECT COALESCE(folder_id, 'inbox'), sequence FROM documents \
             WHERE id = ?1 AND status = 'trashed'",
            [document_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取旧回收位置：{error}"))?
        .ok_or_else(|| "回收站中不存在该文档".to_string())?;
    let folder_path = capture_folder_path(transaction, &folder_id)?;
    let status = if folder_id == "inbox" {
        "inbox"
    } else {
        "organized"
    };
    Ok(TrashOriginSnapshot {
        folder_id,
        status: status.to_string(),
        sequence,
        folder_path,
    })
}

fn restore_or_recreate_folder_path(
    transaction: &Transaction<'_>,
    origin: &TrashOriginSnapshot,
    timestamp: i64,
) -> Result<String, String> {
    if origin.folder_id == "inbox" {
        return Ok("inbox".to_string());
    }
    let original_folder_exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
            [&origin.folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查原文件夹：{error}"))?;
    if original_folder_exists {
        return Ok(origin.folder_id.clone());
    }
    if origin.folder_path.is_empty() {
        return Ok("inbox".to_string());
    }

    let mut parent_id: Option<String> = None;
    let mut restored_folder_id = None;
    for folder in &origin.folder_path {
        let original_id_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
                [&folder.id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法检查原路径文件夹：{error}"))?;
        let folder_id = if original_id_exists {
            folder.id.clone()
        } else {
            let same_name_id: Option<String> = transaction
                .query_row(
                    "SELECT id FROM folders WHERE parent_id IS ?1 AND name = ?2 \
                     ORDER BY id LIMIT 1",
                    params![parent_id, folder.name],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| format!("无法检查同名恢复文件夹：{error}"))?;
            if let Some(existing_id) = same_name_id {
                existing_id
            } else {
                let name = validate_folder_name(&folder.name)?;
                let restored_id = if Uuid::parse_str(&folder.id).is_ok() {
                    folder.id.clone()
                } else {
                    Uuid::now_v7().to_string()
                };
                let rank = append_sibling_folder_rank(
                    transaction,
                    parent_id.as_deref(),
                    &restored_id,
                    timestamp,
                )?;
                transaction
                    .execute(
                        "INSERT INTO folders (id, parent_id, name, rank, created_at, updated_at) \
                         VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                        params![restored_id, parent_id, name, rank, timestamp],
                    )
                    .map_err(|error| format!("无法重建原文件夹“{}”：{error}", folder.name))?;
                restored_id
            }
        };
        parent_id = Some(folder_id.clone());
        restored_folder_id = Some(folder_id);
    }
    Ok(restored_folder_id.unwrap_or_else(|| "inbox".to_string()))
}

fn canonical_folder_rank(rank: u64, folder_id: &str) -> String {
    format!("r-{rank:020}-{folder_id}")
}

fn canonical_folder_rank_index(rank: &str, folder_id: &str) -> Option<u64> {
    let suffix = rank.strip_prefix("r-")?;
    let (index, ranked_folder_id) = suffix.split_once('-')?;
    if index.len() != 20 || ranked_folder_id != folder_id {
        return None;
    }
    index.parse().ok()
}

fn append_sibling_folder_rank(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
    folder_id: &str,
    timestamp: i64,
) -> Result<String, String> {
    let last_sibling: Option<(String, String)> = transaction
        .query_row(
            "SELECT id, rank FROM folders WHERE parent_id IS ?1 AND id != 'inbox' \
             ORDER BY rank DESC, name DESC, id DESC LIMIT 1",
            [parent_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("无法计算文件夹追加顺序：{error}"))?;

    if let Some((last_id, last_rank)) = last_sibling.as_ref() {
        if let Some(last_index) = canonical_folder_rank_index(last_rank, last_id) {
            if let Some(next_index) = last_index.checked_add(1) {
                return Ok(canonical_folder_rank(next_index, folder_id));
            }
        }
    } else {
        return Ok(canonical_folder_rank(0, folder_id));
    }

    // Legacy ranks and a theoretically exhausted numeric rank are compacted once. Future
    // appends stay fixed-width and only need to inspect the last sibling.
    let siblings = {
        let mut statement = transaction
            .prepare(
                "SELECT id FROM folders WHERE parent_id IS ?1 AND id != 'inbox' \
                 ORDER BY rank, name, id",
            )
            .map_err(|error| format!("无法准备同级文件夹顺序归一化：{error}"))?;
        let rows = statement
            .query_map([parent_id], |row| row.get::<_, String>(0))
            .map_err(|error| format!("无法读取待归一化文件夹：{error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析待归一化文件夹：{error}"))?
    };
    for (rank, sibling_id) in siblings.iter().enumerate() {
        transaction
            .execute(
                "UPDATE folders SET rank = ?1, updated_at = ?2 \
                 WHERE id = ?3 AND parent_id IS ?4 AND id != 'inbox'",
                params![
                    canonical_folder_rank(rank as u64, sibling_id),
                    timestamp,
                    sibling_id,
                    parent_id
                ],
            )
            .map_err(|error| format!("无法归一化文件夹顺序：{error}"))?;
    }
    Ok(canonical_folder_rank(siblings.len() as u64, folder_id))
}

pub(crate) fn create_import_folder_in_transaction(
    transaction: &Transaction<'_>,
    desired_name: &str,
    parent_id: Option<&str>,
    timestamp: i64,
) -> Result<(String, String), String> {
    if parent_id == Some("inbox") {
        return Err("未整理不能包含子文件夹".to_string());
    }
    if let Some(parent_id) = parent_id {
        Uuid::parse_str(parent_id).map_err(|_| "父文件夹 UUID 无效".to_string())?;
        let parent_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1 AND id != 'inbox')",
                [parent_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法验证导入父文件夹：{error}"))?;
        if !parent_exists {
            return Err("导入父文件夹不存在".to_string());
        }
    }

    let normalized: String = desired_name
        .trim()
        .chars()
        .filter(|character| !character.is_control())
        .take(80)
        .collect();
    let base_name = if normalized.trim().is_empty() {
        crate::language::pick("导入文件夹", "Imported folder").to_string()
    } else {
        normalized
    };
    let mut suffix_number = 1_u32;
    let name = loop {
        let suffix = if suffix_number == 1 {
            String::new()
        } else {
            format!(" ({suffix_number})")
        };
        let prefix_limit = 80_usize.saturating_sub(suffix.chars().count());
        let prefix: String = base_name.chars().take(prefix_limit).collect();
        let candidate = format!("{prefix}{suffix}");
        let duplicate: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM folders WHERE parent_id IS ?1 AND name = ?2)",
                params![parent_id, candidate],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法检查导入文件夹名称：{error}"))?;
        if !duplicate {
            break candidate;
        }
        suffix_number = suffix_number
            .checked_add(1)
            .ok_or_else(|| "无法为同名导入文件夹生成安全序号".to_string())?;
    };
    let name = validate_folder_name(&name)?;
    let id = Uuid::now_v7().to_string();
    let rank = append_sibling_folder_rank(transaction, parent_id, &id, timestamp)?;
    transaction
        .execute(
            "INSERT INTO folders (id, parent_id, name, rank, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![id, parent_id, name, rank, timestamp],
        )
        .map_err(|error| format!("无法建立导入文件夹：{error}"))?;
    Ok((id, name))
}

fn create_folder_at(vault_path: &Path, input: &CreateFolderInput) -> Result<StoredFolder, String> {
    let name = validate_folder_name(&input.name)?;
    if input.parent_id.as_deref() == Some("inbox") {
        return Err("收件箱不能包含子文件夹".to_string());
    }
    if let Some(parent_id) = input.parent_id.as_deref() {
        Uuid::parse_str(parent_id).map_err(|_| "父文件夹 UUID 无效".to_string())?;
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始新建文件夹事务：{error}"))?;
    if let Some(parent_id) = input.parent_id.as_deref() {
        let parent_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
                [parent_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法验证父文件夹：{error}"))?;
        if !parent_exists {
            return Err("父文件夹不存在".to_string());
        }
    }
    let duplicate: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE parent_id IS ?1 AND name = ?2)",
            params![input.parent_id, name],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查文件夹名称：{error}"))?;
    if duplicate {
        return Err("同级已存在同名文件夹".to_string());
    }
    let id = Uuid::now_v7().to_string();
    let timestamp = now_millis()?;
    let rank =
        append_sibling_folder_rank(&transaction, input.parent_id.as_deref(), &id, timestamp)?;
    transaction
        .execute(
            "INSERT INTO folders (id, parent_id, name, rank, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![id, input.parent_id, name, rank, timestamp],
        )
        .map_err(|error| format!("无法新建文件夹：{error}"))?;
    let default_sort = folder_creation::defaults(&transaction)?.ordinary_document_sort;
    transaction
        .execute(
            "UPDATE folders SET sort_mode = ?1 WHERE id = ?2",
            params![default_sort, id],
        )
        .map_err(|error| format!("无法设置新文件夹排序：{error}"))?;
    if scope_sort_mode(&transaction, input.parent_id.as_deref())? == "manual" {
        folder_creation::prepend_library_item(
            &transaction,
            input.parent_id.as_deref(),
            LibraryTreeItemInput {
                kind: "folder".into(),
                id: id.clone(),
            },
        )?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交新建文件夹：{error}"))?;
    list_folders_at(vault_path)?
        .into_iter()
        .find(|folder| folder.id == id)
        .ok_or_else(|| "新建后的文件夹不存在".to_string())
}

fn rename_folder_at(vault_path: &Path, input: &RenameFolderInput) -> Result<StoredFolder, String> {
    if input.id == "inbox" {
        return Err("收件箱不能重命名".to_string());
    }
    Uuid::parse_str(&input.id).map_err(|_| "文件夹 UUID 无效".to_string())?;
    let name = validate_folder_name(&input.name)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始重命名文件夹事务：{error}"))?;
    let parent_id: Option<Option<String>> = transaction
        .query_row(
            "SELECT parent_id FROM folders WHERE id = ?1",
            [&input.id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取文件夹：{error}"))?;
    let Some(parent_id) = parent_id else {
        return Err("文件夹不存在".to_string());
    };
    let duplicate: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE parent_id IS ?1 AND name = ?2 AND id != ?3)",
            params![parent_id, name, input.id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查文件夹名称：{error}"))?;
    if duplicate {
        return Err("同级已存在同名文件夹".to_string());
    }
    transaction
        .execute(
            "UPDATE folders SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![name, now_millis()?, input.id],
        )
        .map_err(|error| format!("无法重命名文件夹：{error}"))?;
    transaction
        .execute(
            "UPDATE collections SET source_label = ?1, updated_at = ?2 \
             WHERE source_kind = 'folder' AND source_folder_id = ?3",
            params![name, now_millis()?, input.id],
        )
        .map_err(|error| format!("无法同步文件夹筛选集合名称：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交文件夹重命名：{error}"))?;
    list_folders_at(vault_path)?
        .into_iter()
        .find(|folder| folder.id == input.id)
        .ok_or_else(|| "重命名后的文件夹不存在".to_string())
}

fn delete_folder_at(vault_path: &Path, folder_id: &str) -> Result<DeleteFolderReceipt, String> {
    if folder_id == "inbox" {
        return Err("收件箱不能删除".to_string());
    }
    Uuid::parse_str(folder_id).map_err(|_| "文件夹 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始删除文件夹事务：{error}"))?;
    let parent_id: Option<Option<String>> = transaction
        .query_row(
            "SELECT parent_id FROM folders WHERE id = ?1",
            [folder_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取待删除文件夹：{error}"))?;
    let Some(parent_id) = parent_id else {
        return Err("待删除文件夹不存在".to_string());
    };
    let timestamp = now_millis()?;
    preserve_trashed_folder_origins_before_delete(&transaction, folder_id, timestamp)?;
    let public_document_count: i64 = transaction.query_row(
        "SELECT count(*) FROM public_documents WHERE folder_id=?1", [folder_id], |row| row.get(0),
    ).map_err(|error| format!("无法统计文件夹文档：{error}"))?;
    let active_document_ids = {
        let mut statement = transaction
            .prepare(
                "SELECT id FROM documents WHERE folder_id = ?1 AND status != 'trashed' \
                 ORDER BY sequence, id",
            )
            .map_err(|error| format!("无法准备待移动文档：{error}"))?;
        let document_ids = statement
            .query_map([folder_id], |row| row.get::<_, String>(0))
            .map_err(|error| format!("无法读取待移动文档：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析待移动文档：{error}"))?;
        document_ids
    };
    let next_inbox_sequence: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(sequence), -1) + 1 FROM documents \
             WHERE folder_id = 'inbox' AND status != 'trashed'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法计算收件箱顺序：{error}"))?;
    for (offset, document_id) in active_document_ids.iter().enumerate() {
        transaction
            .execute(
                "UPDATE documents SET folder_id = 'inbox', status = 'inbox', updated_at = ?1, \
                 sequence = ?2 WHERE id = ?3",
                params![timestamp, next_inbox_sequence + offset as i64, document_id],
            )
            .map_err(|error| format!("无法将文档移回收件箱：{error}"))?;
    }
    transaction
        .execute(
            "UPDATE documents SET folder_id = 'inbox', updated_at = ?1 \
             WHERE folder_id = ?2 AND status = 'trashed'",
            params![timestamp, folder_id],
        )
        .map_err(|error| format!("无法更新回收站文档位置：{error}"))?;
    let moved_document_count = usize::try_from(public_document_count).map_err(|_| "文件夹文档数无效")?;
    let promoted_folder_ids = {
        let mut statement = transaction
            .prepare("SELECT id FROM folders WHERE parent_id = ?1 ORDER BY rank, name, id")
            .map_err(|error| format!("无法准备待提升子文件夹：{error}"))?;
        let rows = statement
            .query_map([folder_id], |row| row.get::<_, String>(0))
            .map_err(|error| format!("无法读取待提升子文件夹：{error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析待提升子文件夹：{error}"))?
    };
    for promoted_folder_id in promoted_folder_ids {
        let rank = append_sibling_folder_rank(
            &transaction,
            parent_id.as_deref(),
            &promoted_folder_id,
            timestamp,
        )?;
        let updated = transaction
            .execute(
                "UPDATE folders SET parent_id = ?1, rank = ?2, updated_at = ?3 \
                 WHERE id = ?4 AND parent_id = ?5",
                params![parent_id, rank, timestamp, promoted_folder_id, folder_id],
            )
            .map_err(|error| format!("无法提升子文件夹：{error}"))?;
        if updated != 1 {
            return Err("待提升子文件夹在删除过程中发生变化".to_string());
        }
    }
    transaction
        .execute("DELETE FROM folders WHERE id = ?1", [folder_id])
        .map_err(|error| format!("无法删除文件夹：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交删除文件夹：{error}"))?;
    Ok(DeleteFolderReceipt {
        id: folder_id.to_string(),
        moved_document_count,
    })
}

fn move_document_at(
    vault_path: &Path,
    input: &MoveDocumentInput,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    if input.folder_id != "inbox" {
        Uuid::parse_str(&input.folder_id).map_err(|_| "文件夹 UUID 无效".to_string())?;
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始移动文档事务：{error}"))?;
    let folder_exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
            [&input.folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法验证目标文件夹：{error}"))?;
    if !folder_exists {
        return Err("目标文件夹不存在".to_string());
    }
    let status = if input.folder_id == "inbox" {
        "inbox"
    } else {
        "organized"
    };
    let next_sequence: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(sequence), -1) + 1 FROM documents WHERE folder_id = ?1 AND status != 'trashed'",
            [&input.folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法计算目标文件夹顺序：{error}"))?;
    let updated = transaction
        .execute(
            "UPDATE documents SET folder_id = ?1, status = ?2, sequence = ?3 WHERE id = ?4 AND id IN (SELECT id FROM public_documents) AND status != 'trashed'",
            params![
                input.folder_id,
                status,
                next_sequence,
                input.document_id
            ],
        )
        .map_err(|error| format!("无法移动文档：{error}"))?;
    if updated != 1 {
        return Err("待移动文档不存在或已在回收站".to_string());
    }
    if scope_sort_mode(&transaction, Some(&input.folder_id))? == "manual" {
        folder_creation::prepend_library_item(
            &transaction,
            Some(&input.folder_id),
            LibraryTreeItemInput {
                kind: "document".into(),
                id: input.document_id.clone(),
            },
        )?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交移动文档：{error}"))?;
    get_document(&connection, &input.document_id)
}

fn validate_sort_mode(sort_mode: &str) -> Result<&str, String> {
    match sort_mode {
        "manual" | "updated" | "created" | "title" => Ok(sort_mode),
        _ => Err("排序模式无效".to_string()),
    }
}

#[derive(Debug, Clone)]
struct LibraryTreeRow {
    kind: String,
    id: String,
}

fn library_tree_key(kind: &str, id: &str) -> String {
    format!("{kind}:{id}")
}

fn library_tree_children(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
) -> Result<Vec<LibraryTreeRow>, String> {
    let mut statement = transaction
        .prepare(
            "SELECT kind, id FROM (\
                 SELECT 'folder' AS kind, id, tree_rank FROM folders \
                 WHERE parent_id IS ?1 AND id != 'inbox' \
                 UNION ALL \
                 SELECT 'document' AS kind, id, tree_rank FROM public_documents \
                 WHERE ?1 IS NOT NULL AND folder_id = ?1 AND status != 'trashed'\
             ) ORDER BY tree_rank, kind, id",
        )
        .map_err(|error| format!("无法准备统一资料树顺序：{error}"))?;
    let rows = statement
        .query_map([parent_id], |row| {
            Ok(LibraryTreeRow {
                kind: row.get(0)?,
                id: row.get(1)?,
            })
        })
        .map_err(|error| format!("无法读取统一资料树顺序：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析统一资料树顺序：{error}"))
}

fn write_library_tree_order(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
    ordered_items: &[LibraryTreeItemInput],
    timestamp: i64,
) -> Result<(), String> {
    write_library_tree_order_with_time(transaction, parent_id, ordered_items, Some(timestamp))
}

fn write_library_tree_order_with_time(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
    ordered_items: &[LibraryTreeItemInput],
    timestamp: Option<i64>,
) -> Result<(), String> {
    for (position, item) in ordered_items.iter().enumerate() {
        let updated = match item.kind.as_str() {
            "folder" => transaction.execute(
                "UPDATE folders SET tree_rank = ?1, rank = ?2, updated_at = COALESCE(?3, updated_at) \
                 WHERE id = ?4 AND parent_id IS ?5 AND id != 'inbox'",
                params![
                    position as i64,
                    canonical_folder_rank(position as u64, &item.id),
                    timestamp,
                    item.id,
                    parent_id
                ],
            ),
            "document" => {
                let Some(parent_id) = parent_id else {
                    return Err("文档不能直接放在想法库根层".to_string());
                };
                transaction.execute(
                    "UPDATE documents SET tree_rank = ?1, sequence = ?1 \
                     WHERE id = ?2 AND folder_id = ?3 AND status != 'trashed'",
                    params![position as i64, item.id, parent_id],
                )
            }
            _ => return Err("统一资料树项目类型无效".to_string()),
        }
        .map_err(|error| format!("无法写入统一资料树顺序：{error}"))?;
        if updated != 1 {
            return Err("统一资料树在提交前发生变化".to_string());
        }
    }
    Ok(())
}

fn validate_library_tree_item(item: &LibraryTreeItemInput) -> Result<(), String> {
    if item.kind != "document" && item.kind != "folder" {
        return Err("统一资料树项目类型无效".to_string());
    }
    if item.kind == "folder" && item.id == "inbox" {
        return Err("未整理是固定节点，不能参与手动移动".to_string());
    }
    Uuid::parse_str(&item.id).map_err(|_| "统一资料树包含无效 UUID".to_string())?;
    Ok(())
}

fn validate_folder_move_cycle(
    transaction: &Transaction<'_>,
    folder_id: &str,
    target_parent_id: Option<&str>,
) -> Result<(), String> {
    let mut current = target_parent_id.map(str::to_string);
    let mut visited = HashSet::new();
    while let Some(current_id) = current {
        if current_id == folder_id {
            return Err("文件夹不能移动到自身或后代中".to_string());
        }
        if current_id == "inbox" || !visited.insert(current_id.clone()) {
            break;
        }
        current = transaction
            .query_row(
                "SELECT parent_id FROM folders WHERE id = ?1",
                [&current_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("无法验证文件夹层级：{error}"))?
            .flatten();
    }
    Ok(())
}

fn move_library_tree_item_at(
    vault_path: &Path,
    input: &MoveLibraryTreeItemInput,
) -> Result<MoveLibraryTreeItemReceipt, String> {
    validate_library_tree_item(&input.item)?;
    if input.ordered_items.len() > 100_000 {
        return Err("统一资料树单次排序项目过多".to_string());
    }
    let mut requested_keys = HashSet::new();
    for item in &input.ordered_items {
        validate_library_tree_item(item)?;
        if !requested_keys.insert(library_tree_key(&item.kind, &item.id)) {
            return Err("统一资料树排序包含重复项目".to_string());
        }
    }

    if let Some(target_parent_id) = input.target_parent_id.as_deref() {
        if target_parent_id != "inbox" {
            Uuid::parse_str(target_parent_id).map_err(|_| "目标父文件夹 UUID 无效".to_string())?;
        }
    }
    if input.item.kind == "document" && input.target_parent_id.is_none() {
        return Err("文档不能直接放在想法库根层".to_string());
    }
    if input.item.kind == "folder" && input.target_parent_id.as_deref() == Some("inbox") {
        return Err("未整理不能包含子文件夹".to_string());
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始统一资料树移动事务：{error}"))?;

    if let Some(target_parent_id) = input.target_parent_id.as_deref() {
        let parent_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
                [target_parent_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法验证目标文件夹：{error}"))?;
        if !parent_exists {
            return Err("目标父文件夹不存在".to_string());
        }
    }

    let source_parent_id: Option<String> = match input.item.kind.as_str() {
        "folder" => transaction
            .query_row(
                "SELECT parent_id FROM folders WHERE id = ?1 AND id != 'inbox'",
                [&input.item.id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("无法读取待移动文件夹：{error}"))?
            .ok_or_else(|| "待移动文件夹不存在".to_string())?,
        "document" => Some(
            transaction
                .query_row(
                    "SELECT folder_id FROM public_documents WHERE id = ?1 AND status != 'trashed'",
                    [&input.item.id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| format!("无法读取待移动文档：{error}"))?
                .ok_or_else(|| "待移动文档不存在或已在回收站".to_string())?,
        ),
        _ => unreachable!(),
    };

    if input.item.kind == "folder" {
        validate_folder_move_cycle(
            &transaction,
            &input.item.id,
            input.target_parent_id.as_deref(),
        )?;
        let folder_name: String = transaction
            .query_row(
                "SELECT name FROM folders WHERE id = ?1",
                [&input.item.id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法读取待移动文件夹名称：{error}"))?;
        let duplicate: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM folders \
                 WHERE parent_id IS ?1 AND name = ?2 AND id != ?3 AND id != 'inbox')",
                params![input.target_parent_id, folder_name, input.item.id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法检查目标同名文件夹：{error}"))?;
        if duplicate {
            return Err("目标位置已存在同名文件夹".to_string());
        }
    }

    let mut expected_keys: HashSet<String> =
        library_tree_children(&transaction, input.target_parent_id.as_deref())?
            .into_iter()
            .map(|item| library_tree_key(&item.kind, &item.id))
            .collect();
    if source_parent_id != input.target_parent_id {
        expected_keys.insert(library_tree_key(&input.item.kind, &input.item.id));
    }
    if requested_keys != expected_keys {
        return Err("统一资料树排序必须完整包含目标父级的当前项目".to_string());
    }

    let timestamp = now_millis()?;
    if input.item.kind == "document" {
        disqualify_blank_draft(&transaction, &input.item.id)?;
    }
    if source_parent_id != input.target_parent_id {
        match input.item.kind.as_str() {
            "folder" => {
                let updated = transaction
                    .execute(
                        "UPDATE folders SET parent_id = ?1, updated_at = ?2 WHERE id = ?3 AND id != 'inbox'",
                        params![input.target_parent_id, timestamp, input.item.id],
                    )
                    .map_err(|error| format!("无法移动文件夹：{error}"))?;
                if updated != 1 {
                    return Err("待移动文件夹在提交前发生变化".to_string());
                }
            }
            "document" => {
                let target_folder_id = input
                    .target_parent_id
                    .as_deref()
                    .ok_or_else(|| "文档不能直接放在想法库根层".to_string())?;
                let status = if target_folder_id == "inbox" {
                    "inbox"
                } else {
                    "organized"
                };
                let updated = transaction
                    .execute(
                        "UPDATE documents SET folder_id = ?1, status = ?2 \
                         WHERE id = ?3 AND status != 'trashed'",
                        params![target_folder_id, status, input.item.id],
                    )
                    .map_err(|error| format!("无法移动文档：{error}"))?;
                if updated != 1 {
                    return Err("待移动文档在提交前发生变化".to_string());
                }
            }
            _ => unreachable!(),
        }

        let source_items = library_tree_children(&transaction, source_parent_id.as_deref())?
            .into_iter()
            .map(|item| LibraryTreeItemInput {
                kind: item.kind,
                id: item.id,
            })
            .collect::<Vec<_>>();
        write_library_tree_order(
            &transaction,
            source_parent_id.as_deref(),
            &source_items,
            timestamp,
        )?;
    }

    write_library_tree_order(
        &transaction,
        input.target_parent_id.as_deref(),
        &input.ordered_items,
        timestamp,
    )?;
    if let Some(target_parent_id) = input.target_parent_id.as_deref() {
        transaction
            .execute(
                "UPDATE folders SET sort_mode = 'manual', updated_at = ?1 WHERE id = ?2",
                params![timestamp, target_parent_id],
            )
            .map_err(|error| format!("无法把目标文件夹切换为手动顺序：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交统一资料树移动：{error}"))?;

    Ok(MoveLibraryTreeItemReceipt {
        item_kind: input.item.kind.clone(),
        item_id: input.item.id.clone(),
        source_parent_id,
        target_parent_id: input.target_parent_id.clone(),
        target_item_count: input.ordered_items.len(),
    })
}

fn tree_undo_conflict(message: &str) -> String {
    format!("TREE_UNDO_CONFLICT:{message}")
}

fn scope_item_keys(items: &[LibraryTreeItemInput]) -> Vec<String> {
    items
        .iter()
        .map(|item| library_tree_key(&item.kind, &item.id))
        .collect()
}

fn validate_library_tree_scope(
    transaction: &Transaction<'_>,
    scope: &LibraryTreeScopeSnapshotInput,
) -> Result<(), String> {
    validate_sort_mode(&scope.sort_mode)?;
    if let Some(parent_id) = scope.parent_id.as_deref() {
        if parent_id != "inbox" {
            Uuid::parse_str(parent_id).map_err(|_| "资料树撤销父文件夹 UUID 无效".to_string())?;
        }
        let exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
                [parent_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法验证资料树撤销父文件夹：{error}"))?;
        if !exists {
            return Err(tree_undo_conflict("相关文件夹已被其他窗口删除"));
        }
    } else if scope.sort_mode != "manual" {
        return Err("资料树根层只能使用手动顺序快照".to_string());
    }
    let mut keys = HashSet::new();
    for item in &scope.ordered_items {
        validate_library_tree_item(item)?;
        if scope.parent_id.is_none() && item.kind == "document" {
            return Err("文档不能出现在资料树根层撤销快照中".to_string());
        }
        if !keys.insert(library_tree_key(&item.kind, &item.id)) {
            return Err("资料树撤销快照包含重复项目".to_string());
        }
    }
    Ok(())
}

fn scope_sort_mode(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
) -> Result<String, String> {
    let Some(parent_id) = parent_id else {
        return Ok("manual".to_string());
    };
    transaction
        .query_row(
            "SELECT sort_mode FROM folders WHERE id = ?1",
            [parent_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取资料树撤销排序方式：{error}"))?
        .ok_or_else(|| tree_undo_conflict("相关文件夹已被其他窗口删除"))
}

fn capture_library_tree_scope(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
) -> Result<LibraryTreeScopeSnapshotInput, String> {
    Ok(LibraryTreeScopeSnapshotInput {
        parent_id: parent_id.map(str::to_string),
        sort_mode: scope_sort_mode(transaction, parent_id)?,
        ordered_items: library_tree_children(transaction, parent_id)?
            .into_iter()
            .map(|item| LibraryTreeItemInput {
                kind: item.kind,
                id: item.id,
            })
            .collect(),
    })
}

fn undo_library_tree_scopes_at(
    vault_path: &Path,
    input: &UndoLibraryTreeScopesInput,
) -> Result<UndoLibraryTreeScopesReceipt, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始资料树撤销事务：{error}"))?;
    let receipt = restore_library_tree_scopes(&transaction, input)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交资料树撤销：{error}"))?;
    Ok(receipt)
}

fn restore_library_tree_scopes(
    transaction: &Transaction<'_>,
    input: &UndoLibraryTreeScopesInput,
) -> Result<UndoLibraryTreeScopesReceipt, String> {
    if input.expected_scopes.is_empty()
        || input.expected_scopes.len() > 128
        || input.restore_scopes.len() != input.expected_scopes.len()
    {
        return Err("资料树撤销范围无效".to_string());
    }
    let item_count = input
        .expected_scopes
        .iter()
        .map(|scope| scope.ordered_items.len())
        .sum::<usize>();
    if item_count > 100_000 {
        return Err("资料树撤销项目过多".to_string());
    }

    let mut expected_parents = HashSet::new();
    let mut expected_item_keys = HashSet::new();
    for scope in &input.expected_scopes {
        validate_library_tree_scope(transaction, scope)?;
        if !expected_parents.insert(scope.parent_id.clone()) {
            return Err("资料树撤销包含重复父级".to_string());
        }
        let current = library_tree_children(transaction, scope.parent_id.as_deref())?
            .into_iter()
            .map(|item| library_tree_key(&item.kind, &item.id))
            .collect::<Vec<_>>();
        if current != scope_item_keys(&scope.ordered_items)
            || scope_sort_mode(transaction, scope.parent_id.as_deref())? != scope.sort_mode
        {
            return Err(tree_undo_conflict(
                "相关文件或文件夹已被其他窗口修改，未强制覆盖",
            ));
        }
        for item in &scope.ordered_items {
            if !expected_item_keys.insert(library_tree_key(&item.kind, &item.id)) {
                return Err("资料树撤销项目跨父级重复".to_string());
            }
        }
    }

    let mut restore_parents = HashSet::new();
    let mut restore_item_keys = HashSet::new();
    for scope in &input.restore_scopes {
        validate_library_tree_scope(transaction, scope)?;
        if !restore_parents.insert(scope.parent_id.clone()) {
            return Err("资料树恢复快照包含重复父级".to_string());
        }
        for item in &scope.ordered_items {
            if !restore_item_keys.insert(library_tree_key(&item.kind, &item.id)) {
                return Err("资料树恢复项目跨父级重复".to_string());
            }
        }
    }
    if expected_parents != restore_parents || expected_item_keys != restore_item_keys {
        return Err("资料树撤销前后快照成员不一致".to_string());
    }

    for scope in &input.restore_scopes {
        for item in &scope.ordered_items {
            if item.kind == "folder" {
                validate_folder_move_cycle(transaction, &item.id, scope.parent_id.as_deref())?;
            }
        }
    }

    let timestamp = now_millis()?;
    for scope in &input.restore_scopes {
        for item in &scope.ordered_items {
            let updated = if item.kind == "folder" {
                transaction.execute(
                    "UPDATE folders SET parent_id = ?1, updated_at = ?2 WHERE id = ?3 AND id != 'inbox'",
                    params![scope.parent_id, timestamp, item.id],
                )
            } else {
                let folder_id = scope
                    .parent_id
                    .as_deref()
                    .ok_or_else(|| "文档不能恢复到资料树根层".to_string())?;
                let status = if folder_id == "inbox" {
                    "inbox"
                } else {
                    "organized"
                };
                transaction.execute(
                    "UPDATE documents SET folder_id = ?1, status = ?2 WHERE id = ?3 AND status != 'trashed'",
                    params![folder_id, status, item.id],
                )
            }
            .map_err(|error| format!("无法恢复资料树项目位置：{error}"))?;
            if updated != 1 {
                return Err(tree_undo_conflict(
                    "相关文件或文件夹已被其他窗口修改，未强制覆盖",
                ));
            }
        }
    }
    for scope in &input.restore_scopes {
        write_library_tree_order(
            transaction,
            scope.parent_id.as_deref(),
            &scope.ordered_items,
            timestamp,
        )?;
        if let Some(parent_id) = scope.parent_id.as_deref() {
            transaction
                .execute(
                    "UPDATE folders SET sort_mode = ?1, updated_at = ?2 WHERE id = ?3",
                    params![scope.sort_mode, timestamp, parent_id],
                )
                .map_err(|error| format!("无法恢复资料树排序方式：{error}"))?;
        }
    }
    Ok(UndoLibraryTreeScopesReceipt {
        restored_scope_count: input.restore_scopes.len(),
    })
}

fn undo_folder_rename_at(
    vault_path: &Path,
    input: &UndoFolderRenameInput,
) -> Result<StoredFolder, String> {
    Uuid::parse_str(&input.folder_id).map_err(|_| "文件夹 UUID 无效".to_string())?;
    let restore_name = validate_folder_name(&input.restore_name)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始文件夹重命名撤销事务：{error}"))?;
    let current: Option<(String, Option<String>, i64)> = transaction
        .query_row(
            "SELECT name, parent_id, updated_at FROM folders WHERE id = ?1 AND id != 'inbox'",
            [&input.folder_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待撤销重命名文件夹：{error}"))?;
    let Some((name, parent_id, updated_at)) = current else {
        return Err(tree_undo_conflict("文件夹已被其他窗口删除"));
    };
    if name != input.expected_name
        || parent_id != input.expected_parent_id
        || updated_at != input.expected_updated_at
    {
        return Err(tree_undo_conflict("文件夹已被其他窗口再次修改，未强制覆盖"));
    }
    let duplicate: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE parent_id IS ?1 AND name = ?2 AND id != ?3)",
            params![parent_id, restore_name, input.folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查撤销后的文件夹名称：{error}"))?;
    if duplicate {
        return Err(tree_undo_conflict("原文件夹名称已被其他项目占用"));
    }
    let timestamp = now_millis()?;
    transaction
        .execute(
            "UPDATE folders SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![restore_name, timestamp, input.folder_id],
        )
        .map_err(|error| format!("无法撤销文件夹重命名：{error}"))?;
    transaction
        .execute(
            "UPDATE collections SET source_label = ?1, updated_at = ?2 WHERE source_kind = 'folder' AND source_folder_id = ?3",
            params![restore_name, timestamp, input.folder_id],
        )
        .map_err(|error| format!("无法同步撤销后的筛选集合名称：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交文件夹重命名撤销：{error}"))?;
    list_folders_at(vault_path)?
        .into_iter()
        .find(|folder| folder.id == input.folder_id)
        .ok_or_else(|| "撤销重命名后的文件夹不存在".to_string())
}

fn undo_document_title_at(
    vault_path: &Path,
    input: &UndoDocumentTitleInput,
) -> Result<StoredDocument, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始标题撤销事务：{error}"))?;
    undo_title_in_transaction(&transaction, input)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交文档标题撤销：{error}"))?;
    get_document(&connection, &input.document_id)
}

fn undo_title_in_transaction(
    transaction: &Transaction,
    input: &UndoDocumentTitleInput,
) -> Result<(), String> {
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    let restore_title = validate_ai_title(&input.restore_title)?;
    if !matches!(
        input.expected_title_origin.as_str(),
        "temporary" | "ai" | "manual"
    ) || !matches!(
        input.restore_title_origin.as_str(),
        "temporary" | "ai" | "manual"
    ) {
        return Err("待恢复标题来源无效".to_string());
    }
    let current: Option<(String, String, bool, i64, String)> = transaction
        .query_row(
            "SELECT title, title_origin, title_locked, updated_at, status FROM public_documents WHERE id = ?1",
            [&input.document_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待撤销标题文档：{error}"))?;
    let Some((title, title_origin, title_locked, updated_at, status)) = current else {
        return Err(tree_undo_conflict("文档已被其他窗口删除"));
    };
    if status == "trashed"
        || title != input.expected_title
        || title_origin != input.expected_title_origin
        || title_locked != input.expected_title_locked
        || updated_at != input.expected_updated_at
    {
        return Err(tree_undo_conflict(
            "文档标题或内容已被其他窗口再次修改，未强制覆盖",
        ));
    }
    let timestamp = now_millis()?;
    insert_title_revision(
        transaction,
        &input.document_id,
        "before_tree_undo",
        timestamp,
    )?;
    transaction
        .execute(
            "UPDATE documents SET title = ?1, title_origin = ?2, title_locked = ?3, updated_at = ?4 WHERE id = ?5",
            params![
                restore_title,
                input.restore_title_origin,
                input.restore_title_locked,
                timestamp,
                input.document_id
            ],
        )
        .map_err(|error| format!("无法撤销文档标题修改：{error}"))?;
    Ok(())
}

fn undo_created_folder_at(
    vault_path: &Path,
    input: &UndoCreatedFolderInput,
) -> Result<UndoCreatedFolderReceipt, String> {
    Uuid::parse_str(&input.folder_id).map_err(|_| "文件夹 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始新建文件夹撤销事务：{error}"))?;
    let current: Option<(String, Option<String>, i64)> = transaction
        .query_row(
            "SELECT name, parent_id, updated_at FROM folders WHERE id = ?1 AND id != 'inbox'",
            [&input.folder_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待撤销新建文件夹：{error}"))?;
    let Some((name, parent_id, updated_at)) = current else {
        return Err(tree_undo_conflict("新建文件夹已经不存在"));
    };
    if name != input.expected_name
        || parent_id != input.expected_parent_id
        || updated_at != input.expected_updated_at
    {
        return Err(tree_undo_conflict(
            "新建文件夹已被其他窗口再次修改，未自动删除",
        ));
    }
    let is_empty: bool = transaction
        .query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM folders WHERE parent_id = ?1) \
             AND NOT EXISTS(SELECT 1 FROM documents WHERE folder_id = ?1) \
             AND NOT EXISTS(SELECT 1 FROM collections WHERE source_kind = 'folder' AND source_folder_id = ?1)",
            [&input.folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查新建文件夹是否为空：{error}"))?;
    if !is_empty {
        return Err(tree_undo_conflict(
            "新建文件夹已经包含内容或被筛选集合引用，未自动删除",
        ));
    }
    transaction
        .execute("DELETE FROM folders WHERE id = ?1", [&input.folder_id])
        .map_err(|error| format!("无法撤销新建文件夹：{error}"))?;
    let remaining = library_tree_children(&transaction, parent_id.as_deref())?
        .into_iter()
        .map(|item| LibraryTreeItemInput {
            kind: item.kind,
            id: item.id,
        })
        .collect::<Vec<_>>();
    write_library_tree_order(
        &transaction,
        parent_id.as_deref(),
        &remaining,
        now_millis()?,
    )?;
    let expected_parent_scope = capture_library_tree_scope(&transaction, parent_id.as_deref())?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交新建文件夹撤销：{error}"))?;
    Ok(UndoCreatedFolderReceipt {
        folder_id: input.folder_id.clone(),
        expected_parent_scope,
    })
}

fn redo_created_folder_at(
    vault_path: &Path,
    input: &RedoCreatedFolderInput,
) -> Result<StoredFolder, String> {
    let folder = &input.folder;
    Uuid::parse_str(&folder.id).map_err(|_| "文件夹 UUID 无效".to_string())?;
    let name = validate_folder_name(&folder.name)?;
    let sort_mode = validate_sort_mode(&folder.sort_mode)?;
    if folder.parent_id.as_deref() == Some("inbox") {
        return Err("未整理不能包含子文件夹".to_string());
    }
    if folder.tree_rank < 0 || folder.created_at < 0 {
        return Err("待重做文件夹快照无效".to_string());
    }
    if input.expected_parent_scope.parent_id != folder.parent_id {
        return Err("待重做文件夹的父级快照不匹配".to_string());
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始新建文件夹重做事务：{error}"))?;
    validate_library_tree_scope(&transaction, &input.expected_parent_scope)?;
    let current_items = library_tree_children(&transaction, folder.parent_id.as_deref())?
        .into_iter()
        .map(|item| LibraryTreeItemInput {
            kind: item.kind,
            id: item.id,
        })
        .collect::<Vec<_>>();
    if scope_item_keys(&current_items)
        != scope_item_keys(&input.expected_parent_scope.ordered_items)
        || scope_sort_mode(&transaction, folder.parent_id.as_deref())?
            != input.expected_parent_scope.sort_mode
    {
        return Err(tree_undo_conflict(
            "原父级已被其他窗口再次修改，未强制重建文件夹",
        ));
    }
    let id_exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1 UNION ALL SELECT 1 FROM documents WHERE id = ?1)",
            [&folder.id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查待重做文件夹 UUID：{error}"))?;
    if id_exists {
        return Err(tree_undo_conflict("原文件夹 UUID 已被占用"));
    }
    let duplicate: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE parent_id IS ?1 AND name = ?2)",
            params![folder.parent_id, name],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查重做后的文件夹名称：{error}"))?;
    if duplicate {
        return Err(tree_undo_conflict("原文件夹名称已被其他项目占用"));
    }

    let timestamp = now_millis()?;
    transaction
        .execute(
            "INSERT INTO folders (id, parent_id, name, rank, sort_mode, tree_rank, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                folder.id,
                folder.parent_id,
                name,
                canonical_folder_rank(folder.tree_rank as u64, &folder.id),
                sort_mode,
                folder.tree_rank,
                folder.created_at,
                timestamp
            ],
        )
        .map_err(|error| format!("无法重做新建文件夹：{error}"))?;
    let mut restored_order = current_items;
    let insertion_index = usize::try_from(folder.tree_rank)
        .unwrap_or(restored_order.len())
        .min(restored_order.len());
    restored_order.insert(
        insertion_index,
        LibraryTreeItemInput {
            kind: "folder".to_string(),
            id: folder.id.clone(),
        },
    );
    write_library_tree_order(
        &transaction,
        folder.parent_id.as_deref(),
        &restored_order,
        timestamp,
    )?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交新建文件夹重做：{error}"))?;
    list_folders_at(vault_path)?
        .into_iter()
        .find(|stored| stored.id == folder.id)
        .ok_or_else(|| "重做后的文件夹不存在".to_string())
}

fn set_folder_sort_mode_at(
    vault_path: &Path,
    input: &SetFolderSortModeInput,
) -> Result<StoredFolder, String> {
    if input.folder_id != "inbox" {
        Uuid::parse_str(&input.folder_id).map_err(|_| "文件夹 UUID 无效".to_string())?;
    }
    let sort_mode = validate_sort_mode(&input.sort_mode)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let updated = connection
        .execute(
            "UPDATE folders SET sort_mode = ?1, updated_at = ?2 WHERE id = ?3",
            params![sort_mode, now_millis()?, input.folder_id],
        )
        .map_err(|error| format!("无法保存文件夹排序方式：{error}"))?;
    if updated != 1 {
        return Err("文件夹不存在".to_string());
    }
    list_folders_at(vault_path)?
        .into_iter()
        .find(|folder| folder.id == input.folder_id)
        .ok_or_else(|| "保存排序方式后的文件夹不存在".to_string())
}

fn reorder_documents_at(
    vault_path: &Path,
    input: &ReorderDocumentsInput,
) -> Result<ReorderDocumentsReceipt, String> {
    if input.folder_id != "inbox" {
        Uuid::parse_str(&input.folder_id).map_err(|_| "文件夹 UUID 无效".to_string())?;
    }
    let mut requested = std::collections::HashSet::new();
    for document_id in &input.ordered_document_ids {
        Uuid::parse_str(document_id).map_err(|_| "重排列表包含无效文档 UUID".to_string())?;
        if !requested.insert(document_id.clone()) {
            return Err("重排列表包含重复文档".to_string());
        }
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始文档重排事务：{error}"))?;
    let folder_exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
            [&input.folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法验证重排文件夹：{error}"))?;
    if !folder_exists {
        return Err("待重排文件夹不存在".to_string());
    }

    let existing = {
        let mut statement = transaction
            .prepare(
                "SELECT id FROM public_documents WHERE folder_id = ?1 AND status != 'trashed' ORDER BY sequence, id",
            )
            .map_err(|error| format!("无法准备重排验证：{error}"))?;
        let rows = statement
            .query_map([&input.folder_id], |row| row.get::<_, String>(0))
            .map_err(|error| format!("无法读取待重排文档：{error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析待重排文档：{error}"))?
    };
    let existing_set: std::collections::HashSet<_> = existing.iter().cloned().collect();
    if requested != existing_set {
        return Err("手动排序必须包含该文件夹当前全部文档，且不能包含其他文件夹文档".to_string());
    }

    let updated_at = now_millis()?;
    for document_id in &input.ordered_document_ids {
        disqualify_blank_draft(&transaction, document_id)?;
    }
    transaction
        .execute(
            "UPDATE folders SET sort_mode = 'manual', updated_at = ?1 WHERE id = ?2",
            params![updated_at, input.folder_id],
        )
        .map_err(|error| format!("无法把文件夹切换为手动顺序：{error}"))?;
    let mut reordered_documents = input.ordered_document_ids.iter();
    let mixed_order = library_tree_children(&transaction, Some(&input.folder_id))?
        .into_iter()
        .map(|item| {
            if item.kind == "document" {
                LibraryTreeItemInput {
                    kind: item.kind,
                    id: reordered_documents
                        .next()
                        .expect("validated document count must match")
                        .clone(),
                }
            } else {
                LibraryTreeItemInput {
                    kind: item.kind,
                    id: item.id,
                }
            }
        })
        .collect::<Vec<_>>();
    write_library_tree_order(
        &transaction,
        Some(&input.folder_id),
        &mixed_order,
        updated_at,
    )?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交文档顺序：{error}"))?;
    Ok(ReorderDocumentsReceipt {
        folder_id: input.folder_id.clone(),
        document_count: input.ordered_document_ids.len(),
    })
}

fn reorder_folders_at(
    vault_path: &Path,
    input: &ReorderFoldersInput,
) -> Result<ReorderFoldersReceipt, String> {
    if input.parent_id.as_deref() == Some("inbox") {
        return Err("收件箱不能包含或重排子文件夹".to_string());
    }
    if let Some(parent_id) = input.parent_id.as_deref() {
        Uuid::parse_str(parent_id).map_err(|_| "父文件夹 UUID 无效".to_string())?;
    }

    let mut requested = HashSet::new();
    for folder_id in &input.ordered_folder_ids {
        if folder_id == "inbox" {
            return Err("收件箱不能参与文件夹重排".to_string());
        }
        Uuid::parse_str(folder_id).map_err(|_| "重排列表包含无效文件夹 UUID".to_string())?;
        if !requested.insert(folder_id.clone()) {
            return Err("重排列表包含重复文件夹".to_string());
        }
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始文件夹重排事务：{error}"))?;

    if let Some(parent_id) = input.parent_id.as_deref() {
        let parent_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1 AND id != 'inbox')",
                [parent_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法验证父文件夹：{error}"))?;
        if !parent_exists {
            return Err("父文件夹不存在".to_string());
        }
    }

    let existing = {
        let mut statement = transaction
            .prepare(
                "SELECT id FROM folders WHERE parent_id IS ?1 AND id != 'inbox' \
                 ORDER BY rank, name, id",
            )
            .map_err(|error| format!("无法准备文件夹重排验证：{error}"))?;
        let rows = statement
            .query_map([input.parent_id.as_deref()], |row| row.get::<_, String>(0))
            .map_err(|error| format!("无法读取待重排文件夹：{error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析待重排文件夹：{error}"))?
    };
    let existing_set: HashSet<_> = existing.into_iter().collect();
    if requested != existing_set {
        return Err("手动排序必须包含该父级当前全部文件夹，且不能包含其他父级文件夹".to_string());
    }

    let updated_at = now_millis()?;
    let mut reordered_folders = input.ordered_folder_ids.iter();
    let mixed_order = library_tree_children(&transaction, input.parent_id.as_deref())?
        .into_iter()
        .map(|item| {
            if item.kind == "folder" {
                LibraryTreeItemInput {
                    kind: item.kind,
                    id: reordered_folders
                        .next()
                        .expect("validated folder count must match")
                        .clone(),
                }
            } else {
                LibraryTreeItemInput {
                    kind: item.kind,
                    id: item.id,
                }
            }
        })
        .collect::<Vec<_>>();
    write_library_tree_order(
        &transaction,
        input.parent_id.as_deref(),
        &mixed_order,
        updated_at,
    )?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交文件夹顺序：{error}"))?;
    Ok(ReorderFoldersReceipt {
        parent_id: input.parent_id.clone(),
        folder_count: input.ordered_folder_ids.len(),
    })
}

fn validate_collection_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("集合名称不能为空".to_string());
    }
    if name.chars().count() > 80 {
        return Err("集合名称不能超过 80 个字符".to_string());
    }
    if name.chars().any(char::is_control) {
        return Err("集合名称包含不支持的控制字符".to_string());
    }
    Ok(name.to_string())
}

fn validate_collection_document_ids(values: &[String]) -> Result<HashSet<String>, String> {
    let mut result = HashSet::new();
    for document_id in values {
        Uuid::parse_str(document_id).map_err(|_| "集合顺序包含无效文档 UUID".to_string())?;
        if !result.insert(document_id.clone()) {
            return Err("集合顺序包含重复文档".to_string());
        }
    }
    Ok(result)
}

fn collection_member_ids(
    connection: &Connection,
    source_kind: &str,
    source_folder_id: Option<&str>,
    source_tag_id: Option<&str>,
) -> Result<Vec<String>, String> {
    let (sql, source_id) = match source_kind {
        "folder" => (
            "SELECT id FROM public_documents WHERE folder_id = ?1 AND status != 'trashed' \
             ORDER BY sequence, id",
            source_folder_id,
        ),
        "tag" => (
            "SELECT document.id FROM public_documents document \
             INNER JOIN document_tags link ON link.document_id = document.id \
             WHERE link.tag_id = ?1 AND document.status != 'trashed' \
             ORDER BY document.sequence, document.id",
            source_tag_id,
        ),
        _ => return Err("集合来源类型无效".to_string()),
    };
    let Some(source_id) = source_id else {
        return Ok(Vec::new());
    };
    let mut statement = connection
        .prepare(sql)
        .map_err(|error| format!("无法准备集合成员查询：{error}"))?;
    let rows = statement
        .query_map([source_id], |row| row.get::<_, String>(0))
        .map_err(|error| format!("无法读取集合成员：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析集合成员：{error}"))
}

fn ordered_collection_member_ids(
    connection: &Connection,
    collection_id: &str,
    source_kind: &str,
    source_folder_id: Option<&str>,
    source_tag_id: Option<&str>,
) -> Result<Vec<String>, String> {
    let (sql, source_id) = match source_kind {
        "folder" => (
            "SELECT document.id FROM public_documents document \
             LEFT JOIN collection_items item ON item.collection_id = ?1 \
                AND item.document_id = document.id \
             WHERE document.folder_id = ?2 AND document.status != 'trashed' \
             ORDER BY CASE WHEN item.rank IS NULL THEN 1 ELSE 0 END, item.rank, \
                document.sequence, document.id",
            source_folder_id,
        ),
        "tag" => (
            "SELECT document.id FROM public_documents document \
             INNER JOIN document_tags link ON link.document_id = document.id \
             LEFT JOIN collection_items item ON item.collection_id = ?1 \
                AND item.document_id = document.id \
             WHERE link.tag_id = ?2 AND document.status != 'trashed' \
             ORDER BY CASE WHEN item.rank IS NULL THEN 1 ELSE 0 END, item.rank, \
                document.sequence, document.id",
            source_tag_id,
        ),
        _ => return Err("集合来源类型无效".to_string()),
    };
    let Some(source_id) = source_id else {
        return Ok(Vec::new());
    };
    let mut statement = connection
        .prepare(sql)
        .map_err(|error| format!("无法准备集合顺序查询：{error}"))?;
    let rows = statement
        .query_map(params![collection_id, source_id], |row| {
            row.get::<_, String>(0)
        })
        .map_err(|error| format!("无法读取集合顺序：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析集合顺序：{error}"))
}

fn collection_by_id(
    connection: &Connection,
    collection_id: &str,
) -> Result<Option<StoredCollection>, String> {
    type CollectionRow = (
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        String,
        bool,
        String,
        i64,
        i64,
    );
    let row: Option<CollectionRow> = connection
        .query_row(
            "SELECT collection.id, collection.name, collection.source_kind, \
                collection.source_folder_id, collection.source_tag_id, \
                CASE collection.source_kind \
                    WHEN 'folder' THEN COALESCE(folder.name, collection.source_label) \
                    ELSE COALESCE(tag.name, collection.source_label) \
                END, \
                CASE collection.source_kind \
                    WHEN 'folder' THEN folder.id IS NOT NULL \
                    ELSE tag.id IS NOT NULL \
                END, \
                collection.sort_mode, collection.created_at, collection.updated_at \
             FROM public_collections collection \
             LEFT JOIN folders folder ON folder.id = collection.source_folder_id \
             LEFT JOIN tags tag ON tag.id = collection.source_tag_id \
             WHERE collection.id = ?1",
            [collection_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("无法读取集合：{error}"))?;
    let Some((
        id,
        name,
        source_kind,
        source_folder_id,
        source_tag_id,
        source_label,
        source_available,
        sort_mode,
        created_at,
        updated_at,
    )) = row
    else {
        return Ok(None);
    };
    let ordered_document_ids = ordered_collection_member_ids(
        connection,
        &id,
        &source_kind,
        source_folder_id.as_deref(),
        source_tag_id.as_deref(),
    )?;
    Ok(Some(StoredCollection {
        id,
        name,
        source_kind: source_kind.clone(),
        source_id: if source_kind == "folder" {
            source_folder_id
        } else {
            source_tag_id
        },
        source_label,
        source_available,
        sort_mode,
        ordered_document_ids,
        created_at,
        updated_at,
    }))
}

fn list_collections_at(vault_path: &Path) -> Result<Vec<StoredCollection>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let collection_ids = {
        let mut statement = connection
            .prepare("SELECT id FROM public_collections ORDER BY created_at, name, id")
            .map_err(|error| format!("无法准备集合列表查询：{error}"))?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| format!("无法读取集合列表：{error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析集合列表：{error}"))?
    };
    collection_ids
        .iter()
        .map(|collection_id| {
            collection_by_id(&connection, collection_id)?
                .ok_or_else(|| "集合在读取过程中消失".to_string())
        })
        .collect()
}

fn create_collection_at(
    vault_path: &Path,
    input: &CreateCollectionInput,
) -> Result<StoredCollection, String> {
    let name = validate_collection_name(&input.name)?;
    let requested = validate_collection_document_ids(&input.ordered_document_ids)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始新建集合事务：{error}"))?;
    let duplicate: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM collections WHERE name = ?1)",
            [&name],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查集合名称：{error}"))?;
    if duplicate {
        return Err("已经存在同名集合".to_string());
    }

    let (source_folder_id, source_tag_id, source_label) = match input.source_kind.as_str() {
        "folder" => {
            if input.source_value != "inbox" {
                Uuid::parse_str(&input.source_value)
                    .map_err(|_| "集合来源文件夹 UUID 无效".to_string())?;
            }
            let folder_name: Option<String> = transaction
                .query_row(
                    "SELECT name FROM folders WHERE id = ?1",
                    [&input.source_value],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| format!("无法读取集合来源文件夹：{error}"))?;
            let Some(folder_name) = folder_name else {
                return Err("待保存的文件夹筛选已经不存在".to_string());
            };
            (Some(input.source_value.clone()), None, folder_name)
        }
        "tag" => {
            let (_, normalized_name) =
                validate_single_tag_name(&input.source_value, "集合来源标签")?;
            let tag: Option<(String, String)> = transaction
                .query_row(
                    "SELECT id, name FROM public_tags WHERE normalized_name = ?1 \
                     UNION ALL \
                     SELECT tag.id, tag.name FROM public_tag_aliases alias \
                     INNER JOIN tags tag ON tag.id = alias.tag_id \
                     WHERE alias.normalized_alias = ?1 LIMIT 1",
                    [&normalized_name],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|error| format!("无法读取集合来源标签：{error}"))?;
            let Some((tag_id, tag_name)) = tag else {
                return Err("待保存的标签筛选已经不存在".to_string());
            };
            (None, Some(tag_id), tag_name)
        }
        _ => return Err("集合只能保存文件夹或标签筛选".to_string()),
    };
    let members = collection_member_ids(
        &transaction,
        &input.source_kind,
        source_folder_id.as_deref(),
        source_tag_id.as_deref(),
    )?;
    let member_set: HashSet<_> = members.iter().cloned().collect();
    if !requested.is_subset(&member_set) {
        return Err("集合初始顺序包含不属于当前筛选的文档".to_string());
    }
    let mut ordered_document_ids = input.ordered_document_ids.clone();
    ordered_document_ids.extend(
        members
            .into_iter()
            .filter(|document_id| !requested.contains(document_id)),
    );
    let id = Uuid::now_v7().to_string();
    let timestamp = now_millis()?;
    transaction
        .execute(
            "INSERT INTO collections (id, name, source_kind, source_folder_id, source_tag_id, \
                source_label, sort_mode, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'manual', ?7, ?7)",
            params![
                id,
                name,
                input.source_kind,
                source_folder_id,
                source_tag_id,
                source_label,
                timestamp
            ],
        )
        .map_err(|error| format!("无法创建集合：{error}"))?;
    for (rank, document_id) in ordered_document_ids.iter().enumerate() {
        transaction
            .execute(
                "INSERT INTO collection_items (collection_id, document_id, rank) \
                 VALUES (?1, ?2, ?3)",
                params![id, document_id, rank as i64],
            )
            .map_err(|error| format!("无法保存集合初始顺序：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交新建集合：{error}"))?;
    collection_by_id(&connection, &id)?.ok_or_else(|| "新建后的集合不存在".to_string())
}

fn rename_collection_at(
    vault_path: &Path,
    input: &RenameCollectionInput,
) -> Result<StoredCollection, String> {
    Uuid::parse_str(&input.id).map_err(|_| "集合 UUID 无效".to_string())?;
    let name = validate_collection_name(&input.name)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let duplicate: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM collections WHERE name = ?1 AND id != ?2)",
            params![name, input.id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查集合名称：{error}"))?;
    if duplicate {
        return Err("已经存在同名集合".to_string());
    }
    let updated = connection
        .execute(
            "UPDATE collections SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![name, now_millis()?, input.id],
        )
        .map_err(|error| format!("无法重命名集合：{error}"))?;
    if updated != 1 {
        return Err("待重命名集合不存在".to_string());
    }
    collection_by_id(&connection, &input.id)?.ok_or_else(|| "重命名后的集合不存在".to_string())
}

fn delete_collection_at(vault_path: &Path, collection_id: &str) -> Result<(), String> {
    Uuid::parse_str(collection_id).map_err(|_| "集合 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let removed = connection
        .execute("DELETE FROM collections WHERE id = ?1", [collection_id])
        .map_err(|error| format!("无法删除集合：{error}"))?;
    if removed != 1 {
        return Err("待删除集合不存在".to_string());
    }
    Ok(())
}

fn set_collection_sort_mode_at(
    vault_path: &Path,
    input: &SetCollectionSortModeInput,
) -> Result<StoredCollection, String> {
    Uuid::parse_str(&input.collection_id).map_err(|_| "集合 UUID 无效".to_string())?;
    let sort_mode = validate_sort_mode(&input.sort_mode)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let updated = connection
        .execute(
            "UPDATE collections SET sort_mode = ?1, updated_at = ?2 WHERE id = ?3",
            params![sort_mode, now_millis()?, input.collection_id],
        )
        .map_err(|error| format!("无法保存集合排序方式：{error}"))?;
    if updated != 1 {
        return Err("集合不存在".to_string());
    }
    collection_by_id(&connection, &input.collection_id)?
        .ok_or_else(|| "保存排序方式后的集合不存在".to_string())
}

fn reorder_collection_documents_at(
    vault_path: &Path,
    input: &ReorderCollectionDocumentsInput,
) -> Result<ReorderCollectionDocumentsReceipt, String> {
    Uuid::parse_str(&input.collection_id).map_err(|_| "集合 UUID 无效".to_string())?;
    let requested = validate_collection_document_ids(&input.ordered_document_ids)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始集合重排事务：{error}"))?;
    let source: Option<(String, Option<String>, Option<String>)> = transaction
        .query_row(
            "SELECT source_kind, source_folder_id, source_tag_id FROM collections WHERE id = ?1",
            [&input.collection_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待重排集合：{error}"))?;
    let Some((source_kind, source_folder_id, source_tag_id)) = source else {
        return Err("待重排集合不存在".to_string());
    };
    if (source_kind == "folder" && source_folder_id.is_none())
        || (source_kind == "tag" && source_tag_id.is_none())
    {
        return Err("集合来源已经不存在，不能重排".to_string());
    }
    let members = collection_member_ids(
        &transaction,
        &source_kind,
        source_folder_id.as_deref(),
        source_tag_id.as_deref(),
    )?;
    let member_set: HashSet<_> = members.into_iter().collect();
    if requested != member_set {
        return Err("手动排序必须包含集合当前全部成员，且不能包含筛选外文档".to_string());
    }
    let timestamp = now_millis()?;
    transaction
        .execute(
            "UPDATE collections SET sort_mode = 'manual', updated_at = ?1 WHERE id = ?2",
            params![timestamp, input.collection_id],
        )
        .map_err(|error| format!("无法把集合切换为手动顺序：{error}"))?;
    transaction
        .execute(
            "UPDATE collection_items SET rank = rank + ?1 WHERE collection_id = ?2",
            params![
                input.ordered_document_ids.len() as i64 + 1,
                input.collection_id
            ],
        )
        .map_err(|error| format!("无法暂存集合旧顺序：{error}"))?;
    for (rank, document_id) in input.ordered_document_ids.iter().enumerate() {
        transaction
            .execute(
                "INSERT INTO collection_items (collection_id, document_id, rank) \
                 VALUES (?1, ?2, ?3) \
                 ON CONFLICT(collection_id, document_id) DO UPDATE SET rank = excluded.rank",
                params![input.collection_id, document_id, rank as i64],
            )
            .map_err(|error| format!("无法写入集合顺序：{error}"))?;
    }
    for document_id in &input.ordered_document_ids {
        disqualify_blank_draft(&transaction, document_id)?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交集合顺序：{error}"))?;
    Ok(ReorderCollectionDocumentsReceipt {
        collection_id: input.collection_id.clone(),
        document_count: input.ordered_document_ids.len(),
    })
}

fn validate_aggregate_folder_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("总集子文件夹名称不能为空".to_string());
    }
    if name.chars().count() > 80 {
        return Err("总集子文件夹名称不能超过 80 个字符".to_string());
    }
    if name.chars().any(char::is_control) {
        return Err("总集子文件夹名称包含不支持的控制字符".to_string());
    }
    Ok(name.to_string())
}

fn validate_aggregate_folder_id(folder_id: &str) -> Result<(), String> {
    Uuid::parse_str(folder_id).map_err(|_| "总集子文件夹 UUID 无效".to_string())?;
    Ok(())
}

fn aggregate_settings_from_connection(
    connection: &Connection,
) -> Result<AggregateSettings, String> {
    connection
        .query_row(
            "SELECT capacity_limit, active_folder_id, root_sort_mode, updated_at \
             FROM aggregate_settings WHERE singleton_id = 1",
            [],
            |row| {
                Ok(AggregateSettings {
                    capacity_limit: row.get(0)?,
                    active_folder_id: row.get(1)?,
                    root_sort_mode: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            },
        )
        .map_err(|error| format!("无法读取总集设置：{error}"))
}

fn stored_aggregate_folder_from_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<StoredAggregateFolder> {
    Ok(StoredAggregateFolder {
        id: row.get(0)?,
        parent_id: row.get(1)?,
        name: row.get(2)?,
        sort_mode: row.get(3)?,
        tree_rank: row.get(4)?,
        direct_document_count: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn aggregate_folder_by_id(
    connection: &Connection,
    folder_id: &str,
) -> Result<Option<StoredAggregateFolder>, String> {
    connection
        .query_row(
            "SELECT folder.id, folder.parent_id, folder.name, folder.sort_mode, \
                folder.tree_rank, \
                (SELECT COUNT(*) FROM aggregate_memberships membership \
                 JOIN public_documents document ON document.id = membership.document_id \
                 WHERE membership.folder_id = folder.id AND document.status != 'trashed' AND document.draft_visible = 1), \
                folder.created_at, folder.updated_at \
             FROM aggregate_folders folder WHERE folder.id = ?1",
            [folder_id],
            stored_aggregate_folder_from_row,
        )
        .optional()
        .map_err(|error| format!("无法读取总集子文件夹：{error}"))
}

fn aggregate_snapshot_at(vault_path: &Path) -> Result<AggregateSnapshot, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let settings = aggregate_settings_from_connection(&connection)?;
    let folders = {
        let mut statement = connection
            .prepare(
                "SELECT folder.id, folder.parent_id, folder.name, folder.sort_mode, \
                    folder.tree_rank, \
                    (SELECT COUNT(*) FROM aggregate_memberships membership \
                     JOIN public_documents document ON document.id = membership.document_id \
                     WHERE membership.folder_id = folder.id AND document.status != 'trashed' AND document.draft_visible = 1), \
                    folder.created_at, folder.updated_at \
                 FROM aggregate_folders folder \
                 ORDER BY folder.parent_id IS NOT NULL, folder.parent_id, \
                    folder.tree_rank, folder.name, folder.id",
            )
            .map_err(|error| format!("无法准备总集目录查询：{error}"))?;
        let rows = statement
            .query_map([], stored_aggregate_folder_from_row)
            .map_err(|error| format!("无法读取总集目录：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析总集目录：{error}"))?;
        rows
    };
    let memberships = {
        let mut statement = connection
            .prepare(
                "SELECT document_id, folder_id, tree_rank, created_at, updated_at \
                 FROM aggregate_memberships WHERE document_id IN (SELECT id FROM public_documents) \
                 ORDER BY folder_id, tree_rank, document_id",
            )
            .map_err(|error| format!("无法准备总集成员查询：{error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok(StoredAggregateMembership {
                    document_id: row.get(0)?,
                    folder_id: row.get(1)?,
                    tree_rank: row.get(2)?,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            })
            .map_err(|error| format!("无法读取总集成员：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析总集成员：{error}"))?;
        rows
    };
    Ok(AggregateSnapshot {
        root_id: "aggregate-root".to_string(),
        root_name: "总集".to_string(),
        settings,
        folders,
        memberships,
    })
}

fn default_aggregate_folder_name(
    transaction: &Transaction<'_>,
    timestamp: i64,
) -> Result<String, String> {
    let date: String = transaction
        .query_row(
            "SELECT strftime('%Y-%m-%d', ?1 / 1000, 'unixepoch', 'localtime')",
            [timestamp],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法生成总集默认日期：{error}"))?;
    for sequence in 1..=999_999 {
        let candidate = format!(
            "{date} {} {sequence:02}",
            crate::language::pick("集合", "Set")
        );
        let exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM aggregate_folders WHERE name = ?1)",
                [&candidate],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法检查总集默认名称：{error}"))?;
        if !exists {
            return Ok(candidate);
        }
    }
    Err("当天的总集默认名称已经用尽".to_string())
}

fn insert_aggregate_folder(
    transaction: &Transaction<'_>,
    name: &str,
    parent_id: Option<&str>,
    timestamp: i64,
) -> Result<String, String> {
    if let Some(parent_id) = parent_id {
        validate_aggregate_folder_id(parent_id)?;
        let parent_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM aggregate_folders WHERE id = ?1)",
                [parent_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法检查总集父文件夹：{error}"))?;
        if !parent_exists {
            return Err("总集父文件夹不存在".to_string());
        }
    }
    let duplicate: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM aggregate_folders WHERE name = ?1)",
            [name],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查总集子文件夹名称：{error}"))?;
    if duplicate {
        return Err("已经存在同名总集子文件夹".to_string());
    }
    let tree_rank: i64 = transaction
        .query_row(
            "SELECT 1 + COALESCE(MAX(tree_rank), -1) FROM (\
                SELECT tree_rank FROM aggregate_folders WHERE parent_id IS ?1 \
                UNION ALL \
                SELECT tree_rank FROM aggregate_memberships \
                WHERE ?1 IS NOT NULL AND folder_id = ?1\
             )",
            [parent_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法计算总集子文件夹顺序：{error}"))?;
    let id = Uuid::now_v7().to_string();
    transaction
        .execute(
            "INSERT INTO aggregate_folders (id, parent_id, name, sort_mode, tree_rank, \
                created_at, updated_at) \
             VALUES (?1, ?2, ?3, 'manual', ?4, ?5, ?5)",
            params![id, parent_id, name, tree_rank, timestamp],
        )
        .map_err(|error| format!("无法创建总集子文件夹：{error}"))?;
    // Earlier migrations create historical aggregate folders before v25 exists.
    // Keep those migration results unchanged; apply defaults only to later creations.
    let has_defaults: bool = transaction.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'folder_creation_preferences')", [], |row| row.get(0))
        .map_err(|error| format!("无法检查新建排序设置：{error}"))?;
    if has_defaults {
        let default_sort = folder_creation::defaults(transaction)?.aggregate_document_sort;
        transaction
            .execute(
                "UPDATE aggregate_folders SET sort_mode = ?1 WHERE id = ?2",
                params![default_sort, id],
            )
            .map_err(|error| format!("无法设置新总集子文件夹排序：{error}"))?;
        folder_creation::prepend_aggregate_item(
            transaction,
            parent_id,
            LibraryTreeItemInput {
                kind: "folder".into(),
                id: id.clone(),
            },
        )?;
    }
    transaction
        .execute(
            "UPDATE aggregate_settings SET active_folder_id = ?1, updated_at = ?2 \
             WHERE singleton_id = 1",
            params![id, timestamp],
        )
        .map_err(|error| format!("无法更新总集默认目标：{error}"))?;
    Ok(id)
}

fn create_aggregate_folder_at(
    vault_path: &Path,
    input: &CreateAggregateFolderInput,
) -> Result<StoredAggregateFolder, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始创建总集子文件夹事务：{error}"))?;
    let timestamp = now_millis()?;
    let name = match input.name.as_deref() {
        Some(name) => validate_aggregate_folder_name(name)?,
        None => default_aggregate_folder_name(&transaction, timestamp)?,
    };
    let id = insert_aggregate_folder(&transaction, &name, input.parent_id.as_deref(), timestamp)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交总集子文件夹：{error}"))?;
    aggregate_folder_by_id(&connection, &id)?
        .ok_or_else(|| "新建后的总集子文件夹不存在".to_string())
}

fn rename_aggregate_folder_at(
    vault_path: &Path,
    input: &RenameAggregateFolderInput,
) -> Result<StoredAggregateFolder, String> {
    validate_aggregate_folder_id(&input.id)?;
    let name = validate_aggregate_folder_name(&input.name)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始重命名总集子文件夹事务：{error}"))?;
    let duplicate: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM aggregate_folders WHERE name = ?1 AND id != ?2)",
            params![name, input.id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查总集子文件夹名称：{error}"))?;
    if duplicate {
        return Err("已经存在同名总集子文件夹".to_string());
    }
    let updated = transaction
        .execute(
            "UPDATE aggregate_folders SET name = ?1, updated_at = ?2 WHERE id = ?3",
            params![name, now_millis()?, input.id],
        )
        .map_err(|error| format!("无法重命名总集子文件夹：{error}"))?;
    if updated != 1 {
        return Err("待重命名的总集子文件夹不存在".to_string());
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交总集子文件夹重命名：{error}"))?;
    aggregate_folder_by_id(&connection, &input.id)?
        .ok_or_else(|| "重命名后的总集子文件夹不存在".to_string())
}

fn delete_aggregate_folder_at(
    vault_path: &Path,
    folder_id: &str,
) -> Result<DeleteAggregateFolderReceipt, String> {
    validate_aggregate_folder_id(folder_id)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始删除总集子文件夹事务：{error}"))?;
    let counts: Option<(i64, i64)> = transaction
        .query_row(
            "WITH RECURSIVE subtree(id) AS (\
                SELECT id FROM aggregate_folders WHERE id = ?1 \
                UNION ALL \
                SELECT child.id FROM aggregate_folders child \
                INNER JOIN subtree parent ON child.parent_id = parent.id\
             ) \
             SELECT (SELECT COUNT(*) FROM subtree), \
                    (SELECT COUNT(*) FROM aggregate_memberships membership \
                     INNER JOIN subtree ON subtree.id = membership.folder_id
                     INNER JOIN public_documents d ON d.id=membership.document_id)",
            [folder_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("无法统计总集子文件夹内容：{error}"))?;
    let Some((removed_folder_count, removed_membership_count)) = counts else {
        return Err("待删除的总集子文件夹不存在".to_string());
    };
    if removed_folder_count == 0 {
        return Err("待删除的总集子文件夹不存在".to_string());
    }
    let affected_document_ids = {
        let mut statement = transaction
            .prepare(
                "WITH RECURSIVE subtree(id) AS (\
                    SELECT id FROM aggregate_folders WHERE id = ?1 \
                    UNION ALL \
                    SELECT child.id FROM aggregate_folders child \
                    INNER JOIN subtree parent ON child.parent_id = parent.id\
                 ) \
                 SELECT membership.document_id FROM aggregate_memberships membership \
                 INNER JOIN subtree ON subtree.id = membership.folder_id \
                 ORDER BY membership.folder_id, membership.tree_rank, membership.document_id",
            )
            .map_err(|error| format!("无法准备总集文档转移：{error}"))?;
        let rows = statement
            .query_map([folder_id], |row| row.get::<_, String>(0))
            .map_err(|error| format!("无法读取待转移的总集文档：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析待转移的总集文档：{error}"))?;
        rows
    };
    if !affected_document_ids.is_empty() {
        assign_documents_to_fresh_aggregate_folders(
            &transaction,
            &affected_document_ids,
            now_millis()?,
        )?;
    }
    transaction
        .execute("DELETE FROM aggregate_folders WHERE id = ?1", [folder_id])
        .map_err(|error| format!("无法删除总集子文件夹：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交总集子文件夹删除：{error}"))?;
    Ok(DeleteAggregateFolderReceipt {
        id: folder_id.to_string(),
        removed_folder_count,
        removed_membership_count,
    })
}

fn set_aggregate_capacity_at(
    vault_path: &Path,
    input: &SetAggregateCapacityInput,
) -> Result<AggregateSettings, String> {
    if !(1..=10_000).contains(&input.capacity_limit) {
        return Err("总集容量必须在 1 到 10000 之间".to_string());
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    connection
        .execute(
            "UPDATE aggregate_settings SET capacity_limit = ?1, updated_at = ?2 \
             WHERE singleton_id = 1",
            params![input.capacity_limit, now_millis()?],
        )
        .map_err(|error| format!("无法保存总集容量：{error}"))?;
    aggregate_settings_from_connection(&connection)
}

fn set_aggregate_sort_mode_at(
    vault_path: &Path,
    input: &SetAggregateSortModeInput,
) -> Result<AggregateSnapshot, String> {
    let sort_mode = validate_sort_mode(&input.sort_mode)?;
    if let Some(folder_id) = input.folder_id.as_deref() {
        validate_aggregate_folder_id(folder_id)?;
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let timestamp = now_millis()?;
    if let Some(folder_id) = input.folder_id.as_deref() {
        let updated = connection
            .execute(
                "UPDATE aggregate_folders SET sort_mode = ?1, updated_at = ?2 WHERE id = ?3",
                params![sort_mode, timestamp, folder_id],
            )
            .map_err(|error| format!("无法保存总集子文件夹排序方式：{error}"))?;
        if updated != 1 {
            return Err("总集子文件夹不存在".to_string());
        }
    } else {
        connection
            .execute(
                "UPDATE aggregate_settings SET root_sort_mode = ?1, updated_at = ?2 \
                 WHERE singleton_id = 1",
                params![sort_mode, timestamp],
            )
            .map_err(|error| format!("无法保存总集根目录排序方式：{error}"))?;
    }
    drop(connection);
    aggregate_snapshot_at(vault_path)
}

fn reorder_aggregate_documents_at(
    vault_path: &Path,
    input: &ReorderAggregateDocumentsInput,
) -> Result<ReorderDocumentsReceipt, String> {
    validate_aggregate_folder_id(&input.folder_id)?;
    let mut requested = HashSet::new();
    for document_id in &input.ordered_document_ids {
        Uuid::parse_str(document_id).map_err(|_| "总集重排列表包含无效文档 UUID".to_string())?;
        if !requested.insert(document_id.clone()) {
            return Err("总集重排列表包含重复文档".to_string());
        }
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始总集文档重排事务：{error}"))?;
    require_aggregate_folder(&transaction, &input.folder_id)?;

    let existing = {
        let mut statement = transaction
            .prepare(
                "SELECT membership.document_id FROM aggregate_memberships membership \
                 INNER JOIN public_documents document ON document.id = membership.document_id \
                 WHERE membership.folder_id = ?1 AND document.status != 'trashed' \
                 ORDER BY membership.tree_rank, membership.document_id",
            )
            .map_err(|error| format!("无法准备总集重排验证：{error}"))?;
        let rows = statement
            .query_map([&input.folder_id], |row| row.get::<_, String>(0))
            .map_err(|error| format!("无法读取总集待重排文档：{error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析总集待重排文档：{error}"))?
    };
    let existing_set: HashSet<_> = existing.into_iter().collect();
    if requested != existing_set {
        return Err(
            "总集手动排序必须包含该子文件夹当前全部可见文档，且不能包含其他文档".to_string(),
        );
    }

    let mixed_order = {
        let mut statement = transaction
            .prepare(
                "SELECT kind, id, is_active FROM (\
                    SELECT 'folder' AS kind, folder.id AS id, folder.tree_rank AS tree_rank, \
                           0 AS is_active \
                    FROM aggregate_folders folder WHERE folder.parent_id = ?1 \
                    UNION ALL \
                    SELECT 'document' AS kind, membership.document_id AS id, \
                           membership.tree_rank AS tree_rank, \
                           CASE WHEN document.status != 'trashed' THEN 1 ELSE 0 END AS is_active \
                    FROM aggregate_memberships membership \
                    INNER JOIN public_documents document ON document.id = membership.document_id \
                    WHERE membership.folder_id = ?1\
                 ) ORDER BY tree_rank, kind, id",
            )
            .map_err(|error| format!("无法准备总集混排读取：{error}"))?;
        let rows = statement
            .query_map([&input.folder_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)? != 0,
                ))
            })
            .map_err(|error| format!("无法读取总集混排顺序：{error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析总集混排顺序：{error}"))?
    };

    let timestamp = now_millis()?;
    for document_id in &input.ordered_document_ids {
        disqualify_blank_draft(&transaction, document_id)?;
    }
    transaction
        .execute(
            "UPDATE aggregate_folders SET sort_mode = 'manual', updated_at = ?1 WHERE id = ?2",
            params![timestamp, input.folder_id],
        )
        .map_err(|error| format!("无法把总集子文件夹切换为手动顺序：{error}"))?;
    let mut reordered_documents = input.ordered_document_ids.iter();
    for (rank, (kind, id, is_active)) in mixed_order.into_iter().enumerate() {
        let id = if kind == "document" && is_active {
            reordered_documents
                .next()
                .expect("validated aggregate document count must match")
        } else {
            &id
        };
        if kind == "folder" {
            transaction
                .execute(
                    "UPDATE aggregate_folders SET tree_rank = ?1, updated_at = ?2 WHERE id = ?3",
                    params![rank as i64, timestamp, id],
                )
                .map_err(|error| format!("无法写入总集子文件夹混排位置：{error}"))?;
        } else {
            transaction
                .execute(
                    "UPDATE aggregate_memberships SET tree_rank = ?1, updated_at = ?2 \
                     WHERE document_id = ?3",
                    params![rank as i64, timestamp, id],
                )
                .map_err(|error| format!("无法写入总集文档混排位置：{error}"))?;
        }
    }
    debug_assert!(reordered_documents.next().is_none());
    transaction
        .commit()
        .map_err(|error| format!("无法提交总集文档顺序：{error}"))?;
    Ok(ReorderDocumentsReceipt {
        folder_id: input.folder_id.clone(),
        document_count: input.ordered_document_ids.len(),
    })
}

fn aggregate_tree_children(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
) -> Result<Vec<(LibraryTreeItemInput, bool)>, String> {
    let mut statement = transaction
        .prepare(
            "SELECT kind, id, is_active FROM (\
                SELECT 'folder' AS kind, folder.id AS id, folder.tree_rank AS tree_rank, \
                       1 AS is_active \
                FROM aggregate_folders folder WHERE folder.parent_id IS ?1 \
                UNION ALL \
                SELECT 'document' AS kind, membership.document_id AS id, \
                       membership.tree_rank AS tree_rank, \
                       CASE WHEN document.status != 'trashed' THEN 1 ELSE 0 END AS is_active \
                FROM aggregate_memberships membership \
                INNER JOIN public_documents document ON document.id = membership.document_id \
                WHERE ?1 IS NOT NULL AND membership.folder_id = ?1\
             ) ORDER BY tree_rank, kind, id",
        )
        .map_err(|error| format!("无法准备总集同级混排读取：{error}"))?;
    let rows = statement
        .query_map(params![parent_id], |row| {
            Ok((
                LibraryTreeItemInput {
                    kind: row.get(0)?,
                    id: row.get(1)?,
                },
                row.get::<_, i64>(2)? != 0,
            ))
        })
        .map_err(|error| format!("无法读取总集同级混排：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析总集同级混排：{error}"))
}

fn write_aggregate_tree_order(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
    ordered_active_items: &[LibraryTreeItemInput],
    timestamp: i64,
) -> Result<(), String> {
    write_aggregate_tree_order_with_time(
        transaction,
        parent_id,
        ordered_active_items,
        Some(timestamp),
    )
}

fn write_aggregate_tree_order_with_time(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
    ordered_active_items: &[LibraryTreeItemInput],
    timestamp: Option<i64>,
) -> Result<(), String> {
    let current = aggregate_tree_children(transaction, parent_id)?;
    let existing_active = current
        .iter()
        .filter(|(_, active)| *active)
        .map(|(item, _)| format!("{}:{}", item.kind, item.id))
        .collect::<HashSet<_>>();
    let requested = ordered_active_items
        .iter()
        .map(|item| format!("{}:{}", item.kind, item.id))
        .collect::<HashSet<_>>();
    if existing_active != requested || requested.len() != ordered_active_items.len() {
        return Err("总集混排必须完整包含目标层级当前全部可见文档和子文件夹".to_string());
    }

    let mut requested_items = ordered_active_items.iter();
    for (rank, (current_item, active)) in current.into_iter().enumerate() {
        let item = if active {
            requested_items
                .next()
                .expect("validated aggregate active item count must match")
        } else {
            &current_item
        };
        let updated = match item.kind.as_str() {
            "folder" => transaction.execute(
                "UPDATE aggregate_folders SET tree_rank = ?1, updated_at = COALESCE(?2, updated_at) \
                 WHERE id = ?3 AND parent_id IS ?4",
                params![rank as i64, timestamp, item.id, parent_id],
            ),
            "document" => transaction.execute(
                "UPDATE aggregate_memberships SET tree_rank = ?1, updated_at = COALESCE(?2, updated_at) \
                 WHERE document_id = ?3 AND folder_id = ?4",
                params![rank as i64, timestamp, item.id, parent_id],
            ),
            _ => return Err("总集混排包含未知项目类型".to_string()),
        }
        .map_err(|error| format!("无法写入总集同级混排位置：{error}"))?;
        if updated != 1 {
            return Err("总集混排项目在写入前发生变化".to_string());
        }
    }
    debug_assert!(requested_items.next().is_none());
    Ok(())
}

fn move_aggregate_tree_item_at(
    vault_path: &Path,
    input: &MoveAggregateTreeItemInput,
) -> Result<MoveLibraryTreeItemReceipt, String> {
    if input.item.kind != "document" && input.item.kind != "folder" {
        return Err("总集拖动项目类型无效".to_string());
    }
    Uuid::parse_str(&input.item.id).map_err(|_| "总集拖动项目 UUID 无效".to_string())?;
    if let Some(target_parent_id) = input.target_parent_id.as_deref() {
        validate_aggregate_folder_id(target_parent_id)?;
    } else if input.item.kind == "document" {
        return Err("总集文档必须归属于一个总集子文件夹".to_string());
    }
    let mut requested = HashSet::new();
    for item in &input.ordered_items {
        if item.kind != "document" && item.kind != "folder" {
            return Err("总集混排包含未知项目类型".to_string());
        }
        Uuid::parse_str(&item.id).map_err(|_| "总集混排包含无效 UUID".to_string())?;
        if !requested.insert(format!("{}:{}", item.kind, item.id)) {
            return Err("总集混排包含重复项目".to_string());
        }
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始总集资料树移动事务：{error}"))?;
    if let Some(target_parent_id) = input.target_parent_id.as_deref() {
        require_aggregate_folder(&transaction, target_parent_id)?;
    }
    let source_parent_id = if input.item.kind == "document" {
        transaction
            .query_row(
                "SELECT folder_id FROM aggregate_memberships WHERE document_id = ?1",
                [&input.item.id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| format!("无法读取总集文档来源层级：{error}"))?
            .map(Some)
            .ok_or_else(|| "待移动文档不在总集中".to_string())?
    } else {
        transaction
            .query_row(
                "SELECT parent_id FROM aggregate_folders WHERE id = ?1",
                [&input.item.id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(|error| format!("无法读取总集文件夹来源层级：{error}"))?
            .ok_or_else(|| "待移动总集子文件夹不存在".to_string())?
    };
    if source_parent_id != input.expected_source_parent_id {
        return Err("总集项目已在另一个窗口移动，请按刷新后的目录重试".to_string());
    }
    if input.item.kind == "folder" {
        if input.target_parent_id.as_deref() == Some(input.item.id.as_str()) {
            return Err("总集子文件夹不能移动到自身内部".to_string());
        }
        if let Some(target_parent_id) = input.target_parent_id.as_deref() {
            let creates_cycle: bool = transaction
                .query_row(
                    "WITH RECURSIVE ancestors(id, parent_id) AS (\
                        SELECT id, parent_id FROM aggregate_folders WHERE id = ?1 \
                        UNION ALL \
                        SELECT parent.id, parent.parent_id FROM aggregate_folders parent \
                        INNER JOIN ancestors child ON child.parent_id = parent.id\
                     ) SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = ?2)",
                    params![target_parent_id, input.item.id],
                    |row| row.get(0),
                )
                .map_err(|error| format!("无法检查总集文件夹循环层级：{error}"))?;
            if creates_cycle {
                return Err("总集子文件夹不能移动到自己的后代中".to_string());
            }
        }
    }

    let timestamp = now_millis()?;
    let next_target_rank: i64 = transaction
        .query_row(
            "SELECT 1 + COALESCE(MAX(tree_rank), -1) FROM (\
                SELECT tree_rank FROM aggregate_folders WHERE parent_id IS ?1 \
                UNION ALL \
                SELECT tree_rank FROM aggregate_memberships \
                WHERE ?1 IS NOT NULL AND folder_id = ?1\
             )",
            params![input.target_parent_id.as_deref()],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法计算总集移动目标位置：{error}"))?;
    if input.item.kind == "folder" {
        transaction
            .execute(
                "UPDATE aggregate_folders SET parent_id = ?1, tree_rank = ?2, updated_at = ?3 \
                 WHERE id = ?4",
                params![
                    input.target_parent_id,
                    next_target_rank,
                    timestamp,
                    input.item.id
                ],
            )
            .map_err(|error| format!("无法移动总集子文件夹：{error}"))?;
    } else {
        transaction
            .execute(
                "UPDATE aggregate_memberships SET folder_id = ?1, tree_rank = ?2, \
                    updated_at = ?3 WHERE document_id = ?4",
                params![
                    input.target_parent_id,
                    next_target_rank,
                    timestamp,
                    input.item.id
                ],
            )
            .map_err(|error| format!("无法移动总集文档：{error}"))?;
    }

    write_aggregate_tree_order(
        &transaction,
        input.target_parent_id.as_deref(),
        &input.ordered_items,
        timestamp,
    )?;
    if source_parent_id != input.target_parent_id {
        let source_order = aggregate_tree_children(&transaction, source_parent_id.as_deref())?
            .into_iter()
            .filter(|(_, active)| *active)
            .map(|(item, _)| item)
            .collect::<Vec<_>>();
        write_aggregate_tree_order(
            &transaction,
            source_parent_id.as_deref(),
            &source_order,
            timestamp,
        )?;
    }
    if let Some(target_parent_id) = input.target_parent_id.as_deref() {
        transaction
            .execute(
                "UPDATE aggregate_folders SET sort_mode = 'manual', updated_at = ?1 \
                 WHERE id = ?2",
                params![timestamp, target_parent_id],
            )
            .map_err(|error| format!("无法把总集目标文件夹切换为手动顺序：{error}"))?;
        transaction
            .execute(
                "UPDATE aggregate_settings SET active_folder_id = ?1, updated_at = ?2 \
                 WHERE singleton_id = 1",
                params![target_parent_id, timestamp],
            )
            .map_err(|error| format!("无法更新总集默认目标：{error}"))?;
    } else {
        transaction
            .execute(
                "UPDATE aggregate_settings SET root_sort_mode = 'manual', updated_at = ?1 \
                 WHERE singleton_id = 1",
                [timestamp],
            )
            .map_err(|error| format!("无法把总集根层切换为手动顺序：{error}"))?;
    }
    if input.item.kind == "document" {
        disqualify_blank_draft(&transaction, &input.item.id)?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交总集资料树移动：{error}"))?;
    Ok(MoveLibraryTreeItemReceipt {
        item_kind: input.item.kind.clone(),
        item_id: input.item.id.clone(),
        source_parent_id,
        target_parent_id: input.target_parent_id.clone(),
        target_item_count: input.ordered_items.len(),
    })
}

fn require_assignable_aggregate_document(
    transaction: &Transaction<'_>,
    document_id: &str,
) -> Result<(), String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    let status: Option<String> = transaction
        .query_row(
            "SELECT status FROM public_documents WHERE id = ?1",
            [document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法检查待加入总集的文档：{error}"))?;
    match status.as_deref() {
        None => Err("待加入总集的文档不存在".to_string()),
        Some("trashed") => Err("回收站中的文档不能加入总集，请先恢复".to_string()),
        Some(_) => Ok(()),
    }
}

fn require_aggregate_folder(transaction: &Transaction<'_>, folder_id: &str) -> Result<(), String> {
    validate_aggregate_folder_id(folder_id)?;
    let exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM aggregate_folders WHERE id = ?1)",
            [folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查总集目标文件夹：{error}"))?;
    if !exists {
        return Err("总集目标文件夹不存在".to_string());
    }
    Ok(())
}

fn assign_aggregate_membership(
    transaction: &Transaction<'_>,
    document_id: &str,
    folder_id: &str,
    timestamp: i64,
) -> Result<(Option<String>, bool), String> {
    let previous_folder_id: Option<String> = transaction
        .query_row(
            "SELECT folder_id FROM aggregate_memberships WHERE document_id = ?1",
            [document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取文档现有总集归属：{error}"))?;
    let changed = previous_folder_id.as_deref() != Some(folder_id);
    if changed {
        let tree_rank: i64 = transaction
            .query_row(
                "SELECT 1 + COALESCE(MAX(tree_rank), -1) FROM (\
                    SELECT tree_rank FROM aggregate_memberships WHERE folder_id = ?1 \
                    UNION ALL \
                    SELECT tree_rank FROM aggregate_folders WHERE parent_id = ?1\
                 )",
                [folder_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法计算总集成员顺序：{error}"))?;
        transaction
            .execute(
                "INSERT INTO aggregate_memberships (document_id, folder_id, tree_rank, \
                    created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4) \
                 ON CONFLICT(document_id) DO UPDATE SET \
                    folder_id = excluded.folder_id, tree_rank = excluded.tree_rank, \
                    updated_at = excluded.updated_at",
                params![document_id, folder_id, tree_rank, timestamp],
            )
            .map_err(|error| format!("无法保存文档总集归属：{error}"))?;
        transaction
            .execute(
                "UPDATE aggregate_folders SET updated_at = ?1 WHERE id = ?2",
                params![timestamp, folder_id],
            )
            .map_err(|error| format!("无法更新时间总集目标文件夹：{error}"))?;
    }
    transaction
        .execute(
            "UPDATE aggregate_settings SET active_folder_id = ?1, updated_at = ?2 \
             WHERE singleton_id = 1",
            params![folder_id, timestamp],
        )
        .map_err(|error| format!("无法更新总集默认目标：{error}"))?;
    Ok((previous_folder_id, changed))
}

fn assign_documents_to_fresh_aggregate_folders(
    transaction: &Transaction<'_>,
    document_ids: &[String],
    timestamp: i64,
) -> Result<Vec<String>, String> {
    if document_ids.is_empty() {
        return Ok(Vec::new());
    }
    let capacity_limit: i64 = transaction
        .query_row(
            "SELECT capacity_limit FROM aggregate_settings WHERE singleton_id = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法读取总集容量：{error}"))?;
    let capacity_limit = usize::try_from(capacity_limit)
        .ok()
        .filter(|capacity| *capacity > 0)
        .ok_or_else(|| "总集容量设置无效".to_string())?;
    let mut created_folder_ids = Vec::new();
    for chunk in document_ids.chunks(capacity_limit) {
        let name = default_aggregate_folder_name(transaction, timestamp)?;
        let folder_id = insert_aggregate_folder(transaction, &name, None, timestamp)?;
        for document_id in chunk {
            assign_aggregate_membership(transaction, document_id, &folder_id, timestamp)?;
        }
        created_folder_ids.push(folder_id);
    }
    Ok(created_folder_ids)
}

fn auto_assign_aggregate_membership(
    transaction: &Transaction<'_>,
    document_id: &str,
    timestamp: i64,
) -> Result<AggregateAssignmentReceipt, String> {
    let previous_folder_id: Option<String> = transaction
        .query_row(
            "SELECT folder_id FROM aggregate_memberships WHERE document_id = ?1",
            [document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取文档现有总集归属：{error}"))?;
    if let Some(folder_id) = previous_folder_id {
        return Ok(AggregateAssignmentReceipt {
            document_id: document_id.to_string(),
            folder_id: folder_id.clone(),
            previous_folder_id: Some(folder_id),
            created_folder: false,
            changed: false,
        });
    }
    let (capacity_limit, active_folder_id): (i64, Option<String>) = transaction
        .query_row(
            "SELECT capacity_limit, active_folder_id FROM aggregate_settings \
             WHERE singleton_id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| format!("无法读取总集自动归档设置：{error}"))?;
    let reusable_folder_id = if let Some(folder_id) = active_folder_id {
        let document_count: Option<i64> = transaction
            .query_row(
                "SELECT (SELECT COUNT(*) FROM aggregate_memberships WHERE folder_id = ?1) \
                 FROM aggregate_folders WHERE id = ?1",
                [&folder_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("无法检查总集默认目标容量：{error}"))?;
        document_count
            .filter(|count| *count < capacity_limit)
            .map(|_| folder_id)
    } else {
        None
    };
    let (folder_id, created_folder) = match reusable_folder_id {
        Some(folder_id) => (folder_id, false),
        None => {
            let name = default_aggregate_folder_name(transaction, timestamp)?;
            (
                insert_aggregate_folder(transaction, &name, None, timestamp)?,
                true,
            )
        }
    };
    let (_, changed) =
        assign_aggregate_membership(transaction, document_id, &folder_id, timestamp)?;
    let sort_mode: String = transaction
        .query_row(
            "SELECT sort_mode FROM aggregate_folders WHERE id = ?1",
            [&folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查新建文档总集排序：{error}"))?;
    if sort_mode == "manual" {
        folder_creation::prepend_aggregate_item(
            transaction,
            Some(&folder_id),
            LibraryTreeItemInput {
                kind: "document".into(),
                id: document_id.into(),
            },
        )?;
    }
    Ok(AggregateAssignmentReceipt {
        document_id: document_id.to_string(),
        folder_id,
        previous_folder_id: None,
        created_folder,
        changed,
    })
}

pub(crate) fn stage_import_documents_in_aggregate(
    transaction: &Transaction<'_>,
    document_ids: &[String],
    timestamp: i64,
) -> Result<String, String> {
    if document_ids.is_empty() {
        return Err("没有成功导入的文档，不能建立总集归属".to_string());
    }
    for document_id in document_ids {
        require_assignable_aggregate_document(transaction, document_id)?;
    }
    let recent_batch_folder_id: Option<String> = transaction
        .query_row(
            "SELECT batch.aggregate_folder_id FROM import_batches batch \
             INNER JOIN aggregate_folders folder ON folder.id = batch.aggregate_folder_id \
             WHERE batch.last_success_at <= ?1 \
               AND batch.last_success_at >= ?1 - ?2 \
             ORDER BY batch.last_success_at DESC, batch.id DESC LIMIT 1",
            params![timestamp, IMPORT_BATCH_REUSE_WINDOW_MS],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取导入文档的最近总集批次：{error}"))?;
    let folder_id = if let Some(folder_id) = recent_batch_folder_id {
        folder_id
    } else {
        let (capacity_limit, active_folder_id): (i64, Option<String>) = transaction
            .query_row(
                "SELECT capacity_limit, active_folder_id FROM aggregate_settings \
                 WHERE singleton_id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| format!("无法读取导入文档的总集设置：{error}"))?;
        let reusable_folder_id = if let Some(folder_id) = active_folder_id {
            let document_count: Option<i64> = transaction
                .query_row(
                    "SELECT (SELECT COUNT(*) FROM aggregate_memberships WHERE folder_id = ?1) \
                     FROM aggregate_folders WHERE id = ?1",
                    [&folder_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| format!("无法检查导入文档的总集目标容量：{error}"))?;
            document_count
                .filter(|count| *count < capacity_limit)
                .map(|_| folder_id)
        } else {
            None
        };
        match reusable_folder_id {
            Some(folder_id) => folder_id,
            None => {
                let name = default_aggregate_folder_name(transaction, timestamp)?;
                insert_aggregate_folder(transaction, &name, None, timestamp)?
            }
        }
    };
    for document_id in document_ids {
        assign_aggregate_membership(transaction, document_id, &folder_id, timestamp)?;
    }
    Ok(folder_id)
}

fn assign_document_to_aggregate_at(
    vault_path: &Path,
    input: &AssignDocumentToAggregateInput,
) -> Result<AggregateAssignmentReceipt, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始设置文档总集归属事务：{error}"))?;
    require_assignable_aggregate_document(&transaction, &input.document_id)?;
    require_aggregate_folder(&transaction, &input.folder_id)?;
    let (previous_folder_id, changed) = assign_aggregate_membership(
        &transaction,
        &input.document_id,
        &input.folder_id,
        now_millis()?,
    )?;
    if changed
        && aggregate_folder_by_id(&transaction, &input.folder_id)?
            .is_some_and(|folder| folder.sort_mode == "manual")
    {
        folder_creation::prepend_aggregate_item(
            &transaction,
            Some(&input.folder_id),
            LibraryTreeItemInput {
                kind: "document".into(),
                id: input.document_id.clone(),
            },
        )?;
    }
    disqualify_blank_draft(&transaction, &input.document_id)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交文档总集归属：{error}"))?;
    Ok(AggregateAssignmentReceipt {
        document_id: input.document_id.clone(),
        folder_id: input.folder_id.clone(),
        previous_folder_id,
        created_folder: false,
        changed,
    })
}

fn auto_assign_document_to_aggregate_at(
    vault_path: &Path,
    document_id: &str,
) -> Result<AggregateAssignmentReceipt, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始自动加入总集事务：{error}"))?;
    require_assignable_aggregate_document(&transaction, document_id)?;
    let timestamp = now_millis()?;
    let receipt = auto_assign_aggregate_membership(&transaction, document_id, timestamp)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交自动加入总集：{error}"))?;
    Ok(receipt)
}

pub(crate) fn assign_import_batch_to_aggregate_at(
    vault_path: &Path,
    document_ids: &[String],
    timestamp: i64,
) -> Result<ImportBatchAssignmentReceipt, String> {
    if document_ids.is_empty() {
        return Err("没有成功导入的文档，不能创建导入批次".to_string());
    }
    if timestamp < 0 {
        return Err("导入批次时间无效".to_string());
    }
    let mut seen = HashSet::new();
    let document_ids = document_ids
        .iter()
        .filter(|document_id| seen.insert((*document_id).clone()))
        .cloned()
        .collect::<Vec<_>>();

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始收束导入批次事务：{error}"))?;
    for document_id in &document_ids {
        require_assignable_aggregate_document(&transaction, document_id)?;
    }

    let mut preassigned_import_folder_id: Option<String> = None;
    let mut all_share_import_folder = true;
    for document_id in &document_ids {
        let assignment: Option<(String, Option<i64>)> = transaction
            .query_row(
                "SELECT membership.folder_id, document.imported_at \
                 FROM public_documents document \
                 LEFT JOIN aggregate_memberships membership \
                    ON membership.document_id = document.id \
                 WHERE document.id = ?1",
                [document_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("无法读取导入文档预分配的总集归属：{error}"))?;
        let Some((folder_id, Some(_))) = assignment else {
            all_share_import_folder = false;
            break;
        };
        match preassigned_import_folder_id.as_deref() {
            None => preassigned_import_folder_id = Some(folder_id),
            Some(existing) if existing == folder_id => {}
            Some(_) => {
                all_share_import_folder = false;
                break;
            }
        }
    }
    if !all_share_import_folder {
        preassigned_import_folder_id = None;
    }

    let reusable_batch: Option<(String, String, i64)> = transaction
        .query_row(
            "SELECT batch.id, batch.aggregate_folder_id, batch.started_at \
             FROM import_batches batch \
             INNER JOIN aggregate_folders folder ON folder.id = batch.aggregate_folder_id \
             WHERE batch.last_success_at <= ?1 \
               AND batch.last_success_at >= ?1 - ?2 \
             ORDER BY batch.last_success_at DESC, batch.id DESC LIMIT 1",
            params![timestamp, IMPORT_BATCH_REUSE_WINDOW_MS],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取最近导入批次：{error}"))?;

    let (batch_id, aggregate_folder_id, started_at, reused) =
        if let Some((batch_id, folder_id, started_at)) = reusable_batch {
            transaction
                .execute(
                    "UPDATE import_batches SET last_success_at = ?1, \
                        invocation_count = invocation_count + 1 WHERE id = ?2",
                    params![timestamp, batch_id],
                )
                .map_err(|error| format!("无法续用最近导入批次：{error}"))?;
            (batch_id, folder_id, started_at, true)
        } else {
            let (capacity_limit, active_folder_id): (i64, Option<String>) = transaction
                .query_row(
                    "SELECT capacity_limit, active_folder_id FROM aggregate_settings \
                     WHERE singleton_id = 1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(|error| format!("无法读取总集导入设置：{error}"))?;
            let reusable_folder_id = if let Some(folder_id) = active_folder_id {
                let document_count: Option<i64> = transaction
                    .query_row(
                        "SELECT (SELECT COUNT(*) FROM aggregate_memberships \
                            WHERE folder_id = ?1) \
                         FROM aggregate_folders WHERE id = ?1",
                        [&folder_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|error| format!("无法检查总集导入目标容量：{error}"))?;
                document_count
                    .filter(|count| *count < capacity_limit)
                    .map(|_| folder_id)
            } else {
                None
            };
            let folder_id = match preassigned_import_folder_id.or(reusable_folder_id) {
                Some(folder_id) => folder_id,
                None => {
                    let name = default_aggregate_folder_name(&transaction, timestamp)?;
                    insert_aggregate_folder(&transaction, &name, None, timestamp)?
                }
            };
            let batch_id = Uuid::now_v7().to_string();
            transaction
                .execute(
                    "INSERT INTO import_batches (id, aggregate_folder_id, started_at, \
                        last_success_at, invocation_count) VALUES (?1, ?2, ?3, ?3, 1)",
                    params![batch_id, folder_id, timestamp],
                )
                .map_err(|error| format!("无法创建导入批次：{error}"))?;
            (batch_id, folder_id, timestamp, false)
        };

    for document_id in &document_ids {
        assign_aggregate_membership(&transaction, document_id, &aggregate_folder_id, timestamp)?;
        transaction
            .execute(
                "INSERT INTO import_batch_documents (batch_id, document_id, added_at) \
                 VALUES (?1, ?2, ?3)",
                params![batch_id, document_id, timestamp],
            )
            .map_err(|error| format!("无法记录导入批次文档：{error}"))?;
    }
    let aggregate_folder_name: String = transaction
        .query_row(
            "SELECT name FROM aggregate_folders WHERE id = ?1",
            [&aggregate_folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法读取导入批次的总集目标：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交导入批次：{error}"))?;

    Ok(ImportBatchAssignmentReceipt {
        batch_id,
        aggregate_folder_id,
        aggregate_folder_name,
        reused,
        started_at,
        last_success_at: timestamp,
        reuse_expires_at: timestamp.saturating_add(IMPORT_BATCH_REUSE_WINDOW_MS),
        assigned_document_ids: document_ids,
    })
}

fn remove_document_from_aggregate_at(
    _vault_path: &Path,
    document_id: &str,
) -> Result<bool, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    Err("每篇文档必须保留一个总集子文件夹归属；可以将它移动到其他总集子文件夹".to_string())
}

fn validate_document_relation_type(value: &str) -> Result<&str, String> {
    match value {
        "sequel_of" | "derived_from" | "related_to" => Ok(value),
        _ => Err("文档关系类型无效".to_string()),
    }
}

fn document_relation_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredDocumentRelation> {
    Ok(StoredDocumentRelation {
        id: row.get(0)?,
        from_document_id: row.get(1)?,
        to_document_id: row.get(2)?,
        relation_type: row.get(3)?,
        direction: row.get(4)?,
        related_document_id: row.get(5)?,
        related_title: row.get(6)?,
        related_status: row.get(7)?,
        created_at: row.get(8)?,
    })
}

fn document_relation_by_id(
    connection: &Connection,
    relation_id: &str,
    perspective_document_id: &str,
) -> Result<Option<StoredDocumentRelation>, String> {
    connection
        .query_row(
            "SELECT relation.id, relation.from_document_id, relation.to_document_id, \
                relation.relation_type, \
                CASE WHEN relation.relation_type = 'related_to' THEN 'mutual' \
                     WHEN relation.from_document_id = ?2 THEN 'outgoing' ELSE 'incoming' END, \
                related.id, related.title, related.status, relation.created_at \
             FROM document_relations relation \
             JOIN public_documents related ON related.id = \
                CASE WHEN relation.from_document_id = ?2 \
                     THEN relation.to_document_id ELSE relation.from_document_id END \
             WHERE relation.id = ?1 AND ?2 IN (SELECT id FROM public_documents) \
               AND (relation.from_document_id = ?2 OR relation.to_document_id = ?2)",
            params![relation_id, perspective_document_id],
            document_relation_from_row,
        )
        .optional()
        .map_err(|error| format!("无法读取文档关系：{error}"))
}

fn list_document_relations_at(
    vault_path: &Path,
    document_id: &str,
) -> Result<Vec<StoredDocumentRelation>, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM public_documents WHERE id = ?1)",
            [document_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查关系文档：{error}"))?;
    if !exists {
        return Err("待查看关系的文档不存在".to_string());
    }
    let mut statement = connection
        .prepare(
            "SELECT relation.id, relation.from_document_id, relation.to_document_id, \
                relation.relation_type, \
                CASE WHEN relation.relation_type = 'related_to' THEN 'mutual' \
                     WHEN relation.from_document_id = ?1 THEN 'outgoing' ELSE 'incoming' END, \
                related.id, related.title, related.status, relation.created_at \
             FROM document_relations relation \
             JOIN public_documents related ON related.id = \
                CASE WHEN relation.from_document_id = ?1 \
                     THEN relation.to_document_id ELSE relation.from_document_id END \
             WHERE (relation.from_document_id = ?1 OR relation.to_document_id = ?1) AND ?1 IN (SELECT id FROM public_documents) \
             ORDER BY CASE relation.relation_type \
                        WHEN 'sequel_of' THEN 0 WHEN 'derived_from' THEN 1 ELSE 2 END, \
                      relation.created_at, relation.id",
        )
        .map_err(|error| format!("无法准备文档关系查询：{error}"))?;
    let rows = statement
        .query_map([document_id], document_relation_from_row)
        .map_err(|error| format!("无法读取文档关系列表：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析文档关系列表：{error}"))
}

fn create_document_relation_at(
    vault_path: &Path,
    input: &CreateDocumentRelationInput,
) -> Result<StoredDocumentRelation, String> {
    Uuid::parse_str(&input.from_document_id).map_err(|_| "来源文档 UUID 无效".to_string())?;
    Uuid::parse_str(&input.to_document_id).map_err(|_| "目标文档 UUID 无效".to_string())?;
    let relation_type = validate_document_relation_type(&input.relation_type)?;
    if input.from_document_id == input.to_document_id {
        return Err("文档不能与自身建立关系".to_string());
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始新建文档关系事务：{error}"))?;
    for (document_id, label) in [
        (&input.from_document_id, "当前文档"),
        (&input.to_document_id, "目标文档"),
    ] {
        let status: Option<String> = transaction
            .query_row(
                "SELECT status FROM public_documents WHERE id = ?1",
                [document_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("无法检查{label}：{error}"))?;
        match status.as_deref() {
            None => return Err(format!("{label}不存在")),
            Some("trashed") => return Err(format!("{label}在回收站中，请先恢复后再建立关系")),
            Some(_) => {}
        }
    }
    let (from_document_id, to_document_id) =
        if relation_type == "related_to" && input.from_document_id > input.to_document_id {
            (input.to_document_id.clone(), input.from_document_id.clone())
        } else {
            (input.from_document_id.clone(), input.to_document_id.clone())
        };
    let duplicate: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM document_relations \
             WHERE from_document_id = ?1 AND to_document_id = ?2 AND relation_type = ?3)",
            params![from_document_id, to_document_id, relation_type],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查重复文档关系：{error}"))?;
    if duplicate {
        return Err("这项文档关系已经存在".to_string());
    }
    let id = Uuid::now_v7().to_string();
    transaction
        .execute(
            "INSERT INTO document_relations (id, from_document_id, to_document_id, \
                relation_type, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                id,
                from_document_id,
                to_document_id,
                relation_type,
                now_millis()?
            ],
        )
        .map_err(|error| format!("无法创建文档关系：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交文档关系：{error}"))?;
    document_relation_by_id(&connection, &id, &input.from_document_id)?
        .ok_or_else(|| "新建后的文档关系不存在".to_string())
}

fn delete_document_relation_at(vault_path: &Path, relation_id: &str) -> Result<(), String> {
    Uuid::parse_str(relation_id).map_err(|_| "文档关系 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let removed = connection
        .execute(
            "DELETE FROM document_relations WHERE id = ?1 AND from_document_id IN (SELECT id FROM public_documents) AND to_document_id IN (SELECT id FROM public_documents)",
            [relation_id],
        )
        .map_err(|error| format!("无法移除文档关系：{error}"))?;
    if removed != 1 {
        return Err("待移除的文档关系不存在".to_string());
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn create_document_at(vault_path: &Path, body: &str) -> Result<StoredDocument, String> {
    create_document_in_folder_at(vault_path, body, "inbox")
}

pub(crate) fn create_document_in_folder_at(
    vault_path: &Path,
    body: &str,
    folder_id: &str,
) -> Result<StoredDocument, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始创建文档事务：{error}"))?;
    let exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
            [folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查新建目标文件夹：{error}"))?;
    if !exists {
        return Err("新建目标文件夹已不存在，未创建文档".to_string());
    }
    let status = if folder_id == "inbox" {
        "inbox"
    } else {
        "organized"
    };
    let id = Uuid::now_v7().to_string();
    let number = draft_lifecycle::allocate_number(&transaction)?;
    let title = format!("无标题 {number}");
    let timestamp = now_millis()?;
    let hash = content_hash(body);
    let sequence: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(sequence), -1) + 1 FROM documents WHERE folder_id = ?1",
            [folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法计算文档顺序：{error}"))?;
    transaction
        .execute(
            "INSERT INTO documents (\
                id, title, title_origin, body, status, document_type, folder_id, \
                created_at, updated_at, content_hash, sequence, blank_draft_number, blank_draft_recyclable, \
                draft_session, draft_closed, draft_visible\
             ) VALUES (?1, ?2, 'temporary', ?3, ?11, '未分类', ?10, ?4, ?4, ?5, ?6, ?7, 1, ?8, 0, ?9)",
            params![id, title, body, timestamp, hash, sequence, number, draft_lifecycle::session_id(), !body.is_empty(), folder_id, status],
        )
        .map_err(|error| format!("无法创建文档：{error}"))?;
    crate::asset::sync_document_asset_links(&transaction, &id, body)?;
    auto_assign_aggregate_membership(&transaction, &id, timestamp)?;
    if scope_sort_mode(&transaction, Some(folder_id))? == "manual" {
        folder_creation::prepend_library_item(
            &transaction,
            Some(folder_id),
            LibraryTreeItemInput {
                kind: "document".into(),
                id: id.clone(),
            },
        )?;
    }
    let stored = get_document(&transaction, &id)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交新文档：{error}"))?;

    Ok(stored)
}

fn insert_revision(
    transaction: &Transaction<'_>,
    document_id: &str,
    reason: &str,
    created_at: i64,
) -> Result<String, String> {
    let snapshot: Option<(String, String, String, String)> = transaction
        .query_row(
            "SELECT title, body, document_type, COALESCE(folder_id, 'inbox') \
             FROM documents WHERE id = ?1",
            [document_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待创建历史的文档：{error}"))?;
    let Some((title, body, kind, folder_id)) = snapshot else {
        return Err("无法为不存在的文档创建历史版本".to_string());
    };
    insert_revision_snapshot(
        transaction, document_id, reason, created_at, (&title, &body, &kind, &folder_id),
    )
}

fn insert_revision_snapshot(
    transaction: &Transaction<'_>,
    document_id: &str,
    reason: &str,
    created_at: i64,
    (title, body, kind, folder_id): (&str, &str, &str, &str),
) -> Result<String, String> {
    let body_hash = content_hash(body);
    let existing: Option<(String, i64, String, String, String, String)> = transaction
        .query_row(
            "SELECT id, created_at, reason, title, document_type, COALESCE(folder_id, 'inbox') \
             FROM revisions WHERE document_id = ?1 AND body_hash = ?2 \
             AND reason NOT IN ('before_ai_title', 'before_manual_title') \
             ORDER BY created_at DESC, id DESC LIMIT 1",
            params![document_id, body_hash],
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
        .map_err(|error| format!("无法检查相同正文历史：{error}"))?;
    if let Some((
        revision_id,
        previous_at,
        previous_reason,
        previous_title,
        previous_kind,
        previous_folder,
    )) = existing
    {
        // A side draft can return with snapshots older than the matching main
        // revision. Keep the newer header as the default restore target.
        if created_at < previous_at {
            transaction.execute(
                "INSERT INTO revision_occurrences (id, revision_id, created_at, reason, title, document_type, folder_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![Uuid::now_v7().to_string(), revision_id, created_at, reason, title, kind, folder_id],
            ).map_err(|error| format!("无法保存侧稿历史记录：{error}"))?;
            return Ok(revision_id);
        }
        transaction
            .execute(
                "INSERT INTO revision_occurrences (id, revision_id, created_at, reason, title, document_type, folder_id) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    Uuid::now_v7().to_string(),
                    revision_id,
                    previous_at,
                    previous_reason,
                    previous_title,
                    previous_kind,
                    previous_folder
                ],
            )
            .map_err(|error| format!("无法记录相同正文历史的产生时间：{error}"))?;
        transaction
            .execute(
                "UPDATE revisions SET created_at = ?1, reason = ?2, title = ?3, \
                 document_type = ?4, folder_id = ?5 WHERE id = ?6",
                params![created_at, reason, title, kind, folder_id, revision_id],
            )
            .map_err(|error| format!("无法更新相同正文历史入口：{error}"))?;
        return Ok(revision_id);
    }
    let revision_id = Uuid::now_v7().to_string();
    transaction
        .execute(
            "INSERT INTO revisions (id, document_id, created_at, reason, title, body, document_type, folder_id, body_hash) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                revision_id,
                document_id,
                created_at,
                reason,
                title,
                body,
                kind,
                folder_id,
                body_hash
            ],
        )
        .map_err(|error| format!("无法创建历史版本：{error}"))?;
    Ok(revision_id)
}

pub(crate) fn insert_title_revision(
    transaction: &Transaction<'_>,
    document_id: &str,
    reason: &str,
    created_at: i64,
) -> Result<String, String> {
    let revision_id = Uuid::now_v7().to_string();
    let inserted = transaction
        .execute(
            "INSERT INTO title_revisions (id, document_id, created_at, reason, title) \
             SELECT ?1, id, ?2, ?3, title FROM documents WHERE id = ?4",
            params![revision_id, created_at, reason, document_id],
        )
        .map_err(|error| format!("无法创建标题历史：{error}"))?;
    if inserted != 1 {
        return Err("无法为不存在的文档创建标题历史".to_string());
    }
    Ok(revision_id)
}

fn validate_queued_ai_job_for_application(
    transaction: &Transaction<'_>,
    job_id: Option<&str>,
    document_id: &str,
    expected_kind: &str,
) -> Result<(), String> {
    let Some(job_id) = job_id else {
        return Ok(());
    };
    Uuid::parse_str(job_id).map_err(|_| "AI 队列任务 UUID 无效".to_string())?;
    let job: Option<(String, String, String)> = transaction
        .query_row(
            "SELECT document_id, kind, status FROM ai_jobs WHERE id = ?1",
            [job_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| format!("无法验证 AI 队列候选：{error}"))?;
    let Some((job_document_id, kind, status)) = job else {
        return Err("AI 队列候选不存在".to_string());
    };
    if job_document_id != document_id || kind != expected_kind || status != "awaiting_review" {
        return Err("AI 队列候选与当前操作不匹配或已经处理".to_string());
    }
    Ok(())
}

fn mark_queued_ai_job_applied(
    transaction: &Transaction<'_>,
    job_id: Option<&str>,
    timestamp: i64,
) -> Result<(), String> {
    let Some(job_id) = job_id else {
        return Ok(());
    };
    let changed = transaction
        .execute(
            "UPDATE ai_jobs SET status = 'applied', finished_at = ?1 \
             WHERE id = ?2 AND status = 'awaiting_review'",
            params![timestamp, job_id],
        )
        .map_err(|error| format!("无法记录 AI 队列候选应用状态：{error}"))?;
    if changed != 1 {
        return Err("AI 队列候选状态已变化，未提交文档修改".to_string());
    }
    Ok(())
}

fn maybe_insert_periodic_revision(
    transaction: &Transaction<'_>,
    document_id: &str,
    timestamp: i64,
) -> Result<(), String> {
    let latest_revision_at: Option<i64> = transaction
        .query_row(
            "SELECT created_at FROM revisions WHERE document_id = ?1 ORDER BY created_at DESC LIMIT 1",
            [document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法检查历史版本：{error}"))?;
    let should_snapshot = latest_revision_at
        .map(|created_at| timestamp.saturating_sub(created_at) >= PERIODIC_REVISION_INTERVAL_MS)
        .unwrap_or(true);
    if should_snapshot {
        insert_revision(transaction, document_id, "periodic", timestamp)?;
    }
    Ok(())
}

fn list_trashed_documents_at(vault_path: &Path) -> Result<Vec<StoredDocument>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut statement = connection
        .prepare(
            "SELECT d.id, d.title, d.body, COALESCE(d.folder_id, 'inbox'), d.document_type, d.status, d.created_at, d.updated_at, d.sequence, \
                    d.title_origin, d.title_locked, d.type_locked, d.series_name, d.series_locked, \
                    COALESCE(v.anchor, 0), COALESCE(v.head, 0), COALESCE(v.scroll_top, 0), COALESCE(v.updated_at, 0), d.tree_rank, d.draft_visible, (d.blank_draft_recyclable = 1 AND d.draft_closed = 0), CASE WHEN d.title_origin='temporary' AND d.title_locked=0 AND d.proposed_body_hash=d.content_hash THEN d.proposed_title END \
             FROM public_documents d LEFT JOIN document_view_states v ON v.document_id = d.id \
             WHERE d.status = 'trashed' ORDER BY d.trashed_at DESC, d.id DESC",
        )
        .map_err(|error| format!("无法准备回收站查询：{error}"))?;
    let rows = statement
        .query_map([], stored_document_from_row)
        .map_err(|error| format!("无法读取回收站：{error}"))?;
    let mut documents = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析回收站文档：{error}"))?;
    drop(statement);
    attach_document_tags(&connection, &mut documents)?;
    attach_side_passages(&connection, &mut documents)?;
    Ok(documents)
}

fn trash_document_in_transaction(
    transaction: &Transaction<'_>,
    document_id: &str,
    only_if_blank: bool,
) -> Result<bool, String> {
    let timestamp = now_millis()?;
    let current: Option<(String, String, i64, String)> = transaction
        .query_row(
            "SELECT status, COALESCE(folder_id, 'inbox'), sequence, body FROM public_documents WHERE id = ?1",
            [document_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待回收文档：{error}"))?;
    let Some((current_status, folder_id, sequence, body)) = current else {
        return Err("待回收文档不存在".to_string());
    };
    if only_if_blank && !body.trim().is_empty() {
        return Ok(false);
    }
    if current_status != "trashed" {
        let folder_path = capture_folder_path(transaction, &folder_id)?;
        let folder_path_json = serde_json::to_string(&folder_path)
            .map_err(|error| format!("无法编码回收位置：{error}"))?;
        transaction
            .execute(
                "INSERT INTO document_trash_origins (document_id, folder_id, status, sequence, \
                 folder_path_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
                 ON CONFLICT(document_id) DO UPDATE SET folder_id = excluded.folder_id, \
                 status = excluded.status, sequence = excluded.sequence, \
                 folder_path_json = excluded.folder_path_json, created_at = excluded.created_at",
                params![
                    document_id,
                    folder_id,
                    current_status,
                    sequence,
                    folder_path_json,
                    timestamp
                ],
            )
            .map_err(|error| format!("无法保存回收位置：{error}"))?;
        insert_revision(transaction, document_id, "before_trash", timestamp)?;
        transaction
            .execute(
                "UPDATE documents SET status = 'trashed', trashed_at = ?1, updated_at = ?1 WHERE id = ?2",
                params![timestamp, document_id],
            )
            .map_err(|error| format!("无法移入回收站：{error}"))?;
    }
    Ok(true)
}

fn trash_document_at(vault_path: &Path, document_id: &str) -> Result<StoredDocument, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始回收事务：{error}"))?;
    trash_document_in_transaction(&transaction, document_id, false)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交回收操作：{error}"))?;
    get_document(&connection, document_id)
}

pub(crate) fn disqualify_blank_draft(
    transaction: &Transaction<'_>,
    document_id: &str,
) -> Result<(), String> {
    transaction
        .execute(
            "UPDATE documents SET blank_draft_recyclable = 0 WHERE id = ?1",
            [document_id],
        )
        .map_err(|error| format!("无法保存草稿生命周期：{error}"))?;
    Ok(())
}

#[cfg(test)]
fn close_first_draft_for_test(vault_path: &Path, document_id: &str) -> Result<bool, String> {
    let result = draft_lifecycle::finish_documents_at(
        vault_path,
        &HashSet::from([document_id.to_string()]),
        &HashSet::new(),
        true,
    )?;
    Ok(result.deleted_ids.contains(&document_id.to_string()))
}

fn restore_trashed_document_in_transaction(
    transaction: &Transaction<'_>,
    document_id: &str,
    timestamp: i64,
) -> Result<(), String> {
    let origin = load_trash_origin(transaction, document_id)?;
    let restored_folder_id = restore_or_recreate_folder_path(transaction, &origin, timestamp)?;
    let restored_sequence = origin.sequence.max(0);
    transaction
        .execute(
            "UPDATE documents SET sequence = sequence + 1 WHERE folder_id = ?1 \
             AND status != 'trashed' AND sequence >= ?2",
            params![restored_folder_id, restored_sequence],
        )
        .map_err(|error| format!("无法为恢复文档保留原顺序：{error}"))?;
    let updated = transaction
        .execute(
            "UPDATE documents SET folder_id = ?1, status = ?2, trashed_at = NULL, \
             updated_at = ?3, sequence = ?4 WHERE id = ?5 AND status = 'trashed'",
            params![
                restored_folder_id,
                origin.status,
                timestamp,
                restored_sequence,
                document_id
            ],
        )
        .map_err(|error| format!("无法恢复回收站文档：{error}"))?;
    if updated != 1 {
        return Err("回收站中不存在该文档".to_string());
    }
    transaction
        .execute(
            "DELETE FROM document_trash_origins WHERE document_id = ?1",
            [document_id],
        )
        .map_err(|error| format!("无法清理已恢复文档的回收位置：{error}"))?;
    Ok(())
}

fn restore_trashed_document_at(
    vault_path: &Path,
    document_id: &str,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始回收站恢复事务：{error}"))?;
    restore_trashed_document_in_transaction(&transaction, document_id, now_millis()?)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交回收站恢复：{error}"))?;
    get_document(&connection, document_id)
}

fn restore_trashed_documents_checked_at(
    vault_path: &Path,
    input: &RestoreTrashedDocumentsCheckedInput,
) -> Result<Vec<StoredDocument>, String> {
    if input.documents.is_empty() || input.documents.len() > 10_000 {
        return Err("回收撤销文档数量无效".to_string());
    }
    let mut seen = HashSet::new();
    for document in &input.documents {
        Uuid::parse_str(&document.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
        if !seen.insert(document.document_id.clone()) {
            return Err("回收撤销包含重复文档".to_string());
        }
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始回收撤销事务：{error}"))?;

    for document in &input.documents {
        let current: Option<(String, i64)> = transaction
            .query_row(
                "SELECT status, updated_at FROM public_documents WHERE id = ?1",
                [&document.document_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("无法读取待撤销回收文档：{error}"))?;
        let Some((status, updated_at)) = current else {
            return Err(tree_undo_conflict("回收站文档已被彻底删除"));
        };
        if status != "trashed" || updated_at != document.expected_updated_at {
            return Err(tree_undo_conflict(
                "回收站文档已被其他窗口再次修改，未强制恢复",
            ));
        }
    }
    let timestamp = now_millis()?;
    for document in &input.documents {
        restore_trashed_document_in_transaction(&transaction, &document.document_id, timestamp)?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交回收撤销：{error}"))?;
    input
        .documents
        .iter()
        .map(|document| get_document(&connection, &document.document_id))
        .collect()
}

fn retrash_documents_checked_at(
    vault_path: &Path,
    input: &RestoreTrashedDocumentsCheckedInput,
) -> Result<Vec<StoredDocument>, String> {
    if input.documents.is_empty() || input.documents.len() > 10_000 {
        return Err("回收重做文档数量无效".to_string());
    }
    let mut seen = HashSet::new();
    for document in &input.documents {
        Uuid::parse_str(&document.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
        if !seen.insert(document.document_id.clone()) {
            return Err("回收重做包含重复文档".to_string());
        }
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始回收重做事务：{error}"))?;

    for document in &input.documents {
        let current: Option<(String, i64)> = transaction
            .query_row(
                "SELECT status, updated_at FROM public_documents WHERE id = ?1",
                [&document.document_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("无法读取待重做回收文档：{error}"))?;
        let Some((status, updated_at)) = current else {
            return Err(tree_undo_conflict("待重做回收文档已被删除"));
        };
        if status == "trashed" || updated_at != document.expected_updated_at {
            return Err(tree_undo_conflict(
                "待重做回收文档已被其他窗口再次修改，未强制覆盖",
            ));
        }
    }
    for document in &input.documents {
        trash_document_in_transaction(&transaction, &document.document_id, false)?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交回收重做：{error}"))?;
    input
        .documents
        .iter()
        .map(|document| get_document(&connection, &document.document_id))
        .collect()
}

fn remove_document_from_tag_merge_snapshots(
    transaction: &Transaction<'_>,
    document_id: &str,
) -> Result<(), String> {
    let revisions = {
        let mut statement = transaction
            .prepare(
                "SELECT id, links_json FROM tag_merge_revisions \
                 WHERE instr(links_json, ?1) > 0",
            )
            .map_err(|error| format!("无法准备标签融合关联清理：{error}"))?;
        let rows = statement
            .query_map([document_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| format!("无法读取标签融合关联：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析标签融合关联：{error}"))?;
        rows
    };
    for (revision_id, links_json) in revisions {
        let mut snapshots: Vec<TagMergeDocumentSnapshot> = serde_json::from_str(&links_json)
            .map_err(|error| format!("标签融合历史损坏，无法安全彻底删除：{error}"))?;
        let previous_count = snapshots.len();
        snapshots.retain(|snapshot| snapshot.document_id != document_id);
        if snapshots.len() == previous_count {
            continue;
        }
        let updated_json = serde_json::to_string(&snapshots)
            .map_err(|error| format!("无法编码清理后的标签融合历史：{error}"))?;
        transaction
            .execute(
                "UPDATE tag_merge_revisions SET links_json = ?1, affected_document_count = ?2 \
                 WHERE id = ?3",
                params![updated_json, snapshots.len() as i64, revision_id],
            )
            .map_err(|error| format!("无法清理标签融合历史中的文档关联：{error}"))?;
    }
    Ok(())
}

fn permanently_delete_trashed_document_at(
    vault_path: &Path,
    document_id: &str,
) -> Result<PermanentDeleteReceipt, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始彻底删除事务：{error}"))?;
    let status: Option<String> = transaction
        .query_row(
            "SELECT status FROM public_documents WHERE id = ?1",
            [document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取待彻底删除文档：{error}"))?;
    match status.as_deref() {
        None => return Err("待彻底删除文档不存在".to_string()),
        Some("trashed") => {}
        Some(_) => return Err("只有回收站中的文档可以彻底删除".to_string()),
    }
    let pending = delete_document_in_transaction(&transaction, vault_path, document_id, "trashed")?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交彻底删除：{error}"))?;
    Ok(cleanup_deleted_document(document_id, pending))
}

// Both callers check eligibility under this same transaction before deletion.
// Keep resource reference checks shared with explicit recycle-bin deletion.
fn delete_document_in_transaction(
    transaction: &Transaction<'_>,
    vault_path: &Path,
    document_id: &str,
    expected_status: &str,
) -> Result<(Vec<PathBuf>, usize), String> {
    let file_candidates =
        crate::file_snapshot::deletion_candidates(transaction, vault_path, document_id)?;
    let asset_candidates = {
        let mut statement = transaction
            .prepare(
                "SELECT a.id, a.relative_path FROM assets a \
                 WHERE EXISTS(SELECT 1 FROM document_assets da WHERE da.asset_id=a.id AND da.document_id=?1) \
                    OR EXISTS(SELECT 1 FROM side_drafts s WHERE s.document_id=?1 AND instr(s.body,?2 || a.id)>0) \
                    OR EXISTS(SELECT 1 FROM recoverable_revision_bodies r WHERE r.document_id=?1 AND instr(r.body,?2 || a.id)>0) \
                 ORDER BY a.id",
            )
            .map_err(|error| format!("无法准备待清理图片查询：{error}"))?;
        let rows = statement
            .query_map(params![document_id,crate::asset::ASSET_URI_PREFIX], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| format!("无法读取待清理图片：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析待清理图片：{error}"))?;
        rows
    };
    let mut checked_assets = Vec::with_capacity(asset_candidates.len());
    for (asset_id, relative_path) in asset_candidates {
        let absolute_path = crate::asset::checked_asset_path(vault_path, &relative_path)?;
        checked_assets.push((asset_id, absolute_path));
    }
    remove_document_from_tag_merge_snapshots(transaction, document_id)?;
    let deleted = transaction
        .execute(
            "DELETE FROM documents WHERE id = ?1 AND status = ?2",
            params![document_id, expected_status],
        )
        .map_err(|error| format!("无法彻底删除文档：{error}"))?;
    if deleted != 1 {
        return Err("回收站中的文档状态已变化，请刷新后重试".to_string());
    }
    transaction
        .execute(
            "DELETE FROM ai_job_batches \
             WHERE NOT EXISTS (SELECT 1 FROM ai_jobs WHERE ai_jobs.batch_id = ai_job_batches.id)",
            [],
        )
        .map_err(|error| format!("无法清理空的 AI 队列批次：{error}"))?;
    let mut deleted_assets = Vec::new();
    let mut retained_shared_asset_count = 0;
    for (asset_id, absolute_path) in checked_assets {
        let asset_uri = format!("{}{}", crate::asset::ASSET_URI_PREFIX, asset_id);
        let still_referenced: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM document_assets WHERE asset_id = ?1) \
                 OR EXISTS(SELECT 1 FROM side_drafts WHERE instr(body, ?2) > 0) \
                 OR EXISTS(SELECT 1 FROM recoverable_revision_bodies r JOIN documents d ON d.id = r.document_id \
                           WHERE instr(r.body, ?2) > 0) \
                 OR EXISTS(SELECT 1 FROM polish_candidates p \
                           JOIN documents d ON d.id = p.document_id \
                           WHERE instr(p.original_body, ?2) > 0 \
                              OR instr(p.revised_text, ?2) > 0 \
                              OR instr(COALESCE(p.applied_body, ''), ?2) > 0)",
                params![asset_id, asset_uri],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法检查图片是否仍被正文或可恢复历史引用：{error}"))?;
        if still_referenced || crate::resource_maintenance::is_pinned(vault_path, &asset_id)? {
            retained_shared_asset_count += 1;
            continue;
        }
        transaction
            .execute("DELETE FROM assets WHERE id = ?1", [&asset_id])
            .map_err(|error| format!("无法清理无引用图片记录：{error}"))?;
        deleted_assets.push(absolute_path);
    }
    let (deleted_files, retained_files) =
        crate::file_snapshot::cleanup_records(transaction, vault_path, file_candidates)?;
    deleted_assets.extend(deleted_files);
    Ok((deleted_assets, retained_shared_asset_count + retained_files))
}

fn cleanup_deleted_document(
    document_id: &str,
    pending: (Vec<PathBuf>, usize),
) -> PermanentDeleteReceipt {
    let (deleted_assets, retained_shared_asset_count) = pending;
    let mut cleanup_failures = Vec::new();
    for path in &deleted_assets {
        if let Err(error) = fs::remove_file(path) {
            cleanup_failures.push(format!("{}：{error}", path.display()));
        }
    }
    let asset_cleanup_warning = (!cleanup_failures.is_empty()).then(|| {
        format!(
            "文档已彻底删除，但 {} 个无引用资源文件未能清理：{}",
            cleanup_failures.len(),
            cleanup_failures.join("；")
        )
    });
    PermanentDeleteReceipt {
        document_id: document_id.to_string(),
        deleted_asset_count: deleted_assets.len(),
        retained_shared_asset_count,
        asset_cleanup_warning,
    }
}

fn list_revisions_at(vault_path: &Path, document_id: &str) -> Result<Vec<RevisionEntry>, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let snapshots = {
        let mut statement = connection
            .prepare(
                "SELECT id, document_id, created_at, reason, title, body, document_type, \
                        COALESCE(folder_id, 'inbox'), body_hash \
                 FROM revisions WHERE document_id = ?1 AND document_id IN (SELECT id FROM public_documents) \
                 AND reason NOT IN ('before_ai_title', 'before_manual_title') \
                 ORDER BY created_at DESC, id DESC",
            )
            .map_err(|error| format!("无法准备历史查询：{error}"))?;
        let rows = statement
            .query_map([document_id], |row| {
                Ok(RevisionSnapshotRow {
                    id: row.get(0)?,
                    document_id: row.get(1)?,
                    created_at: row.get(2)?,
                    reason: row.get(3)?,
                    title: row.get(4)?,
                    body: row.get(5)?,
                    kind: row.get(6)?,
                    folder_id: row.get(7)?,
                    body_hash: row.get(8)?,
                })
            })
            .map_err(|error| format!("无法读取历史版本：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析历史版本：{error}"))?;
        rows
    };
    let mut grouped: HashMap<String, Vec<RevisionSnapshotRow>> = HashMap::new();
    for mut snapshot in snapshots {
        if snapshot.body_hash.is_empty() {
            snapshot.body_hash = content_hash(&snapshot.body);
        }
        grouped
            .entry(snapshot.body_hash.clone())
            .or_default()
            .push(snapshot);
    }
    let mut entries = Vec::new();
    for mut group in grouped.into_values() {
        group.sort_by(|left, right| {
            right
                .created_at
                .cmp(&left.created_at)
                .then_with(|| right.id.cmp(&left.id))
        });
        let restore_snapshot = group[0].clone();
        let mut occurrences = Vec::new();
        for snapshot in &group {
            occurrences.push(RevisionOccurrence {
                id: snapshot.id.clone(),
                created_at: snapshot.created_at,
                reason: snapshot.reason.clone(),
                title: snapshot.title.clone(),
                kind: snapshot.kind.clone(),
                folder_id: snapshot.folder_id.clone(),
            });
            let mut statement = connection
                .prepare(
                    "SELECT id, created_at, reason, title, document_type, COALESCE(folder_id, 'inbox') \
                     FROM revision_occurrences WHERE revision_id = ?1 \
                     ORDER BY created_at DESC, id DESC",
                )
                .map_err(|error| format!("无法准备正文历史产生记录查询：{error}"))?;
            let additional = statement
                .query_map([&snapshot.id], |row| {
                    Ok(RevisionOccurrence {
                        id: row.get(0)?,
                        created_at: row.get(1)?,
                        reason: row.get(2)?,
                        title: row.get(3)?,
                        kind: row.get(4)?,
                        folder_id: row.get(5)?,
                    })
                })
                .map_err(|error| format!("无法读取正文历史产生记录：{error}"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| format!("无法解析正文历史产生记录：{error}"))?;
            occurrences.extend(additional);
        }
        occurrences.sort_by(|left, right| {
            right
                .created_at
                .cmp(&left.created_at)
                .then_with(|| right.id.cmp(&left.id))
        });
        entries.push(RevisionEntry {
            id: restore_snapshot.id,
            document_id: restore_snapshot.document_id,
            created_at: restore_snapshot.created_at,
            reason: restore_snapshot.reason,
            title: restore_snapshot.title,
            body: restore_snapshot.body,
            kind: restore_snapshot.kind,
            folder_id: restore_snapshot.folder_id,
            occurrences,
        });
    }
    entries.sort_by(|left, right| {
        let left_at = left
            .occurrences
            .first()
            .map(|occurrence| occurrence.created_at)
            .unwrap_or(left.created_at);
        let right_at = right
            .occurrences
            .first()
            .map(|occurrence| occurrence.created_at)
            .unwrap_or(right.created_at);
        right_at.cmp(&left_at).then_with(|| right.id.cmp(&left.id))
    });
    Ok(entries)
}

fn restore_revision_at(
    vault_path: &Path,
    input: &RestoreRevisionInput,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    Uuid::parse_str(&input.revision_id).map_err(|_| "历史版本 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始历史恢复事务：{error}"))?;
    let revision: Option<(String, String, String, String)> = transaction
        .query_row(
            "SELECT title, body, document_type, COALESCE(folder_id, 'inbox') \
             FROM revisions WHERE id = ?1 AND document_id = ?2",
            params![input.revision_id, input.document_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待恢复历史：{error}"))?;
    let Some((title, body, kind, folder_id)) = revision else {
        return Err("历史版本不存在或不属于该文档".to_string());
    };
    let current: Option<(String, i64, String, String)> = transaction
        .query_row(
            "SELECT COALESCE(folder_id, 'inbox'), sequence, body, status \
             FROM public_documents WHERE id = ?1",
            [&input.document_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取当前文档：{error}"))?;
    let Some((current_folder_id, current_sequence, current_body, current_status)) = current else {
        return Err(
            "HISTORY_RESTORE_CONFLICT:文档已被其他窗口删除；没有恢复任何内容。".to_string(),
        );
    };
    if current_status == "trashed" {
        return Err(
            "HISTORY_RESTORE_CONFLICT:文档已被其他窗口移入回收站；没有恢复任何内容。".to_string(),
        );
    }
    if current_body != input.expected_body {
        return Err(
            "HISTORY_RESTORE_CONFLICT:正文已在其他窗口发生变化；没有恢复任何内容，请重新查看差异。"
                .to_string(),
        );
    }
    let folder_exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
            [&folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法验证历史文件夹：{error}"))?;
    let restored_folder_id = if folder_exists {
        folder_id
    } else {
        "inbox".to_string()
    };
    let restored_status = if restored_folder_id == "inbox" {
        "inbox"
    } else {
        "organized"
    };
    let restored_sequence = if current_folder_id == restored_folder_id {
        current_sequence
    } else {
        transaction
            .query_row(
                "SELECT COALESCE(MAX(sequence), -1) + 1 FROM documents \
                 WHERE folder_id = ?1 AND status != 'trashed' AND id != ?2",
                params![restored_folder_id, input.document_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法计算历史恢复顺序：{error}"))?
    };
    let timestamp = now_millis()?;
    insert_revision(
        &transaction,
        &input.document_id,
        "before_restore",
        timestamp,
    )?;
    let hash = content_hash(&body);
    transaction
        .execute(
            "UPDATE documents SET title = ?1, title_origin = 'manual', title_locked = 1, \
             body = ?2, document_type = ?3, type_locked = 1, folder_id = ?4, status = ?5, \
             trashed_at = NULL, updated_at = MAX(updated_at + 1, ?6), content_hash = ?7, sequence = ?8 WHERE id = ?9",
            params![
                title,
                body,
                kind,
                restored_folder_id,
                restored_status,
                timestamp,
                hash,
                restored_sequence,
                input.document_id
            ],
        )
        .map_err(|error| format!("无法恢复历史版本：{error}"))?;
    crate::asset::sync_document_asset_links(&transaction, &input.document_id, &body)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交历史恢复：{error}"))?;
    get_document(&connection, &input.document_id)
}

fn list_title_revisions_at(
    vault_path: &Path,
    document_id: &str,
) -> Result<Vec<TitleRevisionEntry>, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut statement = connection
        .prepare(
            "SELECT id, document_id, created_at, reason, title \
             FROM title_revisions WHERE document_id = ?1 AND document_id IN (SELECT id FROM public_documents) ORDER BY created_at DESC, id DESC",
        )
        .map_err(|error| format!("无法准备标题历史查询：{error}"))?;
    let rows = statement
        .query_map([document_id], |row| {
            Ok(TitleRevisionEntry {
                id: row.get(0)?,
                document_id: row.get(1)?,
                created_at: row.get(2)?,
                reason: row.get(3)?,
                title: row.get(4)?,
            })
        })
        .map_err(|error| format!("无法读取标题历史：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析标题历史：{error}"))
}

fn restore_title_revision_at(
    vault_path: &Path,
    input: &RestoreTitleRevisionInput,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    Uuid::parse_str(&input.revision_id).map_err(|_| "标题历史 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始标题恢复事务：{error}"))?;
    let revision_title: Option<String> = transaction
        .query_row(
            "SELECT title FROM title_revisions WHERE id = ?1 AND document_id = ?2",
            params![input.revision_id, input.document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取待恢复标题：{error}"))?;
    let Some(revision_title) = revision_title else {
        return Err("标题历史不存在或不属于该文档".to_string());
    };
    let current: Option<(String, String)> = transaction
        .query_row(
            "SELECT title, status FROM public_documents WHERE id = ?1",
            [&input.document_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待恢复标题的文档：{error}"))?;
    let Some((current_title, status)) = current else {
        return Err("待恢复标题的文档不存在".to_string());
    };
    if status == "trashed" {
        return Err("回收站文档不能恢复标题".to_string());
    }
    if current_title != revision_title {
        let timestamp = now_millis()?;
        insert_title_revision(
            &transaction,
            &input.document_id,
            "before_title_restore",
            timestamp,
        )?;
        transaction
            .execute(
                "UPDATE documents SET title = ?1, title_origin = 'manual', title_locked = 1, \
                 updated_at = ?2 WHERE id = ?3",
                params![revision_title, timestamp, input.document_id],
            )
            .map_err(|error| format!("无法恢复标题：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交标题恢复：{error}"))?;
    get_document(&connection, &input.document_id)
}

fn save_document_with_connection<F>(
    connection: &mut Connection,
    input: &SaveDocumentInput,
    expected_content_hash: Option<&str>,
    force: bool,
    positions: &[side_drafts::passages::Position],
    before_commit: F,
) -> Result<SaveReceipt, String>
where
    F: FnOnce(&Transaction<'_>) -> Result<(), String>,
{
    // Reserve the writer before reading the CAS baseline. A deferred read
    // transaction cannot upgrade after another writer commits in WAL mode;
    // SQLite returns BUSY_SNAPSHOT immediately instead of honoring busy_timeout.
    let transaction = crate::diagnostics::sql("save.begin_immediate", || {
        connection.transaction_with_behavior(TransactionBehavior::Immediate)
    })
    .map_err(|error| {
        crate::diagnostics::sqlite_error("save_document_with_connection", &error);
        format!("无法开始保存事务：{error}")
    })?;
    let timestamp = now_millis()?;
    let hash = content_hash(&input.body);
    let existing: Option<(String, i64, String, bool)> = transaction
        .query_row(
            "SELECT content_hash, updated_at, status, draft_visible FROM public_documents WHERE id = ?1",
            [&input.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| {
            crate::diagnostics::sqlite_error("save_document_with_connection", &error);
            format!("无法读取待保存文档：{error}")
        })?;
    let Some((existing_hash, existing_updated_at, status, was_visible)) = existing else {
        return Err("待保存文档不存在".to_string());
    };
    crate::diagnostics::document_result("save.baseline", "observed", existing_updated_at);
    if expected_content_hash.is_some() && status == "trashed" {
        return Err(
            "BODY_CONFLICT:文档已被其他窗口移入回收站；当前窗口文字仍保留，未覆盖回收站版本。"
                .to_string(),
        );
    }
    let content_conflict = expected_content_hash
        .map(|expected_hash| existing_hash != expected_hash && existing_hash != hash)
        .unwrap_or(false);
    if content_conflict && !force {
        return Err(
            "BODY_CONFLICT:正文已在另一个窗口发生变化；当前窗口文字仍保留，请选择采用哪一版。"
                .to_string(),
        );
    }
    // Windows tell a later state from an earlier one by this time, so it never stands still.
    let saved_at = timestamp.max(existing_updated_at + 1);
    let persisted_updated_at = if existing_hash != hash {
        if content_conflict {
            insert_revision(
                &transaction,
                &input.id,
                "before_window_conflict_overwrite",
                timestamp,
            )?;
        } else {
            maybe_insert_periodic_revision(&transaction, &input.id, timestamp)?;
        }
        transaction
            .execute(
                "UPDATE documents SET body = ?1, updated_at = ?2, content_hash = ?3 WHERE id = ?4",
                params![input.body, saved_at, hash, input.id],
            )
            .map_err(|error| {
                crate::diagnostics::sqlite_error("save_document_with_connection", &error);
                format!("无法保存正文：{error}")
            })?;
        saved_at
    } else {
        existing_updated_at
    };
    side_drafts::passages::take_positions(&transaction, &input.id, &input.body, positions)?;
    crate::asset::sync_document_asset_links(&transaction, &input.id, &input.body)?;
    transaction
        .execute(
            "UPDATE documents SET draft_visible = 1 WHERE id = ?1",
            [&input.id],
        )
        .map_err(|error| {
            crate::diagnostics::sqlite_error("save_document_with_connection", &error);
            format!("无法保存草稿显示状态：{error}")
        })?;
    before_commit(&transaction)?;
    let passages = side_drafts::passages::of_document(&transaction, &input.id, &input.body)?;
    crate::diagnostics::sql("save.commit", || transaction.commit()).map_err(|error| {
        crate::diagnostics::sqlite_error("save_document_with_connection", &error);
        format!("无法提交正文：{error}")
    })?;
    crate::diagnostics::document_result("save.result", "committed", persisted_updated_at);
    Ok(SaveReceipt {
        passages,
        visibility_changed: !was_visible,
        id: input.id.clone(),
        updated_at: persisted_updated_at,
        content_hash: hash,
    })
}

#[cfg(test)]
pub(crate) fn save_document_at(
    vault_path: &Path,
    input: &SaveDocumentInput,
) -> Result<SaveReceipt, String> {
    Uuid::parse_str(&input.id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::diagnostics::document(&input.id);
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    save_document_with_connection(&mut connection, input, None, false, &[], |_| Ok(()))
}

pub(crate) fn save_document_checked_at(
    vault_path: &Path,
    input: &SaveDocumentCheckedInput,
) -> Result<SaveReceipt, String> {
    Uuid::parse_str(&input.id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::diagnostics::document(&input.id);
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let save_input = SaveDocumentInput {
        id: input.id.clone(),
        body: input.body.clone(),
    };
    let expected_hash = content_hash(&input.expected_body);
    save_document_with_connection(
        &mut connection,
        &save_input,
        Some(&expected_hash),
        input.force,
        &input.passages,
        |_| Ok(()),
    )
}

pub(crate) fn replace_document_body_in_transaction(
    transaction: &Transaction<'_>,
    document_id: &str,
    body: &str,
    history_reason: &str,
    timestamp: i64,
) -> Result<(), String> {
    insert_revision(transaction, document_id, history_reason, timestamp)?;
    transaction
        .execute(
            "UPDATE documents SET body = ?1, updated_at = MAX(updated_at, ?2), content_hash = ?3 WHERE id = ?4",
            params![body, timestamp, content_hash(body), document_id],
        )
        .map_err(|error| format!("无法批量替换正文：{error}"))?;
    crate::asset::sync_document_asset_links(transaction, document_id, body)
}

fn replace_documents_atomically_at(
    vault_path: &Path,
    input: &BatchReplaceDocumentsInput,
) -> Result<BatchReplaceDocumentsReceipt, String> {
    const MAX_DOCUMENTS: usize = 1_000;
    const MAX_TOTAL_BODY_BYTES: usize = 64 * 1024 * 1024;

    if input.documents.is_empty() {
        return Err("批量替换至少需要一篇文档".to_string());
    }
    if input.documents.len() > MAX_DOCUMENTS {
        return Err(format!("单次批量替换不能超过 {MAX_DOCUMENTS} 篇文档"));
    }

    let mut seen_ids = HashSet::with_capacity(input.documents.len());
    let mut total_body_bytes = 0usize;
    for item in &input.documents {
        Uuid::parse_str(&item.document_id)
            .map_err(|_| "批量替换包含无效的文档 UUID".to_string())?;
        if !seen_ids.insert(item.document_id.as_str()) {
            return Err("批量替换不能重复包含同一篇文档".to_string());
        }
        total_body_bytes = total_body_bytes
            .checked_add(item.expected_body.len())
            .and_then(|total| total.checked_add(item.new_body.len()))
            .ok_or_else(|| "批量替换正文总量超出安全范围".to_string())?;
        if total_body_bytes > MAX_TOTAL_BODY_BYTES {
            return Err("批量替换正文总量不能超过 64 MiB".to_string());
        }
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始批量替换事务：{error}"))?;

    // Validate every optimistic snapshot before the first write. A change from
    // another window therefore cancels the whole batch instead of producing a
    // partially replaced flow.
    for item in &input.documents {
        let current: Option<(String, String)> = transaction
            .query_row(
                "SELECT body, status FROM public_documents WHERE id = ?1",
                [&item.document_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("无法检查批量替换文档：{error}"))?;
        let Some((current_body, status)) = current else {
            return Err(format!(
                "BATCH_REPLACE_CONFLICT:文档 {} 已不存在，未修改任何正文。",
                item.document_id
            ));
        };
        if status == "trashed" {
            return Err(format!(
                "BATCH_REPLACE_CONFLICT:文档 {} 已被移入回收站，未修改任何正文。",
                item.document_id
            ));
        }
        if current_body != item.expected_body {
            return Err(format!(
                "BATCH_REPLACE_CONFLICT:文档 {} 已在其他窗口发生变化，未修改任何正文。",
                item.document_id
            ));
        }
    }

    let timestamp = now_millis()?;
    let mut receipts = Vec::with_capacity(input.documents.len());
    for item in &input.documents {
        if item.expected_body == item.new_body {
            continue;
        }
        replace_document_body_in_transaction(
            &transaction,
            &item.document_id,
            &item.new_body,
            "before_batch_replace",
            timestamp,
        )?;
        receipts.push(BatchReplaceDocumentReceipt {
            document_id: item.document_id.clone(),
            updated_at: timestamp,
        });
    }

    transaction
        .commit()
        .map_err(|error| format!("无法提交批量替换：{error}"))?;
    Ok(BatchReplaceDocumentsReceipt {
        document_count: receipts.len(),
        documents: receipts,
    })
}

fn apply_document_title_at(
    vault_path: &Path,
    document_id: &str,
    requested_title: &str,
    title_origin: &str,
    title_locked: bool,
    history_reason: &str,
    action_label: &str,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    let title = validate_ai_title(requested_title)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始{action_label}事务：{error}"))?;
    let existing: Option<(String, String)> = transaction
        .query_row(
            "SELECT title, status FROM public_documents WHERE id = ?1",
            [document_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待修改标题的文档：{error}"))?;
    let Some((existing_title, status)) = existing else {
        return Err("待修改标题的文档不存在".to_string());
    };
    if status == "trashed" {
        return Err("回收站文档不能应用 AI 标题".to_string());
    }
    let timestamp = now_millis()?;
    if existing_title != title {
        insert_title_revision(&transaction, document_id, history_reason, timestamp)?;
    }
    transaction
            .execute(
                "UPDATE documents SET title = ?1, title_origin = ?2, title_locked = ?3, updated_at = ?4 WHERE id = ?5",
                params![title, title_origin, title_locked, timestamp, document_id],
            )
            .map_err(|error| format!("无法{action_label}：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交{action_label}：{error}"))?;
    get_document(&connection, document_id)
}

fn apply_ai_title_at(
    vault_path: &Path,
    input: &ApplyAiTitleInput,
) -> Result<StoredDocument, String> {
    apply_document_title_at(
        vault_path,
        &input.document_id,
        &input.title,
        "ai",
        false,
        "before_ai_title",
        "应用 AI 标题",
    )
}

fn apply_manual_title_at(
    vault_path: &Path,
    input: &ApplyManualTitleInput,
) -> Result<StoredDocument, String> {
    apply_document_title_at(
        vault_path,
        &input.document_id,
        &input.title,
        "manual",
        true,
        "before_manual_title",
        "修改标题",
    )
}

const DOCUMENT_TYPES: &[&str] = &[
    "未分类",
    "独立原创故事",
    "二次创作",
    "续作",
    "灵感碎片",
    "资料",
];
const MAX_DOCUMENT_TAGS: usize = 30;
const MAX_TAG_CHARACTERS: usize = 40;
const MAX_SERIES_CHARACTERS: usize = 80;

fn validate_document_type(value: &str) -> Result<String, String> {
    let value = value.trim();
    if DOCUMENT_TYPES.contains(&value) {
        Ok(value.to_string())
    } else {
        Err("文档类型无效".to_string())
    }
}

fn validate_series_name(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.chars().count() > MAX_SERIES_CHARACTERS {
        return Err(format!("系列名称不能超过 {MAX_SERIES_CHARACTERS} 个字符"));
    }
    if value.chars().any(char::is_control) {
        return Err("系列名称包含不支持的控制字符".to_string());
    }
    Ok(value.to_string())
}

fn normalize_tag_key(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn validate_tag_names(values: &[String]) -> Result<Vec<(String, String)>, String> {
    if values.len() > MAX_DOCUMENT_TAGS {
        return Err(format!("单篇文档不能超过 {MAX_DOCUMENT_TAGS} 个标签"));
    }
    let mut tags = Vec::new();
    let mut seen = HashSet::new();
    for value in values {
        let name = value.trim().trim_start_matches('#').trim();
        if name.is_empty() {
            continue;
        }
        if name.chars().count() > MAX_TAG_CHARACTERS {
            return Err(format!("单个标签不能超过 {MAX_TAG_CHARACTERS} 个字符"));
        }
        if name.chars().any(char::is_control) || name.contains(',') || name.contains('，') {
            return Err("标签不能包含换行、控制字符或逗号".to_string());
        }
        let normalized = normalize_tag_key(name);
        if seen.insert(normalized.clone()) {
            tags.push((name.to_string(), normalized));
        }
    }
    if tags.len() > MAX_DOCUMENT_TAGS {
        return Err(format!("单篇文档不能超过 {MAX_DOCUMENT_TAGS} 个标签"));
    }
    Ok(tags)
}

fn validate_single_tag_name(value: &str, label: &str) -> Result<(String, String), String> {
    let tags = validate_tag_names(&[value.to_string()])?;
    tags.into_iter()
        .next()
        .ok_or_else(|| format!("{label}不能为空"))
}

fn resolve_or_create_tag(
    transaction: &Transaction<'_>,
    name: &str,
    normalized_name: &str,
    timestamp: i64,
) -> Result<String, String> {
    if let Some(tag_id) = transaction
        .query_row(
            "SELECT id FROM tags WHERE normalized_name = ?1",
            [normalized_name],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法查找规范标签：{error}"))?
    {
        return Ok(tag_id);
    }
    if let Some(tag_id) = transaction
        .query_row(
            "SELECT tag_id FROM tag_aliases WHERE normalized_alias = ?1",
            [normalized_name],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法查找标签别名：{error}"))?
    {
        return Ok(tag_id);
    }
    let tag_id = Uuid::now_v7().to_string();
    transaction
        .execute(
            "INSERT INTO tags (id, name, normalized_name, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?4)",
            params![tag_id, name, normalized_name, timestamp],
        )
        .map_err(|error| format!("无法创建规范标签：{error}"))?;
    Ok(tag_id)
}

fn insert_organization_revision(
    transaction: &Transaction<'_>,
    document_id: &str,
    reason: &str,
    timestamp: i64,
) -> Result<(), String> {
    let mut statement = transaction
        .prepare(
            "SELECT t.name, dt.source, dt.locked FROM document_tags dt \
             JOIN tags t ON t.id = dt.tag_id WHERE dt.document_id = ?1 \
             ORDER BY t.name COLLATE NOCASE, t.id",
        )
        .map_err(|error| format!("无法准备整理历史标签查询：{error}"))?;
    let snapshots = statement
        .query_map([document_id], |row| {
            Ok(OrganizationTagSnapshot {
                name: row.get(0)?,
                source: row.get(1)?,
                locked: row.get(2)?,
            })
        })
        .map_err(|error| format!("无法读取整理历史标签：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析整理历史标签：{error}"))?;
    let tags_json = serde_json::to_string(&snapshots)
        .map_err(|error| format!("无法编码整理历史标签：{error}"))?;
    let revision_id = Uuid::now_v7().to_string();
    let inserted = transaction
        .execute(
            "INSERT INTO organization_revisions (id, document_id, created_at, reason, \
                document_type, type_locked, series_name, series_locked, tags_json) \
             SELECT ?1, id, ?2, ?3, document_type, type_locked, series_name, series_locked, ?4 \
             FROM public_documents WHERE id = ?5",
            params![revision_id, timestamp, reason, tags_json, document_id],
        )
        .map_err(|error| format!("无法写入整理历史：{error}"))?;
    if inserted != 1 {
        return Err("待整理文档不存在".to_string());
    }
    Ok(())
}

fn ai_organization_snapshot_token(
    connection: &Connection,
    document_id: &str,
) -> Result<String, String> {
    let snapshot: Option<AiOrganizationSnapshot> = connection
        .query_row(
            "SELECT id, title, title_origin, title_locked, body, \
                COALESCE(folder_id, 'inbox'), status, document_type, type_locked, \
                series_name, series_locked, updated_at \
             FROM public_documents WHERE id = ?1",
            [document_id],
            |row| {
                let body: String = row.get(4)?;
                Ok(AiOrganizationSnapshot {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    title_origin: row.get(2)?,
                    title_locked: row.get(3)?,
                    body_hash: content_hash(&body),
                    folder_id: row.get(5)?,
                    status: row.get(6)?,
                    document_type: row.get(7)?,
                    type_locked: row.get(8)?,
                    series_name: row.get(9)?,
                    series_locked: row.get(10)?,
                    updated_at: row.get(11)?,
                    tags: Vec::new(),
                })
            },
        )
        .optional()
        .map_err(|error| format!("无法读取 AI 整理快照：{error}"))?;
    let Some(mut snapshot) = snapshot else {
        return Err("待整理文档不存在".to_string());
    };
    let tags = {
        let mut statement = connection
            .prepare(
                "SELECT t.id, t.name, t.normalized_name, dt.source, dt.locked, dt.created_at \
                 FROM document_tags dt JOIN tags t ON t.id = dt.tag_id \
                 WHERE dt.document_id = ?1 ORDER BY t.id",
            )
            .map_err(|error| format!("无法准备 AI 整理标签快照：{error}"))?;
        let rows = statement
            .query_map([document_id], |row| {
                Ok(AiOrganizationSnapshotTag {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    normalized_name: row.get(2)?,
                    source: row.get(3)?,
                    locked: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|error| format!("无法读取 AI 整理标签快照：{error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析 AI 整理标签快照：{error}"))?
    };
    snapshot.tags = tags;
    let encoded =
        serde_json::to_vec(&snapshot).map_err(|error| format!("无法编码 AI 整理快照：{error}"))?;
    Ok(format!("{:x}", Sha256::digest(encoded)))
}

fn prepare_ai_organization_at(
    vault_path: &Path,
    document_id: &str,
) -> Result<AiOrganizationPreparation, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始 AI 整理准备事务：{error}"))?;
    let document = get_document(&transaction, document_id)?;
    if document.status == "trashed" {
        return Err("回收站文档不能整理".to_string());
    }
    let snapshot_token = ai_organization_snapshot_token(&transaction, document_id)?;
    transaction
        .commit()
        .map_err(|error| format!("无法完成 AI 整理准备：{error}"))?;
    Ok(AiOrganizationPreparation {
        document,
        snapshot_token,
    })
}

/// Another window may have saved since `base` was read; only the differences from it are applied.
fn rebase_manual_organization(
    transaction: &Transaction<'_>,
    edited: &UpdateManualOrganizationInput,
    base: &UpdateManualOrganizationInput,
) -> Result<UpdateManualOrganizationInput, String> {
    let mut stored = transaction
        .query_row(
            "SELECT document_type, type_locked, series_name, series_locked FROM documents WHERE id = ?1",
            [&edited.document_id],
            |row| {
                Ok(UpdateManualOrganizationInput {
                    document_id: edited.document_id.clone(),
                    document_type: row.get(0)?,
                    type_locked: row.get(1)?,
                    series_name: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    series_locked: row.get(3)?,
                    tags: Vec::new(),
                })
            },
        )
        .map_err(|error| format!("无法读取当前整理：{error}"))?;
    if edited.document_type != base.document_type {
        stored.document_type = edited.document_type.clone();
    }
    if edited.type_locked != base.type_locked {
        stored.type_locked = edited.type_locked;
    }
    if edited.series_name != base.series_name {
        stored.series_name = edited.series_name.clone();
    }
    if edited.series_locked != base.series_locked {
        stored.series_locked = edited.series_locked;
    }
    let keys = |tags: &[String]| -> HashSet<String> {
        tags.iter().map(|tag| normalize_tag_key(tag)).collect()
    };
    let (before, after) = (keys(&base.tags), keys(&edited.tags));
    let mut statement = transaction
        .prepare(
            "SELECT t.name FROM document_tags dt JOIN tags t ON t.id = dt.tag_id \
             WHERE dt.document_id = ?1 ORDER BY t.name COLLATE NOCASE, t.id",
        )
        .map_err(|error| format!("无法准备当前标签查询：{error}"))?;
    let current = statement
        .query_map([&edited.document_id], |row| row.get::<_, String>(0))
        .map_err(|error| format!("无法读取当前标签：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析当前标签：{error}"))?;
    stored.tags = current
        .into_iter()
        .filter(|tag| {
            let key = normalize_tag_key(tag);
            after.contains(&key) || !before.contains(&key)
        })
        .chain(
            edited
                .tags
                .iter()
                .filter(|tag| !before.contains(&normalize_tag_key(tag)))
                .cloned(),
        )
        .collect();
    Ok(stored)
}

#[cfg(test)]
fn update_manual_organization_at(
    vault_path: &Path,
    input: &UpdateManualOrganizationInput,
) -> Result<StoredDocument, String> {
    edit_manual_organization_at(vault_path, input, None)
}

fn edit_manual_organization_at(
    vault_path: &Path,
    edited: &UpdateManualOrganizationInput,
    base: Option<&UpdateManualOrganizationInput>,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(&edited.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始人工整理事务：{error}"))?;
    let rebased = base
        .map(|base| rebase_manual_organization(&transaction, edited, base))
        .transpose()?;
    let input = rebased.as_ref().unwrap_or(edited);
    let document_type = validate_document_type(&input.document_type)?;
    let series_name = validate_series_name(&input.series_name)?;
    let tags = validate_tag_names(&input.tags)?;
    let timestamp = now_millis()?;
    insert_organization_revision(
        &transaction,
        &input.document_id,
        "before_manual_organization",
        timestamp,
    )?;
    let updated = transaction
        .execute(
            "UPDATE documents SET document_type = ?1, type_locked = ?2, series_name = ?3, \
                series_locked = ?4, status = 'organized', updated_at = ?5 \
             WHERE id = ?6 AND status != 'trashed'",
            params![
                document_type,
                input.type_locked,
                series_name,
                input.series_locked,
                timestamp,
                input.document_id
            ],
        )
        .map_err(|error| format!("无法保存人工分类：{error}"))?;
    if updated != 1 {
        return Err("待整理文档不存在或位于回收站".to_string());
    }
    transaction
        .execute(
            "DELETE FROM document_tags WHERE document_id = ?1",
            [&input.document_id],
        )
        .map_err(|error| format!("无法替换人工标签：{error}"))?;
    for (name, normalized_name) in tags {
        let tag_id = resolve_or_create_tag(&transaction, &name, &normalized_name, timestamp)?;
        transaction
            .execute(
                "INSERT OR IGNORE INTO document_tags (document_id, tag_id, source, locked, created_at) \
                 VALUES (?1, ?2, 'manual', 1, ?3)",
                params![input.document_id, tag_id, timestamp],
            )
            .map_err(|error| format!("无法保存人工标签：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交人工整理：{error}"))?;
    get_document(&connection, &input.document_id)
}

fn add_manual_tags_at(
    vault_path: &Path,
    input: &AddManualTagsInput,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    let tags = validate_tag_names(&input.tags)?;
    if tags.is_empty() {
        return Err("至少需要一个有效标签".to_string());
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始批量添加标签事务：{error}"))?;
    let status: Option<String> = transaction
        .query_row(
            "SELECT status FROM public_documents WHERE id = ?1",
            [&input.document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取标签目标文档：{error}"))?;
    match status.as_deref() {
        None => return Err("待添加标签的文档不存在".to_string()),
        Some("trashed") => return Err("不能给回收站文档添加标签".to_string()),
        _ => {}
    }

    let timestamp = now_millis()?;
    let mut resolved = Vec::with_capacity(tags.len());
    let mut needs_change = false;
    for (name, normalized_name) in tags {
        let tag_id = resolve_or_create_tag(&transaction, &name, &normalized_name, timestamp)?;
        let current: Option<(String, bool)> = transaction
            .query_row(
                "SELECT source, locked FROM document_tags WHERE document_id = ?1 AND tag_id = ?2",
                params![input.document_id, tag_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("无法检查已有标签：{error}"))?;
        if !matches!(current.as_ref(), Some((source, true)) if source == "manual") {
            needs_change = true;
        }
        resolved.push(tag_id);
    }
    if !needs_change {
        transaction
            .commit()
            .map_err(|error| format!("无法结束标签检查事务：{error}"))?;
        return get_document(&connection, &input.document_id);
    }

    insert_organization_revision(
        &transaction,
        &input.document_id,
        "before_manual_tag_add",
        timestamp,
    )?;
    for tag_id in resolved {
        transaction
            .execute(
                "INSERT INTO document_tags (document_id, tag_id, source, locked, created_at) \
                 VALUES (?1, ?2, 'manual', 1, ?3) \
                 ON CONFLICT(document_id, tag_id) DO UPDATE SET source = 'manual', locked = 1",
                params![input.document_id, tag_id, timestamp],
            )
            .map_err(|error| format!("无法添加人工标签：{error}"))?;
    }
    let tag_count: i64 = transaction
        .query_row(
            "SELECT COUNT(*) FROM document_tags WHERE document_id = ?1",
            [&input.document_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查文档标签数量：{error}"))?;
    if tag_count > MAX_DOCUMENT_TAGS as i64 {
        return Err(format!("添加后单篇文档会超过 {MAX_DOCUMENT_TAGS} 个标签"));
    }
    transaction
        .execute(
            "UPDATE documents SET status = 'organized', updated_at = ?1 WHERE id = ?2",
            params![timestamp, input.document_id],
        )
        .map_err(|error| format!("无法更新文档整理状态：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交人工标签：{error}"))?;
    get_document(&connection, &input.document_id)
}

fn apply_ai_organization_at(
    vault_path: &Path,
    input: &ApplyAiOrganizationInput,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    if input.expected_snapshot_token.len() != 64
        || !input
            .expected_snapshot_token
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("AI 整理快照令牌无效，请重新生成建议".to_string());
    }
    let document_type = input
        .document_type
        .as_deref()
        .map(validate_document_type)
        .transpose()?;
    let series_name = input
        .series_name
        .as_deref()
        .map(validate_series_name)
        .transpose()?;
    let tags = validate_tag_names(&input.tags)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始 AI 整理事务：{error}"))?;
    validate_queued_ai_job_for_application(
        &transaction,
        input.ai_job_id.as_deref(),
        &input.document_id,
        "organization",
    )?;
    let current: Option<(i64, bool, bool, String)> = transaction
        .query_row(
            "SELECT updated_at, type_locked, series_locked, status FROM public_documents WHERE id = ?1",
            [&input.document_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取 AI 整理目标：{error}"))?;
    let Some((updated_at, type_locked, series_locked, status)) = current else {
        return Err("待整理文档不存在".to_string());
    };
    if status == "trashed" {
        return Err("回收站文档不能整理".to_string());
    }
    if !input.force && updated_at != input.expected_updated_at {
        return Err("文档在 AI 分类后已被修改，旧整理建议不能覆盖新状态".to_string());
    }
    let current_snapshot_token = ai_organization_snapshot_token(&transaction, &input.document_id)?;
    if !input.force && current_snapshot_token != input.expected_snapshot_token {
        return Err("文档正文或整理信息在候选生成后已经变化，旧整理建议不能覆盖新状态".to_string());
    }
    let timestamp = now_millis()?.max(updated_at.saturating_add(1));
    insert_organization_revision(
        &transaction,
        &input.document_id,
        if input.force {
            "before_forced_ai_organization"
        } else {
            "before_ai_organization"
        },
        timestamp,
    )?;
    if let Some(document_type) = document_type.filter(|_| !type_locked) {
        transaction
            .execute(
                "UPDATE documents SET document_type = ?1 WHERE id = ?2",
                params![document_type, input.document_id],
            )
            .map_err(|error| format!("无法应用 AI 文档类型：{error}"))?;
    }
    if let Some(series_name) = series_name.filter(|_| !series_locked) {
        transaction
            .execute(
                "UPDATE documents SET series_name = ?1 WHERE id = ?2",
                params![series_name, input.document_id],
            )
            .map_err(|error| format!("无法应用 AI 系列：{error}"))?;
    }
    // Suggestions add only the selected tags; deselection never deletes existing tags.
    for (name, normalized_name) in tags {
        let tag_id = resolve_or_create_tag(&transaction, &name, &normalized_name, timestamp)?;
        transaction
            .execute(
                "INSERT OR IGNORE INTO document_tags \
                    (document_id, tag_id, source, locked, created_at) \
                 VALUES (?1, ?2, 'ai', 0, ?3)",
                params![input.document_id, tag_id, timestamp],
            )
            .map_err(|error| format!("无法应用 AI 标签：{error}"))?;
    }
    let tag_count: i64 = transaction
        .query_row(
            "SELECT COUNT(*) FROM document_tags WHERE document_id = ?1",
            [&input.document_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法核对 AI 整理后的标签数量：{error}"))?;
    if tag_count > MAX_DOCUMENT_TAGS as i64 {
        return Err(format!(
            "保留人工或锁定标签后，单篇文档会超过 {MAX_DOCUMENT_TAGS} 个标签"
        ));
    }
    transaction
        .execute(
            "UPDATE documents SET status = 'organized', updated_at = ?1 WHERE id = ?2",
            params![timestamp, input.document_id],
        )
        .map_err(|error| format!("无法完成 AI 整理：{error}"))?;
    mark_queued_ai_job_applied(&transaction, input.ai_job_id.as_deref(), timestamp)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交 AI 整理：{error}"))?;
    get_document(&connection, &input.document_id)
}

fn list_organization_revisions_at(
    vault_path: &Path,
    document_id: &str,
) -> Result<Vec<OrganizationRevisionEntry>, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut statement = connection
        .prepare(
            "SELECT id, document_id, created_at, reason, document_type, type_locked, \
                series_name, series_locked, tags_json FROM organization_revisions \
             WHERE document_id = ?1 AND document_id IN (SELECT id FROM public_documents) ORDER BY created_at DESC, id DESC",
        )
        .map_err(|error| format!("无法准备整理历史查询：{error}"))?;
    let rows = statement
        .query_map([document_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, bool>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, bool>(7)?,
                row.get::<_, String>(8)?,
            ))
        })
        .map_err(|error| format!("无法读取整理历史：{error}"))?;
    let mut revisions = Vec::new();
    for row in rows {
        let (
            id,
            document_id,
            created_at,
            reason,
            document_type,
            type_locked,
            series_name,
            series_locked,
            tags_json,
        ) = row.map_err(|error| format!("无法解析整理历史：{error}"))?;
        let tags = serde_json::from_str(&tags_json)
            .map_err(|error| format!("整理历史标签损坏：{error}"))?;
        revisions.push(OrganizationRevisionEntry {
            id,
            document_id,
            created_at,
            reason,
            document_type,
            type_locked,
            series_name,
            series_locked,
            tags,
        });
    }
    Ok(revisions)
}

fn restore_organization_revision_at(
    vault_path: &Path,
    document_id: &str,
    revision_id: &str,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    Uuid::parse_str(revision_id).map_err(|_| "整理历史 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始整理历史恢复事务：{error}"))?;
    let snapshot: Option<(String, bool, String, bool, String)> = transaction
        .query_row(
            "SELECT document_type, type_locked, series_name, series_locked, tags_json \
             FROM organization_revisions WHERE id = ?1 AND document_id = ?2",
            params![revision_id, document_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("无法读取待恢复整理历史：{error}"))?;
    let Some((document_type, type_locked, series_name, series_locked, tags_json)) = snapshot else {
        return Err("整理历史不存在或不属于当前文档".to_string());
    };
    let tags: Vec<OrganizationTagSnapshot> =
        serde_json::from_str(&tags_json).map_err(|error| format!("整理历史标签损坏：{error}"))?;
    let current_updated_at: i64 = transaction
        .query_row(
            "SELECT updated_at FROM public_documents WHERE id = ?1 AND status != 'trashed'",
            [document_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取整理历史目标：{error}"))?
        .ok_or_else(|| "待恢复文档不存在或位于回收站".to_string())?;
    let timestamp = now_millis()?.max(current_updated_at.saturating_add(1));
    insert_organization_revision(
        &transaction,
        document_id,
        "before_organization_restore",
        timestamp,
    )?;
    transaction
        .execute(
            "UPDATE documents SET document_type = ?1, type_locked = ?2, series_name = ?3, \
                series_locked = ?4, status = 'organized', updated_at = ?5 WHERE id = ?6",
            params![
                document_type,
                type_locked,
                series_name,
                series_locked,
                timestamp,
                document_id
            ],
        )
        .map_err(|error| format!("无法恢复整理字段：{error}"))?;
    transaction
        .execute(
            "DELETE FROM document_tags WHERE document_id = ?1",
            [document_id],
        )
        .map_err(|error| format!("无法恢复整理标签：{error}"))?;
    for tag in tags {
        let name = tag.name.trim();
        let normalized = normalize_tag_key(name);
        let tag_id = resolve_or_create_tag(&transaction, name, &normalized, timestamp)?;
        transaction
            .execute(
                "INSERT INTO document_tags (document_id, tag_id, source, locked, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![document_id, tag_id, tag.source, tag.locked, timestamp],
            )
            .map_err(|error| format!("无法恢复整理标签：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交整理历史恢复：{error}"))?;
    get_document(&connection, document_id)
}

fn list_tags_at(vault_path: &Path) -> Result<Vec<StoredTag>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut statement = connection
        .prepare(
            "SELECT t.id, t.name, COUNT(dt.document_id) FROM tags t \
             LEFT JOIN document_tags dt ON dt.tag_id = t.id AND dt.document_id IN (SELECT id FROM public_documents) \
             WHERE dt.document_id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM document_tags links WHERE links.tag_id=t.id) \
             GROUP BY t.id, t.name ORDER BY COUNT(dt.document_id) DESC, t.name COLLATE NOCASE",
        )
        .map_err(|error| format!("无法准备标签列表：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|error| format!("无法读取标签列表：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析标签列表：{error}"))?;
    let mut alias_statement = connection
        .prepare("SELECT alias FROM public_tag_aliases WHERE tag_id = ?1 ORDER BY alias COLLATE NOCASE")
        .map_err(|error| format!("无法准备标签别名查询：{error}"))?;
    rows.into_iter()
        .map(|(id, name, document_count)| {
            let aliases = alias_statement
                .query_map([&id], |row| row.get(0))
                .map_err(|error| format!("无法读取标签别名：{error}"))?
                .collect::<Result<Vec<String>, _>>()
                .map_err(|error| format!("无法解析标签别名：{error}"))?;
            Ok(StoredTag {
                id,
                name,
                aliases,
                document_count,
            })
        })
        .collect()
}

fn renamed_or_updated_tag(vault_path: &Path, tag_id: &str) -> Result<StoredTag, String> {
    list_tags_at(vault_path)?
        .into_iter()
        .find(|tag| tag.id == tag_id)
        .ok_or_else(|| "标签更新后无法重新读取".to_string())
}

fn rename_tag_at(vault_path: &Path, input: &RenameTagInput) -> Result<StoredTag, String> {
    Uuid::parse_str(&input.tag_id).map_err(|_| "标签 UUID 无效".to_string())?;
    let (name, normalized_name) = validate_single_tag_name(&input.name, "规范标签名称")?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始标签重命名事务：{error}"))?;
    let current: Option<(String, String)> = transaction
        .query_row(
            "SELECT name, normalized_name FROM public_tags WHERE id = ?1",
            [&input.tag_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待重命名标签：{error}"))?;
    let Some((current_name, current_normalized_name)) = current else {
        return Err("待重命名标签不存在".to_string());
    };
    let canonical_owner: Option<String> = transaction
        .query_row(
            "SELECT id FROM tags WHERE normalized_name = ?1",
            [&normalized_name],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法检查规范标签名称：{error}"))?;
    if canonical_owner
        .as_deref()
        .is_some_and(|id| id != input.tag_id)
    {
        return Err("该名称已经是另一个规范标签；请使用标签融合".to_string());
    }
    let alias_owner: Option<String> = transaction
        .query_row(
            "SELECT tag_id FROM tag_aliases WHERE normalized_alias = ?1",
            [&normalized_name],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法检查标签别名：{error}"))?;
    if alias_owner.as_deref().is_some_and(|id| id != input.tag_id) {
        return Err("该名称已经是另一个标签的别名".to_string());
    }
    let timestamp = now_millis()?;
    if alias_owner.as_deref() == Some(input.tag_id.as_str()) {
        transaction
            .execute(
                "DELETE FROM tag_aliases WHERE tag_id = ?1 AND normalized_alias = ?2",
                params![input.tag_id, normalized_name],
            )
            .map_err(|error| format!("无法把现有别名提升为规范名：{error}"))?;
    }
    transaction
        .execute(
            "UPDATE tags SET name = ?1, normalized_name = ?2, updated_at = ?3 WHERE id = ?4",
            params![name, normalized_name, timestamp, input.tag_id],
        )
        .map_err(|error| format!("无法重命名规范标签：{error}"))?;
    transaction
        .execute(
            "UPDATE collections SET source_label = ?1, updated_at = ?2 \
             WHERE source_kind = 'tag' AND source_tag_id = ?3",
            params![name, timestamp, input.tag_id],
        )
        .map_err(|error| format!("无法同步标签筛选集合名称：{error}"))?;
    if current_normalized_name != normalized_name {
        let old_alias_owner: Option<String> = transaction
            .query_row(
                "SELECT tag_id FROM tag_aliases WHERE normalized_alias = ?1",
                [&current_normalized_name],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("无法检查旧规范名别名：{error}"))?;
        if old_alias_owner
            .as_deref()
            .is_some_and(|id| id != input.tag_id)
        {
            return Err("旧规范名称已属于另一个标签，不能安全重命名".to_string());
        }
        transaction
            .execute(
                "INSERT OR IGNORE INTO tag_aliases (id, tag_id, alias, normalized_alias, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![Uuid::now_v7().to_string(), input.tag_id, current_name, current_normalized_name, timestamp],
            )
            .map_err(|error| format!("无法保留旧规范名别名：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交标签重命名：{error}"))?;
    renamed_or_updated_tag(vault_path, &input.tag_id)
}

fn add_tag_alias_at(vault_path: &Path, input: &UpdateTagAliasInput) -> Result<StoredTag, String> {
    Uuid::parse_str(&input.tag_id).map_err(|_| "标签 UUID 无效".to_string())?;
    let (alias, normalized_alias) = validate_single_tag_name(&input.alias, "标签别名")?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始添加标签别名事务：{error}"))?;
    let target_exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM public_tags WHERE id = ?1)",
            [&input.tag_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查目标标签：{error}"))?;
    if !target_exists {
        return Err("目标规范标签不存在".to_string());
    }
    let canonical_owner: Option<String> = transaction
        .query_row(
            "SELECT id FROM tags WHERE normalized_name = ?1",
            [&normalized_alias],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法检查规范标签名称：{error}"))?;
    if canonical_owner.as_deref() == Some(input.tag_id.as_str()) {
        return Err("该名称就是当前规范标签，不需要添加为别名".to_string());
    }
    if canonical_owner.is_some() {
        return Err("该名称已经是另一个规范标签；请使用标签融合".to_string());
    }
    let alias_owner: Option<String> = transaction
        .query_row(
            "SELECT tag_id FROM tag_aliases WHERE normalized_alias = ?1",
            [&normalized_alias],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法检查已有标签别名：{error}"))?;
    if alias_owner.as_deref() == Some(input.tag_id.as_str()) {
        transaction
            .commit()
            .map_err(|error| format!("无法完成别名检查：{error}"))?;
        return renamed_or_updated_tag(vault_path, &input.tag_id);
    }
    if alias_owner.is_some() {
        return Err("该别名已经属于另一个规范标签".to_string());
    }
    transaction
        .execute(
            "INSERT INTO tag_aliases (id, tag_id, alias, normalized_alias, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                Uuid::now_v7().to_string(),
                input.tag_id,
                alias,
                normalized_alias,
                now_millis()?
            ],
        )
        .map_err(|error| format!("无法添加标签别名：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交标签别名：{error}"))?;
    renamed_or_updated_tag(vault_path, &input.tag_id)
}

fn remove_tag_alias_at(
    vault_path: &Path,
    input: &UpdateTagAliasInput,
) -> Result<StoredTag, String> {
    Uuid::parse_str(&input.tag_id).map_err(|_| "标签 UUID 无效".to_string())?;
    let (_, normalized_alias) = validate_single_tag_name(&input.alias, "标签别名")?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let removed = connection
        .execute(
            "DELETE FROM tag_aliases WHERE tag_id = ?1 AND normalized_alias = ?2 AND id IN (SELECT id FROM public_tag_aliases)",
            params![input.tag_id, normalized_alias],
        )
        .map_err(|error| format!("无法移除标签别名：{error}"))?;
    if removed != 1 {
        return Err("待移除的标签别名不存在".to_string());
    }
    renamed_or_updated_tag(vault_path, &input.tag_id)
}

fn merged_tag_link(source: &TagLinkSnapshot, target: Option<&TagLinkSnapshot>) -> TagLinkSnapshot {
    let source_name =
        if source.source == "manual" || target.is_some_and(|item| item.source == "manual") {
            "manual"
        } else {
            "ai"
        };
    TagLinkSnapshot {
        source: source_name.to_string(),
        locked: source.locked || target.is_some_and(|item| item.locked),
        created_at: target
            .map(|item| item.created_at.min(source.created_at))
            .unwrap_or(source.created_at),
    }
}

fn merge_tags_at(
    vault_path: &Path,
    input: &MergeTagsInput,
) -> Result<TagMergeRevisionEntry, String> {
    Uuid::parse_str(&input.source_tag_id).map_err(|_| "来源标签 UUID 无效".to_string())?;
    Uuid::parse_str(&input.target_tag_id).map_err(|_| "目标标签 UUID 无效".to_string())?;
    if input.source_tag_id == input.target_tag_id {
        return Err("来源标签和目标规范标签不能相同".to_string());
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始标签融合事务：{error}"))?;
    let source: Option<(String, String, i64)> = transaction
        .query_row(
            "SELECT name, normalized_name, created_at FROM public_tags WHERE id = ?1",
            [&input.source_tag_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取来源标签：{error}"))?;
    let Some((source_name, source_normalized_name, source_created_at)) = source else {
        return Err("来源标签不存在，可能已被融合".to_string());
    };
    let target_name: Option<String> = transaction
        .query_row(
            "SELECT name FROM public_tags WHERE id = ?1",
            [&input.target_tag_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取目标标签：{error}"))?;
    let target_name = target_name.ok_or_else(|| "目标规范标签不存在".to_string())?;
    let conflicting_alias_target: Option<String> = transaction
        .query_row(
            "SELECT tag_id FROM tag_aliases WHERE normalized_alias = ?1",
            [&source_normalized_name],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法检查旧规范名别名：{error}"))?;
    if conflicting_alias_target.is_some() {
        return Err("旧规范名称已经作为标签别名存在，不能安全融合".to_string());
    }
    let source_aliases = {
        let mut statement = transaction
            .prepare(
                "SELECT id, alias, normalized_alias, created_at FROM tag_aliases \
                 WHERE tag_id = ?1 ORDER BY created_at, id",
            )
            .map_err(|error| format!("无法准备来源标签别名：{error}"))?;
        let aliases = statement
            .query_map([&input.source_tag_id], |row| {
                Ok(StoredTagAliasSnapshot {
                    id: row.get(0)?,
                    alias: row.get(1)?,
                    normalized_alias: row.get(2)?,
                    created_at: row.get(3)?,
                })
            })
            .map_err(|error| format!("无法读取来源标签别名：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析来源标签别名：{error}"))?;
        aliases
    };
    let source_links = {
        let mut statement = transaction
            .prepare(
                "SELECT document_id, source, locked, created_at FROM document_tags \
                 WHERE tag_id = ?1 ORDER BY document_id",
            )
            .map_err(|error| format!("无法准备来源标签文档：{error}"))?;
        let links = statement
            .query_map([&input.source_tag_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    TagLinkSnapshot {
                        source: row.get(1)?,
                        locked: row.get(2)?,
                        created_at: row.get(3)?,
                    },
                ))
            })
            .map_err(|error| format!("无法读取来源标签文档：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析来源标签文档：{error}"))?;
        links
    };
    let base_timestamp = now_millis()?;
    let revision_id = Uuid::now_v7().to_string();
    let affected_collection_ids = {
        let mut statement = transaction
            .prepare(
                "SELECT id FROM collections WHERE source_kind = 'tag' AND source_tag_id = ?1 \
                 ORDER BY id",
            )
            .map_err(|error| format!("无法准备标签集合迁移查询：{error}"))?;
        let rows = statement
            .query_map([&input.source_tag_id], |row| row.get::<_, String>(0))
            .map_err(|error| format!("无法读取标签集合迁移目标：{error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析标签集合迁移目标：{error}"))?
    };
    let mut snapshots = Vec::new();
    for (document_id, source_link) in source_links {
        let target_link = transaction
            .query_row(
                "SELECT source, locked, created_at FROM document_tags WHERE document_id = ?1 AND tag_id = ?2",
                params![document_id, input.target_tag_id],
                |row| Ok(TagLinkSnapshot { source: row.get(0)?, locked: row.get(1)?, created_at: row.get(2)? }),
            )
            .optional()
            .map_err(|error| format!("无法读取目标标签文档关联：{error}"))?;
        let (current_updated_at, status_before_merge): (i64, String) = transaction
            .query_row(
                "SELECT updated_at, status FROM documents WHERE id = ?1",
                [&document_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|error| format!("无法读取融合文档：{error}"))?;
        let merged_updated_at = base_timestamp.max(current_updated_at.saturating_add(1));
        let merged_link = merged_tag_link(&source_link, target_link.as_ref());
        insert_organization_revision(
            &transaction,
            &document_id,
            "before_tag_merge",
            merged_updated_at,
        )?;
        transaction
            .execute(
                "INSERT INTO document_tags (document_id, tag_id, source, locked, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(document_id, tag_id) DO UPDATE SET \
                 source = excluded.source, locked = excluded.locked, created_at = excluded.created_at",
                params![document_id, input.target_tag_id, merged_link.source, merged_link.locked, merged_link.created_at],
            )
            .map_err(|error| format!("无法融合标签文档关联：{error}"))?;
        transaction
            .execute(
                "DELETE FROM document_tags WHERE document_id = ?1 AND tag_id = ?2",
                params![document_id, input.source_tag_id],
            )
            .map_err(|error| format!("无法移除旧标签关联：{error}"))?;
        transaction
            .execute(
                "UPDATE documents SET updated_at = ?1 WHERE id = ?2",
                params![merged_updated_at, document_id],
            )
            .map_err(|error| format!("无法标记标签融合文档：{error}"))?;
        snapshots.push(TagMergeDocumentSnapshot {
            document_id,
            source_link: Some(source_link),
            target_link,
            merged_link,
            merged_updated_at,
            status_before_merge,
        });
    }
    transaction
        .execute(
            "UPDATE tag_aliases SET tag_id = ?1 WHERE tag_id = ?2",
            params![input.target_tag_id, input.source_tag_id],
        )
        .map_err(|error| format!("无法迁移标签别名：{error}"))?;
    transaction
        .execute(
            "UPDATE collections SET source_tag_id = ?1, source_label = ?2, updated_at = ?3 \
             WHERE source_kind = 'tag' AND source_tag_id = ?4",
            params![
                input.target_tag_id,
                target_name,
                base_timestamp,
                input.source_tag_id
            ],
        )
        .map_err(|error| format!("无法迁移标签筛选集合：{error}"))?;
    transaction
        .execute("DELETE FROM tags WHERE id = ?1", [&input.source_tag_id])
        .map_err(|error| format!("无法移除旧规范标签：{error}"))?;
    let source_name_alias_id = Uuid::now_v7().to_string();
    let source_name_alias_created_at = base_timestamp;
    let inserted_source_name_alias = transaction
        .execute(
            "INSERT INTO tag_aliases (id, tag_id, alias, normalized_alias, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                source_name_alias_id,
                input.target_tag_id,
                source_name,
                source_normalized_name,
                source_name_alias_created_at
            ],
        )
        .map_err(|error| format!("无法保存旧规范名别名：{error}"))?;
    if inserted_source_name_alias != 1 {
        return Err("无法保存可追溯的旧规范名别名".to_string());
    }
    let aliases_json = serde_json::to_string(&source_aliases)
        .map_err(|error| format!("无法编码标签别名历史：{error}"))?;
    let links_json = serde_json::to_string(&snapshots)
        .map_err(|error| format!("无法编码标签融合历史：{error}"))?;
    transaction
        .execute(
            "INSERT INTO tag_merge_revisions (id, created_at, source_tag_id, target_tag_id, \
                source_name, source_normalized_name, source_created_at, source_name_alias_id, \
                source_name_alias_created_at, source_aliases_json, links_json, \
                affected_document_count, status) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'active')",
            params![
                revision_id,
                base_timestamp,
                input.source_tag_id,
                input.target_tag_id,
                source_name,
                source_normalized_name,
                source_created_at,
                source_name_alias_id,
                source_name_alias_created_at,
                aliases_json,
                links_json,
                snapshots.len() as i64
            ],
        )
        .map_err(|error| format!("无法保存标签融合历史：{error}"))?;
    for collection_id in affected_collection_ids {
        transaction
            .execute(
                "INSERT INTO tag_merge_collection_origins (revision_id, collection_id) \
                 VALUES (?1, ?2)",
                params![revision_id, collection_id],
            )
            .map_err(|error| format!("无法保存标签集合融合来源：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交标签融合：{error}"))?;
    Ok(TagMergeRevisionEntry {
        id: revision_id,
        created_at: base_timestamp,
        source_name,
        target_name,
        affected_document_count: snapshots.len() as i64,
        status: "active".to_string(),
        undone_at: None,
    })
}

fn list_tag_merge_revisions_at(vault_path: &Path) -> Result<Vec<TagMergeRevisionEntry>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut statement = connection
        .prepare(
            "SELECT r.id, r.created_at, r.source_name, COALESCE(t.name, ?1), \
                r.affected_document_count, r.status, r.undone_at FROM public_tag_merge_revisions r \
             LEFT JOIN tags t ON t.id = r.target_tag_id ORDER BY r.created_at DESC LIMIT 30",
        )
        .map_err(|error| format!("无法准备标签融合历史：{error}"))?;
    let revisions = statement
        .query_map([crate::language::pick("已移除标签", "Removed tag")], |row| {
            Ok(TagMergeRevisionEntry {
                id: row.get(0)?,
                created_at: row.get(1)?,
                source_name: row.get(2)?,
                target_name: row.get(3)?,
                affected_document_count: row.get(4)?,
                status: row.get(5)?,
                undone_at: row.get(6)?,
            })
        })
        .map_err(|error| format!("无法读取标签融合历史：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析标签融合历史：{error}"))?;
    Ok(revisions)
}

fn undo_tag_merge_at(
    vault_path: &Path,
    revision_id: &str,
) -> Result<TagMergeRevisionEntry, String> {
    Uuid::parse_str(revision_id).map_err(|_| "标签融合历史 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始撤回标签融合事务：{error}"))?;
    let row: Option<StoredTagMergeSnapshot> = transaction
        .query_row(
            "SELECT created_at, source_tag_id, target_tag_id, source_name, source_normalized_name, \
                source_created_at, source_name_alias_id, source_name_alias_created_at, \
                source_aliases_json, links_json, affected_document_count, status \
             FROM public_tag_merge_revisions WHERE id = ?1",
            [revision_id],
            |row| Ok(StoredTagMergeSnapshot {
                created_at: row.get(0)?,
                source_tag_id: row.get(1)?,
                target_tag_id: row.get(2)?,
                source_name: row.get(3)?,
                source_normalized_name: row.get(4)?,
                source_created_at: row.get(5)?,
                source_name_alias_id: row.get(6)?,
                source_name_alias_created_at: row.get(7)?,
                aliases_json: row.get(8)?,
                links_json: row.get(9)?,
                affected_document_count: row.get(10)?,
                status: row.get(11)?,
            }),
        )
        .optional()
        .map_err(|error| format!("无法读取标签融合历史：{error}"))?;
    let Some(StoredTagMergeSnapshot {
        created_at,
        source_tag_id,
        target_tag_id,
        source_name,
        source_normalized_name,
        source_created_at,
        source_name_alias_id,
        source_name_alias_created_at,
        aliases_json,
        links_json,
        affected_document_count,
        status,
    }) = row
    else {
        return Err("标签融合历史不存在".to_string());
    };
    if status != "active" {
        return Err("这次标签融合已经撤回".to_string());
    }
    let target_name: String = transaction
        .query_row(
            "SELECT name FROM tags WHERE id = ?1",
            [&target_tag_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("无法读取目标标签：{error}"))?
        .ok_or_else(|| "目标标签已经不存在，不能自动撤回".to_string())?;
    let normalized_exists: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tags WHERE normalized_name = ?1)",
            [&source_normalized_name],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查旧规范标签：{error}"))?;
    if normalized_exists {
        return Err("旧规范标签名称已被重新占用，不能自动撤回".to_string());
    }
    let aliases: Vec<StoredTagAliasSnapshot> = serde_json::from_str(&aliases_json)
        .map_err(|error| format!("标签别名历史损坏：{error}"))?;
    let snapshots: Vec<TagMergeDocumentSnapshot> =
        serde_json::from_str(&links_json).map_err(|error| format!("标签融合历史损坏：{error}"))?;
    let source_id_reused: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tags WHERE id = ?1)",
            [&source_tag_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查旧标签 UUID：{error}"))?;
    if source_id_reused {
        return Err("旧标签 UUID 已被重新占用，不能自动撤回".to_string());
    }
    let source_name_alias: Option<(String, String, String, i64)> = transaction
        .query_row(
            "SELECT id, tag_id, alias, created_at FROM tag_aliases WHERE normalized_alias = ?1",
            [&source_normalized_name],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| format!("无法检查融合规范名别名：{error}"))?;
    let source_name_alias_unchanged =
        match (
            source_name_alias_id.as_deref(),
            source_name_alias_created_at,
        ) {
            (Some(expected_id), Some(expected_created_at)) => source_name_alias
                .as_ref()
                .is_some_and(|(id, owner_id, alias, alias_created_at)| {
                    id == expected_id
                        && owner_id == &target_tag_id
                        && alias == &source_name
                        && *alias_created_at == expected_created_at
                }),
            (None, None) => {
                source_name_alias
                    .as_ref()
                    .is_some_and(|(_, owner_id, alias, alias_created_at)| {
                        owner_id == &target_tag_id
                            && alias == &source_name
                            && *alias_created_at == created_at
                    })
            }
            _ => return Err("旧规范名称别名历史损坏，不能自动撤回".to_string()),
        };
    if !source_name_alias_unchanged {
        return Err("旧规范名称在融合后又被修改或占用，不能自动撤回".to_string());
    }
    for alias in &aliases {
        let canonical_owner: Option<String> = transaction
            .query_row(
                "SELECT id FROM tags WHERE normalized_name = ?1",
                [&alias.normalized_alias],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("无法检查历史别名规范占用：{error}"))?;
        if canonical_owner.is_some() {
            return Err(format!(
                "历史别名“{}”已成为规范标签，不能自动撤回",
                alias.alias
            ));
        }
        let current_alias: Option<(String, String, String, i64)> = transaction
            .query_row(
                "SELECT id, tag_id, alias, created_at FROM tag_aliases \
                 WHERE normalized_alias = ?1",
                [&alias.normalized_alias],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(|error| format!("无法检查历史别名占用：{error}"))?;
        if current_alias.as_ref()
            != Some(&(
                alias.id.clone(),
                target_tag_id.clone(),
                alias.alias.clone(),
                alias.created_at,
            ))
        {
            return Err(format!(
                "历史别名“{}”在融合后又被修改或占用，不能自动撤回",
                alias.alias
            ));
        }
    }
    for snapshot in &snapshots {
        let updated_at: i64 = transaction
            .query_row(
                "SELECT updated_at FROM documents WHERE id = ?1",
                [&snapshot.document_id],
                |row| row.get(0),
            )
            .map_err(|error| format!("无法检查融合后的文档：{error}"))?;
        let current_link: Option<TagLinkSnapshot> = transaction
            .query_row(
                "SELECT source, locked, created_at FROM document_tags WHERE document_id = ?1 AND tag_id = ?2",
                params![snapshot.document_id, target_tag_id],
                |row| Ok(TagLinkSnapshot { source: row.get(0)?, locked: row.get(1)?, created_at: row.get(2)? }),
            )
            .optional()
            .map_err(|error| format!("无法检查融合后的标签：{error}"))?;
        if updated_at != snapshot.merged_updated_at
            || current_link.as_ref() != Some(&snapshot.merged_link)
        {
            return Err(format!(
                "“{}”在标签融合后又被修改，不能自动撤回",
                snapshot.document_id
            ));
        }
    }
    let removed_source_alias = if let Some(source_name_alias_id) = source_name_alias_id {
        transaction
            .execute(
                "DELETE FROM tag_aliases WHERE id = ?1 AND tag_id = ?2 \
                 AND normalized_alias = ?3 AND alias = ?4 AND created_at = ?5",
                params![
                    source_name_alias_id,
                    target_tag_id,
                    source_normalized_name,
                    source_name,
                    source_name_alias_created_at
                ],
            )
            .map_err(|error| format!("无法移除融合别名：{error}"))?
    } else {
        transaction
            .execute(
                "DELETE FROM tag_aliases WHERE tag_id = ?1 AND normalized_alias = ?2 \
                 AND alias = ?3 AND created_at = ?4",
                params![
                    target_tag_id,
                    source_normalized_name,
                    source_name,
                    created_at
                ],
            )
            .map_err(|error| format!("无法移除旧版融合别名：{error}"))?
    };
    if removed_source_alias != 1 {
        return Err("融合规范名别名已变化，不能自动撤回".to_string());
    }
    transaction
        .execute(
            "INSERT INTO tags (id, name, normalized_name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![source_tag_id, source_name, source_normalized_name, source_created_at, source_created_at],
        )
        .map_err(|error| format!("无法恢复旧规范标签：{error}"))?;
    transaction
        .execute(
            "UPDATE collections SET source_tag_id = ?1, source_label = ?2, updated_at = ?3 \
             WHERE source_kind = 'tag' AND source_tag_id = ?4 \
               AND id IN (SELECT collection_id FROM tag_merge_collection_origins \
                          WHERE revision_id = ?5)",
            params![
                source_tag_id,
                source_name,
                now_millis()?,
                target_tag_id,
                revision_id
            ],
        )
        .map_err(|error| format!("无法恢复标签筛选集合来源：{error}"))?;
    for alias in aliases {
        let restored_alias = transaction
            .execute(
                "UPDATE tag_aliases SET tag_id = ?1 WHERE id = ?2 AND tag_id = ?3 \
                 AND normalized_alias = ?4",
                params![
                    source_tag_id,
                    alias.id,
                    target_tag_id,
                    alias.normalized_alias
                ],
            )
            .map_err(|error| format!("无法恢复标签别名“{}”：{error}", alias.alias))?;
        if restored_alias != 1 {
            return Err(format!(
                "历史别名“{}”在撤回前发生变化，事务已取消",
                alias.alias
            ));
        }
    }
    let base_timestamp = now_millis()?;
    for snapshot in snapshots {
        let restore_timestamp = base_timestamp.max(snapshot.merged_updated_at.saturating_add(1));
        insert_organization_revision(
            &transaction,
            &snapshot.document_id,
            "before_tag_merge_undo",
            restore_timestamp,
        )?;
        transaction
            .execute(
                "DELETE FROM document_tags WHERE document_id = ?1 AND tag_id IN (?2, ?3)",
                params![snapshot.document_id, source_tag_id, target_tag_id],
            )
            .map_err(|error| format!("无法清理融合标签关联：{error}"))?;
        if let Some(link) = snapshot.source_link {
            transaction.execute(
                "INSERT INTO document_tags (document_id, tag_id, source, locked, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![snapshot.document_id, source_tag_id, link.source, link.locked, link.created_at],
            ).map_err(|error| format!("无法恢复来源标签关联：{error}"))?;
        }
        if let Some(link) = snapshot.target_link {
            transaction.execute(
                "INSERT INTO document_tags (document_id, tag_id, source, locked, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![snapshot.document_id, target_tag_id, link.source, link.locked, link.created_at],
            ).map_err(|error| format!("无法恢复目标标签关联：{error}"))?;
        }
        transaction
            .execute(
                "UPDATE documents SET status = ?1, updated_at = ?2 WHERE id = ?3",
                params![
                    snapshot.status_before_merge,
                    restore_timestamp,
                    snapshot.document_id
                ],
            )
            .map_err(|error| format!("无法标记撤回标签融合文档：{error}"))?;
    }
    let undone_at = now_millis()?.max(base_timestamp);
    transaction
        .execute(
            "UPDATE tag_merge_revisions SET status = 'undone', undone_at = ?1 WHERE id = ?2",
            params![undone_at, revision_id],
        )
        .map_err(|error| format!("无法标记标签融合撤回：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交标签融合撤回：{error}"))?;
    Ok(TagMergeRevisionEntry {
        id: revision_id.to_string(),
        created_at,
        source_name,
        target_name,
        affected_document_count,
        status: "undone".to_string(),
        undone_at: Some(undone_at),
    })
}

fn polish_candidate_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredPolishCandidate> {
    Ok(StoredPolishCandidate {
        id: row.get(0)?,
        document_id: row.get(1)?,
        created_at: row.get(2)?,
        status: row.get(3)?,
        original_body: row.get(4)?,
        original_text: row.get(5)?,
        revised_text: row.get(6)?,
        selection_start: row.get(7)?,
        selection_end: row.get(8)?,
        summary: row.get(9)?,
        confidence: row.get(10)?,
        provider: row.get(11)?,
        model: row.get(12)?,
        polish_strength: row.get(13)?,
        elapsed_ms: row.get(14)?,
        applied_body: row.get(15)?,
        resolved_at: row.get(16)?,
        ai_job_id: row.get(17)?,
    })
}

const POLISH_CANDIDATE_COLUMNS: &str =
    "id, document_id, created_at, status, original_body, original_text, revised_text, \
     selection_start, selection_end, summary, confidence, provider, model, polish_strength, \
     elapsed_ms, applied_body, resolved_at, ai_job_id";

fn save_polish_candidate_at(
    vault_path: &Path,
    input: &SavePolishCandidateInput,
) -> Result<StoredPolishCandidate, String> {
    Uuid::parse_str(&input.id).map_err(|_| "润色候选 UUID 无效".to_string())?;
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    match (input.ai_job_id.as_deref(), input.ai_job_attempt_count) {
        (Some(job_id), Some(attempt_count)) => {
            Uuid::parse_str(job_id).map_err(|_| "AI 队列任务 UUID 无效".to_string())?;
            if attempt_count <= 0 {
                return Err("AI 队列任务执行代次无效".to_string());
            }
        }
        (None, None) => {}
        _ => return Err("AI 队列任务与执行代次必须同时提供".to_string()),
    }
    if input.selection_start < 0 || input.selection_end < input.selection_start {
        return Err("润色选区无效".to_string());
    }
    if !input.confidence.is_finite() || !(0.0..=1.0).contains(&input.confidence) {
        return Err("润色置信度无效".to_string());
    }
    if input.elapsed_ms < 0 {
        return Err("润色耗时无效".to_string());
    }
    if input.provider.trim().is_empty() || input.model.trim().is_empty() {
        return Err("润色来源模型不能为空".to_string());
    }
    if !matches!(
        input.polish_strength.as_str(),
        "minimal" | "light" | "balanced"
    ) {
        return Err("润色程度无效".to_string());
    }
    let utf16: Vec<u16> = input.original_body.encode_utf16().collect();
    let selection_start =
        usize::try_from(input.selection_start).map_err(|_| "润色选区起点无效".to_string())?;
    let selection_end =
        usize::try_from(input.selection_end).map_err(|_| "润色选区终点无效".to_string())?;
    if selection_end > utf16.len() {
        return Err("润色选区超出正文范围".to_string());
    }
    let selected_text = String::from_utf16(&utf16[selection_start..selection_end])
        .map_err(|_| "润色选区切断了 Unicode 字符".to_string())?;
    if selected_text != input.original_text {
        return Err("润色选区与原文不一致".to_string());
    }
    crate::ai::reference_text::preserve_polish_markers(&input.original_text, &input.revised_text)?;

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始保存润色候选事务：{error}"))?;
    let document: Option<(String, String)> = transaction
        .query_row(
            "SELECT body, status FROM public_documents WHERE id = ?1",
            [&input.document_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取润色文档：{error}"))?;
    let Some((current_body, status)) = document else {
        return Err("待润色文档不存在".to_string());
    };
    if status == "trashed" {
        return Err("回收站文档不能保存润色候选".to_string());
    }
    if current_body != input.original_body {
        return Err("正文在生成润色建议时已经改变，候选没有保存".to_string());
    }
    if let (Some(job_id), Some(attempt_count)) =
        (input.ai_job_id.as_deref(), input.ai_job_attempt_count)
    {
        let linked_job: Option<(String, String, String, i64)> = transaction
            .query_row(
                "SELECT document_id, kind, status, attempt_count FROM ai_jobs WHERE id = ?1",
                [job_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(|error| format!("无法验证润色队列任务：{error}"))?;
        if linked_job
            .as_ref()
            .map(|(document_id, kind, status, attempt)| {
                (
                    document_id.as_str(),
                    kind.as_str(),
                    status.as_str(),
                    *attempt,
                )
            })
            != Some((
                input.document_id.as_str(),
                "polish",
                "running",
                attempt_count,
            ))
        {
            return Err("润色候选与运行中的 AI 队列任务不匹配".to_string());
        }
    }
    let timestamp = now_millis()?;
    transaction
        .execute(
            "UPDATE polish_candidates SET status = 'superseded', resolved_at = ?1 \
             WHERE document_id = ?2 AND status = 'pending'",
            params![timestamp, &input.document_id],
        )
        .map_err(|error| format!("无法替换旧润色候选：{error}"))?;
    transaction
        .execute(
            "INSERT INTO polish_candidates (id, document_id, created_at, status, original_body, \
             original_text, revised_text, selection_start, selection_end, summary, confidence, \
             provider, model, polish_strength, elapsed_ms, applied_body, resolved_at, ai_job_id) \
             VALUES (?1, ?2, ?3, 'pending', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, NULL, NULL, ?15)",
            params![
                &input.id,
                &input.document_id,
                timestamp,
                &input.original_body,
                &input.original_text,
                &input.revised_text,
                input.selection_start,
                input.selection_end,
                &input.summary,
                input.confidence,
                &input.provider,
                &input.model,
                &input.polish_strength,
                input.elapsed_ms,
                &input.ai_job_id,
            ],
        )
        .map_err(|error| format!("无法保存润色候选：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交润色候选：{error}"))?;
    get_polish_candidate_at(vault_path, &input.id)?
        .ok_or_else(|| "润色候选保存后无法读取".to_string())
}

fn get_polish_candidate_at(
    vault_path: &Path,
    candidate_id: &str,
) -> Result<Option<StoredPolishCandidate>, String> {
    Uuid::parse_str(candidate_id).map_err(|_| "润色候选 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    connection
        .query_row(
            &format!("SELECT {POLISH_CANDIDATE_COLUMNS} FROM polish_candidates WHERE document_id IN (SELECT id FROM public_documents) AND id = ?1"),
            [candidate_id],
            polish_candidate_from_row,
        )
        .optional()
        .map_err(|error| format!("无法读取润色候选：{error}"))
}

fn get_pending_polish_candidate_at(
    vault_path: &Path,
    document_id: &str,
) -> Result<Option<StoredPolishCandidate>, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    connection
        .query_row(
            &format!(
                "SELECT {POLISH_CANDIDATE_COLUMNS} FROM polish_candidates \
                 WHERE document_id IN (SELECT id FROM public_documents) AND document_id = ?1 AND status = 'pending' ORDER BY created_at DESC, id DESC LIMIT 1"
            ),
            [document_id],
            polish_candidate_from_row,
        )
        .optional()
        .map_err(|error| format!("无法读取待处理润色候选：{error}"))
}

fn get_latest_applied_polish_candidate_at(
    vault_path: &Path,
    document_id: &str,
) -> Result<Option<StoredPolishCandidate>, String> {
    Uuid::parse_str(document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    connection
        .query_row(
            &format!(
                "SELECT {POLISH_CANDIDATE_COLUMNS} FROM polish_candidates \
                 WHERE document_id IN (SELECT id FROM public_documents) AND document_id = ?1 AND status = 'applied' \
                 ORDER BY resolved_at DESC, created_at DESC, id DESC LIMIT 1"
            ),
            [document_id],
            polish_candidate_from_row,
        )
        .optional()
        .map_err(|error| format!("无法读取最近应用的润色候选：{error}"))
}

fn discard_polish_candidate_at(vault_path: &Path, candidate_id: &str) -> Result<bool, String> {
    Uuid::parse_str(candidate_id).map_err(|_| "润色候选 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let changed = connection
        .execute(
            "UPDATE polish_candidates SET status = 'rejected', resolved_at = ?1 \
             WHERE document_id IN (SELECT id FROM public_documents) AND id = ?2 AND status = 'pending'",
            params![now_millis()?, candidate_id],
        )
        .map_err(|error| format!("无法放弃润色候选：{error}"))?;
    Ok(changed > 0)
}

fn acknowledge_polish_candidate_at(
    vault_path: &Path,
    input: &AcknowledgePolishCandidateInput,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    Uuid::parse_str(&input.candidate_id).map_err(|_| "润色候选 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始确认零修改润色事务：{error}"))?;
    validate_queued_ai_job_for_application(
        &transaction,
        input.ai_job_id.as_deref(),
        &input.document_id,
        "polish",
    )?;
    let candidate: Option<(String, String, String)> = transaction
        .query_row(
            "SELECT document_id, original_body, status FROM polish_candidates WHERE id = ?1",
            [&input.candidate_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| format!("无法验证零修改润色候选：{error}"))?;
    let Some((candidate_document_id, original_body, candidate_status)) = candidate else {
        return Err("待确认的润色候选不存在".to_string());
    };
    if candidate_document_id != input.document_id || candidate_status != "pending" {
        return Err("润色候选与当前文档不匹配或已经处理".to_string());
    }
    let document: Option<(String, String)> = transaction
        .query_row(
            "SELECT body, status FROM public_documents WHERE id = ?1",
            [&input.document_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取零修改润色目标：{error}"))?;
    let Some((body, document_status)) = document else {
        return Err("待确认润色文档不存在".to_string());
    };
    if document_status == "trashed" {
        return Err("回收站文档不能确认润色结果".to_string());
    }
    if body != original_body {
        return Err("正文在润色完成后已经变化，旧结果不能标记为已应用".to_string());
    }
    let timestamp = now_millis()?;
    let changed = transaction
        .execute(
            "UPDATE polish_candidates SET status = 'applied', applied_body = ?1, resolved_at = ?2 \
             WHERE id = ?3 AND status = 'pending'",
            params![body, timestamp, input.candidate_id],
        )
        .map_err(|error| format!("无法确认零修改润色候选：{error}"))?;
    if changed != 1 {
        return Err("润色候选状态已变化".to_string());
    }
    mark_queued_ai_job_applied(&transaction, input.ai_job_id.as_deref(), timestamp)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交零修改润色确认：{error}"))?;
    get_document(&connection, &input.document_id)
}

fn apply_ai_polish_at(
    vault_path: &Path,
    input: &ApplyAiPolishInput,
) -> Result<StoredDocument, String> {
    crate::ai::reference_text::preserve_polish_markers(&input.expected_body, &input.new_body)?;
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    if input.new_body == input.expected_body {
        return Err("没有选中任何可应用的润色修改".to_string());
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始应用润色事务：{error}"))?;
    validate_queued_ai_job_for_application(
        &transaction,
        input.ai_job_id.as_deref(),
        &input.document_id,
        "polish",
    )?;
    let existing: Option<(String, String)> = transaction
        .query_row(
            "SELECT body, status FROM public_documents WHERE id = ?1",
            [&input.document_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待润色文档：{error}"))?;
    let Some((existing_body, status)) = existing else {
        return Err("待润色文档不存在".to_string());
    };
    if status == "trashed" {
        return Err("回收站文档不能应用润色".to_string());
    }
    if existing_body != input.expected_body {
        return Err("正文在生成润色建议后已经改变，请重新生成以避免覆盖新内容".to_string());
    }
    if let Some(candidate_id) = &input.candidate_id {
        Uuid::parse_str(candidate_id).map_err(|_| "润色候选 UUID 无效".to_string())?;
        let candidate: Option<(String, String, String)> = transaction
            .query_row(
                "SELECT document_id, original_body, status FROM polish_candidates WHERE id = ?1",
                [candidate_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|error| format!("无法验证润色候选：{error}"))?;
        let Some((candidate_document_id, candidate_body, candidate_status)) = candidate else {
            return Err("待应用的润色候选不存在".to_string());
        };
        if candidate_document_id != input.document_id || candidate_body != input.expected_body {
            return Err("润色候选与当前文档不匹配".to_string());
        }
        if candidate_status != "pending" {
            return Err("润色候选已经处理，不能重复应用".to_string());
        }
    }
    let timestamp = now_millis()?;
    insert_revision(
        &transaction,
        &input.document_id,
        "before_ai_polish",
        timestamp,
    )?;
    let hash = content_hash(&input.new_body);
    transaction
        .execute(
            "UPDATE documents SET body = ?1, updated_at = MAX(updated_at + 1, ?2), content_hash = ?3 WHERE id = ?4",
            params![&input.new_body, timestamp, hash, &input.document_id],
        )
        .map_err(|error| format!("无法应用润色：{error}"))?;
    crate::asset::sync_document_asset_links(&transaction, &input.document_id, &input.new_body)?;
    if let Some(candidate_id) = &input.candidate_id {
        transaction
            .execute(
                "UPDATE polish_candidates SET status = 'applied', applied_body = ?1, resolved_at = ?2 \
                 WHERE id = ?3 AND status = 'pending'",
                params![&input.new_body, timestamp, candidate_id],
            )
            .map_err(|error| format!("无法记录润色候选应用状态：{error}"))?;
    }
    mark_queued_ai_job_applied(&transaction, input.ai_job_id.as_deref(), timestamp)?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交润色：{error}"))?;
    get_document(&connection, &input.document_id)
}

fn reapply_polish_candidate_at(
    vault_path: &Path,
    input: &ReapplyPolishCandidateInput,
) -> Result<StoredDocument, String> {
    Uuid::parse_str(&input.candidate_id).map_err(|_| "润色候选 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始重新选择润色事务：{error}"))?;
    let candidate: Option<(String, String, Option<String>)> = transaction
        .query_row(
            "SELECT document_id, status, applied_body FROM polish_candidates WHERE id = ?1",
            [&input.candidate_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取已应用润色候选：{error}"))?;
    let Some((document_id, candidate_status, applied_body)) = candidate else {
        return Err("已应用的润色候选不存在".to_string());
    };
    if candidate_status != "applied" {
        return Err("只有已经应用的润色候选可以重新选择".to_string());
    }
    let Some(previous_applied_body) = applied_body else {
        return Err("润色候选缺少上次应用结果".to_string());
    };
    let document: Option<(String, String)> = transaction
        .query_row(
            "SELECT body, status FROM public_documents WHERE id = ?1",
            [&document_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| format!("无法读取待重新选择的文档：{error}"))?;
    let Some((current_body, document_status)) = document else {
        return Err("待重新选择润色的文档不存在".to_string());
    };
    if document_status == "trashed" {
        return Err("回收站文档不能重新选择润色".to_string());
    }
    if current_body != previous_applied_body {
        return Err(
            "正文在上次应用润色后已经改变，不能直接重新选择；请恢复历史或生成新候选".to_string(),
        );
    }
    if input.new_body == current_body {
        return Err("重新选择后的正文没有变化".to_string());
    }
    crate::ai::reference_text::preserve_polish_markers(&current_body, &input.new_body)?;
    let timestamp = now_millis()?;
    insert_revision(
        &transaction,
        &document_id,
        "before_ai_polish_reselect",
        timestamp,
    )?;
    let hash = content_hash(&input.new_body);
    transaction
        .execute(
            "UPDATE documents SET body = ?1, updated_at = MAX(updated_at + 1, ?2), content_hash = ?3 WHERE id = ?4",
            params![&input.new_body, timestamp, hash, &document_id],
        )
        .map_err(|error| format!("无法重新应用润色选择：{error}"))?;
    crate::asset::sync_document_asset_links(&transaction, &document_id, &input.new_body)?;
    transaction
        .execute(
            "UPDATE polish_candidates SET applied_body = ?1, resolved_at = ?2 WHERE id = ?3",
            params![&input.new_body, timestamp, &input.candidate_id],
        )
        .map_err(|error| format!("无法更新润色候选应用结果：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交重新选择的润色：{error}"))?;
    get_document(&connection, &document_id)
}

fn save_document_view_state_at(
    vault_path: &Path,
    input: &SaveDocumentViewStateInput,
) -> Result<DocumentViewState, String> {
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    if input.anchor < 0 || input.head < 0 {
        return Err("光标位置不能为负数".to_string());
    }
    if !input.scroll_top.is_finite() || input.scroll_top < 0.0 {
        return Err("滚动位置无效".to_string());
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let document_exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM public_documents WHERE id = ?1)",
            [&input.document_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法验证文档：{error}"))?;
    if !document_exists {
        return Err("待保存视图状态的文档不存在".to_string());
    }

    let updated_at = now_millis()?;
    connection
        .execute(
            "INSERT INTO document_view_states (document_id, anchor, head, scroll_top, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5) \
             ON CONFLICT(document_id) DO UPDATE SET \
                anchor = excluded.anchor, head = excluded.head, \
                scroll_top = excluded.scroll_top, updated_at = excluded.updated_at",
            params![
                input.document_id,
                input.anchor,
                input.head,
                input.scroll_top,
                updated_at
            ],
        )
        .map_err(|error| format!("无法保存编辑位置：{error}"))?;

    Ok(DocumentViewState {
        document_id: input.document_id.clone(),
        anchor: input.anchor,
        head: input.head,
        scroll_top: input.scroll_top,
        updated_at,
    })
}

fn list_folder_flow_view_states_at(vault_path: &Path) -> Result<Vec<FolderFlowViewState>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let mut statement = connection
        .prepare(
            "SELECT state.folder_id, state.document_id, state.anchor_offset, state.updated_at \
             FROM folder_flow_view_states state \
             INNER JOIN public_documents document ON document.id = state.document_id \
             WHERE document.folder_id = state.folder_id AND document.status != 'trashed' \
             ORDER BY state.folder_id",
        )
        .map_err(|error| format!("无法准备一图流位置查询：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(FolderFlowViewState {
                folder_id: row.get(0)?,
                document_id: row.get(1)?,
                anchor_offset: row.get(2)?,
                updated_at: row.get(3)?,
            })
        })
        .map_err(|error| format!("无法读取一图流位置：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析一图流位置：{error}"))
}

fn save_folder_flow_view_state_at(
    vault_path: &Path,
    input: &SaveFolderFlowViewStateInput,
) -> Result<FolderFlowViewState, String> {
    if input.folder_id != "inbox" {
        Uuid::parse_str(&input.folder_id).map_err(|_| "文件夹 UUID 无效".to_string())?;
    }
    Uuid::parse_str(&input.document_id).map_err(|_| "文档 UUID 无效".to_string())?;
    if !input.anchor_offset.is_finite() || input.anchor_offset.abs() > 10_000_000.0 {
        return Err("一图流锚点偏移无效".to_string());
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction()
        .map_err(|error| format!("无法开始保存一图流位置：{error}"))?;
    let valid_anchor: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM public_documents \
             WHERE id = ?1 AND folder_id = ?2 AND status != 'trashed')",
            params![input.document_id, input.folder_id],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法验证一图流锚点：{error}"))?;
    if !valid_anchor {
        return Err("一图流锚点文档不属于当前文件夹".to_string());
    }

    let updated_at = now_millis()?;
    transaction
        .execute(
            "INSERT INTO folder_flow_view_states \
                (folder_id, document_id, anchor_offset, updated_at) \
             VALUES (?1, ?2, ?3, ?4) \
             ON CONFLICT(folder_id) DO UPDATE SET \
                document_id = excluded.document_id, \
                anchor_offset = excluded.anchor_offset, \
                updated_at = excluded.updated_at",
            params![
                input.folder_id,
                input.document_id,
                input.anchor_offset,
                updated_at
            ],
        )
        .map_err(|error| format!("无法写入一图流位置：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交一图流位置：{error}"))?;
    Ok(FolderFlowViewState {
        folder_id: input.folder_id.clone(),
        document_id: input.document_id.clone(),
        anchor_offset: input.anchor_offset,
        updated_at,
    })
}

#[tauri::command]
pub async fn initialize_vault(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    app: AppHandle,
    window: WebviewWindow,
) -> Result<VaultInfo, String> {
    crate::diagnostics::unbound_request(window.clone(), "initialize_vault", diagnostic, move || {
        initialize_vault_blocking(app, window)
    })
    .await
}

fn initialize_vault_blocking(app: AppHandle, window: WebviewWindow) -> Result<VaultInfo, String> {
    let vault_path = default_vault_path(&app)?;
    let info = initialize_vault_at(&vault_path)?;
    let context = app.state::<LibraryRegistry>().bind_window(
        window.label(),
        &vault_path,
        &info.vault_id,
        &info.name,
    )?;
    window
        .set_title(&context.window_title())
        .map_err(|error| format!("无法更新 ThoughtRail 窗口标题：{error}"))?;
    if let Err(error) = crate::library_catalog::record_successful_library_open(
        &app,
        &info.vault_id,
        &info.name,
        &vault_path,
    ) {
        eprintln!("想法库已打开，但无法更新最近想法库记录：{error}");
    }
    Ok(info)
}

#[tauri::command]
pub async fn list_documents(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    window: WebviewWindow,
) -> Result<Vec<StoredDocument>, String> {
    crate::diagnostics::blocking_request(window, "list_documents", diagnostic, |path| {
        list_documents_at(&path)
    })
    .await
}

#[tauri::command]
pub async fn get_active_document(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    window: WebviewWindow,
    input: DocumentIdInput,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "get_active_document", diagnostic, move |path| {
        get_active_document_at(&path, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn list_folders(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<StoredFolder>, String> {
    crate::diagnostics::blocking_request(window, "list_folders", diagnostic, |path| {
        list_folders_at(&path)
    })
    .await
}

#[tauri::command]
pub async fn create_folder(
    window: WebviewWindow,
    input: CreateFolderInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredFolder, String> {
    crate::diagnostics::blocking_request(window, "create_folder", diagnostic, move |root| {
        create_folder_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn rename_folder(
    window: WebviewWindow,
    input: RenameFolderInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredFolder, String> {
    crate::diagnostics::blocking_request(window, "rename_folder", diagnostic, move |root| {
        rename_folder_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn delete_folder(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<DeleteFolderReceipt, String> {
    crate::diagnostics::blocking_request(window, "delete_folder", diagnostic, move |root| {
        delete_folder_at(&root, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn move_document(
    window: WebviewWindow,
    input: MoveDocumentInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "move_document", diagnostic, move |root| {
        move_document_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn set_folder_sort_mode(
    window: WebviewWindow,
    input: SetFolderSortModeInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredFolder, String> {
    crate::diagnostics::blocking_request(window, "set_folder_sort_mode", diagnostic, move |root| {
        set_folder_sort_mode_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn reorder_documents(
    window: WebviewWindow,
    input: ReorderDocumentsInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<ReorderDocumentsReceipt, String> {
    crate::diagnostics::blocking_request(window, "reorder_documents", diagnostic, move |root| {
        reorder_documents_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn reorder_folders(
    window: WebviewWindow,
    input: ReorderFoldersInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<ReorderFoldersReceipt, String> {
    crate::diagnostics::blocking_request(window, "reorder_folders", diagnostic, move |root| {
        reorder_folders_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn move_library_tree_item(
    window: WebviewWindow,
    input: MoveLibraryTreeItemInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<MoveLibraryTreeItemReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "move_library_tree_item",
        diagnostic,
        move |root| move_library_tree_item_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn undo_library_tree_scopes(
    window: WebviewWindow,
    input: UndoLibraryTreeScopesInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<UndoLibraryTreeScopesReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "undo_library_tree_scopes",
        diagnostic,
        move |root| undo_library_tree_scopes_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn undo_folder_rename(
    window: WebviewWindow,
    input: UndoFolderRenameInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredFolder, String> {
    crate::diagnostics::blocking_request(window, "undo_folder_rename", diagnostic, move |root| {
        undo_folder_rename_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn undo_document_title(
    window: WebviewWindow,
    input: UndoDocumentTitleInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "undo_document_title", diagnostic, move |root| {
        undo_document_title_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn undo_created_folder(
    window: WebviewWindow,
    input: UndoCreatedFolderInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<UndoCreatedFolderReceipt, String> {
    crate::diagnostics::blocking_request(window, "undo_created_folder", diagnostic, move |root| {
        undo_created_folder_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn redo_created_folder(
    window: WebviewWindow,
    input: RedoCreatedFolderInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredFolder, String> {
    crate::diagnostics::blocking_request(window, "redo_created_folder", diagnostic, move |root| {
        redo_created_folder_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn list_collections(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<StoredCollection>, String> {
    crate::diagnostics::blocking_request(window, "list_collections", diagnostic, |path| {
        list_collections_at(&path)
    })
    .await
}

#[tauri::command]
pub async fn create_collection(
    window: WebviewWindow,
    input: CreateCollectionInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredCollection, String> {
    crate::diagnostics::blocking_request(window, "create_collection", diagnostic, move |root| {
        create_collection_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn rename_collection(
    window: WebviewWindow,
    input: RenameCollectionInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredCollection, String> {
    crate::diagnostics::blocking_request(window, "rename_collection", diagnostic, move |root| {
        rename_collection_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn delete_collection(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<(), String> {
    crate::diagnostics::blocking_request(window, "delete_collection", diagnostic, move |root| {
        delete_collection_at(&root, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn set_collection_sort_mode(
    window: WebviewWindow,
    input: SetCollectionSortModeInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredCollection, String> {
    crate::diagnostics::blocking_request(
        window,
        "set_collection_sort_mode",
        diagnostic,
        move |root| set_collection_sort_mode_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn reorder_collection_documents(
    window: WebviewWindow,
    input: ReorderCollectionDocumentsInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<ReorderCollectionDocumentsReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "reorder_collection_documents",
        diagnostic,
        move |root| reorder_collection_documents_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn get_aggregate_snapshot(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AggregateSnapshot, String> {
    crate::diagnostics::blocking_request(window, "get_aggregate_snapshot", diagnostic, |path| {
        aggregate_snapshot_at(&path)
    })
    .await
}

#[tauri::command]
pub async fn create_aggregate_folder(
    window: WebviewWindow,
    input: CreateAggregateFolderInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredAggregateFolder, String> {
    crate::diagnostics::blocking_request(
        window,
        "create_aggregate_folder",
        diagnostic,
        move |root| create_aggregate_folder_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn rename_aggregate_folder(
    window: WebviewWindow,
    input: RenameAggregateFolderInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredAggregateFolder, String> {
    crate::diagnostics::blocking_request(
        window,
        "rename_aggregate_folder",
        diagnostic,
        move |root| rename_aggregate_folder_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn delete_aggregate_folder(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<DeleteAggregateFolderReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "delete_aggregate_folder",
        diagnostic,
        move |root| delete_aggregate_folder_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn set_aggregate_capacity(
    window: WebviewWindow,
    input: SetAggregateCapacityInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AggregateSettings, String> {
    crate::diagnostics::blocking_request(
        window,
        "set_aggregate_capacity",
        diagnostic,
        move |root| set_aggregate_capacity_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn set_aggregate_sort_mode(
    window: WebviewWindow,
    input: SetAggregateSortModeInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AggregateSnapshot, String> {
    crate::diagnostics::blocking_request(
        window,
        "set_aggregate_sort_mode",
        diagnostic,
        move |root| set_aggregate_sort_mode_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn reorder_aggregate_documents(
    window: WebviewWindow,
    input: ReorderAggregateDocumentsInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<ReorderDocumentsReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "reorder_aggregate_documents",
        diagnostic,
        move |root| reorder_aggregate_documents_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn move_aggregate_tree_item(
    window: WebviewWindow,
    input: MoveAggregateTreeItemInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<MoveLibraryTreeItemReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "move_aggregate_tree_item",
        diagnostic,
        move |root| move_aggregate_tree_item_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn assign_document_to_aggregate(
    window: WebviewWindow,
    input: AssignDocumentToAggregateInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AggregateAssignmentReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "assign_document_to_aggregate",
        diagnostic,
        move |root| assign_document_to_aggregate_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn auto_assign_document_to_aggregate(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AggregateAssignmentReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "auto_assign_document_to_aggregate",
        diagnostic,
        move |root| auto_assign_document_to_aggregate_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn remove_document_from_aggregate(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<bool, String> {
    crate::diagnostics::blocking_request(
        window,
        "remove_document_from_aggregate",
        diagnostic,
        move |root| remove_document_from_aggregate_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn list_document_relations(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<StoredDocumentRelation>, String> {
    crate::diagnostics::blocking_request(
        window,
        "list_document_relations",
        diagnostic,
        move |root| list_document_relations_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn create_document_relation(
    window: WebviewWindow,
    input: CreateDocumentRelationInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocumentRelation, String> {
    crate::diagnostics::blocking_request(
        window,
        "create_document_relation",
        diagnostic,
        move |root| create_document_relation_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn delete_document_relation(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<(), String> {
    crate::diagnostics::blocking_request(
        window,
        "delete_document_relation",
        diagnostic,
        move |root| delete_document_relation_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn list_folder_flow_view_states(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<FolderFlowViewState>, String> {
    crate::diagnostics::blocking_request(
        window,
        "list_folder_flow_view_states",
        diagnostic,
        |path| list_folder_flow_view_states_at(&path),
    )
    .await
}

#[tauri::command]
pub async fn save_folder_flow_view_state(
    window: WebviewWindow,
    input: SaveFolderFlowViewStateInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<FolderFlowViewState, String> {
    crate::diagnostics::blocking_request(
        window,
        "save_folder_flow_view_state",
        diagnostic,
        move |root| save_folder_flow_view_state_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn list_trashed_documents(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<StoredDocument>, String> {
    crate::diagnostics::blocking_request(window, "list_trashed_documents", diagnostic, |path| {
        list_trashed_documents_at(&path)
    })
    .await
}

#[tauri::command]
pub async fn create_document(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    window: WebviewWindow,
    input: CreateDocumentInput,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "create_document", diagnostic, move |path| {
        create_document_in_folder_at(
            &path,
            &input.body,
            input.folder_id.as_deref().unwrap_or("inbox"),
        )
    })
    .await
}

#[tauri::command]
pub async fn save_document_checked(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    window: WebviewWindow,
    input: SaveDocumentCheckedInput,
) -> Result<SaveReceipt, String> {
    crate::diagnostics::blocking_request(window, "save_document_checked", diagnostic, move |path| {
        save_document_checked_at(&path, &input)
    })
    .await
}

#[tauri::command]
pub async fn replace_documents_atomically(
    window: WebviewWindow,
    input: BatchReplaceDocumentsInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<BatchReplaceDocumentsReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "replace_documents_atomically",
        diagnostic,
        move |root| replace_documents_atomically_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn apply_ai_title(
    window: WebviewWindow,
    input: ApplyAiTitleInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "apply_ai_title", diagnostic, move |root| {
        apply_ai_title_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn apply_manual_title(
    window: WebviewWindow,
    input: ApplyManualTitleInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "apply_manual_title", diagnostic, move |root| {
        apply_manual_title_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn update_manual_organization(
    window: WebviewWindow,
    input: EditManualOrganizationInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(
        window,
        "update_manual_organization",
        diagnostic,
        move |root| edit_manual_organization_at(&root, &input.edited, input.base.as_ref()),
    )
    .await
}

#[tauri::command]
pub async fn add_manual_tags(
    window: WebviewWindow,
    input: AddManualTagsInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "add_manual_tags", diagnostic, move |root| {
        add_manual_tags_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn prepare_ai_organization(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AiOrganizationPreparation, String> {
    crate::diagnostics::blocking_request(
        window,
        "prepare_ai_organization",
        diagnostic,
        move |root| prepare_ai_organization_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn apply_ai_organization(
    window: WebviewWindow,
    input: ApplyAiOrganizationInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "apply_ai_organization", diagnostic, move |root| {
        apply_ai_organization_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn list_organization_revisions(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<OrganizationRevisionEntry>, String> {
    crate::diagnostics::blocking_request(
        window,
        "list_organization_revisions",
        diagnostic,
        move |root| list_organization_revisions_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn restore_organization_revision(
    window: WebviewWindow,
    input: RestoreOrganizationRevisionInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(
        window,
        "restore_organization_revision",
        diagnostic,
        move |root| restore_organization_revision_at(&root, &input.document_id, &input.revision_id),
    )
    .await
}

#[tauri::command]
pub async fn list_tags(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<StoredTag>, String> {
    crate::diagnostics::blocking_request(window, "list_tags", diagnostic, move |root| {
        list_tags_at(&root)
    })
    .await
}

#[tauri::command]
pub async fn rename_tag(
    window: WebviewWindow,
    input: RenameTagInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredTag, String> {
    crate::diagnostics::blocking_request(window, "rename_tag", diagnostic, move |root| {
        rename_tag_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn add_tag_alias(
    window: WebviewWindow,
    input: UpdateTagAliasInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredTag, String> {
    crate::diagnostics::blocking_request(window, "add_tag_alias", diagnostic, move |root| {
        add_tag_alias_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn remove_tag_alias(
    window: WebviewWindow,
    input: UpdateTagAliasInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredTag, String> {
    crate::diagnostics::blocking_request(window, "remove_tag_alias", diagnostic, move |root| {
        remove_tag_alias_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn merge_tags(
    window: WebviewWindow,
    input: MergeTagsInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<TagMergeRevisionEntry, String> {
    crate::diagnostics::blocking_request(window, "merge_tags", diagnostic, move |root| {
        merge_tags_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn list_tag_merge_revisions(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<TagMergeRevisionEntry>, String> {
    crate::diagnostics::blocking_request(
        window,
        "list_tag_merge_revisions",
        diagnostic,
        move |root| list_tag_merge_revisions_at(&root),
    )
    .await
}

#[tauri::command]
pub async fn undo_tag_merge(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<TagMergeRevisionEntry, String> {
    crate::diagnostics::blocking_request(window, "undo_tag_merge", diagnostic, move |root| {
        undo_tag_merge_at(&root, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn apply_ai_polish(
    window: WebviewWindow,
    input: ApplyAiPolishInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "apply_ai_polish", diagnostic, move |root| {
        apply_ai_polish_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn acknowledge_polish_candidate(
    window: WebviewWindow,
    input: AcknowledgePolishCandidateInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(
        window,
        "acknowledge_polish_candidate",
        diagnostic,
        move |root| acknowledge_polish_candidate_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn save_polish_candidate(
    window: WebviewWindow,
    input: SavePolishCandidateInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredPolishCandidate, String> {
    crate::diagnostics::blocking_request(window, "save_polish_candidate", diagnostic, move |root| {
        save_polish_candidate_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn get_pending_polish_candidate(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Option<StoredPolishCandidate>, String> {
    crate::diagnostics::blocking_request(
        window,
        "get_pending_polish_candidate",
        diagnostic,
        move |root| get_pending_polish_candidate_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn get_latest_applied_polish_candidate(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Option<StoredPolishCandidate>, String> {
    crate::diagnostics::blocking_request(
        window,
        "get_latest_applied_polish_candidate",
        diagnostic,
        move |root| get_latest_applied_polish_candidate_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn reapply_polish_candidate(
    window: WebviewWindow,
    input: ReapplyPolishCandidateInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(
        window,
        "reapply_polish_candidate",
        diagnostic,
        move |root| reapply_polish_candidate_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn discard_polish_candidate(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<bool, String> {
    crate::diagnostics::blocking_request(
        window,
        "discard_polish_candidate",
        diagnostic,
        move |root| discard_polish_candidate_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn save_document_view_state(
    window: WebviewWindow,
    input: SaveDocumentViewStateInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<DocumentViewState, String> {
    crate::diagnostics::blocking_request(
        window,
        "save_document_view_state",
        diagnostic,
        move |root| save_document_view_state_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn trash_document(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "trash_document", diagnostic, move |root| {
        trash_document_at(&root, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn retain_document(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "retain_document", diagnostic, move |root| {
        draft_lifecycle::retain_document_at(&root, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn restore_trashed_document(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(
        window,
        "restore_trashed_document",
        diagnostic,
        move |root| restore_trashed_document_at(&root, &input.id),
    )
    .await
}

#[tauri::command]
pub async fn restore_trashed_documents_checked(
    window: WebviewWindow,
    input: RestoreTrashedDocumentsCheckedInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<StoredDocument>, String> {
    crate::diagnostics::blocking_request(
        window,
        "restore_trashed_documents_checked",
        diagnostic,
        move |root| restore_trashed_documents_checked_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn retrash_documents_checked(
    window: WebviewWindow,
    input: RestoreTrashedDocumentsCheckedInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<StoredDocument>, String> {
    crate::diagnostics::blocking_request(
        window,
        "retrash_documents_checked",
        diagnostic,
        move |root| retrash_documents_checked_at(&root, &input),
    )
    .await
}

#[tauri::command]
pub async fn permanently_delete_trashed_document(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<PermanentDeleteReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "permanently_delete_trashed_document",
        diagnostic,
        move |root| {
            let path = root;
            let gate = crate::resource_maintenance::gate(&path)?;
            let _guard = gate.write().map_err(|_| "无法锁定资源维护")?;
            let receipt = permanently_delete_trashed_document_at(&path, &input.id)?;
            crate::resource_maintenance::schedule_cleanup(&path);
            Ok(receipt)
        },
    )
    .await
}

#[tauri::command]
pub async fn list_revisions(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<RevisionEntry>, String> {
    crate::diagnostics::blocking_request(window, "list_revisions", diagnostic, move |root| {
        list_revisions_at(&root, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn restore_revision(
    window: WebviewWindow,
    input: RestoreRevisionInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "restore_revision", diagnostic, move |root| {
        restore_revision_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn list_title_revisions(
    window: WebviewWindow,
    input: DocumentIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<TitleRevisionEntry>, String> {
    crate::diagnostics::blocking_request(window, "list_title_revisions", diagnostic, move |root| {
        list_title_revisions_at(&root, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn restore_title_revision(
    window: WebviewWindow,
    input: RestoreTitleRevisionInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(
        window,
        "restore_title_revision",
        diagnostic,
        move |root| restore_title_revision_at(&root, &input),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::sync::{Arc, Barrier};
    use std::time::{Duration, Instant};

    const CRASH_WRITER_ENV: &str = "THOUGHTRAIL_TEST_CRASH_WRITER";
    const CRASH_VAULT_ENV: &str = "THOUGHTRAIL_TEST_CRASH_VAULT";
    const CRASH_DOCUMENT_ENV: &str = "THOUGHTRAIL_TEST_CRASH_DOCUMENT";

    fn test_vault(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("thoughtrail-{name}-{}", Uuid::now_v7()))
    }

    #[test]
    fn saving_reserves_writer_before_reading_baseline_and_preserves_cas() {
        let root = tempfile::tempdir().unwrap();
        let first = create_document_at(root.path(), "first").unwrap();
        let other = create_document_at(root.path(), "other").unwrap();
        let mut saver = open_database(root.path()).unwrap();
        let mut writer = open_database(root.path()).unwrap();
        let (ready, wait) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let tx = writer
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .unwrap();
            tx.execute(
                "UPDATE documents SET body='other changed' WHERE id=?1",
                [&other.id],
            )
            .unwrap();
            ready.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(100));
            tx.commit().unwrap();
        });
        wait.recv().unwrap();
        let input = SaveDocumentInput {
            id: first.id.clone(),
            body: "saved while another writer was active".into(),
        };
        save_document_with_connection(
            &mut saver,
            &input,
            Some(&content_hash("first")),
            false,
            &[],
            |_| Ok(()),
        )
        .unwrap();
        worker.join().unwrap();
        assert_eq!(get_document(&saver, &first.id).unwrap().body, input.body);
        let stale = SaveDocumentInput {
            id: first.id.clone(),
            body: "stale window".into(),
        };
        let error = save_document_with_connection(
            &mut saver,
            &stale,
            Some(&content_hash("first")),
            false,
            &[],
            |_| Ok(()),
        )
        .unwrap_err();
        assert!(error.starts_with("BODY_CONFLICT:"));
        assert_eq!(get_document(&saver, &first.id).unwrap().body, input.body);
    }

    #[test]
    fn initializes_manifest_and_schema_idempotently() {
        let path = test_vault("initialize");
        let first = initialize_vault_at(&path).expect("first initialization should succeed");
        let first_manifest: VaultManifest = serde_json::from_str(
            &fs::read_to_string(path.join("manifest.json"))
                .expect("first manifest should be readable"),
        )
        .expect("first manifest should be valid");
        let second = initialize_vault_at(&path).expect("second initialization should succeed");
        let second_manifest: VaultManifest = serde_json::from_str(
            &fs::read_to_string(path.join("manifest.json"))
                .expect("second manifest should be readable"),
        )
        .expect("second manifest should be valid");
        assert_eq!(first.schema_version, SCHEMA_VERSION);
        assert_eq!(second.schema_version, SCHEMA_VERSION);
        assert_eq!(first.manifest_version, MANIFEST_VERSION);
        assert_eq!(second.manifest_version, MANIFEST_VERSION);
        assert_eq!(first.vault_id, second.vault_id);
        assert_eq!(first.name, second.name);
        assert_eq!(first_manifest.schema_version, SCHEMA_VERSION);
        assert_eq!(first_manifest.manifest_version, MANIFEST_VERSION);
        assert_eq!(first_manifest.name, default_vault_name(&path));
        assert_eq!(second_manifest.vault_id, first_manifest.vault_id);
        assert_eq!(second_manifest.created_at, first_manifest.created_at);
        assert!(path.join("manifest.json").is_file());
        assert!(path.join("vault.sqlite3").is_file());
        assert!(path.join("assets").is_dir());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn targeted_active_document_read_rejects_invalid_missing_and_trashed_ids() {
        let path = test_vault("targeted-active-document");
        let created = create_document_at(&path, "按文档同步正文").expect("document should exist");
        let loaded =
            get_active_document_at(&path, &created.id).expect("active document should load");
        assert_eq!(loaded.id, created.id);
        assert_eq!(loaded.body, "按文档同步正文");

        assert!(get_active_document_at(&path, "not-a-uuid")
            .expect_err("invalid UUID should be rejected")
            .contains("UUID"));
        assert!(get_active_document_at(&path, &Uuid::now_v7().to_string())
            .expect_err("missing document should be rejected")
            .contains("不存在"));
        trash_document_at(&path, &created.id).expect("document should move to trash");
        assert!(get_active_document_at(&path, &created.id)
            .expect_err("trashed document must not enter the active snapshot")
            .contains("当前列表"));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn concurrent_openers_reuse_the_persisted_wal_mode() {
        const OPENERS: usize = 16;
        const ROUNDS: usize = 8;
        let path = test_vault("concurrent-wal-open");
        initialize_vault_at(&path).expect("vault should initialize in WAL mode");
        let barrier = Arc::new(Barrier::new(OPENERS));

        let workers = (0..OPENERS)
            .map(|_| {
                let path = path.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    for _ in 0..ROUNDS {
                        let connection =
                            open_database(&path).expect("concurrent database open should succeed");
                        let journal_mode: String = connection
                            .query_row("PRAGMA journal_mode;", [], |row| row.get(0))
                            .expect("journal mode should remain readable");
                        assert_eq!(journal_mode.to_ascii_lowercase(), "wal");
                    }
                })
            })
            .collect::<Vec<_>>();

        for worker in workers {
            worker.join().expect("database opener should not panic");
        }
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    #[ignore = "M20 bounded independent-library WAL investigation; run explicitly"]
    fn m20_bounded_save_read_connection_churn() {
        let temporary = tempfile::tempdir().unwrap();
        let persistent = std::env::var_os("THOUGHTRAIL_M20_FIXTURE").map(PathBuf::from);
        let root = persistent.as_deref().unwrap_or(temporary.path());
        if persistent.is_some() {
            let target = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("target")
                .canonicalize()
                .unwrap();
            assert!(
                root.is_absolute()
                    && root
                        .parent()
                        .unwrap()
                        .canonicalize()
                        .unwrap()
                        .starts_with(target)
            );
            assert!(
                !root.exists(),
                "fixture must not overwrite an existing library"
            );
        }
        initialize_vault_at(root).unwrap();
        let document = create_document_at(root, "baseline").unwrap();
        let id = document.id.clone();
        let start = std::time::Instant::now();
        let failed = std::sync::Mutex::new(Vec::new());
        std::thread::scope(|scope| {
            for reader in 0..4 {
                let failed = &failed;
                scope.spawn(move || {
                    for round in 0..150 {
                        if let Err(error) = list_documents_at(root) {
                            failed
                                .lock()
                                .unwrap()
                                .push(format!("read {reader}/{round}: {error}"));
                            break;
                        }
                    }
                });
            }
            let failed = &failed;
            let id = &id;
            scope.spawn(move || {
                let mut expected = "baseline".to_owned();
                for round in 0..150 {
                    let body = format!("bounded-save-{round}");
                    if let Err(error) = save_document_checked_at(
                        root,
                        &SaveDocumentCheckedInput {
                            id: id.clone(),
                            body: body.clone(),
                            expected_body: expected.clone(),
                            force: false,
                            passages: Vec::new(),
                        },
                    ) {
                        failed
                            .lock()
                            .unwrap()
                            .push(format!("save {round}: {error}"));
                        break;
                    }
                    expected = body;
                }
            });
        });
        let failed = failed.into_inner().unwrap();
        eprintln!(
            "M20 bounded: 150 saves / 600 reads; elapsed {:?}; errors {:?}",
            start.elapsed(),
            failed
        );
        assert!(failed.is_empty(), "{failed:?}");
        let connection = open_database(root).unwrap();
        assert_eq!(
            get_document(&connection, &id).unwrap().body,
            "bounded-save-149"
        );
        assert_eq!(
            connection
                .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
    }

    #[test]
    fn renames_only_the_expected_manifest_identity_and_preserves_metadata() {
        let path = test_vault("rename-manifest");
        let initialized = initialize_vault_at(&path).expect("vault should initialize");
        let manifest_path = path.join("manifest.json");
        let before: VaultManifest = serde_json::from_str(
            &fs::read_to_string(&manifest_path).expect("manifest should be readable"),
        )
        .expect("manifest should parse");

        assert!(rename_vault_manifest_at(
            &path,
            &initialized.vault_id,
            &initialized.name,
            "  作者资料库  "
        )
        .expect("rename should succeed"));
        let renamed: VaultManifest = serde_json::from_str(
            &fs::read_to_string(&manifest_path).expect("renamed manifest should be readable"),
        )
        .expect("renamed manifest should parse");
        assert_eq!(renamed.name, "作者资料库");
        assert_eq!(renamed.vault_id, before.vault_id);
        assert_eq!(renamed.created_at, before.created_at);
        assert_eq!(renamed.schema_version, before.schema_version);
        assert_eq!(renamed.minimum_app_version, before.minimum_app_version);

        let renamed_bytes = fs::read(&manifest_path).expect("renamed manifest should be readable");
        let error =
            rename_vault_manifest_at(&path, &initialized.vault_id, &initialized.name, "不应覆盖")
                .expect_err("stale name should fail");
        assert!(error.contains("已被其他窗口或外部程序修改"));
        assert_eq!(fs::read(&manifest_path).unwrap(), renamed_bytes);

        let error =
            rename_vault_manifest_at(&path, &Uuid::now_v7().to_string(), "作者资料库", "不应覆盖")
                .expect_err("wrong identity should fail");
        assert!(error.contains("UUID"));
        assert_eq!(fs::read(&manifest_path).unwrap(), renamed_bytes);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn upgrades_legacy_manifest_identity_without_changing_the_vault_uuid() {
        let path = test_vault("legacy-manifest-identity");
        fs::create_dir_all(&path).expect("test vault directory should be created");
        let original_vault_id = Uuid::now_v7().to_string();
        fs::write(
            path.join("manifest.json"),
            serde_json::to_vec_pretty(&serde_json::json!({
                "format": "ThoughtRailIdeaVault",
                "schemaVersion": SCHEMA_VERSION,
                "vaultId": original_vault_id.clone(),
                "createdAt": 123_456,
                "minimumAppVersion": "0.0.1"
            }))
            .expect("legacy manifest should serialize"),
        )
        .expect("legacy manifest should be written");

        let initialized = initialize_vault_at(&path).expect("legacy manifest should upgrade");
        let upgraded: VaultManifest = serde_json::from_str(
            &fs::read_to_string(path.join("manifest.json"))
                .expect("upgraded manifest should be readable"),
        )
        .expect("upgraded manifest should parse");

        assert_eq!(initialized.manifest_version, MANIFEST_VERSION);
        assert_eq!(initialized.vault_id, original_vault_id);
        assert_eq!(initialized.name, default_vault_name(&path));
        assert_eq!(upgraded.manifest_version, MANIFEST_VERSION);
        assert_eq!(upgraded.vault_id, original_vault_id);
        assert_eq!(upgraded.name, default_vault_name(&path));
        assert_eq!(upgraded.created_at, 123_456);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn rejects_invalid_or_future_manifest_identities_before_opening_the_database() {
        for (case, manifest) in [
            (
                "invalid-uuid",
                serde_json::json!({
                    "format": "ThoughtRailIdeaVault",
                    "manifestVersion": MANIFEST_VERSION,
                    "schemaVersion": SCHEMA_VERSION,
                    "vaultId": "not-a-uuid",
                    "name": "测试库",
                    "createdAt": 123_456,
                    "minimumAppVersion": "0.0.1"
                }),
            ),
            (
                "future-version",
                serde_json::json!({
                    "format": "ThoughtRailIdeaVault",
                    "manifestVersion": MANIFEST_VERSION + 1,
                    "schemaVersion": SCHEMA_VERSION,
                    "vaultId": Uuid::now_v7().to_string(),
                    "name": "测试库",
                    "createdAt": 123_456,
                    "minimumAppVersion": "0.0.1"
                }),
            ),
            (
                "blank-name",
                serde_json::json!({
                    "format": "ThoughtRailIdeaVault",
                    "manifestVersion": MANIFEST_VERSION,
                    "schemaVersion": SCHEMA_VERSION,
                    "vaultId": Uuid::now_v7().to_string(),
                    "name": "   ",
                    "createdAt": 123_456,
                    "minimumAppVersion": "0.0.1"
                }),
            ),
        ] {
            let path = test_vault(case);
            fs::create_dir_all(&path).expect("test vault directory should be created");
            fs::write(
                path.join("manifest.json"),
                serde_json::to_vec_pretty(&manifest).expect("manifest should serialize"),
            )
            .expect("manifest should be written");

            let error = initialize_vault_at(&path).expect_err("invalid identity should fail");
            assert!(
                error.contains("UUID") || error.contains("版本") || error.contains("名称"),
                "unexpected error for {case}: {error}"
            );
            assert!(!path.join("vault.sqlite3").exists());
            fs::remove_dir_all(path).expect("test vault should be removable");
        }
    }

    #[test]
    fn creates_verified_pre_migration_backup_before_upgrading_existing_vault() {
        let path = test_vault("pre-migration-backup");
        fs::create_dir_all(&path).expect("test vault directory should be created");
        let mut old_connection =
            Connection::open(path.join("vault.sqlite3")).expect("old database should open");
        old_connection
            .execute_batch(
                "PRAGMA foreign_keys = ON; \
                 CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .expect("old migration ledger should be created");
        run_migration(&mut old_connection, 1, MIGRATION_1).expect("schema one should be installed");
        let timestamp = now_millis().expect("time should be valid");
        let document_id = Uuid::now_v7().to_string();
        old_connection
            .execute(
                "INSERT INTO documents (id, title, title_origin, body, status, document_type, \
                 folder_id, created_at, updated_at, content_hash, sequence) \
                 VALUES (?1, '迁移前文档', 'temporary', '迁移前正文', 'inbox', '未分类', \
                 'inbox', ?2, ?2, 'pre-migration-hash', 0)",
                params![document_id, timestamp],
            )
            .expect("old document should be inserted");
        drop(old_connection);

        let original_vault_id = Uuid::now_v7().to_string();
        let original_created_at = timestamp - 10_000;
        persist_manifest(
            &path,
            &VaultManifest {
                format: "ThoughtRailIdeaVault".to_string(),
                manifest_version: 1,
                schema_version: 1,
                vault_id: original_vault_id.clone(),
                name: String::new(),
                created_at: original_created_at,
                minimum_app_version: "0.0.1".to_string(),
            },
        )
        .expect("old manifest should be written");

        let initialized = initialize_vault_at(&path).expect("existing vault should upgrade");
        assert_eq!(initialized.schema_version, SCHEMA_VERSION);
        let upgraded_manifest: VaultManifest = serde_json::from_str(
            &fs::read_to_string(path.join("manifest.json"))
                .expect("upgraded manifest should be readable"),
        )
        .expect("upgraded manifest should be valid");
        assert_eq!(upgraded_manifest.schema_version, SCHEMA_VERSION);
        assert_eq!(upgraded_manifest.manifest_version, MANIFEST_VERSION);
        assert_eq!(upgraded_manifest.name, default_vault_name(&path));
        assert_eq!(upgraded_manifest.vault_id, original_vault_id);
        assert_eq!(upgraded_manifest.created_at, original_created_at);

        let metadata_paths = fs::read_dir(path.join("backups"))
            .expect("backup directory should be readable")
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .filter(|entry| entry.extension().and_then(|value| value.to_str()) == Some("json"))
            .collect::<Vec<_>>();
        assert_eq!(metadata_paths.len(), 1);
        let metadata: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(&metadata_paths[0]).expect("backup metadata should be readable"),
        )
        .expect("backup metadata should be valid JSON");
        assert_eq!(metadata["kind"], "migration");
        assert_eq!(metadata["schemaVersion"], 1);
        let backup_file = metadata["fileName"]
            .as_str()
            .expect("backup file name should be present");
        let backup_connection = Connection::open_with_flags(
            path.join("backups").join(backup_file),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .expect("migration backup should open");
        let backup_version: i64 = backup_connection
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .expect("backup schema should be readable");
        let backup_body: String = backup_connection
            .query_row(
                "SELECT body FROM documents WHERE id = ?1",
                [&document_id],
                |row| row.get(0),
            )
            .expect("backup document should be readable");
        assert_eq!(backup_version, 1);
        assert_eq!(backup_body, "迁移前正文");
        drop(backup_connection);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn leaves_manifest_unchanged_when_database_upgrade_is_rejected() {
        let path = test_vault("manifest-rejected-upgrade");
        fs::create_dir_all(&path).expect("test vault directory should be created");
        let original_vault_id = Uuid::now_v7().to_string();
        persist_manifest(
            &path,
            &VaultManifest {
                format: "ThoughtRailIdeaVault".to_string(),
                manifest_version: 1,
                schema_version: 1,
                vault_id: original_vault_id.clone(),
                name: String::new(),
                created_at: 123_456,
                minimum_app_version: "0.0.1".to_string(),
            },
        )
        .expect("old manifest should be written");
        let connection =
            Connection::open(path.join("vault.sqlite3")).expect("future database should open");
        connection
            .execute_batch(
                "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .expect("migration ledger should be created");
        connection
            .execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, 0)",
                [SCHEMA_VERSION + 1],
            )
            .expect("future schema version should be recorded");
        drop(connection);

        let error = initialize_vault_at(&path).expect_err("future schema should be rejected");
        assert!(error.contains("高于当前应用支持"));
        let unchanged: VaultManifest = serde_json::from_str(
            &fs::read_to_string(path.join("manifest.json"))
                .expect("manifest should remain readable"),
        )
        .expect("manifest should remain valid");
        assert_eq!(unchanged.schema_version, 1);
        assert_eq!(unchanged.vault_id, original_vault_id);
        assert_eq!(unchanged.created_at, 123_456);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn migration_ten_backfills_existing_trashed_document_folder_path() {
        let path = test_vault("trash-origin-migration");
        fs::create_dir_all(&path).expect("test vault directory should be created");
        let mut old_connection =
            Connection::open(path.join("vault.sqlite3")).expect("schema-nine database should open");
        old_connection
            .execute_batch(
                "PRAGMA foreign_keys = ON; \
                 CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .expect("migration ledger should be created");
        for (version, migration) in [
            (1, MIGRATION_1),
            (2, MIGRATION_2),
            (3, MIGRATION_3),
            (4, MIGRATION_4),
            (5, MIGRATION_5),
            (6, MIGRATION_6),
            (7, MIGRATION_7),
            (8, MIGRATION_8),
            (9, MIGRATION_9),
        ] {
            run_migration(&mut old_connection, version, migration)
                .expect("schema-nine fixture should migrate");
        }
        let folder_id = Uuid::now_v7().to_string();
        let document_id = Uuid::now_v7().to_string();
        let timestamp = now_millis().expect("time should be valid");
        old_connection
            .execute(
                "INSERT INTO folders (id, parent_id, name, rank, created_at, updated_at) \
                 VALUES (?1, NULL, '旧回收目录', 'fixture-folder', ?2, ?2)",
                params![folder_id, timestamp],
            )
            .expect("old folder should be inserted");
        old_connection
            .execute(
                "INSERT INTO documents (id, title, title_origin, body, status, document_type, \
                 folder_id, created_at, updated_at, trashed_at, content_hash, sequence) \
                 VALUES (?1, '旧回收文档', 'temporary', '旧回收正文', 'trashed', '未分类', \
                 ?2, ?3, ?3, ?3, 'trash-origin-fixture', 4)",
                params![document_id, folder_id, timestamp],
            )
            .expect("old trashed document should be inserted");
        drop(old_connection);

        initialize_vault_at(&path).expect("schema-nine vault should upgrade");
        let connection = open_database(&path).expect("upgraded database should open");
        let path_json: String = connection
            .query_row(
                "SELECT folder_path_json FROM document_trash_origins WHERE document_id = ?1",
                [&document_id],
                |row| row.get(0),
            )
            .expect("backfilled trash origin should exist");
        let folder_path: Vec<TrashFolderSnapshot> =
            serde_json::from_str(&path_json).expect("backfilled path should be valid");
        assert_eq!(folder_path.len(), 1);
        assert_eq!(folder_path[0].id, folder_id);
        assert_eq!(folder_path[0].name, "旧回收目录");
        drop(connection);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn upgrades_schema_one_to_current_schema() {
        let mut connection = Connection::open_in_memory().expect("in-memory database should open");
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON; \
                 CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .expect("migration ledger should be created");
        run_migration(&mut connection, 1, MIGRATION_1).expect("schema one should be installed");

        apply_migrations(&mut connection).expect("schema one should upgrade");

        let version: i64 = connection
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .expect("schema version should be readable");
        let view_state_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'document_view_states'",
                [],
                |row| row.get(0),
            )
            .expect("view-state table should be discoverable");
        let sort_mode_column: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('folders') WHERE name = 'sort_mode'",
                [],
                |row| row.get(0),
            )
            .expect("sort-mode column should be discoverable");
        let flow_view_state_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'folder_flow_view_states'",
                [],
                |row| row.get(0),
            )
            .expect("flow-view-state table should be discoverable");
        let title_revision_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'title_revisions'",
                [],
                |row| row.get(0),
            )
            .expect("title-revision table should be discoverable");
        let polish_candidate_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'polish_candidates'",
                [],
                |row| row.get(0),
            )
            .expect("polish-candidate table should be discoverable");
        let tags_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'tags'",
                [],
                |row| row.get(0),
            )
            .expect("tags table should be discoverable");
        let organization_revision_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'organization_revisions'",
                [],
                |row| row.get(0),
            )
            .expect("organization-revision table should be discoverable");
        let embedding_chunk_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'document_embedding_chunks'",
                [],
                |row| row.get(0),
            )
            .expect("embedding-chunk table should be discoverable");
        let embedding_maintenance_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'embedding_index_maintenance'",
                [],
                |row| row.get(0),
            )
            .expect("embedding-maintenance table should be discoverable");
        let trash_origin_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'document_trash_origins'",
                [],
                |row| row.get(0),
            )
            .expect("trash-origin table should be discoverable");
        let assets_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'assets'",
                [],
                |row| row.get(0),
            )
            .expect("assets table should be discoverable");
        let document_assets_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'document_assets'",
                [],
                |row| row.get(0),
            )
            .expect("document-assets table should be discoverable");
        let revision_occurrences_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'revision_occurrences'",
                [],
                |row| row.get(0),
            )
            .expect("revision-occurrences table should be discoverable");
        let revision_body_hash_column: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('revisions') WHERE name = 'body_hash'",
                [],
                |row| row.get(0),
            )
            .expect("revision body-hash column should be discoverable");
        let source_name_alias_id_column: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('tag_merge_revisions') \
                 WHERE name = 'source_name_alias_id'",
                [],
                |row| row.get(0),
            )
            .expect("tracked merge-alias column should be discoverable");
        let collections_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'collections'",
                [],
                |row| row.get(0),
            )
            .expect("collections table should be discoverable");
        let collection_items_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'collection_items'",
                [],
                |row| row.get(0),
            )
            .expect("collection-items table should be discoverable");
        let aggregate_folders_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'aggregate_folders'",
                [],
                |row| row.get(0),
            )
            .expect("aggregate-folders table should be discoverable");
        let aggregate_memberships_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'aggregate_memberships'",
                [],
                |row| row.get(0),
            )
            .expect("aggregate-memberships table should be discoverable");
        let import_batches_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'import_batches'",
                [],
                |row| row.get(0),
            )
            .expect("import-batches table should be discoverable");
        let import_batch_documents_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'import_batch_documents'",
                [],
                |row| row.get(0),
            )
            .expect("import-batch-documents table should be discoverable");
        let aggregate_capacity: i64 = connection
            .query_row(
                "SELECT capacity_limit FROM aggregate_settings WHERE singleton_id = 1",
                [],
                |row| row.get(0),
            )
            .expect("aggregate settings singleton should exist");
        let document_relations_table: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'document_relations'",
                [],
                |row| row.get(0),
            )
            .expect("document-relations table should be discoverable");
        let folder_tree_rank_column: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('folders') WHERE name = 'tree_rank'",
                [],
                |row| row.get(0),
            )
            .expect("folder tree-rank column should be discoverable");
        let document_tree_rank_column: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('documents') WHERE name = 'tree_rank'",
                [],
                |row| row.get(0),
            )
            .expect("document tree-rank column should be discoverable");
        let tree_rank_triggers: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name IN (\
                    'folders_tree_rank_after_insert', 'folders_tree_rank_after_parent_update', \
                    'documents_tree_rank_after_insert', 'documents_tree_rank_after_folder_update')",
                [],
                |row| row.get(0),
            )
            .expect("tree-rank triggers should be discoverable");
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(view_state_table, 1);
        assert_eq!(sort_mode_column, 1);
        assert_eq!(flow_view_state_table, 1);
        assert_eq!(title_revision_table, 1);
        assert_eq!(polish_candidate_table, 1);
        assert_eq!(tags_table, 1);
        assert_eq!(organization_revision_table, 1);
        assert_eq!(embedding_chunk_table, 1);
        assert_eq!(embedding_maintenance_table, 1);
        assert_eq!(trash_origin_table, 1);
        assert_eq!(assets_table, 1);
        assert_eq!(document_assets_table, 1);
        assert_eq!(revision_occurrences_table, 1);
        assert_eq!(revision_body_hash_column, 1);
        assert_eq!(source_name_alias_id_column, 1);
        assert_eq!(collections_table, 1);
        assert_eq!(collection_items_table, 1);
        assert_eq!(aggregate_folders_table, 1);
        assert_eq!(aggregate_memberships_table, 1);
        assert_eq!(import_batches_table, 1);
        assert_eq!(import_batch_documents_table, 1);
        assert_eq!(aggregate_capacity, 20);
        assert_eq!(document_relations_table, 1);
        assert_eq!(folder_tree_rank_column, 1);
        assert_eq!(document_tree_rank_column, 1);
        assert_eq!(tree_rank_triggers, 4);
    }

    #[test]
    fn migration_seventeen_preserves_the_previous_documents_before_folders_order() {
        let mut connection = Connection::open_in_memory().expect("in-memory database should open");
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON; \
                 CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .expect("migration ledger should be created");
        for (version, migration) in [
            (1, MIGRATION_1),
            (2, MIGRATION_2),
            (3, MIGRATION_3),
            (4, MIGRATION_4),
            (5, MIGRATION_5),
            (6, MIGRATION_6),
            (7, MIGRATION_7),
            (8, MIGRATION_8),
            (9, MIGRATION_9),
            (10, MIGRATION_10),
            (11, MIGRATION_11),
            (12, MIGRATION_12),
            (13, MIGRATION_13),
            (14, MIGRATION_14),
            (15, MIGRATION_15),
            (16, MIGRATION_16),
        ] {
            run_migration(&mut connection, version, migration)
                .expect("schema-sixteen fixture should migrate");
        }

        let parent_id = Uuid::now_v7().to_string();
        let child_id = Uuid::now_v7().to_string();
        let first_document_id = Uuid::now_v7().to_string();
        let second_document_id = Uuid::now_v7().to_string();
        connection
            .execute(
                "INSERT INTO folders (id, parent_id, name, rank, created_at, updated_at) \
                 VALUES (?1, NULL, '父目录', 'a0', 1, 1)",
                [&parent_id],
            )
            .expect("parent folder should insert");
        connection
            .execute(
                "INSERT INTO folders (id, parent_id, name, rank, created_at, updated_at) \
                 VALUES (?1, ?2, '子目录', 'a0', 1, 1)",
                params![child_id, parent_id],
            )
            .expect("child folder should insert");
        for (id, title, sequence) in [
            (&first_document_id, "第二篇", 7),
            (&second_document_id, "第一篇", 2),
        ] {
            connection
                .execute(
                    "INSERT INTO documents (id, title, title_origin, body, status, document_type, \
                     folder_id, created_at, updated_at, content_hash, sequence) \
                     VALUES (?1, ?2, 'temporary', '', 'organized', '未分类', ?3, 1, 1, ?1, ?4)",
                    params![id, title, parent_id, sequence],
                )
                .expect("schema-sixteen document should insert");
        }

        run_migration(&mut connection, 17, MIGRATION_17).expect("schema seventeen should migrate");
        let mut statement = connection
            .prepare(
                "SELECT kind, id, tree_rank FROM (\
                    SELECT 'folder' AS kind, id, tree_rank FROM folders WHERE parent_id = ?1 \
                    UNION ALL \
                    SELECT 'document' AS kind, id, tree_rank FROM documents WHERE folder_id = ?1\
                 ) ORDER BY tree_rank, kind, id",
            )
            .expect("shared order query should prepare");
        let order = statement
            .query_map([&parent_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })
            .expect("shared order should load")
            .collect::<Result<Vec<_>, _>>()
            .expect("shared order should parse");
        assert_eq!(
            order,
            vec![
                ("document".to_string(), second_document_id, 0),
                ("document".to_string(), first_document_id, 1),
                ("folder".to_string(), child_id, 2),
            ]
        );
    }

    #[test]
    fn migration_eighteen_adds_aggregate_storage_without_repurposing_legacy_collections() {
        let mut connection = Connection::open_in_memory().expect("in-memory database should open");
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON; \
                 CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .expect("migration ledger should be created");
        for (version, migration) in [
            (1, MIGRATION_1),
            (2, MIGRATION_2),
            (3, MIGRATION_3),
            (4, MIGRATION_4),
            (5, MIGRATION_5),
            (6, MIGRATION_6),
            (7, MIGRATION_7),
            (8, MIGRATION_8),
            (9, MIGRATION_9),
            (10, MIGRATION_10),
            (11, MIGRATION_11),
            (12, MIGRATION_12),
            (13, MIGRATION_13),
            (14, MIGRATION_14),
            (15, MIGRATION_15),
            (16, MIGRATION_16),
            (17, MIGRATION_17),
        ] {
            run_migration(&mut connection, version, migration)
                .expect("schema-seventeen fixture should migrate");
        }
        let document_id = Uuid::now_v7().to_string();
        let collection_id = Uuid::now_v7().to_string();
        connection
            .execute(
                "INSERT INTO documents (id, title, title_origin, body, status, document_type, \
                    folder_id, created_at, updated_at, content_hash, sequence) \
                 VALUES (?1, '迁移保留标题', 'manual', '迁移保留正文', 'inbox', '资料', \
                    'inbox', 101, 202, 'migration-18-hash', 7)",
                [&document_id],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO collections (id, name, source_kind, source_folder_id, source_label, \
                    sort_mode, created_at, updated_at) \
                 VALUES (?1, '旧动态集合', 'folder', 'inbox', '收件箱', 'manual', 303, 404)",
                [&collection_id],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO collection_items (collection_id, document_id, rank) \
                 VALUES (?1, ?2, 0)",
                params![collection_id, document_id],
            )
            .unwrap();

        run_migration(&mut connection, 18, MIGRATION_18).expect("schema eighteen should migrate");
        let document: (String, String, String, i64, i64) = connection
            .query_row(
                "SELECT title, body, folder_id, created_at, updated_at FROM documents WHERE id = ?1",
                [&document_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .unwrap();
        assert_eq!(
            document,
            (
                "迁移保留标题".to_string(),
                "迁移保留正文".to_string(),
                "inbox".to_string(),
                101,
                202
            )
        );
        let legacy_items: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM collection_items WHERE collection_id = ?1 AND document_id = ?2",
                params![collection_id, document_id],
                |row| row.get(0),
            )
            .unwrap();
        let aggregate_counts: (i64, i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM aggregate_folders), \
                    (SELECT COUNT(*) FROM aggregate_memberships), \
                    (SELECT capacity_limit FROM aggregate_settings WHERE singleton_id = 1)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(legacy_items, 1);
        assert_eq!(aggregate_counts, (0, 0, 20));
    }

    #[test]
    fn migration_nineteen_adds_persistent_import_batches_without_changing_existing_ownership() {
        let mut connection = Connection::open_in_memory().expect("in-memory database should open");
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON; \
                 CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .expect("migration ledger should be created");
        for (version, migration) in [
            (1, MIGRATION_1),
            (2, MIGRATION_2),
            (3, MIGRATION_3),
            (4, MIGRATION_4),
            (5, MIGRATION_5),
            (6, MIGRATION_6),
            (7, MIGRATION_7),
            (8, MIGRATION_8),
            (9, MIGRATION_9),
            (10, MIGRATION_10),
            (11, MIGRATION_11),
            (12, MIGRATION_12),
            (13, MIGRATION_13),
            (14, MIGRATION_14),
            (15, MIGRATION_15),
            (16, MIGRATION_16),
            (17, MIGRATION_17),
            (18, MIGRATION_18),
        ] {
            run_migration(&mut connection, version, migration)
                .expect("schema-eighteen fixture should migrate");
        }
        let document_id = Uuid::now_v7().to_string();
        let aggregate_folder_id = Uuid::now_v7().to_string();
        connection
            .execute(
                "INSERT INTO documents (id, title, title_origin, body, status, document_type, \
                    folder_id, created_at, updated_at, content_hash, sequence, tree_rank) \
                 VALUES (?1, '原文档', 'manual', '原正文', 'inbox', '资料', \
                    'inbox', 101, 202, 'migration-19-hash', 3, 3)",
                [&document_id],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO aggregate_folders (id, parent_id, name, sort_mode, tree_rank, \
                    created_at, updated_at) VALUES (?1, NULL, '已有总集', 'manual', 0, 303, 404)",
                [&aggregate_folder_id],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO aggregate_memberships (document_id, folder_id, tree_rank, \
                    created_at, updated_at) VALUES (?1, ?2, 0, 505, 606)",
                params![document_id, aggregate_folder_id],
            )
            .unwrap();

        run_migration(&mut connection, 19, MIGRATION_19).expect("schema nineteen should migrate");

        let authoritative: (String, String, String, i64, i64) = connection
            .query_row(
                "SELECT title, body, folder_id, created_at, updated_at FROM documents WHERE id = ?1",
                [&document_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .unwrap();
        assert_eq!(
            authoritative,
            (
                "原文档".to_string(),
                "原正文".to_string(),
                "inbox".to_string(),
                101,
                202,
            )
        );
        let ownership_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM aggregate_memberships \
                 WHERE document_id = ?1 AND folder_id = ?2",
                params![document_id, aggregate_folder_id],
                |row| row.get(0),
            )
            .unwrap();
        let batch_counts: (i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM import_batches), \
                    (SELECT COUNT(*) FROM import_batch_documents)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(ownership_count, 1);
        assert_eq!(batch_counts, (0, 0));
    }

    #[test]
    fn migration_twenty_backfills_both_required_ownerships_in_fresh_capacity_groups() {
        let mut connection = Connection::open_in_memory().expect("in-memory database should open");
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON; \
                 CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .expect("migration ledger should be created");
        for (version, migration) in [
            (1, MIGRATION_1),
            (2, MIGRATION_2),
            (3, MIGRATION_3),
            (4, MIGRATION_4),
            (5, MIGRATION_5),
            (6, MIGRATION_6),
            (7, MIGRATION_7),
            (8, MIGRATION_8),
            (9, MIGRATION_9),
            (10, MIGRATION_10),
            (11, MIGRATION_11),
            (12, MIGRATION_12),
            (13, MIGRATION_13),
            (14, MIGRATION_14),
            (15, MIGRATION_15),
            (16, MIGRATION_16),
            (17, MIGRATION_17),
            (18, MIGRATION_18),
            (19, MIGRATION_19),
        ] {
            run_migration(&mut connection, version, migration)
                .expect("schema-nineteen fixture should migrate");
        }

        let existing_document_id = Uuid::now_v7().to_string();
        let existing_folder_id = Uuid::now_v7().to_string();
        connection
            .execute(
                "INSERT INTO documents (id, title, title_origin, body, status, document_type, \
                    folder_id, created_at, updated_at, content_hash, sequence, tree_rank) \
                 VALUES (?1, '已有归属', 'manual', '原正文', 'inbox', '资料', \
                    'inbox', 1, 2, 'existing-membership', 0, 0)",
                [&existing_document_id],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO aggregate_folders (id, parent_id, name, sort_mode, tree_rank, \
                    created_at, updated_at) VALUES (?1, NULL, '已有总集', 'manual', 0, 1, 1)",
                [&existing_folder_id],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO aggregate_memberships (document_id, folder_id, tree_rank, \
                    created_at, updated_at) VALUES (?1, ?2, 0, 1, 1)",
                params![existing_document_id, existing_folder_id],
            )
            .unwrap();

        let mut missing_document_ids = Vec::new();
        for index in 0..21 {
            let document_id = Uuid::now_v7().to_string();
            let timestamp = i64::from(index) + 10;
            let (status, folder_id): (&str, Option<&str>) = if index == 0 {
                ("organized", None)
            } else if index == 20 {
                ("trashed", Some("inbox"))
            } else {
                ("inbox", Some("inbox"))
            };
            connection
                .execute(
                    "INSERT INTO documents (id, title, title_origin, body, status, document_type, \
                        folder_id, created_at, updated_at, content_hash, sequence, tree_rank) \
                     VALUES (?1, ?2, 'temporary', ?2, ?3, '未分类', ?4, ?5, ?5, ?1, ?5, ?5)",
                    params![
                        document_id,
                        format!("待迁移 {index}"),
                        status,
                        folder_id,
                        timestamp
                    ],
                )
                .unwrap();
            missing_document_ids.push(document_id);
        }

        run_required_aggregate_membership_migration(&mut connection)
            .expect("schema twenty should backfill required ownerships");

        let version: i64 = connection
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(version, 20);
        let membership_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM aggregate_memberships", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(membership_count, 22);
        let new_folder_counts = connection
            .prepare(
                "SELECT COUNT(*) FROM aggregate_memberships membership \
                 INNER JOIN aggregate_folders folder ON folder.id = membership.folder_id \
                 WHERE folder.id != ?1 GROUP BY folder.id ORDER BY COUNT(*) DESC",
            )
            .unwrap()
            .query_map([&existing_folder_id], |row| row.get::<_, i64>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(new_folder_counts, vec![20, 1]);
        let existing_folder_after: String = connection
            .query_row(
                "SELECT folder_id FROM aggregate_memberships WHERE document_id = ?1",
                [&existing_document_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(existing_folder_after, existing_folder_id);
        let repaired_primary: (String, String) = connection
            .query_row(
                "SELECT folder_id, status FROM documents WHERE id = ?1",
                [&missing_document_ids[0]],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(repaired_primary, ("inbox".to_string(), "inbox".to_string()));
        let trashed_membership_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM aggregate_memberships WHERE document_id = ?1",
                [&missing_document_ids[20]],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(trashed_membership_count, 1);
    }

    #[test]
    fn migration_five_indexes_legacy_title_snapshots_without_deleting_them() {
        let mut connection = Connection::open_in_memory().expect("in-memory database should open");
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON; \
                 CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .expect("migration ledger should be created");
        run_migration(&mut connection, 1, MIGRATION_1).expect("schema one should install");
        run_migration(&mut connection, 2, MIGRATION_2).expect("schema two should install");
        run_migration(&mut connection, 3, MIGRATION_3).expect("schema three should install");
        run_migration(&mut connection, 4, MIGRATION_4).expect("schema four should install");
        let document_id = Uuid::now_v7().to_string();
        let revision_id = Uuid::now_v7().to_string();
        connection
            .execute(
                "INSERT INTO documents (id, title, title_origin, body, status, document_type, folder_id, created_at, updated_at, content_hash) \
                 VALUES (?1, '旧标题', 'temporary', '正文', 'inbox', '未分类', 'inbox', 1, 1, 'hash')",
                [&document_id],
            )
            .expect("legacy document should insert");
        connection
            .execute(
                "INSERT INTO revisions (id, document_id, created_at, reason, title, body, document_type, folder_id) \
                 VALUES (?1, ?2, 2, 'before_ai_title', '旧标题', '正文', '未分类', 'inbox')",
                params![revision_id, document_id],
            )
            .expect("legacy title snapshot should insert");

        apply_migrations(&mut connection).expect("schema four should upgrade");

        let migrated_title: String = connection
            .query_row(
                "SELECT title FROM title_revisions WHERE id = ?1",
                [&revision_id],
                |row| row.get(0),
            )
            .expect("legacy title should be indexed");
        let legacy_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM revisions WHERE id = ?1",
                [&revision_id],
                |row| row.get(0),
            )
            .expect("legacy snapshot should remain");
        assert_eq!(migrated_title, "旧标题");
        assert_eq!(legacy_count, 1);
    }

    #[test]
    fn saves_folder_flow_anchor_and_rejects_cross_folder_document() {
        let path = test_vault("folder-flow-anchor");
        let document = create_document_at(&path, "锚点正文").expect("document should create");
        let other_folder = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "其他文件夹".to_string(),
                parent_id: None,
            },
        )
        .expect("other folder should create");
        let saved = save_folder_flow_view_state_at(
            &path,
            &SaveFolderFlowViewStateInput {
                folder_id: "inbox".to_string(),
                document_id: document.id.clone(),
                anchor_offset: -123.5,
            },
        )
        .expect("flow anchor should save");
        assert_eq!(saved.anchor_offset, -123.5);
        let reopened = list_folder_flow_view_states_at(&path).expect("anchors should reopen");
        assert_eq!(reopened.len(), 1);
        assert_eq!(reopened[0].document_id, document.id);

        let error = save_folder_flow_view_state_at(
            &path,
            &SaveFolderFlowViewStateInput {
                folder_id: other_folder.id,
                document_id: document.id,
                anchor_offset: 0.0,
            },
        )
        .expect_err("cross-folder anchor should fail");
        assert!(error.contains("不属于当前文件夹"));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn saves_folder_sort_mode_and_rejects_unknown_modes() {
        let path = test_vault("folder-sort-mode");
        let inbox = set_folder_sort_mode_at(
            &path,
            &SetFolderSortModeInput {
                folder_id: "inbox".to_string(),
                sort_mode: "title".to_string(),
            },
        )
        .expect("folder sort mode should save");
        assert_eq!(inbox.sort_mode, "title");
        let reopened = list_folders_at(&path).expect("folders should reopen");
        assert_eq!(
            reopened
                .iter()
                .find(|folder| folder.id == "inbox")
                .expect("inbox should exist")
                .sort_mode,
            "title"
        );
        let error = set_folder_sort_mode_at(
            &path,
            &SetFolderSortModeInput {
                folder_id: "inbox".to_string(),
                sort_mode: "random".to_string(),
            },
        )
        .expect_err("unknown sort mode should fail");
        assert!(error.contains("排序模式无效"));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn ordinary_move_preserves_body_time_and_ends_draft_eligibility() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pure-move.idea-vault");
        let folder = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "目标".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let original = create_document_at(&path, "移动不改正文").unwrap();
        open_database(&path)
            .unwrap()
            .execute(
                "UPDATE documents SET updated_at = 42 WHERE id = ?1",
                [&original.id],
            )
            .unwrap();
        let moved = move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: original.id.clone(),
                folder_id: folder.id.clone(),
            },
        )
        .unwrap();
        assert_eq!(
            moved.updated_at, 42,
            "pure move must keep the body modification time"
        );
        assert_eq!(moved.body, original.body);
        assert_eq!(moved.folder_id, folder.id);
        assert!(moved.draft_visible);
        assert!(!moved.temporary_draft);
        let back = move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: original.id,
                folder_id: "inbox".to_string(),
            },
        )
        .unwrap();
        assert_eq!(back.updated_at, 42);
        assert_eq!(back.body, moved.body);
    }

    #[test]
    fn checked_tree_undo_restores_scopes_and_rejects_a_changed_scope_atomically() {
        let path = test_vault("checked-tree-undo");
        let source = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "来源".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let target = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "目标".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let document = create_document_at(&path, "待移动正文").unwrap();
        move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: document.id.clone(),
                folder_id: source.id.clone(),
            },
        )
        .unwrap();
        let move_input = MoveLibraryTreeItemInput {
            item: LibraryTreeItemInput {
                kind: "document".to_string(),
                id: document.id.clone(),
            },
            target_parent_id: Some(target.id.clone()),
            ordered_items: vec![LibraryTreeItemInput {
                kind: "document".to_string(),
                id: document.id.clone(),
            }],
        };
        move_library_tree_item_at(&path, &move_input).unwrap();
        let undo_input = UndoLibraryTreeScopesInput {
            expected_scopes: vec![
                LibraryTreeScopeSnapshotInput {
                    parent_id: Some(source.id.clone()),
                    sort_mode: "manual".to_string(),
                    ordered_items: vec![],
                },
                LibraryTreeScopeSnapshotInput {
                    parent_id: Some(target.id.clone()),
                    sort_mode: "manual".to_string(),
                    ordered_items: vec![LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: document.id.clone(),
                    }],
                },
            ],
            restore_scopes: vec![
                LibraryTreeScopeSnapshotInput {
                    parent_id: Some(source.id.clone()),
                    sort_mode: "manual".to_string(),
                    ordered_items: vec![LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: document.id.clone(),
                    }],
                },
                LibraryTreeScopeSnapshotInput {
                    parent_id: Some(target.id.clone()),
                    sort_mode: "manual".to_string(),
                    ordered_items: vec![],
                },
            ],
        };
        let receipt = undo_library_tree_scopes_at(&path, &undo_input).unwrap();
        assert_eq!(receipt.restored_scope_count, 2);
        assert_eq!(
            get_document(&open_database(&path).unwrap(), &document.id)
                .unwrap()
                .folder_id,
            source.id
        );

        move_library_tree_item_at(&path, &move_input).unwrap();
        let later = create_document_at(&path, "后来加入").unwrap();
        move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: later.id,
                folder_id: target.id.clone(),
            },
        )
        .unwrap();
        let error = undo_library_tree_scopes_at(&path, &undo_input).unwrap_err();
        assert!(error.starts_with("TREE_UNDO_CONFLICT:"));
        assert_eq!(
            get_document(&open_database(&path).unwrap(), &document.id)
                .unwrap()
                .folder_id,
            target.id
        );
    }

    #[test]
    fn checked_rename_and_empty_folder_undo_preserve_newer_authoritative_state() {
        let path = test_vault("checked-tree-metadata-undo");
        let created = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "临时空目录".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        undo_created_folder_at(
            &path,
            &UndoCreatedFolderInput {
                folder_id: created.id.clone(),
                expected_name: created.name.clone(),
                expected_parent_id: created.parent_id.clone(),
                expected_updated_at: created.updated_at,
            },
        )
        .unwrap();
        assert!(list_folders_at(&path)
            .unwrap()
            .iter()
            .all(|folder| folder.id != created.id));

        let folder = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "原名".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let renamed = rename_folder_at(
            &path,
            &RenameFolderInput {
                id: folder.id.clone(),
                name: "新名".to_string(),
            },
        )
        .unwrap();
        let rename_undo = UndoFolderRenameInput {
            folder_id: folder.id.clone(),
            expected_name: renamed.name.clone(),
            expected_parent_id: renamed.parent_id.clone(),
            expected_updated_at: renamed.updated_at,
            restore_name: folder.name.clone(),
        };
        assert_eq!(
            undo_folder_rename_at(&path, &rename_undo).unwrap().name,
            "原名"
        );
        rename_folder_at(
            &path,
            &RenameFolderInput {
                id: folder.id.clone(),
                name: "其他窗口名称".to_string(),
            },
        )
        .unwrap();
        assert!(undo_folder_rename_at(&path, &rename_undo)
            .unwrap_err()
            .starts_with("TREE_UNDO_CONFLICT:"));

        let nonempty = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "已使用目录".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let document = create_document_at(&path, "已有正文").unwrap();
        move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: document.id,
                folder_id: nonempty.id.clone(),
            },
        )
        .unwrap();
        assert!(undo_created_folder_at(
            &path,
            &UndoCreatedFolderInput {
                folder_id: nonempty.id,
                expected_name: nonempty.name,
                expected_parent_id: nonempty.parent_id,
                expected_updated_at: nonempty.updated_at,
            },
        )
        .unwrap_err()
        .starts_with("TREE_UNDO_CONFLICT:"));
    }

    #[test]
    fn checked_title_and_batch_trash_undo_are_versioned_and_atomic() {
        let path = test_vault("checked-title-trash-undo");
        let first = create_document_at(&path, "第一篇正文").unwrap();
        let second = create_document_at(&path, "第二篇正文").unwrap();
        let titled = apply_manual_title_at(
            &path,
            &ApplyManualTitleInput {
                document_id: first.id.clone(),
                title: "人工标题".to_string(),
            },
        )
        .unwrap();
        let restored_title = undo_document_title_at(
            &path,
            &UndoDocumentTitleInput {
                document_id: first.id.clone(),
                expected_title: titled.title.clone(),
                expected_title_origin: titled.title_origin.clone(),
                expected_title_locked: titled.title_locked,
                expected_updated_at: titled.updated_at,
                restore_title: first.title.clone(),
                restore_title_origin: first.title_origin.clone(),
                restore_title_locked: first.title_locked,
            },
        )
        .unwrap();
        assert_eq!(restored_title.title, first.title);
        let redone_title = undo_document_title_at(
            &path,
            &UndoDocumentTitleInput {
                document_id: first.id.clone(),
                expected_title: restored_title.title.clone(),
                expected_title_origin: restored_title.title_origin.clone(),
                expected_title_locked: restored_title.title_locked,
                expected_updated_at: restored_title.updated_at,
                restore_title: titled.title.clone(),
                restore_title_origin: titled.title_origin.clone(),
                restore_title_locked: titled.title_locked,
            },
        )
        .unwrap();
        assert_eq!(redone_title.title, titled.title);
        assert!(list_title_revisions_at(&path, &first.id)
            .unwrap()
            .iter()
            .any(|revision| revision.reason == "before_tree_undo"));

        let first_trashed = trash_document_at(&path, &first.id).unwrap();
        let second_trashed = trash_document_at(&path, &second.id).unwrap();
        let mut checked = RestoreTrashedDocumentsCheckedInput {
            documents: vec![
                CheckedTrashDocumentVersion {
                    document_id: first.id.clone(),
                    expected_updated_at: first_trashed.updated_at,
                },
                CheckedTrashDocumentVersion {
                    document_id: second.id.clone(),
                    expected_updated_at: second_trashed.updated_at - 1,
                },
            ],
        };
        assert!(restore_trashed_documents_checked_at(&path, &checked)
            .unwrap_err()
            .starts_with("TREE_UNDO_CONFLICT:"));
        let trashed_ids = list_trashed_documents_at(&path)
            .unwrap()
            .into_iter()
            .map(|document| document.id)
            .collect::<HashSet<_>>();
        assert!(trashed_ids.contains(&first.id) && trashed_ids.contains(&second.id));

        checked.documents[1].expected_updated_at = second_trashed.updated_at;
        let restored = restore_trashed_documents_checked_at(&path, &checked).unwrap();
        assert_eq!(restored.len(), 2);
        assert!(list_trashed_documents_at(&path).unwrap().is_empty());

        let mut retrash = RestoreTrashedDocumentsCheckedInput {
            documents: restored
                .iter()
                .map(|document| CheckedTrashDocumentVersion {
                    document_id: document.id.clone(),
                    expected_updated_at: document.updated_at,
                })
                .collect(),
        };
        retrash.documents[1].expected_updated_at -= 1;
        assert!(retrash_documents_checked_at(&path, &retrash)
            .unwrap_err()
            .starts_with("TREE_UNDO_CONFLICT:"));
        assert!(list_trashed_documents_at(&path).unwrap().is_empty());
        retrash.documents[1].expected_updated_at = restored[1].updated_at;
        assert_eq!(
            retrash_documents_checked_at(&path, &retrash).unwrap().len(),
            2
        );
        assert_eq!(list_trashed_documents_at(&path).unwrap().len(), 2);
    }

    #[test]
    fn checked_empty_folder_redo_restores_uuid_and_rejects_stale_parent_scope() {
        let path = test_vault("checked-empty-folder-redo");
        let parent = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "父目录".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let created = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "可重做空目录".to_string(),
                parent_id: Some(parent.id.clone()),
            },
        )
        .unwrap();
        let undo_input = UndoCreatedFolderInput {
            folder_id: created.id.clone(),
            expected_name: created.name.clone(),
            expected_parent_id: created.parent_id.clone(),
            expected_updated_at: created.updated_at,
        };
        let receipt = undo_created_folder_at(&path, &undo_input).unwrap();
        let recreate = RedoCreatedFolderInput {
            folder: RecreateFolderSnapshotInput {
                id: created.id.clone(),
                name: created.name.clone(),
                parent_id: created.parent_id.clone(),
                sort_mode: created.sort_mode.clone(),
                tree_rank: created.tree_rank,
                created_at: created.created_at,
            },
            expected_parent_scope: receipt.expected_parent_scope,
        };
        let restored = redo_created_folder_at(&path, &recreate).unwrap();
        assert_eq!(restored.id, created.id);
        assert_eq!(restored.parent_id, Some(parent.id.clone()));
        assert_eq!(restored.created_at, created.created_at);

        let second_receipt = undo_created_folder_at(
            &path,
            &UndoCreatedFolderInput {
                folder_id: restored.id.clone(),
                expected_name: restored.name.clone(),
                expected_parent_id: restored.parent_id.clone(),
                expected_updated_at: restored.updated_at,
            },
        )
        .unwrap();
        create_folder_at(
            &path,
            &CreateFolderInput {
                name: "其他窗口新增".to_string(),
                parent_id: Some(parent.id),
            },
        )
        .unwrap();
        let stale_recreate = RedoCreatedFolderInput {
            expected_parent_scope: second_receipt.expected_parent_scope,
            ..recreate
        };
        assert!(redo_created_folder_at(&path, &stale_recreate)
            .unwrap_err()
            .starts_with("TREE_UNDO_CONFLICT:"));
        assert!(list_folders_at(&path)
            .unwrap()
            .iter()
            .all(|folder| folder.id != created.id));
    }

    #[test]
    fn moves_mixed_library_tree_items_atomically_and_preserves_document_time() {
        let path = test_vault("mixed-library-tree-move");
        let parent = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "父目录".to_string(),
                parent_id: None,
            },
        )
        .expect("parent folder should create");
        let other = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "目标目录".to_string(),
                parent_id: None,
            },
        )
        .expect("target folder should create");
        let child = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "子目录".to_string(),
                parent_id: Some(parent.id.clone()),
            },
        )
        .expect("child folder should create");
        let first = create_document_at(&path, "第一篇").expect("first document should create");
        let second = create_document_at(&path, "第二篇").expect("second document should create");
        let first = move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: first.id,
                folder_id: parent.id.clone(),
            },
        )
        .expect("first document should move to parent");
        let second = move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: second.id,
                folder_id: parent.id.clone(),
            },
        )
        .expect("second document should move to parent");
        let first_updated_at = first.updated_at;

        set_folder_sort_mode_at(
            &path,
            &SetFolderSortModeInput {
                folder_id: parent.id.clone(),
                sort_mode: "title".to_string(),
            },
        )
        .expect("automatic sort baseline should save");
        let receipt = move_library_tree_item_at(
            &path,
            &MoveLibraryTreeItemInput {
                item: LibraryTreeItemInput {
                    kind: "document".to_string(),
                    id: second.id.clone(),
                },
                target_parent_id: Some(parent.id.clone()),
                ordered_items: vec![
                    LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: second.id.clone(),
                    },
                    LibraryTreeItemInput {
                        kind: "folder".to_string(),
                        id: child.id.clone(),
                    },
                    LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: first.id.clone(),
                    },
                ],
            },
        )
        .expect("mixed order should save");
        assert_eq!(
            receipt.source_parent_id.as_deref(),
            Some(parent.id.as_str())
        );
        assert_eq!(receipt.target_item_count, 3);

        let mut mixed = list_documents_at(&path)
            .expect("documents should reopen")
            .into_iter()
            .filter(|document| document.folder_id == parent.id)
            .map(|document| (document.tree_rank, "document".to_string(), document.id))
            .collect::<Vec<_>>();
        mixed.extend(
            list_folders_at(&path)
                .expect("folders should reopen")
                .into_iter()
                .filter(|folder| folder.parent_id.as_deref() == Some(parent.id.as_str()))
                .map(|folder| (folder.tree_rank, "folder".to_string(), folder.id)),
        );
        mixed.sort();
        assert_eq!(
            mixed
                .iter()
                .map(|(_, kind, id)| (kind.as_str(), id.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("document", second.id.as_str()),
                ("folder", child.id.as_str()),
                ("document", first.id.as_str())
            ]
        );
        assert_eq!(
            list_folders_at(&path)
                .unwrap()
                .into_iter()
                .find(|folder| folder.id == parent.id)
                .unwrap()
                .sort_mode,
            "manual"
        );
        assert_eq!(
            list_documents_at(&path)
                .unwrap()
                .into_iter()
                .find(|document| document.id == first.id)
                .unwrap()
                .updated_at,
            first_updated_at,
            "tree moves must not change the document modification time"
        );

        let cycle_error = move_library_tree_item_at(
            &path,
            &MoveLibraryTreeItemInput {
                item: LibraryTreeItemInput {
                    kind: "folder".to_string(),
                    id: parent.id.clone(),
                },
                target_parent_id: Some(child.id.clone()),
                ordered_items: vec![LibraryTreeItemInput {
                    kind: "folder".to_string(),
                    id: parent.id.clone(),
                }],
            },
        )
        .expect_err("a folder cycle must be rejected");
        assert!(cycle_error.contains("自身或后代"));

        move_library_tree_item_at(
            &path,
            &MoveLibraryTreeItemInput {
                item: LibraryTreeItemInput {
                    kind: "folder".to_string(),
                    id: child.id.clone(),
                },
                target_parent_id: Some(other.id.clone()),
                ordered_items: vec![LibraryTreeItemInput {
                    kind: "folder".to_string(),
                    id: child.id.clone(),
                }],
            },
        )
        .expect("child folder should move across parents");
        assert_eq!(
            list_folders_at(&path)
                .unwrap()
                .into_iter()
                .find(|folder| folder.id == child.id)
                .unwrap()
                .parent_id
                .as_deref(),
            Some(other.id.as_str())
        );

        let invalid = move_library_tree_item_at(
            &path,
            &MoveLibraryTreeItemInput {
                item: LibraryTreeItemInput {
                    kind: "document".to_string(),
                    id: first.id.clone(),
                },
                target_parent_id: Some(parent.id.clone()),
                ordered_items: vec![LibraryTreeItemInput {
                    kind: "document".to_string(),
                    id: first.id.clone(),
                }],
            },
        )
        .expect_err("partial target membership must be rejected");
        assert!(invalid.contains("完整包含"));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn reorders_complete_folder_atomically_and_rejects_partial_lists() {
        let path = test_vault("manual-reorder");
        let first = create_document_at(&path, "第一篇").expect("first should create");
        let second = create_document_at(&path, "第二篇").expect("second should create");
        let third = create_document_at(&path, "第三篇").expect("third should create");
        set_folder_sort_mode_at(
            &path,
            &SetFolderSortModeInput {
                folder_id: "inbox".to_string(),
                sort_mode: "title".to_string(),
            },
        )
        .expect("automatic sort mode should save before reorder");
        let expected = vec![third.id.clone(), first.id.clone(), second.id.clone()];
        let receipt = reorder_documents_at(
            &path,
            &ReorderDocumentsInput {
                folder_id: "inbox".to_string(),
                ordered_document_ids: expected.clone(),
            },
        )
        .expect("complete reorder should succeed");
        assert_eq!(receipt.document_count, 3);

        let connection = open_database(&path).expect("database should reopen");
        let ordered = {
            let mut statement = connection
                .prepare("SELECT id FROM documents WHERE folder_id = 'inbox' ORDER BY sequence")
                .expect("order query should prepare");
            statement
                .query_map([], |row| row.get::<_, String>(0))
                .expect("order query should run")
                .collect::<Result<Vec<_>, _>>()
                .expect("order rows should parse")
        };
        assert_eq!(ordered, expected);
        let sort_mode: String = connection
            .query_row(
                "SELECT sort_mode FROM folders WHERE id = 'inbox'",
                [],
                |row| row.get(0),
            )
            .expect("reorder should leave the folder in manual mode");
        assert_eq!(sort_mode, "manual");
        drop(connection);

        reorder_documents_at(
            &path,
            &ReorderDocumentsInput {
                folder_id: "inbox".to_string(),
                ordered_document_ids: vec![third.id, first.id],
            },
        )
        .expect_err("partial reorder should be rejected");
        let connection = open_database(&path).expect("database should remain readable");
        let sequences: Vec<i64> = {
            let mut statement = connection
                .prepare(
                    "SELECT sequence FROM documents WHERE folder_id = 'inbox' ORDER BY sequence",
                )
                .expect("sequence query should prepare");
            statement
                .query_map([], |row| row.get(0))
                .expect("sequence query should run")
                .collect::<Result<Vec<_>, _>>()
                .expect("sequence rows should parse")
        };
        assert_eq!(sequences, vec![0, 1, 2]);
        drop(connection);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn reorders_root_and_nested_folders_and_persists_each_sibling_order() {
        let path = test_vault("folder-reorder-persistence");
        let first = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "第一层一".to_string(),
                parent_id: None,
            },
        )
        .expect("first root folder should create");
        let second = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "第一层二".to_string(),
                parent_id: None,
            },
        )
        .expect("second root folder should create");
        let third = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "第一层三".to_string(),
                parent_id: None,
            },
        )
        .expect("third root folder should create");
        let child_first = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "子文件夹一".to_string(),
                parent_id: Some(first.id.clone()),
            },
        )
        .expect("first child should create");
        let child_second = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "子文件夹二".to_string(),
                parent_id: Some(first.id.clone()),
            },
        )
        .expect("second child should create");

        let root_order = vec![third.id.clone(), first.id.clone(), second.id.clone()];
        let root_receipt = reorder_folders_at(
            &path,
            &ReorderFoldersInput {
                parent_id: None,
                ordered_folder_ids: root_order.clone(),
            },
        )
        .expect("root folders should reorder");
        assert_eq!(root_receipt.parent_id, None);
        assert_eq!(root_receipt.folder_count, 3);

        let child_order = vec![child_second.id.clone(), child_first.id.clone()];
        let child_receipt = reorder_folders_at(
            &path,
            &ReorderFoldersInput {
                parent_id: Some(first.id.clone()),
                ordered_folder_ids: child_order.clone(),
            },
        )
        .expect("nested folders should reorder");
        assert_eq!(child_receipt.parent_id.as_deref(), Some(first.id.as_str()));
        assert_eq!(child_receipt.folder_count, 2);

        let reopened = list_folders_at(&path).expect("folder order should reopen");
        let reopened_root: Vec<_> = reopened
            .iter()
            .filter(|folder| folder.id != "inbox" && folder.parent_id.is_none())
            .map(|folder| folder.id.clone())
            .collect();
        let reopened_children: Vec<_> = reopened
            .iter()
            .filter(|folder| folder.parent_id.as_deref() == Some(first.id.as_str()))
            .map(|folder| folder.id.clone())
            .collect();
        assert_eq!(reopened_root, root_order);
        assert_eq!(reopened_children, child_order);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn rejects_invalid_folder_reorders_without_partially_changing_ranks() {
        let path = test_vault("folder-reorder-validation");
        let first = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "根文件夹一".to_string(),
                parent_id: None,
            },
        )
        .expect("first root folder should create");
        let second = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "根文件夹二".to_string(),
                parent_id: None,
            },
        )
        .expect("second root folder should create");
        let child = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "子文件夹".to_string(),
                parent_id: Some(first.id.clone()),
            },
        )
        .expect("child folder should create");

        let expected = vec![second.id.clone(), first.id.clone()];
        reorder_folders_at(
            &path,
            &ReorderFoldersInput {
                parent_id: None,
                ordered_folder_ids: expected.clone(),
            },
        )
        .expect("baseline root reorder should succeed");
        let baseline_ranks: HashMap<_, _> = list_folders_at(&path)
            .expect("baseline folders should load")
            .into_iter()
            .map(|folder| (folder.id, folder.rank))
            .collect();

        let invalid_inputs = [
            ReorderFoldersInput {
                parent_id: None,
                ordered_folder_ids: vec![first.id.clone(), first.id.clone()],
            },
            ReorderFoldersInput {
                parent_id: None,
                ordered_folder_ids: vec![first.id.clone()],
            },
            ReorderFoldersInput {
                parent_id: None,
                ordered_folder_ids: vec![first.id.clone(), child.id.clone()],
            },
            ReorderFoldersInput {
                parent_id: None,
                ordered_folder_ids: vec![first.id.clone(), "inbox".to_string()],
            },
            ReorderFoldersInput {
                parent_id: None,
                ordered_folder_ids: vec![first.id.clone(), "not-a-uuid".to_string()],
            },
        ];
        for input in invalid_inputs {
            reorder_folders_at(&path, &input).expect_err("invalid reorder should be rejected");
            let current_ranks: HashMap<_, _> = list_folders_at(&path)
                .expect("folders should remain readable")
                .into_iter()
                .map(|folder| (folder.id, folder.rank))
                .collect();
            assert_eq!(current_ranks, baseline_ranks);
        }

        let inbox_parent_error = reorder_folders_at(
            &path,
            &ReorderFoldersInput {
                parent_id: Some("inbox".to_string()),
                ordered_folder_ids: Vec::new(),
            },
        )
        .expect_err("inbox cannot be a reorder parent");
        assert!(inbox_parent_error.contains("收件箱"));
        let missing_parent_error = reorder_folders_at(
            &path,
            &ReorderFoldersInput {
                parent_id: Some(Uuid::now_v7().to_string()),
                ordered_folder_ids: Vec::new(),
            },
        )
        .expect_err("missing parent should be rejected");
        assert!(missing_parent_error.contains("父文件夹不存在"));

        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn created_folders_prepend_and_recreated_folders_append_to_manual_sibling_order() {
        let path = test_vault("folder-reorder-append");
        let first = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "原文件夹一".to_string(),
                parent_id: None,
            },
        )
        .expect("first root folder should create");
        let second = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "原文件夹二".to_string(),
                parent_id: None,
            },
        )
        .expect("second root folder should create");
        reorder_folders_at(
            &path,
            &ReorderFoldersInput {
                parent_id: None,
                ordered_folder_ids: vec![second.id.clone(), first.id.clone()],
            },
        )
        .expect("baseline manual reorder should succeed");

        let created = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "新建后置前".to_string(),
                parent_id: None,
            },
        )
        .expect("new sibling should create");

        let restored_id = Uuid::now_v7().to_string();
        let mut connection = open_database(&path).expect("database should open for restore");
        let transaction = connection
            .transaction()
            .expect("restore transaction should begin");
        let restored = restore_or_recreate_folder_path(
            &transaction,
            &TrashOriginSnapshot {
                folder_id: restored_id.clone(),
                status: "organized".to_string(),
                sequence: 0,
                folder_path: vec![TrashFolderSnapshot {
                    id: restored_id.clone(),
                    name: "恢复后追加".to_string(),
                }],
            },
            now_millis().expect("timestamp should be available"),
        )
        .expect("missing folder should be recreated");
        transaction.commit().expect("restore should commit");
        drop(connection);
        assert_eq!(restored, restored_id);

        let reopened_root: Vec<_> = list_folders_at(&path)
            .expect("folder order should reopen")
            .into_iter()
            .filter(|folder| folder.id != "inbox" && folder.parent_id.is_none())
            .map(|folder| folder.id)
            .collect();
        assert_eq!(
            reopened_root,
            vec![created.id, second.id, first.id, restored_id]
        );
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn hundreds_of_sibling_prepends_keep_folder_ranks_bounded_and_ordered() {
        let path = test_vault("folder-rank-bounds");
        let mut expected_ids = Vec::new();
        for index in 0..400 {
            let folder = create_folder_at(
                &path,
                &CreateFolderInput {
                    name: format!("连续文件夹 {index:03}"),
                    parent_id: None,
                },
            )
            .expect("sibling folder should prepend");
            expected_ids.insert(0, folder.id);
        }

        let reopened: Vec<_> = list_folders_at(&path)
            .expect("folder ranks should reopen")
            .into_iter()
            .filter(|folder| folder.id != "inbox" && folder.parent_id.is_none())
            .collect();
        let reopened_ids: Vec<_> = reopened.iter().map(|folder| folder.id.clone()).collect();
        let maximum_rank_length = canonical_folder_rank(u64::MAX, &Uuid::nil().to_string()).len();
        assert_eq!(reopened_ids, expected_ids);
        assert!(reopened
            .iter()
            .all(|folder| folder.rank.len() <= maximum_rank_length));
        assert_eq!(
            reopened
                .iter()
                .map(|folder| folder.rank.as_str())
                .collect::<HashSet<_>>()
                .len(),
            400
        );
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn legacy_folder_ranks_are_compacted_before_prepending() {
        let path = test_vault("legacy-folder-rank-compaction");
        let first = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "旧顺序一".to_string(),
                parent_id: None,
            },
        )
        .expect("first legacy folder should create");
        let second = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "旧顺序二".to_string(),
                parent_id: None,
            },
        )
        .expect("second legacy folder should create");
        let connection = open_database(&path).expect("legacy database should open");
        connection
            .execute(
                "UPDATE folders SET rank = 'a-legacy' WHERE id = ?1",
                [&first.id],
            )
            .expect("first legacy rank should inject");
        connection
            .execute(
                "UPDATE folders SET rank = ?1 WHERE id = ?2",
                params!["z".repeat(4096), second.id],
            )
            .expect("oversized legacy rank should inject");
        drop(connection);

        let appended = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "归一化后置前".to_string(),
                parent_id: None,
            },
        )
        .expect("prepend should compact legacy ranks");
        let reopened: Vec<_> = list_folders_at(&path)
            .expect("compacted folders should reopen")
            .into_iter()
            .filter(|folder| folder.id != "inbox" && folder.parent_id.is_none())
            .collect();
        assert_eq!(
            reopened
                .iter()
                .map(|folder| folder.id.as_str())
                .collect::<Vec<_>>(),
            // Mixed tree_rank remains authoritative over injected legacy rank strings.
            vec![appended.id.as_str(), second.id.as_str(), first.id.as_str()]
        );
        assert!(reopened
            .iter()
            .enumerate()
            .all(
                |(index, folder)| canonical_folder_rank_index(&folder.rank, &folder.id)
                    == Some(index as u64)
            ));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn deleting_parent_appends_promoted_children_in_order_with_bounded_ranks() {
        let path = test_vault("folder-promotion-order");
        let before = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "保留在前".to_string(),
                parent_id: None,
            },
        )
        .expect("leading sibling should create");
        let removed_parent = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "待删除父级".to_string(),
                parent_id: None,
            },
        )
        .expect("removed parent should create");
        let after = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "保留在后".to_string(),
                parent_id: None,
            },
        )
        .expect("trailing sibling should create");
        let child_first = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "子级一".to_string(),
                parent_id: Some(removed_parent.id.clone()),
            },
        )
        .expect("first child should create");
        let child_second = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "子级二".to_string(),
                parent_id: Some(removed_parent.id.clone()),
            },
        )
        .expect("second child should create");
        reorder_folders_at(
            &path,
            &ReorderFoldersInput {
                parent_id: Some(removed_parent.id.clone()),
                ordered_folder_ids: vec![child_second.id.clone(), child_first.id.clone()],
            },
        )
        .expect("child order should save before promotion");

        let connection = open_database(&path).expect("database should open for legacy rank");
        connection
            .execute(
                "UPDATE folders SET rank = ?1 WHERE id = ?2",
                params!["z".repeat(4096), after.id],
            )
            .expect("oversized target sibling rank should inject");
        drop(connection);

        delete_folder_at(&path, &removed_parent.id).expect("parent folder should delete");
        let appended = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "提升后新建".to_string(),
                parent_id: None,
            },
        )
        .expect("new folder should prepend without reordering promoted children");
        let reopened: Vec<_> = list_folders_at(&path)
            .expect("promoted order should reopen")
            .into_iter()
            .filter(|folder| folder.id != "inbox" && folder.parent_id.is_none())
            .collect();
        assert_eq!(
            reopened
                .iter()
                .map(|folder| folder.id.as_str())
                .collect::<Vec<_>>(),
            vec![
                appended.id.as_str(),
                after.id.as_str(),
                before.id.as_str(),
                child_second.id.as_str(),
                child_first.id.as_str()
            ]
        );
        let ranks: HashSet<_> = reopened.iter().map(|folder| folder.rank.as_str()).collect();
        assert_eq!(ranks.len(), reopened.len());
        assert!(reopened.iter().all(|folder| {
            folder.rank.len() <= 59
                && canonical_folder_rank_index(&folder.rank, &folder.id).is_some()
        }));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn saved_folder_collection_keeps_independent_order_and_survives_missing_members() {
        let path = test_vault("saved-folder-collection");
        let folder = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "故事草稿".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let first = create_document_at(&path, "第一篇").unwrap();
        let second = create_document_at(&path, "第二篇").unwrap();
        let third = create_document_at(&path, "第三篇").unwrap();
        for document_id in [&first.id, &second.id, &third.id] {
            move_document_at(
                &path,
                &MoveDocumentInput {
                    document_id: document_id.clone(),
                    folder_id: folder.id.clone(),
                },
            )
            .unwrap();
        }

        let collection = create_collection_at(
            &path,
            &CreateCollectionInput {
                name: "故事浏览顺序".to_string(),
                source_kind: "folder".to_string(),
                source_value: folder.id.clone(),
                ordered_document_ids: vec![third.id.clone(), first.id.clone()],
            },
        )
        .unwrap();
        assert_eq!(
            collection.ordered_document_ids,
            vec![third.id.clone(), first.id.clone(), second.id.clone()]
        );

        rename_folder_at(
            &path,
            &RenameFolderInput {
                id: folder.id.clone(),
                name: "故事草稿（重命名）".to_string(),
            },
        )
        .unwrap();
        assert_eq!(
            list_collections_at(&path).unwrap()[0].source_label,
            "故事草稿（重命名）"
        );
        let automatic = set_collection_sort_mode_at(
            &path,
            &SetCollectionSortModeInput {
                collection_id: collection.id.clone(),
                sort_mode: "title".to_string(),
            },
        )
        .unwrap();
        assert_eq!(automatic.sort_mode, "title");
        assert_eq!(
            automatic.ordered_document_ids,
            vec![third.id.clone(), first.id.clone(), second.id.clone()]
        );

        let reordered = reorder_collection_documents_at(
            &path,
            &ReorderCollectionDocumentsInput {
                collection_id: collection.id.clone(),
                ordered_document_ids: vec![second.id.clone(), third.id.clone(), first.id.clone()],
            },
        )
        .unwrap();
        assert_eq!(reordered.document_count, 3);
        let reopened = list_collections_at(&path).unwrap();
        assert_eq!(reopened[0].sort_mode, "manual");
        assert_eq!(
            reopened[0].ordered_document_ids,
            vec![second.id.clone(), third.id.clone(), first.id.clone()]
        );

        move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: third.id.clone(),
                folder_id: "inbox".to_string(),
            },
        )
        .unwrap();
        assert_eq!(
            list_collections_at(&path).unwrap()[0].ordered_document_ids,
            vec![second.id.clone(), first.id.clone()]
        );
        move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: third.id.clone(),
                folder_id: folder.id.clone(),
            },
        )
        .unwrap();
        assert_eq!(
            list_collections_at(&path).unwrap()[0].ordered_document_ids,
            vec![second.id.clone(), third.id.clone(), first.id.clone()]
        );

        delete_folder_at(&path, &folder.id).unwrap();
        let unavailable = list_collections_at(&path).unwrap();
        assert!(!unavailable[0].source_available);
        assert_eq!(unavailable[0].source_label, "故事草稿（重命名）");
        assert!(unavailable[0].ordered_document_ids.is_empty());
        delete_collection_at(&path, &collection.id).unwrap();
        assert!(list_collections_at(&path).unwrap().is_empty());
        let connection = open_database(&path).unwrap();
        assert!(get_document(&connection, &first.id).is_ok());
        assert!(get_document(&connection, &second.id).is_ok());
        assert!(get_document(&connection, &third.id).is_ok());
        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn aggregate_counts_only_live_documents_and_retains_restore_memberships() {
        let path = test_vault("aggregate-live-counts");
        initialize_vault_at(&path).unwrap();
        let normal = create_document_at(&path, "正常正文").unwrap();
        let blank = create_document_at(&path, "").unwrap();
        let before = aggregate_snapshot_at(&path).unwrap();
        let folder_id = before.folders[0].id.clone();
        assert_eq!(before.folders[0].direct_document_count, 1);
        trash_document_at(&path, &normal.id).unwrap();
        assert_eq!(
            aggregate_snapshot_at(&path).unwrap().folders[0].direct_document_count,
            0
        );
        assert!(close_first_draft_for_test(&path, &blank.id).unwrap());
        let trashed = aggregate_snapshot_at(&path).unwrap();
        assert_eq!(trashed.folders[0].direct_document_count, 0);
        assert_eq!(trashed.memberships.len(), 1);
        restore_trashed_document_at(&path, &normal.id).unwrap();
        let restored = aggregate_snapshot_at(&path).unwrap();
        assert_eq!(restored.folders[0].direct_document_count, 1);
        assert_eq!(restored.memberships.len(), 1);
        let connection = open_database(&path).unwrap();
        assert_eq!(
            aggregate_folder_by_id(&connection, &folder_id)
                .unwrap()
                .unwrap()
                .direct_document_count,
            1
        );
        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn document_creation_assigns_required_aggregate_membership_with_capacity() {
        let path = test_vault("aggregate-capacity");
        initialize_vault_at(&path).unwrap();
        let settings =
            set_aggregate_capacity_at(&path, &SetAggregateCapacityInput { capacity_limit: 2 })
                .unwrap();
        assert_eq!(settings.capacity_limit, 2);
        let first = create_document_at(&path, "第一篇总集测试").unwrap();
        let second = create_document_at(&path, "第二篇总集测试").unwrap();
        let third = create_document_at(&path, "第三篇总集测试").unwrap();
        let before = list_documents_at(&path).unwrap();

        let repeated = auto_assign_document_to_aggregate_at(&path, &first.id).unwrap();
        assert!(!repeated.changed);
        assert!(!repeated.created_folder);

        let snapshot = aggregate_snapshot_at(&path).unwrap();
        assert_eq!(snapshot.root_id, "aggregate-root");
        assert_eq!(snapshot.root_name, "总集");
        assert_eq!(snapshot.settings.capacity_limit, 2);
        assert_eq!(snapshot.folders.len(), 2);
        assert_eq!(snapshot.memberships.len(), 3);
        assert!(snapshot.folders[0].name.ends_with("集合 02"));
        assert!(snapshot.folders[1].name.ends_with("集合 01"));
        assert_eq!(snapshot.folders[0].direct_document_count, 1);
        assert_eq!(snapshot.folders[1].direct_document_count, 2);
        let membership_by_document = snapshot
            .memberships
            .iter()
            .map(|membership| (&membership.document_id, &membership.folder_id))
            .collect::<HashMap<_, _>>();
        assert_eq!(
            membership_by_document[&first.id],
            membership_by_document[&second.id]
        );
        assert_ne!(
            membership_by_document[&first.id],
            membership_by_document[&third.id]
        );
        assert_eq!(repeated.folder_id, *membership_by_document[&first.id]);

        let after = list_documents_at(&path).unwrap();
        let before_authoritative = before
            .iter()
            .map(|document| {
                (
                    document.id.clone(),
                    document.title.clone(),
                    document.body.clone(),
                    document.folder_id.clone(),
                    document.status.clone(),
                    document.created_at,
                    document.updated_at,
                    document.tree_rank,
                )
            })
            .collect::<Vec<_>>();
        let after_authoritative = after
            .iter()
            .map(|document| {
                (
                    document.id.clone(),
                    document.title.clone(),
                    document.body.clone(),
                    document.folder_id.clone(),
                    document.status.clone(),
                    document.created_at,
                    document.updated_at,
                    document.tree_rank,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(after_authoritative, before_authoritative);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn aggregate_sorting_persists_and_reorders_visible_documents_without_moving_child_folders() {
        let path = test_vault("aggregate-manual-order");
        let first = create_document_at(&path, "总集排序一").unwrap();
        let second = create_document_at(&path, "总集排序二").unwrap();
        let third = create_document_at(&path, "总集排序三").unwrap();
        let parent = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("排序父级".to_string()),
                parent_id: None,
            },
        )
        .unwrap();
        assign_document_to_aggregate_at(
            &path,
            &AssignDocumentToAggregateInput {
                document_id: first.id.clone(),
                folder_id: parent.id.clone(),
            },
        )
        .unwrap();
        let child = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("排序子级".to_string()),
                parent_id: Some(parent.id.clone()),
            },
        )
        .unwrap();
        for document_id in [&second.id, &third.id] {
            assign_document_to_aggregate_at(
                &path,
                &AssignDocumentToAggregateInput {
                    document_id: document_id.clone(),
                    folder_id: parent.id.clone(),
                },
            )
            .unwrap();
        }

        let root_snapshot = set_aggregate_sort_mode_at(
            &path,
            &SetAggregateSortModeInput {
                folder_id: None,
                sort_mode: "title".to_string(),
            },
        )
        .unwrap();
        assert_eq!(root_snapshot.settings.root_sort_mode, "title");
        let folder_snapshot = set_aggregate_sort_mode_at(
            &path,
            &SetAggregateSortModeInput {
                folder_id: Some(parent.id.clone()),
                sort_mode: "updated".to_string(),
            },
        )
        .unwrap();
        assert_eq!(
            folder_snapshot
                .folders
                .iter()
                .find(|folder| folder.id == parent.id)
                .unwrap()
                .sort_mode,
            "updated"
        );

        let receipt = reorder_aggregate_documents_at(
            &path,
            &ReorderAggregateDocumentsInput {
                folder_id: parent.id.clone(),
                ordered_document_ids: vec![third.id.clone(), first.id.clone(), second.id.clone()],
            },
        )
        .unwrap();
        assert_eq!(receipt.document_count, 3);
        let connection = open_database(&path).unwrap();
        let mixed = connection
            .prepare(
                "SELECT kind, id FROM (\
                    SELECT 'folder' AS kind, id, tree_rank FROM aggregate_folders \
                    WHERE parent_id = ?1 \
                    UNION ALL \
                    SELECT 'document' AS kind, document_id AS id, tree_rank \
                    FROM aggregate_memberships WHERE folder_id = ?1\
                 ) ORDER BY tree_rank, kind, id",
            )
            .unwrap()
            .query_map([&parent.id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        drop(connection);
        assert_eq!(
            mixed,
            vec![
                ("folder".to_string(), child.id.clone()),
                ("document".to_string(), third.id.clone()),
                ("document".to_string(), first.id.clone()),
                ("document".to_string(), second.id.clone()),
            ]
        );
        assert_eq!(
            aggregate_snapshot_at(&path)
                .unwrap()
                .folders
                .iter()
                .find(|folder| folder.id == parent.id)
                .unwrap()
                .sort_mode,
            "manual"
        );

        trash_document_at(&path, &second.id).unwrap();
        reorder_aggregate_documents_at(
            &path,
            &ReorderAggregateDocumentsInput {
                folder_id: parent.id.clone(),
                ordered_document_ids: vec![first.id.clone(), third.id.clone()],
            },
        )
        .expect("hidden trashed memberships must not block visible reordering");
        let snapshot = aggregate_snapshot_at(&path).unwrap();
        let rank = |document_id: &str| {
            snapshot
                .memberships
                .iter()
                .find(|membership| membership.document_id == document_id)
                .unwrap()
                .tree_rank
        };
        assert_eq!(rank(&first.id), 1);
        assert_eq!(rank(&third.id), 2);
        assert_eq!(rank(&second.id), 3);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn aggregate_tree_move_changes_only_second_ownership_and_rejects_stale_or_cyclic_plans() {
        let path = test_vault("aggregate-tree-move");
        let first = create_document_at(&path, "总集移动一").unwrap();
        let second = create_document_at(&path, "总集移动二").unwrap();
        let third = create_document_at(&path, "总集移动三").unwrap();
        let source = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("总集来源".to_string()),
                parent_id: None,
            },
        )
        .unwrap();
        let target = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("总集目标".to_string()),
                parent_id: None,
            },
        )
        .unwrap();
        let child = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("可移动子级".to_string()),
                parent_id: Some(source.id.clone()),
            },
        )
        .unwrap();
        for document_id in [&first.id, &second.id] {
            assign_document_to_aggregate_at(
                &path,
                &AssignDocumentToAggregateInput {
                    document_id: document_id.clone(),
                    folder_id: source.id.clone(),
                },
            )
            .unwrap();
        }
        assign_document_to_aggregate_at(
            &path,
            &AssignDocumentToAggregateInput {
                document_id: third.id.clone(),
                folder_id: target.id.clone(),
            },
        )
        .unwrap();
        let authoritative_before = list_documents_at(&path)
            .unwrap()
            .into_iter()
            .map(|document| {
                (
                    document.id,
                    document.folder_id,
                    document.body,
                    document.updated_at,
                )
            })
            .collect::<Vec<_>>();

        let document_receipt = move_aggregate_tree_item_at(
            &path,
            &MoveAggregateTreeItemInput {
                item: LibraryTreeItemInput {
                    kind: "document".to_string(),
                    id: first.id.clone(),
                },
                expected_source_parent_id: Some(source.id.clone()),
                target_parent_id: Some(target.id.clone()),
                ordered_items: vec![
                    LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: third.id.clone(),
                    },
                    LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: first.id.clone(),
                    },
                ],
            },
        )
        .unwrap();
        assert_eq!(document_receipt.source_parent_id, Some(source.id.clone()));
        assert_eq!(document_receipt.target_parent_id, Some(target.id.clone()));

        move_aggregate_tree_item_at(
            &path,
            &MoveAggregateTreeItemInput {
                item: LibraryTreeItemInput {
                    kind: "folder".to_string(),
                    id: child.id.clone(),
                },
                expected_source_parent_id: Some(source.id.clone()),
                target_parent_id: Some(target.id.clone()),
                ordered_items: vec![
                    LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: third.id.clone(),
                    },
                    LibraryTreeItemInput {
                        kind: "folder".to_string(),
                        id: child.id.clone(),
                    },
                    LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: first.id.clone(),
                    },
                ],
            },
        )
        .unwrap();

        let stale_source = move_aggregate_tree_item_at(
            &path,
            &MoveAggregateTreeItemInput {
                item: LibraryTreeItemInput {
                    kind: "document".to_string(),
                    id: first.id.clone(),
                },
                expected_source_parent_id: Some(source.id.clone()),
                target_parent_id: Some(target.id.clone()),
                ordered_items: Vec::new(),
            },
        )
        .unwrap_err();
        assert!(stale_source.contains("另一个窗口移动"));

        let stale = move_aggregate_tree_item_at(
            &path,
            &MoveAggregateTreeItemInput {
                item: LibraryTreeItemInput {
                    kind: "document".to_string(),
                    id: second.id.clone(),
                },
                expected_source_parent_id: Some(source.id.clone()),
                target_parent_id: Some(target.id.clone()),
                ordered_items: vec![LibraryTreeItemInput {
                    kind: "document".to_string(),
                    id: second.id.clone(),
                }],
            },
        )
        .unwrap_err();
        assert!(stale.contains("完整包含"));
        let cycle = move_aggregate_tree_item_at(
            &path,
            &MoveAggregateTreeItemInput {
                item: LibraryTreeItemInput {
                    kind: "folder".to_string(),
                    id: target.id.clone(),
                },
                expected_source_parent_id: None,
                target_parent_id: Some(child.id.clone()),
                ordered_items: Vec::new(),
            },
        )
        .unwrap_err();
        assert!(cycle.contains("后代"));

        let snapshot = aggregate_snapshot_at(&path).unwrap();
        assert_eq!(
            snapshot
                .memberships
                .iter()
                .find(|membership| membership.document_id == first.id)
                .unwrap()
                .folder_id,
            target.id
        );
        assert_eq!(
            snapshot
                .memberships
                .iter()
                .find(|membership| membership.document_id == second.id)
                .unwrap()
                .folder_id,
            source.id
        );
        assert_eq!(
            snapshot
                .folders
                .iter()
                .find(|folder| folder.id == child.id)
                .unwrap()
                .parent_id,
            Some(target.id.clone())
        );
        let authoritative_after = list_documents_at(&path)
            .unwrap()
            .into_iter()
            .map(|document| {
                (
                    document.id,
                    document.folder_id,
                    document.body,
                    document.updated_at,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(authoritative_after, authoritative_before);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn import_batches_keep_each_invocation_together_and_reuse_the_recent_target_across_connections()
    {
        let path = test_vault("persistent-import-batches");
        let documents = (1..=7)
            .map(|index| create_document_at(&path, &format!("导入批次正文 {index}")))
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        let before = list_documents_at(&path)
            .unwrap()
            .into_iter()
            .map(|document| {
                (
                    document.id,
                    document.title,
                    document.body,
                    document.folder_id,
                    document.status,
                    document.created_at,
                    document.updated_at,
                    document.tree_rank,
                )
            })
            .collect::<Vec<_>>();
        set_aggregate_capacity_at(&path, &SetAggregateCapacityInput { capacity_limit: 2 }).unwrap();
        let base = 1_800_000_000_000_i64;
        let first_ids = documents[..3]
            .iter()
            .map(|document| document.id.clone())
            .collect::<Vec<_>>();
        let first = assign_import_batch_to_aggregate_at(&path, &first_ids, base).unwrap();
        assert!(!first.reused);
        assert_eq!(first.started_at, base);
        assert_eq!(first.last_success_at, base);
        assert_eq!(first.reuse_expires_at, base + IMPORT_BATCH_REUSE_WINDOW_MS);
        assert_eq!(first.assigned_document_ids, first_ids);

        let connection = open_database(&path).unwrap();
        let first_folder_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM aggregate_memberships WHERE folder_id = ?1",
                [&first.aggregate_folder_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(first_folder_count, 3, "单次批量导入不受容量 2 拆分");
        drop(connection);

        let second_time = base + IMPORT_BATCH_REUSE_WINDOW_MS - 1;
        let second_ids = documents[3..5]
            .iter()
            .map(|document| document.id.clone())
            .collect::<Vec<_>>();
        let second = assign_import_batch_to_aggregate_at(&path, &second_ids, second_time).unwrap();
        assert!(second.reused);
        assert_eq!(second.batch_id, first.batch_id);
        assert_eq!(second.aggregate_folder_id, first.aggregate_folder_id);
        assert_eq!(second.started_at, base);
        assert_eq!(
            second.reuse_expires_at,
            second_time + IMPORT_BATCH_REUSE_WINDOW_MS
        );

        let third_time = second_time + IMPORT_BATCH_REUSE_WINDOW_MS + 1;
        let third_ids = documents[5..]
            .iter()
            .map(|document| document.id.clone())
            .collect::<Vec<_>>();
        let third = assign_import_batch_to_aggregate_at(&path, &third_ids, third_time).unwrap();
        assert!(!third.reused);
        assert_ne!(third.batch_id, first.batch_id);
        assert_ne!(third.aggregate_folder_id, first.aggregate_folder_id);

        let connection = open_database(&path).unwrap();
        let first_batch: (i64, i64, i64) = connection
            .query_row(
                "SELECT invocation_count, last_success_at, \
                    (SELECT COUNT(*) FROM import_batch_documents document \
                     WHERE document.batch_id = batch.id) \
                 FROM import_batches batch WHERE id = ?1",
                [&first.batch_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(first_batch, (2, second_time, 5));
        let folder_counts = connection
            .prepare(
                "SELECT direct.folder_id, COUNT(*) FROM aggregate_memberships direct \
                 GROUP BY direct.folder_id ORDER BY direct.folder_id",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(folder_counts.len(), 2);
        assert!(folder_counts
            .iter()
            .any(|(folder_id, count)| { folder_id == &first.aggregate_folder_id && *count == 5 }));
        assert!(folder_counts
            .iter()
            .any(|(folder_id, count)| { folder_id == &third.aggregate_folder_id && *count == 2 }));
        drop(connection);

        let after = list_documents_at(&path)
            .unwrap()
            .into_iter()
            .map(|document| {
                (
                    document.id,
                    document.title,
                    document.body,
                    document.folder_id,
                    document.status,
                    document.created_at,
                    document.updated_at,
                    document.tree_rank,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(after, before, "总集批次不得改动权威文档字段");
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn import_batch_assignment_is_atomic_and_does_not_reuse_a_deleted_target() {
        let path = test_vault("safe-import-batch-assignment");
        let first = create_document_at(&path, "第一篇导入文档").unwrap();
        let second = create_document_at(&path, "第二篇导入文档").unwrap();
        let base = 1_800_100_000_000_i64;
        let invalid_id = Uuid::now_v7().to_string();
        let error =
            assign_import_batch_to_aggregate_at(&path, &[first.id.clone(), invalid_id], base)
                .expect_err("任何一篇无效时整个批次应回滚");
        assert!(error.contains("不存在"));
        let connection = open_database(&path).unwrap();
        let empty_counts: (i64, i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM import_batches), \
                    (SELECT COUNT(*) FROM aggregate_folders), \
                    (SELECT COUNT(*) FROM aggregate_memberships)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            empty_counts,
            (0, 1, 2),
            "失败批次不得改动新建文档已经持有的必需总集归属"
        );
        drop(connection);

        let original = assign_import_batch_to_aggregate_at(&path, &[first.id], base).unwrap();
        delete_aggregate_folder_at(&path, &original.aggregate_folder_id).unwrap();
        let replacement = assign_import_batch_to_aggregate_at(
            &path,
            &[second.id],
            base + IMPORT_BATCH_REUSE_WINDOW_MS - 1,
        )
        .unwrap();
        assert!(!replacement.reused);
        assert_ne!(replacement.batch_id, original.batch_id);
        assert_ne!(
            replacement.aggregate_folder_id,
            original.aggregate_folder_id
        );
        let connection = open_database(&path).unwrap();
        let detached_folder: Option<String> = connection
            .query_row(
                "SELECT aggregate_folder_id FROM import_batches WHERE id = ?1",
                [&original.batch_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(detached_folder, None);
        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn aggregate_assignment_is_single_valued_required_and_rejects_trashed_documents() {
        let path = test_vault("aggregate-explicit-membership");
        let document = create_document_at(&path, "需要第二归属的文档").unwrap();
        let automatic_folder_id = aggregate_snapshot_at(&path).unwrap().memberships[0]
            .folder_id
            .clone();
        let first_folder = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("总集甲".to_string()),
                parent_id: None,
            },
        )
        .unwrap();
        let nested_folder = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("总集乙".to_string()),
                parent_id: Some(first_folder.id.clone()),
            },
        )
        .unwrap();
        let first_assignment = assign_document_to_aggregate_at(
            &path,
            &AssignDocumentToAggregateInput {
                document_id: document.id.clone(),
                folder_id: first_folder.id.clone(),
            },
        )
        .unwrap();
        assert!(first_assignment.changed);
        assert_eq!(
            first_assignment.previous_folder_id,
            Some(automatic_folder_id)
        );
        let moved = assign_document_to_aggregate_at(
            &path,
            &AssignDocumentToAggregateInput {
                document_id: document.id.clone(),
                folder_id: nested_folder.id.clone(),
            },
        )
        .unwrap();
        assert_eq!(moved.previous_folder_id, Some(first_folder.id.clone()));
        let snapshot = aggregate_snapshot_at(&path).unwrap();
        assert_eq!(snapshot.memberships.len(), 1);
        assert_eq!(snapshot.memberships[0].folder_id, nested_folder.id.clone());
        assert_eq!(
            snapshot.settings.active_folder_id,
            Some(nested_folder.id.clone())
        );

        let removal_error = remove_document_from_aggregate_at(&path, &document.id)
            .expect_err("required aggregate membership cannot be removed");
        assert!(removal_error.contains("必须保留"));
        assert_eq!(
            aggregate_snapshot_at(&path).unwrap().memberships[0].folder_id,
            nested_folder.id
        );
        trash_document_at(&path, &document.id).unwrap();
        let error = assign_document_to_aggregate_at(
            &path,
            &AssignDocumentToAggregateInput {
                document_id: document.id.clone(),
                folder_id: first_folder.id.clone(),
            },
        )
        .expect_err("trashed document should be rejected");
        assert!(error.contains("回收站"));
        assert!(
            set_aggregate_capacity_at(&path, &SetAggregateCapacityInput { capacity_limit: 0 })
                .is_err()
        );
        assert!(create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("总集甲".to_string()),
                parent_id: None,
            }
        )
        .is_err());
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn deleting_aggregate_subtree_rehomes_documents_and_keeps_legacy_collections() {
        let path = test_vault("aggregate-safe-delete");
        let first = create_document_at(&path, "保留正文一").unwrap();
        let second = create_document_at(&path, "保留正文二").unwrap();
        let legacy = create_collection_at(
            &path,
            &CreateCollectionInput {
                name: "旧动态集合".to_string(),
                source_kind: "folder".to_string(),
                source_value: "inbox".to_string(),
                ordered_document_ids: vec![second.id.clone(), first.id.clone()],
            },
        )
        .unwrap();
        let parent = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("待删总集父级".to_string()),
                parent_id: None,
            },
        )
        .unwrap();
        let child = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("待删总集子级".to_string()),
                parent_id: Some(parent.id.clone()),
            },
        )
        .unwrap();
        assign_document_to_aggregate_at(
            &path,
            &AssignDocumentToAggregateInput {
                document_id: first.id.clone(),
                folder_id: parent.id.clone(),
            },
        )
        .unwrap();
        assign_document_to_aggregate_at(
            &path,
            &AssignDocumentToAggregateInput {
                document_id: second.id.clone(),
                folder_id: child.id.clone(),
            },
        )
        .unwrap();

        let receipt = delete_aggregate_folder_at(&path, &parent.id).unwrap();
        assert_eq!(receipt.removed_folder_count, 2);
        assert_eq!(receipt.removed_membership_count, 2);
        let snapshot = aggregate_snapshot_at(&path).unwrap();
        assert!(!snapshot
            .folders
            .iter()
            .any(|folder| { folder.id == parent.id || folder.id == child.id }));
        assert_eq!(snapshot.memberships.len(), 2);
        let replacement_folder_id = snapshot.memberships[0].folder_id.clone();
        assert!(snapshot
            .memberships
            .iter()
            .all(|membership| membership.folder_id == replacement_folder_id));
        assert!(snapshot
            .folders
            .iter()
            .any(|folder| folder.id == replacement_folder_id));
        assert_eq!(
            snapshot.settings.active_folder_id,
            Some(replacement_folder_id)
        );
        let documents = list_documents_at(&path).unwrap();
        assert_eq!(documents.len(), 2);
        assert!(documents
            .iter()
            .all(|document| document.folder_id == "inbox"));
        assert_eq!(
            documents
                .iter()
                .map(|document| document.body.as_str())
                .collect::<HashSet<_>>(),
            HashSet::from(["保留正文一", "保留正文二"])
        );
        let legacy_after = list_collections_at(&path).unwrap();
        assert_eq!(legacy_after.len(), 1);
        assert_eq!(legacy_after[0].id, legacy.id);
        assert_eq!(legacy_after[0].ordered_document_ids.len(), 2);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn document_relations_are_uuid_bound_and_survive_recoverable_changes() {
        let path = test_vault("document-relations");
        let origin = create_document_at(&path, "故事起点").unwrap();
        let sequel = create_document_at(&path, "故事续篇").unwrap();
        let derived = create_document_at(&path, "衍生片段").unwrap();
        let related = create_document_at(&path, "相关资料").unwrap();

        let sequel_relation = create_document_relation_at(
            &path,
            &CreateDocumentRelationInput {
                from_document_id: sequel.id.clone(),
                to_document_id: origin.id.clone(),
                relation_type: "sequel_of".to_string(),
            },
        )
        .unwrap();
        let derived_relation = create_document_relation_at(
            &path,
            &CreateDocumentRelationInput {
                from_document_id: derived.id.clone(),
                to_document_id: origin.id.clone(),
                relation_type: "derived_from".to_string(),
            },
        )
        .unwrap();
        create_document_relation_at(
            &path,
            &CreateDocumentRelationInput {
                from_document_id: related.id.clone(),
                to_document_id: origin.id.clone(),
                relation_type: "related_to".to_string(),
            },
        )
        .unwrap();

        let relations = list_document_relations_at(&path, &origin.id).unwrap();
        assert_eq!(relations.len(), 3);
        assert_eq!(
            relations
                .iter()
                .find(|relation| relation.relation_type == "sequel_of")
                .unwrap()
                .direction,
            "incoming"
        );
        assert_eq!(
            relations
                .iter()
                .find(|relation| relation.relation_type == "derived_from")
                .unwrap()
                .direction,
            "incoming"
        );
        assert_eq!(
            relations
                .iter()
                .find(|relation| relation.relation_type == "related_to")
                .unwrap()
                .direction,
            "mutual"
        );

        let self_error = create_document_relation_at(
            &path,
            &CreateDocumentRelationInput {
                from_document_id: origin.id.clone(),
                to_document_id: origin.id.clone(),
                relation_type: "related_to".to_string(),
            },
        )
        .unwrap_err();
        assert!(self_error.contains("自身"));
        let invalid_type_error = create_document_relation_at(
            &path,
            &CreateDocumentRelationInput {
                from_document_id: sequel.id.clone(),
                to_document_id: origin.id.clone(),
                relation_type: "unknown".to_string(),
            },
        )
        .unwrap_err();
        assert!(invalid_type_error.contains("类型无效"));
        let duplicate_error = create_document_relation_at(
            &path,
            &CreateDocumentRelationInput {
                from_document_id: origin.id.clone(),
                to_document_id: related.id.clone(),
                relation_type: "related_to".to_string(),
            },
        )
        .unwrap_err();
        assert!(duplicate_error.contains("已经存在"));

        apply_manual_title_at(
            &path,
            &ApplyManualTitleInput {
                document_id: sequel.id.clone(),
                title: "改名后的续篇".to_string(),
            },
        )
        .unwrap();
        let folder = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "移动后的目录".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: sequel.id.clone(),
                folder_id: folder.id,
            },
        )
        .unwrap();
        let renamed_relation = list_document_relations_at(&path, &origin.id)
            .unwrap()
            .into_iter()
            .find(|relation| relation.id == sequel_relation.id)
            .unwrap();
        assert_eq!(renamed_relation.related_title, "改名后的续篇");

        trash_document_at(&path, &sequel.id).unwrap();
        let trashed_relation = list_document_relations_at(&path, &origin.id)
            .unwrap()
            .into_iter()
            .find(|relation| relation.id == sequel_relation.id)
            .unwrap();
        assert_eq!(trashed_relation.related_status, "trashed");
        let trashed_target_error = create_document_relation_at(
            &path,
            &CreateDocumentRelationInput {
                from_document_id: derived.id.clone(),
                to_document_id: sequel.id.clone(),
                relation_type: "related_to".to_string(),
            },
        )
        .unwrap_err();
        assert!(trashed_target_error.contains("回收站"));
        restore_trashed_document_at(&path, &sequel.id).unwrap();
        assert_ne!(
            list_document_relations_at(&path, &origin.id)
                .unwrap()
                .into_iter()
                .find(|relation| relation.id == sequel_relation.id)
                .unwrap()
                .related_status,
            "trashed"
        );

        delete_document_relation_at(&path, &derived_relation.id).unwrap();
        assert_eq!(
            list_document_relations_at(&path, &origin.id).unwrap().len(),
            2
        );

        trash_document_at(&path, &related.id).unwrap();
        assert!(list_document_relations_at(&path, &origin.id)
            .unwrap()
            .iter()
            .any(|relation| relation.related_document_id == related.id
                && relation.related_status == "trashed"));
        restore_trashed_document_at(&path, &related.id).unwrap();
        trash_document_at(&path, &related.id).unwrap();
        permanently_delete_trashed_document_at(&path, &related.id).unwrap();
        let remaining = list_document_relations_at(&path, &origin.id).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, sequel_relation.id);
        assert_eq!(remaining[0].related_document_id, sequel.id);

        delete_document_relation_at(&path, &sequel_relation.id).unwrap();
        assert!(list_document_relations_at(&path, &origin.id)
            .unwrap()
            .is_empty());
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn checked_save_rejects_stale_window_and_force_preserves_external_version() {
        let path = test_vault("checked-window-save-conflict");
        let created = create_document_at(&path, "共同起点").unwrap();

        save_document_checked_at(
            &path,
            &SaveDocumentCheckedInput {
                id: created.id.clone(),
                body: "窗口 A 已保存".to_string(),
                expected_body: "共同起点".to_string(),
                force: false,
                passages: Vec::new(),
            },
        )
        .unwrap();

        let conflict = save_document_checked_at(
            &path,
            &SaveDocumentCheckedInput {
                id: created.id.clone(),
                body: "窗口 B 的未保存文字".to_string(),
                expected_body: "共同起点".to_string(),
                force: false,
                passages: Vec::new(),
            },
        )
        .unwrap_err();
        assert!(conflict.starts_with("BODY_CONFLICT:"));
        assert_eq!(
            get_document(&open_database(&path).unwrap(), &created.id)
                .unwrap()
                .body,
            "窗口 A 已保存"
        );

        save_document_checked_at(
            &path,
            &SaveDocumentCheckedInput {
                id: created.id.clone(),
                body: "窗口 B 的未保存文字".to_string(),
                expected_body: "共同起点".to_string(),
                force: true,
                passages: Vec::new(),
            },
        )
        .unwrap();
        assert_eq!(
            get_document(&open_database(&path).unwrap(), &created.id)
                .unwrap()
                .body,
            "窗口 B 的未保存文字"
        );
        assert!(list_revisions_at(&path, &created.id)
            .unwrap()
            .iter()
            .any(|revision| {
                revision.body == "窗口 A 已保存"
                    && revision.reason == "before_window_conflict_overwrite"
            }));

        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn batch_replace_is_atomic_and_preserves_each_previous_body_as_history() {
        let path = test_vault("batch-replace-atomic");
        let first = create_document_at(&path, "第一篇旧正文").unwrap();
        let second = create_document_at(&path, "第二篇旧正文").unwrap();

        let receipt = replace_documents_atomically_at(
            &path,
            &BatchReplaceDocumentsInput {
                documents: vec![
                    BatchReplaceDocumentInput {
                        document_id: first.id.clone(),
                        expected_body: first.body.clone(),
                        new_body: "第一篇新正文".to_string(),
                    },
                    BatchReplaceDocumentInput {
                        document_id: second.id.clone(),
                        expected_body: second.body.clone(),
                        new_body: "第二篇新正文".to_string(),
                    },
                ],
            },
        )
        .unwrap();

        assert_eq!(receipt.document_count, 2);
        let connection = open_database(&path).unwrap();
        assert_eq!(
            get_document(&connection, &first.id).unwrap().body,
            "第一篇新正文"
        );
        assert_eq!(
            get_document(&connection, &second.id).unwrap().body,
            "第二篇新正文"
        );
        assert!(list_revisions_at(&path, &first.id)
            .unwrap()
            .iter()
            .any(|revision| {
                revision.reason == "before_batch_replace" && revision.body == "第一篇旧正文"
            }));
        assert!(list_revisions_at(&path, &second.id)
            .unwrap()
            .iter()
            .any(|revision| {
                revision.reason == "before_batch_replace" && revision.body == "第二篇旧正文"
            }));

        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn batch_replace_rejects_stale_snapshots_without_partial_writes() {
        let path = test_vault("batch-replace-stale");
        let first = create_document_at(&path, "第一篇原文").unwrap();
        let second = create_document_at(&path, "第二篇原文").unwrap();
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: second.id.clone(),
                body: "第二篇来自其他窗口".to_string(),
            },
        )
        .unwrap();

        let error = replace_documents_atomically_at(
            &path,
            &BatchReplaceDocumentsInput {
                documents: vec![
                    BatchReplaceDocumentInput {
                        document_id: first.id.clone(),
                        expected_body: first.body.clone(),
                        new_body: "第一篇不应写入".to_string(),
                    },
                    BatchReplaceDocumentInput {
                        document_id: second.id.clone(),
                        expected_body: second.body.clone(),
                        new_body: "第二篇不应写入".to_string(),
                    },
                ],
            },
        )
        .unwrap_err();

        assert!(error.starts_with("BATCH_REPLACE_CONFLICT:"));
        let connection = open_database(&path).unwrap();
        assert_eq!(
            get_document(&connection, &first.id).unwrap().body,
            first.body
        );
        assert_eq!(
            get_document(&connection, &second.id).unwrap().body,
            "第二篇来自其他窗口"
        );
        assert!(!list_revisions_at(&path, &first.id)
            .unwrap()
            .iter()
            .any(|revision| { revision.reason == "before_batch_replace" }));

        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn batch_replace_rolls_back_earlier_documents_when_a_later_write_fails() {
        let path = test_vault("batch-replace-rollback");
        let first = create_document_at(&path, "第一篇事务原文").unwrap();
        let second = create_document_at(&path, "第二篇事务原文").unwrap();
        let connection = open_database(&path).unwrap();
        connection
            .execute_batch(&format!(
                "CREATE TRIGGER fail_second_batch_replace BEFORE UPDATE OF body ON documents \
                 WHEN NEW.id = '{}' BEGIN SELECT RAISE(ABORT, 'forced batch failure'); END;",
                second.id
            ))
            .unwrap();
        drop(connection);

        let error = replace_documents_atomically_at(
            &path,
            &BatchReplaceDocumentsInput {
                documents: vec![
                    BatchReplaceDocumentInput {
                        document_id: first.id.clone(),
                        expected_body: first.body.clone(),
                        new_body: "第一篇事务新文".to_string(),
                    },
                    BatchReplaceDocumentInput {
                        document_id: second.id.clone(),
                        expected_body: second.body.clone(),
                        new_body: "第二篇事务新文".to_string(),
                    },
                ],
            },
        )
        .unwrap_err();

        assert!(error.contains("无法批量替换正文"));
        let connection = open_database(&path).unwrap();
        assert_eq!(
            get_document(&connection, &first.id).unwrap().body,
            first.body
        );
        assert_eq!(
            get_document(&connection, &second.id).unwrap().body,
            second.body
        );
        assert!(!list_revisions_at(&path, &first.id)
            .unwrap()
            .iter()
            .any(|revision| { revision.reason == "before_batch_replace" }));

        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn four_hundred_document_save_isolation_and_order_survive_reopen() {
        let path = test_vault("four-hundred-document-isolation");
        let started_at = Instant::now();
        let mut created = Vec::with_capacity(400);
        for index in 0..400 {
            let body = format!("规模正文 {index:03}\n\n这是第 {index:03} 篇的独立内容。");
            created.push(create_document_at(&path, &body).expect("scale document should create"));
        }
        let creation_elapsed = started_at.elapsed();

        let target_index = 217;
        let target_id = created[target_index].id.clone();
        let changed_body = "规模正文 217\n\n只允许这一篇发生变化。";
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: target_id.clone(),
                body: changed_body.to_string(),
            },
        )
        .expect("target document should save");

        let reopened = list_documents_at(&path).expect("400 documents should reopen");
        assert_eq!(reopened.len(), 400);
        let bodies_by_id: std::collections::HashMap<_, _> = reopened
            .iter()
            .map(|document| (document.id.as_str(), document.body.as_str()))
            .collect();
        for (index, document) in created.iter().enumerate() {
            let expected = if index == target_index {
                changed_body.to_string()
            } else {
                format!("规模正文 {index:03}\n\n这是第 {index:03} 篇的独立内容。")
            };
            assert_eq!(
                bodies_by_id.get(document.id.as_str()),
                Some(&expected.as_str())
            );
        }

        let connection = open_database(&path).expect("scale database should reopen");
        let revision_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM revisions", [], |row| row.get(0))
            .expect("revision count should be readable");
        let changed_revision_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM revisions WHERE document_id = ?1",
                [&target_id],
                |row| row.get(0),
            )
            .expect("target revision count should be readable");
        assert_eq!(revision_count, 1);
        assert_eq!(changed_revision_count, 1);
        drop(connection);

        let expected_order: Vec<_> = created
            .iter()
            .rev()
            .map(|document| document.id.clone())
            .collect();
        let reorder_started_at = Instant::now();
        let receipt = reorder_documents_at(
            &path,
            &ReorderDocumentsInput {
                folder_id: "inbox".to_string(),
                ordered_document_ids: expected_order.clone(),
            },
        )
        .expect("400-document reorder should succeed");
        let reorder_elapsed = reorder_started_at.elapsed();
        assert_eq!(receipt.document_count, 400);

        let connection = open_database(&path).expect("reordered database should reopen");
        let reopened_order = {
            let mut statement = connection
                .prepare(
                    "SELECT id FROM documents WHERE folder_id = 'inbox' AND status != 'trashed' ORDER BY sequence, id",
                )
                .expect("reopened order query should prepare");
            statement
                .query_map([], |row| row.get::<_, String>(0))
                .expect("reopened order query should run")
                .collect::<Result<Vec<_>, _>>()
                .expect("reopened order should parse")
        };
        assert_eq!(reopened_order, expected_order);
        println!(
            "400-document storage baseline: create={} ms, reorder={} ms",
            creation_elapsed.as_millis(),
            reorder_elapsed.as_millis()
        );
        drop(connection);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn saves_and_reopens_document_view_state() {
        let path = test_vault("view-state");
        let created = create_document_at(&path, "需要记住编辑位置的正文")
            .expect("document should be created");
        let saved = save_document_view_state_at(
            &path,
            &SaveDocumentViewStateInput {
                document_id: created.id.clone(),
                anchor: 4,
                head: 9,
                scroll_top: 128.5,
            },
        )
        .expect("view state should be saved");
        assert_eq!(saved.anchor, 4);
        assert_eq!(saved.head, 9);

        let reopened = list_documents_at(&path).expect("document listing should succeed");
        assert_eq!(reopened[0].view_state.document_id, created.id);
        assert_eq!(reopened[0].view_state.anchor, 4);
        assert_eq!(reopened[0].view_state.head, 9);
        assert_eq!(reopened[0].view_state.scroll_top, 128.5);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn rejects_invalid_document_view_state() {
        let path = test_vault("invalid-view-state");
        let created = create_document_at(&path, "正文").expect("document should be created");
        let error = save_document_view_state_at(
            &path,
            &SaveDocumentViewStateInput {
                document_id: created.id,
                anchor: -1,
                head: 0,
                scroll_top: 0.0,
            },
        )
        .expect_err("negative selection should be rejected");
        assert!(error.contains("不能为负数"));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn creates_saves_and_reopens_a_document() {
        let path = test_vault("save");
        let created = create_document_at(&path, "第一行标题\n\n最初正文")
            .expect("document creation should succeed");
        assert_eq!(created.title, "无标题 1");
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "第一行标题\n\n保存后的正文".to_string(),
            },
        )
        .expect("document save should succeed");
        let reopened = list_documents_at(&path).expect("document listing should succeed");
        assert_eq!(reopened.len(), 1);
        assert_eq!(reopened[0].id, created.id);
        assert_eq!(reopened[0].body, "第一行标题\n\n保存后的正文");
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn applies_validated_ai_title_with_lightweight_title_history() {
        let path = test_vault("ai-title");
        let created = create_document_at(&path, "临时标题\n\n雨夜列车上的来信")
            .expect("document should create");
        let updated = apply_ai_title_at(
            &path,
            &ApplyAiTitleInput {
                document_id: created.id.clone(),
                title: "雨夜列车的无名来信".to_string(),
            },
        )
        .expect("AI title should apply");
        assert_eq!(updated.title, "雨夜列车的无名来信");
        assert_eq!(updated.body, created.body);
        assert_eq!(updated.title_origin, "ai");
        assert!(!updated.title_locked);
        assert!(!updated.type_locked);

        let revisions = list_revisions_at(&path, &created.id).expect("history should load");
        assert!(revisions.is_empty());
        let title_revisions =
            list_title_revisions_at(&path, &created.id).expect("title history should load");
        assert_eq!(title_revisions.len(), 1);
        assert_eq!(title_revisions[0].reason, "before_ai_title");
        assert_eq!(title_revisions[0].title, created.title);

        let connection = open_database(&path).expect("database should reopen");
        let title_origin: String = connection
            .query_row(
                "SELECT title_origin FROM documents WHERE id = ?1",
                [&created.id],
                |row| row.get(0),
            )
            .expect("title origin should be readable");
        assert_eq!(title_origin, "ai");
        drop(connection);

        assert!(apply_ai_title_at(
            &path,
            &ApplyAiTitleInput {
                document_id: created.id,
                title: "超".repeat(41),
            },
        )
        .is_err());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn applies_manual_title_as_locked_with_lightweight_title_history() {
        let path = test_vault("manual-title");
        let created =
            create_document_at(&path, "临时标题\n\n正文").expect("document should create");
        let updated = apply_manual_title_at(
            &path,
            &ApplyManualTitleInput {
                document_id: created.id.clone(),
                title: "人工确定的标题".to_string(),
            },
        )
        .expect("manual title should apply");
        assert_eq!(updated.title, "人工确定的标题");
        assert_eq!(updated.body, created.body);
        assert_eq!(updated.title_origin, "manual");
        assert!(updated.title_locked);
        assert!(!updated.type_locked);

        let revisions = list_revisions_at(&path, &created.id).expect("history should load");
        assert!(revisions.is_empty());
        let title_revisions =
            list_title_revisions_at(&path, &created.id).expect("title history should load");
        assert_eq!(title_revisions.len(), 1);
        assert_eq!(title_revisions[0].reason, "before_manual_title");
        assert_eq!(title_revisions[0].title, created.title);

        let connection = open_database(&path).expect("database should reopen");
        let (origin, locked): (String, bool) = connection
            .query_row(
                "SELECT title_origin, title_locked FROM documents WHERE id = ?1",
                [&created.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("manual title metadata should be readable");
        assert_eq!(origin, "manual");
        assert!(locked);
        drop(connection);

        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn deselecting_ai_tags_keeps_existing_ai_tags() {
        let path = test_vault("organization-additive-tags");
        let created = create_document_at(&path, "正文").unwrap();
        for tags in [
            vec!["已有AI标签".to_string()],
            vec![],
            vec!["本次选中".to_string()],
        ] {
            let preparation = prepare_ai_organization_at(&path, &created.id).unwrap();
            apply_ai_organization_at(
                &path,
                &ApplyAiOrganizationInput {
                    document_id: created.id.clone(),
                    expected_updated_at: preparation.document.updated_at,
                    expected_snapshot_token: preparation.snapshot_token,
                    document_type: None,
                    series_name: None,
                    tags,
                    ai_job_id: None,
                    force: false,
                },
            )
            .unwrap();
        }
        let connection = open_database(&path).unwrap();
        let document = get_document(&connection, &created.id).unwrap();
        assert_eq!(document.tags.len(), 2);
        assert!(document.tags.contains(&"已有AI标签".to_string()));
        assert!(document.tags.contains(&"本次选中".to_string()));
        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn persists_manual_organization_and_ai_respects_every_lock() {
        let path = test_vault("organization-locks");
        let created =
            create_document_at(&path, "雨夜列车\n\n正文").expect("document should create");
        let manual = update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: created.id.clone(),
                document_type: "独立原创故事".to_string(),
                type_locked: true,
                series_name: "午夜车站".to_string(),
                series_locked: true,
                tags: vec![
                    "列车".to_string(),
                    "魔兽世界".to_string(),
                    "#列车".to_string(),
                ],
            },
        )
        .expect("manual organization should save");
        assert_eq!(manual.kind, "独立原创故事");
        assert!(manual.type_locked);
        assert_eq!(manual.series_name, "午夜车站");
        assert!(manual.series_locked);
        assert_eq!(manual.tags, vec!["列车", "魔兽世界"]);
        assert_eq!(manual.status, "organized");
        let preparation = prepare_ai_organization_at(&path, &created.id)
            .expect("AI organization snapshot should prepare");

        let ai = apply_ai_organization_at(
            &path,
            &ApplyAiOrganizationInput {
                document_id: created.id.clone(),
                expected_updated_at: manual.updated_at,
                expected_snapshot_token: preparation.snapshot_token.clone(),
                document_type: Some("资料".to_string()),
                series_name: Some("其他系列".to_string()),
                tags: vec!["悬疑".to_string(), "列车".to_string()],
                ai_job_id: None,
                force: false,
            },
        )
        .expect("AI organization should preserve locks and add unlocked tags");
        assert_eq!(ai.kind, "独立原创故事");
        assert_eq!(ai.series_name, "午夜车站");
        assert_eq!(ai.tags, vec!["列车", "悬疑", "魔兽世界"]);

        let stale = apply_ai_organization_at(
            &path,
            &ApplyAiOrganizationInput {
                document_id: created.id.clone(),
                expected_updated_at: manual.updated_at,
                expected_snapshot_token: preparation.snapshot_token.clone(),
                document_type: Some("资料".to_string()),
                series_name: None,
                tags: vec![],
                ai_job_id: None,
                force: false,
            },
        )
        .expect_err("stale AI organization must not overwrite current metadata");
        assert!(stale.contains("已被修改"));

        let connection = open_database(&path).expect("database should reopen");
        let tag_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM tags", [], |row| row.get(0))
            .expect("canonical tags should be countable");
        let revision_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM organization_revisions WHERE document_id = ?1",
                [&created.id],
                |row| row.get(0),
            )
            .expect("organization revisions should be countable");
        assert_eq!(tag_count, 3);
        assert_eq!(revision_count, 2);
        drop(connection);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn ai_organization_enforces_tag_limit_after_preserving_manual_tags() {
        let path = test_vault("organization-total-tag-limit");
        let created = create_document_at(&path, "标签总量边界").expect("document should create");
        let manual_tags = (0..MAX_DOCUMENT_TAGS)
            .map(|index| format!("人工标签{index}"))
            .collect::<Vec<_>>();
        let manual = update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: created.id.clone(),
                document_type: "资料".to_string(),
                type_locked: false,
                series_name: String::new(),
                series_locked: false,
                tags: manual_tags.clone(),
            },
        )
        .expect("maximum manual tags should save");
        let preparation = prepare_ai_organization_at(&path, &created.id)
            .expect("AI organization snapshot should prepare");
        let error = apply_ai_organization_at(
            &path,
            &ApplyAiOrganizationInput {
                document_id: created.id.clone(),
                expected_updated_at: manual.updated_at,
                expected_snapshot_token: preparation.snapshot_token,
                document_type: None,
                series_name: None,
                tags: vec!["额外 AI 标签".to_string()],
                ai_job_id: None,
                force: false,
            },
        )
        .expect_err("combined manual and AI tags must respect the document limit");
        assert!(error.contains("超过 30 个标签"));
        let unchanged = get_document(&open_database(&path).unwrap(), &created.id)
            .expect("document should remain readable after rollback");
        assert_eq!(unchanged.tags.len(), MAX_DOCUMENT_TAGS);
        assert!(!unchanged.tags.iter().any(|tag| tag == "额外 AI 标签"));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn adding_manual_tags_preserves_unrelated_ai_tags_and_avoids_duplicate_history() {
        let path = test_vault("add-manual-tags");
        let created = create_document_at(&path, "标签测试").expect("document should create");
        let preparation = prepare_ai_organization_at(&path, &created.id).unwrap();
        let organized = apply_ai_organization_at(
            &path,
            &ApplyAiOrganizationInput {
                document_id: created.id.clone(),
                expected_updated_at: created.updated_at,
                expected_snapshot_token: preparation.snapshot_token,
                document_type: Some("资料".to_string()),
                series_name: None,
                tags: vec!["保留的 AI 标签".to_string(), "转为人工".to_string()],
                ai_job_id: None,
                force: false,
            },
        )
        .unwrap();
        let updated = add_manual_tags_at(
            &path,
            &AddManualTagsInput {
                document_id: created.id.clone(),
                tags: vec!["转为人工".to_string(), "新标签".to_string()],
            },
        )
        .unwrap();
        assert_eq!(updated.kind, organized.kind);
        assert_eq!(updated.tags, vec!["保留的 AI 标签", "新标签", "转为人工"]);

        let connection = open_database(&path).unwrap();
        let relationships: Vec<(String, String, bool)> = {
            let mut statement = connection
                .prepare(
                    "SELECT t.name, dt.source, dt.locked FROM document_tags dt \
                     JOIN tags t ON t.id = dt.tag_id WHERE dt.document_id = ?1 ORDER BY t.name",
                )
                .unwrap();
            statement
                .query_map([&created.id], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        assert!(relationships.contains(&("保留的 AI 标签".to_string(), "ai".to_string(), false)));
        assert!(relationships.contains(&("转为人工".to_string(), "manual".to_string(), true)));
        drop(connection);

        let history_count = list_organization_revisions_at(&path, &created.id)
            .unwrap()
            .len();
        add_manual_tags_at(
            &path,
            &AddManualTagsInput {
                document_id: created.id.clone(),
                tags: vec!["新标签".to_string(), "转为人工".to_string()],
            },
        )
        .unwrap();
        assert_eq!(
            list_organization_revisions_at(&path, &created.id)
                .unwrap()
                .len(),
            history_count
        );
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn ai_organization_snapshot_rejects_same_timestamp_body_and_metadata_changes() {
        let path = test_vault("organization-snapshot-race");
        let created = create_document_at(&path, "最初正文").expect("document should create");
        let preparation = prepare_ai_organization_at(&path, &created.id)
            .expect("AI organization snapshot should prepare");
        assert_eq!(preparation.document.body, "最初正文");

        let connection = open_database(&path).expect("database should reopen");
        connection
            .execute(
                "UPDATE documents SET body = '模型运行期间输入的新正文', content_hash = ?1, \
                    document_type = '资料', updated_at = ?2 WHERE id = ?3",
                params![
                    content_hash("模型运行期间输入的新正文"),
                    created.updated_at,
                    created.id
                ],
            )
            .expect("same-timestamp concurrent edit should be simulated");
        drop(connection);

        let error = apply_ai_organization_at(
            &path,
            &ApplyAiOrganizationInput {
                document_id: created.id.clone(),
                expected_updated_at: created.updated_at,
                expected_snapshot_token: preparation.snapshot_token.clone(),
                document_type: Some("续作".to_string()),
                series_name: Some("旧候选系列".to_string()),
                tags: vec!["旧候选标签".to_string()],
                ai_job_id: None,
                force: false,
            },
        )
        .expect_err("snapshot token must catch changes even when updated_at collides");
        assert!(error.contains("正文或整理信息"));
        let forced = apply_ai_organization_at(
            &path,
            &ApplyAiOrganizationInput {
                document_id: created.id.clone(),
                expected_updated_at: created.updated_at,
                expected_snapshot_token: preparation.snapshot_token,
                document_type: Some("续作".to_string()),
                series_name: Some("强制系列".to_string()),
                tags: vec!["强制标签".to_string()],
                ai_job_id: None,
                force: true,
            },
        )
        .expect("explicit force should apply metadata without overwriting body");
        assert_eq!(forced.body, "模型运行期间输入的新正文");
        assert_eq!(forced.kind, "续作");
        assert_eq!(forced.tags, vec!["强制标签"]);
        let current = get_document(&open_database(&path).unwrap(), &created.id).unwrap();
        assert_eq!(current.body, "模型运行期间输入的新正文");
        assert_eq!(current.kind, "续作");
        assert_eq!(current.tags, vec!["强制标签"]);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn queued_organization_and_polish_apply_document_and_job_state_atomically() {
        let path = test_vault("queued-ai-application");
        let created = create_document_at(&path, "列车穿过雨夜。").unwrap();
        let preparation = prepare_ai_organization_at(&path, &created.id).unwrap();
        let organization_batch = Uuid::now_v7().to_string();
        let organization_job = Uuid::now_v7().to_string();
        let timestamp = now_millis().unwrap();
        let connection = open_database(&path).unwrap();
        connection
            .execute(
                "INSERT INTO ai_job_batches (id, source, created_at) VALUES (?1, 'manual', ?2)",
                params![organization_batch, timestamp],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO ai_jobs (id, batch_id, document_id, document_rank, task_rank, kind, \
                 status, provider, model, options_json, source_content_hash, source_updated_at, \
                 source_title, result_json, attempt_count, created_at, started_at, finished_at) \
                 VALUES (?1, ?2, ?3, 0, 2, 'organization', 'awaiting_review', 'ollama', \
                 'tags:4b', '{}', ?4, ?5, ?6, '{}', 1, ?7, ?7, ?7)",
                params![
                    organization_job,
                    organization_batch,
                    created.id,
                    content_hash(&created.body),
                    created.updated_at,
                    created.title,
                    timestamp
                ],
            )
            .unwrap();
        drop(connection);

        let organized = apply_ai_organization_at(
            &path,
            &ApplyAiOrganizationInput {
                document_id: created.id.clone(),
                expected_updated_at: created.updated_at,
                expected_snapshot_token: preparation.snapshot_token,
                document_type: Some("灵感碎片".to_string()),
                series_name: None,
                tags: vec!["列车".to_string(), "雨夜".to_string()],
                ai_job_id: Some(organization_job.clone()),
                force: false,
            },
        )
        .unwrap();
        let connection = open_database(&path).unwrap();
        let organization_status: String = connection
            .query_row(
                "SELECT status FROM ai_jobs WHERE id = ?1",
                [&organization_job],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(organization_status, "applied");
        assert_eq!(organized.tags, vec!["列车", "雨夜"]);
        drop(connection);

        let polish_batch = Uuid::now_v7().to_string();
        let polish_job = Uuid::now_v7().to_string();
        let connection = open_database(&path).unwrap();
        connection
            .execute(
                "INSERT INTO ai_job_batches (id, source, created_at) VALUES (?1, 'manual', ?2)",
                params![polish_batch, timestamp + 1],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO ai_jobs (id, batch_id, document_id, document_rank, task_rank, kind, \
                 status, provider, model, options_json, result_json, attempt_count, created_at) \
                 VALUES (?1, ?2, ?3, 0, 1, 'polish', 'running', 'ollama', \
                 'polish:9b', '{}', NULL, 1, ?4)",
                params![polish_job, polish_batch, created.id, timestamp + 1],
            )
            .unwrap();
        drop(connection);
        let candidate_id = Uuid::now_v7().to_string();
        let saved_candidate = save_polish_candidate_at(
            &path,
            &SavePolishCandidateInput {
                id: candidate_id.clone(),
                document_id: created.id.clone(),
                original_body: organized.body.clone(),
                original_text: organized.body.clone(),
                revised_text: "列车驶过雨夜。".to_string(),
                selection_start: 0,
                selection_end: organized.body.encode_utf16().count() as i64,
                summary: "调整动词".to_string(),
                confidence: 0.9,
                provider: "ollama".to_string(),
                model: "polish:9b".to_string(),
                polish_strength: "light".to_string(),
                elapsed_ms: 100,
                ai_job_id: Some(polish_job.clone()),
                ai_job_attempt_count: Some(1),
            },
        )
        .unwrap();
        assert_eq!(
            saved_candidate.ai_job_id.as_deref(),
            Some(polish_job.as_str())
        );
        let connection = open_database(&path).unwrap();
        connection
            .execute(
                "UPDATE ai_jobs SET status = 'awaiting_review', result_json = '{}' WHERE id = ?1",
                [&polish_job],
            )
            .unwrap();
        drop(connection);
        let polished = apply_ai_polish_at(
            &path,
            &ApplyAiPolishInput {
                document_id: created.id.clone(),
                expected_body: organized.body,
                new_body: "列车驶过雨夜。".to_string(),
                candidate_id: Some(candidate_id),
                ai_job_id: Some(polish_job.clone()),
            },
        )
        .unwrap();
        let connection = open_database(&path).unwrap();
        let polish_status: String = connection
            .query_row(
                "SELECT status FROM ai_jobs WHERE id = ?1",
                [&polish_job],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(polish_status, "applied");
        assert_eq!(polished.body, "列车驶过雨夜。");
        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn acknowledges_zero_change_polish_without_writing_body_history() {
        let path = test_vault("zero-change-queue-polish");
        let created = create_document_at(&path, "正文无需修改。").unwrap();
        let batch_id = Uuid::now_v7().to_string();
        let job_id = Uuid::now_v7().to_string();
        let candidate_id = Uuid::now_v7().to_string();
        let timestamp = now_millis().unwrap();
        let connection = open_database(&path).unwrap();
        connection
            .execute(
                "INSERT INTO ai_job_batches (id, source, created_at) VALUES (?1, 'manual', ?2)",
                params![batch_id, timestamp],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO ai_jobs (id, batch_id, document_id, document_rank, task_rank, kind, \
                 status, provider, model, options_json, result_json, attempt_count, created_at) \
                 VALUES (?1, ?2, ?3, 0, 0, 'polish', 'running', 'ollama', \
                 'polish:9b', '{}', NULL, 1, ?4)",
                params![job_id, batch_id, created.id, timestamp],
            )
            .unwrap();
        drop(connection);
        save_polish_candidate_at(
            &path,
            &SavePolishCandidateInput {
                id: candidate_id.clone(),
                document_id: created.id.clone(),
                original_body: created.body.clone(),
                original_text: created.body.clone(),
                revised_text: created.body.clone(),
                selection_start: 0,
                selection_end: created.body.encode_utf16().count() as i64,
                summary: "无需修改".to_string(),
                confidence: 0.95,
                provider: "ollama".to_string(),
                model: "polish:9b".to_string(),
                polish_strength: "light".to_string(),
                elapsed_ms: 80,
                ai_job_id: Some(job_id.clone()),
                ai_job_attempt_count: Some(1),
            },
        )
        .unwrap();
        let connection = open_database(&path).unwrap();
        connection
            .execute(
                "UPDATE ai_jobs SET status = 'awaiting_review', result_json = '{}' WHERE id = ?1",
                [&job_id],
            )
            .unwrap();
        drop(connection);

        let acknowledged = acknowledge_polish_candidate_at(
            &path,
            &AcknowledgePolishCandidateInput {
                document_id: created.id.clone(),
                candidate_id: candidate_id.clone(),
                ai_job_id: Some(job_id.clone()),
            },
        )
        .unwrap();
        assert_eq!(acknowledged.body, created.body);
        assert!(list_revisions_at(&path, &created.id).unwrap().is_empty());
        assert_eq!(
            get_polish_candidate_at(&path, &candidate_id)
                .unwrap()
                .unwrap()
                .status,
            "applied"
        );
        let connection = open_database(&path).unwrap();
        let job_status: String = connection
            .query_row(
                "SELECT status FROM ai_jobs WHERE id = ?1",
                [&job_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(job_status, "applied");
        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn keeps_what_another_window_saved_unless_it_was_edited_here() {
        let path = test_vault("organization-two-windows");
        let id = create_document_at(&path, "渡口晚班\n\n正文").unwrap().id;
        let input = |kind: &str, series: &str, tags: &[&str]| UpdateManualOrganizationInput {
            document_id: id.clone(),
            document_type: kind.to_string(),
            type_locked: false,
            series_name: series.to_string(),
            series_locked: false,
            tags: tags.iter().map(|tag| tag.to_string()).collect(),
        };
        let base = input("未分类", "", &["渡口", "夜班"]);
        update_manual_organization_at(&path, &base).unwrap();
        // The other window adds 船工, drops 夜班 and names a series; this one still shows the older labels.
        edit_manual_organization_at(&path, &input("未分类", "末班船", &["渡口", "船工"]), Some(&base)).unwrap();
        let saved =
            edit_manual_organization_at(&path, &input("资料", "", &["夜班", "采写"]), Some(&base)).unwrap();
        assert_eq!(saved.kind, "资料");
        assert_eq!(saved.series_name, "末班船");
        assert_eq!(saved.tags.iter().collect::<HashSet<_>>(), HashSet::from([&"船工".to_string(), &"采写".to_string()]));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn restores_independent_organization_history() {
        let path = test_vault("organization-history");
        let created = create_document_at(&path, "车站来信\n\n正文").unwrap();
        let first = update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: created.id.clone(),
                document_type: "独立原创故事".to_string(),
                type_locked: true,
                series_name: "午夜列车".to_string(),
                series_locked: true,
                tags: vec!["列车".to_string(), "来信".to_string()],
            },
        )
        .unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: created.id.clone(),
                document_type: "资料".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["参考".to_string()],
            },
        )
        .unwrap();
        let revisions = list_organization_revisions_at(&path, &created.id).unwrap();
        let previous = revisions
            .iter()
            .find(|revision| revision.document_type == "独立原创故事")
            .unwrap();
        let restored = restore_organization_revision_at(&path, &created.id, &previous.id).unwrap();
        assert_eq!(restored.kind, first.kind);
        assert_eq!(restored.series_name, first.series_name);
        assert_eq!(restored.tags, first.tags);
        assert!(restored.type_locked && restored.series_locked);
        let after = list_organization_revisions_at(&path, &created.id).unwrap();
        assert!(after
            .iter()
            .any(|revision| revision.reason == "before_organization_restore"));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn merges_tags_with_aliases_and_can_undo_without_losing_links() {
        let path = test_vault("tag-merge-undo");
        let first = create_document_at(&path, "第一篇\n\n正文").unwrap();
        let second = create_document_at(&path, "第二篇\n\n正文").unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: first.id.clone(),
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["火车".to_string()],
            },
        )
        .unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: second.id.clone(),
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["火车".to_string(), "列车".to_string()],
            },
        )
        .unwrap();
        let before = list_tags_at(&path).unwrap();
        let source = before.iter().find(|tag| tag.name == "火车").unwrap();
        let target = before.iter().find(|tag| tag.name == "列车").unwrap();
        let collection = create_collection_at(
            &path,
            &CreateCollectionInput {
                name: "火车想法".to_string(),
                source_kind: "tag".to_string(),
                source_value: "火车".to_string(),
                ordered_document_ids: vec![second.id.clone(), first.id.clone()],
            },
        )
        .unwrap();
        let merged = merge_tags_at(
            &path,
            &MergeTagsInput {
                source_tag_id: source.id.clone(),
                target_tag_id: target.id.clone(),
            },
        )
        .unwrap();
        assert_eq!(merged.affected_document_count, 2);
        let tags = list_tags_at(&path).unwrap();
        let canonical = tags.iter().find(|tag| tag.name == "列车").unwrap();
        assert_eq!(canonical.document_count, 2);
        assert!(canonical.aliases.contains(&"火车".to_string()));
        let merged_collection = list_collections_at(&path).unwrap().remove(0);
        assert_eq!(merged_collection.id, collection.id);
        assert_eq!(merged_collection.source_label, "列车");
        assert!(merged_collection.source_available);
        assert_eq!(
            get_document(&open_database(&path).unwrap(), &first.id)
                .unwrap()
                .tags,
            vec!["列车"]
        );

        let undone = undo_tag_merge_at(&path, &merged.id).unwrap();
        assert_eq!(undone.status, "undone");
        let restored_collection = list_collections_at(&path).unwrap().remove(0);
        assert_eq!(restored_collection.source_label, "火车");
        assert_eq!(
            restored_collection.ordered_document_ids,
            vec![second.id.clone(), first.id.clone()]
        );
        let connection = open_database(&path).unwrap();
        assert_eq!(
            get_document(&connection, &first.id).unwrap().tags,
            vec!["火车"]
        );
        assert_eq!(
            get_document(&connection, &second.id).unwrap().tags,
            vec!["列车", "火车"]
        );
        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn tag_merge_preserves_trashed_status_and_undo_restores_links_without_resurrection() {
        let path = test_vault("tag-merge-trash-status");
        let trashed_document = create_document_at(&path, "回收站标签融合").unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: trashed_document.id.clone(),
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["火车".to_string()],
            },
        )
        .unwrap();
        let target_document = create_document_at(&path, "目标标签文档").unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: target_document.id,
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["列车".to_string()],
            },
        )
        .unwrap();
        let tags = list_tags_at(&path).unwrap();
        let source = tags.iter().find(|tag| tag.name == "火车").unwrap();
        let target = tags.iter().find(|tag| tag.name == "列车").unwrap();
        trash_document_at(&path, &trashed_document.id).unwrap();

        let merged = merge_tags_at(
            &path,
            &MergeTagsInput {
                source_tag_id: source.id.clone(),
                target_tag_id: target.id.clone(),
            },
        )
        .unwrap();
        let connection = open_database(&path).unwrap();
        let after_merge = get_document(&connection, &trashed_document.id).unwrap();
        assert_eq!(after_merge.status, "trashed");
        assert_eq!(after_merge.tags, vec!["列车"]);
        drop(connection);
        assert!(list_documents_at(&path)
            .unwrap()
            .iter()
            .all(|document| document.id != trashed_document.id));

        undo_tag_merge_at(&path, &merged.id).unwrap();
        let connection = open_database(&path).unwrap();
        let after_undo = get_document(&connection, &trashed_document.id).unwrap();
        assert_eq!(after_undo.status, "trashed");
        assert_eq!(after_undo.tags, vec!["火车"]);
        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn tag_merge_undo_rejects_historical_alias_reassigned_to_third_tag() {
        let path = test_vault("tag-merge-alias-third-owner");
        let document = create_document_at(&path, "历史别名占用").unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: document.id.clone(),
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["火车".to_string(), "列车".to_string()],
            },
        )
        .unwrap();
        let third_document = create_document_at(&path, "第三标签").unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: third_document.id,
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["交通".to_string()],
            },
        )
        .unwrap();
        let tags = list_tags_at(&path).unwrap();
        let source = tags.iter().find(|tag| tag.name == "火车").unwrap();
        let target = tags.iter().find(|tag| tag.name == "列车").unwrap();
        let third = tags.iter().find(|tag| tag.name == "交通").unwrap();
        add_tag_alias_at(
            &path,
            &UpdateTagAliasInput {
                tag_id: source.id.clone(),
                alias: "鉄道".to_string(),
            },
        )
        .unwrap();
        let merged = merge_tags_at(
            &path,
            &MergeTagsInput {
                source_tag_id: source.id.clone(),
                target_tag_id: target.id.clone(),
            },
        )
        .unwrap();
        remove_tag_alias_at(
            &path,
            &UpdateTagAliasInput {
                tag_id: target.id.clone(),
                alias: "鉄道".to_string(),
            },
        )
        .unwrap();
        add_tag_alias_at(
            &path,
            &UpdateTagAliasInput {
                tag_id: third.id.clone(),
                alias: "鉄道".to_string(),
            },
        )
        .unwrap();

        let error = undo_tag_merge_at(&path, &merged.id)
            .expect_err("third-party alias ownership must block undo");
        assert!(error.contains("修改或占用"));
        let after = list_tags_at(&path).unwrap();
        assert!(after
            .iter()
            .find(|tag| tag.id == third.id)
            .unwrap()
            .aliases
            .contains(&"鉄道".to_string()));
        assert!(after.iter().all(|tag| tag.id != source.id));
        assert_eq!(
            get_document(&open_database(&path).unwrap(), &document.id)
                .unwrap()
                .tags,
            vec!["列车"]
        );
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn tag_merge_undo_rejects_source_name_alias_reassigned_to_third_tag() {
        let path = test_vault("tag-merge-source-name-third-owner");
        let document = create_document_at(&path, "旧规范名占用").unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: document.id,
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["火车".to_string(), "列车".to_string()],
            },
        )
        .unwrap();
        let third_document = create_document_at(&path, "第三规范标签").unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: third_document.id,
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["交通".to_string()],
            },
        )
        .unwrap();
        let tags = list_tags_at(&path).unwrap();
        let source = tags.iter().find(|tag| tag.name == "火车").unwrap();
        let target = tags.iter().find(|tag| tag.name == "列车").unwrap();
        let third = tags.iter().find(|tag| tag.name == "交通").unwrap();
        let merged = merge_tags_at(
            &path,
            &MergeTagsInput {
                source_tag_id: source.id.clone(),
                target_tag_id: target.id.clone(),
            },
        )
        .unwrap();
        remove_tag_alias_at(
            &path,
            &UpdateTagAliasInput {
                tag_id: target.id.clone(),
                alias: "火车".to_string(),
            },
        )
        .unwrap();
        add_tag_alias_at(
            &path,
            &UpdateTagAliasInput {
                tag_id: third.id.clone(),
                alias: "火车".to_string(),
            },
        )
        .unwrap();

        let error = undo_tag_merge_at(&path, &merged.id)
            .expect_err("source-name alias ownership must block undo");
        assert!(error.contains("旧规范名称"));
        let after = list_tags_at(&path).unwrap();
        assert!(after
            .iter()
            .find(|tag| tag.id == third.id)
            .unwrap()
            .aliases
            .contains(&"火车".to_string()));
        assert!(after.iter().all(|tag| tag.id != source.id));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn tag_merge_undo_rejects_source_name_alias_recreated_on_the_same_target() {
        let path = test_vault("tag-merge-source-name-recreated");
        let document = create_document_at(&path, "旧规范名重建").unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: document.id,
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["火车".to_string(), "列车".to_string()],
            },
        )
        .unwrap();
        let tags = list_tags_at(&path).unwrap();
        let source = tags.iter().find(|tag| tag.name == "火车").unwrap();
        let target = tags.iter().find(|tag| tag.name == "列车").unwrap();
        let merged = merge_tags_at(
            &path,
            &MergeTagsInput {
                source_tag_id: source.id.clone(),
                target_tag_id: target.id.clone(),
            },
        )
        .unwrap();
        let original_alias_id: String = open_database(&path)
            .unwrap()
            .query_row(
                "SELECT id FROM tag_aliases WHERE normalized_alias = '火车'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        remove_tag_alias_at(
            &path,
            &UpdateTagAliasInput {
                tag_id: target.id.clone(),
                alias: "火车".to_string(),
            },
        )
        .unwrap();
        add_tag_alias_at(
            &path,
            &UpdateTagAliasInput {
                tag_id: target.id.clone(),
                alias: "火车".to_string(),
            },
        )
        .unwrap();
        let recreated_alias_id: String = open_database(&path)
            .unwrap()
            .query_row(
                "SELECT id FROM tag_aliases WHERE normalized_alias = '火车'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_ne!(recreated_alias_id, original_alias_id);

        let error = undo_tag_merge_at(&path, &merged.id)
            .expect_err("recreated source-name alias must block undo");
        assert!(error.contains("旧规范名称"));
        let remaining_alias_id: String = open_database(&path)
            .unwrap()
            .query_row(
                "SELECT id FROM tag_aliases WHERE normalized_alias = '火车'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining_alias_id, recreated_alias_id);
        assert!(list_tags_at(&path)
            .unwrap()
            .iter()
            .all(|tag| tag.id != source.id));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn renames_canonical_tag_and_maintains_resolvable_aliases() {
        let path = test_vault("tag-rename-aliases");
        let document = create_document_at(&path, "铁道随想\n\n正文").unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: document.id.clone(),
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["火车".to_string()],
            },
        )
        .unwrap();
        let original = list_tags_at(&path)
            .unwrap()
            .into_iter()
            .find(|tag| tag.name == "火车")
            .unwrap();
        let collection = create_collection_at(
            &path,
            &CreateCollectionInput {
                name: "铁路想法".to_string(),
                source_kind: "tag".to_string(),
                source_value: "火车".to_string(),
                ordered_document_ids: vec![document.id.clone()],
            },
        )
        .unwrap();

        let renamed = rename_tag_at(
            &path,
            &RenameTagInput {
                tag_id: original.id.clone(),
                name: "列车".to_string(),
            },
        )
        .unwrap();
        assert_eq!(renamed.name, "列车");
        assert_eq!(renamed.aliases, vec!["火车"]);
        let renamed_collection = list_collections_at(&path).unwrap().remove(0);
        assert_eq!(renamed_collection.id, collection.id);
        assert_eq!(renamed_collection.source_label, "列车");
        assert!(renamed_collection.source_available);
        assert_eq!(
            get_document(&open_database(&path).unwrap(), &document.id)
                .unwrap()
                .tags,
            vec!["列车"]
        );

        let with_alias = add_tag_alias_at(
            &path,
            &UpdateTagAliasInput {
                tag_id: original.id.clone(),
                alias: "鉄道".to_string(),
            },
        )
        .unwrap();
        assert!(with_alias.aliases.contains(&"鉄道".to_string()));
        let resolved = update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: document.id.clone(),
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["鉄道".to_string(), "火车".to_string()],
            },
        )
        .unwrap();
        assert_eq!(resolved.tags, vec!["列车"]);

        let without_alias = remove_tag_alias_at(
            &path,
            &UpdateTagAliasInput {
                tag_id: original.id,
                alias: "鉄道".to_string(),
            },
        )
        .unwrap();
        assert_eq!(without_alias.aliases, vec!["火车"]);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn rejects_tag_name_and_alias_collisions_without_partial_changes() {
        let path = test_vault("tag-maintenance-collisions");
        let document = create_document_at(&path, "标签冲突测试").unwrap();
        update_manual_organization_at(
            &path,
            &UpdateManualOrganizationInput {
                document_id: document.id,
                document_type: "灵感碎片".to_string(),
                type_locked: false,
                series_name: "".to_string(),
                series_locked: false,
                tags: vec!["火车".to_string(), "列车".to_string()],
            },
        )
        .unwrap();
        let tags = list_tags_at(&path).unwrap();
        let source = tags.iter().find(|tag| tag.name == "火车").unwrap();
        let target = tags.iter().find(|tag| tag.name == "列车").unwrap();
        let rename_error = rename_tag_at(
            &path,
            &RenameTagInput {
                tag_id: source.id.clone(),
                name: "列车".to_string(),
            },
        )
        .unwrap_err();
        assert!(rename_error.contains("标签融合"));
        let alias_error = add_tag_alias_at(
            &path,
            &UpdateTagAliasInput {
                tag_id: source.id.clone(),
                alias: "列车".to_string(),
            },
        )
        .unwrap_err();
        assert!(alias_error.contains("标签融合"));
        let unchanged = list_tags_at(&path).unwrap();
        assert!(unchanged
            .iter()
            .any(|tag| tag.id == source.id && tag.name == "火车" && tag.aliases.is_empty()));
        assert!(unchanged
            .iter()
            .any(|tag| tag.id == target.id && tag.name == "列车"));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn restores_title_history_without_touching_body_and_snapshots_current_title() {
        let path = test_vault("restore-title");
        let created =
            create_document_at(&path, "最初标题\n\n正文保持不变").expect("document should create");
        let renamed = apply_manual_title_at(
            &path,
            &ApplyManualTitleInput {
                document_id: created.id.clone(),
                title: "后来标题".to_string(),
            },
        )
        .expect("manual title should apply");
        let first_revision = list_title_revisions_at(&path, &created.id)
            .expect("title history should load")
            .remove(0);
        let restored = restore_title_revision_at(
            &path,
            &RestoreTitleRevisionInput {
                document_id: created.id.clone(),
                revision_id: first_revision.id,
            },
        )
        .expect("title history should restore");
        assert_eq!(restored.title, created.title);
        assert_eq!(restored.body, created.body);
        let title_revisions =
            list_title_revisions_at(&path, &created.id).expect("title history should reload");
        assert_eq!(title_revisions.len(), 2);
        assert_eq!(title_revisions[0].reason, "before_title_restore");
        assert_eq!(title_revisions[0].title, renamed.title);
        assert!(list_revisions_at(&path, &created.id)
            .expect("body history should load")
            .is_empty());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn stale_ai_job_attempt_cannot_replace_newer_polish_candidate() {
        let path = test_vault("stale-polish-attempt");
        let created = create_document_at(&path, "代次保护正文").expect("document should create");
        let batch_id = Uuid::now_v7().to_string();
        let job_id = Uuid::now_v7().to_string();
        let timestamp = now_millis().unwrap();
        let connection = open_database(&path).unwrap();
        connection
            .execute(
                "INSERT INTO ai_job_batches (id, source, created_at) VALUES (?1, 'manual', ?2)",
                params![batch_id, timestamp],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO ai_jobs (id, batch_id, document_id, document_rank, task_rank, kind, \
                 status, provider, model, options_json, attempt_count, created_at, started_at) \
                 VALUES (?1, ?2, ?3, 0, 0, 'polish', 'running', 'ollama', 'test', '{}', 2, ?4, ?4)",
                params![job_id, batch_id, created.id, timestamp],
            )
            .unwrap();
        drop(connection);

        let current_id = Uuid::now_v7().to_string();
        let make_input =
            |id: String, attempt_count: i64, revised_text: &str| SavePolishCandidateInput {
                id,
                document_id: created.id.clone(),
                original_body: created.body.clone(),
                original_text: created.body.clone(),
                revised_text: revised_text.to_string(),
                selection_start: 0,
                selection_end: created.body.encode_utf16().count() as i64,
                summary: "代次测试".to_string(),
                confidence: 0.9,
                provider: "ollama".to_string(),
                model: "test".to_string(),
                polish_strength: "light".to_string(),
                elapsed_ms: 1,
                ai_job_id: Some(job_id.clone()),
                ai_job_attempt_count: Some(attempt_count),
            };
        save_polish_candidate_at(&path, &make_input(current_id.clone(), 2, "当前候选"))
            .expect("current attempt should save its candidate");
        let stale_error = save_polish_candidate_at(
            &path,
            &make_input(Uuid::now_v7().to_string(), 1, "迟到候选"),
        )
        .expect_err("stale attempt must not replace the current candidate");
        assert!(stale_error.contains("不匹配"));
        assert_eq!(
            get_pending_polish_candidate_at(&path, &created.id)
                .unwrap()
                .unwrap()
                .id,
            current_id
        );
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn applies_ai_polish_only_to_unchanged_body_with_snapshot() {
        let path = test_vault("ai-polish");
        let created =
            create_document_at(&path, "这句话读起来不太顺畅。").expect("document should create");
        let updated = apply_ai_polish_at(
            &path,
            &ApplyAiPolishInput {
                document_id: created.id.clone(),
                expected_body: created.body.clone(),
                new_body: "这句话读起来更顺畅。".to_string(),
                candidate_id: None,
                ai_job_id: None,
            },
        )
        .expect("polish should apply");
        assert_eq!(updated.body, "这句话读起来更顺畅。");
        assert_eq!(updated.title, created.title);

        let revisions = list_revisions_at(&path, &created.id).expect("history should load");
        assert_eq!(revisions.len(), 1);
        assert_eq!(revisions[0].reason, "before_ai_polish");
        assert_eq!(revisions[0].body, created.body);

        let stale = apply_ai_polish_at(
            &path,
            &ApplyAiPolishInput {
                document_id: created.id,
                expected_body: "旧正文".to_string(),
                new_body: "错误覆盖".to_string(),
                candidate_id: None,
                ai_job_id: None,
            },
        );
        assert!(stale.is_err());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn persists_resumes_and_resolves_polish_candidates_atomically() {
        let path = test_vault("polish-candidate");
        let created =
            create_document_at(&path, "这句话读起来不太顺畅。").expect("document should create");
        let candidate_id = Uuid::now_v7().to_string();
        let candidate = save_polish_candidate_at(
            &path,
            &SavePolishCandidateInput {
                id: candidate_id.clone(),
                document_id: created.id.clone(),
                original_body: created.body.clone(),
                original_text: created.body.clone(),
                revised_text: "这句话读起来更顺畅。".to_string(),
                selection_start: 0,
                selection_end: created.body.encode_utf16().count() as i64,
                summary: "减少重复表达".to_string(),
                confidence: 0.9,
                provider: "ollama".to_string(),
                model: "local-model:8b".to_string(),
                polish_strength: "light".to_string(),
                elapsed_ms: 2500,
                ai_job_id: None,
                ai_job_attempt_count: None,
            },
        )
        .expect("candidate should persist");
        assert_eq!(candidate.status, "pending");
        assert_eq!(candidate.original_body, created.body);

        let resumed = get_pending_polish_candidate_at(&path, &created.id)
            .expect("candidate should load")
            .expect("pending candidate should exist");
        assert_eq!(resumed.id, candidate_id);

        let updated = apply_ai_polish_at(
            &path,
            &ApplyAiPolishInput {
                document_id: created.id.clone(),
                expected_body: created.body.clone(),
                new_body: "这句话读起来更顺畅。".to_string(),
                candidate_id: Some(candidate_id.clone()),
                ai_job_id: None,
            },
        )
        .expect("candidate should apply");
        assert_eq!(updated.body, "这句话读起来更顺畅。");
        assert!(get_pending_polish_candidate_at(&path, &created.id)
            .expect("pending lookup should succeed")
            .is_none());
        let resolved = get_polish_candidate_at(&path, &candidate_id)
            .expect("resolved candidate should load")
            .expect("resolved candidate should exist");
        assert_eq!(resolved.status, "applied");
        assert_eq!(
            resolved.applied_body.as_deref(),
            Some(updated.body.as_str())
        );

        let rejected_id = Uuid::now_v7().to_string();
        save_polish_candidate_at(
            &path,
            &SavePolishCandidateInput {
                id: rejected_id.clone(),
                document_id: created.id.clone(),
                original_body: updated.body.clone(),
                original_text: updated.body.clone(),
                revised_text: "新的建议正文。".to_string(),
                selection_start: 0,
                selection_end: updated.body.encode_utf16().count() as i64,
                summary: "另一份建议".to_string(),
                confidence: 0.8,
                provider: "ollama".to_string(),
                model: "local-model:8b".to_string(),
                polish_strength: "minimal".to_string(),
                elapsed_ms: 1200,
                ai_job_id: None,
                ai_job_attempt_count: None,
            },
        )
        .expect("second candidate should persist");
        assert!(
            discard_polish_candidate_at(&path, &rejected_id).expect("candidate should be rejected")
        );
        assert_eq!(
            get_polish_candidate_at(&path, &rejected_id)
                .expect("rejected candidate should load")
                .expect("rejected candidate should exist")
                .status,
            "rejected"
        );
        assert_eq!(
            get_document(
                &open_database(&path).expect("database should open"),
                &created.id
            )
            .expect("document should load")
            .body,
            updated.body
        );
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn reselects_an_applied_polish_candidate_only_while_body_matches() {
        let path = test_vault("polish-reselect");
        let created =
            create_document_at(&path, "原来的句子不太顺。").expect("document should create");
        let candidate_id = Uuid::now_v7().to_string();
        save_polish_candidate_at(
            &path,
            &SavePolishCandidateInput {
                id: candidate_id.clone(),
                document_id: created.id.clone(),
                original_body: created.body.clone(),
                original_text: created.body.clone(),
                revised_text: "原来的句子更顺。".to_string(),
                selection_start: 0,
                selection_end: created.body.encode_utf16().count() as i64,
                summary: "改善语序".to_string(),
                confidence: 0.9,
                provider: "ollama".to_string(),
                model: "local-model:8b".to_string(),
                polish_strength: "light".to_string(),
                elapsed_ms: 900,
                ai_job_id: None,
                ai_job_attempt_count: None,
            },
        )
        .expect("candidate should persist");
        let first_applied = apply_ai_polish_at(
            &path,
            &ApplyAiPolishInput {
                document_id: created.id.clone(),
                expected_body: created.body.clone(),
                new_body: "原来的句子更顺。".to_string(),
                candidate_id: Some(candidate_id.clone()),
                ai_job_id: None,
            },
        )
        .expect("candidate should apply");
        let latest = get_latest_applied_polish_candidate_at(&path, &created.id)
            .expect("latest applied candidate should load")
            .expect("latest applied candidate should exist");
        assert_eq!(latest.id, candidate_id);
        assert_eq!(
            latest.applied_body.as_deref(),
            Some(first_applied.body.as_str())
        );

        let reapplied = reapply_polish_candidate_at(
            &path,
            &ReapplyPolishCandidateInput {
                candidate_id: candidate_id.clone(),
                new_body: created.body.clone(),
            },
        )
        .expect("all changes should be reversible from the candidate");
        assert_eq!(reapplied.body, created.body);
        let revisions = list_revisions_at(&path, &created.id).expect("history should load");
        assert_eq!(revisions.len(), 2);
        assert_eq!(revisions[0].reason, "before_ai_polish_reselect");
        assert_eq!(revisions[0].body, first_applied.body);

        save_document_at(
            &path,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "用户后来又编辑了正文。".to_string(),
            },
        )
        .expect("later edit should save");
        let stale = reapply_polish_candidate_at(
            &path,
            &ReapplyPolishCandidateInput {
                candidate_id,
                new_body: "不应覆盖后来编辑".to_string(),
            },
        );
        assert!(stale.is_err());
        assert_eq!(
            get_document(
                &open_database(&path).expect("database should open"),
                &created.id
            )
            .expect("document should load")
            .body,
            "用户后来又编辑了正文。"
        );
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn readonly_database_rejects_save_without_changing_persisted_body() {
        let path = test_vault("readonly-save");
        let created = create_document_at(&path, "只读前正文").expect("document should be created");
        let mut connection = open_database(&path).expect("database should open");
        connection
            .execute_batch("PRAGMA query_only = ON;")
            .expect("query-only mode should be enabled");

        let error = save_document_with_connection(
            &mut connection,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "不应写入的正文".to_string(),
            },
            None,
            false,
            &[],
            |_| Ok(()),
        )
        .expect_err("query-only database must reject writes");
        assert!(error.contains("readonly") || error.contains("只读"));
        drop(connection);

        let reopened = list_documents_at(&path).expect("vault should remain readable");
        assert_eq!(reopened[0].body, "只读前正文");
        assert!(list_revisions_at(&path, &created.id)
            .expect("history should remain readable")
            .is_empty());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn locked_database_reports_failure_without_partial_save() {
        let path = test_vault("locked-save");
        let created = create_document_at(&path, "锁定前正文").expect("document should be created");
        let locker = open_database(&path).expect("locking connection should open");
        locker
            .execute_batch("BEGIN IMMEDIATE;")
            .expect("write lock should be acquired");
        let mut contender = open_database(&path).expect("contending connection should open");
        contender
            .busy_timeout(Duration::from_millis(50))
            .expect("short test timeout should be configured");

        let error = save_document_with_connection(
            &mut contender,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "锁冲突期间的正文".to_string(),
            },
            None,
            false,
            &[],
            |_| Ok(()),
        )
        .expect_err("locked database must reject the competing write");
        assert!(error.contains("locked") || error.contains("锁"));
        drop(contender);
        locker
            .execute_batch("ROLLBACK;")
            .expect("write lock should be released");
        drop(locker);

        let reopened = list_documents_at(&path).expect("vault should remain readable");
        assert_eq!(reopened[0].body, "锁定前正文");
        assert!(list_revisions_at(&path, &created.id)
            .expect("history should remain readable")
            .is_empty());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn injected_precommit_failure_rolls_back_body_and_revision() {
        let path = test_vault("precommit-failure");
        let created =
            create_document_at(&path, "提交失败前正文").expect("document should be created");
        let mut connection = open_database(&path).expect("database should open");

        let error = save_document_with_connection(
            &mut connection,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "不应提交的正文".to_string(),
            },
            None,
            false,
            &[],
            |_| Err("模拟磁盘提交失败".to_string()),
        )
        .expect_err("injected commit gate must fail");
        assert_eq!(error, "模拟磁盘提交失败");
        drop(connection);

        let reopened = list_documents_at(&path).expect("vault should remain readable");
        assert_eq!(reopened[0].body, "提交失败前正文");
        assert!(list_revisions_at(&path, &created.id)
            .expect("rolled-back revision must not survive")
            .is_empty());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn crash_writer_subprocess() {
        if std::env::var_os(CRASH_WRITER_ENV).is_none() {
            return;
        }
        let path = PathBuf::from(
            std::env::var_os(CRASH_VAULT_ENV).expect("crash vault path should be provided"),
        );
        let document_id =
            std::env::var(CRASH_DOCUMENT_ENV).expect("crash document id should be provided");
        let mut connection = open_database(&path).expect("crash writer should open database");
        save_document_with_connection(
            &mut connection,
            &SaveDocumentInput {
                id: document_id.clone(),
                body: "异常终止前已提交".to_string(),
            },
            None,
            false,
            &[],
            |_| Ok(()),
        )
        .expect("committed checkpoint should save");

        let transaction = connection
            .transaction()
            .expect("uncommitted transaction should start");
        transaction
            .execute(
                "UPDATE documents SET body = ?1 WHERE id = ?2",
                params!["异常终止时未提交", document_id],
            )
            .expect("uncommitted WAL write should be staged");
        std::process::abort();
    }

    #[test]
    fn recovers_committed_wal_after_writer_process_aborts() {
        let path = test_vault("process-abort");
        let created = create_document_at(&path, "异常终止测试起点")
            .expect("document should be created before crash");
        let status = Command::new(std::env::current_exe().expect("test executable should resolve"))
            .arg("--exact")
            .arg("storage::tests::crash_writer_subprocess")
            .arg("--nocapture")
            .env(CRASH_WRITER_ENV, "1")
            .env(CRASH_VAULT_ENV, &path)
            .env(CRASH_DOCUMENT_ENV, &created.id)
            .status()
            .expect("crash writer subprocess should launch");
        assert!(!status.success(), "crash writer must terminate abnormally");

        let reopened = list_documents_at(&path).expect("vault should recover after process abort");
        assert_eq!(reopened.len(), 1);
        assert_eq!(reopened[0].id, created.id);
        assert_eq!(reopened[0].body, "异常终止前已提交");
        let connection = open_database(&path).expect("recovered database should open");
        let integrity: String = connection
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .expect("integrity check should run");
        assert_eq!(integrity, "ok");
        drop(connection);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn persists_blank_document_creation_with_a_stable_unlocked_title() {
        let path = test_vault("blank");
        let created = create_document_at(&path, " \n\t ").expect("blank draft should persist");
        assert_eq!(created.title, "无标题 1");
        assert_eq!(created.title_origin, "temporary");
        assert!(!created.title_locked);
        assert_eq!(list_documents_at(&path).unwrap()[0].id, created.id);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn saves_periodic_revision_without_snapshotting_every_keystroke() {
        let path = test_vault("periodic-revision");
        let created = create_document_at(&path, "版本一").expect("document should be created");
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "版本二".to_string(),
            },
        )
        .expect("first change should save");
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "版本三".to_string(),
            },
        )
        .expect("second immediate change should save");
        let revisions = list_revisions_at(&path, &created.id).expect("history should load");
        assert_eq!(revisions.len(), 1);
        assert_eq!(revisions[0].reason, "periodic");
        assert_eq!(revisions[0].body, "版本一");
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn restoring_history_snapshots_the_current_document_first() {
        let path = test_vault("restore-revision");
        let created = create_document_at(&path, "原始版本").expect("document should be created");
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "当前版本".to_string(),
            },
        )
        .expect("current version should save");
        let revision = list_revisions_at(&path, &created.id)
            .expect("history should load")
            .remove(0);
        let restored = restore_revision_at(
            &path,
            &RestoreRevisionInput {
                document_id: created.id.clone(),
                revision_id: revision.id,
                expected_body: "当前版本".to_string(),
            },
        )
        .expect("history should restore");
        assert_eq!(restored.body, "原始版本");
        let revisions = list_revisions_at(&path, &created.id).expect("history should reload");
        assert!(revisions
            .iter()
            .any(|entry| entry.reason == "before_restore" && entry.body == "当前版本"));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn history_restore_rejects_a_stale_preview_without_writing() {
        let path = test_vault("restore-revision-stale-preview");
        let created = create_document_at(&path, "历史正文").expect("document should be created");
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "确认差异时的正文".to_string(),
            },
        )
        .expect("previewed body should save");
        let revision = list_revisions_at(&path, &created.id)
            .expect("history should load")
            .into_iter()
            .find(|entry| entry.body == "历史正文")
            .expect("historical revision should exist");
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "其他窗口稍后保存的正文".to_string(),
            },
        )
        .expect("other window body should save");

        let error = restore_revision_at(
            &path,
            &RestoreRevisionInput {
                document_id: created.id.clone(),
                revision_id: revision.id,
                expected_body: "确认差异时的正文".to_string(),
            },
        )
        .expect_err("stale preview must not overwrite a newer body");

        assert!(error.starts_with("HISTORY_RESTORE_CONFLICT:"));
        assert_eq!(
            get_document(
                &open_database(&path).expect("database should open"),
                &created.id
            )
            .expect("document should remain readable")
            .body,
            "其他窗口稍后保存的正文"
        );
        assert!(!list_revisions_at(&path, &created.id)
            .expect("history should remain readable")
            .iter()
            .any(|entry| entry.reason == "before_restore"));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn history_restore_falls_back_to_inbox_when_snapshot_folder_was_deleted() {
        let path = test_vault("restore-deleted-folder-revision");
        let folder = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "即将删除的文件夹".to_string(),
                parent_id: None,
            },
        )
        .expect("folder should be created");
        let created =
            create_document_at(&path, "历史恢复原文").expect("document should be created");
        move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: created.id.clone(),
                folder_id: folder.id.clone(),
            },
        )
        .expect("document should move into folder");
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: created.id.clone(),
                body: "历史恢复当前正文".to_string(),
            },
        )
        .expect("current body should save");
        let revision = list_revisions_at(&path, &created.id)
            .expect("history should load")
            .remove(0);
        delete_folder_at(&path, &folder.id).expect("folder should delete");

        let restored = restore_revision_at(
            &path,
            &RestoreRevisionInput {
                document_id: created.id,
                revision_id: revision.id,
                expected_body: "历史恢复当前正文".to_string(),
            },
        )
        .expect("history should restore through deleted-folder fallback");
        assert_eq!(restored.body, "历史恢复原文");
        assert_eq!(restored.folder_id, "inbox");
        assert_eq!(restored.status, "inbox");
        assert_eq!(restored.title_origin, "manual");
        assert!(restored.title_locked);
        assert!(restored.type_locked);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn trash_hides_document_and_restore_returns_it_to_inbox() {
        let path = test_vault("trash");
        let created = create_document_at(&path, "可恢复文档").expect("document should be created");
        let trashed = trash_document_at(&path, &created.id).expect("document should be trashed");
        assert_eq!(trashed.status, "trashed");
        assert!(list_documents_at(&path)
            .expect("active documents should load")
            .is_empty());
        assert_eq!(
            list_trashed_documents_at(&path)
                .expect("trash should load")
                .len(),
            1
        );
        let restored =
            restore_trashed_document_at(&path, &created.id).expect("document should be restored");
        assert_eq!(restored.status, "inbox");
        assert_eq!(
            list_documents_at(&path)
                .expect("active documents should load")
                .len(),
            1
        );
        assert!(list_trashed_documents_at(&path)
            .expect("trash should load")
            .is_empty());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn automatic_blank_cleanup_rechecks_authoritative_body_atomically() {
        let path = test_vault("trash-blank-guard");
        let nonblank = create_document_at(&path, "另一个窗口已经写入正文")
            .expect("nonblank document should be created");
        assert!(!close_first_draft_for_test(&path, &nonblank.id)
            .expect("stale blank cleanup should be a safe no-op"));
        let unchanged = get_document(&open_database(&path).unwrap(), &nonblank.id)
            .expect("nonblank document should remain readable");
        assert_eq!(unchanged.status, "inbox");
        assert_eq!(unchanged.body, "另一个窗口已经写入正文");
        assert!(list_revisions_at(&path, &nonblank.id)
            .expect("history should remain readable")
            .is_empty());

        let blank =
            create_document_at(&path, "稍后清空").expect("blank candidate should be created");
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: blank.id.clone(),
                body: " \n\t".to_string(),
            },
        )
        .expect("whitespace body should save before close cleanup");
        assert!(close_first_draft_for_test(&path, &blank.id)
            .expect("authoritative first-session blank should be deleted"));
        assert!(get_document(&open_database(&path).unwrap(), &blank.id).is_err());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn custom_folder_trash_restores_in_place_and_recreates_deleted_folder() {
        let path = test_vault("trash-custom-folder");
        let folder = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "回收站来源".to_string(),
                parent_id: None,
            },
        )
        .expect("folder should be created");
        let first =
            create_document_at(&path, "恢复到原文件夹").expect("document should be created");
        move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: first.id.clone(),
                folder_id: folder.id.clone(),
            },
        )
        .expect("first document should move");
        let second = create_document_at(&path, "删除目录后重建原位置")
            .expect("second document should be created");
        move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: second.id.clone(),
                folder_id: folder.id.clone(),
            },
        )
        .expect("second document should move");
        trash_document_at(&path, &first.id).expect("first document should be trashed");
        let restored = restore_trashed_document_at(&path, &first.id)
            .expect("custom-folder document should restore");
        assert_eq!(restored.folder_id, folder.id);
        assert_eq!(restored.status, "organized");

        trash_document_at(&path, &first.id).expect("first document should be trashed again");
        trash_document_at(&path, &second.id).expect("second document should be trashed");
        let receipt = delete_folder_at(&path, &folder.id)
            .expect("trashed document must not block folder deletion");
        assert_eq!(receipt.moved_document_count, 2);
        let trashed = list_trashed_documents_at(&path).expect("trash should remain readable");
        let second_in_trash = trashed
            .iter()
            .find(|document| document.id == second.id)
            .expect("second document should remain in trash");
        assert_eq!(second_in_trash.folder_id, "inbox");
        assert_eq!(second_in_trash.status, "trashed");

        let restored_second = restore_trashed_document_at(&path, &second.id)
            .expect("deleted original folder should be recreated");
        let restored_first = restore_trashed_document_at(&path, &first.id)
            .expect("the same recreated folder should be reused");
        assert_eq!(restored_second.folder_id, folder.id);
        assert_eq!(restored_first.folder_id, folder.id);
        assert_eq!(restored_second.status, "organized");
        assert_eq!(restored_first.status, "organized");
        // The second non-drag move originally prepended it; restore preserves that order.
        assert!(restored_second.sequence < restored_first.sequence);
        let restored_folder = list_folders_at(&path)
            .expect("folders should reload")
            .into_iter()
            .find(|item| item.id == folder.id)
            .expect("original folder should be recreated with its UUID");
        assert_eq!(restored_folder.name, "回收站来源");
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn trash_restore_recreates_the_missing_nested_folder_path() {
        let path = test_vault("trash-nested-folder-recreation");
        let root = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "原故事目录".to_string(),
                parent_id: None,
            },
        )
        .expect("root folder should be created");
        let child = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "原章节目录".to_string(),
                parent_id: Some(root.id.clone()),
            },
        )
        .expect("child folder should be created");
        let document = create_document_at(&path, "嵌套目录恢复").expect("document should create");
        move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: document.id.clone(),
                folder_id: child.id.clone(),
            },
        )
        .expect("document should move into child folder");
        trash_document_at(&path, &document.id).expect("document should be trashed");
        delete_folder_at(&path, &child.id).expect("child folder should delete");
        delete_folder_at(&path, &root.id).expect("root folder should delete");

        let surviving_root = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "现有根目录".to_string(),
                parent_id: None,
            },
        )
        .expect("surviving root should create");
        let connection = open_database(&path).expect("database should open for legacy rank");
        connection
            .execute(
                "UPDATE folders SET rank = ?1 WHERE id = ?2",
                params!["z".repeat(4096), surviving_root.id],
            )
            .expect("legacy surviving rank should inject");
        drop(connection);

        let restored = restore_trashed_document_at(&path, &document.id)
            .expect("nested original path should be recreated");
        assert_eq!(restored.folder_id, child.id);
        assert_eq!(restored.status, "organized");
        let folders = list_folders_at(&path).expect("recreated folders should list");
        let recreated_root = folders
            .iter()
            .find(|folder| folder.id == root.id)
            .expect("root folder should be recreated");
        let recreated_child = folders
            .iter()
            .find(|folder| folder.id == child.id)
            .expect("child folder should be recreated");
        assert_eq!(recreated_root.name, "原故事目录");
        assert_eq!(recreated_child.name, "原章节目录");
        assert_eq!(recreated_child.parent_id.as_deref(), Some(root.id.as_str()));
        let appended_root = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "恢复后新建".to_string(),
                parent_id: None,
            },
        )
        .expect("new root should prepend while restored path retains its place");
        let reopened_roots: Vec<_> = list_folders_at(&path)
            .expect("restored ranks should reopen")
            .into_iter()
            .filter(|folder| folder.id != "inbox" && folder.parent_id.is_none())
            .collect();
        assert_eq!(
            reopened_roots
                .iter()
                .map(|folder| folder.id.as_str())
                .collect::<Vec<_>>(),
            vec![
                appended_root.id.as_str(),
                surviving_root.id.as_str(),
                root.id.as_str()
            ]
        );
        assert!(reopened_roots.iter().all(|folder| {
            folder.rank.len() <= 59
                && canonical_folder_rank_index(&folder.rank, &folder.id).is_some()
        }));
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn creates_nested_folders_and_rejects_duplicate_siblings() {
        let path = test_vault("folder-tree");
        let root = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "故事".to_string(),
                parent_id: None,
            },
        )
        .expect("root folder should be created");
        let child = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "续作".to_string(),
                parent_id: Some(root.id.clone()),
            },
        )
        .expect("child folder should be created");
        assert_eq!(child.parent_id.as_deref(), Some(root.id.as_str()));
        let duplicate = create_folder_at(
            &path,
            &CreateFolderInput {
                name: " 续作 ".to_string(),
                parent_id: Some(root.id.clone()),
            },
        )
        .expect_err("duplicate sibling must be rejected");
        assert_eq!(duplicate, "同级已存在同名文件夹");
        let folders = list_folders_at(&path).expect("folders should list");
        assert_eq!(folders.len(), 3);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn moves_document_and_folder_deletion_returns_it_to_inbox() {
        let path = test_vault("folder-move-delete");
        let folder = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "待整理故事".to_string(),
                parent_id: None,
            },
        )
        .expect("folder should be created");
        let document =
            create_document_at(&path, "需要移动的想法").expect("document should be created");
        let moved = move_document_at(
            &path,
            &MoveDocumentInput {
                document_id: document.id.clone(),
                folder_id: folder.id.clone(),
            },
        )
        .expect("document should move");
        assert_eq!(moved.folder_id, folder.id);
        assert_eq!(moved.status, "organized");

        let receipt =
            delete_folder_at(&path, &moved.folder_id).expect("folder should delete safely");
        assert_eq!(receipt.moved_document_count, 1);
        let reopened = list_documents_at(&path).expect("document should remain readable");
        assert_eq!(reopened[0].folder_id, "inbox");
        assert_eq!(reopened[0].status, "inbox");
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn migration_twelve_groups_legacy_body_history_and_deduplicates_new_snapshots() {
        let path = test_vault("revision-groups");
        fs::create_dir_all(&path).unwrap();
        let mut connection = Connection::open(path.join("vault.sqlite3")).unwrap();
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON; \
                 CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .unwrap();
        for (version, migration) in [
            (1, MIGRATION_1),
            (2, MIGRATION_2),
            (3, MIGRATION_3),
            (4, MIGRATION_4),
            (5, MIGRATION_5),
            (6, MIGRATION_6),
            (7, MIGRATION_7),
            (8, MIGRATION_8),
            (9, MIGRATION_9),
            (10, MIGRATION_10),
            (11, MIGRATION_11),
        ] {
            run_migration(&mut connection, version, migration).unwrap();
        }
        let document_id = Uuid::now_v7().to_string();
        let first_revision_id = Uuid::now_v7().to_string();
        let second_revision_id = Uuid::now_v7().to_string();
        let timestamp = now_millis().unwrap();
        connection
            .execute(
                "INSERT INTO documents (id, title, title_origin, body, status, document_type, \
                 folder_id, created_at, updated_at, content_hash, sequence) \
                 VALUES (?1, '历史归组', 'temporary', '完全相同的正文', 'inbox', '未分类', \
                 'inbox', ?2, ?2, ?3, 0)",
                params![document_id, timestamp, content_hash("完全相同的正文")],
            )
            .unwrap();
        for (revision_id, created_at, reason) in [
            (&first_revision_id, timestamp, "periodic"),
            (&second_revision_id, timestamp + 1, "before_ai_polish"),
        ] {
            connection
                .execute(
                    "INSERT INTO revisions (id, document_id, created_at, reason, title, body, document_type, folder_id) \
                     VALUES (?1, ?2, ?3, ?4, '历史归组', '完全相同的正文', '未分类', 'inbox')",
                    params![revision_id, document_id, created_at, reason],
                )
                .unwrap();
        }
        drop(connection);

        initialize_vault_at(&path).expect("schema eleven vault should migrate");
        let mut connection = open_database(&path).unwrap();
        let full_rows_before: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM revisions WHERE document_id = ?1",
                [&document_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            full_rows_before, 2,
            "legacy full snapshots must not be deleted"
        );
        let distinct_hashes: i64 = connection
            .query_row(
                "SELECT COUNT(DISTINCT body_hash) FROM revisions WHERE document_id = ?1",
                [&document_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(distinct_hashes, 1);

        let transaction = connection.transaction().unwrap();
        insert_revision(
            &transaction,
            &document_id,
            "before_ai_polish_reselect",
            timestamp + 2,
        )
        .unwrap();
        transaction.commit().unwrap();
        let full_rows_after: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM revisions WHERE document_id = ?1",
                [&document_id],
                |row| row.get(0),
            )
            .unwrap();
        let lightweight_occurrences: i64 = connection
            .query_row("SELECT COUNT(*) FROM revision_occurrences", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(full_rows_after, 2);
        assert_eq!(lightweight_occurrences, 1);
        drop(connection);

        let groups = list_revisions_at(&path, &document_id).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].occurrences.len(), 3);
        assert_eq!(groups[0].reason, "before_ai_polish_reselect");
        assert_eq!(groups[0].body, "完全相同的正文");
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn missing_file_snapshot_does_not_block_explicit_document_deletion() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("vault.idea-vault");
        initialize_vault_at(&path).unwrap();
        let source = root.path().join("sample.txt");
        fs::write(&source, "complete source").unwrap();
        let snapshot = crate::file_snapshot::import_at(&path, &source).unwrap();
        let document = create_document_at(
            &path,
            &format!("[文件](thoughtrail-file://{})", snapshot.id),
        )
        .unwrap();
        fs::remove_file(path.join(&snapshot.relative_path)).unwrap();
        trash_document_at(&path, &document.id).unwrap();
        crate::resource_maintenance::end_test_session(&path);
        let receipt = permanently_delete_trashed_document_at(&path, &document.id).unwrap();
        assert!(receipt.asset_cleanup_warning.is_some());
        assert!(crate::file_snapshot::get_at(&path, &snapshot.id).is_err());
        assert_eq!(fs::read_to_string(source).unwrap(), "complete source");
    }

    #[test]
    fn file_snapshot_deletion_preserves_other_documents_and_history_then_cleans_exclusive_versions()
    {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("vault.idea-vault");
        initialize_vault_at(&path).unwrap();
        let source = root.path().join("shared.txt");
        fs::write(&source, "version one").unwrap();
        let old = crate::file_snapshot::import_at(&path, &source).unwrap();
        let old_body = format!("[文件](thoughtrail-file://{})", old.id);
        let a = create_document_at(&path, &old_body).unwrap();
        let b = create_document_at(&path, &old_body).unwrap();
        fs::write(&source, "version two").unwrap();
        let new = crate::file_snapshot::import_at(&path, &source).unwrap();
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: a.id.clone(),
                body: format!("[新版](thoughtrail-file://{})", new.id),
            },
        )
        .unwrap();
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: b.id.clone(),
                body: "引用仅在历史中".into(),
            },
        )
        .unwrap();
        trash_document_at(&path, &a.id).unwrap();
        restore_trashed_document_at(&path, &a.id).unwrap();
        assert!(crate::file_snapshot::verify_at(&path, &new).is_ok());
        trash_document_at(&path, &a.id).unwrap();
        crate::resource_maintenance::end_test_session(&path);
        let receipt = permanently_delete_trashed_document_at(&path, &a.id).unwrap();
        assert_eq!(receipt.deleted_asset_count, 1);
        assert_eq!(receipt.retained_shared_asset_count, 1);
        assert!(crate::file_snapshot::verify_at(&path, &old).is_ok());
        assert!(!path.join(&new.relative_path).exists());
        assert!(crate::file_snapshot::get_at(&path, &new.id).is_err());
        trash_document_at(&path, &b.id).unwrap();
        let receipt = permanently_delete_trashed_document_at(&path, &b.id).unwrap();
        assert_eq!(receipt.deleted_asset_count, 1);
        assert!(!path.join(&old.relative_path).exists());
        assert_eq!(fs::read_to_string(source).unwrap(), "version two");
    }

    #[test]
    fn permanent_delete_cascades_relations_preserves_shared_assets_and_keeps_backup_copy() {
        let path = test_vault("permanent-delete");
        let shared = crate::asset::import_image_asset_for_test(
            &path,
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "共享.png",
        )
        .unwrap();
        let exclusive = crate::asset::import_image_asset_for_test(
            &path,
            "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
            "独占.gif",
        )
        .unwrap();
        let doomed = create_document_at(
            &path,
            &format!(
                "待删除\n![共享](thoughtrail-asset://{})\n![独占](thoughtrail-asset://{})",
                shared.id, exclusive.id
            ),
        )
        .unwrap();
        let survivor = create_document_at(
            &path,
            &format!("保留\n![共享](thoughtrail-asset://{})", shared.id),
        )
        .unwrap();
        let active_error = permanently_delete_trashed_document_at(&path, &doomed.id).unwrap_err();
        assert!(active_error.contains("只有回收站"));

        let timestamp = now_millis().unwrap();
        let tag_id = Uuid::now_v7().to_string();
        let merge_revision_id = Uuid::now_v7().to_string();
        let queue_batch_id = Uuid::now_v7().to_string();
        let mut connection = open_database(&path).unwrap();
        let transaction = connection.transaction().unwrap();
        insert_revision(&transaction, &doomed.id, "periodic", timestamp).unwrap();
        insert_revision(&transaction, &doomed.id, "before_ai_polish", timestamp + 1).unwrap();
        transaction
            .execute(
                "INSERT INTO title_revisions (id, document_id, created_at, reason, title) \
                 VALUES (?1, ?2, ?3, 'before_manual_title', '旧标题')",
                params![Uuid::now_v7().to_string(), doomed.id, timestamp],
            )
            .unwrap();
        transaction
            .execute(
                "INSERT INTO ai_job_batches (id, source, created_at) VALUES (?1, 'manual', ?2)",
                params![queue_batch_id, timestamp],
            )
            .unwrap();
        transaction
            .execute(
                "INSERT INTO ai_jobs (id, batch_id, document_id, document_rank, task_rank, kind, \
                 status, provider, model, options_json, created_at) \
                 VALUES (?1, ?2, ?3, 0, 0, 'title', 'awaiting_review', 'ollama', 'test', '{}', ?4)",
                params![
                    Uuid::now_v7().to_string(),
                    queue_batch_id,
                    doomed.id,
                    timestamp
                ],
            )
            .unwrap();
        transaction
            .execute(
                "INSERT INTO organization_revisions (id, document_id, created_at, reason, \
                 document_type, type_locked, series_name, series_locked, tags_json) \
                 VALUES (?1, ?2, ?3, 'before_manual_organization', '未分类', 0, '', 0, '[]')",
                params![Uuid::now_v7().to_string(), doomed.id, timestamp],
            )
            .unwrap();
        transaction
            .execute(
                "INSERT INTO polish_candidates (id, document_id, created_at, status, original_body, \
                 original_text, revised_text, selection_start, selection_end, summary, confidence, \
                 provider, model, polish_strength, elapsed_ms) \
                 VALUES (?1, ?2, ?3, 'pending', '原文', '原文', '润色', 0, 2, '测试', 1, \
                 'ollama', 'test', 'light', 0)",
                params![Uuid::now_v7().to_string(), doomed.id, timestamp],
            )
            .unwrap();
        transaction
            .execute(
                "INSERT INTO document_embedding_chunks (document_id, chunk_index, model, source_hash, \
                 start_offset, end_offset, dimensions, snippet, vector_json, indexed_at) \
                 VALUES (?1, 0, 'test', 'hash', 0, 1, 1, '测', '[1.0]', ?2)",
                params![doomed.id, timestamp],
            )
            .unwrap();
        transaction
            .execute(
                "INSERT INTO tags (id, name, normalized_name, created_at, updated_at) \
                 VALUES (?1, '待删标签', '待删标签', ?2, ?2)",
                params![tag_id, timestamp],
            )
            .unwrap();
        transaction
            .execute(
                "INSERT INTO document_tags (document_id, tag_id, source, locked, created_at) \
                 VALUES (?1, ?2, 'manual', 1, ?3)",
                params![doomed.id, tag_id, timestamp],
            )
            .unwrap();
        let link = TagLinkSnapshot {
            source: "manual".to_string(),
            locked: true,
            created_at: timestamp,
        };
        let links_json = serde_json::to_string(&vec![
            TagMergeDocumentSnapshot {
                document_id: doomed.id.clone(),
                source_link: Some(link.clone()),
                target_link: None,
                merged_link: link.clone(),
                merged_updated_at: timestamp,
                status_before_merge: "trashed".to_string(),
            },
            TagMergeDocumentSnapshot {
                document_id: survivor.id.clone(),
                source_link: Some(link.clone()),
                target_link: None,
                merged_link: link,
                merged_updated_at: timestamp,
                status_before_merge: "inbox".to_string(),
            },
        ])
        .unwrap();
        transaction
            .execute(
                "INSERT INTO tag_merge_revisions (id, created_at, source_tag_id, target_tag_id, \
                 source_name, source_normalized_name, source_created_at, source_aliases_json, \
                 links_json, affected_document_count, status) \
                 VALUES (?1, ?2, ?3, ?4, '旧标签', '旧标签', ?2, '[]', ?5, 2, 'active')",
                params![
                    merge_revision_id,
                    timestamp,
                    Uuid::now_v7().to_string(),
                    tag_id,
                    links_json
                ],
            )
            .unwrap();
        transaction.commit().unwrap();
        drop(connection);

        create_document_relation_at(
            &path,
            &CreateDocumentRelationInput {
                from_document_id: survivor.id.clone(),
                to_document_id: doomed.id.clone(),
                relation_type: "related_to".to_string(),
            },
        )
        .unwrap();

        trash_document_at(&path, &doomed.id).unwrap();
        let backup_source = open_database(&path).unwrap();
        crate::backup::create_migration_backup_at(&path, &backup_source, 12, 13).unwrap();
        drop(backup_source);
        crate::resource_maintenance::end_test_session(&path);
        let receipt = permanently_delete_trashed_document_at(&path, &doomed.id).unwrap();
        assert_eq!(receipt.deleted_asset_count, 1);
        assert_eq!(receipt.retained_shared_asset_count, 1);
        assert!(receipt.asset_cleanup_warning.is_none());
        assert!(
            !crate::asset::checked_asset_path(&path, &exclusive.relative_path)
                .unwrap()
                .exists()
        );
        assert!(
            crate::asset::checked_asset_path(&path, &shared.relative_path)
                .unwrap()
                .exists()
        );

        let connection = open_database(&path).unwrap();
        for (table, column) in [
            ("documents", "id"),
            ("revisions", "document_id"),
            ("title_revisions", "document_id"),
            ("organization_revisions", "document_id"),
            ("polish_candidates", "document_id"),
            ("document_embedding_chunks", "document_id"),
            ("document_tags", "document_id"),
            ("document_view_states", "document_id"),
            ("document_trash_origins", "document_id"),
            ("document_assets", "document_id"),
            ("ai_jobs", "document_id"),
        ] {
            let count: i64 = connection
                .query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE {column} = ?1"),
                    [&doomed.id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(count, 0, "{table} should not retain the deleted document");
        }
        let remaining_document_relations: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM document_relations \
                 WHERE from_document_id = ?1 OR to_document_id = ?1",
                [&doomed.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining_document_relations, 0);
        let empty_queue_batches: i64 = connection
            .query_row("SELECT COUNT(*) FROM ai_job_batches", [], |row| row.get(0))
            .unwrap();
        assert_eq!(empty_queue_batches, 0);
        let remaining_assets: i64 = connection
            .query_row("SELECT COUNT(*) FROM assets", [], |row| row.get(0))
            .unwrap();
        assert_eq!(remaining_assets, 1);
        let updated_links: String = connection
            .query_row(
                "SELECT links_json FROM tag_merge_revisions WHERE id = ?1",
                [&merge_revision_id],
                |row| row.get(0),
            )
            .unwrap();
        let updated_snapshots: Vec<TagMergeDocumentSnapshot> =
            serde_json::from_str(&updated_links).unwrap();
        assert_eq!(updated_snapshots.len(), 1);
        assert_eq!(updated_snapshots[0].document_id, survivor.id);
        drop(connection);

        let metadata_path = fs::read_dir(path.join("backups"))
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.path())
            .find(|entry| entry.extension().and_then(|value| value.to_str()) == Some("json"))
            .unwrap();
        let metadata: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(metadata_path).unwrap()).unwrap();
        let backup_database = path
            .join("backups")
            .join(metadata["fileName"].as_str().unwrap());
        let backup = Connection::open_with_flags(
            backup_database,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        let backed_up_body: String = backup
            .query_row(
                "SELECT body FROM documents WHERE id = ?1",
                [&doomed.id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(backed_up_body.contains("待删除"));
        drop(backup);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn permanent_delete_preserves_assets_referenced_by_surviving_history() {
        let path = test_vault("permanent-delete-history-asset");
        let asset = crate::asset::import_image_asset_for_test(
            &path,
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "历史图片.png",
        )
        .expect("asset should import");
        let historical_body = format!(
            "历史版本\n![图片](thoughtrail-asset://{} \"tr-width=320\")",
            asset.id
        );
        let survivor = create_document_at(&path, &historical_body)
            .expect("surviving document should be created");
        save_document_at(
            &path,
            &SaveDocumentInput {
                id: survivor.id.clone(),
                body: "当前版本不再引用图片".to_string(),
            },
        )
        .expect("current body should save");
        let historical_revision = list_revisions_at(&path, &survivor.id)
            .expect("history should load")
            .into_iter()
            .find(|entry| entry.body == historical_body)
            .expect("image-bearing revision should exist");

        let doomed = create_document_at(
            &path,
            &format!("唯一当前引用\n![图片](thoughtrail-asset://{})", asset.id),
        )
        .expect("doomed document should be created");
        trash_document_at(&path, &doomed.id).expect("doomed document should be trashed");
        let receipt = permanently_delete_trashed_document_at(&path, &doomed.id)
            .expect("doomed document should be permanently deleted");

        assert_eq!(receipt.deleted_asset_count, 0);
        assert_eq!(receipt.retained_shared_asset_count, 1);
        assert!(
            crate::asset::checked_asset_path(&path, &asset.relative_path)
                .unwrap()
                .exists()
        );
        let restored = restore_revision_at(
            &path,
            &RestoreRevisionInput {
                document_id: survivor.id,
                revision_id: historical_revision.id,
                expected_body: "当前版本不再引用图片".to_string(),
            },
        )
        .expect("history with its image should remain restorable");
        assert!(restored.body.contains(&asset.id));
        assert!(crate::asset::get_image_asset_at(&path, &asset.id)
            .expect("asset lookup should succeed")
            .is_some());
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn concurrent_window_scoped_writes_remain_isolated_across_libraries() {
        const DOCUMENTS_PER_LIBRARY: usize = 32;
        let first_path = test_vault("multilibrary-pressure-a");
        let second_path = test_vault("multilibrary-pressure-b");
        let first = initialize_vault_at(&first_path).expect("first vault should initialize");
        let second = initialize_vault_at(&second_path).expect("second vault should initialize");
        let registry = Arc::new(LibraryRegistry::default());
        registry
            .bind_window("main", &first_path, &first.vault_id, "并发库 A")
            .unwrap();
        registry
            .bind_window("other-library", &second_path, &second.vault_id, "并发库 B")
            .unwrap();
        let barrier = Arc::new(Barrier::new(2));

        let workers = [("main", "A"), ("other-library", "B")]
            .into_iter()
            .map(|(window_label, marker)| {
                let registry = registry.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    for index in 0..DOCUMENTS_PER_LIBRARY {
                        let path = registry
                            .library_root_for_window(window_label)
                            .expect("window should keep its own library root");
                        let created =
                            create_document_at(&path, &format!("{marker} 库并发正文 {index}"))
                                .expect("document should be created in its bound library");
                        save_document_at(
                            &path,
                            &SaveDocumentInput {
                                id: created.id.clone(),
                                body: format!("{marker} 库已保存正文 {index}"),
                            },
                        )
                        .expect("document should save in its bound library");
                        if index % 4 == 0 {
                            trash_document_at(&path, &created.id)
                                .expect("document should trash in its bound library");
                        }
                    }
                })
            })
            .collect::<Vec<_>>();
        for worker in workers {
            worker.join().expect("library worker should not panic");
        }

        for (window_label, marker, foreign_marker) in
            [("main", "A", "B"), ("other-library", "B", "A")]
        {
            let path = registry.library_root_for_window(window_label).unwrap();
            let active = list_documents_at(&path).unwrap();
            let trashed = list_trashed_documents_at(&path).unwrap();
            assert_eq!(active.len(), DOCUMENTS_PER_LIBRARY * 3 / 4);
            assert_eq!(trashed.len(), DOCUMENTS_PER_LIBRARY / 4);
            assert!(active
                .iter()
                .chain(trashed.iter())
                .all(|document| document.body.contains(&format!("{marker} 库"))));
            assert!(active
                .iter()
                .chain(trashed.iter())
                .all(|document| !document.body.contains(&format!("{foreign_marker} 库"))));
        }

        assert!(registry.release_window("main").unwrap());
        assert!(registry.release_window("other-library").unwrap());
        assert_eq!(registry.counts().unwrap(), (0, 0));
        fs::remove_dir_all(first_path).unwrap();
        fs::remove_dir_all(second_path).unwrap();
    }

    #[test]
    fn failed_migration_is_rolled_back() {
        let connection = Connection::open_in_memory().expect("in-memory database should open");
        connection
            .execute_batch(
                "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .expect("migration table should be created");
        let mut connection = connection;
        let result = run_migration(
            &mut connection,
            99,
            "CREATE TABLE should_not_survive (id INTEGER); THIS IS INVALID SQL;",
        );
        assert!(result.is_err());
        let exists: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'should_not_survive'",
                [],
                |row| row.get(0),
            )
            .expect("schema should be readable");
        assert_eq!(exists, 0);
    }
}
