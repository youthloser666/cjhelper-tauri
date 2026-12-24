use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::UNIX_EPOCH;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

const MAX_TELEGRAM_TXT_BYTES: u64 = 5 * 1024 * 1024;
const KNOWN_REGIONAL_TOKENS: &[&str] = &["-cjn-", "-cjs-", "-compiled-"];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct TelegramTxtPayload {
    pub file_name: String,
    pub file_path: String,
    pub modified_ms: u64,
    pub size_bytes: u64,
    pub content: String,
}

/// Resolves `<Downloads>\Telegram Desktop` when present, falling back to `<Downloads>`.
pub fn resolve_default_telegram_dir(download_dir: Option<PathBuf>) -> String {
    let Some(base_dir) = download_dir else {
        return String::new();
    };
    let telegram_dir = base_dir.join("Telegram Desktop");
    if telegram_dir.is_dir() {
        return telegram_dir.to_string_lossy().to_string();
    }
    base_dir.to_string_lossy().to_string()
}

/// Scans `folder_path` non-recursively for the newest UTF-8 `.txt` file (`<= 5 MB`),
/// scoping strictly by `region_token` when any regional `.txt` files (`-cjn-`, `-cjs-`, `-compiled-`) exist.
pub fn scan_latest_txt_in_dir(
    folder_path: &Path,
    region_token: Option<&str>,
) -> Result<Option<TelegramTxtPayload>, String> {
    if !folder_path.exists() || !folder_path.is_dir() {
        return Ok(None);
    }

    let entries = std::fs::read_dir(folder_path)
        .map_err(|err| format!("Gagal membaca folder '{}': {err}", folder_path.display()))?;

    let mut candidates: Vec<(u64, String, PathBuf, u64)> = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        let is_txt = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("txt"))
            .unwrap_or(false);
        if !is_txt {
            continue;
        }

        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() || meta.len() > MAX_TELEGRAM_TXT_BYTES {
            continue;
        }

        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let file_name = entry.file_name().to_string_lossy().to_string();
        candidates.push((modified_ms, file_name, path, meta.len()));
    }

    if candidates.is_empty() {
        return Ok(None);
    }

    let normalized_token = region_token
        .map(|token| token.trim().to_lowercase())
        .filter(|token| !token.is_empty());

    let has_any_regional = candidates.iter().any(|(_, name, _, _)| {
        let lower = name.to_lowercase();
        KNOWN_REGIONAL_TOKENS.iter().any(|token| lower.contains(token))
    });

    let scoped: Vec<(u64, String, PathBuf, u64)> = if let Some(ref token) = normalized_token {
        let matching: Vec<_> = candidates
            .iter()
            .filter(|(_, name, _, _)| name.to_lowercase().contains(token))
            .cloned()
            .collect();
        if !matching.is_empty() {
            matching
        } else if has_any_regional {
            return Ok(None);
        } else {
            candidates
        }
    } else {
        candidates
    };

    let newest = scoped.into_iter().max_by(|a, b| {
        a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1))
    });

    let Some((modified_ms, file_name, best_path, size_bytes)) = newest else {
        return Ok(None);
    };

    let bytes = std::fs::read(&best_path)
        .map_err(|err| format!("Gagal membaca file '{}': {err}", best_path.display()))?;
    let content = String::from_utf8_lossy(&bytes).into_owned();

    Ok(Some(TelegramTxtPayload {
        file_name,
        file_path: best_path.to_string_lossy().to_string(),
        modified_ms,
        size_bytes,
        content,
    }))
}

#[tauri::command]
pub fn get_default_telegram_download_dir(app: tauri::AppHandle) -> Result<String, String> {
    let download_dir = app.path().download_dir().ok();
    Ok(resolve_default_telegram_dir(download_dir))
}

#[tauri::command]
pub async fn pick_telegram_watch_folder(app: tauri::AppHandle) -> Result<String, String> {
    let (tx, rx) = mpsc::channel();
    app.dialog().file().pick_folder(move |folder| {
        let path_str = folder
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let _ = tx.send(path_str);
    });
    rx.recv().map_err(|err| err.to_string())
}

#[tauri::command]
pub fn scan_latest_telegram_txt(
    folder_path: String,
    region_token: Option<String>,
) -> Result<Option<TelegramTxtPayload>, String> {
    let trimmed = folder_path.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    scan_latest_txt_in_dir(Path::new(trimmed), region_token.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("cjhelper_tg_txt_{label}_{nanos}"));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn resolve_default_telegram_dir_prefers_telegram_desktop_subdir_when_present() {
        let base = unique_temp_dir("default_dir");
        assert_eq!(
            resolve_default_telegram_dir(Some(base.clone())),
            base.to_string_lossy()
        );

        let tg_dir = base.join("Telegram Desktop");
        fs::create_dir_all(&tg_dir).unwrap();
        assert_eq!(
            resolve_default_telegram_dir(Some(base.clone())),
            tg_dir.to_string_lossy()
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn scan_latest_txt_in_dir_filters_extension_and_isolates_regional_files() {
        let dir = unique_temp_dir("scan_latest");
        assert_eq!(scan_latest_txt_in_dir(&dir, Some("-cjn-")).unwrap(), None);

        fs::write(dir.join("ignore.csv"), "a,b,c").unwrap();
        fs::write(dir.join("hdupdatecj-cjs-20261223_0958.txt"), "CJS content").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(25));
        fs::write(dir.join("hdupdatecj-compiled-20261223_1001.txt"), "Compiled content").unwrap();

        // When regional files exist but CJN is absent, CJN must not receive CJS or COMPILED
        assert_eq!(scan_latest_txt_in_dir(&dir, Some("-cjn-")).unwrap(), None);
        assert_eq!(
            scan_latest_txt_in_dir(&dir, Some("-compiled-"))
                .unwrap()
                .unwrap()
                .file_name,
            "hdupdatecj-compiled-20261223_1001.txt"
        );

        std::thread::sleep(std::time::Duration::from_millis(25));
        fs::write(
            dir.join("hdupdatecj-cjn-20261223_1000.txt"),
            "*SITE DOWN*\n14DMK0078\n*UPDATE RING POTENSI ISOLATED*\nLINK-1",
        )
        .unwrap();

        let found_cjn = scan_latest_txt_in_dir(&dir, Some("-cjn-"))
            .unwrap()
            .expect("should find matching cjn txt");
        assert_eq!(found_cjn.file_name, "hdupdatecj-cjn-20261223_1000.txt");
        assert!(found_cjn.content.contains("*UPDATE RING POTENSI ISOLATED*"));
        assert!(found_cjn.size_bytes > 0);

        let _ = fs::remove_dir_all(&dir);
    }
}
