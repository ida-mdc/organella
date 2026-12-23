// Small charts in ink, as SVG strings, laid out in page pixels. Colour is kept for structures:
// groups are told apart by filled and open marks and by solid and dashed lines.
import { INK, MUTED, RULE, FAINT, fmt, fitName } from './style.js';
import { esc } from './figure.js';
import { quantile } from './stats.js';

// How a group is drawn: a dot's fill and edge, a line's dash and colour. Four groups are told apart in ink by fill and dash.
const INK_MARKS = [
  { fill: INK, stroke: INK, dash: '', line: INK },
  { fill: '#fbfaf7', stroke: INK, dash: '3 2', line: INK },
  { fill: MUTED, stroke: MUTED, dash: '1 2', line: INK },
  { fill: '#fbfaf7', stroke: MUTED, dash: '5 2 1 2', line: INK },
];
// More groups than that: a colour each, solid (Okabe–Ito, then Tableau's darker hues), so ten groups stay apart.
const MANY = ['#0072b2', '#e69f00', '#009e73', '#cc79a7', '#56b4e9', '#d55e00', '#7a6a00', '#4e5a65', '#8c564b', '#9467bd', '#17becf', '#bcbd22'];
export const GROUP_MARK = INK_MARKS.slice();
/** Sets the group marks for a report with n groups; called once when the report opens. */
export function markGroups(n) {
  GROUP_MARK.length = 0;
  if (n <= INK_MARKS.length) GROUP_MARK.push(...INK_MARKS);
  else for (let i = 0; i < Math.min(n, MANY.length); i++) GROUP_MARK.push({ fill: MANY[i], stroke: MANY[i], dash: '', line: MANY[i] });
}

/** A scale from values to page x, linear or log, with round ticks. */
/** How many decimals a tick step is written with, so that a step of 0.25 reads 0.25 and neighbouring ticks never read the same. */
const decimals = step => { let d = 0; while (d < 8 && Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) > 1e-9 * Math.max(1, 10 ** d)) d++; return d; };

export function scale(lo, hi, x0, x1, log = false) {
  if (log) { lo = Math.max(lo, hi * 1e-6, 1e-12); }
  if (!(hi > lo)) { hi = lo + (Math.abs(lo) || 1); }
  const f = log ? v => x0 + (Math.log(Math.max(v, lo)) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) * (x1 - x0)
                : v => x0 + (v - lo) / (hi - lo) * (x1 - x0);
  f.lo = lo; f.hi = hi; f.log = log;
  f.ticks = (n = 3) => {
    if (log) {
      // Values of the form m × 10^e, with the mantissas made finer until at least three fall in range, so a log axis keeps log spacing:
      // 1 alone over many decades, then 1, 2, 5, then 1, 2, 3, 5, then 1, 1.5, 2, 3, 5, 7.
      const sets = [[1], [1, 2, 5], [1, 2, 3, 5], [1, 1.5, 2, 3, 5, 7]];
      const within = ms => {
        const out = [];
        for (let e = Math.floor(Math.log10(lo)) - 1; e <= Math.ceil(Math.log10(hi)); e++)
          for (const m of ms) { const v = +(m * 10 ** e).toPrecision(6); if (v >= lo * .999 && v <= hi * 1.001) out.push(v); }
        return out;
      };
      let out = [];
      for (const ms of sets) { out = within(ms); if (out.length >= Math.min(n, 3)) break; }
      // Labels closer than 26 px on screen are thinned, from the low end.
      const kept = [];
      for (const v of out) if (!kept.length || Math.abs(f(v) - f(kept[kept.length - 1])) >= 26) kept.push(v);
      // A range too narrow for any of these (1.05 to 1.4): round linear steps, placed on the log scale.
      if (kept.length < 2) return linearTicks(Math.max(3, n));
      f.dec = null;
      return kept;
    }
    return linearTicks(n);
  };
  // Round steps of 1, 2, 2.5 or 5 times a power of ten, at least three ticks, and the two ends of a rounded range among them.
  const linearTicks = n => {
    if (f.step) { const out = []; for (let v = Math.ceil(lo / f.step - 1e-9) * f.step; v <= hi + f.step * 1e-9; v += f.step) out.push(+v.toPrecision(12)); f.dec = decimals(f.step); return out; }
    const step0 = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(step0));
    const steps = [.5, 1, 2, 2.5, 5, 10].map(k => k * p);
    let k = steps.findIndex(s => s >= step0); if (k < 0) k = steps.length - 1;
    const at = step => { const out = []; for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toPrecision(12)); return out; };
    let step = steps[k], out = at(step);
    while (out.length < 3 && k > 0) { step = steps[--k]; out = at(step); }
    // As many decimals as the step needs, so neighbouring ticks never read the same.
    f.dec = decimals(step);
    return out;
  };
  return f;
}

