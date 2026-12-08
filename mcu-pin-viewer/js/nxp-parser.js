/**
 * NXP MCUXpresso Config Tools (.mex) parser.
 * Supports schema v19 (namespace-based, <configuration> root, <pin_label> + <function>/<pin>)
 * and older formats (<function>/<pin> only, no namespaces).
 * Also handles exported CSV and XLSX pin tables.
 */

/** Strip XML namespace declarations so DOMParser produces unqualified tag names. */
function stripNamespaces(xmlText) {
  return xmlText
    .replace(/\s+xmlns(?::\w+)?="[^"]*"/g, '')
    .replace(/\s+xsi:\w+="[^"]*"/g, '');
}

/** Build a clean mux string from peripheral + signal attributes. */
function buildMux(peripheral, signal) {
  if (!peripheral) return '';
  if (!signal) return peripheral;
  const cleanSig = signal.replace(/,\s*/g, '').replace(/\s+/g, '');
  return `${peripheral}_${cleanSig}`;
}

/** @param {string} xmlText @returns {object} */
export function parseMex(xmlText) {
  const stripped = stripNamespaces(xmlText);
  const parser = new DOMParser();
  const doc = parser.parseFromString(stripped, 'application/xml');

  const parseErr = doc.querySelector('parsererror');
  if (parseErr) throw new Error('XML parse error: ' + parseErr.textContent.slice(0, 200));

  const result = {
    platform: 'nxp',
    device: null,
    package: null,
    pinCount: null,
    functions: {},
    allPins: [],
    xmlDoc: doc,
    rawXml: xmlText,
  };

  // ── Device / package ────────────────────────────────────────────────
  // Schema v19: <common><processor>MCXN547</processor><package>MCXN547VDF</package></common>
  const procEl = doc.querySelector('common > processor');
  if (procEl) {
    result.device = procEl.textContent?.trim() || procEl.getAttribute('name') || null;
  }
  const pkgEl = doc.querySelector('common > package');
  if (pkgEl) {
    result.package = pkgEl.textContent?.trim() || pkgEl.getAttribute('name') || null;
  }

  // Fallback for older formats
  if (!result.device) {
    const NON_DEVICE = new Set(['pins', 'tools', 'clocks', 'peripherals', 'default', '']);
    const candidates = [
      () => { const el = doc.querySelector('processor'); return el && (el.getAttribute('name') || el.getAttribute('id') || el.textContent?.trim()); },
      () => { const el = doc.querySelector('mcu'); return el && (el.getAttribute('name') || el.textContent?.trim()); },
      () => { const el = doc.querySelector('processor_version'); return el && (el.getAttribute('id') || el.getAttribute('name')); },
      () => { const el = doc.querySelector('[processor]'); return el && el.getAttribute('processor'); },
      () => {
        const root = doc.documentElement;
        const name = root.getAttribute('name');
        if (name && !NON_DEVICE.has(name.toLowerCase()) && name.length > 3) return name;
        return null;
      },
    ];
    for (const fn of candidates) {
      const v = fn();
      if (v && v.length > 2 && !NON_DEVICE.has(v.toLowerCase())) { result.device = v; break; }
    }
  }

  if (!result.package) {
    const pkgCandidates = [
      () => { const el = doc.querySelector('package'); return el && (el.getAttribute('name') || el.textContent?.trim()); },
      () => { const el = doc.querySelector('[package]'); return el && el.getAttribute('package'); },
      () => { const el = doc.querySelector('[pkg]'); return el && el.getAttribute('pkg'); },
    ];
    for (const fn of pkgCandidates) {
      const v = fn();
      if (v && v.length > 1) { result.package = v; break; }
    }
  }

  // ── Pin labels lookup (schema v19) ──────────────────────────────────
  // <pins_profile><pin_labels><pin_label pin_num="C8" pin_signal="..." label="..." identifier="..."/>
  const labelMap = new Map();
  for (const plEl of doc.querySelectorAll('pin_label')) {
    const pinNum = plEl.getAttribute('pin_num') || '';
    if (!pinNum) continue;
    labelMap.set(pinNum, {
      pinSignal:  plEl.getAttribute('pin_signal') || '',
      label:      plEl.getAttribute('label') || '',
      identifier: plEl.getAttribute('identifier') || '',
    });
  }

  // ── Pin functions ───────────────────────────────────────────────────
  // Schema v19: <functions_list><function name="BOARD_InitPins"><pins><pin .../>
  // Older:      <function name="..."><pin .../>
  const assignedPinNums = new Set();

  const funcElements = doc.querySelectorAll('function');
  for (const funcEl of funcElements) {
    const funcName = funcEl.getAttribute('name') || 'default';
    const pins = [];

    for (const pinEl of funcEl.querySelectorAll('pin')) {
      const p = extractPin(pinEl, funcName, labelMap);
      if (p.pinNum || p.pinSignal) {
        pins.push(p);
        if (p.pinNum) assignedPinNums.add(p.pinNum);
      }
    }

    if (pins.length) {
      // Deduplicate within function — merge alternate mux
      const funcSeen = new Map();
      for (const p of pins) {
        if (!p.pinNum) continue;
        if (funcSeen.has(p.pinNum)) {
          const first = funcSeen.get(p.pinNum);
          if (!first.altMux) first.altMux = [];
          if (p.mux && p.mux !== first.mux) first.altMux.push(p.mux);
        } else {
          funcSeen.set(p.pinNum, p);
        }
      }
      result.functions[funcName] = [...funcSeen.values()];
    }
  }

  // Fallback: pins directly under <pins> (not inside <function>)
  if (!Object.keys(result.functions).length) {
    const topPins = [];
    for (const pinEl of doc.querySelectorAll('pins > pin')) {
      const p = extractPin(pinEl, 'default', labelMap);
      if (p.pinNum || p.pinSignal) {
        topPins.push(p);
        if (p.pinNum) assignedPinNums.add(p.pinNum);
      }
    }
    if (topPins.length) result.functions['default'] = topPins;
  }

  // ── Unassigned pins from pin_labels ─────────────────────────────────
  if (labelMap.size) {
    const unassigned = [];
    for (const [pinNum, info] of labelMap) {
      if (assignedPinNums.has(pinNum)) continue;
      const pinSignalFirst = info.pinSignal.split('/')[0] || '';
      unassigned.push({
        pinNum,
        pinSignal: info.pinSignal,
        peripheral: '',
        signal: '',
        mux: pinSignalFirst,
        label: info.identifier || info.label || '',
        direction: '',
        function: 'Unassigned',
        _el: null,
      });
    }
    if (unassigned.length) result.functions['Unassigned'] = unassigned;
  }

  // Deduplicate by pinNum — merge alternate mux into altMux array
  const raw = Object.values(result.functions).flat();
  const seen = new Map();
  for (const p of raw) {
    if (!p.pinNum) { continue; }
    if (seen.has(p.pinNum)) {
      const first = seen.get(p.pinNum);
      if (!first.altMux) first.altMux = [];
      if (p.mux && p.mux !== first.mux) first.altMux.push(p.mux);
    } else {
      seen.set(p.pinNum, p);
    }
  }
  result.allPins = [...seen.values()];
  result.pinCount = result.allPins.length;
  return result;
}

