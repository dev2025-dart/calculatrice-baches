# Plan de migration de Calculatrice Bâches vers Tauri v2

État : spécification et squelette préparés pendant l'étape 2. Aucun code Rust n'a été compilé, aucune application Tauri n'a été exécutée, aucune donnée n'a été migrée ni restaurée. Les numéros de ligne se rapportent à `src/index.html` (copie exacte du HTML courant, SHA-256 `1B75AA...`).

## 1. Invariants

- Le HTML source `..\Calculatrice_Baches.html` et la sauvegarde originale ne sont jamais supprimés, renommés ni écrasés par cette étape.
- La migration future touche uniquement la copie `src/index.html` (ou une version séparée validée), jamais le fichier source tant que la recette n'est pas terminée.
- Les calculs, le design, l'historique, les rapports et le moteur PDF (`C.buildExport`, `C.buildPdf`, `C.buildReportExport`, `C.docFromArchive`, `C.buildPdf`) ne sont pas réécrits. Les octets PDF produits sont transmis tels quels au stockage.
- Toutes les fonctionnalités existantes sont conservées. Seule exception liée à Tauri : le mécanisme de mise à jour autonome du fichier HTML (L5395-5610) est neutralisé dans l'application Tauri et remplacé par un message indiquant que les versions sont gérées par l'installateur. Aucun updater, aucun dépôt GitHub et aucune signature ne sont configurés. Le mode navigateur autonome garde son comportement actuel.
- Aucune URL distante n'est ajoutée au HTML. Aucun tiret long décoratif n'est introduit dans l'interface, les messages ou les documents.
- Une sauvegarde `bachecalc-backup` n'est considérée comme restaurée qu'après importation, validation complète, aperçu, confirmation et sauvegarde préalable. Une sauvegarde téléchargée par l'utilisateur mais non importée n'est pas considérée comme restaurée.
- L'empreinte SHA-256 de l'enveloppe est un contrôle d'intégrité, pas une signature : elle détecte une altération accidentelle ou un mauvais appariement état/mode, mais quiconque peut recalculer l'empreinte après modification. Elle ne prouve pas l'origine et ne chiffre pas les données.

## 2. Cartographie de la persistance et des points d'accroche actuels

| Élément | Lignes | Comportement actuel | Devient en mode Tauri |
| --- | --- | --- | --- |
| Script de thème en tête | L12-27 | Lit `localStorage['bachecalc.state.v2']` de façon synchrone pour éviter un flash de thème | Ne lit plus `localStorage` en Tauri ; le thème est appliqué après chargement natif et avant d'afficher l'interface |
| `STORAGE_KEY` | L1483 | `'bachecalc.state.v2'` | Conservé pour le repli navigateur ; le stockage natif utilise `data\bachecalc.state.v2.json` |
| `saveTimer` | L3450 | Minuterie de debounce | Conservé ; `saveNow` alimente la file de l'adaptateur |
| `loadState()` | L3468-3480 | `localStorage.getItem`, `JSON.parse`, `C.normalizeState`, numéro de devis | Devient asynchrone : `await storage.loadState()`, gestion explicite absence / illisible / erreur |
| `saveNow()` | L3481-3488 | Écrit `JSON.stringify(state)` dans `localStorage`, toast si échec | `return storage.saveState(JSON.stringify(state))`, erreurs visibles via rejet et toast/bannière |
| `save()` | L3489-3492 | Debounce 180 ms puis `saveNow` | Inchangé dans le principe ; `saveNow` retourne une promesse |
| `setMode(mode)` | L3707-3726 | Valide `calc` / `baches` / `history`, met à jour l'interface et écrit `localStorage['bachecalc.mode']` (L3719) | `setMode(mode, { persist: true })` : sauvegarde du mode via l'adaptateur ; `persist: false` pour l'appel d'initialisation et après restauration |
| Lecture du mode dans `init()` | L5770-5772 | `localStorage.getItem('bachecalc.mode') || 'calc'` | Lit `modeRes.mode` chargé par l'adaptateur ; repli `calc` si absent ou invalide, sans écriture au démarrage |
| `init()` | L5756-5796 | Initialisation synchrone, `loadState`, rendu, `setMode`, `initUpdate`, écouteurs | Devient `async function bootstrap()` ; chargement natif, thème, mode, écouteurs, puis affichage |
| `pagehide` / `visibilitychange` | L5777-5781 | `saveNow` pour flush de secours | `storage.flush()` ; en Tauri, interception de fermeture de fenêtre pour attendre le flush |
| `download(bytes, filename, mime)` | L5006-5024 | Blob + `URL.createObjectURL` + `<a download>.click()` | En Tauri : `export_file` (dialogue natif + écriture atomique) ; en navigateur : comportement actuel conservé |
| Appels à `download` | L4583 (rapport PDF), L4989 (devis PDF), L5057 (sauvegarde JSON), L5574 (mise à jour HTML) | Synchrone, succès supposé immédiat | `await` obligatoire pour connaître enregistrement, annulation ou erreur ; L5574 neutralisé en Tauri |
| `exportBackupCurrent()` | L5051-5072 | `saveNow`, construit l'enveloppe, télécharge, retourne un résumé | `await saveNow()` + `flush`, puis export natif ; succès seulement si `saved: true` ; annulation = échec explicite |
| `prepareRestoreFromText()` | L5189-5205 | `C.validateBackupText`, erreurs bloquantes, ouvre l'aperçu | Inchangé ; reçoit toujours le texte complet issu du fichier choisi |
| `applyRestoreState(ctx)` | L5209-5246 | Écrit `localStorage` (L5222, L5226), remplace `state`, réinitialise et réaffiche | Devient asynchrone : copie native préalable, écriture atomique de l'état, puis mode, puis mémoire et rendu |
| Dialogue de restauration | L1396-1435, L5189-5246, L5302-5393 | Cases de confirmation, pré-sauvegarde téléchargée obligatoire, avertissements séparés | Inchangé visuellement ; `preBackupDone` seulement après sauvegarde native confirmée ; confirmation asynchrone |
| `#backupFileInput` | L1303, L5267-5300 | `<input type=file>` + `FileReader` + `prepareRestoreFromText` | En Tauri : `pick_backup_file` retourne `{ fileName, bytes, content }` puis appelle le même `prepareRestoreFromText` ; input conservé en repli navigateur |
| Logo / tampon | L1250, L1265, L4803-4846, L4866-4910 | `FileReader` + `Image` + canvas, redimensionnement, JPEG data URL, `saveNow` | Inchangé ; à vérifier dans WebView2 (dialogue fichier, décodage, canvas, persistance native) |
| WebCrypto | L3598-3603 (PBKDF2), L5458-5461 (SHA-256), noyau sauvegarde L3075-3430 | `crypto.subtle` pour PBKDF2 et SHA-256 | Inchangé ; vérifier la disponibilité de `crypto.subtle` dans WebView2 |
| Mise à jour autonome | L9-11, L5403-5610, L5774, L5817 | Manifeste optionnel, fetch, SHA-256, téléchargement HTML | En Tauri : aucune vérification, aucun téléchargement, message « mises à jour gérées par l'installateur » ; code conservé pour le navigateur |
| `window.__bacheApp` | L5798-5830 | API de test/export | `exportBackup` retourne toujours une promesse résolue après enregistrement effectif |

