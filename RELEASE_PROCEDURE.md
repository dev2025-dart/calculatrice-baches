# Procédure de versionnement, secrets et publication GitHub

Ce document décrit les règles et étapes à suivre avant d'initialiser le dépôt Git, de pousser le code sur GitHub ou de publier une Release.

## 1. Convention de versionnement

Le numéro de version suit Semantic Versioning (`MAJEUR.MINEUR.CORRECTIF`) et doit rester identique dans les emplacements suivants :

- `src-tauri/Cargo.toml` (`package.version`)
- `src-tauri/tauri.conf.json` (`version`)
- `src/index.html` (`DESKTOP_APP_VERSION`, aligné sur `2.2.0` ; le noyau `core-script` conserve `APP_VERSION` interne pour les enveloppes `bachecalc-backup` v1)
- Le tag Git de publication : `v<MAJEUR>.<MINEUR>.<CORRECTIF>` (exemple : `v2.2.0`)

Règle de préservation :
- Conservez les installateurs de référence déjà validés (`Calculatrice Bâches_2.1.0_x64-setup.exe`, `Calculatrice Bâches_2.1.1_x64-setup.exe`) en dehors du dépôt Git (archivage local ou GitHub Releases).
- Ne modifiez jamais une version déjà distribuée sans incrémenter le numéro de version.

## 2. Gestion sécurisée des clés de signature Tauri Updater (Minisign)

Tauri Updater v2 exige une signature cryptographique Minisign sur chaque artefact de mise à jour. **Une empreinte SHA-256 ne remplace jamais une signature.**

1. Générez la paire de clés localement (en dehors du dossier du projet) :
   ```powershell
   New-Item -ItemType Directory -Force "$env:USERPROFILE\.tauri" | Out-Null
   cargo tauri signer generate -w "$env:USERPROFILE\.tauri\bachecalc.key"
   ```
2. Protégez la clé privée par un mot de passe robuste lors de la génération.
3. Stockez une copie de sauvegarde chiffrée de `$env:USERPROFILE\.tauri\bachecalc.key` et de son mot de passe dans un gestionnaire de mots de passe ou coffre hors ligne.
4. **Ne placez jamais** le fichier `.key`, ni son contenu, ni son mot de passe dans `tauri-v2`, dans `src/`, dans `src-tauri/`, dans un commit Git ou dans un rapport.
5. Sur GitHub, dans le dépôt privé ou public cible : **Settings > Secrets and variables > Actions** :
   - Créez le secret `TAURI_SIGNING_PRIVATE_KEY` contenant le texte exact du fichier `bachecalc.key`.
   - Créez le secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` contenant le mot de passe de cette clé.
6. Copiez uniquement le contenu de la **clé publique** (`bachecalc.key.pub`) dans `plugins.updater.pubkey` de `src-tauri/tauri.conf.json`.

## 3. Initialisation locale sûre du dépôt Git (à faire au moment voulu)

Vérifiez d'abord que les fichiers sensibles sont absents ou ignorés :

```powershell
cd "D:\Applications\Calculatrice de bache\tauri-v2"
node prototype/check-publish-safety.js
```

Initialisez ensuite le dépôt uniquement dans `tauri-v2` (et non dans le dossier parent contenant `Calculatrice_Baches.html`, `DEVIS MODELE PDF.pdf` ou `backup-audit-2.1.0`) :

```powershell
git init -b main
git status --short --ignored
```

Contrôlez la sortie de `git status --short` avant `git add` : aucun fichier `.exe`, `.key`, `.pdf`, `.json` de sauvegarde utilisateur, `target/`, `gen/` ou `backup-audit-*` ne doit apparaître comme non suivi.

## 4. Checklist obligatoire avant toute publication

- [ ] `node prototype/check-publish-safety.js` retourne 0 erreur.
- [ ] `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` et `cargo audit` réussissent.
- [ ] `node prototype/bache-storage-adapter.test.js` et `node prototype/bache-updater.test.js` réussissent.
- [ ] Aucun fichier `Bachecalc_Sauvegarde_*.json`, `bachecalc.state.*.json`, `*.pdf`, `*.key`, `*.pfx` ou `.env` n'est présent dans l'index Git (`git ls-files`).
- [ ] Aucun secret, jeton GitHub (`ghp_`, `github_pat_`), mot de passe ou chemin personnel sensible n'est présent dans les fichiers suivis.
- [ ] Les fichiers protégés (`..\Calculatrice_Baches.html` et sauvegarde originale) n'ont pas été modifiés.
- [ ] Les numéros de version concordent entre `Cargo.toml`, `tauri.conf.json`, `src/index.html` et le tag `vX.Y.Z`.
- [ ] Si l'updater est activé : `plugins.updater.pubkey` contient la vraie clé publique `.pub` et `endpoints` pointe vers `https://github.com/dev2025-dart/calculatrice-baches/releases/latest/download/latest.json`.

## 5. Publication d'une nouvelle version via GitHub Releases

1. Créez et vérifiez le commit sur `main` après passage complet de la checklist.
2. Créez le tag annoté correspondant à la version exacte (exemple `v2.2.0`) :
   ```powershell
   git tag -a v2.2.0 -m "Calculatrice Baches v2.2.0"
   ```
3. Poussez la branche et le tag vers `origin` (`git push origin main` puis `git push origin v2.2.0`).
4. Le workflow `.github/workflows/release.yml` compile sur `windows-latest`, exécute les tests, signe les artefacts avec `TAURI_SIGNING_PRIVATE_KEY`, génère `latest.json` + `.sig` et crée une **Release en brouillon** (`releaseDraft: true`).
5. Inspectez les artefacts attachés dans GitHub Releases (`*_x64-setup.exe`, `*.sig`, `latest.json`), testez l'installateur sur un profil isolé, puis publiez la Release.

Note sur SmartScreen : tant que l'installateur `.exe` n'est pas signé par un certificat Authenticode Windows reconnu, Windows affichera l'avertissement SmartScreen à la première installation manuelle. La signature Minisign de Tauri garantit l'authenticité des mises à jour internes à l'application, mais ne remplace pas un certificat Authenticode Windows.
