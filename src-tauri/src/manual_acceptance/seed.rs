use super::{checked_path, verify_database, FixtureResult, Scope, Status};
use crate::{asset, resource_maintenance, storage};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::Path;

mod m29;
mod m30;
mod m31;
mod m32;
mod m33;
mod m34;
mod m35;
mod m36;
mod m37;

const PERMANENT: u16 = 1;
const BATCHES: u16 = 2;
const M28: u16 = 28;
const EDITING: u16 = 29;
const NAMING: u16 = 30;
const NAVIGATION: u16 = 31;
const RESOLVED: u16 = 32;
const OVERVIEW: u16 = 100;
const HOME: u16 = 101;
const EDITOR: u16 = 102;
const DRAFT: u16 = 103;
const BLANK: u16 = 104;
const NAMED_BLANK: u16 = 105;
const PLATFORM: u16 = 106;
const LIGHTS: u16 = 107;
const RESOLVED_NOTE: u16 = 108;
const IMAGE: u16 = 200;
const FILE: u16 = 201;
const AGGREGATE: u16 = 202;
const TAG: u16 = 203;
const RELATION: u16 = 204;

fn id(number: u16) -> String {
    format!("7061636b-0028-4000-8000-{number:012x}")
}

type SeedExtras = fn(&Transaction<'_>, i64) -> FixtureResult<()>;

struct Batch {
    name: &'static str,
    folder: u16,
    home: u16,
    previous_home_digest: Option<&'static str>,
    draft: u16,
    idle_draft: Option<u16>,
    folders: &'static [(u16, Option<u16>, &'static str)],
    documents: &'static [Document],
    images: &'static [(u16, &'static [u8])],
    overview_additions: &'static [(&'static str, &'static str)],
    extras: Option<SeedExtras>,
}

// Append one entry for each new batch. The last entry is the launch/reset target.
// Keep previously assigned numeric keys: they are the stable UUIDs of the samples.
const REGISTERED: &[&Batch] = &[&M28_BATCH, &m29::BATCH, &m30::BATCH, &m31::BATCH, &m32::BATCH, &m33::BATCH, &m34::BATCH, &m35::BATCH, &m36::BATCH, &m37::BATCH];
const M28_BATCH: Batch = Batch {
    name: "M28",
    folder: M28,
    home: HOME,
    previous_home_digest: None,
    draft: DRAFT,
    idle_draft: Some(BLANK),
    folders: &[
        (M28, Some(BATCHES), "M28"),
        (EDITING, Some(M28), "编辑与阅读"),
        (NAMING, Some(M28), "命名与空稿"),
        (NAVIGATION, Some(M28), "浏览与导航"),
        (RESOLVED, Some(NAVIGATION), "已解决"),
    ],
    documents: M28_DOCUMENTS,
    images: &[],
    overview_additions: &[(
        "feature-switches",
        include_str!("../../../scripts/manual-acceptance/m28-settings.md"),
    )],
    extras: Some(m28_navigation),
};

fn current<'a>(batches: &[&'a Batch]) -> &'a Batch {
    batches
        .last()
        .expect("at least one registered acceptance batch")
}

pub(super) fn status(vault_id: String) -> Status {
    let batch = current(REGISTERED);
    Status {
        vault_id,
        batch: batch.name,
        batch_folder_id: id(batch.folder),
        home_id: id(batch.home),
        overview_id: id(OVERVIEW),
        draft_id: id(batch.draft),
        idle_draft_id: batch.idle_draft.map(id),
        pending_upgrade: false,
    }
}

struct Document {
    key: u16,
    folder: u16,
    title: &'static str,
    body: &'static str,
    untitled_number: Option<u16>,
}

const PERMANENT_DOCUMENTS: &[Document] = &[Document {
    key: OVERVIEW,
    folder: PERMANENT,
    title: "正文与 Markdown 总览",
    body: include_str!("../../../scripts/manual-acceptance/overview.md"),
    untitled_number: None,
}];

const M28_DOCUMENTS: &[Document] = &[
    Document { key: HOME, folder: M28, title: "M28 本轮验收", body: include_str!("../../../scripts/manual-acceptance/m28.md"), untitled_number: None },
    Document { key: EDITOR, folder: EDITING, title: "编辑器练习稿", body: include_str!("../../../scripts/manual-acceptance/editor.md"), untitled_number: None },
    Document { key: DRAFT, folder: NAMING, title: "无标题 1", body: "傍晚来到旧站台，雨水沿着长椅的木纹往下流。等最后一班车的人把伞靠在墙边，一盏灯刚亮起来。\n\n我想把这段等车的经历写成短篇，从雨停前后的声音开始。", untitled_number: Some(1) },
    Document { key: BLANK, folder: NAMING, title: "无标题 2", body: "", untitled_number: Some(2) },
    Document { key: NAMED_BLANK, folder: NAMING, title: "已命名空稿", body: "", untitled_number: None },
    Document { key: PLATFORM, folder: NAVIGATION, title: "雨后站台", body: "午后的雨停了，站台边的积水映出一排灯光。\n\n记下检票声、石阶上的水痕和最后离站的自行车。", untitled_number: None },
    Document { key: LIGHTS, folder: NAVIGATION, title: "沿线灯光", body: "沿线灯光从西向东陆续亮起。第一盏照着售票亭，第二盏照着通往街角的小路。\n\n从这篇返回《雨后站台》，再向前试一次。", untitled_number: None },
    Document { key: RESOLVED_NOTE, folder: RESOLVED, title: "站牌已校对", body: "末班车的时间已核对。可以在本目录亲试显式新建，再检查自动新建的目标目录。", untitled_number: None },
];