/** lo and hi widened to the nearest round values outside them: 1, 2, 3 or 5 times a power of ten on a log axis, a multiple of a round step on a linear one. */
export function niceRange(lo, hi, log = false, n = 4) {
  if (log && lo > 0 && hi / lo >= 3) {
    const down = v => { const p = 10 ** Math.floor(Math.log10(v)); return [5, 3, 2, 1].map(m => m * p).find(t => t <= v * (1 + 1e-9)); };
    const up = v => { const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 3, 5, 10].map(m => m * p).find(t => t >= v * (1 - 1e-9)); };
    return { lo: +down(lo).toPrecision(6), hi: +up(hi).toPrecision(6) };
  }
  // The step is chosen so that the rounded range holds at most n steps, and the ticks then fall on both ends.
  const p = 10 ** Math.floor(Math.log10((hi - lo) / n || 1));
  for (const step of [1, 2, 2.5, 5, 10, 20, 25, 50].map(k => k * p)) {
    const a = +(Math.floor(lo / step + 1e-9) * step).toPrecision(12), b = +(Math.ceil(hi / step - 1e-9) * step).toPrecision(12);
    if ((b - a) / step <= n + 1e-9) return { lo: a, hi: b, step };
  }
  return { lo, hi };
}

/** A tick written with as many decimals as the scale's step needs, so that neighbouring ticks never read the same. Call after x.ticks(). */
export function tickText(x, t) {
  return (x.log && x.dec == null) || Math.abs(t) >= 1e4 || (t !== 0 && Math.abs(t) < 1e-3) ? fmt(t) : t.toFixed(x.dec ?? 0);
}

export function axis(x, y0, label, { y = y0, ticks = 3, tickLen = 3 } = {}) {
  let s = `<line x1="${x.lo != null ? x(x.lo) : 0}" x2="${x(x.hi)}" y1="${y}" y2="${y}" stroke="${RULE}" stroke-width=".8"/>`;
  const ts = x.ticks(ticks), x0 = x(x.lo), x1 = x(x.hi);
  for (const t of ts) {
    // A label at an end of the axis is set inside it, so it is never cut off at the edge of the chart.
    const at = x(t), anchor = at - x0 < 8 ? 'start' : x1 - at < 8 ? 'end' : 'middle';
    s += `<line x1="${at}" x2="${at}" y1="${y}" y2="${y + tickLen}" stroke="${MUTED}" stroke-width=".6"/>`
      + `<text class="tick" x="${anchor === 'start' ? at - 2 : anchor === 'end' ? at + 2 : at}" y="${y + tickLen + 8}" text-anchor="${anchor}">${tickText(x, t)}</text>`;
  }
  if (label) s += `<text class="axis" x="${x(x.hi)}" y="${y + tickLen + 18}" text-anchor="end">${esc(label)}${x.log ? ', log scale' : ''}</text>`;
  return s;
}

// A few values far out would squeeze the rest into one bar: the axis then ends at the 99th percentile, and what lies beyond is counted in the
// last bar. Returns [lo, hi, whether it was cut short].
// n: the number of tick steps the axis will show; the ends it does not cut short are rounded to them (step returned for the scale).
function extent(vals, log, trim = true, n = 3) {
  const v = vals.filter(x => Number.isFinite(x) && (!log || x > 0)).sort((a, b) => a - b);
  if (!v.length) return [0, 1, false];
  let lo = v[0], hi = v[v.length - 1];
  const f = log ? Math.log : x => x, p1 = v[Math.floor(.01 * (v.length - 1))], p99 = v[Math.ceil(.99 * (v.length - 1))];
  const short = trim && f(hi) - f(p99) > f(p99) - f(p1) && p99 > p1;
  const shortLo = trim && f(p1) - f(lo) > f(p99) - f(p1) && p99 > p1;
  if (short) hi = p99;
  if (shortLo) lo = p1;
  if (!log) { const pad = (hi - lo) * .06 || Math.abs(hi) * .1 || 1; if (!shortLo) lo = lo >= 0 && lo - pad < 0 ? 0 : lo - pad; if (!short) hi += pad; }
  else { lo /= shortLo ? 1 : 1.1; hi *= short ? 1 : 1.1; }
  // The ends that are not cut short end on round values, with ticks on both.
  const r = niceRange(lo, hi, log, n);
  if (!shortLo && !(log && r.lo <= 0)) lo = r.lo;
  if (!short) hi = r.hi;
  const step = !short && !shortLo && !(log && hi / lo >= 3) ? r.step : null;
  return [lo, hi, short, shortLo, step];
}

