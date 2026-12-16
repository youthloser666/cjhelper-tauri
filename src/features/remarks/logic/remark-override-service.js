import { isFlashReportRemarkMatch } from '../../flash-report/logic/flash-master-parser.js';
import {
  classifyRemarkClarity,
  matchesRemarkClarityFilter,
} from '../../messages/logic/remark-clarity.js';
import { detectRegion } from '../../../shared/utils/region-detector.js';

/**
 * Storage key for operator-authored Master Data remark overrides.
 * Kept separate from frozen `STORAGE_KEYS` legacy contract.
 */
export const REMARK_OVERRIDES_STORAGE_KEY = 'cjhelper_remark_overrides';

function normalizeSiteId(siteId) {
  return String(siteId ?? '').trim().toUpperCase();
}

function sanitizeOverrideMap(rawMap) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
    return {};
  }
  const clean = {};
  for (const [key, value] of Object.entries(rawMap)) {
    const normalizedId = normalizeSiteId(key);
    const trimmedRemark = String(value ?? '').trim();
    if (normalizedId && trimmedRemark) {
      clean[normalizedId] = trimmedRemark;
    }
  }
  return clean;
}

/**
 * Loads persisted remark overrides cleanly via the injected storageAdapter.
 */
export function loadRemarkOverrides(storageAdapter) {
  const saved = storageAdapter?.getJson?.(REMARK_OVERRIDES_STORAGE_KEY, {});
  return sanitizeOverrideMap(saved);
}

/**
 * Persists normalized remark overrides cleanly via the injected storageAdapter.
 */
export function saveRemarkOverrides(storageAdapter, overrides = {}) {
  const clean = sanitizeOverrideMap(overrides);
  storageAdapter?.setJson?.(REMARK_OVERRIDES_STORAGE_KEY, clean);
  return clean;
}

/**
 * Sets or removes a manual remark override for a specific Site ID.
 */
export function setRemarkOverride(storageAdapter, overrides = {}, siteId, rawRemark) {
  const normalizedId = normalizeSiteId(siteId);
  if (!normalizedId) return sanitizeOverrideMap(overrides);

  const nextOverrides = sanitizeOverrideMap(overrides);
  const trimmedRemark = String(rawRemark ?? '').trim();
  if (trimmedRemark) {
    nextOverrides[normalizedId] = trimmedRemark;
  } else {
    delete nextOverrides[normalizedId];
  }

  return saveRemarkOverrides(storageAdapter, nextOverrides);
}

/**
 * Removes a single Site ID override (reverting to the original Master Data remark).
 */
export function clearRemarkOverride(storageAdapter, overrides = {}, siteId) {
  const normalizedId = normalizeSiteId(siteId);
  const nextOverrides = sanitizeOverrideMap(overrides);
  if (normalizedId) {
    delete nextOverrides[normalizedId];
  }
  return saveRemarkOverrides(storageAdapter, nextOverrides);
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
  const clean = sanitizeOverrideMap(overrides);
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
  for (const [siteId, remarkText] of Object.entries(clean)) {
    if (activeDownIds.has(siteId)) {
      pruned[siteId] = remarkText;
    } else {
      changed = true;
    }
  }

  if (changed && storageAdapter) {
    saveRemarkOverrides(storageAdapter, pruned);
  }
  return pruned;
}

/**
 * Applies active remark overrides onto Master status entries cleanly, preserving `rawRemark`
 * so operators can revert individual rows back to the original pasted Master value.
 */
export function applyRemarkOverridesToStatuses(rawStatuses = [], overrides = {}) {
  if (!Array.isArray(rawStatuses)) return [];
  const cleanOverrides = sanitizeOverrideMap(overrides);

  return rawStatuses.map((site) => {
    const siteId = normalizeSiteId(site?.new_site ?? site?.site_id ?? '');
    const originalRemark = Object.hasOwn(site || {}, 'rawRemark')
      ? String(site.rawRemark ?? '')
      : String(site?.remark ?? '');
    const status = String(site?.status ?? '').trim().toUpperCase();
    const hasOverride = status === 'DOWN' && siteId && Object.hasOwn(cleanOverrides, siteId);

    return {
      ...site,
      rawRemark: originalRemark,
      remark: hasOverride ? cleanOverrides[siteId] : originalRemark,
    };
  });
}

/**
 * Synchronizes remark overrides onto active `flashMasterData` rows and refreshes `matchesFilter`.
 */
export function applyRemarkOverridesToFlashRows(flashRows = [], overrides = {}) {
  if (!Array.isArray(flashRows)) return [];
  const cleanOverrides = sanitizeOverrideMap(overrides);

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
 * Returns active DOWN entries enriched with clarity flags and filtered by region, clarity pill, and search.
 */
export function filterRemarkEntries(
  statuses = [],
  { search = '', clarity = 'all', regionFilter = 'ALL', overrides = {} } = {}
) {
  if (!Array.isArray(statuses)) return [];
  const cleanOverrides = sanitizeOverrideMap(overrides);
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
      const effectiveRemark = String(site?.remark ?? '');
      const clarityState = classifyRemarkClarity(effectiveRemark);

      return {
        ...site,
        new_site: siteId,
        rawRemark,
        remark: effectiveRemark,
        clarity: clarityState,
        isOverridden: Boolean(siteId && Object.hasOwn(cleanOverrides, siteId)),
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
        entry.remark,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
}

/**
 * Formats populated entries strictly as `<NEW_SITE> <REMARK>` (single space, no header row).
 */
export function formatRemarksCopyOutput(entries = [], { includeEmpty = false } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return '';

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

    seenSiteIds.add(siteId);
    lines.push(sanitizedRemark ? `${siteId} ${sanitizedRemark}` : siteId);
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
