import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { renderAppShellTemplate } from '../../../src/app/app-shell.template.js';
import { createStorageAdapter } from '../../../src/shared/adapters/storage-adapter.js';
import {
  REMARK_OVERRIDES_STORAGE_KEY,
  applyRemarkOverridesToFlashRows,
  applyRemarkOverridesToStatuses,
  clearAllRemarkOverrides,
  clearRemarkOverride,
  filterRemarkEntries,
  formatRemarksCopyOutput,
  loadRemarkOverrides,
  pruneRecoveredRemarkOverrides,
  setRemarkOverride,
} from '../../../src/features/remarks/logic/remark-override-service.js';

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
  };
}

describe('remarks navigation & override lifecycle', () => {
  it('places Remarks tab in main navbar directly between Data and Flash Report', () => {
    const html = renderAppShellTemplate();
    const dataIdx = html.indexOf('data-target="tab-input">Data</button>');
    const remarksIdx = html.indexOf('data-target="tab-remarks">Remarks</button>');
    const flashIdx = html.indexOf('data-target="tab-flash">Flash Report</button>');

    assert.ok(dataIdx > -1, 'Data tab button should exist');
    assert.ok(remarksIdx > dataIdx, 'Remarks tab should appear after Data');
    assert.ok(flashIdx > remarksIdx, 'Flash Report tab should appear after Remarks');
    assert.match(html, /id="nav-menu"/);
  });

  it('persists, clears, and prunes recovered remark overrides without wiping pre-load entries', () => {
    const storageAdapter = createStorageAdapter({ backend: createMemoryStorage() });

    let overrides = loadRemarkOverrides(storageAdapter);
    assert.deepEqual(overrides, {});

    overrides = setRemarkOverride(storageAdapter, overrides, '14dmk0078', '  team onsite cek genset  ');
    overrides = setRemarkOverride(storageAdapter, overrides, '14KND0076', 'spare part CPRI Faulty');
    assert.equal(overrides['14DMK0078'], 'team onsite cek genset');
    assert.equal(overrides['14KND0076'], 'spare part CPRI Faulty');
    assert.deepEqual(storageAdapter.getJson(REMARK_OVERRIDES_STORAGE_KEY, {}), overrides);

    // Pre-load empty statusData must not prune stored overrides
    assert.deepEqual(pruneRecoveredRemarkOverrides([], overrides, storageAdapter), overrides);

    // Once active statuses arrive, recovered UP / absent sites are pruned while DOWN remains intact
    const pruned = pruneRecoveredRemarkOverrides(
      [
        { status: 'DOWN', new_site: '14DMK0078', remark: '' },
        { status: 'UP', new_site: '14KND0076', remark: '' },
      ],
      overrides,
      storageAdapter
    );
    assert.deepEqual(pruned, { '14DMK0078': 'team onsite cek genset' });

    const reverted = clearRemarkOverride(storageAdapter, pruned, '14DMK0078');
    assert.deepEqual(reverted, {});

    setRemarkOverride(storageAdapter, {}, '14SMG0001', 'fu pln');
    assert.deepEqual(clearAllRemarkOverrides(storageAdapter), {});
  });

  it('merges remark overrides cleanly onto statusData and flashMasterData rows preserving rawRemark', () => {
    const overrides = { '14DMK0078': 'team onsite prepare BUG' };
    const statuses = [
      { status: 'DOWN', new_site: '14DMK0078', site_name: 'JOGOLOYO_PL', cluster: 'Demak', remark: 'priority' },
      { status: 'UP', new_site: '14DMK0099', site_name: 'UP_SITE', cluster: 'Demak', remark: 'orig' },
    ];

    const mergedStatuses = applyRemarkOverridesToStatuses(statuses, overrides);
    assert.equal(mergedStatuses[0].remark, 'team onsite prepare BUG');
    assert.equal(mergedStatuses[0].rawRemark, 'priority');
    assert.equal(mergedStatuses[1].remark, 'orig');

    const flashRows = [
      { siteId: '14DMK0078', siteName: 'JOGOLOYO_PL', remark: 'priority', matchesFilter: false },
      { siteId: '14SMG0002', siteName: 'ALPHA', remark: 'fu team', matchesFilter: false },
    ];
    const mergedFlash = applyRemarkOverridesToFlashRows(flashRows, overrides);
    assert.equal(mergedFlash[0].remark, 'team onsite prepare BUG');
    assert.equal(mergedFlash[0].matchesFilter, true);
    assert.equal(mergedFlash[1].remark, 'fu team');
    assert.equal(mergedFlash[1].matchesFilter, false);
  });

  it('filters active DOWN entries by clarity pills, region filter, and search query', () => {
    const sampleStatuses = [
      { status: 'DOWN', new_site: '14DMK0078', site_name: 'JOGOLOYO_PL', cluster: 'Demak Barat', rts: 'Jujuk', impact: 'Fully Down', remark: '' },
      { status: 'DOWN', new_site: '14KND0076', site_name: 'PATEBON_EP', cluster: 'Batang Timur', rts: 'Freeddy', impact: 'Cell Down', remark: 'fu team' },
      { status: 'DOWN', new_site: '14PWT0011', site_name: 'PURWOKERTO_1', cluster: 'Purwokerto', rts: 'Ari Arnadi', impact: 'Fully Down', remark: 'team onsite ts' },
      { status: 'UP', new_site: '14SMG0001', site_name: 'TUGU', cluster: 'Semarang', rts: 'Jujuk', impact: 'Fully Down', remark: '' },
    ];

    assert.equal(filterRemarkEntries(sampleStatuses, { clarity: 'all' }).length, 3);
    assert.equal(filterRemarkEntries(sampleStatuses, { clarity: 'empty' }).length, 1);
    assert.equal(filterRemarkEntries(sampleStatuses, { clarity: 'unclear' }).length, 2);
    assert.equal(filterRemarkEntries(sampleStatuses, { clarity: 'clear' }).length, 1);
    assert.equal(filterRemarkEntries(sampleStatuses, { regionFilter: 'CJS' }).length, 1);
    assert.equal(filterRemarkEntries(sampleStatuses, { search: 'patebon' }).length, 1);
  });
});

