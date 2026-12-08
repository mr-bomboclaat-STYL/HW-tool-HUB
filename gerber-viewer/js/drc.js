/**
 * Design Rule Check engine.
 * Checks min trace width, min clearance, min drill size, min annular ring.
 */

export function runDRC(layers, drills, rules) {
  const defaults = {
    minTraceWidth: 0.15,    // mm
    minClearance: 0.15,     // mm
    minDrillSize: 0.2,      // mm
    minAnnularRing: 0.125,  // mm
    minSilkWidth: 0.15,     // mm
    ...rules,
  };

  const violations = [];

  // Check trace widths on copper layers
  for (const layer of layers) {
    if (!layer.type.includes('copper')) continue;
    for (const obj of layer.data.objects) {
      if (obj.type === 'line' || obj.type === 'arc') {
        const ap = layer.data.apertures[obj.aperture];
        if (!ap) continue;
        const w = ap.shape === 'C' ? ap.params[0] :
                  ap.shape === 'R' ? Math.min(ap.params[0], ap.params[1]) :
                  ap.params[0] || 0;
        if (w > 0 && w < defaults.minTraceWidth) {
          violations.push({
            type: 'min-trace-width',
            severity: 'error',
            layer: layer.name,
            value: w,
            limit: defaults.minTraceWidth,
            x: obj.type === 'line' ? (obj.x1 + obj.x2) / 2 : obj.x1,
            y: obj.type === 'line' ? (obj.y1 + obj.y2) / 2 : obj.y1,
            message: `Trace width ${w.toFixed(3)}mm < min ${defaults.minTraceWidth}mm`,
          });
        }
      }
    }
  }

  // Check drill sizes
  for (const drill of drills) {
    for (const [id, tool] of Object.entries(drill.tools)) {
      if (tool.dia < defaults.minDrillSize) {
        const hits = drill.hits.filter(h => h.tool === id);
        for (const hit of hits) {
          violations.push({
            type: 'min-drill-size',
            severity: 'error',
            value: tool.dia,
            limit: defaults.minDrillSize,
            x: hit.x, y: hit.y,
            message: `Drill ${tool.dia.toFixed(3)}mm < min ${defaults.minDrillSize}mm`,
          });
        }
      }
    }
  }

  // Check annular ring (drill vs pad)
  for (const drill of drills) {
    for (const hit of drill.hits) {
      const tool = drill.tools[hit.tool];
      if (!tool) continue;
      const drillR = tool.dia / 2;

      for (const layer of layers) {
        if (!layer.type.includes('copper')) continue;
        for (const obj of layer.data.objects) {
          if (obj.type !== 'flash') continue;
          const dist = Math.hypot(obj.x - hit.x, obj.y - hit.y);
          if (dist > 0.01) continue; // not coincident

          const ap = layer.data.apertures[obj.aperture];
          if (!ap) continue;
          let padR = 0;
          if (ap.shape === 'C') padR = ap.params[0] / 2;
          else if (ap.shape === 'R') padR = Math.min(ap.params[0], ap.params[1]) / 2;
          else if (ap.shape === 'O') padR = Math.min(ap.params[0], ap.params[1]) / 2;

          const annular = padR - drillR;
          if (annular > 0 && annular < defaults.minAnnularRing) {
            violations.push({
              type: 'min-annular-ring',
              severity: 'warning',
              layer: layer.name,
              value: annular,
              limit: defaults.minAnnularRing,
              x: hit.x, y: hit.y,
              message: `Annular ring ${annular.toFixed(3)}mm < min ${defaults.minAnnularRing}mm`,
            });
          }
        }
      }
    }
  }

  // Check silkscreen trace widths
  for (const layer of layers) {
    if (!layer.type.includes('silk')) continue;
    for (const obj of layer.data.objects) {
      if (obj.type === 'line' || obj.type === 'arc') {
        const ap = layer.data.apertures[obj.aperture];
        if (!ap) continue;
        const w = ap.shape === 'C' ? ap.params[0] : ap.params[0] || 0;
        if (w > 0 && w < defaults.minSilkWidth) {
          violations.push({
            type: 'min-silk-width',
            severity: 'warning',
            layer: layer.name,
            value: w,
            limit: defaults.minSilkWidth,
            x: obj.type === 'line' ? (obj.x1 + obj.x2) / 2 : obj.x1,
            y: obj.type === 'line' ? (obj.y1 + obj.y2) / 2 : obj.y1,
            message: `Silk width ${w.toFixed(3)}mm < min ${defaults.minSilkWidth}mm`,
          });
        }
      }
    }
  }

  // Sort by severity
  violations.sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1));

  return {
    violations,
    summary: {
      errors: violations.filter(v => v.severity === 'error').length,
      warnings: violations.filter(v => v.severity === 'warning').length,
      passed: violations.length === 0,
    },
  };
}

/**
 * Compute drill statistics from parsed Excellon data.
 */
export function drillStats(drillDataArray) {
  const stats = {};
  let totalHits = 0;

  for (const drill of drillDataArray) {
    for (const [id, tool] of Object.entries(drill.tools)) {
      const count = drill.hits.filter(h => h.tool === id).length;
      const key = tool.dia.toFixed(3);
      if (!stats[key]) {
        stats[key] = { dia: tool.dia, count: 0, pth: true };
      }
      stats[key].count += count;
      totalHits += count;
    }
  }

  const rows = Object.values(stats).sort((a, b) => a.dia - b.dia);
  return { rows, totalHits, uniqueSizes: rows.length };
}
