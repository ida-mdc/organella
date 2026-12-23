// One look for every figure: warm paper, dark ink, one hue per structure and nothing else in colour.
export const INK = '#1d232b', MUTED = '#6b7380', PAPER = '#fbfaf7', RULE = '#d9d6cf', FAINT = '#e9e6df';
export const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

// Hues for structures by what they usually are, so the same organelle reads the same in every report.
const KNOWN = [
  [/^(pm|membrane|cell|plasma|object|platelet)/i, '#9aa3ad'],
  [/nucle(us|i)$|^nuc/i, '#7e62c4'],
  [/mito/i, '#2ca25f'],
  [/golgi/i, '#d6559a'],
  [/granule|insulin|vesicle|^ves/i, '#d1a21c'],
  [/microtub|^mt$|tubul/i, '#c0392b'],
  [/^er$|reticulum/i, '#2f7fc1'],
  [/centriol|mtoc|cilium/i, '#6d4c41'],
  [/endo|lyso/i, '#e07b39'],
  [/lipid|ld$/i, '#9c6b30'],
];
/** A structure's hue for text: darkened towards the ink, so a light hue such as the granules' gold stays readable on paper. */
export const textHue = hex => { const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)), k = [29, 35, 43];
  return '#' + c.map((v, i) => Math.round(v * .62 + k[i] * .38).toString(16).padStart(2, '0')).join(''); };
const SPARE = ['#e07b39', '#7a9e3a', '#a05195', '#2a9d8f', '#e76f51', '#6d597a', '#b56576', '#355070', '#8d99ae'];

export function palette(names, mask) {
  const out = {}, used = new Set();
  for (const n of names) {
    if (n === mask) { out[n] = '#9aa3ad'; continue; }
    const hit = KNOWN.find(([re, c]) => re.test(n) && !used.has(c));
    if (hit) { out[n] = hit[1]; used.add(hit[1]); }
  }
  let i = 0;
  for (const n of names) if (!out[n]) { while (used.has(SPARE[i % SPARE.length]) && i < 40) i++; out[n] = SPARE[i++ % SPARE.length]; }
  return out;
}

// Short names that segmentation files use, in full.
const NAMES = { er: 'ER', ld: 'lipid droplets', mito: 'mitochondria', mito_mem: 'mitochondrial membrane', nuc: 'nucleus',
  nuc_mem: 'nuclear envelope', endo: 'endosomes', lyso: 'lysosomes', cent: 'centrosome', er_sheets: 'ER sheets',
  er_tubules: 'ER tubules', mtoc_cilium: 'MTOC and cilium', ves: 'vesicles', pm: 'plasma membrane', golgi: 'Golgi',
  granule: 'granules', vesicle: 'vesicles', microtubule: 'microtubules', centriole: 'centrioles' };

// The structure that is the object itself (the cell's own mask) goes by the object's noun: set once a report is open.
const OBJECT = { key: null, noun: null };
export function nameObjectMask(mask, noun) { OBJECT.key = mask == null ? null : String(mask).toLowerCase().replace(/[-\s]+/g, '_').replace(/_seg$/, ''); OBJECT.noun = noun; }

/** A structure's name as prose: short names in full, underscores to spaces, first letter up. */
export const pretty = n => {
  const key = String(n).toLowerCase().replace(/[-\s]+/g, '_').replace(/_seg$/, '');
  const s = (key === OBJECT.key && OBJECT.noun ? OBJECT.noun : NAMES[key] ?? key.replace(/_+/g, ' ')).trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** The same name inside a sentence: first letter down, unless the name is an abbreviation or a proper name. */
export const prose = n => { const s = pretty(n); return /^[A-Z]{2}|^Golgi/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1); };

export const CSS = `
:root { --ink: ${INK}; --muted: ${MUTED}; --paper: ${PAPER}; --rule: ${RULE}; }
svg text { font-family: ${FONT}; }
svg .lab { font-size: 10px; font-weight: 600; fill: ${INK}; }
svg .sub { font-size: 9px; fill: ${MUTED}; }
svg .tick { font-size: 8px; fill: ${MUTED}; }
svg .axis { font-size: 8.5px; fill: ${MUTED}; }
svg .name { font-size: 10px; font-weight: 600; }
svg .halo { stroke: ${PAPER}; stroke-width: 3px; stroke-linejoin: round; }
svg .ptitle { font-size: 11px; font-weight: 600; fill: ${INK}; }
svg .pletter { font-size: 12px; font-weight: 700; fill: ${INK}; }
svg .fsub { font-size: 10px; fill: ${MUTED}; }
svg .mmethod { font-size: 9px; fill: #4a515b; }
svg .mcol { font-family: 'DejaVu Sans Mono', Menlo, Consolas, monospace; font-size: 7.6px; fill: ${INK}; }
svg .fx { font-family: 'STIX Two Text', 'Times New Roman', Times, serif; font-style: italic; font-size: 10.5px; fill: ${INK}; white-space: pre; }
`;

/** A tidy number for a tick: few digits, no trailing zeros. */
export function fmt(v) {
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e4 && a < 1e7) return Math.round(v).toLocaleString('en');
  if (a >= 1e7 || a < 1e-3) return v.toExponential(0).replace('e+', 'e');
  return String(+v.toPrecision(a >= 100 ? 3 : 2));
}

