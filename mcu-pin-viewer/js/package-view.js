/**
 * SVG package renderer — LQFP/QFP/QFN (4-sided), DIP/SOIC (2-sided), BGA/WLCSP (grid).
 * Supports zoom/pan via viewBox manipulation.
 */

// ── Peripheral → colour ───────────────────────────────────────────────────────
const PERI_COLOURS = {
  UART: '#f97316', USART: '#f97316', LPUART: '#f97316',
  LP_FLEXCOMM: '#f97316', FLEXCOMM: '#f97316',
  SPI:  '#8b5cf6', LPSPI: '#8b5cf6', DSPI: '#8b5cf6', FLEXSPI: '#8b5cf6',
  I2C:  '#06b6d4', LPI2C: '#06b6d4', I3C: '#06b6d4',
  CAN:  '#ef4444', FLEXCAN: '#ef4444', MCAN: '#ef4444',
  USB:  '#22d3ee',
  ADC:  '#84cc16', LPADC: '#84cc16',
  DAC:  '#a3e635',
  FTM:  '#eab308', TPM: '#eab308', FLEXPWM: '#eab308', PWM: '#eab308',
  GPIO: '#64748b', PORT: '#64748b',
  JTAG: '#fb923c', SWD: '#fb923c', TRACE: '#fb923c',
  OSC:  '#a78bfa', RTC: '#a78bfa', CLOCK: '#a78bfa', SCG: '#a78bfa',
  POWER: '#f43f5e', VDD: '#f43f5e', VSS: '#f43f5e', GND: '#f43f5e',
  SUPPLY: '#f43f5e', VBAT: '#f43f5e',
  RESET: '#94a3b8', SYSCON: '#94a3b8',
  ESDHC: '#67e8f9', SDIO: '#67e8f9', SDHC: '#67e8f9',
  FLEXBUS: '#c084fc', SEMC: '#c084fc',
  ETHERNET: '#4ade80', ENET: '#4ade80',
  FLEXIO: '#f9a8d4', SMARTDMA: '#f9a8d4',
  PINT: '#06b6d4',
  SAI: '#d946ef',
  SCT: '#fbbf24',
  CT: '#fbbf24',
};

function resolvePeri(pin) {
  const raw = (pin.peripheral || '').toUpperCase();
  if (raw === 'N/A' || raw === 'NA') return 'DISABLED';
  if (raw) return raw;
  return (pin.mux || '').toUpperCase();
}

export function periColour(pin) {
  const peri = resolvePeri(pin);
  if (peri === 'DISABLED') return '#475569';
  if (/^(VDD|VSS|GND|VCC|VREF|AVDD|AVSS|SUPPLY)/i.test(peri)) return '#f43f5e';
  for (const [key, col] of Object.entries(PERI_COLOURS)) {
    if (peri.startsWith(key)) return col;
  }
  return '#475569';
}

export function periKey(pin) {
  const peri = resolvePeri(pin);
  if (peri === 'DISABLED') return 'DISABLED';
  if (/^(VDD|VSS|GND|VCC|VREF|AVDD|AVSS|SUPPLY)/i.test(peri)) return 'POWER';
  for (const key of Object.keys(PERI_COLOURS)) {
    if (peri.startsWith(key)) return key;
  }
  return 'OTHER';
}

// ── Package type detection ────────────────────────────────────────────────────
export function detectPackageType(pinData) {
  const pkgStr = (pinData.package || '').toUpperCase();
  if (/BGA|WLCSP|CSP/.test(pkgStr))        return 'bga';
  if (/DIP|SOIC|SOP|PDIP/.test(pkgStr))    return 'dip';
  if (/QFP|LQFP|TQFP|PQFP|QFN|LGA/.test(pkgStr)) return 'qfp';

  const nums = pinData.allPins.map(p => p.pinNum).filter(Boolean);
  if (!nums.length) return 'qfp';
  const bgaPattern = /^[A-Z]{1,2}\d+$/;
  if (nums.filter(n => bgaPattern.test(n)).length > nums.length * 0.5) return 'bga';
  return 'qfp';
}

