use tauri::{plugin::Builder as PluginBuilder, Manager, Url, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

mod storage;
mod transfer;
mod updater;

fn is_allowed_app_url(url: &Url) -> bool {
    if url.scheme() == "tauri" {
        return true;
    }
    matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost")
}

fn guard_plugin() -> tauri::plugin::TauriPlugin<Wry> {
    PluginBuilder::new("bachecalc-guard")
        .setup(|app, _api| match storage::acquire_instance_lock(app) {
            Ok(lock) => {
                app.manage(storage::InstanceLockState::new(lock));
                Ok(())
            }
            Err(msg) => {
                app.dialog()
                    .message(format!(
                        "{}\n\nFermez la fenêtre existante avant d'en ouvrir une autre pour protéger vos données.",
                        msg
                    ))
                    .title("Calculatrice Bâches")
                    .kind(MessageDialogKind::Warning)
                    .blocking_show();
                std::process::exit(2);
            }
        })
        .on_navigation(|_webview, url| is_allowed_app_url(url))
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(guard_plugin())
        .invoke_handler(tauri::generate_handler![
            storage::storage_load,
            storage::storage_save,
            storage::storage_backup_before_restore,
            transfer::export_file,
            transfer::open_existing_pdf,
            transfer::read_existing_pdf,
            transfer::pick_backup_file,
            updater::updater_check,
            updater::updater_install,
        ])
        .run(tauri::generate_context!())
        .expect("erreur au lancement de Calculatrice Bâches");
}

#[cfg(test)]
mod tests {
    use super::is_allowed_app_url;
    use tauri::Url;

    #[test]
    fn allows_only_local_tauri_origins() {
        assert!(is_allowed_app_url(
            &Url::parse("http://tauri.localhost/").unwrap()
        ));
        assert!(is_allowed_app_url(
            &Url::parse("tauri://localhost/index.html").unwrap()
        ));
        assert!(!is_allowed_app_url(
            &Url::parse("https://example.com/").unwrap()
        ));
        assert!(!is_allowed_app_url(
            &Url::parse("file:///C:/Windows/win.ini").unwrap()
        ));
    }
}
