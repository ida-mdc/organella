// The object as an atlas plate: the most typical one cut open, and around it one callout per structure,
// each a small chart of where this object sits among all of them.
import { Figure, esc } from '../kit/figure.js';
import { strip, hist, chip, groupKey, stripWords } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { INK, pretty } from '../kit/style.js';
import * as THREE from 'three';
import { viewOfPoints } from '../kit/cell.js';
import { tilesetLevel, levelMesh } from '../kit/tiles.js';
import { decode, outlineFill } from '../kit/geometry.js';

const W = 720, COL = 168, GAP = 12;
// The other objects of the drawn one's file are marked only up to this many; more would cover the box of the whole report.
const MATES = 40;
/** Whether the objects sharing id's file are few enough to mark one by one. */
const marksMates = (R, id) => { const f = R.byId[id]?.object_file, g = R.byId[id]?.group;
  const n = R.objects.filter(o => o.object_file === f && o.group === g).length; return n > 1 && n <= MATES; };

/** What a callout charts for a structure: where the object sits, and how its instances are spread. */
export function calloutSpec(R, s) {
  const share = R.metrics.find(m => m.key === `share:${s.name}`), count = R.metrics.find(m => m.key === `count:${s.name}`);
  const lengthy = R.has('instance_length') && R.metrics.some(m => m.key === `inst:${s.name}:instance_length`);
  const sizeCol = lengthy ? 'instance_length' : R.dims === 2 ? 'instance_area' : 'instance_volume';
  const sizeLabel = lengthy ? `length of each, ${R.unit}` : `${R.sizeWord} of each, ${R.unit}${R.dims === 2 ? '²' : '³'}`;
  // A structure of a few instances an object (a nucleus) is placed by its share of the object, like a whole one.
  const many = s.kind === 'label' && R.manyInstances(s.name);
  const where = many ? count : share;
  const spread = many && R.has(sizeCol) && R.metrics.some(m => m.key === `inst:${s.name}:${sizeCol}`);
  return { where, whereLabel: many ? `instances per ${R.noun}` : `share of the ${R.noun}, %`, percent: !many,
           sizeCol: spread ? sizeCol : null, sizeLabel };
}

// Up to three groups a callout keeps them apart, a row and a line each; more are pooled, and the groups figure tells them apart.
export const splitGroups = R => R.groups.length > 1 && R.groups.length <= 3;

export async function calloutInk(R, s, spec, { x, y, w, h, id, colour }) {
  const split = splitGroups(R), gi = Object.fromEntries(R.groups.map((g, i) => [g, split ? i : 0]));
  let ink = chip(x, y + 10, colour, pretty(s.name)), yy = y + 18;
  if (spec.where) {
    const k = spec.percent ? 100 : 1;
    // The objects of the drawn one's file, where it shares one, are marked: the others of its volume.
    const file = R.byId[id]?.object_file, mark = marksMates(R, id);
    const vals = R.objects.filter(o => spec.where.values[o.object_id] != null)
      .map(o => ({ v: spec.where.values[o.object_id] * k, g: gi[o.group], me: o.object_id === id, mate: mark && o.object_id !== id && o.object_file === file && o.group === R.byId[id]?.group }));
    const st = strip({ x, y: yy, w: w - 4, h: 20 }, { values: vals, groups: split ? R.groups.length : 1, label: spec.whereLabel, colour, rowH: 11 });
    // A clear gap between the two charts, so the lower one's top never meets the upper one's axis label.
    ink += st.svg; yy += st.height + 14;
  }
  if (spec.sizeCol) {
    const rows = await R.instances(s.name, [spec.sizeCol]);
    const series = split ? R.groups.map((g, i) => ({ values: rows.filter(r => R.byId[r.object_id]?.group === g).map(r => r[spec.sizeCol]),
      line: INK, dash: ['', '3 2', '1 2'][i % 3], weight: .9 })) : [{ values: rows.map(r => r[spec.sizeCol]), line: INK, weight: .9 }];
    series.unshift({ values: rows.filter(r => r.object_id === id).map(r => r[spec.sizeCol]), fill: colour, opacity: .55 });
    ink += hist({ x, y: yy, w: w - 4, h: Math.max(40, y + h - yy) }, { series, log: true, label: spec.sizeLabel, bins: 24 }).svg;
  }
  return ink;
}

