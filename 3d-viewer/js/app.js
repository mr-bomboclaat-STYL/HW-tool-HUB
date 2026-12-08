import { PCBScene } from './scene.js';
import { parseGerber, parseExcellon } from '../../gerber-viewer/js/gerber-parser.js';

const canvas = document.getElementById('three-canvas');
const emptyState = document.getElementById('empty-state');
const loadingOverlay = document.getElementById('loading-overlay');
const fileInput = document.getElementById('file-input');
const statusBar = document.getElementById('status-bar');
const dropZone = document.getElementById('drop-zone');

let scene = null;
let loadedLayers = [];
let loadedDrills = [];

function status(msg) {
  const dot = statusBar.querySelector('.status-dot');
  statusBar.textContent = '';
  if (dot) statusBar.appendChild(dot);
  statusBar.appendChild(document.createTextNode(' ' + msg));
}

function showLoading(msg, pct) {
  const txt = loadingOverlay.querySelector('.loading-text');
  if (txt) txt.textContent = msg || 'Loading model...';
  const bar = document.getElementById('loading-bar');
  if (bar) {
    if (typeof pct === 'number') {
      bar.style.width = Math.max(5, Math.min(100, pct)) + '%';
      bar.classList.add('determinate');
    } else {
      bar.classList.remove('determinate');
      bar.style.width = '30%';
    }
  }
  loadingOverlay.classList.add('active');
}

function hideLoading() {
  loadingOverlay.classList.remove('active');
  const bar = document.getElementById('loading-bar');
  if (bar) { bar.style.width = '30%'; bar.classList.remove('determinate'); }
}

// ── File handling ──────────────────────────────────────────────
document.getElementById('btn-open').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', (e) => handleFiles(e.target.files));

// Drag & drop
document.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('active'); });
document.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) dropZone.classList.remove('active'); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('active');
  handleFiles(e.dataTransfer.files);
});

async function handleFiles(fileList) {
  if (!fileList || fileList.length === 0) return;
  showLoading('Parsing files...');
  status('Loading files...');

  const files = Array.from(fileList);
  const gerberFiles = [];
  const drillFiles = [];
  const meshFiles = []; // {name, type:'stl'|'obj'|'step', data: ArrayBuffer|string}

  for (const file of files) {
    const name = file.name.toLowerCase();
    if (name.endsWith('.zip')) {
      const entries = await unzipFile(file);
      for (const [ename, data, isBinary] of entries) {
        const eLower = ename.toLowerCase();
        if (eLower.endsWith('.stl')) {
          meshFiles.push({ name: ename, type: 'stl', data: isBinary ? data : new TextEncoder().encode(data).buffer });
        } else if (eLower.endsWith('.obj')) {
          meshFiles.push({ name: ename, type: 'obj', data: isBinary ? null : data });
        } else if (eLower.endsWith('.step') || eLower.endsWith('.stp')) {
          meshFiles.push({ name: ename, type: 'step', data: isBinary ? data : new TextEncoder().encode(data).buffer });
        } else if (!isBinary) {
          classifyAndParse(ename, data, gerberFiles, drillFiles);
        }
      }
    } else if (name.endsWith('.stl')) {
      meshFiles.push({ name: file.name, type: 'stl', data: await file.arrayBuffer() });
    } else if (name.endsWith('.obj')) {
      meshFiles.push({ name: file.name, type: 'obj', data: await file.text() });
    } else if (name.endsWith('.step') || name.endsWith('.stp')) {
      meshFiles.push({ name: file.name, type: 'step', data: await file.arrayBuffer() });
    } else {
      const text = await file.text();
      classifyAndParse(name, text, gerberFiles, drillFiles);
    }
  }

  loadedLayers = gerberFiles;
  loadedDrills = drillFiles;

  if (gerberFiles.length === 0 && drillFiles.length === 0 && meshFiles.length === 0) {
    hideLoading();
    status('No valid files found');
    return;
  }

  emptyState.classList.add('hidden');
  await initScene();

  if (gerberFiles.length > 0 || drillFiles.length > 0) {
    showLoading('Building PCB layers...');
    buildPCB();
  }

  const totalMesh = meshFiles.length;
  for (let mi = 0; mi < totalMesh; mi++) {
    const mf = meshFiles[mi];
    const basePct = (mi / totalMesh) * 80 + 10;
    showLoading(`Loading ${mf.name}...`, basePct);
    try {
      if (mf.type === 'stl') {
        await scene.loadSTL(mf.data, mf.name);
      } else if (mf.type === 'obj' && typeof mf.data === 'string') {
        await scene.loadOBJ(mf.data, mf.name);
      } else if (mf.type === 'step') {
        showLoading(`Preparing OCCT engine...`, basePct);
        await scene.loadSTEP(mf.data, mf.name, (stage) => {
          if (stage === 'parsing') showLoading(`Parsing STEP geometry (UI stays responsive)...`, basePct + 30 / totalMesh);
          if (stage === 'cache-hit') showLoading(`Loading from cache...`, basePct + 60 / totalMesh);
        });
      }
    } catch (err) {
      console.error(`Failed to load ${mf.name}:`, err);
    }
    showLoading(`Building scene...`, basePct + 80 / totalMesh);
  }

  buildLayerPanel();
  hideLoading();

  const parts = [];
  if (gerberFiles.length) parts.push(`${gerberFiles.length} layers`);
  if (drillFiles.length) parts.push(`${drillFiles.length} drills`);
  if (meshFiles.length) parts.push(`${meshFiles.length} mesh${meshFiles.length > 1 ? 'es' : ''}`);
  status(`Loaded ${parts.join(', ')}`);
}

