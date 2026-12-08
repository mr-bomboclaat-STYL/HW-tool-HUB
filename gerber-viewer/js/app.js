import { parseGerber, parseExcellon } from './gerber-parser.js';
import { GerberRenderer } from './renderer.js';
import { detectLayerType, isGerberFile, isDrillFile, guessIfDrill } from './layer-detect.js';
import { runDRC, drillStats } from './drc.js';

let renderer = null;
let loadedFiles = [];

// ── Init ───────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  const canvas = document.getElementById('gerber-canvas');
  renderer = new GerberRenderer(canvas);
  resizeCanvas();
  renderer.render();

  window.addEventListener('resize', () => { resizeCanvas(); renderer.render(); });

  // Zoom/pan
  setupZoomPan(canvas);

  // Buttons
  document.getElementById('btn-open').addEventListener('click', openFiles);
  document.getElementById('btn-fit').addEventListener('click', () => { renderer.fitToView(); renderer.render(); });
  document.getElementById('btn-flip').addEventListener('click', () => { renderer.flipped = !renderer.flipped; renderer.invalidateCache(); renderer.render(); updateFlipBtn(); });
  document.getElementById('btn-grid').addEventListener('click', toggleGrid);
  document.getElementById('btn-measure').addEventListener('click', toggleMeasure);
  document.getElementById('btn-drc').addEventListener('click', runDRCCheck);
  document.getElementById('btn-realistic').addEventListener('click', toggleRealistic);
  document.getElementById('btn-export').addEventListener('click', exportPNG);
  document.getElementById('btn-drill-stats').addEventListener('click', showDrillStats);

  // Mask color
  document.getElementById('sel-mask-color').addEventListener('change', (e) => {
    renderer.maskColor = e.target.value;
    if (renderer.realisticMode) { renderer.invalidateCache(); renderer.render(); }
  });
  document.getElementById('sel-finish').addEventListener('change', (e) => {
    renderer.finishColor = e.target.value;
    if (renderer.realisticMode) { renderer.invalidateCache(); renderer.render(); }
  });

  // Compare
  document.getElementById('btn-compare').addEventListener('click', openCompareFiles);

  // Drag-drop
  const dropZone = document.getElementById('drop-zone');
  document.body.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('active'); });
  document.body.addEventListener('dragleave', e => { if (e.target === document.body || !document.body.contains(e.relatedTarget)) dropZone.classList.remove('active'); });
  document.body.addEventListener('drop', e => { e.preventDefault(); dropZone.classList.remove('active'); handleFiles(e.dataTransfer.files); });
  // Canvas mouse move for crosshair + coords
  canvas.addEventListener('mousemove', onCanvasMove);
  canvas.addEventListener('mouseleave', () => { renderer.crosshair = null; renderer.render(); document.getElementById('coord-display').textContent = ''; });
  canvas.addEventListener('click', onCanvasClick);

  // Layer panel close
  document.getElementById('layer-panel-close').addEventListener('click', () => {
    document.getElementById('layer-panel').classList.remove('open');
  });
  document.getElementById('btn-layers').addEventListener('click', () => {
    document.getElementById('layer-panel').classList.toggle('open');
  });
});

function resizeCanvas() {
  const canvas = document.getElementById('gerber-canvas');
  const rect = canvas.parentElement.getBoundingClientRect();
  canvas.style.width = rect.width + 'px';
  canvas.style.height = rect.height + 'px';
}

// ── File handling ──────────────────────────────────────
async function openFiles() {
  try {
    const handles = await window.showOpenFilePicker({
      multiple: true,
      types: [
        { description: 'Gerber / Excellon', accept: { 'application/octet-stream': ['.gbr', '.ger', '.gtl', '.gbl', '.gts', '.gbs', '.gto', '.gbo', '.gtp', '.gbp', '.gko', '.gm1', '.drl', '.xln', '.exc', '.art', '.pho'] } },
        { description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } },
      ],
    });
    const files = [];
    for (const h of handles) files.push(await h.getFile());
    handleFiles(files);
  } catch (e) {
    if (e.name !== 'AbortError') console.error(e);
  }
}

