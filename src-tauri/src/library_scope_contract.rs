#[cfg(test)]
mod tests {
    const AI_QUEUE_SOURCE: &str = include_str!("ai_queue.rs");
    const AI_SOURCE: &str = include_str!("ai.rs");
    const ASSET_SOURCE: &str = include_str!("asset.rs");
    const BACKUP_SOURCE: &str = include_str!("backup.rs");
    const CARGO_TOML: &str = include_str!("../Cargo.toml");
    const FRONTEND_IMAGE_EXTENSIONS: &str = include_str!("../../src/imageExtensions.ts");
    const FRONTEND_VAULT_SERVICE: &str = include_str!("../../src/services/vault.ts");
    const FRONTEND_WINDOWING_SERVICE: &str = include_str!("../../src/services/windowing.ts");
    const LIBRARY_CATALOG_SOURCE: &str = include_str!("library_catalog.rs");
    const STORAGE_SOURCE: &str = include_str!("storage.rs");
    const SEMANTIC_SEARCH_SOURCE: &str = include_str!("semantic_search.rs");
    const TAURI_CONFIG: &str = include_str!("../tauri.conf.json");
    const TRANSFER_SOURCE: &str = include_str!("transfer.rs");
    const WINDOWING_SOURCE: &str = include_str!("windowing.rs");

    fn scoped_path_count(source: &str) -> usize {
        source.matches("bound_vault_path(&window)?").count()
            + source.matches("crate::diagnostics::blocking(").count()
            + source.matches("let vault_path = crate::privacy::check_session(&window, &token)?;").count()
            + source
                .matches("crate::diagnostics::blocking_request(")
                .count()
    }

    #[test]
    fn database_command_adapters_cannot_run_on_native_window_thread() {
        for source in [
            STORAGE_SOURCE,
            AI_QUEUE_SOURCE,
            ASSET_SOURCE,
            TRANSFER_SOURCE,
            BACKUP_SOURCE,
            include_str!("draft_lifecycle.rs"),
            include_str!("storage/folder_creation.rs"),
            include_str!("storage/document_moves.rs"),
            include_str!("storage/aggregate_merge.rs"),
            include_str!("storage/organization.rs"),
            include_str!("file_snapshot.rs"),
            include_str!("sync_recovery.rs"),
        ] {
            for command in source.split("#[tauri::command]").skip(1) {
                let signature = command.split('{').next().unwrap();
                assert!(
                    signature.contains("async fn"),
                    "native-thread database command: {signature}"
                );
            }
        }
    }

    #[test]
    fn background_io_captures_calling_library_before_dispatch() {
        let source = include_str!("diagnostics.rs");
        let (_, helper) = source
            .split_once("pub(crate) async fn blocking_request<")
            .unwrap();
        let (helper, _) = helper.split_once("pub(crate) async fn blocking<").unwrap();
        assert!(
            helper.find("bound_vault_path(&window)").unwrap() < helper.find("execute(").unwrap()
        );
        assert!(helper.contains("action(bound)"));
        assert!(!helper.contains("default_vault_path"));
        let (_, worker) = source.split_once("async fn execute<").unwrap();
        let (worker, _) = worker
            .split_once("pub(crate) async fn blocking_request<")
            .unwrap();
        assert!(
            worker.find("spawn_blocking(").unwrap() < worker.find("let result = action()").unwrap()
        );
    }

