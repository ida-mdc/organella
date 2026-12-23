// One object drawn into a 3D panel from its geometry file: the object's own outline as a backdrop, every other
// structure in its hue. Used by every figure, so a cell looks the same wherever it appears.
import * as THREE from 'three';
import { decode, ellipsoid, tube, meshGeometry, ellipsoidMesh, segmentTubes, tubeSegments, outlineFill, outlineLoops, outlineArea, principal } from './geometry.js';
import { MUTED } from './style.js';
import { tilesetLevel } from './tiles.js';

/** Decoded shapes of one object, grouped by structure. Cached on the report. */
export async function shapesOf(report, id, opts = {}) {
  report._shapes ??= {};
  const key = id + JSON.stringify(opts);
  if (report._shapes[key]) return report._shapes[key];
  const rows = await report.geometry(id, opts);
  const by = {};
  for (const r of rows) {
    const s = by[r.s] ??= { name: r.s, meshes: [], ellipsoids: [], tubes: [], outlines: [], labels: [] };
    if (r.outline) { const d = decode(r.outline, 2); if (d) s.outlines.push({ label: r.label, d, rt: r.rt }); continue; }
    if (r.kind === 'ellipsoid') { const e = ellipsoid(r.surface); if (e) s.ellipsoids.push({ ...e, label: r.label }); }
    else if (r.kind === 'tube') { const t = tube(r.surface); if (t) s.tubes.push({ ...t, label: r.label }); }
    else { const d = decode(r.surface, 3); if (d) s.meshes.push({ ...d, label: r.label, rt: r.rt }); }
  }
  return report._shapes[key] = by;
}

/**
 * Shapes of one object for a small picture: each structure's meshes from the coarsest level of its tileset within `budget` vertices,
 * read by range, with the ellipsoids and tubes of instances that have no tileset. Falls back to shapesOf where there are no tilesets.
 */
export async function coarseShapesOf(report, id, { structures = null, budget = 20000, labels = null } = {}) {
  const g = await report.coarseGeometry(id, { structures });
  if (!g) return shapesOf(report, id, { ...(structures ? { structures } : {}), ...(labels ? { labels } : {}) });
  const by = {};
  const of = s => by[s] ??= { name: s, meshes: [], ellipsoids: [], tubes: [], outlines: [], labels: [] };
  const each = Math.max(2000, budget / Math.max(1, g.tilesets.length));
  await Promise.all(g.tilesets.map(async t => {
    const L = await tilesetLevel(t.url, each);
    if (!labels) {
      // The whole tileset as one mesh, cut with the section like a structure measured whole.
      // stream: the tileset, so a panel opened large can read finer levels of it where the view needs them (stream.js).
      of(t.s).meshes.push({ pos: L.pos, idx: L.idx, label: 0, rt: 'file', stream: t.url });
      return;
    }
    // Only the asked instances: the triangles whose corners all belong to one of them.
    const want = new Set(labels.map(l => t.idOf.get(Number(l))).filter(v => v != null));
    if (!want.size) return;
    const keep = [];
    for (let k = 0; k < L.idx.length; k += 3) if (want.has(L.ids[L.idx[k]]) && want.has(L.ids[L.idx[k + 1]]) && want.has(L.ids[L.idx[k + 2]])) keep.push(L.idx[k], L.idx[k + 1], L.idx[k + 2]);
    if (keep.length) of(t.s).meshes.push({ pos: L.pos, idx: Uint32Array.from(keep), label: labels[0], rt: 'instance' });
  }));
  for (const r of g.small) {
    if (labels && !labels.map(Number).includes(Number(r.label))) continue;
    if (r.kind === 'ellipsoid') { const e = ellipsoid(r.surface); if (e) of(r.s).ellipsoids.push({ ...e, label: r.label }); }
    else if (r.kind === 'tube') { const t = tube(r.surface); if (t) of(r.s).tubes.push({ ...t, label: r.label }); }
    else { const d = decode(r.surface, 3); if (d) of(r.s).meshes.push({ ...d, label: r.label, rt: r.rt }); }
  }
  return by;
}

