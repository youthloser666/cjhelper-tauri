import test from 'node:test';
import assert from 'node:assert/strict';

import { STORAGE_KEYS } from '../../../src/shared/state/storage-keys.js';
import {
  DEFAULT_MSG_FORMAT,
  DEFAULT_BC_FORMAT,
} from '../../../src/features/messages/logic/format-config.js';
import {
  DEFAULT_BLAST_FILTER_CONFIG,
  loadBlastFilterConfig,
  saveBlastFilterConfig,
  shouldSendToTe,
  getBlastSiteKey,
  isBlastSiteSelected,
  classifyDownSitesForBlast,
  getBlastFilterCounts,
} from '../../../src/features/whatsapp-broadcast/logic/blast-filter.js';
import {
  buildTeGroups,
  getTeMessageItemCount,
  generateTeMessage,
  generateShareBroadcastMessage,
} from '../../../src/features/whatsapp-broadcast/logic/te-message-generator.js';
import {
  loadBroadcastLogs,
  appendBroadcastLog,
  formatBroadcastLogsDisplay,
} from '../../../src/features/whatsapp-broadcast/logic/broadcast-log-service.js';
import {
  resolveSessionPollInterval,
  getWaSessionPresentation,
  buildQrCodeImageUrl,
} from '../../../src/features/whatsapp-broadcast/logic/wa-session-service.js';
import {
  TELEGRAM_TXT_CONFIG_KEY,
  buildSequentialBroadcastQueue,
  buildTelegramTxtSignature,
  dispatchSequentialGroupBroadcast,
  loadTelegramTxtConfig,
  resolveTelegramTxtRegionToken,
  saveTelegramTxtConfig,
  shouldProcessTelegramTxt,
  splitTelegramBroadcastMessages,
} from '../../../src/features/whatsapp-broadcast/logic/telegram-txt-service.js';
import {
  collectKnownRtsNames,
  filterLinkDownMessageForRts,
  filterSiteDownMessageForRts,
  normalizeWaGroupRouting,
  parseRtsNamesInput,
  resolveGroupBroadcastMessages,
} from '../../../src/features/whatsapp-broadcast/logic/rts-broadcast-router.js';
import { renderWhatsAppBroadcastTab } from '../../../src/features/whatsapp-broadcast/ui/whatsapp-broadcast.template.js';

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getJson(key, fallback = null) {
      if (!store.has(key)) return fallback;
      return JSON.parse(store.get(key));
    },
    setJson(key, value) {
      store.set(key, JSON.stringify(value));
    },
  };
}

test('T027 blast filter defaults and storage persistence match specification', () => {
  assert.deepEqual(DEFAULT_BLAST_FILTER_CONFIG, {
    filterRemarkTrigger: true,
    enableSitedown: true,
    enableCelldown: true,
    enableBcch: true,
    enableEnva: false,
    enableStolen: false,
    enableNetdrone: true,
  });

  const storage = createMemoryStorage();
  assert.deepEqual(loadBlastFilterConfig(storage), DEFAULT_BLAST_FILTER_CONFIG);

  const updated = { ...DEFAULT_BLAST_FILTER_CONFIG, enableEnva: true, filterRemarkTrigger: false };
  saveBlastFilterConfig(storage, updated);
  assert.deepEqual(storage.getJson(STORAGE_KEYS.BLAST_FILTER_CONFIG), updated);
  assert.deepEqual(loadBlastFilterConfig(storage), updated);
});

test('T027 shouldSendToTe evaluates remark trigger keywords case-insensitively and exact-match', () => {
  const strictCfg = { ...DEFAULT_BLAST_FILTER_CONFIG, filterRemarkTrigger: true };
  assert.equal(shouldSendToTe('', strictCfg), true);
  assert.equal(shouldSendToTe('   ', strictCfg), true);
  assert.equal(shouldSendToTe('FU Team', strictCfg), true);
  assert.equal(shouldSendToTe('follow up team', strictCfg), true);
  assert.equal(shouldSendToTe('PLAN TS TODAY', strictCfg), true);
  assert.equal(shouldSendToTe('Waiting PLN', strictCfg), false);
  assert.equal(shouldSendToTe('FU Team besok', strictCfg), false);

  const openCfg = { ...strictCfg, filterRemarkTrigger: false };
  assert.equal(shouldSendToTe('Waiting PLN', openCfg), true);
});

