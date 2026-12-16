# Architecture des mises à jour sécurisées (Tauri v2 + GitHub Releases)

Ce document spécifie l'intégration officielle de **Tauri Updater v2** pour Calculatrice Bâches, compatible avec le fonctionnement quotidien **100 % hors ligne** et la conservation intégrale des données utilisateur.

## 1. Objectifs fonctionnels et invariants de sécurité

1. **Hors ligne par défaut** : aucune requête réseau n'est lancée au démarrage, ni pendant les calculs, les devis, l'historique ou l'export PDF.
2. **Action volontaire de l'utilisateur** : la vérification ne démarre que sur clic sur le bouton « Mise à jour » (ou depuis l'action explicite dédiée).
3. **Consentement explicite avant installation** : si une mise à jour est détectée, l'interface affiche la version installée, la nouvelle version, la date et les notes de publication, puis demande l'accord explicite de l'utilisateur avant tout téléchargement ou installation.
4. **Authenticité cryptographique obligatoire** : toute mise à jour est vérifiée côté Rust via **Minisign** (`ed25519`) à l'aide de la clé publique embarquée dans `tauri.conf.json`. Une empreinte SHA-256 seule ne suffit pas et la vérification de signature n'est jamais contournée.
5. **Aucune clé privée dans le code ou le dépôt** : la clé privée vit uniquement dans le secret GitHub Actions `TAURI_SIGNING_PRIVATE_KEY` (avec son mot de passe dans `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`).
6. **CSP webview intacte** : la requête HTTPS vers GitHub Releases et la vérification cryptographique sont exécutées dans le backend Rust (`tauri-plugin-updater`). La CSP du frontend reste fermée (`connect-src 'self' ipc: http://ipc.localhost`), sans autoriser `https://github.com` dans le WebView.
7. **Conservation des données et verrou mono-instance** : avant l'installation, l'interface exécute `await saveNow()` et `await storage.flush()`. Les données utilisateur dans `%LOCALAPPDATA%\com.bachecalc.app\data` sont hors du répertoire d'installation et ne sont jamais touchées par l'installeur NSIS. Le verrou `.bachecalc.lock` est libéré automatiquement à la fermeture du processus avant redémarrage.

## 2. Dépendances et versions Tauri v2 vérifiées

Versions stables compatibles avec `tauri 2.13.1` et `rust-version = "1.94"` :

- `tauri-plugin-updater = "2"` (version résolue vérifiée sur crates.io : `2.14.1`)
- `tauri-plugin-process` n'est **pas** requis sur Windows : lors d'une mise à jour NSIS, `update.install(&bytes)` dans `tauri-plugin-updater` lance l'installeur Windows en mode `/P /UPDATE /R` puis ferme proprement le processus courant (`std::process::exit(0)`). Sur d'autres cibles non Windows, `app.restart()` côté Rust gère le redémarrage sans plugin supplémentaire.

### Choix architectural recommandé : commandes Rust dédiées plutôt qu'exposition directe du plugin au JS

Au lieu d'accorder `updater:default` et `process:allow-restart` directement au frontend dans `capabilities/default.json`, le schéma le plus sûr consiste à exposer **deux commandes Rust fermées** dans `src-tauri/src/lib.rs` (ou `src-tauri/src/updater.rs`) :

1. `updater_check` :
   - Utilise `app.updater()?.check().await`.
   - Ne modifie rien sur disque.
   - Renvoie au frontend un objet structuré : `{ available, currentVersion, version, date, body }`.
   - En cas de réseau indisponible, timeout, manifeste `latest.json` invalide ou URL refusée, renvoie une erreur lisible sans révéler de secret ni de chemin interne sensible.
2. `updater_install` :
   - Appelée uniquement après confirmation explicite de l'utilisateur dans la boîte de dialogue (et après `await storage.flush()` côté JS).
   - Ré-exécute `app.updater_builder()?.check().await`, télécharge les octets en HTTPS (`update.download`), vérifie explicitement la signature Minisign `.sig` avec la `pubkey` et `requireSignedVersion` (`update.verify(&bytes)`), libère `InstanceLockState`, puis exécute l'installeur Windows en mode `"passive"` (`update.install(&bytes)`), ou restaure le verrou en cas d'échec.
   - Sur Windows NSIS, `update.install(&bytes)` passe `/P /UPDATE /R` à l'installeur et termine le processus courant afin que la nouvelle version redémarre automatiquement.