/**
 * One dot per object along an axis, a row per group. values: [{ v, g, me, id }].
 * The object the figure is about is ringed.
 */
// Up to BOXED values a group is drawn as dots; past it as a box.
export const BOXED = 12;

/** How a strip of one value per unit is drawn, said in words: a dot each, and in a group of more than BOXED a box (a group is boxed on its own). `items` are what the strip plots. */
export function stripWords(R, unit = R.noun, items = R.units()) {
  const per = {};
  for (const u of items) per[u.group] = (per[u.group] || 0) + 1;
  const counts = Object.values(per), legend = '(box, interquartile range; whiskers, 5th–95th percentiles; line, median)';
  if (Math.max(0, ...counts) <= BOXED) return `one dot per ${unit}`;
  return Math.min(...counts) > BOXED ? `box plots ${legend}` : `one dot per ${unit}, or box plots for groups of more than ${BOXED} ${unit}s ${legend}`;
}

export function strip(r, { values, groups = 1, log = false, label = '', lo, hi, colour = INK, rowH = 9, mark = null, names = null }) {
  const rows = Math.max(1, groups);
  // Past four groups the marks repeat, so each row is named, in a margin taken from the left of the strip.
  let named = '';
  if (names && rows > 4) {
    // As wide as the longest name needs, up to a third of the strip.
    const LB = Math.round(Math.min(r.w / 3, Math.max(30, 8 + 4.4 * Math.max(...names.slice(0, rows).map(n => String(n ?? '').length)))));
    for (let g = 0; g < rows; g++) named += `<text class="tick" x="${r.x + LB - 4}" y="${r.y + 4 + g * rowH + 2.5}" text-anchor="end">${esc(fitName(String(names[g] ?? ''), LB - 4, 4.4))}</text>`;
    r = { ...r, x: r.x + LB, w: r.w - LB };
  }
  // A box: its middle half, whiskers to the 5th and 95th percentiles, the median a stroke; so many dots alone would merge into a bar.
  // Its axis then spans the whiskers, so one far value does not squeeze the rest.
  const byG = Array.from({ length: rows }, (_, g) => values.filter(d => (d.g || 0) === g && Number.isFinite(d.v)).map(d => d.v).sort((a, b) => a - b));
  const boxed = byG.map(v => v.length > BOXED);
  const at = quantile;
  const span = boxed.some(Boolean) ? byG.flatMap((v, g) => boxed[g] ? [at(v, .05), at(v, .95)] : v).concat(values.filter(d => d.me || d.mate).map(d => d.v)) : values.map(d => d.v);
  const [l, h, , , tstep] = extent(span, log, false, 3);
  const x = scale(lo ?? l, hi ?? h, r.x + 3, r.x + r.w - 3, log);
  if (lo == null && hi == null) x.step = tstep;
  let s = '';
  byG.forEach((v, g) => {
    if (!boxed[g]) return;
    // A box leaves at least four pixels of its row free, so the boxes of neighbouring groups never touch.
    const gy = r.y + 4 + g * rowH, m = GROUP_MARK[g % GROUP_MARK.length], bh = Math.max(3, Math.min(Math.round(rowH * .55), rowH - 4));
    const [w0, q1, md, q3, w1] = [.05, .25, .5, .75, .95].map(q => x(at(v, q)));
    s += `<line x1="${w0}" x2="${w1}" y1="${gy}" y2="${gy}" stroke="${INK}" stroke-width=".8" stroke-dasharray="${m.dash}"/>`
      + `<rect x="${q1}" y="${gy - bh / 2}" width="${Math.max(1, q3 - q1)}" height="${bh}" fill="${rows > 1 ? (m.fill === INK ? "#8d949c" : PAPER_FILL) : colour}" fill-opacity="${rows > 1 ? 1 : .45}" stroke="${INK}" stroke-width=".8"/>`
      + `<line x1="${md}" x2="${md}" y1="${gy - bh / 2 - 1}" y2="${gy + bh / 2 + 1}" stroke="${INK}" stroke-width="1.6"/>`;
  });
  // Dots that would sit on one another step a little up or down within their row, the nearest free place first.
  const step = Math.min(2.4, rowH * .2), placed = byG.map(() => []);
  const lane = (g, cx) => {
    for (const k of [0, -1, 1, -2, 2]) {
      if (Math.abs(k * step) > rowH * .45) continue;
      if (!placed[g].some(p => p.k === k && Math.abs(p.cx - cx) < 3.6)) { placed[g].push({ k, cx }); return k * step; }
    }
    return 0;
  };
  values.forEach(d => {
    if (!Number.isFinite(d.v)) return;
    const g = d.g || 0;
    // A box stands for the many; the drawn object and those that share its file (mate) stay dots over it, the latter dark.
    if (boxed[g] && !d.me && !d.mate) return;
    const m = GROUP_MARK[(d.g || 0) % GROUP_MARK.length], gy = r.y + 4 + (d.g || 0) * rowH + lane(g, x(d.v));
    s += d.mate ? `<circle cx="${x(d.v)}" cy="${gy}" r="2.1" fill="${INK}" stroke="${PAPER_FILL}" stroke-width=".6"/>`
      : `<circle cx="${x(d.v)}" cy="${gy}" r="2.3" fill="${rows > 1 ? m.fill : colour}" stroke="${rows > 1 ? m.stroke : colour}" stroke-width=".8" fill-opacity="${rows > 1 ? 1 : .55}"/>`;
    if (d.me) s += `<circle cx="${x(d.v)}" cy="${gy}" r="4.6" fill="none" stroke="${INK}" stroke-width="1"/>`;
  });
  if (mark != null) s += `<line x1="${x(mark)}" x2="${x(mark)}" y1="${r.y}" y2="${r.y + rows * rowH + 2}" stroke="${MUTED}" stroke-dasharray="2 2" stroke-width=".7"/>`;
  s += axis(x, null, label, { y: r.y + rows * rowH + 3 });
  return { svg: named + s, x, height: rows * rowH + 3 + 20 };
}

