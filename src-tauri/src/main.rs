// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::menu::{Menu, MenuItem, MenuItemKind};
use tauri::{AppHandle, Emitter, Runtime};

mod backup_files;
mod firmware;
mod panels;
mod transport;

use backup_files::{
    backup_folder_choose, backup_folder_get, backup_open, backup_save_as, backup_save_auto,
};
use firmware::commands::{
    firmware_choose_file, firmware_clear_chosen, firmware_info, firmware_scan_drives,
    firmware_write, FirmwareState,
};
use transport::commands::{transport_close, transport_send_data, ActiveConnection};

use transport::gatt::{gatt_connect, gatt_list_devices};
use transport::serial::{serial_connect, serial_list_devices};

const QUIT_ID: &str = "quit";

// Replace the standard Quit item, which ends the app without asking the page about unsaved changes
fn app_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;

    if cfg!(target_os = "macos") {
        if let Some(MenuItemKind::Submenu(app_submenu)) = menu.items()?.first() {
            let quit_position = app_submenu.items()?.len() - 1;
            let label = format!("Quit {}", app.package_info().name);

            app_submenu.remove_at(quit_position)?;
            app_submenu.append(&MenuItem::with_id(app, QUIT_ID, label, true, Some("Cmd+Q"))?)?;
        }
    }

    Ok(menu)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_cli::init())
        .plugin(tauri_plugin_dialog::init())
        .menu(app_menu)
        .setup(|app| {
            app.on_menu_event(|app, event| {
                if event.id() == QUIT_ID {
                    if let Err(e) = app.emit("quit-requested", ()) {
                        println!("Failed to ask the page to quit: {}", e);
                    }
                }
            });

            Ok(())
        })
        .manage(ActiveConnection::default())
        .manage(FirmwareState::default())
        .invoke_handler(tauri::generate_handler![
            transport_send_data,
            transport_close,
            gatt_list_devices,
            gatt_connect,
            serial_list_devices,
            serial_connect,
            firmware_info,
            firmware_choose_file,
            firmware_clear_chosen,
            firmware_scan_drives,
            firmware_write,
            backup_folder_get,
            backup_folder_choose,
            backup_save_auto,
            backup_save_as,
            backup_open,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
