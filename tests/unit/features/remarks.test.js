import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { renderAppShellTemplate } from '../../../src/app/app-shell.template.js';
import { renderRemarksTemplate } from '../../../src/features/remarks/ui/remarks.template.js';
import { resolveStatusBadges } from '../../../src/features/site-status/logic/status-filter.js';
import { createStorageAdapter } from '../../../src/shared/adapters/storage-adapter.js';
import {
  DEFAULT_PROGRESS_DISPATCHING_SUBRCA,
  DEFAULT_RCA2_OPTIONS,
  DEFAULT_RCA3_OPTIONS,
  RCA2_OVERRIDES_STORAGE_KEY,
  RCA3_OVERRIDES_STORAGE_KEY,
  RCA_OPTIONS,
  RCA_OVERRIDES_STORAGE_KEY,
  REMARK_OVERRIDES_STORAGE_KEY,
  applyRemarkOverridesToFlashRows,
  applyRemarkOverridesToStatuses,
  clearAllRca2Overrides,
  clearAllRca3Overrides,
  clearAllRcaOverrides,
  clearAllRemarkOverrides,
  clearRca2Override,
  clearRca3Override,
  clearRcaOverride,
  clearRemarkOverride,
  filterRemarkEntries,
  formatHideSiteCommand,
  formatRemarksCopyOutput,
  getRcaOptionByCode,
  loadRca2Overrides,
  loadRca3Overrides,
  loadRcaOverrides,
  loadRemarkOverrides,
  normalizeRcaCode,
  pruneRecoveredRca2Overrides,
  pruneRecoveredRca3Overrides,
  pruneRecoveredRcaOverrides,
  pruneRecoveredRemarkOverrides,
  setRca2Override,
  setRca3Override,
  setRcaOverride,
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
      { status: 'DOWN', new_site: '14DMK0088', site_name: 'EMPTY_SITE', cluster: 'Demak', remark: '' },
      { status: 'UP', new_site: '14DMK0099', site_name: 'UP_SITE', cluster: 'Demak', remark: 'orig' },
      { status: 'UP', new_site: '14DMK0100', site_name: 'UP_EMPTY', cluster: 'Demak', remark: '' },
    ];

    const mergedStatuses = applyRemarkOverridesToStatuses(statuses, overrides);
    assert.equal(mergedStatuses[0].remark, 'team onsite prepare BUG');
    assert.equal(mergedStatuses[0].rawRemark, 'priority');
    assert.equal(mergedStatuses[1].remark, 'Follow Up Team');
    assert.equal(mergedStatuses[1].rawRemark, '');
    assert.equal(mergedStatuses[2].remark, 'orig');
    assert.equal(mergedStatuses[3].remark, '');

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
    assert.equal(filterRemarkEntries(sampleStatuses, { clarity: 'empty' }).length, 0);
    assert.equal(filterRemarkEntries(sampleStatuses, { clarity: 'unclear' }).length, 2);
    assert.equal(filterRemarkEntries(sampleStatuses, { clarity: 'clear' }).length, 1);
    assert.equal(filterRemarkEntries(sampleStatuses, { regionFilter: 'CJS' }).length, 1);
    assert.equal(filterRemarkEntries(sampleStatuses, { search: 'patebon' }).length, 1);
    assert.equal(
      filterRemarkEntries(sampleStatuses, {}).find((item) => item.new_site === '14DMK0078')?.remark,
      'Follow Up Team'
    );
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
      '14DMK0078 #PD #2[Progress dispatching] #3[Progress dispatching] team onsite cek genset\n15BTL0011 #PD #2[Progress dispatching] #3[Progress dispatching] spare part CPRI Faulty'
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