/** Bin counts for values between lo and hi. */
export function bin(values, x, n) {
  const c = new Array(n).fill(0);
  for (const v of values) {
    if (!Number.isFinite(v) || (x.log && v <= 0)) continue;
    const t = x.log ? (Math.log(v) - Math.log(x.lo)) / (Math.log(x.hi) - Math.log(x.lo)) : (v - x.lo) / (x.hi - x.lo);
    if ((t < 0 && !x.shortLo) || (t > 1 && !x.short)) continue;
    if (t < 0) { c[0]++; continue; }
    c[Math.min(n - 1, Math.floor(t * n))]++;
  }
  return c;
}

/**
 * Distributions over one axis. series: [{ values, fill (colour) | line (colour), dash, weight }].
 * Each is drawn as a share of its own total, so groups of different sizes compare.
 * marks: [{ v, t }] letters on the axis.
 */
/**
 * A smooth density of values on the axis x, at n points across it: the values counted into fine bins, then smoothed with a
 * Gaussian whose width follows Silverman's rule in the axis's own terms (log or linear). Values off the axis are left out.
 * floor: the axis starts at a value no measurement can go below (1 for a ratio of a length to a shorter one, 0 for a distance).
 * The smoothing would spread the values piled up against it below the axis and lose them, so they are reflected back at it
 * (the reflection method for a bounded density), and the curve meets the floor at its true height.
 * Returns densities that sum to 1 over the n points, or null.
 */
