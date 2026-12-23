// What differs between two groups: the typical object of each group side by side at one scale, beside them the chosen
// measurement in full, and under them a list of the measurements that differ, in one aligned column. A row picked becomes the chosen measurement.
import { capNote } from '../kit/data.js';
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { niceRange, strip, chip, axis, GROUP_MARK, scale, stripWords } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { INK, MUTED, RULE, pretty, fitName } from '../kit/style.js';
import { mannWhitney, holm, pText } from '../kit/stats.js';
import { groupsAll, groupsMatrix, MATRIX_FROM, shortList, kindOf } from './groupsmany.js';
import { colourBy, valuesOf } from '../kit/values.js';

const W = 720;

export async function groupsFigure(host, R, opts = {}) {
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  let { a = null, b = null, all = chosen('groups', 'all') === '1' } = opts;
  // Three groups or more: all of them at once (a matrix past eight), unless two are picked to set against each other.
  let together = R.groups.length > 2;
  const kept = (chosen('groups', 'pair') || '').split('~');
  if (kept.length === 2 && kept.every(g => R.groups.includes(g))) { [a, b] = kept; together = false; }
  const keep = () => { choose('groups', 'pair', together || R.groups.length <= 2 ? null : `${a}~${b}`); choose('groups', 'all', all ? '1' : null); };
  const pairs = () => {
    const sel = document.createElement('select');
    sel.innerHTML = `<option value="">every group</option>` + R.groups.flatMap((g, i) => R.groups.slice(i + 1).map(h =>
      `<option value="${esc(g)}\u0000${esc(h)}" ${!together && a === g && b === h ? 'selected' : ''}>${esc(g)} against ${esc(h)}</option>`)).join('');
    sel.onchange = () => { if (!sel.value) together = true; else { together = false; [a, b] = sel.value.split('\u0000'); } keep(); draw(); };
    return sel;
  };
  const draw = async () => {
    wrap.innerHTML = '';
    if (together) {
      const fig = R.groups.length >= MATRIX_FROM
        ? await groupsMatrix(wrap, R, { ...opts, all, onAll: v => { all = v; keep(); draw(); } })
        : await groupsAll(wrap, R, { ...opts, all, onAll: v => { all = v; keep(); draw(); } });
      if (R.groups.length <= 12) fig.controls.prepend(pairs(), ' ');
      return;
    }
    const fig = await build(wrap, R, { ...opts, a, b, all });
    if (R.groups.length > 2) fig.controls.append(pairs(), ' ');
    const n = document.createElement('select');
    n.innerHTML = `<option value="">the largest differences</option><option value="all" ${all ? 'selected' : ''}>every measurement</option>`;
    n.onchange = () => { all = !!n.value; keep(); draw(); };
    fig.controls.append(n);
  };
  await draw();
}

/** The title of the colour key: the structure, the measurement of each instance and its unit. */
function keyTitle(row) {
  const [word, unit] = row.m.label.replace(/^median /, '').split(/, (?=[^,]*$)/);
  return `${pretty(row.m.structure)}, each instance: ${word}${unit ? `, ${unit}` : ''}`;
}

/** Words of a label in lines of at most w pixels at the small text size; at most n lines, the last cut short. */
function wrap(text, w, n = 2) {
  const lines = [''];
  for (const t of text.split(' ')) { const l = lines.at(-1); if (l && (l + ' ' + t).length * 4.75 > w) lines.push(t); else lines[lines.length - 1] = l ? l + ' ' + t : t; }
  return lines.length > n ? [...lines.slice(0, n - 1), lines[n - 1] + '…'] : lines;
}

/**
 * A density of values on a grid of n points over [lo, hi] (on the log of the values when log), each value with its weight,
 * by a Gaussian kernel with Silverman's bandwidth. Returns the densities, scaled to a peak of 1.
 */