/** Every point of a structure that stands for where it is: mesh vertices, ellipsoid centres, tube vertices. */
export function pointsOf(s, every = 1) {
  const out = [];
  for (const m of s.meshes) for (let i = 0; i < m.pos.length; i += 3 * every) out.push([m.pos[i], m.pos[i + 1], m.pos[i + 2]]);
  // An ellipsoid by its centre and the ends of its axes, so a view framed on the points holds all of it.
  for (const e of s.ellipsoids) { out.push(e.c); for (let k = 0; k < 3; k++) for (const sg of [1, -1]) out.push(e.c.map((v, j) => v + sg * e.r[k] * e.axes[k][j])); }
  for (const t of s.tubes) for (let i = 0; i < t.pos.length; i += 3 * every) out.push([t.pos[i], t.pos[i + 1], t.pos[i + 2]]);
  for (const o of s.outlines) for (let i = 0; i < o.d.pos.length; i += 3 * every) out.push([o.d.pos[i], o.d.pos[i + 1], o.d.pos[i + 2]]);
  return out;
}

/**
 * A view that shows the object at its widest: looking along its thinnest axis, its longest across the page.
 * aspect is the panel's width over height. 2D objects are seen from above.
 */
export function viewOf(shapes, mask, aspect = 1, opts = {}) {
  const s = shapes[mask] || Object.values(shapes).sort((a, b) => pointsOf(b, 50).length - pointsOf(a, 50).length)[0];
  return viewOfPoints(pointsOf(s, 7), aspect, opts);
}

/** The same for any points: looking along their thinnest axis, the longest across the page. */
export function viewOfPoints(pts, aspect = 1, { margin = 1.06, dims = 3 } = {}) {
  const flat = new Float32Array(pts.flat());
  const pc = principal(flat);
  // A plane is drawn as the image shows it: x to the right and y downwards, which is looking at it along -z.
  const dir = dims === 2 ? [0, 0, -1] : pc.axes[2], up = dims === 2 ? [0, -1, 0] : pc.axes[1];
  const D = new THREE.Vector3(...dir), U = new THREE.Vector3(...up).normalize(), Rt = new THREE.Vector3().crossVectors(U, D);
  let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (const p of pts) {
    const v = new THREE.Vector3(p[0] - pc.centre[0], p[1] - pc.centre[1], p[2] - pc.centre[2]);
    const a = v.dot(Rt), b = v.dot(U);
    lo = [Math.min(lo[0], a), Math.min(lo[1], b)]; hi = [Math.max(hi[0], a), Math.max(hi[1], b)];
  }
  const c = new THREE.Vector3(...pc.centre).addScaledVector(Rt, (lo[0] + hi[0]) / 2).addScaledVector(U, (lo[1] + hi[1]) / 2);
  const span = Math.max((hi[1] - lo[1]) / 2, (hi[0] - lo[0]) / 2 / aspect) * margin;
  return { centre: c.toArray(), dir: D.toArray(), up: U.toArray(), span, extent: [(hi[0] - lo[0]), (hi[1] - lo[1])] };
}

/**
 * Put an object's structures into a panel.
 * style(name) -> { colour, opacity, show } decides how each structure is drawn; the mask is a backdrop when the panel cuts.
 * Returns where each structure can be pointed at.
 */