function classifyAndParse(name, text, gerberFiles, drillFiles) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.drl') || lower.endsWith('.xln') || lower.endsWith('.exc')) {
    const parsed = parseExcellon(text);
    parsed._name = name;
    drillFiles.push(parsed);
  } else if (lower.match(/\.(gbr|ger|gtl|gbl|gts|gbs|gto|gbo|gtp|gbp|gm1|gml|g\d+|art)$/)) {
    const parsed = parseGerber(text);
    parsed._name = name;
    parsed._layerType = guessLayerType(lower);
    gerberFiles.push(parsed);
  }
}

function guessLayerType(name) {
  if (name.match(/\.gtl|top.*copper|f\.cu|art01/)) return 'top-copper';
  if (name.match(/\.gbl|bot.*copper|b\.cu|art02/)) return 'bottom-copper';
  if (name.match(/\.gts|top.*mask|f\.mask/)) return 'top-mask';
  if (name.match(/\.gbs|bot.*mask|b\.mask/)) return 'bottom-mask';
  if (name.match(/\.gto|top.*silk|f\.silk/)) return 'top-silk';
  if (name.match(/\.gbo|bot.*silk|b\.silk/)) return 'bottom-silk';
  if (name.match(/\.gtp|top.*paste|f\.paste/)) return 'top-paste';
  if (name.match(/\.gbp|bot.*paste|b\.paste/)) return 'bottom-paste';
  if (name.match(/\.gm1|\.gml|outline|edge/)) return 'outline';
  if (name.match(/\.g\d+|inner|in\d/)) return 'inner-copper';
  return 'unknown';
}

async function unzipFile(file) {
  const { BlobReader, ZipReader, TextWriter, Uint8ArrayWriter } = await import('https://cdn.jsdelivr.net/npm/@zip.js/zip.js@2.7.52/lib/zip.js');
  const reader = new ZipReader(new BlobReader(file));
  const entries = await reader.getEntries();
  const results = [];
  for (const entry of entries) {
    if (entry.directory) continue;
    const name = entry.filename.split('/').pop();
    if (name.startsWith('.') || name.startsWith('__MACOSX')) continue;
    const lower = name.toLowerCase();
    if (lower.endsWith('.stl')) {
      try {
        const data = await entry.getData(new Uint8ArrayWriter());
        results.push([name, data.buffer, true]);
      } catch (e) { /* skip */ }
    } else {
      try {
        const text = await entry.getData(new TextWriter());
        results.push([name, text, false]);
      } catch (e) { /* binary file, skip */ }
    }
  }
  await reader.close();
  return results;
}

// ── Scene ──────────────────────────────────────────────────────
async function initScene() {
  if (scene) return;
  scene = new PCBScene(canvas);
  await scene.init();
  setupToolbar();
  setupKeyboard();
}