async function handleFiles(fileList) {
  showStatus('Loading files...');
  renderer.layers = [];
  renderer.drills = [];
  loadedFiles = [];

  const files = Array.from(fileList);

  // Check for ZIP
  for (const f of files) {
    if (f.name.toLowerCase().endsWith('.zip')) {
      await handleZip(f);
      return;
    }
  }

  for (const f of files) {
    await loadSingleFile(f);
  }

  finalizeLoad();
}

async function handleZip(zipFile) {
  showStatus('Extracting ZIP...');
  try {
    const { entries } = await readZip(zipFile);
    let loaded = 0;
    for (const [name, text] of entries) {
      showStatus(`Parsing ${++loaded}/${entries.length}: ${name.split('/').pop()}`);
      await loadFileContent(name, text);
      // Yield to UI thread between large files
      if (loaded % 3 === 0) await new Promise(r => setTimeout(r, 0));
    }
    finalizeLoad();
  } catch (e) {
    showStatus('ZIP extraction failed: ' + e.message);
    console.error('ZIP error:', e);
  }
}

async function readZip(file) {
  const buf = await file.arrayBuffer();
  const entries = [];
  const view = new DataView(buf);
  // Find end of central directory
  let eocdPos = -1;
  for (let i = buf.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocdPos = i; break; }
  }
  if (eocdPos < 0) throw new Error('Not a valid ZIP');

  const cdOffset = view.getUint32(eocdPos + 16, true);
  const cdCount = view.getUint16(eocdPos + 10, true);
  let pos = cdOffset;

  for (let i = 0; i < cdCount; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true); // from central directory (reliable)
    const fnLen = view.getUint16(pos + 28, true);
    const exLen = view.getUint16(pos + 30, true);
    const cmLen = view.getUint16(pos + 32, true);
    const localOff = view.getUint32(pos + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, pos + 46, fnLen));
    pos += 46 + fnLen + exLen + cmLen;

    if (name.endsWith('/')) continue; // skip dirs

    // Read local file header to find data start
    const lfnLen = view.getUint16(localOff + 26, true);
    const lexLen = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lfnLen + lexLen;

    if (method === 0) {
      // Stored
      const text = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(buf, dataStart, compSize));
      entries.push([name, text]);
    } else if (method === 8) {
      // Deflated
      try {
        const compressed = new Uint8Array(buf, dataStart, compSize);
        const ds = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        writer.write(compressed);
        writer.close();
        const reader = ds.readable.getReader();
        const chunks = [];
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
        }
        const total = chunks.reduce((s, c) => s + c.length, 0);
        const result = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { result.set(c, off); off += c.length; }
        const text = new TextDecoder('utf-8', { fatal: false }).decode(result);
        entries.push([name, text]);
      } catch (e) {
        console.warn('Skip deflate entry:', name, e);
      }
    }
  }
  return { entries };
}

async function loadSingleFile(file) {
  const text = await file.text();
  await loadFileContent(file.name, text);
}

async function loadFileContent(name, text) {
  const baseName = name.includes('/') ? name.split('/').pop() : name;

  // Skip non-Gerber files
  if (/^readme/i.test(baseName) || /^IPCD/i.test(baseName)) return;
  if (/\.txt$/i.test(baseName) && !isDrillFile(baseName) && !guessIfDrill(text)) return;

  loadedFiles.push(baseName);

  if (isDrillFile(baseName) || guessIfDrill(text)) {
    const drill = parseExcellon(text);
    renderer.addDrillData(drill);
    return;
  }

  if (isGerberFile(baseName) || text.includes('%FS') || text.includes('%MO')) {
    const data = parseGerber(text);
    const type = detectLayerType(baseName, data.attributes);
    renderer.addLayer(baseName, type, data);
  }
}

function finalizeLoad() {
  if (renderer.layers.length === 0 && renderer.drills.length === 0) {
    showStatus('No valid Gerber/Excellon files found.');
    return;
  }
  renderer.fitToView();
  renderer.render();
  buildLayerPanel();
  showStatus(`Loaded ${renderer.layers.length} layers, ${renderer.drills.length} drill files`);
  document.getElementById('empty-state').style.display = 'none';

  // Auto-detect grid spacing
  if (renderer.boardBounds) {
    const size = Math.max(renderer.boardBounds.maxX - renderer.boardBounds.minX, renderer.boardBounds.maxY - renderer.boardBounds.minY);
    if (size > 100) renderer.gridSpacing = 10;
    else if (size > 10) renderer.gridSpacing = 1;
    else renderer.gridSpacing = 0.5;
  }
}