test('T027 blast site classification, selection overrides, and counts compute accurately', () => {
  const sites = [
    { status: 'DOWN', impact: 'Fully Down', new_site: '21SMG0001', site_name: 'Alpha', cluster: 'Semarang', remark: 'FU Team' },
    { status: 'DOWN', impact: 'Partial Cell Down', new_site: '21SMG0002', site_name: 'Beta', cluster: 'Semarang', remark: 'BCCH missing' },
    { status: 'DOWN', impact: 'Partial Cell Down', new_site: '21SMG0003', site_name: 'Gamma', cluster: 'Kudus', remark: 'Waiting PLN' },
    { status: 'UP', impact: 'Partial Cell Down', new_site: '21SMG0004', site_name: 'Delta', cluster: 'Kudus', remark: '' },
    { status: 'DOWN', impact: 'Full Sitedown', new_site: '21SMG0005', site_name: 'Epsilon', cluster: 'Semarang', remark: 'Waiting PLN', is_netdrone: true },
  ];

  const keyBeta = getBlastSiteKey(sites[1], DEFAULT_MSG_FORMAT);
  assert.equal(keyBeta, '21SMG0002_BCCH');

  const selectionMap = { [keyBeta]: false };
  assert.equal(isBlastSiteSelected(sites[0], selectionMap, DEFAULT_BLAST_FILTER_CONFIG, DEFAULT_MSG_FORMAT), true);
  assert.equal(isBlastSiteSelected(sites[1], selectionMap, DEFAULT_BLAST_FILTER_CONFIG, DEFAULT_MSG_FORMAT), false);
  assert.equal(isBlastSiteSelected(sites[2], selectionMap, DEFAULT_BLAST_FILTER_CONFIG, DEFAULT_MSG_FORMAT), false);
  assert.equal(isBlastSiteSelected(sites[4], selectionMap, DEFAULT_BLAST_FILTER_CONFIG, DEFAULT_MSG_FORMAT), true);

  const classified = classifyDownSitesForBlast(sites, {
    formatConfig: DEFAULT_MSG_FORMAT,
    regionFilter: 'ALL',
  });
  assert.equal(classified.sitedown.length, 2);
  assert.equal(classified.bcch.length, 1);
  assert.equal(classified.celldown.length, 1);

  const pivotRows = [
    { monitoring: 'STOLLEN', cluster: 'Semarang' },
    { monitoring: 'POWER NOW', cluster: 'Semarang' },
    { monitoring: 'NETECO ALARM', cluster: 'Kudus' },
  ];
  const counts = getBlastFilterCounts({
    statusData: sites,
    pivotData: pivotRows,
    netdroneData: [{ skipped: false, matchedDb: true }, { skipped: true, matchedDb: true }],
    selectionMap,
    filterConfig: DEFAULT_BLAST_FILTER_CONFIG,
    formatConfig: DEFAULT_MSG_FORMAT,
  });

  assert.deepEqual(counts.sitedown, { selected: 2, total: 2 });
  assert.deepEqual(counts.bcch, { selected: 0, total: 1 });
  assert.deepEqual(counts.celldown, { selected: 0, total: 1 });
  assert.equal(counts.stolen, 1);
  assert.equal(counts.enva, 2);
  assert.equal(counts.netdrone, 1);
});

