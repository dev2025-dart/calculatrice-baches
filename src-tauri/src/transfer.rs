//! Échanges de fichiers avec l'utilisateur : export PDF, JSON, HTML et choix
//! d'une sauvegarde à importer. Les octets exportés ne sont jamais transformés
//! (le moteur PDF existant reste seul responsable de leur contenu).

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::storage::{read_bounded_file, write_atomic_file, MAX_BACKUP_BYTES};

/// Un export utilisateur (PDF, sauvegarde JSON, rapport) reste limité à 64 Mo.
const MAX_EXPORT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub suggested_name: String,
    pub filter_name: Option<String>,
    pub extensions: Vec<String>,
    pub bytes: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub saved: bool,
    pub path: Option<String>,
    pub file_name: Option<String>,
    pub bytes: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfOpenResult {
    pub opened: bool,
    pub exists: bool,
    pub message: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedBackup {
    pub canceled: bool,
    pub file_name: Option<String>,
    pub path: Option<String>,
    pub bytes: usize,
    pub content: Option<String>,
}

fn sanitize_label(value: &str, fallback: &str) -> String {
    let cleaned: String = value.chars().filter(|c| !c.is_control()).collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

/// Vérifie les noms de périphériques réservés Windows (CON, PRN, AUX, NUL, COM1..9, LPT1..9).
fn is_windows_reserved_name(file_name: &str) -> bool {
    let stem = file_name.split('.').next().unwrap_or("");
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Ne conserve qu'un nom de fichier simple : pas de séparateur de dossier, pas
/// de caractère réservé Windows, pas de composant `.` ou `..`, ni nom réservé.
fn sanitize_file_name(value: &str) -> String {
    let base = value.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']).trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." || is_windows_reserved_name(trimmed)
    {
        "export.bin".to_string()
    } else {
        trimmed.chars().take(160).collect()
    }
}

fn sanitize_extensions(values: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for value in values {
        let cleaned: String = value
            .trim()
            .trim_start_matches('.')
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        if !cleaned.is_empty() && cleaned.len() <= 12 && !out.contains(&cleaned) {
            out.push(cleaned);
        }
        if out.len() >= 8 {
            break;
        }
    }
    out
}

/// Demande une destination à l'utilisateur puis écrit les octets tels quels,
/// via un fichier temporaire et un remplacement atomique. Un dialogue annulé
/// renvoie `saved: false` sans erreur.
#[tauri::command]
pub async fn export_file(app: AppHandle, request: ExportRequest) -> Result<ExportResult, String> {
    if request.bytes.is_empty() {
        return Err("Export refusé : le fichier à enregistrer est vide.".to_string());
    }
    if request.bytes.len() > MAX_EXPORT_BYTES {
        return Err(format!(
            "Export refusé : le fichier dépasse la taille autorisée ({} Mo).",
            MAX_EXPORT_BYTES / (1024 * 1024)
        ));
    }

    let file_name = sanitize_file_name(&request.suggested_name);
    let extensions = sanitize_extensions(&request.extensions);
    let filter_name = sanitize_label(
        request.filter_name.as_deref().unwrap_or("Fichier"),
        "Fichier",
    );

    let mut builder = app
        .dialog()
        .file()
        .set_title("Enregistrer le fichier")
        .set_file_name(file_name.as_str());
    if !extensions.is_empty() {
        let refs: Vec<&str> = extensions.iter().map(|ext| ext.as_str()).collect();
        builder = builder.add_filter(filter_name.as_str(), &refs);
    }

    let Some(picked) = builder.blocking_save_file() else {
        return Ok(ExportResult {
            saved: false,
            path: None,
            file_name: None,
            bytes: 0,
        });
    };
    let path = picked
        .into_path()
        .map_err(|err| format!("Destination choisie non prise en charge : {}", err))?;
    if path.is_dir() {
        return Err("Export impossible : la destination choisie est un dossier.".to_string());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "Export impossible : dossier de destination introuvable.".to_string())?;

    write_atomic_file(parent, &path, &request.bytes)?;

    let final_path = path.to_string_lossy().to_string();
    let final_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.to_string())
        .unwrap_or(file_name);
    Ok(ExportResult {
        saved: true,
        path: Some(final_path),
        file_name: Some(final_name),
        bytes: request.bytes.len(),
    })
}

fn validate_existing_pdf_path(raw_path: &str) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Aucun chemin de fichier PDF n'est associé à ce devis.".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("Chemin de fichier PDF invalide.".to_string());
    }
    let is_pdf = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false);
    if !is_pdf {
        return Err("Seuls les fichiers PDF existants peuvent être ouverts.".to_string());
    }
    match std::fs::metadata(&path) {
        Ok(meta) if meta.is_file() => Ok(path),
        Ok(_) => Err("L'emplacement indiqué ne correspond pas à un fichier PDF.".to_string()),
        Err(_) => Err("Le fichier PDF n'existe plus à l'emplacement enregistré.".to_string()),
    }
}

