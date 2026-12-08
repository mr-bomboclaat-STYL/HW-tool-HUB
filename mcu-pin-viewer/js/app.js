/**
 * MCU Pin Viewer — main app controller
 */
import { parseMex, parseCsvText, parseXlsxBuffer, updatePinInXml, serializeMex } from './nxp-parser.js?v=3';
import {
  renderPackage, detectPackageType, buildLegend,
  zoomViewBox, panViewBox, resetViewBox, periKey,
} from './package-view.js?v=5';
import { renderTable, setupSortHeaders, highlightRow } from './table-view.js?v=3';
import { diffPins, detectConflicts } from './diff.js?v=3';

// ── State ─────────────────────────────────────────────────────────────────────
const state = {
  pinData: null,
  fileHandle: null,
  canEdit: false,
  currentView: 'pkg',
  selectedPin: null,
  activeFn: 'all',
  searchQuery: '',
  dirty: false,
  hiddenPeripherals: new Set(),   // peripheral keys hidden via legend filter
};

// ── DOM refs ──────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const btnOpen       = $('btn-open');
const btnSave       = $('btn-save');
const btnExport     = $('btn-export');
const exportMenu    = $('export-menu');
const btnPkgView    = $('btn-pkg-view');
const btnTableView  = $('btn-table-view');
const deviceBar     = $('device-bar');
const dropZone      = $('drop-zone');
const pkgView       = $('pkg-view');
const tableView     = $('table-view');
const pkgSvg        = $('pkg-svg');
const pkgLegend     = $('pkg-legend');
const tableBody     = $('table-body');
const tableThead    = document.querySelector('#pin-table thead');
const sidePanel     = $('side-panel');
const selectFn      = $('select-function');
const searchInput   = $('search-input');
const statusMsg     = $('status-msg');
const statusRight   = $('status-right');
const editPinNum    = $('edit-pin-num');
const editMux       = $('edit-mux');
const editLabel     = $('edit-label');
const editPeri      = $('edit-peripheral');
const editSignal    = $('edit-signal');
const editFn        = $('edit-function');
const btnApply      = $('btn-apply');
const editHint      = $('edit-hint');
const btnClosePanel = $('btn-close-panel');
const btnCompare      = $('btn-compare');
const compareView     = $('compare-view');
const compareSummary  = $('compare-summary');
const compareSideBySide = $('compare-sidebyside');
const compareOverlay  = $('compare-overlay');
const compareTableWrap = $('compare-table');
const diffBody        = $('diff-body');
const compareSvgLeft  = $('compare-svg-left');
const compareSvgRight = $('compare-svg-right');
const compareSvgOverlay = $('compare-svg-overlay');
const compareLabelLeft  = $('compare-label-left');
const compareLabelRight = $('compare-label-right');
const btnCloseCompare = $('btn-close-compare');
const conflictBadge   = $('conflict-badge');

// ── File open ─────────────────────────────────────────────────────────────────
btnOpen.addEventListener('click', openFile);
$('file-input').addEventListener('change', e => loadFileObject(e.target.files[0]));

async function openFile() {
  if ('showOpenFilePicker' in window) {
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [{ description: 'NXP Config / Pin Table',
          accept: { 'text/*': ['.mex', '.csv'],
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } }],
        multiple: false,
      });
      state.fileHandle = handle;
      const file = await handle.getFile();
      const perm = await handle.queryPermission({ mode: 'readwrite' });
      state.canEdit = perm === 'granted' ||
        await handle.requestPermission({ mode: 'readwrite' }) === 'granted';
      await loadFileObject(file);
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  $('file-input').click();
}

// ── Drag & drop ───────────────────────────────────────────────────────────────
dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', async e => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  if (e.dataTransfer.files[0]) loadFileObject(e.dataTransfer.files[0]);
});

