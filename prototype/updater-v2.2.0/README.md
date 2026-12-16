# Kit d'activation Tauri Updater v2 pour la version 2.2.0

Ce dossier contient le code Rust prêt pour activer les mises à jour signées via GitHub Releases (`https://github.com/dev2025-dart/calculatrice-baches/releases/latest/download/latest.json`) dès que la paire de clés Minisign est générée et configurée dans GitHub Secrets.

## Étapes d'activation pour passer en 2.2.0

1. Générer la paire de clés Minisign hors du projet :
   `cargo tauri signer generate -w "$env:USERPROFILE\.tauri\bachecalc.key"`
2. Ajouter `TAURI_SIGNING_PRIVATE_KEY` et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` aux secrets GitHub Actions du dépôt `dev2025-dart/calculatrice-baches`.
3. Copier `updater.rs` vers `src-tauri/src/updater.rs`.
4. Dans `src-tauri/Cargo.toml`, passer à `version = "2.2.0"` et ajouter `tauri-plugin-updater = "2"`.
5. Dans `src-tauri/src/lib.rs`, déclarer `mod updater;`, gérer le verrou avec `app.manage(updater::InstanceLockState(std::sync::Mutex::new(Some(lock))))`, initialiser `.plugin(tauri_plugin_updater::Builder::new().build())` et enregistrer `updater::updater_check` et `updater::updater_install` dans `generate_handler!`.
6. Dans `src-tauri/tauri.conf.json`, passer à `"version": "2.2.0"` et reporter la section `bundle.createUpdaterArtifacts` + `plugins.updater` depuis `src-tauri/tauri.updater.example.json` en insérant la vraie clé publique `.pub`.
7. Dans `src/index.html`, brancher `prototype/bache-updater.js` sur le bouton « Mise à jour », aligner `APP_VERSION` / `DESKTOP_APP_VERSION` sur `'2.2.0'`, puis exécuter tous les tests et publier le tag `v2.2.0`.