function extractPin(pinEl, funcName, labelMap) {
  const get = (attr) => pinEl.getAttribute(attr) || '';
  const pinNum    = get('pin_num') || get('number') || get('num') || get('index');
  const pinSignal = get('pin_signal') || get('pinSignal') || get('signal_name');
  const peripheral = get('peripheral') || get('ip') || get('module');
  const signal    = get('signal');
  const direction = get('direction') || get('dir') || '';

  // Build mux from peripheral + signal, cleaning commas/spaces
  let mux = buildMux(peripheral, signal);
  if (!mux && pinSignal) mux = pinSignal.split('/')[0];

  // Merge label from pin_labels map if available
  let label = get('label') || get('net') || get('name');
  const labelInfo = labelMap?.get(pinNum);
  if (labelInfo) {
    if (!label) label = labelInfo.identifier || labelInfo.label || '';
    else if (labelInfo.identifier && !label) label = labelInfo.identifier;
  }

  return { pinNum, pinSignal, peripheral, signal: signal || '', mux, label, direction, function: funcName, _el: pinEl };
}

/** Re-serialize the XML doc to string (after edits). */
export function serializeMex(xmlDoc) {
  return new XMLSerializer().serializeToString(xmlDoc);
}

/** Update a pin's label and mux in the XML doc in-place. */
export function updatePinInXml(pin, newLabel, newMux) {
  const el = pin._el;
  if (!el) return;
  if (newLabel !== undefined) el.setAttribute('label', newLabel);
  if (newMux !== undefined) {
    const parts = newMux.split('_');
    if (parts.length >= 2) {
      el.setAttribute('peripheral', parts[0]);
      el.setAttribute('signal', parts.slice(1).join('_'));
    }
    const ps = el.getAttribute('pin_signal');
    if (ps) {
      const tokens = ps.split('/');
      tokens[0] = newMux;
      el.setAttribute('pin_signal', tokens.join('/'));
    }
  }
  if (newLabel !== undefined) pin.label = newLabel;
  if (newMux !== undefined) {
    pin.mux = newMux;
    const parts = newMux.split('_');
    if (parts.length >= 2) {
      pin.peripheral = parts[0];
      pin.signal = parts.slice(1).join('_');
    }
  }
}