export async function plate(host, R, { id, number = 'Figure 1', colours, onPick = () => {} } = {}) {
  const o = R.byId[id];
  const shown = R.structures.filter(s => s.name !== R.mask).map(s => ({ s, spec: calloutSpec(R, s) }))
    .filter(c => c.spec.where || c.spec.sizeCol).slice(0, 8);
  const perSide = Math.ceil(shown.length / 2);
  // Each callout: its name, the strip with its axis, a gap, the histogram with its axis, and a gap before the next callout.
  const heightOf = c => 44 + (c.spec.where ? 40 + 11 * (splitGroups(R) ? R.groups.length : 1) : 0) + (c.spec.sizeCol ? 78 : 0);
  const H = Math.max(340, Math.max(...[0, 1].map(k => shown.slice(k * perSide, (k + 1) * perSide).reduce((a, c) => a + heightOf(c), 0))) + 46);
  // The typical object is the representative one; another, picked in the sidebar, is named as itself.
  const typical = id === R.typical(), title = plateTitle(R, id);
  const fig = new Figure(host, { width: W, height: H, number, title });
  const shapes = await shapesOf(R, id);
  const rect = { x: COL + GAP, y: 4, w: W - 2 * (COL + GAP), h: H - 8 };
  const view = viewOf(shapes, R.mask, rect.w / rect.h, { dims: R.dims, margin: 1.03 });
  const panel = fig.panel3d(rect, { view, cut: R.dims === 3, slab: view.span * .16 });
  const anchors = drawShapes(panel, shapes, { mask: R.mask, colours, dims: R.dims, order: R.order });

  // Sides by where each structure is drawn, evened out; top to bottom by the same.
  const mid = p => { const q = p.map(a => panel.project(a)); return [q.reduce((s, v) => s + v[0], 0) / q.length, q.reduce((s, v) => s + v[1], 0) / q.length]; };
  const placed = shown.map(c => ({ ...c, m: anchors[c.s.name]?.length ? mid(anchors[c.s.name]) : [W / 2, H / 2] }));
  placed.sort((a, b) => a.m[0] - b.m[0]);
  const sides = [['l', placed.slice(0, perSide)], ['r', placed.slice(perSide)]].map(([k, l]) => [k, l.sort((a, b) => a.m[1] - b.m[1])]);

  const seenAt = panel.seenAt();
  let ink = '';
  const leaders = [];
  // The inset of the object in its file goes in the right column: alone there when no callout is, else under its callouts when they leave room.
  const file = R.files.find(f => f.objects.some(x => x.object_id === id));
  const wantInset = !!file && file.objects.length > 1;
  const totalR = sides[1][1].reduce((a, c) => a + heightOf(c), 0), roomR = H - 34 - totalR;
  let insetAt = null;
  if (wantInset && !sides[1][1].length) insetAt = { x: W - COL, y: (H - 150) / 2, w: COL, h: 130 };
  else if (wantInset && roomR >= 130) insetAt = { x: W - COL, y: totalR + 4, w: COL, h: Math.min(130, roomR - 34) };
  for (const [side, list] of sides) {
    const x0 = side === 'l' ? 0 : W - COL, total = list.reduce((a, c) => a + heightOf(c), 0);
    let y = side === 'r' && insetAt && list.length ? 0 : Math.max(0, (H - 34 - total) / 2);
    for (const c of list) {
      const h = heightOf(c);
      ink += await calloutInk(R, c.s, c.spec, { x: x0, y, w: COL, h: h - 20, id, colour: colours[c.s.name] });
      const from = [side === 'l' ? COL + 2 : W - COL - 2, y + 7];
      const nameEnd = side === 'l' ? x0 + 13 + pretty(c.s.name).length * 5.9 : x0 - 2;
      // The leader ends on the point of the structure nearest the callout that the reader can actually see: one that is drawn
      // and not hidden behind something else. Only if none is seen does it fall back to any point of the structure.
      const all = anchors[c.s.name] || [], seen = all.filter(p => seenAt(p) === c.s.name), cand = seen.length ? seen : all;
      const at = cand.length ? cand.reduce((b, p) => { const q = panel.project(p), qb = panel.project(b);
        return Math.hypot(q[0] - from[0], (q[1] - from[1]) * 1.6) < Math.hypot(qb[0] - from[0], (qb[1] - from[1]) * 1.6) ? p : b; }, cand[0]) : null;
      if (at) leaders.push({ from, at, nameEnd, side });
      ink += `<rect class="hit" data-s="${esc(c.s.name)}" x="${x0}" y="${y}" width="${COL}" height="${h - 6}" fill="transparent" style="cursor:pointer"/>`;
      y += h;
    }
  }
  // The keys sit in the bottom right corner, under the right column, clear of the callouts' axes.
  const mates = marksMates(R, id);
  if (splitGroups(R)) ink += groupKey(W - COL, H - (mates ? 16 : 2), R.groups, { width: COL });
  // The other objects of the drawn one's file are dark dots in every per-object plot.
  if (mates) ink += `<circle cx="${W - COL + 3}" cy="${H - 5}" r="2.1" fill="${INK}"/><text class="sub" x="${W - COL + 9}" y="${H - 2}">other ${esc(R.noun)}s of the same file</text>`;
  fig.ink(ink);
  panel.extra = () => leaders.map(L => {
    const [px, py] = panel.project(L.at);
    const start = L.side === 'l' ? `M${L.nameEnd},${L.from[1]} L${L.from[0]},${L.from[1]}` : `M${L.from[0] + 4},${L.from[1]} L${L.from[0]},${L.from[1]}`;
    return `<path d="${start} L${px},${py}" fill="none" stroke="${INK}" stroke-width=".6"/><circle cx="${px}" cy="${py}" r="1.6" fill="${INK}"/>`;
  }).join('');
  // Where it lies in its file, when the file holds others: the file small in a corner, this object dark, the others pale.
  // Where the right column has no room, in the lower right corner of the drawing.
  if (wantInset) await inset(fig, insetAt || { x: rect.x + rect.w - 130, y: rect.y + rect.h - 112, w: 130, h: 98 }, R, file, id);
  fig.svg.addEventListener('click', e => { const s = e.target.dataset?.s; if (s) onPick(s); });
  panel.draw(); fig.paint();
  const many = R.objects.length > 1;
  fig.setCaption(`<b>${esc(number)} | ${esc(title)}.</b> ${esc(o.name)} ${!many ? `is the only ${esc(R.noun)} in the report` : typical ? `is the ${esc(R.noun)} closest to the median of all ${esc(R.noun)}s` : `is the ${esc(R.noun)} selected in the sidebar`}. For each structure, the ${shown.some(c => c.spec.sizeCol) ? 'upper ' : ''}plot shows one value per ${esc(R.noun)}, with this ${esc(R.noun)} circled${mates ? ` and the other ${esc(R.noun)}s of its file as dark dots` : ''}${shown.some(c => c.spec.sizeCol) ? `, and the lower plot shows the distribution over single instances (bars, this ${esc(R.noun)}${R.groups.length > 1 ? '; lines, the groups' : ''})` : ''}.${file && file.objects.length > 1 ? ` The inset shows the ${esc(R.noun)} in its file, seen from above.` : ''}${R.dims === 3 ? ` The rendering shows a slab through the centre of the ${esc(R.noun)}.` : ''}`);
  return fig;
}