// ── State ─────────────────────────────────────────────────────────────────────
let _viewBox = { x: 0, y: 0, w: 600, h: 600 };
let _origViewBox = { x: 0, y: 0, w: 600, h: 600 };
let _svgEl = null;

export function getViewBox()   { return { ..._viewBox }; }
export function getOrigViewBox() { return { ..._origViewBox }; }

function applyVB(svg, vb) {
  svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
}

export function zoomViewBox(svg, factor, cx, cy) {
  const svgCX = cx ?? (_viewBox.x + _viewBox.w / 2);
  const svgCY = cy ?? (_viewBox.y + _viewBox.h / 2);
  _viewBox.x  = svgCX - (svgCX - _viewBox.x) / factor;
  _viewBox.y  = svgCY - (svgCY - _viewBox.y) / factor;
  _viewBox.w /= factor;
  _viewBox.h /= factor;
  applyVB(svg, _viewBox);
  updateZoomClass(svg);
}

export function panViewBox(svg, dxScreen, dyScreen) {
  const rect = svg.getBoundingClientRect();
  const sx = _viewBox.w / (rect.width  || 600);
  const sy = _viewBox.h / (rect.height || 600);
  _viewBox.x -= dxScreen * sx;
  _viewBox.y -= dyScreen * sy;
  applyVB(svg, _viewBox);
}

export function resetViewBox(svg) {
  _viewBox = { ..._origViewBox };
  applyVB(svg, _viewBox);
  updateZoomClass(svg);
}

function updateZoomClass(svg) {
  const zoomRatio = _origViewBox.w / _viewBox.w;
  svg.classList.toggle('zoomed-labels', zoomRatio > 1.8);
}

// ── Main render ───────────────────────────────────────────────────────────────
export function renderPackage(svgEl, pins, options = {}) {
  _svgEl = svgEl;
  while (svgEl.firstChild) svgEl.removeChild(svgEl.firstChild);
  if (!pins.length) return;

  const type = options.packageType || 'qfp';
  const hiddenKeys = options.hiddenPeripherals || new Set();
  const matched = options.matchedPins || null; // null = no search filter active

  if (type === 'bga') renderBGA(svgEl, pins, options, hiddenKeys, matched);
  else                renderQFP(svgEl, pins, options, type === 'dip' ? 2 : 4, hiddenKeys, matched);
}

