//! Flexible Master Outage Table parser and dual-format HDUpdate column resolver.
//!
//! Handles pasted Excel TSV data across both legacy and updated HDUpdate query exports,
//! tolerating ragged column counts, stripped trailing delimiters, blank separator rows,
//! and unmatched quotation characters while preserving multiline spreadsheet cells.

use csv::ReaderBuilder;
use std::collections::{HashMap, HashSet};

/// Canonical row collection produced by Master Table parsing (keys are uppercase headers).
pub type MasterDataFrame = Vec<HashMap<String, String>>;

/// Result of attempting to scan and parse a pasted Master Data table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MasterParseOutcome {
    /// Input was whitespace-only or header contained zero valid data rows.
    Empty,
    /// Non-empty input had no recognizable Master HDUpdate header row.
    UnrecognizedHeader,
    /// Successfully normalized outage rows ready for snapshot tracking and enrichment.
    Parsed(MasterDataFrame),
}

const HEADER_DETECTION_KEYWORDS: &[&str] = &[
    "DATE",
    "STATUS",
    "NEW SITE",
    "SITE ID",
    "SITE NAME",
    "CLUSTER",
    "IMPACT SITE",
    "ROH",
    "RTS",
    "REMARK",
    "START TIME",
    "AGING",
    "HUB TYPE",
    "TRAFFIC",
    "RCA",
];

const MINIMUM_HEADER_KEYWORD_MATCHES: usize = 3;

/// Removes only surrounding newline boundaries (`\r` / `\n`) so trailing `\t` delimiters remain intact.
pub fn strip_surrounding_newlines(raw_text: &str) -> &str {
    raw_text.trim_matches(&['\r', '\n'][..])
}

/// Scans non-empty lines for the first HDUpdate header row matching at least 3 known column keywords.
pub fn detect_header_row(lines: &[&str]) -> Option<usize> {
    for (row_index, line) in lines.iter().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let columns: Vec<String> = line
            .split('\t')
            .map(|cell| cell.trim().to_uppercase())
            .collect();
        let mut matched_count = 0usize;
        for col in &columns {
            if HEADER_DETECTION_KEYWORDS
                .iter()
                .any(|keyword| col.contains(keyword))
            {
                matched_count += 1;
            }
        }
        if matched_count >= MINIMUM_HEADER_KEYWORD_MATCHES {
            return Some(row_index);
        }
    }
    None
}

/// Detects whether opening `"` quotes inside TSV fields remain unclosed or invalidly terminated.
fn has_unbalanced_field_quotes(tsv_text: &str) -> bool {
    let bytes = tsv_text.as_bytes();
    let len = bytes.len();
    let mut index = 0usize;
    let mut at_field_start = true;
    let mut in_quoted_field = false;

    while index < len {
        let ch = bytes[index];
        if in_quoted_field {
            if ch == b'"' {
                if index + 1 < len && bytes[index + 1] == b'"' {
                    index += 2;
                    continue;
                }
                let next_is_boundary =
                    index + 1 >= len || matches!(bytes[index + 1], b'\t' | b'\r' | b'\n');
                if !next_is_boundary {
                    return true;
                }
                in_quoted_field = false;
            }
            index += 1;
        } else {
            if at_field_start && ch == b'"' {
                in_quoted_field = true;
                at_field_start = false;
            } else if ch == b'\t' || ch == b'\n' {
                at_field_start = true;
            } else if ch != b'\r' {
                at_field_start = false;
            }
            index += 1;
        }
    }

    in_quoted_field
}

/// Filters completely blank lines outside balanced multiline quoted spans while preserving `\t` delimiters.
fn strip_blank_lines_preserving_quotes(lines: &[&str]) -> String {
    let mut out = String::new();
    let mut in_quoted_span = false;

    for line in lines {
        if !in_quoted_span && line.trim().is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);

        let quote_count = line.bytes().filter(|&b| b == b'"').count();
        if quote_count % 2 == 1 {
            in_quoted_span = !in_quoted_span;
        }
    }
    out
}

