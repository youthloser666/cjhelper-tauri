import { normalizeWaGroupRouting } from '../../whatsapp-broadcast/logic/rts-broadcast-router.js';

/**
 * Filters WhatsApp groups by group name substring.
 */
export function filterWaGroups(waGroups = [], filterText = '') {
  const term = String(filterText || '').trim().toLowerCase();
  if (!term) return [...waGroups];
  return waGroups.filter((g) => String(g.name || '').toLowerCase().includes(term));
}

/**
 * Maps selected WhatsApp group IDs and optional per-group RTS routing metadata
 * into normalized `{ group_id, group_name, scope, rts_names }` records.
 */
export function buildSavedWaGroupsPayload(
  waGroups = [],
  selectedGroupIds = new Set(),
  routingByGroupId = {}
) {
  return waGroups
    .filter((g) => selectedGroupIds.has(g.id))
    .map((g) => {
      const routing =
        routingByGroupId instanceof Map
          ? routingByGroupId.get(g.id) || {}
          : routingByGroupId?.[g.id] || {};
      return normalizeWaGroupRouting({
        group_id: g.id,
        group_name: g.name,
        scope: routing.scope ?? g.scope,
        rts_names: routing.rts_names ?? g.rts_names,
      });
    });
}

/**
 * Formats the visible vs total group count badge text.
 */
export function formatWaGroupCountLabel({ total = 0, visible = 0, selected = 0, filter = '' } = {}) {
  if (filter) {
    return `${visible}/${total} (${selected} terpilih)`;
  }
  return `${selected} terpilih`;
}

