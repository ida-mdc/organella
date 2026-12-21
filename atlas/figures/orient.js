// Which way each object points: its direction is the way from its centre to one structure (picked; the one most off-centre by default).
//   a  a rose per group: how many objects point each way in the image plane, each wedge in the colour of its direction; the mean
//      direction as an arrow whose length is R, the mean resultant length (Polarity-JaM, Giese et al. 2025)
//   b  where they point in place: every object of a file in the colour of its direction with an arrow to the structure; where a file
//      holds too many to read, the file in boxes, each with a bar along the mean direction of its objects, as long as they agree
//      (Le Garrec et al. 2013, Development)
//   c  for files of many objects, how alike two objects point by how far apart they are (Le Garrec et al. 2013)
import * as THREE from 'three';
import { Figure, esc } from '../kit/figure.js';
import { scale, axis, GROUP_MARK, groupKey } from '../kit/charts.js';
import { coarseShapesOf, pointsOf, viewOfPoints, drawShapes, pooled as inParallel } from '../kit/cell.js';
import { decode, meshGeometry, outlineFill } from '../kit/geometry.js';
import { tilesetLevel, levelMesh } from '../kit/tiles.js';
import { query } from '../kit/data.js';
import { packByGroup, rowTops, groupHeading, bestCols } from '../kit/layout.js';
import { INK, MUTED, RULE, PAPER, pretty, prose, fmt, fitName } from '../kit/style.js';

const W = 720, BINS = 12, BUDGET = 500000, DENSE = 150;

/** The colour of a direction in the image plane: a wheel of even lightness, so no direction stands out. */
export const hueOf = a => new THREE.Color().setHSL((((a / (2 * Math.PI)) % 1) + 1) % 1, .5, .58);
const css = c => '#' + c.getHexString();

/** Each object's direction towards each structure: { [structure]: { [object]: { u: [x, y, z], d } } }. */
async function directions(R) {
  const out = {};
  const w = R.has('instance_volume') ? 'instance_volume' : 'instance_area';
  const nz = R.has('instance_polar_nz') ? 'coalesce(instance_polar_nz, 0)' : '0';
  if (R.has('instance_polar_nx')) {
    const rows = await query(`SELECT object_id, instance_entity AS s, sum(${w} * instance_polar_dist * instance_polar_nx) / sum(${w}) AS x,
      sum(${w} * instance_polar_dist * instance_polar_ny) / sum(${w}) AS y, sum(${w} * instance_polar_dist * ${nz}) / sum(${w}) AS z
      FROM ${R.src} WHERE row_type = 'instance' AND isfinite(instance_polar_nx) AND ${w} > 0 GROUP BY 1, 2`);
    for (const r of rows) { const d = Math.hypot(r.x, r.y, r.z); if (d > 0) (out[r.s] ??= {})[r.object_id] = { u: [r.x / d, r.y / d, r.z / d], d }; }
  }
  const z = R.has('polar_nz') ? 'coalesce(polar_nz, 0)' : '0';
  const ent = await query(`SELECT object_id, entity_name AS s, polar_dist AS d, polar_nx AS x, polar_ny AS y, ${z} AS z
    FROM ${R.src} WHERE row_type = 'entity' AND polar_dist > 0 AND isfinite(polar_nx)`);
  // A structure measured whole has its own centre; one of instances is the size-weighted mean of theirs, kept when both exist.
  for (const r of ent) if (!out[r.s]?.[r.object_id]) (out[r.s] ??= {})[r.object_id] = { u: [r.x, r.y, r.z], d: r.d, whole: true };
  return out;
}

export function canShowOrient(R) { return R.has('polar_dist') && R.objects.length >= 3; }

