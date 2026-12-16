//! Stockage local natif de Calculatrice Bâches.
//!
//! Les fichiers sont écrits dans `app_local_data_dir()/data`, jamais dans le
//! dossier d'installation. Chaque écriture passe par un fichier temporaire du
//! même dossier, `sync_all`, puis un remplacement atomique. Les écritures sont
//! sérialisées par un verrou global pour éviter les remplacements concurrents.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Verrou exclusif au niveau du système d'exploitation empêchant deux instances
/// d'écrire simultanément dans le même dossier de données.
pub struct InstanceLock {
    _file: File,
}

/// État géré permettant de libérer explicitement le verrou avant qu'une mise à
/// jour NSIS ne remplace l'exécutable et ne relance l'application.
pub struct InstanceLockState(Mutex<Option<InstanceLock>>);

impl InstanceLockState {
    pub fn new(lock: InstanceLock) -> Self {
        Self(Mutex::new(Some(lock)))
    }

    pub fn release(&self) {
        if let Ok(mut guard) = self.0.lock() {
            drop(guard.take());
        }
    }

    pub fn restore(&self, app: &AppHandle) {
        if let Ok(mut guard) = self.0.lock() {
            if guard.is_none() {
                *guard = acquire_instance_lock(app).ok();
            }
        }
    }
}

const INSTANCE_LOCK_FILE: &str = ".bachecalc.lock";

/// Taille maximale d'une sauvegarde importée ou d'un état local (25 Mo).
pub(crate) const MAX_BACKUP_BYTES: usize = 25 * 1024 * 1024;
/// Taille maximale du fichier d'état local (identique à la limite de sauvegarde).
const MAX_STATE_BYTES: usize = 25 * 1024 * 1024;
/// Le mode courant est une courte chaîne JSON, par exemple `"baches"`.
const MAX_MODE_BYTES: usize = 1024;

const DATA_SUBDIR: &str = "data";
const BACKUPS_SUBDIR: &str = "backups";
const STATE_FILE: &str = "bachecalc.state.v2.json";
const MODE_FILE: &str = "bachecalc.mode.json";

static STORAGE_LOCK: Mutex<()> = Mutex::new(());
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn lock_storage() -> Result<MutexGuard<'static, ()>, String> {
    STORAGE_LOCK
        .lock()
        .map_err(|_| "Stockage local indisponible : verrou interne corrompu.".to_string())
}

fn slot_spec(slot: &str) -> Result<(&'static str, usize), String> {
    match slot {
        "state" => Ok((STATE_FILE, MAX_STATE_BYTES)),
        "mode" => Ok((MODE_FILE, MAX_MODE_BYTES)),
        _ => Err("Emplacement de stockage inconnu.".to_string()),
    }
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_inside_exe_dir(candidate: &Path) -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let Some(exe_dir) = exe.parent() else {
        return false;
    };
    let norm_exe = fs::canonicalize(exe_dir).unwrap_or_else(|_| exe_dir.to_path_buf());
    let norm_cand = fs::canonicalize(candidate).unwrap_or_else(|_| candidate.to_path_buf());
    norm_cand.starts_with(&norm_exe)
}

fn base_app_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let resolved = if let Some(custom) = std::env::var_os("BACHECALC_DATA_DIR") {
        if !custom.is_empty() {
            let path = PathBuf::from(custom);
            if !path.is_absolute() {
                return Err("BACHECALC_DATA_DIR doit être un chemin absolu.".to_string());
            }
            if path
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return Err("BACHECALC_DATA_DIR ne doit pas contenir '..'.".to_string());
            }
            path
        } else {
            app.path()
                .app_local_data_dir()
                .map_err(|err| format!("Dossier de données locales introuvable : {}", err))?
        }
    } else {
        app.path()
            .app_local_data_dir()
            .map_err(|err| format!("Dossier de données locales introuvable : {}", err))?
    };

    if is_inside_exe_dir(&resolved) {
        return Err(
            "Le dossier de données ne peut pas se trouver dans le dossier d'installation."
                .to_string(),
        );
    }
    Ok(resolved)
}

