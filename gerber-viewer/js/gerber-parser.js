/**
 * Gerber RS-274X / X2 parser — pure JS, no dependencies.
 * Parses aperture definitions, D-codes, interpolation, regions, step-repeat.
 * Returns a structured layer object ready for Canvas rendering.
 */
export function parseGerber(text) {
  const layer = {
    format: { x: [2, 4], y: [2, 4] },
    unit: 'mm',
    polarity: 'dark',
    apertures: {},
    objects: [],
    bounds: { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
    attributes: {},
  };

  let x = 0, y = 0;
  let currentAp = null;
  let interpMode = 1; // 1=linear, 2=CW, 3=CCW
  let regionMode = false;
  let regionPoly = null;
  let quadMode = 'single'; // single or multi
  let polarityStack = ['dark'];

  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split(/\*|\n/).map(l => l.trim()).filter(Boolean);

  // Pre-scan for units embedded in FS line (Cadence: %FSLAX55Y55*MOIN*%)
  for (const l of lines) {
    if (l === 'MOIN' || l === 'MOMM') {
      layer.unit = l === 'MOIN' ? 'inch' : 'mm';
    }
  }

  function coord(s, fmt) {
    if (!s) return null;
    const neg = s[0] === '-';
    const digits = neg ? s.slice(1) : s;
    const intLen = fmt[0];
    const decLen = fmt[1];
    const padded = digits.padStart(intLen + decLen, '0');
    const val = parseInt(padded, 10) / Math.pow(10, decLen);
    return neg ? -val : val;
  }

  function parseCoord(block) {
    const xm = block.match(/X(-?\d+)/);
    const ym = block.match(/Y(-?\d+)/);
    const im = block.match(/I(-?\d+)/);
    const jm = block.match(/J(-?\d+)/);
    return {
      x: xm ? coord(xm[1], layer.format.x) : null,
      y: ym ? coord(ym[1], layer.format.y) : null,
      i: im ? coord(im[1], layer.format.x) : null,
      j: jm ? coord(jm[1], layer.format.y) : null,
    };
  }

  function updateBounds(px, py, r = 0) {
    layer.bounds.minX = Math.min(layer.bounds.minX, px - r);
    layer.bounds.minY = Math.min(layer.bounds.minY, py - r);
    layer.bounds.maxX = Math.max(layer.bounds.maxX, px + r);
    layer.bounds.maxY = Math.max(layer.bounds.maxY, py + r);
  }

  function apRadius(ap) {
    if (!ap) return 0;
    if (ap.shape === 'C') return ap.params[0] / 2;
    if (ap.shape === 'R') return Math.max(ap.params[0], ap.params[1]) / 2;
    if (ap.shape === 'O') return Math.max(ap.params[0], ap.params[1]) / 2;
    if (ap.shape === 'P') return ap.params[0] / 2;
    return 0;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Format specification
    if (line.startsWith('%FS')) {
      const m = line.match(/%FS([LT])([AI])X(\d)(\d)Y(\d)(\d)/);
      if (m) {
        layer.format.x = [parseInt(m[3]), parseInt(m[4])];
        layer.format.y = [parseInt(m[5]), parseInt(m[6])];
      }
      continue;
    }

    // Units
    if (line.startsWith('%MO')) {
      layer.unit = line.includes('MM') ? 'mm' : 'inch';
      continue;
    }

    // Image polarity
    if (line.startsWith('%IP')) {
      layer.polarity = line.includes('POS') ? 'dark' : 'clear';
      continue;
    }

    // Level polarity
    if (line.startsWith('%LP')) {
      const pol = line[3] === 'D' ? 'dark' : 'clear';
      polarityStack[polarityStack.length - 1] = pol;
      continue;
    }

    // Aperture definition: %ADD<code><shape>,<params>%
    if (line.startsWith('%ADD') || line.startsWith('%AD')) {
      const m = line.match(/%ADD?(\d+)([CROP])(?:,([^%]*))?/);
      if (m) {
        const code = m[1];
        const shape = m[2];
        const params = m[3] ? m[3].split(/[Xx,]/).map(Number) : [];
        layer.apertures[code] = { shape, params };
      }
      // Aperture macro reference
      const mm = line.match(/%ADD?(\d+)([A-Za-z_]\w*)(?:,([^%]*))?/);
      if (mm && !m) {
        const code = mm[1];
        const macroName = mm[2];
        const params = mm[3] ? mm[3].split(/[Xx,]/).map(Number) : [];
        layer.apertures[code] = { shape: 'macro', name: macroName, params };
      }
      continue;
    }

    // X2 attributes
    if (line.startsWith('%TF.') || line.startsWith('%TA.') || line.startsWith('%TO.') || line.startsWith('%TD')) {
      const m = line.match(/%T([FAO])\.([^,*%]+)(?:,([^%]*))?/);
      if (m) {
        layer.attributes[m[2]] = m[3] || true;
      }
      continue;
    }

    // Step & repeat — simplified: just note it
    if (line.startsWith('%SR')) continue;

    // Skip other extended commands
    if (line.startsWith('%')) continue;

    // Operation codes
    const dcode = line.match(/D(\d+)$/);
    const gcode = line.match(/^G(\d+)/);

    // G-codes
    if (gcode) {
      const g = parseInt(gcode[1]);
      if (g === 1) interpMode = 1;
      else if (g === 2) interpMode = 2;
      else if (g === 3) interpMode = 3;
      else if (g === 36) {
        regionMode = true;
        regionPoly = [];
        continue;
      }
      else if (g === 37) {
        if (regionPoly && regionPoly.length > 1) {
          layer.objects.push({
            type: 'region',
            polarity: polarityStack[polarityStack.length - 1],
            points: regionPoly,
          });
          for (const p of regionPoly) updateBounds(p.x, p.y);
        }
        regionMode = false;
        regionPoly = null;
        continue;
      }
      else if (g === 74) { quadMode = 'single'; continue; }
      else if (g === 75) { quadMode = 'multi'; continue; }
      else if (g === 4) continue; // comment
    }

    // D-code select aperture
    if (dcode && parseInt(dcode[1]) >= 10 && !line.match(/[XY]/)) {
      currentAp = dcode[1];
      continue;
    }

    // D01 = interpolate (draw), D02 = move, D03 = flash
    const c = parseCoord(line);
    const op = line.match(/D0?([123])(?:\s*$|\*)/);
    const opCode = op ? parseInt(op[1]) : (dcode ? parseInt(dcode[1]) : null);

    if (opCode === null && c.x === null && c.y === null) continue;

    const nx = c.x !== null ? c.x : x;
    const ny = c.y !== null ? c.y : y;

    if (opCode === 2 || opCode === null) {
      // Move
      x = nx; y = ny;
      if (regionMode && regionPoly) {
        if (regionPoly.length === 0) regionPoly.push({ x, y });
      }
      continue;
    }

    if (opCode === 1) {
      // Draw / interpolate
      if (regionMode && regionPoly) {
        if (regionPoly.length === 0) regionPoly.push({ x, y });
        if (interpMode === 1) {
          regionPoly.push({ x: nx, y: ny });
        } else {
          regionPoly.push({ x: nx, y: ny, arc: true, cx: x + (c.i || 0), cy: y + (c.j || 0), cw: interpMode === 2 });
        }
      } else {
        const ap = layer.apertures[currentAp];
        const r = apRadius(ap);
        if (interpMode === 1) {
          layer.objects.push({
            type: 'line',
            x1: x, y1: y, x2: nx, y2: ny,
            aperture: currentAp,
            polarity: polarityStack[polarityStack.length - 1],
          });
          updateBounds(x, y, r);
          updateBounds(nx, ny, r);
        } else {
          layer.objects.push({
            type: 'arc',
            x1: x, y1: y, x2: nx, y2: ny,
            cx: x + (c.i || 0), cy: y + (c.j || 0),
            cw: interpMode === 2,
            aperture: currentAp,
            polarity: polarityStack[polarityStack.length - 1],
          });
          const acx = x + (c.i || 0), acy = y + (c.j || 0);
          const ar = Math.hypot(x - acx, y - acy) + r;
          updateBounds(acx, acy, ar);
        }
      }
      x = nx; y = ny;
      continue;
    }

    if (opCode === 3) {
      // Flash
      layer.objects.push({
        type: 'flash',
        x: nx, y: ny,
        aperture: currentAp,
        polarity: polarityStack[polarityStack.length - 1],
      });
      const ap = layer.apertures[currentAp];
      const r = apRadius(ap);
      updateBounds(nx, ny, r);
      x = nx; y = ny;
      continue;
    }
  }

  // Finalize bounds
  if (!isFinite(layer.bounds.minX)) {
    layer.bounds = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  }

  return layer;
}

/**
 * Excellon drill file parser.
 * Returns { tools: { id: { dia } }, hits: [{ tool, x, y }], unit, bounds }
 */
export function parseExcellon(text) {
  const result = {
    tools: {},
    hits: [],
    unit: 'mm',
    format: { x: [2, 4], y: [2, 4] },
    bounds: { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  };

  let currentTool = null;
  let inHeader = true;
  let mode = 'abs';

  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);

  for (const line of lines) {
    if (line === '%' || line === 'M95') { inHeader = false; continue; }
    if (line === 'M30') break;
    if (line === 'G90') { mode = 'abs'; continue; }
    if (line === 'G05' || line === 'G85') continue;
    // M00 = tool separator in Cadence Allegro — advance to next tool
    if (line === 'M00') {
      if (currentTool) {
        currentTool = String(parseInt(currentTool) + 1);
      }
      continue;
    }
    // Skip router/mill G-codes
    if (/^G0[01]/.test(line) || /^M1[5-9]/.test(line) || /^G40/.test(line) || /^F\d/.test(line)) {
      // G00/G01 router move/cut — parse coordinates from G01 lines
      if (line.startsWith('G01')) {
        const rm = line.match(/X(-?[\d.]+)Y(-?[\d.]+)/);
        if (rm && currentTool) {
          let hx = parseFloat(rm[1]);
          let hy = parseFloat(rm[2]);
          if (!rm[1].includes('.')) hx = hx / Math.pow(10, result.format.x[1]);
          if (!rm[2].includes('.')) hy = hy / Math.pow(10, result.format.y[1]);
          result.hits.push({ tool: currentTool, x: hx, y: hy, type: 'route' });
          const r = result.tools[currentTool] ? result.tools[currentTool].dia / 2 : 0.15;
          result.bounds.minX = Math.min(result.bounds.minX, hx - r);
          result.bounds.minY = Math.min(result.bounds.minY, hy - r);
          result.bounds.maxX = Math.max(result.bounds.maxX, hx + r);
          result.bounds.maxY = Math.max(result.bounds.maxY, hy + r);
        }
      }
      continue;
    }

    // Unit
    if (line.startsWith('METRIC') || line.includes('METRIC')) { result.unit = 'mm'; result.format = { x: [3, 3], y: [3, 3] }; continue; }
    if (line.startsWith('INCH') || line.includes('INCH')) { result.unit = 'inch'; result.format = { x: [2, 5], y: [2, 5] }; continue; }

    // Format
    const fmtM = line.match(/FMAT,(\d)/);
    if (fmtM) continue;

    // Tool definition: T01C0.300 or T1C0.3
    const toolDef = line.match(/^T(\d+)C([\d.]+)/);
    if (toolDef) {
      result.tools[toolDef[1]] = { dia: parseFloat(toolDef[2]) };
      continue;
    }

    // Cadence Allegro comment-based tool defs: ;   Holesize 1. = 8.000000 ... MILS
    const holeDef = line.match(/;\s*Holesize\s+(\d+)\.\s*=\s*([\d.]+)\s.*?(MILS|MM|INCH)/i);
    if (holeDef) {
      let dia = parseFloat(holeDef[2]);
      const unit = holeDef[3].toUpperCase();
      if (unit === 'MILS') dia = dia / 1000; // mils to inches
      else if (unit === 'MM') dia = dia * 0.0393701; // mm to inches (file is INCH)
      result.tools[holeDef[1]] = { dia };
      continue;
    }

    // Tool select: T01 or T1
    const toolSel = line.match(/^T(\d+)$/);
    if (toolSel) { currentTool = toolSel[1]; continue; }

    // Coordinate: X123456Y654321
    const hitM = line.match(/^X(-?[\d.]+)Y(-?[\d.]+)/);
    if (hitM) {
      // If no tool selected, use tool 1
      const tool = currentTool || '1';
      let hx = parseFloat(hitM[1]);
      let hy = parseFloat(hitM[2]);
      // If no decimal points, apply format
      if (!hitM[1].includes('.')) {
        hx = hx / Math.pow(10, result.format.x[1]);
      }
      if (!hitM[2].includes('.')) {
        hy = hy / Math.pow(10, result.format.y[1]);
      }
      result.hits.push({ tool, x: hx, y: hy });
      const r = result.tools[tool] ? result.tools[tool].dia / 2 : 0.15;
      result.bounds.minX = Math.min(result.bounds.minX, hx - r);
      result.bounds.minY = Math.min(result.bounds.minY, hy - r);
      result.bounds.maxX = Math.max(result.bounds.maxX, hx + r);
      result.bounds.maxY = Math.max(result.bounds.maxY, hy + r);
      continue;
    }
  }

  if (!isFinite(result.bounds.minX)) {
    result.bounds = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  }

  return result;
}
