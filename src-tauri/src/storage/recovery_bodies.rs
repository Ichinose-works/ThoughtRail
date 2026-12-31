use super::*;

/// Pending text is recovered independently. Never overwrite, resurrect or move
/// an original document: another window or process may have advanced it.
pub(crate) fn recover(
    root: &Path,
    window_id: &str,
    bodies: &serde_json::Value,
) -> Result<HashMap<String, String>, String> {
    let mut mapping = HashMap::new();
    let Some(bodies) = bodies.as_array() else {
        return Ok(mapping);
    };
    if bodies.len() > 1000 {
        return Err("待恢复文档数量无效".into());
    }
    ensure_vault_ready_at(root)?;
    let mut db = open_database(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    for item in bodies {
        let id = item
            .get("id")
            .and_then(serde_json::Value::as_str)
            .ok_or("待恢复文档无效")?;
        Uuid::parse_str(id).map_err(|_| "待恢复文档 ID 无效")?;
        if crate::privacy::is_private(&tx, id)? {
            continue;
        }
        let body = item
            .get("body")
            .and_then(serde_json::Value::as_str)
            .ok_or("待恢复正文无效")?;
        let stored: Option<(String, String)> = tx
            .query_row("SELECT body,status FROM documents WHERE id=?1", [id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()
            .map_err(|e| e.to_string())?;
        if stored
            .as_ref()
            .is_some_and(|(saved, status)| saved == body && status != "trashed")
        {
            continue;
        }
        let hash = content_hash(&format!("{window_id}\n{id}\n{body}"));
        let copy_id = format!(
            "{}-{}-4{}-a{}-{}",
            &hash[0..8],
            &hash[8..12],
            &hash[13..16],
            &hash[17..20],
            &hash[20..32]
        );
        if crate::privacy::is_private(&tx, &copy_id)? {
            continue;
        }
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1)",
                [&copy_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !exists {
            let title = item
                .get("title")
                .and_then(serde_json::Value::as_str)
                .map(crate::language::shown_title)
                .unwrap_or_else(|| crate::language::pick("未命名文档", "Untitled document").to_string());
            let title = format!("{} · {}", crate::language::pick("恢复副本", "Recovered copy"), title.chars().take(60).collect::<String>());
            let now = now_millis()?;
            tx.execute("INSERT INTO documents(id,title,title_origin,title_locked,body,status,document_type,folder_id,created_at,updated_at,content_hash,sequence) VALUES(?1,?2,'manual',1,?3,'inbox','未分类','inbox',?4,?4,?5,(SELECT COALESCE(MAX(sequence),-1)+1 FROM documents WHERE folder_id='inbox'))",
                params![copy_id,title,body,now,content_hash(body)]).map_err(|e|e.to_string())?;
            crate::asset::sync_document_asset_links(&tx, &copy_id, body)?;
            auto_assign_aggregate_membership(&tx, &copy_id, now)?;
            folder_creation::prepend_library_item(
                &tx,
                Some("inbox"),
                LibraryTreeItemInput {
                    kind: "document".into(),
                    id: copy_id.clone(),
                },
            )?;
        }
        mapping.insert(id.into(), copy_id);
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(mapping)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pending_copy_is_idempotent_and_never_overwrites_newer_original() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("synthetic.idea-vault");
        initialize_vault_at(&root).unwrap();
        let original = create_document_at(&root, "已保存正文").unwrap();
        let input = serde_json::json!([{"id":original.id,"body":"退出前未保存","title":"测试"}]);
        let window = Uuid::now_v7().to_string();
        let first = recover(&root, &window, &input).unwrap();
        assert_eq!(first, recover(&root, &window, &input).unwrap());
        let db = open_database(&root).unwrap();
        assert_eq!(get_document(&db, &original.id).unwrap().body, "已保存正文");
        let copy = get_document(&db, &first[&original.id]).unwrap();
        assert_eq!(copy.body, "退出前未保存");
        assert!(!copy.temporary_draft);
        assert!(recover(
            &root,
            &window,
            &serde_json::json!([{"id":original.id,"body":"已保存正文"}])
        )
        .unwrap()
        .is_empty());
        assert_eq!(
            db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
    }
    #[test]
    fn private_source_in_a_stale_journal_never_generates_a_public_copy() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("private-recovery.idea-vault");
        initialize_vault_at(&root).unwrap();
        let doc = create_document_at(&root, "合成正文").unwrap();
        let db = open_database(&root).unwrap();
        db.execute(
            "INSERT INTO private_documents(document_id,hidden_at) VALUES(?1,1)",
            [&doc.id],
        )
        .unwrap();
        let stale = serde_json::json!([{"id":doc.id,"body":"旧会话未保存正文","title":"只存在黑洞里的合成例"}]);
        assert!(recover(&root, &Uuid::now_v7().to_string(), &stale)
            .unwrap()
            .is_empty());
        let public_copies: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM public_documents WHERE body='旧会话未保存正文'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(public_copies, 0);
    }
}