/** A length with the unit that keeps it short. */
export function length(v, unit = 'µm') {
  const nm = unit === 'nm' ? v : unit === 'µm' ? v * 1000 : null;
  if (nm == null) return `${+v.toPrecision(2)} ${unit}`;
  return nm < 1000 ? `${Math.round(nm)} nm` : `${+(nm / 1000).toPrecision(2)} µm`;
}

/** A name cut to fit `width` px at `charW` px a character, the middle left out so its start and end both show. */
export function fitName(t, width, charW = 5) {
  t = String(t);
  const n = Math.floor(width / charW);
  if (t.length <= n) return t;
  const keep = Math.max(2, n - 1), head = Math.ceil(keep / 2);
  return t.slice(0, head) + '…' + t.slice(t.length - (keep - head));
}

/** A name in at most two lines of `width`: whole words to a line where they fit, a word too long for a line shortened. */
export function wrapName(t, width, charW = 5, lines = 2) {
  const words = String(t).split(' '), n = Math.floor(width / charW);
  if (String(t).length <= n) return [String(t)];
  // With a third line allowed, a first word too long for one line is hyphenated over two, the rest below.
  if (lines >= 3 && words.length > 1 && words[0].length > n) return [...wrapName(words[0], width, charW), fitName(words.slice(1).join(' '), width, charW)];
  // One word too long: hyphenated across the two lines, if that fits.
  if (words.length < 2) {
    // Broken where a syllable may end, nearest the middle: between two consonants that do not start a syllable together (mitochon-drion),
    // or after a vowel before a single consonant (micro-tubules); else at the middle.
    const w = String(t), vowel = c => /[aeiouy]/i.test(c), letter = c => /[a-z]/i.test(c), cut = [];
    const onset = (a, b) => b === 'h' || (/[bcdfgkpt]/.test(a) && /[rl]/.test(b));
    for (let i = 3; i <= w.length - 3; i++) {
      const a = w[i - 1].toLowerCase(), b = w[i].toLowerCase(), c = w[i + 1].toLowerCase();
      if (letter(a) && letter(b) && !vowel(a) && !vowel(b) && !onset(a, b)) cut.push(i);
      else if (vowel(a) && letter(b) && !vowel(b) && vowel(c)) cut.push(i);
    }
    const fits = cut.filter(i => i + 1 <= n && w.length - i <= n).sort((a, b) => Math.abs(a - w.length / 2) - Math.abs(b - w.length / 2));
    const h = fits[0] ?? Math.ceil(w.length / 2);
    return h + 1 <= n && w.length - h <= n ? [w.slice(0, h) + '-', w.slice(h)] : [fitName(w, width, charW)];
  }
  // Words packed greedily, when they then fit on the lines allowed.
  if (lines >= 3 && words.every(w => w.length <= n)) {
    const out = [''];
    for (const w of words) { const t = out[out.length - 1]; if (t && (t + ' ' + w).length > n) out.push(w); else out[out.length - 1] = t ? t + ' ' + w : w; }
    if (out.length <= lines) return out;
  }
  let k = 1;
  while (k < words.length - 1 && words.slice(0, k + 1).join(' ').length <= n) k++;
  return [fitName(words.slice(0, k).join(' '), width, charW), fitName(words.slice(k).join(' '), width, charW)];
}

/** An identifier ("ko_914-4-nucB-m3-M3500x") in at most two lines of `width`, broken after a _ - . or space near its middle; shortened only if still too long. */
export function splitId(t, width, charW = 5) {
  t = String(t);
  const n = Math.floor(width / charW);
  if (t.length <= n) return [t];
  const cuts = [...t.matchAll(/[_\-. ]/g)].map(m => m.index + 1).filter(i => i > 0 && i < t.length);
  const best = cuts.sort((a, b) => Math.abs(a - t.length / 2) - Math.abs(b - t.length / 2))[0];
  if (!best) return [fitName(t, width, charW)];
  return [fitName(t.slice(0, best), width, charW), fitName(t.slice(best), width, charW)];
}

/** The words a set of names have in common at their end, by whole parts between _ - . or space; '' if nothing or if dropping it leaves any name empty or two the same. */
export function commonEnd(names) {
  if (names.length < 2) return '';
  const parts = names.map(n => String(n).split(/(?=[_\-. ])/));
  let k = 0;
  // Only words: a shared number (cell _1 of each file) is still part of what names it.
  while (parts.every(p => p.length > k + 1 && p[p.length - 1 - k] === parts[0][parts[0].length - 1 - k]) && !/\d/.test(parts[0][parts[0].length - 1 - k])) k++;
  if (!k) return '';
  const end = parts[0].slice(-k).join('');
  const left = names.map(n => String(n).slice(0, -end.length));
  return left.every(Boolean) && new Set(left).size === left.length ? end : '';
}

/** Ink for text set on a fill: white on a dark colour, the page's ink on a light one (relative luminance below 0.35 counts as dark). */
export const inkOn = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  return .2126 * r + .7152 * g + .0722 * b < .35 ? '#fff' : INK;
};
