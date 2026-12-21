// Instances coloured by a measured value: each structure split into fine steps of the value, each step a colour of viridis, with a
// key. Used wherever a figure shows a measurement and its 3D at once.
import * as THREE from 'three';
import { query } from './data.js';
import { esc } from './figure.js';
import { fmt, MUTED } from './style.js';
import { scale, tickText } from './charts.js';

const q = s => `'${String(s).replace(/'/g, "''")}'`;

// Viridis (van der Walt and Smith, 2015), the perceptually uniform scale of matplotlib, at ten even steps. It runs from dark violet
// to yellow-green; its last tenth, a pale yellow that would vanish against the cut cell, is left out.
const VIRIDIS = ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'].map(h => new THREE.Color(h));
const TOP = .9;

/** The colour of a value at t from 0 (lowest) to 1 (highest), on viridis. */
export function ramp(t) {
  const u = Math.min(1, Math.max(0, t)) * TOP * (VIRIDIS.length - 1), i = Math.min(VIRIDIS.length - 2, Math.floor(u));
  return '#' + VIRIDIS[i].clone().lerp(VIRIDIS[i + 1], u - i).getHexString();
}

/** Step k of n along the scale. */
export function shade(k, n) { return ramp(n > 1 ? k / (n - 1) : .5); }

/**
 * Each instance's value of measurement key for the given objects: { [object]: Map(label -> value) }, or for a measurement of a
 * whole structure { [object]: value }. Keys are those of Report.metrics (inst:s:col, dist:s:t, share:s, count:s, polar:s, own:col),
 * or a bare instance column with structure s.
 */
export async function valuesOf(R, key, ids, s = null) {
  const [kind, a, b] = key.split(':');
  const inList = ids.map(q).join(', ');
  const per = {};
  if (kind === 'inst' || (!b && s && key.startsWith('instance_'))) {
    const st = kind === 'inst' ? a : s, colm = kind === 'inst' ? b : key;
    const rows = await query(`SELECT object_id, instance_label AS label, "${colm}" AS v FROM ${R.src}
      WHERE row_type = 'instance' AND instance_entity = ${q(st)} AND object_id IN (${inList}) AND isfinite("${colm}")`);
    for (const r of rows) (per[r.object_id] ??= new Map()).set(r.label, r.v);
    return { structure: st, per, instances: true };
  }
  if (kind === 'dist') {
    const rows = await query(`SELECT object_id, distance_label AS label, distance AS v FROM ${R.src}
      WHERE row_type = 'distance' AND distance_entity = ${q(a)} AND distance_target = ${q(b)} AND object_id IN (${inList}) AND isfinite(distance)`);
    for (const r of rows) (per[r.object_id] ??= new Map()).set(r.label, r.v);
    return { structure: a, per, instances: true };
  }
  const m = R.metrics.find(x => x.key === key);
  if (!m) return null;
  for (const id of ids) if (m.values[id] != null) per[id] = m.values[id] * (m.word === 'share' ? 100 : 1);
  return { structure: m.structure, per, instances: false };
}

/** n classes of the values by their quantiles (fewer where values repeat): [{ lo, hi, label }]. */
export function classesOf(values, n = 5, { integer = false } = {}) {
  const v = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!v.length) return [];
  const out = [];
  // Where many values share the lowest (distances of 0, touching), that value is a class of its own and the rest are split by quantile.
  let rest = v;
  if (v.length > n && v[Math.floor(v.length / n)] === v[0] && v.at(-1) > v[0]) {
    out.push({ lo: v[0], hi: v[0], only: true });
    rest = v.filter(x => x > v[0]); n -= 1;
  }
  const at = f => rest[Math.min(rest.length - 1, Math.floor(f * rest.length))];
  const cuts = [...new Set(Array.from({ length: n - 1 }, (_, i) => at((i + 1) / n)))];
  const edges = [rest[0], ...cuts.filter(c => c > rest[0] && c < rest.at(-1)), rest.at(-1)];
  for (let i = 0; i < edges.length - 1; i++) out.push({ lo: edges[i], hi: edges[i + 1] });
  if (edges.length === 1 && !out.length) out.push({ lo: rest[0], hi: rest[0] });
  if (!out.length) out.push({ lo: v[0], hi: v[0] });
  const f = integer ? x => String(Math.round(x)) : fmt;
  out.forEach((c, i) => c.label = c.only ? f(c.lo) : out.length === 1 ? `${f(c.lo)}–${f(c.hi)}` : i === 0 || (i === 1 && out[0].only) ? `up to ${f(c.hi)}` : i === out.length - 1 ? `${f(c.lo)} and above` : `${f(c.lo)}–${f(c.hi)}`);
  return out;
}
export const classOf = (classes, v) => { const i = classes.findIndex(c => c.only ? v === c.lo : v < c.hi); return i < 0 ? classes.length - 1 : i; };

