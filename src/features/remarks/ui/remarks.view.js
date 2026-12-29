import { classifyRemarkClarity } from '../../messages/logic/remark-clarity.js';
import { resolveStatusBadges } from '../../site-status/logic/status-filter.js';
import { escapeHtml, getElementById } from '../../../shared/utils/dom-helpers.js';
import { flashTemporaryFeedback } from '../../../shared/utils/feedback.js';
import {
  DEFAULT_EMPTY_MASTER_REMARK,
  DEFAULT_PROGRESS_DISPATCHING_SUBRCA,
  DEFAULT_RCA2_OPTIONS,
  DEFAULT_RCA3_OPTIONS,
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
  extractMasterSubRcaValue,
  filterRemarkEntries,
  formatHideSiteCommand,
  formatRemarksCopyOutput,
  getRcaOptionByCode,
  loadRca2Overrides,
  loadRca3Overrides,
  loadRcaCatalog,
  loadRcaOverrides,
  loadRemarkOverrides,
  setRca2Override,
  setRca3Override,
  setRcaOverride,
  setRemarkOverride,
} from '../logic/remark-override-service.js';

function getClarityBadgePresentation(clarity) {
  if (clarity === 'empty') {
    return { className: 'remark-flag remark-flag--empty', label: 'No Remark' };
  }
  if (clarity === 'unclear') {
    return { className: 'remark-flag remark-flag--unclear', label: 'Needs Follow-Up' };
  }
  return { className: 'remark-flag remark-flag--clear', label: 'Actionable' };
}

function renderRcaSelectOptionsHtml(selectedCode = '', rcaCatalog = []) {
  const placeholderOption = `<option value=""${selectedCode ? '' : ' selected'}>No RCA</option>`;
  const optionItems = rcaCatalog.map((option) => {
    const isSelected = selectedCode === option.code ? ' selected' : '';
    return `<option value="${escapeHtml(option.code)}"${isSelected}>${escapeHtml(
      `${option.code} - ${option.label}`
    )}</option>`;
  });
  return [placeholderOption, ...optionItems].join('');
}

/**
 * Coordinates the Master Remarks editor tab (`#tab-remarks`), live cross-tab synchronization,
 * persistent Site ID remark & RCA overrides, and Telegram `<NEW_SITE> <RCA> <REMARK>` clipboard export.
 */
