# Rapport de préparation GitHub et architecture des mises à jour (Étape 4)

Date : 16 décembre 2026
Dossier du projet : `D:\Applications\Calculatrice de bache\tauri-v2`
Version de référence antérieure conservée : **2.1.0**
Version de référence actuelle conservée : **2.1.1**

---

## 1. État du dépôt et URL GitHub

- **État Git** : aucun dépôt Git (`.git`) n'est encore initialisé ni dans `D:\Applications\Calculatrice de bache` ni dans `D:\Applications\Calculatrice de bache\tauri-v2`. Aucune branche, aucun commit et aucun remote distant n'existent.
- **URL GitHub** : **aucune URL de dépôt GitHub** n'a été trouvée dans la configuration du projet (les seules URL contenant `github.com` présentes dans le dossier provenaient des métadonnées `crates.io` de `Cargo.lock` ou des chaînes compilées de dépendances Tauri). Aucune URL n'a été inventée.
- **Versions constatées** :
  - `src-tauri/Cargo.toml` : `2.1.1`
  - `src-tauri/tauri.conf.json` : `2.1.1`
  - `src/index.html` : `DESKTOP_APP_VERSION = '2.1.1'` (note : la constante `APP_VERSION` dans `<script id="core-script">` vaut `'2.1.0'` car ce bloc est resté strictement identique à l'original HTML ; elle devra être alignée lors de l'activation de la v2.2.0 avec updater).

## 2. Fichiers préparés ou modifiés