// ── Load file ─────────────────────────────────────────────────────────────────
async function loadFileObject(file) {
  if (!file) return;
  setStatus(`Loading ${file.name}…`);
  try {
    const ext = file.name.split('.').pop().toLowerCase();
    let pinData;
    if (ext === 'mex') {
      pinData = parseMex(await file.text());
    } else if (ext === 'csv') {
      pinData = parseCsvText(await file.text());
      state.canEdit = false;
    } else if (ext === 'xlsx') {
      pinData = await parseXlsxBuffer(new Uint8Array(await file.arrayBuffer()));
      state.canEdit = false;
    } else {
      throw new Error(`Unsupported file type: .${ext}`);
    }
    state.pinData = pinData;
    state.dirty   = false;
    state.hiddenPeripherals.clear();
    applyData(file.name);
  } catch (err) {
    setStatus(`Error: ${err.message}`);
    console.error(err);
  }
}

// ── Apply data to UI ──────────────────────────────────────────────────────────
function applyData(filename) {
  const { pinData } = state;
  $('info-device').textContent  = pinData.device  || '(unknown)';
  $('info-package').textContent = pinData.package || '(unknown)';
  $('info-pins').textContent    = pinData.pinCount || pinData.allPins.length;
  deviceBar.classList.remove('hidden');
  dropZone.classList.add('hidden');

  selectFn.innerHTML = '';
  const allOpt = document.createElement('option');
  allOpt.value = 'all'; allOpt.textContent = 'All groups';
  selectFn.appendChild(allOpt);
  for (const fn of Object.keys(pinData.functions)) {
    const opt = document.createElement('option');
    opt.value = fn; opt.textContent = fn;
    selectFn.appendChild(opt);
  }
  state.activeFn = 'all';

  updateEditAccess();
  btnSave.disabled    = true;
  btnExport.disabled  = false;
  btnCompare.disabled = false;
  checkConflicts();
  switchView(state.currentView);
  setStatus(`Loaded: ${filename} · ${pinData.allPins.length} pins`);
  statusRight.textContent = state.canEdit ? '✎ Edit enabled' : '👁 View only';
}

function updateEditAccess() {
  const editable = state.canEdit && !!state.pinData?.xmlDoc;
  editMux.readOnly   = !editable;
  editLabel.readOnly = !editable;
  editMux.classList.toggle('editable',   editable);
  editLabel.classList.toggle('editable', editable);
  btnApply.disabled  = !editable;
  editHint.textContent = editable
    ? 'Edit the fields above and click Apply.'
    : state.canEdit
      ? 'Editing only available for .mex files.'
      : 'Open the .mex file (not CSV) to enable editing.';
}

// ── Filtered pins ─────────────────────────────────────────────────────────────
function filteredPins() {
  if (!state.pinData) return [];
  let pins = state.activeFn === 'all'
    ? state.pinData.allPins
    : (state.pinData.functions[state.activeFn] || []);
  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    pins = pins.filter(p =>
      (p.pinNum    || '').toLowerCase().includes(q) ||
      (p.mux       || '').toLowerCase().includes(q) ||
      (p.label     || '').toLowerCase().includes(q) ||
      (p.peripheral|| '').toLowerCase().includes(q) ||
      (p.signal    || '').toLowerCase().includes(q)
    );
  }
  return pins;
}