pub(crate) fn acquire_lock_in_dir(base_dir: &Path) -> Result<InstanceLock, String> {
    fs::create_dir_all(base_dir).map_err(|err| {
        format!(
            "Création du dossier de données impossible ({}) : {}",
            base_dir.to_string_lossy(),
            err
        )
    })?;
    let lock_path = base_dir.join(INSTANCE_LOCK_FILE);
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|err| format!("Verrou d'instance impossible : {}", err))?;

    match file.try_lock() {
        Ok(()) => Ok(InstanceLock { _file: file }),
        Err(fs::TryLockError::WouldBlock) => Err(
            "Une autre fenêtre de Calculatrice Bâches utilise déjà ce dossier de données."
                .to_string(),
        ),
        Err(fs::TryLockError::Error(err)) => Err(format!("Verrou d'instance impossible : {}", err)),
    }
}

pub fn acquire_instance_lock(app: &AppHandle) -> Result<InstanceLock, String> {
    let base_dir = base_app_dir(app)?;
    acquire_lock_in_dir(&base_dir)
}

/// `app_local_data_dir()` est aussi le dossier de données du WebView sous
/// Windows. Les fichiers de l'application vivent dans le sous-dossier `data`
/// pour ne jamais cohabiter avec `EBWebView`.
fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(base_app_dir(app)?.join(DATA_SUBDIR))
}

fn backups_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join(BACKUPS_SUBDIR))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageLoad {
    pub slot: String,
    pub exists: bool,
    pub content: Option<String>,
    pub path: String,
    pub bytes: usize,
}

/// Lit au plus `max_bytes` octets d'un fichier déjà validé afin d'éviter toute
/// allocation mémoire excessive si le fichier grossit pendant la lecture.
pub(crate) fn read_bounded_file(
    path: &Path,
    max_bytes: usize,
    reject_symlink: bool,
    too_large_msg: &str,
    read_err_prefix: &str,
) -> Result<Vec<u8>, String> {
    let meta = if reject_symlink {
        fs::symlink_metadata(path)
    } else {
        fs::metadata(path)
    }
    .map_err(|err| format!("{} : {}", read_err_prefix, err))?;

    if reject_symlink && meta.file_type().is_symlink() {
        return Err(format!(
            "{} : lien symbolique refusé par sécurité.",
            read_err_prefix
        ));
    }
    if !meta.is_file() {
        return Err(format!(
            "{} : un fichier régulier est attendu.",
            read_err_prefix
        ));
    }
    if meta.len() > max_bytes as u64 {
        return Err(too_large_msg.to_string());
    }

    let file = File::open(path).map_err(|err| format!("{} : {}", read_err_prefix, err))?;
    let mut bytes = Vec::new();
    file.take((max_bytes as u64).saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|err| format!("{} : {}", read_err_prefix, err))?;
    if bytes.len() > max_bytes {
        return Err(too_large_msg.to_string());
    }
    Ok(bytes)
}

fn validate_slot_bytes(slot: &str, bytes: &[u8]) -> Result<(), String> {
    let trimmed = bytes.trim_ascii();
    match slot {
        "state" => {
            if !(trimmed.starts_with(b"{") && trimmed.ends_with(b"}")) {
                return Err(
                    "Enregistrement refusé : l'état doit être un objet JSON valide.".to_string(),
                );
            }
        }
        "mode" => {
            if !matches!(trimmed, b"\"calc\"" | b"\"baches\"" | b"\"history\"") {
                return Err("Enregistrement refusé : mode de navigation inconnu.".to_string());
            }
        }
        _ => return Err("Emplacement de stockage inconnu.".to_string()),
    }
    Ok(())
}