// ── Layer panel ────────────────────────────────────────
function buildLayerPanel() {
  const list = document.getElementById('layer-list');
  list.innerHTML = '';

  // Global transparency slider
  const globalRow = document.createElement('div');
  globalRow.className = 'layer-row layer-global';
  globalRow.innerHTML = `
    <span class="layer-name" style="font-weight:600;flex:0 0 auto">All layers</span>
    <input type="range" min="0" max="100" value="100" class="layer-opacity-global" aria-label="Global opacity" title="Global opacity">
  `;
  list.appendChild(globalRow);

  for (const layer of renderer.layers) {
    const sel = layer.id === renderer.selectedLayerId;
    const row = document.createElement('div');
    row.className = 'layer-row' + (sel ? ' selected' : '');
    row.dataset.id = layer.id;
    row.innerHTML = `
      <input type="checkbox" ${layer.visible ? 'checked' : ''} data-id="${layer.id}" class="layer-vis" aria-label="Toggle ${layer.name}">
      <span class="layer-swatch" style="background:${layer.color}"></span>
      <input type="color" value="${layer.color}" data-id="${layer.id}" class="layer-color-pick" aria-label="Color for ${layer.name}">
      <span class="layer-name">${layer.name}</span>
      <span class="layer-type-badge">${layer.type}</span>
      <input type="range" min="0" max="100" value="${layer.opacity * 100}" data-id="${layer.id}" class="layer-opacity" aria-label="Opacity for ${layer.name}">
      <button class="layer-solo-btn" data-id="${layer.id}" title="Solo this layer" aria-label="Solo ${layer.name}">S</button>
    `;
    list.appendChild(row);
  }

  // Drill entries
  for (let i = 0; i < renderer.drills.length; i++) {
    const row = document.createElement('div');
    row.className = 'layer-row';
    row.innerHTML = `
      <input type="checkbox" checked disabled>
      <span class="layer-swatch" style="background:#00cccc"></span>
      <span class="layer-name">Drill ${i + 1}</span>
      <span class="layer-type-badge">drill</span>
    `;
    list.appendChild(row);
  }

  // Events
  list.addEventListener('change', (e) => {
    if (e.target.classList.contains('layer-opacity-global')) {
      const val = parseInt(e.target.value) / 100;
      for (const l of renderer.layers) l.opacity = val;
      list.querySelectorAll('.layer-opacity').forEach(s => s.value = e.target.value);
      renderer.invalidateCache();
      renderer.render();
      return;
    }
    const id = e.target.dataset.id;
    const layer = renderer.layers.find(l => l.id === id);
    if (!layer) return;
    if (e.target.classList.contains('layer-vis')) {
      layer.visible = e.target.checked;
    } else if (e.target.classList.contains('layer-color-pick')) {
      layer.color = e.target.value;
      e.target.previousElementSibling.style.background = e.target.value;
    } else if (e.target.classList.contains('layer-opacity')) {
      layer.opacity = parseInt(e.target.value) / 100;
    }
    renderer.invalidateCache();
    renderer.render();
  });

  list.addEventListener('click', (e) => {
    if (e.target.classList.contains('layer-solo-btn')) {
      const id = e.target.dataset.id;
      const allVisible = renderer.layers.every(l => l.id === id ? l.visible : !l.visible);
      for (const l of renderer.layers) {
        l.visible = allVisible ? true : (l.id === id);
      }
      renderer.invalidateCache();
      renderer.render();
      buildLayerPanel();
      return;
    }
    // Click row to select layer (bring to top)
    const row = e.target.closest('.layer-row[data-id]');
    if (!row || e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
    const id = row.dataset.id;
    renderer.selectedLayerId = renderer.selectedLayerId === id ? null : id;
    renderer.invalidateCache();
    renderer.render();
    list.querySelectorAll('.layer-row').forEach(r => r.classList.toggle('selected', r.dataset.id === renderer.selectedLayerId));
  });

  // Open panel
  document.getElementById('layer-panel').classList.add('open');
}

// ── Zoom / Pan ─────────────────────────────────────────
function setupZoomPan(canvas) {
  let isPanning = false;
  let lastX, lastY;

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const cx = renderer.viewBox.x + (renderer.flipped ? 1 - nx : nx) * renderer.viewBox.w;
    const cy = renderer.viewBox.y + (1 - ny) * renderer.viewBox.h;
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    renderer.zoom(factor, cx, cy);
  }, { passive: false });

  canvas.addEventListener('mousedown', (e) => {
    if (e.button === 2 || e.button === 1 || (e.button === 0 && e.shiftKey)) {
      isPanning = true;
      lastX = e.clientX; lastY = e.clientY;
      canvas.style.cursor = 'grabbing';
      e.preventDefault();
    }
  });

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  window.addEventListener('mousemove', (e) => {
    if (!isPanning) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    const rect = canvas.getBoundingClientRect();
    const scale = renderer.viewBox.w / rect.width;
    const panX = renderer.flipped ? dx * scale : -dx * scale;
    renderer.pan(panX, dy * scale);
  });

  window.addEventListener('mouseup', () => {
    if (isPanning) { isPanning = false; canvas.style.cursor = ''; }
  });

  // Touch
  let lastTouchDist = 0;
  let lastTouchMid = null;

  canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      const t = e.touches;
      lastTouchDist = Math.hypot(t[1].clientX - t[0].clientX, t[1].clientY - t[0].clientY);
      lastTouchMid = { x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 };
    } else if (e.touches.length === 1) {
      isPanning = true;
      lastX = e.touches[0].clientX;
      lastY = e.touches[0].clientY;
    }
  }, { passive: false });

  canvas.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      const t = e.touches;
      const dist = Math.hypot(t[1].clientX - t[0].clientX, t[1].clientY - t[0].clientY);
      const mid = { x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 };
      const rect2 = canvas.getBoundingClientRect();
      const mnx = (mid.x - rect2.left) / rect2.width;
      const mny = (mid.y - rect2.top) / rect2.height;
      const mcx = renderer.viewBox.x + (renderer.flipped ? 1 - mnx : mnx) * renderer.viewBox.w;
      const mcy = renderer.viewBox.y + (1 - mny) * renderer.viewBox.h;
      renderer.zoom(dist / lastTouchDist, mcx, mcy);
      lastTouchDist = dist;
      lastTouchMid = mid;
    } else if (e.touches.length === 1 && isPanning) {
      const dx = e.touches[0].clientX - lastX;
      const dy = e.touches[0].clientY - lastY;
      lastX = e.touches[0].clientX;
      lastY = e.touches[0].clientY;
      const rect = canvas.getBoundingClientRect();
      const scale = renderer.viewBox.w / rect.width;
      renderer.pan(-dx * scale, dy * scale);
    }
  }, { passive: false });

  canvas.addEventListener('touchend', () => { isPanning = false; });
}

