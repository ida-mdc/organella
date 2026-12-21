// Where things lie, in two ways that read without a key.
//   a  depth: for each structure, how much of it lies at each depth from the object's centre to its edge, over what an even spread
//      would put there (1 on the dashed line). Depth is an instance's share of the way from the centre to the object's edge in its own
//      direction, so a cell of any shape runs from 0 to 1. In a body every ray from the centre leaves once (star-shaped), an even
//      spread puts a share s³ of it within depth s in a volume (s² in a plane); the curve is the observed share over that.
//      (Radial distribution as in CellProfiler's MeasureObjectIntensityDistribution, and Peng & Murphy 2011.)
//   b  territories: every object turned so that its axis, from its centre towards one structure, points up; the instances of all objects
//      of a group laid over each other on an object of radius 1; each structure as the region that holds half of its instances, the
//      densest half (Schauer et al. 2010, Nature Methods). In a volume, the distance from the axis is drawn to both sides.
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { scale, GROUP_MARK, groupKey } from '../kit/charts.js';
import { col, query } from '../kit/data.js';
import { INK, MUTED, RULE, PAPER, pretty, prose } from '../kit/style.js';

const W = 720, BINS = 32, DEPTHS = 8;

/** Which cell of the direction grid a unit vector falls in: the grid the report counts the object's reach on. */
function cellOf(nz, ny, nx, dims) {
  if (dims === 2) return Math.min(359, Math.max(0, Math.floor((Math.atan2(ny, nx) + Math.PI) / (2 * Math.PI) * 360)));
  const zb = Math.min(BINS - 1, Math.max(0, Math.floor((nz + 1) / 2 * BINS)));
  const ab = Math.min(BINS - 1, Math.max(0, Math.floor((Math.atan2(ny, nx) + Math.PI) / (2 * Math.PI) * BINS)));
  return [zb, ab];
}

export function canShowWhere(R) {
  return R.has('polar_shape_reach') && R.has('instance_polar_nx') && R.has('instance_polar_dist') && R.instanceStructures.length > 0;
}