test('T027 TE message aggregation, item count, and multi-section formatting match contract', () => {
  const sites = [
    {
      status: 'DOWN',
      impact: 'Fully Down',
      new_site: '21SMG0010',
      old_site: 'OLD10',
      site_name: 'SITEDOWN ONE',
      cluster: 'Semarang 1',
      pic: 'Budi TE',
      rts: 'RTS 1',
      start_time: '01/05/2026 | 10:00',
      start_timestamp: 0,
      remark: 'FU Team',
      category: 'END SITE',
    },
    {
      status: 'DOWN',
      impact: 'Cell Down',
      new_site: '21SMG0011',
      old_site: 'OLD11',
      site_name: 'BCCH TWO',
      cluster: 'Semarang 2',
      pic: 'Budi TE',
      rts: 'RTS 2',
      start_time: '01/05/2026 | 10:05',
      start_timestamp: 0,
      remark: '',
      category: 'END SITE',
    },
    {
      status: 'DOWN',
      impact: 'Cell Down',
      new_site: '21SMG0012',
      old_site: 'OLD12',
      site_name: 'UNASSIGNED SITE',
      cluster: 'Demak',
      pic: '-',
      rts: 'RTS 3',
      start_time: '01/05/2026 | 10:10',
      start_timestamp: 0,
      remark: 'Waiting PLN',
      category: 'END SITE',
    },
  ];
  sites[1].remark = 'BCCH';

  const filterCfg = {
    ...DEFAULT_BLAST_FILTER_CONFIG,
    filterRemarkTrigger: false,
    enableEnva: true,
    enableStolen: true,
  };
  const pivotData = [
    { monitoring: 'STOLLEN', cluster: 'Semarang 1, Semarang 2', siteName: 'BATT SITE', newId: '21SMG0099' },
    { monitoring: 'NETECO', cluster: 'Semarang 1, Semarang 2', siteName: 'NETECO SITE', newId: '21SMG0098' },
  ];

  const groups = buildTeGroups({
    statusData: sites,
    netdroneData: [],
    pivotData,
    savedTeContacts: [{ name: 'Budi TE', cluster: 'Semarang 1', phone: '081234567890' }],
    regionFilter: 'ALL',
    selectionMap: {},
    filterConfig: filterCfg,
    formatConfig: DEFAULT_MSG_FORMAT,
  });

  assert.ok(groups['BUDI TE']);
  assert.equal(groups['BUDI TE'].phone, '081234567890');
  assert.equal(groups['BUDI TE'].cluster, 'Semarang 1, Semarang 2');
  assert.ok(groups['UNASSIGNED_DEMAK']);
  assert.equal(groups['UNASSIGNED_DEMAK'].name, '[Belum Ada TE] Demak');

  const count = getTeMessageItemCount(groups['BUDI TE'].sites, groups['BUDI TE'].cluster, {
    pivotData,
    selectionMap: {},
    filterConfig: filterCfg,
    formatConfig: DEFAULT_MSG_FORMAT,
  });
  assert.equal(count.total, 4);

  const text = generateTeMessage(groups['BUDI TE'].sites, groups['BUDI TE'].cluster, {
    pivotData,
    statusData: sites,
    selectionMap: {},
    filterConfig: filterCfg,
    formatConfig: DEFAULT_MSG_FORMAT,
  });

  assert.match(text, /\*STOLEN BATTERY :: 1\*/);
  assert.match(text, /\*SITEDOWN :: 1\*/);
  assert.match(text, /\*CELLDOWN BCCH :: 1\*/);
  assert.match(text, /\*ENVA NETECO :: 1\*/);
  assert.ok(text.indexOf('*STOLEN BATTERY') < text.indexOf('*SITEDOWN'));
  assert.ok(text.indexOf('*SITEDOWN') < text.indexOf('*ENVA NETECO'));
});

