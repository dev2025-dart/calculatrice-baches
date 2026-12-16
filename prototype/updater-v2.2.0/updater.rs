//! Module Rust prêt pour l'activation de Tauri Updater v2 en version 2.2.0+.
//!
//! Ne pas compiler tant que `tauri-plugin-updater = "2"` n'est pas ajouté à
//! `src-tauri/Cargo.toml` et que `plugins.updater` (`pubkey` + `endpoints`) n'est
//! pas configuré dans `src-tauri/tauri.conf.json`.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

use crate::storage::InstanceLock;

/// Conteneur permettant de libérer explicitement le verrou OS juste avant `app.restart()`.
pub struct InstanceLockState(pub Mutex<Option<InstanceLock>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckInfo {
    pub available: bool,
    pub current_version: String,
    pub version: Option<String>,
    pub date: Option<String>,
    pub body: Option<String>,
}

/// Vérifie sur GitHub Releases (`latest.json`) si une version signée plus récente
/// existe. N'installe rien et ne modifie aucun fichier utilisateur.
#[tauri::command]
pub async fn updater_check(app: AppHandle) -> Result<UpdateCheckInfo, String> {
    let current = app.package_info().version.to_string();
    let updater = app
        .updater()
        .map_err(|err| format!("Initialisation de la mise à jour impossible : {}", err))?;

    let update = updater
        .check()
        .await
        .map_err(|err| format!("Vérification de mise à jour impossible : {}", err))?;

    match update {
        Some(up) => Ok(UpdateCheckInfo {
            available: true,
            current_version: current,
            version: Some(up.version.clone()),
            date: up.date.map(|d| d.to_string()),
            body: up.body.clone(),
        }),
        None => Ok(UpdateCheckInfo {
            available: false,
            current_version: current,
            version: None,
            date: None,
            body: None,
        }),
    }
}

/// Télécharge, vérifie cryptographiquement la signature Minisign et installe la
/// mise à jour confirmée par l'utilisateur, puis redémarre l'application.
#[tauri::command]
pub async fn updater_install(app: AppHandle, expected_version: String) -> Result<(), String> {
    let updater = app
        .updater()
        .map_err(|err| format!("Initialisation de la mise à jour impossible : {}", err))?;

    let Some(update) = updater
        .check()
        .await
        .map_err(|err| format!("Vérification préalable impossible : {}", err))?
    else {
        return Err("Aucune mise à jour disponible au moment de l'installation.".to_string());
    };

    if !expected_version.is_empty() && update.version != expected_version {
        return Err(format!(
            "La version distante ({}) ne correspond plus à la version confirmée ({}).",
            update.version, expected_version
        ));
    }

    // `download_and_install` vérifie obligatoirement la signature Minisign (.sig)
    // avec la clé publique de tauri.conf.json avant d'exécuter l'installeur NSIS.
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|err| format!("Échec du téléchargement ou de la signature : {}", err))?;

    // Libère explicitement le descripteur de verrou mono-instance avant le redémarrage.
    if let Some(lock_state) = app.try_state::<InstanceLockState>() {
        if let Ok(mut guard) = lock_state.0.lock() {
            drop(guard.take());
        }
    }

    app.restart();
}