export async function where(host, R, { number, colours, towards = null }) {
  const dims = R.dims;
  const reachRows = await query(`SELECT object_id, polar_shape_reach AS reach FROM ${R.src} WHERE row_type = 'object' AND polar_shape_reach IS NOT NULL`);
  const reachOf = Object.fromEntries(reachRows.map(r => [r.object_id, JSON.parse(r.reach)]));
  const size = R.pick([dims === 2 ? 'instance_area' : 'instance_volume'])[0];
  const rows = await query(`SELECT object_id, instance_entity AS s, instance_polar_nx AS nx, instance_polar_ny AS ny,
      ${R.has('instance_polar_nz') ? 'coalesce(instance_polar_nz, 0)' : '0'} AS nz, instance_polar_dist AS d${size ? `, ${col(size)} AS v` : ''}
    FROM ${R.src} WHERE row_type = 'instance' AND instance_polar_dist IS NOT NULL AND isfinite(instance_polar_nx)`);
  // Depth: the share of the way out, the instance's distance over the object's reach in its direction.
  for (const r of rows) {
    const g = reachOf[r.object_id];
    if (!g) continue;
    const c = cellOf(r.nz, r.ny, r.nx, dims), reach = dims === 2 ? g[c] : g[c[0]]?.[c[1]];
    r.out = reach > 0 ? Math.min(1, r.d / reach) : null;
  }
  // Depths and territories need many instances an object: a nucleus alone would draw one point a cell.
  const structures = R.instanceStructures.map(s => s.s).filter(s => s !== R.mask && R.manyInstances(s) && rows.some(r => r.s === s && r.out != null)).slice(0, 8);
  if (!structures.length) return null;
  const groups = R.groups.length ? R.groups : [''];

  // Each object's axis: towards the structure that sits furthest off its centre, unless one is asked for.
  const axes = await axesOf(R);
  const choices = Object.keys(axes).filter(s => s !== R.mask && Object.keys(axes[s]).length >= Math.max(2, R.objects.length / 2));
  // A structure measured whole comes first: an axis towards the mean of a structure's own instances would make them gather on it.
  const med = s => { const v = Object.values(axes[s]).map(x => x.d).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
  const whole = s => Object.values(axes[s]).some(x => x.whole);
  choices.sort((a, b) => whole(b) - whole(a) || med(b) - med(a));

  const wrap = document.createElement('div'); host.appendChild(wrap);
  const draw = ref => { choose('where', 'towards', ref, choices[0]); wrap.innerHTML = ''; drawFigure(wrap, R, { number, colours, rows, structures, groups, axes, ref, choices, onPick: draw }); };
  towards ??= chosen('where', 'towards');
  draw(choices.includes(towards) ? towards : choices[0] ?? null);
  return wrap;
}

function drawFigure(host, R, { number, colours, rows, structures, groups, axes, ref, choices, onPick }) {
  const dims = R.dims;
  // a: one small chart per structure, four to a row.
  const cols = Math.min(4, structures.length), gap = 22, cw = Math.min(330, (W - (cols - 1) * gap) / cols), ch = 92, aRows = Math.ceil(structures.length / cols);
  const aH = 30 + aRows * (ch + 46);
  // The territories of every structure but the one the axis points to: that one would only show where the axis was put.
  const placed = structures.filter(s => s !== ref);
  // A disc per group up to eight, in two rows past four; more groups are laid over each other in one disc.
  const terr = !ref || !placed.length ? [] : groups.length <= 8 ? groups : [''];
  const perRow = terr.length <= 4 ? terr.length : Math.ceil(terr.length / 2), tRows = perRow ? Math.ceil(terr.length / perRow) : 0;
  const disc = Math.min(200, (W - 160) / Math.max(1, perRow) - 30), bH = tRows * (disc + 60);
  const H = aH + bH;
  const fig = new Figure(host, { width: W, height: H, number, title: 'Where things lie' });
  if (choices.length) {
    const sel = document.createElement('select');
    sel.innerHTML = choices.map(c => `<option value="${esc(c)}" ${c === ref ? 'selected' : ''}>axis towards ${esc(prose(c))}</option>`).join('');
    sel.onchange = () => onPick(sel.value);
    fig.controls.appendChild(sel);
  }
  let ink = '';
  fig.heading(0, 0, 'a', `Radial profile: how much of each structure lies at each depth`);
  if (R.groups.length > 1 && R.groups.length <= 4) ink += groupKey(W - 170, 11, R.groups);
  // A log scale of enrichment from the lowest to the highest value drawn, in powers of two, at least from ×½ to ×2 and at most ×1/16 to ×16.
  let lo = .5, hi = 2;
  for (const s of structures) for (const g of groups) {
    const e = enrichment(rows.filter(r => r.s === s && r.out != null && (g === '' || R.byId[r.object_id]?.group === g)), dims);
    for (const v of e || []) if (v > 0 && Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  }
  lo = Math.max(1 / 16, 2 ** Math.floor(Math.log2(lo))); hi = Math.min(16, 2 ** Math.ceil(Math.log2(hi)));
  const y = scale(lo, hi, 0, 1, true);
  structures.forEach((s, k) => {
    const x0 = (k % cols) * (cw + gap), y0 = 30 + Math.floor(k / cols) * (ch + 46) + 20;
    ink += `<text class="name" x="${x0}" y="${y0 - 12}" style="fill:${colours[s]}">${esc(pretty(s))}</text>`;
    const X = scale(0, 1, x0 + 34, x0 + cw - 22), Y = v => y0 + ch - y(Math.min(hi, Math.max(lo, v))) * ch;
    // The even spread, and the frame.
    ink += `<line x1="${X(0)}" x2="${X(1)}" y1="${Y(1)}" y2="${Y(1)}" stroke="#c9c4ba" stroke-width="2.2"/><text class="tick" x="${X(1) + 2}" y="${Y(1) + 3}">even</text>`
      + `<line x1="${X(0)}" x2="${X(1)}" y1="${y0 + ch}" y2="${y0 + ch}" stroke="${RULE}" stroke-width=".8"/>`;
    const ticks = [];
    for (let t = lo; t <= hi * 1.001; t *= 2) if (t === lo || t === hi || t === 1 || (Math.log2(hi / lo) <= 4)) ticks.push(t);
    for (const t of ticks) ink += `<text class="tick" x="${x0 + 30}" y="${Y(t) + 3}" text-anchor="end">${t < 1 ? `1/${Math.round(1 / t)}` : t}</text>`;
    ink += `<text class="axis" transform="translate(${x0 + 7},${y0 + ch / 2}) rotate(-90)" text-anchor="middle">× even spread</text>`;
    ink += `<text class="tick" x="${X(0)}" y="${y0 + ch + 10}" text-anchor="start">centre</text><text class="tick" x="${X(.5)}" y="${y0 + ch + 10}" text-anchor="middle">depth</text><text class="tick" x="${X(1)}" y="${y0 + ch + 10}" text-anchor="end">edge</text>`;
    // Past four groups, each is a thin grey line behind all of them together in the structure's colour.
    const many = groups.length > 4;
    (many ? [...groups, ''] : groups).forEach((g, gi) => {
      const mine = rows.filter(r => r.s === s && r.out != null && (g === '' || R.byId[r.object_id]?.group === g));
      const e = enrichment(mine, dims);
      if (!e) return;
      const m = GROUP_MARK[gi % GROUP_MARK.length];
      const pts = e.map((v, i) => [X((i + .5) / DEPTHS), Y(v)]);
      if (many && g !== '') { ink += `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}" fill="none" stroke="${MUTED}" stroke-opacity=".55" stroke-width=".8"/>`; return; }
      if (many) { ink += `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}" fill="none" stroke="${colours[s]}" stroke-width="1.8"/>`; return; }
      // A depth with nothing of it drawn at the floor of the scale, so the line shows it as empty.
      ink += `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}" fill="none" stroke="${groups.length > 1 ? INK : colours[s]}" stroke-width="1.3" stroke-dasharray="${groups.length > 1 ? m.dash : ''}"/>`
        + pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="1.8" fill="${groups.length > 1 ? m.fill : colours[s]}" stroke="${groups.length > 1 ? m.stroke : colours[s]}" stroke-width=".8"/>`).join('');
    });
  });

  // b: the territories, a disc per group.
  if (terr.length) {
    const yb = aH + 12;
    fig.heading(0, yb - 12, 'b', `Territories: where each structure gathers, every ${R.noun} turned so its axis points up`);
    terr.forEach((g, gi) => {
      const cx = 16 + (gi % perRow) * (disc + 40) + (dims === 3 ? disc * .2 : disc / 2), cy = yb + 14 + Math.floor(gi / perRow) * (disc + 60) + disc / 2, r = disc / 2 * .82;
      // In a volume only the distance from the axis is defined, not a side: the territories are drawn on one side of it, a half disc.
      const half = dims === 3, clip = `half${gi}`;
      ink += half
        ? `<path d="M${cx},${cy - r} A${r},${r} 0 0 1 ${cx},${cy + r} Z" fill="${PAPER}" stroke="${RULE}" stroke-width="1"/><defs><clipPath id="${clip}"><rect x="${cx}" y="${cy - r - 2}" width="${r + 2}" height="${2 * r + 4}"/></clipPath></defs>`
          + `<line x1="${cx}" y1="${cy + r}" x2="${cx}" y2="${cy - r - 8}" stroke="${MUTED}" stroke-width=".7"/><path d="M${cx},${cy - r - 11} l-3,5 l6,0 Z" fill="${MUTED}"/>`
          + `<text class="tick" x="${cx + r / 2}" y="${cy + r + 10}" text-anchor="middle">distance from the axis →</text>`
        : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${PAPER}" stroke="${RULE}" stroke-width="1"/>`
          + `<line x1="${cx}" y1="${cy}" x2="${cx}" y2="${cy - r - 8}" stroke="${MUTED}" stroke-width=".7"/><path d="M${cx},${cy - r - 11} l-3,5 l6,0 Z" fill="${MUTED}"/>`;
      if (half) ink += `<g clip-path="url(#${clip})">`;
      for (const s of placed) {
        const pts = [];
        for (const o of rows) {
          if (o.s !== s || o.out == null || (g !== '' && R.byId[o.object_id]?.group !== g)) continue;
          const a = axes[ref]?.[o.object_id]; if (!a) continue;
          // Along the axis, and the distance from it, both as shares of the way to the edge.
          const u = [o.nx, o.ny, o.nz], along = u[0] * a.u[0] + u[1] * a.u[1] + u[2] * a.u[2];
          const side = dims === 2 ? Math.sign(a.u[0] * u[1] - a.u[1] * u[0]) || 1 : 1;
          const across = Math.sqrt(Math.max(0, 1 - along * along)) * side;
          pts.push([o.out * across, o.out * along]);
          if (dims === 3) pts.push([-o.out * across, o.out * along]);
        }
        if (pts.length < 8) continue;
        ink += territory(pts, cx, cy, r, colours[s]);
      }
      if (half) ink += '</g>';
      ink += `<circle cx="${cx}" cy="${cy}" r="1.8" fill="${INK}"/>`;
      ink += `<text class="lab" x="${half ? cx + r / 2 : cx}" y="${cy + r + 26}" text-anchor="middle">${esc(g || `all ${R.noun}s`)}</text>`;
      if (gi === 0) ink += `<text class="tick" x="${cx + 6}" y="${cy - r - 4}">towards ${esc(prose(ref))}</text>`;
    });
    // Which colour is which, beside the discs.
    let ly = yb + 24;
    const lx = 16 + perRow * (disc + 40);
    for (const s of placed) { ink += `<rect x="${lx}" y="${ly - 7}" width="9" height="9" fill="${colours[s]}" fill-opacity=".35" stroke="${colours[s]}"/><text class="tick" x="${lx + 14}" y="${ly + 1}">${esc(pretty(s))}</text>`; ly += 14; }
  }
  fig.ink(ink);
  fig.drawAll();
  const unitOf = esc(R.sizeWord);
  fig.setCaption(`<b>${esc(number)} | Where things lie in the ${esc(R.noun)}.</b> <b>a</b>, Radial profiles. The depth of an instance is its distance from the centre of the ${esc(R.noun)} as a share of the way to the ${esc(R.noun)}'s edge in the same direction, so that every ${esc(R.noun)}, whatever its shape, runs from 0 (centre) to 1 (edge). For each structure, the ${unitOf} of its instances at each of eight depths is divided by what an even spread through the ${esc(R.noun)} would place there, which grows towards the edge as the outer depths hold more of the ${esc(R.noun)} (a share s${R.dims === 3 ? '³' : '²'} of it lies within depth s); so an even spread is a flat line at 1 (thick grey), above 1 the structure is enriched at that depth, below 1 depleted (log scale, doubling at each step).
    ${R.groups.length > 4 ? `Grey lines, one per group; coloured, every ${esc(R.noun)} together.` : R.groups.length > 1 ? 'A line per group.' : ''}
    ${terr.length ? `<b>b</b>, Territories. Every ${esc(R.noun)} is turned so that the direction from its centre to its ${esc(prose(ref))} (arrow) points up and scaled to a circle of radius 1; the instances of all ${esc(R.noun)}s ${terr.length === 1 && groups.length > 1 ? '' : 'of a group '}are then laid over each other, and each structure is drawn as the smallest region holding the densest half of its instances${dims === 3 ? `. In a volume an instance has a position along the axis (up) and a distance from it (right), but no side, so the territories fill a half disc` : ''}. A territory that sits off-centre shows a structure placed consistently with respect to the axis.` : ''}`);
}

/** Observed share at each depth over an even spread's, by size; null with too few instances. */
function enrichment(list, dims) {
  if (list.length < 5) return null;
  const w = new Array(DEPTHS).fill(0);
  let total = 0;
  for (const r of list) { const b = Math.min(DEPTHS - 1, Math.floor(r.out * DEPTHS)), v = r.v > 0 ? r.v : 1; w[b] += v; total += v; }
  return w.map((v, i) => (v / total) / (((i + 1) / DEPTHS) ** dims - (i / DEPTHS) ** dims));
}

/** The region holding the densest half of points (x, y in object radii; y up), filled with its edge, on a disc of radius r at cx, cy. */
function territory(pts, cx, cy, r, colour) {
  const N = 56, lo = -1.1, hi = 1.1, step = (hi - lo) / N, bw = .12;
  const grid = new Float64Array((N + 1) * (N + 1));
  const k = Math.ceil(3 * bw / step);
  for (const [x, y] of pts) {
    const i0 = Math.round((x - lo) / step), j0 = Math.round((y - lo) / step);
    for (let i = Math.max(0, i0 - k); i <= Math.min(N, i0 + k); i++) for (let j = Math.max(0, j0 - k); j <= Math.min(N, j0 + k); j++) {
      const dx = lo + i * step - x, dy = lo + j * step - y;
      grid[j * (N + 1) + i] += Math.exp(-(dx * dx + dy * dy) / (2 * bw * bw));
    }
  }
  // The level above which half the density lies.
  const sorted = Array.from(grid).sort((a, b) => b - a), total = sorted.reduce((a, b) => a + b, 0);
  let acc = 0, level = sorted[0];
  for (const v of sorted) { acc += v; level = v; if (acc >= total / 2) break; }
  const P = (i, j) => [cx + (lo + i * step) * r, cy - (lo + j * step) * r];
  let fill = '', line = '';
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const a = grid[j * (N + 1) + i], b = grid[j * (N + 1) + i + 1], c = grid[(j + 1) * (N + 1) + i + 1], d = grid[(j + 1) * (N + 1) + i];
    if ((a + b + c + d) / 4 >= level) { const [x, y] = P(i, j + 1), s = (step * r + .3).toFixed(2); fill += `M${x.toFixed(1)},${y.toFixed(1)}h${s}v${s}h-${s}Z`; }
    // Marching squares: where the level crosses an edge of this square, a segment between the crossings.
    const cs = [];
    const edge = (v0, v1, p0, p1) => { if ((v0 >= level) !== (v1 >= level)) { const t = (level - v0) / (v1 - v0); cs.push([p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1])]); } };
    edge(a, b, P(i, j), P(i + 1, j)); edge(b, c, P(i + 1, j), P(i + 1, j + 1)); edge(c, d, P(i + 1, j + 1), P(i, j + 1)); edge(d, a, P(i, j + 1), P(i, j));
    for (let m = 0; m + 1 < cs.length; m += 2) line += `M${cs[m][0].toFixed(1)},${cs[m][1].toFixed(1)}L${cs[m + 1][0].toFixed(1)},${cs[m + 1][1].toFixed(1)}`;
  }
  return `<path d="${fill}" fill="${colour}" fill-opacity=".22"/><path d="${line}" fill="none" stroke="${colour}" stroke-width="1.3"/>`;
}

