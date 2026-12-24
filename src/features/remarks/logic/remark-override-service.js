import { isFlashReportRemarkMatch } from '../../flash-report/logic/flash-master-parser.js';
import {
  classifyRemarkClarity,
  matchesRemarkClarityFilter,
} from '../../messages/logic/remark-clarity.js';
import { detectRegion } from '../../../shared/utils/region-detector.js';
import { formatHideTimestamp } from '../../../shared/utils/date-time.js';
import {
  DEFAULT_EMPTY_MASTER_RCA,
  DEFAULT_RCA_OPTIONS,
  RCA_CATALOG_STORAGE_KEY,
  getRcaOptionByCode,
  loadRcaCatalog,
  normalizeRcaCode,
  normalizeRcaCodeTag,
  removeRcaRule,
  resetRcaCatalog,
  resolveMasterRcaCode,
  saveRcaCatalog,
  upsertRcaRule,
} from './rca-catalog-service.js';

/**
 * Default remark applied automatically for DOWN sites when Master Data remark is empty.
 */
export const DEFAULT_EMPTY_MASTER_REMARK = 'Follow Up Team';

/**
 * Storage key for operator-authored Master Data remark overrides.
 * Kept separate from frozen `STORAGE_KEYS` legacy contract.
 */
export const REMARK_OVERRIDES_STORAGE_KEY = 'cjhelper_remark_overrides';

/**
 * Storage key for operator-selected RCA category overrides per DOWN Site ID.
 * Kept separate from frozen `STORAGE_KEYS` legacy contract.
 */
export const RCA_OVERRIDES_STORAGE_KEY = 'cjhelper_rca_overrides';

/**
 * Re-exported canonical RCA catalog APIs for single-entry imports cleanly.
 */
export const RCA_OPTIONS = DEFAULT_RCA_OPTIONS;
export {
  DEFAULT_EMPTY_MASTER_RCA,
  DEFAULT_RCA_OPTIONS,
  RCA_CATALOG_STORAGE_KEY,
  getRcaOptionByCode,
  loadRcaCatalog,
  normalizeRcaCode,
  normalizeRcaCodeTag,
  removeRcaRule,
  resetRcaCatalog,
  resolveMasterRcaCode,
  saveRcaCatalog,
  upsertRcaRule,
};

/**
 * Resolves the baseline remark for a Master row: uses `'Follow Up Team'` whenever raw remark is empty.
 */
export function resolveDefaultMasterRemark(rawRemark) {
  const normalized = normalizeRemarkValue(rawRemark);
  return classifyRemarkClarity(normalized) === 'empty'
    ? DEFAULT_EMPTY_MASTER_REMARK
    : normalized;
}

const RCA_CLEAR_SENTINEL = 'NONE';

function normalizeSiteId(siteId) {
  return String(siteId ?? '').trim().toUpperCase();
}

function compareOptionalTextAsc(first, second) {
  const left = String(first ?? '').trim();
  const right = String(second ?? '').trim();
  if (!left && !right) return 0;
  if (!left) return 1;
  if (!right) return -1;
  return left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true });
}

function compareRemarkEntries(first, second) {
  return (
    compareOptionalTextAsc(first?.rts, second?.rts) ||
    compareOptionalTextAsc(first?.cluster, second?.cluster) ||
    compareOptionalTextAsc(first?.new_site, second?.new_site)
  );
}

function normalizeRemarkValue(rawRemark) {
  return String(rawRemark ?? '').trim();
}

function createRcaOverrideNormalizer(catalog = DEFAULT_RCA_OPTIONS) {
  return (rawValue) => {
    const trimmed = String(rawValue ?? '').trim().toUpperCase();
    if (trimmed === RCA_CLEAR_SENTINEL) return RCA_CLEAR_SENTINEL;
    return normalizeRcaCode(rawValue, catalog);
  };
}

function sanitizeSiteMap(rawMap, normalizeValue) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
    return {};
  }
  const clean = {};
  for (const [key, value] of Object.entries(rawMap)) {
    const normalizedId = normalizeSiteId(key);
    const normalizedVal = normalizeValue(value);
    if (normalizedId && normalizedVal) {
      clean[normalizedId] = normalizedVal;
    }
  }
  return clean;
}

