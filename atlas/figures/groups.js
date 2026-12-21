// What differs between groups: the typical object of each group drawn side by side at one scale, and beside them
// the measurements ranked by how completely they separate the groups. A row picked brings its structure forward.
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { strip, chip, GROUP_MARK, scale, BOXED, stripWords } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { INK, MUTED, RULE, pretty, fitName } from '../kit/style.js';
import { mannWhitney, holm, pText } from '../kit/stats.js';
import { groupsAll, groupsMatrix, MATRIX_FROM, shortList, kindOf } from './groupsmany.js';
import { colourBy } from '../kit/values.js';

const W = 720, LEFT = 372, ROW0 = 34;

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

async function build(host, R, { number = 'Figure 3', colours, a = null, b = null, all = false } = {}) {
  const [gA, gB] = [a || R.groups[0], b || (R.groups[1] === a ? R.groups[0] : R.groups[1])];
  // With fewer than two in a group nothing can be ranked by overlap or tested: the measurements are ranked by how far apart the groups lie.
  let diffs = R.differences(gA, gB);
  const few = !diffs.length;
  if (few) diffs = R.differences(gA, gB, { few: true });
  // Each measurement tested between the groups, one value per object, adjusted over every measurement listed.
  else holm(diffs.map(d => d.test = mannWhitney(d.a, d.b)));
  const rows = all ? diffs.slice() : shortList(diffs);
  // Many dots to a group: each group's row is taller, so dots that would overlap can step aside.
  const dense = Math.max(...[gA, gB].map(g => R.units().filter(u => u.group === g).length)) > 12;
  const RH = dense ? 9 : 6, ROW = ROW0 + (dense ? 12 : 0);
  // Rows in sections by what they measure, ranked within each: the object itself, structures as a whole, instances, distances.
  const SECTIONS = [['own', `The ${R.noun} itself`], ['whole', 'Structures as a whole'], ['inst', 'Instances, the median per ' + R.noun], ['dist', 'Distances, the median per ' + R.noun]];
  rows.sort((a, b) => SECTIONS.findIndex(x => x[0] === kindOf(a)) - SECTIONS.findIndex(x => x[0] === kindOf(b)));
  const HEAD = 16, rowY = [];
  { let y = 30, last = null; for (const d of rows) { if (kindOf(d) !== last) { y += HEAD; last = kindOf(d); } rowY.push(y); y += ROW; } }
  const bottom = rows.length ? rowY.at(-1) + ROW : 30;
  const H = Math.max(300, bottom + 34) + 16;
  const fig = new Figure(host, { width: W, height: H, number, title: 'Where the groups differ' });
  const ids = [gA, gB].map(g => R.typical(R.objects.filter(o => o.group === g).map(o => o.object_id)));
  const shapes = await Promise.all(ids.map(id => shapesOf(R, id)));

  // One scale for both: the larger object sets it.
  const pw = (LEFT - 10) / 2, ph = Math.min(H - 50, 330);
  const views = shapes.map(s => viewOf(s, R.mask, pw / ph, { dims: R.dims, margin: 1.03 }));
  const span = Math.max(...views.map(v => v.span));
  // Every structure at first; a row clicked brings its structure forward, coloured by that measurement.
  let focus = null, row = null, painted = null;
  const landmark = R.structures.find(x => x.kind !== 'label' && x.name !== R.mask)?.name;
  const panels = ids.map((id, i) => fig.panel3d({ x: i * (pw + 10), y: 30, w: pw, h: ph }, { view: { ...views[i], span }, cut: R.dims === 3, slab: span * .16, bar: i === 0 }));
  // Lights survive a redraw: keep them aside.
  for (const p of panels) p.lights = p.scene.children.slice();
  const redraw = async () => {
    // Only a measurement of instances is shaded: a value per object reads from the dots, and the structure stays in its own colour.
    painted = row && /^(inst|dist):/.test(row.m.key) ? await colourBy(R, row.m.key, ids, shapes, colours, keyTitle(row)) : null;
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

  const x0 = LEFT + 14, labW = 132, sx = x0 + labW, sw = W - sx - 76;
  const boxed = [gA, gB].some(g => R.units().filter(u => u.group === g).length > BOXED);
  const inkAll = () => {
    let s = painted ? painted.key(0, 30 + ph + 6) : '';
    [gA, gB].forEach((g, i) => {
      const m = GROUP_MARK[i];
      s += `<circle cx="${i * (pw + 10) + 4}" cy="${10}" r="3" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".9"/>`
        + `<text class="ptitle" x="${i * (pw + 10) + 12}" y="${14}">${esc(g)}</text><text class="sub" x="${i * (pw + 10) + 12}" y="${25}">${esc(fitName(R.byId[ids[i]].name, pw - 14, 5))}</text>`;
    });
    s += `<text class="axis" x="${sx}" y="14">${boxed ? `a box per group, the drawn ${esc(R.noun)}s ringed` : R.by === 'file' ? `a dot per file, its ${esc(R.noun)}s' median` : `a dot per ${esc(R.noun)}, the drawn ones ringed`}</text>`
      + (few ? '' : `<text class="axis" x="${W - 4}" y="14" text-anchor="end">separation</text>`);
    rows.forEach((d, k) => {
      const y = rowY[k], st = d.m.structure, on = d === row;
      if (!k || kindOf(rows[k - 1]) !== kindOf(d)) s += `<text class="axis" x="${x0 - 6}" y="${y - 5}" style="font-style:italic">${esc(SECTIONS.find(x => x[0] === kindOf(d))[1])}</text><line x1="${x0 - 6}" x2="${W}" y1="${y - 2}" y2="${y - 2}" stroke="${RULE}" stroke-width=".6"/>`;
      const vals = R.units().filter(u => (u.group === gA || u.group === gB) && R.unitValue(d.m, u) != null)
        .map(u => ({ v: R.unitValue(d.m, u) * (d.m.word === 'share' ? 100 : 1), g: u.group === gA ? 0 : 1, me: u.objects.some(i => ids.includes(i)) }));
      if (on) s += `<rect x="${x0 - 6}" y="${y - 2}" width="${W - x0 + 6}" height="${ROW - 2}" fill="#efece5"/>`;
      s += chip(x0, y + 9, colours[st], pretty(st), { cls: 'name' });
      // A label longer than its column takes a second line rather than running under the strip.
      const words = (d.m.word === 'share' ? `share of the ${R.noun}, %` : d.m.label).split(' '), lines = [''];
      for (const w of words) { const l = lines.at(-1); if (l && (l + ' ' + w).length * 4.75 > labW - 14) lines.push(w); else lines[lines.length - 1] = l ? l + ' ' + w : w; }
      lines.slice(0, 2).forEach((l, i) => { s += `<text class="sub" x="${x0 + 11}" y="${y + 20 + i * 9.5}">${esc(i === 1 && lines.length > 2 ? l + '…' : l)}</text>`; });
      s += strip({ x: sx, y: y + 2, w: sw, h: 2 * RH + 4 }, { values: vals, groups: 2, rowH: RH }).svg.replace(/<text class="axis"[^>]*>[^<]*<\/text>/g, '');
      // Separation as a bar from the middle: how often a cell of one group lies above one of the other, less the reverse.
      const bx = scale(-1, 1, W - 64, W - 4), mid = bx(0);
      if (!few) s += `<line x1="${bx(-1)}" x2="${bx(1)}" y1="${y + 9}" y2="${y + 9}" stroke="${RULE}"/><line x1="${mid}" x2="${mid}" y1="${y + 4}" y2="${y + 14}" stroke="${MUTED}" stroke-width=".6"/>`
        + `<rect x="${Math.min(mid, bx(d.delta))}" y="${y + 6}" width="${Math.abs(bx(d.delta) - mid)}" height="6" fill="${INK}"/>`;
      if (pText(d.test)) s += `<text class="tick" x="${W - 4}" y="${y + 23}" text-anchor="end">${pText(d.test)}</text>`;
      s += `<rect class="hit" data-k="${k}" x="${x0 - 6}" y="${y - 2}" width="${W - x0 + 6}" height="${ROW - 2}" fill="transparent" style="cursor:pointer"/>`;
    });
    if (few) return s;
    const by = bottom + 4, bx = scale(-1, 1, W - 64, W - 4);
    // Which way the bar points, a line each so long group names do not run into each other.
    s += `<text class="tick" x="${bx(0)}" y="${by + 6}" text-anchor="middle">higher in</text>`
      + `<text class="tick" x="${bx(1)}" y="${by + 15}" text-anchor="end">${esc(gA)} →</text><text class="tick" x="${bx(-1)}" y="${by + 24}" text-anchor="start">← ${esc(gB)}</text>`;
    return s;
  };
  fig.svg.addEventListener('click', e => {
    const k = e.target.dataset?.k; if (k == null) return;
    row = row === rows[+k] ? null : rows[+k]; focus = row ? row.m.structure : null; redraw();
  });
  redraw();
  fig.gA = gA; fig.gB = gB;
  const tested = rows.some(d => pText(d.test));
  const unit = R.by === 'file' ? 'file' : esc(R.noun);
  fig.setCaption(`<b>${esc(number)} | Where ${esc(gA)} and ${esc(gB)} differ.</b> On the left is the ${esc(R.noun)} of each group that lies closest to its group's median, drawn at one scale${R.dims === 3 ? ' and cut open' : ''}.
    On the right are the measurements that separate the groups best, sorted into sections by what they measure. ${all ? '' : 'Each section shows its best three, with at most two of one structure, and the menu shows every measurement.'} Each measurement has a row per group (filled for ${esc(gA)}, open for ${esc(gB)}) with ${stripWords(R, unit)}, and the drawn ${esc(R.noun)}s are ringed.
    ${few
      ? `Within a section, the measurements are ranked by the distance between the two group medians, relative to the size of the values. With fewer than two ${unit}s in a group, no test or effect size can be computed.`
      : `Within a section, the measurements are ranked by Cliff's delta, which the bar shows. Cliff's delta is the probability that a ${unit} of ${esc(gA)} has the larger value, minus the probability that a ${unit} of ${esc(gB)} has. It is 1 when every ${unit} of ${esc(gA)} is larger and −1 when every one is smaller.`}
    ${tested ? `Under each bar is the p value of a two-sided Mann–Whitney U test on one value per ${unit}, adjusted with the Holm method for the number of measurements tested. It is shown only where the number of ${unit}s allows a p value below 0.05.` : ''}
    Clicking a row shows only that structure in both ${esc(R.noun)}s and, for a measurement of single instances, colours it by the measurement, with the key below the drawings.${R.by === 'file' ? ` Each file is represented by the median of its ${esc(R.noun)}s.` : ''}${R.cutNote}`);
  return fig;
}