Il n'existe que 12 occurrences de `localStorage` dans le HTML (L16, L3470, L3484, L3491, L3719, L5222, L5226, L5771 et définitions associées). Elles sont toutes couvertes par le tableau ci-dessus.

## 3. Stockage natif cible

### 3.1 Emplacements

Répertoire officiel : `app.path().app_local_data_dir()` (Tauri v2), soit `%LOCALAPPDATA%\com.bachecalc.app` sous Windows avec l'identifiant `com.bachecalc.app`.

```text
%LOCALAPPDATA%\com.bachecalc.app\data\
  bachecalc.state.v2.json        état complet, JSON identique à la valeur localStorage actuelle
  bachecalc.mode.json            mode courant, chaîne JSON (exemple : "baches")
  backups\
    pre-restore_<ms>-<seq>.json  copie de l'état avant restauration
```

Le sous-dossier `data` évite de mélanger les fichiers de l'application avec `EBWebView`, dossier de données du WebView situé dans `app_local_data_dir()`. Le dossier d'installation reste en lecture seule pour les données.

### 3.2 Correspondance des clés

| Source navigateur | Emplacement natif | Contenu |
| --- | --- | --- |
| `localStorage['bachecalc.state.v2']` | `storage` slot `"state"` -> `data\bachecalc.state.v2.json` | JSON de `state` tel que sérialisé par l'application |
| `localStorage['bachecalc.mode']` | slot `"mode"` -> `data\bachecalc.mode.json` | Chaîne JSON `"calc"`, `"baches"` ou `"history"` (le navigateur conserve la valeur brute `calc`, `baches` ou `history`) |

Le format de l'état et du mode ne change pas. Les sauvegardes `bachecalc-backup` v1 restent compatibles.

### 3.3 Commandes Rust (API Tauri v2 réelle)

| Commande | Entrée | Sortie | Garanties |
| --- | --- | --- | --- |
| `storage_load` | `slot` : `"state"` ou `"mode"` | `{ slot, exists, content, path, bytes }` | Lecture seule, ne crée aucun dossier. Fichier absent -> `exists: false`. Taille limitée (25 Mo état, 1 Ko mode). UTF-8 invalide -> erreur. |
| `storage_save` | `slot`, `content` | `{ slot, path, bytes, savedAtUnixMs }` | Verrou global, fichier temporaire unique, `sync_all`, fermeture, renommage atomique, nettoyage du temporaire en cas d'échec. Refuse contenu vide ou hors taille. |
| `storage_backup_before_restore` | `content` (état courant sérialisé ou contenu brut illisible) | `{ fileName, path, bytes, createdAtUnixMs }` | Même écriture atomique dans `data\backups`, nom unique `pre-restore_<ms>-<seq>.json`, n'écrase aucune copie existante. |
| `export_file` | `request: { suggestedName, filterName, extensions, bytes }` | `{ saved, path, fileName, bytes }` | Dialogue natif d'enregistrement, nettoyage du nom proposé, limite 64 Mo, écriture atomique des octets tels quels. `saved: false` si annulé. |
| `pick_backup_file` | aucun | `{ canceled, fileName, path, bytes, content }` | Dialogue natif, filtre `.json`, fichier régulier uniquement, limite 25 Mo, UTF-8 strict. Ne valide pas le contenu. |