function loadSiteMap(storageAdapter, storageKey, normalizeValue) {
  const saved = storageAdapter?.getJson?.(storageKey, {});
  return sanitizeSiteMap(saved, normalizeValue);
}

function saveSiteMap(storageAdapter, storageKey, rawMap, normalizeValue) {
  const clean = sanitizeSiteMap(rawMap, normalizeValue);
  storageAdapter?.setJson?.(storageKey, clean);
  return clean;
}

function setSiteMapValue(storageAdapter, storageKey, rawMap, siteId, rawValue, normalizeValue) {
  const normalizedId = normalizeSiteId(siteId);
  if (!normalizedId) return sanitizeSiteMap(rawMap, normalizeValue);

  const nextMap = sanitizeSiteMap(rawMap, normalizeValue);
  const normalizedVal = normalizeValue(rawValue);
  if (normalizedVal) {
    nextMap[normalizedId] = normalizedVal;
  } else {
    delete nextMap[normalizedId];
  }

  return saveSiteMap(storageAdapter, storageKey, nextMap, normalizeValue);
}

function clearSiteMapKey(storageAdapter, storageKey, rawMap, siteId, normalizeValue) {
  const normalizedId = normalizeSiteId(siteId);
  const nextMap = sanitizeSiteMap(rawMap, normalizeValue);
  if (normalizedId) {
    delete nextMap[normalizedId];
  }
  return saveSiteMap(storageAdapter, storageKey, nextMap, normalizeValue);
}

function pruneRecoveredSiteMap(rawStatuses, rawMap, storageAdapter, storageKey, normalizeValue) {
  const clean = sanitizeSiteMap(rawMap, normalizeValue);
  if (!Array.isArray(rawStatuses) || rawStatuses.length === 0) {
    return clean;
  }

  const activeDownIds = new Set();
  for (const row of rawStatuses) {
    const status = String(row?.status ?? '').trim().toUpperCase();
    if (status === 'DOWN') {
      const siteId = normalizeSiteId(row?.new_site ?? row?.site_id ?? '');
      if (siteId) activeDownIds.add(siteId);
    }
  }

  const pruned = {};
  let changed = false;
  for (const [siteId, val] of Object.entries(clean)) {
    if (activeDownIds.has(siteId)) {
      pruned[siteId] = val;
    } else {
      changed = true;
    }
  }

  if (changed && storageAdapter) {
    saveSiteMap(storageAdapter, storageKey, pruned, normalizeValue);
  }
  return pruned;
}

/**
 * Loads persisted remark overrides cleanly via the injected storageAdapter.
 */
export function loadRemarkOverrides(storageAdapter) {
  return loadSiteMap(storageAdapter, REMARK_OVERRIDES_STORAGE_KEY, normalizeRemarkValue);
}

/**
 * Persists normalized remark overrides cleanly via the injected storageAdapter.
 */
export function saveRemarkOverrides(storageAdapter, overrides = {}) {
  return saveSiteMap(storageAdapter, REMARK_OVERRIDES_STORAGE_KEY, overrides, normalizeRemarkValue);
}

/**
 * Sets or removes a manual remark override for a specific Site ID.
 */
export function setRemarkOverride(storageAdapter, overrides = {}, siteId, rawRemark) {
  return setSiteMapValue(
    storageAdapter,
    REMARK_OVERRIDES_STORAGE_KEY,
    overrides,
    siteId,
    rawRemark,
    normalizeRemarkValue
  );
}

/**
 * Removes a single Site ID override (reverting to the original Master Data remark).
 */
export function clearRemarkOverride(storageAdapter, overrides = {}, siteId) {
  return clearSiteMapKey(
    storageAdapter,
    REMARK_OVERRIDES_STORAGE_KEY,
    overrides,
    siteId,
    normalizeRemarkValue
  );
}

/**
 * Clears all stored remark overrides cleanly.
 */
export function clearAllRemarkOverrides(storageAdapter) {
  return saveRemarkOverrides(storageAdapter, {});
}

/**
 * Removes stored overrides for sites that have recovered (no longer DOWN) when Master data is loaded.
 * Skips pruning when `rawStatuses` is empty so pre-load overrides survive startup before paste.
 */
