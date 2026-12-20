// How it was measured: each measurement drawn on real instances of this dataset, one panel each.
// A panel appears only when the report holds that measurement; the instances are picked from this object by rule.
import * as THREE from 'three';
import { Figure, esc } from '../kit/figure.js';
import { hist, rebin } from '../kit/charts.js';
import { shapesOf, drawShapes, pointsOf, centreOf, dist2 } from '../kit/cell.js';
import { decode, tube, principal, segmentTubes, tubeSegments } from '../kit/geometry.js';
import { INK, MUTED, pretty, prose } from '../kit/style.js';

const PW = 172, GAP = 10, DH = 150, TOP = 17, RH = TOP + DH + 14, W = 720;
const NONE = { meshes: [], ellipsoids: [], tubes: [], outlines: [] };

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addv = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const norm = a => Math.hypot(...a);
const unit = a => { const n = norm(a) || 1; return a.map(v => v / n); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A view at right angles to a direction, so a length along it shows in full; tilted a little so a shape keeps its depth. */
function viewAcross(points, along, dims, aspect, margin = 1.25) {
  along = unit(dims === 2 ? [along[0], along[1], 0] : along);
  let dir, up;
  if (dims === 2) { dir = [0, 0, -1]; up = [0, -1, 0]; }
  else {
    dir = unit(cross(along, Math.abs(along[2]) < .9 ? [0, 0, 1] : [1, 0, 0]));
    dir = new THREE.Vector3(...dir).applyAxisAngle(new THREE.Vector3(...along), .35).toArray();
    up = unit(cross(dir, along));
  }
  const c = points.reduce((s, p) => addv(s, p, 1 / points.length), [0, 0, 0]);
  const right = unit(cross(up, dir));
  let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (const p of points) { const d = sub(p, c), a = dot(d, right), b = dot(d, up); lo = [Math.min(lo[0], a), Math.min(lo[1], b)]; hi = [Math.max(hi[0], a), Math.max(hi[1], b)]; }
  const mid = addv(addv(c, right, (lo[0] + hi[0]) / 2), up, (lo[1] + hi[1]) / 2);
  return { centre: mid, dir, up, span: Math.max((hi[1] - lo[1]) / 2, (hi[0] - lo[0]) / 2 / aspect, 1e-3) * margin };
}

function rod(panel, a, b, colour = INK, w = 1, dashed = false) {
  const span = panel.view.span, r = span * .011 * w, len = norm(sub(b, a)), u = unit(sub(b, a));
  if (!(len > 0)) return;
  const n = dashed ? Math.max(2, Math.round(len / (span * .07))) : 1;
  for (let j = 0; j < n; j++) {
    const p0 = addv(a, u, len * j / n), p1 = addv(a, u, len * (j + (dashed ? .55 : 1)) / n);
    const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(...p0), new THREE.Vector3(...p1)), 1, r, 8),
      new THREE.MeshBasicMaterial({ color: colour, depthTest: false }));
    m.renderOrder = 4; panel.add(m);
  }
}
function dotAt(panel, p, colour = INK, k = 1) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(panel.view.span * .026 * k, 14, 10), new THREE.MeshBasicMaterial({ color: colour, depthTest: false }));
  m.position.set(...p); m.renderOrder = 5; panel.add(m);
}

/** The closest pair of points between two clouds, the second thinned to what is near the first. */
function closest(A, B) {
  const lo = [0, 1, 2].map(k => A.reduce((m, p) => Math.min(m, p[k]), Infinity)), hi = [0, 1, 2].map(k => A.reduce((m, p) => Math.max(m, p[k]), -Infinity));
  let best = [null, null, Infinity], pad = .05 * Math.max(...hi.map((h, k) => h - lo[k]), .1);
  for (let tries = 0; tries < 8 && !best[0]; tries++, pad *= 3) {
    const near = B.filter(p => p.every((v, k) => v > lo[k] - pad && v < hi[k] + pad));
    for (const a of A) for (const b of near) { const d = dist2(a, b); if (d < best[2]) best = [a, b, d]; }
  }
  return best;
}

