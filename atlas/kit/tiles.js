// One level of a structure's tileset, read from its .3tz: every tile of that level, joined into one mesh whose vertices carry the
// id of their instance. A figure is drawn once at a fixed size, so it needs one level, not the streaming of a 3D Tiles renderer.
//
// A 3tz is an uncompressed ZIP (geometry/archive.py): tileset.json, then one Draco glb per tile, named <level>_<i>_<j>_<k>.glb with level 0
// the finest. tileset.json's asset.extras.level_vertices counts each level's vertices, finest first. A glb's positions are glTF's
// (x, z, -y) of the report's (x, y, z) µm, and _FEATURE_ID_0 is the instance (the `id` of the geometry row's `multires`).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

const DRACO = 'https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/libs/draco/gltf/';
let loader = null;
export const gltf = () => loader ??= new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath(DRACO));

/**
 * Bytes start..end (end exclusive) of a URL; a host that ignores Range sends it whole once. Only ranges with a start are asked for: a
 * range from the end ("bytes=-n") is not a simple request, so another origin would first be asked to allow it, and a store such as
 * dCache does not answer that. The size comes from a HEAD, whose Content-Length every origin may read.
 */
function source(url) {
  let whole = null, size = null;
  const get = async range => {
    if (whole) return { whole };
    const r = await fetch(url, { headers: { Range: range } });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    const buffer = await r.arrayBuffer();
    if (r.status === 206) return { buffer };
    whole = buffer; return { whole };
  };
  const sizeOf = async () => {
    if (size == null) {
      const r = await fetch(url, { method: 'HEAD' });
      if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
      size = Number(r.headers.get('Content-Length'));
    }
    return size;
  };
  return {
    async tail(n) {
      const total = await sizeOf();
      if (!(total > 0)) { const g = await get('bytes=0-'); const all = g.whole ?? g.buffer; return { buffer: all.slice(Math.max(0, all.byteLength - n)), size: all.byteLength }; }
      const start = Math.max(0, total - n), g = await get(`bytes=${start}-${total - 1}`);
      return g.whole ? { buffer: g.whole.slice(start), size: g.whole.byteLength } : { buffer: g.buffer, size: total };
    },
    async read(a, b) { const g = await get(`bytes=${a}-${b - 1}`); return g.whole ? g.whole.slice(a, b) : g.buffer; },
  };
}

