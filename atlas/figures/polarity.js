// Which way things lean: an axis from the object's centre towards one structure (the reference), and every other
// structure's directions against it. Left, the drawn object with its axis; right, a row per structure: where its
// volume lies from away to towards, and the polarity indices V and R, one dot per object.
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { hist, strip, axis, scale, GROUP_MARK, groupKey, stripWords } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { query, q } from '../kit/data.js';
import { INK, MUTED, PAPER, RULE, pretty, prose } from '../kit/style.js';
import { splitByValue, shade } from '../kit/values.js';
import { quantile } from '../kit/stats.js';

const W = 720, LW = 236, BINS = 12;
const clip = (t, n) => t.length > n ? t.slice(0, n - 1) + '…' : t;

/** A reference needs a centre off the object's centre in most objects. */
export function canShowPolarity(R) { return R.has('polar_dist') && R.objects.length >= 1; }

/**
 * Every structure's offset from each object's centre: a label structure's is the size-weighted mean of its instances'
 * offsets, a mask's its one centre. { [structure]: { [object]: { unit: [x, y, z], dist } } }
 */
async function offsets(R) {
  const w = R.has('instance_volume') ? 'instance_volume' : 'instance_area';
  const nz = R.has('instance_polar_nz') ? 'coalesce(instance_polar_nz, 0)' : '0';
  const inst = R.has('instance_polar_nx') ? await query(`SELECT object_id, instance_entity AS s,
      sum(${w} * instance_polar_dist * instance_polar_nx) / sum(${w}) AS x, sum(${w} * instance_polar_dist * instance_polar_ny) / sum(${w}) AS y,
      sum(${w} * instance_polar_dist * ${nz}) / sum(${w}) AS z
    FROM ${R.src} WHERE row_type = 'instance' AND isfinite(instance_polar_nx) AND ${w} > 0 GROUP BY 1, 2`) : [];
  const out = {};
  for (const r of inst) {
    const d = Math.hypot(r.x, r.y, r.z);
    if (d > 0) (out[r.s] ??= {})[r.object_id] = { unit: [r.x / d, r.y / d, r.z / d], dist: d };
  }
  const ezn = R.has('polar_nz') ? 'polar_nz' : '0 AS polar_nz';
  const ent = await query(`SELECT object_id, entity_name AS s, polar_dist AS d, polar_nx AS x, polar_ny AS y, ${ezn}
    FROM ${R.src} WHERE row_type = 'entity' AND polar_dist > 0 AND isfinite(polar_nx)`);
  for (const r of ent) {
    if (out[r.s]?.[r.object_id]) continue;
    (out[r.s] ??= {})[r.object_id] = { unit: [r.x, r.y, r.polar_nz || 0], dist: r.d };
  }
  return out;
}

/** The structures that can be the reference, as the report offers them: those most objects have, most off-centre first. */
function references(R, off) {
  const med = v => { v = v.slice().sort((a, b) => a - b); return quantile(v, .5); };
  return Object.keys(off).filter(s => s !== R.mask).map(s => {
    const d = Object.values(off[s]).map(o => o.dist);
    return { s, n: d.length, dist: med(d) };
  }).filter(x => x.n >= Math.max(1, R.objects.length / 2)).sort((a, b) => b.n - a.n || b.dist - a.dist);
}

export async function polarityFigure(host, R, { number, colours, id, reference = null }) {
  const off = await offsets(R);
  const refs = references(R, off);
  // A lean needs an axis and something else to lean along it: two structures besides the object's own.
  if (!refs.length || Object.keys(off).filter(s => s !== R.mask).length < 2) return null;
  let ref = refs.find(r => r.s === (reference ?? chosen('polarity', 'towards')))?.s || refs[0].s, pick = chosen('polarity', 'row');
  const shapes = await shapesOf(R, id);
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  const draw = async () => {
    wrap.innerHTML = '';
    const fig = await build(wrap, R, { number, colours, id, ref, off, shapes, pick, onPick: p => { pick = p; choose('polarity', 'row', p); draw(); } });
    const sel = document.createElement('select');
    sel.innerHTML = refs.map(r => `<option value="${esc(r.s)}" ${r.s === ref ? 'selected' : ''}>${esc(pretty(r.s))}</option>`).join('');
    sel.onchange = () => { ref = sel.value; choose('polarity', 'towards', ref, refs[0].s); draw(); };
    fig.controls.append('towards ', sel);
  };
  await draw();
}