/**
 * One structure of an object's shapes split into a shape per class, so drawShapes colours each in its shade.
 * Returns { shapes, colours } to hand to drawShapes in place of the structure; instances without a value go pale and grey.
 */
export function splitByValue(shapes, s, valueOf, classes) {
  const parts = {}, cols = {};
  const part = k => parts[`${s}\u0000${k}`] ??= { name: `${s}\u0000${k}`, meshes: [], ellipsoids: [], tubes: [], outlines: [] };
  classes.forEach((_, k) => { part(k); cols[`${s}\u0000${k}`] = shade(k, classes.length); });
  cols[`${s}\u0000none`] = '#bab4a9';
  const src = shapes[s] || { meshes: [], ellipsoids: [], tubes: [], outlines: [] };
  for (const kind of ['meshes', 'ellipsoids', 'tubes', 'outlines']) for (const it of src[kind] || []) {
    const v = valueOf(it.label);
    part(v == null ? 'none' : classOf(classes, v))[kind].push(it);
  }
  const out = {};
  for (const [k, v] of Object.entries(shapes)) if (k !== s) out[k] = v;
  return { shapes: { ...out, ...parts }, colours: cols };
}

/** The key: a swatch per class with its range, in a row from x, y; returns { svg, width }. */
export function rampKey(x, y, classes, title = '') {
  let s = '', kx = x;
  if (title) { s += `<text class="sub" x="${kx}" y="${y + 7}">${esc(title)}</text>`; kx += title.length * 4.7 + 6; }
  classes.forEach((c, k) => {
    s += `<rect x="${kx}" y="${y}" width="8" height="8" rx="1.5" fill="${shade(k, classes.length)}"/><text class="sub" x="${kx + 11}" y="${y + 7}">${esc(c.label)}</text>`;
    kx += 18 + c.label.length * 4.6;
  });
  return { svg: s, width: kx - x };
}

const STEPS = 24;

/**
 * A continuous scale of the values cut into fine steps, so each step can be drawn as one shape: from the lowest value to the highest,
 * on a log scale where the values are positive and spread over more than a factor of four. The classes carry the scale for the key.
 */
export function continuousClasses(values) {
  const v = values.filter(Number.isFinite);
  if (v.length < 2) return null;
  const lo = Math.min(...v), hi = Math.max(...v);
  if (!(hi > lo)) return null;
  const log = lo > 0 && hi / lo > 4;
  const f = log ? Math.log : x => x, g = log ? Math.exp : x => x;
  const at = t => g(f(lo) + t * (f(hi) - f(lo)));
  const out = Array.from({ length: STEPS }, (_, k) => ({ lo: k ? at(k / STEPS) : -Infinity, hi: k === STEPS - 1 ? Infinity : at((k + 1) / STEPS) }));
  out.scale = { lo, hi, log, at, t: x => (f(x) - f(lo)) / (f(hi) - f(lo)) };
  return out;
}

