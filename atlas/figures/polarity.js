// Which way things lean: an axis from the object's centre towards one structure (the reference), and every other
// structure's directions against it. Left, the drawn object with its axis; right, a row per structure: where its
// volume lies from away to towards, and the polarity indices V and R, one dot per object.
import { plateTitle } from './plate.js';
import { chosen, choose } from '../kit/state.js';
import { axesOf, referencesOf, chosenReference, referenceMenu, follow, axisSketch } from '../kit/axis.js';
import { Figure, esc } from '../kit/figure.js';
import { hist, strip, axis, scale, GROUP_MARK, groupKey, groupKeyLines, stripWords } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { query, q } from '../kit/data.js';
import { INK, MUTED, PAPER, RULE, pretty, prose } from '../kit/style.js';
import { splitByValue, gradientKey } from '../kit/values.js';

// The figure: the drawing and the explanation in a band on top, then a full-width row per structure.
const W = 720, LW = 300, TOPH = 268, BINS = 12;
const clip = (t, n) => t.length > n ? t.slice(0, n - 1) + '…' : t;

/** A reference needs a centre off the object's centre in most objects. */
// Only with an object mask: directions from the centre of an image of many cells describe nothing biological.
export function canShowPolarity(R) { return !!R.mask && R.has('polar_dist') && R.objects.length >= 1; }

export async function polarityFigure(host, R, { number, colours, id, reference = null }) {
  const off = await axesOf(R);
  const refs = referencesOf(R, off);
  // A lean needs an axis and something else to lean along it: two structures besides the object's own.
  if (!refs.length || Object.keys(off).filter(s => s !== R.mask).length < 2) return null;
  let pick = chosen('polarity', 'row');
  const shapes = await shapesOf(R, id);
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  const draw = async ref => {
    wrap.innerHTML = '';
    const fig = await build(wrap, R, { number, colours, id, ref, off, shapes, pick, onPick: p => { pick = p; choose('polarity', 'row', p); draw(ref); } });
    fig.controls.append(referenceMenu(refs, ref, 'towards'));
  };
  // The reference is the one the depth figure before it uses, and changing it in either redraws both.
  await draw(reference && refs.includes(reference) ? reference : chosenReference(refs));
  follow(wrap, ref => { if (refs.includes(ref)) draw(ref); });
}

// How far towards the reference an instance lies, cos θ from −1 (straight away) to +1 (straight towards), in fine steps of the
// colour scale.
const STEPS = 24;
const LEAN = Array.from({ length: STEPS }, (_, k) => ({ lo: -1 + 2 * k / STEPS, hi: k === STEPS - 1 ? 1.0001 : -1 + 2 * (k + 1) / STEPS }));

