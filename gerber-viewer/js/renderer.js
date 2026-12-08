/**
 * Canvas-based Gerber renderer.
 * Renders parsed Gerber layers and Excellon drill data onto an HTML canvas.
 * Supports layer compositing, zoom/pan, board flip, realistic colors.
 */

const SOLDER_MASK_COLORS = {
  green:  { mask: 'rgba(0, 100, 0, 0.78)',  silk: '#fffde6' },
  red:    { mask: 'rgba(140, 10, 10, 0.78)', silk: '#fffde6' },
  blue:   { mask: 'rgba(10, 30, 120, 0.78)', silk: '#fffde6' },
  black:  { mask: 'rgba(20, 20, 20, 0.85)',  silk: '#fffde6' },
  white:  { mask: 'rgba(240,240,240,0.80)',   silk: '#222' },
  purple: { mask: 'rgba(60, 10, 90, 0.78)',   silk: '#fffde6' },
  yellow: { mask: 'rgba(180,160,0,0.78)',      silk: '#222' },
};

const FINISH_COLORS = {
  hasl:  '#c0c0c0',
  enig:  '#d4af37',
  osp:   '#cd7f32',
  immtin:'#d4d4d4',
};

const DEFAULT_LAYER_COLORS = {
  'top-copper':     '#ff3333',
  'bottom-copper':  '#3333ff',
  'top-mask':       '#009900',
  'bottom-mask':    '#009900',
  'top-silk':       '#ffff00',
  'bottom-silk':    '#ff00ff',
  'top-paste':      '#808080',
  'bottom-paste':   '#808080',
  'outline':        '#cccccc',
  'drill':          '#00cccc',
  'inner1':         '#ff8800',
  'inner2':         '#8800ff',
  'unknown':        '#888888',
};