// ── Refresh ───────────────────────────────────────────────────────────────────
function refreshViews() {
  const pins   = filteredPins();
  const pkgType = detectPackageType(state.pinData);

  if (state.currentView === 'pkg') {
    // Always render all pins for correct layout; pass matched set for dimming
    const allPins = state.activeFn === 'all'
      ? state.pinData.allPins
      : (state.pinData.functions[state.activeFn] || []);
    const matchedSet = (pins !== allPins) ? new Set(pins.map(p => p.pinNum)) : null;
    renderPackage(pkgSvg, allPins, {
      packageType:        pkgType,
      deviceLabel:        state.pinData.device  || '',
      packageLabel:       state.pinData.package || '',
      hiddenPeripherals:  state.hiddenPeripherals,
      matchedPins:        matchedSet,
      onPinClick: pin => selectPin(pin),
    });
    renderLegend(allPins, matchedSet);
    // Restore selected pin highlight
    if (state.selectedPin) {
      const el = pkgSvg.querySelector(`[data-pin="${CSS.escape(state.selectedPin.pinNum)}"]`);
      if (el) el.classList.add('selected');
    }
  } else {
    renderTable(tableBody, pins, (pin, _tr) => selectPin(pin));
    // Restore selected pin highlight after table rebuild
    if (state.selectedPin) {
      highlightRow(tableBody, state.selectedPin);
      const selRow = tableBody.querySelector('tr.selected');
      if (selRow) selRow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }
}

// ── Legend ────────────────────────────────────────────────────────────────────
function renderLegend(pins, matchedSet) {
  pkgLegend.innerHTML = '';
  // Build set of peripheral keys that have at least one matched pin
  let activeKeys = null;
  if (matchedSet) {
    activeKeys = new Set();
    for (const p of pins) {
      if (matchedSet.has(p.pinNum)) activeKeys.add(periKey(p));
    }
  }
  const legendItems = buildLegend(pins);
  for (let i = 0; i < legendItems.length; i++) {
    const { col, label } = legendItems[i];
    const item = document.createElement('div');
    item.className = 'legend-item';
    if (activeKeys) {
      // Search active: dim by search match, ignore hidden groups
      if (!activeKeys.has(label)) item.classList.add('legend-dimmed');
    } else {
      if (state.hiddenPeripherals.has(label)) item.classList.add('legend-hidden');
    }

    const dot = document.createElement('span');
    dot.className = 'legend-dot';
    dot.style.background = col;

    const lbl = document.createElement('span');
    lbl.textContent = label;

    // Show shortcut hint (1-9, 0 for 10th)
    const keyHint = document.createElement('span');
    keyHint.className = 'legend-key-hint';
    keyHint.textContent = i < 9 ? (i + 1) : i === 9 ? '0' : '';
    if (keyHint.textContent) item.appendChild(keyHint);

    item.appendChild(dot);
    item.appendChild(lbl);
    item.title = `Click to toggle ${label}` + (i < 10 ? ` [${keyHint.textContent}]` : '');
    item.addEventListener('click', () => togglePeriFilter(label));
    pkgLegend.appendChild(item);
  }
  // Store legend order for keyboard shortcuts
  state._legendOrder = legendItems.map(l => l.label);
}

function togglePeriFilter(key) {
  if (state.hiddenPeripherals.has(key)) state.hiddenPeripherals.delete(key);
  else state.hiddenPeripherals.add(key);
  refreshViews();
}

// ── View toggle ───────────────────────────────────────────────────────────────
btnPkgView.addEventListener('click',   () => switchView('pkg'));
btnTableView.addEventListener('click', () => switchView('table'));

function switchView(v) {
  state.currentView = v;
  btnPkgView.classList.toggle('active',   v === 'pkg');
  btnTableView.classList.toggle('active', v === 'table');
  document.querySelector('.view-toggle').dataset.active = v;
  const hasData = !!state.pinData;
  pkgView.classList.toggle('hidden',    v !== 'pkg' || !hasData);
  tableView.classList.toggle('hidden',  v !== 'table' || !hasData);
  compareView.classList.add('hidden');
  dropZone.classList.toggle('hidden', hasData);
  if (hasData) refreshViews();
}

// ── Filter controls ───────────────────────────────────────────────────────────
selectFn.addEventListener('change', () => { state.activeFn = selectFn.value; refreshViews(); });
searchInput.addEventListener('input', () => { state.searchQuery = searchInput.value.trim(); refreshViews(); });
searchInput.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    searchInput.value = '';
    state.searchQuery = '';
    refreshViews();
    searchInput.blur();
  }
});
setupSortHeaders(tableThead, () => {
  if (state.pinData) renderTable(tableBody, filteredPins(), (pin, _tr) => selectPin(pin));
});