- [`.gitignore`](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/.gitignore) (créé) : exclusions Rust/Cargo (`src-tauri/target/`, `*.pdb`), Tauri (`src-tauri/gen/`), sauvegardes d'audit (`backup-audit-*/`), binaires et artefacts (`*.exe`, `*.msi`, `*.sig`, `*.zip`, `*.tar.gz`), Node (`node_modules/`), données utilisateur et sauvegardes JSON (`data/`, `EBWebView/`, `.bachecalc.lock`, `Bachecalc_Sauvegarde_*.json`, `bachecalc.state.*.json`, `bachecalc.mode.json`, `pre-restore_*.json`, `*.pdf`), clés privées et secrets (`*.key`, `*.pem`, `*.pfx`, `*.p12`, `.tauri/`, `.env*`).
- [`README.md`](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/README.md) (mis à jour) : documentation complète à jour pour la v2.1.1 (prérequis Windows 11, structure, compilation, tests, installation, stockage hors ligne, sécurité et feuille de route Updater).
- [`RELEASE_PROCEDURE.md`](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/RELEASE_PROCEDURE.md) (créé) : convention de versionnement, génération sécurisée des clés Minisign, configuration des secrets GitHub Actions, initialisation locale sûre de Git, checklist anti-fuite avant publication et procédure de tag/Release.
- [`ARCHITECTURE_MISES_A_JOUR.md`](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/ARCHITECTURE_MISES_A_JOUR.md) (créé) : architecture détaillée Tauri Updater v2 + GitHub Releases.
- [`src-tauri/tauri.updater.example.json`](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/src-tauri/tauri.updater.example.json) (créé) : modèle de configuration `bundle.createUpdaterArtifacts` et `plugins.updater` avec emplacements à compléter après création du dépôt et des clés.
- [`.github/workflows/release.yml`](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/.github/workflows/release.yml) (créé) : workflow GitHub Actions prêt à l'emploi (`windows-latest`, contrôles Rust + JS + sécurité, `tauri-apps/tauri-action@v0` avec signature via `secrets.TAURI_SIGNING_PRIVATE_KEY` et création de Release en brouillon).
- [`prototype/bache-updater.js`](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/prototype/bache-updater.js) (créé) : prototype du coordinateur JS de mise à jour (comparaison SemVer, validation structurelle `latest.json`, contrat `updater_check` / `updater_install`, consentement explicite, flush préalable du stockage, gestion des erreurs réseau/signature et mode hors ligne).
- [`prototype/bache-updater.test.js`](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/prototype/bache-updater.test.js) (créé) : 8 tests automatisés couvrant les scénarios simulés de mise à jour.
- [`prototype/check-publish-safety.js`](file:///D:/Applications/Calculatrice%20de%20bache/tauri-v2/prototype/check-publish-safety.js) (créé) : script de vérification locale avant publication (couverture `.gitignore`, cohérence de versions, CSP, capabilities minimales, absence de secrets/clés/sauvegardes/binaires dans l'arbre publiable).

## 3. Risques de publication détectés

1. **Dossier parent mélangé** : le dossier parent `D:\Applications\Calculatrice de bache` contient le HTML original, `DEVIS MODELE PDF.pdf` et le PNG source. Git doit impérativement être initialisé uniquement dans `D:\Applications\Calculatrice de bache\tauri-v2`.
2. **Dossier `backup-audit-2.1.0` et `target/` présents localement** : ils contiennent `bachecalc-2.1.0.exe`, `bachecalc.exe` et les installateurs NSIS (`2.1.0` et `2.1.1`). Ils sont couverts par `.gitignore` afin de ne jamais entrer dans l'historique Git.
3. **Risque d'exposition de clé privée Minisign** : une clé générée dans le dossier du projet pourrait être ajoutée par erreur. La procédure impose de générer la clé dans `$env:USERPROFILE\.tauri\` et de ne jamais placer de fichier `.key` dans `tauri-v2`.
4. **Absence actuelle de certificat Authenticode** : même après activation de la signature Minisign Tauri (qui sécurise les mises à jour internes), l'installateur `.exe` téléchargé manuellement la première fois reste `NotSigned` vis-à-vis de Windows SmartScreen.

## 4. Architecture proposée pour GitHub Releases et Tauri Updater

1. **Exécution côté Rust uniquement** :
   - Les appels réseau vers `https://github.com/<OWNER>/<REPO>/releases/latest/download/latest.json` et la vérification cryptographique **Minisign (`ed25519`)** sont réalisés par le plugin officiel `tauri-plugin-updater` dans le backend Rust.
   - La CSP du WebView reste strictement fermée (`connect-src 'self' ipc: http://ipc.localhost`), sans jamais ouvrir `https://github.com` dans le frontend.
   - Exposition recommandée de deux commandes Rust fermées (`updater_check` et `updater_install`) au lieu d'exposer les permissions génériques `updater:*` / `process:*` au frontend.
2. **Fonctionnement quotidien hors ligne conservé** :
   - Aucun appel réseau au démarrage ni pendant l'utilisation quotidienne (calculs, devis, PDF, historique, sauvegarde/restauration).
   - La vérification ne se déclenche que sur clic explicite sur « Mise à jour ».
3. **Consentement et intégrité des données** :
   - `updater_check` affiche version actuelle, nouvelle version, date et notes de publication.
   - Sans accord explicite de l'utilisateur, rien n'est téléchargé ni installé.
   - Après confirmation : `await saveNow(); await storage.flush();` puis `updater_install` télécharge le NSIS, vérifie obligatoirement la signature `.sig` via `pubkey` (aucun contournement possible, un hash SHA-256 ne suffit pas), libère le verrou `.bachecalc.lock`, lance l'installateur NSIS en mode `"passive"` et redémarre l'application.
   - Les données dans `%LOCALAPPDATA%\com.bachecalc.app\data` restent en dehors du dossier d'installation et sont préservées.

## 5. Dépendances et configurations nécessaires (pour la future v2.2.0)

- **Dépendances Rust officielles vérifiées sur crates.io** :
  - `tauri-plugin-updater = "2"` (version résolue vérifiée : `2.14.1`, compatible Rust >= 1.90)
  - Optionnel si redémarrage côté JS : `tauri-plugin-process = "2"` (`2.4.0`) ; recommandé : `app.restart()` côté Rust.
- **Configuration `src-tauri/tauri.conf.json`** :
  - `"bundle": { "createUpdaterArtifacts": true, "targets": ["nsis"] }`
  - `"plugins": { "updater": { "pubkey": "<CLE_PUBLIQUE_MINISIGN>", "endpoints": ["https://github.com/<OWNER>/<REPO>/releases/latest/download/latest.json"], "windows": { "installMode": "passive" } } }`
- **Secrets GitHub Actions** :
  - `TAURI_SIGNING_PRIVATE_KEY` (clé privée Minisign)
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (mot de passe de la clé)

## 6. Tests réellement exécutés

| Test / Contrôle | Résultat | Détail |
| --- | --- | --- |
| `cargo fmt --check` | **Réussi** | Code Rust formaté sans écart |
| `cargo clippy --all-targets -- -D warnings` | **Réussi** | 0 avertissement, 0 erreur |
| `cargo test` | **Réussi (13/13)** | Tests `storage`, `transfer`, `lib` |
| `cargo audit` (v0.23.0) | **Réussi (0 vulnérabilité)** | 385 dépendances analysées dans `Cargo.lock` |
| `node prototype/bache-storage-adapter.test.js` | **Réussi (17/17)** | Adaptateur stockage / repli `localStorage` |
| `node prototype/bache-updater.test.js` | **Réussi (8/8)** | SemVer, mode hors ligne, `latest.json` simulé, refus sans signature ou HTTP, consentement explicite, flush obligatoire, erreurs réseau/signature, contrat IPC |
| `node prototype/check-publish-safety.js` | **Réussi** | `.gitignore`, versions 2.1.1, CSP stricte, capabilities minimales, scan de 29 fichiers publiables (0 secret, 0 sauvegarde, 0 binaire) |
| Conservation réelle des données `2.1.0 -> 2.1.1` (profil temporaire isolé `BACHECALC_DATA_DIR`) | **Réussi** | Données créées par `bachecalc-2.1.0.exe` (thème sombre, mode `baches`, entreprise, tarif 3350, logo, tampon, devis archivé, rapport mensuel, ligne en cours) relues intactes par `bachecalc.exe` `2.1.1`, même empreinte PDF normalisée `c0f00a1a...` |

Note d'honnêteté : **aucune mise à jour réelle depuis GitHub Releases n'a été testée**, car aucun dépôt GitHub ni aucune Release signée n'ont encore été créés ou publiés.

## 7. Actions nécessitant une intervention humaine

1. Créer le dépôt GitHub cible (public ou privé selon votre choix).
2. Générer la paire de clés Minisign sur votre machine hors dossier projet (`cargo tauri signer generate -w "$env:USERPROFILE\.tauri\bachecalc.key"`) et sauvegarder la clé privée + mot de passe en lieu sûr.
3. Ajouter `TAURI_SIGNING_PRIVATE_KEY` et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` dans **Settings > Secrets and variables > Actions** du dépôt GitHub.
4. Initialiser Git localement dans `D:\Applications\Calculatrice de bache\tauri-v2`, ajouter le remote `origin` et pousser la première version après vérification avec `node prototype/check-publish-safety.js`.
5. Pour activer l'updater en **2.2.0** : renseigner l'URL GitHub réelle et la clé publique `.pub` dans `src-tauri/tauri.conf.json`, activer `tauri-plugin-updater` côté Rust, brancher l'interface de mise à jour, puis tester une vraie transition de mise à jour sur une Release GitHub de test.

## 8. Procédure de publication future (résumé)

1. Mettre à jour la version (`Cargo.toml`, `tauri.conf.json`, `src/index.html`).
2. Exécuter tous les tests Rust, JS et `node prototype/check-publish-safety.js`.
3. Commiter sur `main`, créer le tag `vX.Y.Z` et pousser vers GitHub.
4. Laisser `.github/workflows/release.yml` compiler, signer les artefacts et créer le brouillon de Release contenant l'installateur NSIS, le fichier `.sig` et `latest.json`.
5. Tester puis publier la Release. (Voir [RELEASE_PROCEDURE.md](RELEASE_PROCEDURE.md) pour le détail complet.)

## 9. Empreintes SHA-256 des artefacts de référence (vérifiés intacts)

| Artefact | Taille (octets) | SHA-256 |
| --- | ---: | --- |
| `Calculatrice_Baches.html` (protégé) | `258 973` | `1B75AA6753C6107F5BCC6B4A99A0772AB0390AC4B791FD70F490FD59CC1BDE55` |
| `Calculatrice_Baches.original-2026-12-16.html` (protégé) | `219 971` | `8EB3005004EBE36B6E076A112518CE62E5E2460A5568F408DF416401166344C6` |
| `Calculatrice Bâches_2.1.0_x64-setup.exe` (référence) | `2 204 142` | `2A224406ECE0734E04EF67B29EF9FAF3B3849BDB5B93D1EE9B3BCA7363711FA8` |
| `Calculatrice Bâches_2.1.1_x64-setup.exe` (référence) | `2 205 722` | `FA02A78DEC1E89DC96ACA4BEE540198761EE7529BD6A130FDC9E684A12FA7139` |
| `src-tauri\target\release\bachecalc.exe` (2.1.1) | `9 563 136` | `FC8E790776E536592F8B7271A382FAE4620A76F0EB6A3B5BDF7F3105BF0FF055` |

## 10. Prochaine action recommandée

Créez votre dépôt GitHub et générez votre paire de clés Minisign (`cargo tauri signer generate -w "$env:USERPROFILE\.tauri\bachecalc.key"`), puis suivez [RELEASE_PROCEDURE.md](RELEASE_PROCEDURE.md) pour initialiser le dépôt Git local dans `D:\Applications\Calculatrice de bache\tauri-v2` et configurer les secrets `TAURI_SIGNING_PRIVATE_KEY` avant d'activer `tauri-plugin-updater` pour la future version **2.2.0**.
