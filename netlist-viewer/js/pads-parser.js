// PADS PowerPCB ASCII netlist (.asc) parser
// + PADS Logic wirelist (.wir) parser

export function parseWirelist(text) {
  const lines = text.split(/\r?\n/);
  const result = {
    format: 'PADS Logic Wirelist',
    parts: new Map(),
    signals: new Map(),
    stats: { partCount: 0, signalCount: 0, connectionCount: 0, dnfCount: 0 }
  };

  const symPins = new Map();
  const symAttrs = new Map();
  const heteroMap = new Map();

  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('AS ')) {
      const rest = t.substring(3);
      const sp = rest.indexOf(' ');
      if (sp < 0) continue;
      const sym = rest.substring(0, sp);
      const kv = rest.substring(sp + 1);
      if (kv.startsWith('PINORDER=')) {
        symPins.set(sym, kv.substring(9).split(/\s+/));
      } else if (kv.startsWith('HETERO=')) {
        heteroMap.set(sym, kv.substring(7).split(','));
      } else if (kv.includes('=')) {
        const eq = kv.indexOf('=');
        if (!symAttrs.has(sym)) symAttrs.set(sym, {});
        symAttrs.get(sym)[kv.substring(0, eq)] = kv.substring(eq + 1);
      }
    }
    if (t.startsWith('V ')) result.format = `PADS Logic Wirelist v${t.substring(2)}`;
  }

  const refCounters = {};
  const heteroGroups = new Map();

  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith('I ')) continue;

    const rawAfterI = t.substring(2);
    const tokens = [];
    let pos = 0;
    while (pos < rawAfterI.length) {
      while (pos < rawAfterI.length && rawAfterI[pos] === ' ') pos++;
      if (pos >= rawAfterI.length) break;
      let end = pos;
      while (end < rawAfterI.length && rawAfterI[end] !== ' ') end++;
      tokens.push(rawAfterI.substring(pos, end));
      pos = end;
    }

    if (tokens.length < 3) continue;
    const instId = tokens[0];
    const sym = tokens[1];
    const pinNames = symPins.get(sym) || [];
    const pinCount = pinNames.length;

    const nets = [];
    let attrStart = 2 + pinCount;
    for (let i = 2; i < 2 + pinCount && i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('=') && tok.includes('`')) { attrStart = i; break; }
      nets.push(tok);
    }

    const attrStr = tokens.slice(attrStart).join(' ');
    const attrs = {};
    for (const chunk of attrStr.split('`')) {
      const c = chunk.trim();
      if (!c) continue;
      const eq = c.indexOf('=');
      if (eq > 0) attrs[c.substring(0, eq)] = c.substring(eq + 1);
    }

    const refdesTemplate = attrs.REFDES || '?';
    const prefix = refdesTemplate.replace(/\?$/, '');
    delete attrs.REFDES;

    const symShort = sym.includes(':') ? sym.split(':')[1] : sym;
    const hetParts = heteroMap.get(sym);
    const isHetero = hetParts && hetParts.length > 1;

    if (isHetero) {
      const mLine = lines.find(l => l.trim() === `M ${sym} ${instId}`);
      let groupKey = null;
      if (mLine) {
        const mIdx = lines.indexOf(mLine);
        for (let j = mIdx - 1; j >= 0; j--) {
          const prev = lines[j].trim();
          if (prev.startsWith('M ') && prev.endsWith(instId)) continue;
          if (prev.startsWith('M ')) {
            const prevId = prev.split(' ').pop();
            if (heteroGroups.has(prevId)) { groupKey = prevId; }
          }
          break;
        }
      }

      if (groupKey && heteroGroups.has(groupKey)) {
        const existingRefdes = heteroGroups.get(groupKey);
        const existingPart = result.parts.get(existingRefdes);
        if (existingPart) {
          for (let i = 0; i < nets.length && i < pinNames.length; i++) {
            if (nets[i] !== '?') existingPart.nets.push({ signal: nets[i], pin: pinNames[i] });
          }
          continue;
        }
      }
    }

    if (!refCounters[prefix]) refCounters[prefix] = 0;
    refCounters[prefix]++;
    const refdes = prefix + refCounters[prefix];

    if (isHetero) heteroGroups.set(instId, refdes);

    const footprint = attrs.PKG_TYPE || attrs.DEVICE || '';
    const sAttrs = symAttrs.get(sym) || {};
    const fitDnf = attrs['FIT/DNF'] || sAttrs['FIT/DNF'] || '';
    const value = attrs.VALUE || sAttrs.VALUE || '';

    const partNets = [];
    for (let i = 0; i < nets.length && i < pinNames.length; i++) {
      if (nets[i] !== '?') partNets.push({ signal: nets[i], pin: pinNames[i] });
    }

    const part = { refdes, partType: symShort, footprint, attrs: { ...attrs, Value: value }, nets: partNets };
    if (fitDnf) part.attrs['Fit/DNF'] = fitDnf;
    result.parts.set(refdes, part);
  }

  for (const part of result.parts.values()) {
    for (const n of part.nets) {
      if (!result.signals.has(n.signal)) {
        result.signals.set(n.signal, { name: n.signal, connections: [] });
      }
      result.signals.get(n.signal).connections.push({ refdes: part.refdes, pin: n.pin });
    }
  }

  result.stats.partCount = result.parts.size;
  result.stats.signalCount = result.signals.size;
  let totalConns = 0;
  for (const sig of result.signals.values()) totalConns += sig.connections.length;
  result.stats.connectionCount = totalConns;
  for (const p of result.parts.values()) {
    if (p.attrs['Fit/DNF'] === 'DNF') result.stats.dnfCount++;
  }

  return result;
}