function density(vals, wts, lo, hi, log, n = 72) {
  const f = log ? Math.log : x => x, a = f(lo), b = f(hi);
  const x = vals.map(f), W0 = wts.reduce((s, w) => s + w, 0);
  if (!(W0 > 0) || !(b > a)) return null;
  const mean = x.reduce((s, v, i) => s + v * wts[i], 0) / W0;
  const sd = Math.sqrt(x.reduce((s, v, i) => s + wts[i] * (v - mean) ** 2, 0) / W0) || (b - a) / 10;
  const h = Math.max((b - a) / 60, 1.06 * sd * Math.min(x.length, 400) ** -.2);
  const out = Array.from({ length: n }, (_, k) => { const g = a + (k / (n - 1)) * (b - a); let d = 0; x.forEach((v, i) => { d += wts[i] * Math.exp(-(((g - v) / h) ** 2) / 2); }); return d; });
  const top = Math.max(...out);
  return top > 0 ? out.map(d => d / top) : null;
}

async function build(host, R, { number = 'Figure 3', colours, a = null, b = null, all = false } = {}) {
  const [gA, gB] = [a || R.groups[0], b || (R.groups[1] === a ? R.groups[0] : R.groups[1])];
  // With fewer than two in a group nothing can be ranked by overlap or tested: the measurements are ranked by how far apart the groups lie.
  let diffs = R.differences(gA, gB);
  const few = !diffs.length;
  if (few) diffs = R.differences(gA, gB, { few: true });
  // Each measurement tested between the groups, one value per object, adjusted over every measurement listed.
  else holm(diffs.map(d => d.test = mannWhitney(d.a, d.b)));
  // The list: every measurement that differs at p < 0.05 after adjustment; when none does, the best few of each kind.
  const sig = diffs.filter(d => d.test && d.test.pMin <= .05 && d.test.p <= .05);
  const shown = all ? diffs.slice() : sig.length ? sig : shortList(diffs);
  const SECTIONS = [['own', `The ${R.noun} itself`], ['whole', 'Structures as a whole'], ['inst', 'Instances, the median per ' + (R.by === 'file' ? 'file' : R.noun)], ['dist', 'Distances, the median per ' + (R.by === 'file' ? 'file' : R.noun)]];
  const tested = shown.some(d => pText(d.test));
  const sections = SECTIONS.map(([k, t]) => ({ k, t, rows: shown.filter(d => kindOf(d) === k) })).filter(x => x.rows.length);
  const unit = R.by === 'file' ? 'file' : R.noun;
  const vals = d => R.units().filter(u => (u.group === gA || u.group === gB) && R.unitValue(d.m, u) != null)
    .map(u => ({ v: R.unitValue(d.m, u) * (d.m.word === 'share' ? 100 : 1), g: u.group === gA ? 0 : 1, me: u.objects.some(i => ids.includes(i)) }));

  // Layout: the two objects and the chosen measurement on top; under them the measurements as one aligned list, each row its name,
  // the two groups as a strip, Cliff's delta as a bar on one scale for every row, and the p value. One column, so every bar sits on
  // the same scale straight under the one above it, and the direction reads down the list.
  const pw = 214, ph = 262, TOP = 30 + ph + 44, DX = 2 * pw + 26, DW = W - DX;
  const CW = W, RH = 40, HEAD = 24, KEYH = 34;
  const LX = 0, SX = 190, SW = 220, BX = SX + SW + 40, BW = 190, PX = CW;
  let y = TOP + 22 + (few ? 0 : KEYH);
  const place = [];
  for (const sct of sections) {
    y += HEAD; sct.y = y - 12;
    sct.rows.forEach((d, i) => place.push({ d, x: 0, y: y + i * RH }));
    y += sct.rows.length * RH;
  }
  const H = y + 4;
  const fig = new Figure(host, { width: W, height: H, number, title: 'Differences between groups' });
  const ids = [gA, gB].map(g => R.typical(R.objects.filter(o => o.group === g).map(o => o.object_id)));
  const shapes = await Promise.all(ids.map(id => shapesOf(R, id)));

  // One scale for both: the larger object sets it.
  const views = shapes.map(s => viewOf(s, R.mask, pw / ph, { dims: R.dims, margin: 1.03 }));
  const span = Math.max(...views.map(v => v.span));
  // The best row is chosen at first; a row clicked brings its structure forward, shaded by that measurement.
  let row = shown[0] || null, painted = null, detail = '';
  const landmark = R.structures.find(x => x.kind !== 'label' && x.name !== R.mask)?.name;
  const panels = ids.map((id, i) => fig.panel3d({ x: i * (pw + 10), y: 30, w: pw, h: ph }, { view: { ...views[i], span }, cut: R.dims === 3, slab: span * .16, bar: i === 0 }));
  // Lights survive a redraw: keep them aside.
  for (const p of panels) p.lights = p.scene.children.slice();
  const instCache = new Map();
  const redraw = async () => {
    const focus = row ? row.m.structure : null;
    // Only a measurement of instances is shaded: a value per object reads from the dots, and the structure stays in its own colour.
    painted = row && /^(inst|dist):/.test(row.m.key) ? await colourBy(R, row.m.key, ids, shapes, colours, keyTitle(row)) : null;
    detail = row ? await detailOf(row) : '';
    panels.forEach((p, i) => {
      p.scene.children.slice().forEach(c => { if (!p.lights.includes(c)) p.scene.remove(c); });
      const turned = p.turned; p.setTurned(false); p.outside = []; p.mats = [];
      // The structure in focus, shaded by the measurement; the largest other single structure stays as a grey landmark; the rest are left out.
      const sh = painted ? painted.panels[i].shapes : shapes[i], cols = painted ? painted.panels[i].colours : colours;
      const own = n => n === focus || n.startsWith(focus + '\u0000');
      drawShapes(p, sh, { mask: R.mask, colours: cols, dims: R.dims, order: R.order,
        style: n => !focus || own(n) || n === R.mask ? {} : n === landmark ? { colour: '#bab4a9' } : { show: false } });
      if (turned) p.setTurned(true);
      p.draw();
    });
    fig.layers.static = inkAll();
    fig.paint();
  };

  // The chosen measurement beside the objects, as one raincloud plot: a row per group, each with the distribution of its values
  // as a curve, its objects as dots under the curve and its median as a line through both. For a measurement of instances the
  // curve holds every instance of the group, each object counting equally, and the dots are the objects' medians.
  async function detailOf(d) {
    const x0 = DX, top = 30, st = d.m.structure, hue = colours[st] || MUTED;
    // What is shown, said plainly at the head: the structure and the measurement, and how to pick another.
    let s = `<text class="sub" x="${x0}" y="${top - 6}" style="fill:${MUTED}">Shown: the row picked below (click another to change it)</text>`
      + chip(x0, top + 7, hue, pretty(st), { cls: 'name' });
    const title = d.m.word === 'share' ? `share of the ${R.noun}, %` : d.m.label;
    wrap(title, DW - 14).forEach((l, i) => { s += `<text class="lab" x="${x0 + 11}" y="${top + 20 + i * 11}">${esc(l)}</text>`; });
    const per = vals(d), inst = /^(inst|dist):/.test(d.m.key);
    let curves = null;
    if (inst) {
      if (!instCache.has(d.m.key)) {
        const objs = R.objects.filter(o => o.group === gA || o.group === gB).map(o => o.object_id);
        instCache.set(d.m.key, await valuesOf(R, d.m.key, objs));
      }
      const V = instCache.get(d.m.key);
      curves = [gA, gB].map(g => {
        const v = [], w = [];
        for (const o of R.objects.filter(o => o.group === g)) { const m = V?.per[o.object_id]; if (!m?.size) continue; for (const x of m.values()) if (Number.isFinite(x)) { v.push(x); w.push(1 / m.size); } }
        return { v, w };
      });
    } else if ([0, 1].every(g => per.filter(p => p.g === g).length >= 5)) {
      curves = [0, 1].map(g => { const v = per.filter(p => p.g === g).map(p => p.v); return { v, w: v.map(() => 1) }; });
    }
    // One axis for curves and dots, its ends rounded outwards to tick values. It spans every dot and the middle 99% of the values under
    // the curves; the share of instances beyond either end is written at that end of each curve.
    const under = (curves ? curves.flatMap(c => c.v) : []).filter(Number.isFinite).sort((p, q) => p - q);
    const all = [...(under.length ? [under[Math.floor(under.length * .005)], under[Math.ceil(under.length * .995) - 1]] : []),
      ...per.map(p => p.v)].filter(Number.isFinite).sort((p, q) => p - q);
    if (!all.length) return s;
    let lo = all[0], hi = all.at(-1);
    if (!(hi > lo)) hi = lo + (Math.abs(lo) || 1);
    const log = lo > 0 && hi / lo > 8;
    ({ lo, hi } = niceRange(lo, hi, log));
    // A distance never reads past the cap it was measured up to.
    if (R.reach != null && /dist/.test(d.m.key) && all.at(-1) <= R.reach * 1.001) hi = Math.min(hi, +R.reach);
    const X = scale(lo, hi, x0 + 4, x0 + DW - 4, log);

    // Two rows: the curve above a base line, the dots in a band under it.
    const y0 = top + 46, ROWH = curves ? 96 : 64, CURVE = curves ? 50 : 0, BAND = curves ? 26 : 40;
    const med = v => { const q = v.slice().sort((a, b) => a - b); return q.length ? (q[(q.length - 1) >> 1] + q[q.length >> 1]) / 2 : null; };
    const shades = [.6, .25];
    [gA, gB].forEach((g, gi) => {
      const ry = y0 + gi * ROWH, base = ry + 14 + CURVE;
      const mark = GROUP_MARK[gi];
      s += `<circle cx="${x0 + 3}" cy="${ry + 4}" r="3" fill="${mark.fill}" stroke="${INK}" stroke-width=".9"/><text class="name" x="${x0 + 10}" y="${ry + 8}">${esc(g)}</text>`;
      const mine = per.filter(p => p.g === gi);
      if (curves) {
        const c = curves[gi], dd = density(c.v, c.w, X.lo, X.hi, log);
        if (dd) {
          const n = dd.length, at = k => log ? Math.exp(Math.log(X.lo) + k / (n - 1) * (Math.log(X.hi) - Math.log(X.lo))) : X.lo + k / (n - 1) * (X.hi - X.lo);
          const pts = dd.map((v, k) => `${X(at(k)).toFixed(1)},${(base - v * CURVE).toFixed(1)}`);
          s += `<path d="M${X(X.lo).toFixed(1)},${base}L${pts.join('L')}L${X(X.hi).toFixed(1)},${base}Z" fill="${hue}" fill-opacity="${shades[gi]}" stroke="${INK}" stroke-width=".9"/>`;
        }
        // The middle half of the curve's values as a thick stroke on its base line.
        const sorted = c.v.map((v, i) => [v, c.w[i]]).sort((a, b) => a[0] - b[0]), W0 = sorted.reduce((t, p) => t + p[1], 0);
        const wq = q => { let acc = 0; for (const [v, w] of sorted) { acc += w; if (acc >= q * W0) return v; } return sorted.at(-1)?.[0]; };
        if (sorted.length) s += `<line x1="${X(wq(.25))}" x2="${X(wq(.75))}" y1="${base}" y2="${base}" stroke="${INK}" stroke-width="3"/>`;
        const pct = f => { const v = 100 * sorted.filter(([x]) => f(x)).reduce((t, p) => t + p[1], 0) / (W0 || 1); return v >= 1 ? Math.round(v) : +v.toPrecision(1); };
        const below = pct(x => x < X.lo), above = pct(x => x > X.hi);
        if (above > 0) s += `<text class="tick" x="${X(X.hi)}" y="${base - 4}" text-anchor="end">${above}% beyond ›</text>`;
        if (below > 0) s += `<text class="tick" x="${X(X.lo)}" y="${base - 4}">‹ ${below}% below</text>`;
      }
      s += `<line x1="${X(X.lo)}" x2="${X(X.hi)}" y1="${base}" y2="${base}" stroke="${RULE}" stroke-width=".8"/>`;
      // The objects as dots, spread over the band in a fixed order so the picture does not change between draws.
      const r = mine.length > 40 ? 2.2 : mine.length > 12 ? 2.8 : 3.6;
      mine.forEach((p, i) => {
        const jy = base + 6 + ((i * 0.618034) % 1) * (BAND - 10);
        s += `<circle cx="${X(p.v).toFixed(1)}" cy="${jy.toFixed(1)}" r="${r}" fill="${gi ? '#fff' : INK}" fill-opacity="${gi ? 1 : .75}" stroke="${INK}" stroke-width=".8"/>`;
        if (p.me) s += `<circle cx="${X(p.v).toFixed(1)}" cy="${jy.toFixed(1)}" r="${r + 2.6}" fill="none" stroke="${INK}" stroke-width=".9"/>`;
      });
      // The median of the curve (or of the objects) as a line through the row.
      const m = curves ? (() => { const c = curves[gi], sorted = c.v.map((v, i) => [v, c.w[i]]).sort((a, b) => a[0] - b[0]), W0 = sorted.reduce((t, p) => t + p[1], 0); let acc = 0; for (const [v, w] of sorted) { acc += w; if (acc >= W0 / 2) return v; } return null; })() : med(mine.map(p => p.v));
      if (m != null) s += `<line x1="${X(m)}" x2="${X(m)}" y1="${base - CURVE - 2}" y2="${base + BAND - 2}" stroke="${INK}" stroke-width="1.4"/>`;
    });
    const ay = y0 + 2 * ROWH - 4;
    const [word, unitLabel] = title.replace(/^median /, '').split(/, (?=[^,]*$)/);
    s += axis(X, null, '', { y: ay, ticks: 4 }) + `<text class="axis" x="${x0 + DW}" y="${ay + 22}" text-anchor="end">${esc(inst ? `${word} of each instance` : word)}${unitLabel ? `, ${esc(unitLabel)}` : ''}${log ? ', log scale' : ''}</text>`;
    if (!few) s += `<text class="tick" x="${x0}" y="${ay + 36}">Cliff's delta ${d.delta >= 0 ? '+' : '−'}${Math.abs(d.delta).toFixed(2)}${pText(d.test) ? ` · ${pText(d.test)}` : ''}, ${d.delta >= 0 ? `higher in ${esc(gA)}` : `higher in ${esc(gB)}`}</text>`;
    return s;
  }

  const inkAll = () => {
    // Under the drawings, what they show: the instances shaded by the measurement (with its key), or the structure in its own colour.
    let s = painted ? painted.key(0, 30 + ph + 6)
      : row ? `<text class="sub" x="0" y="${30 + ph + 16}">${esc(pretty(row.m.structure))} in the typical ${esc(R.noun)} of each group, in its own colour. The values of every ${esc(R.noun)} are on the right.</text>` : '';
    [gA, gB].forEach((g, i) => {
      const m = GROUP_MARK[i];
      s += `<circle cx="${i * (pw + 10) + 4}" cy="${10}" r="3" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".9"/>`
        + `<text class="ptitle" x="${i * (pw + 10) + 12}" y="${14}">${esc(g)}</text><text class="sub" x="${i * (pw + 10) + 12}" y="${25}">${esc(fitName(R.byId[ids[i]].name, pw - 14, 5))}</text>`;
    });
    s += detail;
    s += `<text class="ptitle" x="0" y="${TOP + 12}">${all ? 'All metrics' : sig.length ? 'Significant differences (adjusted p < 0.05)' : 'Largest differences'}</text>`;
    // Once over the list: what the bar is, and which group each side of it stands for, in that group's mark.
    if (!few) {
      const bx = scale(-1, 1, BX, BX + BW), ky = TOP + 30;
      s += `<text class="tick" x="${bx(0)}" y="${ky}" text-anchor="middle">Cliff's delta</text>`
        + `<rect x="${bx(-1)}" y="${ky + 6}" width="9" height="6" fill="${GROUP_MARK[1].fill}" stroke="${GROUP_MARK[1].stroke}" stroke-width=".9"/><text class="sub" x="${bx(-1) + 13}" y="${ky + 12}">higher in ${esc(gB)}</text>`
        + `<rect x="${bx(1) - 9}" y="${ky + 6}" width="9" height="6" fill="${INK}"/><text class="sub" x="${bx(1) - 13}" y="${ky + 12}" text-anchor="end">higher in ${esc(gA)}</text>`
        + `<text class="tick" x="${bx(-1)}" y="${ky + 24}" text-anchor="middle">−1</text><text class="tick" x="${bx(0)}" y="${ky + 24}" text-anchor="middle">0</text><text class="tick" x="${bx(1)}" y="${ky + 24}" text-anchor="middle">+1</text>`
        + (tested ? `<text class="tick" x="${PX}" y="${ky + 24}" text-anchor="end">p</text>` : '');
    }
    for (const sct of sections)
      s += `<text class="axis" x="0" y="${sct.y}" style="font-style:italic">${esc(sct.t)}</text><line x1="0" x2="${W}" y1="${sct.y + 3}" y2="${sct.y + 3}" stroke="${RULE}" stroke-width=".6"/>`;
    place.forEach(({ d, x, y }, k) => {
      const st = d.m.structure, on = d === row;
      if (on) s += `<rect x="${x - 4}" y="${y - 2}" width="${CW + 8}" height="${RH - 4}" rx="3" fill="#ece8df"/>`;
      s += chip(x + LX, y + 9, colours[st], pretty(st), { cls: 'name' });
      wrap(d.m.word === 'share' ? `share of the ${R.noun}, %` : d.m.label, SX - 16).slice(0, 2).forEach((l, i) => { s += `<text class="sub" x="${x + LX + 11}" y="${y + 20 + i * 9.5}">${esc(l)}</text>`; });
      const per = vals(d);
      s += strip({ x: x + SX, y: y + 2, w: SW, h: 20 }, { values: per, groups: 2, rowH: 9 }).svg.replace(/<text class="axis"[^>]*>[^<]*<\/text>/g, '');
      if (!few) {
        const bx = scale(-1, 1, x + BX, x + BX + BW), m0 = bx(0), by = y + 8;
        s += `<line x1="${bx(-1)}" x2="${bx(1)}" y1="${by + 3}" y2="${by + 3}" stroke="${RULE}"/><line x1="${m0}" x2="${m0}" y1="${by - 3}" y2="${by + 9}" stroke="${MUTED}" stroke-width=".6"/>`
          // Filled towards the first group, open towards the second: the marks of the dots in the strip.
          + `<rect x="${Math.min(m0, bx(d.delta))}" y="${by}" width="${Math.abs(bx(d.delta) - m0)}" height="6" fill="${d.delta >= 0 ? INK : GROUP_MARK[1].fill}" stroke="${INK}" stroke-width=".9"/>`;
        const pt = pText(d.test);
        if (pt) s += `<text class="tick" x="${x + PX}" y="${by + 6}" text-anchor="end">${esc(pt.replace(/^\*+ · /, ''))}</text>`;
      }
      s += `<rect class="hit" data-k="${k}" x="${x - 4}" y="${y - 2}" width="${CW + 8}" height="${RH - 4}" fill="transparent" style="cursor:pointer"/>`;
    });
    return s;
  };
  fig.svg.addEventListener('click', e => {
    const k = e.target.dataset?.k; if (k == null) return;
    const d = place[+k].d; if (d === row) return;
    row = d; redraw();
  });
  await redraw();
  fig.gA = gA; fig.gB = gB;
  const inst = row && /^(inst|dist):/.test(row.m.key);
  fig.setCaption(`<b>${esc(number)} | Differences between ${esc(gA)} and ${esc(gB)}.</b> Renderings show the ${esc(R.noun)} closest to the median of each group. In the raincloud plot, each dot is one ${esc(unit)}, shown with the density curve and the median. ${few ? `The list shows, for each type of metric, the metrics with the largest difference between the group medians.` : `Each row gives Cliff's delta and the p value of a two-sided Mann–Whitney U test with Holm adjustment over ${diffs.length} metrics.${sig.length ? '' : ' No metric reaches p < 0.05 after adjustment, so the metrics with the largest differences are shown.'}`} Selecting a row shows that metric at the top.` + (place.some(x => /^dist:/.test(x.d.m.key)) ? capNote(R) : ''));
  return fig;
}
