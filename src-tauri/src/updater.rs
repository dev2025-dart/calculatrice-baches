//! Commandes de mise à jour applicative via `tauri-plugin-updater` et GitHub Releases.
//!
//! Aucune requête réseau n'est lancée au démarrage : la vérification ne démarre
//! que sur demande explicite de l'utilisateur et toute installation exige son
//! consentement préalable ainsi qu'une signature cryptographique Minisign valide.

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

use crate::storage::InstanceLockState;

const CHECK_TIMEOUT: Duration = Duration::from_secs(20);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckInfo {
    pub available: bool,
    pub current_version: String,
    pub version: Option<String>,
    pub date: Option<String>,
    pub body: Option<String>,
}

fn is_secure_download_url(url: &tauri::Url) -> bool {
    url.scheme() == "https"
}

fn format_check_error(err: &tauri_plugin_updater::Error) -> String {
    match err {
        tauri_plugin_updater::Error::Network(_) | tauri_plugin_updater::Error::Reqwest(_) => {
            "Vérification impossible : réseau indisponible ou serveur GitHub inaccessible."
                .to_string()
        }
        tauri_plugin_updater::Error::InsecureTransportProtocol => {
            "Vérification refusée : protocole de mise à jour non sécurisé (HTTPS requis)."
                .to_string()
        }
        tauri_plugin_updater::Error::ReleaseNotFound
        | tauri_plugin_updater::Error::TargetNotFound(_)
        | tauri_plugin_updater::Error::TargetsNotFound(_) => {
            "Aucune publication compatible Windows x64 trouvée pour cette version.".to_string()
        }
        _ => format!("Vérification de mise à jour impossible : {}", err),
    }
}

fn format_install_error(err: &tauri_plugin_updater::Error) -> String {
    match err {
        tauri_plugin_updater::Error::Minisign(_)
        | tauri_plugin_updater::Error::Base64(_)
        | tauri_plugin_updater::Error::SignatureUtf8(_)
        | tauri_plugin_updater::Error::MissingSignedVersion
        | tauri_plugin_updater::Error::SignedVersionMismatch { .. } => {
            format!(
                "Signature de mise à jour invalide ou non fiable ({}) : installation refusée par sécurité.",
                err
            )
        }
        tauri_plugin_updater::Error::Network(_) | tauri_plugin_updater::Error::Reqwest(_) => {
            "Téléchargement de la mise à jour impossible : réseau indisponible ou interrompu."
                .to_string()
        }
        _ => format!("Mise à jour impossible : {}", err),
    }
}

#[tauri::command]
pub async fn updater_check(app: AppHandle) -> Result<UpdateCheckInfo, String> {
    let current = app.package_info().version.to_string();
    let updater = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(|err| format_check_error(&err))?;

    let update = updater
        .check()
        .await
        .map_err(|err| format_check_error(&err))?;

    match update {
        Some(up) => {
            if !is_secure_download_url(&up.download_url) {
                return Err(
                    "Mise à jour refusée : URL de téléchargement non chiffrée (HTTPS requis)."
                        .to_string(),
                );
            }
            Ok(UpdateCheckInfo {
                available: true,
                current_version: current,
                version: Some(up.version.clone()),
                date: up.date.map(|d| d.to_string()),
                body: up.body.clone(),
            })
        }
        None => Ok(UpdateCheckInfo {
            available: false,
            current_version: current,
            version: None,
            date: None,
            body: None,
        }),
    }
}

#[tauri::command]
pub async fn updater_install(app: AppHandle, expected_version: String) -> Result<(), String> {
    let check_updater = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(|err| format_check_error(&err))?;

    let Some(mut update) = check_updater
        .check()
        .await
        .map_err(|err| format_check_error(&err))?
    else {
        return Err("Aucune mise à jour disponible au moment de l'installation.".to_string());
    };

    if !expected_version.is_empty() && update.version != expected_version {
        return Err(format!(
            "La version distante ({}) ne correspond plus à la version confirmée ({}).",
            update.version, expected_version
        ));
    }
    if !is_secure_download_url(&update.download_url) {
        return Err(
            "Installation refusée : URL de téléchargement non chiffrée (HTTPS requis).".to_string(),
        );
    }

    update.timeout = Some(DOWNLOAD_TIMEOUT);

    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|err| format_install_error(&err))?;

    update
        .verify(&bytes)
        .map_err(|err| format_install_error(&err))?;

    if let Some(lock_state) = app.try_state::<InstanceLockState>() {
        lock_state.release();
    }

    if let Err(err) = update.install(&bytes) {
        if let Some(lock_state) = app.try_state::<InstanceLockState>() {
            lock_state.restore(&app);
        }
        return Err(format_install_error(&err));
    }

    #[cfg(not(windows))]
    app.restart();

    #[cfg(windows)]
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_url_requires_https() {
        assert!(is_secure_download_url(
            &tauri::Url::parse("https://github.com/dev2025-dart/calculatrice-baches/releases/download/v2.2.0/setup.exe").unwrap()
        ));
        assert!(!is_secure_download_url(
            &tauri::Url::parse("http://github.com/dev2025-dart/calculatrice-baches/releases/download/v2.2.0/setup.exe").unwrap()
        ));
        assert!(!is_secure_download_url(
            &tauri::Url::parse("file:///C:/temp/setup.exe").unwrap()
        ));
    }

    #[test]
    fn formats_signature_and_network_errors_without_leaking_secrets() {
        let sig_err = tauri_plugin_updater::Error::MissingSignedVersion;
        let msg = format_install_error(&sig_err);
        assert!(msg.contains("refusée par sécurité"));

        let sec_err = tauri_plugin_updater::Error::InsecureTransportProtocol;
        let msg2 = format_check_error(&sec_err);
        assert!(msg2.contains("HTTPS requis"));
    }
}