// ── Canvas interactions ────────────────────────────────
let _rafPending = false;
function onCanvasMove(e) {
  const wp = renderer.screenToWorld(e.clientX, e.clientY);
  renderer.crosshair = wp;
  const unit = renderer.layers[0]?.data?.unit || 'mm';
  document.getElementById('coord-display').textContent = `X: ${wp.x.toFixed(4)} ${unit}  Y: ${wp.y.toFixed(4)} ${unit}`;
  if (!_rafPending) {
    _rafPending = true;
    requestAnimationFrame(() => { renderer.render(); _rafPending = false; });
  }
}

let measureMode = false;
let measureStart = null;

function onCanvasClick(e) {
  if (!measureMode) {
    // Hit test for inspection
    const wp = renderer.screenToWorld(e.clientX, e.clientY);
    const hits = renderer.hitTest(wp.x, wp.y);
    if (hits.length > 0) {
      showInspection(hits, wp);
    }
    return;
  }

  const wp = renderer.screenToWorld(e.clientX, e.clientY);
  if (!measureStart) {
    measureStart = wp;
    renderer.measurePoints = { p1: wp, p2: null };
    showStatus('Click second point to measure distance');
  } else {
    renderer.measurePoints.p2 = wp;
    renderer.render();
    const d = Math.hypot(wp.x - measureStart.x, wp.y - measureStart.y);
    const unit = renderer.layers[0]?.data?.unit || 'mm';
    const milD = unit === 'inch' ? d * 1000 : d / 0.0254;
    showStatus(`Distance: ${d.toFixed(4)} ${unit} (${milD.toFixed(1)} mil)`);
    measureStart = null;
    measureMode = false;
    document.getElementById('btn-measure').classList.remove('active');
  }
}