test('T027 generateShareBroadcastMessage builds *SITE DOWN VS POWER* layout using RTS + Traffic, folds NOKIA BCCH, and includes Pivot Link Down cleanly', () => {
  const msg = generateShareBroadcastMessage(
    [
      {
        status: 'DOWN',
        impact: 'Fully Down',
        vendor: 'HUAWEI',
        cluster: 'Batang Selatan',
        pic: 'TE PIC Should Not Leak',
        rts: 'Freeddy Daryanto',
        new_site: '14BAG0172',
        site_name: 'SANGUBANYU_BTG_MT',
        category: 'END SITE',
        traffic: 'HIGH',
        site_class: 'A',
        start_time: '2026-11-07 15:08:49',
        start_timestamp: 0,
        remark: 'team onsite stolen',
      },
      {
        status: 'DOWN',
        impact: 'Cell Down',
        vendor: 'NOKIA',
        cluster: 'Batang Timur',
        pic: 'TE PIC Two',
        rts: 'Freeddy Daryanto',
        new_site: '14KND0037',
        site_name: 'KANGKUNG_2_KND_PL',
        category: 'SMALL HUB SITE',
        traffic: 'VERY HIGH',
        site_class: 'B',
        start_time: '2026-11-09 11:15:20',
        start_timestamp: 0,
        remark: 'BCCH Missing',
      },
      {
        status: 'DOWN',
        impact: 'Cell Down',
        vendor: 'HUAWEI',
        cluster: 'Batang Barat',
        pic: 'TE PIC Three',
        rts: 'Puji Indriyanto',
        new_site: '14BAG0049',
        site_name: 'KENCONOREJO_MT',
        category: 'SMALL HUB SITE',
        traffic: '',
        site_class: 'C',
        start_time: '2026-11-06 17:04:00',
        start_timestamp: 0,
        remark: '0',
      },
    ],
    {
      region: 'CJN',
      formatConfig: DEFAULT_BC_FORMAT,
      enableNetdrone: false,
      pivotData: [
        {
          monitoring: 'STOLLEN',
          system: 'HUAWEI',
          cluster: 'Batang',
          newId: '14BAG0999',
          siteName: 'STOLEN SITE',
          tanggal: '2026-11-09 10:00:00',
          teName: 'Budi',
          rtsName: 'RTS 1',
        },
        {
          monitoring: 'LINK DOWN',
          system: 'HUAWEI',
          cluster: 'Batang Timur',
          newId: '14KND0076',
          siteName: 'PATEBON_EP',
          tanggal: '2026-11-05 20:39:46',
          ring: 'RING-01 | SMG-PTBN-EN1-C516Z - SMG-CPRG-EN1-C506Z',
          hubType: 'SMALL HUB SITE',
          traffic: 'VERY HIGH',
          priorityLabel: 'VERY HIGH',
          teName: 'TE PIC Four',
          rtsName: 'Freeddy Daryanto',
        },
        {
          monitoring: 'POWER NOW',
          system: 'HUAWEI',
          cluster: 'Batang Barat',
          newId: '14BAG0040',
          siteName: 'KLIDANG_WETAN_TB',
          tanggal: '2026-11-09 17:15:47',
          hubType: 'END SITE',
          traffic: 'HIGH',
          priorityLabel: 'HIGH',
          teName: 'TE PIC Five',
          rtsName: 'Puji Indriyanto',
          remark: '',
        },
      ],
      nowDate: new Date(2026, 10, 12, 9, 45, 0), // 09:45 -> rounds to 10:00 (even hour)
    }
  );

  assert.match(msg, /^\*SITE DOWN VS POWER CJN 12-Nov-2026 10:00\*/);
  assert.match(msg, /\*TOTAL SITEDOWN : 1\*/);
  assert.match(msg, /\*SITE DOWN MOCN HUAWEI : 1\*/);
  assert.match(
    msg,
    /Freeddy Daryanto \/ Batang Selatan \/ 14BAG0172 \/ SANGUBANYU_BTG_MT \/ END SITE \/ HIGH \/ 2026-11-07 15:08:49 \| team onsite stolen/
  );
  assert.doesNotMatch(msg, /TE PIC Should Not Leak|TE PIC Four|TE PIC Five/);
  assert.match(msg, /\*Link Down\*/);
  assert.match(
    msg,
    /Freeddy Daryanto \/ Batang Timur \/ 14KND0076 \/ PATEBON_EP \/ SMALL HUB SITE \/ VERY HIGH \/ 2026-11-05 20:39:46 \| SMG-PTBN-EN1-C516Z - SMG-CPRG-EN1-C506Z/
  );
  assert.match(msg, /\*ENVA POWER HUAWEI : 1\*/);
  assert.match(msg, /Puji Indriyanto \/ Batang Barat \/ 14BAG0040 \/ KLIDANG_WETAN_TB \/ END SITE \/ HIGH \/ 2026-11-09 17:15:47 \| $/m);
  assert.match(msg, /\*CELL DOWN MOCN HUAWEI : 1\*/);
  assert.match(msg, /Puji Indriyanto \/ Batang Barat \/ 14BAG0049 \/ KENCONOREJO_MT \/ SMALL HUB SITE \/ - \/ 2026-11-06 17:04:00 \| 0/);
  assert.match(msg, /\*CELL DOWN MOCN NOKIA : 1\*/);
  assert.doesNotMatch(msg, /ALARM STOLLEN BATTERY|INDIKASI CABLE STOLLEN|CELL DOWN BCCH Missing NOKIA/);

  // Odd hour also preserves remarks across site entries alongside *Link Down* link pair and section order
  const oddHourMsg = generateShareBroadcastMessage(
    [
      {
        status: 'DOWN',
        impact: 'Fully Down',
        vendor: 'HUAWEI',
        cluster: 'Semarang',
        pic: 'Andi TE',
        rts: 'Jujuk Ahmad Afif',
        new_site: '14SMG0001',
        site_name: 'SITE HUA',
        category: 'END SITE',
        traffic: 'HIGH',
        start_time: '2026-11-07 08:00:00',
        start_timestamp: 0,
        remark: 'Check genset',
      },
    ],
    {
      region: 'CJN',
      formatConfig: DEFAULT_BC_FORMAT,
      pivotData: [
        {
          monitoring: 'LINK DOWN',
          system: 'HUAWEI',
          cluster: 'Kendal',
          newId: '14KDL0001',
          siteName: 'KENDAL LINK',
          tanggal: '2026-11-07 08:05:00',
          link: 'KDL-A - KDL-B',
          teName: 'Budi TE',
          rtsName: 'Puji Indriyanto',
        },
      ],
      nowDate: new Date(2026, 10, 12, 10, 45, 0), // 10:45 -> rounds to 11:00
    }
  );
  assert.match(oddHourMsg, /Jujuk Ahmad Afif \/ Semarang.*14SMG0001.*\| Check genset/);
  assert.match(oddHourMsg, /Puji Indriyanto \/ Kendal.*KENDAL LINK.*\| KDL-A - KDL-B/);
});

