use crate::master_parser::{
    classify_master_snapshot_status, extract_master_rca, extract_master_rca2,
    extract_master_rca3, extract_master_traffic, extract_usable_cell, find_site_id_column,
    get_column_value, parse_master_table, resolve_master_field, MasterDataFrame,
    MasterParseOutcome,
};
use chrono::NaiveDateTime;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use tauri::State;
use calamine::{open_workbook_auto, Reader, Data};
use tauri_plugin_dialog::DialogExt;
use serde_json::Value;

// A generic row where keys are uppercase column names
pub type DataFrame = MasterDataFrame;

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct MplaneInfo {
    pub ip_mplane_bts: String,
    pub mplane_ip_address: String,
    pub netact_mrbts: String,
    pub bsc_name: String,
    pub circle: String,
    pub mc_cluster: String,
    pub name: String,
}

pub struct AppState {
    pub master_df: Mutex<DataFrame>,
    pub sub_master_df: Mutex<DataFrame>,
    pub db_df: Mutex<Vec<Vec<String>>>,
    pub db_headers: Mutex<Vec<String>>,
    pub db_lookup: Mutex<HashMap<String, usize>>,
    pub db_te_cache: Mutex<HashMap<String, String>>,
    pub db_indices: Mutex<HashMap<String, usize>>, // Cache for column indices
    pub wa_config: Mutex<serde_json::Value>,
    pub mplane_lookup: Mutex<HashMap<String, MplaneInfo>>,
    pub idpel_lookup: Mutex<HashMap<String, String>>,
    pub idpel_reverse: Mutex<HashMap<String, String>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            master_df: Mutex::new(Vec::new()),
            sub_master_df: Mutex::new(Vec::new()),
            db_df: Mutex::new(Vec::new()),
            db_headers: Mutex::new(Vec::new()),
            db_lookup: Mutex::new(HashMap::new()),
            db_te_cache: Mutex::new(HashMap::new()),
            db_indices: Mutex::new(HashMap::new()),
            wa_config: Mutex::new(serde_json::json!({ "saved_groups": [] })),
            mplane_lookup: Mutex::new(HashMap::new()),
            idpel_lookup: Mutex::new(HashMap::new()),
            idpel_reverse: Mutex::new(HashMap::new()),
        }
    }
}

// -----------------------------------------
// Broadcast Message Structures
// -----------------------------------------
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BroadcastEntry {
    pub wa_line: String,
    pub disp_line: String,
    pub nm: String,
    pub ol: String,
    pub nw: String,
    pub st_fmt: String,
    pub re: String,
    pub cat: String,
    pub impact: String,
    pub cluster: String,
    pub pic: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BroadcastMessage {
    pub msg: String,
    pub preview: String,
    pub cluster: String,
    pub pic: String,
    pub te: String,
    pub rts: String,
    pub display: String,
    pub count: usize,
    pub entries: Vec<BroadcastEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BroadcastFormat {
    pub line_tpl: String,
    pub remark_tpl: String,
    pub header_tpl: String,
    pub section_sd: String,
    pub section_cd: String,
    pub section_bcch: String,
    pub bcch_keyword: String,
    pub icon_char: String,
    pub spacing: bool,
}

impl Default for BroadcastFormat {
    fn default() -> Self {
        Self {
            line_tpl: "{icon} {rts} / {cluster} /  {new}  / {sitename} / {category} / {time}".to_string(),
            remark_tpl: " / {remark}".to_string(),
            header_tpl: "*SITE FULLY DOWN {region}  {date} {jam}*\n*TOTAL SITEDOWN : {total_sd}*".to_string(),
            section_sd: "SITE DOWN :".to_string(),
            section_cd: "CELLS DOWN :".to_string(),
            section_bcch: "CELL DOWN BCCH Missing NOKIA :".to_string(),
            bcch_keyword: "BCCH".to_string(),
            icon_char: "▶️".to_string(),
            spacing: false,
        }
    }
}

// -----------------------------------------
// TSV Parsing
// -----------------------------------------
#[derive(Serialize)]
pub struct ParseResult {
    pub count: usize,
    pub status: String,
}

pub fn apply_master_rows_to_state(state: &AppState, df: DataFrame) -> ParseResult {
    if df.is_empty() {
        return ParseResult {
            count: 0,
            status: "EMPTY".to_string(),
        };
    }

    let count = df.len();
    let mut master = state.master_df.lock().unwrap();
    let mut sub_master = state.sub_master_df.lock().unwrap();

    let status = classify_master_snapshot_status(&master, &df);
    match status {
        "UNCHANGED" => {}
        "UPDATED_DETAILS" => {
            *master = df;
        }
        "UPDATED" => {
            *sub_master = master.clone();
            *master = df;
        }
        _ => {
            *sub_master = df.clone();
            *master = df;
        }
    }

    ParseResult {
        count,
        status: status.to_string(),
    }
}

#[tauri::command]
pub fn parse_pasted_table(state: State<'_, AppState>, text: String) -> Result<ParseResult, String> {
    let df = match parse_master_table(&text)? {
        MasterParseOutcome::Empty => {
            return Ok(ParseResult {
                count: 0,
                status: "EMPTY".to_string(),
            });
        }
        MasterParseOutcome::UnrecognizedHeader => {
            return Ok(ParseResult {
                count: 0,
                status: "UNRECOGNIZED_HEADER".to_string(),
            });
        }
        MasterParseOutcome::Parsed(rows) => rows,
    };

    Ok(apply_master_rows_to_state(&state, df))
}

#[tauri::command]
pub fn snapshot_data(state: State<'_, AppState>) -> Result<usize, String> {
    let master = state.master_df.lock().unwrap().clone();
    let count = master.len();
    *state.sub_master_df.lock().unwrap() = master;
    Ok(count)
}

#[tauri::command]
pub fn reset_snapshot(state: State<'_, AppState>) -> Result<(), String> {
    *state.sub_master_df.lock().unwrap() = Vec::new();
    Ok(())
}

#[tauri::command]
pub fn clear_data(state: State<'_, AppState>) -> Result<(), String> {
    *state.master_df.lock().unwrap() = Vec::new();
    Ok(())
}

#[derive(Serialize)]
pub struct SiteStatus {
    pub status: String,
    pub icon: String,
    pub new_site: String,
    pub site_name: String,
    pub cluster: String,
    pub impact: String,
    pub rts: String,
    pub start_time: String,
    pub agging: String,
    pub remark: String,
    pub rca: String,
    pub rca2: String,
    pub rca3: String,
    pub start_timestamp: i64,
    pub old_site: String,
    pub category: String,
    pub site_class: String,
    pub traffic: String,
    pub pic: String,
    pub vendor: String,
    pub te_phone: String,
}


fn calc_dur(st: &str) -> String {
    if st.is_empty() || st.to_lowercase() == "nan" { return "".to_string(); }
    let s = st.replace("|", " ").trim().to_string();
    let s = if s.to_lowercase().ends_with(" p") { s[..s.len() - 2].trim().to_string() }
            else if s.to_lowercase().ends_with("p") { s[..s.len() - 1].trim().to_string() }
            else { s };

    let formats = [
        "%d/%m/%Y %H:%M:%S", "%d-%m-%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d-%m-%Y %H:%M",
        "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%m/%d/%Y %H:%M", "%d-%b-%y %H:%M",
    ];

    let mut parsed_dt = None;
    for fmt in formats {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&s, fmt) {
            parsed_dt = Some(dt);
            break;
        }
    }

    if let Some(dt) = parsed_dt {
        let now = chrono::Local::now().naive_local();
        let diff = now.signed_duration_since(dt).num_seconds();
        if diff < 0 { return "0j 0m".to_string(); }
        let h = diff / 3600;
        let m = (diff % 3600) / 60;
        format!("{}j {}m", h, m)
    } else {
        "".to_string()
    }
}

fn fmt_dt(st: &str) -> String {
    let s = st.replace("|", " ").trim().to_string();
    let formats = ["%d/%m/%Y %H:%M:%S", "%d-%m-%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d-%m-%Y %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"];
    for fmt in &formats {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&s, fmt) {
            return dt.format("%d/%m/%Y | %H:%M").to_string();
        }
    }
    st.to_string()
}

fn fmt_st(st: &str) -> String {
    let s = st.replace("|", " ").trim().to_string();
    let formats = [
        "%d/%m/%Y %H:%M:%S", "%d-%m-%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d-%m-%Y %H:%M",
        "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%m/%d/%Y %H:%M", "%d-%b-%y %H:%M",
    ];
    for fmt in &formats {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&s, fmt) {
            return dt.format("%d-%m-%Y %H:%M:%S").to_string();
        }
    }
    s.replace("/", "-")
}

fn fmt_wa_line(impact: &str, cluster: &str, sitename: &str, old: &str, new: &str, st_fmt: &str, remark: &str, show_remark: bool, category: &str, s_class: &str, fmt: &BroadcastFormat) -> (String, String) {
    let is_fully = impact.to_lowercase().contains("fully");
    let type_raw = if is_fully { "SITE DOWN" } else { "CELLS DOWN" };
    let combined = format!("{} {}", category, impact).to_uppercase();
    let is_hub = combined.contains("HUB") && (combined.contains("MEDIUM") || combined.contains("BIG"));
    let is_critical = s_class.to_uppercase().contains("CRITICAL");
    let icon_char = if is_hub || is_critical { "⚠️ ".to_string() } else { fmt.icon_char.clone() };
    let ctx = vec![
        ("icon", icon_char), ("type", type_raw.to_string()), ("cluster", cluster.to_string()), ("sitename", sitename.to_string()),
        ("old", old.to_string()), ("new", new.to_string()), ("time", st_fmt.to_string()), ("remark", remark.to_string()),
        ("category", category.to_string()), ("rts", "".to_string()),
    ];
    let mut wa_line = fmt.line_tpl.clone();
    for (key, val) in &ctx { wa_line = wa_line.replace(&format!("{{{}}}", key), val); }
    if show_remark && !remark.is_empty() && !fmt.remark_tpl.is_empty() {
        let mut remark_line = fmt.remark_tpl.clone();
        for (key, val) in &ctx { remark_line = remark_line.replace(&format!("{{{}}}", key), val); }
        wa_line = format!("{}\n{}", wa_line, remark_line);
    }
    let disp_line = wa_line.clone();
    (wa_line, disp_line)
}

fn natural_sort_key(s: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut current = String::new();
    let mut is_digit = false;
    for ch in s.chars() {
        let ch_is_digit = ch.is_numeric();
        if ch_is_digit != is_digit {
            if !current.is_empty() {
                if is_digit { result.push(format!("__{}", current.parse::<u64>().unwrap_or(0))); }
                else { result.push(current.to_lowercase()); }
                current.clear();
            }
            is_digit = ch_is_digit;
        }
        current.push(ch);
    }
    if !current.is_empty() {
        if is_digit { result.push(format!("__{}", current.parse::<u64>().unwrap_or(0))); }
        else { result.push(current.to_lowercase()); }
    }
    result
}