// How far towards the reference an instance lies, cos θ, in five fixed classes from straight away to straight towards.
const LEAN = [-1, -.6, -.2, .2, .6].map((lo, i) => ({ lo, hi: [-.6, -.2, .2, .6, 1.0001][i] }));

async function build(host, R, { number, colours, id, ref, off, shapes, pick, onPick }) {
  const axes = off[ref];
  const ids = Object.keys(axes);
  // Every other structure: those with instances get their directions binned; a mask has one direction per object.
  const others = R.structures.filter(s => s.name !== ref && s.name !== R.mask && off[s.name]);
  // A structure of a few instances an object (a nucleus) has one direction per object, like a whole one.
  const labelled = new Set(R.instanceStructures.map(x => x.s).filter(x => R.manyInstances(x)));
  const w = R.has('instance_volume') ? 'instance_volume' : 'instance_area';
  const nz = R.has('instance_polar_nz') ? 'coalesce(i.instance_polar_nz, 0)' : '0';
  const values = ids.map(o => `(${q(o)}, ${axes[o].unit.join(', ')})`).join(', ');
  // Where along the axis each instance points: 0 straight away, 1 straight towards. In a volume the cosine is used,
  // so directions spread evenly over a sphere fill the bins evenly; in a plane the angle is.
  const t = R.dims === 3 ? `(c + 1) / 2` : `1 - acos(greatest(-1, least(1, c))) / pi()`;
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
  // Structures with instances first, each with its spread; then the whole structures, one centre each, in a shorter row.
  const show = [...others.filter(s => labelled.has(s.name) && per[s.name]), ...others.filter(s => !labelled.has(s.name))].slice(0, 8);
  // The row shown in the drawing: the one picked, else the first.
  const sel = show.find(s => s.name === pick) || show[0];
  // Many objects to a group: the dot rows are taller, so overlapping dots can step aside.
  const dense = Math.max(1, ...R.groups.map(g => R.objects.filter(o => o.group === g).length), R.groups.length ? 0 : R.objects.length) > 12;
  const SR = dense ? 11 : 6, G1 = Math.max(1, R.groups.length);
  const tall = s => labelled.has(s.name), rowOf = s => Math.max(tall(s) ? 54 : 26, G1 * SR + 14);
  const top = R.groups.length > 1 ? 30 : 18;
  let yy = top;
  const ys = show.map(s => { const y = yy; yy += rowOf(s); return y; });
  // Under the rows, a diagram of how the angle is taken.
  const GLYPH = 120;
  const H = Math.max(300, yy + 40 + GLYPH);
  const fig = new Figure(host, { width: W, height: H, number, title: `Which way each structure leans, towards the ${prose(ref)}` });

  // Left: the object, the reference in its colour, the axis drawn from the centre to it.
  const rect = { x: 0, y: 4, w: LW, h: H - 24 };
  const view = viewOf(shapes, R.mask, rect.w / rect.h, { dims: R.dims, margin: 1.03 });
  // The object whole and see-through, only the reference solid inside it: the axis is the point of the drawing.
  const panel = fig.panel3d(rect, { view });
  // The structure of the picked row, each instance shaded by how far towards the reference it lies.
  let drawn = shapes, cols = colours;
  if (sel && labelled.has(sel.name)) {
    const a0 = axes[id];
    const cs = a0 ? await query(`SELECT instance_label AS l, instance_polar_nx * ${a0.unit[0]} + instance_polar_ny * ${a0.unit[1]} + ${R.has('instance_polar_nz') ? 'coalesce(instance_polar_nz, 0)' : '0'} * ${a0.unit[2]} AS c
      FROM ${R.src} WHERE row_type = 'instance' AND object_id = ${q(id)} AND instance_entity = ${q(sel.name)} AND isfinite(instance_polar_nx)`) : [];
    const cOf = new Map(cs.map(r => [r.l, r.c]));
    const split = splitByValue(shapes, sel.name, l => cOf.get(l), LEAN, colours[sel.name]);
    drawn = split.shapes; cols = { ...colours, ...split.colours };
  }
  const mine = n => sel && (n === sel.name || n.startsWith(sel.name + '\u0000'));
  drawShapes(panel, drawn, { mask: R.mask, colours: cols, dims: R.dims, style: n => n === ref ? {} : mine(n) ? {} : n === R.mask ? { opacity: .14 } : { show: false } });
  const o = R.byId[id], a = axes[id];
  if (a && o.object_center_x != null) {
    const c = [o.object_center_x, o.object_center_y, o.object_center_z ?? 0];
    const tip = [c[0] + a.unit[0] * a.dist, c[1] + a.unit[1] * a.dist, c[2] + a.unit[2] * a.dist];
    panel.extra = () => {
      const [x0, y0] = panel.project(c), [x1, y1] = panel.project(tip);
      const ang = Math.atan2(y1 - y0, x1 - x0), hl = 7;
      const head = `M${x1},${y1}L${x1 - hl * Math.cos(ang - .4)},${y1 - hl * Math.sin(ang - .4)}L${x1 - hl * Math.cos(ang + .4)},${y1 - hl * Math.sin(ang + .4)}Z`;
      return `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${PAPER}" stroke-width="4"/><line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${INK}" stroke-width="1.6"/>`
        + `<path d="${head}" fill="${INK}"/><circle cx="${x0}" cy="${y0}" r="3.4" fill="${PAPER}" stroke="${INK}" stroke-width="1.2"/>`
        + `<circle cx="${x1}" cy="${y1}" r="11" fill="none" stroke="${INK}" stroke-width=".8" stroke-dasharray="2 2"/>`;
    };
  }

  // Right: a row per structure.
  const x0 = LW + 18, nameW = 112, hx = x0 + nameW, hw = 172, vx = hx + hw + 20, vw = (W - vx - 30) / 2, rx = vx + vw + 16;
  let ink = '';
  if (R.groups.length > 1) ink += groupKey(x0, 12, R.groups);
  ink += `<text class="axis" x="${hx}" y="${top - 4}">share of its ${R.dims === 3 ? 'volume' : 'area'}, away → towards</text>`
    + `<text class="axis" x="${vx}" y="${top - 4}">V, one per ${esc(R.noun)}</text><text class="axis" x="${rx}" y="${top - 4}">R</text>`;
  const gi = oid => Math.max(0, R.groups.indexOf(R.byId[oid]?.group));
  const noTicks = svg => svg.replace(/<text class="tick"[^>]*>[^<]*<\/text>/g, '');
  show.forEach((s, k) => {
    const y = ys[k], name = s.name, rowH = rowOf(s);
    if (s === sel) ink += `<rect x="${x0 - 6}" y="${y}" width="${W - x0 + 6}" height="${rowH - 2}" fill="#efece5"/>`;
    ink += `<rect class="hit" data-p="${esc(name)}" x="${x0 - 6}" y="${y}" width="${W - x0 + 6}" height="${rowH - 2}" fill="transparent" style="cursor:pointer"/>`;
    ink += `<rect x="${x0}" y="${y + 6}" width="8" height="8" rx="1.5" fill="${colours[name]}"/><text class="name" x="${x0 + 12}" y="${y + 13}">${esc(clip(pretty(name), 15))}</text>`;
    let V, Rv = null;
    if (labelled.has(name) && per[name]) {
      const P = per[name];
      // This object filled; each group's objects averaged, each object counting once, as a line.
      const series = [];
      if (P[id]) series.push({ counts: P[id].h, fill: colours[name], opacity: .7 });
      R.groups.forEach((g, i) => {
        const mine = Object.keys(P).filter(oid => R.byId[oid]?.group === g);
        if (!mine.length) return;
        const avg = new Array(BINS).fill(0);
        for (const oid of mine) P[oid].h.forEach((v, b) => { avg[b] += v / P[oid].w / mine.length; });
        series.push({ counts: avg, line: INK, dash: GROUP_MARK[i % 4].dash, weight: .9 });
      });
      ink += noTicks(hist({ x: hx, y: y + 2, w: hw, h: rowH - 4 }, { series, lo: 0, hi: 1, bins: BINS }).svg);
      V = Object.entries(P).map(([oid, p]) => ({ v: p.c / p.w, g: gi(oid), me: oid === id }));
      Rv = Object.entries(P).map(([oid, p]) => ({ v: Math.hypot(...p.v) / p.w, g: gi(oid), me: oid === id }));
    } else {
      // A mask: one centre per object, its direction against the axis.
      V = Object.entries(off[name]).filter(([oid]) => axes[oid]).map(([oid, p]) => ({ v: p.unit.reduce((sum, u, i) => sum + u * axes[oid].unit[i], 0), g: gi(oid), me: oid === id }));
      ink += `<text class="sub" x="${hx}" y="${y + 13}">one centre per ${esc(R.noun)}</text>`;
    }
    const groups = R.groups.length > 1 ? R.groups.length : 1;
    ink += noTicks(strip({ x: vx, y: y + 4, w: vw, h: 20 }, { values: V, groups, lo: -1, hi: 1, mark: 0, colour: colours[name], rowH: SR }).svg);
    if (Rv) ink += noTicks(strip({ x: rx, y: y + 4, w: vw, h: 20 }, { values: Rv, groups, lo: 0, hi: 1, colour: colours[name], rowH: SR }).svg);
  });
  // One axis under each column for every row.
  const by = yy + 2;
  ink += `<text class="tick" x="${hx}" y="${by + 8}">away</text><text class="tick" x="${hx + hw}" y="${by + 8}" text-anchor="end">towards</text>`
    + axis(scale(-1, 1, vx + 3, vx + vw - 3), null, '', { y: by }) + axis(scale(0, 1, rx + 3, rx + vw - 3), null, '', { y: by });
  // How θ is taken: the object's centre, the axis to the reference, one instance and the angle between.
  {
    const gx = x0 + 60, gy = by + 30 + GLYPH / 2 - 10, r = 46, ax = -Math.PI / 2 + .9, ix = ax + 1.05;
    const P = (a, d) => [gx + d * Math.cos(a), gy + d * Math.sin(a)];
    const [rx1, ry1] = P(ax, r * .72), [ix1, iy1] = P(ix, r * .6), arc0 = P(ax, 18), arc1 = P(ix, 18);
    const inst = sel ? colours[sel.name] : MUTED;
    ink += `<ellipse cx="${gx}" cy="${gy}" rx="${r}" ry="${r * .86}" fill="#f1eee8" stroke="#b9b5ad"/>`
      + `<line x1="${gx}" y1="${gy}" x2="${rx1}" y2="${ry1}" stroke="${INK}" stroke-width="1.4"/><circle cx="${rx1}" cy="${ry1}" r="6" fill="${colours[ref] || MUTED}"/>`
      + `<line x1="${gx}" y1="${gy}" x2="${ix1}" y2="${iy1}" stroke="${INK}" stroke-width=".9" stroke-dasharray="2.5 2"/><ellipse cx="${ix1}" cy="${iy1}" rx="5" ry="3.5" fill="${inst}"/>`
      + `<path d="M${arc0[0]},${arc0[1]} A18,18 0 0 1 ${arc1[0]},${arc1[1]}" fill="none" stroke="${INK}" stroke-width=".8"/>`
      + `<text class="lab" x="${P(ax + .52, 25)[0]}" y="${P(ax + .52, 25)[1] + 3}" text-anchor="middle" style="font-size:10px">θ</text>`
      + `<circle cx="${gx}" cy="${gy}" r="2.6" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`
      + ['sub halo', 'sub'].map(c => `<text class="${c}" x="${rx1 + 9}" y="${ry1 + 3}">${esc(prose(ref))}</text>`
        + `<text class="${c}" x="${ix1 + 8}" y="${iy1 + 4}">${sel ? `an instance of ${esc(prose(sel.name))}` : 'an instance'}</text>`
        + `<text class="${c}" x="${gx - 8}" y="${gy + 14}" text-anchor="end">centre</text>`).join('');
    const tx = gx + r + 120;
    [['cos θ', '+1 straight towards, 0 to the side, −1 straight away'],
     ['V', `the mean cos θ of a structure in one ${R.noun}, by size`],
     ['R', 'how much its instances share one direction, 0 to 1']].forEach(([a, b], i) => {
      ink += `<text class="lab" x="${tx}" y="${gy - 18 + i * 16}" style="font-size:10px">${a}</text><text class="sub" x="${tx + 34}" y="${gy - 18 + i * 16}">${esc(b)}</text>`;
    });
  }
  // The key to the shades, under the drawing.
  if (sel && labelled.has(sel.name)) {
    let kx = 0; const ky = H - 14;
    ink += `<text class="sub" x="${kx}" y="${ky + 7}">${esc(pretty(sel.name))}: away</text>`; kx += (pretty(sel.name).length + 6) * 4.7;
    LEAN.forEach((c, i) => { ink += `<rect x="${kx}" y="${ky}" width="9" height="8" rx="1.5" fill="${shade(colours[sel.name], i, LEAN.length)}"/>`; kx += 11; });
    ink += `<text class="sub" x="${kx + 2}" y="${ky + 7}">towards</text>`;
  }
  fig.ink(ink);
  fig.svg.addEventListener('click', e => { const p = e.target.dataset?.p; if (p && p !== sel?.name) onPick(p); });
  await fig.drawAll();
  fig.setCaption(`<b>${esc(number)} | Which way each structure leans, towards the ${esc(prose(ref))}.</b> Each ${esc(R.noun)} has an axis from its centre (ring) to its ${esc(prose(ref))} (arrow), shown here for ${esc(R.byId[id].name)}.
    For each structure, the histogram shows how its ${R.dims === 3 ? 'volume' : 'area'} is spread over the angle θ between this axis and the direction from the centre to each instance, from directly away (left) to directly towards (right). ${R.dims === 3 ? 'The bins are equal steps in cos θ, so a structure spread evenly over all directions fills every bin equally.' : 'The bins are equal steps in angle.'} Bars show ${esc(R.byId[id].name)}${R.groups.length > 1 ? `, and lines show the mean over the ${esc(R.noun)}s of each group` : ''}.
    <b>V</b> is the mean of cos θ, weighted by size, with one value per ${esc(R.noun)} shown as ${stripWords(R, R.noun, R.objects)}. It is +1 when the whole structure lies towards the ${esc(prose(ref))}, −1 when it all lies away from it and 0 when neither side is preferred. <b>R</b> is the length of the mean direction, which is 1 when all instances point the same way and 0 when their directions cancel out. Both measures follow Polarity-JaM (Giese et al., <i>Nat. Commun.</i> 2025). The drawing shows the structure of the highlighted row, with each instance shaded from away (pale) to towards (dark), and clicking a row shows another structure.`);
  return fig;
}