test('006 resolveBroadcastStatuses prefers synced statusData + local remark overrides cleanly', async () => {
  const { resolveBroadcastStatuses } = await import(
    '../../../src/features/remarks/logic/remark-override-service.js'
  );
  const storage = createMemoryStorage({
    cjhelper_remark_overrides: JSON.stringify({ '14SMG0001': 'test' }),
  });

  let fallbackCalled = false;
  const fromStore = await resolveBroadcastStatuses({
    statusData: [{ status: 'DOWN', new_site: '14SMG0001', remark: 'Follow Up Team' }],
    storageAdapter: storage,
    fetchRawStatuses: async () => {
      fallbackCalled = true;
      return [];
    },
  });
  assert.equal(fallbackCalled, false);
  assert.equal(fromStore[0].remark, 'test');

  const fromFallback = await resolveBroadcastStatuses({
    statusData: [],
    storageAdapter: storage,
    fetchRawStatuses: async () => [
      { status: 'DOWN', new_site: '14SMG0001', remark: 'Follow Up Team' },
      { status: 'DOWN', new_site: '14SMG0002', remark: '' },
    ],
  });
  assert.equal(fromFallback[0].remark, 'test');
  assert.equal(fromFallback[1].remark, 'Follow Up Team');
});

test('T027 daily broadcast logs reset on new date and format newest-first', () => {
  const storage = createMemoryStorage();
  const today = '12/11/2026';

  assert.deepEqual(loadBroadcastLogs(storage, today), []);

  let logs = appendBroadcastLog(storage, [], {
    success: 2,
    total: 2,
    groups: ['Group A', 'Group B'],
    dateStr: today,
    timeStr: '09.00.00',
  });
  logs = appendBroadcastLog(storage, logs, {
    success: 1,
    total: 2,
    groups: ['Group C', 'Group D'],
    dateStr: today,
    timeStr: '10.00.00',
  });

  assert.equal(loadBroadcastLogs(storage, today).length, 2);
  assert.deepEqual(loadBroadcastLogs(storage, '13/11/2026'), []);

  const display = formatBroadcastLogsDisplay(logs);
  const lines = display.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /\[10\.00\.00\].*⚠️.*1\/2 berhasil.*Group C, Group D/);
  assert.match(lines[1], /\[09\.00\.00\].*✅.*2\/2 berhasil.*Group A, Group B/);
});

test('T027 WA session polling interval and presentation states map accurately', () => {
  assert.equal(resolveSessionPollInterval({ status: 'CONNECTED', isQrModalOpen: false }), 10000);
  assert.equal(resolveSessionPollInterval({ status: 'QR_READY', isQrModalOpen: false }), 1500);
  assert.equal(resolveSessionPollInterval({ status: 'DISCONNECTED', isQrModalOpen: true }), 1500);
  assert.equal(resolveSessionPollInterval({ status: 'DISCONNECTED', isStarting: true }), 1000);

  const qrUrl = buildQrCodeImageUrl('abc+123');
  assert.equal(qrUrl, 'https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=abc%2B123');

  const connected = getWaSessionPresentation({ status: 'CONNECTED', qr: null });
  assert.equal(connected.headerText, 'CONNECTED');
  assert.equal(connected.canSend, true);
  assert.equal(connected.showQr, false);

  const qrReady = getWaSessionPresentation({ status: 'QR_READY', qr: 'qr-payload' });
  assert.equal(qrReady.headerText, 'SCAN QR');
  assert.equal(qrReady.canSend, false);
  assert.equal(qrReady.showQr, true);
});

