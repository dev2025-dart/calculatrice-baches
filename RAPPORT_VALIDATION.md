# Rapport technique de préparation et de validation Tauri v2

Date : 16 décembre 2026
Projet : `D:\Applications\Calculatrice de bache\tauri-v2`
Cible : Windows 11 x64 (`x86_64-pc-windows-msvc`), Tauri v2, installateur NSIS

## 1. Outils installés et vérifiés

| Outil | Version / Détail | Source / Contrôle |
| --- | --- | --- |
| `rustup` | `1.29.3 (edbc831ce 2026-11-02)` | `https://win.rustup.rs/x86_64` (SHA-256 vérifié : `38027D51D69A5D05493627A0634DBEA52D6CD793C8F072D2373D3F4163EEC7DB`) |
| `rustc` / `cargo` | `1.100.1` (`stable-x86_64-pc-windows-msvc`) | Cible `x86_64-pc-windows-msvc` installée |
| Visual Studio Build Tools 2022 | `17.14.47` (`MSVC 14.44.35207`) | Binaire Microsoft signé, SHA-256 vérifié (`DE480153078779146CADDA957CF99C535A54FAF6EC23BD7BD8B419DE8C55B929`) |
| Windows 11 SDK | `10.0.26100.0` | Composant `Microsoft.VisualStudio.Component.Windows11SDK.26100` |
| `tauri-cli` | `2.13.1` | `cargo install tauri-cli --version "^2" --locked` |
| NSIS (`makensis`) | `v3.13` | `winget` (`NSIS.NSIS`) |
| Node.js (tests) | `v26.14.0` | Déjà présent |

## 2. Fichiers créés ou modifiés dans le projet

- [src-tauri/src/storage.rs](src-tauri/src/storage.rs) : ajout de `BACHECALC_DATA_DIR` (surcharge optionnelle par chemin absolu pour profils de test isolés), extraction des fonctions testables (`load_slot_from_dir`, `save_slot_to_dir`, `backup_in_dir`) et ajout de 6 tests unitaires Rust.
- [src-tauri/src/transfer.rs](src-tauri/src/transfer.rs) : ajustements `clippy` sans changement fonctionnel et ajout de 3 tests unitaires Rust.
- [src-tauri/capabilities/default.json](src-tauri/capabilities/default.json) : ajout minimal de `core:window:allow-close` et `core:window:allow-destroy` pour l'interception de fermeture (`onCloseRequested`) avec flush garanti avant fermeture.
- [prototype/bache-storage-adapter.js](prototype/bache-storage-adapter.js) : ajout de `blockStateWrites(reason)` pour réactiver le blocage d'écriture si une restauration échoue après déblocage.
- [src/bache-storage-adapter.js](src/bache-storage-adapter.js) : copie synchronisée depuis `prototype/bache-storage-adapter.js` pour chargement par le frontend Tauri.
- [src/index.html](src/index.html) : intégration de l'adaptateur de stockage, bootstrap asynchrone, bannière d'erreur de stockage, écran bloquant sur fichier d'état corrompu, export natif (`export_file`) pour devis PDF / rapports PDF / sauvegardes JSON, choix natif (`pick_backup_file`), copie préalable native avant restauration (`storage_backup_before_restore`), gestion de fermeture avec flush, neutralisation de l'auto-update HTML en mode Tauri, conservation intégrale du noyau métier (`<script id="core-script">`) et du repli `localStorage` en navigateur.
- [src-tauri/Cargo.lock](src-tauri/Cargo.lock) : généré par Cargo lors de la compilation.

## 3. Contrôles et tests réellement exécutés

1. **Vérifications Rust** (`D:\Applications\Calculatrice de bache\tauri-v2\src-tauri`) :
   - `cargo fmt --check` : réussi (code 0).
   - `cargo clippy --all-targets -- -D warnings` : réussi (0 avertissement, 0 erreur).
   - `cargo test` : **9/9 tests unitaires réussis** (`storage::tests::*` : 6/6 ; `transfer::tests::*` : 3/3).
2. **Tests unitaires JS de l'adaptateur** (`node prototype/bache-storage-adapter.test.js`) :
   - **17/17 tests réussis, 0 échec**.