describe('remarks RCA classification & Telegram copy format', () => {
  it('exposes the canonical 10 formula RCA codes (#P-#S, omitting #O) and normalizes valid/invalid values cleanly', () => {
    assert.deepEqual(
      RCA_OPTIONS.map((item) => [item.code, item.label]),
      [
        ['#P', 'Power'],
        ['#T', 'Transmission'],
        ['#C', 'Configuration'],
        ['#H', 'Hardware'],
        ['#A', 'Access_Issue'],
        ['#PR', 'Project'],
        ['#F', 'Force_Majeure'],
        ['#N', 'Nodal_Impact'],
        ['#PD', 'Progress dispatching'],
        ['#S', 'Stolen'],
      ]
    );

    assert.equal(normalizeRcaCode('  #pr '), '#PR');
    assert.equal(normalizeRcaCode('#p'), '#P');
    assert.equal(normalizeRcaCode('Power'), '#P');
    assert.equal(normalizeRcaCode('Access_Issue'), '#A');
    assert.equal(normalizeRcaCode('Access Issue'), '#A');
    assert.equal(normalizeRcaCode('Force Majeure'), '#F');
    assert.equal(normalizeRcaCode('nodal_impact'), '#N');
    assert.equal(normalizeRcaCode('Progress dispatching'), '#PD');
    assert.equal(normalizeRcaCode('Progress_Dispatching'), '#PD');
    assert.equal(normalizeRcaCode('Stolen'), '#S');
    assert.equal(normalizeRcaCode('#H - Hardware'), '#H');
    assert.equal(normalizeRcaCode('Others'), '');
    assert.equal(normalizeRcaCode('#O'), '');
    assert.equal(normalizeRcaCode('#X'), '');
    assert.equal(normalizeRcaCode(''), '');
    assert.deepEqual(getRcaOptionByCode('#a'), { code: '#A', label: 'Access_Issue' });
    assert.deepEqual(getRcaOptionByCode('Transmission'), { code: '#T', label: 'Transmission' });
    assert.deepEqual(getRcaOptionByCode('Progress dispatching'), { code: '#PD', label: 'Progress dispatching' });
    assert.deepEqual(getRcaOptionByCode('Stolen'), { code: '#S', label: 'Stolen' });
    assert.equal(getRcaOptionByCode('Others'), null);
    assert.equal(getRcaOptionByCode('invalid'), null);
  });

  it('auto-populates RCA from Master query RCA1/RCA Category and supports manual override and Revert', () => {
    const storageAdapter = createStorageAdapter({ backend: createMemoryStorage() });
    const statuses = [
      { status: 'DOWN', new_site: '14BRS0051', site_name: 'BAROS', cluster: 'Brebes', remark: 'Suspect FOC', rca: 'Transmission' },
      { status: 'DOWN', new_site: '14SMG0189', site_name: 'JLNGESREP', cluster: 'Semarang', remark: 'tim onsite limited access', rca: 'Access_Issue' },
      { status: 'DOWN', new_site: '14KND0021', site_name: 'REDSPOT', cluster: 'Batang', remark: 'Progress dispatch gate', rca: 'Progress dispatching' },
      { status: 'DOWN', new_site: '14STG0029', site_name: 'SALATIGA', cluster: 'Salatiga', remark: 'Battery hilang', rca: 'Stolen' },
      { status: 'DOWN', new_site: '14UNR0044', site_name: 'UNGARAN', cluster: 'Ungaran', remark: 'Cek normalisasi others', rca: 'Others' },
    ];

    // 1. Master query auto-populates formula categories and defaults empty RCA / empty Remark independently to #PD / Follow Up Team
    const initialEntries = filterRemarkEntries(statuses, {});
    const initialBySite = new Map(initialEntries.map((item) => [item.new_site, item]));
    assert.equal(initialBySite.get('14BRS0051').rcaCode, '#T');
    assert.equal(initialBySite.get('14BRS0051').rawRcaCode, '#T');
    assert.equal(initialBySite.get('14BRS0051').isOverridden, false);
    assert.equal(initialBySite.get('14SMG0189').rcaCode, '#A');
    assert.equal(initialBySite.get('14KND0021').rcaCode, '#PD');
    assert.equal(initialBySite.get('14STG0029').rcaCode, '#S');
    assert.equal(initialBySite.get('14UNR0044').rcaCode, '#PD');
    assert.equal(initialBySite.get('14UNR0044').isOverridden, false);

    assert.equal(
      formatRemarksCopyOutput(initialEntries),
      [
        '14KND0021 #PD #2[Progress dispatching] #3[Progress dispatching] Progress dispatch gate',
        '14BRS0051 #T Suspect FOC',
        '14STG0029 #S Battery hilang',
        '14SMG0189 #A tim onsite limited access',
        '14UNR0044 #PD #2[Progress dispatching] #3[Progress dispatching] Cek normalisasi others',
      ].join('\n')
    );

    const independentMix = filterRemarkEntries([
      { status: 'DOWN', new_site: '14MIX0001', cluster: 'A', rts: 'R1', remark: '', rca: '' },
      { status: 'DOWN', new_site: '14MIX0002', cluster: 'A', rts: 'R1', remark: '', rca: 'Power' },
      { status: 'DOWN', new_site: '14MIX0003', cluster: 'A', rts: 'R1', remark: 'Team onsite', rca: '' },
    ]);
    assert.deepEqual(
      independentMix.map((item) => [
        item.new_site,
        item.rcaCode,
        item.rca2,
        item.rca3,
        item.remark,
        item.isOverridden,
      ]),
      [
        ['14MIX0001', '#PD', DEFAULT_PROGRESS_DISPATCHING_SUBRCA, DEFAULT_PROGRESS_DISPATCHING_SUBRCA, 'Follow Up Team', false],
        ['14MIX0002', '#P', '', '', 'Follow Up Team', false],
        ['14MIX0003', '#PD', DEFAULT_PROGRESS_DISPATCHING_SUBRCA, DEFAULT_PROGRESS_DISPATCHING_SUBRCA, 'Team onsite', false],
      ]
    );
    assert.equal(
      formatRemarksCopyOutput(independentMix),
      [
        '14MIX0001 #PD #2[Progress dispatching] #3[Progress dispatching] Follow Up Team',
        '14MIX0002 #P Follow Up Team',
        '14MIX0003 #PD #2[Progress dispatching] #3[Progress dispatching] Team onsite',
      ].join('\n')
    );

    // Legacy #O stored in storage before upgrade is safely ignored cleanly
    storageAdapter.setJson(RCA_OVERRIDES_STORAGE_KEY, { '14UNR0044': '#O', '14STG0029': '#S' });
    assert.deepEqual(loadRcaOverrides(storageAdapter), { '14STG0029': '#S' });

    // 2. Manual override changes Master RCA, and picking No RCA over Master persists explicit NONE until Revert
    let rcaOverrides = setRcaOverride(storageAdapter, {}, '14BRS0051', '#H', { rawRcaCode: '#T' });
    rcaOverrides = setRcaOverride(storageAdapter, rcaOverrides, '14SMG0189', '', { rawRcaCode: '#A' });
    const editedBySite = new Map(
      filterRemarkEntries(statuses, { rcaOverrides }).map((item) => [item.new_site, item])
    );
    assert.equal(editedBySite.get('14BRS0051').rcaCode, '#H');
    assert.equal(editedBySite.get('14BRS0051').hasRcaOverride, true);
    assert.equal(editedBySite.get('14SMG0189').rcaCode, '');
    assert.equal(editedBySite.get('14SMG0189').hasRcaOverride, true);

    // 3. Reverting restores Master query RCA
    rcaOverrides = clearRcaOverride(storageAdapter, rcaOverrides, '14SMG0189');
    const revertedBySite = new Map(
      filterRemarkEntries(statuses, { rcaOverrides }).map((item) => [item.new_site, item])
    );
    assert.equal(revertedBySite.get('14SMG0189').rcaCode, '#A');
    assert.equal(revertedBySite.get('14SMG0189').hasRcaOverride, false);
  });

  it('persists, clears, searches, and prunes RCA overrides independently without breaking remark statuses', () => {
    const storageAdapter = createStorageAdapter({ backend: createMemoryStorage() });

    let rcaOverrides = loadRcaOverrides(storageAdapter);
    assert.deepEqual(rcaOverrides, {});

    rcaOverrides = setRcaOverride(storageAdapter, rcaOverrides, '14dmk0078', '#p');
    rcaOverrides = setRcaOverride(storageAdapter, rcaOverrides, '14KND0076', '#pr');
    assert.deepEqual(rcaOverrides, {
      '14DMK0078': '#P',
      '14KND0076': '#PR',
    });
    assert.deepEqual(storageAdapter.getJson(RCA_OVERRIDES_STORAGE_KEY, {}), rcaOverrides);

    // Invalid or empty selection removes the entry cleanly
    rcaOverrides = setRcaOverride(storageAdapter, rcaOverrides, '14KND0076', '');
    assert.deepEqual(rcaOverrides, { '14DMK0078': '#P' });

    // Pre-load empty statusData preserves saved RCA overrides
    assert.deepEqual(pruneRecoveredRcaOverrides([], rcaOverrides, storageAdapter), rcaOverrides);

    // Master reload prunes recovered UP/absent sites while keeping active DOWN sites
    rcaOverrides = setRcaOverride(storageAdapter, rcaOverrides, '14SMG0001', '#H');
    const pruned = pruneRecoveredRcaOverrides(
      [
        { status: 'DOWN', new_site: '14DMK0078', remark: 'team onsite genset' },
        { status: 'UP', new_site: '14SMG0001', remark: '' },
      ],
      rcaOverrides,
      storageAdapter
    );
    assert.deepEqual(pruned, { '14DMK0078': '#P' });

    const statuses = [
      { status: 'DOWN', new_site: '14DMK0078', site_name: 'JOGOLOYO_PL', cluster: 'Demak', remark: 'genset' },
      { status: 'DOWN', new_site: '14KND0076', site_name: 'PATEBON_EP', cluster: 'Kendal', remark: 'fu pln' },
    ];
    const entriesWithRca = filterRemarkEntries(statuses, {
      rcaOverrides: { '14DMK0078': '#P', '14KND0076': '#A' },
    });
    assert.equal(entriesWithRca[0].rcaCode, '#P');
    assert.equal(entriesWithRca[0].rcaLabel, 'Power');
    assert.equal(entriesWithRca[0].isOverridden, true);
    assert.equal(
      filterRemarkEntries(statuses, {
        search: 'access_issue',
        rcaOverrides: { '14DMK0078': '#P', '14KND0076': '#A' },
      }).length,
      1
    );

    // FR-005: Broadcast / Status / Flash remarks must NOT contain RCA prefixes
    const statusOutput = applyRemarkOverridesToStatuses(statuses, { '14DMK0078': 'team onsite' });
    assert.equal(statusOutput[0].remark, 'team onsite');
    const flashOutput = applyRemarkOverridesToFlashRows(
      [{ siteId: '14DMK0078', remark: 'priority', matchesFilter: false }],
      { '14DMK0078': 'team onsite' }
    );
    assert.equal(flashOutput[0].remark, 'team onsite');

    assert.deepEqual(clearRcaOverride(storageAdapter, pruned, '14DMK0078'), {});
    setRcaOverride(storageAdapter, {}, '14SMG0002', '#N');
    assert.deepEqual(clearAllRcaOverrides(storageAdapter), {});
  });

  it('formats Telegram output as {newsiteid} {kode RCA} {remarks} with clean fallback when RCA is unselected', () => {
    const templateHtml = renderRemarksTemplate();
    const headers = Array.from(templateHtml.matchAll(/<th>([^<]+)<\/th>/g), (match) => match[1]);
    assert.deepEqual(headers, [
      'New Site',
      'Site Name',
      'Cluster',
      'Impact',
      'RTS',
      'Aging',
      'RCA',
      'RCA 2',
      'RCA 3',
      'Remark',
      'Hide',
      'Clarity',
    ]);
    assert.ok(templateHtml.includes('id="remarks-rca2-list"'));
    assert.ok(templateHtml.includes('id="remarks-rca3-list"'));
    assert.ok(templateHtml.includes('Output: NEW_SITE [RCA1 #2[RCA2] #3[RCA3]] REMARK'));

    const allTenEntries = RCA_OPTIONS.map((option, idx) => ({
      new_site: `14TST00${String(idx + 1).padStart(2, '0')}`,
      rcaCode: option.code,
      remark: `note\t${option.label}\nline`,
    }));

    const tenLines = formatRemarksCopyOutput(allTenEntries).split('\n');
    assert.equal(tenLines.length, 10);
    RCA_OPTIONS.forEach((option, idx) => {
      const expectedLine =
        option.code === '#PD'
          ? `14TST00${String(idx + 1).padStart(2, '0')} #PD #2[Progress dispatching] #3[Progress dispatching] note ${option.label} line`
          : `14TST00${String(idx + 1).padStart(2, '0')} ${option.code} note ${option.label} line`;
      assert.equal(tenLines[idx], expectedLine);
      assert.ok(!tenLines[idx].includes('  '), 'Must not contain double spaces');
    });

    // Multi-tier RCA2/RCA3 Master extraction, overrides, NONE sentinel, Revert & #2[]/#3[] Copy format
    assert.ok(DEFAULT_RCA2_OPTIONS.includes('PLN_Issue'));
    assert.ok(DEFAULT_RCA3_OPTIONS.includes('PLN Long Outage'));
    const subRcaStorage = createMemoryStorage();
    const subRcaAdapter = createStorageAdapter({ backend: subRcaStorage });
    const subStatuses = [
      {
        status: 'DOWN',
        new_site: '14KDS0027',
        cluster: 'Kudus',
        rts: 'Jujuk',
        rca: 'Power',
        rca2: 'PLN_Issue',
        rca3: 'PLN Long Outage',
        remark: 'team onsite power',
      },
      {
        status: 'DOWN',
        new_site: '14DMK0078',
        cluster: 'Demak',
        rts: 'Jujuk',
        rca: '',
        rca2: '',
        rca3: '',
        remark: '',
      },
    ];

    let rca2Ov = loadRca2Overrides(subRcaAdapter);
    let rca3Ov = loadRca3Overrides(subRcaAdapter);
    const subInitial = filterRemarkEntries(subStatuses, { rca2Overrides: rca2Ov, rca3Overrides: rca3Ov });
    assert.equal(
      formatRemarksCopyOutput(subInitial),
      [
        '14DMK0078 #PD #2[Progress dispatching] #3[Progress dispatching] Follow Up Team',
        '14KDS0027 #P #2[PLN_Issue] #3[PLN Long Outage] team onsite power',
      ].join('\n')
    );

    // Override RCA2 -> custom text & clear RCA3 -> NONE sentinel over auto #PD default
    rca2Ov = setRca2Override(subRcaAdapter, rca2Ov, '14KDS0027', 'Non_PLN_Issue', { rawRca2: 'PLN_Issue' });
    rca3Ov = setRca3Override(subRcaAdapter, rca3Ov, '14DMK0078', '', { rawRca3: DEFAULT_PROGRESS_DISPATCHING_SUBRCA });
    assert.equal(subRcaStorage.getItem(RCA2_OVERRIDES_STORAGE_KEY).includes('Non_PLN_Issue'), true);
    assert.equal(subRcaStorage.getItem(RCA3_OVERRIDES_STORAGE_KEY).includes('NONE'), true);

    const subEdited = filterRemarkEntries(subStatuses, { rca2Overrides: rca2Ov, rca3Overrides: rca3Ov });
    assert.equal(
      formatRemarksCopyOutput(subEdited),
      [
        '14DMK0078 #PD #2[Progress dispatching] Follow Up Team',
        '14KDS0027 #P #2[Non_PLN_Issue] #3[PLN Long Outage] team onsite power',
      ].join('\n')
    );

    // Prune recovered & clear/revert
    rca2Ov = pruneRecoveredRca2Overrides([{ status: 'UP', new_site: '14KDS0027' }], rca2Ov, subRcaAdapter);
    assert.deepEqual(rca2Ov, {});
    rca3Ov = clearRca3Override(subRcaAdapter, rca3Ov, '14DMK0078');
    assert.deepEqual(rca3Ov, {});
    assert.deepEqual(clearAllRca2Overrides(subRcaAdapter), {});
    assert.deepEqual(clearAllRca3Overrides(subRcaAdapter), {});

    // Option A fallback when RCA is empty + empty remark omission
    const mixedOutput = formatRemarksCopyOutput([
      { new_site: '14DMK0078', rcaCode: '#P', remark: 'team onsite cek genset' },
      { new_site: '14KND0076', rcaCode: '', remark: 'team onsite BUG' },
      { new_site: '14SMG0001', rcaCode: '#T', remark: '-' },
      { new_site: '14SMG0002', rcaCode: '#H', remark: '   ' },
    ]);
    assert.equal(
      mixedOutput,
      '14DMK0078 #P team onsite cek genset\n14KND0076 team onsite BUG'
    );
  });

  it('sorts active DOWN rows by RTS then Cluster, matches Status badge rules, and formats HIDE {newsiteid} {start time}', () => {
    const unsorted = [
      { status: 'DOWN', new_site: '14Z001', cluster: 'Demak', rts: '', impact: 'Fully Down', agging: '2d', start_time: '2026-12-21 10:00:00', remark: '' },
      { status: 'DOWN', new_site: '14B002', cluster: 'Purwodadi Barat 2', rts: 'Jujuk', impact: 'Cell Down', agging: '8-24H', start_time: '2026-12-22 14:30:00', remark: 'cek' },
      { status: 'DOWN', new_site: '14A001', cluster: 'Kendal', rts: 'Arya', impact: 'Fully Down', agging: '1 day', start_time: '2026-12-22 08:15:00', remark: 'fw' },
      { status: 'DOWN', new_site: '14B001', cluster: 'Purwodadi Barat 1', rts: 'Jujuk', impact: 'Cell Down', agging: '2j 10m', start_time: '2026-12-23 07:00:00', remark: '' },
    ];

    const sorted = filterRemarkEntries(unsorted, {});
    assert.deepEqual(
      sorted.map((item) => [item.rts, item.cluster, item.new_site]),
      [
        ['Arya', 'Kendal', '14A001'],
        ['Jujuk', 'Purwodadi Barat 1', '14B001'],
        ['Jujuk', 'Purwodadi Barat 2', '14B002'],
        ['', 'Demak', '14Z001'],
      ]
    );

    assert.deepEqual(resolveStatusBadges(sorted[0]), { impactClass: 'br', agingClass: 'br' });
    assert.deepEqual(resolveStatusBadges(sorted[1]), { impactClass: 'bb', agingClass: 'bb' });
    assert.deepEqual(resolveStatusBadges(sorted[2]), { impactClass: 'bb', agingClass: 'ba' });

    assert.equal(formatHideSiteCommand(sorted[0]), 'HIDE 14A001 2026-12-22 08:15:00');
    assert.equal(formatHideSiteCommand(sorted[2]), 'HIDE 14B002 2026-12-22 14:30:00');
    assert.equal(
      formatHideSiteCommand({ new_site: '14TST001', start_time: '05-09-2026 08:05:09' }),
      'HIDE 14TST001 2026-9-5 08:05:09'
    );
    assert.equal(
      formatHideSiteCommand({
        new_site: '14TST002',
        start_time: '',
        start_timestamp: Math.floor(Date.UTC(2026, 2, 7, 9, 4, 5) / 1000),
      }),
      'HIDE 14TST002 2026-3-7 09:04:05'
    );
    assert.equal(formatHideSiteCommand({ new_site: '14A001', start_time: '-' }), '');
    assert.equal(formatHideSiteCommand({ new_site: '14A001', start_time: '' }), '');
  });
});