test('011 Telegram TXT config, signature deduplication, split parser, and sequential two-message dispatch work cleanly', async () => {
  const storage = createMemoryStorage();
  const initialCfg = loadTelegramTxtConfig(storage);
  assert.equal(initialCfg.enabled, false);
  assert.equal(Object.keys(STORAGE_KEYS).length, 11);

  const savedCfg = saveTelegramTxtConfig(storage, {
    enabled: true,
    folderPath: 'C:\\Users\\Aldo\\Downloads\\Telegram Desktop',
    linkDownMarker: '*UPDATE LINK DOWN*|*LINK DOWN*',
  });
  assert.equal(savedCfg.enabled, true);
  assert.equal(storage.getJson(TELEGRAM_TXT_CONFIG_KEY).folderPath, savedCfg.folderPath);

  const payload = {
    file_name: 'broadcast_1000.txt',
    file_path: 'C:\\Users\\Aldo\\Downloads\\Telegram Desktop\\broadcast_1000.txt',
    modified_ms: 1797999999000,
    size_bytes: 512,
    content: [
      '\uFEFF*SITE DOWN VS POWER CJN 23-Dec-2026 10:00*',
      '▶️ Site A',
      '---',
      '*UPDATE LINK DOWN*',
      '🔗 Link Segment A - B',
    ].join('\n'),
  };

  assert.equal(shouldProcessTelegramTxt(payload, savedCfg), true);
  const sig = buildTelegramTxtSignature(payload);
  assert.equal(
    shouldProcessTelegramTxt(payload, { ...savedCfg, lastProcessedSignature: sig }),
    false
  );

  const split = splitTelegramBroadcastMessages(payload.content, savedCfg.linkDownMarker);
  assert.equal(split.hasSplit, true);
  assert.equal(
    split.siteDownMessage,
    '*SITE DOWN VS POWER CJN 23-Dec-2026 10:00*\n▶️ Site A'
  );
  assert.equal(split.linkDownMessage, '*UPDATE LINK DOWN*\n🔗 Link Segment A - B');

  const singleOnly = splitTelegramBroadcastMessages('*SITE DOWN ONLY*\n▶️ Site X');
  assert.equal(singleOnly.hasSplit, false);
  assert.equal(singleOnly.linkDownMessage, '');

  const queue = buildSequentialBroadcastQueue(split);
  assert.equal(queue.length, 2);

  const sentCalls = [];
  const pauseCalls = [];
  const dispatchResult = await dispatchSequentialGroupBroadcast({
    group: { group_id: '123@g.us', group_name: 'NOC CJN' },
    messages: queue,
    sendWhatsApp: async (req) => {
      sentCalls.push(req.targets[0]);
      return { success: 1 };
    },
    delayFn: async (ms) => {
      pauseCalls.push(ms);
    },
    messagePauseMs: 900,
  });

  assert.equal(dispatchResult.sentCount, 1);
  assert.equal(sentCalls.length, 2);
  assert.match(sentCalls[0].message, /\*SITE DOWN VS POWER/);
  assert.match(sentCalls[1].message, /\*UPDATE LINK DOWN\*/);
  assert.deepEqual(pauseCalls, [900]);

  const tabHtml = renderWhatsAppBroadcastTab();
  assert.match(tabHtml, /id="chk-wa-tg-watch"/);
  assert.match(tabHtml, /id="txt-wa-tg-marker"/);
  assert.match(tabHtml, /id="txt-wa-linkdown-preview"/);
  assert.match(tabHtml, /data-val="COMPILED"/);
});