function showInspection(hits, wp) {
  const panel = document.getElementById('inspect-panel');
  const body = document.getElementById('inspect-body');
  const h = hits[0];
  const ap = h.aperture;
  let info = `<div class="inspect-title">Pad / Flash</div>`;
  info += `<div class="inspect-row"><span>Layer</span><span>${h.layer} (${h.type})</span></div>`;
  info += `<div class="inspect-row"><span>Position</span><span>${h.object.x.toFixed(4)}, ${h.object.y.toFixed(4)}</span></div>`;
  if (ap) {
    info += `<div class="inspect-row"><span>Shape</span><span>${ap.shape === 'C' ? 'Circle' : ap.shape === 'R' ? 'Rectangle' : ap.shape === 'O' ? 'Obround' : ap.shape}</span></div>`;
    if (ap.shape === 'C') info += `<div class="inspect-row"><span>Diameter</span><span>${ap.params[0].toFixed(3)} mm</span></div>`;
    if (ap.shape === 'R') info += `<div class="inspect-row"><span>Size</span><span>${ap.params[0].toFixed(3)} x ${ap.params[1].toFixed(3)} mm</span></div>`;
  }
  if (hits.length > 1) {
    info += `<div class="inspect-more">+${hits.length - 1} more on other layers</div>`;
  }
  body.innerHTML = info;
  panel.classList.add('open');
}

// ── Toolbar actions ────────────────────────────────────
function toggleGrid() {
  renderer.showGrid = !renderer.showGrid;
  document.getElementById('btn-grid').classList.toggle('active');
  renderer.invalidateCache();
  renderer.render();
}

function toggleMeasure() {
  measureMode = !measureMode;
  document.getElementById('btn-measure').classList.toggle('active');
  if (measureMode) {
    measureStart = null;
    renderer.measurePoints = null;
    showStatus('Click first point to start measuring');
  } else {
    renderer.measurePoints = null;
    renderer.render();
    showStatus('');
  }
}

function toggleRealistic() {
  renderer.realisticMode = !renderer.realisticMode;
  document.getElementById('btn-realistic').classList.toggle('active');
  document.getElementById('realistic-options').style.display = renderer.realisticMode ? 'flex' : 'none';
  renderer.invalidateCache();
  renderer.render();
}

function updateFlipBtn() {
  document.getElementById('btn-flip').classList.toggle('active', renderer.flipped);
}

function runDRCCheck() {
  if (renderer.layers.length === 0) { showStatus('Load files first'); return; }
  const result = runDRC(renderer.layers, renderer.drills, {});
  showDRCResults(result);
}

function showDRCResults(result) {
  const panel = document.getElementById('drc-panel');
  const body = document.getElementById('drc-body');
  let html = `<div class="drc-summary ${result.summary.passed ? 'pass' : 'fail'}">
    ${result.summary.passed ? 'All checks passed' : `${result.summary.errors} errors, ${result.summary.warnings} warnings`}
  </div>`;

  for (const v of result.violations.slice(0, 100)) {
    html += `<div class="drc-row drc-${v.severity}" data-x="${v.x}" data-y="${v.y}">
      <span class="drc-icon">${v.severity === 'error' ? '&#x26D4;' : '&#x26A0;'}</span>
      <span class="drc-msg">${v.message}</span>
    </div>`;
  }
  if (result.violations.length > 100) {
    html += `<div class="drc-more">+${result.violations.length - 100} more violations</div>`;
  }

  body.innerHTML = html;
  panel.classList.add('open');

  // Click to navigate
  body.querySelectorAll('.drc-row').forEach(row => {
    row.addEventListener('click', () => {
      const x = parseFloat(row.dataset.x);
      const y = parseFloat(row.dataset.y);
      const size = Math.max(renderer.viewBox.w, renderer.viewBox.h) * 0.1;
      renderer.viewBox = { x: x - size / 2, y: y - size / 2, w: size, h: size };
      renderer.render();
    });
  });
}