// ── QFP / LQFP / QFN / DIP ───────────────────────────────────────────────────
function renderQFP(svgEl, pins, options, sides, hiddenKeys, matched) {
  const PIN_LEN = 44;    // pin stub length (how far it sticks out)
  const PIN_H   = 13;    // pin thickness
  const GAP     = 7;     // gap between pins
  const LABEL_MARGIN = 14; // extra gap between pin tip and label

  // Sort numerically, fallback to alphanumeric
  const sorted = [...pins].sort((a, b) => {
    const na = parseInt(a.pinNum), nb = parseInt(b.pinNum);
    if (!isNaN(na) && !isNaN(nb)) return na - nb;
    return String(a.pinNum).localeCompare(b.pinNum);
  });

  const n = sorted.length;
  const perSide = Math.ceil(n / sides);
  const sideLen  = perSide * (PIN_H + GAP) - GAP;
  const chipSide = Math.max(200, sideLen + 48);
  const chipH    = sides === 2 ? chipSide / 2 : chipSide;

  // Label area width (outside the pin)
  const LABEL_W = 90;
  const margin  = PIN_LEN + LABEL_W + 16;

  const W = chipSide + margin * 2;
  const H = chipH    + margin * 2;
  const cx = W / 2, cy = H / 2;

  svgEl.removeAttribute('width');
  svgEl.removeAttribute('height');
  _viewBox = { x: 0, y: 0, w: W, h: H };
  _origViewBox = { ..._viewBox };
  applyVB(svgEl, _viewBox);

  // ── Chip body ────────────────────────────────────────────────────────────
  const chipX = cx - chipSide / 2;
  const chipY = cy - chipH / 2;

  // Shadow
  appendEl(svgEl, 'rect', {
    x: chipX + 4, y: chipY + 4,
    width: chipSide, height: chipH, rx: 8,
    fill: 'rgba(0,0,0,0.4)',
  });
  // Body
  appendEl(svgEl, 'rect', {
    x: chipX, y: chipY,
    width: chipSide, height: chipH, rx: 8,
    fill: '#1a2235', stroke: '#3a4a65', 'stroke-width': 2,
  });
  // Inner border decoration
  appendEl(svgEl, 'rect', {
    x: chipX + 10, y: chipY + 10,
    width: chipSide - 20, height: chipH - 20, rx: 4,
    fill: 'none', stroke: '#2a3a55', 'stroke-width': 1,
  });
  // Pin 1 marker (chamfered corner)
  appendEl(svgEl, 'polygon', {
    points: `${chipX + 6},${chipY + 6} ${chipX + 24},${chipY + 6} ${chipX + 6},${chipY + 24}`,
    fill: '#f59e0b',
  });
  // Device label
  const devLbl = appendEl(svgEl, 'text', {
    x: cx, y: cy - 14,
    fill: '#6a80a0', 'font-size': 13, 'font-weight': 'bold',
    'text-anchor': 'middle', 'dominant-baseline': 'middle',
    'font-family': 'monospace',
  });
  devLbl.textContent = options.deviceLabel || '';
  // Package label
  const pkgLbl = appendEl(svgEl, 'text', {
    x: cx, y: cy + 8,
    fill: '#3a4a65', 'font-size': 11,
    'text-anchor': 'middle', 'dominant-baseline': 'middle',
    'font-family': 'monospace',
  });
  pkgLbl.textContent = options.packageLabel || '';

  // ── Pins ─────────────────────────────────────────────────────────────────
  const groups = Array.from({ length: sides }, (_, s) =>
    sorted.slice(s * perSide, (s + 1) * perSide)
  );

  for (let s = 0; s < sides; s++) {
    const isHoriz = (s === 1 || s === 3); // bottom or top → horizontal layout
    const group   = groups[s];

    for (let i = 0; i < group.length; i++) {
      const pin    = group[i];
      const pKey   = periKey(pin);
      const colour = periColour(pin);
      const dimmed = matched ? !matched.has(pin.pinNum) : hiddenKeys.has(pKey);
      const offset = -sideLen / 2 + i * (PIN_H + GAP) + PIN_H / 2;

      let pinX, pinY, labelX, labelY, labelAnchor, rotation;

      if (sides === 4) {
        switch (s) {
          case 0: // Left side — top to bottom
            pinX = chipX - PIN_LEN; pinY = cy + offset;
            labelX = chipX - PIN_LEN - LABEL_MARGIN; labelY = pinY;
            labelAnchor = 'end'; rotation = 0; break;
          case 1: // Bottom side — left to right
            pinX = cx + offset - PIN_LEN / 2; pinY = chipY + chipH + PIN_LEN / 2;
            labelX = cx + offset; labelY = chipY + chipH + PIN_LEN + LABEL_MARGIN;
            labelAnchor = 'end'; rotation = -90; break;
          case 2: // Right side — bottom to top
            pinX = chipX + chipSide; pinY = cy - offset;
            labelX = chipX + chipSide + PIN_LEN + LABEL_MARGIN; labelY = pinY;
            labelAnchor = 'start'; rotation = 0; break;
          case 3: // Top side — right to left
            pinX = cx - offset - PIN_LEN / 2; pinY = chipY - PIN_LEN / 2;
            labelX = cx - offset; labelY = chipY - PIN_LEN - LABEL_MARGIN;
            labelAnchor = 'start'; rotation = -90; break;
        }
      } else {
        // DIP: left top→bottom, right bottom→top
        if (s === 0) {
          pinX = chipX - PIN_LEN; pinY = cy + offset;
          labelX = chipX - PIN_LEN - LABEL_MARGIN; labelY = pinY;
          labelAnchor = 'end'; rotation = 0;
        } else {
          pinX = chipX + chipSide; pinY = cy - offset;
          labelX = chipX + chipSide + PIN_LEN + LABEL_MARGIN; labelY = pinY;
          labelAnchor = 'start'; rotation = 0;
        }
      }

      appendPinQFP(svgEl, pin, {
        pinX, pinY, labelX, labelY, labelAnchor,
        rotation, colour, dimmed, isHoriz,
        pinLen: PIN_LEN, pinH: PIN_H,
        onClick: options.onPinClick,
      });
    }
  }
}