test('012 real Telegram TXT format splits on *UPDATE RING POTENSI ISOLATED*, trims trailing ========, and resolves region tokens', () => {
  assert.equal(resolveTelegramTxtRegionToken('CJN'), '-cjn-');
  assert.equal(resolveTelegramTxtRegionToken('cjs'), '-cjs-');
  assert.equal(resolveTelegramTxtRegionToken('COMPILED'), '-compiled-');

  // Auto-upgrades legacy 011 marker stored before 012
  const storage = createMemoryStorage({
    [TELEGRAM_TXT_CONFIG_KEY]: JSON.stringify({
      enabled: true,
      folderPath: 'C:\\Users\\Aldo\\Downloads\\Telegram Desktop',
      linkDownMarker: '*UPDATE LINK DOWN*|*LINK DOWN*|UPDATE LINK DOWN|LINK DOWN',
    }),
  });
  const upgraded = loadTelegramTxtConfig(storage);
  assert.match(upgraded.linkDownMarker, /\*UPDATE RING POTENSI ISOLATED\*/);

  const realSample = [
    '*SITE DOWN VS POWER CENTRAL JAVA NORTH 23-Dec-2026 10:00*',
    '*TOTAL SITEDOWN : 29*',
    '',
    '*SITE DOWN : 29*',
    '▶️ Freeddy Daryanto / Batang Utara / 14BAG0095 / Follow Up Team',
    '',
    '*ENVA POWER : 30*',
    '▶️ Puji Indriyanto / Batang Barat / 14BAG0024 / ',
    '',
    '*CELL DOWN : 12*',
    '▶️ Jujuk Ahmad Afif / Purwodadi Barat 2 / 14DMK0019 / Follow Up Team',
    '',
    '*UPDATE RING POTENSI ISOLATED*',
    '*Arya Gathot Sasangka*',
    '*Site impact: 3 site* | (LINK DOWN | UNI) 14BRS0043_KUBANGJATI_PS',
    '⇄ (POWER) 14BRS0051_BAROS_BRS_TB',
    '============',
  ].join('\n');

  const split = splitTelegramBroadcastMessages(realSample, upgraded.linkDownMarker);
  assert.equal(split.hasSplit, true);
  assert.match(split.siteDownMessage, /\*SITE DOWN : 29\*/);
  assert.match(split.siteDownMessage, /\*ENVA POWER : 30\*/);
  assert.match(split.siteDownMessage, /\*CELL DOWN : 12\*/);
  assert.doesNotMatch(split.siteDownMessage, /\*UPDATE RING POTENSI ISOLATED\*/);

  assert.ok(split.linkDownMessage.startsWith('*UPDATE RING POTENSI ISOLATED*'));
  assert.doesNotMatch(split.linkDownMessage, /============/);
});

