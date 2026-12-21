// What differs between two groups: the typical object of each group side by side at one scale, beside them the chosen
// measurement in full, and under them a card for each measurement that differs. A card picked becomes the chosen measurement.
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { strip, chip, GROUP_MARK, scale, stripWords } from '../kit/charts.js';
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
  // The cards: every measurement that differs at p < 0.05 after adjustment; when none does, the best few of each kind.
  const sig = diffs.filter(d => d.test && d.test.pMin <= .05 && d.test.p <= .05);
  const shown = all ? diffs.slice() : sig.length ? sig : shortList(diffs);
  const SECTIONS = [['own', `The ${R.noun} itself`], ['whole', 'Structures as a whole'], ['inst', 'Instances, the median per ' + R.noun], ['dist', 'Distances, the median per ' + R.noun]];
  const cards = SECTIONS.map(([k, t]) => ({ k, t, rows: shown.filter(d => kindOf(d) === k) })).filter(x => x.rows.length);
  const unit = R.by === 'file' ? 'file' : R.noun;
  const vals = d => R.units().filter(u => (u.group === gA || u.group === gB) && R.unitValue(d.m, u) != null)
    .map(u => ({ v: R.unitValue(d.m, u) * (d.m.word === 'share' ? 100 : 1), g: u.group === gA ? 0 : 1, me: u.objects.some(i => ids.includes(i)) }));

  // Layout: the two objects and the chosen measurement on top, the cards under them, four to a row.
  const pw = 214, ph = 262, TOP = 30 + ph + 44, DX = 2 * pw + 26, DW = W - DX;
  const CG = 10, CW = (W - 3 * CG) / 4, CH = 92, HEAD = 22;
  let y = TOP + 22;
  const place = [];
  for (const sct of cards) { y += HEAD; sct.y = y - 8; sct.rows.forEach((d, i) => place.push({ d, x: (i % 4) * (CW + CG), y: y + Math.floor(i / 4) * (CH + CG) })); y += Math.ceil(sct.rows.length / 4) * (CH + CG); }
  const H = y + 4;
  const fig = new Figure(host, { width: W, height: H, number, title: 'Where the groups differ' });
  const ids = [gA, gB].map(g => R.typical(R.objects.filter(o => o.group === g).map(o => o.object_id)));
  const shapes = await Promise.all(ids.map(id => shapesOf(R, id)));

  // One scale for both: the larger object sets it.
  const views = shapes.map(s => viewOf(s, R.mask, pw / ph, { dims: R.dims, margin: 1.03 }));
  const span = Math.max(...views.map(v => v.span));
  // The best card is chosen at first; a card clicked brings its structure forward, shaded by that measurement.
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
      drawShapes(p, sh, { mask: R.mask, colours: cols, dims: R.dims,
        style: n => !focus || own(n) || n === R.mask ? {} : n === landmark ? { colour: '#bab4a9' } : { show: false } });
      if (turned) p.setTurned(true);
      p.draw();
    });
    fig.layers.static = inkAll();
    fig.paint();
  };

  // The chosen measurement beside the objects: for a measurement of instances, the values of every instance in each group
  // as a density, the upper half for one group and the lower half for the other, each object counting equally; under it, one value
  // per object. For any other measurement, the values per object alone.
  async function detailOf(d) {
    const x0 = DX, top = 30, st = d.m.structure;
    let s = chip(x0, top + 6, colours[st], pretty(st), { cls: 'name' });
    wrap(d.m.word === 'share' ? `share of the ${R.noun}, %` : d.m.label, DW - 14).forEach((l, i) => { s += `<text class="sub" x="${x0 + 11}" y="${top + 18 + i * 9.5}">${esc(l)}</text>`; });
    const per = vals(d), inst = /^(inst|dist):/.test(d.m.key);
    let pooled = null;
    if (inst) {
      if (!instCache.has(d.m.key)) {
        const objs = R.objects.filter(o => o.group === gA || o.group === gB).map(o => o.object_id);
        instCache.set(d.m.key, await valuesOf(R, d.m.key, objs));
      }
      const V = instCache.get(d.m.key);
      pooled = [gA, gB].map(g => {
        const v = [], w = [];
        for (const o of R.objects.filter(o => o.group === g)) { const m = V?.per[o.object_id]; if (!m?.size) continue; for (const x of m.values()) if (Number.isFinite(x)) { v.push(x); w.push(1 / m.size); } }
        return { v, w };
      });
    } else if ([0, 1].every(g => per.filter(p => p.g === g).length >= 5)) {
      // Enough values per group: the curves are drawn from the values per object.
      pooled = [0, 1].map(g => { const v = per.filter(p => p.g === g).map(p => p.v); return { v, w: v.map(() => 1) }; });
    }
    // One axis for the density and the values per object: the 2nd to the 98th percentile of all the values drawn.
    const all = [...(pooled ? pooled.flatMap(p => p.v) : []), ...per.map(p => p.v)].filter(Number.isFinite).sort((p, q) => p - q);
    if (!all.length) return s;
    const qq = f => all[Math.min(all.length - 1, Math.floor(f * all.length))];
    let lo = qq(.01), hi = qq(.99);
    for (const p of per) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
    if (!(hi > lo)) { hi = lo + (Math.abs(lo) || 1); }
    const log = lo > 0 && hi / lo > 8;
    // A margin on both sides, so the curves come down to the line before the axis ends.
    if (pooled) {
      // Few values make wide curves: a curve from one value per object needs the wider margin.
      const f = inst ? .08 : .25;
      if (log) { const r = (hi / lo) ** f; lo /= r; hi *= r; }
      else { const m = (hi - lo) * f; lo = all[0] >= 0 ? Math.max(0, lo - m) : lo - m; hi += m; }
    }
    const X = scale(lo, hi, x0 + 6, x0 + DW - 6, log);
    const mid = top + 104, amp = 52;
    if (pooled) {
      pooled.forEach((p, gi) => {
        const dd = density(p.v, p.w, X.lo, X.hi, log);
        if (!dd) return;
        const sign = gi ? 1 : -1, n = dd.length;
        const pts = dd.map((v, k) => { const t = log ? Math.exp(Math.log(X.lo) + k / (n - 1) * (Math.log(X.hi) - Math.log(X.lo))) : X.lo + k / (n - 1) * (X.hi - X.lo); return `${X(t).toFixed(1)},${(mid + sign * v * amp).toFixed(1)}`; });
        s += `<path d="M${X(X.lo).toFixed(1)},${mid}L${pts.join('L')}L${X(X.hi).toFixed(1)},${mid}Z" fill="${colours[st]}" fill-opacity="${gi ? .14 : .45}" stroke="${INK}" stroke-width="${gi ? 1 : .8}" stroke-dasharray="${GROUP_MARK[gi].dash}"/>`;
      });
      s += `<line x1="${X(X.lo)}" x2="${X(X.hi)}" y1="${mid}" y2="${mid}" stroke="${INK}" stroke-width=".6"/>`
        + `<text class="tick" x="${x0}" y="${top + 42}">${inst ? 'every instance' : `every ${esc(unit)}`}, as a density: ${esc(gA)} above the line, ${esc(gB)} below</text>`;
    }
    // The values per object, a row per group, on the same axis.
    const sy = pooled ? mid + amp + 14 : top + 50;
    // Without curves the values per object are the whole plot, drawn larger.
    const RH = !pooled ? 16 : per.length > 24 ? 10 : 7;
    s += `<text class="tick" x="${x0}" y="${sy - 3}">${inst ? `the median of each ${esc(unit)}` : `one value per ${esc(unit)}`}</text>`;
    s += strip({ x: x0, y: sy, w: DW, h: 2 * RH + 4 }, { values: per, groups: 2, rowH: RH, lo: X.lo, hi: X.hi, log }).svg.replace(/<text class="axis"[^>]*>[^<]*<\/text>/g, '');
    // How far the groups separate, under it.
    if (!few) {
      const by = sy + 2 * RH + 34, bx = scale(-1, 1, x0 + 40, x0 + DW - 40), m0 = bx(0);
      s += `<line x1="${bx(-1)}" x2="${bx(1)}" y1="${by}" y2="${by}" stroke="${RULE}"/><line x1="${m0}" x2="${m0}" y1="${by - 6}" y2="${by + 6}" stroke="${MUTED}" stroke-width=".6"/>`
        + `<rect x="${Math.min(m0, bx(d.delta))}" y="${by - 4}" width="${Math.abs(bx(d.delta) - m0)}" height="8" fill="${INK}"/>`
        + `<text class="tick" x="${bx(-1)}" y="${by + 16}">← higher in ${esc(gB)}</text><text class="tick" x="${bx(1)}" y="${by + 16}" text-anchor="end">higher in ${esc(gA)} →</text>`
        + `<text class="tick" x="${m0}" y="${by - 9}" text-anchor="middle">Cliff's delta${pText(d.test) ? ` · ${pText(d.test)}` : ''}</text>`;
    }
    return s;
  }

  const inkAll = () => {
    let s = painted ? painted.key(0, 30 + ph + 6) : '';
    [gA, gB].forEach((g, i) => {
      const m = GROUP_MARK[i];
      s += `<circle cx="${i * (pw + 10) + 4}" cy="${10}" r="3" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".9"/>`
        + `<text class="ptitle" x="${i * (pw + 10) + 12}" y="${14}">${esc(g)}</text><text class="sub" x="${i * (pw + 10) + 12}" y="${25}">${esc(fitName(R.byId[ids[i]].name, pw - 14, 5))}</text>`;
    });
    s += detail;
    s += `<text class="ptitle" x="0" y="${TOP + 12}">${all ? 'Every measurement' : sig.length ? 'The measurements that differ, p < 0.05 after adjustment' : 'The measurements that differ most'}</text>`;
    for (const sct of cards) s += `<text class="axis" x="0" y="${sct.y}" style="font-style:italic">${esc(sct.t)}</text><line x1="0" x2="${W}" y1="${sct.y + 3}" y2="${sct.y + 3}" stroke="${RULE}" stroke-width=".6"/>`;
    place.forEach(({ d, x, y }, k) => {
      const st = d.m.structure, on = d === row;
      s += `<rect x="${x}" y="${y}" width="${CW}" height="${CH}" rx="5" fill="${on ? '#efece5' : '#fff'}" stroke="${on ? INK : RULE}" stroke-width="${on ? 1.1 : .8}"/>`;
      s += chip(x + 8, y + 12, colours[st], pretty(st), { cls: 'name' });
      wrap(d.m.word === 'share' ? `share of the ${R.noun}, %` : d.m.label, CW - 24).forEach((l, i) => { s += `<text class="sub" x="${x + 19}" y="${y + 24 + i * 9.5}">${esc(l)}</text>`; });
      const per = vals(d), RH = per.length > 24 ? 7 : 5;
      s += strip({ x: x + 6, y: y + 44, w: CW - 12, h: 2 * RH + 4 }, { values: per, groups: 2, rowH: RH }).svg.replace(/<text class="axis"[^>]*>[^<]*<\/text>/g, '');
      if (!few) {
        const bx = scale(-1, 1, x + 8, x + 58), m0 = bx(0);
        s += `<line x1="${bx(-1)}" x2="${bx(1)}" y1="${y + CH - 10}" y2="${y + CH - 10}" stroke="${RULE}"/><line x1="${m0}" x2="${m0}" y1="${y + CH - 14}" y2="${y + CH - 6}" stroke="${MUTED}" stroke-width=".6"/>`
          + `<rect x="${Math.min(m0, bx(d.delta))}" y="${y + CH - 13}" width="${Math.abs(bx(d.delta) - m0)}" height="6" fill="${INK}"/>`;
        if (pText(d.test)) s += `<text class="tick" x="${x + CW - 8}" y="${y + CH - 7}" text-anchor="end">${pText(d.test)}</text>`;
      }
      s += `<rect class="hit" data-k="${k}" x="${x}" y="${y}" width="${CW}" height="${CH}" fill="transparent" style="cursor:pointer"/>`;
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
  const tested = shown.some(d => pText(d.test));
  const inst = row && /^(inst|dist):/.test(row.m.key);
  fig.setCaption(`<b>${esc(number)} | Where ${esc(gA)} and ${esc(gB)} differ.</b> At the top left is the ${esc(R.noun)} of each group that lies closest to its group's median, drawn at one scale${R.dims === 3 ? ' and cut open' : ''}. They show the structure of the chosen card${inst ? ', with each instance shaded by the measurement as in the key under them' : ''}, and the largest other structure in grey.
    At the top right is the chosen measurement. The curves give the distribution of the values in each group, ${esc(gA)} above the line and ${esc(gB)} below it, as a kernel density estimate. For a measurement of instances they hold every instance, with every ${esc(R.noun)} counting equally, and otherwise one value per ${esc(unit)}. Under them is one value per ${esc(unit)} for each group (filled for ${esc(gA)}, open for ${esc(gB)}), with ${stripWords(R, unit)}, and the drawn ${esc(R.noun)}s are ringed.
    ${few
      ? `The cards show the measurements of each kind on which the group medians lie furthest apart, relative to the size of the values. With fewer than two ${esc(unit)}s in a group, no test or effect size can be computed.`
      : `The bar gives Cliff's delta, which is the probability that a ${esc(unit)} of ${esc(gA)} has the larger value, minus the probability that a ${esc(unit)} of ${esc(gB)} has. It is 1 when every ${esc(unit)} of ${esc(gA)} is larger and −1 when every one is smaller.
        The p value is that of a two-sided Mann–Whitney U test on one value per ${esc(unit)}, adjusted with the Holm method for the number of measurements tested. ${all ? 'The cards show every measurement.' : sig.length ? 'The cards show every measurement with an adjusted p value below 0.05, sorted by kind and ranked by Cliff\'s delta.' : `No measurement reaches an adjusted p value below 0.05${tested ? '' : ` with this number of ${esc(unit)}s`}, so the cards show the best three of each kind, ranked by Cliff's delta.`}`}
    Clicking a card shows that measurement at the top.${R.by === 'file' ? ` Each file is represented by the median of its ${esc(R.noun)}s.` : ''}${R.cutNote}`);
  return fig;
}