/** The archive's central directory: path to { offset of the local header, size }. */
async function directory(src) {
  const tail = await src.tail(65536), dv = new DataView(tail.buffer);
  let at = -1;
  for (let i = dv.byteLength - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { at = i; break; }
  if (at < 0) throw new Error('not a 3tz: no end of the ZIP directory');
  const count = dv.getUint16(at + 10, true), size = dv.getUint32(at + 12, true), offset = dv.getUint32(at + 16, true);
  const first = tail.size - tail.buffer.byteLength;
  const buf = offset >= first ? tail.buffer.slice(offset - first, offset - first + size) : await src.read(offset, offset + size);
  const d = new DataView(buf), bytes = new Uint8Array(buf), text = new TextDecoder(), files = new Map();
  for (let n = 0, p = 0; n < count; n++) {
    const nl = d.getUint16(p + 28, true), xl = d.getUint16(p + 30, true), cl = d.getUint16(p + 32, true);
    files.set(text.decode(bytes.subarray(p + 46, p + 46 + nl)), { offset: d.getUint32(p + 42, true), size: d.getUint32(p + 20, true) });
    p += 46 + nl + xl + cl;
  }
  return files;
}

/** One file of the archive: its local header says how far its bytes start. */
async function file(src, files, name) {
  const e = files.get(name);
  if (!e) return null;
  const head = 30 + new TextEncoder().encode(name).length + 64;
  const buf = await src.read(e.offset, e.offset + head + e.size), dv = new DataView(buf);
  const start = 30 + dv.getUint16(26, true) + dv.getUint16(28, true);
  return start + e.size <= buf.byteLength ? buf.slice(start, start + e.size) : src.read(e.offset + start, e.offset + start + e.size);
}

/** A reader of the archive at `url`: read(name) gives that file's bytes, or null when the archive has no such file. */
const archives = new Map();
export function archive(url) {
  if (!archives.has(url)) {
    const src = source(url), files = directory(src);
    archives.set(url, async name => file(src, await files, name));
  }
  return archives.get(url);
}

const cache = new Map();

/**
 * The finest level of the tileset at `url` with at most `budget` vertices (the coarsest when none is that small):
 * { pos: xyz µm, idx, ids: the instance of each vertex, level, vertices }.
 */
export function tilesetLevel(url, budget = 400000) {
  const key = url + '|' + budget;
  if (!cache.has(key)) cache.set(key, read(url, budget));
  return cache.get(key);
}

async function read(url, budget) {
  const src = source(url), files = await directory(src);
  const described = JSON.parse(new TextDecoder().decode(await file(src, files, 'tileset.json')));
  const counts = described.asset?.extras?.level_vertices || [];
  const tiles = [...files.keys()].map(n => /^(\d+)_-?\d+_-?\d+_-?\d+\.glb$/.exec(n)).filter(Boolean);
  const levels = [...new Set(tiles.map(m => +m[1]))].sort((a, b) => a - b);
  const level = levels.find(l => (counts[l] ?? Infinity) <= budget) ?? levels.at(-1);
  const names = tiles.filter(m => +m[1] === level).map(m => m[0]);
  const parts = await Promise.all(names.map(async n => {
    const g = await gltf().parseAsync(await file(src, files, n), '');
    const out = [];
    g.scene.traverse(o => { if (o.isMesh) out.push(o.geometry); });
    return out;
  }));
  const geos = parts.flat();
  const nV = geos.reduce((s, g) => s + g.attributes.position.count, 0), nI = geos.reduce((s, g) => s + (g.index?.count ?? 0), 0);
  const pos = new Float32Array(nV * 3), ids = new Float32Array(nV), idx = new Uint32Array(nI);
  let v = 0, i = 0;
  for (const g of geos) {
    const p = g.attributes.position, f = g.attributes._feature_id_0;
    for (let k = 0; k < p.count; k++) {
      // glTF (x, y, z) is the report's (x, z, -y).
      pos[3 * (v + k)] = p.getX(k); pos[3 * (v + k) + 1] = -p.getZ(k); pos[3 * (v + k) + 2] = p.getY(k);
      ids[v + k] = f ? f.getX(k) : 0;
    }
    const ix = g.index.array;
    for (let k = 0; k < ix.length; k++) idx[i + k] = ix[k] + v;
    v += p.count; i += ix.length; g.dispose();
  }
  return { pos, idx, ids, level, vertices: nV };
}

/** A mesh of a level, each vertex coloured by `colourOf(id)` (a THREE.Color, or null to leave the instance out). */
export function levelMesh(L, colourOf, material) {
  const keep = new Uint8Array(L.ids.length), col = new Float32Array(L.ids.length * 3), known = new Map();
  for (let k = 0; k < L.ids.length; k++) {
    const id = L.ids[k];
    let c = known.get(id);
    if (c === undefined) { c = colourOf(id); known.set(id, c); }
    if (c) { keep[k] = 1; col[3 * k] = c.r; col[3 * k + 1] = c.g; col[3 * k + 2] = c.b; }
  }
  const tri = [];
  for (let t = 0; t < L.idx.length; t += 3) if (keep[L.idx[t]] && keep[L.idx[t + 1]] && keep[L.idx[t + 2]]) tri.push(L.idx[t], L.idx[t + 1], L.idx[t + 2]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(L.pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(tri);
  g.computeVertexNormals();
  material.vertexColors = true;
  return new THREE.Mesh(g, material);
}
