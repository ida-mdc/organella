// The shapes a report's geometry files hold, as three.js geometry.
//
// A payload blob (geometry/payloads.py) is
//   [uint32 nV][uint32 nI][float32x3 min_xyz][float32x3 scale_xyz][uint16 x nV*3 quantised xyz][indices]
// with indices uint16 when nV < 65536, else uint32. Positions are µm, (x, y, z).
// surface_kind says how a row's surface is stored: mesh (triangles), ellipsoid (15 float32: centre, radii, axes),
// tube (a skeleton payload followed by one float32 radius per vertex). 2D reports carry an outline (segments) instead.
import * as THREE from 'three';

export function decode(bytes, perIndex = 3) {
  if (!bytes || bytes.byteLength < 32) return null;
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const [nV, nI] = new Uint32Array(buf, 0, 2);
  if (!nV || !nI) return null;
  const p = new Float32Array(buf, 8, 6), q = new Uint16Array(buf, 32, nV * 3);
  const pos = new Float32Array(nV * 3);
  for (let i = 0; i < nV; i++)
    for (let k = 0; k < 3; k++) pos[3 * i + k] = p[k] + q[3 * i + k] / 65535 * p[3 + k];
  const raw = buf.slice(32 + nV * 6);
  const idx = (nV < 65536 ? new Uint16Array(raw) : new Uint32Array(raw)).subarray(0, nI * perIndex);
  return { pos, idx: Uint32Array.from(idx), end: 32 + nV * 6 + nI * perIndex * (nV < 65536 ? 2 : 4) };
}

/** centre (3), radii (3), axes (3x3, one row per radius); null for a collapsed one. */
export function ellipsoid(bytes) {
  if (!bytes || bytes.byteLength < 60) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const f = Array.from({ length: 15 }, (_, i) => dv.getFloat32(4 * i, true));
  if (!f.every(Number.isFinite) || !(Math.min(f[3], f[4], f[5]) > 0)) return null;
  // A collapsed fit (one radius near zero, another huge) is not drawn: the writer bounds the stretch the same way.
  if (Math.max(f[3], f[4], f[5]) / Math.cbrt(f[3] * f[4] * f[5]) > 100) return null;
  // A fit with one radius under a hundredth of another is a flat instance whose volume stretched the others.
  if (Math.min(f[3], f[4], f[5]) < Math.max(f[3], f[4], f[5]) / 100) return null;
  return { c: f.slice(0, 3), r: f.slice(3, 6), axes: [f.slice(6, 9), f.slice(9, 12), f.slice(12, 15)] };
}

/** A tube's centre line: vertices, edge pairs, and a radius per vertex. */
export function tube(bytes) {
  const line = decode(bytes, 2);
  if (!line) return null;
  const nV = line.pos.length / 3, dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const off = bytes.byteLength - nV * 4;
  const radii = new Float32Array(nV);
  for (let i = 0; i < nV; i++) radii[i] = off >= 0 ? dv.getFloat32(off + 4 * i, true) : 0;
  return { pos: line.pos, edges: line.idx, radii };
}

export function meshGeometry(d) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
  g.setIndex(new THREE.BufferAttribute(d.idx, 1));
  g.computeVertexNormals();
  return g;
}

/** Ellipsoids as one instanced sphere: every instance is the unit sphere scaled by its radii and turned onto its axes. */
export function ellipsoidMesh(list, material, detail = 1) {
  const m = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, detail), material, list.length);
  const mat = new THREE.Matrix4();
  list.forEach((e, i) => {
    let [a, b, c] = e.axes;
    // Axes that make a mirror image would turn the sphere inside out: one is flipped, which leaves the shape as it is.
    const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    if (det < 0) c = c.map(v => -v);
    mat.set(a[0] * e.r[0], b[0] * e.r[1], c[0] * e.r[2], e.c[0],
            a[1] * e.r[0], b[1] * e.r[1], c[1] * e.r[2], e.c[1],
            a[2] * e.r[0], b[2] * e.r[1], c[2] * e.r[2], e.c[2],
            0, 0, 0, 1);
    m.setMatrixAt(i, mat);
  });
  m.instanceMatrix.needsUpdate = true;
  return m;
}

/** Segments (pairs of xyz) as one mesh of thin round tubes, six sides each with normals straight out from the line, so they shade
 *  as round: WebGL lines are one pixel wide whatever is asked. */