function appendPinQFP(svgEl, pin, opts) {
  const { pinX, pinY, labelX, labelY, labelAnchor, rotation,
          colour, dimmed, isHoriz, pinLen, pinH, onClick } = opts;

  const g = appendEl(svgEl, 'g', {
    'data-pin': pin.pinNum,
    class: 'pkg-pin-body' + (dimmed ? ' dimmed' : ''),
  });

  // Pin rectangle
  const rect = appendEl(g, 'rect', {
    x: pinX, y: pinY - pinH / 2,
    width: pinLen, height: pinH,
    fill: colour, rx: 2,
  });
  if (rotation) {
    rect.setAttribute('transform', `rotate(${rotation},${pinX + pinLen / 2},${pinY})`);
  }

  // Pin number (white, inside rectangle center)
  const numEl = appendEl(g, 'text', {
    x: pinX + pinLen / 2, y: pinY,
    fill: '#fff', 'font-size': 9,
    'text-anchor': 'middle', 'dominant-baseline': 'middle',
    'font-family': 'monospace', 'font-weight': 'bold',
  });
  numEl.textContent = pin.pinNum;
  if (rotation) numEl.setAttribute('transform', `rotate(${rotation},${pinX + pinLen / 2},${pinY})`);

  // Signal label (outside chip)
  const sigText = (pin.label || pin.mux || '').slice(0, 16);
  const sigEl = appendEl(g, 'text', {
    x: labelX, y: labelY,
    fill: '#8898b0', 'font-size': 9.5,
    'text-anchor': labelAnchor,
    'dominant-baseline': 'middle',
    'font-family': 'monospace',
  });
  sigText && (sigEl.textContent = sigText);
  if (isHoriz) {
    sigEl.setAttribute('transform', `rotate(-90,${labelX},${labelY})`);
  }

  // Tooltip
  const title = appendEl(g, 'title', {});
  title.textContent = `${pin.pinNum} · ${pin.mux || '—'} · ${pin.label || ''}`;

  if (onClick) g.addEventListener('click', () => onClick(pin));
}