// ── Zoom / pan ────────────────────────────────────────────────────────────────
$('btn-zoom-in').addEventListener('click',    () => { zoomViewBox(pkgSvg, 1.3); });
$('btn-zoom-out').addEventListener('click',   () => { zoomViewBox(pkgSvg, 1 / 1.3); });
$('btn-zoom-reset').addEventListener('click', () => { resetViewBox(pkgSvg); });

// Mouse wheel zoom
pkgSvg.addEventListener('wheel', e => {
  e.preventDefault();
  const rect  = pkgSvg.getBoundingClientRect();
  const vb    = pkgSvg.viewBox.baseVal;
  // Convert screen coords to SVG coords
  const svgX  = vb.x + (e.clientX - rect.left) / rect.width  * vb.width;
  const svgY  = vb.y + (e.clientY - rect.top)  / rect.height * vb.height;
  zoomViewBox(pkgSvg, e.deltaY < 0 ? 1.15 : 1 / 1.15, svgX, svgY);
}, { passive: false });

// Drag pan — left button only, suppress pin clicks while dragging
let _dragging = false, _didDrag = false, _lastDX = 0, _lastDY = 0;
pkgSvg.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  _dragging = true; _didDrag = false;
  _lastDX = e.clientX; _lastDY = e.clientY;
  pkgSvg.style.cursor = 'grabbing';
  // Blur any focused input so keyboard shortcuts work on pkg view
  if (document.activeElement?.matches('input, textarea, select')) document.activeElement.blur();
  e.preventDefault();
});
document.addEventListener('mouseup', () => {
  _dragging = false;
  if (pkgSvg) pkgSvg.style.cursor = 'grab';
});
document.addEventListener('mousemove', e => {
  if (!_dragging) return;
  const dx = e.clientX - _lastDX, dy = e.clientY - _lastDY;
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) _didDrag = true;
  panViewBox(pkgSvg, dx, dy);
  _lastDX = e.clientX; _lastDY = e.clientY;
});
// Disable right-click context menu on package view
pkgSvg.addEventListener('contextmenu', e => e.preventDefault());
// Suppress pin clicks when dragging
pkgSvg.addEventListener('click', e => {
  if (_didDrag) { e.stopPropagation(); _didDrag = false; }
}, true);

// ── Pin selection ─────────────────────────────────────────────────────────────
function selectPin(pin) {
  state.selectedPin = pin;
  editPinNum.value  = pin.pinNum     || '';
  editMux.value     = pin.mux        || '';
  editLabel.value   = pin.label      || '';
  editPeri.value    = pin.peripheral || '';
  editSignal.value  = pin.signal     || '';
  editFn.value      = pin.function   || '';
  sidePanel.classList.remove('hidden');

  // Always highlight in both views (bidirectional sync)
  highlightRow(tableBody, pin);
  const selRow = tableBody.querySelector('tr.selected');
  if (selRow) selRow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

  for (const el of pkgSvg.querySelectorAll('.pkg-pin-body')) el.classList.remove('selected');
  pkgSvg.querySelector(`[data-pin="${CSS.escape(pin.pinNum)}"]`)?.classList.add('selected');
}

btnClosePanel.addEventListener('click', () => {
  sidePanel.classList.add('hidden');
  state.selectedPin = null;
  for (const el of pkgSvg.querySelectorAll('.pkg-pin-body')) el.classList.remove('selected');
  for (const tr of tableBody.querySelectorAll('tr')) tr.classList.remove('selected');
});

// ── Pin editing ───────────────────────────────────────────────────────────────
btnApply.addEventListener('click', () => {
  if (!state.selectedPin || !state.pinData?.xmlDoc) return;
  updatePinInXml(state.selectedPin, editLabel.value.trim(), editMux.value.trim());
  state.dirty = true;
  btnSave.disabled = false;
  refreshViews();
  setStatus(`Updated pin ${state.selectedPin.pinNum}`);
});