export function pruneRecoveredRemarkOverrides(rawStatuses = [], overrides = {}, storageAdapter = null) {
  return pruneRecoveredSiteMap(
    rawStatuses,
    overrides,
    storageAdapter,
    REMARK_OVERRIDES_STORAGE_KEY,
    normalizeRemarkValue
  );
}

/**
 * Loads persisted RCA assignments cleanly via the injected storageAdapter and active catalog.
 */
export function loadRcaOverrides(storageAdapter, catalog = DEFAULT_RCA_OPTIONS) {
  return loadSiteMap(storageAdapter, RCA_OVERRIDES_STORAGE_KEY, createRcaOverrideNormalizer(catalog));
}

/**
 * Persists normalized RCA assignments cleanly via the injected storageAdapter and active catalog.
 */
export function saveRcaOverrides(storageAdapter, rcaOverrides = {}, catalog = DEFAULT_RCA_OPTIONS) {
  return saveSiteMap(
    storageAdapter,
    RCA_OVERRIDES_STORAGE_KEY,
    rcaOverrides,
    createRcaOverrideNormalizer(catalog)
  );
}

/**
 * Sets or clears a validated RCA category code override for a specific Site ID.
 * When `rawRcaCode` is populated from Master data and the user chooses empty (`No RCA`),
 * stores a `'NONE'` sentinel so explicit clearing persists until reverted.
 */
export function setRcaOverride(
  storageAdapter,
  rcaOverrides = {},
  siteId,
  rawCode,
  { rawRcaCode = '', rcaCatalog = DEFAULT_RCA_OPTIONS } = {}
) {
  const normalizedMaster = normalizeRcaCode(rawRcaCode, rcaCatalog);
  const nextCode = normalizeRcaCode(rawCode, rcaCatalog);
  const targetValue = nextCode === normalizedMaster ? '' : nextCode || (normalizedMaster ? RCA_CLEAR_SENTINEL : '');

  return setSiteMapValue(
    storageAdapter,
    RCA_OVERRIDES_STORAGE_KEY,
    rcaOverrides,
    siteId,
    targetValue,
    createRcaOverrideNormalizer(rcaCatalog)
  );
}

/**
 * Removes a single Site ID RCA selection cleanly.
 */
export function clearRcaOverride(storageAdapter, rcaOverrides = {}, siteId, catalog = DEFAULT_RCA_OPTIONS) {
  return clearSiteMapKey(
    storageAdapter,
    RCA_OVERRIDES_STORAGE_KEY,
    rcaOverrides,
    siteId,
    createRcaOverrideNormalizer(catalog)
  );
}

/**
 * Clears all stored RCA assignments cleanly.
 */
export function clearAllRcaOverrides(storageAdapter) {
  return saveRcaOverrides(storageAdapter, {}, DEFAULT_RCA_OPTIONS);
}

/**
 * Removes stored RCA assignments for sites that have recovered (no longer DOWN) when Master data is loaded.
 */
export function pruneRecoveredRcaOverrides(
  rawStatuses = [],
  rcaOverrides = {},
  storageAdapter = null,
  catalog = DEFAULT_RCA_OPTIONS
) {
  return pruneRecoveredSiteMap(
    rawStatuses,
    rcaOverrides,
    storageAdapter,
    RCA_OVERRIDES_STORAGE_KEY,
    createRcaOverrideNormalizer(catalog)
  );
}

function resolveEffectiveRcaState(site, cleanRcaOverrides, catalog = DEFAULT_RCA_OPTIONS) {
  const siteId = normalizeSiteId(site?.new_site ?? site?.site_id ?? '');
  const masterRcaCode = resolveMasterRcaCode(site, catalog);
  const rawRcaCode =
    masterRcaCode || getRcaOptionByCode(DEFAULT_EMPTY_MASTER_RCA, catalog)?.code || '';
  const hasExplicitOverride = Boolean(siteId && Object.hasOwn(cleanRcaOverrides, siteId));
  const overrideValue = hasExplicitOverride ? cleanRcaOverrides[siteId] : '';
  const hasExplicitEntryCode = Boolean(site && Object.hasOwn(site, 'rcaCode'));
  const entryCode = hasExplicitEntryCode ? normalizeRcaCode(site.rcaCode, catalog) : '';

  let rcaCode = rawRcaCode;
  if (hasExplicitOverride) {
    rcaCode = overrideValue === RCA_CLEAR_SENTINEL ? '' : overrideValue;
  } else if (hasExplicitEntryCode) {
    rcaCode = entryCode;
  }

  return {
    rawRcaCode,
    rcaCode,
    rcaLabel: getRcaOptionByCode(rcaCode, catalog)?.label || '',
    hasRcaOverride: Boolean(hasExplicitOverride && rcaCode !== rawRcaCode),
  };
}

