use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use serde::Deserialize;
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::library_registry::{LibraryRegistry, WindowLibraryContext};

#[derive(Debug, Clone)]
enum TitleSource {
    Document(String),
    Tag(String),
}

impl TitleSource {
    fn visible(&self, root: &Path) -> bool {
        crate::window_sessions::workspaces::open_readonly(root).is_ok_and(|db| match self {
            Self::Document(id) => crate::privacy::require_public(&db, id).is_ok(),
            Self::Tag(view) => {
                crate::window_sessions::workspaces::public_tag_scope(&db, view).unwrap_or(false)
            }
        })
    }

    fn removed_by_deposit(&self, root: &Path, hidden_id: &str) -> bool {
        match self {
            Self::Document(id) => id == hidden_id,
            Self::Tag(_) => !self.visible(root),
        }
    }
}

#[derive(Debug, Clone)]
struct DocumentTitle {
    library_id: String,
    binding_generation: u64,
    title: Option<String>,
    source: Option<TitleSource>,
    temporary: bool,
    include_library: bool,
}

/// Presentation only. Library names and bindings remain owned by LibraryRegistry.
#[derive(Default)]
pub struct WindowTitles(Mutex<TitleOverrides>);

#[derive(Default)]
pub(crate) struct TitleOverrides(HashMap<String, DocumentTitle>);