/** A file drawn small: the object `id` in ink, the others pale, seen from above. */
async function inset(fig, r, R, file, id) {
  const geo = await R.fileGeometry(file);
  if (!geo) return;
  const DARK = new THREE.Color('#3d4a57'), PALE = new THREE.Color('#dcd8cf');
  const pts = [], mine = [];
  let add;
  if (geo.tileset) {
    const L = await tilesetLevel(geo.tileset, 150000);
    for (let i = 0; i < L.pos.length; i += 3 * 31) pts.push([L.pos[i], L.pos[i + 1], L.pos[i + 2]]);
    for (let k = 0; k < L.ids.length; k++) if (geo.objectOf.get(L.ids[k]) === id) mine.push([L.pos[3 * k], L.pos[3 * k + 1], L.pos[3 * k + 2]]);
    add = p => {
      p.add(levelMesh(L, k => geo.objectOf.get(k) === id ? DARK : PALE, new THREE.MeshStandardMaterial({ roughness: .85, side: THREE.DoubleSide })));
      // The object once more over everything, so one deep inside the file still shows.
      const over = p.add(levelMesh(L, k => geo.objectOf.get(k) === id ? DARK : null, new THREE.MeshBasicMaterial({ depthTest: false, side: THREE.DoubleSide })));
      over.renderOrder = 10;
    };
  } else if (geo.outlines) {
    const outs = geo.outlines.map(o => ({ object: o.object, d: decode(o.bytes, 2) })).filter(o => o.d);
    for (const o of outs) for (let i = 0; i < o.d.pos.length; i += 9) (o.object === id ? [pts, mine] : [pts]).forEach(a => a.push([o.d.pos[i], o.d.pos[i + 1], o.d.pos[i + 2]]));
    add = p => { for (const o of outs) for (const g of outlineFill(o.d).geos) p.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: o.object === id ? DARK : PALE, side: THREE.DoubleSide }))); };
  }
  if (!pts.length) return;
  const v = viewOfPoints(pts, r.w / r.h, { dims: 2, margin: 1.04 });
  const p = fig.panel3d(r, { view: { ...v, dir: [0, 0, -1], up: [0, -1, 0] }, cut: false, turn: false, bar: false });
  // Opaque, so the drawing under the corner does not show through.
  p.scene.background = new THREE.Color('#fbfaf7');
  add(p);
  // A ring around the object, so it is found at a glance however small it is in its file.
  if (mine.length) p.extra = () => {
    const q = mine.map(x => p.project(x)), xs = q.map(a => a[0]), ys = q.map(a => a[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const rr = Math.max(6, Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 + 4);
    return `<circle cx="${cx}" cy="${cy}" r="${rr}" fill="none" stroke="#1d232b" stroke-width="1.2"/>`;
  };
  fig.ink(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="none" stroke="#d9d6cf" stroke-width=".8"/>`
    + `<text class="tick" x="${r.x + r.w}" y="${r.y + r.h + 9}" text-anchor="end">in its file, ${esc(file.name)}, seen from above</text>`);
  p.draw();
}

/** The title of the figure for object id: the representative object when it is the typical one, else the object by its name. */
export function plateTitle(R, id) {
  return id === R.typical() ? `Representative ${R.noun}` : `${R.noun.charAt(0).toUpperCase() + R.noun.slice(1)} ${R.byId[id]?.name ?? id}`;
}