// ── BGA / WLCSP ──────────────────────────────────────────────────────────────
function renderBGA(svgEl, pins, options, hiddenKeys, matched) {
  const BGA_ROWS = 'ABCDEFGHJKLMNPRTUVWY';
  const BALL_R = 13, GAP = 8, STEP = BALL_R * 2 + GAP;

  const parsed = pins.map(p => {
    const m = p.pinNum.match(/^([A-Z]{1,2})(\d+)$/i);
    if (!m) return { pin: p, row: 0, col: 0 };
    const rIdx = BGA_ROWS.indexOf(m[1].toUpperCase());
    return { pin: p, row: rIdx < 0 ? m[1].charCodeAt(0) - 65 : rIdx, col: parseInt(m[2]) - 1 };
  });

  const maxRow = Math.max(...parsed.map(p => p.row));
  const maxCol = Math.max(...parsed.map(p => p.col));
  const LABEL_GAP = BALL_R + 16;
  const PAD_TOP = LABEL_GAP + 14, PAD_LEFT = LABEL_GAP + 14;
  const gridW = (maxCol + 1) * STEP;
  const gridH = (maxRow + 1) * STEP;
  const W = gridW + PAD_LEFT + BALL_R + 20;
  const H = gridH + PAD_TOP + BALL_R + 20;

  svgEl.removeAttribute('width');
  svgEl.removeAttribute('height');
  _viewBox = { x: -PAD_LEFT, y: -PAD_TOP, w: W, h: H };
  _origViewBox = { ..._viewBox };
  applyVB(svgEl, _viewBox);

  // Grid labels — positioned outside the ball radius
  for (let r = 0; r <= maxRow; r++) {
    const t = appendEl(svgEl, 'text', {
      x: -(LABEL_GAP), y: r * STEP,
      fill: '#6a7a9a', 'font-size': 11, 'font-weight': 'bold', 'text-anchor': 'middle',
      'dominant-baseline': 'middle', 'font-family': 'monospace',
    });
    t.textContent = BGA_ROWS[r] || String.fromCharCode(65 + r);
  }
  for (let c = 0; c <= maxCol; c++) {
    const t = appendEl(svgEl, 'text', {
      x: c * STEP, y: -(LABEL_GAP),
      fill: '#6a7a9a', 'font-size': 11, 'font-weight': 'bold', 'text-anchor': 'middle',
      'dominant-baseline': 'middle', 'font-family': 'monospace',
    });
    t.textContent = c + 1;
  }

  for (const { pin, row, col } of parsed) {
    const pKey   = periKey(pin);
    const colour = periColour(pin);
    const dimmed = matched ? !matched.has(pin.pinNum) : hiddenKeys.has(pKey);
    const bx = col * STEP;
    const by = row * STEP;

    const g = appendEl(svgEl, 'g', {
      'data-pin': pin.pinNum,
      class: 'pkg-pin-body' + (dimmed ? ' dimmed' : ''),
    });
    appendEl(g, 'circle', { cx: bx, cy: by, r: BALL_R, fill: colour });

    // Pin num — shifts up when label is visible
    const numEl = appendEl(g, 'text', {
      x: bx, y: by - 1,
      fill: '#fff', 'font-size': 8,
      'text-anchor': 'middle', 'dominant-baseline': 'middle',
      'font-family': 'monospace', 'font-weight': 'bold',
      class: 'bga-pin-num',
    });
    numEl.textContent = pin.pinNum;

    // Pin label inside ball, under pin number — visible only when zoomed in
    const labelText = pin.label || pin.mux || '';
    if (labelText) {
      const maxChars = Math.max(4, Math.floor(BALL_R * 2 / 3.5));
      const lbl = appendEl(g, 'text', {
        x: bx, y: by + 6,
        fill: 'rgba(255,255,255,0.75)', 'font-size': 4.5,
        'text-anchor': 'middle', 'dominant-baseline': 'middle',
        'font-family': 'monospace',
        class: 'bga-pin-label',
      });
      lbl.textContent = labelText.length > maxChars ? labelText.slice(0, maxChars - 1) + '…' : labelText;
    }

    const title = appendEl(g, 'title', {});
    title.textContent = `${pin.pinNum} · ${pin.mux || '—'} · ${pin.label || ''}`;

    if (options.onPinClick) g.addEventListener('click', () => options.onPinClick(pin));
  }

  // Pin 1 marker — small filled triangle near A1
  const a1 = parsed.find(p => p.row === 0 && p.col === 0);
  if (a1) {
    const mx = a1.col * STEP - BALL_R - 4;
    const my = a1.row * STEP - BALL_R - 4;
    const sz = 8;
    appendEl(svgEl, 'polygon', {
      points: `${mx},${my} ${mx + sz},${my} ${mx},${my + sz}`,
      fill: '#fff', stroke: '#334155', 'stroke-width': 1.2,
      class: 'pin1-marker',
    });
  }
}

// ── Legend ────────────────────────────────────────────────────────────────────
export function buildLegend(pins) {
  const seen = new Map();
  for (const p of pins) {
    const key = periKey(p);
    if (!seen.has(key)) seen.set(key, periColour(p));
  }
  return [...seen.entries()].map(([label, col]) => ({ label, col }));
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function appendEl(parent, tag, attrs) {
  const NS = 'http://www.w3.org/2000/svg';
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent.appendChild(el);
  return el;
}
