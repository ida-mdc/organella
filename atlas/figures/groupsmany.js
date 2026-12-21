// What differs between groups, for three groups or more.
//   all     (three to eight groups) the typical object of each group side by side at one scale, and beside every measurement a row per
//           group, ranked by how much of the spread the groups explain (Kruskal–Wallis ε²)
//   matrix  (more than eight) a measurement per row and a group per column, each square in how far the group's median lies from the
//           median of all, in the spread of all; ranked the same way
// Two groups are figures/groups.js: there a measurement can say which group is higher.
import { Figure, esc } from '../kit/figure.js';
import { strip, chip, GROUP_MARK, scale, BOXED } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { INK, MUTED, RULE, PAPER, pretty, fmt, fitName } from '../kit/style.js';
import { kruskal, holm, pText, quantile } from '../kit/stats.js';

const W = 720;
export const MATRIX_FROM = 9;

/** What a measurement is of: the object itself, a structure as a whole, its instances, or a distance. */
export const kindOf = d => { const k = d.m.key.split(':')[0]; return k === 'own' ? 'own' : k === 'inst' || k === 'dist' ? k : 'whole'; };

/**
 * The short list of a ranked list of differences: the best few of each kind, so that many differences of one kind never push
 * another kind out, and at most two measurements of one structure in a kind, so a kind is not one structure told several ways.
 */
export function shortList(diffs, perKind = 3) {
  const n = {}, per = {}, out = [];
  for (const d of diffs) {
    const k = kindOf(d), sk = k + '\u0000' + d.m.structure;
    if ((n[k] || 0) >= perKind || (per[sk] || 0) >= 2) continue;
    n[k] = (n[k] || 0) + 1; per[sk] = (per[sk] || 0) + 1; out.push(d);
  }
  return out;
}

/** Each measurement's values per group, one per unit, and the test across the groups, ranked by ε². */
export function ranked(R) {
  const units = R.units();
  const out = R.metrics.map(m => {
    const per = R.groups.map(g => units.filter(u => u.group === g).map(u => R.unitValue(m, u)).filter(v => v != null)
      .map(v => v * (m.word === 'share' ? 100 : 1)));
    if (per.some(v => v.length < 2)) return null;
    return { m, per, test: kruskal(per) };
  }).filter(d => d && d.test);
  holm(out.map(d => d.test));
  if (out.length) return out.sort((a, b) => b.test.eps2 - a.test.eps2);
  // Fewer than two in some group: no test; ranked by how far apart the groups' medians lie against their size.
  const med = v => quantile(v.slice().sort((x, y) => x - y), .5);
  return R.metrics.map(m => {
    const per = R.groups.map(g => units.filter(u => u.group === g).map(u => R.unitValue(m, u)).filter(v => v != null)
      .map(v => v * (m.word === 'share' ? 100 : 1)));
    if (per.some(v => !v.length)) return null;
    const ms = per.map(med), lo = Math.min(...ms), hi = Math.max(...ms), size = Math.abs(lo) + Math.abs(hi);
    return { m, per, test: null, score: size ? (hi - lo) / size : 0 };
  }).filter(Boolean).sort((a, b) => b.score - a.score);
}

const label = (R, d) => d.m.word === 'share' ? `share of the ${R.noun}, %` : d.m.label;

/** The end of the ε² bars' scale: the smallest of these that holds the largest value shown. */
const topOf = rows => [.05, .1, .2, .5, 1].find(t => t >= Math.max(0, ...rows.map(d => d.test?.eps2 ?? 0))) ?? 1;