// whole: the names of structures whose every instance is drawn, wherever it lies; the section applies to the rest.
// small: a picture a few lines tall, whose ellipsoids and tubes need no more than a few faces each.
export function drawShapes(panel, shapes, { mask, colours, style = () => ({}), tubeRadius = null, dims = 3, whole = [], small = false }) {
  const anchors = {};
  // In a plane, structures that fill more are laid down first so smaller ones are drawn over them.
  const filled = s => (s.outlines || []).reduce((a, o) => a + outlineArea(o.d), 0);
  const list = dims === 2 ? Object.values(shapes).map(s => [s, filled(s)]).sort((a, b) => b[1] - a[1]).map(x => x[0]) : Object.values(shapes);
  const covered = dims === 2 ? coveredInPlane(list.filter(s => style(s.name).show !== false), mask) : new Set();
  for (const [layer, s] of list.entries()) {
    const all = whole.includes(s.name), shown = p => all || panel.inSection(p), behind = shown, kept = p => all || panel.behindCut(p);
    const st = { colour: colours[s.name] || MUTED, opacity: 1, show: true, ...style(s.name) };
    if (!st.show) continue;
    const isMask = s.name === mask, before = new Set(panel.scene.children);
    if (dims === 2) {
      for (const o of s.outlines) {
        const { geos, loops } = outlineFill(o.d);
        const mat = new THREE.MeshBasicMaterial({ color: isMask ? '#e4e1da' : st.colour, transparent: st.opacity < 1, opacity: st.opacity, depthTest: false, side: THREE.DoubleSide });
        for (const g of geos) { const m = new THREE.Mesh(g, mat); m.renderOrder = isMask ? -10 : 2 * layer; panel.add(m); }
        // The outline itself, a hair darker, so touching shapes stay apart.
        const seg = [];
        for (const loop of loops) for (let i = 0; i < loop.length; i++) seg.push(...loop[i], ...loop[(i + 1) % loop.length]);
        const w = Math.max(panel.view.span * .004, 1e-4);
        const line = new THREE.Mesh(segmentTubes(new Float32Array(seg), w), new THREE.MeshBasicMaterial({ color: isMask ? '#8f969e' : new THREE.Color(st.colour).multiplyScalar(.7), depthTest: false }));
        line.renderOrder = isMask ? -9 : 2 * layer + 1; panel.add(line);
        // A structure hidden under the ones drawn over it shows as its contour in its own colour, above every fill.
        if (covered.has(s.name)) {
          const edge = new THREE.Mesh(segmentTubes(new Float32Array(seg), 1.2 * w), new THREE.MeshBasicMaterial({ color: st.colour, depthTest: false }));
          edge.renderOrder = 1000 + layer; panel.add(edge);
        }
      }
    } else {
      const few = !all && s.meshes.filter(m => m.rt === 'instance').length <= 3;
      for (const m of s.meshes) {
        // A single instance is kept whole or left out, by where its middle is; a whole structure is cut with the section.
        // A structure of only a few instances here (a cell's one nucleus) is drawn as a whole structure is: present, and cut with the section.
        const c = m.rt === 'instance' && !few && centreOf(m.pos);
        const outside = c && !(shown(c) && kept(c));
        const g = meshGeometry(m), tag = o => { if (m.stream) o.userData.stream = m.stream; return o; };
        if (outside) { panel.addOutside(new THREE.Mesh(g, panel.material(st.colour, { opacity: st.opacity, clip: false }))); continue; }
        if (isMask) {
          const mat = panel.cut ? panel.material('#eceae6', { side: THREE.DoubleSide, slab: false }) : panel.material('#c9ced3', { opacity: st.opacity ?? .18, clip: false });
          // The outline lit softly: half its colour glows, so its own shading stays faint and the structures inside keep their colour against it.
          mat.emissive = new THREE.Color(panel.cut ? '#eceae6' : '#c9ced3').multiplyScalar(.5);
          const o = tag(panel.add(new THREE.Mesh(g, mat))); o.renderOrder = -1;
        } else if (m.rt === 'instance' && !few) tag(panel.add(new THREE.Mesh(g, panel.material(st.colour, { opacity: st.opacity, clip: false }))));
        else tag(panel.add(new THREE.Mesh(g, panel.material(st.colour, { opacity: st.opacity, slab: false, side: panel.cut ? THREE.DoubleSide : THREE.FrontSide }))));
      }
      // Instances are kept whole: the ones whose centre lies in the section, so a cut face does not slice through them.
      for (const inside of [true, false]) {
        const ells = s.ellipsoids.filter(e => (shown(e.c) && kept(e.c)) === inside);
        if (ells.length) (inside ? panel.add : panel.addOutside).call(panel, ellipsoidMesh(ells, panel.material(st.colour, { opacity: st.opacity, clip: false }), small ? 0 : ells.length > 3000 ? 1 : 2));
      }
      if (s.tubes.length) {
        const sets = { true: { seg: [], rad: [], caps: [] }, false: { seg: [], rad: [], caps: [] } };
        for (const t0 of s.tubes) {
          const t = smoothed(t0), ts = tubeSegments(t);
          // A tube, like a mesh, is kept whole or left out, by the point halfway along it.
          const mid = ts.length ? ts.subarray(6 * Math.floor(ts.length / 12), 6 * Math.floor(ts.length / 12) + 3) : null;
          const { seg, rad, caps } = sets[!mid || (shown(mid) && kept(mid))];
          const r = tubeRadius ?? t.radii.reduce((a, b) => a + b, 0) / Math.max(1, t.radii.length);
          for (let i = 0; i < ts.length; i += 6) {
            seg.push(...ts.subarray(i, i + 6)); rad.push(Math.max(r, panel.view.span * .0035));
          }
          // A round cap on each tip, as the tube is measured.
          for (const v of t.tips) caps.push({ c: v, r: [Math.max(r, panel.view.span * .0035), Math.max(r, panel.view.span * .0035), Math.max(r, panel.view.span * .0035)], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] });
        }
        for (const [inside, { seg, rad, caps }] of Object.entries(sets)) {
          const put = o => inside === 'true' ? panel.add(o) : panel.addOutside(o);
          if (seg.length) put(new THREE.Mesh(segmentTubes(new Float32Array(seg), rad, small ? 3 : 6), panel.material(st.colour, { opacity: st.opacity, clip: false })));
          if (caps.length) put(ellipsoidMesh(caps, panel.material(st.colour, { opacity: st.opacity, clip: false }), small ? 0 : 1));
        }
      }
    }
    // Everything drawn for this structure carries its name, so what is visible of it can be found again (Panel3D.seenAt).
    for (const o of panel.scene.children) if (!before.has(o)) o.traverse(c => { c.userData.s = s.name; });
    // Points a label for this structure may lead to: what is visible of it, thinned to a few hundred.
    const pts = pointsOf(s, 3).filter(p => behind(p));
    if (pts.length) anchors[s.name] = pts.filter((_, i) => i % Math.ceil(pts.length / 400) === 0);
  }
  return anchors;
}