function buildPCB() {
  if (!scene) return;
  scene.buildFromGerber(loadedLayers, loadedDrills);
}

// ── Toolbar ────────────────────────────────────────────────────
function setupToolbar() {
  document.getElementById('btn-fit').addEventListener('click', () => scene.fitToView());

  // Render modes
  document.querySelectorAll('#render-modes .btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#render-modes .btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      scene.setRenderMode(btn.dataset.mode);
    });
  });
  document.querySelector('[data-mode="solid"]').classList.add('active');

  // View presets
  document.getElementById('btn-top').addEventListener('click', () => scene.setView('top'));
  document.getElementById('btn-bottom').addEventListener('click', () => scene.setView('bottom'));
  document.getElementById('btn-front').addEventListener('click', () => scene.setView('front'));
  document.getElementById('btn-ortho').addEventListener('click', () => scene.toggleOrtho());

  // Flip
  document.getElementById('btn-flip').addEventListener('click', () => scene.flipModel());

  // Explode
  const explodeControls = document.getElementById('explode-controls');
  const explodeSlider = document.getElementById('explode-slider');
  document.getElementById('btn-explode').addEventListener('click', () => {
    scene.toggleExplode();
    const isOn = scene.exploded;
    explodeControls.classList.toggle('hidden', !isOn);
    explodeSlider.value = isOn ? 50 : 0;
  });
  explodeSlider.addEventListener('input', (e) => {
    scene.setExplodeDistance(e.target.value / 100);
  });

  // Section
  const sectionControls = document.getElementById('section-controls');
  document.getElementById('btn-section').addEventListener('click', () => {
    scene.toggleSection();
    sectionControls.classList.toggle('hidden', !scene.sectionEnabled);
    if (scene.sectionEnabled) {
      document.getElementById('section-pos').value = 0;
      document.getElementById('section-axis').value = 'z';
    }
  });
  document.getElementById('section-axis').addEventListener('change', (e) => {
    scene.setSectionAxis(e.target.value);
  });
  document.getElementById('section-pos').addEventListener('input', (e) => {
    scene.setSectionPosition(Number(e.target.value));
  });

  // Layers panel
  document.getElementById('btn-layers').addEventListener('click', () => {
    document.getElementById('layer-panel').classList.toggle('open');
  });
  document.getElementById('layer-panel-close').addEventListener('click', () => {
    document.getElementById('layer-panel').classList.remove('open');
  });

  // Mask color
  document.getElementById('sel-mask-color').addEventListener('change', (e) => {
    scene.setMaskColor(e.target.value);
  });

  // Surface finish
  document.getElementById('sel-finish').addEventListener('change', (e) => {
    scene.setSurfaceFinish(e.target.value);
  });

  // X-ray opacity slider
  document.getElementById('xray-opacity').addEventListener('input', (e) => {
    scene.setXrayOpacity(e.target.value / 100);
  });

  // Explode distance slider (layer panel)
  document.getElementById('explode-dist').addEventListener('input', (e) => {
    scene.setExplodeDistance(e.target.value / 100);
    document.getElementById('explode-slider').value = e.target.value;
  });

  // Export
  document.getElementById('btn-export').addEventListener('click', () => scene.exportPNG());

  // Settings panel
  const settingsPanel = document.getElementById('settings-panel');
  document.getElementById('btn-settings').addEventListener('click', () => {
    settingsPanel.classList.toggle('open');
  });
  document.getElementById('settings-panel-close').addEventListener('click', () => {
    settingsPanel.classList.remove('open');
  });

  document.getElementById('set-bg-color').addEventListener('input', (e) => {
    scene.setBackgroundColor(e.target.value);
  });
  document.getElementById('set-grid-color').addEventListener('input', (e) => {
    scene.setGridColor(e.target.value);
  });
  document.getElementById('set-grid-visible').addEventListener('change', (e) => {
    scene.setGridVisible(e.target.checked);
  });
  document.getElementById('set-light-x').addEventListener('input', (e) => {
    const y = Number(document.getElementById('set-light-y').value);
    const z = Number(document.getElementById('set-light-z').value);
    scene.setLightPosition(Number(e.target.value), y, z);
  });
  document.getElementById('set-light-y').addEventListener('input', (e) => {
    const x = Number(document.getElementById('set-light-x').value);
    const z = Number(document.getElementById('set-light-z').value);
    scene.setLightPosition(x, Number(e.target.value), z);
  });
  document.getElementById('set-light-z').addEventListener('input', (e) => {
    const x = Number(document.getElementById('set-light-x').value);
    const y = Number(document.getElementById('set-light-y').value);
    scene.setLightPosition(x, y, Number(e.target.value));
  });
  document.getElementById('set-light-intensity').addEventListener('input', (e) => {
    scene.setLightIntensity(Number(e.target.value) / 100);
  });
  document.getElementById('set-ambient').addEventListener('input', (e) => {
    scene.setAmbientIntensity(Number(e.target.value) / 100);
  });
}