test('013 RTS broadcast routing normalizes group config, filters Telegram TXT & Share WA payloads, recalculates totals, and skips zero-outage RTS', () => {
  assert.deepEqual(
    parseRtsNamesInput(' Freeddy Daryanto,  Arya Gathot Sasangka ; freeddy daryanto '),
    ['Freeddy Daryanto', 'Arya Gathot Sasangka']
  );

  assert.deepEqual(normalizeWaGroupRouting({ group_id: '1@g.us', group_name: 'Internal Main' }), {
    group_id: '1@g.us',
    group_name: 'Internal Main',
    scope: 'main',
    rts_names: [],
  });

  assert.deepEqual(
    normalizeWaGroupRouting({
      group_id: '2@g.us',
      group_name: 'Empty RTS Falls Back',
      scope: 'rts',
      rts_names: [],
    }),
    {
      group_id: '2@g.us',
      group_name: 'Empty RTS Falls Back',
      scope: 'main',
      rts_names: [],
    }
  );

  const siteDownTxt = [
    '*SITE DOWN VS POWER CENTRAL JAVA NORTH 23-Dec-2026 10:00*',
    '*TOTAL SITEDOWN : 3*',
    '',
    '*SITE DOWN : 3*',
    '▶️ Freeddy Daryanto / Batang Utara / 14BAG0095 / Follow Up Team',
    '⚠️ Arya Gathot Sasangka / Brebes Selatan / 14BRS0011 / Team onsite',
    '▶️ Jujuk Ahmad Afif / Grobogan / 14GRO0014 / Follow Up Team',
    '',
    '*ENVA POWER : 2*',
    '▶️ Freeddy Daryanto / Batang Barat / 14BAG0024 / Battery backup',
    '▶️ Puji Indriyanto / Pekalongan / 14PKL0009 / PLN Off',
    '',
    '*CELL DOWN : 1*',
    '▶️ Puji Indriyanto / Pemalang / 14PML0001 / Cell Down',
  ].join('\n');

  const linkDownTxt = [
    '*UPDATE RING POTENSI ISOLATED*',
    '*Arya Gathot Sasangka*',
    '*Site impact: 3 site* | (LINK DOWN | UNI) 14BRS0043_KUBANGJATI_PS',
    '⇄ (POWER) 14BRS0051_BAROS_BRS_TB',
    '',
    '*Jujuk Ahmad Afif*',
    '*Site impact: 1 site* | (LINK DOWN) 14GRO0099_RING',
  ].join('\n');

  const knownRts = collectKnownRtsNames({
    statusData: [{ rts: 'Densi Fajar Kurniawan' }],
    siteDownText: siteDownTxt,
    linkDownText: linkDownTxt,
  });
  assert.ok(knownRts.includes('Freeddy Daryanto'));
  assert.ok(knownRts.includes('Arya Gathot Sasangka'));
  assert.ok(knownRts.includes('Densi Fajar Kurniawan'));

  // Main group receives exact unmodified payloads
  const mainResolved = resolveGroupBroadcastMessages({
    group: { group_id: 'main@g.us', group_name: 'Internal Utama', scope: 'main', rts_names: [] },
    siteDownMessage: siteDownTxt,
    linkDownMessage: linkDownTxt,
  });
  assert.equal(mainResolved.skipped, false);
  assert.equal(mainResolved.messages.length, 2);
  assert.equal(mainResolved.messages[0], siteDownTxt);
  assert.equal(mainResolved.messages[1], linkDownTxt);

  // Single RTS group recalculates totals & drops zero-match buckets
  const singleRtsFiltered = filterSiteDownMessageForRts(siteDownTxt, ['freeddy daryanto']);
  assert.match(singleRtsFiltered, /\*TOTAL SITEDOWN : 1\*/);
  assert.match(singleRtsFiltered, /\*SITE DOWN : 1\*/);
  assert.match(singleRtsFiltered, /\*ENVA POWER : 1\*/);
  assert.doesNotMatch(singleRtsFiltered, /\*CELL DOWN/);
  assert.doesNotMatch(singleRtsFiltered, /Arya Gathot Sasangka/);

  // Multi-RTS group combines Part 1 & Part 2 cleanly
  const multiResolved = resolveGroupBroadcastMessages({
    group: {
      group_id: 'multi@g.us',
      group_name: 'Grup Tegal-Grobogan',
      scope: 'rts',
      rts_names: ['Arya Gathot Sasangka', 'Jujuk Ahmad Afif'],
    },
    siteDownMessage: siteDownTxt,
    linkDownMessage: linkDownTxt,
  });
  assert.equal(multiResolved.skipped, false);
  assert.equal(multiResolved.messages.length, 2);
  assert.match(multiResolved.messages[0], /\*TOTAL SITEDOWN : 2\*/);
  assert.match(multiResolved.messages[0], /\*SITE DOWN : 2\*/);
  assert.doesNotMatch(multiResolved.messages[0], /ENVA POWER/);
  assert.match(multiResolved.messages[1], /\*UPDATE RING POTENSI ISOLATED\*/);
  assert.match(multiResolved.messages[1], /\*Arya Gathot Sasangka\*/);
  assert.match(multiResolved.messages[1], /\*Jujuk Ahmad Afif\*/);

  // Generate Share WA multi-vendor format filtering
  const shareWaMsg = [
    '*SITE DOWN VS POWER CJN 23-Dec-2026 10:00*',
    '*TOTAL SITEDOWN : 3*',
    '',
    '*SITE DOWN MOCN HUAWEI : 2*',
    '▶️ Imam Suryadi / Bumiayu 2 / 14PWT0110 / SMALL HUB SITE / HIGH / 2026-12-23 | FU Team',
    '▶️ Sriyono / Wonogiri 2 / 14WNG0137 / END SITE / MEDIUM / 2026-12-23 | ',
    '',
    '*SITE DOWN MOCN NOKIA : 1*',
    '▶️ Dwi Sri Murdoko / Magelang 2 / 14MKG0096 / SMALL HUB SITE / HIGH / 2026-12-23 | FU Team',
  ].join('\n');
  const shareWaForImam = filterSiteDownMessageForRts(shareWaMsg, ['Imam Suryadi']);
  assert.match(shareWaForImam, /\*TOTAL SITEDOWN : 1\*/);
  assert.match(shareWaForImam, /\*SITE DOWN MOCN HUAWEI : 1\*/);
  assert.doesNotMatch(shareWaForImam, /\*SITE DOWN MOCN NOKIA/);

  // Ring-only match skips empty Part 1 and delivers only Part 2
  assert.equal(filterLinkDownMessageForRts(linkDownTxt, ['Arya Gathot Sasangka']).includes('*Jujuk Ahmad Afif*'), false);

  // Zero-outage RTS gets skipped automatically
  const skippedResolved = resolveGroupBroadcastMessages({
    group: {
      group_id: 'solo@g.us',
      group_name: 'RTS Solo Quiet',
      scope: 'rts',
      rts_names: ['Densi Fajar Kurniawan'],
    },
    siteDownMessage: siteDownTxt,
    linkDownMessage: linkDownTxt,
  });
  assert.equal(skippedResolved.skipped, true);
  assert.deepEqual(skippedResolved.messages, []);

  // Broadcast preview scope banner renders in template
  const tabHtml = renderWhatsAppBroadcastTab();
  assert.match(tabHtml, /id="wa-preview-scope-banner"/);
  assert.match(tabHtml, /id="btn-wa-exit-group-preview"/);
});