/**
 * The structures of a plane that the ones drawn over them hide almost entirely, such as a fibre that is exactly its axon and its
 * myelin: each is filled on a small canvas, the structures after it in `list` are cut out of it, and what is left is counted.
 */
function coveredInPlane(list, mask, px = 384, left = .05) {
  const shapes = list.filter(s => s.name !== mask && s.outlines?.length).map(s => ({ name: s.name, loops: s.outlines.map(o => outlineLoops(o.d)) }));
  if (shapes.length < 2) return new Set();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const sh of shapes) for (const loops of sh.loops) for (const loop of loops) for (const [x, y] of loop) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  if (!(x1 >= x0)) return new Set();
  const k = px / Math.max(x1 - x0, y1 - y0, 1e-9);
  const cv = document.createElement('canvas');
  cv.width = cv.height = px + 2;
  const g = cv.getContext('2d', { willReadFrequently: true });
  // One path per outline, its holes cut by the even-odd rule.
  const fill = sh => { for (const loops of sh.loops) { const p = new Path2D();
    for (const loop of loops) { loop.forEach(([x, y], i) => p[i ? 'lineTo' : 'moveTo']((x - x0) * k + 1, (y - y0) * k + 1)); p.closePath(); }
    g.fill(p, 'evenodd'); } };
  const count = () => { const d = g.getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 127) n++; return n; };
  const out = new Set();
  shapes.forEach((sh, i) => {
    g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, cv.width, cv.height); fill(sh);
    const own = count();
    if (!own) return;
    g.globalCompositeOperation = 'destination-out';
    for (const later of shapes.slice(i + 1)) fill(later);
    if (count() < own * left) out.add(sh.name);
  });
  return out;
}

function centreOf(pos) {
  const c = [0, 0, 0], n = pos.length / 3;
  for (let i = 0; i < pos.length; i += 3) { c[0] += pos[i] / n; c[1] += pos[i + 1] / n; c[2] += pos[i + 2] / n; }
  return c;
}
export { centreOf };

const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
export { dist2 };

/**
 * A tube's centre line for drawing: each vertex between two others moved towards their middle a few times, so a line traced through
 * voxels is drawn without its staircase; tips and junctions stay where they are. Its tips, for the caps.
 */
function smoothed(t) {
  const n = t.pos.length / 3, nb = Array.from({ length: n }, () => []);
  for (let e = 0; e < t.edges.length; e += 2) { nb[t.edges[e]].push(t.edges[e + 1]); nb[t.edges[e + 1]].push(t.edges[e]); }
  let pos = Float32Array.from(t.pos);
  for (let it = 0; it < 6; it++) {
    const next = Float32Array.from(pos);
    for (let i = 0; i < n; i++) {
      if (nb[i].length !== 2) continue;
      const [a, b] = nb[i];
      for (let k = 0; k < 3; k++) next[3 * i + k] = .5 * pos[3 * i + k] + .25 * (pos[3 * a + k] + pos[3 * b + k]);
    }
    pos = next;
  }
  const tips = [];
  for (let i = 0; i < n; i++) if (nb[i].length === 1) tips.push([pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]]);
  return { ...t, pos, tips };
}

/** fn over items, at most `n` at a time, results in order. */
export async function pooled(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}