Les commandes sont enregistrées dans `src-tauri/src/lib.rs`. Les structures sérialisées utilisent `#[serde(rename_all = "camelCase")]`, ce qui correspond aux clés JS (`suggestedName`, `fileName`, `savedAtUnixMs`, etc.). Les commandes de stockage sont annotées `#[tauri::command(async)]` pour s'exécuter hors du thread principal. Les dialogues bloquants sont appelés dans des commandes `async`, conformément à l'exemple officiel du plugin `tauri-plugin-dialog`.

### 3.4 Pont JS et adaptateur

Le frontend Tauri est statique (`withGlobalTauri: true`), donc `window.__TAURI__.core.invoke` est disponible. Le pont Tauri de la maquette appelle exactement :

```js
invoke('storage_load', { slot });
invoke('storage_save', { slot, content });
invoke('storage_backup_before_restore', { content });
invoke('export_file', { request });
invoke('pick_backup_file');
```

Détection : `window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function'`. Si absent (HTML ouvert dans Chrome, Edge, Firefox), le pont `localStorage` reprend les clés et formats actuels sans aucune régression.

Interfaces de l'adaptateur (voir `prototype/bache-storage-adapter.js`, non branché) :

- `loadState()` -> `{ ok, exists, state, content, path, error?, corrupt?, raw? }`
- `loadMode()` -> `{ ok, exists, mode, invalid, error? }`
- `saveState(content)` -> promesse résolue après écriture effective
- `saveMode(mode)` -> encode en chaîne JSON et sauvegarde
- `flush()` -> attend la fin de toutes les écritures en attente
- `backupBeforeRestore(content)` -> copie native préalable ou rejet
- `allowStateWrites()` -> déblocage explicite après décision de l'utilisateur
- `getRawLoaded(slot)`, `getStatus()` -> diagnostic et contenu brut éventuellement illisible

## 4. Démarrage, premier lancement et fichier illisible