/** Each object's direction towards each structure, as the polarity figure reads it. */
async function axesOf(R) {
  const out = {};
  const w = R.has('instance_volume') ? 'instance_volume' : 'instance_area';
  const nz = R.has('instance_polar_nz') ? 'coalesce(instance_polar_nz, 0)' : '0';
  const rows = await query(`SELECT object_id, instance_entity AS s, sum(${w} * instance_polar_dist * instance_polar_nx) / sum(${w}) AS x,
    sum(${w} * instance_polar_dist * instance_polar_ny) / sum(${w}) AS y, sum(${w} * instance_polar_dist * ${nz}) / sum(${w}) AS z
    FROM ${R.src} WHERE row_type = 'instance' AND isfinite(instance_polar_nx) AND ${w} > 0 GROUP BY 1, 2`);
  for (const r of rows) { const d = Math.hypot(r.x, r.y, r.z); if (d > 0) (out[r.s] ??= {})[r.object_id] = { u: [r.x / d, r.y / d, r.z / d], d }; }
  const z = R.has('polar_nz') ? 'coalesce(polar_nz, 0)' : '0';
  if (R.has('polar_dist')) {
    const ent = await query(`SELECT object_id, entity_name AS s, polar_dist AS d, polar_nx AS x, polar_ny AS y, ${z} AS z
      FROM ${R.src} WHERE row_type = 'entity' AND polar_dist > 0 AND isfinite(polar_nx)`);
    for (const r of ent) if (!out[r.s]?.[r.object_id]) (out[r.s] ??= {})[r.object_id] = { u: [r.x, r.y, r.z], d: r.d, whole: true };
  }
  return out;
}