/**
 * Applies active remark overrides onto Master status entries cleanly, preserving `rawRemark`
 * so operators can revert individual rows back to the original baseline, and filling empty
 * Master DOWN remarks with `'Follow Up Team'`.
 */
export function applyRemarkOverridesToStatuses(rawStatuses = [], overrides = {}) {
  if (!Array.isArray(rawStatuses)) return [];
  const cleanOverrides = sanitizeSiteMap(overrides, normalizeRemarkValue);

  return rawStatuses.map((site) => {
    const siteId = normalizeSiteId(site?.new_site ?? site?.site_id ?? '');
    const originalRemark = Object.hasOwn(site || {}, 'rawRemark')
      ? String(site.rawRemark ?? '')
      : String(site?.remark ?? '');
    const status = String(site?.status ?? '').trim().toUpperCase();
    const isDown = status === 'DOWN';
    const hasOverride = isDown && siteId && Object.hasOwn(cleanOverrides, siteId);
    const defaultRemark = isDown ? resolveDefaultMasterRemark(originalRemark) : originalRemark;

    return {
      ...site,
      rawRemark: originalRemark,
      remark: hasOverride ? cleanOverrides[siteId] : defaultRemark,
    };
  });
}

/**
 * Synchronizes remark overrides onto active `flashMasterData` rows and refreshes `matchesFilter`.
 */
export function applyRemarkOverridesToFlashRows(flashRows = [], overrides = {}) {
  if (!Array.isArray(flashRows)) return [];
  const cleanOverrides = sanitizeSiteMap(overrides, normalizeRemarkValue);

  return flashRows.map((row) => {
    const siteId = normalizeSiteId(row?.siteId ?? row?.new_site ?? '');
    const originalRemark = Object.hasOwn(row || {}, 'rawRemark')
      ? String(row.rawRemark ?? '')
      : String(row?.remark ?? '');
    const hasOverride = siteId && Object.hasOwn(cleanOverrides, siteId);
    const effectiveRemark = hasOverride ? cleanOverrides[siteId] : originalRemark;

    return {
      ...row,
      rawRemark: originalRemark,
      remark: effectiveRemark,
      matchesFilter: isFlashReportRemarkMatch(effectiveRemark),
    };
  });
}

/**
 * Returns active DOWN entries enriched with clarity flags + RCA metadata and filtered by region, clarity pill, and search.
 */