// ── Save ──────────────────────────────────────────────────────────────────────
btnSave.addEventListener('click', async () => {
  if (!state.pinData?.xmlDoc) return;
  const xml = serializeMex(state.pinData.xmlDoc);
  if (state.fileHandle && state.canEdit) {
    try {
      const writable = await state.fileHandle.createWritable();
      await writable.write(xml);
      await writable.close();
      state.dirty = false;
      btnSave.disabled = true;
      setStatus('Saved to original file.');
    } catch (err) {
      setStatus(`Save failed: ${err.message}`);
    }
  } else {
    downloadBlob(xml, 'modified.mex', 'application/xml');
    setStatus('Downloaded modified.mex');
  }
});

// ── Export ────────────────────────────────────────────────────────────────────
btnExport.addEventListener('click', () => {
  exportMenu.classList.toggle('hidden');
});
document.addEventListener('click', e => {
  if (!e.target.closest('.export-wrap')) exportMenu.classList.add('hidden');
});

for (const item of document.querySelectorAll('.export-item')) {
  item.addEventListener('click', () => {
    exportMenu.classList.add('hidden');
    doExport(item.dataset.fmt);
  });
}

function doExport(fmt) {
  if (!state.pinData) return;
  const pins   = filteredPins();
  const device = state.pinData.device  || 'device';
  const fnName = state.activeFn === 'all' ? 'all' : state.activeFn;
  const fname  = `${device}_pins_${fnName}`;

  if (fmt === 'csv') {
    // UTF-8 BOM so Excel opens it correctly
    const bom  = '﻿';
    const rows = [['Pin #', 'Signal / Mux', 'Label', 'Peripheral', 'Signal', 'Function Group', 'Direction']];
    for (const p of pins) rows.push([p.pinNum, p.mux, p.label, p.peripheral, p.signal, p.function, p.direction]);
    const csv  = rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    downloadBlob(bom + csv, `${fname}.csv`, 'text/csv;charset=utf-8');
    setStatus(`Exported ${pins.length} pins as CSV`);

  } else if (fmt === 'markdown') {
    const lines = ['| Pin # | Signal / Mux | Label | Peripheral | Function Group |',
                   '|-------|-------------|-------|-----------|----------------|'];
    for (const p of pins) {
      lines.push(`| ${p.pinNum} | ${p.mux || '—'} | ${p.label || ''} | ${p.peripheral || ''} | ${p.function} |`);
    }
    downloadBlob(lines.join('\n'), `${fname}.md`, 'text/markdown');
    setStatus(`Exported ${pins.length} pins as Markdown`);

  } else if (fmt === 'json') {
    const data = JSON.stringify({ device, package: state.pinData.package, pins }, null, 2);
    downloadBlob(data, `${fname}.json`, 'application/json');
    setStatus(`Exported ${pins.length} pins as JSON`);
  }
}

function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const a    = document.createElement('a');
  a.href     = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ── Compare / Diff ───────────────────────────────────────────────────────────
let compareState = { diffs: null, otherPinData: null, otherFilename: '', mode: 'side-by-side' };

btnCompare.addEventListener('click', openCompareFile);

async function openCompareFile() {
  if (!state.pinData) return;
  let file;
  if ('showOpenFilePicker' in window) {
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [{ description: 'NXP .mex file', accept: { 'text/*': ['.mex'] } }],
        multiple: false,
      });
      file = await handle.getFile();
    } catch (err) { if (err.name === 'AbortError') return; }
  }
  if (!file) return;
  try {
    const other = parseMex(await file.text());
    const diffs = diffPins(state.pinData.allPins, other.allPins);
    compareState.diffs = diffs;
    compareState.otherPinData = other;
    compareState.otherFilename = file.name;
    showCompareView();
  } catch (err) {
    setStatus(`Compare error: ${err.message}`);
  }
}

function showCompareView() {
  const { diffs, otherPinData, otherFilename } = compareState;
  const changed = diffs.filter(d => d.status === 'changed').length;
  const added   = diffs.filter(d => d.status === 'added').length;
  const removed = diffs.filter(d => d.status === 'removed').length;
  compareSummary.textContent = `vs ${otherFilename}: ${changed} changed, ${added} added, ${removed} removed`;

  pkgView.classList.add('hidden');
  tableView.classList.add('hidden');
  compareView.classList.remove('hidden');

  setCompareMode(compareState.mode);
  setStatus(`Compare: ${diffs.length} differences found`);
}