const FILE_NAME: &str = "站台观察单.txt";
const FILE_BYTES: &[u8] =
    "站台观察单\n日期：六月十二日\n天气：阵雨转晴\n记录：雨停后第一盏站灯在售票亭旁亮起。\n"
        .as_bytes();
const IMAGE_BYTES: &[u8] = include_bytes!("../../icons/128x128.png");

fn render(body: &str) -> String {
    body.replace("\r\n", "\n")
        .replace(
            "{{IMAGE}}",
            &format!(
                "![ThoughtRail 图标]({}{})",
                asset::ASSET_URI_PREFIX,
                id(IMAGE)
            ),
        )
        .replace("{{FERRY_MAP}}", &format!("![渡口现场手绘]({}{})", asset::ASSET_URI_PREFIX, id(m30::MAP)))
        .replace("{{BEFORE_QUIET}}", &format!("![旧版单篇写作]({}{})", asset::ASSET_URI_PREFIX, id(m31::BEFORE_QUIET)))
        .replace("{{BEFORE_DENSE}}", &format!("![旧版三篇资料]({}{})", asset::ASSET_URI_PREFIX, id(m31::BEFORE_DENSE)))
        .replace("{{M35_WIDE}}", &format!("![横向示意图]({}{})", asset::ASSET_URI_PREFIX, id(m35::WIDE)))
        .replace("{{M35_PHONE_480}}", &format!("![放大过的手机截图]({}{} \"tr-width=480\")", asset::ASSET_URI_PREFIX, id(m35::PHONE)))
        .replace("{{M35_PHONE}}", &format!("![9:16 手机截图]({}{})", asset::ASSET_URI_PREFIX, id(m35::PHONE)))
        .replace("{{M35_STRIP}}", &format!("![1:3 长条]({}{})", asset::ASSET_URI_PREFIX, id(m35::STRIP)))
        .replace("{{M35_SCROLL}}", &format!("![1:10 长截图]({}{})", asset::ASSET_URI_PREFIX, id(m35::SCROLL)))
        .replace("{{M37_SOURCE}}", &format!("![渡口水尺]({}{} \"tr-width=360\")", asset::ASSET_URI_PREFIX, id(m35::WIDE)))
        .replace(
            "{{TALL_IMAGE}}",
            &format!(
                "![河岸水位刻度图]({}{})",
                asset::ASSET_URI_PREFIX,
                id(m29::TALL_IMAGE)
            ),
        )
        .replace(
            "{{FILE}}",
            &format!(
                "[{FILE_NAME}]({}{})",
                crate::file_snapshot::URI_PREFIX,
                id(FILE)
            ),
        )
}

// Baseline originals and payloads use only generated names. Atomic replacement also
// breaks any backup hard link before repairing a changed sample.
fn put_sample(root: &Path, relative: &Path, bytes: &[u8]) -> FixtureResult<()> {
    let path = checked_path(root, relative)?;
    match fs::metadata(&path) {
        Ok(meta) if meta.len() == bytes.len() as u64 && fs::read(&path)? == bytes => return Ok(()),
        Ok(_) => {}
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let parent = path.parent().ok_or("合成资源缺少父目录")?;
    fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(&path)?;
    Ok(())
}

fn store_image(
    tx: &Transaction<'_>,
    root: &Path,
    key: u16,
    bytes: &[u8],
    now: i64,
) -> FixtureResult<()> {
    let hash = format!("{:x}", Sha256::digest(bytes));
    let image_path = format!("assets/{}/{}/{hash}.png", &hash[..2], &hash[2..4]);
    let image_id = id(key);
    tx.execute(
        "INSERT INTO assets(id,sha256,relative_path,mime_type,size_bytes,created_at)
        VALUES (?1,?2,?3,'image/png',?4,?5) ON CONFLICT(id) DO NOTHING",
        params![image_id, hash, image_path, bytes.len() as i64, now],
    )?;
    let matches: bool = tx.query_row(
        "SELECT sha256=?2 AND relative_path=?3 AND size_bytes=?4 FROM assets WHERE id=?1",
        params![image_id, hash, image_path, bytes.len() as i64],
        |row| row.get(0),
    )?;
    if !matches {
        return Err("验收图片标识与现有资源冲突".into());
    }
    put_sample(root, Path::new(&image_path), bytes)
}

fn resources(tx: &Transaction<'_>, root: &Path, final_root: &Path, now: i64) -> FixtureResult<()> {
    store_image(tx, root, IMAGE, IMAGE_BYTES, now)?;
    let file_path = format!("assets/files/{}.bin", id(FILE));
    let source = Path::new("samples").join(FILE_NAME);
    put_sample(root, Path::new(&file_path), FILE_BYTES)?;
    put_sample(root, &source, FILE_BYTES)?;
    tx.execute("INSERT INTO file_snapshots(id,source_path,file_name,relative_path,sha256,size_bytes,created_at)
        VALUES (?1,?2,?3,?4,?5,?6,?7)", params![id(FILE), final_root.join(source).to_string_lossy(), FILE_NAME,
        file_path, format!("{:x}", Sha256::digest(FILE_BYTES)), FILE_BYTES.len() as i64, now])?;
    Ok(())
}

