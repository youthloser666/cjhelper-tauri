import { escapeHtml, getElementById, setTextContent } from '../../../shared/utils/dom-helpers.js';
import { flashTemporaryFeedback } from '../../../shared/utils/feedback.js';
import {
  loadRcaCatalog,
  removeRcaRule,
  resetRcaCatalog,
  saveRcaCatalog,
  upsertRcaRule,
} from '../../remarks/logic/rca-catalog-service.js';

/**
 * Mounts and controls the Others -> RCA Config subtab (`#subtab-rca`).
 * Manages local RCA category rules and triggers immediate cross-tab synchronization.
 */
export function mountRcaSettingsView({
  appStore,
  storageAdapter,
  onRcaCatalogChanged = null,
}) {
  const form = getElementById('rca-cfg-form');
  const labelInput = getElementById('rca-cfg-label-input');
  const codeInput = getElementById('rca-cfg-code-input');
  const saveBtn = getElementById('btn-rca-cfg-save');
  const cancelBtn = getElementById('btn-rca-cfg-cancel');
  const resetBtn = getElementById('btn-rca-cfg-reset');
  const countBadge = getElementById('rca-cfg-count');
  const statusEl = getElementById('rca-cfg-status');
  const tbody = getElementById('rca-cfg-tbody');

  let rules = loadRcaCatalog(storageAdapter);
  let editingOriginalCode = '';

  function showStatusMessage(message, { isError = false } = {}) {
    if (!statusEl) return;
    statusEl.classList.toggle('rca-cfg-status--error', Boolean(isError));
    flashTemporaryFeedback(statusEl, message, { durationMs: 2600 });
  }

  function clearEditMode() {
    editingOriginalCode = '';
    if (labelInput) labelInput.value = '';
    if (codeInput) codeInput.value = '';
    if (saveBtn) saveBtn.textContent = 'Add Rule';
    if (cancelBtn) cancelBtn.classList.add('hidden');
  }

  function enterEditMode(rule) {
    if (!rule) return;
    editingOriginalCode = rule.code;
    if (labelInput) labelInput.value = rule.label;
    if (codeInput) codeInput.value = rule.code;
    if (saveBtn) saveBtn.textContent = 'Save Update';
    if (cancelBtn) cancelBtn.classList.remove('hidden');
    labelInput?.focus();
  }

  function renderTable() {
    rules = loadRcaCatalog(storageAdapter);
    setTextContent(countBadge, `${rules.length} Rules`);
    if (!tbody) return;

    tbody.innerHTML = rules
      .map(
        (rule, idx) => `
          <tr>
            <td class="mono">${idx + 1}</td>
            <td>${escapeHtml(rule.label)}</td>
            <td><span class="rca-cfg-code-badge">${escapeHtml(rule.code)}</span></td>
            <td>
              <div class="rca-cfg-row-actions">
                <button
                  type="button"
                  class="tbtn-clr rca-cfg-edit-btn"
                  data-code="${escapeHtml(rule.code)}"
                >Edit</button>
                <button
                  type="button"
                  class="tbtn-clr rca-cfg-del-btn"
                  data-code="${escapeHtml(rule.code)}"
                >Delete</button>
              </div>
            </td>
          </tr>
        `
      )
      .join('');
  }

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const result = upsertRcaRule(rules, {
      label: labelInput?.value,
      code: codeInput?.value,
      originalCode: editingOriginalCode,
    });

    if (!result.ok) {
      showStatusMessage(result.error, { isError: true });
      return;
    }

    const wasEditing = Boolean(editingOriginalCode);
    rules = saveRcaCatalog(storageAdapter, result.catalog);
    clearEditMode();
    renderTable();
    onRcaCatalogChanged?.();
    showStatusMessage(wasEditing ? `✓ Updated ${result.rule.code}` : `✓ Added ${result.rule.code}`);
  });

  cancelBtn?.addEventListener('click', () => {
    clearEditMode();
  });

  resetBtn?.addEventListener('click', () => {
    rules = resetRcaCatalog(storageAdapter);
    clearEditMode();
    renderTable();
    onRcaCatalogChanged?.();
    showStatusMessage('✓ Reset to 10 formula defaults');
    flashTemporaryFeedback(resetBtn, 'Reset ✓', { durationMs: 1600 });
  });

  tbody?.addEventListener('click', (event) => {
    const editBtn = event.target.closest('.rca-cfg-edit-btn');
    if (editBtn) {
      const code = editBtn.dataset.code || '';
      const targetRule = rules.find((item) => item.code === code);
      enterEditMode(targetRule);
      return;
    }

    const delBtn = event.target.closest('.rca-cfg-del-btn');
    if (delBtn) {
      if (rules.length <= 1) {
        showStatusMessage('Minimal 1 kategori RCA harus dipertahankan.', { isError: true });
        return;
      }
      const code = delBtn.dataset.code || '';
      rules = saveRcaCatalog(storageAdapter, removeRcaRule(rules, code));
      if (editingOriginalCode === code) {
        clearEditMode();
      }
      renderTable();
      onRcaCatalogChanged?.();
      showStatusMessage(`✓ Removed ${code}`);
    }
  });

  appStore?.on?.('others:subtabChanged', ({ subtabId } = {}) => {
    if (subtabId === 'subtab-rca') {
      renderTable();
    }
  });

  renderTable();

  return {
    render: renderTable,
  };
}
