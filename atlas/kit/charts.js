// Small charts in ink, as SVG strings, laid out in page pixels. Colour is kept for structures:
// groups are told apart by filled and open marks and by solid and dashed lines.
import { INK, MUTED, RULE, FAINT, fmt } from './style.js';
import { esc } from './figure.js';

export const GROUP_MARK = [
  { fill: INK, stroke: INK, dash: '' },
  { fill: '#fbfaf7', stroke: INK, dash: '3 2' },
  { fill: MUTED, stroke: MUTED, dash: '1 2' },
  { fill: '#fbfaf7', stroke: MUTED, dash: '5 2 1 2' },
];

/** A scale from values to page x, linear or log, with round ticks. */
export function scale(lo, hi, x0, x1, log = false) {
  if (log) { lo = Math.max(lo, hi * 1e-6, 1e-12); }
  if (!(hi > lo)) { hi = lo + (Math.abs(lo) || 1); }
  const f = log ? v => x0 + (Math.log(Math.max(v, lo)) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) * (x1 - x0)
                : v => x0 + (v - lo) / (hi - lo) * (x1 - x0);
  f.lo = lo; f.hi = hi; f.log = log;
  f.ticks = (n = 3) => {
    if (log) {
      const out = [];
      for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++)
        for (const m of [1, 10 ** .5 > 3 ? 3 : 2].slice(0, hi / lo > 300 ? 1 : 2)) { const v = m * 10 ** e; if (v >= lo * .999 && v <= hi * 1.001) out.push(v); }
      return out.length ? out : [lo, hi];
    }
    const step0 = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(step0));
    const step = [1, 2, 2.5, 5, 10].map(k => k * p).find(s => s >= step0) || p * 10;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toPrecision(12));
    return out;
  };
  return f;
}

export function axis(x, y0, label, { y = y0, ticks = 3, tickLen = 3 } = {}) {
  let s = `<line x1="${x.lo != null ? x(x.lo) : 0}" x2="${x(x.hi)}" y1="${y}" y2="${y}" stroke="${RULE}" stroke-width=".8"/>`;
  for (const t of x.ticks(ticks)) {
    s += `<line x1="${x(t)}" x2="${x(t)}" y1="${y}" y2="${y + tickLen}" stroke="${MUTED}" stroke-width=".6"/>`
      + `<text class="tick" x="${x(t)}" y="${y + tickLen + 8}" text-anchor="middle">${fmt(t)}</text>`;
  }
  if (label) s += `<text class="axis" x="${x(x.hi)}" y="${y + tickLen + 18}" text-anchor="end">${esc(label)}</text>`;
  return s;
}

function extent(vals, log) {
  const v = vals.filter(x => Number.isFinite(x) && (!log || x > 0)).sort((a, b) => a - b);
  if (!v.length) return [0, 1];
  let lo = v[0], hi = v[v.length - 1];
  if (!log) { const pad = (hi - lo) * .06 || Math.abs(hi) * .1 || 1; lo = lo >= 0 && lo - pad < 0 ? 0 : lo - pad; hi += pad; }
  else { lo /= 1.3; hi *= 1.3; }
  return [lo, hi];
}

/**
 * One dot per object along an axis, a row per group. values: [{ v, g, me, id }].
 * The object the figure is about is ringed.
 */
export function strip(r, { values, groups = 1, log = false, label = '', lo, hi, colour = INK, rowH = 7, mark = null }) {
  const [l, h] = extent(values.map(d => d.v), log);
  const x = scale(lo ?? l, hi ?? h, r.x + 3, r.x + r.w - 3, log);
  let s = '';
  const rows = Math.max(1, groups);
  values.forEach(d => {
    if (!Number.isFinite(d.v)) return;
    const gy = r.y + 4 + (d.g || 0) * rowH, m = GROUP_MARK[(d.g || 0) % GROUP_MARK.length];
    s += `<circle cx="${x(d.v)}" cy="${gy}" r="2.3" fill="${rows > 1 ? m.fill : colour}" stroke="${rows > 1 ? m.stroke : colour}" stroke-width=".8" fill-opacity="${rows > 1 ? 1 : .55}"/>`;
    if (d.me) s += `<circle cx="${x(d.v)}" cy="${gy}" r="4.6" fill="none" stroke="${INK}" stroke-width="1"/>`;
  });
  if (mark != null) s += `<line x1="${x(mark)}" x2="${x(mark)}" y1="${r.y}" y2="${r.y + rows * rowH + 2}" stroke="${MUTED}" stroke-dasharray="2 2" stroke-width=".7"/>`;
  s += axis(x, null, label, { y: r.y + rows * rowH + 3 });
  return { svg: s, x, height: rows * rowH + 3 + 20 };
}