fn draft_number(tx: &Transaction<'_>, document: &str, preferred: u16) -> FixtureResult<i64> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS manual_acceptance_draft_numbers(
        document_id TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE)",
    )?;
    let reserved: Option<i64> = tx
        .query_row(
            "SELECT number FROM manual_acceptance_draft_numbers WHERE document_id=?1",
            [document],
            |r| r.get(0),
        )
        .optional()?;
    let existing: Option<i64> = tx
        .query_row(
            "SELECT blank_draft_number FROM documents WHERE id=?1 AND blank_draft_number IS NOT NULL",
            [document],
            |r| r.get(0),
        )
        .optional()?;
    let mut number = reserved.or(existing).unwrap_or(i64::from(preferred));
    // A manually named or trashed document can occupy the number as well. When
    // the original sample disappeared, an author's intervening choice wins.
    let occupied_sql = "SELECT EXISTS(
        SELECT 1 FROM documents
        WHERE id<>?1 AND (blank_draft_number=?2 OR title=('无标题 ' || ?2))
    ) OR EXISTS(
        SELECT 1 FROM manual_acceptance_draft_numbers WHERE document_id<>?1 AND number=?2
    )";
    let occupied =
        |n: i64| tx.query_row(occupied_sql, params![document, n], |r| r.get::<_, bool>(0));
    if occupied(number)? {
        number = tx.query_row(
            "SELECT next_number FROM blank_draft_sequence WHERE singleton_id=1",
            [],
            |r| r.get(0),
        )?;
        while occupied(number)? {
            number = number.checked_add(1).ok_or("验收稿编号已达到上限")?;
        }
    }
    tx.execute(
        "INSERT INTO manual_acceptance_draft_numbers(document_id,number) VALUES (?1,?2)
         ON CONFLICT(document_id) DO UPDATE SET number=excluded.number",
        params![document, number],
    )?;
    tx.execute(
        "DELETE FROM reusable_blank_numbers WHERE number=?1",
        [number],
    )?;
    let next = number.checked_add(1).ok_or("验收稿编号已达到上限")?;
    tx.execute(
        "UPDATE blank_draft_sequence SET next_number=MAX(next_number,?1)",
        [next],
    )?;
    Ok(number)
}

fn seed_documents(
    tx: &Transaction<'_>,
    documents: &[Document],
    reset: bool,
    now: i64,
) -> FixtureResult<()> {
    tx.execute(
        "INSERT OR IGNORE INTO aggregate_folders(id,name,sort_mode,created_at,updated_at)
        VALUES (?1,'人工验收样本','manual',?2,?2)",
        params![id(AGGREGATE), now],
    )?;
    let aggregate: String = tx.query_row(
        "SELECT id FROM aggregate_folders WHERE id=?1 OR name='人工验收样本'
        ORDER BY (id=?1) DESC LIMIT 1",
        [id(AGGREGATE)],
        |r| r.get(0),
    )?;
    let mut ranks = std::collections::HashMap::<u16, i64>::new();
    for doc in documents {
        let document_id = id(doc.key);
        let body = render(doc.body);
        let rank = ranks.entry(doc.folder).or_default();
        let number = doc
            .untitled_number
            .map(|preferred| draft_number(tx, &document_id, preferred))
            .transpose()?;
        let title = number.map_or_else(|| doc.title.to_owned(), |n| format!("无标题 {n}"));
        if reset {
            tx.execute("DELETE FROM documents WHERE id=?1", [&document_id])?;
        }
        tx.execute(
            "INSERT INTO documents(id,folder_id,title,title_origin,title_locked,body,status,
            created_at,updated_at,content_hash,sequence,blank_draft_number) VALUES
            (?1,?2,?3,?4,?5,?6,'organized',?7,?7,?8,?9,?10)",
            params![
                document_id,
                id(doc.folder),
                title,
                if doc.untitled_number.is_some() {
                    "temporary"
                } else {
                    "manual"
                },
                doc.untitled_number.is_none(),
                body,
                now,
                format!("{:x}", Sha256::digest(body.as_bytes())),
                *rank,
                number
            ],
        )?;
        asset::sync_document_asset_links(tx, &document_id, &body)?;
        tx.execute("INSERT INTO aggregate_memberships(document_id,folder_id,tree_rank,created_at,updated_at)
            VALUES (?1,?2,?3,?4,?4)", params![document_id, aggregate, doc.key, now])?;
        tx.execute(
            "UPDATE documents SET tree_rank=?2 WHERE id=?1",
            params![document_id, *rank],
        )?;
        *rank += 1;
    }
    Ok(())
}

