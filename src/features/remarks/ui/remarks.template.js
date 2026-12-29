/**
 * Renders the Master Remarks Editor workspace tab (`#tab-remarks`) without static inline styles.
 */
export function renderRemarksTemplate() {
  return `
    <div id="tab-remarks" class="tab-pane hidden">
      <div class="t-card flex-1-col card-flush-top">
        <div class="t-card-head">
          <div class="remarks-summary-group">
            <span class="t-card-title">Master Remarks</span>
            <span class="remarks-stat-pill">DOWN: <strong id="remarks-total-count">0</strong></span>
            <span class="remarks-stat-pill remarks-stat-pill--empty">No Remark: <strong id="remarks-empty-count">0</strong></span>
            <span class="remarks-stat-pill remarks-stat-pill--unclear">Needs Follow-Up: <strong id="remarks-unclear-count">0</strong></span>
            <span class="remarks-stat-pill remarks-stat-pill--edited">Edited: <strong id="remarks-edited-count">0</strong></span>
          </div>
          <div class="remarks-actions-group">
            <button type="button" class="tbtn-clr" id="btn-remarks-clear">Clear Overrides</button>
            <button type="button" class="tbtn-a" id="btn-remarks-copy">Copy Remarks</button>
          </div>
        </div>
        <div class="filter-bar">
          <div class="pm-smart-filter" id="remarks-clarity-filter" role="group" aria-label="Filter remark clarity">
            <button type="button" class="smart-pill active" data-clarity="all">All</button>
            <button type="button" class="smart-pill" data-clarity="unclear">Needs Follow-Up</button>
            <button type="button" class="smart-pill" data-clarity="empty">No Remark</button>
            <button type="button" class="smart-pill" data-clarity="clear">Actionable</button>
          </div>
          <input class="sinput" id="remarks-search" placeholder="New Site / Site Name / Cluster / RTS / RCA / Remark..." />
          <button type="button" class="tbtn-clr" id="btn-remarks-reset">Reset</button>
          <span id="remarks-copy-hint" class="st-copy-hint ml-auto">Output: NEW_SITE [RCA1 #2[RCA2] #3[RCA3]] REMARK</span>
        </div>
        <datalist id="remarks-rca2-list"></datalist>
        <datalist id="remarks-rca3-list"></datalist>
        <div class="scroll-y flex-1">
          <table class="dt remarks-table">
            <thead>
              <tr>
                <th>New Site</th>
                <th>Site Name</th>
                <th>Cluster</th>
                <th>Impact</th>
                <th>RTS</th>
                <th>Aging</th>
                <th>RCA</th>
                <th>RCA 2</th>
                <th>RCA 3</th>
                <th>Remark</th>
                <th>Hide</th>
                <th>Clarity</th>
              </tr>
            </thead>
            <tbody id="remarks-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}