function smoothDensity(values, x, n = 160, floor = false) {
  const F = 400, c = new Float64Array(F);
  const tOf = v => x.log ? (Math.log(v) - Math.log(x.lo)) / (Math.log(x.hi) - Math.log(x.lo)) : (v - x.lo) / (x.hi - x.lo);
  let m = 0, s1 = 0, s2 = 0;
  for (const v of values) {
    if (!Number.isFinite(v) || (x.log && v <= 0)) continue;
    const t = tOf(v); if (t < 0 || t > 1) continue;
    c[Math.min(F - 1, Math.floor(t * F))]++; m++; s1 += t; s2 += t * t;
  }
  if (m < 2) return null;
  const sd = Math.sqrt(Math.max(0, s2 / m - (s1 / m) ** 2)) || .1;
  const h = Math.max(1 / 90, 1.06 * sd * m ** -.2);
  const out = Array.from({ length: n }, (_, k) => { const g = k / (n - 1); let d = 0;
    for (let i = 0; i < F; i++) if (c[i]) { const t = (i + .5) / F;
      d += c[i] * (Math.exp(-(((g - t) / h) ** 2) / 2) + (floor ? Math.exp(-(((g + t) / h) ** 2) / 2) : 0)); }
    return d; });
  const sum = out.reduce((a, b) => a + b, 0);
  return sum > 0 ? out.map(d => d / sum) : null;
}

// smooth: each series drawn as a smooth density instead of bars; a filled one is filled with fillAt as a gradient along the axis.
// floor: lo is a bound no value can go below, so a smooth curve is reflected there instead of running off the axis.
export function hist(r, { series, log = false, label = '', lo, hi, bins = 28, marks = [], allValues = null, ylabel = '', smooth = false, floor = false }) {
  const pool = allValues || series.flatMap(s => s.values || []);
  // A y axis on the left, when asked: the share of instances, from 0 to the tallest bar.
  const YW = ylabel ? 30 : 0;
  r = { ...r, x: r.x + YW, w: r.w - YW };
  const nt = Math.max(3, Math.round(r.w / 75));
  const [l, h, short, shortLo, step] = extent(pool, log, true, nt);
  const x = scale(lo ?? l, hi ?? h, r.x + 2, r.x + r.w - 2, log);
  if (lo == null && hi == null) x.step = step;
  x.short = short && hi == null; x.shortLo = shortLo && lo == null;
  const H = r.h - 22, base = r.y + H;
  if (smooth) return smoothHist(r, { series, x, H, base, marks, label, ylabel, YW, floor: floor || (!log && x.lo === 0 && pool.every(v => !(v < 0))) });
  const shares = series.map(s => { const c = s.counts || bin(s.values, x, bins), n = c.reduce((a, b) => a + b, 0) || 1; return c.map(v => v / n); });
  // A series with scale: false does not set the height; it is cut at the top where it is taller.
  const top = Math.max(1e-9, ...shares.filter((_, i) => series[i].scale !== false).flat());
  const bw = (r.w - 4) / bins;
  let svg = '';
  series.forEach((s, i) => {
    const sh = shares[i];
    // fillAt: a colour for each bar by the value at its middle, as a key to the same colours elsewhere.
    const mid = k => x.log ? Math.exp(Math.log(x.lo) + (k + .5) / bins * (Math.log(x.hi) - Math.log(x.lo))) : x.lo + (k + .5) / bins * (x.hi - x.lo);
    if (s.fill) sh.forEach((v, k) => { if (v > 0) svg += `<rect x="${r.x + 2 + k * bw + .3}" y="${base - v / top * H}" width="${bw - .6}" height="${v / top * H}" fill="${s.fillAt ? s.fillAt(mid(k)) : s.fill}" fill-opacity="${s.opacity ?? .85}"/>`; });
    if (s.line) {
      let d = `M${r.x + 2},${base}`;
      sh.forEach((v, k) => { const yy = base - Math.min(v, top) / top * H; d += `L${r.x + 2 + k * bw},${yy}L${r.x + 2 + (k + 1) * bw},${yy}`; });
      d += `L${r.x + r.w - 2},${base}`;
      svg += `<path${s.cls ? ` class="${s.cls}"` : ''} d="${d}" fill="none" stroke="${s.line}" stroke-width="${s.weight ?? 1}" stroke-dasharray="${s.dash || ''}"/>`;
    }
  });
  svg += markLines(marks, x, r, base, H);
  svg += axis(x, base, label, { y: base, ticks: Math.max(3, Math.round(r.w / 75)) });
  if (ylabel) {
    // Round percentages up to the tallest bar.
    const pc = top * 100, st0 = pc / 2, p10 = 10 ** Math.floor(Math.log10(st0)), stp = [1, 2, 2.5, 5, 10].map(k => k * p10).find(v => v >= st0 * .8) || p10 * 10;
    const yt = Array.from({ length: Math.floor(pc / stp + 1e-9) + 1 }, (_, i) => [i * stp / 100, +(i * stp).toPrecision(3)]);
    svg += `<line x1="${r.x}" x2="${r.x}" y1="${base}" y2="${base - H}" stroke="${RULE}" stroke-width=".8"/>`
      + yt.map(([v, t]) => `<line x1="${r.x - 3}" x2="${r.x}" y1="${base - v / top * H}" y2="${base - v / top * H}" stroke="${MUTED}" stroke-width=".6"/><text class="tick" x="${r.x - 5}" y="${base - v / top * H + 3}" text-anchor="end">${t}</text>`).join('')
      + `<text class="axis" transform="translate(${r.x - YW + 6},${base - H / 2}) rotate(-90)" text-anchor="middle">${esc(ylabel)}</text>`;
  }
  if (x.short) svg += `<text class="tick" x="${r.x + r.w - 2}" y="${base - 3}" text-anchor="end">and above →</text>`;
  if (x.shortLo) svg += `<text class="tick" x="${r.x + 2}" y="${base - 3}">← and below</text>`;
  return { svg, x };
}