Avantages de cette architecture :
- Surface minimale dans `capabilities/default.json` (aucune permission générique `updater:*` ou `process:*` exposée dans le WebView).
- Cohérence totale avec le reste du projet (`storage.rs`, `transfer.rs`), où toutes les opérations sensibles restent encapsulées côté Rust.
- Possibilité de gérer proprement le verrou `.bachecalc.lock` avant `app.restart()` ou sortie pour l'installeur NSIS.

## 3. Configuration `tauri.conf.json` cible (voir `src-tauri/tauri.updater.example.json`)

```json
{
  "bundle": {
    "active": true,
    "createUpdaterArtifacts": true,
    "targets": ["nsis"]
  },
  "plugins": {
    "updater": {
      "pubkey": "<CONTENU_EXACT_DU_FICHIER_PUB>",
      "endpoints": [
        "https://github.com/dev2025-dart/calculatrice-baches/releases/latest/download/latest.json"
      ],
      "windows": {
        "installMode": "passive"
      }
    }
  }
}
```

Points de vigilance Windows :
- `"installMode": "passive"` affiche une barre de progression NSIS sans nécessiter de clic supplémentaire et sans bloquer silencieusement un éventuel dialogue UAC.
- Pour une mise à jour NSIS sans élévation UAC sur un poste standard, l'installation par utilisateur (`installMode: "currentUser"`, comportement par défaut de NSIS Tauri) permet l'installation dans `%LOCALAPPDATA%` tout en laissant les données dans `%LOCALAPPDATA%\com.bachecalc.app\data`.

## 4. Flux côté GitHub Releases et CI (`.github/workflows/release.yml`)

1. Un tag `vX.Y.Z` est poussé (ou un déclenchement manuel `workflow_dispatch` est lancé).
2. Le job `windows-latest` exécute `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` et les tests JS.
3. `tauri-apps/tauri-action@v0` compile `cargo tauri build --bundles nsis` avec `TAURI_SIGNING_PRIVATE_KEY` et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
4. Le bundler produit :
   - `Calculatrice Bâches_<version>_x64-setup.exe`
   - `Calculatrice Bâches_<version>_x64-setup.exe.sig` (signature Minisign)
   - `latest.json` (version, notes, `pub_date`, `platforms.windows-x86_64.url`, `platforms.windows-x86_64.signature`)
5. Les artefacts sont attachés à une Release brouillon (`releaseDraft: true`) pour validation humaine avant publication.

## 5. Parcours utilisateur du bouton « Mise à jour »

1. **Hors ligne / repos** : affiche l'état local (`Application hors ligne (version X.Y.Z).`), zéro requête réseau.
2. **Clic sur « Mise à jour »** :
   - Appelle `updater_check`.
   - Si déjà à jour : affiche « Application à jour (version X.Y.Z). ».
   - Si erreur réseau / DNS / timeout / HTTP : affiche un message clair (« Vérification impossible : réseau indisponible ou serveur inaccessible. ») sans bloquer l'utilisation hors ligne.
   - Si mise à jour disponible : ouvre une fenêtre de confirmation présentant la version actuelle, la version proposée, la date et les notes de version, avec choix **Installer et redémarrer** ou **Plus tard**.
3. **Consentement confirmé** :
   - Sauvegarde et attend la fin de toutes les écritures (`await saveNow(); await storage.flush();`).
   - Appelle `updater_install`.
   - En cas de signature invalide ou d'échec de téléchargement : rejette la mise à jour, conserve intactes la version installée et les données utilisateur, et affiche l'erreur de sécurité.
   - En cas de succès : ferme proprement le verrou d'instance, installe la mise à jour et redémarre l'application sur la nouvelle version avec les données conservées.

## 6. État d'intégration (v2.2.0)

- Le dépôt GitHub cible est `https://github.com/dev2025-dart/calculatrice-baches.git`.
- La paire de clés Minisign a été générée hors du dépôt (`%USERPROFILE%\.tauri\bachecalc.key` et `.pub`), et les secrets GitHub Actions (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) sont configurés.
- `tauri-plugin-updater = "2"` (`2.14.1`) est intégré dans `src-tauri/Cargo.toml`, `src-tauri/src/updater.rs` et `src-tauri/src/lib.rs`, la clé publique `.pub` et `requireSignedVersion: true` sont configurés dans `src-tauri/tauri.conf.json`, et `src/bache-updater.js` est branché sur le bouton « Mise à jour » de `src/index.html` (`DESKTOP_APP_VERSION = '2.2.0'`).
- La mise à jour réelle de bout en bout reste à valider après publication d'une première GitHub Release signée (`v2.2.0`, puis test de passage vers une version supérieure signée).