// Auto-load sample STEP if ?sample query param
async function loadSampleSTEP() {
  showLoading('Fetching sample STEP file...', 5);
  status('Downloading sample STEP...');
  emptyState.classList.add('hidden');
  try {
    const sampleFile = new URLSearchParams(location.search).get('file') || 'test-cube.stp';
    const resp = await fetch(sampleFile);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    showLoading('Downloading file...', 20);
    const arrayBuffer = await resp.arrayBuffer();
    showLoading('Initializing scene...', 40);
    await initScene();
    showLoading('Preparing OCCT engine...', 50);
    await scene.loadSTEP(arrayBuffer, sampleFile, (stage) => {
      if (stage === 'parsing') showLoading('Parsing STEP geometry...', 70);
      if (stage === 'cache-hit') showLoading('Loading from cache...', 80);
    });
    showLoading('Finalizing...', 95);
    buildLayerPanel();
    hideLoading();
    status('Loaded 1 STEP assembly');
  } catch (err) {
    hideLoading();
    console.error('Sample STEP load failed:', err);
    status('Failed to load sample: ' + err.message);
    emptyState.classList.remove('hidden');
  }
}

if (new URLSearchParams(location.search).has('sample')) {
  loadSampleSTEP();
}

function setupKeyboard() {
  document.addEventListener('keydown', (e) => {
    if (!scene) return;
    switch (e.key) {
      case 'Home': scene.fitToView(); break;
      case '1': if (e.ctrlKey) scene.setView('back'); else scene.setView('front'); break;
      case '3': if (e.ctrlKey) scene.setView('left'); else scene.setView('right'); break;
      case '5': scene.toggleOrtho(); break;
      case '7': if (e.ctrlKey) scene.setView('bottom'); else scene.setView('top'); break;
      case 'z': case 'Z':
        if (e.key === 'z') {
          document.querySelector('[data-mode="xray"]').click();
        }
        break;
    }
  });
}

// ── Layer panel ────────────────────────────────────────────────
function buildLayerPanel() {
  const list = document.getElementById('layer-list');
  list.innerHTML = '';

  const layerColors = {
    'top-copper': '#ff4444', 'bottom-copper': '#4444ff',
    'top-mask': '#00aa00', 'bottom-mask': '#006600',
    'top-silk': '#ffff00', 'bottom-silk': '#888800',
    'top-paste': '#cc8800', 'bottom-paste': '#884400',
    'outline': '#ffffff', 'inner-copper': '#ff8800',
    'substrate': '#c2a366', 'unknown': '#888888',
    'stl-model': '#66ccff', 'obj-model': '#ff66cc', 'obj-part': '#ff66cc',
    'step-model': '#66ffaa', 'step-part': '#66ffaa',
  };

  if (!scene) return;
  const meshLayers = scene.getMeshLayers();
  meshLayers.forEach((ml, i) => {
    const item = document.createElement('div');
    item.className = 'layer-item';
    const color = layerColors[ml.type] || '#888';
    item.innerHTML = `
      <div class="layer-swatch" style="background:${color}"></div>
      <span class="layer-name">${ml.name}</span>
      <svg class="layer-toggle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
        <circle cx="12" cy="12" r="3"/>
      </svg>
    `;
    item.querySelector('.layer-toggle').addEventListener('click', (e) => {
      e.stopPropagation();
      const visible = scene.toggleLayerVisibility(i);
      e.currentTarget.style.opacity = visible ? '0.6' : '0.2';
    });
    list.appendChild(item);
  });
}
