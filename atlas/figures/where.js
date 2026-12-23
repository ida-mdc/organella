// Where things lie, in two ways that read without a key.
//   a  depth: for each structure, the share of it that lies in each of eight rings from the object's centre to its edge, beside the share
//      of the object's own size in each ring. Depth is an instance's share of the way from the centre to the object's edge in its own
//      direction, so a cell of any shape runs from 0 to 1. In a body every ray from the centre leaves once (star-shaped), so a share s³
//      of the object lies within depth s in a volume (s² in a plane). (Radial distribution as in CellProfiler's
//      MeasureObjectIntensityDistribution, and Peng & Murphy 2011.)
//   b  territories: every object turned so that its axis, from its centre towards one structure, points up; the instances of all objects
//      of a group laid over each other on an object of radius 1; each structure as the region that holds half of its instances, the
//      densest half (Schauer et al. 2010, Nature Methods). In a volume, the distance from the axis is drawn to both sides.
import { Figure, esc } from '../kit/figure.js';
import { scale, GROUP_MARK, groupKey } from '../kit/charts.js';
import { col, query } from '../kit/data.js';
import { INK, MUTED, RULE, PAPER, pretty, prose, textHue } from '../kit/style.js';
import { axesOf, referencesOf, chosenReference, referenceMenu, follow, axisSketch } from '../kit/axis.js';

const W = 720, BINS = 32, DEPTHS = 8, OWN = '#e6e2d9';

/** Which cell of the direction grid a unit vector falls in: the grid the report counts the object's reach on. */
function cellOf(nz, ny, nx, dims) {
  if (dims === 2) return Math.min(359, Math.max(0, Math.floor((Math.atan2(ny, nx) + Math.PI) / (2 * Math.PI) * 360)));
  const zb = Math.min(BINS - 1, Math.max(0, Math.floor((nz + 1) / 2 * BINS)));
  const ab = Math.min(BINS - 1, Math.max(0, Math.floor((Math.atan2(ny, nx) + Math.PI) / (2 * Math.PI) * BINS)));
  return [zb, ab];
}

// Only with an object mask: without one, the centre and the boundary are those of the image, which say nothing of where a structure lies.
export function canShowWhere(R) {
  return !!R.mask && R.has('polar_shape_reach') && (R.has('polar_mask_counts') || R.has('instance_polar_nx') && R.has('instance_polar_dist') && R.instanceStructures.length > 0);
}

/**
 * A mask as weighted points: one per direction and depth bin of its polar_mask_counts that holds voxels, at the bin's centre, weighted
 * by its voxel count; in the same form as an instance row (direction nx, ny, nz; depth out; weight v).
 */
function maskRows(e, dims) {
  const c = JSON.parse(e.counts), out = [];
  if (dims === 2) c.forEach((depths, a) => {
    const t = -Math.PI + (a + .5) * 2 * Math.PI / c.length;
    depths.forEach((v, k) => { if (v > 0) out.push({ object_id: e.object_id, s: e.s, nx: Math.cos(t), ny: Math.sin(t), nz: 0, out: (k + .5) / depths.length, v, mask: true }); });
  });
  else c.forEach((row, i) => {
    const nz = -1 + (i + .5) * 2 / c.length, rho = Math.sqrt(Math.max(0, 1 - nz * nz));
    row.forEach((depths, j) => {
      const t = -Math.PI + (j + .5) * 2 * Math.PI / row.length;
      depths.forEach((v, k) => { if (v > 0) out.push({ object_id: e.object_id, s: e.s, nx: rho * Math.cos(t), ny: rho * Math.sin(t), nz, out: (k + .5) / depths.length, v, mask: true }); });
    });
  });
  return out;
}

/** What the depth charts and territories are drawn from: a point per instance (or per bin of a mask's voxels) with its direction and
 *  depth, the structures that have enough of them, and each object's axis towards each reference. Null when there is nothing to draw. */