let smoothIds = 0;
/** The lettered marks of a histogram: a dotted line each, and the letters of marks closer than 8 px together in one label ("a, b"). */
function markLines(marks, x, r, base, H) {
  const at = marks.map(m => ({ t: m.t, mx: Math.max(r.x + 2, Math.min(x(m.v), r.x + r.w - 2)) })).sort((a, b) => a.mx - b.mx);
  let svg = '';
  for (const m of at) svg += `<line x1="${m.mx}" x2="${m.mx}" y1="${base}" y2="${base - H - 2}" stroke="${INK}" stroke-width=".6" stroke-dasharray="1.5 1.5"/>`;
  const runs = [];
  for (const m of at) { const last = runs.at(-1); if (last && m.mx - last.at(-1).mx < 8) last.push(m); else runs.push([m]); }
  for (const run of runs) {
    const mx = run.reduce((t, m) => t + m.mx, 0) / run.length, t = esc(run.map(m => m.t).join(', '));
    svg += `<text class="lab halo" x="${mx}" y="${r.y + 2}" text-anchor="middle" style="font-size:9px">${t}</text><text class="lab" x="${mx}" y="${r.y + 2}" text-anchor="middle" style="font-size:9px">${t}</text>`;
  }
  return svg;
}

/** The smooth form of hist: a density curve per series, filled ones with a gradient, on the same axis and marks. */
function smoothHist(r, { series, x, H, base, marks, label, ylabel, YW, floor }) {
  const n = 160, dens = series.map(s => smoothDensity(s.values || [], x, n, floor));
  const top = Math.max(1e-12, ...dens.filter(Boolean).flat());
  // Room above the highest curve for the letters of the marks.
  const room = marks.length ? 14 : 0;
  const px = k => r.x + 2 + k / (n - 1) * (r.w - 4), py = d => base - d / top * (H - room);
  const at = k => x.log ? Math.exp(Math.log(x.lo) + k / (n - 1) * (Math.log(x.hi) - Math.log(x.lo))) : x.lo + k / (n - 1) * (x.hi - x.lo);
  let svg = '';
  series.forEach((s, i) => {
    const d = dens[i]; if (!d) return;
    const pts = d.map((v, k) => `${px(k).toFixed(1)},${py(v).toFixed(1)}`).join('L');
    if (s.fill) {
      const id = `sh${++smoothIds}`;
      const stops = s.fillAt ? Array.from({ length: 17 }, (_, j) => `<stop offset="${j / 16}" stop-color="${s.fillAt(at(j / 16 * (n - 1)))}"/>`).join('') : `<stop offset="0" stop-color="${s.fill}"/>`;
      svg += `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${px(0)}" x2="${px(n - 1)}" y1="0" y2="0">${stops}</linearGradient></defs>`
        + `<path d="M${px(0)},${base}L${pts}L${px(n - 1)},${base}Z" fill="url(#${id})" fill-opacity="${s.opacity ?? .85}"/>`;
    }
    if (s.line) svg += `<path d="M${pts}" fill="none" stroke="${s.line}" stroke-width="${s.weight ?? 1}" stroke-dasharray="${s.dash || ''}"/>`;
  });
  svg += markLines(marks, x, r, base, H);
  svg += axis(x, base, label, { y: base, ticks: Math.max(3, Math.round(r.w / 75)) });
  if (ylabel) svg += `<line x1="${r.x}" x2="${r.x}" y1="${base}" y2="${base - H}" stroke="${RULE}" stroke-width=".8"/>`
    + `<text class="axis" transform="translate(${r.x - YW + 10},${base - H / 2}) rotate(-90)" text-anchor="middle">${esc(ylabel)}</text>`;
  return { svg, x };
}

