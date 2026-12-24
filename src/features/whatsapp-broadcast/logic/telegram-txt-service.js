/**
 * Storage key for Telegram Broadcast TXT folder watcher settings and last-processed signature.
 * Kept separate from frozen `STORAGE_KEYS` legacy contract.
 */
export const TELEGRAM_TXT_CONFIG_KEY = 'cjhelper_telegram_txt_config';

export const DEFAULT_LINK_DOWN_MARKER =
  '*UPDATE RING POTENSI ISOLATED*|*UPDATE LINK DOWN*|*LINK DOWN*|UPDATE RING POTENSI ISOLATED|UPDATE LINK DOWN|LINK DOWN';

const LEGACY_011_DEFAULT_MARKER =
  '*UPDATE LINK DOWN*|*LINK DOWN*|UPDATE LINK DOWN|LINK DOWN';

const REGION_TOKEN_MAP = Object.freeze({
  CJN: '-cjn-',
  CJS: '-cjs-',
  COMPILED: '-compiled-',
});

const DEFAULT_CONFIG = Object.freeze({
  enabled: false,
  folderPath: '',
  linkDownMarker: DEFAULT_LINK_DOWN_MARKER,
  lastProcessedSignature: '',
});

const DEFAULT_DELAY = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Resolves the filename region substring token (`-cjn-`, `-cjs-`, `-compiled-`) for Broadcast sync.
 */
export function resolveTelegramTxtRegionToken(region = 'CJN') {
  const normalized = String(region ?? '').trim().toUpperCase();
  return REGION_TOKEN_MAP[normalized] || '';
}

function normalizeMarkerConfigValue(rawMarker) {
  const trimmed = String(rawMarker ?? '').trim();
  if (!trimmed || trimmed === LEGACY_011_DEFAULT_MARKER) {
    return DEFAULT_LINK_DOWN_MARKER;
  }
  return trimmed;
}

/**
 * Loads persisted Telegram TXT watch settings cleanly with safe defaults and auto-upgrade from 011 defaults.
 */
export function loadTelegramTxtConfig(storageAdapter) {
  const saved = storageAdapter?.getJson?.(TELEGRAM_TXT_CONFIG_KEY, null);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    return { ...DEFAULT_CONFIG };
  }
  return {
    enabled: Boolean(saved.enabled),
    folderPath: String(saved.folderPath ?? '').trim(),
    linkDownMarker: normalizeMarkerConfigValue(saved.linkDownMarker),
    lastProcessedSignature: String(saved.lastProcessedSignature ?? '').trim(),
  };
}

/**
 * Merges and persists partial Telegram TXT watch settings cleanly.
 */
export function saveTelegramTxtConfig(storageAdapter, partialConfig = {}) {
  const current = loadTelegramTxtConfig(storageAdapter);
  const next = {
    enabled:
      partialConfig.enabled !== undefined ? Boolean(partialConfig.enabled) : current.enabled,
    folderPath:
      partialConfig.folderPath !== undefined
        ? String(partialConfig.folderPath ?? '').trim()
        : current.folderPath,
    linkDownMarker:
      partialConfig.linkDownMarker !== undefined
        ? normalizeMarkerConfigValue(partialConfig.linkDownMarker)
        : current.linkDownMarker,
    lastProcessedSignature:
      partialConfig.lastProcessedSignature !== undefined
        ? String(partialConfig.lastProcessedSignature ?? '').trim()
        : current.lastProcessedSignature,
  };
  storageAdapter?.setJson?.(TELEGRAM_TXT_CONFIG_KEY, next);
  return next;
}

/**
 * Builds a deterministic snapshot signature for a scanned `.txt` payload to prevent duplicate imports.
 */
export function buildTelegramTxtSignature(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const path = String(payload.file_path ?? '').trim();
  const modifiedMs = Number(payload.modified_ms ?? 0) || 0;
  const sizeBytes = Number(payload.size_bytes ?? 0) || 0;
  if (!path) return '';
  return `${path}|${modifiedMs}|${sizeBytes}`;
}

/**
 * Evaluates whether an incoming `.txt` payload contains unseen text ready for import.
 */
export function shouldProcessTelegramTxt(payload, config = {}) {
  const content = String(payload?.content ?? '').trim();
  if (!content) return false;
  const signature = buildTelegramTxtSignature(payload);
  if (!signature) return false;
  return signature !== String(config?.lastProcessedSignature ?? '').trim();
}