fn m28_navigation(tx: &Transaction<'_>, now: i64) -> FixtureResult<()> {
    // The batch guide precedes its exercise folders in manual order.
    for (rank, folder) in [EDITING, NAMING, NAVIGATION].iter().enumerate() {
        tx.execute(
            "UPDATE folders SET tree_rank=?2 WHERE id=?1",
            params![id(*folder), rank as i64 + 1],
        )?;
    }
    tx.execute("UPDATE folders SET tree_rank=2 WHERE id=?1", [id(RESOLVED)])?;
    tx.execute(
        "INSERT OR IGNORE INTO tags(id,name,normalized_name,created_at,updated_at)
        VALUES (?1,'站台观察','站台观察',?2,?2)",
        params![id(TAG), now],
    )?;
    let tag: String = tx.query_row(
        "SELECT id FROM tags WHERE id=?1 OR normalized_name='站台观察'
        ORDER BY (id=?1) DESC LIMIT 1",
        [id(TAG)],
        |r| r.get(0),
    )?;
    for key in [PLATFORM, LIGHTS] {
        tx.execute(
            "INSERT INTO document_tags(document_id,tag_id,source,locked,created_at)
            VALUES (?1,?2,'manual',1,?3)",
            params![id(key), tag, now],
        )?;
    }
    tx.execute("INSERT INTO document_relations(id,from_document_id,to_document_id,relation_type,created_at)
        VALUES (?1,?2,?3,'related_to',?4)", params![id(RELATION), id(PLATFORM), id(LIGHTS), now])?;
    Ok(())
}

fn append_overview(tx: &Transaction<'_>, addition: &str, now: i64) -> FixtureResult<()> {
    let addition = render(addition.trim_matches(['\r', '\n']));
    if addition.trim().is_empty() {
        return Ok(());
    }
    let document = id(OVERVIEW);
    let body: Option<String> = tx
        .query_row(
            "SELECT body FROM documents WHERE id=?1",
            [&document],
            |row| row.get(0),
        )
        .optional()?;
    // A permanently deleted guide stays deleted until a whole-library rebuild.
    let Some(body) = body else { return Ok(()) };
    if body.replace("\r\n", "\n").contains(&addition) {
        return Ok(());
    }
    let separator = if body.is_empty() || body.ends_with("\n\n") || body.ends_with("\n\r\n") {
        ""
    } else if body.ends_with('\n') {
        "\n"
    } else {
        "\n\n"
    };
    // Keep all author text, including Markdown line-ending spaces, byte for byte.
    let updated = format!("{body}{separator}{addition}");
    storage::replace_document_body_in_transaction(tx, &document, &updated, "验收总览增补前", now)?;
    Ok(())
}

fn write_batch(
    tx: &Transaction<'_>,
    root: &Path,
    batch: &Batch,
    reset: bool,
    now: i64,
) -> FixtureResult<()> {
    // The shared container can hold older batches or the author's own material.
    tx.execute(
        "INSERT OR IGNORE INTO folders(id,name,rank,created_at,updated_at)
        VALUES (?1,'开发批次',?1,?2,?2)",
        params![id(BATCHES), now],
    )?;
    for &(key, parent, name) in batch.folders {
        if reset && tx.execute("UPDATE folders SET parent_id=?2,name=?3,sort_mode='manual',updated_at=?4 WHERE id=?1",
            params![id(key), parent.map(id), name, now])? != 0 { continue }
        tx.execute("INSERT INTO folders(id,parent_id,name,rank,created_at,updated_at) VALUES (?1,?2,?3,?1,?4,?4)",
            params![id(key),parent.map(id),name,now])?;
    }
    for &(key, bytes) in batch.images {
        store_image(tx, root, key, bytes, now)?;
    }
    seed_documents(tx, batch.documents, reset, now)?;
    if let Some(extras) = batch.extras {
        extras(tx, now)?;
    }
    tx.execute(
        "INSERT OR IGNORE INTO manual_acceptance_batches(name) VALUES (?1)",
        [batch.name],
    )?;
    Ok(())
}

fn baseline(
    tx: &Transaction<'_>,
    root: &Path,
    final_root: &Path,
    batches: &[&Batch],
    now: i64,
) -> FixtureResult<()> {
    resources(tx, root, final_root, now)?;
    tx.execute(
        "INSERT INTO folders(id,name,rank,created_at,updated_at) VALUES(?1,'常驻样本',?1,?2,?2)",
        params![id(PERMANENT), now],
    )?;
    seed_documents(tx, PERMANENT_DOCUMENTS, false, now)?;
    for batch in batches {
        write_batch(tx, root, batch, false, now)?;
        sync_overview(tx, batch, now)?;
    }
    tx.execute("UPDATE aggregate_settings SET active_folder_id=?1 WHERE singleton_id=1 AND active_folder_id IS NULL", [id(AGGREGATE)])?;
    Ok(())
}

pub(super) fn create(root: &Path, final_root: &Path, vault_id: &str) -> FixtureResult<()> {
    let mut db = storage::open_database(root)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch("CREATE TABLE manual_acceptance_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),vault_id TEXT NOT NULL);
        CREATE TABLE manual_acceptance_batches(name TEXT PRIMARY KEY);")?;
    tx.execute(
        "INSERT INTO manual_acceptance_owner VALUES (1,?1)",
        [vault_id],
    )?;
    baseline(&tx, root, final_root, REGISTERED, storage::now_millis()?)?;
    tx.commit()?;
    Ok(())
}

fn installed(db: &Connection, name: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM manual_acceptance_batches WHERE name=?1)",
        [name],
        |r| r.get(0),
    )
}