export function segmentTubes(seg, r, sides = 6) {
  const n = seg.length / 6, per = 2 * sides, pos = new Float32Array(n * per * 3), nor = new Float32Array(n * per * 3), idx = new Uint32Array(n * sides * 6);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), t = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3();
  const zAxis = new THREE.Vector3(0, 0, 1), xAxis = new THREE.Vector3(1, 0, 0);
  const rr = typeof r === 'number' ? () => r : i => r[i];
  const ring = Array.from({ length: sides }, (_, k) => [Math.cos(2 * Math.PI * k / sides), Math.sin(2 * Math.PI * k / sides)]);
  for (let i = 0; i < n; i++) {
    a.fromArray(seg, 6 * i); b.fromArray(seg, 6 * i + 3);
    t.subVectors(b, a).normalize();
    u.crossVectors(t, Math.abs(t.z) < .9 ? zAxis : xAxis).normalize();
    v.crossVectors(t, u).normalize();
    const R = rr(i);
    ring.forEach(([p, q], k) => {
      const nx = u.x * p + v.x * q, ny = u.y * p + v.y * q, nz = u.z * p + v.z * q;
      for (const [end, o] of [[a, 0], [b, sides]]) {
        const j = 3 * (per * i + k + o);
        pos[j] = end.x + nx * R; pos[j + 1] = end.y + ny * R; pos[j + 2] = end.z + nz * R;
        nor[j] = nx; nor[j + 1] = ny; nor[j + 2] = nz;
      }
    });
    for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides, base = per * i;
      // Wound so each face looks outwards: the ring runs anticlockwise about the segment's direction.
      idx.set([base + k, base + k1, base + sides + k, base + sides + k, base + k1, base + sides + k1], sides * 6 * i + 6 * k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

/** A tube's skeleton as segments (xyz pairs). */
export function tubeSegments(t) {
  const out = new Float32Array(t.edges.length * 3);
  for (let e = 0; e < t.edges.length; e++) out.set(t.pos.subarray(3 * t.edges[e], 3 * t.edges[e] + 3), 3 * e);
  return out;
}

/** Closed loops out of an outline's segments, for filling a 2D shape. */
export function outlineLoops(d) {
  const next = new Map();
  for (let e = 0; e < d.idx.length; e += 2) {
    const a = d.idx[e], b = d.idx[e + 1];
    (next.get(a) || next.set(a, []).get(a)).push(b);
    (next.get(b) || next.set(b, []).get(b)).push(a);
  }
  const seen = new Set(), loops = [];
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [start]; seen.add(start);
    let prev = -1, cur = start;
    for (;;) {
      const nb = (next.get(cur) || []).find(n => n !== prev && !seen.has(n));
      if (nb === undefined) break;
      loop.push(nb); seen.add(nb); prev = cur; cur = nb;
    }
    if (loop.length > 2) loops.push(loop.map(i => [d.pos[3 * i], d.pos[3 * i + 1], d.pos[3 * i + 2]]));
  }
  return loops;
}

/** A 2D shape filled from its outline loops, lying in the plane z of its first point. Holes are filled over. */
const inside = (p, loop) => {
  let c = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i], [xj, yj] = loop[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const loopArea = loop => { let a = 0; for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) a += (loop[j][0] - loop[i][0]) * (loop[j][1] + loop[i][1]); return Math.abs(a / 2); };
// For each loop, the loops around it: a loop inside an odd number of others is a hole in the innermost of them.
const enclosing = loops => loops.map((loop, i) => loops.map((o, k) => k !== i && loopArea(o) > loopArea(loop) && inside(loop[0], o) ? k : -1).filter(k => k >= 0));

/** The area an outline fills: its outer edges less its holes. */
export function outlineArea(d) {
  const loops = outlineLoops(d), parents = enclosing(loops);
  return loops.reduce((a, loop, i) => a + (parents[i].length % 2 ? -1 : 1) * loopArea(loop), 0);
}

export function outlineFill(d) {
  const loops = outlineLoops(d);
  const parents = enclosing(loops), area = loopArea;
  const shapes = new Map();
  loops.forEach((loop, i) => {
    if (parents[i].length % 2) return;
    shapes.set(i, new THREE.Shape(loop.map(p => new THREE.Vector2(p[0], p[1]))));
  });
  loops.forEach((loop, i) => {
    if (!(parents[i].length % 2)) return;
    const host = parents[i].reduce((b, k) => area(loops[k]) < area(loops[b]) ? k : b);
    shapes.get(host)?.holes.push(new THREE.Path(loop.map(p => new THREE.Vector2(p[0], p[1]))));
  });
  const geos = [...shapes.entries()].map(([i, shape]) => {
    const g = new THREE.ShapeGeometry(shape);
    g.translate(0, 0, loops[i][0][2]);
    return g;
  });
  return { geos, loops };
}

/** Principal axes of a point cloud: centre, axes (longest first), and the spread along each. */
export function principal(pos) {
  const n = pos.length / 3, c = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k] += pos[3 * i + k] / n;
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < n; i++) {
    const d = [pos[3 * i] - c[0], pos[3 * i + 1] - c[1], pos[3 * i + 2] - c[2]];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a][b] += d[a] * d[b] / n;
  }
  // Jacobi rotations: a 3x3 symmetric matrix settles in a few sweeps.
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], A = C.map(r => r.slice());
  for (let sweep = 0; sweep < 12; sweep++) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(A[p][q]) < 1e-14) continue;
      const th = .5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]), cs = Math.cos(th), sn = Math.sin(th);
      for (let k = 0; k < 3; k++) { const x = A[k][p], y = A[k][q]; A[k][p] = cs * x - sn * y; A[k][q] = sn * x + cs * y; }
      for (let k = 0; k < 3; k++) { const x = A[p][k], y = A[q][k]; A[p][k] = cs * x - sn * y; A[q][k] = sn * x + cs * y; }
      for (let k = 0; k < 3; k++) { const x = V[k][p], y = V[k][q]; V[k][p] = cs * x - sn * y; V[k][q] = sn * x + cs * y; }
    }
  }
  const order = [0, 1, 2].sort((a, b) => A[b][b] - A[a][a]);
  return { centre: c, axes: order.map(j => [V[0][j], V[1][j], V[2][j]]), spread: order.map(j => Math.sqrt(Math.max(0, A[j][j]))) };
}