/** A small swatch and name: the key to a structure's colour. */
export function chip(x, y, colour, name, { size = 7, cls = 'name' } = {}) {
  return `<rect x="${x}" y="${y - size + 1}" width="${size}" height="${size}" rx="1.5" fill="${colour}"/>`
    + `<text class="${cls}" x="${x + size + 4}" y="${y}" fill="${INK}">${esc(name)}</text>`;
}

/** Group key: the marks for each group, by name. With a width, entries that would pass it start a row above. */
/** How many lines groupKey takes for these names in this width. */
export function groupKeyLines(names, width) {
  let lines = 1, used = 0;
  for (const n of names) { const w = 32 + n.length * 5; if (used && used + w > width) { lines++; used = 0; } used += w; }
  return lines;
}

export function groupKey(x, y, names, { width = Infinity, down = false } = {}) {
  const rows = [[]];
  let used = 0;
  for (const [i, n] of names.entries()) {
    const w = 32 + n.length * 5;
    if (used && used + w > width) { rows.unshift([]); used = 0; }
    rows[0].push([i, n]); used += w;
  }
  if (rows.length > 1) rows.reverse();
  // Rows that do not fit go above the first (the default, for a key under a heading) or below it.
  return rows.map((r, k) => keyRow(x, down ? y + k * 11 : y - (rows.length - 1 - k) * 11, r)).join('');
}