let keys = 0;
/** The key of a continuous scale: a colour bar from the lowest value to the highest, with ticks at round values, its title above. */
export function gradientKey(x, y, { lo, hi, log }, title = '', w = 150) {
  let s = '';
  if (title) { s += `<text class="sub" x="${x}" y="${y + 7}">${esc(title)}</text>`; y += 12; }
  const id = `gk${++keys}`, X = scale(lo, hi, x, x + w, log);
  s += `<defs><linearGradient id="${id}">${Array.from({ length: 11 }, (_, i) => `<stop offset="${i / 10}" stop-color="${ramp(i / 10)}"/>`).join('')}</linearGradient></defs>`
    + `<rect x="${x}" y="${y}" width="${w}" height="8" fill="url(#${id})"/>`;
  for (const v of X.ticks(4)) {
    if (v < lo || v > hi) continue;
    s += `<line x1="${X(v)}" x2="${X(v)}" y1="${y + 8}" y2="${y + 11}" stroke="${MUTED}" stroke-width=".7"/><text class="sub" x="${X(v)}" y="${y + 19}" text-anchor="middle">${esc(tickText(X, v))}</text>`;
  }
  return s + (log ? `<text class="sub" x="${x + w + 4}" y="${y + 7}">log scale</text>` : '');
}

/**
 * Objects' shapes coloured by measurement key: { structure, panels: [{ shapes, colours }], key(x, y) -> svg } or null.
 * A measurement of instances splits the structure into classes pooled over the objects shown; one of a whole structure shades it
 * by where each object's value lies between the lowest and highest of every object in the report.
 */
export async function colourBy(R, key, ids, shapesList, colours, title = '') {
  const V = await valuesOf(R, key, ids);
  if (!V) return null;
  const s = V.structure, hex = colours[s] || '#8d99ae';
  if (V.instances) {
    const all = ids.flatMap(id => [...(V.per[id]?.values() || [])]).filter(Number.isFinite);
    const integer = all.every(Number.isInteger);
    // A count with a handful of values keeps a swatch per value; anything else is shaded on a continuous scale.
    const classes = integer && new Set(all).size <= 6 ? classesOf(all, 5, { integer }) : continuousClasses(all);
    if (!classes || classes.length < 2) return null;
    const panels = shapesList.map((sh, i) => {
      const { shapes, colours: c } = splitByValue(sh, s, l => V.per[ids[i]]?.get(l), classes);
      return { shapes, colours: { ...colours, ...c } };
    });
    return { structure: s, panels, key: (x, y) => classes.scale ? gradientKey(x, y, classes.scale, title) : rampKey(x, y, classes, title).svg };
  }
  const m = R.metrics.find(x => x.key === key), k = m.word === 'share' ? 100 : 1;
  const every = Object.values(m.values).map(v => v * k), lo = Math.min(...every), hi = Math.max(...every);
  const t = v => hi > lo ? (v - lo) / (hi - lo) : .5;
  const panels = shapesList.map((sh, i) => ({ shapes: sh, colours: { ...colours, [s]: V.per[ids[i]] == null ? '#bab4a9' : ramp(t(V.per[ids[i]])) } }));
  const key2 = (x, y) => {
    const id = `vk${++keys}`;
    let g = `<defs><linearGradient id="${id}">${[0, .25, .5, .75, 1].map(f => `<stop offset="${f}" stop-color="${ramp(f)}"/>`).join('')}</linearGradient></defs>`;
    let kx = x;
    if (title) { g += `<text class="sub" x="${kx}" y="${y + 7}">${esc(title)}</text>`; kx += title.length * 4.7 + 6; }
    return g + `<text class="sub" x="${kx}" y="${y + 7}">${esc(fmt(lo))}</text><rect x="${kx + fmt(lo).length * 4.6 + 4}" y="${y}" width="60" height="8" rx="1.5" fill="url(#${id})"/>`
      + `<text class="sub" x="${kx + fmt(lo).length * 4.6 + 68}" y="${y + 7}">${esc(fmt(hi))}, lowest to highest ${esc(R.noun)}</text>`;
  };
  return { structure: s, panels, key: key2 };
}