export function mountRemarksView({
  appStore,
  storageAdapter,
  clipboardAdapter,
  onRemarksChanged = null,
}) {
  const tbody = getElementById('remarks-tbody');
  const searchInput = getElementById('remarks-search');
  const resetButton = getElementById('btn-remarks-reset');
  const copyButton = getElementById('btn-remarks-copy');
  const clearButton = getElementById('btn-remarks-clear');
  const clarityFilterBar = getElementById('remarks-clarity-filter');
  const totalCountEl = getElementById('remarks-total-count');
  const emptyCountEl = getElementById('remarks-empty-count');
  const unclearCountEl = getElementById('remarks-unclear-count');
  const editedCountEl = getElementById('remarks-edited-count');
  const copyHintEl = getElementById('remarks-copy-hint');
  const rca2Datalist = getElementById('remarks-rca2-list');
  const rca3Datalist = getElementById('remarks-rca3-list');

  let activeClarityFilter = 'all';
  let activeSearchQuery = '';
  let rcaCatalog = loadRcaCatalog(storageAdapter);
  let overrides = loadRemarkOverrides(storageAdapter);
  let rcaOverrides = loadRcaOverrides(storageAdapter, rcaCatalog);
  let rca2Overrides = loadRca2Overrides(storageAdapter);
  let rca3Overrides = loadRca3Overrides(storageAdapter);
  let currentEntries = [];
  let isSyncingToStore = false;

  function renderSubRcaDatalist(datalistEl, baseOptions = [], activeValues = []) {
    if (!datalistEl) return;
    const seen = new Set();
    const options = [];
    for (const val of [...baseOptions, ...activeValues]) {
      const cleaned = String(val ?? '').trim();
      const key = cleaned.toLowerCase();
      if (!cleaned || seen.has(key)) continue;
      seen.add(key);
      options.push(`<option value="${escapeHtml(cleaned)}"></option>`);
    }
    datalistEl.innerHTML = options.join('');
  }

  function updateSummaryCounters() {
    const statuses = appStore.getState('statusData') || [];
    const regionFilter = appStore.getState('activeRegionFilter') || 'ALL';
    const allDown = filterRemarkEntries(statuses, {
      search: '',
      clarity: 'all',
      regionFilter,
      overrides,
      rcaOverrides,
      rca2Overrides,
      rca3Overrides,
      rcaCatalog,
    });

    const emptyCount = allDown.filter((item) => item.clarity === 'empty').length;
    const unclearCount = allDown.filter((item) => item.clarity === 'unclear').length;
    const editedCount = allDown.filter((item) => item.isOverridden).length;
    const fillableCopyCount = formatRemarksCopyOutput(currentEntries, {
      rcaCatalog,
      rca2Overrides,
      rca3Overrides,
    })
      .split('\n')
      .filter(Boolean).length;

    if (totalCountEl) totalCountEl.textContent = String(allDown.length);
    if (emptyCountEl) emptyCountEl.textContent = String(emptyCount);
    if (unclearCountEl) unclearCountEl.textContent = String(unclearCount);
    if (editedCountEl) editedCountEl.textContent = String(editedCount);
    if (copyHintEl) {
      copyHintEl.textContent = `Output: NEW_SITE [RCA1 #2[RCA2] #3[RCA3]] REMARK (${fillableCopyCount} siap salin)`;
    }
    if (clearButton) {
      clearButton.disabled =
        Object.keys(overrides).length === 0 &&
        Object.keys(rcaOverrides).length === 0 &&
        Object.keys(rca2Overrides).length === 0 &&
        Object.keys(rca3Overrides).length === 0;
    }
  }

  function syncOverridesToStore() {
    const rawStatuses = appStore.getState('statusData') || [];
    const nextStatuses = applyRemarkOverridesToStatuses(rawStatuses, overrides);
    const currentFlash = appStore.getState('flashMasterData') || [];
    const nextFlash = applyRemarkOverridesToFlashRows(currentFlash, overrides);

    isSyncingToStore = true;
    try {
      appStore.setState({
        statusData: nextStatuses,
        flashMasterData: nextFlash,
      });
    } finally {
      isSyncingToStore = false;
    }

    onRemarksChanged?.();
  }

  function renderTable() {
    rcaCatalog = loadRcaCatalog(storageAdapter);
    overrides = loadRemarkOverrides(storageAdapter);
    rcaOverrides = loadRcaOverrides(storageAdapter, rcaCatalog);
    rca2Overrides = loadRca2Overrides(storageAdapter);
    rca3Overrides = loadRca3Overrides(storageAdapter);
    const statuses = appStore.getState('statusData') || [];
    const regionFilter = appStore.getState('activeRegionFilter') || 'ALL';

    currentEntries = filterRemarkEntries(statuses, {
      search: activeSearchQuery,
      clarity: activeClarityFilter,
      regionFilter,
      overrides,
      rcaOverrides,
      rca2Overrides,
      rca3Overrides,
      rcaCatalog,
    });

    renderSubRcaDatalist(
      rca2Datalist,
      DEFAULT_RCA2_OPTIONS,
      currentEntries.map((item) => item.rca2)
    );
    renderSubRcaDatalist(
      rca3Datalist,
      DEFAULT_RCA3_OPTIONS,
      currentEntries.map((item) => item.rca3)
    );

    updateSummaryCounters();
    if (!tbody) return;

    if (statuses.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="12" class="text-center text-subtle remarks-empty-cell">Belum ada Master Data diproses. Silakan paste data di tab <strong>Data</strong> terlebih dahulu.</td></tr>';
      return;
    }

    if (currentEntries.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="12" class="text-center text-subtle remarks-empty-cell">Tidak ada site DOWN yang cocok dengan filter aktif.</td></tr>';
      return;
    }

    const fragment = document.createDocumentFragment();
    currentEntries.forEach((entry) => {
      const tr = document.createElement('tr');
      tr.dataset.siteId = entry.new_site;
      if (entry.isOverridden) {
        tr.classList.add('remarks-row--overridden');
      }

      const badge = getClarityBadgePresentation(entry.clarity);
      const { impactClass, agingClass } = resolveStatusBadges(entry);
      const safeSiteId = escapeHtml(entry.new_site);
      const safeSiteName = escapeHtml(entry.site_name || '-');
      const safeCluster = escapeHtml(entry.cluster || '-');
      const safeImpact = escapeHtml(entry.impact || '-');
      const safeRts = escapeHtml(entry.rts || '-');
      const safeAging = escapeHtml(entry.agging || '-');

      tr.innerHTML = `
        <td class="mono">${safeSiteId}</td>
        <td>${safeSiteName}</td>
        <td>${safeCluster}</td>
        <td><span class="badge ${impactClass}">${safeImpact}</span></td>
        <td>${safeRts}</td>
        <td><span class="badge ${agingClass}">${safeAging}</span></td>
        <td class="remarks-col-rca">
          <select
            class="remarks-rca-select${entry.hasRcaOverride ? ' is-overridden' : ''}"
            data-site-id="${safeSiteId}"
            aria-label="Pilih RCA untuk ${safeSiteId}"
          >${renderRcaSelectOptionsHtml(entry.rcaCode, rcaCatalog)}</select>
        </td>
        <td class="remarks-col-subrca">
          <input
            type="text"
            class="remarks-subrca-input remarks-rca2-input${entry.hasRca2Override ? ' is-overridden' : ''}"
            list="remarks-rca2-list"
            data-site-id="${safeSiteId}"
            value="${escapeHtml(entry.rca2)}"
            placeholder="RCA 2..."
            aria-label="RCA 2 untuk ${safeSiteId}"
          />
        </td>
        <td class="remarks-col-subrca">
          <input
            type="text"
            class="remarks-subrca-input remarks-rca3-input${entry.hasRca3Override ? ' is-overridden' : ''}"
            list="remarks-rca3-list"
            data-site-id="${safeSiteId}"
            value="${escapeHtml(entry.rca3)}"
            placeholder="RCA 3..."
            aria-label="RCA 3 untuk ${safeSiteId}"
          />
        </td>
        <td class="remarks-col-remark">
          <input
            type="text"
            class="remarks-edit-input${entry.hasRemarkOverride ? ' is-overridden' : ''}"
            data-site-id="${safeSiteId}"
            value="${escapeHtml(entry.remark)}"
            placeholder="Isi remark site..."
          />
        </td>
        <td class="remarks-col-hide">
          <div class="remarks-hide-actions">
            <button
              type="button"
              class="tbtn-clr remarks-hide-btn"
              data-site-id="${safeSiteId}"
            >HIDE</button>
            <button
              type="button"
              class="tbtn-clr remarks-revert-btn${entry.isOverridden ? '' : ' hidden'}"
              data-site-id="${safeSiteId}"
            >Revert</button>
          </div>
        </td>
        <td><span class="${badge.className}" data-role="clarity-badge">${badge.label}</span></td>
      `;

      fragment.appendChild(tr);
    });

    tbody.innerHTML = '';
    tbody.appendChild(fragment);
  }

  function updateRowPresentationInPlace(rowElement, siteId, { syncSubRcaInputs = false } = {}) {
    if (!rowElement) return;
    const matchingEntry = currentEntries.find((item) => item.new_site === siteId);
    const rawRcaCode = matchingEntry?.rawRcaCode || '';
    const hasRemarkOverride = Object.hasOwn(overrides, siteId);
    const hasExplicitRcaOverride = Object.hasOwn(rcaOverrides, siteId);
    const overrideVal = hasExplicitRcaOverride ? rcaOverrides[siteId] : '';
    const activeRcaCode = hasExplicitRcaOverride
      ? (overrideVal === 'NONE' ? '' : overrideVal)
      : rawRcaCode;
    const hasRcaOverride = Boolean(hasExplicitRcaOverride && activeRcaCode !== rawRcaCode);

    const resolveSubState = (tier, subOverrides) => {
      const masterVal = extractMasterSubRcaValue(matchingEntry, tier);
      const baseline =
        masterVal || (activeRcaCode === '#PD' ? DEFAULT_PROGRESS_DISPATCHING_SUBRCA : '');
      const hasExplicit = Object.hasOwn(subOverrides, siteId);
      const rawOv = hasExplicit ? subOverrides[siteId] : '';
      const resolved = hasExplicit ? (rawOv === 'NONE' ? '' : rawOv) : baseline;
      return {
        baseline,
        resolved,
        hasOverride: Boolean(hasExplicit && resolved !== baseline),
      };
    };

    const rca2State = resolveSubState(2, rca2Overrides);
    const rca3State = resolveSubState(3, rca3Overrides);

    const isOverridden =
      hasRemarkOverride || hasRcaOverride || rca2State.hasOverride || rca3State.hasOverride;
    rowElement.classList.toggle('remarks-row--overridden', isOverridden);

    const inputEl = rowElement.querySelector('.remarks-edit-input');
    if (inputEl) {
      inputEl.classList.toggle('is-overridden', hasRemarkOverride);
    }

    const rcaSelectEl = rowElement.querySelector('.remarks-rca-select');
    if (rcaSelectEl) {
      rcaSelectEl.classList.toggle('is-overridden', hasRcaOverride);
    }

    const rca2InputEl = rowElement.querySelector('.remarks-rca2-input');
    if (rca2InputEl) {
      if (syncSubRcaInputs) {
        rca2InputEl.value = rca2State.resolved;
      }
      rca2InputEl.classList.toggle('is-overridden', rca2State.hasOverride);
    }

    const rca3InputEl = rowElement.querySelector('.remarks-rca3-input');
    if (rca3InputEl) {
      if (syncSubRcaInputs) {
        rca3InputEl.value = rca3State.resolved;
      }
      rca3InputEl.classList.toggle('is-overridden', rca3State.hasOverride);
    }

    const revertBtn = rowElement.querySelector('.remarks-revert-btn');
    if (revertBtn) {
      revertBtn.classList.toggle('hidden', !isOverridden);
    }

    const nextRemark =
      String(inputEl?.value ?? '').trim() ||
      matchingEntry?.defaultRemark ||
      DEFAULT_EMPTY_MASTER_REMARK;
    const clarityState = classifyRemarkClarity(nextRemark);
    const badge = getClarityBadgePresentation(clarityState);
    const badgeEl = rowElement.querySelector('[data-role="clarity-badge"]');
    if (badgeEl) {
      badgeEl.className = badge.className;
      badgeEl.textContent = badge.label;
    }

    if (matchingEntry) {
      matchingEntry.remark = nextRemark;
      matchingEntry.clarity = clarityState;
      matchingEntry.rcaCode = activeRcaCode;
      matchingEntry.rcaLabel = getRcaOptionByCode(activeRcaCode, rcaCatalog)?.label || '';
      matchingEntry.rawRca2 = rca2State.baseline;
      matchingEntry.rca2 = rca2State.resolved;
      matchingEntry.rawRca3 = rca3State.baseline;
      matchingEntry.rca3 = rca3State.resolved;
      matchingEntry.hasRemarkOverride = hasRemarkOverride;
      matchingEntry.hasRcaOverride = hasRcaOverride;
      matchingEntry.hasRca2Override = rca2State.hasOverride;
      matchingEntry.hasRca3Override = rca3State.hasOverride;
      matchingEntry.isOverridden = isOverridden;
    }
  }

  tbody?.addEventListener('input', (event) => {
    const remarkInputEl = event.target.closest('.remarks-edit-input');
    if (remarkInputEl) {
      const siteId = String(remarkInputEl.dataset.siteId || '').trim().toUpperCase();
      if (!siteId) return;

      const matchingEntry = currentEntries.find((item) => item.new_site === siteId);
      const defaultRemark = matchingEntry?.defaultRemark || DEFAULT_EMPTY_MASTER_REMARK;
      const nextValue = remarkInputEl.value;
      const trimmedValue = nextValue.trim();
      if (trimmedValue && trimmedValue !== defaultRemark) {
        overrides = setRemarkOverride(storageAdapter, overrides, siteId, nextValue);
      } else {
        overrides = clearRemarkOverride(storageAdapter, overrides, siteId);
      }

      syncOverridesToStore();
      updateRowPresentationInPlace(remarkInputEl.closest('tr'), siteId);
      updateSummaryCounters();
      return;
    }

    const rca2El = event.target.closest('.remarks-rca2-input');
    const rca3El = event.target.closest('.remarks-rca3-input');
    const subInputEl = rca2El || rca3El;
    if (!subInputEl) return;

    const siteId = String(subInputEl.dataset.siteId || '').trim().toUpperCase();
    if (!siteId) return;

    const matchingEntry = currentEntries.find((item) => item.new_site === siteId);
    if (rca2El) {
      rca2Overrides = setRca2Override(storageAdapter, rca2Overrides, siteId, rca2El.value, {
        rawRca2: matchingEntry?.rawRca2 || '',
      });
    } else if (rca3El) {
      rca3Overrides = setRca3Override(storageAdapter, rca3Overrides, siteId, rca3El.value, {
        rawRca3: matchingEntry?.rawRca3 || '',
      });
    }
    updateRowPresentationInPlace(subInputEl.closest('tr'), siteId);
    updateSummaryCounters();
  });

  tbody?.addEventListener('change', (event) => {
    const selectEl = event.target.closest('.remarks-rca-select');
    if (!selectEl) return;

    const siteId = String(selectEl.dataset.siteId || '').trim().toUpperCase();
    if (!siteId) return;

    const matchingEntry = currentEntries.find((item) => item.new_site === siteId);
    rcaOverrides = setRcaOverride(storageAdapter, rcaOverrides, siteId, selectEl.value, {
      rawRcaCode: matchingEntry?.rawRcaCode || '',
      rcaCatalog,
    });
    updateRowPresentationInPlace(selectEl.closest('tr'), siteId, { syncSubRcaInputs: true });
    updateSummaryCounters();
  });

  tbody?.addEventListener('click', async (event) => {
    const hideBtn = event.target.closest('.remarks-hide-btn');
    if (hideBtn) {
      const siteId = String(hideBtn.dataset.siteId || '').trim().toUpperCase();
      if (!siteId) return;

      const matchingEntry = currentEntries.find((item) => item.new_site === siteId);
      const hideCommand = formatHideSiteCommand(matchingEntry);
      if (!hideCommand) {
        alert('Start time site belum tersedia untuk perintah HIDE.');
        return;
      }

      const copied = await clipboardAdapter.writeText(hideCommand);
      if (copied) {
        flashTemporaryFeedback(hideBtn, 'Copied ✓', { durationMs: 1400, restoreText: 'HIDE' });
      } else {
        alert('Gagal menyalin ke clipboard.');
      }
      return;
    }

    const revertBtn = event.target.closest('.remarks-revert-btn');
    if (!revertBtn) return;

    const siteId = String(revertBtn.dataset.siteId || '').trim().toUpperCase();
    if (!siteId) return;

    overrides = clearRemarkOverride(storageAdapter, overrides, siteId);
    rcaOverrides = clearRcaOverride(storageAdapter, rcaOverrides, siteId, rcaCatalog);
    rca2Overrides = clearRca2Override(storageAdapter, rca2Overrides, siteId);
    rca3Overrides = clearRca3Override(storageAdapter, rca3Overrides, siteId);
    syncOverridesToStore();
    renderTable();
  });

  clarityFilterBar?.addEventListener('click', (event) => {
    const pill = event.target.closest('.smart-pill');
    if (!pill) return;

    clarityFilterBar.querySelectorAll('.smart-pill').forEach((btn) => btn.classList.remove('active'));
    pill.classList.add('active');
    activeClarityFilter = pill.dataset.clarity || 'all';
    renderTable();
  });

  searchInput?.addEventListener('input', () => {
    activeSearchQuery = searchInput.value || '';
    renderTable();
  });

  resetButton?.addEventListener('click', () => {
    activeClarityFilter = 'all';
    activeSearchQuery = '';
    if (searchInput) searchInput.value = '';
    clarityFilterBar?.querySelectorAll('.smart-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.clarity === 'all');
    });
    renderTable();
  });

  clearButton?.addEventListener('click', () => {
    if (
      Object.keys(overrides).length === 0 &&
      Object.keys(rcaOverrides).length === 0 &&
      Object.keys(rca2Overrides).length === 0 &&
      Object.keys(rca3Overrides).length === 0
    ) {
      return;
    }
    overrides = clearAllRemarkOverrides(storageAdapter);
    rcaOverrides = clearAllRcaOverrides(storageAdapter);
    rca2Overrides = clearAllRca2Overrides(storageAdapter);
    rca3Overrides = clearAllRca3Overrides(storageAdapter);
    syncOverridesToStore();
    renderTable();
  });

  copyButton?.addEventListener('click', async () => {
    const copyText = formatRemarksCopyOutput(currentEntries, {
      rcaCatalog,
      rca2Overrides,
      rca3Overrides,
    });
    if (!copyText) {
      alert('Belum ada remark terisi yang cocok untuk disalin.');
      return;
    }

    const copied = await clipboardAdapter.writeText(copyText);
    if (copied) {
      const lineCount = copyText.split('\n').length;
      flashTemporaryFeedback(copyButton, `✓ Copied (${lineCount})`, { durationMs: 1800 });
    } else {
      alert('Gagal menyalin ke clipboard.');
    }
  });

  appStore.subscribe('statusData', () => {
    if (!isSyncingToStore) {
      renderTable();
    }
  });
  appStore.subscribe('activeRegionFilter', renderTable);
  appStore.on('navigation:changed', ({ targetTabId } = {}) => {
    if (targetTabId === 'tab-remarks') {
      renderTable();
    }
  });

  return {
    render: renderTable,
  };
}