async function placesOf(R) {
  const dims = R.dims;
  const reachRows = await query(`SELECT object_id, polar_shape_reach AS reach FROM ${R.src} WHERE row_type = 'object' AND polar_shape_reach IS NOT NULL`);
  const reachOf = Object.fromEntries(reachRows.map(r => [r.object_id, JSON.parse(r.reach)]));
  const size = R.pick([dims === 2 ? 'instance_area' : 'instance_volume'])[0];
  const rows = !R.has('instance_polar_nx') ? [] : await query(`SELECT object_id, instance_entity AS s, instance_polar_nx AS nx, instance_polar_ny AS ny,
      ${R.has('instance_polar_nz') ? 'coalesce(instance_polar_nz, 0)' : '0'} AS nz, instance_polar_dist AS d${size ? `, ${col(size)} AS v` : ''}
    FROM ${R.src} WHERE row_type = 'instance' AND instance_polar_dist IS NOT NULL AND isfinite(instance_polar_nx)`);
  // Depth: the share of the way out, the instance's distance over the object's reach in its direction.
  for (const r of rows) {
    const g = reachOf[r.object_id];
    if (!g) continue;
    const c = cellOf(r.nz, r.ny, r.nx, dims), reach = dims === 2 ? g[c] : g[c[0]]?.[c[1]];
    r.out = reach > 0 ? Math.min(1, r.d / reach) : null;
  }
  // A mask comes in as its voxels, summed by direction and depth: its depth already counted against the object's reach.
  const masked = new Set();
  if (R.has('polar_mask_counts')) {
    const ents = await query(`SELECT object_id, entity_name AS s, polar_mask_counts AS counts FROM ${R.src} WHERE row_type = 'entity' AND polar_mask_counts IS NOT NULL`);
    for (const e of ents) if (e.s !== R.mask) { masked.add(e.s); for (const r of maskRows(e, dims)) rows.push(r); }
  }
  // Depths and territories need many points an object: instances of a structure that has many, or the voxels of a mask; a nucleus
  // segmented as one instance alone would draw one point a cell. In the order of the report's structures, as in the lean figure.
  const structures = R.structures.map(s => s.name).filter(s => s !== R.mask && rows.some(r => r.s === s && r.out != null)
    && (masked.has(s) || R.instanceStructures.some(x => x.s === s) && R.manyInstances(s))).slice(0, 10);
  if (!structures.length) return null;
  // Each object's axis, towards the reference the two relation figures share.
  const axes = await axesOf(R);
  return { rows, structures, axes, choices: referencesOf(R, axes) };
}

export async function where(host, R, { number, colours, towards = null }) {
  const found = await placesOf(R);
  if (!found) return null;
  const { rows, structures, axes, choices } = found;
  const groups = R.groups.length ? R.groups : [''];

  const wrap = document.createElement('div'); host.appendChild(wrap);
  const draw = ref => { wrap.innerHTML = ''; drawFigure(wrap, R, { number, colours, rows, structures, groups, axes, ref, choices }); };
  draw(towards && choices.includes(towards) ? towards : chosenReference(choices));
  follow(wrap, ref => { if (choices.includes(ref)) draw(ref); });
  return wrap;
}