3. **Vérifications statiques et E2E réelles dans WebView2 (`bachecalc.exe` debug)** :
   - **20/20 vérifications réussies** : intégrité des fichiers protégés, syntaxe JS (4 scripts + adaptateur), 0 URL distante, aucun nouveau tiret long U+2013/U+2014 (seuls ceux déjà présents dans le HTML original), noyau `<script id="core-script">` identique octet pour octet à l'original (82 646 caractères), premier lancement vierge sans création de dossier ni fichier, `window.__runSelfTests()` 36/36 (calculs, m et cm, tarifs, aller-retours), auto-update désactivée en Tauri et 0 requête réseau externe au clic, génération PDF devis (`Devis_Client_Courant_2026-12-16.pdf`, 9 750 octets) et rapport mensuel (`Rapport_2026-11.pdf`, 6 595 octets) avec logo et tampon, validation enveloppe `bachecalc-backup` v1 et refus après altération SHA-256, interception fermeture fenêtre (`close()`) avec flush et sortie propre (code 0), 0 erreur console ou violation CSP, aucun fichier `.tmp-` résiduel, persistance complète après réouverture (thème sombre, mode `baches`, entreprise, tarifs, logo, tampon, client, lignes, historique, rapports), déterminisme du PDF après rechargement, erreur d'écriture simulée (fichier en lecture seule) visible sans écrasement puis reprise après rétablissement, blocage au démarrage sur état JSON corrompu avec conservation du fichier et sauvegarde préalable (`pre-restore_*.json`) contenant le texte corrompu exact.
4. **Repli navigateur et dialogues natifs Win32** :
   - Ouverture de `src/index.html` sous Microsoft Edge headless via HTTP local : `window.__TAURI__` absent, 36/36 auto-tests réussis, écriture dans `localStorage['bachecalc.state.v2']` et `localStorage['bachecalc.mode']` vérifiée.
   - Annulation réelle des fenêtres Win32 natives `export_file` (`Enregistrer le fichier` -> `{ saved: false }`) et `pick_backup_file` (`Choisir une sauvegarde Calculatrice Bâches` -> `{ canceled: true }`).
5. **Installateur NSIS en environnement isolé** :
   - Génération via `cargo tauri build --bundles nsis` réussie (`2 204 142` octets).
   - Installation silencieuse dans un dossier temporaire isolé (`/S /D=...`), lancement de l'exécutable installé avec `BACHECALC_DATA_DIR` externe, persistance vérifiée avant et après réinstallation par-dessus, désinstallation propre (`/S`) sans suppression des données externes.

## 4. Tests non exécutés et raisons

- **Importation de votre sauvegarde JSON réelle** : fichier non présent dans le dossier de projet ; aucune recherche globale sur le disque ni simulation n'a été effectuée. La restauration réelle doit être lancée manuellement dans l'application.
- **Validation interactive d'enregistrement et sélection d'un fichier via dialogue natif Windows** : l'annulation des dialogues natifs a été testée réellement sur les boîtes Win32, mais la sélection effective d'un chemin de destination dans l'explorateur Windows reste à confirmer manuellement en usage réel (l'écriture atomique sous-jacente a été testée côté Rust et E2E).
- **Signature Authenticode et mise à jour via GitHub** : volontairement exclues de cette phase selon les consignes.

## 5. Artefacts et empreintes SHA-256

- Installateur EXE : `D:\Applications\Calculatrice de bache\tauri-v2\src-tauri\target\release\bundle\nsis\Calculatrice Bâches_2.1.0_x64-setup.exe` (`2 204 142` octets)
  - SHA-256 : `2A224406ECE0734E04EF67B29EF9FAF3B3849BDB5B93D1EE9B3BCA7363711FA8`
  - Signature Authenticode : `NotSigned` (non signé à cette phase)
- Binaire release : `D:\Applications\Calculatrice de bache\tauri-v2\src-tauri\target\release\bachecalc.exe` (`9 587 712` octets)
  - SHA-256 : `FE4E8FD6B733518389BFEC3DE6AC6D6CD9FBA470628C1FE4B16945B23C207F70`
- HTML protégé (inchangé) : `D:\Applications\Calculatrice de bache\Calculatrice_Baches.html`
  - SHA-256 : `1B75AA6753C6107F5BCC6B4A99A0772AB0390AC4B791FD70F490FD59CC1BDE55`
- Sauvegarde originale protégée (inchangée) : `D:\Applications\Calculatrice de bache - sauvegarde originale\Calculatrice_Baches.original-2026-12-16.html`
  - SHA-256 : `8EB3005004EBE36B6E076A112518CE62E5E2460A5568F408DF416401166344C6`