function normalizeMarkerTokens(markerPattern) {
  const source = String(markerPattern ?? DEFAULT_LINK_DOWN_MARKER);
  const tokens = source
    .split('|')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  return tokens.length > 0 ? tokens : DEFAULT_LINK_DOWN_MARKER.split('|').map((t) => t.toLowerCase());
}

function isDividerLine(line) {
  return /^[-=_*~\s]{3,}$/.test(String(line ?? '').trim());
}

function lineMatchesLinkDownMarker(line, markerTokens) {
  const cleanedLine = String(line ?? '').trim();
  if (!cleanedLine) return false;
  const lower = cleanedLine.toLowerCase();
  const stripped = lower.replace(/^[*_#\s-]+/, '').trim();

  return markerTokens.some((token) => {
    const cleanToken = token.replace(/^[*_#\s-]+/, '').trim();
    return (
      lower.startsWith(token) ||
      (cleanToken && (stripped.startsWith(cleanToken) || lower.includes(token)))
    );
  });
}

function stripTrailingBlankOrDividerLines(lines) {
  const copy = [...lines];
  while (copy.length > 0 && (!copy[copy.length - 1].trim() || isDividerLine(copy[copy.length - 1]))) {
    copy.pop();
  }
  return copy;
}

/**
 * Splits a retrieved broadcast `.txt` document into Part 1 (`List Site Down`) and Part 2 (`Update Link Down`)
 * using configurable pipe-separated heading markers while trimming trailing horizontal dividers.
 */
export function splitTelegramBroadcastMessages(rawText = '', markerPattern = DEFAULT_LINK_DOWN_MARKER) {
  const normalized = String(rawText ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  if (!normalized) {
    return {
      siteDownMessage: '',
      linkDownMessage: '',
      hasSplit: false,
      matchedMarker: '',
    };
  }

  const lines = normalized.split('\n');
  const markerTokens = normalizeMarkerTokens(markerPattern);
  const splitIndex = lines.findIndex((line, idx) => {
    if (idx === 0) return false;
    return lineMatchesLinkDownMarker(line, markerTokens);
  });

  if (splitIndex < 0) {
    const cleanSingle = stripTrailingBlankOrDividerLines(lines).join('\n').trim();
    return {
      siteDownMessage: cleanSingle,
      linkDownMessage: '',
      hasSplit: false,
      matchedMarker: '',
    };
  }

  const part1Lines = stripTrailingBlankOrDividerLines(lines.slice(0, splitIndex));
  const part2Lines = stripTrailingBlankOrDividerLines(lines.slice(splitIndex));
  const siteDownMessage = part1Lines.join('\n').trim();
  const linkDownMessage = part2Lines.join('\n').trim();

  return {
    siteDownMessage,
    linkDownMessage,
    hasSplit: Boolean(linkDownMessage),
    matchedMarker: lines[splitIndex].trim(),
  };
}

/**
 * Builds the ordered list of messages to send for each target WhatsApp group:
 * Message 1 (Site Down) first, then Message 2 (Update Link Down).
 */
export function buildSequentialBroadcastQueue({ siteDownMessage = '', linkDownMessage = '' } = {}) {
  return [String(siteDownMessage ?? '').trim(), String(linkDownMessage ?? '').trim()].filter(Boolean);
}

/**
 * Dispatches messages for a single target WhatsApp group strictly in sequential order
 * (List Site Down first, brief delay, then Update Link Down).
 */
export async function dispatchSequentialGroupBroadcast({
  group,
  messages = [],
  sendWhatsApp,
  delayFn = DEFAULT_DELAY,
  messagePauseMs = 1200,
} = {}) {
  const queue = Array.isArray(messages) ? messages.map((m) => String(m ?? '').trim()).filter(Boolean) : [];
  if (!group?.group_id || queue.length === 0 || typeof sendWhatsApp !== 'function') {
    return { sentCount: 0, totalMessages: queue.length };
  }

  let allSucceeded = true;
  for (let i = 0; i < queue.length; i += 1) {
    const response = await sendWhatsApp({
      targets: [{ group_id: group.group_id, message: queue[i] }],
      delay_ms: 1500,
    });
    if (!response?.success) {
      allSucceeded = false;
    }
    if (i < queue.length - 1 && messagePauseMs > 0) {
      await delayFn(messagePauseMs);
    }
  }

  return {
    sentCount: allSucceeded ? 1 : 0,
    totalMessages: queue.length,
  };
}
