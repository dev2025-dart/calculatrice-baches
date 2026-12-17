# Calculatrice Bâches (Tauri v2)

Application Windows de bureau (Tauri v2 + Rust + interface HTML autonome) pour le calcul de surfaces/tarifs de bâches, l'archivage de devis, les rapports mensuels et l'export PDF **100 % hors ligne**.

Version actuelle : **2.2.2** (cible `x86_64-pc-windows-msvc`, installateur Windows NSIS, mise à jour signée via GitHub Releases).

## 1. Principes de fonctionnement et protection des données

- **Utilisation quotidienne hors ligne** : aucune URL distante, aucun appel réseau au démarrage ou pendant les calculs, les devis et les PDF.
- **Données locales indépendantes sur chaque PC** : stockées dans `%LOCALAPPDATA%\com.bachecalc.app\data` (`bachecalc.state.v2.json`, `bachecalc.mode.json` et `backups\pre-restore_*.json`), en dehors du répertoire d'installation.
- **Écritures atomiques et verrouillage** : verrou OS exclusif mono-instance (`.bachecalc.lock`), `Mutex` interne, fichier temporaire unique avec `sync_all` puis remplacement atomique.
- **Fichiers HTML d'origine** : le HTML autonome historique (`..\Calculatrice_Baches.html`) et la sauvegarde originale restent séparés et intouchables.

## 2. Prérequis de compilation (Windows 11 x64)

- **Rust stable** >= 1.94 (testé avec `rustc 1.100.1`, `cargo 1.100.1`) et cible `x86_64-pc-windows-msvc`
- **Visual Studio Build Tools 2022** avec C++ (`Microsoft.VisualStudio.Component.VC.Tools.x86.x64`) et **Windows 11 SDK** (`10.0.26100.0`)
- **Tauri CLI v2** (`cargo install tauri-cli --version "^2" --locked`, testé en `2.13.1`)
- **NSIS** (`v3.13`, requis uniquement pour produire l'installateur `.exe`)
- **WebView2 Runtime** (inclus sous Windows 11)
- **Node.js** (facultatif, uniquement pour les scripts de test JS et de pré-publication)

## 3. Structure du projet

```text
tauri-v2/
  .gitignore                        Exclusions Git (target, gen, données, clés, binaires)
  .github/workflows/release.yml     Workflow GitHub Actions modèle (build + signature + Release)
  README.md                         Documentation principale
  RELEASE_PROCEDURE.md              Procédure de versionnement, secrets et checklist de publication
  ARCHITECTURE_MISES_A_JOUR.md      Architecture officielle Tauri Updater v2 + GitHub Releases
  MIGRATION.md                      Dossier technique initial de migration
  RAPPORT_VALIDATION.md             Validation initiale (v2.1.0)
  RAPPORT_AUDIT_SECURITE.md         Audit sécurité & fiabilisation (v2.1.0 -> v2.1.1)
  RAPPORT_PREPARATION_GITHUB.md     Rapport de préparation GitHub & architecture Updater
  prototype/
    bache-storage-adapter.js        Adaptateur stockage local / localStorage
    bache-storage-adapter.test.js   Tests Node de l'adaptateur (17 tests)
    bache-updater.js                Prototype du coordinateur de mise à jour Tauri Updater v2
    bache-updater.test.js           Tests Node du mécanisme de mise à jour (simulations)
    check-publish-safety.js         Vérification locale avant publication GitHub
  src/
    index.html                      Interface HTML/CSS/JS autonome avec adaptateur Tauri et dialogue de mise à jour
    bache-storage-adapter.js        Copie servie dans frontendDist
    bache-updater.js                Coordinateur de mise à jour Tauri Updater v2
  src-tauri/
    Cargo.toml / Cargo.lock         Dépendances Rust (tauri 2.13.1, tauri-plugin-dialog 2.9.0, tauri-plugin-updater 2.14.1, serde 1.0.230)
    tauri.conf.json                 Configuration fenêtre, CSP stricte, bundle NSIS, updater Minisign
    tauri.updater.example.json      Modèle documentaire de référence pour Tauri Updater v2
    capabilities/default.json       Permissions minimales de la fenêtre main
    icons/                          Icônes Windows (.ico, .png)
    src/
      main.rs                       Point d'entrée Windows
      lib.rs                        Enregistrement des commandes, verrou d'instance, garde navigation
      storage.rs                    Stockage atomique, lecture bornée, verrou OS, tests unitaires
      transfer.rs                   Export/import via dialogues natifs et assainissement des noms
      updater.rs                    Commandes `updater_check` / `updater_install` (HTTPS + Minisign)
```

## 4. Commandes de vérification et de compilation

Depuis `tauri-v2\src-tauri` :

```powershell
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cargo audit
cargo tauri build --bundles nsis
```

Depuis `tauri-v2` (tests JavaScript et contrôle avant publication) :

```powershell
node prototype/bache-storage-adapter.test.js
node prototype/bache-updater.test.js
node prototype/check-publish-safety.js
```

## 5. Installation et migration des données

1. Exécutez l'installateur NSIS produit dans `src-tauri\target\release\bundle\nsis\` (référence `2.1.0` ou version durcie `2.1.1`).
2. Sur un nouvel ordinateur, importez votre sauvegarde JSON (`bachecalc-backup` v1) via **Paramètres > Sauvegarde > Choisir un fichier de sauvegarde...**.
3. Lors d'une mise à jour entre versions (par exemple `2.1.0` -> `2.1.1`), les données dans `%LOCALAPPDATA%\com.bachecalc.app\data` sont conservées en dehors du dossier d'installation.

## 6. Sécurité et mises à jour futures

- CSP stricte (`default-src 'self'`, `script-src 'self'`, `connect-src 'self' ipc: http://ipc.localhost`, `object-src 'none'`, `frame-src 'none'`), `dragDropEnabled: false`, blocage Rust de navigation externe (`on_navigation`).
- Les mises à jour utilisent `tauri-plugin-updater` v2 (`2.14.1`) uniquement sur clic explicite sur « Mise à jour », avec vérification cryptographique Minisign (`requireSignedVersion: true`) et consentement utilisateur préalable. Voir [ARCHITECTURE_MISES_A_JOUR.md](ARCHITECTURE_MISES_A_JOUR.md) et [RELEASE_PROCEDURE.md](RELEASE_PROCEDURE.md).