/** ε² as a bar from 0 to top, with the test's p under it where this many values can reach 0.05. */
function effect(x, y, w, d, top = 1) {
  if (!d.test) return '';
  const bx = scale(0, top, x, x + w);
  return `<line x1="${bx(0)}" x2="${bx(1)}" y1="${y}" y2="${y}" stroke="${RULE}"/>`
    + `<rect x="${bx(0)}" y="${y - 3}" width="${Math.max(.8, bx(Math.min(top, d.test.eps2)) - bx(0))}" height="6" fill="${INK}"/>`
    + (pText(d.test) ? `<text class="tick" x="${x + w}" y="${y + 13}" text-anchor="end">${pText(d.test)}</text>` : '');
}

export async function groupsAll(host, R, { number, colours, all = false, onAll }) {
  const G = R.groups.length, diffs = ranked(R), rows = all ? diffs : shortList(diffs), eTop = topOf(rows);
  // Top: the typical object of each group, at one scale.
  const pw = W / G, ph = Math.min(170, Math.max(110, pw * .9)), top = 30;
  const rowH = 14 + G * 8, y0 = top + ph + 40;
  const H = y0 + rows.length * rowH + 34;
  const fig = new Figure(host, { width: W, height: H, number, title: 'Where the groups differ' });
  const n = document.createElement('select');
  n.innerHTML = `<option value="">the largest differences</option><option value="all" ${all ? 'selected' : ''}>every measurement</option>`;
  n.onchange = () => onAll(!!n.value);
  fig.controls.append(n);

  const ids = R.groups.map(g => R.typical(R.objects.filter(o => o.group === g).map(o => o.object_id)));
  const shapes = await Promise.all(ids.map(id => shapesOf(R, id)));
  const views = shapes.map(s => viewOf(s, R.mask, pw / ph, { dims: R.dims, margin: 1.04 }));
  const span = Math.max(...views.map(v => v.span));
  let focus = null;
  const landmark = R.structures.find(x => x.kind !== 'label' && x.name !== R.mask)?.name;
  const panels = ids.map((id, i) => fig.panel3d({ x: i * pw, y: top, w: pw - 6, h: ph }, { view: { ...views[i], span }, cut: R.dims === 3, slab: span * .16, bar: i === 0 }));
  for (const p of panels) p.lights = p.scene.children.slice();

  const x0 = 0, labW = 150, sx = labW + 6, ew = 90, sw = W - sx - ew - 22;
  const inkAll = () => {
    let s = '';
    R.groups.forEach((g, i) => {
      const m = GROUP_MARK[i % GROUP_MARK.length], x = i * pw;
      s += `<circle cx="${x + 4}" cy="10" r="3" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".9"/>`
        + `<text class="ptitle" x="${x + 12}" y="14">${esc(g)}</text><text class="sub" x="${x + 12}" y="25">${esc(fitName(R.byId[ids[i]].name, pw - 14, 5))}</text>`;
    });
    const many = R.groups.some(g => R.units().filter(u => u.group === g).length > BOXED);
    s += `<text class="axis" x="${sx}" y="${y0 - 14}">${R.by === 'file' ? `a ${many ? 'box' : 'dot'} per file, its ${esc(R.noun)}s' median` : many ? `a box per group, the drawn ${esc(R.noun)}s ringed` : `a dot per ${esc(R.noun)}, the drawn ones ringed`}</text>`
      + (rows.some(d => d.test) ? `<text class="axis" x="${W}" y="${y0 - 14}" text-anchor="end">explained by the groups</text>` : '');
    rows.forEach((d, k) => {
      const y = y0 + k * rowH, st = d.m.structure, on = st === focus;
      if (on) s += `<rect x="${x0 - 4}" y="${y - 4}" width="${W + 4}" height="${rowH - 2}" fill="#efece5"/>`;
      s += chip(x0, y + 6, colours[st], pretty(st), { cls: 'name' }) + `<text class="sub" x="${x0 + 11}" y="${y + 17}">${esc(label(R, d))}</text>`;
      const vals = [];
      R.units().forEach(u => { const gi = R.groups.indexOf(u.group), v = R.unitValue(d.m, u); if (gi >= 0 && v != null) vals.push({ v: v * (d.m.word === 'share' ? 100 : 1), g: gi, me: u.objects.some(i => ids.includes(i)) }); });
      s += strip({ x: sx, y: y - 2, w: sw, h: G * 8 }, { values: vals, groups: G, rowH: 8 }).svg;
      s += effect(W - ew, y + 4, ew, d, eTop);
      s += `<rect class="hit" data-s="${esc(st)}" x="${x0 - 4}" y="${y - 4}" width="${W + 4}" height="${rowH - 2}" fill="transparent" style="cursor:pointer"/>`;
    });
    const ky = y0 + rows.length * rowH + 14;
    if (rows.some(d => d.test)) s += `<text class="tick" x="${W - ew}" y="${ky}">0</text><text class="tick" x="${W}" y="${ky}" text-anchor="end">ε² ${eTop}</text>`;
    return s;
  };
  const redraw = () => {
    panels.forEach((p, i) => {
      p.scene.children.slice().forEach(c => { if (!p.lights.includes(c)) p.scene.remove(c); });
      drawShapes(p, shapes[i], { mask: R.mask, colours, dims: R.dims,
        style: nm => !focus || nm === focus || nm === R.mask ? {} : nm === landmark ? { colour: '#bab4a9' } : { show: false } });
      p.draw();
    });
    fig.layers.static = inkAll();
    fig.paint();
  };
  fig.svg.addEventListener('click', e => { const s = e.target.dataset?.s; if (s) { focus = focus === s ? null : s; redraw(); } });
  redraw();
  const tested = rows.some(d => pText(d.test)), unit = R.by === 'file' ? 'file' : esc(R.noun);
  fig.setCaption(`<b>${esc(number)} | Where the groups differ.</b> The drawings at the top show the ${esc(R.noun)} of each group that lies closest to its group's median, at one scale${R.dims === 3 ? ' and cut open' : ''}.
    Below them are the measurements on which the groups differ most, with a row per group and one value per ${unit}${R.groups.some(g => R.units().filter(u => u.group === g).length > BOXED) ? `. A group of more than ${BOXED} is drawn as a box that spans the middle half, with whiskers from the 5th to the 95th percentile and a stroke at the median` : ''}.
    ${all ? '' : `Of each kind of measurement (of the ${esc(R.noun)} itself, of whole structures, of instances and of distances), the best three are shown, with at most two of one structure. `}${rows.some(d => d.test) ? `The measurements are ranked by ε² from a Kruskal–Wallis test, which is the share of the variation in ranks that the groups explain.` : `The measurements are ranked by the distance between the group medians relative to their spread. With fewer than two ${unit}s in a group, no test is made.`}
    ${tested ? `The p value under each bar is adjusted with the Holm method for the number of measurements tested.` : ''} Clicking a row colours its structure by that measurement.${R.by === 'file' ? ` Each file is represented by the median of its ${esc(R.noun)}s.` : ''}${R.cutNote}`);
  return fig;
}

