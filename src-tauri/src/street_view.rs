//! Resolves nearest Google Street View panorama metadata (`pano_id` + snapped coordinates)
//! around target site coordinates so the Street View embed viewer never renders a black screen.

use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

const STREET_VIEW_SEARCH_RADIUS_METERS: u32 = 500;
const STREET_VIEW_HTTP_TIMEOUT_SECS: u64 = 5;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StreetViewPanoResult {
    pub found: bool,
    pub pano_id: String,
    pub lat: f64,
    pub lon: f64,
    pub source: String,
}

fn empty_pano_result(lat: f64, lon: f64) -> StreetViewPanoResult {
    StreetViewPanoResult {
        found: false,
        pano_id: String::new(),
        lat,
        lon,
        source: "none".to_string(),
    }
}

fn is_valid_pano_id(candidate: &str) -> bool {
    let trimmed = candidate.trim();
    trimmed.len() >= 18
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn parse_coord_value(value: &Value) -> Option<f64> {
    match value {
        Value::Number(num) => num.as_f64(),
        Value::String(text) => text.trim().parse::<f64>().ok(),
        _ => None,
    }
}

/// Extracts panorama metadata from Google's `cbk?output=json` response body.
pub fn parse_cbk_json_response(
    body: &str,
    fallback_lat: f64,
    fallback_lon: f64,
) -> Option<StreetViewPanoResult> {
    let parsed: Value = serde_json::from_str(body.trim()).ok()?;
    let location = parsed.get("Location")?;
    let pano_id = location
        .get("panoId")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| is_valid_pano_id(s))?;

    let lat = location
        .get("lat")
        .and_then(parse_coord_value)
        .filter(|v| v.is_finite())
        .unwrap_or(fallback_lat);
    let lon = location
        .get("lng")
        .or_else(|| location.get("lon"))
        .and_then(parse_coord_value)
        .filter(|v| v.is_finite())
        .unwrap_or(fallback_lon);

    Some(StreetViewPanoResult {
        found: true,
        pano_id,
        lat,
        lon,
        source: "cbk".to_string(),
    })
}