/** One structure's instances in this object with the columns asked, sorted by one; and the one at a quantile. */
async function pick(R, id, s, cols, by, q) {
  const rows = (await R.instances(s, cols)).filter(r => r.object_id === id && Number.isFinite(r[by]));
  if (!rows.length) return null;
  rows.sort((a, b) => a[by] - b[by]);
  return { rows, row: rows[Math.min(rows.length - 1, Math.floor(q * (rows.length - 1)))] };
}

/** How many connected pieces a skeleton's edges make. */
function pieces(edges, n) {
  const up = Array.from({ length: n }, (_, i) => i), find = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  const used = new Set();
  for (let k = 0; k < edges.length; k += 2) { up[find(edges[k])] = find(edges[k + 1]); used.add(edges[k]); used.add(edges[k + 1]); }
  return new Set([...used].map(find)).size;
}

/** Chains of a skeleton between nodes that are not simple joins: the branches the report counts. */
function branches(pos, edges) {
  const nb = new Map();
  for (let e = 0; e < edges.length; e += 2) {
    const a = edges[e], b = edges[e + 1]; if (a === b) continue;
    (nb.get(a) || nb.set(a, []).get(a)).push(b); (nb.get(b) || nb.set(b, []).get(b)).push(a);
  }
  const seen = new Set(), out = [], key = (a, b) => a < b ? a + ':' + b : b + ':' + a;
  for (const [v, ns] of nb) {
    if (ns.length === 2) continue;
    for (const n of ns) {
      if (seen.has(key(v, n))) continue;
      const path = [v]; let prev = v, cur = n;
      seen.add(key(v, n));
      for (;;) {
        path.push(cur);
        const nx = nb.get(cur); if (nx.length !== 2) break;
        const nn = nx[0] === prev ? nx[1] : nx[0]; seen.add(key(cur, nn)); prev = cur; cur = nn;
        if (cur === v) { path.push(cur); break; }
      }
      out.push(path.map(i => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]]));
    }
  }
  return out;
}

/** A centre line from a geometry row: a tube's own, or the skeleton stored beside another surface. */
function centreLine(row) {
  if (row.kind === 'tube') { const t = tube(row.surface); if (t) return { pos: t.pos, edges: t.edges }; }
  if (row.skeleton) { const d = decode(row.skeleton, 2); if (d) return { pos: d.pos, edges: d.idx }; }
  return null;
}

