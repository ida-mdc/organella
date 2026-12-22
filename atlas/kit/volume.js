// A file of many objects drawn whole, every object where it lies in the file's volume. From the file's own geometry where the run wrote
// one (each object's outline, already in place), or else put together from each object's own outline, moved by where its input starts in
// the volume (object_offset_*): the case of cells cut out of one volume and measured one by one.
import * as THREE from 'three';
import { decode, outlineFill } from './geometry.js';
import { tilesetLevel, levelMesh } from './tiles.js';
import { pooled } from './cell.js';

/**
 * { pts, add(panel, colourOf, { span, faint }) } for file f, or null without geometry. `pts` frame the drawing; `add` puts every object in
 * the panel in the colour colourOf(object id) gives (a THREE.Color; null leaves the object out), see-through where faint(object id) holds.
 * `budget` is the vertices to read in all.
 */
export async function volumeDrawing(R, f, budget = 400000) {
  const geo = await R.fileGeometry(f);
  if (geo?.tileset) {
    const L = await tilesetLevel(geo.tileset, budget);
    return { pts: sample(L.pos, 23), add: (p, colourOf, { faint = () => false } = {}) => {
      const of = i => geo.objectOf.get(i);
      p.add(levelMesh(L, i => faint(of(i)) ? null : colourOf(of(i)), material()));
      if ([...geo.objectOf.values()].some(faint)) p.add(levelMesh(L, i => faint(of(i)) ? colourOf(of(i)) : null, material(true)));
    } };
  }
  if (geo?.outlines) {
    const outs = geo.outlines.map(o => ({ object: o.object, d: decode(o.bytes, 2) })).filter(o => o.d);
    return { pts: outs.flatMap(o => sample(o.d.pos, 3)), add: (p, colourOf, { span = 1, faint = () => false } = {}) => addOutlines(p, outs, colourOf, span, faint) };
  }
  if (!R.mask || R.dims !== 3) return null;
  // Each object's own outline, at a share of the budget, moved into the volume.
  const parts = (await pooled(f.objects, 8, async o => {
    const cg = await R.coarseGeometry(o.object_id, { structures: [R.mask] });
    const t = cg?.tilesets.find(x => x.s === R.mask);
    if (!t) return null;
    const L = await tilesetLevel(t.url, budget / f.objects.length);
    const [dx, dy, dz] = o.offset;
    const pos = new Float32Array(L.pos.length);
    for (let k = 0; k < pos.length; k += 3) { pos[k] = L.pos[k] + dx; pos[k + 1] = L.pos[k + 1] + dy; pos[k + 2] = L.pos[k + 2] + dz; }
    return { id: o.object_id, L: { ...L, pos } };
  })).filter(Boolean);
  if (!parts.length) return null;
  return {
    pts: parts.flatMap(x => sample(x.L.pos, 11)),
    add: (p, colourOf, { faint = () => false } = {}) => { for (const x of parts) { const c = colourOf(x.id); if (c) p.add(levelMesh(x.L, () => c, material(faint(x.id)))); } },
  };
}

/** The surface material; see-through drawn after the solid ones, and hiding nothing behind it. */
const material = (seeThrough = false) => new THREE.MeshStandardMaterial({ roughness: .8, metalness: 0, side: THREE.DoubleSide,
  ...(seeThrough ? { transparent: true, opacity: .28, depthWrite: false } : {}) });

/** Every k-th vertex of a position array, as points. */
function sample(pos, k) {
  const out = [];
  for (let i = 0; i < pos.length; i += 3 * k) out.push([pos[i], pos[i + 1], pos[i + 2]]);
  return out;
}

/** 2D outlines filled in their colour, with a pale line along each so touching objects stay apart. */
function addOutlines(p, outs, colourOf, span, faint) {
  for (const o of outs) {
    const c = colourOf(o.object); if (!c) continue;
    const { geos, loops } = outlineFill(o.d);
    const see = faint(o.object) ? { transparent: true, opacity: .3 } : {};
    for (const g of geos) p.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide, depthTest: false, ...see })));
    const seg = [];
    for (const loop of loops) for (let j = 0; j < loop.length; j++) seg.push(...loop[j], ...loop[(j + 1) % loop.length]);
    const line = new THREE.Mesh(edges(seg, span), new THREE.MeshBasicMaterial({ color: '#fbfaf7', depthTest: false }));
    line.renderOrder = 5; p.add(line);
  }
}

/** Segments (x0, y0, z0, x1, y1, z1 each) as thin quads in the image plane, their width a share of the drawing's span. */
function edges(seg, span) {
  const n = seg.length / 6, w = span * .004, pos = new Float32Array(n * 12), idx = [];
  for (let i = 0; i < n; i++) {
    const [ax, ay, az, bx, by] = seg.slice(6 * i, 6 * i + 5), dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy) || 1, nx = -dy / l * w, ny = dx / l * w;
    pos.set([ax + nx, ay + ny, az, ax - nx, ay - ny, az, bx + nx, by + ny, az, bx - nx, by - ny, az], 12 * i);
    idx.push(4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 1, 4 * i + 3, 4 * i + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(idx);
  return g;
}
