# Calculatrice Bâches (Tauri v2)

Application Windows de bureau (Tauri v2 + Rust + interface HTML autonome) pour le calcul de surfaces/tarifs de bâches, l'archivage de devis, les rapports mensuels et l'export PDF **100 % hors ligne**.

Version actuelle : **2.2.3** (cible `x86_64-pc-windows-msvc`, installateur Windows NSIS, mise à jour signée via GitHub Releases).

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
    bache-quote-pdf.test.js         Tests Node métier, dimensions, modèles PDF, couleurs, parseur (13 tests)
    check-publish-safety.js         Vérification locale avant publication GitHub
  src/
    index.html                      Interface HTML/CSS/JS autonome avec adaptateur Tauri et dialogue de mise à jour
    bache-storage-adapter.js        Copie servie dans frontendDist
    bache-updater.js                Coordinateur de mise à jour Tauri Updater v2
    vendor/pdfjs/                   PDF.js (Apache-2.0) + polices standard, embarqués pour le visualiseur hors ligne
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

## 3 bis. Fonctionnalités V2.2.3

- **Saisie naturelle des dimensions** : la valeur saisie correspond directement
  à l'unité choisie (2 = 2 m, 1,5 = 1,5 m, 0,9 = 0,9 m ; 25 = 25 cm, 250 = 250 cm).
  La conversion interne (m : valeur saisie ; cm : valeur saisie / 100) est
  centralisée dans `dimensionToMeters` ; les anciennes lignes saisies avec la
  règle des centièmes restent correctes (`lm`/`wm` font foi et l'entrée
  affichée est reconstruite en mètres).
- **Deux modèles PDF** : **Modèle 1 — Classique** (présentation actuelle) et
  **Modèle 2 — Référence**, reproduction fidèle du document fourni
  `Modèle 2 PDF.pdf` : en-tête société navy `#1e3a8a` (#0284c7), référence et
  date à droite, bloc « Facturé à : », encadré Total / Déjà reçu /
  SOLDE A PAYER, tableau `Désignations | Qte | PU | Montant` à bandeau navy,
  filets `#cbd5e1`, pied « Merci pour votre confiance », police Helvetica
  (métriques identiques à la référence), coordonnées et tailles mesurées dans
  le fichier source. Les données variables (société, client, lignes, montants)
  proviennent du modèle de document commun ; les champs absents de
  l'application (description du devis, adresse/téléphone du client) ne sont
  pas inventés : le bloc Description n'apparaît que si le devis en porte une.
  Choix persistant dans **Paramètres > Exportation > Modèle PDF** (modèle 1 par
  défaut) ; les deux modèles partagent les mêmes calculs.
- **Couleurs PDF personnalisables** : **couleur principale** (textes et accents
  colorés) et **couleur des fonds** (en-têtes, bandeaux, totaux). Chaque modèle
  possède sa palette par défaut (modèle 1 : `#0070c0` ; modèle 2 : `#1e3a8a`)
  et une personnalisation globale s'applique aux deux ; les neutres et
  l'accent fixe du modèle 2 sont préservés. Contraste du texte sur fond calculé
  automatiquement ; restauration des couleurs par défaut en un clic.
- **Visualiseur PDF intégré (rendu fidèle)** : le document est rendu **dans
  l'application** par PDF.js (embarqué hors ligne) à partir des **octets PDF
  réellement produits** par le moteur d'export : l'aperçu est le PDF qui sera
  enregistré, sans second système de rendu. Un PDF définitif déjà enregistré
  est affiché tel quel s'il correspond au devis (empreinte `pdfFingerprint`) ;
  sinon un aperçu est régénéré en mémoire, sans écraser le fichier définitif.
  Aucun fichier temporaire sur disque. Navigation par pages, zoom, ajustement
  largeur/page, actualisation, enregistrement. Bouton « Visualiser » de la vue
  Standard et icône œil de l'historique. Aucun lecteur externe n'est ouvert.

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
node prototype/bache-quote-pdf.test.js
node prototype/check-publish-safety.js
```

## 5. Installation et migration des données

1. Exécutez l'installateur NSIS produit dans `src-tauri\target\release\bundle\nsis\` (référence `2.1.0` ou version durcie `2.1.1`).
2. Sur un nouvel ordinateur, importez votre sauvegarde JSON (`bachecalc-backup` v1) via **Paramètres > Sauvegarde > Choisir un fichier de sauvegarde...**.
3. Lors d'une mise à jour entre versions (par exemple `2.1.0` -> `2.1.1`), les données dans `%LOCALAPPDATA%\com.bachecalc.app\data` sont conservées en dehors du dossier d'installation.

## 6. Sécurité et mises à jour futures

- CSP stricte (`default-src 'self'`, `script-src 'self'`, `connect-src 'self' ipc: http://ipc.localhost`, `object-src 'none'`, `frame-src 'none'`, `font-src 'self' data: blob:`, `worker-src 'self' blob:`), `dragDropEnabled: false`, blocage Rust de navigation externe (`on_navigation`).
- **Visualiseur PDF** : PDF.js `6.5.438` (licence Apache-2.0, fichier `src/vendor/pdfjs/LICENSE-pdfjs.txt`) et polices standard sont embarqués dans l'application ; aucun chargement réseau. La commande Rust `read_existing_pdf` lit un PDF définitif existant (chemin absolu, extension `.pdf`, fichier régulier, 64 Mo max) sans le modifier.
- Les mises à jour utilisent `tauri-plugin-updater` v2 (`2.14.1`) uniquement sur clic explicite sur « Mise à jour », avec vérification cryptographique Minisign (`requireSignedVersion: true`) et consentement utilisateur préalable. Voir [ARCHITECTURE_MISES_A_JOUR.md](ARCHITECTURE_MISES_A_JOUR.md) et [RELEASE_PROCEDURE.md](RELEASE_PROCEDURE.md).