#[tauri::command]
pub fn generate_pm_messages(state: State<'_, AppState>, show_remark: bool) -> Result<Vec<BroadcastMessage>, String> {
    let sdf = state.sub_master_df.lock().unwrap();
    let db_te_lookup = state.db_te_cache.lock().unwrap();
    if sdf.is_empty() { return Ok(Vec::new()); }
    let fmt = BroadcastFormat::default();
    let mut groups: HashMap<(String, String), Vec<BroadcastEntry>> = HashMap::new();
    for row in sdf.iter() {
        let cl = get_column_value(row, &["CLUSTER"], &[]).trim().to_string();
        let nm = get_column_value(row, &["SITE", "NAME"], &[]).trim().to_string();
        let im = get_column_value(row, &["IMPACT"], &[]).trim().to_string();
        let ol = get_column_value(row, &["OLD", "SITE"], &[]).trim().to_string();
        let nw = resolve_master_field(row, &[&["NEW", "SITE"], &["SITE", "ID"]], &["OLD"]).trim().to_string();
        let st = resolve_master_field(row, &[&["START", "TIME"], &["START"]], &["BUCKET", "CATEGORY", "GROUP"]).trim().to_string();
        let re = get_column_value(row, &["REMARK"], &[]).trim().to_string();
        let cat = resolve_master_field(row, &[&["CATEGORY"], &["CATEG"], &["HUB", "TYPE"]], &[]).trim().to_string();
        let s_cls = get_column_value(row, &["SITE", "CLASS"], &["TRAFFIC"]).trim().to_string();
        if cl.is_empty() || cl == "nan" || nm.is_empty() || nm == "nan" { continue; }
        let pic = db_te_lookup.get(&nw.to_uppercase()).cloned().unwrap_or_default();
        let st_fmt = fmt_dt(&st);
        let (wa_line, disp_line) = fmt_wa_line(&im, &cl, &nm, &ol, &nw, &st_fmt, &re, show_remark, &cat, &s_cls, &fmt);
        let entry = BroadcastEntry { wa_line, disp_line, nm, ol, nw, st_fmt, re, cat, impact: im.clone(), cluster: cl.clone(), pic: pic.clone() };
        let gkey = (cl, pic);
        groups.entry(gkey).or_insert_with(Vec::new).push(entry);
    }
    let mut sorted_keys: Vec<(String, String)> = groups.keys().cloned().collect();
    sorted_keys.sort_by(|a, b| natural_sort_key(&a.0).cmp(&natural_sort_key(&b.0)));
    let mut msgs = Vec::new();
    for (cl, pic) in sorted_keys {
        let entries = groups.remove(&(cl.clone(), pic.clone())).unwrap_or_default();
        let mut fully = Vec::new(); let mut cell = Vec::new(); let mut cell_bcch = Vec::new();
        for entry in entries.iter() {
            if entry.impact.to_lowercase().contains("fully") { fully.push(entry.clone()); }
            else if entry.re.to_uppercase().contains("BCCH") { cell_bcch.push(entry.clone()); }
            else { cell.push(entry.clone()); }
        }
        let hdr_ctx = [("cluster", cl.clone()), ("pic", pic.clone()), ("te", pic.clone()), ("rts", "".to_string())];
        let mut hdr_out = fmt.header_tpl.clone();
        for (key, val) in &hdr_ctx { hdr_out = hdr_out.replace(&format!("{{{}}}", key), val); }
        hdr_out = hdr_out.replace("  |    |  ", "  |  ");
        let mut lines_wa = vec![hdr_out.clone(), "".to_string()];
        let mut lines_prev = vec![hdr_out.clone(), "".to_string()];
        if !fully.is_empty() {
            lines_wa.push(fmt.section_sd.clone()); lines_prev.push(fmt.section_sd.clone());
            for e in &fully {
                lines_wa.push(e.wa_line.clone()); lines_prev.push(e.disp_line.clone());
                if fmt.spacing { lines_wa.push("".to_string()); lines_prev.push("".to_string()); }
            }
            if !fmt.spacing { lines_wa.push("".to_string()); lines_prev.push("".to_string()); }
        }
        if !cell.is_empty() {
            lines_wa.push(fmt.section_cd.clone()); lines_prev.push(fmt.section_cd.clone());
            for e in &cell {
                lines_wa.push(e.wa_line.clone()); lines_prev.push(e.disp_line.clone());
                if fmt.spacing { lines_wa.push("".to_string()); lines_prev.push("".to_string()); }
            }
            if !fmt.spacing { lines_wa.push("".to_string()); lines_prev.push("".to_string()); }
        }
        if !cell_bcch.is_empty() {
            lines_wa.push(fmt.section_bcch.clone()); lines_prev.push(fmt.section_bcch.clone());
            for e in &cell_bcch {
                lines_wa.push(e.wa_line.clone()); lines_prev.push(e.disp_line.clone());
                if fmt.spacing { lines_wa.push("".to_string()); lines_prev.push("".to_string()); }
            }
            if !fmt.spacing { lines_wa.push("".to_string()); lines_prev.push("".to_string()); }
        }
        let total_count = fully.len() + cell.len() + cell_bcch.len();
        let display = if !pic.is_empty() { format!("{}  |  {}", cl, pic) } else { cl.clone() };
        let mut all_entries = Vec::new(); all_entries.extend(fully); all_entries.extend(cell); all_entries.extend(cell_bcch);
        msgs.push(BroadcastMessage { msg: lines_wa.join("\n"), preview: lines_prev.join("\n"), cluster: cl, pic: pic.clone(), te: pic.clone(), rts: "".to_string(), display, count: total_count, entries: all_entries });
    }
    Ok(msgs)
}

#[tauri::command]
pub fn get_broadcast_format() -> Result<BroadcastFormat, String> { Ok(BroadcastFormat::default()) }

// -----------------------------------------
// WhatsApp Integration
// -----------------------------------------
#[tauri::command]
pub async fn wa_status() -> Result<Value, String> {
    let client = reqwest::Client::new();
    let res = client.get("http://127.0.0.1:3579/status").send().await.map_err(|e| e.to_string())?;
    let json = res.json::<Value>().await.map_err(|e| e.to_string())?;
    Ok(json)
}

#[tauri::command]
pub async fn wa_groups() -> Result<Value, String> {
    let client = reqwest::Client::new();
    let res = client.get("http://127.0.0.1:3579/groups").send().await.map_err(|e| e.to_string())?;
    let json = res.json::<Value>().await.map_err(|e| e.to_string())?;
    Ok(json)
}

#[tauri::command]
pub async fn wa_broadcast(targets: Vec<Value>, delay_ms: Option<u64>) -> Result<Value, String> {
    let client = reqwest::Client::new();
    let delay = delay_ms.unwrap_or(1500);
    let res = client.post("http://127.0.0.1:3579/broadcast").json(&serde_json::json!({ "targets": targets, "delay_ms": delay })).send().await.map_err(|e| e.to_string())?;
    let json = res.json::<Value>().await.map_err(|e| e.to_string())?;
    Ok(json)
}

#[tauri::command]
pub fn wa_start_server(app: tauri::AppHandle) -> Result<(), String> {
    use std::process::{Command, Stdio};
    use tauri::Manager;

    let mut db_arg = String::new();
    if let Ok(config_dir) = app.path().app_config_dir() {
        let _ = std::fs::create_dir_all(&config_dir);
        let session_file = config_dir.join("wa_session.db");
        db_arg = format!("--db={}", session_file.to_string_lossy());
    }

    if let Some(target_exe) = crate::wa_bridge::find_wa_server_executable(&app) {
        return crate::wa_bridge::spawn_wa_server_process(&target_exe, &db_arg);
    }

    // JIKA wa_server.exe tidak ditemukan -> Fallback coba jalankan server.js (Node.js Baileys) jika masih ada
    let mut wa_node_dir = std::path::PathBuf::new();
    let mut found_node = false;

    if let Ok(mut exe_path) = std::env::current_exe() {
        exe_path.pop();
        let sibling_node = exe_path.join("wa_server");
        if sibling_node.exists() && sibling_node.is_dir() {
            wa_node_dir = sibling_node;
            found_node = true;
        } else {
            let dev_node = exe_path.join("../../..").join("wa_server");
            if dev_node.exists() && dev_node.is_dir() {
                wa_node_dir = dev_node;
                found_node = true;
            }
        }
    }

    if !found_node {
        let fallback = std::path::PathBuf::from("d:\\WEB\\PROJECT V2\\wa_server");
        if fallback.exists() {
            wa_node_dir = fallback;
            found_node = true;
        }
    }

    if found_node && wa_node_dir.join("server.js").exists() {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            Command::new("cmd")
                .args(&["/C", "node server.js"])
                .current_dir(&wa_node_dir)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Gagal menjalankan Node WA server: {}", e))?;
        }
        return Ok(());
    }

    Err("File 'wa_server.exe' (Whatsmeow Go) tidak ditemukan. Harap pastikan binary Whatsmeow telah di-compile di folder wa_server_go.".to_string())
}

#[tauri::command]
pub async fn wa_logout() -> Result<Value, String> {
    let client = reqwest::Client::new();
    let res = client.post("http://127.0.0.1:3579/logout").send().await.map_err(|e| e.to_string())?;
    let json = res.json::<Value>().await.map_err(|e| e.to_string())?;
    Ok(json)
}

// -----------------------------------------
// Database Operations
// -----------------------------------------
#[tauri::command]
pub async fn pick_db_file(app: tauri::AppHandle) -> Result<String, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().add_filter("Excel", &["xlsx", "xlsm", "xlsb"]).pick_file(move |file_path| {
        let path_str = match file_path {
            Some(p) => p.into_path().unwrap().to_string_lossy().to_string(),
            None => "".to_string(),
        };
        tx.send(path_str).unwrap();
    });
    let path = rx.recv().map_err(|e| e.to_string())?;
    Ok(path)
}

/// Normalize an Excel header: collapse all whitespace (incl. \r\n) and uppercase it.
fn norm_header(h: &str) -> String {
    h.split_whitespace().collect::<Vec<_>>().join(" ").to_uppercase()
}

/// Position of the first header that equals `name` (headers must be pre-normalized).
fn col_of(hdr: &[String], name: &str) -> Option<usize> {
    hdr.iter().position(|h| h == name)
}

/// The NEW master DB (db-new.xlsx, sheet "Site") is detected by its "Site ID*" column.
fn is_new_db_format(hdr: &[String]) -> bool {
    col_of(hdr, "SITE ID*").is_some()
}

/// Map the NEW DB columns onto the canonical keys used across the app.
///
/// OLD (DB sheet)               ->  NEW (Site sheet)
///   Site ID MSH                ->  Site ID*
///   MC                         ->  MC Cluster
///   Long / Lat                 ->  Longitude / Latitude
///   TE Name / TE Phone Number  ->  FME CM / Phone Number        (+ Email)
///   CME Name / Phone / Email   ->  FME PM 1 / Phone Number PM 1 / Email PM 1
///   FM Office                  ->  FM Office*
///   TLP Name                   ->  Owner (tower provider)
///   Site Class                 ->  Site Priority Label
///   Address                    ->  Site Address
///   RTS Phone Name             ->  RTS Phone
fn apply_new_db_schema(hdr: &[String], idx: &mut HashMap<String, usize>) {
    let map: [(&str, &str); 22] = [
        ("SITE_ID", "SITE ID*"),
        ("SITE_NAME", "SITE NAME"),
        ("OLD_SITE", "OLD SITE ID"),
        ("VENDOR", "VENDOR"),
        ("MC", "MC CLUSTER"),
        ("LAT", "LATITUDE"),
        ("LON", "LONGITUDE"),
        ("TE_NAME", "FME CM"),
        ("TE_PHONE", "PHONE NUMBER"),
        ("TE_EMAIL", "EMAIL"),
        ("CME_NAME", "FME PM 1"),
        ("CME_PHONE", "PHONE NUMBER PM 1"),
        ("CME_EMAIL", "EMAIL PM 1"),
        ("FM_OFFICE", "FM OFFICE*"),
        ("HOST_NAME", "HOST NAME"),
        ("TLP", "OWNER"),
        ("SITE_CLASS", "SITE PRIORITY LABEL"),
        ("HUB_TYPE", "HUB TYPE"),
        ("AREA", "AREA (IOH)"),
        ("ADDRESS", "SITE ADDRESS"),
        ("RTS_NAME", "RTS NAME"),
        ("RTS_PHONE", "RTS PHONE"),
    ];
    for (key, name) in map.iter() {
        if let Some(i) = col_of(hdr, name) {
            idx.insert(key.to_string(), i);
        }
    }
    if let Some(i) = col_of(hdr, "TRAFFIC") {
        idx.insert("TRAFFIC".to_string(), i);
    }
    if let Some(i) = col_of(hdr, "PLN ID") {
        idx.insert("PLN_ID".to_string(), i);
    }
    idx.insert("__NEW".to_string(), 1); // marker: new schema active
}

