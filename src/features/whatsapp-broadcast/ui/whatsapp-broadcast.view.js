import { bindSegmentedControl } from '../../../shared/ui/segmented-control.js';
import { escapeHtml, getElementById } from '../../../shared/utils/dom-helpers.js';
import { flashTemporaryFeedback } from '../../../shared/utils/feedback.js';
import { loadFormatConfig } from '../../messages/logic/format-config.js';
import {
  appendBroadcastLog,
  formatBroadcastLogsDisplay,
  getTodayLogDateString,
  loadBroadcastLogs,
} from '../logic/broadcast-log-service.js';
import { generateShareBroadcastMessage } from '../logic/te-message-generator.js';
import {
  normalizeWaGroupRouting,
  resolveGroupBroadcastMessages,
} from '../logic/rts-broadcast-router.js';
import { resolveBroadcastStatuses } from '../../remarks/logic/remark-override-service.js';
import {
  buildSequentialBroadcastQueue,
  buildTelegramTxtSignature,
  dispatchSequentialGroupBroadcast,
  loadTelegramTxtConfig,
  resolveTelegramTxtRegionToken,
  saveTelegramTxtConfig,
  shouldProcessTelegramTxt,
  splitTelegramBroadcastMessages,
} from '../logic/telegram-txt-service.js';
import {
  WA_POLL_INTERVALS,
  createWaSessionPoller,
} from '../logic/wa-session-service.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TG_WATCH_POLL_MS = 4000;

/**
 * Controls the WhatsApp Broadcast tab (`#tab-wa`), session polling, target groups, and logs.
 */