function keyRow(x, y, entries) {
  let s = '', cx = x;
  entries.forEach(([i, n]) => {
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

/**
 * Lines over a shared x, each labelled at its right end. series: [{ pts: [[x, y]], colour, dash, open, name }].
 * ref draws a reference line across, band a shaded range around it.
 */
export function lines(r, { series, xlog = false, xlo, xhi, ylo, yhi, ref = null, band = null, xlabel = '', ylabel = '', reverse = false, yfmt = null, xticks = null, yticks = null, minSpan = 0 }) {
  const ys = series.flatMap(s => s.pts.map(p => p[1])).concat(ref != null ? [ref] : []).concat(band || []);
  let lo = ylo ?? Math.min(...ys), hi = yhi ?? Math.max(...ys);
  // A range never narrower than minSpan around the reference, so agreement to rounding does not read as a swing.
  if (ref != null && minSpan) { lo = Math.min(lo, ref - minSpan / 2); hi = Math.max(hi, ref + minSpan / 2); }
  const pad = (hi - lo) * .12 || .1; if (ylo == null) lo -= pad; if (yhi == null) hi += pad;
  const plotR = r.x + r.w - (series.some(s => s.name) ? 30 : 2);
  const base = scale(xlo, xhi, r.x + 4, plotR, xlog);
  // Reversed: the same scale read from the right, so finer voxels sit to the right.
  const x = reverse ? Object.assign(v => r.x + 4 + plotR - base(v), { lo: base.lo, hi: base.hi, log: base.log, ticks: n => { const t = base.ticks(n); x.dec = base.dec; return t; } }) : base;
  const yb = r.y + r.h - 20, yt = r.y + 4, y = v => yb - (v - lo) / (hi - lo) * (yb - yt);
  let s = '';
  if (band) s += `<rect x="${r.x + 4}" y="${y(band[1])}" width="${plotR - r.x - 4}" height="${Math.max(0, y(band[0]) - y(band[1]))}" fill="#ece8df"/>`;
  if (ref != null) s += `<line x1="${r.x + 4}" x2="${plotR}" y1="${y(ref)}" y2="${y(ref)}" stroke="${MUTED}" stroke-width=".7"/>`;
  // y ticks: the reference and the ends, in the reader's terms
  const yt3 = yticks || scale(lo, hi, 0, 1).ticks(2).filter(v => v > lo && v < hi);
  for (const v of yt3) s += `<text class="tick" x="${r.x + 1}" y="${y(v) + 2.5}" text-anchor="end">${yfmt ? yfmt(v) : fmt(v)}</text>`;
  const placed = [];
  for (const sr of series) {
    const pts = sr.pts.filter(p => Number.isFinite(p[1])).sort((a, b) => x(a[0]) - x(b[0]));
    if (!pts.length) continue;
    s += `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${x(p[0])},${y(Math.min(hi, Math.max(lo, p[1])))}`).join('')}" fill="none" stroke="${sr.colour}" stroke-width="1.1" stroke-dasharray="${sr.dash || ''}"/>`;
    for (const p of pts) {
      const out = p[1] > hi || p[1] < lo, py = y(Math.min(hi, Math.max(lo, p[1])));
      s += out ? `<path d="M${x(p[0]) - 2.4},${py + (p[1] > hi ? 2 : -2)}L${x(p[0])},${py + (p[1] > hi ? -2 : 2)}L${x(p[0]) + 2.4},${py + (p[1] > hi ? 2 : -2)}" fill="${sr.colour}"/>`
        : `<circle cx="${x(p[0])}" cy="${py}" r="1.9" fill="${sr.open ? '#fbfaf7' : sr.colour}" stroke="${sr.colour}" stroke-width=".9"/>`;
    }
    if (sr.name) {
      let ly = y(Math.min(hi, Math.max(lo, pts.at(-1)[1]))) + 3;
      while (placed.some(v => Math.abs(v - ly) < 8)) ly += 8;
      placed.push(ly);
      s += `<text class="tick" x="${plotR + 4}" y="${ly}" fill="${sr.colour}" style="fill:${sr.colour}">${esc(sr.name)}</text>`;
    }
  }
  if (xticks) { const t0 = x.ticks; x.ticks = () => xticks; s += axis(x, yb, '', { y: yb }); x.ticks = t0; } else s += axis(x, yb, '', { y: yb });
  if (xlabel) s += `<text class="axis" x="${plotR}" y="${yb + 19}" text-anchor="end">${esc(xlabel)}</text>`;
  if (ylabel) s += `<text class="lab" x="${r.x + 4}" y="${r.y - 4}">${esc(ylabel)}</text>`;
  return s;
}

/**
 * A row per object: a line from its 5th to its 95th percentile, a box over its middle half, a tick at its median.
 * rows: [{ q: [p5, p25, p50, p75, p95], y, g, me }], drawn on the scale x. An object with one value (a mask) is a dot.
 * The object the figure is about is drawn in the structure's colour, the others in ink; groups keep their marks.
 */
export function boxes(rows, x, { colour = INK, h = 5 } = {}) {
  let s = '';
  for (const r of rows) {
    if (!r.q || !r.q.every(Number.isFinite)) continue;
    const m = GROUP_MARK[(r.g || 0) % GROUP_MARK.length], c = r.me ? colour : (r.g ? m.stroke : INK);
    const [a, b, med, d, e] = r.q.map(v => x(Math.min(x.hi, Math.max(x.lo, v))));
    if (r.single) {
      s += `<circle cx="${med}" cy="${r.y}" r="2.4" fill="${r.me ? colour : m.fill}" stroke="${c}" stroke-width=".9"/>`;
      continue;
    }
    s += `<line x1="${a}" x2="${e}" y1="${r.y}" y2="${r.y}" stroke="${c}" stroke-width=".7" stroke-dasharray="${r.g ? m.dash : ''}"/>`
      + `<rect x="${b}" y="${r.y - h / 2}" width="${Math.max(.8, d - b)}" height="${h}" fill="${r.me ? colour : r.g ? PAPER_FILL : FAINT}" stroke="${c}" stroke-width=".8"/>`
      + `<line x1="${med}" x2="${med}" y1="${r.y - h / 2 - 1}" y2="${r.y + h / 2 + 1}" stroke="${INK}" stroke-width="1.4"/>`;
  }
  return s;
}
const PAPER_FILL = '#fbfaf7';

/** A scale wide enough for every row's 5th to 95th percentile, log where the values span orders of magnitude. */
export function boxScale(rows, x0, x1, { log = null, lo = null, hi = null } = {}) {
  const v = rows.flatMap(r => r.q ? [r.q[0], r.q[4]] : []).filter(Number.isFinite);
  let l = Math.min(...v), h = Math.max(...v);
  if (log == null) log = l > 0 && h / l > 30;
  if (!log) { const pad = (h - l) * .06 || Math.abs(h) * .1 || 1; l = l >= 0 && l - pad < 0 ? 0 : l - pad; h += pad; } else { l /= 1.2; h *= 1.2; }
  return scale(lo ?? l, hi ?? h, x0, x1, log);
}