impl WindowTitles {
    pub(crate) fn lock(&self) -> MutexGuard<'_, TitleOverrides> {
        // This non-authoritative map has no multi-step invariants. Recover poison
        // instead of leaving an already prepared library binding reserved.
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl TitleOverrides {
    pub(crate) fn title(&self, label: &str, context: &WindowLibraryContext) -> String {
        self.0
            .get(label)
            .filter(|entry| {
                entry.library_id == context.library_id
                    && entry.binding_generation == context.binding_generation
                    && entry
                        .source
                        .as_ref()
                        .is_none_or(|source| source.visible(Path::new(&context.library_path)))
            })
            .map_or_else(
                || context.window_title(),
                |entry| {
                    display_title(
                        context,
                        entry.title.as_deref(),
                        entry.temporary,
                        entry.include_library,
                    )
                },
            )
    }

    pub(crate) fn clear(&mut self, label: &str) {
        self.0.remove(label);
    }

    fn update(
        &mut self,
        label: &str,
        context: &WindowLibraryContext,
        title: Option<String>,
        temporary: bool,
        include_library: bool,
        source: Option<TitleSource>,
    ) {
        if title.is_some() || temporary {
            self.0.insert(
                label.to_string(),
                DocumentTitle {
                    library_id: context.library_id.clone(),
                    binding_generation: context.binding_generation,
                    title,
                    source,
                    temporary,
                    include_library,
                },
            );
        } else {
            self.clear(label);
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowDocumentTitleInput {
    library_id: String,
    binding_generation: u64,
    document_title: Option<String>,
    document_id: Option<String>,
    tag_view_id: Option<String>,
    #[serde(default)]
    temporary: bool,
    #[serde(default)]
    include_library: bool,
}

fn display_title(
    context: &WindowLibraryContext,
    document_title: Option<&str>,
    temporary: bool,
    include_library: bool,
) -> String {
    let base = document_title.map_or_else(
        || context.window_title(),
        |title| {
            if include_library {
                format!("{title} · {} - ThoughtRail", context.library_name)
            } else {
                format!("{title} - ThoughtRail")
            }
        },
    );
    if temporary {
        format!("[{}] {base}", crate::language::pick("临时", "Temporary"))
    } else {
        base
    }
}

fn validate_request(
    context: &WindowLibraryContext,
    input: &WindowDocumentTitleInput,
) -> Result<(), String> {
    if context.library_id != input.library_id
        || context.binding_generation != input.binding_generation
    {
        return Err("窗口已切换想法库，忽略旧显示标题".to_string());
    }
    if input.document_title.as_ref().is_some_and(|title| {
        title.trim().is_empty() || title.len() > 4096 || title.chars().any(char::is_control)
    }) {
        return Err("窗口文档标题无效".to_string());
    }
    if input.tag_view_id.as_deref().is_some_and(|view| {
        input.document_id.is_some()
            || !view.starts_with("tag:")
            || view.len() <= 4
            || view.len() > 8192
    }) {
        return Err("窗口标签范围无效".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn set_window_document_title(
    app: AppHandle,
    window: WebviewWindow,
    input: WindowDocumentTitleInput,
) -> Result<(), String> {
    let state = app.state::<WindowTitles>();
    // The same lock surrounds library rename/switch title commits and rollbacks.
    let mut titles = state.lock();
    let context = app
        .state::<LibraryRegistry>()
        .context_for_window(window.label())?;
    validate_request(&context, &input)?;
    let source = input
        .document_id
        .map(TitleSource::Document)
        .or_else(|| input.tag_view_id.map(TitleSource::Tag));
    let public = source
        .as_ref()
        .is_none_or(|source| source.visible(Path::new(&context.library_path)));
    let document_title = input.document_title.filter(|_| public);
    let temporary = input.temporary && public;
    let title = display_title(
        &context,
        document_title.as_deref(),
        temporary,
        input.include_library,
    );
    window
        .set_title(&title)
        .map_err(|error| format!("无法更新窗口显示标题：{error}"))?;
    titles.update(
        window.label(),
        &context,
        document_title,
        temporary,
        input.include_library,
        source.filter(|_| public),
    );
    Ok(())
}

pub(crate) fn private_document_hidden(app: &AppHandle, library_id: &str, document_id: &str) {
    let state = app.state::<WindowTitles>();
    let mut titles = state.lock();
    for (label, window) in app.webview_windows() {
        let Some(entry) = titles
            .0
            .get(&label)
            .filter(|entry| entry.library_id == library_id)
        else {
            continue;
        };
        let Ok(context) = app.state::<LibraryRegistry>().context_for_window(&label) else {
            continue;
        };
        if context.library_id == library_id
            && entry.source.as_ref().is_some_and(|source| {
                source.removed_by_deposit(Path::new(&context.library_path), document_id)
            })
        {
            titles.clear(&label);
            let _ = window.set_title(&context.window_title());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context() -> WindowLibraryContext {
        WindowLibraryContext {
            window_id: "window-a".into(),
            library_id: "library-a".into(),
            library_name: "测试库".into(),
            library_path: "test".into(),
            binding_generation: 4,
        }
    }

    #[test]
    fn a_late_document_title_cannot_reappear_after_privacy_deposit() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let document = TitleSource::Document("doc".into());
        assert!(!document.visible(root));
        let db = rusqlite::Connection::open(root.join("vault.sqlite3")).unwrap();
        db.execute_batch(
            "CREATE TABLE documents(id TEXT PRIMARY KEY);
             CREATE TABLE private_documents(document_id TEXT PRIMARY KEY);
             CREATE VIEW public_documents AS SELECT * FROM documents
             WHERE id NOT IN (SELECT document_id FROM private_documents);
             INSERT INTO documents VALUES ('doc'),('other');",
        )
        .unwrap();
        assert!(document.visible(root));
        db.execute("INSERT INTO private_documents VALUES ('doc')", [])
            .unwrap();
        assert!(!document.visible(root));
        assert!(TitleSource::Document("other".into()).visible(root));
    }

    #[test]
    fn tag_titles_survive_one_deposit_and_expire_for_live_cached_and_late_reads_after_the_last() {
        let dir = tempfile::tempdir().unwrap();
        let db = rusqlite::Connection::open(dir.path().join("vault.sqlite3")).unwrap();
        db.execute_batch(
            "CREATE TABLE documents(id TEXT PRIMARY KEY, status TEXT);
             CREATE TABLE private_documents(document_id TEXT PRIMARY KEY);
             CREATE VIEW public_documents AS SELECT * FROM documents
             WHERE id NOT IN (SELECT document_id FROM private_documents);
             CREATE TABLE tags(id TEXT PRIMARY KEY, name TEXT);
             CREATE TABLE document_tags(document_id TEXT, tag_id TEXT);
             INSERT INTO documents VALUES ('a','organized'),('b','organized'),('trash','trashed');
             INSERT INTO tags VALUES ('t','共享+A');
             INSERT INTO document_tags VALUES ('a','t'),('b','t'),('trash','t');",
        )
        .unwrap();
        let source = TitleSource::Tag("tag:%E5%85%B1%E4%BA%AB%2BA".into());
        let mut ctx = context();
        ctx.library_path = dir.path().to_string_lossy().into_owned();
        let mut cached = TitleOverrides::default();
        cached.update(
            "main",
            &ctx,
            Some("一图流 · #共享+A".into()),
            false,
            true,
            Some(source.clone()),
        );
        db.execute("INSERT INTO private_documents VALUES ('a')", [])
            .unwrap();
        assert!(!source.removed_by_deposit(dir.path(), "a"));
        assert_eq!(
            cached.title("main", &ctx),
            "一图流 · #共享+A · 测试库 - ThoughtRail"
        );
        db.execute("INSERT INTO private_documents VALUES ('b')", [])
            .unwrap();
        assert!(source.removed_by_deposit(dir.path(), "b"));
        assert!(!source.visible(dir.path()));
        assert_eq!(cached.title("main", &ctx), "测试库 - ThoughtRail");
    }

    #[test]
    fn quick_titles_are_window_local_and_library_rename_and_rollback_keep_them() {
        let mut titles = TitleOverrides::default();
        let mut ctx = context();
        titles.update("main", &ctx, Some("无标题 7".into()), false, false, None);
        assert_eq!(titles.title("main", &ctx), "无标题 7 - ThoughtRail");
        assert_eq!(titles.title("workspace-b", &ctx), "测试库 - ThoughtRail");
        ctx.library_name = "改名库".into();
        assert_eq!(titles.title("main", &ctx), "无标题 7 - ThoughtRail");
        assert_eq!(titles.title("workspace-b", &ctx), "改名库 - ThoughtRail");
        ctx.library_name = "测试库".into();
        assert_eq!(titles.title("main", &ctx), "无标题 7 - ThoughtRail");
        titles.update(
            "main",
            &ctx,
            Some("人工或 AI 新标题".into()),
            false,
            false,
            None,
        );
        assert_eq!(titles.title("main", &ctx), "人工或 AI 新标题 - ThoughtRail");
        titles.update("main", &ctx, None, false, false, None);
        assert_eq!(titles.title("main", &ctx), "测试库 - ThoughtRail");
    }

    #[test]
    fn switched_bindings_never_inherit_old_document_titles_or_late_requests() {
        let mut titles = TitleOverrides::default();
        let mut ctx = context();
        let request = WindowDocumentTitleInput {
            library_id: ctx.library_id.clone(),
            binding_generation: ctx.binding_generation,
            document_title: Some("标题".into()),
            document_id: None,
            tag_view_id: None,
            temporary: false,
            include_library: true,
        };
        assert!(validate_request(&ctx, &request).is_ok());
        titles.update(
            "main",
            &ctx,
            request.document_title.clone(),
            false,
            true,
            None,
        );
        assert_eq!(titles.title("main", &ctx), "标题 · 测试库 - ThoughtRail");
        ctx.library_name = "重命名库".into();
        assert_eq!(titles.title("main", &ctx), "标题 · 重命名库 - ThoughtRail");
        ctx.library_name = "测试库".into();
        ctx.binding_generation += 1;
        assert!(validate_request(&ctx, &request).is_err());
        assert_eq!(titles.title("main", &ctx), "测试库 - ThoughtRail");
        ctx.binding_generation -= 1;
        ctx.library_id = "library-b".into();
        assert!(validate_request(&ctx, &request).is_err());
        assert_eq!(titles.title("main", &ctx), "测试库 - ThoughtRail");
        titles.clear("main");
        assert!(titles.0.is_empty());
    }

    #[test]
    fn temporary_markers_follow_library_rename_and_do_not_leak_to_other_windows() {
        let mut titles = TitleOverrides::default();
        let mut ctx = context();
        titles.update("main", &ctx, None, true, false, None);
        assert_eq!(titles.title("main", &ctx), "[临时] 测试库 - ThoughtRail");
        ctx.library_name = "改名库".into();
        assert_eq!(titles.title("main", &ctx), "[临时] 改名库 - ThoughtRail");
        assert_eq!(titles.title("workspace-b", &ctx), "改名库 - ThoughtRail");
        titles.update("main", &ctx, Some("无标题 8".into()), true, false, None);
        assert_eq!(titles.title("main", &ctx), "[临时] 无标题 8 - ThoughtRail");
        titles.update("main", &ctx, None, false, false, None);
        assert_eq!(titles.title("main", &ctx), "改名库 - ThoughtRail");
    }

    #[test]
    fn malformed_display_titles_are_rejected_without_changing_authority() {
        let ctx = context();
        for title in [" ".to_string(), "line\nbreak".into(), "x".repeat(4097)] {
            assert!(validate_request(
                &ctx,
                &WindowDocumentTitleInput {
                    library_id: ctx.library_id.clone(),
                    binding_generation: ctx.binding_generation,
                    document_title: Some(title),
                    document_id: None,
                    tag_view_id: None,
                    temporary: false,
                    include_library: false,
                }
            )
            .is_err());
        }
        assert_eq!(ctx.library_name, "测试库");
    }
}
