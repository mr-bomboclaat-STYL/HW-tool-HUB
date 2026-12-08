const REFDES_RE = /^(ANT|C|D|FB|J|L|P|Q|R|TP|U|Y|SW|T|F|K|X|BT)\d+$/;
const SCALE = 2;

const HL = {
  selected:    '#3b82f6',
  selectedBg:  'rgba(59,130,246,0.18)',
  net:         '#eab308',
  netBg:       'rgba(234,179,8,0.14)',
  search:      '#22c55e',
  searchBg:    'rgba(34,197,94,0.18)',
  netLine:     'rgba(234,179,8,0.55)',
  hoverBorder: 'rgba(148,163,184,0.4)',
};

export class PdfSchematicView {
  constructor(container, onPartClick, onSignalClick) {
    this.container = container;
    this.onPartClick = onPartClick;
    this.onSignalClick = onSignalClick;
    this.data = null;
    this.pdfDoc = null;
    this.pages = [];
    this.textMap = new Map();
    this.selectedRef = null;
    this.highlightedNet = null;
    this.searchHits = new Set();

    // Pan/zoom state
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this._dragging = false;
    this._dragStart = null;
    this._panStart = null;
    this.currentPage = 0;
    this._tooltip = null;

    this._initDOM();
  }

  // ── DOM setup ──
  _initDOM() {
    this.container.innerHTML = '';

    this.wrapper = document.createElement('div');
    this.wrapper.className = 'psch';
    this.container.appendChild(this.wrapper);

    // Toolbar
    this.toolbar = document.createElement('div');
    this.toolbar.className = 'psch-toolbar';
    this.toolbar.innerHTML = `
      <div class="psch-tb-group">
        <button class="psch-btn" data-act="zoom-out" title="Zoom out (scroll down)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/></svg>
        </button>
        <span class="psch-zoom-val">100%</span>
        <button class="psch-btn" data-act="zoom-in" title="Zoom in (scroll up)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>
        </button>
        <button class="psch-btn" data-act="fit" title="Fit to view">Fit</button>
      </div>
      <div class="psch-tb-group psch-tb-pages">
        <button class="psch-btn" data-act="prev">◀</button>
        <span class="psch-page-val">1 / 1</span>
        <button class="psch-btn" data-act="next">▶</button>
      </div>
      <div class="psch-tb-group">
        <label class="psch-toggle" title="Invert colors (dark mode)">
          <input type="checkbox" class="psch-invert-cb" checked>
          <span>Dark</span>
        </label>
        <button class="psch-btn psch-btn-clear" data-act="clear" title="Clear highlights">Clear</button>
      </div>`;
    this.wrapper.appendChild(this.toolbar);

    // Canvas viewport
    this.vp = document.createElement('div');
    this.vp.className = 'psch-viewport';
    this.wrapper.appendChild(this.vp);

    // Single large canvas for the current page
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'psch-canvas';
    this.vp.appendChild(this.canvas);

    // SVG overlay for highlights and hitboxes
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'psch-overlay');
    this.vp.appendChild(this.svg);

    this.invertColors = true;