export async function orient(host, R, { number, colours, towards = null }) {
  const dirs = await directions(R);
  const choices = Object.keys(dirs).filter(s => s !== R.mask && Object.keys(dirs[s]).length >= Math.max(3, R.objects.length / 2));
  if (!choices.length) return null;
  // By default a structure measured whole, the one that sits furthest off the centre in most objects: it gives each object the clearest
  // direction. Structures of many instances follow, each pointing the way of its instances' mean.
  const med = s => { const v = Object.values(dirs[s]).map(x => x.d).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
  const whole = s => Object.values(dirs[s]).some(x => x.whole);
  choices.sort((a, b) => whole(b) - whole(a) || med(b) - med(a));
  const wrap = document.createElement('div'); host.appendChild(wrap);
  const draw = async s => { wrap.innerHTML = ''; await drawFigure(wrap, R, { number, colours, s, dirs: dirs[s], choices, onPick: draw }); };
  await draw(choices.includes(towards) ? towards : choices[0]);
  return wrap;
}

async function drawFigure(host, R, { number, colours, s, dirs, choices, onPick }) {
  const groups = R.groups.length ? R.groups : [''];
  const objs = R.objects.filter(o => dirs[o.object_id]);
  const angle = o => { const u = dirs[o.object_id].u; return Math.atan2(u[1], u[0]); };
  const many = R.manyPerFile;
  const at = await centres(R);

  // Top row: a, one object worked through; b, a rose per group; with files of many objects, c, how alike neighbours point.
  const aW = 210, cW = many ? 190 : 0, bX = aW + 20, bW = W - bX - (cW ? cW + 20 : 0);
  const perRow = Math.min(4, groups.length), roseRows = Math.ceil(groups.length / perRow), rw = bW / perRow;
  const roseR = Math.min(62, rw / 2 - 14), roseH = 2 * roseR + 48;
  const topH = Math.max(aW + 10, roseRows * roseH + 20, cW ? 190 : 0);
  // d: every object one to a file, with its structure and its arrow; files of many objects as maps.
  const tiles = many ? [] : objs.slice().sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group)).slice(0, 72);
  const tHead = !many && tiles.length > 8 && groups.length > 1 ? 16 : 0;
  const tcols = tiles.length <= 8 ? Math.min(8, Math.max(1, tiles.length)) : tHead ? bestCols(tiles, [8, 10, 12], o => o.group) : 10, tw = (W - (tcols - 1) * 8) / tcols;
  const mapN = Math.min(4, groups.length), mapW = (W - (mapN - 1) * 10) / mapN;
  const tSlots = tHead ? packByGroup(tiles, tcols, o => o.group) : tiles.map((o, k) => ({ item: o, col: k % tcols, row: Math.floor(k / tcols), first: false }));
  const tTops = rowTops(tSlots, tw + 16, tHead);
  const bH = many ? Math.min(300, mapW + 30) : tTops.at(-1) + 4;
  const H = 18 + topH + 26 + bH + 8;
  const fig = new Figure(host, { width: W, height: H, number, title: `Which way each ${R.noun} points` });
  const sel = document.createElement('select');
  sel.innerHTML = choices.map(c => `<option value="${esc(c)}" ${c === s ? 'selected' : ''}>towards ${esc(prose(c))}</option>`).join('');
  sel.onchange = () => onPick(sel.value);
  fig.controls.appendChild(sel);
  let ink = '';
  const reference = R.mask ? [R.mask, s] : [s];
  // Seen from above: the outline see-through, the structure that gives the direction in its colour, an arrow from the centre to it
  // in the colour of the direction.
  const drawOne = (rect, o, shapes, { big = false, bar = false } = {}) => {
    const pts = (shapes[R.mask] ? [shapes[R.mask]] : Object.values(shapes)).flatMap(x => pointsOf(x, 5));
    if (!pts.length) return null;
    const v = viewOfPoints(pts, rect.w / rect.h, { dims: 2, margin: 1.06 });
    const p = fig.panel3d(rect, { view: { ...v, dir: [0, 0, -1], up: [0, -1, 0] }, cut: false, turn: false, bar });
    drawShapes(p, shapes, { mask: R.mask, colours, dims: R.dims, whole: Object.keys(shapes), small: !big,
      style: n => n === R.mask ? { opacity: R.dims === 3 ? .22 : 1 } : {} });
    const d = dirs[o.object_id], c0 = at[o.object_id];
    if (c0) p.extra = () => {
      const [x0, y0] = p.project(c0), [x1, y1] = p.project(c0.map((x, k) => x + d.u[k] * d.d));
      return arrow(x0, y0, x1, y1, css(hueOf(angle(o))), big ? 2.6 : 1.8) + (big ? '' : '');
    };
    return { p, c0, d };
  };

  // a: one object, its centre, the structure and the arrow between them, named.
  fig.heading(0, 0, 'a', `The direction of a ${R.noun}`);
  const typical = R.typical(objs.map(o => o.object_id));
  if (typical && !many) {
    const o = R.byId[typical];
    const shapes = await coarseShapesOf(R, typical, { structures: reference, budget: 200000 });
    const one = drawOne({ x: 0, y: 26, w: aW, h: aW - 16 }, o, shapes, { big: true, bar: true });
    if (one) {
      one.p.label('centre', one.c0, 'bl');
      one.p.label(pretty(s), one.c0.map((x, k) => x + one.d.u[k] * one.d.d), 'tr', 'its centre');
    }
  } else {
    // In a file of many objects the worked example is drawn as a schematic: an outline, its centre and the structure.
    const cx = aW / 2, cy = 26 + aW / 2 - 8, r = aW * .38;
    ink += `<ellipse cx="${cx}" cy="${cy}" rx="${r}" ry="${r * .8}" fill="#e9e6df" stroke="#a9a59d"/>`
      + `<circle cx="${cx + r * .45}" cy="${cy - r * .3}" r="${r * .18}" fill="${colours[s] || MUTED}"/>`
      + arrow(cx, cy, cx + r * .45, cy - r * .3, css(hueOf(Math.atan2(-.3, .45))), 2.6)
      + `<text class="sub" x="${cx - 4}" y="${cy + 14}" text-anchor="end">centre</text>`
      + `<text class="sub" x="${cx + r * .45}" y="${cy - r * .3 - r * .24}" text-anchor="middle">${esc(pretty(s))}</text>`;
  }
  ink += compass(aW - 26, 26 + aW - 30, 16);

  // b: a rose per group.
  fig.heading(bX, 0, 'b', `How many point each way`);
  groups.forEach((g, i) => {
    const cx = bX + (i % perRow) * rw + rw / 2, cy = 26 + roseR + 6 + Math.floor(i / perRow) * roseH;
    ink += rose(cx, cy, roseR, objs.filter(o => o.group === g).map(angle), g, R.noun);
  });

  // c: with files of many objects, how alike two objects of a file point, by how far apart they are.
  if (many) {
    const xc = W - cW;
    fig.heading(xc, 0, 'c', `Do neighbours point alike?`);
    ink += agreementChart({ x: xc + 22, y: 34, w: cW - 26, h: 120 }, await agreement(R, objs, dirs), groups, R.unit);
    if (groups.length > 1) ink += groupKey(xc, 34 + 120 + 40, groups, { width: cW });
  }

  // d: where they point, each object or each file.
  const yb = 18 + topH + 18;
  if (!many) {
    fig.heading(0, yb - 14, 'c', `Every ${R.noun}, seen from above`);
    const tileShapes = await inParallel(tiles, 8, o => coarseShapesOf(R, o.object_id, { structures: reference, budget: BUDGET / tiles.length }));
    for (const [k, o] of tiles.entries()) {
      const sl = tSlots[k], rect = { x: sl.col * (tw + 8), y: yb + 4 + tTops[sl.row] + (tSlots.some(t => t.row === sl.row && t.first) ? tHead : 0), w: tw, h: tw };
      if (sl.first) ink += groupHeading(tSlots, sl, rect.x, rect.y - 5, tw, 8);
      drawOne(rect, o, tileShapes[k], { bar: k === 0 });
      const gm = GROUP_MARK[groups.indexOf(o.group) % GROUP_MARK.length];
      ink += (groups.length > 1 && !tHead ? `<circle cx="${rect.x + 2.5}" cy="${rect.y + rect.h + 7}" r="2.2" fill="${gm.fill}" stroke="${gm.stroke}" stroke-width=".8"/>` : '')
        + `<text class="sub" x="${rect.x + (groups.length > 1 && !tHead ? 7 : 0)}" y="${rect.y + rect.h + 10}" style="fill:${INK}">${esc(fitName(o.name, tw - (groups.length > 1 && !tHead ? 7 : 0), 5))}</text>`;
    }
  } else {
    fig.heading(0, yb - 14, 'd', `Where they point, in place`);
    const shown = groups.slice(0, 4).map(g => R.files.filter(f => f.group === g).sort((a, b) => b.objects.length - a.objects.length)[0]).filter(Boolean);
    const fw = (W - (shown.length - 1) * 10) / shown.length;
    for (const [k, f] of shown.entries()) {
      const geo = await R.fileGeometry(f);
      const rect = { x: k * (fw + 10), y: yb + 4, w: fw, h: bH - 22 };
      await placeMap(fig, rect, R, f, geo, dirs, angle);
      ink += `<text class="sub" x="${rect.x}" y="${rect.y + rect.h + 12}" style="fill:${INK}">${esc(f.group && f.group !== f.name ? `${f.group} · ${f.name}` : f.name)}</text>`;
    }
  }
  fig.ink(ink);
  await fig.drawAll();
  const dense = many && R.files.some(f => f.objects.length > DENSE);
  const N = esc(R.noun), S = esc(prose(s));
  fig.setCaption(`<b>${esc(number)} | Which way each ${N} points.</b> A ${N} points from its centre to the centre of its ${S}; seen from above${R.dims === 3 ? ', the direction projected onto the image plane' : ''}, every direction has a colour (compass, bottom right of <b>a</b>).
    <b>a</b>, ${many ? `Schematic of one ${N}` : `The typical ${N}`}: ${R.dims === 3 && R.mask ? `its ${esc(prose(R.mask))} see-through, ` : ''}its ${S}, and the arrow from its centre to the centre of the ${S}.
    <b>b</b>, Rose diagrams, one per group: the number of ${N}s pointing each way, one wedge per ${360 / BINS}°, wedge area proportional to the count, each tick on the rim one ${N}; the black arrow is the mean direction, its length the mean resultant length R (1, all point the same way; 0, no shared direction).
    ${many ? `<b>c</b>, How alike two ${N}s of one file point (the mean cosine of the angle between their directions: 1 alike, 0 unrelated, −1 opposite), by the distance between their centres; a line per group.
    <b>d</b>, ${dense ? `For each group the file with the most ${N}s, divided into boxes, each with a bar along the mean direction of its ${N}s, longer the more they agree` : `For each group the file with the most ${N}s, each ${N} coloured by its direction with an arrow to its ${S}`}.`
    : `<b>c</b>, Every ${N} as in <b>a</b>, each with its arrow in the colour of its direction.`}`);
}