function showDrillStats() {
  if (renderer.drills.length === 0) { showStatus('No drill data loaded'); return; }
  const stats = drillStats(renderer.drills);
  const panel = document.getElementById('drill-panel');
  const body = document.getElementById('drill-body');

  let html = `<div class="drill-summary">Total: ${stats.totalHits} holes, ${stats.uniqueSizes} sizes</div>`;
  html += '<table class="drill-table"><thead><tr><th>Diameter</th><th>Count</th></tr></thead><tbody>';
  for (const row of stats.rows) {
    html += `<tr><td>${row.dia.toFixed(3)} mm</td><td>${row.count}</td></tr>`;
  }
  html += '</tbody></table>';
  body.innerHTML = html;
  panel.classList.add('open');
}

function exportPNG() {
  if (renderer.layers.length === 0) { showStatus('Load files first'); return; }
  const link = document.createElement('a');
  link.download = 'gerber-export.png';
  link.href = renderer.canvas.toDataURL('image/png');
  link.click();
}

// ── Compare ────────────────────────────────────────────
async function openCompareFiles() {
  showStatus('Select second set of Gerber files to compare...');
  try {
    const handles = await window.showOpenFilePicker({
      multiple: true,
      types: [
        { description: 'Gerber / Excellon', accept: { 'application/octet-stream': ['.gbr', '.ger', '.gtl', '.gbl', '.gts', '.gbs', '.gto', '.gbo', '.gtp', '.gbp', '.gko', '.gm1', '.drl', '.xln', '.exc', '.art', '.pho'] } },
      ],
    });
    const secondLayers = [];
    for (const h of handles) {
      const f = await h.getFile();
      const text = await f.text();
      if (isDrillFile(f.name) || guessIfDrill(text)) continue;
      if (isGerberFile(f.name) || text.includes('%FS') || text.includes('%MO')) {
        const data = parseGerber(text);
        const type = detectLayerType(f.name, data.attributes);
        secondLayers.push({ name: f.name, type, data });
      }
    }
    if (secondLayers.length === 0) { showStatus('No valid files in comparison set'); return; }
    showCompareResult(secondLayers);
  } catch (e) {
    if (e.name !== 'AbortError') console.error(e);
  }
}

function showCompareResult(secondLayers) {
  // XOR overlay: render both sets, highlight differences
  const diffs = [];
  for (const l of renderer.layers) {
    const match = secondLayers.find(s => s.type === l.type);
    if (!match) {
      diffs.push({ type: l.type, status: 'removed', name: l.name });
    } else {
      const countA = l.data.objects.length;
      const countB = match.data.objects.length;
      if (countA !== countB) {
        diffs.push({ type: l.type, status: 'changed', name: l.name, detail: `${countA} vs ${countB} objects` });
      }
    }
  }
  for (const s of secondLayers) {
    const match = renderer.layers.find(l => l.type === s.type);
    if (!match) diffs.push({ type: s.type, status: 'added', name: s.name });
  }

  const panel = document.getElementById('compare-panel');
  const body = document.getElementById('compare-body');
  let html = '<div class="compare-summary">';
  if (diffs.length === 0) html += 'No differences detected';
  else html += `${diffs.length} layer difference(s)`;
  html += '</div>';
  for (const d of diffs) {
    const cls = d.status === 'added' ? 'added' : d.status === 'removed' ? 'removed' : 'changed';
    html += `<div class="compare-row compare-${cls}">
      <span>${d.type}</span>
      <span class="compare-status">${d.status}</span>
      ${d.detail ? `<span class="compare-detail">${d.detail}</span>` : ''}
    </div>`;
  }
  body.innerHTML = html;
  panel.classList.add('open');
}

// ── Status ─────────────────────────────────────────────
function showStatus(msg) {
  document.getElementById('status-bar').textContent = msg;
}
