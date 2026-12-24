import { buildSequentialBroadcastQueue } from './telegram-txt-service.js';

function normalizeRtsKey(name) {
  return String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Parses comma/semicolon/newline-separated RTS names or arrays into unique display strings.
 */
export function parseRtsNamesInput(rawInput) {
  const parts = Array.isArray(rawInput)
    ? rawInput
    : String(rawInput ?? '').split(/[,;\n]+/);

  const seen = new Set();
  const result = [];
  for (const part of parts) {
    const cleaned = String(part ?? '').trim().replace(/\s+/g, ' ');
    const key = normalizeRtsKey(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }
  return result;
}

/**
 * Normalizes a saved WA group entry cleanly, keeping legacy records (`scope` omitted) on `'main'`.
 */
export function normalizeWaGroupRouting(group = {}) {
  const rtsNames = parseRtsNamesInput(group?.rts_names ?? group?.rtsNames ?? []);
  const requestedScope = String(group?.scope ?? '').trim().toLowerCase();
  const scope = requestedScope === 'rts' && rtsNames.length > 0 ? 'rts' : 'main';

  return {
    group_id: String(group?.group_id ?? group?.id ?? '').trim(),
    group_name: String(group?.group_name ?? group?.name ?? '').trim(),
    scope,
    rts_names: scope === 'rts' ? rtsNames : [],
  };
}

function extractRtsFromOutageLine(line) {
  const trimmed = String(line ?? '').trim();
  if (!trimmed || !trimmed.includes(' / ')) return '';
  const withoutIcon = trimmed.replace(/^[^A-Za-z0-9*]+/, '').trim();
  const segments = withoutIcon.split(' / ');
  return String(segments[0] ?? '').trim();
}

function isTopBroadcastBannerLine(trimmedLine) {
  const upper = trimmedLine.toUpperCase();
  return (
    upper.startsWith('*SITE DOWN VS POWER') ||
    upper.startsWith('*TOTAL SITEDOWN')
  );
}

function isSectionHeadingLine(trimmedLine) {
  return /^\*[^*]+\*$/.test(trimmedLine) && !isTopBroadcastBannerLine(trimmedLine);
}

function updateSectionCountHeading(headingLine, nextCount) {
  const trimmed = String(headingLine ?? '').trim();
  const match = trimmed.match(/^(\*[^:*]+:\s*)\d+(\s*\*)$/);
  if (match) {
    return `${match[1]}${nextCount}${match[2]}`;
  }
  return trimmed;
}

function isSiteDownSectionHeading(headingLine) {
  const upper = String(headingLine ?? '').toUpperCase();
  return upper.includes('SITE DOWN') && !upper.includes('CELL') && !upper.includes('LINK');
}

function updateTotalSiteDownBanner(line, nextTotal) {
  return String(line ?? '').replace(
    /^(\*TOTAL\s+SITEDOWN\s*:\s*)\d+(\s*\*)$/i,
    `$1${nextTotal}$2`
  );
}

/**
 * Collects unique sorted RTS names across active Master status data, broadcast text, and TE contacts.
 */
export function collectKnownRtsNames({
  statusData = [],
  siteDownText = '',
  linkDownText = '',
  teContacts = [],
} = {}) {
  const byKey = new Map();
  const register = (raw) => {
    const cleaned = String(raw ?? '').trim().replace(/\s+/g, ' ');
    const key = normalizeRtsKey(cleaned);
    if (!key || byKey.has(key)) return;
    byKey.set(key, cleaned);
  };

  if (Array.isArray(statusData)) {
    for (const row of statusData) {
      if (row?.rts) register(row.rts);
    }
  }

  for (const line of String(siteDownText ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('*')) continue;
    const rts = extractRtsFromOutageLine(trimmed);
    if (rts) register(rts);
  }

  for (const line of String(linkDownText ?? '').split('\n')) {
    const trimmed = line.trim();
    const match = trimmed.match(/^\*([^*:]+)\*$/);
    if (match && !match[1].toUpperCase().startsWith('UPDATE ')) {
      register(match[1]);
    }
  }

  if (Array.isArray(teContacts)) {
    for (const contact of teContacts) {
      if (contact?.rts) register(contact.rts);
    }
  }

  return Array.from(byKey.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' })
  );
}

/**
 * Filters a Part 1 outage broadcast message (`*SITE DOWN*`, `*ENVA POWER*`, `*CELL DOWN*`, `*Link Down*`)
 * strictly for the given RTS names and recalculates section and total counts.
 */
export function filterSiteDownMessageForRts(siteDownMessage = '', rtsNames = []) {
  const normalizedTargetKeys = new Set(parseRtsNamesInput(rtsNames).map(normalizeRtsKey));
  if (normalizedTargetKeys.size === 0) return '';

  const text = String(siteDownMessage ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  const lines = text.split('\n');
  const preambleLines = [];
  const sections = [];
  let currentSection = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (isSectionHeadingLine(trimmed)) {
      currentSection = { heading: trimmed, items: [] };
      sections.push(currentSection);
      continue;
    }

    if (!currentSection) {
      preambleLines.push(rawLine);
      continue;
    }

    if (!trimmed || /^-?\s*nihil\s*-?$/i.test(trimmed)) {
      continue;
    }

    const lineRts = extractRtsFromOutageLine(trimmed);
    if (lineRts && normalizedTargetKeys.has(normalizeRtsKey(lineRts))) {
      currentSection.items.push(rawLine);
    }
  }

  const keptSections = sections.filter((section) => section.items.length > 0);
  if (keptSections.length === 0) {
    return '';
  }

  const totalSiteDown = keptSections.reduce(
    (sum, section) => (isSiteDownSectionHeading(section.heading) ? sum + section.items.length : sum),
    0
  );

  const outputParts = [];
  const cleanPreamble = preambleLines
    .map((line) => updateTotalSiteDownBanner(line.trimEnd(), totalSiteDown))
    .join('\n')
    .trim();

  if (cleanPreamble) {
    outputParts.push(cleanPreamble);
  }

  for (const section of keptSections) {
    outputParts.push(
      [updateSectionCountHeading(section.heading, section.items.length), ...section.items].join('\n')
    );
  }

  return outputParts.join('\n\n').trim();
}

/**
 * Filters a Part 2 Ring/Link Down block (`*UPDATE RING POTENSI ISOLATED*`) strictly for the target RTS names.
 */
export function filterLinkDownMessageForRts(linkDownMessage = '', rtsNames = []) {
  const normalizedTargetKeys = new Set(parseRtsNamesInput(rtsNames).map(normalizeRtsKey));
  if (normalizedTargetKeys.size === 0) return '';

  const text = String(linkDownMessage ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  const lines = text.split('\n');
  let titleLine = '';
  const rtsBlocks = [];
  let currentBlock = null;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (i === 0 && /^\*[^*]+\*$/.test(trimmed)) {
      titleLine = trimmed;
      continue;
    }

    const rtsHeaderMatch = trimmed.match(/^\*([^*:]+)\*$/);
    if (rtsHeaderMatch && !rtsHeaderMatch[1].toUpperCase().startsWith('UPDATE ')) {
      currentBlock = {
        rtsKey: normalizeRtsKey(rtsHeaderMatch[1]),
        lines: [trimmed],
      };
      rtsBlocks.push(currentBlock);
      continue;
    }

    if (currentBlock) {
      currentBlock.lines.push(rawLine.trimEnd());
    }
  }

  const matchedBlocks = rtsBlocks.filter(
    (block) =>
      normalizedTargetKeys.has(block.rtsKey) &&
      block.lines.slice(1).some((line) => line.trim().length > 0)
  );

  if (matchedBlocks.length === 0) {
    return '';
  }

  const formattedBlocks = matchedBlocks.map((block) => block.lines.join('\n').trim());
  return [titleLine, ...formattedBlocks].filter(Boolean).join('\n').trim();
}

/**
 * Resolves the exact outgoing message queue for a target WhatsApp group (`main` vs `rts`),
 * marking zero-outage RTS groups with `skipped: true`.
 */
export function resolveGroupBroadcastMessages({
  group = {},
  siteDownMessage = '',
  linkDownMessage = '',
} = {}) {
  const normalized = normalizeWaGroupRouting(group);
  if (normalized.scope === 'main') {
    const messages = buildSequentialBroadcastQueue({ siteDownMessage, linkDownMessage });
    return {
      scope: 'main',
      rtsNames: [],
      siteDownMessage: String(siteDownMessage ?? '').trim(),
      linkDownMessage: String(linkDownMessage ?? '').trim(),
      messages,
      skipped: messages.length === 0,
    };
  }

  const scopedSiteDown = filterSiteDownMessageForRts(siteDownMessage, normalized.rts_names);
  const scopedLinkDown = filterLinkDownMessageForRts(linkDownMessage, normalized.rts_names);
  const messages = buildSequentialBroadcastQueue({
    siteDownMessage: scopedSiteDown,
    linkDownMessage: scopedLinkDown,
  });

  return {
    scope: 'rts',
    rtsNames: normalized.rts_names,
    siteDownMessage: scopedSiteDown,
    linkDownMessage: scopedLinkDown,
    messages,
    skipped: messages.length === 0,
  };
}