fn find_geophoto_pano_id(value: &Value) -> Option<String> {
    match value {
        Value::Array(items) => {
            if items.len() == 2 {
                if let (Some(kind), Some(id)) = (items[0].as_i64(), items[1].as_str()) {
                    if matches!(kind, 1 | 2 | 10) && is_valid_pano_id(id) {
                        return Some(id.trim().to_string());
                    }
                }
            }
            for item in items {
                if let Some(found) = find_geophoto_pano_id(item) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn find_geophoto_coords(value: &Value) -> Option<(f64, f64)> {
    match value {
        Value::Array(items) => {
            if items.len() >= 4 && items[0].is_null() && items[1].is_null() {
                if let (Some(lat), Some(lon)) = (items[2].as_f64(), items[3].as_f64()) {
                    if (-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon) {
                        return Some((lat, lon));
                    }
                }
            }
            for item in items {
                if let Some(coords) = find_geophoto_coords(item) {
                    return Some(coords);
                }
            }
            None
        }
        _ => None,
    }
}

/// Extracts panorama metadata from Google's `GeoPhotoService.SingleImageSearch` JSONP/array payload.
pub fn parse_geophoto_response(
    body: &str,
    fallback_lat: f64,
    fallback_lon: f64,
) -> Option<StreetViewPanoResult> {
    let trimmed = body.trim();
    let start = trimmed.find('[')?;
    let end = trimmed.rfind(']')?;
    if end < start {
        return None;
    }

    let payload: Value = serde_json::from_str(&trimmed[start..=end]).ok()?;
    let pano_id = find_geophoto_pano_id(&payload)?;
    let (lat, lon) = find_geophoto_coords(&payload).unwrap_or((fallback_lat, fallback_lon));

    Some(StreetViewPanoResult {
        found: true,
        pano_id,
        lat,
        lon,
        source: "geophoto".to_string(),
    })
}

/// Resolves the nearest available Google Street View panorama within 500 m of `(lat, lon)`.
#[tauri::command]
pub async fn resolve_street_view_pano(lat: f64, lon: f64) -> Result<StreetViewPanoResult, String> {
    if !lat.is_finite()
        || !lon.is_finite()
        || !(-90.0..=90.0).contains(&lat)
        || !(-180.0..=180.0).contains(&lon)
    {
        return Err("Invalid Street View coordinates".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(STREET_VIEW_HTTP_TIMEOUT_SECS))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36")
        .build()
        .map_err(|err| err.to_string())?;

    let cbk_url = format!(
        "https://cbk0.google.com/cbk?output=json&ll={lat},{lon}&radius={STREET_VIEW_SEARCH_RADIUS_METERS}"
    );
    if let Ok(resp) = client.get(&cbk_url).send().await {
        if resp.status().is_success() {
            if let Ok(body) = resp.text().await {
                if let Some(found) = parse_cbk_json_response(&body, lat, lon) {
                    return Ok(found);
                }
            }
        }
    }

    let geophoto_url = format!(
        "https://maps.googleapis.com/maps/api/js/GeoPhotoService.SingleImageSearch?pb=!1m5!1sapiv3!5sUS!11m2!1m1!1b0!2m4!1m2!3d{lat}!4d{lon}!2d{STREET_VIEW_SEARCH_RADIUS_METERS}!3m10!2m2!1sen!2sUS!9s%2F%2Fmaps.googleapis.com!12m1!1e3!4m0"
    );
    if let Ok(resp) = client.get(&geophoto_url).send().await {
        if resp.status().is_success() {
            if let Ok(body) = resp.text().await {
                if let Some(found) = parse_geophoto_response(&body, lat, lon) {
                    return Ok(found);
                }
            }
        }
    }

    Ok(empty_pano_result(lat, lon))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_cbk_json_and_ignores_uncovered_empty_response() {
        let cbk_ok = r#"{
            "Location": {
                "panoId": "CAoSLEFGMVFpcE1234567890",
                "lat": "-7.469812",
                "lng": "110.215104"
            },
            "Data": {}
        }"#;
        let parsed = parse_cbk_json_response(cbk_ok, -7.469766, 110.214998).unwrap();
        assert_eq!(parsed.found, true);
        assert_eq!(parsed.pano_id, "CAoSLEFGMVFpcE1234567890");
        assert!((parsed.lat - (-7.469812)).abs() < 1e-6);
        assert!((parsed.lon - 110.215104).abs() < 1e-6);
        assert_eq!(parsed.source, "cbk");

        assert!(parse_cbk_json_response("{}", -7.469766, 110.214998).is_none());
    }

    #[test]
    fn parses_geophoto_jsonp_fallback_and_handles_missing_coverage() {
        let jsonp = r#"/**/_xdc_sv([[[[2,"abcdefghijklmnopqr_12"],null,[[null,null,-7.4701,110.2155]]]]])"#;
        let parsed = parse_geophoto_response(jsonp, -7.4697, 110.2149).unwrap();
        assert_eq!(parsed.found, true);
        assert_eq!(parsed.pano_id, "abcdefghijklmnopqr_12");
        assert!((parsed.lat - (-7.4701)).abs() < 1e-6);
        assert!((parsed.lon - 110.2155).abs() < 1e-6);
        assert_eq!(parsed.source, "geophoto");

        let empty_jsonp = r#"_xdc_sv([[5,"ZERO_RESULTS"]])"#;
        assert!(parse_geophoto_response(empty_jsonp, -7.4697, 110.2149).is_none());
    }

    #[tokio::test]
    async fn rejects_out_of_range_coordinates() {
        let err = resolve_street_view_pano(120.0, 110.0).await.unwrap_err();
        assert!(err.contains("Invalid"));
    }
}