/// Lit un emplacement sans jamais créer de dossier ni écrire de fichier.
/// Un premier lancement renvoie donc `exists: false` sans aucun écrasement.
pub(crate) fn load_slot_from_dir(dir: &Path, slot: &str) -> Result<StorageLoad, String> {
    let (file_name, max_bytes) = slot_spec(slot)?;
    let path = dir.join(file_name);
    let path_text = path.to_string_lossy().into_owned();
    let _guard = lock_storage()?;

    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return Ok(StorageLoad {
                slot: slot.to_string(),
                exists: false,
                content: None,
                path: path_text,
                bytes: 0,
            });
        }
        Err(err) => {
            return Err(format!(
                "Lecture du stockage local impossible ({}) : {}",
                path_text, err
            ));
        }
    };

    if meta.file_type().is_symlink() {
        return Err(format!(
            "Le chemin de stockage local est un lien symbolique non autorisé : {}",
            path_text
        ));
    }
    if !meta.is_file() {
        return Err(format!(
            "Le chemin de stockage local n'est pas un fichier : {}",
            path_text
        ));
    }

    let too_large = format!(
        "Le fichier de stockage local dépasse la taille autorisée ({} octets). Il n'a pas été modifié.",
        max_bytes
    );
    let err_prefix = format!("Lecture du stockage local impossible ({})", path_text);
    let bytes = read_bounded_file(&path, max_bytes, true, &too_large, &err_prefix)?;

    let len = bytes.len();
    let content = String::from_utf8(bytes).map_err(|_| {
        "Le fichier de stockage local n'est pas un texte UTF-8 valide. Il n'a pas été modifié."
            .to_string()
    })?;

    Ok(StorageLoad {
        slot: slot.to_string(),
        exists: true,
        content: Some(content),
        path: path_text,
        bytes: len,
    })
}

#[tauri::command(async)]
pub fn storage_load(app: AppHandle, slot: String) -> Result<StorageLoad, String> {
    let dir = data_dir(&app)?;
    load_slot_from_dir(&dir, &slot)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageSaved {
    pub slot: String,
    pub path: String,
    pub bytes: usize,
    pub saved_at_unix_ms: u64,
}

pub(crate) fn save_slot_to_dir(
    dir: &Path,
    slot: &str,
    content: String,
) -> Result<StorageSaved, String> {
    let (file_name, max_bytes) = slot_spec(slot)?;
    let bytes = content.into_bytes();
    if bytes.is_empty() {
        return Err("Enregistrement refusé : contenu vide.".to_string());
    }
    if bytes.len() > max_bytes {
        return Err(format!(
            "Enregistrement refusé : le contenu dépasse la taille autorisée ({} octets).",
            max_bytes
        ));
    }
    validate_slot_bytes(slot, &bytes)?;

    let target = dir.join(file_name);
    let _guard = lock_storage()?;
    write_atomic_file(dir, &target, &bytes)?;

    Ok(StorageSaved {
        slot: slot.to_string(),
        path: target.to_string_lossy().into_owned(),
        bytes: bytes.len(),
        saved_at_unix_ms: now_unix_ms(),
    })
}

#[tauri::command(async)]
pub fn storage_save(app: AppHandle, slot: String, content: String) -> Result<StorageSaved, String> {
    let dir = data_dir(&app)?;
    save_slot_to_dir(&dir, &slot, content)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub file_name: String,
    pub path: String,
    pub bytes: usize,
    pub created_at_unix_ms: u64,
}

pub(crate) fn backup_in_dir(dir: &Path, content: String) -> Result<BackupInfo, String> {
    let bytes = content.into_bytes();
    if bytes.is_empty() {
        return Err("Sauvegarde préalable refusée : état actuel vide.".to_string());
    }
    if bytes.len() > MAX_STATE_BYTES {
        return Err(format!(
            "Sauvegarde préalable refusée : l'état dépasse la taille autorisée ({} octets).",
            MAX_STATE_BYTES
        ));
    }

    let _guard = lock_storage()?;
    let created = now_unix_ms();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = format!("pre-restore_{}-{}.json", created, seq);
    let target = dir.join(&file_name);
    write_atomic_file(dir, &target, &bytes)?;

    Ok(BackupInfo {
        file_name,
        path: target.to_string_lossy().into_owned(),
        bytes: bytes.len(),
        created_at_unix_ms: created,
    })
}

/// Copie l'état courant dans `data/backups/pre-restore_<horodatage>.json`
/// avant un remplacement par restauration. L'écriture est atomique et le
/// fichier de sauvegarde n'écrase jamais une sauvegarde existante.
#[tauri::command(async)]
pub fn storage_backup_before_restore(
    app: AppHandle,
    content: String,
) -> Result<BackupInfo, String> {
    let dir = backups_dir(&app)?;
    backup_in_dir(&dir, content)
}

fn temp_suffix() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}-{}", std::process::id(), nanos, seq)
}