1. Le HTML reste masqué par une classe de démarrage le temps du chargement asynchrone (un délai maximal et un écran d'erreur sont prévus). Le script de tête L12-27 ne lit plus `localStorage` en mode Tauri.
2. `bootstrap()` crée l'adaptateur, branche le gestionnaire d'erreurs visibles, puis exécute `await loadState()` et `await loadMode()`.
3. **Aucun fichier** : l'état par défaut est construit par `C.normalizeState(null)` en mémoire. Aucune écriture n'a lieu au lancement. Le mode par défaut est `calc`. `setMode` est appelé avec `persist: false`.
4. **État valide** : `C.normalizeState` et les règles de numérotation existantes (L3475-3479) s'appliquent sans changement. Le thème est appliqué avant d'afficher l'interface.
5. **État illisible ou erreur de lecture** : l'adaptateur passe en état bloqué pour l'emplacement `state`. Toute sauvegarde automatique est refusée (`STATE_WRITE_BLOCKED`), le fichier fautif reste intact et son contenu brut est conservé par `getRawLoaded('state')`. L'interface affiche une erreur bloquante avec le chemin du fichier et propose uniquement des actions explicites : importer une sauvegarde valide (parcours de restauration complet) ou quitter pour corriger le fichier. Elle n'affiche pas un état par défaut comme si tout allait bien et n'enregistre rien.
6. **Mode illisible ou inconnu** : repli sur `calc` avec avertissement, sans bloquer les données. Le prochain changement de mode explicite réécrit le fichier de mode.
7. Ensuite seulement : `render*`, `initUpdate` neutralisé en Tauri, écouteurs de flush, affichage de l'interface.

## 5. Écritures concurrentes, pertes et fermeture

### 5.1 File d'écriture côté JS

- `saveNow()` conserve `clearTimeout(saveTimer)` puis retourne `storage.saveState(JSON.stringify(state))`. Le debounce de 180 ms de `save()` reste.
- L'adaptateur maintient une file par emplacement (`state`, `mode`), avec au plus une écriture en vol par emplacement.
- Si une écriture A est en vol et que les versions B puis C sont demandées, B est remplacée par C dans la file : seule C part après A. Les appelants de B et C sont résolus après l'écriture de C, ce qui garantit que leur état est au moins aussi récent.
- Les écritures des emplacements `state` et `mode` sont indépendantes : un changement de mode n'attend pas une grosse écriture d'état.
- En cas d'échec d'une écriture, tous les appelants de ce lot sont rejetés avec `SAVE_FAILED`, l'erreur est mémorisée (`lastError`), le toast et une bannière persistante sont affichés, puis la prochaine écriture en attente est tentée. Une sauvegarde réussie efface l'erreur pour cet emplacement.
- `flush()` attend que les deux files soient vides et qu'aucune écriture ne soit en vol.

### 5.2 Sérialisation côté Rust

- Toutes les commandes qui écrivent ou lisent les fichiers de données prennent `STORAGE_LOCK` (`std::sync::Mutex<()>`), ce qui empêche deux écritures de se chevaucher dans le processus.
- Chaque écriture utilise un temporaire unique dans le dossier cible, `write_all` + `flush` + `sync_all`, fermeture du descripteur, puis `fs::rename` (remplacement sous Windows). En cas d'échec, la cible existante reste intacte et le temporaire est supprimé.
- Les erreurs de partage transitoires Windows (5, 32, 33) sont retentées quelques fois avec un délai court.

### 5.3 Points critiques à attendre

- `exportBackupCurrent()` : `await saveNow()`, `await flush()`, puis export ; ne jamais exporter un état non flushé sans le signaler.
- `applyRestoreState()` : `await flush()` et écritures natives avant de modifier `state`.
- Fermeture de fenêtre : en Tauri, utiliser `onCloseRequested` (API fenêtre Tauri v2) pour annuler la fermeture, `await storage.flush()`, puis fermer. Si le flush échoue, proposer de réessayer ou de fermer explicitement en signalant le risque, jamais fermer silencieusement comme si tout était enregistré. Ajouter à `capabilities/default.json` uniquement la permission `core:window:...` réellement exigée par l'API retenue lors de l'intégration. `pagehide` et `visibilitychange` restent des filets de sécurité.
- Les appels existants `saveNow();` sans `await` restent valides : la promesse est gérée par l'adaptateur et par le gestionnaire d'erreurs ; pour les appels critiques, utiliser `await`.

### 5.4 Limites connues

- Le verrou Rust est interne au processus. Deux instances lancées manuellement pourraient s'écraser (dernier écrivain gagnant). Parade future : plugin officiel `tauri-plugin-single-instance` (non configuré à cette étape) ou contrôle de révision avant écriture. En attendant, ne pas lancer deux instances simultanément.
- L'écriture atomique empêche les fichiers tronqués, pas tous les scénarios de coupure de courant ou de panne disque. Les sauvegardes JSON utilisateur et les copies `pre-restore_*.json` restent la garantie de récupération.
- Une erreur d'écriture répétée n'est jamais masquée : elle reste visible et bloque les opérations qui en dépendent (export de sauvegarde, restauration).

## 6. Modifications détaillées du HTML

### 6.1 Thème et démarrage (L12-27, L5756-5796)

- Remplacer la lecture synchrone de `localStorage` par une garde : en mode Tauri, ne rien lire et laisser le thème initial neutre ; en navigateur, conserver le script actuel.
- Ajouter une classe de chargement sur `<html>` ou `<body>` et la retirer après application du thème et rendu initial.
- transformer `init()` en `bootstrap()` asynchrone appelé au chargement ; prévoir un écran d'erreur si le chargement natif échoue.

### 6.2 Persistance (L1483, L3450, L3468-3492)

- Ajouter les constantes `MODE_KEY = 'bachecalc.mode'` et l'instance d'adaptateur.
- `loadState()` devient asynchrone et retourne le résultat de l'adaptateur ; ne jamais appeler `saveNow` en cas d'absence ou d'erreur.
- `saveNow()` retourne la promesse de `saveState` et branche les erreurs visibles ; le texte du toast actuel peut être repris, complété par le chemin du stockage si utile.
- `save()` reste un debounce de 180 ms ; si l'état est bloqué, ne pas planifier de sauvegarde silencieuse.

### 6.3 Mode (L3707-3726, L5770-5772, L5226)

- `setMode(mode, opts)` : `opts = opts || {}` ; `persist` vaut `true` par défaut. En Tauri, `saveMode(mode)` remplace `localStorage.setItem` ; en navigateur, le pont conserve l'écriture brute existante.
- L'appel d'initialisation utilise `setMode(lastMode, { persist: false })` pour ne rien écrire au premier lancement.
- En cas d'échec de sauvegarde du mode : toast d'avertissement, le mode courant reste appliqué à l'écran.

### 6.4 Téléchargements et PDF (L5006-5024 et appels)

- Créer `deliverFile(bytes, filename, mime)` (ou adapter `download`) : si pont Tauri, convertir `bytes` en `Uint8Array` (`TextEncoder` pour une chaîne JSON), déduire les filtres (`pdf`, `json`, `html`), appeler `export_file` et retourner `{ saved, path, fileName }`. Si `saved: false`, traiter comme annulation.
- Conserver le chemin Blob + `<a download>` pour le navigateur.
- `exportReport` (L4578-4589) : devient `async`, `await deliverFile` ; toast de succès seulement si enregistré ; annulation signalée sans erreur technique.
- Handler d'export de devis (L4972-5004) : rendre le callback `async`, `await deliverFile` avant de fermer le dialogue, d'afficher « PDF téléchargé » et d'archiver le devis. En cas d'annulation, laisser le dialogue ouvert et ne pas archiver.
- `exportBackupCurrent()` (L5051-5072) : `await saveNow()` puis `await flush()` ; `const saved = await deliverFile(...)` ; si annulé, rejeter avec un code `EXPORT_CANCELLED` et le message « Export de la sauvegarde annulé. » ; ne renseigner `backupApi.lastExport` et le résumé qu'après enregistrement effectif.
- `window.__bacheApp.exportBackup` (L5820) retourne la promesse de `exportBackupCurrent()`.
- Aucune modification de `C.buildPdf`, `C.buildExport`, `C.buildReportExport`, `C.docFromArchive` ni des octets. Les tests e2e de l'étape 1 qui simulent `<a download>` restent la référence du mode navigateur.

### 6.5 Import et restauration (L5189-5393)

- `#btnPickBackup` (L5267-5272) : en Tauri, appeler `pick_backup_file` ; si `canceled`, ne rien faire ; sinon appeler `prepareRestoreFromText(res.content, res.fileName, res.bytes)`. En navigateur, conserver l'input fichier actuel.
- `prepareRestoreFromText`, `C.validateBackupText`, `openRestoreDialog` et les cases à cocher restent inchangés.
- `#btnPreBackup` (L5302-5337) : `await exportBackupCurrent()` ; `preBackupDone = true` uniquement si l'enregistrement natif a réussi ; une annulation ou une erreur laisse la case désactivée et la restauration bloquée.
- Gestionnaire de confirmation (L5348-5393) : devient `async`, désactive le bouton pendant l'attente, `await applyRestoreState(ctx)`, puis seulement en cas de succès calcule `lastRestore`, ferme les dialogues et affiche le toast. En cas d'échec, réactive le bouton et affiche l'erreur dans le dialogue.
- `applyRestoreState(ctx)` devient `async` :

```text
1. Vérifier ctx.validation.ok et cloner newState (comme aujourd'hui).
2. clearTimeout(saveTimer) ; await storage.flush().
3. Contenu de la copie préalable :
   - état normal : JSON.stringify(state) (état mémoire courant) ;
   - état bloqué pour fichier illisible : contenu brut getRawLoaded('state')
     pour préserver le fichier fautif avant remplacement.
4. backupInfo = await storage.backupBeforeRestore(contenu).
   En mode Tauri, une copie native non effectuée (rejet ou skipped) interdit la suite.
5. Si l'état était bloqué : storage.allowStateWrites(), uniquement après
   confirmation explicite et copie préalable réussie.
6. await storage.saveState(JSON.stringify(newState)).
   En cas d'échec : retour { ok: false, error: ... } sans toucher à state ni au rendu.
   (Si l'état était bloqué, le rebloquer ou demander un redémarrage.)
7. await storage.saveMode(mode) : en cas d'échec, la restauration de l'état reste
   valide ; retourner ok: true avec un avertissement de mode à afficher.
8. state = newState ; réinitialiser editingId, formulaires, calc, puis rendre
   l'interface comme aujourd'hui (L5227-5244) ; setMode(mode, { persist: false }).
9. Retourner { ok: true, preBackup: backupInfo, modeWarning }.
```

Si l'étape 6 échoue, le fichier d'état cible reste intact grâce à l'écriture atomique et la copie préalable existe. Si l'étape 4 échoue, aucune écriture d'état n'a lieu.

### 6.6 Mise à jour (L9-11, L5395-5610, L5774, L5817)

- En mode Tauri, `getUpdateManifestUrl()` retourne une chaîne vide et aucun `fetch` n'est lancé. L'interface de mise à jour affiche un message du type : « Mises à jour gérées par l'installateur de l'application. Aucune mise à jour automatique n'est configurée. »
- Aucun plugin `tauri-plugin-updater`, aucune URL `version.json` distante, aucune signature ni clé ne sont ajoutés.
- En mode navigateur autonome, le comportement existant est conservé.

## 7. Restauration d'une sauvegarde `bachecalc-backup` v1

Parcours cible, sans changement du format ni du noyau de validation :

1. L'utilisateur clique sur « Choisir une sauvegarde ». En Tauri, `pick_backup_file` ouvre le dialogue natif ; l'annulation ne change rien.
2. Rust vérifie que le fichier est régulier, fait au plus 25 Mo et est un UTF-8 valide, puis renvoie le texte. Le fichier n'est ni modifié ni déplacé.
3. `prepareRestoreFromText` appelle `C.validateBackupText(text)` : format `bachecalc-backup`, `formatVersion: 1`, champs obligatoires, types, cohérence, empreinte SHA-256 de la sérialisation canonique de `{ state, mode }`. Une erreur bloquante est affichée dans le panneau, le dialogue ne s'ouvre pas.
4. Les avertissements non bloquants sont affichés séparément dans l'aperçu ; ils ne sont jamais mélangés aux erreurs.
5. L'aperçu existant affiche les compteurs (devis, rapports, lignes en cours, logo, tampon, mode).
6. L'utilisateur doit télécharger la sauvegarde de l'état actuel via le bouton prévu. En Tauri, le dialogue natif d'enregistrement doit confirmer l'enregistrement effectif. Annulation ou erreur : case de confirmation désactivée, restauration bloquée.
7. L'utilisateur coche la confirmation de sauvegarde préalable et, s'il existe des avertissements, la case distincte d'acceptation des avertissements.
8. À la confirmation, `applyRestoreState` crée d'abord la copie native `data\backups\pre-restore_<ms>-<seq>.json`. Échec de cette copie : restauration abandonnée, aucune donnée modifiée.
9. L'état restauré est écrit atomiquement dans `data\bachecalc.state.v2.json`, puis le mode dans `data\bachecalc.mode.json`.
10. Seulement après succès des écritures critiques, l'état en mémoire et l'interface sont remplacés. Un échec laisse les données actuelles intactes et affiche l'erreur.

Rappels :

- L'empreinte SHA-256 n'est pas une signature : elle ne prouve pas que le fichier vient de l'utilisateur ni qu'il n'a pas été forgé volontairement. Elle détecte les altérations accidentelles et garantit que l'état et le mode correspondent à l'empreinte enregistrée.
- Les sauvegardes JSON contiennent les données de l'entreprise, les devis, les rapports et les images logo/tampon sans chiffrement. Ne pas les partager sans précaution.
- La sauvegarde réelle déjà téléchargée par l'utilisateur n'est pas encore restaurée. Elle ne le sera qu'après importation dans l'application, validation complète, aperçu, confirmation et vérification des compteurs et totaux.

## 8. PDF, téléchargements, logo, tampon, WebCrypto, dialogues, hors ligne, chemins

| Sujet | Constat dans le HTML | Conséquence Tauri | Vérification à faire après installation |
| --- | --- | --- | --- |
| Moteur PDF | `C.buildExport`, `C.buildPdf`, `C.buildReportExport`, `C.docFromArchive` produisent des octets PDF ; tests `bache-pdf4-test.js`, `bache-e2e.js`, `bache-export-e2e.js`, `bache-hist-e2e.js` réussis à l'étape 1 | Inchangé. Les octets sont seulement transportés vers `export_file` | Comparer taille et SHA-256 d'un PDF généré avec les mêmes données en navigateur et en Tauri ; ouvrir les PDF exportés |
| Téléchargements | `download()` Blob + `<a download>` (L5006-5024) | Remplacé en Tauri par un dialogue natif et une écriture atomique ; succès, annulation et erreur deviennent asynchrones | Tester devis, rapport, sauvegarde JSON ; annuler le dialogue ; dossier non inscriptible ; absence de fichier temporaire résiduel |
| Logo | Input L1250, `handleLogoFile` L4803-4846 : validation type/taille (8 Mo), redimensionnement 560 x 280 max, JPEG data URL, `saveNow` | Code conservé. `FileReader`, `Image`, canvas et data URL sont supportés par WebView2 | Importer PNG/JPG/WebP/SVG, vérifier aperçu, PDF et persistance après redémarrage |
| Tampon | Input L1265, `handleStampFile` L4866-4910 : PNG/JPG/WebP, 8 Mo max, redimensionnement 700 x 700 max, JPEG data URL | Code conservé | Idem logo, vérifier aussi le refus SVG et la suppression |
| Stockage des images | Logo et tampon sont dans `state.settings` en data URL JPEG | Inclus dans le JSON d'état et les sauvegardes ; contribuent à la taille sous la limite de 25 Mo | Vérifier la taille du fichier d'état avec logo et tampon |
| WebCrypto | PBKDF2-HMAC-SHA-256 (L3598-3603), SHA-256 (L5458-5461), empreinte de sauvegarde | Non modifié. Nécessite un contexte sécurré ; Tauri utilise `http://tauri.localhost` sous Windows, considéré comme local sûr | Vérifier `window.crypto.subtle` dans la WebView, tester PBKDF2, l'export et l'import de sauvegarde |
| Dialogues | `<dialog>.showModal()` et fermeture par clic sur le fond ; aucun `alert`/`confirm` natif pour les confirmations métier | Supporté par WebView2 (Chromium 159) ; dialogues de fichiers natifs via Rust | Tester ouverture, Échap, clic fond, focus, cases et boutons désactivés |
| Hors ligne | Aucune ressource externe, 0 URL `http(s)://`, polices système, scripts et styles inline | CSP limite le réseau à `'self'` et à l'IPC local ; mise à jour neutralisée en Tauri | Couper le réseau, lancer, utiliser calculs, PDF, sauvegarde et restauration ; vérifier l'absence de requêtes externes |
| Chemins | Aucun chemin disque codé en dur dans le HTML ; téléchargements par nom de fichier | Données dans `app_local_data_dir()/data` ; exports vers chemin choisi par l'utilisateur ; noms proposés nettoyés côté Rust | Tester chemins avec espaces et accents, dossier en lecture seule, fichier existant à remplacer |

## 9. CSP, permissions et configuration

- `withGlobalTauri: true` : nécessaire car le frontend est un fichier HTML statique sans bundler ni imports ES. `window.__TAURI__.core.invoke` est la seule API Tauri utilisée par l'adaptateur.
- `frontendDist: "../src"` : Tauri embarque `src/index.html` ; pas de `devUrl`, pas de serveur de développement.
- CSP :
  - `default-src 'self'` : tout est local par défaut.
  - `script-src 'self'` : Tauri hache les scripts inline et ajoute leurs empreintes SHA-256 au build. Aucun `'unsafe-inline'` pour les scripts, aucun `eval`.
  - `style-src 'self' 'unsafe-inline'` : nécessaire pour la balise `<style>` et les 14 attributs `style="..."` statiques. Tauri ajoute normalement un nonce de style qui invalide `'unsafe-inline'` ; `dangerousDisableAssetCspModification: ["style-src"]` empêche cette injection pour `style-src` uniquement. Les hachages de scripts restent actifs.
  - `connect-src 'self' ipc: http://ipc.localhost` : IPC Tauri v2 sous Windows.
  - `img-src 'self' data: blob:` : aperçus logo/tampon en data URL et éventuels blobs locaux.
  - `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`, `frame-src 'none'`.
- Capacités : `capabilities/default.json` accorde seulement `core:default` à la fenêtre `main`. Les commandes applicatives sont autorisées par `invoke_handler` ; aucun accès générique `fs`, `dialog`, `shell`, `http`, `updater` n'est ouvert au frontend.
- `tauri-plugin-dialog` est utilisé côté Rust ; aucune permission `dialog:*` côté frontend n'est nécessaire tant que le HTML n'appelle pas directement l'API JS du plugin. Si une interception de fermeture de fenêtre est ajoutée plus tard avec l'API JS `core:window`, n'ajouter que la permission correspondante réellement requise.
- `tauri-plugin-fs` est volontairement absent : il n'apporte pas les garanties d'écriture atomique, de verrou et de `sync_all` nécessaires au stockage. Toutes les opérations fichiers passent par les commandes Rust.
- Aucun updater, aucune signature, aucun artefact de mise à jour, aucun identifiant GitHub.
- Bundle : `active: true`, cible `nsis`, icônes générées à partir de `Icône Calculatrice Bâches.png`. Aucun installateur n'a été produit.

## 10. Maquette d'adaptateur et tests déjà réalisés

`prototype/bache-storage-adapter.js` n'est pas chargée par `src/index.html`. Elle valide la logique indépendamment de Tauri avec `node prototype/bache-storage-adapter.test.js` (17 tests réussis) :

- premier lancement sans fichier : aucune écriture, aucun blocage ;
- état valide chargé sans écriture ;
- état corrompu ou tableau JSON : lecture signalée, écritures bloquées, contenu brut conservé, déblocage explicite ;
- échec de lecture : écritures bloquées ;
- mode : chargement, valeur inconnue, encodage JSON, sauvegarde ;
- file d'écriture : sérialisation, fusion des versions intermédiaires, `flush` ;
- erreur d'écriture : rejet, notification, reprise à l'écriture suivante ;
- indépendance des files `state` et `mode` ;
- validation avant écriture et limite 25 Mo ;
- sauvegarde préalable native et échec bloquant ;
- contrat exact des noms de commandes et arguments camelCase ;
- détection Tauri et liaison de `invoke` ;
- repli navigateur : clés `bachecalc.state.v2` et `bachecalc.mode` inchangées, quota en échec propagé ;
- limite de taille de l'état.

Non couvert par ces tests : compilation Rust, IPC réel, dialogues natifs, WebView2, CSP réelle, accès disque réel, panne de courant, deux instances simultanées.

## 11. Reprise des données existantes

Aucune migration automatique de `localStorage` vers les fichiers natifs n'est prévue, pour ne jamais écraser un stockage natif existant ni dépendre du `localStorage` de la WebView.

Procédure prévue pour l'utilisateur :

1. Dans le HTML autonome actuel (navigateur), aller dans Paramètres > Sauvegarde et exporter la sauvegarde JSON. C'est le format `bachecalc-backup` v1 déjà couvert par les tests de l'étape 1.
2. Dans l'application Tauri, aller dans Paramètres > Sauvegarde, choisir cette sauvegarde, vérifier l'aperçu et l'empreinte, télécharger la sauvegarde de l'état actuel (même vide), confirmer.
3. Vérifier après restauration : compteurs de devis, rapports, lignes en cours, logo, tampon, mode, totaux d'un devis témoin.
4. Redémarrer l'application et vérifier que les données sont toujours présentes dans `%LOCALAPPDATA%\com.bachecalc.app\data`.

La sauvegarde réelle déjà téléchargée par l'utilisateur n'a pas encore été importée : elle ne doit être annoncée comme restaurée qu'après ces étapes effectuées dans l'application.

## 12. Tests prévus après installation des prérequis

### 12.1 Compilation et statique

- `cargo check`, `cargo clippy --all-targets`, `cargo fmt --check` dans `src-tauri`.
- Ajouter si utile des tests unitaires Rust pour `sanitize_file_name`, `sanitize_extensions`, la création de fichier temporaire et le remplacement atomique.
- `cargo tauri dev` puis contrôle de la CSP dans les outils de développement WebView2 : aucune violation, scripts inline exécutés, styles inline appliqués.

### 12.2 Stockage natif

1. Premier lancement sur profil vierge : `%LOCALAPPDATA%\com.bachecalc.app\data` absent ou vide, aucune écriture, interface par défaut.
2. Modifier un réglage : `bachecalc.state.v2.json` créé, JSON valide, chemin exact. Changer de mode : `bachecalc.mode.json` créé avec `"calc"`/`"baches"`/`"history"`.
3. Redémarrer : état et mode restaurés, thème correct sans flash.
4. Simuler une écriture impossible (dossier en lecture seule ou ACL) : toast et bannière visibles, fichier précédent intact, aucun fichier temporaire résiduel, reprise après correction.
5. Corrompre volontairement le fichier d'état dans un profil de test : au lancement, erreur bloquante, aucune écriture automatique, fichier conservé ; importer une sauvegarde valide, vérifier la copie `pre-restore_*.json` contenant le contenu corrompu, puis le nouveau fichier valide et le redémarrage.
6. Modifications rapides et fermeture immédiate : la dernière version est enregistrée avant la fermeture ; vérifier que la fermeture attend le flush et qu'un échec de flush est signalé.
7. Plusieurs sauvegardes préalables : noms uniques, aucune copie écrasée.

### 12.3 Sauvegarde et restauration

1. Export Tauri : dialogue natif, annulation sans case cochée, erreur d'écriture visible, fichier enregistré valide (SHA-256 recalculée).
2. Import du fichier exporté : validation, aperçu, cases, restauration, compteurs identiques.
3. Altération d'un octet ou du checksum : refus bloquant, aucune donnée modifiée.
4. Avertissements non bloquants : case distincte obligatoire avant confirmation.
5. Sauvegarde préalable native en échec : restauration bloquée avant toute écriture.
6. Échec d'écriture de l'état restauré : données actuelles intactes, erreur visible.
7. Importer la sauvegarde réelle de l'utilisateur seulement avec son accord, puis vérifier les données comme au point 11.

### 12.4 PDF, images, WebCrypto, dialogues, hors ligne

- Exporter un devis et un rapport, comparer SHA-256 et taille avec le rendu navigateur pour les mêmes données, ouvrir les fichiers.
- Annuler chaque dialogue d'enregistrement : aucun fichier créé, aucun message de succès, état de l'interface cohérent (dialogue d'export conservé, devis non archivé).
- Importer logo et tampon, vérifier aperçu, PDF et persistance après redémarrage ; tester fichiers invalides et tailles limites.
- Vérifier `crypto.subtle` et le fonctionnement de PBKDF2 et SHA-256 dans la WebView.
- Tester les dialogues HTML (`showModal`, Échap, clic fond, focus) et les confirmations de restauration.
- Couper le réseau : lancement, calculs, PDF, sauvegarde et restauration fonctionnent ; aucune requête externe ; mise à jour Tauri neutralisée avec message clair.

### 12.5 Non-régression et packaging futur

- Rejouer les tests de l'étape 1 sur le HTML final : syntaxe, noyau sauvegarde, e2e sauvegarde, calculs, dimensions, historique, PDF, exports, historique e2e, nouveaux e2e, analyses PDF et contrôles statiques (1 seul tiret long dans `PDF_WINANSI`, 0 URL distante, 0 mention Word/Excel).
- Rejouer les tests navigateur de repli `localStorage` après intégration de l'adaptateur.
- Plus tard, avec autorisation : `cargo tauri build --bundles nsis`, installation dans un environnement de test, vérification de la persistance des données dans `%LOCALAPPDATA%` après réinstallation, sans signature ni updater.

## 13. Risques et points ouverts

| Risque | Niveau | Parade / action |
| --- | --- | --- |
| Code Rust non compilé faute de toolchain | Élevé pour la suite | Installer les prérequis avec autorisation, lancer `cargo check` en premier, corriger les éventuelles erreurs d'API ou de types |
| CSP non testée en WebView2 (hachage des scripts, neutralisation du nonce de style) | Moyen | Contrôler la console WebView2 au premier lancement ; le contournement ciblé `style-src` est documenté |
| Deux instances simultanées | Moyen | Ne pas lancer deux instances ; ajouter ultérieurement `tauri-plugin-single-instance` ou un contrôle de révision |
| Gros PDF transportés en tableau d'octets via IPC | Moyen | Mesurer au premier test réel ; si nécessaire, optimiser le transport IPC sans toucher au moteur PDF |
| Mise à jour autonome neutralisée en Tauri | Faible | Message explicite ; mises à jour via installateur, aucune signature ni updater configurés |
| Sauvegarde JSON non chiffrée et empreinte non signée | Faible à moyen | Information claire de l'utilisateur, stockage privé, pas de partage non protégé |
| Migration `localStorage` manuelle | Faible | Export navigateur puis import contrôlé dans Tauri ; aucune écriture automatique |
| Icônes générées non validées par le bundler | Faible | `cargo tauri build` les validera ; conserver `Icône Calculatrice Bâches.png` comme source |
| Absence de NSIS/WiX et de signature | Faible à ce stade | Aucun installateur ni signature demandés à l'étape 2 ; prévoir plus tard |

## 14. Prochaine action unique

Avec l'accord de l'utilisateur : installer Rust stable cible MSVC, Visual Studio Build Tools (charge C++) avec Windows SDK 10, puis Tauri CLI v2, et exécuter `cargo check` dans `tauri-v2\src-tauri`. Ne câbler l'adaptateur dans le HTML qu'après un premier lancement Tauri valide et les tests de stockage de la section 12.2.