export class GerberRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.layers = [];       // { id, name, type, data, visible, color, opacity }
    this.drills = [];       // parsed Excellon data
    this.viewBox = { x: 0, y: 0, w: 100, h: 100 };
    this.origViewBox = null;
    this.boardBounds = null;
    this.flipped = false;
    this.realisticMode = false;
    this.maskColor = 'green';
    this.finishColor = 'hasl';
    this.showGrid = false;
    this.gridSpacing = 1; // mm
    this.measurePoints = null;
    this.highlightAperture = null;
    this.crosshair = null;
    this.selectedLayerId = null;
    this._dpr = window.devicePixelRatio || 1;
    this._layerCache = null;
    this._cacheDirty = true;
    this._cacheViewBox = null;
    this._redrawTimer = null;
  }

  invalidateCache() {
    this._cacheDirty = true;
    this._cacheViewBox = null;
  }

  _scheduleRedraw() {
    if (this._redrawTimer) clearTimeout(this._redrawTimer);
    this._redrawTimer = setTimeout(() => {
      this._cacheDirty = true;
      this.render();
    }, 80);
  }

  addLayer(name, type, data, color) {
    const id = `layer-${this.layers.length}`;
    this.layers.push({
      id, name, type,
      data,
      visible: type !== 'unknown', // hide fab/unknown layers by default
      color: color || DEFAULT_LAYER_COLORS[type] || DEFAULT_LAYER_COLORS.unknown,
      opacity: 1.0,
    });
    this._computeBoardBounds();
    this._cacheDirty = true;
    return id;
  }

  addDrillData(data) {
    this.drills.push(data);
    this._computeBoardBounds();
    this._cacheDirty = true;
  }

  _computeBoardBounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    // Prefer outline layer for bounds; exclude fab/unknown layers (they include title blocks)
    const outlineLayers = this.layers.filter(l => l.type === 'outline');
    const copperLayers = this.layers.filter(l => l.type.includes('copper'));
    const boundsLayers = outlineLayers.length > 0 ? outlineLayers :
                         copperLayers.length > 0 ? copperLayers :
                         this.layers.filter(l => l.type !== 'unknown');

    for (const l of (boundsLayers.length > 0 ? boundsLayers : this.layers)) {
      const b = l.data.bounds;
      if (!isFinite(b.minX)) continue;
      minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
    }
    for (const d of this.drills) {
      const b = d.bounds;
      if (!isFinite(b.minX)) continue;
      minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
    }
    if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 100; maxY = 100; }
    this.boardBounds = { minX, minY, maxX, maxY };
  }

  fitToView(padding = 0.1) {
    if (!this.boardBounds) return;
    const b = this.boardBounds;
    const bw = b.maxX - b.minX;
    const bh = b.maxY - b.minY;
    const pad = Math.max(bw, bh) * padding;
    this.viewBox = {
      x: b.minX - pad,
      y: b.minY - pad,
      w: bw + pad * 2,
      h: bh + pad * 2,
    };
    this.origViewBox = { ...this.viewBox };
  }

  zoom(factor, cx, cy) {
    const nw = this.viewBox.w / factor;
    const nh = this.viewBox.h / factor;
    const rx = (cx - this.viewBox.x) / this.viewBox.w;
    const ry = (cy - this.viewBox.y) / this.viewBox.h;
    this.viewBox.x = cx - rx * nw;
    this.viewBox.y = cy - ry * nh;
    this.viewBox.w = nw;
    this.viewBox.h = nh;
    this.render(); // fast — reuses cache with transform
    this._scheduleRedraw(); // crisp re-render after pause
  }

  pan(dx, dy) {
    this.viewBox.x += dx;
    this.viewBox.y += dy;
    this.render(); // fast — reuses cache with transform
    this._scheduleRedraw(); // crisp re-render after pause
  }

  resetView() {
    if (this.origViewBox) {
      this.viewBox = { ...this.origViewBox };
      this._cacheDirty = true;
      this.render();
    }
  }

  screenToWorld(sx, sy) {
    const rect = this.canvas.getBoundingClientRect();
    const nx = (sx - rect.left) / rect.width;
    const ny = (sy - rect.top) / rect.height;
    let wx = this.viewBox.x + nx * this.viewBox.w;
    let wy = this.viewBox.y + (1 - ny) * this.viewBox.h; // Y-flip for Gerber coords
    if (this.flipped) wx = this.boardBounds.minX + this.boardBounds.maxX - wx;
    return { x: wx, y: wy };
  }

  worldToScreen(wx, wy) {
    const rect = this.canvas.getBoundingClientRect();
    let x = wx;
    if (this.flipped) x = this.boardBounds.minX + this.boardBounds.maxX - x;
    const nx = (x - this.viewBox.x) / this.viewBox.w;
    const ny = 1 - (wy - this.viewBox.y) / this.viewBox.h;
    return { x: nx * rect.width, y: ny * rect.height };
  }

  _setupTransform(ctx) {
    const cw = this.canvas.width / this._dpr;
    const ch = this.canvas.height / this._dpr;
    const scaleX = cw / this.viewBox.w;
    const scaleY = ch / this.viewBox.h;
    const scale = Math.min(scaleX, scaleY);
    const offX = (cw - this.viewBox.w * scale) / 2;
    const offY = (ch - this.viewBox.h * scale) / 2;

    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    ctx.translate(offX, offY);

    if (this.flipped) {
      ctx.translate(this.viewBox.w * scale, 0);
      ctx.scale(-scale, -scale);
    } else {
      ctx.scale(scale, -scale);
    }
    ctx.translate(-this.viewBox.x, -(this.viewBox.y + this.viewBox.h));
  }

  render() {
    const ctx = this.ctx;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const pw = w * this._dpr;
    const ph = h * this._dpr;

    // Resize only when dimensions change
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
      this._cacheDirty = true;
    }

    // Rebuild offscreen cache when layers/view changed
    if (this._cacheDirty && (this.layers.length > 0 || this.drills.length > 0)) {
      if (!this._layerCache) this._layerCache = document.createElement('canvas');
      this._layerCache.width = pw;
      this._layerCache.height = ph;
      const oc = this._layerCache.getContext('2d');
      oc.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
      oc.fillStyle = '#1a1a2e';
      oc.fillRect(0, 0, w, h);

      if (this.showGrid) this._renderGrid(oc, w, h);

      if (this.realisticMode) {
        this._renderRealistic(oc);
      } else {
        // Render selected layer last so it appears on top
        let selectedLayer = null;
        for (const layer of this.layers) {
          if (!layer.visible) continue;
          if (layer.id === this.selectedLayerId) { selectedLayer = layer; continue; }
          oc.save();
          oc.globalAlpha = layer.opacity;
          this._setupTransform(oc);
          this._renderLayer(oc, layer.data, layer.color);
          oc.restore();
        }
        if (selectedLayer) {
          oc.save();
          oc.globalAlpha = selectedLayer.opacity;
          this._setupTransform(oc);
          this._renderLayer(oc, selectedLayer.data, selectedLayer.color);
          oc.restore();
        }
      }

      for (const drill of this.drills) {
        oc.save();
        oc.globalAlpha = 1;
        this._setupTransform(oc);
        this._renderDrills(oc, drill);
        oc.restore();
      }

      this._cacheDirty = false;
      this._cacheViewBox = { ...this.viewBox };
    }

    // Blit cached layers
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this._layerCache) {
      const cvb = this._cacheViewBox;
      if (cvb && (cvb.x !== this.viewBox.x || cvb.y !== this.viewBox.y || cvb.w !== this.viewBox.w)) {
        // Fast path: transform cached image to approximate current view during zoom/pan
        ctx.fillStyle = '#1a1a2e';
        ctx.fillRect(0, 0, pw, ph);
        const scaleOld = Math.min(w / cvb.w, h / cvb.h);
        const scaleNew = Math.min(w / this.viewBox.w, h / this.viewBox.h);
        const ratio = scaleNew / scaleOld;
        const offXold = (w - cvb.w * scaleOld) / 2;
        const offYold = (h - cvb.h * scaleOld) / 2;
        const offXnew = (w - this.viewBox.w * scaleNew) / 2;
        const offYnew = (h - this.viewBox.h * scaleNew) / 2;
        const tx = offXnew - ratio * offXold + (this.flipped
          ? (this.viewBox.x - cvb.x + this.viewBox.w - cvb.w)
          : (cvb.x - this.viewBox.x)) * scaleNew;
        const ty = offYnew - ratio * offYold + (this.viewBox.y - cvb.y + this.viewBox.h - cvb.h) * scaleNew;
        ctx.drawImage(this._layerCache, 0, 0, pw, ph,
          tx * this._dpr, ty * this._dpr, pw * ratio, ph * ratio);
      } else {
        ctx.drawImage(this._layerCache, 0, 0);
      }
    } else {
      ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
      ctx.fillStyle = '#1a1a2e';
      ctx.fillRect(0, 0, w, h);
    }

    // Lightweight overlays — drawn every frame
    if (this.measurePoints) this._renderMeasure(ctx, w, h);
    if (this.crosshair) this._renderCrosshair(ctx, w, h);
  }

  _renderGrid(ctx, w, h) {
    ctx.save();
    this._setupTransform(ctx);
    const step = this.gridSpacing;
    const startX = Math.floor(this.viewBox.x / step) * step;
    const startY = Math.floor(this.viewBox.y / step) * step;
    const endX = this.viewBox.x + this.viewBox.w;
    const endY = this.viewBox.y + this.viewBox.h;

    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = step * 0.005;
    ctx.beginPath();
    for (let gx = startX; gx <= endX; gx += step) {
      ctx.moveTo(gx, this.viewBox.y);
      ctx.lineTo(gx, this.viewBox.y + this.viewBox.h);
    }
    for (let gy = startY; gy <= endY; gy += step) {
      ctx.moveTo(this.viewBox.x, gy);
      ctx.lineTo(this.viewBox.x + this.viewBox.w, gy);
    }
    ctx.stroke();
    ctx.restore();
  }

  _renderLayer(ctx, data, color) {
    // Batch draws by aperture+type to minimize state changes
    const darkObjs = [];
    const clearObjs = [];
    for (const obj of data.objects) {
      (obj.polarity === 'clear' ? clearObjs : darkObjs).push(obj);
    }

    // Draw dark objects first
    ctx.globalCompositeOperation = 'source-over';
    this._renderBatch(ctx, darkObjs, data.apertures, color);

    // Then clear objects
    if (clearObjs.length > 0) {
      ctx.globalCompositeOperation = 'destination-out';
      this._renderBatch(ctx, clearObjs, data.apertures, color);
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  _renderBatch(ctx, objects, apertures, color) {
    const linesByAp = new Map();
    const arcsByAp = new Map();
    // Viewport culling bounds with margin
    const vb = this.viewBox;
    const margin = vb.w * 0.05;
    const vx0 = vb.x - margin, vy0 = vb.y - margin;
    const vx1 = vb.x + vb.w + margin, vy1 = vb.y + vb.h + margin;

    for (const obj of objects) {
      if (obj.type === 'flash') {
        if (obj.x >= vx0 && obj.x <= vx1 && obj.y >= vy0 && obj.y <= vy1)
          this._drawFlash(ctx, obj, apertures, color);
      } else if (obj.type === 'line') {
        if (Math.max(obj.x1, obj.x2) >= vx0 && Math.min(obj.x1, obj.x2) <= vx1 &&
            Math.max(obj.y1, obj.y2) >= vy0 && Math.min(obj.y1, obj.y2) <= vy1) {
          const key = obj.aperture;
          if (!linesByAp.has(key)) linesByAp.set(key, []);
          linesByAp.get(key).push(obj);
        }
      } else if (obj.type === 'arc') {
        const key = obj.aperture;
        if (!arcsByAp.has(key)) arcsByAp.set(key, []);
        arcsByAp.get(key).push(obj);
      } else if (obj.type === 'region') {
        this._drawRegion(ctx, obj, color);
      }
    }

    // Batch stroke all lines sharing the same aperture
    for (const [apKey, lines] of linesByAp) {
      const ap = apertures[apKey];
      if (!ap) continue;
      const lw = ap.shape === 'C' ? ap.params[0] :
                 ap.shape === 'R' ? Math.min(ap.params[0], ap.params[1]) :
                 ap.params[0] || 0.1;
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.lineCap = ap.shape === 'R' ? 'butt' : 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const obj of lines) {
        ctx.moveTo(obj.x1, obj.y1);
        ctx.lineTo(obj.x2, obj.y2);
      }
      ctx.stroke();
    }

    // Batch stroke all arcs sharing the same aperture
    for (const [apKey, arcs] of arcsByAp) {
      const ap = apertures[apKey];
      if (!ap) continue;
      const lw = ap.shape === 'C' ? ap.params[0] :
                 ap.shape === 'R' ? Math.min(ap.params[0], ap.params[1]) :
                 ap.params[0] || 0.1;
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.lineCap = 'round';
      for (const obj of arcs) {
        const radius = Math.hypot(obj.x1 - obj.cx, obj.y1 - obj.cy);
        const startAngle = Math.atan2(obj.y1 - obj.cy, obj.x1 - obj.cx);
        const endAngle = Math.atan2(obj.y2 - obj.cy, obj.x2 - obj.cx);
        ctx.beginPath();
        ctx.arc(obj.cx, obj.cy, radius, startAngle, endAngle, !obj.cw);
        ctx.stroke();
      }
    }
  }

  _drawFlash(ctx, obj, apertures, color) {
    const ap = apertures[obj.aperture];
    if (!ap) return;
    ctx.fillStyle = color;

    if (ap.shape === 'C') {
      const r = ap.params[0] / 2;
      ctx.beginPath();
      ctx.arc(obj.x, obj.y, r, 0, Math.PI * 2);
      if (ap.params[1]) {
        ctx.arc(obj.x, obj.y, ap.params[1] / 2, 0, Math.PI * 2, true);
      }
      ctx.fill();
    } else if (ap.shape === 'R') {
      const hw = ap.params[0] / 2;
      const hh = (ap.params[1] || ap.params[0]) / 2;
      ctx.fillRect(obj.x - hw, obj.y - hh, ap.params[0], ap.params[1] || ap.params[0]);
      if (ap.params[2]) {
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.beginPath();
        ctx.arc(obj.x, obj.y, ap.params[2] / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (ap.shape === 'O') {
      const w = ap.params[0];
      const h = ap.params[1];
      const r = Math.min(w, h) / 2;
      ctx.beginPath();
      if (w >= h) {
        ctx.moveTo(obj.x - w / 2 + r, obj.y - h / 2);
        ctx.lineTo(obj.x + w / 2 - r, obj.y - h / 2);
        ctx.arc(obj.x + w / 2 - r, obj.y, r, -Math.PI / 2, Math.PI / 2);
        ctx.lineTo(obj.x - w / 2 + r, obj.y + h / 2);
        ctx.arc(obj.x - w / 2 + r, obj.y, r, Math.PI / 2, -Math.PI / 2);
      } else {
        ctx.moveTo(obj.x - w / 2, obj.y - h / 2 + r);
        ctx.lineTo(obj.x - w / 2, obj.y + h / 2 - r);
        ctx.arc(obj.x, obj.y + h / 2 - r, r, Math.PI, 0, true);
        ctx.lineTo(obj.x + w / 2, obj.y - h / 2 + r);
        ctx.arc(obj.x, obj.y - h / 2 + r, r, 0, Math.PI, true);
      }
      ctx.fill();
    } else if (ap.shape === 'P') {
      const r = ap.params[0] / 2;
      const n = ap.params[1] || 4;
      const rot = (ap.params[2] || 0) * Math.PI / 180;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const a = rot + (2 * Math.PI * i) / n;
        const px = obj.x + r * Math.cos(a);
        const py = obj.y + r * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    }
  }

  _drawRegion(ctx, obj, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < obj.points.length; i++) {
      const p = obj.points[i];
      if (i === 0) {
        ctx.moveTo(p.x, p.y);
      } else if (p.arc) {
        const radius = Math.hypot(obj.points[i - 1].x - p.cx, obj.points[i - 1].y - p.cy);
        const sa = Math.atan2(obj.points[i - 1].y - p.cy, obj.points[i - 1].x - p.cx);
        const ea = Math.atan2(p.y - p.cy, p.x - p.cx);
        ctx.arc(p.cx, p.cy, radius, sa, ea, !p.cw);
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
    ctx.closePath();
    ctx.fill();
  }

  _renderDrills(ctx, drill) {
    for (const hit of drill.hits) {
      const tool = drill.tools[hit.tool];
      const r = tool ? tool.dia / 2 : 0.15;
      ctx.fillStyle = '#1a1a2e';
      ctx.strokeStyle = '#00cccc';
      ctx.lineWidth = r * 0.15;
      ctx.beginPath();
      ctx.arc(hit.x, hit.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  _renderRealistic(ctx) {
    const mc = SOLDER_MASK_COLORS[this.maskColor] || SOLDER_MASK_COLORS.green;
    const copper = FINISH_COLORS[this.finishColor] || FINISH_COLORS.hasl;

    // Substrate (FR4)
    ctx.save();
    this._setupTransform(ctx);
    if (this.boardBounds) {
      const b = this.boardBounds;
      ctx.fillStyle = '#c4a94d';
      ctx.fillRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
    }
    ctx.restore();

    // Copper layers
    for (const layer of this.layers) {
      if (!layer.visible) continue;
      if (!layer.type.includes('copper')) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      this._setupTransform(ctx);
      this._renderLayer(ctx, layer.data, copper);
      ctx.restore();
    }

    // Solder mask
    for (const layer of this.layers) {
      if (!layer.visible) continue;
      if (!layer.type.includes('mask')) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      this._setupTransform(ctx);
      // Fill the whole board area with mask color
      if (this.boardBounds) {
        const b = this.boardBounds;
        ctx.fillStyle = mc.mask;
        ctx.fillRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
      }
      // Cut out the mask openings
      ctx.globalCompositeOperation = 'destination-out';
      this._renderLayer(ctx, layer.data, 'white');
      ctx.globalCompositeOperation = 'source-over';
      ctx.restore();
    }

    // Silkscreen
    for (const layer of this.layers) {
      if (!layer.visible) continue;
      if (!layer.type.includes('silk')) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      this._setupTransform(ctx);
      this._renderLayer(ctx, layer.data, mc.silk);
      ctx.restore();
    }

    // Paste
    for (const layer of this.layers) {
      if (!layer.visible) continue;
      if (!layer.type.includes('paste')) continue;
      ctx.save();
      ctx.globalAlpha = 0.5;
      this._setupTransform(ctx);
      this._renderLayer(ctx, layer.data, '#999');
      ctx.restore();
    }

    // Outline
    for (const layer of this.layers) {
      if (!layer.visible) continue;
      if (layer.type !== 'outline') continue;
      ctx.save();
      this._setupTransform(ctx);
      this._renderLayer(ctx, layer.data, '#ffff00');
      ctx.restore();
    }
  }

  _renderMeasure(ctx, w, h) {
    const mp = this.measurePoints;
    if (!mp.p1 || !mp.p2) return;
    const s1 = this.worldToScreen(mp.p1.x, mp.p1.y);
    const s2 = this.worldToScreen(mp.p2.x, mp.p2.y);
    const dist = Math.hypot(mp.p2.x - mp.p1.x, mp.p2.y - mp.p1.y);
    const unit = this.layers[0]?.data?.unit || 'mm';
    const milDist = unit === 'inch' ? dist * 1000 : dist / 0.0254;

    ctx.save();
    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    // Line
    ctx.strokeStyle = '#ff0';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 3]);
    ctx.beginPath();
    ctx.moveTo(s1.x, s1.y);
    ctx.lineTo(s2.x, s2.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Points
    for (const p of [s1, s2]) {
      ctx.fillStyle = '#ff0';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Label
    const mx = (s1.x + s2.x) / 2;
    const my = (s1.y + s2.y) / 2 - 12;
    const label = `${dist.toFixed(4)} ${unit}  (${milDist.toFixed(1)} mil)`;
    ctx.font = '12px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(0,0,0,0.8)';
    ctx.fillRect(mx - tw / 2 - 6, my - 10, tw + 12, 20);
    ctx.fillStyle = '#ff0';
    ctx.fillText(label, mx, my + 4);
    ctx.restore();
  }

  _renderCrosshair(ctx, w, h) {
    const p = this.crosshair;
    const sp = this.worldToScreen(p.x, p.y);
    ctx.save();
    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(sp.x, 0); ctx.lineTo(sp.x, h);
    ctx.moveTo(0, sp.y); ctx.lineTo(w, sp.y);
    ctx.stroke();
    ctx.restore();
  }

  hitTest(wx, wy, radius = 0.1) {
    const results = [];
    for (const layer of this.layers) {
      if (!layer.visible) continue;
      for (const obj of layer.data.objects) {
        if (obj.type === 'flash') {
          const d = Math.hypot(obj.x - wx, obj.y - wy);
          const ap = layer.data.apertures[obj.aperture];
          const ar = ap ? (ap.params[0] || 0) / 2 : 0;
          if (d <= ar + radius) {
            results.push({ layer: layer.name, type: layer.type, object: obj, aperture: ap });
          }
        }
      }
    }
    return results;
  }

  getZoomLevel() {
    if (!this.origViewBox) return 1;
    return this.origViewBox.w / this.viewBox.w;
  }
}
