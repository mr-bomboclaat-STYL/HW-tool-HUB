import { parseAscNetlist, parseWirelist, diffNetlists, exportBomCsv } from './pads-parser.js?v=14';
import { SchematicView } from './schematic-view.js?v=14';
import { PdfSchematicView } from './pdf-schematic-view.js?v=14';

// ── DOM refs ──
const $dropZone    = document.getElementById('drop-zone');
const $mainArea    = document.getElementById('main-area');
const $bomView     = document.getElementById('bom-view');
const $netsView    = document.getElementById('nets-view');
const $schView     = document.getElementById('sch-view');
const $schContainer = document.getElementById('sch-container');
const $pdfView     = document.getElementById('pdf-view');
const $pdfContainer = document.getElementById('pdf-container');
const $pdfTab      = document.getElementById('btn-pdf-tab');
const $bomBody     = document.getElementById('bom-body');
const $netsBody    = document.getElementById('nets-body');
const $searchInput = document.getElementById('search-input');
const $filterBar   = document.getElementById('filter-bar');
const $filterCount = document.getElementById('filter-count');
const $prefixFilters = document.getElementById('prefix-filters');
const $sidePanel   = document.getElementById('side-panel');
const $panelTitle  = document.getElementById('panel-title');
const $panelBody   = document.getElementById('panel-body');
const $panelClose  = document.getElementById('panel-close');
const $viewToggle  = document.getElementById('view-toggle');
const $compareBanner = document.getElementById('compare-banner');
const $compareText   = document.getElementById('compare-text');
const $statusLeft  = document.getElementById('status-left');
const $statusRight = document.getElementById('status-right');
const $fileInput   = document.getElementById('file-input');
const $compareInput = document.getElementById('compare-input');
const $pdfImportInput = document.getElementById('pdf-import-input');
const $schImportBar = document.getElementById('sch-import-bar');
const $schWarn      = document.getElementById('sch-warn');
const $schWarnText  = document.getElementById('sch-warn-text');

// ── State ──
let data = null;
let compareData = null;
let diffResult = null;
let currentView = 'bom';
let activeFilter = 'all';
let activePrefixes = new Set();
let searchQuery = '';
let sortCol = 'refdes';
let sortDir = 'asc';
let netsSortCol = 'name';
let netsSortDir = 'asc';
let selectedRef = null;
let schematicView = null;
let pdfSchView = null;
let hasPdfSch = false;
let pdfBlobUrl = null;

// ── File handling ──
document.getElementById('btn-open').addEventListener('click', () => $fileInput.click());
document.getElementById('btn-compare').addEventListener('click', () => {
  if (compareData) { clearCompare(); return; }
  $compareInput.click();
});
document.getElementById('btn-export').addEventListener('click', doExport);
document.getElementById('btn-print').addEventListener('click', () => window.print());
document.getElementById('compare-close').addEventListener('click', clearCompare);

$fileInput.addEventListener('change', e => { if (e.target.files[0]) handleFileOpen(e.target.files[0]); e.target.value = ''; });
$compareInput.addEventListener('change', e => { if (e.target.files[0]) loadCompareFile(e.target.files[0]); e.target.value = ''; });
document.getElementById('btn-import-pdf').addEventListener('click', () => $pdfImportInput.click());
$pdfImportInput.addEventListener('change', e => { if (e.target.files[0]) loadPdfFile(e.target.files[0]); e.target.value = ''; });
document.getElementById('sch-warn-close').addEventListener('click', () => $schWarn.classList.add('hidden'));

// Drag & drop — support multiple files
$dropZone.addEventListener('dragover', e => { e.preventDefault(); $dropZone.classList.add('drag-over'); });
$dropZone.addEventListener('dragleave', () => $dropZone.classList.remove('drag-over'));
$dropZone.addEventListener('drop', e => {
  e.preventDefault();
  $dropZone.classList.remove('drag-over');
  const files = [...e.dataTransfer.files];
  if (files.length === 1) { handleFileOpen(files[0]); return; }
  // Multiple files: load netlist + PDF together
  for (const f of files) handleFileOpen(f);
});

