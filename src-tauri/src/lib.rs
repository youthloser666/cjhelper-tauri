mod commands;
mod master_excel;
mod master_parser;
mod street_view;
mod telegram_txt;
mod wa_bridge;

use commands::*;
use master_excel::*;
use street_view::*;
use telegram_txt::*;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            parse_pasted_table,
            snapshot_data,
            reset_snapshot,
            clear_data,
            check_site_status,
            wa_status,
            wa_groups,
            wa_broadcast,
            wa_start_server,
            wa_logout,
            pick_db_file,
            load_db_excel,
            lookup_site,
            get_down_sites_coords,
            get_wa_config,
            save_wa_groups,
            get_wa_te_contacts,
            save_wa_te_contacts,
            load_te_contacts_excel,
            update_site_db,
            reassign_te_db,
            export_db,
            open_url,
            resolve_street_view_pano,
            find_nearest_sites,
            pick_json_file,
            save_changes_json_file,
            read_json_file,
            apply_site_changes,
            handover_sites_batch,
            load_mplane_excel,
            load_idpel_excel,
            auto_load_default_dbs,
            get_default_telegram_download_dir,
            pick_telegram_watch_folder,
            scan_latest_telegram_txt,
            pick_master_excel_file,
            scan_latest_master_excel,
            load_master_excel
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                wa_bridge::stop_existing_wa_server();
            }
        });
}