    fn scoped_storage_commands() -> &'static str {
        let (_, after_initialize) = STORAGE_SOURCE
            .split_once("pub async fn list_documents")
            .expect("storage command section must contain list_documents");
        let (commands, _) = after_initialize
            .split_once("mod tests")
            .expect("storage command section must end before tests");
        commands
    }

    #[test]
    fn every_initialized_storage_command_uses_the_calling_window_binding() {
        let commands = scoped_storage_commands();
        let command_count = commands.matches("#[tauri::command]").count() + 1;
        let scoped_path_count = scoped_path_count(commands);

        assert_eq!(
            scoped_path_count, command_count,
            "every storage command after initialization must resolve its bound window path"
        );
        assert!(!commands.contains("default_vault_path("));
        assert!(!commands.contains("app: AppHandle"));
    }

    #[test]
    fn bootstrap_initialization_binds_before_scoped_commands_run() {
        let (bootstrap, _) = STORAGE_SOURCE
            .split_once("pub async fn list_documents")
            .expect("storage command section must contain list_documents");
        let (_, initialize) = bootstrap
            .rsplit_once("pub async fn initialize_vault")
            .expect("storage command section must contain initialize_vault");

        assert!(initialize.contains("default_vault_path(&app)?"));
        assert!(initialize.contains("bind_window("));
        assert!(initialize.contains("window.label()"));
        assert!(initialize.contains("set_title(&context.window_title())"));
        assert!(initialize.contains("record_successful_library_open("));
        assert!(initialize.contains("Ok(info)"));
    }

    #[test]
    fn startup_inspection_is_read_only_and_binding_transactions_are_explicit() {
        let (production, _) = LIBRARY_CATALOG_SOURCE
            .split_once("mod tests")
            .expect("library catalog source must contain its test module");

        assert_eq!(production.matches("#[tauri::command]").count(), 10);
        let (_, inspection) = production
            .split_once("fn inspect_path(")
            .expect("library catalog must contain read-only inspection");
        let (inspection, _) = inspection
            .split_once("fn cancel_reservation_after_error(")
            .expect("inspection must end before binding transactions");
        assert!(inspection.contains("inspect_existing_vault_at(path)"));
        assert!(!inspection.contains("initialize_vault_at("));
        assert!(inspection.contains("if !path.exists()"));
        assert!(inspection.contains("不会在该位置自动创建空库"));
        assert!(production.contains("NamedTempFile::new_in(parent)"));
        assert!(production.contains(".sync_all()"));
        assert!(production.contains(".persist(path)"));
        assert!(production.contains("reserve_window_binding("));
        assert!(production.contains("commit_window_binding("));
        assert!(production.contains("cancel_reservation_after_error("));
        assert!(production.contains("create_vault_at_empty_path("));
        assert!(production.contains("initialize_bound_library_at("));
        assert!(production.contains("library_root_for_window(window_label)?"));
        assert!(production.contains("pub fn pick_library_directory("));
        assert!(production.contains("pub async fn inspect_library_creation_path("));
        assert!(production.contains("pub async fn switch_library_in_window("));
        assert!(production.contains("commit_window_switch("));
        assert!(production.contains("pub async fn rename_library_in_window("));
        assert!(production.contains("reserve_library_rename("));
        assert!(production.contains("rename_vault_manifest_at("));
        assert!(production.contains("commit_library_rename("));
        assert!(production.contains("LIBRARY_RENAMED_EVENT"));
        let (_, completion) = production
            .split_once("fn complete_window_open(")
            .expect("library open completion must exist");
        let title_position = completion
            .find("window.set_title(")
            .expect("window title must update after binding");
        let catalog_position = completion
            .find("record_successful_library_open(")
            .expect("successful open must update the recent catalog");
        assert!(title_position < catalog_position);
    }

    #[test]
    fn transfer_and_asset_commands_use_the_calling_window_binding() {
        for (name, source, expected_commands) in [
            ("transfer", TRANSFER_SOURCE, 7),
            ("asset", ASSET_SOURCE, 5),
            ("file_snapshot", include_str!("file_snapshot.rs"), 10),
            (
                "resource_maintenance",
                include_str!("resource_maintenance.rs"),
                3,
            ),
            ("file_drop", include_str!("file_drop.rs"), 1),
            ("organization", include_str!("storage/organization.rs"), 1),
            (
                "aggregate_merge",
                include_str!("storage/aggregate_merge.rs"),
                2,
            ),
        ] {
            assert_eq!(
                source.matches("#[tauri::command]").count(),
                expected_commands,
                "{name} command count changed; update the scope contract deliberately"
            );
            assert_eq!(
                scoped_path_count(source),
                expected_commands,
                "every {name} command must resolve the calling window library"
            );
            assert!(!source.contains("default_vault_path("));
            assert!(!source.contains("app: AppHandle"));
        }
    }

    #[test]
    fn organization_watcher_reads_and_notifies_only_its_own_library() {
        let source = include_str!("storage/organization/watch.rs");
        let production = source.split("#[cfg(test)]").next().unwrap();
        assert_eq!(production.matches("#[tauri::command]").count(), 1);
        assert_eq!(scoped_path_count(production), 1);
        assert!(production.contains("crate::storage::bound_library_id(&window)?"));
        // The background thread follows the library's registry entry, never a path
        // or window chosen elsewhere, and tells only that library's windows.
        assert!(production.contains(".bound_library_windows(&state.library_id)"));
        assert!(production.contains("app.emit_to(label.as_str(), ORGANIZATION_STATUS_EVENT"));
        assert!(!production.contains("app.emit("));
        assert!(!production.contains("default_vault_path("));
    }

    #[test]
    fn image_preview_uses_verified_ipc_bytes_instead_of_default_path_scope() {
        let config: serde_json::Value =
            serde_json::from_str(TAURI_CONFIG).expect("Tauri config must be valid JSON");
        assert!(config["app"]["security"].get("assetProtocol").is_none());
        assert!(!CARGO_TOML.contains("protocol-asset"));

        assert!(ASSET_SOURCE.contains("pub async fn read_image_asset("));
        assert!(ASSET_SOURCE.contains("Response::new(bytes)"));
        assert!(!ASSET_SOURCE.contains("pub absolute_path"));
        assert!(FRONTEND_VAULT_SERVICE
            .contains("invoke<ArrayBuffer | Uint8Array | number[]>(\"read_image_asset\""));
        assert!(FRONTEND_VAULT_SERVICE.contains("URL.createObjectURL("));
        assert!(!FRONTEND_VAULT_SERVICE.contains("convertFileSrc"));
        assert!(!FRONTEND_VAULT_SERVICE.contains("absolutePath"));
        assert!(FRONTEND_IMAGE_EXTENSIONS.contains("loadVaultImagePresentation(asset)"));
        assert!(FRONTEND_VAULT_SERVICE.contains("loadVaultImagePreviewUrl(asset).then(url"));
    }

    #[test]
    fn library_background_commands_use_the_calling_window_binding() {
        for (name, source, expected_commands) in [
            ("backup", BACKUP_SOURCE, 5),
            ("semantic_search", SEMANTIC_SEARCH_SOURCE, 5),
            (
                "index_scheduler",
                include_str!("semantic_search/scheduler.rs"),
                2,
            ),
            ("ai_queue", AI_QUEUE_SOURCE, 13),
        ] {
            assert_eq!(
                source.matches("#[tauri::command]").count(),
                expected_commands,
                "{name} command count changed; update the scope contract deliberately"
            );
            assert_eq!(
                scoped_path_count(source),
                expected_commands,
                "every {name} command must resolve the calling window library"
            );
            assert!(!source.contains("default_vault_path("));
            assert!(!source.contains("app: AppHandle"));
        }

        assert!(
            BACKUP_SOURCE.contains("HashMap<String, Arc<Mutex<Option<LastBackupCheck>>>>")
        );
        assert!(AI_QUEUE_SOURCE.contains("library_gates: Mutex<HashMap<String, Arc<Mutex<bool>>>>"));
        assert!(AI_QUEUE_SOURCE.contains("let gate = self.gate_for_library(library_id)?;"));
        assert!(!AI_QUEUE_SOURCE.contains("recovered_libraries: Mutex<HashSet<String>>"));
        assert!(
            SEMANTIC_SEARCH_SOURCE.contains("active_libraries: Mutex<HashSet<(String, PathBuf)>>")
        );
        assert!(BACKUP_SOURCE.contains("context_for_window(window.label())?"));
        assert!(BACKUP_SOURCE.contains("if vault_path != Path::new(&binding.library_path)"));
        assert!(BACKUP_SOURCE.contains(".run_once_at(&binding.library_id, &vault_path"));
        assert_eq!(
            AI_QUEUE_SOURCE
                .matches("bound_library_id(&window)?")
                .count(),
            2
        );
        assert_eq!(
            SEMANTIC_SEARCH_SOURCE
                .matches("bound_library_id(&window)?")
                .count(),
            3
        );
    }

    #[test]
    fn active_ai_task_cancellation_is_scoped_by_library_identity() {
        assert!(AI_SOURCE.contains("tasks: Mutex<HashMap<(String, String), Arc<AiCancellation>>>"));
        assert_eq!(AI_SOURCE.matches("bound_library_id(&window)?").count(), 4);
        assert_eq!(AI_SOURCE.matches("tasks.register_generation(").count(), 3);
        assert!(AI_QUEUE_SOURCE.contains("tasks.with_deleted_queue_tasks("));
        assert_eq!(AI_SOURCE.matches("tasks.finish(&library_id").count(), 3);
        assert!(AI_SOURCE.contains("tasks.cancel(&bound_library_id(&window)?"));
    }

    #[test]
    fn window_change_events_are_library_targeted_and_receiver_filtered() {
        assert!(
            WINDOWING_SOURCE.contains("broadcast_change_from_label(&app, window.label(), input)")
        );
        assert!(WINDOWING_SOURCE.contains(".next_event_route(label)?"));
        assert!(WINDOWING_SOURCE.contains("app.get_webview_window(&target.window_label)"));
        assert!(WINDOWING_SOURCE.contains("target_window.emit(VAULT_CHANGED_EVENT, payload)"));
        assert!(!WINDOWING_SOURCE.contains("app.emit(\n        VAULT_CHANGED_EVENT"));
        for field in [
            "library_id",
            "source_window_uuid",
            "source_window_label",
            "target_binding_generation",
            "sequence",
        ] {
            assert!(
                WINDOWING_SOURCE.contains(field),
                "vault change payload must keep {field}"
            );
        }
        assert!(FRONTEND_WINDOWING_SERVICE.contains("payload.libraryId !== context.libraryId"));
        assert!(FRONTEND_WINDOWING_SERVICE
            .contains("payload.targetBindingGeneration !== context.bindingGeneration"));
        assert!(
            FRONTEND_WINDOWING_SERVICE.contains("payload.sourceWindowUuid === context.windowId")
        );
        assert!(FRONTEND_WINDOWING_SERVICE.contains("payload.sequence <= lastAcceptedSequence"));
    }
}