export function parseAscNetlist(text) {
  const lines = text.split(/\r?\n/);
  const result = {
    format: '',
    parts: new Map(),
    signals: new Map(),
    stats: { partCount: 0, signalCount: 0, connectionCount: 0, dnfCount: 0 }
  };

  let section = null;
  let currentSignal = null;

  // --- Pass 1: parts + signals ---
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('!PADS-')) {
      result.format = trimmed.replace(/^!|!$/g, '');
      continue;
    }
    if (trimmed === '*PART*')       { section = 'part'; continue; }
    if (trimmed === '*CONNECTION*') { section = 'connection'; continue; }
    if (trimmed === '*MISC*')       { section = 'misc'; break; }
    if (trimmed === '*END*')        { section = null; continue; }

    if (section === 'part') {
      const at = trimmed.indexOf('@');
      const sp = trimmed.indexOf(' ');
      if (sp > 0 && at > sp) {
        const refdes = trimmed.substring(0, sp);
        const partType = trimmed.substring(sp + 1, at);
        const footprint = trimmed.substring(at + 1);
        result.parts.set(refdes, { refdes, partType, footprint, attrs: {}, nets: [] });
      }
    }

    if (section === 'connection') {
      if (trimmed.startsWith('*SIGNAL*')) {
        const name = trimmed.substring(8).trim();
        currentSignal = { name, connections: [], connSet: new Set() };
        result.signals.set(name, currentSignal);
        continue;
      }
      if (currentSignal) {
        const tokens = trimmed.split(/\s+/);
        for (const tok of tokens) {
          if (currentSignal.connSet.has(tok)) continue;
          const dot = tok.lastIndexOf('.');
          if (dot > 0) {
            currentSignal.connSet.add(tok);
            currentSignal.connections.push({ refdes: tok.substring(0, dot), pin: tok.substring(dot + 1) });
          }
        }
      }
    }
  }

  // --- Pass 2: attribute values in *MISC* ---
  const attrIdx = text.indexOf('ATTRIBUTE VALUES');
  if (attrIdx >= 0) {
    const attrText = text.substring(attrIdx);
    const attrLines = attrText.split(/\r?\n/);
    let braceLevel = 0;
    let currentPart = null;

    for (let i = 1; i < attrLines.length; i++) {
      const t = attrLines[i].trim();
      if (!t) continue;
      if (t === '*END*') break;

      if (t === '{') { braceLevel++; continue; }
      if (t === '}') {
        braceLevel--;
        if (braceLevel === 1) currentPart = null;
        if (braceLevel <= 0) break;
        continue;
      }

      if (braceLevel === 1 && t.startsWith('PART ')) {
        currentPart = t.substring(5).trim();
        continue;
      }

      if (braceLevel === 2 && currentPart) {
        const part = result.parts.get(currentPart);
        if (part) {
          const sp = t.indexOf(' ');
          if (sp > 0) {
            part.attrs[t.substring(0, sp)] = t.substring(sp + 1).trim();
          } else {
            part.attrs[t] = '';
          }
        }
      }
    }
  }

  // --- Build cross-references ---
  for (const [sigName, signal] of result.signals) {
    delete signal.connSet;
    for (const conn of signal.connections) {
      const part = result.parts.get(conn.refdes);
      if (part) {
        part.nets.push({ signal: sigName, pin: conn.pin });
      }
    }
  }

  // --- Stats ---
  result.stats.partCount = result.parts.size;
  result.stats.signalCount = result.signals.size;
  let totalConns = 0;
  for (const sig of result.signals.values()) totalConns += sig.connections.length;
  result.stats.connectionCount = totalConns;
  for (const p of result.parts.values()) {
    if (p.attrs['Fit/DNF'] === 'DNF') result.stats.dnfCount++;
  }

  return result;
}