describe('remarks clipboard copy output (NEW_SITE REMARK)', () => {
  it('formats strictly <NEW_SITE> <REMARK> lines, skips empty/placeholders, sanitizes whitespace, and deduplicates', () => {
    const entries = [
      { new_site: '14DMK0078', remark: 'team onsite\ncek\tgenset' },
      { new_site: '14dmk0078', remark: 'duplicate ignored' },
      { new_site: '14KND0076', remark: '-' },
      { new_site: '14SMG0002', remark: '   ' },
      { new_site: '15BTL0011', remark: 'spare part CPRI Faulty' },
    ];

    const output = formatRemarksCopyOutput(entries);
    assert.equal(
      output,
      '14DMK0078 team onsite cek genset\n15BTL0011 spare part CPRI Faulty'
    );
    assert.equal(formatRemarksCopyOutput([{ new_site: '14KND0001', remark: '0' }]), '');
  });

  it('filters and formats 500 remark rows well within 50ms', () => {
    const rows = Array.from({ length: 500 }, (_, i) => ({
      status: 'DOWN',
      new_site: `14SMG${String(i).padStart(4, '0')}`,
      site_name: `SITE_${i}`,
      cluster: 'Semarang',
      rts: 'Jujuk',
      impact: 'Cell Down',
      remark: i % 3 === 0 ? '' : `team onsite unit ${i}`,
    }));

    const start = performance.now();
    const filtered = filterRemarkEntries(rows, { clarity: 'all' });
    const text = formatRemarksCopyOutput(filtered);
    const elapsedMs = performance.now() - start;

    assert.equal(filtered.length, 500);
    assert.ok(text.split('\n').length > 300);
    assert.ok(elapsedMs < 50, `Expected < 50ms, got ${elapsedMs.toFixed(2)}ms`);
  });
});