function setCompareMode(mode) {
  compareState.mode = mode;
  for (const btn of document.querySelectorAll('.compare-mode-btn')) {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  }
  document.querySelector('.compare-mode-toggle').dataset.mode = mode;
  compareSideBySide.classList.toggle('hidden', mode !== 'side-by-side');
  compareOverlay.classList.toggle('hidden', mode !== 'overlay');
  compareTableWrap.classList.toggle('hidden', mode !== 'table');

  if (mode === 'side-by-side') renderCompareSideBySide();
  else if (mode === 'overlay') renderCompareOverlay();
  else if (mode === 'table') renderCompareTable();
}

function storeOrigVB(svgEl) {
  const vb = svgEl.viewBox.baseVal;
  svgEl._origVB = { x: vb.x, y: vb.y, w: vb.width, h: vb.height };
}

function buildDiffMap(diffs) {
  const map = new Map();
  for (const d of diffs) map.set(d.pinNum, d);
  return map;
}

function applyDiffHighlights(svgEl, diffMap, side) {
  for (const pinEl of svgEl.querySelectorAll('.pkg-pin-body')) {
    const pinNum = pinEl.dataset.pin;
    const d = diffMap.get(pinNum);
    if (!d) continue;
    if (d.status === 'changed') {
      pinEl.classList.add('diff-highlight-changed');
    } else if (d.status === 'added' && side === 'right') {
      pinEl.classList.add('diff-highlight-added');
    } else if (d.status === 'removed' && side === 'left') {
      pinEl.classList.add('diff-highlight-removed');
    }
  }
}

function renderCompareSideBySide() {
  const { diffs, otherPinData } = compareState;
  const diffMap = buildDiffMap(diffs);
  const pkgType = detectPackageType(state.pinData);
  const otherPkgType = detectPackageType(otherPinData);

  compareLabelLeft.textContent = `Current (${state.pinData.device || 'unknown'})`;
  compareLabelRight.textContent = `${compareState.otherFilename}`;

  renderPackage(compareSvgLeft, state.pinData.allPins, {
    packageType: pkgType,
    deviceLabel: state.pinData.device || '',
    packageLabel: state.pinData.package || '',
    hiddenPeripherals: new Set(),
    onPinClick: pin => selectPin(pin),
  });
  storeOrigVB(compareSvgLeft);
  applyDiffHighlights(compareSvgLeft, diffMap, 'left');

  renderPackage(compareSvgRight, otherPinData.allPins, {
    packageType: otherPkgType,
    deviceLabel: otherPinData.device || '',
    packageLabel: otherPinData.package || '',
    hiddenPeripherals: new Set(),
    onPinClick: pin => selectPin(pin),
  });
  storeOrigVB(compareSvgRight);
  applyDiffHighlights(compareSvgRight, diffMap, 'right');
}

function renderCompareOverlay() {
  const { diffs } = compareState;
  const diffMap = buildDiffMap(diffs);
  const pkgType = detectPackageType(state.pinData);

  renderPackage(compareSvgOverlay, state.pinData.allPins, {
    packageType: pkgType,
    deviceLabel: state.pinData.device || '',
    packageLabel: state.pinData.package || '',
    hiddenPeripherals: new Set(),
    onPinClick: pin => selectPin(pin),
  });
  storeOrigVB(compareSvgOverlay);

  for (const pinEl of compareSvgOverlay.querySelectorAll('.pkg-pin-body')) {
    const pinNum = pinEl.dataset.pin;
    const d = diffMap.get(pinNum);
    if (d) {
      if (d.status === 'changed') pinEl.classList.add('diff-highlight-changed');
      else if (d.status === 'removed') pinEl.classList.add('diff-highlight-removed');
    } else {
      pinEl.classList.add('diff-highlight-unchanged');
    }
  }

  for (const d of diffs) {
    if (d.status === 'added' && d.newPin) {
      const marker = compareSvgOverlay.querySelector(`[data-pin="${CSS.escape(d.pinNum)}"]`);
      if (marker) marker.classList.add('diff-highlight-added');
    }
  }
}

