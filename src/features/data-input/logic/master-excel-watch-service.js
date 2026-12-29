export const MASTER_EXCEL_WATCH_CONFIG_KEY = 'cjhelper_master_excel_config';

const REGION_TOKEN_MAP = Object.freeze({
  ALL: '',
  CJN: '-cjn-',
  CJS: '-cjs-',
  COMPILED: '-compiled-',
});

const DEFAULT_CONFIG = Object.freeze({
  enabled: false,
  folderPath: '',
  region: 'ALL',
  lastProcessedSignature: '',
});

/**
 * Resolves the filename region substring token (`-cjn-`, `-cjs-`, `-compiled-`, or `''` for ALL).
 */
export function resolveMasterExcelRegionToken(region = 'ALL') {
  const normalized = String(region ?? '').trim().toUpperCase();
  return REGION_TOKEN_MAP[normalized] || '';
}

function normalizeRegion(region) {
  const normalized = String(region ?? '').trim().toUpperCase();
  return Object.hasOwn(REGION_TOKEN_MAP, normalized) ? normalized : 'ALL';
}

/**
 * Loads persisted Master Excel watch preferences cleanly without modifying frozen `STORAGE_KEYS`.
 */
export function loadMasterExcelConfig(storageAdapter) {
  const saved = storageAdapter?.getJson?.(MASTER_EXCEL_WATCH_CONFIG_KEY, null);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    return { ...DEFAULT_CONFIG };
  }
  return {
    enabled: Boolean(saved.enabled),
    folderPath: String(saved.folderPath ?? '').trim(),
    region: normalizeRegion(saved.region),
    lastProcessedSignature: String(saved.lastProcessedSignature ?? '').trim(),
  };
}

/**
 * Merges and persists partial Master Excel watch preferences cleanly.
 */
export function saveMasterExcelConfig(storageAdapter, partialConfig = {}) {
  const current = loadMasterExcelConfig(storageAdapter);
  const next = {
    enabled:
      partialConfig.enabled !== undefined ? Boolean(partialConfig.enabled) : current.enabled,
    folderPath:
      partialConfig.folderPath !== undefined
        ? String(partialConfig.folderPath ?? '').trim()
        : current.folderPath,
    region:
      partialConfig.region !== undefined ? normalizeRegion(partialConfig.region) : current.region,
    lastProcessedSignature:
      partialConfig.lastProcessedSignature !== undefined
        ? String(partialConfig.lastProcessedSignature ?? '').trim()
        : current.lastProcessedSignature,
  };
  storageAdapter?.setJson?.(MASTER_EXCEL_WATCH_CONFIG_KEY, next);
  return next;
}

/**
 * Builds a deterministic snapshot signature for an Excel file to prevent duplicate reloads.
 */
export function buildMasterExcelSignature(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const path = String(meta.file_path ?? '').trim();
  const modifiedMs = Number(meta.modified_ms ?? 0) || 0;
  const sizeBytes = Number(meta.size_bytes ?? 0) || 0;
  if (!path) return '';
  return `${path}|${modifiedMs}|${sizeBytes}`;
}

/**
 * Evaluates whether a scanned Excel metadata snapshot differs from the last imported signature.
 */
export function shouldProcessMasterExcel(meta, config = {}) {
  const signature = buildMasterExcelSignature(meta);
  if (!signature) return false;
  return signature !== String(config?.lastProcessedSignature ?? '').trim();
}

/**
 * Formats snapshot & status bar feedback when Master rows are imported from an Excel workbook.
 */
export function formatMasterExcelFeedback(loadResult, timeLabel) {
  const count = Number(loadResult?.count ?? 0);
  const fileName = String(loadResult?.file_name ?? '').trim();
  const fileSuffix = fileName ? ` (${fileName})` : '';

  if (loadResult?.status === 'UNCHANGED') {
    return {
      statusText: `Excel ${count} baris tidak berubah${fileSuffix}.`,
      snapshotText: '',
      statusPillText: `✓ ${fileName || 'Excel'} (${count})`,
    };
  }

  return {
    statusText: `Loaded ${count} baris dari Excel${fileSuffix} (${loadResult?.status || 'UPDATED'})`,
    snapshotText: `📊 Excel${fileSuffix} ✅ ${timeLabel}`,
    statusPillText: `✓ ${fileName || 'Excel'} (${count})`,
  };
}