export function filterRemarkEntries(
  statuses = [],
  {
    search = '',
    clarity = 'all',
    regionFilter = 'ALL',
    overrides = {},
    rcaOverrides = {},
    rcaCatalog = DEFAULT_RCA_OPTIONS,
  } = {}
) {
  if (!Array.isArray(statuses)) return [];
  const cleanOverrides = sanitizeSiteMap(overrides, normalizeRemarkValue);
  const cleanRcaOverrides = sanitizeSiteMap(
    rcaOverrides,
    createRcaOverrideNormalizer(rcaCatalog)
  );
  const query = String(search ?? '').trim().toLowerCase();
  const normalizedRegion = String(regionFilter ?? 'ALL').trim().toUpperCase();

  return statuses
    .filter((site) => String(site?.status ?? '').trim().toUpperCase() === 'DOWN')
    .filter((site) => {
      if (!normalizedRegion || normalizedRegion === 'ALL') return true;
      return detectRegion(site) === normalizedRegion;
    })
    .map((site) => {
      const siteId = normalizeSiteId(site?.new_site ?? site?.site_id ?? '');
      const rawRemark = Object.hasOwn(site || {}, 'rawRemark')
        ? String(site.rawRemark ?? '')
        : String(site?.remark ?? '');
      const defaultRemark = resolveDefaultMasterRemark(rawRemark);
      const hasRemarkOverride = Boolean(siteId && Object.hasOwn(cleanOverrides, siteId));
      const rawEffective = String(site?.remark ?? '');
      const effectiveRemark =
        !hasRemarkOverride && classifyRemarkClarity(rawEffective) === 'empty'
          ? defaultRemark
          : rawEffective;
      const clarityState = classifyRemarkClarity(effectiveRemark);
      const { rawRcaCode, rcaCode, rcaLabel, hasRcaOverride } = resolveEffectiveRcaState(
        site,
        cleanRcaOverrides,
        rcaCatalog
      );

      return {
        ...site,
        new_site: siteId,
        rawRemark,
        defaultRemark,
        remark: effectiveRemark,
        clarity: clarityState,
        rawRcaCode,
        rcaCode,
        rcaLabel,
        hasRemarkOverride,
        hasRcaOverride,
        isOverridden: hasRemarkOverride || hasRcaOverride,
      };
    })
    .filter((entry) => matchesRemarkClarityFilter(entry.remark, clarity))
    .filter((entry) => {
      if (!query) return true;
      const haystack = [
        entry.new_site,
        entry.site_name,
        entry.cluster,
        entry.impact,
        entry.rts,
        entry.pic,
        entry.rcaCode,
        entry.rcaLabel,
        entry.remark,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    })
    .sort(compareRemarkEntries);
}

/**
 * Formats a per-row Telegram/bot mute command strictly as `HIDE <NEW_SITE> <YYYY-M-D HH:mm:ss>`.
 */
export function formatHideSiteCommand(entry = {}) {
  const siteId = normalizeSiteId(entry?.new_site ?? entry?.site_id ?? '');
  const formattedTime = formatHideTimestamp(entry?.start_time, entry?.start_timestamp);
  if (!siteId || !formattedTime) {
    return '';
  }
  return `HIDE ${siteId} ${formattedTime}`;
}

/**
 * Formats populated entries for Telegram strictly as `<NEW_SITE> <RCA_CODE> <REMARK>`,
 * omitting the RCA token cleanly when unselected (`<NEW_SITE> <REMARK>`).
 */
export function formatRemarksCopyOutput(
  entries = [],
  { includeEmpty = false, rcaOverrides = {}, rcaCatalog = DEFAULT_RCA_OPTIONS } = {}
) {
  if (!Array.isArray(entries) || entries.length === 0) return '';

  const cleanRcaOverrides = sanitizeSiteMap(
    rcaOverrides,
    createRcaOverrideNormalizer(rcaCatalog)
  );
  const seenSiteIds = new Set();
  const lines = [];

  for (const entry of entries) {
    const siteId = normalizeSiteId(entry?.new_site ?? entry?.site_id ?? '');
    if (!siteId || seenSiteIds.has(siteId)) continue;

    const sanitizedRemark = String(entry?.remark ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!includeEmpty && classifyRemarkClarity(sanitizedRemark) === 'empty') {
      continue;
    }

    const { rcaCode } = resolveEffectiveRcaState(entry, cleanRcaOverrides, rcaCatalog);
    seenSiteIds.add(siteId);
    lines.push([siteId, rcaCode, sanitizedRemark].filter(Boolean).join(' '));
  }

  return lines.join('\n');
}

/**
 * Resolves status rows for Broadcast generation by preferring synchronized `statusData`
 * (or fetching raw rows only as fallback) and always applying active local remark overrides.
 */
export async function resolveBroadcastStatuses({
  statusData = [],
  storageAdapter = null,
  fetchRawStatuses = null,
} = {}) {
  let baseStatuses = Array.isArray(statusData) ? statusData : [];
  if (baseStatuses.length === 0 && typeof fetchRawStatuses === 'function') {
    const fetched = await fetchRawStatuses();
    baseStatuses = Array.isArray(fetched) ? fetched : [];
  }

  const activeOverrides = loadRemarkOverrides(storageAdapter);
  return applyRemarkOverridesToStatuses(baseStatuses, activeOverrides);
}