function drawFigure(host, R, { number, colours, rows, structures, groups, axes, ref, choices }) {
  const dims = R.dims;
  // a: one small chart per structure, four to a row.
  const cols = Math.min(4, structures.length), gap = 22, cw = Math.min(330, (W - (cols - 1) * gap) / cols), ch = 92, aRows = Math.ceil(structures.length / cols);
  // Above the charts, a sketch of how depth is read.
  const SK = 96, aH = 30 + SK + aRows * (ch + 46);
  // The territories of every structure but the one the axis points to: that one would only show where the axis was put.
  const placed = structures.filter(s => s !== ref);
  // A disc per group up to twelve, in two rows past four; more groups are laid over each other in one disc.
  const terr = !ref || !placed.length ? [] : groups.length <= 12 ? groups : [''];
  const perRow = terr.length <= 4 ? terr.length : Math.ceil(terr.length / 2), tRows = perRow ? Math.ceil(terr.length / perRow) : 0;
  const disc = Math.min(200, (W - 160) / Math.max(1, perRow) - 30);
  // A row of three steps that explain the territories, then the discs with the key beside them.
  // The key to the territories: a heading, a swatch per structure and the even spread, wrapped onto more lines where one is not enough.
  const keyItems = [{ head: true, w: 132 }, ...placed.map(st => ({ st, w: 24 + pretty(st).length * 5.2 })), { even: true, w: 190 }];
  const keyLines = [[]];
  let used = 0;
  for (const it of keyItems) { if (used + it.w > W && keyLines.at(-1).length) { keyLines.push([]); used = 0; } keyLines.at(-1).push(it); used += it.w; }
  const keyExtra = (keyLines.length - 1) * 14;
  const bH = !terr.length ? 0 : 26 + 2 * 46 + 96 + tRows * (disc + 60) + (disc < 120 ? 10 : 0) + keyExtra;
  const H = aH + bH;
  const fig = new Figure(host, { width: W, height: H, number, title: 'Spatial distribution of structures' });
  if (R.manyPerFile) fig.toggle('where', 'perfile', 'a line per file');
  if (choices.length) fig.controls.appendChild(referenceMenu(choices, ref));
  let ink = '';
  fig.heading(0, 0, 'a', `Radial depth distribution`);
  if (R.groups.length > 1) ink += R.groups.length <= 4 ? groupKey(W - 170, 11, R.groups) : groupKey(W - 340, 4, R.groups, { width: 340, down: true });
  // The share of a structure's volume in each of eight rings from the centre to the edge, with the share of the cell's own volume in each:
  // the outer rings hold more of the cell, so a structure spread evenly through it has the grey bars' shape.
  const own = Array.from({ length: DEPTHS }, (_, i) => ((i + 1) / DEPTHS) ** dims - (i / DEPTHS) ** dims);
  let hi = Math.max(...own);
  for (const s of structures) for (const g of groups) {
    const e = shares(rows.filter(r => r.s === s && r.out != null && (g === '' || R.byId[r.object_id]?.group === g)));
    for (const v of e || []) hi = Math.max(hi, v);
  }
  hi = Math.ceil(hi * 20) / 20;
  const y = scale(0, hi, 0, 1);
  {
    const s0 = structures.find(x => x !== ref) || structures[0];
    ink += axisSketch(46, 30 + SK / 2, 34, { instColour: colours[s0], mode: 'depth' })
      + wrapText(`Depth places an instance between the centre and the edge of its ${R.noun}. It is the distance a from the centre to the instance, divided by the distance a + b from the centre to the edge in the same direction, so the edge lies at 1 in every direction, whatever the size and shape of the ${R.noun}.`, 300).map((l, k) => `<text class="sub" x="${330}" y="${30 + SK / 2 - 18 + k * 11}">${esc(l)}</text>`).join('');
  }
  // The grey bars' key; past four groups it moves left, as the group key then takes the right of the line.
  const ox = R.groups.length > 4 ? 220 : W - 345;
  ink += `<rect x="${ox}" y="3" width="9" height="9" fill="${OWN}"/><text class="tick" x="${ox + 13}" y="11">the ${esc(R.noun)}'s own ${esc(R.sizeWord)}</text>`;
  structures.forEach((s, k) => {
    const x0 = (k % cols) * (cw + gap), y0 = 30 + SK + Math.floor(k / cols) * (ch + 46) + 20;
    ink += `<text class="name" x="${x0}" y="${y0 - 12}" style="fill:${textHue(colours[s])}">${esc(pretty(s))}</text>`;
    const X = scale(0, 1, x0 + 34, x0 + cw - 22), Y = v => y0 + ch - y(Math.min(hi, Math.max(0, v))) * ch;
    ink += own.map((v, i) => `<rect x="${X(i / DEPTHS).toFixed(1)}" y="${Y(v).toFixed(1)}" width="${(X(1) - X(0)) / DEPTHS - 1}" height="${(y0 + ch - Y(v)).toFixed(1)}" fill="${OWN}"/>`).join('')
      + `<line x1="${X(0)}" x2="${X(1)}" y1="${y0 + ch}" y2="${y0 + ch}" stroke="${RULE}" stroke-width=".8"/>`;
    for (const t of [0, hi]) ink += `<text class="tick" x="${x0 + 30}" y="${Y(t) + 3}" text-anchor="end">${Math.round(t * 100)}%</text>`;
    ink += `<text class="axis" transform="translate(${x0 + 7},${y0 + ch / 2}) rotate(-90)" text-anchor="middle">share of the structure</text>`;
    ink += `<text class="tick" x="${X(0)}" y="${y0 + ch + 10}" text-anchor="start">centre</text><text class="tick" x="${X(1)}" y="${y0 + ch + 10}" text-anchor="end">edge</text>`;
    // Where a file holds many objects, each file's objects pooled as well: a thin line in its group's dash, under the groups'.
    if (R.manyPerFile) for (const f of R.files) {
      const ids = new Set(f.objects.map(o => o.object_id)), e = shares(rows.filter(r => r.s === s && r.out != null && ids.has(r.object_id)));
      if (!e) continue;
      const m = GROUP_MARK[Math.max(0, R.groups.indexOf(f.group)) % GROUP_MARK.length];
      ink += `<path class="perfile" d="${e.map((v, i) => `${i ? 'L' : 'M'}${X((i + .5) / DEPTHS).toFixed(1)},${Y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="${groups.length > 1 ? '#a9a399' : colours[s]}" stroke-opacity="${groups.length > 1 ? 1 : .45}" stroke-width=".6" stroke-dasharray="${groups.length > 1 ? m.dash : ''}"/>`;
    }
    groups.forEach((g, gi) => {
      const mine = rows.filter(r => r.s === s && r.out != null && (g === '' || R.byId[r.object_id]?.group === g));
      const e = shares(mine);
      if (!e) return;
      const m = GROUP_MARK[gi % GROUP_MARK.length];
      const pts = e.map((v, i) => [X((i + .5) / DEPTHS), Y(v)]);
      // A depth with nothing of it drawn at the floor of the scale, so the line shows it as empty.
      ink += `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}" fill="none" stroke="${groups.length > 1 ? m.line : colours[s]}" stroke-width="1.3" stroke-dasharray="${groups.length > 1 ? m.dash : ''}"/>`
        + pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="1.8" fill="${groups.length > 1 ? m.fill : colours[s]}" stroke="${groups.length > 1 ? m.stroke : colours[s]}" stroke-width=".8"/>`).join('');
    });
  });

  // b: the territories. A row of three small steps first explains how they are made, then a disc per group.
  if (terr.length) {
    const yb = aH + 12, half = dims === 3;
    fig.heading(0, yb - 12, 'b', `Territories around the ${R.noun} axis`);
    const ptsOf = (st, keep, mirror = true) => pointsIn(rows, axes[ref], dims, st, keep, mirror);
    const even = evenPoints(dims);
    // The densest half of an even spread, smoothed exactly as the territories are, from a regular grid so that it carries no noise.
    const evenDensity = density(evenGrid(dims));
    const evenRegion = (cx, cy, r) => region(evenDensity, cx, cy, r, MUTED, true);
    const frame = (cx, cy, r) => discFrame(cx, cy, r, half);
    const dot = (p, cx, cy, r, colour, o = 1) => `<circle cx="${(cx + p[0] * r).toFixed(1)}" cy="${(cy - p[1] * r).toFixed(1)}" r="1.5" fill="${colour}" fill-opacity="${o}"/>`;

    // The three steps.
    const SR = 46, sw = W / 3, sy = yb + 26, stepH = 2 * SR + 96;
    const one = R.typical(R.objects.filter(o => axes[ref]?.[o.object_id]).map(o => o.object_id));
    const firstG = groups[0], inG = id => firstG === '' || R.byId[id]?.group === firstG, s0 = placed[0];
    const words = [
      `Each ${R.noun} is turned so that the axis from its centre to its ${prose(ref)} points up. Each instance is then placed by its depth (a) and its angle to the axis. These are the instances of one ${R.noun}.`,
      `The instances of all ${R.noun}s ${firstG ? 'of a group ' : ''}are laid over each other. The line encloses the densest half of them.`,
      `For instances spread evenly through the ${R.noun}, drawn with the same smoothing, the densest half lies in this region${half ? ', away from the axis' : ''}. It is drawn in grey dashes in every disc below.`,
    ];
    words.forEach((t, i) => {
      const x = i * sw, cx = x + (half ? 14 : SR + 8), cy = sy + SR + 4;
      ink += `<text class="lab" x="${x}" y="${sy - 6}" style="font-size:10px">${i + 1}</text>`;
      {
        const f = frame(cx, cy, SR);
        ink += f.open;
        // At most a few hundred dots in a small disc, taken at even steps, so a large structure does not cover it.
        const thin = (pts, n) => { const k = Math.max(1, Math.ceil(pts.length / n)); return pts.filter((_, j) => j % k === 0); };
        if (i === 0) for (const st of placed) for (const p of thin(ptsOf(st, id => id === one, false), 300 / placed.length)) ink += dot(p, cx, cy, SR, colours[st], .8);
        if (i === 1) { const pts = ptsOf(s0, inG); for (const p of thin(pts, 500)) ink += dot(p, cx, cy, SR, colours[s0], .25); if (pts.length >= 8) ink += territory(pts, cx, cy, SR, colours[s0]); }
        if (i === 2) { for (const p of thin(even, 500)) ink += dot(p, cx, cy, SR, MUTED, .18); ink += evenRegion(cx, cy, SR); }
        ink += f.close
          + `<text class="tick" x="${cx + 6}" y="${cy - SR - 4}">towards the ${esc(prose(ref))}</text>`
          + (half ? `<text class="tick" x="${cx}" y="${cy + SR + 10}">distance from the axis →</text>` : '');
      }
      wrapText(t, sw - 16).forEach((l, k) => { ink += `<text class="sub" x="${x}" y="${sy + 2 * SR + 30 + k * 10}">${esc(l)}</text>`; });
    });

    // A disc per group, each with the even spread for comparison.
    const yd = sy + stepH + (disc < 120 ? 10 : 0) + keyExtra;
    terr.forEach((g, gi) => {
      const cx = 16 + (gi % perRow) * (disc + 40) + (half ? disc * .2 : disc / 2), cy = yd + Math.floor(gi / perRow) * (disc + 60) + disc / 2, r = disc / 2 * .82;
      const f = frame(cx, cy, r);
      ink += f.open + evenRegion(cx, cy, r);
      for (const st of placed) { const pts = ptsOf(st, id => g === '' || R.byId[id]?.group === g); if (pts.length >= 8) ink += territory(pts, cx, cy, r, colours[st]); }
      ink += f.close;
      // Large discs name the axis along their side; small ones (many groups) above, where there is room.
      if (disc < 120) ink += `<text class="tick" x="${half ? cx + 5 : cx}" y="${cy - r - 6}" text-anchor="${half ? 'start' : 'middle'}">towards the ${esc(prose(ref))}</text>`;
      else if (gi % perRow === 0) ink += half
        ? `<text class="axis" transform="translate(${cx - 6},${cy}) rotate(-90)" text-anchor="middle">along the axis, towards the ${esc(prose(ref))} →</text>`
        : `<text class="axis" transform="translate(${cx - r - 6},${cy}) rotate(-90)" text-anchor="middle">towards the ${esc(prose(ref))} →</text>`;
      if (half) ink += `<text class="tick" x="${cx + r / 2}" y="${cy + r + 10}" text-anchor="middle">distance from the axis →</text>`;
      ink += `<text class="lab" x="${half ? cx + r / 2 : cx}" y="${cy + r + 26}" text-anchor="middle">${esc(g || `all ${R.noun}s`)}</text>`;
    });
    // Which colour is which, in a row right above the discs.
    keyLines.forEach((line, k) => {
      let lx = 0;
      const ly = yd - 8 - keyExtra + k * 14;
      for (const it of line) {
        if (it.head) ink += `<text class="sub" x="${lx}" y="${ly + 1}" style="font-weight:600">Territories of each group:</text>`;
        else if (it.even) ink += `<rect x="${lx}" y="${ly - 7}" width="9" height="9" fill="none" stroke="${MUTED}" stroke-dasharray="2 1.5"/><text class="sub" x="${lx + 13}" y="${ly + 1}">the densest half of an even spread</text>`;
        else ink += `<rect x="${lx}" y="${ly - 7}" width="9" height="9" fill="${colours[it.st]}" fill-opacity=".35" stroke="${colours[it.st]}"/><text class="sub" x="${lx + 13}" y="${ly + 1}">${esc(pretty(it.st))}</text>`;
        lx += it.w;
      }
    });
  }
  fig.ink(ink);
  fig.drawAll();
  const unitOf = esc(R.sizeWord);
  const ring = dims === 3 ? 'shell' : 'ring';
  fig.setCaption(`<b>${esc(number)} | Spatial distribution of structures.</b> <b>a</b>, Radial depth from the centre (0) to the boundary (1) of the ${esc(R.noun)}; grey bars show the fraction of the ${esc(R.noun)} at each depth${R.manyPerFile ? `; the option “a line per file” adds thin lines that each pool the ${esc(R.noun)}s of one file` : ''}. ${terr.length ? `<b>b</b>, Each ${esc(R.noun)} is rotated to place the ${esc(prose(ref))} on the vertical axis above its centre; each region contains the densest half of a structure's instances. Dashed grey lines show the same region for an even distribution.` : ''}${rows.some(r => r.mask) ? ` Masks are counted ${R.dims === 2 ? 'pixel by pixel' : 'voxel by voxel'}, structures with instances by the centre of each instance.` : ''}`);
}

/** The share of the instances' size at each of the eight depths, each instance in the ring of its centre; null with fewer than five instances. */
function shares(list) {
  if (list.length < 5) return null;
  const w = new Array(DEPTHS).fill(0);
  let total = 0;
  const sized = list.some(r => r.v != null);
  for (const r of list) { const b = Math.min(DEPTHS - 1, Math.floor(r.out * DEPTHS)), v = sized ? (r.v > 0 ? r.v : 0) : 1; w[b] += v; total += v; }
  if (!(total > 0)) return null;
  return w.map(v => v / total);
}

/** A smoothed density of points (x, y in object radii; y up; an optional third value weights a point) on a grid, with the level above
 *  which half of it lies. The territories and the even spread both go through here, so they are smoothed alike. */
const GRID = { N: 56, lo: -1.1, hi: 1.1, bw: .12 };
function density(pts) {
  const { N, lo, hi, bw } = GRID, step = (hi - lo) / N;
  const grid = new Float64Array((N + 1) * (N + 1));
  const k = Math.ceil(3 * bw / step);
  for (const [x, y, w = 1] of pts) {
    const i0 = Math.round((x - lo) / step), j0 = Math.round((y - lo) / step);
    for (let i = Math.max(0, i0 - k); i <= Math.min(N, i0 + k); i++) for (let j = Math.max(0, j0 - k); j <= Math.min(N, j0 + k); j++) {
      const dx = lo + i * step - x, dy = lo + j * step - y;
      grid[j * (N + 1) + i] += w * Math.exp(-(dx * dx + dy * dy) / (2 * bw * bw));
    }
  }
  // The level above which half the density lies.
  const sorted = Array.from(grid).sort((a, b) => b - a), total = sorted.reduce((a, b) => a + b, 0);
  let acc = 0, level = sorted[0];
  for (const v of sorted) { acc += v; level = v; if (acc >= total / 2) break; }
  return { grid, level };
}

/** The region of a density above its level on a disc of radius r at cx, cy: filled with its edge, or as a dashed edge alone. */
function region({ grid, level }, cx, cy, r, colour, dashed = false) {
  const { N, lo, hi } = GRID, step = (hi - lo) / N;
  const P = (i, j) => [cx + (lo + i * step) * r, cy - (lo + j * step) * r];
  let area = '';
  const segs = [];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const a = grid[j * (N + 1) + i], b = grid[j * (N + 1) + i + 1], c = grid[(j + 1) * (N + 1) + i + 1], d = grid[(j + 1) * (N + 1) + i];
    if (!dashed && (a + b + c + d) / 4 >= level) { const [x, y] = P(i, j + 1), s = (step * r + .3).toFixed(2); area += `M${x.toFixed(1)},${y.toFixed(1)}h${s}v${s}h-${s}Z`; }
    // Marching squares: where the level crosses an edge of this square, a segment between the crossings.
    const cs = [];
    const edge = (v0, v1, p0, p1) => { if ((v0 >= level) !== (v1 >= level)) { const t = (level - v0) / (v1 - v0); cs.push([p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1])]); } };
    edge(a, b, P(i, j), P(i + 1, j)); edge(b, c, P(i + 1, j), P(i + 1, j + 1)); edge(c, d, P(i + 1, j + 1), P(i, j + 1)); edge(d, a, P(i, j + 1), P(i, j));
    for (let m = 0; m + 1 < cs.length; m += 2) segs.push([cs[m], cs[m + 1]]);
  }
  const line = chains(segs).map(c => 'M' + c.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('L')).join('');
  return dashed
    ? `<path d="${line}" fill="none" stroke="${colour}" stroke-width="1.3" stroke-dasharray="3 2"/>`
    : `<path d="${area}" fill="${colour}" fill-opacity=".22"/><path d="${line}" fill="none" stroke="${colour}" stroke-width="1.3"/>`;
}

/** Segments joined end to end into as few lines as possible, so a dashed edge runs on through them instead of starting anew on each. */
function chains(segs) {
  const key = p => `${p[0].toFixed(2)},${p[1].toFixed(2)}`, at = new Map(), used = new Array(segs.length).fill(false);
  segs.forEach(([a, b], i) => { for (const p of [a, b]) { const k = key(p); if (!at.has(k)) at.set(k, []); at.get(k).push(i); } });
  const next = p => (at.get(key(p)) || []).find(i => !used[i]);
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const c = [segs[i][0], segs[i][1]];
    // Grow the line from its end, then from its start.
    for (const back of [false, true]) {
      for (;;) {
        const end = back ? c[0] : c[c.length - 1], j = next(end);
        if (j == null) break;
        used[j] = true;
        const [a, b] = segs[j], far = key(a) === key(end) ? b : a;
        if (back) c.unshift(far); else c.push(far);
      }
    }
    out.push(c);
  }
  return out;
}

/** The points of structure s in the turned frame of the objects `keep` accepts: across the axis and along it, both as shares of the way
 *  to the edge. In a volume a point has no side, so for a density each is also mirrored to the other side of the axis. */
function pointsIn(rows, axisOf, dims, s, keep, mirror = true) {
  const pts = [];
  for (const o of rows) {
    if (o.s !== s || o.out == null || !keep(o.object_id)) continue;
    const a = axisOf?.[o.object_id]; if (!a) continue;
    const u = [o.nx, o.ny, o.nz], along = u[0] * a.u[0] + u[1] * a.u[1] + u[2] * a.u[2];
    const side = dims === 2 ? Math.sign(a.u[0] * u[1] - a.u[1] * u[0]) || 1 : 1;
    const across = Math.sqrt(Math.max(0, 1 - along * along)) * side;
    const w = o.mask ? o.v : 1;
    pts.push([o.out * across, o.out * along, w]);
    if (dims === 3 && mirror) pts.push([-o.out * across, o.out * along, w]);
  }
  return pts;
}

/** The frame of one disc: a half disc in a volume (right of the axis), a full disc in a plane, the axis arrow up. What is drawn between
 *  open and close is clipped to it. */
let clipN = 0;
function discFrame(cx, cy, r, half) {
  const id = `terr${clipN++}`;
  const open = half
    ? `<path d="M${cx},${cy - r} A${r},${r} 0 0 1 ${cx},${cy + r} Z" fill="${PAPER}" stroke="${RULE}" stroke-width="1"/><defs><clipPath id="${id}"><rect x="${cx}" y="${cy - r - 2}" width="${r + 2}" height="${2 * r + 4}"/></clipPath></defs>`
      + `<line x1="${cx}" y1="${cy + r}" x2="${cx}" y2="${cy - r - 8}" stroke="${MUTED}" stroke-width=".7"/><path d="M${cx},${cy - r - 11} l-3,5 l6,0 Z" fill="${MUTED}"/><g clip-path="url(#${id})">`
    : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${PAPER}" stroke="${RULE}" stroke-width="1"/>`
      + `<line x1="${cx}" y1="${cy}" x2="${cx}" y2="${cy - r - 8}" stroke="${MUTED}" stroke-width=".7"/><path d="M${cx},${cy - r - 11} l-3,5 l6,0 Z" fill="${MUTED}"/><g>`;
  return { open, close: `</g><circle cx="${cx}" cy="${cy}" r="1.8" fill="${INK}"/>` };
}

/**
 * Territories one object at a time, for the overview of all objects: the reference the territory figure uses, and a function that draws
 * the territories of one object in a disc at cx, cy of radius r, with the even spread dashed. Null when there are none.
 */
export async function cellTerritories(R, colours) {
  const found = await placesOf(R);
  if (!found) return null;
  const { rows, structures, axes, choices } = found;
  const ref = chosenReference(choices);
  const placed = structures.filter(s => s !== ref);
  if (!ref || !placed.length) return null;
  const half = R.dims === 3, even = density(evenGrid(R.dims));
  // The objects with at least one placed structure of four or more points (eight once mirrored), counted in one pass.
  const n = {}, drawable = new Set();
  for (const o of rows) if (o.out != null && placed.includes(o.s) && axes[ref]?.[o.object_id]) {
    const k = o.object_id + '|' + o.s; n[k] = (n[k] || 0) + (half ? 2 : 1); if (n[k] >= 8) drawable.add(o.object_id);
  }
  return {
    ref, placed,
    // An object has territories where it has an axis and at least one structure with enough instances to draw a region.
    has: id => !!axes[ref]?.[id] && !!drawable.has(id),
    draw(id, cx, cy, r) {
      const f = discFrame(cx, cy, r, half);
      let s = f.open + region(even, cx, cy, r, MUTED, true);
      for (const st of placed) { const pts = pointsIn(rows, axes[ref], R.dims, st, o => o === id); if (pts.length >= 8) s += territory(pts, cx, cy, r, colours[st]); }
      return s + f.close;
    },
  };
}

/** The territory of a structure: the densest half of its instances. */
function territory(pts, cx, cy, r, colour) { return region(density(pts), cx, cy, r, colour); }

/** An even spread on a regular grid through the unit disc, in the territories' frame. In a volume each point stands for a ring
 *  around the axis, so it is weighted by its distance from the axis; in a plane all points weigh the same. No random draw. */
function evenGrid(dims) {
  const out = [], h = .02;
  for (let x = -1 + h / 2; x < 1; x += h) for (let y = -1 + h / 2; y < 1; y += h)
    if (x * x + y * y <= 1) out.push([x, y, dims === 3 ? Math.abs(x) : 1]);
  return out;
}

/** Points spread evenly through a unit ball (a disc in a plane), in the territories' frame: across the axis and along it, a fixed draw. */
function evenPoints(dims) {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out = [];
  while (out.length < 3000) {
    const x = rnd() * 2 - 1, y = rnd() * 2 - 1, z = dims === 3 ? rnd() * 2 - 1 : 0, d = Math.hypot(x, y, z);
    if (d > 1 || d === 0) continue;
    if (dims === 3) { const across = Math.hypot(x, y); out.push([across, z], [-across, z]); }
    else out.push([x, y]);
  }
  return out;
}

/** Words in lines of at most w pixels at the small text size. */
function wrapText(text, w) {
  const lines = [''];
  for (const t of text.split(' ')) { const l = lines.at(-1); if (l && (l + ' ' + t).length * 4.75 > w) lines.push(t); else lines[lines.length - 1] = l ? l + ' ' + t : t; }
  return lines;
}