export async function measured(host, R, { id, number = 'Figure 2', colours }) {
  const dims = R.dims, size = dims === 2 ? 'instance_area' : 'instance_volume', boundary = dims === 2 ? 'instance_perimeter' : 'instance_surface_area';
  const round = dims === 2 ? 'instance_circularity' : 'instance_sphericity';
  const labelled = R.instanceStructures.map(x => x.s).filter(s => s !== R.mask);
  const hasM = (s, m) => R.metrics.some(x => x.key === `inst:${s}:${m}`);
  const skelS = labelled.find(s => hasM(s, 'instance_length'));
  const panels = [];

  // Size and shape: an instance of middling size, of the most numerous structure with a closed surface.
  const shapeS = labelled.find(s => hasM(s, round) && s !== skelS) || labelled.find(s => hasM(s, round));
  if (shapeS) panels.push({ title: 'Size and shape', async build(fig, rect) {
    const p = await pick(R, id, shapeS, [size, boundary, round], size, .5);
    if (!p) return false;
    const shapes = await shapesOf(R, id, { structures: [shapeS], labels: [p.row.label] });
    const pts = pointsOf(shapes[shapeS] || NONE);
    if (!pts.length) return false;
    const c = shapes[shapeS].ellipsoids[0]?.c || centreOf(new Float32Array(pts.flat()));
    const r = dims === 2 ? Math.sqrt(p.row[size] / Math.PI) : Math.cbrt(3 * p.row[size] / (4 * Math.PI));
    const panel = fig.panel3d(rect, { view: viewAcross([...pts, addv(c, [r, 0, 0]), addv(c, [-r, 0, 0]), addv(c, [0, r, 0]), addv(c, [0, -r, 0])], [1, 0, 0], dims, rect.w / rect.h, 1.4) });
    drawShapes(panel, shapes, { mask: null, colours, dims });
    // The sphere (circle) of the same size, drawn as a ring in the plane of the page.
    const ring = new THREE.Mesh(new THREE.RingGeometry(r - panel.view.span * .009, r + panel.view.span * .009, 96),
      new THREE.MeshBasicMaterial({ color: INK, side: THREE.DoubleSide, depthTest: false }));
    ring.position.set(...c); ring.lookAt(new THREE.Vector3(...addv(c, panel.dir.toArray()))); ring.renderOrder = 5; panel.add(ring);
    const right = panel.right.toArray(), up = panel.up.toArray();
    panel.label(dims === 2 ? 'area' : 'volume', addv(addv(c, right, -r * .3), up, -r * .1), 'bl', dims === 2 ? 'pixels, counted' : 'voxels, counted');
    panel.label(dims === 2 ? 'perimeter' : 'surface area', addv(addv(c, right, r * .45), up, -r * .5), 'br', 'the boundary');
    panel.label(dims === 2 ? 'circularity' : 'sphericity', addv(c, addv(right, up), r / Math.SQRT2), 'tr', dims === 2 ? 'circle of equal area' : 'sphere of equal volume');
    return panel;
  } });

  // Aspect ratio: an elongated instance, its longest and shortest principal axes.
  const aspS = labelled.find(s => hasM(s, 'instance_aspect_ratio_major_minor') && s !== skelS) || shapeS;
  if (aspS) panels.push({ title: 'Aspect ratio', async build(fig, rect) {
    const p = await pick(R, id, aspS, [size, 'instance_aspect_ratio_major_minor'], 'instance_aspect_ratio_major_minor', .85);
    if (!p) return false;
    const shapes = await shapesOf(R, id, { structures: [aspS], labels: [p.row.label] });
    const pts = pointsOf(shapes[aspS] || NONE);
    const e = shapes[aspS]?.ellipsoids[0];
    let c, axes, half;
    if (e) { const o = [0, 1, 2].sort((a, b) => e.r[b] - e.r[a]); c = e.c; axes = o.map(k => e.axes[k]); half = o.map(k => e.r[k]); }
    else {
      if (!pts.length) return false;
      const pc = principal(new Float32Array(pts.flat())); c = pc.centre; axes = pc.axes;
      half = axes.map(a => pts.reduce((m, q) => Math.max(m, Math.abs(dot(sub(q, c), a))), 0));
    }
    if (dims === 2) { const k = axes.map((a, i) => i).filter(i => Math.abs(axes[i][2]) < .5); axes = k.map(i => axes[i]); half = k.map(i => half[i]); }
    const longest = axes[0], shortest = axes[axes.length - 1], hs = half[half.length - 1];
    const v = viewAcross([addv(c, longest, half[0]), addv(c, longest, -half[0]), addv(c, shortest, hs), addv(c, shortest, -hs)], longest, dims, rect.w / rect.h, 1.3);
    if (dims === 3) { v.dir = unit(addv(cross(longest, shortest), shortest, -.15)); v.up = shortest; }
    const panel = fig.panel3d(rect, { view: v });
    drawShapes(panel, shapes, { mask: null, colours, dims, style: () => ({ opacity: .55 }) });
    rod(panel, addv(c, longest, -half[0]), addv(c, longest, half[0]), INK);
    rod(panel, addv(c, shortest, -hs), addv(c, shortest, hs), MUTED);
    panel.label('longest', addv(c, longest, half[0] * .9), 'r', 'principal axis');
    panel.label('shortest', addv(c, shortest, hs), 't');
    return panel;
  } });

  // Skeleton: an instance with a few branches, its centre line, each branch's chord dashed.
  if (skelS) panels.push({ title: 'Skeleton', async build(fig, rect) {
    const all = (await R.instances(skelS, ['instance_length', 'instance_branches', 'instance_tortuosity'])).filter(r => r.object_id === id && r.instance_length > 0);
    if (!all.length) return false;
    all.sort((a, b) => a.instance_length - b.instance_length);
    const med = all[Math.floor(all.length / 2)].instance_length;
    const tries = [...all.filter(r => r.instance_branches >= 3 && r.instance_branches <= 5 && r.instance_length >= med && r.instance_tortuosity < 1.4),
                   ...all.filter(r => r.instance_branches === 1 && r.instance_length >= med && r.instance_tortuosity > 1.05 && r.instance_tortuosity < 1.4)].slice(0, 8);
    // An instance in one piece first: a label in several pieces counts each as a branch, which reads as a fork that is not there.
    const lines = [];
    for (const row of tries) {
      const g = await R.geometry(id, { structures: [skelS], labels: [row.label] });
      const line = g[0] && centreLine(g[0]);
      if (line) lines.push({ row, g, line, pieces: pieces(line.edges, line.pos.length / 3) });
    }
    lines.sort((a, b) => (a.pieces > 1) - (b.pieces > 1));
    for (const { row, g, line } of lines) {
      const br = branches(line.pos, line.edges);
      // A drawn skeleton whose branches are the report's: only then is it a fair picture of the count.
      if (!br.length || (row.instance_branches && br.length !== row.instance_branches)) continue;
      const pts = br.flat(), tips = br.flatMap(b => [b[0], b.at(-1)]);
      let pair = [tips[0], tips[1]], far = -1;
      for (const p of tips) for (const q of tips) { const d = dist2(p, q); if (d > far) { far = d; pair = [p, q]; } }
      const panel = fig.panel3d(rect, { view: viewAcross(pts, sub(pair[1], pair[0]), dims, rect.w / rect.h, 1.2) });
      // An instance with a surface of its own shows it faintly, so its centre line reads as the middle of a shape.
      if (g[0].kind !== 'tube') drawShapes(panel, await shapesOf(R, id, { structures: [skelS], labels: [row.label] }), { colours, dims, style: () => ({ opacity: .2 }) });
      panel.add(new THREE.Mesh(segmentTubes(tubeSegments(line), panel.view.span * .022), new THREE.MeshStandardMaterial({ color: colours[skelS], roughness: .7 })));
      for (const b of br) { rod(panel, b[0], b.at(-1), MUTED, .55, true); dotAt(panel, b[0], INK, .4); dotAt(panel, b.at(-1), INK, .4); }
      const longB = br.reduce((a, b) => (b.length > a.length ? b : a), br[0]);
      panel.label('length', longB[Math.floor(longB.length / 2)], 't', 'along the line');
      panel.label('tortuosity', addv(longB[0], sub(longB.at(-1), longB[0]), .5), 'br', 'line ÷ chord');
      const fork = br.length > 1 ? br.map(b => b[0]).find((p, i, all) => all.filter(q => dist2(p, q) < 1e-12).length > 1) || br[0][0] : longB.at(-1);
      panel.label('branches', fork, 'bl', br.length > 1 ? 'from fork to end' : 'one, end to end');
      return panel;
    }
    return false;
  } });

  // Distance to another structure: one instance and the nearest part of the target.
  const pairs = R.targets.filter(t => t.s !== R.mask && t.t !== R.mask && labelled.includes(t.s) && t.s !== t.t);
  // The target: the largest single structure the chosen instances are measured to, as the clearest to draw.
  const rank = t => { const i = R.structures.findIndex(x => x.name === t.t); return (R.structure(t.t)?.kind === 'label' ? 100 : 0) + (i < 0 ? 99 : i); };
  const dpair = [...pairs.filter(t => t.s === shapeS)].sort((a, b) => rank(a) - rank(b))[0] || [...pairs].sort((a, b) => rank(a) - rank(b))[0];
  if (dpair) panels.push({ title: 'Distance to another structure', async build(fig, rect) {
    const ds = (await R.distances(id, dpair.s, dpair.t)).filter(d => Number.isFinite(d.distance) && d.distance > 0).sort((a, b) => a.distance - b.distance);
    if (!ds.length) return false;
    const d = ds[Math.floor(ds.length * .25)];
    const own = await shapesOf(R, id, { structures: [dpair.s], labels: [d.label] });
    const target = await shapesOf(R, id, { structures: [dpair.t] });
    const A = pointsOf(own[dpair.s] || NONE), B = pointsOf(target[dpair.t] || NONE);
    if (!A.length || !B.length) return false;
    const [a, b] = closest(A.length > 3000 ? A.filter((_, i) => i % 3 === 0) : A, B);
    if (!a) return false;
    const size = Math.sqrt(A.reduce((m, p) => Math.max(m, dist2(p, a)), 0)), gap = norm(sub(b, a));
    // The target shown near the instance only: within a few instance sizes of the nearest point.
    const keep = Math.max(size, gap) * 2.2;
    const view = viewAcross([...A, b, addv(b, sub(b, a), .3)], sub(b, a), dims, rect.w / rect.h, 1.35);
    const panel = fig.panel3d(rect, { view });
    drawShapes(panel, own, { mask: null, colours, dims });
    const near = {};
    for (const [k, s] of Object.entries(target)) near[k] = { ...s,
      meshes: s.meshes.map(m => cropMesh(m, b, keep)).filter(Boolean),
      ellipsoids: s.ellipsoids.filter(e => dist2(e.c, b) < keep * keep), tubes: s.tubes, outlines: s.outlines };
    drawShapes(panel, near, { mask: null, colours, dims, style: () => ({ opacity: .7 }) });
    rod(panel, a, b, INK, 1.1); dotAt(panel, a, INK, .4); dotAt(panel, b, INK, .4);
    panel.label('distance', addv(a, sub(b, a), .5), 't', 'nearest points');
    panel.label(prose(dpair.t), b, 'br', 'the target');
    return panel;
  } });

  // The same structure: an instance and its nearest neighbour of the same kind, centre to centre.
  const nS = labelled.find(s => hasM(s, 'instance_distance_to_closest_same_type') && s === shapeS) || labelled.find(s => hasM(s, 'instance_distance_to_closest_same_type'));
  if (nS && R.has('instance_centroid_x')) panels.push({ title: 'The same structure', async build(fig, rect) {
    const rows = (await R.instances(nS, ['instance_distance_to_closest_same_type'])).filter(r => r.object_id === id && r.instance_centroid_x != null);
    if (rows.length < 2) return false;
    const C = r => dims === 2 ? [r.instance_centroid_x, r.instance_centroid_y, 0] : [r.instance_centroid_x, r.instance_centroid_y, r.instance_centroid_z];
    rows.sort((a, b) => a.instance_distance_to_closest_same_type - b.instance_distance_to_closest_same_type);
    const r0 = rows[Math.floor(rows.length * .4)];
    const other = rows.filter(r => r !== r0).reduce((b, r) => dist2(C(r), C(r0)) < dist2(C(b), C(r0)) ? r : b);
    const shapes = await shapesOf(R, id, { structures: [nS], labels: [r0.label, other.label] });
    const pts = pointsOf(shapes[nS] || NONE);
    if (!pts.length) return false;
    const panel = fig.panel3d(rect, { view: viewAcross(pts, sub(C(other), C(r0)), dims, rect.w / rect.h, 1.15) });
    drawShapes(panel, shapes, { mask: null, colours, dims, style: () => ({ opacity: .55 }) });
    rod(panel, C(r0), C(other), INK, 1); dotAt(panel, C(r0), INK, .4); dotAt(panel, C(other), INK, .4);
    panel.label('nearest of the same', addv(C(r0), sub(C(other), C(r0)), .3), 't', 'centre to centre');
    return panel;
  } });

  // Contact: two instances of one structure closer than the contact distance, and the gap between them.
  if (R.has('contact_gap')) panels.push({ title: 'Contact', async build(fig, rect) {
    const cs = (await R.contacts(id)).filter(c => c.gap > 0 && c.pair);
    if (!cs.length) return false;
    const prefer = cs.filter(c => c.pair === nS);
    const pool = (prefer.length ? prefer : cs).sort((a, b) => a.gap - b.gap);
    const c = pool[Math.floor(pool.length * .6)];
    const S = await shapesOf(R, id, { structures: [c.pair], labels: [c.a, c.b] });
    const s = S[c.pair]; if (!s) return false;
    const split = lab => ({ ...s, meshes: s.meshes.filter(m => m.label === lab), ellipsoids: s.ellipsoids.filter(e => e.label === lab),
      tubes: s.tubes.filter(t => t.label === lab), outlines: s.outlines.filter(o => o.label === lab) });
    const A = split(c.a), B = split(c.b), pa = pointsOf(A), pb = pointsOf(B);
    if (!pa.length || !pb.length) return false;
    const [a, b] = closest(pa, pb);
    const panel = fig.panel3d(rect, { view: viewAcross([...pa, ...pb], sub(b, a), dims, rect.w / rect.h, 1.1) });
    drawShapes(panel, { [c.pair]: A }, { mask: null, colours, dims });
    drawShapes(panel, { [c.pair]: B }, { mask: null, colours, dims, style: () => ({ opacity: .6 }) });
    rod(panel, a, b, INK, 1.4);
    panel.label('contact gap', addv(a, sub(b, a), .5), 'b', 'counted in voxel steps');
    return panel;
  } });

  // Position: a single structure's offset from the object's centre, and how deep it lies.
  const posS = R.structures.find(s => s.kind !== 'label' && s.name !== R.mask && R.metrics.some(m => m.key === `polar:${s.name}`) && R.metrics.find(m => m.key === `polar:${s.name}`).values[id] > 0);
  if (posS) panels.push({ title: 'Position in the object', async build(fig, rect) {
    const o = R.byId[id];
    const C = dims === 2 ? [o.object_center_x, o.object_center_y, 0] : [o.object_center_x, o.object_center_y, o.object_center_z];
    const shapes = await shapesOf(R, id, { structures: [R.mask, posS.name] });
    const sp = pointsOf(shapes[posS.name] || NONE), mem = pointsOf(shapes[R.mask] || NONE, 2);
    if (!sp.length || !mem.length) return false;
    const g = centreOf(new Float32Array(sp.flat()));
    const bp = mem.reduce((b, p) => dist2(p, g) < dist2(b, g) ? p : b, mem[0]);
    const v = viewAcross(mem.filter((_, i) => i % 9 === 0), sub(g, C), dims, rect.w / rect.h, 1.02);
    const panel = fig.panel3d(rect, { view: { ...v, cutAt: 0 }, cut: dims === 3 });
    drawShapes(panel, shapes, { mask: R.mask, colours, dims, style: n => n === posS.name ? { opacity: .45 } : {} });
    rod(panel, C, g, INK, 1.3); rod(panel, g, bp, MUTED, 1.1); dotAt(panel, C, INK, .45); dotAt(panel, g, INK, .35);
    panel.label('centre', C, 'bl', `centroid of the ${R.noun}`);
    panel.label('polar distance', addv(C, sub(g, C), .5), 'l', 'and direction');
    panel.label('depth', addv(g, sub(bp, g), .5), 'r', 'to the boundary');
    return panel;
  } });

  // Baseline: how far every voxel of the object lies from a target, against the voxels of one structure.
  const bl = R.has('baseline_hist_counts') && R.has('distance_hist_counts') ? dpair : null;
  if (bl) panels.push({ title: 'Baseline', async build(fig, rect) {
    const base = (await R.baseline(id)).find(b => b.t === bl.t);
    const hs = await R.histograms(id, bl.s, bl.t);
    if (!base || !hs.length) return false;
    // A histogram's last bar holds every voxel past the distance cap: it is left out, so it does not flatten the rest.
    const capped = (c, l, h) => R.reach != null && h >= R.reach * .999 ? [c.slice(0, -1), h - (h - l) / c.length] : [c, h];
    const [bc, hi] = capped(JSON.parse(base.counts), base.lo, base.hi), N = 30, lo = base.lo;
    // Each instance's histogram has its own range: all are spread onto the baseline's bins before they are added up.
    const mine = new Array(N).fill(0);
    for (const h of hs) { const [c, top] = capped(JSON.parse(h.counts), h.lo, h.hi); rebin(c, h.lo, top, lo, hi, N).forEach((v, i) => mine[i] += v); }
    const r2 = { x: rect.x + 4, y: rect.y + 56, w: rect.w - 8, h: rect.h - 58 };
    const h = hist(r2, { series: [{ counts: rebin(bc, lo, hi, lo, hi, N), fill: '#d3cec4', opacity: 1 }, { counts: mine, line: colours[bl.s], weight: 1.6 }],
      lo, hi, bins: N, label: `distance to ${prose(bl.t)}, ${R.unit}` });
    fig.ink(h.svg + `<rect x="${rect.x + 4}" y="${rect.y + 6}" width="9" height="7" fill="#d3cec4"/><text class="lab" x="${rect.x + 17}" y="${rect.y + 13}">every voxel</text>`
      + `<text class="sub" x="${rect.x + 17}" y="${rect.y + 23}">of the ${esc(R.noun)}: the baseline</text>`
      + `<line x1="${rect.x + 4}" x2="${rect.x + 13}" y1="${rect.y + 34}" y2="${rect.y + 34}" stroke="${colours[bl.s]}" stroke-width="1.6"/><text class="lab" x="${rect.x + 17}" y="${rect.y + 37}">${esc(prose(bl.s))}</text>`
      + `<text class="sub" x="${rect.x + 17}" y="${rect.y + 47}">its own voxels</text>`);
    return true;
  } });

  const fig = new Figure(host, { width: W, height: Math.ceil(panels.length / 4) * RH - 8, number, title: 'How it was measured' });
  let k = 0;
  for (const p of panels) {
    const x = (k % 4) * (PW + GAP), y = Math.floor(k / 4) * RH, rect = { x, y: y + TOP, w: PW, h: DH };
    const before = fig.panels.length, inkBefore = fig.layers.static;
    let ok = false;
    try { ok = await p.build(fig, rect); } catch (err) { console.warn(p.title, err); }
    if (!ok) {
      // A panel that could not be drawn leaves nothing behind, and the next one takes its place.
      for (const q of fig.panels.splice(before)) q.canvas.remove();
      fig.layers.static = inkBefore;
      continue;
    }
    fig.heading(x, y, 'abcdefghij'[k], p.title);
    k++;
  }
  fig.setHeight(Math.max(1, Math.ceil(k / 4)) * RH - 8);
  await fig.drawAll();
  fig.setCaption(`<b>${esc(number)}.</b> Each measurement the report holds, drawn on instances of ${esc(R.byId[id].name)}. What is measured is in ink, reference lines in grey.
    The instances are picked by rule: one of middling size, an elongated one, one whose drawn skeleton has as many branches as the report counts, and pairs at a middling distance or gap.${bl && R.reach != null ? ' Voxels further than the distance cap are left out of the baseline.' : ''}`);
  return fig;
}

/** The triangles of a mesh that lie within r of a point, or null if none do. */
function cropMesh(m, p, r) {
  const r2 = r * r, keep = [];
  for (let i = 0; i < m.idx.length; i += 3) {
    const a = m.idx[i] * 3;
    if ((m.pos[a] - p[0]) ** 2 + (m.pos[a + 1] - p[1]) ** 2 + (m.pos[a + 2] - p[2]) ** 2 < r2) keep.push(m.idx[i], m.idx[i + 1], m.idx[i + 2]);
  }
  return keep.length ? { ...m, idx: Uint32Array.from(keep) } : null;
}