function handleFileOpen(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.zip')) return loadZipFile(file);
  if (name.endsWith('.pdf')) return loadPdfFile(file);
  if (name.endsWith('.asc')) return loadFile(file);
}

function loadFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    data = parseAscNetlist(reader.result);
    compareData = null; diffResult = null;
    onDataLoaded(file.name);
  };
  reader.readAsText(file, 'windows-1252');
}

async function loadZipFile(file) {
  try {
    const zip = await JSZip.loadAsync(file);
    let wirFile = null;
    let wirSize = 0;
    let pdfEntry = null;
    let ascEntry = null;

    zip.forEach((path, entry) => {
      if (entry.dir) return;
      const lp = path.toLowerCase().replace(/\\/g, '/');
      const size = entry._data ? (entry._data.uncompressedSize || 0) : 0;
      if (lp.includes('/wir/') && !lp.endsWith('.dat') && size > wirSize) {
        wirFile = entry;
        wirSize = size;
      }
      if (lp.endsWith('.pdf')) pdfEntry = entry;
      if (lp.endsWith('.asc')) ascEntry = entry;
    });

    if (ascEntry) {
      const text = await ascEntry.async('string');
      data = parseAscNetlist(text);
      compareData = null; diffResult = null;
      onDataLoaded(file.name + ' → ' + ascEntry.name.split('/').pop());
    } else if (wirFile) {
      const text = await wirFile.async('string');
      data = parseWirelist(text);
      compareData = null; diffResult = null;
      onDataLoaded(file.name + ' → ' + wirFile.name.split('/').pop());
    } else {
      $statusLeft.textContent = 'No netlist data found in zip';
      return;
    }

    if (pdfEntry) {
      const ab = await pdfEntry.async('arraybuffer');
      await loadPdfIntoSchematic(ab, pdfEntry.name.split('/').pop());
    }
  } catch (err) {
    $statusLeft.textContent = 'Error reading zip: ' + err.message;
  }
}

async function loadPdfFile(file) {
  const ab = await file.arrayBuffer();
  await loadPdfIntoSchematic(ab, file.name);
  if (!data) {
    // PDF only — show raw PDF view
    if (pdfBlobUrl) URL.revokeObjectURL(pdfBlobUrl);
    pdfBlobUrl = URL.createObjectURL(new Blob([ab], { type: 'application/pdf' }));
    $pdfContainer.innerHTML = '';
    const iframe = document.createElement('iframe');
    iframe.src = pdfBlobUrl;
    iframe.title = 'Schematic PDF';
    $pdfContainer.appendChild(iframe);
    $pdfTab.style.display = '';
    $viewToggle.classList.add('has-pdf');
    $dropZone.classList.add('hidden');
    $mainArea.classList.remove('hidden');
    switchView('pdf');
  }
}

async function loadPdfIntoSchematic(arrayBuffer, name) {
  if (!pdfSchView) {
    pdfSchView = new PdfSchematicView($schContainer, showPartDetail, showSignalDetail);
  }
  await pdfSchView.loadPdf(arrayBuffer);
  if (data) pdfSchView.setData(data);
  hasPdfSch = true;
  $schImportBar.classList.add('hidden');
  const matchInfo = data ? checkPdfMatch() : '';
  $statusLeft.textContent = ($statusLeft.textContent || '') + ` + SCH PDF: ${name}${matchInfo}`;
}

function checkPdfMatch() {
  if (!data || !pdfSchView) return '';
  const stats = pdfSchView.getMatchStats();
  if (!stats || stats.total === 0) return '';
  const pct = Math.round(stats.matched / stats.total * 100);
  if (pct < 50) {
    $schWarnText.textContent = `Only ${stats.matched} of ${stats.total} components found in PDF (${pct}%) — schematic may not match the loaded netlist`;
    $schWarn.classList.remove('hidden');
  } else {
    $schWarn.classList.add('hidden');
  }
  return ` — ${stats.matched}/${stats.total} mapped`;
}

function loadCompareFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    compareData = parseAscNetlist(reader.result);
    diffResult = diffNetlists(data, compareData);
    $compareBanner.classList.remove('hidden');
    $compareText.textContent = `Comparing with: ${file.name}`;
    renderBom();
    renderNets();
    $statusLeft.textContent = `Compare: +${diffResult.parts.added.length} added, -${diffResult.parts.removed.length} removed, ~${diffResult.parts.changed.length} changed`;
  };
  reader.readAsText(file, 'windows-1252');
}

function clearCompare() {
  compareData = null; diffResult = null;
  $compareBanner.classList.add('hidden');
  renderBom();
  renderNets();
  $statusLeft.textContent = `${data.stats.partCount} components · ${data.stats.signalCount} signals`;
}

function onDataLoaded(filename) {
  $dropZone.classList.add('hidden');
  $mainArea.classList.remove('hidden');
  document.getElementById('stat-parts').textContent = data.stats.partCount;
  document.getElementById('stat-signals').textContent = data.stats.signalCount;
  document.getElementById('stat-connections').textContent = data.stats.connectionCount;
  document.getElementById('stat-dnf').textContent = data.stats.dnfCount;

  for (const id of ['btn-compare', 'btn-export', 'btn-print']) document.getElementById(id).disabled = false;
  $searchInput.disabled = false;

  const prefixes = new Map();
  for (const p of data.parts.values()) {
    const pf = p.refdes.replace(/[0-9]+$/, '');
    prefixes.set(pf, (prefixes.get(pf) || 0) + 1);
  }
  $prefixFilters.innerHTML = '';
  for (const [pf, count] of [...prefixes.entries()].sort((a, b) => b[1] - a[1])) {
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.dataset.prefix = pf;
    btn.textContent = `${pf} (${count})`;
    btn.addEventListener('click', () => togglePrefix(pf, btn));
    $prefixFilters.appendChild(btn);
  }

  $statusLeft.textContent = `${filename} — ${data.stats.partCount} components · ${data.stats.signalCount} signals`;
  $statusRight.textContent = data.format || 'EDA Toolbox · Netlist Viewer';

  renderBom();
  renderNets();

  // Init force-directed fallback only if no PDF schematic
  if (!hasPdfSch && !schematicView) {
    schematicView = new SchematicView($schContainer, showPartDetail, showSignalDetail);
  }
  if (!hasPdfSch && schematicView) schematicView.setData(data);
  if (pdfSchView) { pdfSchView.setData(data); checkPdfMatch(); }
  if (!hasPdfSch) $schImportBar.classList.remove('hidden');
}