function renderCompareTable() {
  const { diffs, otherFilename } = compareState;
  while (diffBody.firstChild) diffBody.removeChild(diffBody.firstChild);

  if (!diffs.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5; td.textContent = 'No differences found.';
    td.style.textAlign = 'center'; td.style.padding = '20px';
    tr.appendChild(td); diffBody.appendChild(tr);
    return;
  }

  for (const d of diffs) {
    if (d.status === 'changed') {
      for (const f of d.fields) {
        const tr = document.createElement('tr');
        tr.className = 'diff-row-changed';
        tr.innerHTML = `<td><span class="diff-status diff-status-changed">changed</span></td>
          <td>${d.pinNum}</td><td>${f.key}</td>
          <td class="diff-old">${f.old || '(empty)'}</td>
          <td class="diff-new">${f.new || '(empty)'}</td>`;
        diffBody.appendChild(tr);
      }
    } else {
      const tr = document.createElement('tr');
      tr.className = `diff-row-${d.status}`;
      const pin = d.oldPin || d.newPin;
      tr.innerHTML = `<td><span class="diff-status diff-status-${d.status}">${d.status}</span></td>
        <td>${d.pinNum}</td><td>—</td>
        <td>${d.status === 'removed' ? (pin.mux || '') : ''}</td>
        <td>${d.status === 'added' ? (pin.mux || '') : ''}</td>`;
      diffBody.appendChild(tr);
    }
  }
}

for (const btn of document.querySelectorAll('.compare-mode-btn')) {
  btn.addEventListener('click', () => setCompareMode(btn.dataset.mode));
}

btnCloseCompare.addEventListener('click', () => {
  compareView.classList.add('hidden');
  switchView(state.currentView);
});

// ── Compare zoom/pan (per-SVG, independent of main pkg-svg) ─────────────────
function setupCompareZoomPan(svgEl) {
  function getVB() {
    const vb = svgEl.viewBox.baseVal;
    return { x: vb.x, y: vb.y, w: vb.width, h: vb.height };
  }
  function setVB(v) {
    svgEl.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
    const orig = svgEl._origVB;
    if (orig) svgEl.classList.toggle('zoomed-labels', orig.w / v.w > 1.8);
  }

  svgEl.addEventListener('wheel', e => {
    e.preventDefault();
    const vb = getVB();
    const rect = svgEl.getBoundingClientRect();
    const svgX = vb.x + (e.clientX - rect.left) / rect.width * vb.w;
    const svgY = vb.y + (e.clientY - rect.top) / rect.height * vb.h;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setVB({
      x: svgX - (svgX - vb.x) / factor,
      y: svgY - (svgY - vb.y) / factor,
      w: vb.w / factor,
      h: vb.h / factor,
    });
  }, { passive: false });

  let dragging = false, didDrag = false, lastX = 0, lastY = 0;
  svgEl.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    dragging = true; didDrag = false;
    lastX = e.clientX; lastY = e.clientY;
    svgEl.style.cursor = 'grabbing';
    e.preventDefault();
  });
  document.addEventListener('mouseup', () => {
    if (dragging) { dragging = false; svgEl.style.cursor = 'grab'; }
  });
  document.addEventListener('mousemove', e => {
    if (!dragging) return;
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) didDrag = true;
    const vb = getVB();
    const rect = svgEl.getBoundingClientRect();
    setVB({
      x: vb.x - dx * (vb.w / (rect.width || 600)),
      y: vb.y - dy * (vb.h / (rect.height || 600)),
      w: vb.w, h: vb.h,
    });
    lastX = e.clientX; lastY = e.clientY;
  });
  svgEl.addEventListener('click', e => {
    if (didDrag) { e.stopPropagation(); didDrag = false; }
  }, true);
  svgEl.addEventListener('contextmenu', e => e.preventDefault());
  svgEl.style.cursor = 'grab';
}