#[tauri::command]
pub fn load_db_excel(state: State<'_, AppState>, path: String) -> Result<usize, String> {
    if path.is_empty() { return Ok(0); }
    let mut workbook = open_workbook_auto(&path).map_err(|e| format!("Gagal membuka file Excel: {}", e))?;
    let sheet_names = workbook.sheet_names().to_vec();
    let first_sheet = sheet_names.first().ok_or("Sheet tidak ditemukan")?.clone();
    let range = workbook.worksheet_range(&first_sheet).map_err(|e| e.to_string())?;
    let (rows_count, _) = range.get_size();
    if rows_count == 0 { return Ok(0); }

    let mut db_rows = Vec::with_capacity(range.height());
    let mut db_lookup = HashMap::with_capacity(range.height());
    let mut db_indices = HashMap::new();
    let mut te_cache = HashMap::with_capacity(range.height());
    let mut headers = Vec::new();
    
    let cols_count = range.width();

    let mut site_id_idx: Option<usize> = None;
    let mut system_name_idx: Option<usize> = None;
    let mut new_site_idx: Option<usize> = None;

    for (i, row) in range.rows().enumerate() {
        if i == 0 {
            for (j, cell) in row.iter().enumerate() {
                let h_orig = cell.to_string().trim().to_string();
                let h = h_orig.to_uppercase();
                if h.contains("SITE") && h.contains("ID") && h.contains("MSH") { site_id_idx = Some(j); }
                if h.contains("SYSTEM") && h.contains("NAME") { system_name_idx = Some(j); }
                if h.contains("NEW") && h.contains("SITE") { new_site_idx = Some(j); }
                
                // Cache common columns for speed
                if h == "VENDOR" { db_indices.insert("VENDOR".to_string(), j); }
                if h.contains("LAT") { db_indices.insert("LAT".to_string(), j); }
                if h.contains("LONG") || h.contains("LON") { db_indices.insert("LON".to_string(), j); }
                if h == "MC" { db_indices.insert("MC".to_string(), j); }
                if h == "SITE NAME" { db_indices.insert("SITE_NAME".to_string(), j); }
                if h == "OLD SITE ID" || h == "OLD_SITE_ID" || (h.contains("OLD") && h.contains("SITE")) { db_indices.insert("OLD_SITE".to_string(), j); }
                
                // Flexible TE/CME Name detection (use first occurrence for Database Lookup tab)
                if h == "TE NAME" || h == "TE_NAME" || h == "PIC" { db_indices.entry("TE_NAME".to_string()).or_insert(j); }
                if h == "TE PHONE" || h == "TE_PHONE" || h == "TE PHONE NUMBER" { db_indices.entry("TE_PHONE".to_string()).or_insert(j); }
                if h == "TE EMAIL" || h == "TE_EMAIL" { db_indices.entry("TE_EMAIL".to_string()).or_insert(j); }
                if h == "CME NAME" || h == "CME_NAME" { db_indices.entry("CME_NAME".to_string()).or_insert(j); }
                if h == "CME PHONE" || h == "CME_PHONE" || h == "CME PHONE NUMBER" { db_indices.entry("CME_PHONE".to_string()).or_insert(j); }
                if h == "CME EMAIL" || h == "CME_EMAIL" { db_indices.entry("CME_EMAIL".to_string()).or_insert(j); }
                if h == "FM OFFICE" || h == "FM_OFFICE" || h == "FM OFFICE NEW" { db_indices.entry("FM_OFFICE".to_string()).or_insert(j); }
                if h.contains("HOST") && h.contains("NAME") { db_indices.entry("HOST_NAME".to_string()).or_insert(j); }
                if h == "TLP" || h == "TLP NAME" || h == "TLP_NAME" { db_indices.entry("TLP".to_string()).or_insert(j); }
                if h == "TRAFFIC" { db_indices.entry("TRAFFIC".to_string()).or_insert(j); }
                if h == "SITE PRIORITY LABEL" || h == "SITE CLASS" || h == "SITE_CLASS" || h == "TIER" {
                    db_indices.entry("SITE_CLASS".to_string()).or_insert(j);
                }
                if h == "HUB TYPE" || h == "HUB_TYPE" {
                    db_indices.entry("HUB_TYPE".to_string()).or_insert(j);
                }
                if h == "PLN ID" || h == "PLN_ID" || h == "IDPEL" || h == "ID PELANGGAN" {
                    db_indices.entry("PLN_ID".to_string()).or_insert(j);
                }
                
                headers.push(h_orig);
            }
            // Fallbacks for hardcoded indices if not found by name
            if !db_indices.contains_key("TE_NAME") { db_indices.insert("TE_NAME".to_string(), 32); }
            if !db_indices.contains_key("TE_PHONE") { db_indices.insert("TE_PHONE".to_string(), 33); }
            if !db_indices.contains_key("TE_EMAIL") { db_indices.insert("TE_EMAIL".to_string(), 35); }
            if !db_indices.contains_key("CME_NAME") { db_indices.insert("CME_NAME".to_string(), 28); }
            if !db_indices.contains_key("CME_PHONE") { db_indices.insert("CME_PHONE".to_string(), 29); }
            if !db_indices.contains_key("CME_EMAIL") { db_indices.insert("CME_EMAIL".to_string(), 31); }
            if !db_indices.contains_key("FM_OFFICE") { db_indices.insert("FM_OFFICE".to_string(), 11); }
            if !db_indices.contains_key("HOST_NAME") { db_indices.insert("HOST_NAME".to_string(), 132); }
            if !db_indices.contains_key("TLP") { db_indices.insert("TLP".to_string(), 50); }

            // NEW DB FORMAT (db-new.xlsx): remap everything explicitly by header name
            let hdr_norm: Vec<String> = headers.iter().map(|h| norm_header(h)).collect();
            if is_new_db_format(&hdr_norm) {
                db_indices.clear();
                apply_new_db_schema(&hdr_norm, &mut db_indices);
                site_id_idx = db_indices.get("SITE_ID").cloned();
                system_name_idx = None;
                new_site_idx = None;
            }

        } else {
            // OPTIMIZATION: Only convert cells to string once.
            let mut row_vec = Vec::with_capacity(cols_count);
            for cell in row.iter() {
                let val = match cell {
                    Data::String(s) => s.trim().to_string(),
                    Data::Empty => String::new(),
                    Data::Float(f) => if f.fract() == 0.0 { (*f as i64).to_string() } else { f.to_string() },
                    Data::Int(i) => i.to_string(),
                    _ => cell.to_string().trim().to_string(),
                };
                row_vec.push(val);
            }
            
            let row_idx = db_rows.len();
            let key = if let Some(idx) = site_id_idx { row_vec.get(idx).cloned().unwrap_or_default() }
                      else if let Some(idx) = system_name_idx { row_vec.get(idx).cloned().unwrap_or_default() }
                      else if let Some(idx) = new_site_idx { row_vec.get(idx).cloned().unwrap_or_default() }
                      else { String::new() };
            
            let key_up = key.trim().to_uppercase();
            if !key_up.is_empty() && !db_lookup.contains_key(&key_up) {
                db_lookup.insert(key_up.clone(), row_idx);
                
                // TE Cache uses the exact same TE Name index as shown in the database lookup
                let te_idx = db_indices.get("TE_NAME").cloned().unwrap_or(32);
                if let Some(te) = row_vec.get(te_idx).cloned() {
                    let te = te.trim().to_string();
                    if !te.is_empty() && te != "nan" && te != "0" {
                        te_cache.insert(key_up, te);
                    }
                }
            }
            db_rows.push(row_vec);
        }
    }
    
    let count = db_rows.len();
    *state.db_te_cache.lock().unwrap() = te_cache;
    *state.db_lookup.lock().unwrap() = db_lookup;
    *state.db_indices.lock().unwrap() = db_indices;
    *state.db_df.lock().unwrap() = db_rows;
    *state.db_headers.lock().unwrap() = headers;
    Ok(count)
}


#[tauri::command]
pub fn load_mplane_excel(state: State<'_, AppState>, path: String) -> Result<usize, String> {
    if path.is_empty() { return Ok(0); }
    let mut workbook = open_workbook_auto(&path).map_err(|e| format!("Gagal membuka file Excel Mplane: {}", e))?;
    let sheet_names = workbook.sheet_names().to_vec();
    let sheet_name = sheet_names.iter()
        .find(|s| s.to_uppercase() == "MRBTS")
        .cloned()
        .or_else(|| sheet_names.first().cloned())
        .ok_or("Sheet tidak ditemukan di file Mplane")?;
    let range = workbook.worksheet_range(&sheet_name).map_err(|e| e.to_string())?;
    let (rows_count, _) = range.get_size();
    if rows_count == 0 { return Ok(0); }

    let mut site_id_idx = None;
    let mut ip_bts_idx = None;
    let mut ip_addr_idx = None;
    let mut netact_idx = None;
    let mut bsc_idx = None;
    let mut circle_idx = None;
    let mut mc_idx = None;
    let mut name_idx = None;

    let mut mplane_map = HashMap::with_capacity(range.height());

    for (i, row) in range.rows().enumerate() {
        if i == 0 {
            for (j, cell) in row.iter().enumerate() {
                let h = cell.to_string().trim().to_uppercase();
                if h == "NEW SITE ID" || (h.contains("SITE") && h.contains("ID")) { site_id_idx = Some(j); }
                else if h == "IP MPLANE BTS" || (h.contains("IP") && h.contains("MPLANE")) { ip_bts_idx = Some(j); }
                else if h == "MPLANE IP ADDRESS" || (h.contains("MPLANE") && h.contains("ADDRESS")) { ip_addr_idx = Some(j); }
                else if h == "NETACT MRBTS" || h == "NESCOR MRBTS" || (h.contains("MRBTS") && !h.contains("IP")) { netact_idx = Some(j); }
                else if h == "BSC NAME" || h.contains("BSC") { bsc_idx = Some(j); }
                else if h == "CIRCLE ID" || h == "CIRCLE" { circle_idx = Some(j); }
                else if h == "MC CLUSTER" || h == "MC" { mc_idx = Some(j); }
                else if h == "NAME" && name_idx.is_none() { name_idx = Some(j); }
            }
        } else {
            let get_col = |opt: Option<usize>| -> String {
                match opt.and_then(|idx| row.get(idx)) {
                    Some(Data::String(s)) => s.trim().to_string(),
                    Some(Data::Float(f)) => if f.fract() == 0.0 { (*f as i64).to_string() } else { f.to_string() },
                    Some(Data::Int(n)) => n.to_string(),
                    Some(cell) => cell.to_string().trim().to_string(),
                    None => String::new(),
                }
            };

            let site_id = get_col(site_id_idx).to_uppercase();
            if !site_id.is_empty() {
                let info = MplaneInfo {
                    ip_mplane_bts: get_col(ip_bts_idx),
                    mplane_ip_address: get_col(ip_addr_idx),
                    netact_mrbts: get_col(netact_idx),
                    bsc_name: get_col(bsc_idx),
                    circle: get_col(circle_idx),
                    mc_cluster: get_col(mc_idx),
                    name: get_col(name_idx),
                };
                mplane_map.insert(site_id, info);
            }
        }
    }

    let count = mplane_map.len();
    *state.mplane_lookup.lock().unwrap() = mplane_map;
    Ok(count)
}

fn format_idpel_cell(cell: &Data) -> String {
    let raw = match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.trim().trim_start_matches('\'').trim().to_string(),
        Data::Float(f) => {
            if f.is_finite() && f.fract() == 0.0 {
                format!("{:.0}", f)
            } else {
                f.to_string()
            }
        }
        Data::Int(i) => i.to_string(),
        _ => cell.to_string().trim().to_string(),
    };
    let clean = raw.trim().to_string();
    let lower = clean.to_lowercase();
    if clean.is_empty() || clean == "-" || clean == "—" || clean == "0" || lower == "nan" || lower == "null" {
        String::new()
    } else {
        clean
    }
}

