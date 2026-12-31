mod agent_cli;
pub use agent_cli::run_agent_cli;
mod ai;
mod ai_queue;
mod app_icon;
mod asset;
mod backdrop;
mod backup;
#[cfg(test)]
mod capability_contract;
mod credentials;
#[cfg(test)]
mod csp_contract;
mod diagnostics;
mod docx;
mod file_drop;
mod file_snapshot;
mod file_times;
mod fonts;
mod language;
mod launch_requests;
mod library_catalog;
mod library_registry;
#[cfg(test)]
mod library_scope_contract;
#[cfg(all(feature = "manual-acceptance", not(debug_assertions)))]
compile_error!("人工验收功能只能编入隔离的开发构建");
#[cfg(feature = "manual-acceptance")]
mod manual_acceptance;
#[cfg(feature = "manual-acceptance")]
pub use manual_acceptance::prepare_manual_acceptance;

mod markdown_compat;
mod paragraph_refs;
mod privacy;
mod resource_maintenance;
mod semantic_search;
mod shortcut_icons;
mod storage;
mod sync_recovery;
mod transfer;
mod settings_transfer;
mod webview_health;
#[cfg(windows)]
mod webview_scale;
mod window_cleanup;
mod window_sessions;
mod window_title;
mod windowing;
mod windows_files;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(app_icon::AppIconState::default())
        .manage(shortcut_icons::ShortcutIconState::default())
        .manage(webview_health::WebviewHealth::default())
        .manage(window_sessions::WindowSessions::default())
        .setup(|app| {
            language::follow_system();
            diagnostics::initialize_for_app(app.handle());
            if let Err(error) = window_sessions::initialize(app.handle()) {
                eprintln!("{error}");
            }
            for window in app.webview_windows().values() {
                webview_health::install(window);
                if let Err(error) = app_icon::apply_to_window(window) {
                    eprintln!("{error}");
                }
            }
            Ok(())
        })
        .manage(launch_requests::LaunchRequests::default())
        .manage(launch_requests::RecentWindows::default())
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            launch_requests::receive_repeat_launch(app, args);
        }))
        .manage(ai::AiTaskRegistry::default())
        .manage(ai_queue::AiQueueRecoveryState::default())
        .manage(backup::BackupScheduleState::default())
        .manage(sync_recovery::SyncRecoveryState::default())
        .manage(library_registry::LibraryRegistry::default())
        .manage(window_title::WindowTitles::default())
        .manage(privacy::PrivateAccess::default())
        .manage(semantic_search::EmbeddingMaintenanceState::default())
        .invoke_handler(tauri::generate_handler![
            #[cfg(feature = "manual-acceptance")]
            manual_acceptance::manual_acceptance_status,
            #[cfg(feature = "manual-acceptance")]
            manual_acceptance::restore_manual_acceptance,
            #[cfg(feature = "manual-acceptance")]
            manual_acceptance::manual_acceptance_author_preferences,
            language::set_interface_language,
            privacy::unlock_private_panel,
            privacy::lock_private_panel,
            privacy::private_shortcuts,
            privacy::set_private_shortcuts,
            privacy::search_private_documents,
            privacy::read_private_document,
            privacy::save_private_document,
            privacy::restore_private_document,
            privacy::acknowledge_private_deposit,
            privacy::deposit_private_document,
            window_sessions::restore_window_session,
            window_sessions::present_restored_window,
            window_sessions::workspaces::catalog::workspace_overview,
            window_sessions::workspaces::catalog::workspace_pins,
            window_sessions::workspaces::dispatch::workspace_action,
            window_sessions::workspaces::dispatch::take_workspace_request,
            window_sessions::workspaces::dispatch::accept_workspace_layout,
            window_sessions::workspaces::dispatch::finish_workspace_request,
            window_sessions::workspaces::catalog::remember_closed_tab,
            window_sessions::wait_for_restored_window_frame,
            window_sessions::minimize_restored_window,
            window_sessions::recover_window_bodies,
            window_sessions::save_window_session,
            window_sessions::window_close_mode,
            window_sessions::close_all_windows,
            window_sessions::commit_window_close,
            window_sessions::cancel_window_session_close,
            diagnostics::diagnostics_index,
            diagnostics::diagnostics_event,
            diagnostics::open_diagnostics_directory,
            diagnostics::record_frontend_timing,
            diagnostics::record_frontend_error,
            diagnostics::mark_diagnostic_moment,
            diagnostics::annotate_diagnostic_moment,
            diagnostics::set_diagnostic_detail_mode,
            diagnostics::prepare_diagnostic_report,
            diagnostics::save_diagnostic_report,
            sync_recovery::probe_vault_sync,
            launch_requests::take_launch_requests,
            launch_requests::startup_window_options,
            launch_requests::resolve_startup_folder,
            window_title::set_window_document_title,
            fonts::list_local_font_families,
            file_drop::prepare_file_drop,
            file_snapshot::import_file_snapshot,
            file_snapshot::create_text_attachment,
            file_snapshot::get_resource_preferences,
            resource_maintenance::scan_resources,
            resource_maintenance::clean_resources,
            resource_maintenance::schedule_resource_cleanup,
            file_snapshot::set_resource_preferences,
            file_snapshot::get_file_snapshot,
            file_snapshot::compare_file_snapshot,
            file_snapshot::update_file_snapshot,
            file_snapshot::open_file_snapshot,
            file_snapshot::copy_file_snapshot,
            file_snapshot::reveal_file_snapshot,
            app_icon::get_app_icon,
            app_icon::save_app_icon,
            backdrop::save_backdrop,
            backdrop::read_backdrop,
            backdrop::prune_backdrops,
            shortcut_icons::preview_shortcut_icons,
            shortcut_icons::sync_shortcut_icons,
            backup::run_scheduled_backup,
            backup::create_manual_backup,
            backup::list_backups,
            backup::run_restore_drill,
            backup::open_backup_directory,
            ai::list_ollama_models,
            ai::list_cloud_ai_models,
            ai::generate_document_title,
            ai::private_title::prepare_private_title,
            ai::private_title::confirm_private_title,
            ai::generate_polish_proposal,
            ai::generate_organization_proposal,
            ai::validate_polish_protected_terms,
            ai::cancel_ai_task,
            credentials::list_cloud_ai_credential_statuses,
            credentials::save_cloud_ai_credential,
            credentials::delete_cloud_ai_credential,
            ai_queue::list_ai_queue,
            ai_queue::delete_ai_queue_history,
            ai_queue::enqueue_ai_jobs,
            ai_queue::set_ai_queue_paused,
            ai_queue::release_ai_batch,
            ai_queue::recover_interrupted_ai_jobs,
            ai_queue::claim_next_ai_job,
            ai_queue::complete_ai_job,
            ai_queue::fail_ai_job,
            ai_queue::retry_ai_job,
            ai_queue::skip_ai_job,
            ai_queue::resolve_ai_job,
            ai_queue::apply_ai_title_job,
            ai_queue::side::apply_side_ai_job,
            asset::list_image_assets,
            asset::import_image_asset,
            asset::remember_copied_image,
            asset::copied_image_for_paste,
            asset::read_image_asset,
            semantic_search::get_embedding_index_status,
            semantic_search::rebuild_embedding_index,
            semantic_search::run_daily_embedding_maintenance,
            semantic_search::scheduler::configure_embedding_maintenance,
            semantic_search::scheduler::notify_embedding_activity,
            semantic_search::delete_embedding_index,
            semantic_search::semantic_search,
            library_registry::get_window_library_context,
            library_catalog::get_library_startup_state,
            library_catalog::inspect_library_path,
            library_catalog::inspect_library_creation_path,
            library_catalog::list_known_libraries,
            library_catalog::open_library_in_window,
            library_catalog::create_library_in_window,
            library_catalog::switch_library_in_window,
            library_catalog::rename_library_in_window,
            library_catalog::resume_bound_library_in_window,
            library_catalog::pick_library_directory,
            storage::initialize_vault,
            storage::folder_documents::folder_empty_documents,
            storage::folder_documents::name_folder_documents,
            storage::folder_documents::reverse_folder_titles,
            storage::folder_documents::system_idle_seconds,
            storage::folder_documents::store_proposed_title,
            storage::folder_documents::adopt_proposed_titles,
            paragraph_refs::capture_paragraph_reference,
            paragraph_refs::read_paragraph_references,
            storage::list_documents,
            storage::get_active_document,
            storage::list_folders,
            storage::organization::watch::watch_organization,
            storage::organization::organize_library,
            storage::create_folder,
            storage::folder_actions::perform_folder_action,
            storage::folder_actions::undo_folder_action,
            storage::folder_creation::get_folder_creation_defaults,
            storage::folder_creation::set_folder_creation_defaults,
            storage::rename_folder,
            storage::delete_folder,
            storage::move_document,
            storage::document_moves::move_documents,
            storage::set_folder_sort_mode,
            storage::reorder_documents,
            storage::reorder_folders,
            storage::move_library_tree_item,
            storage::undo_library_tree_scopes,
            storage::document_moves::undo_document_move,
            storage::undo_folder_rename,
            storage::undo_document_title,
            storage::undo_created_folder,
            storage::redo_created_folder,
            storage::list_collections,
            storage::create_collection,
            storage::rename_collection,
            storage::delete_collection,
            storage::set_collection_sort_mode,
            storage::reorder_collection_documents,
            storage::get_aggregate_snapshot,
            storage::create_aggregate_folder,
            storage::rename_aggregate_folder,
            storage::delete_aggregate_folder,
            storage::aggregate_merge::merge_aggregate_folders,
            storage::aggregate_merge::undo_aggregate_merge,
            storage::set_aggregate_capacity,
            storage::set_aggregate_sort_mode,
            storage::reorder_aggregate_documents,
            storage::move_aggregate_tree_item,
            storage::assign_document_to_aggregate,
            storage::auto_assign_document_to_aggregate,
            storage::remove_document_from_aggregate,
            storage::list_document_relations,
            storage::create_document_relation,
            storage::delete_document_relation,
            storage::list_folder_flow_view_states,
            storage::save_folder_flow_view_state,
            storage::list_trashed_documents,
            storage::create_document,
            storage::save_document_checked,
            storage::side_drafts::list_side_drafts,
            storage::side_drafts::mutate_side_draft,
            storage::side_drafts::save_side_draft,
            storage::side_drafts::history::read_side_draft_history,
            storage::side_drafts::history::restore_side_draft_revision,
            storage::replace_documents_atomically,
            storage::save_document_view_state,
            storage::trash_document,
            storage::retain_document,
            storage::draft_lifecycle::register_open_documents,
            storage::draft_lifecycle::stage_document_window_close,
            storage::draft_lifecycle::cancel_document_window_close,
            storage::draft_lifecycle::close_document_tab,
            storage::restore_trashed_document,
            storage::restore_trashed_documents_checked,
            storage::retrash_documents_checked,
            storage::permanently_delete_trashed_document,
            storage::list_revisions,
            storage::restore_revision,
            storage::list_title_revisions,
            storage::restore_title_revision,
            storage::apply_ai_title,
            storage::apply_manual_title,
            storage::update_manual_organization,
            storage::add_manual_tags,
            storage::prepare_ai_organization,
            storage::apply_ai_organization,
            storage::list_organization_revisions,
            storage::restore_organization_revision,
            storage::list_tags,
            storage::rename_tag,
            storage::add_tag_alias,
            storage::remove_tag_alias,
            storage::merge_tags,
            storage::list_tag_merge_revisions,
            storage::undo_tag_merge,
            storage::apply_ai_polish,
            storage::acknowledge_polish_candidate,
            storage::save_polish_candidate,
            storage::get_pending_polish_candidate,
            storage::get_latest_applied_polish_candidate,
            storage::reapply_polish_candidate,
            storage::discard_polish_candidate,
            transfer::import_text_files,
            transfer::import_text_folder,
            transfer::import_docx_files,
            transfer::export_document_markdown,
            transfer::export_private_document_markdown,
            transfer::export_documents_markdown,
            transfer::export_markdown_scope,
            settings_transfer::read_portable_library_settings,
            settings_transfer::apply_portable_library_settings,
            settings_transfer::finish_library_settings_import,
            settings_transfer::choose_library_settings_file,
            settings_transfer::save_library_settings_file,
            windowing::open_workspace_window,
            windowing::is_last_app_window,
            windowing::broadcast_vault_change,
        ])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                launch_requests::focused(window.app_handle(), window.label());
                window_sessions::focused(window.app_handle(), window.label());
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                window_sessions::note_close_without_waiting(window.app_handle(), window.label());
                if webview_health::close_requested(window) {
                    api.prevent_close();
                }
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window_cleanup::destroyed(window.app_handle(), window.label());
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build ThoughtRail")
        .run(|_app, event| {
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                if window_cleanup::pending() {
                    api.prevent_exit();
                }
            }
        });
}
