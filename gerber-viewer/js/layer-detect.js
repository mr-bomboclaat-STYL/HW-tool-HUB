/**
 * Auto-detect layer type from filename and X2 attributes.
 * Returns one of: top-copper, bottom-copper, top-mask, bottom-mask,
 * top-silk, bottom-silk, top-paste, bottom-paste, outline, inner1..N, drill, unknown
 */

const PATTERNS = [
  // KiCad patterns
  { re: /[-_.]F[._]Cu|[-_]front[-_.]copper|\.gtl$/i,  type: 'top-copper' },
  { re: /[-_.]B[._]Cu|[-_]back[-_.]copper|\.gbl$/i,   type: 'bottom-copper' },
  { re: /[-_.]F[._]Mask|[-_]front[-_.]mask|\.gts$/i,  type: 'top-mask' },
  { re: /[-_.]B[._]Mask|[-_]back[-_.]mask|\.gbs$/i,   type: 'bottom-mask' },
  { re: /[-_.]F[._]Silk|[-_]front[-_.]silk|\.gto$/i,  type: 'top-silk' },
  { re: /[-_.]B[._]Silk|[-_]back[-_.]silk|\.gbo$/i,   type: 'bottom-silk' },
  { re: /[-_.]F[._]Paste|[-_]front[-_.]paste|\.gtp$/i,type: 'top-paste' },
  { re: /[-_.]B[._]Paste|[-_]back[-_.]paste|\.gbp$/i, type: 'bottom-paste' },
  { re: /[-_.]Edge[._]Cuts|[-_]outline|\.gko|\.gm1$/i,type: 'outline' },

  // Altium patterns
  { re: /\.GTL$/,                type: 'top-copper' },
  { re: /\.GBL$/,                type: 'bottom-copper' },
  { re: /\.GTS$/,                type: 'top-mask' },
  { re: /\.GBS$/,                type: 'bottom-mask' },
  { re: /\.GTO$/,                type: 'top-silk' },
  { re: /\.GBO$/,                type: 'bottom-silk' },
  { re: /\.GTP$/,                type: 'top-paste' },
  { re: /\.GBP$/,                type: 'bottom-paste' },
  { re: /\.GM1$|\.GKO$/,        type: 'outline' },
  { re: /\.G2L?$|[-_]In1/i,     type: 'inner1' },
  { re: /\.G3L?$|[-_]In2/i,     type: 'inner2' },

  // Cadence Allegro patterns (PS=Primary Side/top, SS=Secondary Side/bottom)
  { re: /^L1[_.]|[-_]L1[_.]|[-_]PS\b/i,          type: 'top-copper' },
  { re: /^L4[_.]|[-_]L4[_.]|[-_]SS\b/i,          type: 'bottom-copper' },
  { re: /^L2[_.]|[-_]L2[_.]/i,                   type: 'inner1' },
  { re: /^L3[_.]|[-_]L3[_.]/i,                   type: 'inner2' },
  { re: /^psm\b|[-_]psm\b/i,                     type: 'top-mask' },
  { re: /^ssm\b|[-_]ssm\b/i,                     type: 'bottom-mask' },
  { re: /^pss\b|[-_]pss\b/i,                     type: 'top-silk' },
  { re: /^sss\b|[-_]sss\b/i,                     type: 'bottom-silk' },
  { re: /^psp\b|[-_]psp\b/i,                     type: 'top-paste' },
  { re: /^ssp\b|[-_]ssp\b/i,                     type: 'bottom-paste' },

  // Generic patterns
  { re: /top.*copper|copper.*top|front.*cu/i,     type: 'top-copper' },
  { re: /bot.*copper|copper.*bot|back.*cu/i,      type: 'bottom-copper' },
  { re: /top.*mask|mask.*top|front.*mask/i,       type: 'top-mask' },
  { re: /bot.*mask|mask.*bot|back.*mask/i,        type: 'bottom-mask' },
  { re: /top.*silk|silk.*top|front.*silk/i,       type: 'top-silk' },
  { re: /bot.*silk|silk.*bot|back.*silk/i,        type: 'bottom-silk' },
  { re: /top.*paste|paste.*top|front.*paste/i,    type: 'top-paste' },
  { re: /bot.*paste|paste.*bot|back.*paste/i,     type: 'bottom-paste' },
  { re: /outline|edge|board|profile|contour/i,    type: 'outline' },

  // Drill / route files
  { re: /\.drl$|\.xln$|\.exc$/i,                 type: 'drill' },
  { re: /\.rou$/i,                                type: 'drill' },
  { re: /drill|bore/i,                            type: 'drill' },
];

export function detectLayerType(filename, attributes) {
  // Check X2 attributes first
  if (attributes) {
    const func = attributes.FileFunction || attributes.filefunction;
    if (func) {
      const f = func.toLowerCase();
      if (f.includes('copper') && f.includes('top'))    return 'top-copper';
      if (f.includes('copper') && f.includes('bot'))    return 'bottom-copper';
      if (f.includes('copper') && f.includes('incu'))   return 'inner1';
      if (f.includes('soldermask') && f.includes('top'))  return 'top-mask';
      if (f.includes('soldermask') && f.includes('bot'))  return 'bottom-mask';
      if (f.includes('legend') && f.includes('top'))      return 'top-silk';
      if (f.includes('legend') && f.includes('bot'))      return 'bottom-silk';
      if (f.includes('solderpaste') && f.includes('top')) return 'top-paste';
      if (f.includes('solderpaste') && f.includes('bot')) return 'bottom-paste';
      if (f.includes('profile') || f.includes('outline')) return 'outline';
      if (f.includes('plated') || f.includes('nonplated') || f.includes('drill')) return 'drill';
    }
  }

  // Check filename patterns
  for (const p of PATTERNS) {
    if (p.re.test(filename)) return p.type;
  }

  return 'unknown';
}

export function isGerberFile(filename) {
  return /\.(gbr|ger|gtl|gbl|gts|gbs|gto|gbo|gtp|gbp|gko|gm\d|g\dl?|art|pho|phd)$/i.test(filename);
}

export function isDrillFile(filename) {
  return /\.(drl|xln|exc|ncd|rou)$/i.test(filename) ||
         (/\.txt$/i.test(filename) && /drill/i.test(filename));
}

export function guessIfDrill(text) {
  const first500 = text.slice(0, 500);
  return /^M48|^%;?\s*$|^T\d+C[\d.]/m.test(first500) && !/^%FS/m.test(first500);
}
