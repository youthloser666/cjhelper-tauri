/**
 * Canonical Root Cause Analysis (RCA) rule catalog management.
 * Storage uses `RCA_CATALOG_STORAGE_KEY` without modifying frozen `STORAGE_KEYS`.
 */
export const RCA_CATALOG_STORAGE_KEY = 'cjhelper_rca_catalog';

/**
 * Default RCA code applied automatically when Master query provides no RCA category.
 */
export const DEFAULT_EMPTY_MASTER_RCA = '#PD';

/**
 * Default RCA2 & RCA3 value automatically applied when RCA1 resolves to `#PD` (`Progress dispatching`).
 */
export const DEFAULT_PROGRESS_DISPATCHING_SUBRCA = 'Progress dispatching';

/**
 * Canonical RCA2 option suggestions derived from Excel `Update` & `RCA3List`.
 */
export const DEFAULT_RCA2_OPTIONS = Object.freeze([
  'Progress dispatching',
  'PLN_Issue',
  'Non_PLN_Issue',
  'FO_Cut',
  'MW',
  'VSAT',
  'Metro-E',
  'DWDM',
  'Harfware Visit',
  'Software Remote',
  'CR',
  'Consumable',
  'Non Consumable',
  'Blocking_Access',
  'Limited_Access',
  'Commcase',
  'Fire',
  'Flood',
  'Earthquake',
  'Bridge Collapse',
  'Landslide',
  'Thunder Storm',
  'Nodal_Impact',
]);

/**
 * Canonical RCA3 option suggestions derived from Excel `RCA3List` & `Update`.
 */
export const DEFAULT_RCA3_OPTIONS = Object.freeze([
  'Progress dispatching',
  'PLN Long Outage',
  'PLN Unstable',
  'PLN Payment',
  'KWH Burnt',
  'Battery',
  'Genset',
  'MCB',
  'ACPDB',
  'KWH',
  'Rectifier',
  'Solar Panel',
  'High Temp',
  'Low RSL',
  'Cable Connection',
  'Interference',
  'Congestion Link',
  'RAN',
  'MW',
  'IP',
  'New_Site',
  'Dismantled',
  'Upgrade',
  'Relocation',
  'PTI',
  'MITRATEL',
  'ABIA',
  'AVHA',
  'RECTY',
  'FXDB',
  'Fan Cisco',
  'Power Cable',
  'Jumper',
  'Connector',
  'CPRI',
  'SFP',
  'Patchcore',
  'ETH Cable',
  'Coaxial Cable',
  'Combiner',
  'UMPT',
  'UBBP',
  'RRU',
  'IDU',
  'ODU',
  'ISV3',
  'ISM8',
  'AMIA',
  'FXED',
  'FRGU',
  'Antenna',
  'Cisco',
  'ATN',
  'AHEGG',
  'ARDA',
  'AREA',
  'ARGA',
  'ASIB',
  'BBU',
  'CSCT',
  'FAN',
  'FTSE',
  'FXDD',
  'Rack Cabinet',
  'PSU',
  'Router',
  'SMU',
  'UPEU',
  'TIS',
  'ALITA',
  'DMT',
  'EBTEL',
  'IBS',
  'IFORTE',
  'JLM',
  'SOKKA',
  'LTI',
  'TBG',
  'UMT',
  'FIBERSTAR',
  'UNICOM',
  'TELKOM',
  'MTI',
  'BIT',
  'BALITOWER',
  'Nodal_Impact_Power',
  'Nodal_Impact_Transmission',
  'Nodal_Impact_Configuration',
  'Nodal_Impact_Hardware_Faulty',
  'Nodal_Impact_Stolen',
  'Nodal_Impact_Access_Issue',
  'Nodal_Impact_Project',
]);

/**
 * Default 10-category RCA catalog mirroring the operations Excel formula (`#P` through `#S`).
 */
export const DEFAULT_RCA_OPTIONS = Object.freeze([
  Object.freeze({ code: '#P', label: 'Power' }),
  Object.freeze({ code: '#T', label: 'Transmission' }),
  Object.freeze({ code: '#C', label: 'Configuration' }),
  Object.freeze({ code: '#H', label: 'Hardware' }),
  Object.freeze({ code: '#A', label: 'Access_Issue' }),
  Object.freeze({ code: '#PR', label: 'Project' }),
  Object.freeze({ code: '#F', label: 'Force_Majeure' }),
  Object.freeze({ code: '#N', label: 'Nodal_Impact' }),
  Object.freeze({ code: '#PD', label: 'Progress dispatching' }),
  Object.freeze({ code: '#S', label: 'Stolen' }),
]);

