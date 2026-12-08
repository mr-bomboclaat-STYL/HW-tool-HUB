const NS = 'http://www.w3.org/2000/svg';

const TYPE_COLORS = {
  C: '#22c55e', R: '#ef4444', L: '#a855f7', U: '#3b82f6',
  D: '#eab308', Y: '#06b6d4', J: '#f97316', P: '#f97316',
  ANT: '#ec4899', TP: '#6b7280', default: '#64748b'
};
const NET_COLORS = { pwr: '#eab308', gnd: '#6b7280', sig: '#3b82f6', auto: '#374151' };

function getTypeColor(refdes) {
  const pf = refdes.replace(/[0-9]+$/, '');
  return TYPE_COLORS[pf] || TYPE_COLORS.default;
}

function classifySignal(name) {
  const up = name.toUpperCase();
  if (up.includes('GND') || up.includes('VSS')) return 'gnd';
  if (up.includes('VDD') || up.includes('VCC') || up.startsWith('+') || up.includes('V3V3') || up.includes('V1V8')) return 'pwr';
  if (name.startsWith('$')) return 'auto';
  return 'sig';
}

function el(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

// ── Component symbol paths (oriented vertically, centered at 0,0) ──
function drawSymbol(g, type, w, h) {
  const pf = type.replace(/[0-9]+$/, '');
  const color = getTypeColor(type);

  if (pf === 'C') {
    el('line', { x1: 0, y1: -h/2, x2: 0, y2: -4, stroke: color, 'stroke-width': 1.5 }, g);
    el('line', { x1: -8, y1: -4, x2: 8, y2: -4, stroke: color, 'stroke-width': 2.5 }, g);
    el('line', { x1: -8, y1: 4, x2: 8, y2: 4, stroke: color, 'stroke-width': 2.5 }, g);
    el('line', { x1: 0, y1: 4, x2: 0, y2: h/2, stroke: color, 'stroke-width': 1.5 }, g);
    return;
  }
  if (pf === 'R') {
    el('line', { x1: 0, y1: -h/2, x2: 0, y2: -10, stroke: color, 'stroke-width': 1.5 }, g);
    el('rect', { x: -5, y: -10, width: 10, height: 20, rx: 1, fill: 'none', stroke: color, 'stroke-width': 1.5 }, g);
    el('line', { x1: 0, y1: 10, x2: 0, y2: h/2, stroke: color, 'stroke-width': 1.5 }, g);
    return;
  }
  if (pf === 'L') {
    el('line', { x1: 0, y1: -h/2, x2: 0, y2: -10, stroke: color, 'stroke-width': 1.5 }, g);
    el('path', { d: 'M0,-10 C8,-7 8,-3 0,0 C-8,3 -8,7 0,10', fill: 'none', stroke: color, 'stroke-width': 1.5 }, g);
    el('line', { x1: 0, y1: 10, x2: 0, y2: h/2, stroke: color, 'stroke-width': 1.5 }, g);
    return;
  }
  if (pf === 'D') {
    el('line', { x1: 0, y1: -h/2, x2: 0, y2: -6, stroke: color, 'stroke-width': 1.5 }, g);
    el('polygon', { points: '-7,-6 7,-6 0,6', fill: 'none', stroke: color, 'stroke-width': 1.5 }, g);
    el('line', { x1: -7, y1: 6, x2: 7, y2: 6, stroke: color, 'stroke-width': 2 }, g);
    el('line', { x1: 0, y1: 6, x2: 0, y2: h/2, stroke: color, 'stroke-width': 1.5 }, g);
    return;
  }
  if (pf === 'Y') {
    el('line', { x1: 0, y1: -h/2, x2: 0, y2: -8, stroke: color, 'stroke-width': 1.5 }, g);
    el('line', { x1: -7, y1: -8, x2: 7, y2: -8, stroke: color, 'stroke-width': 2 }, g);
    el('rect', { x: -5, y: -6, width: 10, height: 12, rx: 1, fill: 'none', stroke: color, 'stroke-width': 1.5 }, g);
    el('line', { x1: -7, y1: 8, x2: 7, y2: 8, stroke: color, 'stroke-width': 2 }, g);
    el('line', { x1: 0, y1: 8, x2: 0, y2: h/2, stroke: color, 'stroke-width': 1.5 }, g);
    return;
  }

  // Default: IC / connector / generic — labeled rectangle
  el('rect', { x: -w/2, y: -h/2, width: w, height: h, rx: 3, fill: color + '18', stroke: color, 'stroke-width': 1.5 }, g);
}

export class SchematicView {
  constructor(container, onSelectPart, onSelectSignal) {
    this.container = container;
    this.onSelectPart = onSelectPart;
    this.onSelectSignal = onSelectSignal;
    this.data = null;
    this.nodes = [];
    this.nodeMap = new Map();
    this.nets = [];
    this.svg = null;
    this.gRoot = null;
    this.gNets = null;
    this.gNodes = null;
    this.gLabels = null;
    this.vb = { x: 0, y: 0, w: 1200, h: 800 };
    this._drag = null;
    this._pinch = null;
    this.highlighted = null;
    this.init();
  }

  init() {
    this.svg = el('svg', { width: '100%', height: '100%', xmlns: NS });
    this.svg.style.display = 'block';
    this.svg.style.background = 'transparent';
    this.container.appendChild(this.svg);

    // defs for arrow markers
    const defs = el('defs', null, this.svg);
    const marker = el('marker', { id: 'dot', viewBox: '-3 -3 6 6', refX: 0, refY: 0, markerWidth: 4, markerHeight: 4 }, defs);
    el('circle', { r: 2, fill: '#3b82f6' }, marker);

    this.gRoot = el('g', null, this.svg);
    this.gNets = el('g', { class: 'sch-nets' }, this.gRoot);
    this.gNodes = el('g', { class: 'sch-nodes' }, this.gRoot);
    this.gLabels = el('g', { class: 'sch-labels' }, this.gRoot);

    this._setupInteraction();
  }

  _setupInteraction() {
    let isPanning = false, startPt = null, startVB = null;

    this.svg.addEventListener('wheel', e => {
      e.preventDefault();
      const rect = this.svg.getBoundingClientRect();
      const mx = (e.clientX - rect.left) / rect.width;
      const my = (e.clientY - rect.top) / rect.height;
      const factor = e.deltaY > 0 ? 1.12 : 0.89;
      const nw = this.vb.w * factor, nh = this.vb.h * factor;
      this.vb.x += (this.vb.w - nw) * mx;
      this.vb.y += (this.vb.h - nh) * my;
      this.vb.w = nw; this.vb.h = nh;
      this._applyViewBox();
    }, { passive: false });

    this.svg.addEventListener('pointerdown', e => {
      if (e.button === 0) { isPanning = true; startPt = { x: e.clientX, y: e.clientY }; startVB = { ...this.vb }; this.svg.setPointerCapture(e.pointerId); }
    });
    this.svg.addEventListener('pointermove', e => {
      if (!isPanning) return;
      const rect = this.svg.getBoundingClientRect();
      const dx = (e.clientX - startPt.x) / rect.width * this.vb.w;
      const dy = (e.clientY - startPt.y) / rect.height * this.vb.h;
      this.vb.x = startVB.x - dx;
      this.vb.y = startVB.y - dy;
      this._applyViewBox();
    });
    this.svg.addEventListener('pointerup', () => { isPanning = false; });

    this.svg.addEventListener('dblclick', () => this.zoomToFit());
  }

  _applyViewBox() {
    this.svg.setAttribute('viewBox', `${this.vb.x} ${this.vb.y} ${this.vb.w} ${this.vb.h}`);
  }

  setData(data) {
    this.data = data;
    this._buildGraph();
    this._forceLayout();
    this._render();
    this.zoomToFit();
  }

  _buildGraph() {
    this.nodes = [];
    this.nodeMap = new Map();
    this.nets = [];

    for (const [ref, part] of this.data.parts) {
      const pf = ref.replace(/[0-9]+$/, '');
      const pinCount = part.nets.length || 2;
      let w, h;
      if (['C', 'R', 'L', 'D', 'Y'].includes(pf)) { w = 20; h = 36; }
      else if (pf === 'TP') { w = 14; h = 14; }
      else { w = Math.max(50, Math.ceil(pinCount / 4) * 14); h = Math.max(36, Math.ceil(pinCount / 4) * 14); }

      const node = { ref, part, pf, w, h, x: 0, y: 0, vx: 0, vy: 0 };
      this.nodes.push(node);
      this.nodeMap.set(ref, node);
    }

    // init positions in a rough grid
    const cols = Math.ceil(Math.sqrt(this.nodes.length));
    this.nodes.forEach((n, i) => {
      n.x = (i % cols) * 120 + (Math.random() - 0.5) * 30;
      n.y = Math.floor(i / cols) * 120 + (Math.random() - 0.5) * 30;
    });

    for (const [name, signal] of this.data.signals) {
      const refs = [...new Set(signal.connections.map(c => c.refdes))].filter(r => this.nodeMap.has(r));
      if (refs.length < 2) continue;
      this.nets.push({ name, type: classifySignal(name), refs });
    }
  }

  _forceLayout() {
    const nodes = this.nodes;
    const n = nodes.length;
    if (n === 0) return;

    // Build adjacency for attraction
    const adj = new Map();
    for (const net of this.nets) {
      for (let i = 0; i < net.refs.length; i++) {
        for (let j = i + 1; j < net.refs.length; j++) {
          const a = net.refs[i], b = net.refs[j];
          if (!adj.has(a)) adj.set(a, new Set());
          if (!adj.has(b)) adj.set(b, new Set());
          adj.get(a).add(b);
          adj.get(b).add(a);
        }
      }
    }

    const idealLen = 160;
    const repK = idealLen * idealLen * 3;
    const attK = 0.003;
    const gravity = 0.008;
    let temp = 80;

    for (let iter = 0; iter < 400; iter++) {
      // Repulsion (all pairs)
      for (let i = 0; i < n; i++) {
        const a = nodes[i];
        a.vx = 0; a.vy = 0;
        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          const b = nodes[j];
          let dx = a.x - b.x, dy = a.y - b.y;
          let dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 1) { dist = 1; dx = Math.random() - 0.5; dy = Math.random() - 0.5; }
          const force = repK / (dist * dist);
          a.vx += (dx / dist) * force;
          a.vy += (dy / dist) * force;
        }
      }

      // Attraction (connected pairs)
      for (const [ref, neighbors] of adj) {
        const a = this.nodeMap.get(ref);
        if (!a) continue;
        for (const nRef of neighbors) {
          const b = this.nodeMap.get(nRef);
          if (!b) continue;
          const dx = b.x - a.x, dy = b.y - a.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 1) continue;
          const force = dist * attK;
          a.vx += (dx / dist) * force;
          a.vy += (dy / dist) * force;
        }
      }

      // Gravity toward center
      let cx = 0, cy = 0;
      for (const nd of nodes) { cx += nd.x; cy += nd.y; }
      cx /= n; cy /= n;
      for (const nd of nodes) {
        nd.vx += (cx - nd.x) * gravity;
        nd.vy += (cy - nd.y) * gravity;
      }

      // Apply with temperature clamping
      for (const nd of nodes) {
        const mag = Math.sqrt(nd.vx * nd.vx + nd.vy * nd.vy);
        if (mag > temp) { nd.vx = (nd.vx / mag) * temp; nd.vy = (nd.vy / mag) * temp; }
        nd.x += nd.vx;
        nd.y += nd.vy;
      }

      temp *= 0.97;
    }
  }

  _render() {
    this.gNets.innerHTML = '';
    this.gNodes.innerHTML = '';
    this.gLabels.innerHTML = '';

    // Draw nets
    for (const net of this.nets) {
      const color = NET_COLORS[net.type] || NET_COLORS.sig;
      const opacity = net.type === 'auto' ? 0.25 : (net.type === 'gnd' ? 0.3 : 0.5);

      if (net.refs.length === 2) {
        const a = this.nodeMap.get(net.refs[0]), b = this.nodeMap.get(net.refs[1]);
        if (a && b) {
          const mx = (a.x + b.x) / 2 + (Math.random() - 0.5) * 15;
          const my = (a.y + b.y) / 2 + (Math.random() - 0.5) * 15;
          const path = el('path', {
            d: `M${a.x},${a.y} Q${mx},${my} ${b.x},${b.y}`,
            fill: 'none', stroke: color, 'stroke-width': 1, opacity,
            'data-net': net.name
          }, this.gNets);
          path.addEventListener('click', e => { e.stopPropagation(); this._highlightNet(net.name); });
        }
      } else {
        // Star pattern: central junction
        let sx = 0, sy = 0, cnt = 0;
        for (const ref of net.refs) {
          const nd = this.nodeMap.get(ref);
          if (nd) { sx += nd.x; sy += nd.y; cnt++; }
        }
        if (cnt < 2) continue;
        const jx = sx / cnt, jy = sy / cnt;

        // Junction dot
        el('circle', { cx: jx, cy: jy, r: 2.5, fill: color, opacity: opacity + 0.2, 'data-net': net.name }, this.gNets);

        for (const ref of net.refs) {
          const nd = this.nodeMap.get(ref);
          if (!nd) continue;
          const path = el('line', {
            x1: nd.x, y1: nd.y, x2: jx, y2: jy,
            stroke: color, 'stroke-width': 1, opacity,
            'data-net': net.name
          }, this.gNets);
          path.addEventListener('click', e => { e.stopPropagation(); this._highlightNet(net.name); });
        }
      }
    }

    // Draw components
    for (const node of this.nodes) {
      const g = el('g', { transform: `translate(${node.x},${node.y})`, class: 'sch-comp', 'data-ref': node.ref }, this.gNodes);

      drawSymbol(g, node.ref, node.w, node.h);

      // Ref des label
      const isSmall = ['C', 'R', 'L', 'D', 'Y', 'TP'].includes(node.pf);
      const label = el('text', {
        x: isSmall ? 12 : 0,
        y: isSmall ? -2 : -node.h / 2 - 5,
        'text-anchor': isSmall ? 'start' : 'middle',
        'font-size': isSmall ? 7 : 8,
        'font-weight': '600',
        fill: '#e5e7eb',
        'pointer-events': 'none'
      }, g);
      label.textContent = node.ref;

      // Value label
      const val = node.part.attrs.Value || '';
      if (val) {
        const vLabel = el('text', {
          x: isSmall ? 12 : 0,
          y: isSmall ? 6 : node.h / 2 + 10,
          'text-anchor': isSmall ? 'start' : 'middle',
          'font-size': 6,
          fill: '#9ca3af',
          'pointer-events': 'none'
        }, g);
        vLabel.textContent = val;
      }

      // For ICs/connectors, show name inside
      if (!isSmall && node.pf !== 'TP') {
        const inside = el('text', {
          x: 0, y: 3,
          'text-anchor': 'middle',
          'font-size': 7,
          'font-weight': '500',
          fill: getTypeColor(node.ref),
          'pointer-events': 'none'
        }, g);
        inside.textContent = node.ref;
      }

      // Click handler
      g.style.cursor = 'pointer';
      g.addEventListener('click', e => {
        e.stopPropagation();
        this._highlightPart(node.ref);
        if (this.onSelectPart) this.onSelectPart(node.ref);
      });
    }

    // Clear highlight on background click
    this.svg.addEventListener('click', () => this._clearHighlight());
  }

  _highlightPart(refdes) {
    this._clearHighlight();
    this.highlighted = refdes;

    // Dim everything
    this.gNets.style.opacity = '0.1';
    this.gNodes.querySelectorAll('.sch-comp').forEach(g => { g.style.opacity = '0.2'; });

    // Highlight this component
    const compG = this.gNodes.querySelector(`[data-ref="${refdes}"]`);
    if (compG) compG.style.opacity = '1';

    // Highlight connected nets and components
    const part = this.data.parts.get(refdes);
    if (!part) return;
    const connectedNets = new Set(part.nets.map(n => n.signal));
    const connectedRefs = new Set();

    for (const netName of connectedNets) {
      const signal = this.data.signals.get(netName);
      if (signal) signal.connections.forEach(c => connectedRefs.add(c.refdes));

      this.gNets.querySelectorAll(`[data-net="${CSS.escape(netName)}"]`).forEach(el => {
        el.style.opacity = '0.9';
        el.style.strokeWidth = '2';
      });
    }

    for (const ref of connectedRefs) {
      const cg = this.gNodes.querySelector(`[data-ref="${ref}"]`);
      if (cg) cg.style.opacity = '0.8';
    }
  }

  _highlightNet(netName) {
    this._clearHighlight();
    this.highlighted = netName;

    this.gNets.style.opacity = '0.08';
    this.gNodes.querySelectorAll('.sch-comp').forEach(g => { g.style.opacity = '0.15'; });

    this.gNets.querySelectorAll(`[data-net="${CSS.escape(netName)}"]`).forEach(el => {
      el.style.opacity = '1';
      el.style.strokeWidth = '2.5';
    });

    const signal = this.data.signals.get(netName);
    if (signal) {
      signal.connections.forEach(c => {
        const cg = this.gNodes.querySelector(`[data-ref="${c.refdes}"]`);
        if (cg) cg.style.opacity = '1';
      });
    }

    if (this.onSelectSignal) this.onSelectSignal(netName);
  }

  _clearHighlight() {
    this.highlighted = null;
    this.gNets.style.opacity = '';
    this.gNets.querySelectorAll('[data-net]').forEach(el => { el.style.opacity = ''; el.style.strokeWidth = ''; });
    this.gNodes.querySelectorAll('.sch-comp').forEach(g => { g.style.opacity = ''; });
  }

  zoomToFit() {
    if (!this.nodes.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of this.nodes) {
      minX = Math.min(minX, n.x - n.w);
      minY = Math.min(minY, n.y - n.h);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    }
    const pad = 60;
    this.vb = { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
    this._applyViewBox();
  }

  resize() { this._applyViewBox(); }
}