/** The key to direction colours: a ring of them, as seen from above. */
function compass(cx, cy, r) {
  let s = '';
  for (let k = 0; k < 24; k++) {
    const a0 = k / 24 * 2 * Math.PI, a1 = (k + 1) / 24 * 2 * Math.PI;
    s += `<path d="M${cx + r * Math.cos(a0)},${cy + r * Math.sin(a0)} A${r},${r} 0 0 1 ${cx + r * Math.cos(a1)},${cy + r * Math.sin(a1)} L${cx + r * .55 * Math.cos(a1)},${cy + r * .55 * Math.sin(a1)} A${r * .55},${r * .55} 0 0 0 ${cx + r * .55 * Math.cos(a0)},${cy + r * .55 * Math.sin(a0)} Z" fill="${css(hueOf((a0 + a1) / 2))}"/>`;
  }
  return s;
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A rose of angles (radians, image plane, y down as in the image): wedges of equal angle, each wedge's area in proportion. */
function rose(cx, cy, r, angles, name, noun) {
  const n = angles.length;
  let s = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${RULE}" stroke-width=".8"/>`
    + `<line x1="${cx - r}" x2="${cx + r}" y1="${cy}" y2="${cy}" stroke="${RULE}" stroke-width=".5"/><line x1="${cx}" x2="${cx}" y1="${cy - r}" y2="${cy + r}" stroke="${RULE}" stroke-width=".5"/>`;
  if (!n) return s;
  const counts = new Array(BINS).fill(0);
  for (const a of angles) counts[Math.floor(((a + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI) * BINS) % BINS]++;
  const top = Math.max(...counts);
  // y down: an angle a points at (cos a, sin a) in the image, which is drawn as it is.
  const P = (a, rr) => [cx + rr * Math.cos(a), cy + rr * Math.sin(a)];
  counts.forEach((c, i) => {
    if (!c) return;
    const a0 = i / BINS * 2 * Math.PI, a1 = (i + 1) / BINS * 2 * Math.PI, rr = r * Math.sqrt(c / top);
    const [x0, y0] = P(a0, rr), [x1, y1] = P(a1, rr);
    s += `<path d="M${cx},${cy} L${x0},${y0} A${rr},${rr} 0 0 1 ${x1},${y1} Z" fill="${css(hueOf((a0 + a1) / 2))}" stroke="${PAPER}" stroke-width=".6"/>`;
  });
  // One tick per object on the rim, where they are few enough to tell apart.
  if (n <= 80) for (const a of angles) { const [x0, y0] = P(a, r), [x1, y1] = P(a, r + 4); s += `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${INK}" stroke-width=".7"/>`; }
  const C = angles.reduce((t, a) => t + Math.cos(a), 0) / n, S = angles.reduce((t, a) => t + Math.sin(a), 0) / n, Rl = Math.hypot(C, S);
  const [ex, ey] = [cx + r * C, cy + r * S];
  const head = Math.atan2(S, C), hx = (k, d) => ex - 6 * Math.cos(head + k * .45), hy = k => ey - 6 * Math.sin(head + k * .45);
  if (Rl > .02) s += `<line x1="${cx}" y1="${cy}" x2="${ex}" y2="${ey}" stroke="${INK}" stroke-width="1.6"/><path d="M${ex},${ey} L${hx(1)},${hy(1)} L${hx(-1)},${hy(-1)} Z" fill="${INK}"/>`;
  s += `<text class="lab" x="${cx}" y="${cy + r + 20}" text-anchor="middle">${esc(name || '')}</text>`
    + `<text class="sub" x="${cx}" y="${cy + r + 31}" text-anchor="middle">R ${Rl.toFixed(2)}, ${n} ${n === 1 ? noun : noun + "s"}</text>`;
  return s;
}

/** For every two objects of one file: the distance between their centres and the cosine between their directions. */
async function agreement(R, objs, dirs) {
  const c = await query(`SELECT object_id, object_center_x AS x, object_center_y AS y${R.has('object_center_z') ? ', object_center_z AS z' : ''}
    FROM ${R.src} WHERE row_type = 'object'`);
  const at = Object.fromEntries(c.map(r => [r.object_id, [r.x, r.y, r.z ?? 0]]));
  const out = [];
  const byFile = {};
  for (const o of objs) (byFile[o.group + '|' + o.file] ??= []).push(o);
  for (const list of Object.values(byFile)) {
    // A file of thousands: every object with its nearest few hundred is plenty.
    const L = list.length > 600 ? list.filter((_, i) => i % Math.ceil(list.length / 600) === 0) : list;
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      const a = at[L[i].object_id], b = at[L[j].object_id];
      if (!a || !b) continue;
      out.push({ g: L[i].group, d: Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), c: dot(dirs[L[i].object_id].u, dirs[L[j].object_id].u) });
    }
  }
  return out;
}

