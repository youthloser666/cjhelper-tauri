use crate::commands::{apply_master_rows_to_state, AppState};
use crate::master_parser::MasterDataFrame;
use calamine::{open_workbook_auto, Data, Reader};
use chrono::{Duration, NaiveDate};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::UNIX_EPOCH;
use tauri::State;
use tauri_plugin_dialog::DialogExt;

const MAX_MASTER_EXCEL_BYTES: u64 = 25 * 1024 * 1024;
const MAX_MASTER_UPDATE_COLUMNS: usize = 25; // Columns A through Y
const KNOWN_REGIONAL_TOKENS: &[&str] = &["-cjn-", "-cjs-", "-compiled-"];
const EXCEL_EXTENSIONS: &[&str] = &["xlsx", "xlsm", "xlsb"];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct MasterExcelMetadata {
    pub file_name: String,
    pub file_path: String,
    pub modified_ms: u64,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct MasterExcelLoadResult {
    pub count: usize,
    pub status: String,
    pub file_name: String,
    pub file_path: String,
    pub modified_ms: u64,
    pub size_bytes: u64,
}

fn excel_serial_to_iso_datetime(serial: f64) -> String {
    if !serial.is_finite() || serial <= 0.0 {
        return String::new();
    }
    let Some(base_date) = NaiveDate::from_ymd_opt(1899, 12, 30) else {
        return String::new();
    };
    let Some(base_dt) = base_date.and_hms_opt(0, 0, 0) else {
        return String::new();
    };
    let total_seconds = (serial * 86_400.0).round() as i64;
    let dt = base_dt + Duration::seconds(total_seconds);
    dt.format("%Y-%m-%d %H:%M:%S").to_string()
}

fn format_excel_cell(cell: &Data, is_datetime_col: bool) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::DateTime(dt) => excel_serial_to_iso_datetime(dt.as_f64()),
        Data::DateTimeIso(s) => s.trim().replace('T', " "),
        Data::DurationIso(s) => s.trim().to_string(),
        Data::Float(f) => {
            if is_datetime_col && *f > 20_000.0 {
                excel_serial_to_iso_datetime(*f)
            } else if f.fract() == 0.0 {
                format!("{:.0}", f)
            } else {
                f.to_string()
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => b.to_string(),
        Data::Error(_) => String::new(),
    }
}

fn find_update_sheet_name(sheet_names: &[String]) -> Option<String> {
    sheet_names
        .iter()
        .find(|name| name.trim().eq_ignore_ascii_case("Update"))
        .cloned()
}

fn has_update_sheet(path: &Path) -> bool {
    let Ok(workbook) = open_workbook_auto(path) else {
        return false;
    };
    find_update_sheet_name(&workbook.sheet_names().to_vec()).is_some()
}

/// Reads columns `A` through `Y` (up to 25 columns) from the `Update` sheet downward,
/// preserving Excel timestamps, formula cached values, and the first column name on duplicates.
pub fn read_master_update_sheet_rows(path: &Path) -> Result<MasterDataFrame, String> {
    let mut workbook = open_workbook_auto(path)
        .map_err(|err| format!("Gagal membuka file Excel '{}': {err}", path.display()))?;
    let sheet_names = workbook.sheet_names().to_vec();
    let update_sheet = find_update_sheet_name(&sheet_names)
        .ok_or_else(|| "Sheet 'Update' tidak ditemukan di file Excel.".to_string())?;
    let range = workbook
        .worksheet_range(&update_sheet)
        .map_err(|err| format!("Gagal membaca sheet 'Update': {err}"))?;

    let mut rows_iter = range.rows();
    let Some(header_row) = rows_iter.next() else {
        return Ok(Vec::new());
    };

    let col_limit = header_row.len().min(MAX_MASTER_UPDATE_COLUMNS);
    let headers: Vec<String> = header_row[..col_limit]
        .iter()
        .map(|cell| cell.to_string().trim().to_uppercase())
        .collect();

    if headers.iter().all(|h| h.is_empty()) {
        return Ok(Vec::new());
    }

    let datetime_cols: Vec<bool> = headers
        .iter()
        .map(|h| h.contains("DATE") || h.contains("TIME"))
        .collect();

    let mut parsed_rows = MasterDataFrame::new();
    for row in rows_iter {
        let mut row_map = HashMap::new();
        let mut has_non_empty = false;

        for (col_idx, header_name) in headers.iter().enumerate() {
            if header_name.is_empty() {
                continue;
            }
            let cell_value = row
                .get(col_idx)
                .map(|cell| format_excel_cell(cell, datetime_cols[col_idx]))
                .unwrap_or_default();
            if !cell_value.is_empty() {
                has_non_empty = true;
            }
            // Keep first occurrence so helper columns U (Site ID) / W (Remark) never overwrite E / N.
            row_map.entry(header_name.clone()).or_insert(cell_value);
        }

        if has_non_empty && !row_map.is_empty() {
            parsed_rows.push(row_map);
        }
    }

    Ok(parsed_rows)
}

/// Non-recursively scans `folder_path` for the newest Excel file containing an `Update` sheet,
/// applying strict region token isolation when `-cjn-`, `-cjs-`, or `-compiled-` files exist.
pub fn scan_latest_master_excel_in_dir(
    folder_path: &Path,
    region_token: Option<&str>,
) -> Result<Option<MasterExcelMetadata>, String> {
    if !folder_path.exists() || !folder_path.is_dir() {
        return Ok(None);
    }

    let entries = std::fs::read_dir(folder_path)
        .map_err(|err| format!("Gagal membaca folder '{}': {err}", folder_path.display()))?;

    let mut candidates: Vec<(u64, String, PathBuf, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().to_string();
        if file_name.starts_with("~$") {
            continue;
        }
        let is_excel = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| {
                let lower = ext.to_lowercase();
                EXCEL_EXTENSIONS.contains(&lower.as_str())
            })
            .unwrap_or(false);
        if !is_excel {
            continue;
        }

        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_MASTER_EXCEL_BYTES {
            continue;
        }

        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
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

    let mut scoped: Vec<(u64, String, PathBuf, u64)> = if let Some(ref token) = normalized_token {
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

    scoped.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

    for (modified_ms, file_name, path, size_bytes) in scoped {
        if has_update_sheet(&path) {
            return Ok(Some(MasterExcelMetadata {
                file_name,
                file_path: path.to_string_lossy().to_string(),
                modified_ms,
                size_bytes,
            }));
        }
    }

    Ok(None)
}

#[tauri::command]
pub async fn pick_master_excel_file(app: tauri::AppHandle) -> Result<String, String> {
    let (tx, rx) = mpsc::channel();
    app.dialog()
        .file()
        .add_filter("Excel", EXCEL_EXTENSIONS)
        .pick_file(move |file_path| {
            let path_str = file_path
                .and_then(|p| p.into_path().ok())
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            let _ = tx.send(path_str);
        });
    rx.recv().map_err(|err| err.to_string())
}

#[tauri::command]
pub fn scan_latest_master_excel(
    folder_path: String,
    region_token: Option<String>,
) -> Result<Option<MasterExcelMetadata>, String> {
    let trimmed = folder_path.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    scan_latest_master_excel_in_dir(Path::new(trimmed), region_token.as_deref())
}

#[tauri::command]
pub fn load_master_excel(
    state: State<'_, AppState>,
    path: String,
) -> Result<MasterExcelLoadResult, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Path file Excel kosong.".to_string());
    }
    let path_obj = Path::new(trimmed);
    let meta = std::fs::metadata(path_obj)
        .map_err(|err| format!("Gagal membaca metadata file '{}': {err}", path_obj.display()))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let file_name = path_obj
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| trimmed.to_string());

    let df = read_master_update_sheet_rows(path_obj)?;
    let parsed = apply_master_rows_to_state(&state, df);

    Ok(MasterExcelLoadResult {
        count: parsed.count,
        status: parsed.status,
        file_name,
        file_path: trimmed.to_string(),
        modified_ms,
        size_bytes: meta.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sample_hdupdate_update_sheet_columns_a_to_y() {
        let sample_path = Path::new("../hdupdatecj-cjn-20261229_2034.xlsx");
        if !sample_path.exists() {
            return;
        }

        let rows = read_master_update_sheet_rows(sample_path).expect("should read Update sheet");
        assert_eq!(rows.len(), 27);

        let first = &rows[0];
        assert_eq!(first.get("NEW SITE").map(String::as_str), Some("14BRS0025"));
        assert_eq!(
            first.get("START TIME").map(String::as_str),
            Some("2026-12-29 19:49:59")
        );
        assert_eq!(
            first.get("RCA1").map(String::as_str),
            Some("Progress dispatching")
        );
        assert_eq!(
            first.get("REMARK").map(String::as_str),
            Some("Follow Up Team MTELexTIS-BRS-Q2AOP2021-DF103 MW50")
        );
        assert_eq!(
            first.get("MUST WIN 50").map(String::as_str),
            Some("MW50")
        );
    }

    #[test]
    fn skips_non_update_excel_when_scanning_directory() {
        let temp_dir = std::env::temp_dir().join("cjhelper_master_excel_scan_test");
        let _ = std::fs::remove_dir_all(&temp_dir);
        std::fs::create_dir_all(&temp_dir).unwrap();

        let sample_src = Path::new("../hdupdatecj-cjn-20261229_2034.xlsx");
        let db_src = Path::new("../db-new.xlsx");
        if !sample_src.exists() || !db_src.exists() {
            return;
        }

        std::fs::copy(sample_src, temp_dir.join("hdupdatecj-cjn-20261229_2034.xlsx")).unwrap();
        std::fs::copy(db_src, temp_dir.join("db-new.xlsx")).unwrap();

        let found_cjn = scan_latest_master_excel_in_dir(&temp_dir, Some("-cjn-"))
            .unwrap()
            .expect("should match CJN Update workbook");
        assert_eq!(found_cjn.file_name, "hdupdatecj-cjn-20261229_2034.xlsx");

        let found_cjs = scan_latest_master_excel_in_dir(&temp_dir, Some("-cjs-")).unwrap();
        assert!(found_cjs.is_none());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