/** A diverging colour for a shift in spreads: blue below the median of all, red above, paper at none. */
function shiftColour(z) {
  const t = Math.max(-1, Math.min(1, z / 1.5));
  const lerp = (a, b, f) => a.map((v, k) => Math.round(v + (b[k] - v) * f));
  const paper = [251, 250, 247], lo = [52, 101, 164], hi = [190, 75, 52];
  const c = t < 0 ? lerp(paper, lo, -t) : lerp(paper, hi, t);
  return `rgb(${c.join(',')})`;
}

export async function groupsMatrix(host, R, { number, colours, all = false, onAll }) {
  const G = R.groups.length, diffs = ranked(R), rows = all ? diffs : shortList(diffs, 4), top = topOf(rows);
  const labW = 170, ew = 80, cw = Math.max(8, Math.min(40, (W - labW - ew - 20) / G)), mw = cw * G;
  const head = 64, rh = 27, H = head + rows.length * rh + 62;
  const fig = new Figure(host, { width: W, height: H, number, title: 'Where the groups differ' });
  const n = document.createElement('select');
  n.innerHTML = `<option value="">the largest differences</option><option value="all" ${all ? 'selected' : ''}>every measurement</option>`;
  n.onchange = () => onAll(!!n.value);
  fig.controls.append(n);
  let s = '';
  const mx = labW;
  // Group names, slanted over their columns.
  R.groups.forEach((g, i) => {
    const cx = mx + i * cw + cw / 2;
    s += `<text class="tick" transform="translate(${cx + 3},${head - 6}) rotate(-50)" style="fill:${INK}">${esc(g)}</text>`;
  });
  rows.forEach((d, k) => {
    const y = head + k * rh, pooled = d.per.flat().sort((a, b) => a - b);
    const mid = quantile(pooled, .5), spread = (quantile(pooled, .75) - quantile(pooled, .25)) || 1;
    s += chip(0, y + 9, colours[d.m.structure], pretty(d.m.structure), { cls: 'name' })
      + `<text class="sub" x="${11}" y="${y + 19}">${esc(label(R, d).length > 34 ? label(R, d).slice(0, 33) + '…' : label(R, d))}</text>`;
    d.per.forEach((v, i) => {
      const med = quantile(v.slice().sort((a, b) => a - b), .5), z = (med - mid) / spread;
      s += `<rect x="${mx + i * cw + .5}" y="${y + 1}" width="${cw - 1}" height="${rh - 3}" fill="${shiftColour(z)}" stroke="${RULE}" stroke-width=".5"><title>${esc(R.groups[i])}: median ${fmt(med)}</title></rect>`;
    });
    s += effect(mx + mw + 14, y + 8, ew - 14, d, top);
  });
  // The key: from below to above the median of all, in its middle half's width.
  const ky = head + rows.length * rh + 18, kw = 150;
  for (let i = 0; i < 30; i++) s += `<rect x="${mx + i * kw / 30}" y="${ky}" width="${kw / 30 + .5}" height="7" fill="${shiftColour(-1.5 + 3 * (i + .5) / 30)}"/>`;
  s += `<text class="tick" x="${mx}" y="${ky + 17}">lower</text><text class="tick" x="${mx + kw / 2}" y="${ky + 17}" text-anchor="middle">as all</text><text class="tick" x="${mx + kw}" y="${ky + 17}" text-anchor="end">higher</text>`
    + `<text class="sub" x="${mx}" y="${ky + 31}">the group's median against that of all, in steps of the middle half of all</text>`
    + (rows.some(d => d.test) ? `<text class="axis" x="${mx + mw + 14}" y="${head - 8}">explained by the groups</text>`
    + `<text class="tick" x="${mx + mw + 14}" y="${ky + 7}">0</text><text class="tick" x="${mx + mw + ew}" y="${ky + 7}" text-anchor="end">ε² ${top}</text>` : '');
  fig.ink(s);
  const tested = rows.some(d => pText(d.test)), unit = R.by === 'file' ? 'file' : esc(R.noun);
  fig.setCaption(`<b>${esc(number)} | Where the groups differ.</b> There is a row for each measurement and a column for each group. Each square shows how far the median of a group lies from the median of all ${unit}s, in units of their interquartile range (blue for lower, red for higher). ${all ? '' : `Of each kind of measurement, the best four are shown, with at most two of one structure. `}The rows are ranked by ${rows.some(d => d.test) ? `ε² from a Kruskal–Wallis test, which is the share of the variation in ranks that the groups explain (bar)${tested ? `. The p value beneath it is adjusted with the Holm method for the number of measurements tested` : ''}` : `the distance between the group medians relative to their spread. With fewer than two ${unit}s per group, no test is made`}.${R.by === 'file' ? ` Each file is represented by the median of its ${esc(R.noun)}s.` : ''}${R.cutNote}`);
  await fig.drawAll?.();
  return fig;
}
