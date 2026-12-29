import { tauriBridge } from '../../../shared/adapters/tauri-bridge.js';
import { appStore } from '../../../shared/state/app-store.js';
import { bindSegmentedControl } from '../../../shared/ui/segmented-control.js';
import {
  formatMasterProcessFeedback,
  prepareMasterPastePayload,
  shouldTriggerAutoSnapshot,
} from '../logic/master-table-service.js';
import {
  buildMasterExcelSignature,
  formatMasterExcelFeedback,
  loadMasterExcelConfig,
  resolveMasterExcelRegionToken,
  saveMasterExcelConfig,
  shouldProcessMasterExcel,
} from '../logic/master-excel-watch-service.js';

const EXCEL_WATCH_POLL_MS = 5000;

/**
 * Manages Data Input sub-tabs, Master Table paste parsing, Excel auto-watch/import, and snapshots.
 */
export function initMasterInputView({
  storageAdapter = null,
  onResetDependentData = null,
  onStatusReloadRequired = null,
} = {}) {
  const subtabSegmented = document.getElementById('datatable-subtab-seg');
  const masterTextarea = document.getElementById('txt-master');
  const processButton = document.getElementById('btn-process');
  const clearButton = document.getElementById('btn-clear');
  const resetSnapshotButton = document.getElementById('btn-reset-snap');
  const manualSnapshotButton = document.getElementById('btn-manual-snap');
  const statusBar = document.getElementById('status-bar');
  const snapshotLabel = document.getElementById('lbl-snapshot');
  const dashboardMasterCount = document.getElementById('dash-master');

  const chkExcelWatch = document.getElementById('chk-master-excel-watch');
  const selExcelRegion = document.getElementById('sel-master-excel-region');
  const btnExcelFolder = document.getElementById('btn-master-excel-folder');
  const lblExcelFolder = document.getElementById('lbl-master-excel-folder');
  const btnExcelSync = document.getElementById('btn-master-excel-sync');
  const btnExcelOpen = document.getElementById('btn-master-excel-open');
  const lblExcelStatus = document.getElementById('lbl-master-excel-status');

  let excelConfig = loadMasterExcelConfig(storageAdapter);
  let excelWatchTimer = null;
  let isExcelSyncInFlight = false;

  function updateExcelFolderLabel() {
    if (!lblExcelFolder) return;
    const folder = excelConfig.folderPath || 'Downloads\\Telegram Desktop';
    const parts = folder.split(/[/\\]/).filter(Boolean);
    lblExcelFolder.textContent = parts.slice(-2).join('\\') || folder;
    lblExcelFolder.title = folder;
  }

  async function resolveExcelWatchFolder() {
    if (excelConfig.folderPath) return excelConfig.folderPath;
    if (typeof tauriBridge?.getDefaultTelegramDownloadDir !== 'function') return '';
    try {
      const resolved = await tauriBridge.getDefaultTelegramDownloadDir();
      if (resolved) {
        excelConfig = saveMasterExcelConfig(storageAdapter, { folderPath: resolved });
        updateExcelFolderLabel();
      }
      return resolved || '';
    } catch {
      return '';
    }
  }

  async function applyExcelLoadResult(loadResult) {
    if (!loadResult || loadResult.status === 'EMPTY') {
      if (lblExcelStatus) lblExcelStatus.textContent = 'Sheet Update kosong';
      if (statusBar) statusBar.textContent = 'Sheet Update Excel kosong.';
      return;
    }

    if (loadResult.status !== 'UNCHANGED') {
      onResetDependentData?.();
    }

    if (dashboardMasterCount) {
      dashboardMasterCount.textContent = loadResult.count;
    }

    const timeLabel = new Date().toLocaleTimeString('id-ID');
    const feedback = formatMasterExcelFeedback(loadResult, timeLabel);
    if (feedback.snapshotText && snapshotLabel) {
      snapshotLabel.textContent = feedback.snapshotText;
    }
    if (statusBar) statusBar.textContent = feedback.statusText;
    if (lblExcelStatus) lblExcelStatus.textContent = feedback.statusPillText;

    excelConfig = saveMasterExcelConfig(storageAdapter, {
      lastProcessedSignature: buildMasterExcelSignature(loadResult),
    });

    await onStatusReloadRequired?.();
  }

  async function syncLatestExcel({ force = false } = {}) {
    if (isExcelSyncInFlight || typeof tauriBridge?.scanLatestMasterExcel !== 'function') return;
    isExcelSyncInFlight = true;
    try {
      const watchFolder = await resolveExcelWatchFolder();
      if (!watchFolder) {
        if (force && lblExcelStatus) lblExcelStatus.textContent = 'Folder belum diatur';
        return;
      }

      const regionToken = resolveMasterExcelRegionToken(excelConfig.region);
      const latestMeta = await tauriBridge.scanLatestMasterExcel(watchFolder, regionToken);
      if (!latestMeta) {
        if (force && lblExcelStatus) {
          lblExcelStatus.textContent = `Tidak ada Excel Update (${excelConfig.region})`;
        }
        return;
      }

      if (!force && !shouldProcessMasterExcel(latestMeta, excelConfig)) {
        return;
      }

      const loadResult = await tauriBridge.loadMasterExcel(latestMeta.file_path);
      await applyExcelLoadResult(loadResult);
    } catch (error) {
      if (force && lblExcelStatus) {
        lblExcelStatus.textContent = `Error: ${error}`;
      }
      if (force && statusBar) {
        statusBar.textContent = `Error Excel: ${error}`;
      }
    } finally {
      isExcelSyncInFlight = false;
    }
  }

  function applyExcelWatchTimer() {
    if (excelWatchTimer) {
      clearInterval(excelWatchTimer);
      excelWatchTimer = null;
    }
    if (excelConfig.enabled) {
      syncLatestExcel({ force: false });
      excelWatchTimer = setInterval(() => {
        syncLatestExcel({ force: false });
      }, EXCEL_WATCH_POLL_MS);
    }
  }

  if (chkExcelWatch) {
    chkExcelWatch.checked = Boolean(excelConfig.enabled);
    chkExcelWatch.addEventListener('change', () => {
      excelConfig = saveMasterExcelConfig(storageAdapter, { enabled: chkExcelWatch.checked });
      if (lblExcelStatus) {
        lblExcelStatus.textContent = chkExcelWatch.checked ? 'Auto Excel aktif' : 'Idle';
      }
      applyExcelWatchTimer();
    });
  }

  if (selExcelRegion) {
    selExcelRegion.value = excelConfig.region || 'ALL';
    selExcelRegion.addEventListener('change', () => {
      excelConfig = saveMasterExcelConfig(storageAdapter, {
        region: selExcelRegion.value,
        lastProcessedSignature: '',
      });
      if (excelConfig.enabled) {
        syncLatestExcel({ force: true });
      }
    });
  }

  btnExcelFolder?.addEventListener('click', async () => {
    if (typeof tauriBridge?.pickTelegramWatchFolder !== 'function') return;
    try {
      const picked = await tauriBridge.pickTelegramWatchFolder();
      if (!picked) return;
      excelConfig = saveMasterExcelConfig(storageAdapter, {
        folderPath: picked,
        lastProcessedSignature: '',
      });
      updateExcelFolderLabel();
      await syncLatestExcel({ force: true });
    } catch (error) {
      if (lblExcelStatus) lblExcelStatus.textContent = `Folder error: ${error}`;
    }
  });

  btnExcelSync?.addEventListener('click', () => {
    syncLatestExcel({ force: true });
  });

  btnExcelOpen?.addEventListener('click', async () => {
    if (typeof tauriBridge?.pickMasterExcelFile !== 'function') return;
    try {
      const filePath = await tauriBridge.pickMasterExcelFile();
      if (!filePath) return;
      if (statusBar) statusBar.textContent = 'Memuat file Excel...';
      const loadResult = await tauriBridge.loadMasterExcel(filePath);
      await applyExcelLoadResult(loadResult);
    } catch (error) {
      if (lblExcelStatus) lblExcelStatus.textContent = `Error: ${error}`;
      if (statusBar) statusBar.textContent = `Gagal memuat Excel: ${error}`;
    }
  });

  bindSegmentedControl(subtabSegmented, (_selectedValue, clickedButton) => {
    const targetSubtabId = clickedButton?.dataset?.subtarget;
    document.querySelectorAll('.dt-subtab-pane').forEach((pane) => pane.classList.add('hidden'));
    const targetPane = targetSubtabId ? document.getElementById(targetSubtabId) : null;
    if (targetPane) targetPane.classList.remove('hidden');
  });

  processButton?.addEventListener('click', async () => {
    const prepared = prepareMasterPastePayload(masterTextarea?.value);
    if (prepared.isEmpty) {
      if (statusBar) statusBar.textContent = 'Data kosong.';
      return;
    }

    onResetDependentData?.();
    if (statusBar) statusBar.textContent = 'Memproses data...';

    try {
      const parseResult = await tauriBridge.parsePastedTable(prepared.text);
      if (dashboardMasterCount && parseResult.status !== 'UNRECOGNIZED_HEADER') {
        dashboardMasterCount.textContent = parseResult.count;
      }

      const timeLabel = new Date().toLocaleTimeString('id-ID');
      const feedback = formatMasterProcessFeedback(parseResult, timeLabel);
      if (feedback.snapshotText && snapshotLabel) {
        snapshotLabel.textContent = feedback.snapshotText;
      }
      if (statusBar) statusBar.textContent = feedback.statusText;

      if (parseResult.status !== 'UNRECOGNIZED_HEADER') {
        await onStatusReloadRequired?.();
      }
    } catch (error) {
      if (statusBar) statusBar.textContent = `Error: ${error}`;
    }
  });

  resetSnapshotButton?.addEventListener('click', async () => {
    try {
      await tauriBridge.resetDataSnapshot();
      await tauriBridge.clearWorkspaceData();
      if (masterTextarea) masterTextarea.value = '';
      if (dashboardMasterCount) dashboardMasterCount.textContent = '0';
      onResetDependentData?.();

      if (snapshotLabel) {
        snapshotLabel.textContent = 'Direset — proses berikutnya akan dipakai sebagai baseline';
        snapshotLabel.className = 'text-warning ml-2';
      }
      if (statusBar) statusBar.textContent = 'Snapshot dan data master direset.';
      await onStatusReloadRequired?.();
    } catch (error) {
      if (statusBar) statusBar.textContent = `Error: ${error}`;
    }
  });

  clearButton?.addEventListener('click', async () => {
    if (masterTextarea) masterTextarea.value = '';
    await tauriBridge.clearWorkspaceData();
    if (dashboardMasterCount) dashboardMasterCount.textContent = '0';
    onResetDependentData?.();
    if (statusBar) statusBar.textContent = 'Data di-clear.';
  });

  manualSnapshotButton?.addEventListener('click', async () => {
    try {
      const snapshotCount = await tauriBridge.createDataSnapshot();
      if (snapshotLabel) {
        snapshotLabel.textContent = `📸 Manual snapshot ${snapshotCount} baris ✅ ${new Date().toLocaleTimeString('id-ID')}`;
        snapshotLabel.className = 'text-success ml-2';
      }
      if (statusBar) statusBar.textContent = `Manual snapshot: ${snapshotCount} baris tersimpan.`;
      await onStatusReloadRequired?.();
    } catch (error) {
      if (statusBar) statusBar.textContent = `Error: ${error}`;
    }
  });

  let lastSnapshotHour = -1;
  const autoSnapshotIntervalId = setInterval(async () => {
    const now = new Date();
    const masterCountText = dashboardMasterCount?.textContent || '0';
    const masterCount = Number.parseInt(masterCountText, 10) || 0;

    if (
      shouldTriggerAutoSnapshot({
        hour: now.getHours(),
        minute: now.getMinutes(),
        lastSnapshotHour,
        masterCount,
      })
    ) {
      try {
        const snapshotCount = await tauriBridge.createDataSnapshot();
        lastSnapshotHour = now.getHours();
        if (snapshotLabel) {
          snapshotLabel.textContent = `⏰ Auto-snapshot ${snapshotCount} baris — jam ${now.toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
          })}`;
          snapshotLabel.className = 'text-info ml-2';
        }
        await onStatusReloadRequired?.();
      } catch (error) {
        console.error(error);
      }
    }
  }, 60000);

  resolveExcelWatchFolder().then(updateExcelFolderLabel);
  updateExcelFolderLabel();
  applyExcelWatchTimer();

  return {
    destroy: () => {
      clearInterval(autoSnapshotIntervalId);
      if (excelWatchTimer) {
        clearInterval(excelWatchTimer);
        excelWatchTimer = null;
      }
    },
    syncLatestExcel,
    getMasterRowCount: () => Number.parseInt(dashboardMasterCount?.textContent || '0', 10) || 0,
    setDatabaseLoadedInfo: ({ count, fileName }) => {
      const previousLoad = appStore.getState('databaseLoad') || {};
      const nextCount = count !== undefined ? count : (previousLoad.rowCount ?? 0);
      const nextFileName = fileName ?? previousLoad.fileName ?? '';

      appStore.setState({
        dbFileName: nextFileName,
        databaseLoad: {
          status: nextFileName || Number(nextCount) > 0 ? 'loaded' : 'idle',
          fileName: nextFileName,
          rowCount: nextCount,
          errorMessage: '',
        },
      });
    },
  };
}