fn read_tsv_records(tsv_text: &str, quoting_enabled: bool) -> Result<MasterDataFrame, String> {
    let mut reader = ReaderBuilder::new()
        .delimiter(b'\t')
        .has_headers(true)
        .flexible(true)
        .quoting(quoting_enabled)
        .from_reader(tsv_text.as_bytes());

    let headers: Vec<String> = reader
        .headers()
        .map_err(|err| err.to_string())?
        .iter()
        .map(|cell| cell.trim().to_uppercase())
        .collect();

    if headers.is_empty() || headers.iter().all(|h| h.is_empty()) {
        return Ok(Vec::new());
    }

    let mut parsed_rows = MasterDataFrame::new();
    for record_result in reader.records() {
        let record = record_result.map_err(|err| err.to_string())?;
        if record.iter().all(|cell| cell.trim().is_empty()) {
            continue;
        }

        let mut row = HashMap::new();
        for (col_idx, header_name) in headers.iter().enumerate() {
            if header_name.is_empty() {
                continue;
            }
            let cell_value = record.get(col_idx).map(|val| val.trim()).unwrap_or("");
            // Preserve the first occurrence if duplicate header names appear so trailing duplicates cannot clobber data.
            row.entry(header_name.clone())
                .or_insert_with(|| cell_value.to_string());
        }

        if !row.is_empty() {
            parsed_rows.push(row);
        }
    }

    Ok(parsed_rows)
}

/// Parses pasted Master Data TSV across ragged, sparse, and quoted spreadsheet exports.
pub fn parse_master_table(raw_text: &str) -> Result<MasterParseOutcome, String> {
    let normalized = raw_text.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed_boundaries = strip_surrounding_newlines(&normalized);
    if trimmed_boundaries.trim().is_empty() {
        return Ok(MasterParseOutcome::Empty);
    }

    let lines: Vec<&str> = trimmed_boundaries.split('\n').collect();
    let header_row_index = match detect_header_row(&lines) {
        Some(idx) => idx,
        None => return Ok(MasterParseOutcome::UnrecognizedHeader),
    };

    let tsv_text = strip_blank_lines_preserving_quotes(&lines[header_row_index..]);
    if tsv_text.trim().is_empty() {
        return Ok(MasterParseOutcome::Empty);
    }

    let use_quoted_pass = !has_unbalanced_field_quotes(&tsv_text);
    let parsed_rows = if use_quoted_pass {
        match read_tsv_records(&tsv_text, true) {
            Ok(rows) => rows,
            Err(_) => {
                let unquoted = lines[header_row_index..]
                    .iter()
                    .copied()
                    .filter(|line| !line.trim().is_empty())
                    .collect::<Vec<&str>>()
                    .join("\n");
                read_tsv_records(&unquoted, false)?
            }
        }
    } else {
        let unquoted = lines[header_row_index..]
            .iter()
            .copied()
            .filter(|line| !line.trim().is_empty())
            .collect::<Vec<&str>>()
            .join("\n");
        read_tsv_records(&unquoted, false)?
    };

    if parsed_rows.is_empty() {
        Ok(MasterParseOutcome::Empty)
    } else {
        Ok(MasterParseOutcome::Parsed(parsed_rows))
    }
}

/// Finds a matching header key using exact match first, then shortest substring match excluding blocked tokens.
pub fn find_matching_column(
    row: &HashMap<String, String>,
    keywords: &[&str],
    excluded_tokens: &[&str],
) -> Option<String> {
    let exact_name = keywords.join(" ");
    for key in row.keys() {
        if key.trim().eq_ignore_ascii_case(&exact_name) {
            return Some(key.clone());
        }
    }

    let mut best_match = None;
    let mut shortest_len = usize::MAX;
    for key in row.keys() {
        let key_upper = key.to_uppercase();
        if excluded_tokens.iter().any(|token| key_upper.contains(token)) {
            continue;
        }
        if keywords.iter().all(|kw| key_upper.contains(kw)) && key_upper.len() < shortest_len {
            shortest_len = key_upper.len();
            best_match = Some(key.clone());
        }
    }
    best_match
}

/// Retrieves a single column value via `find_matching_column`.
pub fn get_column_value(
    row: &HashMap<String, String>,
    keywords: &[&str],
    excluded_tokens: &[&str],
) -> String {
    find_matching_column(row, keywords, excluded_tokens)
        .and_then(|col| row.get(&col))
        .cloned()
        .unwrap_or_default()
}