pub(super) fn install_new_batches(root: &Path, vault_id: &str) -> FixtureResult<()> {
    extend(root, vault_id, REGISTERED)
}

fn overview_applied(db: &Connection, batch: &str, id: &str) -> rusqlite::Result<bool> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM manual_acceptance_overview_updates WHERE batch=?1 AND section=?2)",
        params![batch, id], |row| row.get(0))
}

// Entries for individual guide sections let an already-installed batch gain samples.
fn sync_overview(tx: &Transaction<'_>, batch: &Batch, now: i64) -> FixtureResult<()> {
    tx.execute_batch("CREATE TABLE IF NOT EXISTS manual_acceptance_overview_updates(batch TEXT NOT NULL, section TEXT NOT NULL, PRIMARY KEY(batch, section))")?;
    if let Some(previous) = batch.previous_home_digest {
        if !overview_applied(tx, batch.name, previous)? {
            let home = id(batch.home);
            let body: Option<String> = tx.query_row(
                "SELECT body FROM documents WHERE id=?1", [&home], |row| row.get(0),
            ).optional()?;
            if body.is_some_and(|text| format!("{:x}", Sha256::digest(text.as_bytes())) == previous) {
                let sample = batch.documents.iter().find(|doc| doc.key == batch.home)
                    .ok_or("人工验收批次缺少首页样本")?;
                storage::replace_document_body_in_transaction(tx, &home, &render(sample.body), "验收说明更新前", now)?;
            }
            if previous == m32::PREVIOUS_HOME {
                m32::update_corner_directions(tx, now)?;
            }
            // An edited or deleted home stays that way, even if the old text is later restored.
            tx.execute("INSERT INTO manual_acceptance_overview_updates(batch, section) VALUES (?1, ?2)",
                params![batch.name, previous])?;
        }
    }
    for &(id, text) in batch.overview_additions {
        if !overview_applied(tx, batch.name, id)? {
            append_overview(tx, text, now)?;
            tx.execute(
                "INSERT INTO manual_acceptance_overview_updates(batch, section) VALUES (?1, ?2)",
                params![batch.name, id],
            )?;
        }
    }
    Ok(())
}