export function diffNetlists(a, b) {
  const diff = {
    parts:   { added: [], removed: [], changed: [] },
    signals: { added: [], removed: [], changed: [] }
  };

  for (const [ref, part] of b.parts) {
    if (!a.parts.has(ref)) { diff.parts.added.push(part); continue; }
    const old = a.parts.get(ref);
    const changes = [];
    if (old.partType !== part.partType)   changes.push({ field: 'Part Type', from: old.partType, to: part.partType });
    if (old.footprint !== part.footprint) changes.push({ field: 'Footprint', from: old.footprint, to: part.footprint });
    for (const key of new Set([...Object.keys(old.attrs), ...Object.keys(part.attrs)])) {
      if ((old.attrs[key] || '') !== (part.attrs[key] || '')) {
        changes.push({ field: key, from: old.attrs[key] || '', to: part.attrs[key] || '' });
      }
    }
    if (changes.length) diff.parts.changed.push({ refdes: ref, old, new: part, changes });
  }
  for (const [ref, part] of a.parts) {
    if (!b.parts.has(ref)) diff.parts.removed.push(part);
  }

  for (const [name, sig] of b.signals) {
    if (!a.signals.has(name)) { diff.signals.added.push(sig); continue; }
    const oldSig = a.signals.get(name);
    const oldSet = new Set(oldSig.connections.map(c => `${c.refdes}.${c.pin}`));
    const newSet = new Set(sig.connections.map(c => `${c.refdes}.${c.pin}`));
    const addedConns = [...newSet].filter(c => !oldSet.has(c));
    const removedConns = [...oldSet].filter(c => !newSet.has(c));
    if (addedConns.length || removedConns.length) {
      diff.signals.changed.push({ name, old: oldSig, new: sig, addedConns, removedConns });
    }
  }
  for (const [name, sig] of a.signals) {
    if (!b.signals.has(name)) diff.signals.removed.push(sig);
  }

  return diff;
}

export function exportBomCsv(parts) {
  const rows = [['#', 'Ref Des', 'Value', 'Part Type', 'Package', 'Tolerance', 'Fit/DNF', 'Nets'].join(',')];
  let i = 1;
  for (const p of parts) {
    const val = v => `"${(v || '').replace(/"/g, '""')}"`;
    rows.push([
      i++,
      val(p.refdes),
      val(p.attrs.Value || ''),
      val(p.partType),
      val(p.attrs.PKG_TYPE || p.footprint),
      val(p.attrs.Tolerance || ''),
      val(p.attrs['Fit/DNF'] || ''),
      p.nets.length
    ].join(','));
  }
  return rows.join('\r\n');
}