/// Resolves the first non-empty attribute across ordered header candidate keyword sets.
pub fn resolve_master_field(
    row: &HashMap<String, String>,
    candidate_sets: &[&[&str]],
    excluded_tokens: &[&str],
) -> String {
    for keywords in candidate_sets {
        let value = get_column_value(row, keywords, excluded_tokens);
        if !value.trim().is_empty() {
            return value;
        }
    }
    String::new()
}

/// Discards Excel null/placeholder tokens (`""`, `"-"`, `"—"`, `"0"`, `"nan"`, `"null"`).
pub fn extract_usable_cell(val: &str) -> String {
    let trimmed = val.trim();
    if trimmed.is_empty()
        || trimmed == "-"
        || trimmed == "—"
        || trimmed == "0"
        || trimmed.eq_ignore_ascii_case("nan")
        || trimmed.eq_ignore_ascii_case("null")
    {
        String::new()
    } else {
        trimmed.to_string()
    }
}

fn extract_master_column_by_priority(
    row: &HashMap<String, String>,
    exact_headers: &[&str],
    fallback_keywords: &[&[&str]],
    excluded_tokens: &[&str],
) -> String {
    for target in exact_headers {
        for (key, value) in row {
            if key.trim().eq_ignore_ascii_case(target) {
                let usable = extract_usable_cell(value);
                if !usable.is_empty() {
                    return usable;
                }
            }
        }
    }

    for keywords in fallback_keywords {
        let usable = extract_usable_cell(&get_column_value(row, keywords, excluded_tokens));
        if !usable.is_empty() {
            return usable;
        }
    }

    String::new()
}

/// Resolves Traffic tier (`LOW`, `MEDIUM`, `HIGH`, `VERY HIGH`) prioritizing exact HDUpdate Traffic headers.
pub fn extract_master_traffic(row: &HashMap<String, String>) -> String {
    extract_master_column_by_priority(
        row,
        &["TRAFFIC", "TRAFFIC TIER", "TRAFFIC CLASS", "TIER"],
        &[
            &["TRAFFIC", "TIER"],
            &["TRAFFIC", "CLASS"],
            &["TRAFFIC"],
            &["TIER"],
        ],
        &["BUCKET"],
    )
}

/// Resolves Root Cause Analysis tier-1 value from Master query `RCA1`, `RCA Category`, or `RCA` columns.
pub fn extract_master_rca(row: &HashMap<String, String>) -> String {
    extract_master_column_by_priority(
        row,
        &["RCA1", "RCA CATEGORY", "RCA_CATEGORY", "RCA 1", "RCA_1", "RCA"],
        &[&["RCA1"], &["RCA", "CATEGORY"], &["RCA"]],
        &["RCA2", "RCA3", "SUB", "DETAIL", "DESC"],
    )
}

/// Resolves Root Cause Analysis tier-2 value from Master query `RCA2` / `RCA 2` columns.
pub fn extract_master_rca2(row: &HashMap<String, String>) -> String {
    extract_master_column_by_priority(
        row,
        &["RCA2", "RCA 2", "RCA_2"],
        &[&["RCA2"], &["RCA", "2"]],
        &["CODE", "CARI", "SUB", "RCA3"],
    )
}

/// Resolves Root Cause Analysis tier-3 value from Master query `RCA3` / `RCA 3` columns.
pub fn extract_master_rca3(row: &HashMap<String, String>) -> String {
    extract_master_column_by_priority(
        row,
        &["RCA3", "RCA 3", "RCA_3"],
        &[&["RCA3"], &["RCA", "3"]],
        &["CODE", "CARI", "SUB", "RCA2"],
    )
}

/// Finds the canonical primary site identifier column (`NEW SITE` or `SITE ID`) avoiding `OLD` columns.
pub fn find_site_id_column(row: &HashMap<String, String>) -> Option<String> {
    find_matching_column(row, &["NEW", "SITE"], &["OLD"])
        .or_else(|| find_matching_column(row, &["SITE", "ID"], &["OLD"]))
}