export function mountWhatsAppBroadcastView({
  appStore,
  tauriBridge,
  storageAdapter,
  clipboardAdapter,
  qrModalView,
  filterState,
}) {
  const regionSeg = getElementById('wa-region-seg');
  const statusDot = getElementById('srv-dot-indicator');
  const statusTextEl = getElementById('wa-status-text');
  const btnWaStatus = getElementById('btn-wa-status');
  const btnWaStart = getElementById('btn-wa-start');
  const btnWaReset = getElementById('btn-wa-reset');
  const chkNetdrone = getElementById('chk-wa-enable-netdrone');
  const btnGenWa = getElementById('btn-gen-wa');
  const txtPreview = getElementById('txt-wa-preview');
  const charCountEl = getElementById('wa-char-count');
  const btnCopyWa = getElementById('btn-copy-wa');
  const chkTgWatch = getElementById('chk-wa-tg-watch');
  const btnTgFolder = getElementById('btn-wa-tg-folder');
  const tgFolderLabel = getElementById('wa-tg-folder-label');
  const txtTgMarker = getElementById('txt-wa-tg-marker');
  const btnTgSync = getElementById('btn-wa-tg-sync');
  const tgStatusEl = getElementById('wa-tg-status');
  const previewScopeBanner = getElementById('wa-preview-scope-banner');
  const previewScopeTextEl = getElementById('wa-preview-scope-text');
  const btnExitGroupPreview = getElementById('btn-wa-exit-group-preview');
  const linkDownPanel = getElementById('wa-linkdown-panel');
  const txtLinkDownPreview = getElementById('txt-wa-linkdown-preview');
  const linkDownCharCountEl = getElementById('wa-linkdown-char-count');
  const btnCopyLinkDown = getElementById('btn-wa-copy-linkdown');
  const btnClearLinkDown = getElementById('btn-wa-clear-linkdown');
  const targetCountEl = getElementById('wa-target-count');
  const targetsTbody = getElementById('wa-targets-tbody');
  const btnWaSend = getElementById('btn-wa-send');
  const logDateMain = getElementById('wa-bc-log-date-main');
  const logBoxMain = getElementById('wa-bc-log-box-main');

  const progressContainer = getElementById('wa-bc-progress-container');
  const progressStatus = getElementById('wa-bc-progress-status');
  const progressPercent = getElementById('wa-bc-progress-percent');
  const progressFill = getElementById('wa-bc-progress-fill');
  const btnCloseFloating = getElementById('btn-close-bc-floating');

  let waRegion = 'CJN';
  let hideProgressTimer = null;
  let broadcastLogs = loadBroadcastLogs(storageAdapter);
  let tgConfig = loadTelegramTxtConfig(storageAdapter);
  let tgWatchTimer = null;
  let isTgSyncInFlight = false;
  let isPreviewFromTelegramTxt = false;
  let mainSiteDownText = '';
  let mainLinkDownText = '';
  let inspectedGroupId = '';

  function setStatusIndicatorOnline(isOnline) {
    if (!statusDot) return;
    statusDot.classList.toggle('srv-on', Boolean(isOnline));
    statusDot.classList.toggle('srv-off', !isOnline);
  }

  function applySessionPresentation(presentation) {
    if (!presentation) return;

    if (statusTextEl) {
      statusTextEl.textContent = presentation.headerText;
      statusTextEl.classList.remove('text-grn', 'text-amb', 'text-red');
      statusTextEl.classList.add(presentation.headerToneClass);
    }

    setStatusIndicatorOnline(presentation.isOnline);
    if (btnWaSend) {
      btnWaSend.disabled = !presentation.canSend;
    }

    qrModalView.renderSessionState(presentation);
    appStore.setState({ waServerStatus: presentation.status });
  }

  const sessionPoller = createWaSessionPoller({
    fetchStatus: () => tauriBridge.getWhatsAppStatus(),
    isModalOpen: () => qrModalView.isOpen(),
    onUpdate: applySessionPresentation,
    onError: () => {
      if (statusTextEl) {
        statusTextEl.textContent = 'DISCONNECTED';
        statusTextEl.classList.remove('text-grn', 'text-amb');
        statusTextEl.classList.add('text-red');
      }
      setStatusIndicatorOnline(false);
      if (btnWaSend) btnWaSend.disabled = true;
    },
  });

  if (regionSeg) {
    bindSegmentedControl(
      regionSeg,
      (nextVal) => {
        waRegion = nextVal || 'CJN';
        if (isPreviewFromTelegramTxt || tgConfig.enabled) {
          syncTelegramTxt({ force: true });
        } else if (txtPreview?.value?.trim()) {
          generateSharePreview({ manual: true });
        }
      },
      { buttonSelector: '.pill' }
    );
  }

  if (chkNetdrone) {
    chkNetdrone.checked = Boolean(filterState.config.enableNetdrone);
    chkNetdrone.addEventListener('change', () => {
      btnGenWa?.click();
    });
  }

  function updateCharCount() {
    if (!txtPreview || !charCountEl) return;
    const value = txtPreview.value || '';
    const lines = value ? value.split('\n').length : 0;
    charCountEl.textContent = `${value.length} karakter | ${lines} baris`;
  }

  function updateLinkDownCount() {
    const value = txtLinkDownPreview?.value || '';
    const lines = value ? value.split('\n').length : 0;
    if (linkDownCharCountEl) {
      linkDownCharCountEl.textContent = `${value.length} karakter | ${lines} baris`;
    }
    if (linkDownPanel) {
      linkDownPanel.classList.toggle('hidden', !value.trim());
    }
  }

  function updateTargetRowHighlight() {
    if (!targetsTbody) return;
    const rows = targetsTbody.querySelectorAll('tr[data-group-id]');
    for (const row of rows) {
      row.classList.toggle(
        'wa-target-row-active',
        Boolean(inspectedGroupId) && row.dataset.groupId === inspectedGroupId
      );
    }
  }

  function applyPreviewPresentation() {
    const savedGroups = (appStore.getState('waSavedGroups') || []).map(normalizeWaGroupRouting);
    const inspectedGroup = inspectedGroupId
      ? savedGroups.find((item) => item.group_id === inspectedGroupId) || null
      : null;

    if (!inspectedGroup) {
      inspectedGroupId = '';
      if (previewScopeBanner) previewScopeBanner.classList.add('hidden');
      if (txtPreview) {
        txtPreview.readOnly = false;
        txtPreview.value = mainSiteDownText;
        updateCharCount();
      }
      if (txtLinkDownPreview) {
        txtLinkDownPreview.readOnly = false;
        txtLinkDownPreview.value = mainLinkDownText;
        updateLinkDownCount();
      }
      updateTargetRowHighlight();
      return;
    }

    const resolved = resolveGroupBroadcastMessages({
      group: inspectedGroup,
      siteDownMessage: mainSiteDownText,
      linkDownMessage: mainLinkDownText,
    });

    if (previewScopeBanner) previewScopeBanner.classList.remove('hidden');
    if (previewScopeTextEl) {
      if (resolved.scope === 'main') {
        previewScopeTextEl.textContent = `Preview: ${inspectedGroup.group_name} (UTAMA — Semua RTS)`;
      } else if (resolved.skipped) {
        previewScopeTextEl.textContent = `Preview: ${inspectedGroup.group_name} (RTS: ${resolved.rtsNames.join(', ') || '-'}) — 0 down (akan dilewati)`;
      } else {
        previewScopeTextEl.textContent = `Preview: ${inspectedGroup.group_name} (RTS: ${resolved.rtsNames.join(', ')})`;
      }
    }

    if (txtPreview) {
      txtPreview.readOnly = true;
      txtPreview.value = resolved.siteDownMessage;
      updateCharCount();
    }
    if (txtLinkDownPreview) {
      txtLinkDownPreview.readOnly = true;
      txtLinkDownPreview.value = resolved.linkDownMessage;
      updateLinkDownCount();
    }
    updateTargetRowHighlight();
  }

  if (btnExitGroupPreview) {
    btnExitGroupPreview.addEventListener('click', () => {
      inspectedGroupId = '';
      applyPreviewPresentation();
    });
  }

  if (txtPreview) {
    txtPreview.addEventListener('input', () => {
      if (!inspectedGroupId) {
        mainSiteDownText = txtPreview.value || '';
      }
      updateCharCount();
    });
  }

  if (txtLinkDownPreview) {
    txtLinkDownPreview.addEventListener('input', () => {
      if (!inspectedGroupId) {
        mainLinkDownText = txtLinkDownPreview.value || '';
      }
      updateLinkDownCount();
    });
  }

  function updateTgFolderPresentation() {
    if (!tgFolderLabel) return;
    const folder = tgConfig.folderPath || 'Downloads\\Telegram Desktop';
    const parts = folder.split(/[/\\]/).filter(Boolean);
    tgFolderLabel.textContent = parts.slice(-2).join('\\') || folder;
    tgFolderLabel.title = folder;
  }

  async function resolveWatchFolder() {
    if (tgConfig.folderPath) return tgConfig.folderPath;
    if (typeof tauriBridge?.getDefaultTelegramDownloadDir !== 'function') return '';
    try {
      const resolved = await tauriBridge.getDefaultTelegramDownloadDir();
      if (resolved) {
        tgConfig = saveTelegramTxtConfig(storageAdapter, { folderPath: resolved });
        updateTgFolderPresentation();
      }
      return resolved || '';
    } catch {
      return '';
    }
  }

  async function syncTelegramTxt({ force = false } = {}) {
    if (isTgSyncInFlight || typeof tauriBridge?.scanLatestTelegramTxt !== 'function') return;
    isTgSyncInFlight = true;
    try {
      const watchFolder = await resolveWatchFolder();
      if (!watchFolder) {
        if (tgStatusEl) tgStatusEl.textContent = 'Folder belum diatur';
        return;
      }

      const regionToken = resolveTelegramTxtRegionToken(waRegion);
      const payload = await tauriBridge.scanLatestTelegramTxt(watchFolder, regionToken);
      if (!payload) {
        if (force && tgStatusEl) {
          tgStatusEl.textContent = `Tidak ada file .txt (${waRegion})`;
        }
        return;
      }

      if (!force && !shouldProcessTelegramTxt(payload, tgConfig)) {
        return;
      }

      const split = splitTelegramBroadcastMessages(payload.content, tgConfig.linkDownMarker);
      mainSiteDownText = split.siteDownMessage;
      mainLinkDownText = split.linkDownMessage;
      isPreviewFromTelegramTxt = true;
      applyPreviewPresentation();
      tgConfig = saveTelegramTxtConfig(storageAdapter, {
        lastProcessedSignature: buildTelegramTxtSignature(payload),
      });

      if (tgStatusEl) {
        const modeLabel = split.hasSplit ? '2 bagian (SD + Link)' : '1 bagian';
        tgStatusEl.textContent = `✓ ${payload.file_name} (${modeLabel})`;
      }
    } catch (err) {
      if (tgStatusEl) tgStatusEl.textContent = `Error: ${err}`;
    } finally {
      isTgSyncInFlight = false;
    }
  }

  function applyTgWatchTimer() {
    if (tgWatchTimer) {
      clearInterval(tgWatchTimer);
      tgWatchTimer = null;
    }
    if (tgConfig.enabled) {
      syncTelegramTxt({ force: false });
      tgWatchTimer = setInterval(() => {
        syncTelegramTxt({ force: false });
      }, TG_WATCH_POLL_MS);
    }
  }

  if (chkTgWatch) {
    chkTgWatch.checked = Boolean(tgConfig.enabled);
    chkTgWatch.addEventListener('change', () => {
      tgConfig = saveTelegramTxtConfig(storageAdapter, { enabled: chkTgWatch.checked });
      if (tgStatusEl) {
        tgStatusEl.textContent = chkTgWatch.checked ? 'Auto-watch aktif' : 'Idle';
      }
      applyTgWatchTimer();
    });
  }

  if (txtTgMarker) {
    txtTgMarker.value = tgConfig.linkDownMarker;
    txtTgMarker.addEventListener('change', () => {
      tgConfig = saveTelegramTxtConfig(storageAdapter, { linkDownMarker: txtTgMarker.value });
      if (isPreviewFromTelegramTxt) {
        syncTelegramTxt({ force: true });
      }
    });
  }

  if (btnTgFolder) {
    btnTgFolder.addEventListener('click', async () => {
      if (typeof tauriBridge?.pickTelegramWatchFolder !== 'function') return;
      try {
        const picked = await tauriBridge.pickTelegramWatchFolder();
        if (!picked) return;
        tgConfig = saveTelegramTxtConfig(storageAdapter, {
          folderPath: picked,
          lastProcessedSignature: '',
        });
        updateTgFolderPresentation();
        await syncTelegramTxt({ force: true });
      } catch (err) {
        if (tgStatusEl) tgStatusEl.textContent = `Folder error: ${err}`;
      }
    });
  }

  if (btnTgSync) {
    btnTgSync.addEventListener('click', () => {
      syncTelegramTxt({ force: true });
    });
  }

  if (btnCopyLinkDown) {
    btnCopyLinkDown.addEventListener('click', async () => {
      const value = txtLinkDownPreview?.value || '';
      if (!value) return;
      await clipboardAdapter.writeText(value);
      flashTemporaryFeedback(btnCopyLinkDown, '✓ Copied!');
    });
  }

  if (btnClearLinkDown) {
    btnClearLinkDown.addEventListener('click', () => {
      inspectedGroupId = '';
      mainLinkDownText = '';
      applyPreviewPresentation();
    });
  }

  async function generateSharePreview({ manual = false } = {}) {
    try {
      const state = appStore.getState();
      const statuses = await resolveBroadcastStatuses({
        statusData: state.statusData,
        storageAdapter,
        fetchRawStatuses: () => tauriBridge.checkSiteStatus(),
      });
      const formatConfig = loadFormatConfig(storageAdapter, 'bc');
      const waText = generateShareBroadcastMessage(statuses, {
        region: waRegion,
        formatConfig,
        netdroneData: state.netdroneData || [],
        pivotData: state.pivotData || [],
        enableNetdrone: chkNetdrone ? chkNetdrone.checked : false,
      });

      mainSiteDownText = waText;
      if (manual) {
        mainLinkDownText = '';
      }
      isPreviewFromTelegramTxt = false;
      applyPreviewPresentation();
    } catch (err) {
      console.error('Failed generating WA share text:', err);
    }
  }

  if (btnGenWa) {
    btnGenWa.addEventListener('click', () => generateSharePreview({ manual: true }));
  }

  if (btnCopyWa) {
    btnCopyWa.addEventListener('click', async () => {
      const value = txtPreview?.value || '';
      if (!value) return;
      await clipboardAdapter.writeText(value);
      flashTemporaryFeedback(btnCopyWa, '✓ Copied!');
    });
  }

  function updateTargetCount() {
    if (!targetCountEl) return;
    const count = document.querySelectorAll('.wa-target-chk:checked').length;
    targetCountEl.textContent = `${count} grup terpilih`;
  }

  function renderWaTargets(savedGroups = []) {
    if (!targetsTbody) return;
    targetsTbody.innerHTML = '';

    if (!Array.isArray(savedGroups) || savedGroups.length === 0) {
      targetsTbody.innerHTML =
        '<tr><td class="text-center text-subtle py-4">Belum ada grup disimpan.<br><small>Atur di Broadcast Utils</small></td></tr>';
      if (targetCountEl) targetCountEl.textContent = '0 grup terpilih';
      if (inspectedGroupId) {
        inspectedGroupId = '';
        applyPreviewPresentation();
      }
      return;
    }

    const normalizedGroups = savedGroups.map(normalizeWaGroupRouting);
    for (const group of normalizedGroups) {
      const tr = document.createElement('tr');
      tr.dataset.groupId = group.group_id;
      const badgeClass =
        group.scope === 'rts'
          ? 'wa-group-scope-pill'
          : 'wa-group-scope-pill wa-group-scope-pill--main';
      const badgeText =
        group.scope === 'rts'
          ? group.rts_names.length > 0
            ? `RTS: ${group.rts_names.join(', ')}`
            : 'RTS: Belum diatur'
          : 'UTAMA';

      tr.innerHTML = `
        <td class="text-center col-w-40">
          <input type="checkbox" class="wa-target-chk checkbox" data-id="${escapeHtml(group.group_id)}" data-name="${escapeHtml(group.group_name)}" checked>
        </td>
        <td class="text-sm font-bold text-success">
          <div>${escapeHtml(group.group_name)}</div>
          <div><span class="${badgeClass}">${escapeHtml(badgeText)}</span></div>
        </td>
      `;

      const chk = tr.querySelector('input');
      tr.addEventListener('click', (e) => {
        if (e.target.tagName === 'INPUT') return;
        inspectedGroupId = inspectedGroupId === group.group_id ? '' : group.group_id;
        applyPreviewPresentation();
      });
      chk.addEventListener('change', updateTargetCount);
      targetsTbody.appendChild(tr);
    }

    updateTargetCount();
    if (inspectedGroupId) {
      applyPreviewPresentation();
    } else {
      updateTargetRowHighlight();
    }
  }

  function renderMainLogs(logs) {
    if (logDateMain) {
      logDateMain.textContent = `📋 ${getTodayLogDateString()}`;
    }
    if (logBoxMain) {
      logBoxMain.value = formatBroadcastLogsDisplay(logs);
    }
  }

  function syncBroadcastLogs(logs) {
    broadcastLogs = logs;
    appStore.setState({ waBroadcastLogs: logs });
    renderMainLogs(logs);
    appStore.emit('whatsapp:logsUpdated', logs);
  }

  if (btnWaStatus) {
    btnWaStatus.addEventListener('click', () => {
      qrModalView.open();
      sessionPoller.checkOnce();
    });
  }

  if (btnWaStart) {
    btnWaStart.addEventListener('click', async () => {
      try {
        qrModalView.open();
        qrModalView.setStartingState();
        if (statusTextEl) statusTextEl.textContent = 'Checking...';

        let isActive = false;
        try {
          const check = await tauriBridge.getWhatsAppStatus();
          if (check) {
            isActive = true;
            if (check.status === 'DISCONNECTED') {
              await tauriBridge.logoutWhatsApp().catch(() => {});
            }
          }
        } catch {
          // Server not yet running
        }

        if (isActive) {
          if (statusTextEl) {
            statusTextEl.textContent = 'Server already active!';
            statusTextEl.classList.remove('text-red', 'text-amb');
            statusTextEl.classList.add('text-grn');
          }
          await sessionPoller.checkOnce();
          return;
        }

        if (statusTextEl) statusTextEl.textContent = 'Starting...';
        sessionPoller.start(WA_POLL_INTERVALS.STARTING);

        await tauriBridge.startWhatsAppServer();
        if (statusTextEl) {
          statusTextEl.textContent = 'Server node started!';
          statusTextEl.classList.remove('text-red', 'text-amb');
          statusTextEl.classList.add('text-grn');
        }
      } catch (err) {
        if (statusTextEl) {
          statusTextEl.textContent = `Error: ${err}`;
          statusTextEl.classList.remove('text-grn', 'text-amb');
          statusTextEl.classList.add('text-red');
        }
        qrModalView.appendLogLine(`[ERROR] Gagal memanggil wa_start_server: ${err}`);
      }
    });
  }

  if (btnWaReset) {
    btnWaReset.addEventListener('click', async () => {
      if (
        !confirm(
          'Apakah Anda yakin ingin me-reset koneksi / logout WhatsApp? Session akan dihapus dan Anda perlu melakukan scan QR code kembali.'
        )
      ) {
        return;
      }

      const oldText = btnWaReset.innerHTML;
      try {
        if (statusTextEl) statusTextEl.textContent = 'Resetting...';
        btnWaReset.disabled = true;
        btnWaReset.innerHTML = '⏳ ...';

        await tauriBridge.logoutWhatsApp();

        if (statusTextEl) {
          statusTextEl.textContent = 'LOGGED OUT';
          statusTextEl.classList.remove('text-grn', 'text-amb');
          statusTextEl.classList.add('text-red');
        }
        alert('WhatsApp session berhasil di-logout / reset!');
        await sessionPoller.checkOnce();
      } catch (err) {
        alert(`Gagal me-reset WA: ${err}`);
      } finally {
        btnWaReset.innerHTML = oldText;
        btnWaReset.disabled = false;
      }
    });
  }

  if (btnCloseFloating && progressContainer) {
    btnCloseFloating.addEventListener('click', () => {
      progressContainer.classList.remove('open');
    });
  }

  if (btnWaSend) {
    btnWaSend.addEventListener('click', async () => {
      const baseQueue = buildSequentialBroadcastQueue({
        siteDownMessage: mainSiteDownText,
        linkDownMessage: mainLinkDownText,
      });
      if (baseQueue.length === 0) {
        alert('Pesan kosong. Generate atau Sync TXT dulu.');
        return;
      }

      const selected = Array.from(document.querySelectorAll('.wa-target-chk:checked')).map(
        (chk) => ({
          group_id: chk.dataset.id,
          group_name: chk.dataset.name,
        })
      );

      if (selected.length === 0) {
        alert('Tidak ada grup yang dicentang.');
        return;
      }

      const savedById = new Map(
        (appStore.getState('waSavedGroups') || [])
          .map(normalizeWaGroupRouting)
          .map((item) => [item.group_id, item])
      );

      const plans = selected.map((sel) => {
        const savedGroup = savedById.get(sel.group_id) || normalizeWaGroupRouting(sel);
        const resolved = resolveGroupBroadcastMessages({
          group: savedGroup,
          siteDownMessage: mainSiteDownText,
          linkDownMessage: mainLinkDownText,
        });
        return { group: savedGroup, resolved };
      });

      const confirmLines = plans.map(({ group, resolved }) => {
        if (resolved.scope === 'main') {
          return `• ${group.group_name} [UTAMA — ${resolved.messages.length} pesan]`;
        }
        const rtsLabel = resolved.rtsNames.join(', ') || '-';
        if (resolved.skipped) {
          return `• ${group.group_name} [RTS: ${rtsLabel}] — dilewati (0 down)`;
        }
        return `• ${group.group_name} [RTS: ${rtsLabel} — ${resolved.messages.length} pesan]`;
      });

      const confirmMsg =
        `Kirim broadcast ke ${plans.length} grup?\n\n` + confirmLines.join('\n');
      if (!confirm(confirmMsg)) {
        return;
      }

      if (hideProgressTimer) {
        clearTimeout(hideProgressTimer);
        hideProgressTimer = null;
      }

      btnWaSend.disabled = true;
      btnWaSend.textContent = 'MENGIRIM...';

      if (progressContainer) {
        progressContainer.classList.remove('is-done');
        progressContainer.classList.add('open');
      }

      let deliveredGroups = 0;
      let skippedGroups = 0;
      const sentGroupNames = [];

      try {
        for (let idx = 0; idx < plans.length; idx += 1) {
          const { group, resolved } = plans[idx];
          const pct = Math.round(((idx + 1) / plans.length) * 100);
          if (progressPercent) progressPercent.textContent = `${pct}%`;
          if (progressFill) progressFill.style.width = `${pct}%`;

          if (resolved.skipped || resolved.messages.length === 0) {
            skippedGroups += 1;
            if (progressStatus) {
              progressStatus.textContent = `⏭️ Dilewati (${idx + 1}/${plans.length}): ${group.group_name} (0 down)`;
            }
            continue;
          }

          if (progressStatus) {
            const stepDesc = resolved.messages.length > 1 ? ' [2 tahap]' : '';
            const scopeDesc = resolved.scope === 'rts' ? ' [RTS]' : ' [UTAMA]';
            progressStatus.textContent = `⏳ Mengirim (${idx + 1}/${plans.length}${scopeDesc}${stepDesc}): ${group.group_name}`;
          }

          try {
            const result = await dispatchSequentialGroupBroadcast({
              group,
              messages: resolved.messages,
              sendWhatsApp: (payload) => tauriBridge.broadcastWhatsApp(payload),
              delayFn: delay,
            });
            if (result.sentCount > 0) {
              deliveredGroups += 1;
              sentGroupNames.push(group.group_name);
            }
          } catch (err) {
            console.error(`Gagal mengirim ke ${group.group_name}:`, err);
          }

          if (idx < plans.length - 1) {
            await delay(1000);
          }
        }

        if (progressStatus) {
          progressStatus.textContent =
            skippedGroups > 0
              ? `✅ Broadcast Selesai: ${deliveredGroups} grup terkirim, ${skippedGroups} dilewati (0 down)`
              : `✅ Broadcast Selesai: ${deliveredGroups}/${plans.length} berhasil!`;
        }
        if (progressPercent) progressPercent.textContent = '100%';
        if (progressFill) progressFill.style.width = '100%';
        if (progressContainer) progressContainer.classList.add('is-done');

        const nextLogs = appendBroadcastLog(storageAdapter, broadcastLogs, {
          success: deliveredGroups,
          total: plans.length,
          groups: sentGroupNames,
        });
        syncBroadcastLogs(nextLogs);

        hideProgressTimer = setTimeout(() => {
          if (progressContainer) {
            progressContainer.classList.remove('open', 'is-done');
          }
        }, 7000);
      } catch (err) {
        alert(`Error Broadcast: ${err}`);
      } finally {
        btnWaSend.disabled = false;
        btnWaSend.textContent = 'KIRIM BROADCAST';
      }
    });
  }

  const unsubSavedGroups = appStore.subscribe('waSavedGroups', (groups) => {
    renderWaTargets(groups || []);
  });

  const unsubStatusData = appStore.subscribe('statusData', () => {
    if (appStore.getState('activeTab') === 'tab-wa' && !isPreviewFromTelegramTxt) {
      generateSharePreview();
    }
  });

  const offRefreshTab = appStore.on('navigation:changed', ({ targetTabId }) => {
    if (targetTabId === 'tab-wa') {
      if (tgConfig.enabled) {
        syncTelegramTxt({ force: false });
      }
      if (!isPreviewFromTelegramTxt) {
        generateSharePreview();
      }
    }
  });

  renderWaTargets(appStore.getState('waSavedGroups') || []);
  renderMainLogs(broadcastLogs);
  appStore.setState({ waBroadcastLogs: broadcastLogs });
  resolveWatchFolder().then(updateTgFolderPresentation);
  updateTgFolderPresentation();
  updateLinkDownCount();
  applyTgWatchTimer();
  sessionPoller.start();

  return {
    pollNow: () => sessionPoller.checkOnce(),
    speedUpPoll: () => sessionPoller.start(WA_POLL_INTERVALS.STARTING),
    generateSharePreview,
    syncTelegramTxt,
    destroy: () => {
      if (tgWatchTimer) {
        clearInterval(tgWatchTimer);
        tgWatchTimer = null;
      }
      sessionPoller.stop();
      unsubSavedGroups();
      unsubStatusData();
      offRefreshTab();
    },
  };
}