setupCompareZoomPan(compareSvgLeft);
setupCompareZoomPan(compareSvgRight);
setupCompareZoomPan(compareSvgOverlay);

// ── Conflict detection ───────────────────────────────────────────────────────
function checkConflicts() {
  if (!state.pinData) { conflictBadge.classList.add('hidden'); return; }
  const conflicts = detectConflicts(state.pinData.allPins);
  if (conflicts.length) {
    conflictBadge.textContent = `⚠ ${conflicts.length} conflict${conflicts.length > 1 ? 's' : ''}`;
    conflictBadge.title = conflicts.map(c => `${c.pinNum}: ${c.functions.join(', ')}`).join('\n');
    conflictBadge.classList.remove('hidden');
  } else {
    conflictBadge.classList.add('hidden');
  }
}

conflictBadge.addEventListener('click', () => {
  if (!state.pinData) return;
  const conflicts = detectConflicts(state.pinData.allPins);
  if (!conflicts.length) return;
  alert('Pin Conflicts:\n\n' + conflicts.map(c => `Pin ${c.pinNum}: ${c.functions.join(' vs ')}`).join('\n'));
});

// ── Status ────────────────────────────────────────────────────────────────────
function setStatus(msg) { statusMsg.textContent = msg; }

// ── Print ────────────────────────────────────────────────────────────────────
$('btn-print')?.addEventListener('click', () => window.print());

// ── Keyboard shortcuts for legend toggle ─────────────────────────────────────
// V hold → show key hints on legend
document.addEventListener('keydown', e => {
  if (e.key === 'v' && !e.target.matches('input, textarea, select')) pkgLegend.classList.add('show-hints');
});
document.addEventListener('keyup', e => {
  if (e.key === 'v') pkgLegend.classList.remove('show-hints');
});
window.addEventListener('blur', () => pkgLegend.classList.remove('show-hints'));

// Solo index for [ / ] cycling (-1 = no solo)
let _soloIdx = -1;

function soloGroup(idx) {
  const order = state._legendOrder;
  if (!order?.length) return;
  _soloIdx = ((idx % order.length) + order.length) % order.length;
  state.hiddenPeripherals.clear();
  for (let i = 0; i < order.length; i++) {
    if (i !== _soloIdx) state.hiddenPeripherals.add(order[i]);
  }
  refreshViews();
  setStatus(`Group: ${order[_soloIdx]} [${_soloIdx + 1}/${order.length}]`);
}

document.addEventListener('keydown', e => {
  if (!state.pinData || state.currentView !== 'pkg') return;
  if (e.target.matches('input, textarea, select')) return;

  const order = state._legendOrder;
  if (!order?.length) return;

  if (e.key === 's') {
    e.preventDefault();
    searchInput.focus();
    return;
  } else if (e.key === '=' || e.key === '+') {
    _soloIdx = -1;
    state.hiddenPeripherals.clear();
    refreshViews();
  } else if (e.key === '-') {
    _soloIdx = -1;
    for (const k of order) state.hiddenPeripherals.add(k);
    refreshViews();
  } else if (e.key === ']' || e.key === 'ư') {
    e.preventDefault();
    soloGroup(_soloIdx < 0 ? 0 : _soloIdx + 1);
  } else if (e.key === '[' || e.key === 'ơ') {
    e.preventDefault();
    soloGroup(_soloIdx < 0 ? 0 : _soloIdx - 1);
  } else if (e.key >= '0' && e.key <= '9') {
    const idx = e.key === '0' ? 9 : parseInt(e.key) - 1;
    if (idx < order.length) {
      _soloIdx = -1;
      togglePeriFilter(order[idx]);
    }
  }
});

// ── Init ──────────────────────────────────────────────────────────────────────
switchView('pkg');