fn needs_update(db: &Connection, batch: &Batch) -> FixtureResult<bool> {
    if !installed(db, batch.name)? {
        return Ok(true);
    }
    if (batch.previous_home_digest.is_some() || !batch.overview_additions.is_empty()) && !db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='manual_acceptance_overview_updates')", [], |row| row.get::<_, bool>(0))? {
        return Ok(true);
    }
    for id in batch.overview_additions.iter().map(|&(id, _)| id).chain(batch.previous_home_digest) {
        if !overview_applied(db, batch.name, id)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn extend(root: &Path, vault_id: &str, batches: &[&Batch]) -> FixtureResult<()> {
    let db = super::readonly(root)?;
    let mut missing = Vec::new();
    for &batch in batches {
        if needs_update(&db, batch)? {
            missing.push(batch);
        }
    }
    drop(db);
    if missing.is_empty() {
        return Ok(());
    }
    let mut db = storage::open_database(root)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    verify_database(&tx, vault_id)?;
    let now = storage::now_millis()?;
    // Two launchers may have observed the same missing batch before the write lock.
    for batch in missing {
        if !installed(&tx, batch.name)? {
            write_batch(&tx, root, batch, false, now)?;
        }
        sync_overview(&tx, batch, now)?;
    }
    tx.commit()?;
    Ok(())
}

fn clear_library(tx: &Transaction<'_>) -> FixtureResult<()> {
    // Keep app/library settings, vault identity, backups and the user's original files.
    // Delete product content in one transaction, using the product's foreign-key cascades.
    tx.execute_batch(
        "DELETE FROM documents; DELETE FROM collections; DELETE FROM folders WHERE id!='inbox';
        DELETE FROM aggregate_folders; DELETE FROM tags; DELETE FROM tag_merge_revisions;
        DELETE FROM import_batches; DELETE FROM ai_job_batches; DELETE FROM organization_undo;
        DELETE FROM paragraph_refs; DELETE FROM paragraph_source_changes; DELETE FROM reusable_blank_numbers;
        DELETE FROM manual_acceptance_batches; DROP TABLE IF EXISTS manual_acceptance_overview_updates; UPDATE blank_draft_sequence SET next_number=1;
        INSERT OR IGNORE INTO resource_cleanup_pending SELECT id,relative_path FROM assets;
        INSERT OR IGNORE INTO resource_cleanup_pending SELECT id,relative_path FROM file_snapshots;
        DELETE FROM assets; DELETE FROM file_snapshots;",
    )?;
    Ok(())
}

fn finish_pending(db: &Connection, root: &Path) -> FixtureResult<()> {
    // A reset can reuse a content-addressed path under a different resource ID.
    db.execute_batch(
        "DELETE FROM resource_cleanup_pending WHERE relative_path IN
        (SELECT relative_path FROM assets UNION SELECT relative_path FROM file_snapshots)",
    )?;
    let mut q = db.prepare("SELECT resource_id,relative_path FROM resource_cleanup_pending")?;
    let pending = q
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(q);
    for (resource, relative) in pending {
        let payload = resource_maintenance::checked_resource_path(root, &relative)?;
        checked_path(root, Path::new(&relative))?;
        resource_maintenance::unlink_payload(&payload)?;
        db.execute(
            "DELETE FROM resource_cleanup_pending WHERE resource_id=?1",
            [resource],
        )?;
    }
    Ok(())
}

pub(super) fn restore(root: &Path, vault_id: &str, scope: Scope) -> FixtureResult<()> {
    restore_batches(root, vault_id, scope, REGISTERED)
}

fn restore_batches(
    root: &Path,
    vault_id: &str,
    scope: Scope,
    batches: &[&Batch],
) -> FixtureResult<()> {
    let gate = resource_maintenance::gate(root)?;
    let _resources = gate.write().map_err(|_| "无法锁定人工验收资源")?;
    let mut db = storage::open_database(root)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    verify_database(&tx, vault_id)?;
    let now = storage::now_millis()?;
    match scope {
        Scope::All => {
            clear_library(&tx)?;
            baseline(&tx, root, root, batches, now)?;
        }
        Scope::Batch => write_batch(&tx, root, current(batches), true, now)?,
    }
    tx.execute(
        "UPDATE organization_control SET generation=generation+1 WHERE singleton_id=1",
        [],
    )?;
    tx.commit()?;
    if scope == Scope::All {
        // The content transaction is committed. Let the UI refresh even if an
        // external viewer still holds a payload; the pending row survives a restart.
        if let Err(error) = finish_pending(&db, root) {
            crate::diagnostics::failure_at(
                root,
                "manual_acceptance.resource_cleanup",
                &error.to_string(),
            );
            resource_maintenance::schedule_cleanup(root);
        }
    }
    Ok(())
}

#[cfg(test)]
mod batch_tests {
    use super::*;

    #[test]
    fn m32_relocates_unedited_directions_without_replacing_writing_or_duplicating_guides() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().join(".local/manual-acceptance").join(super::super::DIRECTORY);
        let status = super::super::prepare_at(project.path(), &root).unwrap();
        let db = storage::open_database(&root).unwrap();
        let previous_step = "7. 在窗口底边的「开发验收」展开「特殊操作」，点「模拟一次拟题」，会打开未命名样稿。试写结束后可点「恢复所有样本」，确认重置后回到本页。《灯塔交接记》和它的两份侧稿会恢复到初始内容。";
        let current_home = include_str!("../../../scripts/manual-acceptance/m32.md").replace("\r\n","\n");
        let last = current_home.lines().last().unwrap();
        let old_home = current_home.replace(last, previous_step);
        assert_eq!(format!("{:x}", Sha256::digest(old_home.as_bytes())), m32::PREVIOUS_HOME);
        let revision = include_str!("../../../scripts/manual-acceptance/m32-overview.md").lines().last().unwrap();
        let old_line = revision.replace("窗口右上边缘", "窗口底边");
        let pasted = format!("作者自己的记录。\r\n{old_line}\r\n我自己改的窗口底边说明。");
        let m32_home = id(m32::BATCH.home);
        db.execute("UPDATE documents SET body=?1 WHERE id=?2", params![old_home,m32_home]).unwrap();
        db.execute("UPDATE documents SET body=?1 WHERE id=?2", params![pasted,status.overview_id]).unwrap();
        db.execute("DELETE FROM manual_acceptance_overview_updates WHERE batch='M32' AND section=?1", [m32::PREVIOUS_HOME]).unwrap();
        extend(&root, &status.vault_id, &[&m32::BATCH]).unwrap();
        let read = |key: &str| db.query_row("SELECT body FROM documents WHERE id=?1", [key], |row| row.get::<_, String>(0)).unwrap();
        assert_eq!(read(&m32_home), current_home);
        assert_eq!(read(&status.overview_id), pasted.replace(&old_line, revision));
        db.execute("UPDATE documents SET body=?1 WHERE id=?2", params![pasted,status.overview_id]).unwrap();
        extend(&root, &status.vault_id, &[&m32::BATCH]).unwrap();
        assert_eq!(read(&status.overview_id), pasted);
    }

    #[test]
    fn revised_home_updates_only_an_untouched_previous_template_once() {
        // SHA-256 of the old test template "abc".
        const OLD: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let batch = Batch { previous_home_digest: Some(OLD), ..m31::BATCH };
        for (original, should_update) in [("abc", true), ("abc\n作者的试写", false)] {
            let project = tempfile::tempdir().unwrap();
            let root = project.path().join(".local/manual-acceptance").join(super::super::DIRECTORY);
            let status = super::super::prepare_at(project.path(), &root).unwrap();
            let db = storage::open_database(&root).unwrap();
            let home = id(batch.home);
            let write = |body: &str| db.execute(
                "UPDATE documents SET body=?1 WHERE id=?2", params![body, home],
            ).unwrap();
            let read = || db.query_row("SELECT body FROM documents WHERE id=?1",
                [&home], |row| row.get::<_, String>(0)).unwrap();
            write(original);
            extend(&root, &status.vault_id, &[&batch]).unwrap();
            if should_update {
                assert_eq!(read(), render(batch.documents.iter().find(|d| d.key == batch.home).unwrap().body));
            } else {
                assert_eq!(read(), original);
            }
            write("abc");
            extend(&root, &status.vault_id, &[&batch]).unwrap();
            assert_eq!(read(), "abc");
        }
    }

    #[test]
    fn an_installed_batch_receives_a_new_section_once() {
        let project = tempfile::tempdir().unwrap();
        let root = project
            .path()
            .join(".local/manual-acceptance")
            .join(super::super::DIRECTORY);
        let status = super::super::prepare_at(project.path(), &root).unwrap();
        let db = storage::open_database(&root).unwrap();
        db.execute_batch("DROP TABLE manual_acceptance_overview_updates")
            .unwrap();
        let update = |body: &str| {
            db.execute(
                "UPDATE documents SET body=?1 WHERE id=?2",
                params![body, status.overview_id],
            )
            .unwrap()
        };
        let read = || {
            db.query_row(
                "SELECT body FROM documents WHERE id=?1",
                [&status.overview_id],
                |row| row.get::<_, String>(0),
            )
            .unwrap()
        };
        update("作者保留的内容");
        extend(&root, &status.vault_id, REGISTERED).unwrap();
        assert!(read().starts_with("作者保留的内容\n\n### M28 开关"));
        update("作者测试后自行修改");
        extend(&root, &status.vault_id, REGISTERED).unwrap();
        assert_eq!(read(), "作者测试后自行修改");
    }

    #[test]
    fn upgrading_an_edited_m28_vault_keeps_its_documents_and_only_resets_m29() {
        let next = &m29::BATCH;
        let dir = tempfile::tempdir().unwrap();
        let root = dir
            .path()
            .join(".local/manual-acceptance")
            .join(crate::manual_acceptance::DIRECTORY);
        let status = crate::manual_acceptance::prepare_at(dir.path(), &root).unwrap();
        let db = storage::open_database(&root).unwrap();
        db.execute_batch("DROP TABLE manual_acceptance_draft_numbers")
            .unwrap();
        restore_batches(&root, &status.vault_id, Scope::All, &[&M28_BATCH]).unwrap();
        let old_home = id(M28_BATCH.home);
        let old_folder = id(M28_BATCH.folder);
        // Add an author's own untitled document before the next batch reserves a number.
        let scratch = storage::create_document_at(&root, "继续保留草稿第三号").unwrap();
        let value =
            |sql: &str, id: &str| -> String { db.query_row(sql, [id], |r| r.get(0)).unwrap() };
        let body = "SELECT body FROM documents WHERE id=?1";
        let title = "SELECT title FROM documents WHERE id=?1";
        let folder = "SELECT name FROM folders WHERE id=?1";
        assert_eq!(value(title, &scratch.id), "无标题 3");
        let original_guide = value(body, &status.overview_id);
        let author_guide = "作者笔记保留两个行末空格。  \r\n第二段。\r\n";
        db.execute(
            "UPDATE documents SET body=?2 WHERE id=?1",
            params![status.overview_id, author_guide],
        )
        .unwrap();
        db.execute(
            "DELETE FROM document_assets WHERE document_id=?1",
            [&status.overview_id],
        )
        .unwrap();
        db.execute(
            "UPDATE documents SET body='我对旧首页的笔记' WHERE id=?1",
            [&old_home],
        )
        .unwrap();
        db.execute(
            "UPDATE folders SET name='旧批次的现名' WHERE id=?1",
            [&old_folder],
        )
        .unwrap();
        let manifest_path = root.join("manifest.json");
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
        manifest["schemaVersion"] = 29.into();
        fs::write(&manifest_path, serde_json::to_vec(&manifest).unwrap()).unwrap();
        let pending = crate::manual_acceptance::prepare_at(dir.path(), &root).unwrap();
        assert!(pending.pending_upgrade);
        assert!(!installed(&db, next.name).unwrap());
        assert_eq!(value(body, &status.overview_id), author_guide);
        storage::initialize_vault_at(&root).unwrap();
        extend(&root, &status.vault_id, &[&M28_BATCH, next]).unwrap();
        assert!(
            !super::super::Location::resolve(dir.path(), &root).unwrap().owner().unwrap().requires_upgrade
        );
        let addition = next.overview_additions.iter()
            .map(|(_, text)| render(text.trim_matches(['\r', '\n'])))
            .collect::<Vec<_>>()
            .join("\n\n");
        let appended = format!("{author_guide}\n{addition}");
        assert_eq!(value(body, &status.overview_id), appended);
        assert_eq!(
            value(
                "SELECT content_hash FROM documents WHERE id=?1",
                &status.overview_id
            ),
            format!("{:x}", Sha256::digest(appended.as_bytes()))
        );
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM revisions WHERE document_id=?1 AND body=?2",
                params![status.overview_id, author_guide],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM document_assets WHERE document_id=?1",
                [&status.overview_id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(value(body, &old_home), "我对旧首页的笔记");
        assert_eq!(value(folder, &old_folder), "旧批次的现名");
        let expected_home = render(
            next.documents
                .iter()
                .find(|doc| doc.key == next.home)
                .unwrap()
                .body,
        );
        assert_eq!(value(body, &id(next.home)), expected_home);
        assert_eq!(value(title, &id(next.draft)), "无标题 4");
        db.execute(
            "UPDATE documents SET body='新批试写' WHERE id=?1",
            [id(next.home)],
        )
        .unwrap();
        extend(&root, &status.vault_id, &[&M28_BATCH, next]).unwrap();
        assert_eq!(value(body, &id(next.home)), "新批试写");
        assert_eq!(value(body, &status.overview_id), appended);
        // Editing/removing the appended portion is also an author edit.
        db.execute(
            "UPDATE documents SET body=?2 WHERE id=?1",
            params![status.overview_id, author_guide],
        )
        .unwrap();
        db.execute("DELETE FROM documents WHERE id=?1", [id(next.draft)])
            .unwrap();
        restore_batches(&root, &status.vault_id, Scope::Batch, &[&M28_BATCH, next]).unwrap();
        assert_eq!(value(body, &status.overview_id), author_guide);
        assert_eq!(value(body, &id(next.home)), expected_home);
        assert_eq!(value(title, &id(next.draft)), "无标题 4");
        assert_eq!(value(body, &old_home), "我对旧首页的笔记");
        assert_eq!(value(folder, &old_folder), "旧批次的现名");
        assert_eq!(value(title, &scratch.id), "无标题 3");
        restore_batches(&root, &status.vault_id, Scope::All, &[&M28_BATCH, next]).unwrap();
        let rebuilt_guide = value(body, &status.overview_id);
        assert!(rebuilt_guide.starts_with(&original_guide));
        assert!(rebuilt_guide.ends_with(&addition));
        assert_eq!(rebuilt_guide.matches(&addition).count(), 1);
        assert_ne!(value(body, &old_home), "我对旧首页的笔记");
        assert_eq!(value(folder, &old_folder), "M28");
        assert_eq!(value(body, &id(next.home)), expected_home);
        assert_eq!(value(title, &id(next.draft)), "无标题 4");
        assert_eq!(
            db.query_row("SELECT count(*) FROM manual_acceptance_batches", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap(),
            2
        );
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM documents WHERE id=?1",
                [&scratch.id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }
}
