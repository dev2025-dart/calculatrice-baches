# Rapport d'audit de sécurité et de fiabilisation - Calculatrice Bâches (v2.1.0 -> v2.1.1)

Date : 16 décembre 2026
Périmètre audité : `D:\Applications\Calculatrice de bache\tauri-v2`
Référence antérieure conservée intacte : `Calculatrice Bâches_2.1.0_x64-setup.exe`
Nouvelle version produite : **2.1.1** (`Calculatrice Bâches_2.1.1_x64-setup.exe`)
Sauvegarde des fichiers v2.1.0 avant modification : `D:\Applications\Calculatrice de bache\tauri-v2\backup-audit-2.1.0`

---

## 1. Risques identifiés lors de l'audit

| ID | Gravité | Domaine | Constat et justification | Statut après v2.1.1 |
| --- | --- | --- | --- | --- |
| R-01 | **Élevée** | Conflit multi-instances | En v2.1.0, le verrou `Mutex` côté Rust ne protégeait qu'un seul processus. Lancer deux fenêtres simultanément permettait au dernier écrivain d'écraser `bachecalc.state.v2.json` et `bachecalc.mode.json` et pouvait provoquer des erreurs d'accès WebView2 sur le même dossier `EBWebView`. | **Corrigé** (`acquire_instance_lock` OS dans `storage.rs` + `guard_plugin` dans `lib.rs`). |
| R-02 | **Moyenne** | Lecture disque / DoS mémoire (TOCTOU) | `storage_load` et `pick_backup_file` contrôlaient `meta.len()` puis appelaient `fs::read(&path)` sans borner la lecture ni rejeter explicitement les liens symboliques pour le stockage interne. Un fichier modifié entre `metadata` et `read` ou un lien symbolique aurait pu lire plus que prévu. | **Corrigé** (`read_bounded_file` avec `File::take(max + 1)` et `symlink_metadata` dans `storage.rs` et `transfer.rs`). |
| R-03 | **Moyenne** | Chemins, noms Windows et exposition de chemins complets | `sanitize_file_name` ne filtrait pas les noms de périphériques réservés Windows (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`), `BACHECALC_DATA_DIR` autorisait `..` ou un dossier situé dans le répertoire d'installation, et `export_file` / `pick_backup_file` renvoyaient le chemin système complet au frontend JS. | **Corrigé** (`is_windows_reserved_name`, `path: None` dans les réponses IPC de `transfer.rs`, blocage de `..` et du dossier d'installation dans `storage.rs`). |
| R-04 | **Moyenne** | Fermeture de fenêtre et blocage de démarrage | `onCloseRequested` appelait `saveNow()` / `flush()` sans verrou anti-réentrance et, en cas d'état corrompu bloqué, pouvait tenter une attente inutile au lieu de fermer immédiatement. De plus, aucun délai maximal ne couvrait un blocage d'initialisation asynchrone. | **Corrigé** (garde `closingInProgress`, sortie immédiate si état bloqué, minuteur `bootstrapTimer` de 8 s dans `src/index.html`). |
| R-05 | **Moyenne** | Surface WebView / DOM | `dragDropEnabled` restait actif par défaut dans `tauri.conf.json`, aucune garde Rust `on_navigation` ne bloquait une navigation hors origine Tauri locale, et l'aperçu logo/tampon utilisait `innerHTML` par concaténation de chaîne au lieu de construction DOM contrôlée. | **Corrigé** (`dragDropEnabled: false`, `on_navigation` dans `lib.rs`, `renderSafeImage` avec `document.createElement('img')` + regex stricte dans `src/index.html`). |
| R-06 | **Faible** | Validation stricte côté Rust | `storage_save` acceptait n'importe quelle chaîne non vide jusqu'à la limite de taille sans vérifier la forme minimale JSON (`{...}` pour `state`, `"calc"\|"baches"\|"history"` pour `mode`). | **Corrigé** (`validate_slot_bytes` dans `storage.rs`). |
| R-07 | **Faible** | Export vide | `export_file` acceptait un tableau d'octets vide (`0` octet). | **Corrigé** (rejet explicite des exports vides dans `transfer.rs`). |
| R-08 | **Moyenne** | Signature Authenticode absente | Les binaires et l'installateur NSIS sont `NotSigned` (non signés numériquement). Windows SmartScreen affiche un avertissement et rien ne prouve l'origine cryptographique de l'exécutable sur une autre machine. | **Ouvert** (hors périmètre de cette phase ; à traiter avec le certificat ou canal officiel). |
| R-09 | **Faible** | Données de sauvegarde non chiffrées | Les fichiers JSON locaux et les sauvegardes `bachecalc-backup` v1 contiennent les données métier, logo et tampon en clair ; le SHA-256 détecte uniquement une corruption accidentelle et ne garantit ni l'authenticité ni la confidentialité. | **Documenté / accepté** pour l'usage local hors ligne. |

---

## 2. Corrections apportées et fichiers concernés

- [src-tauri/Cargo.toml](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/src-tauri/Cargo.toml) : passage de la version `2.1.0` à `2.1.1` sans ajout de nouvelle dépendance externe.
- [src-tauri/tauri.conf.json](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/src-tauri/tauri.conf.json) : version `2.1.1` et ajout de `"dragDropEnabled": false` sur la fenêtre `main`.
- [src-tauri/src/storage.rs](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/src-tauri/src/storage.rs) :
  - Ajout de `InstanceLock`, `acquire_lock_in_dir` et `acquire_instance_lock` basés sur `File::try_lock()` (libération automatique à la fermeture ou en cas d'arrêt brutal).
  - Ajout de `read_bounded_file` (lecture bornée via `.take(max + 1)` et rejet des liens symboliques sur le stockage local).
  - Ajout de `validate_slot_bytes` (forme objet JSON pour `state`, liste fermée pour `mode`).
  - Durcissement de `base_app_dir` (`BACHECALC_DATA_DIR` sans `..` et interdiction de cibler le répertoire d'installation de l'exécutable).
  - Ajout de 3 nouveaux tests unitaires Rust (`instance_lock_blocks_second_holder_and_releases_on_drop`, `rejects_invalid_state_and_mode_formats`, `read_bounded_rejects_oversized_file_without_full_read`).
- [src-tauri/src/transfer.rs](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/src-tauri/src/transfer.rs) :
  - Filtrage des noms de périphériques réservés Windows (`is_windows_reserved_name`).
  - Lecture bornée via `read_bounded_file` dans `pick_backup_file`.
  - Refus d'export de 0 octet dans `export_file`.
  - Suppression de l'exposition du chemin disque complet vers le frontend (`path: None` dans `ExportResult` et `PickedBackup`).
  - Extension du test unitaire `sanitize_file_name_strips_paths_and_reserved_chars`.
- [src-tauri/src/lib.rs](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/src-tauri/src/lib.rs) :
  - Ajout du plugin interne `guard_plugin()` : acquisition du verrou d'instance au démarrage (avec avertissement utilisateur et sortie `exit(2)` si une autre instance utilise déjà le dossier de données) et blocage des navigations hors origines Tauri locales (`is_allowed_app_url`).
  - Ajout du test unitaire `allows_only_local_tauri_origins`.
- [src/index.html](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/src/index.html) :
  - Version bureau `DESKTOP_APP_VERSION = '2.1.1'` affichée dans le statut hors ligne Tauri sans modifier `<script id="core-script">` (le noyau métier et le format de sauvegarde restent strictement identiques à l'original).
  - Remplacement de `innerHTML` par `renderSafeImage` (`document.createElement('img')` + validation base64 stricte) pour le logo et le tampon.
  - Renforcement de `attachCloseHandler` (`closingInProgress`, sortie directe en état bloqué) et minuteur de sécurité au démarrage (`bootstrapTimer`).
- Aucune modification sur :
  - `D:\Applications\Calculatrice de bache\Calculatrice_Baches.html`
  - `D:\Applications\Calculatrice de bache - sauvegarde originale\Calculatrice_Baches.original-2026-12-16.html`
  - `D:\Applications\Calculatrice de bache\tauri-v2\src-tauri\target\release\bundle\nsis\Calculatrice Bâches_2.1.0_x64-setup.exe`
  - Vos données réelles dans `%LOCALAPPDATA%\com.bachecalc.app\data`.

---

## 3. Tests réellement exécutés et résultats

| Contrôle / Suite | Périmètre | Résultat |
| --- | --- | --- |
| `cargo fmt --check` | Formatage Rust | **Réussi** (code 0) |
| `cargo clippy --all-targets -- -D warnings` | Analyse statique Rust stricte | **Réussi** (0 avertissement, 0 erreur) |
| `cargo test` | 13 tests unitaires Rust (`storage`, `transfer`, `lib`) | **13/13 réussis** |
| `cargo audit` (v0.23.0, base RustSec 1651 avis) | 385 dépendances dans `Cargo.lock` | **Réussi** (code 0, 0 vulnérabilité signalée) |
| `node prototype/bache-storage-adapter.test.js` | Adaptateur JS, files, blocage, ponts, limites | **17/17 réussis** |
| Suite E2E sur binaire **debug** v2.1.1 (dossier temporaire isolé) | Statique + WebView2 + verrou multi-instance + navigation + PDF + persistance + écriture impossible + corruption | **23/23 réussis** |
| Suite E2E sur binaire **release** v2.1.1 (dossier temporaire isolé) | Mêmes 23 contrôles sur le binaire release compilé | **23/23 réussis** |
| Repli navigateur Edge headless (`localStorage`) | Exécution sans Tauri, `36/36` auto-tests, clés `bachecalc.state.v2` / `bachecalc.mode` | **Réussi** |
| Annulation des dialogues natifs Win32 | `export_file` et `pick_backup_file` fermés avant validation | **Réussi** (`saved: false`, `canceled: true`) |
| Intégrité des fichiers protégés et installateur v2.1.0 | Vérification SHA-256 avant et après modifications | **Réussi** (empreintes inchangées) |

---

## 4. Tests non réalisables et limites

- **Installation et désinstallation réelle de l'installateur `2.1.1` sur le système** : non exécutées volontairement conformément à la consigne interdisant toute installation/désinstallation sur le PC réel pendant l'audit.
- **Importation de votre sauvegarde JSON réelle** : non exécutée conformément à la consigne interdisant de toucher aux données utilisateur réelles ou d'importer une sauvegarde durant l'audit.
- **Audit npm (`npm audit`)** : sans objet, le projet n'utilise aucun `package.json` ni `node_modules` en production (frontend HTML/JS autonome).
- **Sélection interactive d'un chemin via l'explorateur de fichiers Windows** : seule l'annulation des dialogues Win32 a été automatisée ; la sélection d'un fichier réel par clic utilisateur reste manuelle (la lecture/écriture sous-jacente est couverte par les tests Rust et E2E).

---

## 5. Actions manuelles encore nécessaires

1. Pour passer de la version installée 2.1.0 à la version durcie **2.1.1** :
   - Fermer complètement Calculatrice Bâches si elle est ouverte.
   - Par précaution, vérifier ou exporter une copie JSON de secours depuis **Paramètres > Sauvegarde** avant la mise à jour (même si le dossier `%LOCALAPPDATA%\com.bachecalc.app\data` reste externe au dossier d'installation).
   - Exécuter `Calculatrice Bâches_2.1.1_x64-setup.exe` (instructions en section 10).
2. Après ouverture de la 2.1.1, vérifier visuellement la présence de vos devis, tarifs, rapports, logo et tampon, puis tester l'ouverture d'une seconde fenêtre pour confirmer le message de protection mono-instance.

---

## 6. Risques restants

- **Absence de signature Authenticode** : avertissement SmartScreen à l'installation et impossibilité pour Windows de vérifier cryptographiquement l'éditeur tant qu'un certificat n'est pas appliqué.
- **Stockage JSON local non chiffré** : toute application s'exécutant sous la même session utilisateur Windows peut lire `%LOCALAPPDATA%\com.bachecalc.app\data`.
- **Verrou mono-instance lié au dossier de données** : une instance lancée avec un `BACHECALC_DATA_DIR` différent ne verrouille pas `%LOCALAPPDATA%\com.bachecalc.app` (comportement voulu pour isoler les profils de test).
- **Dépendances `crates.io` marquées yanked dans l'écosystème** : `cargo-audit` rapporte 0 vulnérabilité connue sur `Cargo.lock` ; aucun paquet yanked n'est présent dans le `Cargo.lock` actuel du projet.

---

## 7. Versions des outils et dépendances

- **Rust / Cargo** : `rustc 1.100.1 (20ddd0171 2026-11-25)`, `cargo 1.100.1 (3acc79c0c 2026-11-05)`, `rustup 1.29.3`
- **Tauri CLI** : `2.13.1`
- **NSIS** : `v3.13`
- **cargo-audit** : `0.23.0` (base RustSec : 1 651 avis)
- **Node.js (tests)** : `v26.14.0`
- **Dépendances Rust directes** (`Cargo.toml` / `Cargo.lock`) :
  - `tauri` `2.13.1`
  - `tauri-build` `2.8.1`
  - `tauri-plugin-dialog` `2.9.0`
  - `serde` `1.0.230`
- **Dépendances JS tierces** : **aucune** (0 paquet npm).

---

## 8. Chemins exacts des exécutables et installateurs

- **Nouvel installateur NSIS v2.1.1** :
  `D:\Applications\Calculatrice de bache\tauri-v2\src-tauri\target\release\bundle\nsis\Calculatrice Bâches_2.1.1_x64-setup.exe`
- **Nouvel exécutable release v2.1.1** :
  `D:\Applications\Calculatrice de bache\tauri-v2\src-tauri\target\release\bachecalc.exe`
- **Installateur NSIS v2.1.0 de référence (intact)** :
  `D:\Applications\Calculatrice de bache\tauri-v2\src-tauri\target\release\bundle\nsis\Calculatrice Bâches_2.1.0_x64-setup.exe`
- **Copie de sauvegarde du binaire release v2.1.0** :
  `D:\Applications\Calculatrice de bache\tauri-v2\backup-audit-2.1.0\bachecalc-2.1.0.exe`

---

## 9. Tailles et empreintes SHA-256 des artefacts

| Fichier | Taille (octets) | SHA-256 | Signature |
| --- | ---: | --- | --- |
| `Calculatrice Bâches_2.1.1_x64-setup.exe` | `2 205 722` | `FA02A78DEC1E89DC96ACA4BEE540198761EE7529BD6A130FDC9E684A12FA7139` | `NotSigned` |
| `target\release\bachecalc.exe` (v2.1.1) | `9 563 136` | `FC8E790776E536592F8B7271A382FAE4620A76F0EB6A3B5BDF7F3105BF0FF055` | `NotSigned` |
| `Calculatrice Bâches_2.1.0_x64-setup.exe` (référence) | `2 204 142` | `2A224406ECE0734E04EF67B29EF9FAF3B3849BDB5B93D1EE9B3BCA7363711FA8` | `NotSigned` |
| `backup-audit-2.1.0\bachecalc-2.1.0.exe` | `9 587 712` | `FE4E8FD6B733518389BFEC3DE6AC6D6CD9FBA470628C1FE4B16945B23C207F70` | `NotSigned` |
| `Calculatrice_Baches.html` (protégé) | `258 973` | `1B75AA6753C6107F5BCC6B4A99A0772AB0390AC4B791FD70F490FD59CC1BDE55` | s.o. |
| `Calculatrice_Baches.original-2026-12-16.html` (protégé) | `219 971` | `8EB3005004EBE36B6E076A112518CE62E5E2460A5568F408DF416401166344C6` | s.o. |

---

## 10. Instructions d'installation de la version 2.1.1

1. Fermez Calculatrice Bâches 2.1.0 si elle est ouverte.
2. Par prudence, conservez votre dernière sauvegarde JSON `.json` dans un dossier sûr (vos données restent dans `%LOCALAPPDATA%\com.bachecalc.app\data` et ne sont pas supprimées par l'installateur NSIS).
3. Vérifiez l'empreinte de l'installateur avant lancement si besoin :
   `Get-FileHash -Algorithm SHA256 "D:\Applications\Calculatrice de bache\tauri-v2\src-tauri\target\release\bundle\nsis\Calculatrice Bâches_2.1.1_x64-setup.exe"` -> doit afficher `FA02A78DEC1E89DC96ACA4BEE540198761EE7529BD6A130FDC9E684A12FA7139`.
4. Double-cliquez sur `Calculatrice Bâches_2.1.1_x64-setup.exe`. Si Windows SmartScreen affiche un avertissement (binaire non signé), cliquez sur **Informations complémentaires** puis **Exécuter quand même**.
5. Terminez l'assistant NSIS, ouvrez l'application et vérifiez que vos devis, tarifs, rapports, logo et tampon sont bien retrouvés automatiquement et que le pied de page indique `Application hors ligne (version 2.1.1)`.
