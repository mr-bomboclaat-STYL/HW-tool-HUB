/**
 * .mex diff and pin conflict detection.
 */

/**
 * Compare two pin lists by pinNum. Returns array of diff entries.
 * Each entry: { pinNum, status: 'changed'|'added'|'removed', fields: [{key, old, new}], oldPin, newPin }
 */
export function diffPins(oldPins, newPins) {
  const oldMap = new Map();
  for (const p of oldPins) if (p.pinNum) oldMap.set(p.pinNum, p);
  const newMap = new Map();
  for (const p of newPins) if (p.pinNum) newMap.set(p.pinNum, p);

  const COMPARE = ['mux', 'label', 'peripheral', 'signal', 'function', 'direction'];
  const results = [];

  // Changed or removed
  for (const [num, oldP] of oldMap) {
    const newP = newMap.get(num);
    if (!newP) {
      results.push({ pinNum: num, status: 'removed', fields: [], oldPin: oldP, newPin: null });
      continue;
    }
    const fields = [];
    for (const k of COMPARE) {
      const ov = oldP[k] || '', nv = newP[k] || '';
      if (ov !== nv) fields.push({ key: k, old: ov, new: nv });
    }
    if (fields.length) results.push({ pinNum: num, status: 'changed', fields, oldPin: oldP, newPin: newP });
  }

  // Added
  for (const [num, newP] of newMap) {
    if (!oldMap.has(num)) results.push({ pinNum: num, status: 'added', fields: [], oldPin: null, newPin: newP });
  }

  return results;
}

/**
 * Detect pin conflicts: same pinNum claimed by multiple function groups.
 * Returns array of { pinNum, functions: [funcName, ...] }
 */
export function detectConflicts(allPins) {
  const map = new Map();
  for (const p of allPins) {
    if (!p.pinNum || p.function === 'Unassigned') continue;
    if (!map.has(p.pinNum)) map.set(p.pinNum, new Set());
    map.get(p.pinNum).add(p.function);
  }
  const conflicts = [];
  for (const [pinNum, fns] of map) {
    if (fns.size > 1) conflicts.push({ pinNum, functions: [...fns] });
  }
  return conflicts;
}
