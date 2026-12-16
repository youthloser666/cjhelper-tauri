import { classifyRemarkClarity } from '../../messages/logic/remark-clarity.js';
import { escapeHtml, getElementById } from '../../../shared/utils/dom-helpers.js';
import { flashTemporaryFeedback } from '../../../shared/utils/feedback.js';
import {
  applyRemarkOverridesToFlashRows,
  applyRemarkOverridesToStatuses,
  clearAllRemarkOverrides,
  clearRemarkOverride,
  filterRemarkEntries,
  formatRemarksCopyOutput,
  loadRemarkOverrides,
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

/**
 * Coordinates the Master Remarks editor tab (`#tab-remarks`), live cross-tab synchronization,
 * persistent Site ID remark overrides, and `<NEW_SITE> <REMARK>` clipboard export.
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

  let activeClarityFilter = 'all';
  let activeSearchQuery = '';
  let overrides = loadRemarkOverrides(storageAdapter);
  let currentEntries = [];
  let isSyncingToStore = false;

  function updateSummaryCounters() {
    const statuses = appStore.getState('statusData') || [];
    const regionFilter = appStore.getState('activeRegionFilter') || 'ALL';
    const allDown = filterRemarkEntries(statuses, {
      search: '',
      clarity: 'all',
      regionFilter,
      overrides,
    });

    const emptyCount = allDown.filter((item) => item.clarity === 'empty').length;
    const unclearCount = allDown.filter((item) => item.clarity === 'unclear').length;
    const editedCount = allDown.filter((item) => item.isOverridden).length;
    const fillableCopyCount = formatRemarksCopyOutput(currentEntries).split('\n').filter(Boolean).length;

    if (totalCountEl) totalCountEl.textContent = String(allDown.length);
    if (emptyCountEl) emptyCountEl.textContent = String(emptyCount);
    if (unclearCountEl) unclearCountEl.textContent = String(unclearCount);
    if (editedCountEl) editedCountEl.textContent = String(editedCount);
    if (copyHintEl) {
      copyHintEl.textContent = `Output: NEW_SITE REMARK (${fillableCopyCount} siap salin)`;
    }
    if (clearButton) {
      clearButton.disabled = Object.keys(overrides).length === 0;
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
    overrides = loadRemarkOverrides(storageAdapter);
    const statuses = appStore.getState('statusData') || [];
    const regionFilter = appStore.getState('activeRegionFilter') || 'ALL';

    currentEntries = filterRemarkEntries(statuses, {
      search: activeSearchQuery,
      clarity: activeClarityFilter,
      regionFilter,
      overrides,
    });

    updateSummaryCounters();
    if (!tbody) return;

    if (statuses.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="8" class="text-center text-subtle remarks-empty-cell">Belum ada Master Data diproses. Silakan paste data di tab <strong>Data</strong> terlebih dahulu.</td></tr>';
      return;
    }

    if (currentEntries.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="8" class="text-center text-subtle remarks-empty-cell">Tidak ada site DOWN yang cocok dengan filter aktif.</td></tr>';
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
      const safeSiteId = escapeHtml(entry.new_site);
      const safeSiteName = escapeHtml(entry.site_name || '-');
      const safeCluster = escapeHtml(entry.cluster || '-');
      const safeImpact = escapeHtml(entry.impact || '-');
      const safeRts = escapeHtml(entry.rts || '-');

      tr.innerHTML = `
        <td class="mono">${safeSiteId}</td>
        <td>${safeSiteName}</td>
        <td>${safeCluster}</td>
        <td>${safeImpact}</td>
        <td>${safeRts}</td>
        <td><span class="${badge.className}" data-role="clarity-badge">${badge.label}</span></td>
        <td class="remarks-col-remark">
          <input
            type="text"
            class="remarks-edit-input${entry.isOverridden ? ' is-overridden' : ''}"
            data-site-id="${safeSiteId}"
            value="${escapeHtml(entry.remark)}"
            placeholder="Isi remark site..."
          />
        </td>
        <td>
          <button
            type="button"
            class="tbtn-clr remarks-revert-btn${entry.isOverridden ? '' : ' hidden'}"
            data-site-id="${safeSiteId}"
          >Revert</button>
        </td>
      `;

      fragment.appendChild(tr);
    });

    tbody.innerHTML = '';
    tbody.appendChild(fragment);
  }

  function updateRowPresentationInPlace(rowElement, siteId, nextRemark) {
    if (!rowElement) return;
    const isOverridden = Object.hasOwn(overrides, siteId);
    rowElement.classList.toggle('remarks-row--overridden', isOverridden);

    const inputEl = rowElement.querySelector('.remarks-edit-input');
    if (inputEl) {
      inputEl.classList.toggle('is-overridden', isOverridden);
    }

    const revertBtn = rowElement.querySelector('.remarks-revert-btn');
    if (revertBtn) {
      revertBtn.classList.toggle('hidden', !isOverridden);
    }

    const clarityState = classifyRemarkClarity(nextRemark);
    const badge = getClarityBadgePresentation(clarityState);
    const badgeEl = rowElement.querySelector('[data-role="clarity-badge"]');
    if (badgeEl) {
      badgeEl.className = badge.className;
      badgeEl.textContent = badge.label;
    }

    const matchingEntry = currentEntries.find((item) => item.new_site === siteId);
    if (matchingEntry) {
      matchingEntry.remark = nextRemark;
      matchingEntry.clarity = clarityState;
      matchingEntry.isOverridden = isOverridden;
    }
  }

  tbody?.addEventListener('input', (event) => {
    const inputEl = event.target.closest('.remarks-edit-input');
    if (!inputEl) return;

    const siteId = String(inputEl.dataset.siteId || '').trim().toUpperCase();
    if (!siteId) return;

    const nextValue = inputEl.value;
    if (nextValue.trim()) {
      overrides = setRemarkOverride(storageAdapter, overrides, siteId, nextValue);
    } else {
      overrides = clearRemarkOverride(storageAdapter, overrides, siteId);
    }

    syncOverridesToStore();
    const rowEl = inputEl.closest('tr');
    updateRowPresentationInPlace(rowEl, siteId, nextValue.trim());
    updateSummaryCounters();
  });

  tbody?.addEventListener('click', (event) => {
    const revertBtn = event.target.closest('.remarks-revert-btn');
    if (!revertBtn) return;

    const siteId = String(revertBtn.dataset.siteId || '').trim().toUpperCase();
    if (!siteId) return;

    overrides = clearRemarkOverride(storageAdapter, overrides, siteId);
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
    if (Object.keys(overrides).length === 0) return;
    overrides = clearAllRemarkOverrides(storageAdapter);
    syncOverridesToStore();
    renderTable();
  });

  copyButton?.addEventListener('click', async () => {
    const copyText = formatRemarksCopyOutput(currentEntries);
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