/// Classifies snapshot state transitions (`NEW_BASELINE`, `UNCHANGED`, `UPDATED_DETAILS`, `UPDATED`).
pub fn classify_master_snapshot_status(
    previous_master: &[HashMap<String, String>],
    parsed_df: &[HashMap<String, String>],
) -> &'static str {
    if previous_master.is_empty() {
        return "NEW_BASELINE";
    }

    if previous_master.len() == parsed_df.len() {
        if previous_master == parsed_df {
            return "UNCHANGED";
        }

        let mut old_ids = HashSet::new();
        let mut new_ids = HashSet::new();
        for row in previous_master {
            if let Some(site_col) = find_site_id_column(row) {
                let normalized = row
                    .get(&site_col)
                    .map(|val| val.trim().to_uppercase())
                    .unwrap_or_default();
                if !normalized.is_empty() {
                    old_ids.insert(normalized);
                }
            }
        }
        for row in parsed_df {
            if let Some(site_col) = find_site_id_column(row) {
                let normalized = row
                    .get(&site_col)
                    .map(|val| val.trim().to_uppercase())
                    .unwrap_or_default();
                if !normalized.is_empty() {
                    new_ids.insert(normalized);
                }
            }
        }

        if !old_ids.is_empty() && old_ids == new_ids {
            return "UPDATED_DETAILS";
        }
    }

    "UPDATED"
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn sample_19_col_header() -> &'static str {
        "DATE\tSTATUS\tROH\tRTS\tCLUSTER\tNEW SITE\tOLD SITE\tSITE NAME\tIMPACT SITE\tSTART TIME\tAGG\tREMARK\tCATEGORY\tSITE CLASS\tTRAFFIC\tVENDOR\tTE NAME\tBUCKET\tAGING GROUP"
    }

    #[test]
    fn handles_missing_trailing_fields_on_last_row_18_vs_19_fields() {
        let mut lines = vec![sample_19_col_header().to_string()];
        for idx in 1..=30 {
            lines.push(format!(
                "2026-12-09\tDOWN\tROH\tJujuk\tDemak\t14DMK{:04}\tOLD{:04}\tSITE_{idx}\tSite Down\t2026-12-08 15:47:46\t24h\tteam onsite\tSMALL HUB SITE\tA\tHIGH\tHUAWEI\tTE_{idx}\t2 - 4H\t",
                idx, idx
            ));
        }
        // Record 31 (line 32) only has 18 fields (missing 19th column after trailing tab trim)
        lines.push(
            "2026-12-09\tDOWN\tROH\tJujuk\tDemak\t14DMK0031\tOLD0031\tSITE_31\tCell Down\t2026-12-08 15:47:46\t>24 Hours\t\tSMALL HUB SITE\tA\tHIGH\tHUAWEI\tTE_31\t2 - 4H"
                .to_string(),
        );
        let tsv = lines.join("\n");

        let outcome = parse_master_table(&tsv).expect("ragged 18-vs-19 row should parse cleanly");
        match outcome {
            MasterParseOutcome::Parsed(rows) => {
                assert_eq!(rows.len(), 31);
                assert_eq!(rows[30].get("NEW SITE").unwrap(), "14DMK0031");
                assert_eq!(rows[30].get("BUCKET").unwrap(), "2 - 4H");
                assert_eq!(rows[30].get("AGING GROUP").unwrap(), "");
            }
            other => panic!("unexpected outcome: {other:?}"),
        }
    }

    #[test]
    fn ignores_excess_trailing_columns_and_blank_rows() {
        let tsv = [
            "HDUpdate Export Daily Summary",
            "",
            "DATE\tSTATUS\tNEW SITE\tSITE NAME\tCLUSTER\tSTART TIME\tREMARK",
            "2026-12-09\tDOWN\t14SMG0001\tTUGU\tSemarang\t2026-12-09 08:00:00\tteam onsite\tEXTRA_COL_1\tEXTRA_COL_2",
            "   \t  \t   ",
            "2026-12-09\tDOWN\t14SMG0002\tPATI",
        ]
        .join("\r\n");

        match parse_master_table(&tsv).expect("should handle CRLF, blank lines, short & wide rows") {
            MasterParseOutcome::Parsed(rows) => {
                assert_eq!(rows.len(), 2);
                assert_eq!(rows[0].get("NEW SITE").unwrap(), "14SMG0001");
                assert_eq!(rows[0].get("REMARK").unwrap(), "team onsite");
                assert_eq!(rows[1].get("NEW SITE").unwrap(), "14SMG0002");
                assert_eq!(rows[1].get("CLUSTER").unwrap(), "");
                assert_eq!(rows[1].get("REMARK").unwrap(), "");
            }
            other => panic!("expected Parsed outcome, got {other:?}"),
        }
    }

    #[test]
    fn preserves_multiline_quoted_cells_and_recovers_from_unmatched_quotes() {
        let valid_multiline = [
            "STATUS\tNEW SITE\tSITE NAME\tCLUSTER\tSTART TIME\tREMARK",
            "DOWN\t14SMG0001\tALPHA\tKendal\t2026-12-09 08:00:00\t\"team onsite\ncek genset\"",
            "DOWN\t14SMG0002\tBETA\tKendal\t2026-12-09 09:00:00\tready",
        ]
        .join("\n");

        match parse_master_table(&valid_multiline).expect("balanced quoted multiline cell should parse") {
            MasterParseOutcome::Parsed(rows) => {
                assert_eq!(rows.len(), 2);
                assert_eq!(rows[0].get("REMARK").unwrap(), "team onsite\ncek genset");
                assert_eq!(rows[1].get("NEW SITE").unwrap(), "14SMG0002");
            }
            other => panic!("unexpected outcome: {other:?}"),
        }

        let unmatched_quote = [
            "STATUS\tNEW SITE\tSITE NAME\tCLUSTER\tSTART TIME\tREMARK",
            "DOWN\t14SMG0001\tALPHA\tKendal\t2026-12-09 08:00:00\t\"otw cek 3\" rack",
            "DOWN\t14SMG0002\tBETA\tKendal\t2026-12-09 09:00:00\tsfp faulty",
        ]
        .join("\n");

        match parse_master_table(&unmatched_quote).expect("unmatched quote should not swallow rows") {
            MasterParseOutcome::Parsed(rows) => {
                assert_eq!(rows.len(), 2);
                assert_eq!(rows[0].get("NEW SITE").unwrap(), "14SMG0001");
                assert_eq!(rows[1].get("NEW SITE").unwrap(), "14SMG0002");
                assert_eq!(rows[1].get("REMARK").unwrap(), "sfp faulty");
            }
            other => panic!("unexpected outcome: {other:?}"),
        }
    }

    #[test]
    fn dual_format_resolution_guards_canonical_columns_against_new_auxiliary_buckets() {
        let updated_tsv = [
            "STATUS\tNEW SITE\tSITE NAME\tCLUSTER\tSTART TIME\tSTART BUCKET\tAGG\tAGING BUCKET\tCATEGORY\tSITE CLASS\tTRAFFIC\tTRAFFIC BUCKET\tREMARK",
            "DOWN\t14KDS0001\tSITE_ALPHA\tKudus\t2026-12-08 15:47:46\t>24H\t18j 12m\t2 - 4H\tSMALL HUB SITE\tA\tHIGH\tTIER-1\tteam onsite",
        ]
        .join("\n");

        let parsed = match parse_master_table(&updated_tsv).unwrap() {
            MasterParseOutcome::Parsed(rows) => rows,
            other => panic!("unexpected {other:?}"),
        };
        let row = &parsed[0];

        assert_eq!(
            resolve_master_field(
                row,
                &[&["START", "TIME"], &["START"]],
                &["BUCKET", "CATEGORY", "GROUP"],
            ),
            "2026-12-08 15:47:46"
        );
        assert_eq!(
            resolve_master_field(
                row,
                &[&["AGG"], &["AGING"]],
                &["BUCKET", "CATEGORY", "GROUP"],
            ),
            "18j 12m"
        );
        assert_eq!(extract_master_traffic(row), "HIGH");
        assert_eq!(
            resolve_master_field(row, &[&["SITE", "CLASS"]], &["TRAFFIC"]),
            "A"
        );
    }

    #[test]
    fn classifies_snapshot_unchanged_even_when_trailing_tab_is_trimmed() {
        let with_trailing_tab = [
            "STATUS\tNEW SITE\tSITE NAME\tCLUSTER\tREMARK",
            "DOWN\t14KDS0001\tSITE_A\tKudus\t",
        ]
        .join("\n");
        let without_trailing_tab = [
            "STATUS\tNEW SITE\tSITE NAME\tCLUSTER\tREMARK",
            "DOWN\t14KDS0001\tSITE_A\tKudus",
        ]
        .join("\n");

        let baseline = match parse_master_table(&with_trailing_tab).unwrap() {
            MasterParseOutcome::Parsed(rows) => rows,
            _ => panic!("expected parsed baseline"),
        };
        let rerun = match parse_master_table(&without_trailing_tab).unwrap() {
            MasterParseOutcome::Parsed(rows) => rows,
            _ => panic!("expected parsed rerun"),
        };

        assert_eq!(
            classify_master_snapshot_status(&baseline, &rerun),
            "UNCHANGED"
        );
    }

    #[test]
    fn returns_unrecognized_header_for_non_table_text_and_empty_for_blank() {
        assert_eq!(
            parse_master_table("   \r\n  \t  ").unwrap(),
            MasterParseOutcome::Empty
        );
        assert_eq!(
            parse_master_table("Random copied note\nwithout hdupdate columns").unwrap(),
            MasterParseOutcome::UnrecognizedHeader
        );
    }

    #[test]
    fn extract_master_traffic_reads_priority_headers() {
        let mut row = HashMap::new();
        row.insert("TRAFFIC GB".to_string(), "120".to_string());
        row.insert("TRAFFIC TIER".to_string(), "VERY HIGH".to_string());
        assert_eq!(extract_master_traffic(&row), "VERY HIGH");

        let mut direct = HashMap::new();
        direct.insert("TRAFFIC".to_string(), "HIGH".to_string());
        direct.insert("TIER".to_string(), "LOW".to_string());
        assert_eq!(extract_master_traffic(&direct), "HIGH");

        let mut placeholder = HashMap::new();
        placeholder.insert("TRAFFIC".to_string(), "-".to_string());
        placeholder.insert("SITE CLASS".to_string(), "A".to_string());
        assert_eq!(extract_master_traffic(&placeholder), "");
    }

    #[test]
    fn extract_master_rca_reads_rca1_and_rca_category_without_colliding_with_site_category() {
        let mut rca1_row = HashMap::new();
        rca1_row.insert("CATEGORY".to_string(), "SMALL HUB SITE".to_string());
        rca1_row.insert("RCA2".to_string(), "Genset".to_string());
        rca1_row.insert("RCA1".to_string(), "Power".to_string());
        assert_eq!(extract_master_rca(&rca1_row), "Power");

        let mut rca_category_row = HashMap::new();
        rca_category_row.insert("CATEGORY".to_string(), "END SITE".to_string());
        rca_category_row.insert("RCA Category".to_string(), "Access_Issue".to_string());
        assert_eq!(extract_master_rca(&rca_category_row), "Access_Issue");

        let mut placeholder_row = HashMap::new();
        placeholder_row.insert("CATEGORY".to_string(), "END SITE".to_string());
        placeholder_row.insert("RCA1".to_string(), "-".to_string());
        assert_eq!(extract_master_rca(&placeholder_row), "");
    }

    #[test]
    fn benchmarks_500_rows_well_under_250ms() {
        let mut lines = vec![sample_19_col_header().to_string()];
        for idx in 1..=500 {
            lines.push(format!(
                "2026-12-09\tDOWN\tROH\tJujuk\tDemak\t14DMK{:04}\tOLD{:04}\tSITE_{idx}\tCell Down\t2026-12-08 15:47:46\t24h\tteam onsite\tSMALL HUB SITE\tA\tHIGH\tHUAWEI\tTE_{idx}\t2 - 4H",
                idx, idx
            ));
        }
        let payload = lines.join("\n");
        let start = Instant::now();
        let result = parse_master_table(&payload).unwrap();
        let elapsed = start.elapsed();

        match result {
            MasterParseOutcome::Parsed(rows) => assert_eq!(rows.len(), 500),
            other => panic!("unexpected benchmark result: {other:?}"),
        }
        assert!(
            elapsed.as_millis() < 250,
            "expected < 250ms parse time, took {:?}",
            elapsed
        );
    }
}