fn detect_idpel_columns(headers: &[String]) -> (Option<usize>, Option<usize>) {
    let norm_headers: Vec<String> = headers
        .iter()
        .map(|h| h.split_whitespace().collect::<Vec<_>>().join(" ").to_uppercase())
        .collect();

    let site_exact = [
        "NEW SITE",
        "NEW_SITE",
        "NEW SITE ID",
        "SITE ID MSH",
        "SITE ID*",
        "SITE ID",
        "SITE_ID",
    ];
    let site_idx = site_exact
        .iter()
        .find_map(|target| norm_headers.iter().position(|h| h == target))
        .or_else(|| {
            norm_headers.iter().position(|h| {
                h.contains("SITE") && (h.contains("ID") || h.contains("NEW")) && !h.contains("OLD")
            })
        });

    let idpel_exact = [
        "IDPEL",
        "ID_PEL",
        "ID PEL",
        "ID PELANGGAN",
        "ID_PELANGGAN",
        "PLN ID",
        "PLN_ID",
        "ID PLN",
        "PLN",
        "NO PELANGGAN",
    ];
    let idpel_idx = idpel_exact
        .iter()
        .find_map(|target| norm_headers.iter().position(|h| h == target))
        .or_else(|| {
            norm_headers
                .iter()
                .position(|h| h.contains("IDPEL") || h.contains("PELANGGAN") || h.contains("PLN ID"))
        });

    (site_idx, idpel_idx)
}

fn rebuild_idpel_reverse(lookup: &HashMap<String, String>) -> HashMap<String, String> {
    let mut reverse = HashMap::with_capacity(lookup.len());
    for (site_id, idpel) in lookup {
        let key = idpel.trim().to_uppercase();
        if !key.is_empty() && !reverse.contains_key(&key) {
            reverse.insert(key, site_id.clone());
        }
    }
    reverse
}

fn apply_idpel_cache_from_dir(config_dir: &std::path::Path, state: &AppState) -> usize {
    let cache_path = config_dir.join("idpel_cache.json");
    if !cache_path.exists() {
        return 0;
    }
    let Ok(content) = std::fs::read_to_string(&cache_path) else {
        return 0;
    };
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&content) else {
        return 0;
    };
    let Some(items) = parsed.get("mappings").and_then(|v| v.as_array()) else {
        return 0;
    };

    let mut map = HashMap::with_capacity(items.len());
    for item in items {
        let sid = item
            .get("site_id")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .trim()
            .to_uppercase();
        let idpel = item
            .get("idpel")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .trim()
            .to_string();
        if !sid.is_empty() && !idpel.is_empty() {
            map.insert(sid, idpel);
        }
    }

    let count = map.len();
    let reverse = rebuild_idpel_reverse(&map);
    *state.idpel_lookup.lock().unwrap() = map;
    *state.idpel_reverse.lock().unwrap() = reverse;
    count
}