async function build(host, R, { number, colours, id, ref, off, shapes, pick, onPick }) {
  const axes = off[ref];
  const ids = Object.keys(axes);
  // Every other structure: those with instances, and masks whose voxels the report counts by direction, get their directions binned;
  // any other has one direction per object.
  const others = R.structures.filter(s => s.name !== ref && s.name !== R.mask && off[s.name]);
  // A structure of a few instances an object (a nucleus) has one direction per object, like a whole one.
  const labelled = new Set(R.instanceStructures.map(x => x.s).filter(x => R.manyInstances(x)));
  const w = R.has('instance_volume') ? 'instance_volume' : 'instance_area';
  const nz = R.has('instance_polar_nz') ? 'coalesce(i.instance_polar_nz, 0)' : '0';
  const values = ids.map(o => `(${q(o)}, ${axes[o].u.join(', ')})`).join(', ');
  // Where along the axis each instance points: 0 straight away, 1 straight towards. In a volume the cosine is used,
  // so directions spread evenly over a sphere fill the bins evenly; in a plane the angle is.
  const t = R.dims === 3 ? `(c + 1) / 2` : `(1 - acos(greatest(-1.0::DOUBLE, least(1.0::DOUBLE, c::DOUBLE))) / pi())`;
  const rows = labelled.size && R.has('instance_polar_nx') ? await query(`WITH ax(object_id, ax, ay, az) AS (VALUES ${values}),
      d AS (SELECT i.object_id, i.instance_entity AS s, i.${w} AS w, i.instance_polar_nx * ax + i.instance_polar_ny * ay + ${nz} * az AS c,
            i.instance_polar_nx AS nx, i.instance_polar_ny AS ny, ${nz} AS nz
            FROM ${R.src} i JOIN ax USING (object_id) WHERE i.row_type = 'instance' AND isfinite(i.instance_polar_nx) AND i.${w} > 0)
    SELECT object_id, s, least(${BINS - 1}, greatest(0, floor(${t} * ${BINS})))::INT AS b, sum(w) AS w,
      sum(w * c) AS wc, sum(w * nx) AS wx, sum(w * ny) AS wy, sum(w * nz) AS wz FROM d GROUP BY 1, 2, 3`) : [];
  // Per structure and object: the share of its volume in each bin, and V and R.
  const per = {};
  for (const r of rows) {
    const o = ((per[r.s] ??= {})[r.object_id] ??= { h: new Array(BINS).fill(0), w: 0, c: 0, v: [0, 0, 0] });
    o.h[r.b] += r.w; o.w += r.w; o.c += r.wc; o.v[0] += r.wx; o.v[1] += r.wy; o.v[2] += r.wz;
  }
  // A mask's voxels, counted by direction from the object's centre (polar_mask_counts, summed over depth), binned the same way: its
  // volume spread by direction like the instances of a structure, not one centre per object.
  const binned = new Set(labelled);
  if (R.has('polar_mask_counts')) {
    const ents = await query(`SELECT object_id, entity_name AS s, polar_mask_counts AS c FROM ${R.src} WHERE row_type = 'entity' AND polar_mask_counts IS NOT NULL`);
    for (const e of ents) {
      const a = axes[e.object_id];
      if (!a || e.s === R.mask || e.s === ref) continue;
      const grid = JSON.parse(e.c), plane = R.dims === 2;
      const dirs = plane ? grid.map(d => d.reduce((x, y) => x + y, 0)) : grid.flatMap(row => row.map(d => d.reduce((x, y) => x + y, 0)));
      const G = plane ? dirs.length : grid.length, A = plane ? dirs.length : grid[0].length;
      const o = ((per[e.s] ??= {})[e.object_id] ??= { h: new Array(BINS).fill(0), w: 0, c: 0, v: [0, 0, 0] });
      dirs.forEach((v, i) => {
        if (!v) return;
        let d;
        if (plane) { const ang = (i + .5) / G * 2 * Math.PI - Math.PI; d = [Math.cos(ang), Math.sin(ang), 0]; }
        else { const z = (Math.floor(i / A) + .5) / G * 2 - 1, ang = (i % A + .5) / A * 2 * Math.PI - Math.PI, rr = Math.sqrt(1 - z * z); d = [rr * Math.cos(ang), rr * Math.sin(ang), z]; }
        const c = Math.max(-1, Math.min(1, d[0] * a.u[0] + d[1] * a.u[1] + d[2] * a.u[2]));
        const t = R.dims === 3 ? (c + 1) / 2 : 1 - Math.acos(c) / Math.PI;
        o.h[Math.min(BINS - 1, Math.floor(t * BINS))] += v; o.w += v; o.c += v * c; o.v[0] += v * d[0]; o.v[1] += v * d[1]; o.v[2] += v * d[2];
      });
      binned.add(e.s);
    }
  }
  // The object's own volume over the same bins: the voxels counted in each direction from its centre (polar_shape_counts),
  // each direction placed by its angle to the object's axis. The mean over the objects, each counting once.
  let base = null;
  if (R.has('polar_shape_counts')) {
    const sc = await query(`SELECT object_id, polar_shape_counts AS c FROM ${R.src} WHERE row_type = 'object' AND polar_shape_counts IS NOT NULL`);
    const sum = new Array(BINS).fill(0);
    let n = 0;
    for (const r of sc) {
      const a = axes[r.object_id];
      if (!a) continue;
      const counts = JSON.parse(r.c).flat(), h = new Array(BINS).fill(0);
      const G = 32, plane = counts.length !== G * G;
      counts.forEach((v, i) => {
        if (!v) return;
        // The grid of the pipeline: a plane in equal angles; a volume in equal steps of z by equal steps of azimuth.
        let d;
        if (plane) { const ang = (i + .5) / counts.length * 2 * Math.PI - Math.PI; d = [Math.cos(ang), Math.sin(ang), 0]; }
        else { const z = (Math.floor(i / G) + .5) / G * 2 - 1, ang = (i % G + .5) / G * 2 * Math.PI - Math.PI, rr = Math.sqrt(1 - z * z); d = [rr * Math.cos(ang), rr * Math.sin(ang), z]; }
        const c = Math.max(-1, Math.min(1, d[0] * a.u[0] + d[1] * a.u[1] + d[2] * a.u[2]));
        const t = R.dims === 3 ? (c + 1) / 2 : 1 - Math.acos(c) / Math.PI;
        h[Math.min(BINS - 1, Math.floor(t * BINS))] += v;
      });
      const tot = h.reduce((x, y) => x + y, 0);
      if (tot > 0) { h.forEach((v, b) => { sum[b] += v / tot; }); n++; }
    }
    if (n) base = sum.map(v => v / n);
  }
  // Structures with a spread of directions first; then those with one centre each, in a shorter row.
  // A whole structure is shown only where at least two objects hold it alongside the reference.
  const centred = s => Object.keys(off[s.name] || {}).filter(oid => axes[oid]).length >= 2;
  const show = [...others.filter(s => binned.has(s.name) && per[s.name]), ...others.filter(s => !binned.has(s.name) && centred(s))].slice(0, 10);
  // The row shown in the drawing: the one picked, else the first the drawn object holds, else the one most objects hold.
  const held = s => Object.keys(per[s.name] || {}).length;
  const sel = show.find(s => s.name === pick) || show.find(s => per[s.name]?.[id])
    || show.slice().sort((a, b) => held(b) - held(a))[0];
  // Many objects to a group: the dot rows are taller, so overlapping dots can step aside.
  const dense = Math.max(1, ...R.groups.map(g => R.objects.filter(o => o.group === g).length), R.groups.length ? 0 : R.objects.length) > 12;
  const SR = dense || R.groups.length > 1 ? 11 : 6, G1 = Math.max(1, R.groups.length);
  // A structure with instances: a tall histogram; a whole structure: its V alone, in a short row.
  const HH = 96, tall = s => binned.has(s.name), rowOf = s => 22 + (tall(s) ? Math.max(HH + 26, G1 * SR + 40) : Math.max(34, G1 * SR + 30));
  // The group key may need more than one line; the rows start under it.
  const keyW = W - (14 + 10 + (base ? 250 : 0)), keyLines = R.groups.length > 1 ? groupKeyLines(R.groups, keyW) : 1;
  const top = TOPH + 48 + 11 * (keyLines - 1);
  let yy = top;
  const ys = show.map(s => { const y = yy; yy += rowOf(s) + 8; return y; });
  const H = yy + 4;
  const fig = new Figure(host, { width: W, height: H, number, title: `Polarity towards the ${prose(ref)}` });
  if (R.manyPerFile) fig.toggle('polarity', 'perfile', 'a line per file');

  // Left: the object, the reference in its colour, the axis drawn from the centre to it.
  const rect = { x: 0, y: 20, w: LW, h: TOPH - 84 };
  const view = viewOf(shapes, R.mask, rect.w / rect.h, { dims: R.dims, margin: 1.03 });
  // The object whole and see-through, only the reference solid inside it: the axis is the point of the drawing.
  // The scale bar sits under the drawing, so a cell that fills its panel does not run over it.
  const panel = fig.panel3d(rect, { view, barAt: [rect.x + 3, rect.y + rect.h + 9] });
  // The structure of the picked row, each instance shaded by how far towards the reference it lies.
  let drawn = shapes, cols = colours;
  if (sel && labelled.has(sel.name)) {
    const a0 = axes[id];
    const cs = a0 ? await query(`SELECT instance_label AS l, instance_polar_nx * ${a0.u[0]} + instance_polar_ny * ${a0.u[1]} + ${R.has('instance_polar_nz') ? 'coalesce(instance_polar_nz, 0)' : '0'} * ${a0.u[2]} AS c
      FROM ${R.src} WHERE row_type = 'instance' AND object_id = ${q(id)} AND instance_entity = ${q(sel.name)} AND isfinite(instance_polar_nx)`) : [];
    const cOf = new Map(cs.map(r => [r.l, r.c]));
    const split = splitByValue(shapes, sel.name, l => cOf.get(l), LEAN);
    drawn = split.shapes; cols = { ...colours, ...split.colours };
  }
  const mine = n => sel && (n === sel.name || n.startsWith(sel.name + '\u0000'));
  drawShapes(panel, drawn, { mask: R.mask, colours: cols, dims: R.dims, order: R.order, style: n => n === ref ? {} : mine(n) ? {} : n === R.mask ? { opacity: .14 } : { show: false } });
  const o = R.byId[id], a = axes[id];
  if (a && o.object_center_x != null) {
    const c = [o.object_center_x, o.object_center_y, o.object_center_z ?? 0];
    const tip = [c[0] + a.u[0] * a.d, c[1] + a.u[1] * a.d, c[2] + a.u[2] * a.d];
    panel.extra = () => {
      const [x0, y0] = panel.project(c), [x1, y1] = panel.project(tip);
      const ang = Math.atan2(y1 - y0, x1 - x0), hl = 7;
      const head = `M${x1},${y1}L${x1 - hl * Math.cos(ang - .4)},${y1 - hl * Math.sin(ang - .4)}L${x1 - hl * Math.cos(ang + .4)},${y1 - hl * Math.sin(ang + .4)}Z`;
      return `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${PAPER}" stroke-width="4"/><line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${INK}" stroke-width="1.6"/>`
        + `<path d="${head}" fill="${INK}"/><circle cx="${x0}" cy="${y0}" r="3.4" fill="${PAPER}" stroke="${INK}" stroke-width="1.2"/>`
        + `<circle cx="${x1}" cy="${y1}" r="11" fill="none" stroke="${INK}" stroke-width=".8" stroke-dasharray="2 2"/>`
        + label(x1 + 18 * Math.cos(ang), y1 + 18 * Math.sin(ang), `the ${prose(ref)}`, Math.cos(ang))
        + label(x0 - 12 * Math.cos(ang), y0 - 12 * Math.sin(ang), 'centre', -Math.cos(ang));
    };
    // A name with a paper halo, set off on the side the line points to.
    const label = (x, y, t, dx) => {
      const anchor = dx > .3 ? 'start' : dx < -.3 ? 'end' : 'middle';
      return ['lab halo', 'lab'].map(c => `<text class="${c}" x="${x}" y="${y + 3}" text-anchor="${anchor}" style="font-size:10px">${esc(t)}</text>`).join('');
    };
  }

  // Right: a row per structure.
  const x0 = 0, hx = 14, hw = 330, vx = hx + hw + 36, vw = (W - vx - 30) / 2, rx = vx + vw + 30, NH = 22;
  const ex = LW + 30;      // where the explanation starts, right of the drawing
  let ink = '';
  // The keys in one row: the groups, and the object's own volume.
  {
    // Under the headings of c to e, the key to their marks: the groups, and the grey bars of the object's own volume.
    const ky = TOPH + 34;
    let kx = hx + 10;
    if (base) { ink += `<rect x="${kx}" y="${ky - 7}" width="10" height="9" fill="${MUTED}" fill-opacity=".3"/><text class="sub" x="${kx + 14}" y="${ky + 1}">the ${esc(R.noun)}'s own ${R.dims === 3 ? 'volume' : 'area'}, mean over all ${esc(R.noun)}s</text>`; kx += 250; }
    if (R.groups.length > 1) ink += groupKey(kx, ky, R.groups, { width: keyW, down: true });
  }
  ink += `<line x1="0" x2="${W}" y1="${TOPH}" y2="${TOPH}" stroke="${RULE}" stroke-width=".6"/>`;
  fig.heading(0, 0, 'a', `${plateTitle(R, id)}, shaded by cos θ`);
  fig.heading(ex, 0, 'b', 'Definition of θ, V and R');
  fig.heading(0, TOPH + 6, 'c', `${R.dims === 3 ? 'Volume' : 'Area'} distribution by θ`);
  fig.heading(vx - 12, TOPH + 6, 'd', `V per ${R.noun}`);
  fig.heading(rx - 12, TOPH + 6, 'e', `R per ${R.noun}`);
  const gi = oid => Math.max(0, R.groups.indexOf(R.byId[oid]?.group));
  const noTicks = svg => svg.replace(/<text class="tick"[^>]*>[^<]*<\/text>/g, '');
  show.forEach((s, k) => {
    const y = ys[k], name = s.name, rowH = rowOf(s);
    if (s === sel) ink += `<rect x="-6" y="${y}" width="${W + 12}" height="${rowH}" fill="#efece5"/>`;
    ink += `<rect class="hit" data-p="${esc(name)}" x="-6" y="${y}" width="${W + 12}" height="${rowH}" fill="transparent" style="cursor:pointer"/>`;
    ink += `<rect x="${x0}" y="${y + 5}" width="8" height="8" rx="1.5" fill="${colours[name]}"/><text class="name" x="${x0 + 12}" y="${y + 12}">${esc(pretty(name))}</text>`;
    const y0 = y + NH;
    let V, Rv = null;
    if (binned.has(name) && per[name]) {
      const P = per[name];
      // This object filled; each group's objects averaged, each object counting once, as a line.
      // The object's own volume as grey bars behind, which an even spread would follow; each group as a line over them.
      const series = [];
      if (base) series.push({ counts: base, fill: MUTED, opacity: .3 });
      // Where a file holds many objects, each file's objects averaged as well: thin grey lines in its group's dash, under the groups.
      if (R.manyPerFile) R.files.forEach(f => {
        const mine = f.objects.map(o => o.object_id).filter(oid => P[oid]);
        if (!mine.length) return;
        const avg = new Array(BINS).fill(0);
        for (const oid of mine) P[oid].h.forEach((v, b) => { avg[b] += v / P[oid].w / mine.length; });
        const gk = Math.max(0, R.groups.indexOf(f.group));
        series.push({ counts: avg, line: '#a9a399', dash: GROUP_MARK[gk % GROUP_MARK.length].dash, weight: .6, cls: 'perfile', scale: false });
      });
      R.groups.forEach((g, i) => {
        const mine = Object.keys(P).filter(oid => R.byId[oid]?.group === g);
        if (!mine.length) return;
        const avg = new Array(BINS).fill(0);
        for (const oid of mine) P[oid].h.forEach((v, b) => { avg[b] += v / P[oid].w / mine.length; });
        series.push({ counts: avg, line: GROUP_MARK[i % GROUP_MARK.length].line, dash: GROUP_MARK[i % GROUP_MARK.length].dash, weight: 1.3 });
      });
      // The bars over a row's height, with a y axis; under them, which end is which.
      const hh = HH;
      ink += noTicks(hist({ x: hx + 10, y: y0 + 4, w: hw - 10, h: hh + 14 }, { series, lo: 0, hi: 1, bins: BINS }).svg)
        + `<line x1="${hx + 10}" x2="${hx + 10}" y1="${y0 + 4}" y2="${y0 + hh + 4}" stroke="${RULE}" stroke-width=".8"/>`
        + `<text class="tick" transform="translate(${hx + 4},${y0 + 4 + hh / 2}) rotate(-90)" text-anchor="middle">share</text>`
        + `<text class="tick" x="${hx + 12}" y="${y0 + hh + 18}">away (cos θ = −1)</text><text class="tick" x="${hx + hw - 2}" y="${y0 + hh + 18}" text-anchor="end">towards (cos θ = +1)</text>`;
      V = Object.entries(P).map(([oid, p]) => ({ v: p.c / p.w, g: gi(oid), me: oid === id }));
      Rv = Object.entries(P).map(([oid, p]) => ({ v: Math.hypot(...p.v) / p.w, g: gi(oid), me: oid === id }));
    } else {
      // A mask: one centre per object, its direction against the axis.
      V = Object.entries(off[name]).filter(([oid]) => axes[oid]).map(([oid, p]) => ({ v: p.u.reduce((sum, u, i) => sum + u * axes[oid].u[i], 0), g: gi(oid), me: oid === id }));
      ink += `<text class="sub" x="${hx + 10}" y="${y0 + 13}">one centre per ${esc(R.noun)}</text>`;
    }
    const groups = R.groups.length > 1 ? R.groups.length : 1;
    // Centred on the histogram's height, so the three charts of a row read side by side.
    const sy = y0 + (tall(s) ? Math.max(6, 4 + (HH - (G1 * SR + 23)) / 2) : 6);
    ink += strip({ x: vx, y: sy, w: vw, h: 20 }, { values: V, groups, lo: -1, hi: 1, mark: 0, colour: colours[name], rowH: SR, names: R.groups }).svg;
    if (Rv) ink += strip({ x: rx, y: sy, w: vw, h: 20 }, { values: Rv, groups, lo: 0, hi: 1, colour: colours[name], rowH: SR, names: R.groups }).svg;
  });
  // How θ is taken, in the frame the depth figure draws: the axis to the reference turned up, one instance and the angle between.
  {
    const r = 40, gx = ex + r + 4, gy = r + 30;
    ink += axisSketch(gx, gy, r, { refColour: colours[ref] || MUTED, refName: ref, instColour: sel ? colours[sel.name] : MUTED, mode: 'angle' });
    const tx = ex;
    [['cos θ', '+1 straight towards, 0 to the side, −1 straight away'],
     ['V', `the mean cos θ of a structure in one ${R.noun}, by size`],
     ['R', 'how much its instances share one direction, 0 to 1']].forEach(([a, b], i) => {
      ink += `<text class="lab" x="${tx}" y="${gy + r + 28 + i * 15}" style="font-size:10px">${a}</text><text class="sub" x="${tx + 34}" y="${gy + r + 28 + i * 15}">${esc(b)}</text>`;
    });
  }
  // The key to the shades, under the drawing.
  if (sel && labelled.has(sel.name)) {
    ink += gradientKey(8, TOPH - 40, { lo: -1, hi: 1, log: false }, `${pretty(sel.name)}, each instance: cos θ, −1 away, +1 towards`, 160);
  }
  fig.ink(ink);
  fig.svg.addEventListener('click', e => { const p = e.target.dataset?.p; if (p && p !== sel?.name) onPick(p); });
  await fig.drawAll();
  fig.setCaption(`<b>${esc(number)} | Polarity towards the ${esc(prose(ref))}.</b> <b>a</b>, Structure of the selected row, coloured by cos θ. <b>b</b>, θ is the angle between the direction from the ${esc(R.noun)} centre to the ${esc(prose(ref))} and the direction to each part of a structure. <b>c</b>, One line per group${R.manyPerFile ? ` (the option “a line per file” adds a thin grey line for each file)` : ''}; grey bars show the ${esc(R.noun)}'s own ${R.dims === 3 ? 'volume' : 'area'}, which corresponds to an even distribution. <b>d</b>, <b>e</b>, V and R as defined in Polarity-JaM (Giese et al., <i>Nat. Commun.</i> 2025). Selecting a row colours that structure in <b>a</b>.${[...binned].some(n => !labelled.has(n)) ? ` Masks are counted ${R.dims === 2 ? 'pixel by pixel' : 'voxel by voxel'}, structures with instances by the ${R.sizeWord} of each instance.` : ''}`);
  return fig;
}