// ── View toggle ──
$viewToggle.querySelectorAll('.vt-btn').forEach(btn => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

function switchView(view) {
  currentView = view;
  $viewToggle.querySelectorAll('.vt-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $viewToggle.dataset.active = view;
  $bomView.classList.toggle('hidden', view !== 'bom');
  $netsView.classList.toggle('hidden', view !== 'nets');
  $schView.classList.toggle('hidden', view !== 'sch');
  $pdfView.classList.toggle('hidden', view !== 'pdf');
  $filterBar.classList.toggle('hidden', view !== 'bom');
  if (view === 'sch') {
    $schImportBar.classList.toggle('hidden', hasPdfSch || !data);
    if (pdfSchView && hasPdfSch) pdfSchView.resize();
    else if (schematicView) schematicView.resize();
  }
}

// ── Search ──
$searchInput.addEventListener('input', e => {
  searchQuery = e.target.value.toLowerCase().trim();
  if (currentView === 'bom') renderBom();
  else if (currentView === 'nets') renderNets();
  if (currentView === 'sch' && pdfSchView && hasPdfSch) {
    pdfSchView.highlightSearch(searchQuery);
  }
});

// ── Filters ──
$filterBar.querySelectorAll('.filter-group:first-child .chip').forEach(btn => {
  btn.addEventListener('click', () => {
    activeFilter = btn.dataset.filter;
    $filterBar.querySelectorAll('.filter-group:first-child .chip').forEach(b => b.classList.toggle('active', b === btn));
    renderBom();
  });
});

function togglePrefix(pf, btn) {
  if (activePrefixes.has(pf)) { activePrefixes.delete(pf); btn.classList.remove('active'); }
  else { activePrefixes.add(pf); btn.classList.add('active'); }
  renderBom();
}

// ── Sorting ──
document.querySelectorAll('#bom-table th.sortable').forEach(th => {
  th.addEventListener('click', () => {
    const col = th.dataset.sort;
    if (sortCol === col) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
    else { sortCol = col; sortDir = 'asc'; }
    document.querySelectorAll('#bom-table th').forEach(h => h.classList.remove('sort-asc', 'sort-desc'));
    th.classList.add(sortDir === 'asc' ? 'sort-asc' : 'sort-desc');
    renderBom();
  });
});
document.querySelectorAll('#nets-table th.sortable').forEach(th => {
  th.addEventListener('click', () => {
    const col = th.dataset.sort;
    if (netsSortCol === col) netsSortDir = netsSortDir === 'asc' ? 'desc' : 'asc';
    else { netsSortCol = col; netsSortDir = 'asc'; }
    document.querySelectorAll('#nets-table th').forEach(h => h.classList.remove('sort-asc', 'sort-desc'));
    th.classList.add(netsSortDir === 'asc' ? 'sort-asc' : 'sort-desc');
    renderNets();
  });
});

// ── BOM rendering ──
function getFilteredParts() {
  let parts = [...data.parts.values()];

  if (activeFilter === 'fit') parts = parts.filter(p => p.attrs['Fit/DNF'] !== 'DNF');
  if (activeFilter === 'dnf') parts = parts.filter(p => p.attrs['Fit/DNF'] === 'DNF');

  if (activePrefixes.size) {
    parts = parts.filter(p => {
      const pf = p.refdes.replace(/[0-9]+$/, '');
      return activePrefixes.has(pf);
    });
  }

  if (searchQuery) {
    parts = parts.filter(p =>
      p.refdes.toLowerCase().includes(searchQuery) ||
      (p.attrs.Value || '').toLowerCase().includes(searchQuery) ||
      p.partType.toLowerCase().includes(searchQuery) ||
      p.footprint.toLowerCase().includes(searchQuery) ||
      (p.attrs.PKG_TYPE || '').toLowerCase().includes(searchQuery) ||
      p.nets.some(n => n.signal.toLowerCase().includes(searchQuery))
    );
  }

  const dir = sortDir === 'asc' ? 1 : -1;
  parts.sort((a, b) => {
    let va, vb;
    switch (sortCol) {
      case 'refdes':    return dir * naturalSort(a.refdes, b.refdes);
      case 'value':     va = a.attrs.Value || ''; vb = b.attrs.Value || ''; break;
      case 'package':   va = a.attrs.PKG_TYPE || a.footprint; vb = b.attrs.PKG_TYPE || b.footprint; break;
      case 'tolerance': va = a.attrs.Tolerance || ''; vb = b.attrs.Tolerance || ''; break;
      case 'fit':       va = a.attrs['Fit/DNF'] || ''; vb = b.attrs['Fit/DNF'] || ''; break;
      case 'nets':      return dir * (a.nets.length - b.nets.length);
      default:          va = ''; vb = '';
    }
    return dir * va.localeCompare(vb);
  });

  return parts;
}

function renderBom() {
  const parts = getFilteredParts();
  $filterCount.textContent = `${parts.length} of ${data.stats.partCount}`;

  const frag = document.createDocumentFragment();
  let idx = 0;

  const removedRefs = diffResult ? new Set(diffResult.parts.removed.map(p => p.refdes)) : new Set();
  const changedRefs = diffResult ? new Map(diffResult.parts.changed.map(c => [c.refdes, c])) : new Map();
  const addedRefs = diffResult ? new Set(diffResult.parts.added.map(p => p.refdes)) : new Set();

  for (const part of parts) {
    idx++;
    const tr = document.createElement('tr');
    if (addedRefs.has(part.refdes))   tr.classList.add('diff-added');
    if (changedRefs.has(part.refdes)) tr.classList.add('diff-changed');
    if (selectedRef === part.refdes)  tr.classList.add('selected');
    tr.dataset.ref = part.refdes;
    tr.innerHTML = `
      <td class="col-num">${idx}</td>
      <td class="col-ref">${esc(part.refdes)}</td>
      <td class="col-val">${esc(part.attrs.Value || '')}</td>
      <td class="col-pkg">${esc(part.attrs.PKG_TYPE || part.footprint)}</td>
      <td class="col-tol">${esc(part.attrs.Tolerance || '')}</td>
      <td class="col-fit">${fitBadge(part.attrs['Fit/DNF'])}</td>
      <td class="col-nets">${part.nets.length}</td>`;
    tr.addEventListener('click', () => showPartDetail(part.refdes));
    frag.appendChild(tr);
  }

  if (diffResult) {
    for (const part of diffResult.parts.removed) {
      if (searchQuery && !part.refdes.toLowerCase().includes(searchQuery)) continue;
      idx++;
      const tr = document.createElement('tr');
      tr.classList.add('diff-removed');
      tr.innerHTML = `
        <td class="col-num">${idx}</td>
        <td class="col-ref">${esc(part.refdes)}</td>
        <td class="col-val">${esc(part.attrs.Value || '')}</td>
        <td class="col-pkg">${esc(part.attrs.PKG_TYPE || part.footprint)}</td>
        <td class="col-tol">${esc(part.attrs.Tolerance || '')}</td>
        <td class="col-fit">${fitBadge(part.attrs['Fit/DNF'])}</td>
        <td class="col-nets">${part.nets.length}</td>`;
      frag.appendChild(tr);
    }
  }

  $bomBody.innerHTML = '';
  $bomBody.appendChild(frag);
}

// ── Nets rendering ──
function classifySignal(name) {
  const up = name.toUpperCase();
  if (up.includes('GND') || up.includes('VSS') || up.includes('AGND')) return 'gnd';
  if (up.includes('VDD') || up.includes('VCC') || up.includes('V3V3') || up.includes('V1V8') ||
      up.match(/^\+?\d+V/) || up.startsWith('+') || up.includes('_SYS') && up.includes('V')) return 'pwr';
  if (name.startsWith('$')) return 'auto';
  return 'sig';
}

function getFilteredSignals() {
  let sigs = [...data.signals.values()];

  if (searchQuery) {
    sigs = sigs.filter(s =>
      s.name.toLowerCase().includes(searchQuery) ||
      s.connections.some(c => c.refdes.toLowerCase().includes(searchQuery))
    );
  }

  const dir = netsSortDir === 'asc' ? 1 : -1;
  sigs.sort((a, b) => {
    switch (netsSortCol) {
      case 'name': return dir * a.name.localeCompare(b.name);
      case 'type': return dir * classifySignal(a.name).localeCompare(classifySignal(b.name));
      case 'pins': return dir * (a.connections.length - b.connections.length);
      default: return 0;
    }
  });

  return sigs;
}

function renderNets() {
  const sigs = getFilteredSignals();
  const frag = document.createDocumentFragment();

  const addedSigs = diffResult ? new Set(diffResult.signals.added.map(s => s.name)) : new Set();
  const changedSigs = diffResult ? new Set(diffResult.signals.changed.map(s => s.name)) : new Set();

  let idx = 0;
  for (const sig of sigs) {
    idx++;
    const type = classifySignal(sig.name);
    const typeLabel = { pwr: 'PWR', gnd: 'GND', sig: 'SIG', auto: 'AUTO' }[type];
    const typeCls = `net-type net-type-${type}`;
    const uniqueRefs = [...new Set(sig.connections.map(c => c.refdes))];

    const tr = document.createElement('tr');
    if (addedSigs.has(sig.name))   tr.classList.add('diff-added');
    if (changedSigs.has(sig.name)) tr.classList.add('diff-changed');
    tr.innerHTML = `
      <td class="col-num">${idx}</td>
      <td class="col-sig">${esc(sig.name)}</td>
      <td class="col-type"><span class="${typeCls}">${typeLabel}</span></td>
      <td class="col-pins">${sig.connections.length}</td>
      <td class="col-comps"><div class="comp-tags">${uniqueRefs.map(r => `<span class="comp-tag" data-ref="${esc(r)}">${esc(r)}</span>`).join('')}</div></td>`;
    tr.addEventListener('click', () => showSignalDetail(sig.name));
    frag.appendChild(tr);
  }

  if (diffResult) {
    for (const sig of diffResult.signals.removed) {
      idx++;
      const tr = document.createElement('tr');
      tr.classList.add('diff-removed');
      tr.innerHTML = `
        <td class="col-num">${idx}</td>
        <td class="col-sig">${esc(sig.name)}</td>
        <td class="col-type"><span class="net-type net-type-${classifySignal(sig.name)}">${classifySignal(sig.name).toUpperCase()}</span></td>
        <td class="col-pins">${sig.connections.length}</td>
        <td class="col-comps">—</td>`;
      frag.appendChild(tr);
    }
  }

  $netsBody.innerHTML = '';
  $netsBody.appendChild(frag);
}

// ── Side panel ──
$panelClose.addEventListener('click', closePanel);
function closePanel() {
  document.body.classList.remove('panel-open');
  $sidePanel.classList.add('hidden');
  selectedRef = null;
  $bomBody.querySelectorAll('tr.selected').forEach(tr => tr.classList.remove('selected'));
}

function openPanel(title) {
  $panelTitle.textContent = title;
  document.body.classList.add('panel-open');
  $sidePanel.classList.remove('hidden');
}

function showPartDetail(refdes) {
  const part = data.parts.get(refdes);
  if (!part) return;
  selectedRef = refdes;
  $bomBody.querySelectorAll('tr').forEach(tr => tr.classList.toggle('selected', tr.dataset.ref === refdes));

  if (pdfSchView && hasPdfSch) pdfSchView.highlightComponent(refdes);

  openPanel(refdes);
  let html = '<div class="panel-section"><div class="panel-section-title">Component Info</div>';
  html += panelRow('Ref Des', part.refdes);
  html += panelRow('Part Type', part.partType);
  html += panelRow('Footprint', part.footprint);
  for (const [k, v] of Object.entries(part.attrs)) {
    html += panelRow(k, v || '—');
  }
  html += '</div>';

  if (diffResult) {
    const changed = diffResult.parts.changed.find(c => c.refdes === refdes);
    if (changed) {
      html += '<div class="panel-section"><div class="panel-section-title">Changes</div>';
      for (const ch of changed.changes) {
        html += `<div class="panel-row"><span class="panel-row-label">${esc(ch.field)}</span>
          <span class="panel-row-value"><span class="panel-diff-removed">${esc(ch.from || '—')}</span> → <span class="panel-diff-added">${esc(ch.to || '—')}</span></span></div>`;
      }
      html += '</div>';
    }
  }

  if (part.nets.length) {
    html += '<div class="panel-section"><div class="panel-section-title">Connected Nets (' + part.nets.length + ')</div>';
    for (const n of part.nets.sort((a, b) => a.pin.localeCompare(b.pin))) {
      html += `<div class="panel-net-item" data-signal="${esc(n.signal)}">
        <span class="panel-net-pin">Pin ${esc(n.pin)}</span>
        <span class="panel-net-name">${esc(n.signal)}</span></div>`;
    }
    html += '</div>';
  }

  // "Show on Schematic" button when PDF sch is loaded
  if (hasPdfSch) {
    html += `<div class="panel-section"><button class="panel-locate-btn" data-refdes="${esc(refdes)}">Show on Schematic</button></div>`;
  }

  $panelBody.innerHTML = html;

  $panelBody.querySelectorAll('.panel-net-item').forEach(el => {
    el.addEventListener('click', () => showSignalDetail(el.dataset.signal));
  });
  const locateBtn = $panelBody.querySelector('.panel-locate-btn');
  if (locateBtn) {
    locateBtn.addEventListener('click', () => {
      switchView('sch');
      if (pdfSchView) pdfSchView.highlightComponent(locateBtn.dataset.refdes);
    });
  }
}

function showSignalDetail(sigName) {
  const sig = data.signals.get(sigName);
  if (!sig) return;
  openPanel(sigName);
  const type = classifySignal(sigName);

  if (pdfSchView && hasPdfSch) pdfSchView.highlightNet(sigName, false);

  let html = '<div class="panel-section"><div class="panel-section-title">Signal Info</div>';
  html += panelRow('Name', sig.name);
  html += panelRow('Type', type.toUpperCase());
  html += panelRow('Pins', sig.connections.length);
  html += panelRow('Components', new Set(sig.connections.map(c => c.refdes)).size);
  html += '</div>';

  if (diffResult) {
    const changed = diffResult.signals.changed.find(c => c.name === sigName);
    if (changed) {
      html += '<div class="panel-section"><div class="panel-section-title">Changes</div>';
      if (changed.addedConns.length)   html += `<div class="panel-row"><span class="panel-diff-tag panel-diff-added">+${changed.addedConns.length} added</span> ${changed.addedConns.join(', ')}</div>`;
      if (changed.removedConns.length) html += `<div class="panel-row"><span class="panel-diff-tag panel-diff-removed">-${changed.removedConns.length} removed</span> ${changed.removedConns.join(', ')}</div>`;
      html += '</div>';
    }
  }

  html += '<div class="panel-section"><div class="panel-section-title">Connections</div>';
  for (const c of sig.connections) {
    html += `<div class="panel-conn-item" data-ref="${esc(c.refdes)}">
      <span class="panel-conn-ref">${esc(c.refdes)}</span>
      <span class="panel-conn-pin">Pin ${esc(c.pin)}</span></div>`;
  }
  html += '</div>';

  if (hasPdfSch) {
    html += `<div class="panel-section"><button class="panel-locate-btn" data-signal="${esc(sigName)}">Trace on Schematic</button></div>`;
  }

  $panelBody.innerHTML = html;

  $panelBody.querySelectorAll('.panel-conn-item').forEach(el => {
    el.addEventListener('click', () => {
      switchView('bom');
      showPartDetail(el.dataset.ref);
      const row = $bomBody.querySelector(`tr[data-ref="${el.dataset.ref}"]`);
      if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  });
  const locateBtn = $panelBody.querySelector('.panel-locate-btn');
  if (locateBtn) {
    locateBtn.addEventListener('click', () => {
      switchView('sch');
      if (pdfSchView) pdfSchView.highlightNet(locateBtn.dataset.signal, false);
    });
  }
}

// Click on comp-tag in nets table → jump to BOM
document.addEventListener('click', e => {
  const tag = e.target.closest('.comp-tag');
  if (tag) {
    e.stopPropagation();
    switchView('bom');
    showPartDetail(tag.dataset.ref);
    const row = $bomBody.querySelector(`tr[data-ref="${tag.dataset.ref}"]`);
    if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
});

// ── Export ──
function doExport() {
  if (!data) return;
  const csv = exportBomCsv(getFilteredParts());
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'bom-export.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

// ── Keyboard shortcuts ──
document.addEventListener('keydown', e => {
  if (e.key === '/' && document.activeElement !== $searchInput) {
    e.preventDefault();
    $searchInput.focus();
    return;
  }
  if (e.key === 'Escape') {
    if (document.activeElement === $searchInput) { $searchInput.blur(); $searchInput.value = ''; searchQuery = ''; renderBom(); renderNets(); if (pdfSchView) pdfSchView.clearHighlights(); }
    else closePanel();
    return;
  }
  if (e.ctrlKey && e.key === 'o') { e.preventDefault(); $fileInput.click(); }
});

// ── Helpers ──
function esc(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function fitBadge(val) {
  if (val === 'FIT') return '<span class="badge-fit">FIT</span>';
  if (val === 'DNF') return '<span class="badge-dnf">DNF</span>';
  return esc(val || '');
}
function panelRow(label, value) {
  return `<div class="panel-row"><span class="panel-row-label">${esc(label)}</span><span class="panel-row-value" title="${esc(value)}">${esc(value)}</span></div>`;
}
function naturalSort(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}