/**
 * Normalizes a label into a delimiter- and case-insensitive key for matching Master query values.
 */
export function normalizeRcaLabelKey(rawLabel) {
  return String(rawLabel ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, ' ');
}

/**
 * Normalizes an RCA code input tag (prepends `#`, uppercases, rejects spaces and `#NONE`).
 */
export function normalizeRcaCodeTag(rawCode) {
  const trimmed = String(rawCode ?? '').trim().toUpperCase();
  if (!trimmed || /\s/.test(trimmed)) return '';
  const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  if (withHash === '#NONE' || !/^#[A-Z0-9_-]{1,12}$/.test(withHash)) return '';
  return withHash;
}

function cloneDefaultCatalog() {
  return DEFAULT_RCA_OPTIONS.map((item) => ({ code: item.code, label: item.label }));
}

function sanitizeRcaCatalog(rawCatalog, { fallbackToDefault = true } = {}) {
  if (!Array.isArray(rawCatalog)) {
    return fallbackToDefault ? cloneDefaultCatalog() : [];
  }

  const seenCodes = new Set();
  const seenLabels = new Set();
  const clean = [];

  for (const item of rawCatalog) {
    const code = normalizeRcaCodeTag(item?.code);
    const label = String(item?.label ?? '').trim();
    const labelKey = normalizeRcaLabelKey(label);
    if (!code || !labelKey || seenCodes.has(code) || seenLabels.has(labelKey)) {
      continue;
    }
    seenCodes.add(code);
    seenLabels.add(labelKey);
    clean.push({ code, label });
  }

  if (clean.length === 0 && fallbackToDefault) {
    return cloneDefaultCatalog();
  }
  return clean;
}

function resolveActiveCatalog(catalog) {
  if (catalog === undefined || catalog === null) {
    return DEFAULT_RCA_OPTIONS;
  }
  return sanitizeRcaCatalog(catalog, { fallbackToDefault: false });
}

const LOOKUP_CACHE = new WeakMap();

function buildRcaLookup(catalog) {
  const target = catalog === undefined || catalog === null ? DEFAULT_RCA_OPTIONS : catalog;
  if (typeof target === 'object' && LOOKUP_CACHE.has(target)) {
    return LOOKUP_CACHE.get(target);
  }

  const entries = resolveActiveCatalog(target);
  const codeMap = new Map();
  const labelMap = new Map();

  for (const option of entries) {
    codeMap.set(option.code, option);
    labelMap.set(normalizeRcaLabelKey(option.label), option.code);
  }

  const lookup = { codeMap, labelMap };
  if (typeof target === 'object') {
    LOOKUP_CACHE.set(target, lookup);
  }
  return lookup;
}

/**
 * Loads the persisted RCA rule catalog or falls back cleanly to `DEFAULT_RCA_OPTIONS`.
 */
export function loadRcaCatalog(storageAdapter) {
  const saved = storageAdapter?.getJson?.(RCA_CATALOG_STORAGE_KEY, null);
  return sanitizeRcaCatalog(saved, { fallbackToDefault: true });
}

/**
 * Persists a validated RCA rule catalog via `storageAdapter`.
 */
export function saveRcaCatalog(storageAdapter, rules = []) {
  const clean = sanitizeRcaCatalog(rules, { fallbackToDefault: true });
  storageAdapter?.setJson?.(RCA_CATALOG_STORAGE_KEY, clean);
  return clean;
}

/**
 * Restores `DEFAULT_RCA_OPTIONS` by removing any custom stored catalog cleanly.
 */
export function resetRcaCatalog(storageAdapter) {
  storageAdapter?.remove?.(RCA_CATALOG_STORAGE_KEY);
  return cloneDefaultCatalog();
}

/**
 * Adds or updates an RCA `{ code, label }` rule cleanly with duplicate/empty validation.
 */
export function upsertRcaRule(catalog = DEFAULT_RCA_OPTIONS, { code = '', label = '', originalCode = '' } = {}) {
  const cleanLabel = String(label ?? '').trim();
  if (!cleanLabel) {
    return { ok: false, error: 'Nama / Label RCA wajib diisi.' };
  }

  const cleanCode = normalizeRcaCodeTag(code);
  if (!cleanCode) {
    return { ok: false, error: 'Kode RCA tidak valid (contoh: #P, #PD, tanpa spasi).' };
  }

  const baseList = sanitizeRcaCatalog(catalog, { fallbackToDefault: true });
  const editKey = originalCode ? normalizeRcaCodeTag(originalCode) : '';
  const targetLabelKey = normalizeRcaLabelKey(cleanLabel);

  for (const existing of baseList) {
    if (editKey && existing.code === editKey) continue;
    if (existing.code === cleanCode) {
      return { ok: false, error: `Kode RCA ${cleanCode} sudah terdaftar.` };
    }
    if (normalizeRcaLabelKey(existing.label) === targetLabelKey) {
      return { ok: false, error: `Label RCA "${cleanLabel}" sudah digunakan.` };
    }
  }

  const nextRule = { code: cleanCode, label: cleanLabel };
  const nextCatalog = [...baseList];
  const editIndex = editKey ? nextCatalog.findIndex((item) => item.code === editKey) : -1;

  if (editIndex >= 0) {
    nextCatalog[editIndex] = nextRule;
  } else {
    nextCatalog.push(nextRule);
  }

  return { ok: true, catalog: nextCatalog, rule: nextRule };
}

/**
 * Removes an RCA rule matching `code` from the provided catalog list.
 */
export function removeRcaRule(catalog = DEFAULT_RCA_OPTIONS, code = '') {
  const targetCode = normalizeRcaCodeTag(code);
  const baseList = sanitizeRcaCatalog(catalog, { fallbackToDefault: true });
  if (!targetCode) return baseList;
  return baseList.filter((item) => item.code !== targetCode);
}

/**
 * Normalizes a raw RCA code tag or Master `RCA1` / `RCA Category` label against the active catalog.
 * Returns canonical `#CODE` or `''` when invalid or unmatched.
 */
export function normalizeRcaCode(rawCode, catalog = DEFAULT_RCA_OPTIONS) {
  const trimmed = String(rawCode ?? '').trim().toUpperCase();
  if (!trimmed) return '';

  const { codeMap, labelMap } = buildRcaLookup(catalog);
  if (codeMap.has(trimmed)) return trimmed;

  const prefixMatch = trimmed.match(/^(#[A-Z0-9_-]{1,12})(?=$|[\s\-:])/);
  if (prefixMatch && codeMap.has(prefixMatch[1])) {
    return prefixMatch[1];
  }

  const normalizedLabel = normalizeRcaLabelKey(trimmed);
  return labelMap.get(normalizedLabel) || '';
}

/**
 * Returns the canonical `{ code, label }` rule for `rawCode` in the active catalog, or `null`.
 */
export function getRcaOptionByCode(rawCode, catalog = DEFAULT_RCA_OPTIONS) {
  const normalized = normalizeRcaCode(rawCode, catalog);
  if (!normalized) return null;
  const { codeMap } = buildRcaLookup(catalog);
  return codeMap.get(normalized) || null;
}

/**
 * Extracts a normalized default RCA code from Master status query fields (`rca`, `rca1`, `rca_category`).
 */
export function resolveMasterRcaCode(site, catalog = DEFAULT_RCA_OPTIONS) {
  return normalizeRcaCode(
    site?.rawRca ?? site?.rca ?? site?.rca1 ?? site?.rca_category ?? site?.rcaCategory ?? '',
    catalog
  );
}

/**
 * Extracts normalized Master query `RCA2` or `RCA3` strings while discarding Excel null placeholders.
 */
export function extractMasterSubRcaValue(site, tier = 2) {
  const raw =
    tier === 3
      ? site?.rawRca3 ?? site?.rca3 ?? site?.rca_3 ?? ''
      : site?.rawRca2 ?? site?.rca2 ?? site?.rca_2 ?? '';
  const trimmed = String(raw ?? '').replace(/\s+/g, ' ').trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || trimmed === '-' || trimmed === '—' || trimmed === '0' || lower === 'nan' || lower === 'null') {
    return '';
  }
  return trimmed;
}