/** Bin counts for values between lo and hi. */
export function bin(values, x, n) {
  const c = new Array(n).fill(0);
  for (const v of values) {
    if (!Number.isFinite(v) || (x.log && v <= 0)) continue;
    const t = x.log ? (Math.log(v) - Math.log(x.lo)) / (Math.log(x.hi) - Math.log(x.lo)) : (v - x.lo) / (x.hi - x.lo);
    if (t < 0 || t > 1) continue;
    c[Math.min(n - 1, Math.floor(t * n))]++;
  }
  return c;
}

/**
 * Distributions over one axis. series: [{ values, fill (colour) | line (colour), dash, weight }].
 * Each is drawn as a share of its own total, so groups of different sizes compare.
 * marks: [{ v, t }] letters on the axis.
 */
export function hist(r, { series, log = false, label = '', lo, hi, bins = 28, marks = [], allValues = null }) {
  const pool = allValues || series.flatMap(s => s.values || []);
  const [l, h] = extent(pool, log);
  const x = scale(lo ?? l, hi ?? h, r.x + 2, r.x + r.w - 2, log);
  const H = r.h - 22, base = r.y + H;
  const shares = series.map(s => { const c = s.counts || bin(s.values, x, bins), n = c.reduce((a, b) => a + b, 0) || 1; return c.map(v => v / n); });
  const top = Math.max(1e-9, ...shares.flat());
  const bw = (r.w - 4) / bins;
  let svg = '';
  series.forEach((s, i) => {
    const sh = shares[i];
    if (s.fill) sh.forEach((v, k) => { if (v > 0) svg += `<rect x="${r.x + 2 + k * bw + .3}" y="${base - v / top * H}" width="${bw - .6}" height="${v / top * H}" fill="${s.fill}" fill-opacity="${s.opacity ?? .85}"/>`; });
    if (s.line) {
      let d = `M${r.x + 2},${base}`;
      sh.forEach((v, k) => { const yy = base - v / top * H; d += `L${r.x + 2 + k * bw},${yy}L${r.x + 2 + (k + 1) * bw},${yy}`; });
      d += `L${r.x + r.w - 2},${base}`;
      svg += `<path d="${d}" fill="none" stroke="${s.line}" stroke-width="${s.weight ?? 1}" stroke-dasharray="${s.dash || ''}"/>`;
    }
  });
  for (const m of marks) {
    const mx = x(m.v);
    svg += `<line x1="${mx}" x2="${mx}" y1="${base}" y2="${base - H - 2}" stroke="${INK}" stroke-width=".6" stroke-dasharray="1.5 1.5"/>`
      + `<text class="lab halo" x="${mx}" y="${r.y + 2}" text-anchor="middle" style="font-size:9px">${esc(m.t)}</text><text class="lab" x="${mx}" y="${r.y + 2}" text-anchor="middle" style="font-size:9px">${esc(m.t)}</text>`;
  }
  svg += axis(x, base, label, { y: base });
  return { svg, x };
}

/** A small swatch and name: the key to a structure's colour. */
export function chip(x, y, colour, name, { size = 7, cls = 'name' } = {}) {
  return `<rect x="${x}" y="${y - size + 1}" width="${size}" height="${size}" rx="1.5" fill="${colour}"/>`
    + `<text class="${cls}" x="${x + size + 4}" y="${y}" fill="${INK}">${esc(name)}</text>`;
}

/** Group key: the marks for each group, by name. */
export function groupKey(x, y, names) {
  let s = '', cx = x;
  names.forEach((n, i) => {
    const m = GROUP_MARK[i % GROUP_MARK.length];
    s += `<circle cx="${cx + 3}" cy="${y - 3}" r="2.6" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".9"/>`
      + `<line x1="${cx + 9}" x2="${cx + 21}" y1="${y - 3}" y2="${y - 3}" stroke="${INK}" stroke-dasharray="${m.dash}"/>`
      + `<text class="sub" x="${cx + 25}" y="${y}">${esc(n)}</text>`;
    cx += 32 + n.length * 5;
  });
  return s;
}

/** Counts over [lo, hi] spread onto n equal bins over [x0, x1], each count shared by overlap. */
export function rebin(counts, lo, hi, x0, x1, n) {
  const out = new Array(n).fill(0), w = (hi - lo) / counts.length, W = (x1 - x0) / n;
  counts.forEach((k, i) => {
    if (!k) return;
    const a = lo + i * w, b = a + w;
    for (let j = Math.max(0, Math.floor((a - x0) / W)); j < Math.min(n, Math.ceil((b - x0) / W)); j++) {
      const ov = Math.min(b, x0 + (j + 1) * W) - Math.max(a, x0 + j * W);
      if (ov > 0) out[j] += k * ov / w;
    }
  });
  return out;
}