// ── CSV / XLSX helpers ───────────────────────────────────────────────

const COL_ALIASES = {
  pinNum:     ['pin', 'pin #', 'pin_num', 'pin number', 'ball', 'pad', 'pin no', 'number'],
  mux:        ['signal', 'mux', 'function', 'pin_signal', 'alternate', 'pin function', 'mode'],
  peripheral: ['peripheral', 'ip', 'module', 'interface'],
  label:      ['label', 'net', 'name', 'net name', 'description', 'user label'],
  direction:  ['direction', 'dir', 'i/o', 'io'],
};

function detectCols(headers) {
  const h = headers.map(x => String(x ?? '').toLowerCase().trim());
  const map = {};
  for (const [key, aliases] of Object.entries(COL_ALIASES)) {
    const idx = h.findIndex(col => aliases.includes(col));
    if (idx !== -1) map[key] = idx;
  }
  return map;
}

export function parseCsvText(text) {
  const rows = text.split(/\r?\n/).map(r => r.split(',').map(c => c.replace(/^"|"$/g, '').trim()));
  if (rows.length < 2) throw new Error('CSV is empty or has only headers');
  const cols = detectCols(rows[0]);
  const pins = rows.slice(1).filter(r => r.some(c => c)).map(r => {
    const g = (k) => cols[k] !== undefined ? (r[cols[k]] ?? '') : '';
    const mux = g('mux');
    return { pinNum: g('pinNum'), pinSignal: mux, peripheral: g('peripheral'), signal: mux,
             mux, label: g('label'), direction: g('direction'), function: 'CSV_Import', _el: null };
  });
  return { platform: 'nxp', device: null, package: null, pinCount: pins.length,
           functions: { CSV_Import: pins }, allPins: pins };
}

export async function parseXlsxBuffer(buffer) {
  if (typeof XLSX !== 'undefined') {
    const wb = XLSX.read(buffer, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const data = XLSX.utils.sheet_to_json(ws, { header: 1 });
    if (data.length < 2) throw new Error('Empty spreadsheet');
    const cols = detectCols(data[0]);
    const pins = data.slice(1).filter(r => r.some(c => c != null && c !== '')).map(r => {
      const g = (k) => cols[k] !== undefined ? String(r[cols[k]] ?? '') : '';
      const mux = g('mux');
      return { pinNum: g('pinNum'), pinSignal: mux, peripheral: g('peripheral'), signal: mux,
               mux, label: g('label'), direction: g('direction'), function: 'XLSX_Import', _el: null };
    });
    return { platform: 'nxp', device: null, package: null, pinCount: pins.length,
             functions: { XLSX_Import: pins }, allPins: pins };
  }
  throw new Error('XLSX support requires SheetJS. Please export your pin table as CSV instead.');
}