fn open_pdf_with_system(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(|err| format!("Impossible d'ouvrir le lecteur PDF Windows : {}", err))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|err| format!("Impossible d'ouvrir le fichier PDF : {}", err))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|err| format!("Impossible d'ouvrir le fichier PDF : {}", err))?;
        return Ok(());
    }
}

/// Ouvre directement un fichier PDF déjà enregistré, sans jamais le recréer ni le modifier.
#[tauri::command]
pub async fn open_existing_pdf(path: String) -> Result<PdfOpenResult, String> {
    let valid_path = match validate_existing_pdf_path(&path) {
        Ok(p) => p,
        Err(msg) => {
            return Ok(PdfOpenResult {
                opened: false,
                exists: false,
                message: Some(msg),
            });
        }
    };
    open_pdf_with_system(&valid_path)?;
    Ok(PdfOpenResult {
        opened: true,
        exists: true,
        message: None,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfReadResult {
    pub ok: bool,
    pub exists: bool,
    pub message: Option<String>,
    pub content: Option<String>,
    pub bytes: usize,
}

/// Encodage base64 minimal (RFC 4648), sans dépendance externe : les octets du
/// PDF traversent le pont Tauri sans transformation binaire JSON.
fn base64_encode(data: &[u8]) -> String {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            ALPHABET[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// Lit les octets d'un PDF déjà enregistré pour le visualiseur intégré de
/// l'application. Le document n'est jamais modifié ni recréé ; seule son
/// existence et son extension sont vérifiées.
#[tauri::command]
pub async fn read_existing_pdf(path: String) -> Result<PdfReadResult, String> {
    let valid_path = match validate_existing_pdf_path(&path) {
        Ok(p) => p,
        Err(msg) => {
            return Ok(PdfReadResult {
                ok: false,
                exists: false,
                message: Some(msg),
                content: None,
                bytes: 0,
            });
        }
    };
    let bytes = read_bounded_file(
        &valid_path,
        MAX_EXPORT_BYTES,
        false,
        "Fichier PDF trop volumineux : 64 Mo maximum.",
        "Lecture du fichier PDF impossible",
    )?;
    Ok(PdfReadResult {
        ok: true,
        exists: true,
        message: None,
        content: Some(base64_encode(&bytes)),
        bytes: bytes.len(),
    })
}

/// Lit le texte d'une sauvegarde JSON choisie par l'utilisateur, sans la
/// valider ni l'appliquer. La validation complète, l'aperçu, la confirmation
/// et l'empreinte SHA-256 restent dans le noyau JavaScript existant.
#[tauri::command]
pub async fn pick_backup_file(app: AppHandle) -> Result<PickedBackup, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Choisir une sauvegarde Calculatrice Bâches")
        .add_filter("Sauvegarde JSON", &["json"])
        .blocking_pick_file()
    else {
        return Ok(PickedBackup {
            canceled: true,
            file_name: None,
            path: None,
            bytes: 0,
            content: None,
        });
    };

    let path = picked
        .into_path()
        .map_err(|err| format!("Fichier choisi non pris en charge : {}", err))?;
    let bytes = read_bounded_file(
        &path,
        MAX_BACKUP_BYTES,
        false,
        "Fichier trop volumineux : 25 Mo maximum.",
        "Lecture du fichier impossible",
    )?;
    let content = String::from_utf8(bytes)
        .map_err(|_| "Lecture du fichier impossible : texte UTF-8 attendu.".to_string())?;
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("Sauvegarde.json")
        .to_string();

    Ok(PickedBackup {
        canceled: false,
        file_name: Some(file_name),
        path: None,
        bytes: content.len(),
        content: Some(content),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_file_name_strips_paths_and_reserved_chars() {
        assert_eq!(sanitize_file_name("..\\..\\evil:name?.pdf"), "evilname.pdf");
        assert_eq!(
            sanitize_file_name("a/b/Devis 2026-01.pdf"),
            "Devis 2026-01.pdf"
        );
        assert_eq!(sanitize_file_name(".."), "export.bin");
        assert_eq!(sanitize_file_name("   .   "), "export.bin");
        assert_eq!(sanitize_file_name("nom<>|\"*.json."), "nom.json");
        assert_eq!(sanitize_file_name("CON.pdf"), "export.bin");
        assert_eq!(sanitize_file_name("nul"), "export.bin");
        assert_eq!(sanitize_file_name("LPT1.txt"), "export.bin");
    }

    #[test]
    fn sanitize_extensions_normalizes_and_limits() {
        let input = vec![
            ".PDF".to_string(),
            "pdf".to_string(),
            " json ".to_string(),
            "bad/ext!".to_string(),
            "".to_string(),
        ];
        assert_eq!(sanitize_extensions(&input), vec!["pdf", "json", "badext"]);
    }

    #[test]
    fn sanitize_label_removes_control_chars_with_fallback() {
        assert_eq!(sanitize_label("\n\t  ", "Fichier"), "Fichier");
        assert_eq!(
            sanitize_label("Document\x00 PDF", "Fichier"),
            "Document PDF"
        );
    }

    #[test]
    fn validate_existing_pdf_rejects_missing_relative_and_non_pdf() {
        assert!(validate_existing_pdf_path("").is_err());
        assert!(validate_existing_pdf_path("relative.pdf").is_err());

        let base = std::env::temp_dir().join(format!(
            "bachecalc_pdf_open_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();

        let missing_pdf = base.join("absent.pdf");
        assert!(validate_existing_pdf_path(missing_pdf.to_str().unwrap()).is_err());
        assert!(!missing_pdf.exists());

        let txt_file = base.join("note.txt");
        std::fs::write(&txt_file, b"hello").unwrap();
        assert!(validate_existing_pdf_path(txt_file.to_str().unwrap()).is_err());

        let ok_pdf = base.join("devis.pdf");
        std::fs::write(&ok_pdf, b"%PDF-1.4\n").unwrap();
        let validated = validate_existing_pdf_path(ok_pdf.to_str().unwrap()).unwrap();
        assert_eq!(validated, ok_pdf);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn base64_encoder_matches_rfc4648_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(
            base64_encode(b"Calculatrice Baches"),
            "Q2FsY3VsYXRyaWNlIEJhY2hlcw=="
        );
        // Décodage symétrique simple pour les octets arbitraires.
        let bytes: Vec<u8> = (0u8..=255u8).collect();
        let encoded = base64_encode(&bytes);
        assert!(encoded.len() % 4 == 0);
        assert!(encoded.chars().all(|c| c.is_ascii() && !c.is_whitespace()));
    }
}