    // ── Events ──
    this.toolbar.addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const a = btn.dataset.act;
      if (a === 'zoom-in')  this._zoomBy(1.3, this.vp.clientWidth / 2, this.vp.clientHeight / 2);
      else if (a === 'zoom-out') this._zoomBy(1 / 1.3, this.vp.clientWidth / 2, this.vp.clientHeight / 2);
      else if (a === 'fit')  this._fitView();
      else if (a === 'prev') this._gotoPage(this.currentPage - 1);
      else if (a === 'next') this._gotoPage(this.currentPage + 1);
      else if (a === 'clear') this.clearHighlights();
    });

    this.toolbar.querySelector('.psch-invert-cb').addEventListener('change', e => {
      this.invertColors = e.target.checked;
      this._renderPage();
    });

    // Wheel zoom
    this.vp.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const rect = this.vp.getBoundingClientRect();
      this._zoomBy(factor, e.clientX - rect.left, e.clientY - rect.top);
    }, { passive: false });

    // Drag pan
    this.vp.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      // Only start pan if not clicking a hitbox
      if (e.target.closest('.psch-hitbox')) return;
      this._dragging = true;
      this._dragStart = { x: e.clientX, y: e.clientY };
      this._panStart = { x: this.panX, y: this.panY };
      this.vp.setPointerCapture(e.pointerId);
      this.vp.style.cursor = 'grabbing';
    });
    this.vp.addEventListener('pointermove', e => {
      if (!this._dragging) return;
      this.panX = this._panStart.x + (e.clientX - this._dragStart.x);
      this.panY = this._panStart.y + (e.clientY - this._dragStart.y);
      this._applyTransform();
    });
    const endDrag = () => {
      this._dragging = false;
      this.vp.style.cursor = '';
    };
    this.vp.addEventListener('pointerup', endDrag);
    this.vp.addEventListener('pointercancel', endDrag);

    // Click on empty area → clear
    this.svg.addEventListener('click', e => {
      if (e.target === this.svg) this.clearHighlights();
    });
  }

  // ── Data ──
  setData(netlistData) {
    this.data = netlistData;
    if (this.pages.length && this.data) {
      this._mapTextToNetlist();
      this._renderOverlay();
    }
  }

  async loadPdf(arrayBuffer) {
    const pdfjsLib = window.pdfjsLib;
    if (!pdfjsLib) return;
    this.pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    this.pages = [];
    this.textMap.clear();

    for (let i = 0; i < this.pdfDoc.numPages; i++) {
      const page = await this.pdfDoc.getPage(i + 1);
      const vp = page.getViewport({ scale: SCALE });

      // Extract text positions (lightweight, no canvas render)
      const textContent = await page.getTextContent();
      const items = [];
      for (const item of textContent.items) {
        const tx = item.transform;
        const x = tx[4] * SCALE;
        const y = vp.height - tx[5] * SCALE;
        const w = item.width * SCALE;
        const h = item.height * SCALE;
        const str = item.str.trim();
        if (str) items.push({ str, x, y: y - h, w, h, pageIdx: i });
      }

      this.pages.push({ page, vp, offCanvas: null, items });
    }

    this._updateLabels();
    if (this.data) this._mapTextToNetlist();
    this._gotoPage(0);
    this._fitView();
  }

  // ── Text → netlist mapping ──
  _mapTextToNetlist() {
    this.textMap.clear();
    if (!this.data) return;

    const refdesSet = new Set(this.data.parts.keys());
    const signalSet = new Set(this.data.signals.keys());

    for (const pg of this.pages) {
      for (const item of pg.items) {
        const s = item.str;
        if (refdesSet.has(s) && REFDES_RE.test(s)) {
          if (!this.textMap.has(s)) this.textMap.set(s, []);
          this.textMap.get(s).push(item);
        }
        if (signalSet.has(s)) {
          const key = 'sig:' + s;
          if (!this.textMap.has(key)) this.textMap.set(key, []);
          this.textMap.get(key).push(item);
        }
      }
    }
  }

  // ── Render offscreen canvas for a page (lazy, once) ──
  async _ensureRendered(pg) {
    if (pg.offCanvas) return;
    const offCanvas = document.createElement('canvas');
    offCanvas.width = pg.vp.width;
    offCanvas.height = pg.vp.height;
    const ctx = offCanvas.getContext('2d');
    await pg.page.render({ canvasContext: ctx, viewport: pg.vp }).promise;
    pg.offCanvas = offCanvas;
  }

  // ── Render current page to main canvas ──
  async _renderPage() {
    if (!this.pages.length) return;
    const pg = this.pages[this.currentPage];
    await this._ensureRendered(pg);
    const src = pg.offCanvas;

    this.canvas.width = src.width;
    this.canvas.height = src.height;
    const ctx = this.canvas.getContext('2d');

    if (this.invertColors) {
      ctx.drawImage(src, 0, 0);
      ctx.globalCompositeOperation = 'difference';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, src.width, src.height);
      ctx.globalCompositeOperation = 'source-over';
    } else {
      ctx.drawImage(src, 0, 0);
    }

    this._renderOverlay();
  }

  // ── SVG overlay (hitboxes + highlights) ──
  _renderOverlay() {
    if (!this.pages.length) return;
    const pg = this.pages[this.currentPage];

    this.svg.setAttribute('viewBox', `0 0 ${pg.vp.width} ${pg.vp.height}`);
    this.svg.style.width = pg.vp.width + 'px';
    this.svg.style.height = pg.vp.height + 'px';
    this.svg.innerHTML = '';

    // Hitboxes for this page's components
    const pageIdx = this.currentPage;
    for (const [key, items] of this.textMap) {
      if (key.startsWith('sig:')) continue;
      for (const item of items) {
        if (item.pageIdx !== pageIdx) continue;
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('class', 'psch-hitbox');
        g.setAttribute('data-refdes', key);

        const pad = 5;
        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('x', item.x - pad);
        rect.setAttribute('y', item.y - pad);
        rect.setAttribute('width', item.w + pad * 2);
        rect.setAttribute('height', item.h + pad * 2);
        rect.setAttribute('rx', '3');
        g.appendChild(rect);

        g.addEventListener('click', e => {
          e.stopPropagation();
          this.highlightComponent(key);
          if (this.onPartClick) this.onPartClick(key);
        });
        g.addEventListener('mouseenter', () => this._showTooltip(item, key));
        g.addEventListener('mouseleave', () => this._hideTooltip());

        this.svg.appendChild(g);
      }
    }

    // Re-apply active highlights
    this._drawActiveHighlights();
  }

  // ── Highlighting ──
  highlightComponent(refdes) {
    this.selectedRef = refdes;
    this.highlightedNet = null;
    this.searchHits.clear();
    this._renderOverlay();

    // Scroll to component on current page or navigate to its page
    const items = this.textMap.get(refdes);
    if (items && items.length) {
      const item = items[0];
      if (item.pageIdx !== this.currentPage) {
        this._gotoPage(item.pageIdx);
      }
      this._scrollToItem(item);
    }
  }

  highlightNet(signalName, additive) {
    if (!additive) {
      this.selectedRef = null;
      this.searchHits.clear();
    }
    this.highlightedNet = signalName;
    this._renderOverlay();

    // Navigate to page with most net items
    const sigKey = 'sig:' + signalName;
    const sigItems = this.textMap.get(sigKey);
    if (sigItems && sigItems.length && !additive) {
      const item = sigItems[0];
      if (item.pageIdx !== this.currentPage) this._gotoPage(item.pageIdx);
      this._scrollToItem(item);
    }
  }

  highlightSearch(query) {
    this.searchHits.clear();
    this.selectedRef = null;
    this.highlightedNet = null;
    if (!query) { this._renderOverlay(); return; }

    const q = query.toLowerCase();
    for (const [key, items] of this.textMap) {
      const matchKey = key.startsWith('sig:') ? key.substring(4) : key;
      if (matchKey.toLowerCase().includes(q)) this.searchHits.add(key);
    }

    this._renderOverlay();

    if (this.searchHits.size === 1) {
      const key = [...this.searchHits][0];
      const items = this.textMap.get(key);
      if (items && items.length) {
        if (items[0].pageIdx !== this.currentPage) this._gotoPage(items[0].pageIdx);
        this._scrollToItem(items[0]);
      }
    }
  }

  clearHighlights() {
    this.selectedRef = null;
    this.highlightedNet = null;
    this.searchHits.clear();
    this._hidePinPanel();
    this._renderOverlay();
  }

  _drawActiveHighlights() {
    const pageIdx = this.currentPage;

    // Search highlights (green)
    if (this.searchHits.size) {
      for (const key of this.searchHits) {
        const items = this.textMap.get(key);
        if (!items) continue;
        for (const item of items) {
          if (item.pageIdx !== pageIdx) continue;
          this._svgHighlight(item, HL.search, HL.searchBg, 'hl-search');
        }
      }
    }

    // Net highlights (yellow)
    if (this.highlightedNet) {
      const sigKey = 'sig:' + this.highlightedNet;
      const sigItems = this.textMap.get(sigKey);
      if (sigItems) {
        for (const item of sigItems) {
          if (item.pageIdx !== pageIdx) continue;
          this._svgHighlight(item, HL.net, HL.netBg, 'hl-net');
        }
      }

      if (this.data) {
        const sig = this.data.signals.get(this.highlightedNet);
        if (sig) {
          for (const conn of sig.connections) {
            if (conn.refdes === this.selectedRef) continue;
            const refItems = this.textMap.get(conn.refdes);
            if (!refItems) continue;
            for (const item of refItems) {
              if (item.pageIdx !== pageIdx) continue;
              this._svgHighlight(item, HL.net, HL.netBg, 'hl-net-comp');
            }
          }
          this._drawNetLines(this.highlightedNet, pageIdx);
        }
      }
    }

    // Selected component (blue) — drawn last so it's on top
    if (this.selectedRef) {
      const items = this.textMap.get(this.selectedRef);
      if (items) {
        for (const item of items) {
          if (item.pageIdx !== pageIdx) continue;
          this._svgHighlight(item, HL.selected, HL.selectedBg, 'hl-selected');
          this._drawPinLabels(this.selectedRef, item);
        }
      }

      // Also highlight nets of selected component
      if (this.data && !this.highlightedNet) {
        const part = this.data.parts.get(this.selectedRef);
        if (part) {
          const netNames = new Set(part.nets.map(n => n.signal));
          for (const netName of netNames) {
            const sig = this.data.signals.get(netName);
            if (!sig) continue;
            for (const conn of sig.connections) {
              if (conn.refdes === this.selectedRef) continue;
              const refItems = this.textMap.get(conn.refdes);
              if (!refItems) continue;
              for (const item of refItems) {
                if (item.pageIdx !== pageIdx) continue;
                this._svgHighlight(item, HL.net, HL.netBg, 'hl-net-comp');
              }
            }
            this._drawNetLines(netName, pageIdx);
          }
        }
      }
    }
  }

  _svgHighlight(item, strokeColor, fillColor, cls) {
    const pad = 7;
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', item.x - pad);
    rect.setAttribute('y', item.y - pad);
    rect.setAttribute('width', item.w + pad * 2);
    rect.setAttribute('height', item.h + pad * 2);
    rect.setAttribute('rx', '4');
    rect.setAttribute('fill', fillColor);
    rect.setAttribute('stroke', strokeColor);
    rect.setAttribute('stroke-width', '1.5');
    rect.setAttribute('class', 'psch-hl ' + cls);
    rect.setAttribute('pointer-events', 'none');
    this.svg.appendChild(rect);
  }

  _drawNetLines(signalName, pageIdx) {
    if (!this.data) return;
    const sig = this.data.signals.get(signalName);
    if (!sig || sig.connections.length < 2) return;

    const positions = [];
    for (const conn of sig.connections) {
      const items = this.textMap.get(conn.refdes);
      if (!items) continue;
      for (const item of items) {
        if (item.pageIdx !== pageIdx) continue;
        positions.push({ x: item.x + item.w / 2, y: item.y + item.h / 2 });
      }
    }
    if (positions.length < 2) return;

    for (let i = 0; i < positions.length - 1; i++) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', positions[i].x);
      line.setAttribute('y1', positions[i].y);
      line.setAttribute('x2', positions[i + 1].x);
      line.setAttribute('y2', positions[i + 1].y);
      line.setAttribute('stroke', HL.netLine);
      line.setAttribute('stroke-width', '1.5');
      line.setAttribute('stroke-dasharray', '8,5');
      line.setAttribute('class', 'psch-hl hl-netline');
      line.setAttribute('pointer-events', 'none');
      this.svg.appendChild(line);
    }
  }

  // ── Pin labels floating panel (HTML, zoom-independent) ──
  _drawPinLabels(refdes, item) {
    this._hidePinPanel();
    if (!this.data) return;
    const part = this.data.parts.get(refdes);
    if (!part || !part.nets.length) return;

    const nets = part.nets.slice().sort((a, b) => a.pin.localeCompare(b.pin, undefined, { numeric: true }));

    const panel = document.createElement('div');
    panel.className = 'psch-pin-panel';

    const header = document.createElement('div');
    header.className = 'psch-pin-header';
    header.innerHTML = `<span class="psch-pin-ref">${refdes}</span><span class="psch-pin-count">${nets.length} pins</span>`;
    panel.appendChild(header);

    const list = document.createElement('div');
    list.className = 'psch-pin-list';
    for (const n of nets) {
      const row = document.createElement('div');
      row.className = 'psch-pin-row';
      row.innerHTML = `<span class="psch-pin-name">${n.pin}</span><span class="psch-pin-arrow">→</span><span class="psch-pin-sig">${n.signal}</span>`;
      list.appendChild(row);
    }
    panel.appendChild(list);

    this.vp.appendChild(panel);
    this._pinPanel = panel;

    // Position near the component in screen coords
    this._pinPanelItem = item;
    this._positionPinPanel();
  }

  _positionPinPanel() {
    if (!this._pinPanel || !this._pinPanelItem) return;
    const item = this._pinPanelItem;
    const sx = this.panX + (item.x + item.w) * this.zoom + 12;
    const sy = this.panY + item.y * this.zoom;
    const vpW = this.vp.clientWidth;
    const vpH = this.vp.clientHeight;
    const pw = this._pinPanel.offsetWidth;
    const ph = this._pinPanel.offsetHeight;
    let x = sx + pw > vpW ? sx - pw - item.w * this.zoom - 24 : sx;
    x = Math.max(4, Math.min(x, vpW - pw - 4));
    const y = Math.max(4, Math.min(sy, vpH - ph - 4));
    this._pinPanel.style.left = x + 'px';
    this._pinPanel.style.top = y + 'px';
  }

  _hidePinPanel() {
    if (this._pinPanel) { this._pinPanel.remove(); this._pinPanel = null; this._pinPanelItem = null; }
  }

  // ── Zoom & pan ──
  _zoomBy(factor, cx, cy) {
    const oldZoom = this.zoom;
    this.zoom = Math.max(0.15, Math.min(8, this.zoom * factor));
    const ratio = this.zoom / oldZoom;
    this.panX = cx - ratio * (cx - this.panX);
    this.panY = cy - ratio * (cy - this.panY);
    this._applyTransform();
    this._updateLabels();
  }

  _applyTransform() {
    const t = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
    this.canvas.style.transform = t;
    this.svg.style.transform = t;
    this._positionPinPanel();
  }

  _fitView() {
    if (!this.pages.length) return;
    const pg = this.pages[this.currentPage];
    const vpW = this.vp.clientWidth;
    const vpH = this.vp.clientHeight;
    const pgW = pg.vp.width;
    const pgH = pg.vp.height;
    const pad = 24;
    this.zoom = Math.min((vpW - pad * 2) / pgW, (vpH - pad * 2) / pgH);
    this.panX = (vpW - pgW * this.zoom) / 2;
    this.panY = (vpH - pgH * this.zoom) / 2;
    this._applyTransform();
    this._updateLabels();
  }

  _scrollToItem(item) {
    const vpW = this.vp.clientWidth;
    const vpH = this.vp.clientHeight;
    const cx = item.x + item.w / 2;
    const cy = item.y + item.h / 2;
    // Center item in viewport
    this.panX = vpW / 2 - cx * this.zoom;
    this.panY = vpH / 2 - cy * this.zoom;
    this._applyTransform();
  }

  // ── Page navigation ──
  async _gotoPage(idx) {
    if (idx < 0 || idx >= this.pages.length) return;
    this.currentPage = idx;
    await this._renderPage();
    this._fitView();
    this._updateLabels();
  }

  _updateLabels() {
    const zl = this.toolbar.querySelector('.psch-zoom-val');
    if (zl) zl.textContent = Math.round(this.zoom * 100) + '%';
    const pl = this.toolbar.querySelector('.psch-page-val');
    if (pl) pl.textContent = `${this.currentPage + 1} / ${this.pages.length}`;
  }

  // ── Tooltip ──
  _showTooltip(item, refdes) {
    this._hideTooltip();
    const tip = document.createElement('div');
    tip.className = 'psch-tip';

    let html = `<strong>${refdes}</strong>`;
    if (this.data) {
      const part = this.data.parts.get(refdes);
      if (part) {
        if (part.attrs.Value) html += `<span class="psch-tip-val">${part.attrs.Value}</span>`;
        html += `<span class="psch-tip-pkg">${part.attrs.PKG_TYPE || part.footprint}</span>`;
        html += `<span class="psch-tip-nets">${part.nets.length} nets</span>`;
      }
    }
    tip.innerHTML = html;

    // Position relative to viewport
    const vpRect = this.vp.getBoundingClientRect();
    const screenX = this.panX + item.x * this.zoom + (item.w * this.zoom) / 2;
    const screenY = this.panY + item.y * this.zoom;
    tip.style.left = screenX + 'px';
    tip.style.top = (screenY - 6) + 'px';
    this.vp.appendChild(tip);
    this._tooltip = tip;
  }

  _hideTooltip() {
    if (this._tooltip) { this._tooltip.remove(); this._tooltip = null; }
  }

  getMatchStats() {
    if (!this.data) return null;
    let matched = 0;
    for (const key of this.textMap.keys()) {
      if (!key.startsWith('sig:')) matched++;
    }
    return { matched, total: this.data.parts.size };
  }

  resize() {
    if (this.pages.length) this._fitView();
  }
}