fn save_idpel_cache_to_dir(
    config_dir: &std::path::Path,
    lookup: &HashMap<String, String>,
) -> Result<(), String> {
    std::fs::create_dir_all(config_dir).map_err(|e| e.to_string())?;
    let mut entries: Vec<serde_json::Value> = lookup
        .iter()
        .map(|(site_id, idpel)| serde_json::json!({ "site_id": site_id, "idpel": idpel }))
        .collect();
    entries.sort_by(|a, b| a["site_id"].as_str().cmp(&b["site_id"].as_str()));
    let payload = serde_json::json!({ "mappings": entries });
    let json_str = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    std::fs::write(config_dir.join("idpel_cache.json"), json_str).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_idpel_excel(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<usize, String> {
    use tauri::Manager;
    if path.is_empty() {
        return Ok(0);
    }
    let mut workbook = open_workbook_auto(&path)
        .map_err(|e| format!("Gagal membuka file Excel IDPEL: {}", e))?;
    let sheet_names = workbook.sheet_names().to_vec();
    let sheet_name = sheet_names
        .iter()
        .find(|s| {
            let up = s.to_uppercase();
            up.contains("IDPEL") || up.contains("PLN")
        })
        .cloned()
        .or_else(|| sheet_names.first().cloned())
        .ok_or("Sheet tidak ditemukan di file IDPEL")?;
    let range = workbook.worksheet_range(&sheet_name).map_err(|e| e.to_string())?;
    let mut rows_iter = range.rows();
    let Some(header_row) = rows_iter.next() else {
        return Ok(0);
    };

    let headers: Vec<String> = header_row.iter().map(|c| c.to_string()).collect();
    let (site_idx, idpel_idx) = detect_idpel_columns(&headers);
    let site_idx = site_idx.ok_or("Kolom New Site / Site ID tidak ditemukan di file IDPEL")?;
    let idpel_idx =
        idpel_idx.ok_or("Kolom ID Pelanggan / IDPEL / PLN ID tidak ditemukan di file IDPEL")?;

    let mut imported_count = 0usize;
    let mut merged = state.idpel_lookup.lock().unwrap().clone();
    for row in rows_iter {
        let site_id = row
            .get(site_idx)
            .map(format_idpel_cell)
            .unwrap_or_default()
            .to_uppercase();
        let idpel = row
            .get(idpel_idx)
            .map(format_idpel_cell)
            .unwrap_or_default();
        if site_id.is_empty() || idpel.is_empty() {
            continue;
        }
        merged.insert(site_id, idpel);
        imported_count += 1;
    }

    let reverse = rebuild_idpel_reverse(&merged);
    if let Ok(config_dir) = app.path().app_config_dir() {
        save_idpel_cache_to_dir(&config_dir, &merged)?;
    }

    *state.idpel_lookup.lock().unwrap() = merged;
    *state.idpel_reverse.lock().unwrap() = reverse;
    Ok(imported_count)
}

#[tauri::command]
pub fn auto_load_default_dbs(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<HashMap<String, usize>, String> {
    use tauri::Manager;
    let mut results = HashMap::new();

    if let Ok(config_dir) = app.path().app_config_dir() {
        let idpel_count = apply_idpel_cache_from_dir(&config_dir, &state);
        if idpel_count > 0 {
            results.insert("idpel".to_string(), idpel_count);
        }
    }
    
    // Check default MPlane file candidates
    let mplane_files = ["Nokia MRBTS info (1).xlsb", "Nokia MRBTS info.xlsb", "Nokia MRBTS info (1).xlsx", "Nokia MRBTS info.xlsx"];
    for fname in &mplane_files {
        if std::path::Path::new(fname).exists() {
            if let Ok(count) = load_mplane_excel(state.clone(), fname.to_string()) {
                results.insert("mplane".to_string(), count);
                break;
            }
        }
    }

    // Check default DB file candidates
    let db_files = ["db-new.xlsx", "db.xlsx"];
    for fname in &db_files {
        if std::path::Path::new(fname).exists() {
            if let Ok(count) = load_db_excel(state.clone(), fname.to_string()) {
                results.insert("db".to_string(), count);
                break;
            }
        }
    }

    Ok(results)
}

#[tauri::command]
pub fn lookup_site(state: State<'_, AppState>, site_id: String) -> Result<Option<HashMap<String, String>>, String> {
    let db = state.db_df.lock().unwrap();
    let db_lookup = state.db_lookup.lock().unwrap();
    let headers = state.db_headers.lock().unwrap();
    let idx_cache = state.db_indices.lock().unwrap();
    let mplane_map = state.mplane_lookup.lock().unwrap();
    let idpel_map = state.idpel_lookup.lock().unwrap();
    let idpel_rev = state.idpel_reverse.lock().unwrap();

    let raw_query = site_id.trim().to_uppercase();
    let mut sid = raw_query.clone();

    if !db_lookup.contains_key(&sid) && !mplane_map.contains_key(&sid) && !idpel_map.contains_key(&sid) {
        if let Some(mapped_site) = idpel_rev.get(&raw_query) {
            sid = mapped_site.clone();
        } else {
            let pln_idx_opt = idx_cache.get("PLN_ID").cloned().or_else(|| {
                headers.iter().position(|h| {
                    let hu = h.to_uppercase();
                    hu == "PLN ID" || hu == "IDPEL" || hu == "ID PELANGGAN"
                })
            });
            let site_col_idx = idx_cache.get("SITE_ID").cloned().or_else(|| {
                headers.iter().position(|h| {
                    let hu = h.to_uppercase();
                    hu == "SITE ID*" || hu == "SITE ID MSH"
                })
            });
            if let (Some(p_idx), Some(s_idx)) = (pln_idx_opt, site_col_idx) {
                for row_vec in db.iter() {
                    let candidate_pln = row_vec.get(p_idx).map(|v| v.trim().to_uppercase()).unwrap_or_default();
                    if !candidate_pln.is_empty() && candidate_pln == raw_query {
                        if let Some(found_sid) = row_vec.get(s_idx).map(|v| v.trim().to_uppercase()) {
                            if !found_sid.is_empty() {
                                sid = found_sid;
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    let mplane_info = mplane_map.get(&sid);
    let cached_idpel = idpel_map.get(&sid).cloned();

    if let Some(&idx) = db_lookup.get(&sid) {
        if let Some(row_vec) = db.get(idx) {
            let mut out = HashMap::new();
            
            let g = |c: &str| -> String {
                headers.iter().position(|h| h.to_uppercase() == c.to_uppercase())
                    .and_then(|i| row_vec.get(i))
                    .cloned()
                    .unwrap_or_default()
            };
            
            let g_idx = |idx: usize| -> String {
                row_vec.get(idx).cloned().unwrap_or_default()
            };
            
            let te_idx = idx_cache.get("TE_NAME").cloned().unwrap_or(32);
            let ph_idx = idx_cache.get("TE_PHONE").cloned().unwrap_or(33);
            let em_idx = idx_cache.get("TE_EMAIL").cloned().unwrap_or(35);
            let cme_name_idx = idx_cache.get("CME_NAME").cloned().unwrap_or(28);
            let cme_phone_idx = idx_cache.get("CME_PHONE").cloned().unwrap_or(29);
            let cme_email_idx = idx_cache.get("CME_EMAIL").cloned().unwrap_or(31);
            let host_idx = idx_cache.get("HOST_NAME").cloned().unwrap_or(132);
            let fm_idx = idx_cache.get("FM_OFFICE").cloned().unwrap_or(11);
            let tlp_idx = idx_cache.get("TLP").cloned().unwrap_or(50);
            
            // Schema-aware getter: new DB -> canonical index, old DB -> legacy header name
            let is_new = idx_cache.contains_key("__NEW");
            let gk = |key: &str, legacy: &str| -> String {
                if is_new {
                    idx_cache.get(key).map(|&i| g_idx(i)).unwrap_or_default()
                } else {
                    g(legacy)
                }
            };

            out.insert("Site ID (New)".to_string(), gk("SITE_ID", "Site ID MSH"));
            out.insert("Old Site ID".to_string(), gk("OLD_SITE", "Old Site ID"));
            out.insert("Site Name".to_string(), gk("SITE_NAME", "Site Name"));
            out.insert("Host Name".to_string(), g_idx(host_idx));
            out.insert("Cluster (MC)".to_string(), gk("MC", "MC"));
            out.insert("FM Office".to_string(), g_idx(fm_idx));
            out.insert("Area".to_string(), gk("AREA", "Area"));
            out.insert("Vendor".to_string(), gk("VENDOR", "Vendor"));
            out.insert("TE Name".to_string(), g_idx(te_idx));
            out.insert("TE Phone".to_string(), g_idx(ph_idx));
            out.insert("TE Email".to_string(), g_idx(em_idx));
            out.insert("Longitude".to_string(), gk("LON", "Long"));
            out.insert("Latitude".to_string(), gk("LAT", "Lat"));
            out.insert("RTS Name".to_string(), gk("RTS_NAME", "RTS Name"));
            out.insert("RTS Phone".to_string(), gk("RTS_PHONE", "RTS Phone Name"));
            out.insert("CME Name".to_string(), g_idx(cme_name_idx));
            out.insert("CME Phone".to_string(), g_idx(cme_phone_idx));
            out.insert("CME Email".to_string(), g_idx(cme_email_idx));
            out.insert("Site Class".to_string(), gk("SITE_CLASS", "Site Class"));
            out.insert("Hub Type".to_string(), gk("HUB_TYPE", "Hub Type"));
            out.insert("Address".to_string(), gk("ADDRESS", "Address"));
            out.insert("RTS Email".to_string(), gk("RTS_EMAIL", "RTS Email"));
            out.insert("RTS NEW".to_string(), gk("RTS_NEW", "RTS NEW"));
            out.insert("TLP".to_string(), g_idx(tlp_idx));

            let db_pln_id = idx_cache
                .get("PLN_ID")
                .map(|&i| g_idx(i))
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| g("PLN ID"));
            let resolved_idpel = cached_idpel.filter(|v| !v.is_empty()).unwrap_or(db_pln_id);
            if !resolved_idpel.is_empty() {
                out.insert("ID Pelanggan (PLN)".to_string(), resolved_idpel);
            }

            if let Some(mp) = mplane_info {
                out.insert("IP Mplane BTS".to_string(), mp.ip_mplane_bts.clone());
                out.insert("Mplane IP Address".to_string(), mp.mplane_ip_address.clone());
                out.insert("Netact MRBTS".to_string(), mp.netact_mrbts.clone());
                out.insert("BSC Name".to_string(), mp.bsc_name.clone());
            }

            return Ok(Some(out));
        }
    } else if mplane_info.is_some() || cached_idpel.is_some() {
        let mut out = HashMap::new();
        out.insert("Site ID (New)".to_string(), sid.clone());
        if let Some(idpel_val) = cached_idpel {
            out.insert("ID Pelanggan (PLN)".to_string(), idpel_val);
        }
        if let Some(mp) = mplane_info {
            out.insert("Site Name".to_string(), mp.name.clone());
            out.insert("Cluster (MC)".to_string(), mp.mc_cluster.clone());
            out.insert("Area".to_string(), mp.circle.clone());
            out.insert("IP Mplane BTS".to_string(), mp.ip_mplane_bts.clone());
            out.insert("Mplane IP Address".to_string(), mp.mplane_ip_address.clone());
            out.insert("Netact MRBTS".to_string(), mp.netact_mrbts.clone());
            out.insert("BSC Name".to_string(), mp.bsc_name.clone());
        }
        return Ok(Some(out));
    }
    Ok(None)
}

#[derive(Serialize)]
pub struct MapSite { pub site_id: String, pub site_name: String, pub cluster: String, pub rts: String, pub lat: f64, pub lon: f64, pub status: String, pub impact: String, pub start_time: String, pub remark: String }

#[tauri::command]
pub fn get_down_sites_coords(state: State<'_, AppState>) -> Result<Vec<MapSite>, String> {
    let down_sites = check_site_status(state.clone())?;
    let db = state.db_df.lock().unwrap();
    let db_lookup = state.db_lookup.lock().unwrap();
    let idx_cache = state.db_indices.lock().unwrap();
    
    let lat_idx = idx_cache.get("LAT").cloned();
    let lon_idx = idx_cache.get("LON").cloned();
    
    if lat_idx.is_none() || lon_idx.is_none() { return Ok(Vec::new()); }
    let (lat_idx, lon_idx) = (lat_idx.unwrap(), lon_idx.unwrap());
    
    let mut map_data = Vec::new();
    for s in down_sites {
        if s.status == "DOWN" {
            if let Some(&idx) = db_lookup.get(&s.new_site.to_uppercase()) {
                if let Some(row) = db.get(idx) {
                    let lat_str = row.get(lat_idx).cloned().unwrap_or_default();
                    let lon_str = row.get(lon_idx).cloned().unwrap_or_default();
                    if let (Ok(lat), Ok(lon)) = (lat_str.parse::<f64>(), lon_str.parse::<f64>()) {
                        map_data.push(MapSite { site_id: s.new_site, site_name: s.site_name, cluster: s.cluster, rts: s.rts, lat, lon, status: s.status.clone(), impact: s.impact.clone(), start_time: s.start_time.clone(), remark: s.remark.clone() });
                    }
                }
            }
        }
    }
    Ok(map_data)
}

fn lookup_db_cell(
    db_lookup: &HashMap<String, usize>,
    db_df: &[Vec<String>],
    site_key_upper: &str,
    col_idx: Option<usize>,
) -> String {
    col_idx
        .and_then(|idx| {
            db_lookup
                .get(site_key_upper)
                .and_then(|&row_idx| db_df.get(row_idx))
                .and_then(|r| r.get(idx))
                .cloned()
        })
        .unwrap_or_default()
}

fn parse_start_timestamp(
    raw_start_time: &str,
    formats: &[&str],
    last_fmt_idx: &mut Option<usize>,
) -> i64 {
    let cleaned = raw_start_time.replace('|', " ").trim().to_string();
    let trimmed = if cleaned.to_lowercase().ends_with(" p") {
        cleaned[..cleaned.len() - 2].trim().to_string()
    } else if cleaned.to_lowercase().ends_with('p') {
        cleaned[..cleaned.len() - 1].trim().to_string()
    } else {
        cleaned
    };

    if trimmed.is_empty() {
        return 0;
    }

    if let Some(idx) = *last_fmt_idx {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&trimmed, formats[idx]) {
            return dt.and_utc().timestamp();
        }
    }
    for (idx, fmt) in formats.iter().enumerate() {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&trimmed, fmt) {
            *last_fmt_idx = Some(idx);
            return dt.and_utc().timestamp();
        }
    }
    0
}

#[allow(clippy::too_many_arguments)]
fn build_site_status_entry(
    row: &HashMap<String, String>,
    status: &str,
    icon: &str,
    ns_val: String,
    ns_upper: &str,
    db_df: &[Vec<String>],
    db_lookup: &HashMap<String, usize>,
    db_te_lookup: &HashMap<String, String>,
    old_site_idx: Option<usize>,
    vendor_idx: Option<usize>,
    te_phone_idx: Option<usize>,
    traffic_idx: Option<usize>,
    site_class_idx: Option<usize>,
    hub_type_idx: Option<usize>,
    formats: &[&str],
    last_fmt_idx: &mut Option<usize>,
) -> SiteStatus {
    let nm = resolve_master_field(row, &[&["SITE", "NAME"]], &[]);
    let cl = resolve_master_field(row, &[&["CLUSTER"], &["MC"]], &[]);
    let mut ol = resolve_master_field(row, &[&["OLD", "SITE"]], &[]);
    if ol.is_empty() {
        ol = lookup_db_cell(db_lookup, db_df, ns_upper, old_site_idx);
    }
    let mut cat = resolve_master_field(
        row,
        &[&["CATEGORY"], &["CATEG"], &["HUB", "TYPE"]],
        &["RCA"],
    );
    if cat.is_empty() {
        cat = extract_usable_cell(&lookup_db_cell(db_lookup, db_df, ns_upper, hub_type_idx));
    }
    let s_cls = get_column_value(row, &["SITE", "CLASS"], &["TRAFFIC"]);

    // Traffic reads Master TRAFFIC* headers first, falling back to DB Traffic / Site Priority Label / Site Class
    let mut traffic = extract_master_traffic(row);
    if traffic.is_empty() {
        traffic = extract_usable_cell(&lookup_db_cell(db_lookup, db_df, ns_upper, traffic_idx));
    }
    if traffic.is_empty() {
        traffic = extract_usable_cell(&lookup_db_cell(db_lookup, db_df, ns_upper, site_class_idx));
    }

    let pic = db_te_lookup.get(ns_upper).cloned().unwrap_or_default();
    let vendor = lookup_db_cell(db_lookup, db_df, ns_upper, vendor_idx);
    let te_phone = lookup_db_cell(db_lookup, db_df, ns_upper, te_phone_idx);

    let st = resolve_master_field(
        row,
        &[&["START", "TIME"], &["START"]],
        &["BUCKET", "CATEGORY", "GROUP"],
    );
    let mut agg = resolve_master_field(
        row,
        &[&["AGG"], &["AGING"]],
        &["BUCKET", "CATEGORY", "GROUP"],
    );
    if agg.is_empty() {
        agg = calc_dur(&st);
    }
    let rts = resolve_master_field(row, &[&["RTS"], &["RTS", "NAME"]], &[]);
    let rem = resolve_master_field(row, &[&["REMARK"], &["REMARKS"]], &[]);
    let rca = extract_master_rca(row);
    let rca2 = extract_master_rca2(row);
    let rca3 = extract_master_rca3(row);
    let imp = resolve_master_field(row, &[&["IMPACT", "SITE"], &["IMPACT"]], &[]);
    let start_ts = parse_start_timestamp(&st, formats, last_fmt_idx);

    SiteStatus {
        status: status.to_string(),
        icon: icon.to_string(),
        new_site: ns_val,
        site_name: nm,
        cluster: cl,
        impact: imp,
        rts,
        start_time: fmt_st(&st),
        agging: agg,
        remark: rem,
        rca,
        rca2,
        rca3,
        start_timestamp: start_ts,
        old_site: ol,
        category: cat,
        site_class: s_cls,
        traffic,
        pic,
        vendor,
        te_phone,
    }
}

#[tauri::command]
pub fn check_site_status(state: State<'_, AppState>) -> Result<Vec<SiteStatus>, String> {
    let mdf = state.master_df.lock().unwrap();
    let sdf = state.sub_master_df.lock().unwrap();
    let db_df = state.db_df.lock().unwrap();
    let db_lookup = state.db_lookup.lock().unwrap();
    let db_te_lookup = state.db_te_cache.lock().unwrap();
    let idx_cache = state.db_indices.lock().unwrap();
    
    if mdf.is_empty() && sdf.is_empty() { return Ok(Vec::new()); }
    
    let vendor_idx = idx_cache.get("VENDOR").cloned();
    let old_site_idx = idx_cache.get("OLD_SITE").cloned();
    let te_phone_idx = idx_cache.get("TE_PHONE").cloned();
    let traffic_idx = idx_cache.get("TRAFFIC").cloned();
    let site_class_idx = idx_cache.get("SITE_CLASS").cloned();
    let hub_type_idx = idx_cache.get("HUB_TYPE").cloned();
    
    let mut results = Vec::new();
    let mut last_fmt_idx: Option<usize> = None;
    let formats = ["%d/%m/%Y %H:%M:%S", "%d-%m-%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d-%m-%Y %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%m/%d/%Y %H:%M", "%d-%b-%y %H:%M"];

    // 1. Collect all active DOWN sites from master_df (mdf)
    let mut m_site_ids = HashSet::new();
    let mut m_ns_col = None;
    if let Some(first) = mdf.first() {
        m_ns_col = find_site_id_column(first);
    }

    if let Some(ref ns_col) = m_ns_col {
        for row in mdf.iter() {
            if let Some(ns) = row.get(ns_col) {
                let ns_val = ns.trim().to_string();
                if ns_val.is_empty() || ns_val == "0" || ns_val.to_lowercase() == "nan" { continue; }
                let ns_upper = ns_val.to_uppercase();
                m_site_ids.insert(ns_upper.clone());

                results.push(build_site_status_entry(
                    row,
                    "DOWN",
                    "❌",
                    ns_val,
                    &ns_upper,
                    &db_df,
                    &db_lookup,
                    &db_te_lookup,
                    old_site_idx,
                    vendor_idx,
                    te_phone_idx,
                    traffic_idx,
                    site_class_idx,
                    hub_type_idx,
                    &formats,
                    &mut last_fmt_idx,
                ));
            }
        }
    }

    // 2. Collect all recovered UP sites from sub_master_df (sdf) which are no longer in mdf
    let mut s_ns_col = None;
    if let Some(first) = sdf.first() {
        s_ns_col = find_site_id_column(first);
    }

    if let Some(ref ns_col) = s_ns_col {
        for row in sdf.iter() {
            if let Some(ns) = row.get(ns_col) {
                let ns_val = ns.trim().to_string();
                if ns_val.is_empty() || ns_val == "0" || ns_val.to_lowercase() == "nan" { continue; }
                let ns_upper = ns_val.to_uppercase();

                // If it is NOT in m_site_ids, it means it was recovered (went UP)!
                if !m_site_ids.contains(&ns_upper) {
                    results.push(build_site_status_entry(
                        row,
                        "UP",
                        "✅",
                        ns_val,
                        &ns_upper,
                        &db_df,
                        &db_lookup,
                        &db_te_lookup,
                        old_site_idx,
                        vendor_idx,
                        te_phone_idx,
                        traffic_idx,
                        site_class_idx,
                        hub_type_idx,
                        &formats,
                        &mut last_fmt_idx,
                    ));
                }
            }
        }
    }

    Ok(results)
}

// -----------------------------------------
// TE Contacts Management
// -----------------------------------------
#[tauri::command]
pub fn get_wa_te_contacts(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    use tauri::Manager;
    if let Ok(path) = app.path().app_config_dir() {
        let file_path = path.join("wa_te_contacts.json");
        if file_path.exists() {
            if let Ok(content) = std::fs::read_to_string(&file_path) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                    return Ok(val);
                }
            }
        }
    }
    Ok(serde_json::json!({ "contacts": [] }))
}

#[tauri::command]
pub fn save_wa_te_contacts(app: tauri::AppHandle, contacts: Vec<serde_json::Value>) -> Result<(), String> {
    use tauri::Manager;
    let config_val = serde_json::json!({ "contacts": contacts });
    if let Ok(path) = app.path().app_config_dir() {
        let _ = std::fs::create_dir_all(&path);
        let file_path = path.join("wa_te_contacts.json");
        if let Ok(json_str) = serde_json::to_string_pretty(&config_val) {
            let _ = std::fs::write(file_path, json_str);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn load_te_contacts_excel(app: tauri::AppHandle, path: String) -> Result<usize, String> {
    use calamine::{open_workbook_auto, Reader, Data};
    use std::fs;
    use serde_json::json;
    use tauri::Manager;
    
    if path.is_empty() { return Ok(0); }
    let mut workbook = open_workbook_auto(&path).map_err(|e| format!("Gagal membuka file Excel: {}", e))?;
    let sheet_names = workbook.sheet_names().to_vec();
    let first_sheet = sheet_names.first().ok_or("Sheet tidak ditemukan")?.clone();
    let range = workbook.worksheet_range(&first_sheet).map_err(|e| e.to_string())?;
    let (rows_count, _) = range.get_size();
    if rows_count == 0 { return Ok(0); }

    let mut te_name_idx = None;
    let mut te_phone_idx = None;
    let mut cluster_idx = None;

    // Read headers
    for (i, row) in range.rows().enumerate() {
        if i == 0 {
            let hdr_norm: Vec<String> = row.iter().map(|c| norm_header(&c.to_string())).collect();
            if is_new_db_format(&hdr_norm) {
                // db-new.xlsx: TE = FME CM, cluster = FM Office*
                te_name_idx = col_of(&hdr_norm, "FME CM");
                te_phone_idx = col_of(&hdr_norm, "PHONE NUMBER");
                cluster_idx = col_of(&hdr_norm, "FM OFFICE*");
                break;
            }
            for (j, cell) in row.iter().enumerate() {
                let h = cell.to_string().trim().to_uppercase();
                if h == "TE NAME" || h == "TE_NAME" || h == "PIC" { te_name_idx = Some(j); }
                if h == "TE PHONE" || h == "TE_PHONE" || h == "TE PHONE NUMBER" { te_phone_idx = Some(j); }
                if h == "FM OFFICE" || h == "CLUSTER" || h == "MC" { cluster_idx = Some(j); }
            }
            break;
        }
    }

    let te_name_idx = te_name_idx.ok_or("Kolom TE Name tidak ditemukan")?;
    let te_phone_idx = te_phone_idx.ok_or("Kolom TE Phone Number tidak ditemukan")?;
    let cluster_idx = cluster_idx.ok_or("Kolom FM Office atau Cluster tidak ditemukan")?;

    // Load existing JSON contacts
    let config_dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let file_path = config_dir.join("wa_te_contacts.json");
    let mut contacts_list = if file_path.exists() {
        let content = fs::read_to_string(&file_path).map_err(|e| e.to_string())?;
        serde_json::from_str::<serde_json::Value>(&content)
            .unwrap_or_else(|_| json!({ "contacts": [] }))
    } else {
        json!({ "contacts": [] })
    };

    let contacts_arr = contacts_list["contacts"].as_array_mut()
        .ok_or("Format wa_te_contacts.json tidak valid")?;

    let mut import_count = 0;

    for (i, row) in range.rows().enumerate() {
        if i == 0 { continue; } // skip header
        
        let name = match row.get(te_name_idx) {
            Some(Data::String(s)) => s.trim().to_string(),
            _ => String::new()
        };
        
        let phone = match row.get(te_phone_idx) {
            Some(Data::String(s)) => s.trim().to_string(),
            Some(Data::Float(f)) => if f.fract() == 0.0 { (*f as i64).to_string() } else { f.to_string() },
            Some(Data::Int(i)) => i.to_string(),
            _ => String::new()
        };
        
        let cluster = match row.get(cluster_idx) {
            Some(Data::String(s)) => s.trim().to_string(),
            _ => String::new()
        };

        if name.is_empty() || phone.is_empty() || phone == "nan" || phone == "0" {
            continue;
        }

        // Clean names
        let name_clean = name.trim().to_string();
        let cluster_clean = cluster.trim().to_string();
        let phone_clean = phone.trim().to_string();

        // Check if already exists in JSON to overwrite
        let mut found = false;
        for c in contacts_arr.iter_mut() {
            let c_name = c["name"].as_str().unwrap_or_default().to_uppercase();
            let c_cluster = c["cluster"].as_str().unwrap_or_default().to_uppercase();
            
            if c_name == name_clean.to_uppercase() && c_cluster == cluster_clean.to_uppercase() {
                c["phone"] = json!(phone_clean.clone());
                found = true;
                import_count += 1;
                break;
            }
        }

        if !found {
            contacts_arr.push(json!({
                "name": name_clean,
                "cluster": cluster_clean,
                "phone": phone_clean
            }));
            import_count += 1;
        }
    }

    // Save to file
    let _ = fs::create_dir_all(&config_dir);
    let json_str = serde_json::to_string_pretty(&contacts_list).map_err(|e| e.to_string())?;
    fs::write(file_path, json_str).map_err(|e| e.to_string())?;

    Ok(import_count)
}

// -----------------------------------------
// Others: WA Management & DB Edit
// -----------------------------------------
#[tauri::command]
pub fn get_wa_config(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    use tauri::Manager;
    let mut config = state.wa_config.lock().unwrap();
    if config["saved_groups"].as_array().map_or(true, |a| a.is_empty()) {
        if let Ok(path) = app.path().app_config_dir() {
            let file_path = path.join("wa_config.json");
            if file_path.exists() {
                if let Ok(content) = std::fs::read_to_string(&file_path) {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                        *config = val;
                    }
                }
            }
        }
    }
    Ok(config.clone())
}

#[tauri::command]
pub fn save_wa_groups(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    saved_groups: Vec<serde_json::Value>,
) -> Result<(), String> {
    use tauri::Manager;
    let mut config = state.wa_config.lock().unwrap();
    config["saved_groups"] = serde_json::Value::Array(saved_groups);
    
    if let Ok(path) = app.path().app_config_dir() {
        let _ = std::fs::create_dir_all(&path);
        let file_path = path.join("wa_config.json");
        if let Ok(json_str) = serde_json::to_string_pretty(&*config) {
            let _ = std::fs::write(file_path, json_str);
        }
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct SiteEditData {
    pub site_id: String, pub lon: String, pub site_name: String, pub lat: String, pub old_site_id: String, pub tlp: String, pub cluster: String, pub site_class: String, pub area: String, pub hub_type: String, pub fm_office: String, pub address: String, pub vendor: String, pub host_name: String,
    pub rts_name: String, pub rts_email: String, pub rts_phone: String, pub rts_new: String,
    pub te_name: String, pub te_phone: String, pub te_email: String,
    pub cme_name: String, pub cme_phone: String, pub cme_email: String,
    #[serde(default)]
    pub id_pelanggan: String,
}

#[tauri::command]
pub fn update_site_db(app: tauri::AppHandle, state: State<'_, AppState>, edit_data: SiteEditData) -> Result<(), String> {
    use tauri::Manager;
    let mut db = state.db_df.lock().unwrap();
    let headers = state.db_headers.lock().unwrap();
    let idx_cache = state.db_indices.lock().unwrap();
    
    if db.is_empty() { return Err("DB kosong".into()); }
    
    let is_new = idx_cache.contains_key("__NEW");
    let key_idx = idx_cache.get("SITE_ID").cloned()
        .or_else(|| headers.iter().position(|h| h.contains("SITE ID MSH")))
        .ok_or("Kolom Site ID (SITE ID MSH / Site ID*) tidak ditemukan")?;
    let sid_upper = edit_data.site_id.to_uppercase();
    
    for row_vec in db.iter_mut() {
        if let Some(val) = row_vec.get(key_idx) {
            if val.to_uppercase() == sid_upper {
                // Update based on cached indices
                let update_field = |row: &mut Vec<String>, idx_key: &str, new_val: &str| {
                    if let Some(&idx) = idx_cache.get(idx_key) {
                        if let Some(cell) = row.get_mut(idx) { *cell = new_val.to_string(); }
                    }
                };
                
                update_field(row_vec, "LON", &edit_data.lon);
                update_field(row_vec, "LAT", &edit_data.lat);
                update_field(row_vec, "SITE_NAME", &edit_data.site_name);
                update_field(row_vec, "MC", &edit_data.cluster);
                update_field(row_vec, "VENDOR", &edit_data.vendor);
                update_field(row_vec, "TE_NAME", &edit_data.te_name);
                update_field(row_vec, "TE_PHONE", &edit_data.te_phone);
                update_field(row_vec, "TE_EMAIL", &edit_data.te_email);
                update_field(row_vec, "CME_NAME", &edit_data.cme_name);
                update_field(row_vec, "CME_PHONE", &edit_data.cme_phone);
                update_field(row_vec, "CME_EMAIL", &edit_data.cme_email);
                update_field(row_vec, "FM_OFFICE", &edit_data.fm_office);
                update_field(row_vec, "HOST_NAME", &edit_data.host_name);
                update_field(row_vec, "TLP", &edit_data.tlp);
                update_field(row_vec, "PLN_ID", &edit_data.id_pelanggan);

                // Update persistent IDPEL lookup cache cleanly
                {
                    let mut idpel_map = state.idpel_lookup.lock().unwrap();
                    let clean_idpel = edit_data.id_pelanggan.trim().to_string();
                    if clean_idpel.is_empty() {
                        idpel_map.remove(&sid_upper);
                    } else {
                        idpel_map.insert(sid_upper.clone(), clean_idpel);
                    }
                    *state.idpel_reverse.lock().unwrap() = rebuild_idpel_reverse(&idpel_map);
                    if let Ok(config_dir) = app.path().app_config_dir() {
                        let _ = save_idpel_cache_to_dir(&config_dir, &idpel_map);
                    }
                }

                // Fallback for fields not in cache
                let try_update_raw = |row: &mut Vec<String>, k_match: &str, new_val: &str| {
                    if let Some(idx) = headers.iter().position(|h| h.contains(k_match)) {
                        if let Some(cell) = row.get_mut(idx) { *cell = new_val.to_string(); }
                    }
                };

                if is_new {
                    // New schema: write by canonical index (no fuzzy header matching)
                    update_field(row_vec, "OLD_SITE", &edit_data.old_site_id);
                    update_field(row_vec, "SITE_CLASS", &edit_data.site_class);
                    update_field(row_vec, "AREA", &edit_data.area);
                    update_field(row_vec, "HUB_TYPE", &edit_data.hub_type);
                    update_field(row_vec, "ADDRESS", &edit_data.address);
                    update_field(row_vec, "RTS_NAME", &edit_data.rts_name);
                    update_field(row_vec, "RTS_PHONE", &edit_data.rts_phone);
                } else {
                    try_update_raw(row_vec, "OLD SITE", &edit_data.old_site_id);
                    try_update_raw(row_vec, "SITE CLASS", &edit_data.site_class);
                    try_update_raw(row_vec, "AREA", &edit_data.area);
                    try_update_raw(row_vec, "HUB TYPE", &edit_data.hub_type);
                    try_update_raw(row_vec, "ADDRESS", &edit_data.address);
                    try_update_raw(row_vec, "RTS NAME", &edit_data.rts_name);
                    try_update_raw(row_vec, "RTS EMAIL", &edit_data.rts_email);
                    try_update_raw(row_vec, "RTS PHONE", &edit_data.rts_phone);
                    try_update_raw(row_vec, "RTS NEW", &edit_data.rts_new);
                    try_update_raw(row_vec, "CME NAME", &edit_data.cme_name);
                    try_update_raw(row_vec, "CME PHONE", &edit_data.cme_phone);
                    try_update_raw(row_vec, "CME EMAIL", &edit_data.cme_email);
                }
                
                // Update active in-memory TE cache
                let mut te_cache = state.db_te_cache.lock().unwrap();
                let te = edit_data.te_name.trim().to_string();
                if !te.is_empty() && te != "nan" && te != "0" {
                    te_cache.insert(sid_upper, te);
                } else {
                    te_cache.remove(&sid_upper);
                }

                return Ok(());
            }
        }
    }
    Err("Site tidak ditemukan di memory".into())
}

#[tauri::command]
pub fn reassign_te_db(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    old_te_name: String,
    new_te_name: String,
    new_te_phone: String,
    target_cluster: Option<String>,
) -> Result<serde_json::Value, String> {
    use std::fs;
    use tauri::Manager;

    let old_clean = old_te_name.trim();
    let new_clean = new_te_name.trim();
    let phone_clean = new_te_phone.trim();
    let cluster_filter = target_cluster.as_deref().unwrap_or("ALL").trim();
    let is_all_clusters = cluster_filter.is_empty() || cluster_filter.eq_ignore_ascii_case("ALL");

    if old_clean.is_empty() || new_clean.is_empty() {
        return Err("Nama TE Lama dan TE Baru tidak boleh kosong".into());
    }

    let mut updated_sites = 0;
    let mut reassigned_sites = Vec::new();
    {
        let mut db = state.db_df.lock().unwrap();
        let idx_cache = state.db_indices.lock().unwrap();
        let mut te_cache = state.db_te_cache.lock().unwrap();
        let headers = state.db_headers.lock().unwrap();

        let te_name_idx = idx_cache.get("TE_NAME").cloned();
        let te_phone_idx = idx_cache.get("TE_PHONE").cloned();
        let cluster_idx = idx_cache.get("MC").or_else(|| idx_cache.get("FM_OFFICE")).cloned();
        let site_name_idx = idx_cache.get("SITE_NAME").cloned();
        let site_id_idx = idx_cache.get("SITE_ID").cloned().or_else(|| headers.iter().position(|h| {
            let hu = h.to_uppercase();
            hu.contains("SITE ID MSH") || (hu.contains("SITE") && hu.contains("ID"))
        }));

        if let Some(t_idx) = te_name_idx {
            for row in db.iter_mut() {
                let current_te = row.get(t_idx).map(|s| s.trim()).unwrap_or_default();
                if current_te.eq_ignore_ascii_case(old_clean) {
                    if !is_all_clusters {
                        if let Some(c_idx) = cluster_idx {
                            let current_cluster = row.get(c_idx).map(|s| s.trim()).unwrap_or_default();
                            if !current_cluster.eq_ignore_ascii_case(cluster_filter) {
                                continue;
                            }
                        }
                    }

                    // Update TE Name
                    if let Some(cell) = row.get_mut(t_idx) {
                        *cell = new_clean.to_string();
                    }

                    // Update TE Phone if provided
                    if let Some(p_idx) = te_phone_idx {
                        if !phone_clean.is_empty() {
                            if let Some(cell) = row.get_mut(p_idx) {
                                *cell = phone_clean.to_string();
                            }
                        }
                    }

                    // Update in-memory site -> TE cache & record site
                    let mut recorded_sid = String::new();
                    if let Some(s_idx) = site_id_idx {
                        if let Some(sid) = row.get(s_idx) {
                            let sid_upper = sid.trim().to_uppercase();
                            if !sid_upper.is_empty() {
                                te_cache.insert(sid_upper.clone(), new_clean.to_string());
                                recorded_sid = sid_upper;
                            }
                        }
                    }

                    let s_name = site_name_idx.and_then(|i| row.get(i)).cloned().unwrap_or_default();
                    let s_cluster = cluster_idx.and_then(|i| row.get(i)).cloned().unwrap_or_default();
                    if !recorded_sid.is_empty() {
                        reassigned_sites.push(serde_json::json!({
                            "site_id": recorded_sid,
                            "site_name": s_name,
                            "cluster": s_cluster,
                            "old_te": old_clean,
                            "new_te": new_clean,
                            "new_te_phone": phone_clean
                        }));
                    }

                    updated_sites += 1;
                }
            }
        }
    }

    // 2. Update wa_te_contacts.json
    let mut updated_contacts = 0;
    if let Ok(config_dir) = app.path().app_config_dir() {
        let file_path = config_dir.join("wa_te_contacts.json");
        if file_path.exists() {
            if let Ok(content) = fs::read_to_string(&file_path) {
                if let Ok(mut val) = serde_json::from_str::<serde_json::Value>(&content) {
                    if let Some(contacts_arr) = val["contacts"].as_array_mut() {
                        let mut found = false;
                        for c in contacts_arr.iter_mut() {
                            let c_name = c["name"].as_str().unwrap_or_default().trim();
                            let c_cluster = c["cluster"].as_str().unwrap_or_default().trim();

                            if c_name.eq_ignore_ascii_case(old_clean) {
                                if is_all_clusters || c_cluster.eq_ignore_ascii_case(cluster_filter) {
                                    c["name"] = serde_json::json!(new_clean);
                                    if !phone_clean.is_empty() {
                                        c["phone"] = serde_json::json!(phone_clean);
                                    }
                                    updated_contacts += 1;
                                    found = true;
                                }
                            }
                        }

                        // If not found in contacts list, add as new entry if cluster is specified or general
                        if !found && !phone_clean.is_empty() {
                            let cluster_to_save = if is_all_clusters { "" } else { cluster_filter };
                            contacts_arr.push(serde_json::json!({
                                "name": new_clean,
                                "cluster": cluster_to_save,
                                "phone": phone_clean
                            }));
                            updated_contacts += 1;
                        }
                    }

                    let _ = fs::create_dir_all(&config_dir);
                    if let Ok(json_str) = serde_json::to_string_pretty(&val) {
                        let _ = fs::write(file_path, json_str);
                    }
                }
            }
        }
    }

    Ok(serde_json::json!({
        "updated_sites": updated_sites,
        "updated_contacts": updated_contacts,
        "reassigned_sites": reassigned_sites
    }))
}

// -----------------------------------------
// JSON Changes & Site Handover Operations
// -----------------------------------------

#[tauri::command]
pub async fn pick_json_file(app: tauri::AppHandle) -> Result<String, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().add_filter("JSON", &["json"]).pick_file(move |file_path| {
        let path_str = match file_path {
            Some(p) => p.into_path().unwrap().to_string_lossy().to_string(),
            None => "".to_string(),
        };
        tx.send(path_str).unwrap();
    });
    let path = rx.recv().map_err(|e| e.to_string())?;
    Ok(path)
}

#[tauri::command]
pub async fn save_changes_json_file(
    app: tauri::AppHandle,
    json_content: String,
    default_filename: Option<String>,
) -> Result<String, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let def_name = default_filename.unwrap_or_else(|| "cjhelper_site_changes.json".to_string());

    app.dialog()
        .file()
        .add_filter("JSON", &["json"])
        .set_file_name(&def_name)
        .save_file(move |file_path| {
            let path_str = match file_path {
                Some(p) => p.into_path().unwrap().to_string_lossy().to_string(),
                None => "".to_string(),
            };
            tx.send(path_str).unwrap();
        });

    let path = rx.recv().map_err(|e| e.to_string())?;
    if path.is_empty() {
        return Ok("".to_string());
    }

    std::fs::write(&path, json_content).map_err(|e| format!("Gagal menyimpan file: {}", e))?;
    Ok(path)
}

#[tauri::command]
pub fn read_json_file(path: String) -> Result<String, String> {
    if path.is_empty() {
        return Err("Path file kosong".to_string());
    }
    std::fs::read_to_string(&path).map_err(|e| format!("Gagal membaca file: {}", e))
}

#[tauri::command]
pub fn apply_site_changes(state: State<'_, AppState>, changes: serde_json::Value) -> Result<serde_json::Value, String> {
    let mut db = state.db_df.lock().unwrap();
    let db_lookup = state.db_lookup.lock().unwrap();
    let mut te_cache = state.db_te_cache.lock().unwrap();
    let idx_cache = state.db_indices.lock().unwrap();
    let headers = state.db_headers.lock().unwrap();

    if db.is_empty() {
        return Err("Database belum dimuat. Muat Master DB Excel terlebih dahulu.".into());
    }

    let te_name_idx = idx_cache.get("TE_NAME").cloned();
    let te_phone_idx = idx_cache.get("TE_PHONE").cloned();

    let mut applied_count = 0;
    let mut not_found = Vec::new();

    let overrides_obj = if let Some(ov) = changes.get("overrides").and_then(|v| v.as_object()) {
        ov
    } else if let Some(obj) = changes.as_object() {
        obj
    } else {
        return Err("Format JSON tidak valid (harus berupa objek JSON)".into());
    };

    for (site_id, item) in overrides_obj.iter() {
        let sid_upper = site_id.trim().to_uppercase();
        if sid_upper.is_empty() {
            continue;
        }

        if let Some(&row_idx) = db_lookup.get(&sid_upper) {
            if let Some(row) = db.get_mut(row_idx) {
                let new_te = item.get("te_name")
                    .or_else(|| item.get("new_te"))
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .trim();

                let new_phone = item.get("te_phone")
                    .or_else(|| item.get("new_te_phone"))
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .trim();

                if !new_te.is_empty() {
                    if let Some(t_idx) = te_name_idx {
                        if let Some(cell) = row.get_mut(t_idx) {
                            *cell = new_te.to_string();
                        }
                    }
                    te_cache.insert(sid_upper.clone(), new_te.to_string());
                }

                if !new_phone.is_empty() {
                    if let Some(p_idx) = te_phone_idx {
                        if let Some(cell) = row.get_mut(p_idx) {
                            *cell = new_phone.to_string();
                        }
                    }
                }

                // If extra fields are provided
                if let Some(fields) = item.get("fields").and_then(|f| f.as_object()) {
                    for (field_name, field_val) in fields {
                        let fn_upper = field_name.to_uppercase();
                        let val_str = field_val.as_str().unwrap_or_default();
                        if let Some(&col_idx) = idx_cache.get(&fn_upper) {
                            if let Some(cell) = row.get_mut(col_idx) {
                                *cell = val_str.to_string();
                            }
                        } else if let Some(col_idx) = headers.iter().position(|h| h.to_uppercase() == fn_upper) {
                            if let Some(cell) = row.get_mut(col_idx) {
                                *cell = val_str.to_string();
                            }
                        }
                    }
                }

                applied_count += 1;
            } else {
                not_found.push(sid_upper);
            }
        } else {
            not_found.push(sid_upper);
        }
    }

    Ok(serde_json::json!({
        "applied_count": applied_count,
        "not_found": not_found
    }))
}

#[tauri::command]
pub fn handover_sites_batch(
    state: State<'_, AppState>,
    site_ids: Vec<String>,
    new_te_name: String,
    new_te_phone: String,
    note: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut db = state.db_df.lock().unwrap();
    let db_lookup = state.db_lookup.lock().unwrap();
    let mut te_cache = state.db_te_cache.lock().unwrap();
    let idx_cache = state.db_indices.lock().unwrap();

    if db.is_empty() {
        return Err("Database belum dimuat. Muat Master DB Excel terlebih dahulu.".into());
    }

    let new_te_clean = new_te_name.trim();
    let new_phone_clean = new_te_phone.trim();

    if new_te_clean.is_empty() {
        return Err("Nama TE Baru tidak boleh kosong".into());
    }

    let te_name_idx = idx_cache.get("TE_NAME").cloned();
    let te_phone_idx = idx_cache.get("TE_PHONE").cloned();
    let site_name_idx = idx_cache.get("SITE_NAME").cloned();
    let cluster_idx = idx_cache.get("MC").or_else(|| idx_cache.get("FM_OFFICE")).cloned();

    let mut success_count = 0;
    let mut results = Vec::new();
    let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

    for raw_sid in site_ids {
        let sid = raw_sid.trim().to_uppercase();
        if sid.is_empty() {
            continue;
        }

        if let Some(&row_idx) = db_lookup.get(&sid) {
            if let Some(row) = db.get_mut(row_idx) {
                let site_name = site_name_idx.and_then(|i| row.get(i)).cloned().unwrap_or_default();
                let cluster = cluster_idx.and_then(|i| row.get(i)).cloned().unwrap_or_default();
                let old_te = te_name_idx.and_then(|i| row.get(i)).cloned().unwrap_or_default();
                let old_phone = te_phone_idx.and_then(|i| row.get(i)).cloned().unwrap_or_default();

                // Update row
                if let Some(t_idx) = te_name_idx {
                    if let Some(cell) = row.get_mut(t_idx) {
                        *cell = new_te_clean.to_string();
                    }
                }
                if !new_phone_clean.is_empty() {
                    if let Some(p_idx) = te_phone_idx {
                        if let Some(cell) = row.get_mut(p_idx) {
                            *cell = new_phone_clean.to_string();
                        }
                    }
                }

                te_cache.insert(sid.clone(), new_te_clean.to_string());
                success_count += 1;

                results.push(serde_json::json!({
                    "site_id": sid,
                    "site_name": site_name,
                    "cluster": cluster,
                    "old_te": old_te,
                    "old_phone": old_phone,
                    "new_te": new_te_clean,
                    "new_phone": new_phone_clean,
                    "note": note.as_deref().unwrap_or_default(),
                    "timestamp": now,
                    "success": true
                }));
            } else {
                results.push(serde_json::json!({
                    "site_id": sid,
                    "success": false,
                    "message": "Baris DB tidak valid"
                }));
            }
        } else {
            results.push(serde_json::json!({
                "site_id": sid,
                "success": false,
                "message": "Site ID tidak ditemukan di Master DB"
            }));
        }
    }

    Ok(serde_json::json!({
        "success_count": success_count,
        "records": results
    }))
}

#[tauri::command]
pub async fn export_db(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<String, String> {
    use rust_xlsxwriter::{Workbook, Format};
    let db = state.db_df.lock().unwrap().clone();
    let headers = state.db_headers.lock().unwrap().clone();
    if db.is_empty() { return Err("DB kosong".into()); }
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().add_filter("Excel", &["xlsx"]).save_file(move |file_path| {
        let path_str = match file_path { Some(p) => p.into_path().unwrap().to_string_lossy().to_string(), None => "".to_string() };
        tx.send(path_str).unwrap();
    });
    let path = rx.recv().map_err(|e| e.to_string())?;
    if path.is_empty() { return Ok("Batal menyimpan".into()); }
    let mut workbook = Workbook::new();
    let worksheet = workbook.add_worksheet();
    let bold = Format::new().set_bold();
    for (col_idx, header) in headers.iter().enumerate() { worksheet.write_string_with_format(0, col_idx as u16, header, &bold).map_err(|e| e.to_string())?; }
    for (row_idx, row_vec) in db.iter().enumerate() {
        for (col_idx, val) in row_vec.iter().enumerate() { worksheet.write_string((row_idx + 1) as u32, col_idx as u16, val).map_err(|e| e.to_string())?; }
    }
    workbook.save(&path).map_err(|e| e.to_string())?;
    Ok(format!("Tersimpan di {}", path))
}

#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let safe_url = url.replace("&", "^&");
        std::process::Command::new("cmd").args(["/C", "start", "", &safe_url]).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    { std::process::Command::new("xdg-open").arg(&url).spawn().map_err(|e| e.to_string())?; }
    Ok(())
}

fn haversine(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let r = 6371.0; let d_lat = (lat2 - lat1).to_radians(); let d_lon = (lon2 - lon1).to_radians();
    let a = (d_lat / 2.0).sin().powi(2) + lat1.to_radians().cos() * lat2.to_radians().cos() * (d_lon / 2.0).sin().powi(2);
    let c = 2.0 * a.sqrt().atan2((1.0 - a).sqrt());
    r * c
}

#[tauri::command]
pub fn find_nearest_sites(state: State<'_, AppState>, lat: f64, lon: f64, limit: usize) -> Result<Vec<serde_json::Value>, String> {
    let db = state.db_df.lock().unwrap();
    let headers = state.db_headers.lock().unwrap();
    let idx_cache = state.db_indices.lock().unwrap();
    
    let lat_idx = idx_cache.get("LAT").cloned();
    let lon_idx = idx_cache.get("LON").cloned();
    
    if lat_idx.is_none() || lon_idx.is_none() { return Ok(Vec::new()); }
    let (lat_idx, lon_idx) = (lat_idx.unwrap(), lon_idx.unwrap());
    
    // Find Site ID column index case-insensitively
    let sid_idx = idx_cache.get("SITE_ID").cloned().or_else(|| headers.iter().position(|h| {
        let hu = h.to_uppercase();
        hu.contains("SITE") && hu.contains("ID") && hu.contains("MSH")
    })).or_else(|| {
        headers.iter().position(|h| {
            let hu = h.to_uppercase();
            hu.contains("SITE ID") || hu.contains("NEW SITE")
        })
    });
    
    let mut distances = Vec::new();
    let mut seen_sids = HashSet::new();
    
    for row in db.iter() {
        let (row_lat_str, row_lon_str) = (row.get(lat_idx).cloned().unwrap_or_default(), row.get(lon_idx).cloned().unwrap_or_default());
        let (site_lat, site_lon) = (row_lat_str.parse::<f64>().unwrap_or(0.0), row_lon_str.parse::<f64>().unwrap_or(0.0));
        
        if site_lat != 0.0 && site_lon != 0.0 {
            let sid = sid_idx.and_then(|i| row.get(i)).cloned().unwrap_or_default();
            let sid_upper = sid.trim().to_uppercase();
            
            // Skip invalid PLMN or MRBTS site IDs to only show clean New Site IDs
            if sid_upper.contains("PLMN") || sid_upper.contains("MRBTS") {
                continue;
            }
            
            // Deduplicate by Site ID to prevent double/multiple outputs for the same physical site
            if !sid_upper.is_empty() {
                if seen_sids.contains(&sid_upper) {
                    continue;
                }
                seen_sids.insert(sid_upper.clone());
            }
            
            distances.push((haversine(lat, lon, site_lat, site_lon), row, site_lat, site_lon, sid));
        }
    }
    
    distances.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    
    let top_k = distances.into_iter().take(limit).map(|(dist, row, r_lat, r_lon, sid)| {
        let site_name_idx = idx_cache.get("SITE_NAME").cloned();
        let mc_idx = idx_cache.get("MC").cloned();
        
        let site_name = site_name_idx.and_then(|i| row.get(i)).cloned().unwrap_or_default();
        let cluster = mc_idx.and_then(|i| row.get(i)).cloned().unwrap_or_default();
        
        // RTS Name search (slow but ok for top K)
        let rts_idx = headers.iter().position(|h| h.to_uppercase() == "RTS NAME");
        let rts = rts_idx.and_then(|i| row.get(i)).cloned().unwrap_or_default();
        
        serde_json::json!({ "site_id": sid, "site_name": site_name, "cluster": cluster, "rts": rts, "lat": r_lat, "lon": r_lon, "distance_km": dist })
    }).collect();
    
    Ok(top_k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_site_status_entry_falls_back_to_db_priority_before_blank() {
        let mut row = HashMap::new();
        row.insert("SITE NAME".to_string(), "SITE_ALPHA".to_string());
        row.insert("CLUSTER".to_string(), "Kudus Selatan".to_string());
        row.insert("SITE CLASS".to_string(), "A".to_string());
        row.insert("RTS".to_string(), "Jujuk Ahmad Afif".to_string());

        let db_df = vec![vec!["14KDS0001".to_string(), "VERY HIGH".to_string()]];
        let mut db_lookup = HashMap::new();
        db_lookup.insert("14KDS0001".to_string(), 0usize);
        let db_te_lookup = HashMap::new();
        let mut last_fmt = None;

        let entry = build_site_status_entry(
            &row,
            "DOWN",
            "❌",
            "14KDS0001".to_string(),
            "14KDS0001",
            &db_df,
            &db_lookup,
            &db_te_lookup,
            None,
            None,
            None,
            None,
            Some(1),
            None,
            &["%Y-%m-%d %H:%M:%S"],
            &mut last_fmt,
        );

        assert_eq!(entry.traffic, "VERY HIGH");
        assert_eq!(entry.site_class, "A");
        assert_eq!(entry.rts, "Jujuk Ahmad Afif");
    }

    #[test]
    fn formats_idpel_cells_without_scientific_notation_and_roundtrips_cache() {
        assert_eq!(
            format_idpel_cell(&Data::Float(521030123456.0)),
            "521030123456"
        );
        assert_eq!(format_idpel_cell(&Data::String(" '521030999888 ".to_string())), "521030999888");
        assert_eq!(format_idpel_cell(&Data::String("0".to_string())), "");

        let hdrs = vec!["No".to_string(), "New Site".to_string(), "ID Pelanggan".to_string()];
        assert_eq!(detect_idpel_columns(&hdrs), (Some(1), Some(2)));

        let temp_dir = std::env::temp_dir().join("cjhelper_idpel_cache_test");
        let _ = std::fs::remove_dir_all(&temp_dir);
        let state = AppState::default();
        let mut initial = HashMap::new();
        initial.insert("14BAG0001".to_string(), "521030123456".to_string());
        save_idpel_cache_to_dir(&temp_dir, &initial).unwrap();

        assert_eq!(apply_idpel_cache_from_dir(&temp_dir, &state), 1);
        assert_eq!(
            state.idpel_lookup.lock().unwrap().get("14BAG0001").map(String::as_str),
            Some("521030123456")
        );
        assert_eq!(
            state.idpel_reverse.lock().unwrap().get("521030123456").map(String::as_str),
            Some("14BAG0001")
        );
        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