function agreementChart(r, pairs, groups, unit) {
  if (!pairs.length) return '';
  const dmax = pairs.map(p => p.d).sort((a, b) => a - b)[Math.floor(pairs.length * .95)] || 1;
  const nb = 8, x = scale(0, dmax, r.x, r.x + r.w), y = scale(-1, 1, r.y + r.h, r.y);
  let s = `<line x1="${r.x}" x2="${r.x + r.w}" y1="${y(0)}" y2="${y(0)}" stroke="${MUTED}" stroke-dasharray="2 2" stroke-width=".7"/>`;
  groups.forEach((g, gi) => {
    const mine = pairs.filter(p => p.g === g || (!g && !p.g));
    const pts = [];
    for (let k = 0; k < nb; k++) {
      const inBin = mine.filter(p => p.d >= k * dmax / nb && p.d < (k + 1) * dmax / nb);
      if (inBin.length >= 3) pts.push([x((k + .5) * dmax / nb), y(inBin.reduce((t, p) => t + p.c, 0) / inBin.length)]);
    }
    const m = GROUP_MARK[gi % GROUP_MARK.length];
    if (pts.length) s += `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join(' ')}" fill="none" stroke="${INK}" stroke-width="1.1" stroke-dasharray="${m.dash}"/>`
      + pts.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="2" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".8"/>`).join('');
  });
  s += axis(x, null, `distance between centres, ${unit}`, { y: r.y + r.h + 2, ticks: 3 });
  for (const t of [-1, 0, 1]) s += `<text class="tick" x="${r.x - 3}" y="${y(t) + 3}" text-anchor="end">${t}</text>`;
  s += `<text class="tick" x="${r.x}" y="${r.y - 4}">how alike they point</text>`;
  return s;
}

/** One file in place: each object in the colour of its direction with an arrow, or boxes with bars where there are too many. */
async function placeMap(fig, rect, R, f, geo, dirs, angle) {
  const objectAt = await centres(R);
  let pts = [];
  let L = null, outs = null;
  if (geo?.tileset) { L = await tilesetLevel(geo.tileset, BUDGET); for (let i = 0; i < L.pos.length; i += 3 * 23) pts.push([L.pos[i], L.pos[i + 1], L.pos[i + 2]]); }
  else if (geo?.outlines) { outs = geo.outlines.map(o => ({ object: o.object, d: decode(o.bytes, 2) })).filter(o => o.d); for (const o of outs) for (let i = 0; i < o.d.pos.length; i += 9) pts.push([o.d.pos[i], o.d.pos[i + 1], o.d.pos[i + 2]]); }
  if (!pts.length) return;
  // Seen from above, as the roses are: z towards the viewer, y down.
  const v = viewOfPoints(pts, rect.w / rect.h, { dims: 2, margin: 1.04 });
  const p = fig.panel3d(rect, { view: { ...v, dir: [0, 0, -1], up: [0, -1, 0] }, cut: false, turn: false });
  const dense = f.objects.length > DENSE;
  const colourOf = id => { const o = R.byId[id]; if (!o) return null; if (!dirs[id] || dense) return new THREE.Color('#dcdad4'); return hueOf(angle(o)); };
  if (L) p.add(levelMesh(L, i => colourOf(geo.objectOf.get(i)), new THREE.MeshStandardMaterial({ roughness: .85, side: THREE.DoubleSide })));
  if (outs) for (const o of outs) { const c = colourOf(o.object); if (!c) continue; for (const g of outlineFill(o.d).geos) p.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }))); }
  const list = f.objects.filter(o => dirs[o.object_id] && objectAt[o.object_id]);
  p.extra = () => {
    let s = '';
    if (!dense) {
      for (const o of list) {
        const c = objectAt[o.object_id], d = dirs[o.object_id];
        const end = c.map((x, k) => x + d.u[k] * d.d);
        const [x0, y0] = p.project(c), [x1, y1] = p.project(end);
        s += arrow(x0, y0, x1, y1);
      }
      return s;
    }
    // Boxes about twelve across: a bar along the mean direction of the objects in each, as long as they agree.
    const n = 12, cell = Math.max(rect.w, rect.h) / n, bins = {};
    for (const o of list) {
      const [px, py] = p.project(objectAt[o.object_id]), k = `${Math.floor((px - rect.x) / cell)}|${Math.floor((py - rect.y) / cell)}`;
      const a = angle(o), b = bins[k] ??= { c: 0, s: 0, n: 0, x: 0, y: 0 };
      b.c += Math.cos(a); b.s += Math.sin(a); b.n++; b.x += px; b.y += py;
    }
    for (const b of Object.values(bins)) {
      if (b.n < 3) continue;
      const Rl = Math.hypot(b.c, b.s) / b.n, a = Math.atan2(b.s, b.c), half = cell * .45 * Math.max(.15, Rl), cx = b.x / b.n, cy = b.y / b.n;
      s += `<line x1="${cx - half * Math.cos(a)}" y1="${cy - half * Math.sin(a)}" x2="${cx + half * Math.cos(a)}" y2="${cy + half * Math.sin(a)}" stroke="${css(hueOf(a))}" stroke-width="3" stroke-linecap="round"/>`
        + `<circle cx="${cx + half * Math.cos(a)}" cy="${cy + half * Math.sin(a)}" r="1.8" fill="${INK}"/>`;
    }
    return s;
  };
}

/** An arrow from (x0, y0) to (x1, y1), drawn over a pale halo so it reads on any surface; the start a ring, the centre. */
function arrow(x0, y0, x1, y1, colour = INK, width = 1) {
  const L = Math.hypot(x1 - x0, y1 - y0);
  if (L < 2) return `<circle cx="${x0}" cy="${y0}" r="${1.2 + width * .4}" fill="${colour}" stroke="${INK}" stroke-width=".5"/>`;
  const a = Math.atan2(y1 - y0, x1 - x0), h = Math.min(4 + width * 1.6, L * .5);
  const head = `M${x1},${y1} L${x1 - h * Math.cos(a - .45)},${y1 - h * Math.sin(a - .45)} L${x1 - h * Math.cos(a + .45)},${y1 - h * Math.sin(a + .45)} Z`;
  return `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${PAPER}" stroke-width="${width + 2}" stroke-linecap="round"/>`
    + `<path d="${head}" fill="${PAPER}" stroke="${PAPER}" stroke-width="2"/>`
    + `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" stroke="${colour}" stroke-width="${width}"/>`
    + `<path d="${head}" fill="${colour}" stroke="${INK}" stroke-width=".4"/>`
    + `<circle cx="${x0}" cy="${y0}" r="${1.4 + width * .4}" fill="${PAPER}" stroke="${INK}" stroke-width=".8"/>`;
}

async function centres(R) {
  R._centres ??= query(`SELECT object_id, object_center_x AS x, object_center_y AS y${R.has('object_center_z') ? ', object_center_z AS z' : ''}
    FROM ${R.src} WHERE row_type = 'object'`).then(rows => Object.fromEntries(rows.map(r => [r.object_id, [r.x, r.y, r.z ?? 0]])));
  return R._centres;
}