fn create_temp_file(dir: &Path, target_name: &str) -> io::Result<(PathBuf, File)> {
    for _ in 0..16 {
        let path = dir.join(format!(".{}.tmp-{}", target_name, temp_suffix()));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "aucun nom de fichier temporaire disponible",
    ))
}

/// Remplace la cible par le fichier temporaire. Sous Windows, un antivirus ou
/// un indexeur peut tenir brièvement la cible ouverte : quelques tentatives
/// espacées sont faites sur les erreurs de partage transitoires.
fn replace_file(temp: &Path, target: &Path) -> io::Result<()> {
    let mut last_error: Option<io::Error> = None;
    for attempt in 0..8u64 {
        match fs::rename(temp, target) {
            Ok(()) => return Ok(()),
            Err(err) => {
                let retryable =
                    cfg!(windows) && matches!(err.raw_os_error(), Some(5) | Some(32) | Some(33));
                if !retryable || attempt == 7 {
                    return Err(err);
                }
                last_error = Some(err);
                std::thread::sleep(Duration::from_millis(25 * (attempt + 1)));
            }
        }
    }
    Err(last_error.unwrap_or_else(|| io::Error::other("remplacement atomique impossible")))
}

/// Écrit `bytes` dans un fichier temporaire du dossier `dir`, force l'écriture
/// sur disque, puis remplace `target`. En cas d'échec, la cible existante reste
/// intacte et le fichier temporaire est supprimé au mieux.
pub(crate) fn write_atomic_file(dir: &Path, target: &Path, bytes: &[u8]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|err| {
        format!(
            "Création du dossier de données impossible ({}) : {}",
            dir.to_string_lossy(),
            err
        )
    })?;

    let target_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "Nom de fichier cible invalide.".to_string())?;

    let (temp_path, mut file) = create_temp_file(dir, target_name).map_err(|err| {
        format!(
            "Création du fichier temporaire impossible dans {} : {}",
            dir.to_string_lossy(),
            err
        )
    })?;

    let write_result = file
        .write_all(bytes)
        .and_then(|_| file.flush())
        .and_then(|_| file.sync_all());
    // Fermer le descripteur avant le remplacement, obligatoire sous Windows.
    drop(file);

    if let Err(err) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(format!(
            "Écriture du fichier « {} » impossible : {}",
            target.to_string_lossy(),
            err
        ));
    }

    if let Err(err) = replace_file(&temp_path, target) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!(
            "Remplacement du fichier « {} » impossible : {}",
            target.to_string_lossy(),
            err
        ));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestDir(PathBuf);

    impl TestDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "bachecalc_test_{}_{}_{}",
                name,
                std::process::id(),
                TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&dir);
            Self(dir)
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn first_launch_does_not_create_dir_or_files() {
        let td = TestDir::new("first_launch");
        let missing = td.0.join("nested").join("data");
        let loaded = load_slot_from_dir(&missing, "state").expect("load should succeed");
        assert!(!loaded.exists);
        assert!(loaded.content.is_none());
        assert_eq!(loaded.bytes, 0);
        assert!(
            !missing.exists(),
            "data directory must not be created on load"
        );
    }

    #[test]
    fn save_and_reload_roundtrip_leaves_no_temp_files() {
        let td = TestDir::new("roundtrip");
        let payload = r#"{"version":2,"lines":[{"id":"1"}]}"#.to_string();
        let saved = save_slot_to_dir(&td.0, "state", payload.clone()).expect("save succeeds");
        assert_eq!(saved.bytes, payload.len());

        let loaded = load_slot_from_dir(&td.0, "state").expect("reload succeeds");
        assert!(loaded.exists);
        assert_eq!(loaded.content.as_deref(), Some(payload.as_str()));

        let mode_saved = save_slot_to_dir(&td.0, "mode", "\"baches\"".to_string()).unwrap();
        assert_eq!(mode_saved.slot, "mode");
        let mode_loaded = load_slot_from_dir(&td.0, "mode").unwrap();
        assert_eq!(mode_loaded.content.as_deref(), Some("\"baches\""));

        let entries: Vec<String> = fs::read_dir(&td.0)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().all(|n| !n.contains(".tmp-")));
    }

    #[test]
    fn rejects_empty_oversized_unknown_and_invalid_utf8() {
        let td = TestDir::new("rejections");
        assert!(save_slot_to_dir(&td.0, "state", String::new()).is_err());
        assert!(save_slot_to_dir(&td.0, "unknown", "{}".to_string()).is_err());
        assert!(save_slot_to_dir(&td.0, "mode", "x".repeat(MAX_MODE_BYTES + 1)).is_err());

        fs::create_dir_all(&td.0).unwrap();
        fs::write(td.0.join(STATE_FILE), [0xff, 0xfe, 0x00]).unwrap();
        let err = load_slot_from_dir(&td.0, "state").err().unwrap();
        assert!(err.contains("UTF-8"));
        // Invalid file must remain untouched.
        assert_eq!(
            fs::read(td.0.join(STATE_FILE)).unwrap(),
            vec![0xff, 0xfe, 0x00]
        );
    }

    #[test]
    fn failed_replace_preserves_existing_file_and_cleans_temp() {
        let td = TestDir::new("failed_replace");
        let dir_target = td.0.join(STATE_FILE);
        fs::create_dir_all(&dir_target).unwrap();
        let err = save_slot_to_dir(&td.0, "state", "{}".to_string())
            .err()
            .unwrap();
        assert!(!err.is_empty());
        assert!(dir_target.is_dir());
        let temps: Vec<_> = fs::read_dir(&td.0)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .collect();
        assert!(
            temps.is_empty(),
            "temporary file should be cleaned on error"
        );
    }

    #[test]
    fn pre_restore_backups_are_unique_and_non_destructive() {
        let td = TestDir::new("backups");
        let b1 = backup_in_dir(&td.0, "{\"a\":1}".to_string()).unwrap();
        let b2 = backup_in_dir(&td.0, "{\"a\":2}".to_string()).unwrap();
        assert_ne!(b1.file_name, b2.file_name);
        assert_eq!(fs::read_to_string(&b1.path).unwrap(), "{\"a\":1}");
        assert_eq!(fs::read_to_string(&b2.path).unwrap(), "{\"a\":2}");
    }

    #[test]
    fn concurrent_saves_do_not_corrupt_target() {
        let td = TestDir::new("concurrent");
        let dir = td.0.clone();
        std::thread::scope(|s| {
            for i in 0..8 {
                let d = dir.clone();
                s.spawn(move || {
                    for j in 0..5 {
                        let content = format!("{{\"worker\":{},\"iter\":{}}}", i, j);
                        save_slot_to_dir(&d, "state", content).unwrap();
                    }
                });
            }
        });
        let loaded = load_slot_from_dir(&td.0, "state").unwrap();
        let text = loaded.content.unwrap();
        assert!(text.starts_with("{\"worker\":") && text.ends_with('}'));
    }

    #[test]
    fn instance_lock_blocks_second_holder_and_releases_on_drop() {
        let td = TestDir::new("instance_lock");
        let lock1 = acquire_lock_in_dir(&td.0).expect("first lock should succeed");
        let err = acquire_lock_in_dir(&td.0).err().unwrap();
        assert!(err.contains("déjà"));
        drop(lock1);
        let _lock2 = acquire_lock_in_dir(&td.0).expect("lock should succeed after drop");
    }

    #[test]
    fn rejects_invalid_state_and_mode_formats() {
        let td = TestDir::new("slot_formats");
        assert!(save_slot_to_dir(&td.0, "state", "[]".to_string()).is_err());
        assert!(save_slot_to_dir(&td.0, "state", "not-json".to_string()).is_err());
        assert!(save_slot_to_dir(&td.0, "mode", "\"unknown\"".to_string()).is_err());
        assert!(save_slot_to_dir(&td.0, "mode", "calc".to_string()).is_err());
    }

    #[test]
    fn read_bounded_rejects_oversized_file_without_full_read() {
        let td = TestDir::new("bounded_read");
        fs::create_dir_all(&td.0).unwrap();
        let path = td.0.join(MODE_FILE);
        fs::write(&path, vec![b'a'; MAX_MODE_BYTES + 100]).unwrap();
        let err = load_slot_from_dir(&td.0, "mode").err().unwrap();
        assert!(err.contains("taille autorisée"));
    }
}
