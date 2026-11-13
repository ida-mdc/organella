// Levels of detail through the library 3d-tiles-renderer (three.js), in place of choosing fragments ourselves.
//
// A mesh that has levels is one tileset: its fragments are the tiles, a fragment's children are the fragments of the next finer
// level inside its cell, and the library picks, loads, caches and drops them by how large each one's error looks on screen. The
// tileset is made here from the manifest the geometry row holds, and a tile's bytes are the fragment's byte range, inflated and
// wrapped as a glb (a plugin answers the library's fetch with them). Each mesh has a renderer and a group of its own, so the
// explode is the group's position, and its colour is its material's: moving or colouring an instance touches nothing else.
//
// On with `?tiles=1` while it is tried beside the code in multires.js.

var TILES_ON = typeof location !== 'undefined' && /[?&]tiles=1(&|$)/.test(location.search);
// How wide the error of a tile may look on screen before the next finer one is wanted.
var TILES_ERROR_PX = 1.5;
// An instance smaller than this on screen (its bounding sphere, in CSS pixels across) stays as the coarse copy in the merged buffer.
var TILES_MIN_PX = 24;

var _tilesLibrary = null;
var _tiles = { stage: null, entries: new Map(), base: null, generation: 0, redraw: 0 };

/** The library, loaded once and only when a mesh with levels is about to be drawn. */
function tilesLibrary() {
  if (!_tilesLibrary) {
    _tilesLibrary = import('3d-tiles-renderer/three').catch(function(error) { _tilesLibrary = null; throw error; });
  }
  return _tilesLibrary;
}

/** The manifest of a mesh as a 3D Tiles tileset (an object, not text). Every mesh of a scene shares `base`, the error of the finest level, doubling per level. */
function tilesetOf(levels, base) {
  var nodes = new Map(), roots = [], lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  levels.levels.forEach(function(level, l) {
    level.fragments.forEach(function(f) {
      var min = [0, 1, 2].map(function(a){ return level.origin[a] + f.ijk[a] * level.cell[a]; });
      var half = level.cell.map(function(c){ return c / 2 * 1.01; });
      var mid = [0, 1, 2].map(function(a){ return min[a] + level.cell[a] / 2; });
      for (var a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], min[a]); hi[a] = Math.max(hi[a], min[a] + level.cell[a]); }
      nodes.set(l + ':' + f.ijk.join(','), {
        boundingVolume: { box: [mid[0], mid[1], mid[2], half[0], 0, 0, 0, half[1], 0, 0, 0, half[2]] },
        geometricError: base * Math.pow(2, l), refine: 'REPLACE', content: { uri: 'f' + f.off + '_' + f.size + '.glb' },
        children: [], level: l, ijk: f.ijk
      });
    });
  });
  // A cell is held by the cell of the next level up that has its index halved on every axis; one a coarser level lost has no parent.
  nodes.forEach(function(tile) {
    var up = nodes.get((tile.level + 1) + ':' + tile.ijk.map(function(v){ return v >> 1; }).join(','));
    (up ? up.children : roots).push(tile);
  });
  var mid = [0, 1, 2].map(function(a){ return (lo[a] + hi[a]) / 2; }), half = [0, 1, 2].map(function(a){ return (hi[a] - lo[a]) / 2; });
  // The top has no content, so it must always split: with a small error it would count as fine enough and draw nothing.
  var json = { asset: { version: '1.0' }, geometricError: 1e9, root: { geometricError: 1e9, refine: 'REPLACE', children: roots,
    boundingVolume: { box: [mid[0], mid[1], mid[2], half[0], 0, 0, 0, half[1], 0, 0, 0, half[2]] } } };
  return { json: json, centre: mid, radius: Math.sqrt(half[0] * half[0] + half[1] * half[1] + half[2] * half[2]) };
}

/**
 * A fragment's inflated payload as a glb. glTF is Y-up and the library turns it to Z-up, (x, y, z) becoming (x, -z, y), so
 * the vertices are written as (x, z, -y) and come out where they are.
 */
function glbOfPayload(raw) {
  var g = decodePayload(raw, 3);
  if (!g) throw new Error('empty fragment');
  var n = g.positions.length / 3, normals = vertexNormals(g.positions, g.indices);
  var positions = new Float32Array(n * 3), turned = new Float32Array(n * 3);
  var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (var i = 0; i < n; i++) {
    var p = [g.positions[3 * i], g.positions[3 * i + 2], -g.positions[3 * i + 1]];
    for (var a = 0; a < 3; a++) { positions[3 * i + a] = p[a]; min[a] = Math.min(min[a], p[a]); max[a] = Math.max(max[a], p[a]); }
    turned[3 * i] = normals[3 * i]; turned[3 * i + 1] = normals[3 * i + 2]; turned[3 * i + 2] = -normals[3 * i + 1];
  }
  var indices = Uint32Array.from(g.indices);
  var body = new Uint8Array(positions.byteLength + turned.byteLength + indices.byteLength);
  body.set(new Uint8Array(positions.buffer), 0);
  body.set(new Uint8Array(turned.buffer), positions.byteLength);
  body.set(new Uint8Array(indices.buffer), positions.byteLength + turned.byteLength);
  var doc = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, mode: 4 }] }],
    buffers: [{ byteLength: body.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength, target: 34962 },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: turned.byteLength, target: 34962 },
      { buffer: 0, byteOffset: positions.byteLength + turned.byteLength, byteLength: indices.byteLength, target: 34963 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: n, type: 'VEC3', min: min, max: max },
      { bufferView: 1, componentType: 5126, count: n, type: 'VEC3' },
      { bufferView: 2, componentType: 5125, count: indices.length, type: 'SCALAR' }]
  };
  var json = new TextEncoder().encode(JSON.stringify(doc)), jsonPad = (4 - json.length % 4) % 4, bodyPad = (4 - body.length % 4) % 4;
  var total = 12 + 8 + json.length + jsonPad + 8 + body.length + bodyPad;
  var out = new Uint8Array(total), view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, total, true);
  view.setUint32(12, json.length + jsonPad, true); view.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20); out.fill(0x20, 20 + json.length, 20 + json.length + jsonPad);
  var at = 20 + json.length + jsonPad;
  view.setUint32(at, body.length + bodyPad, true); view.setUint32(at + 4, 0x004e4942, true);
  out.set(body, at + 8);
  return out.buffer;
}

/** Answers the library's fetches for one mesh: its tileset is the one made from its manifest, and a tile is a byte range of its file. */
function tilesPlugin(entry) {
  return {
    name: 'ORGANELLA_FRAGMENTS',
    fetchData: function(url) {
      if (/tileset\.json$/.test(url)) return Promise.resolve(entry.json);
      var m = /f(\d+)_(\d+)\.glb$/.exec(url);
      if (!m) return null;
      return entry.source.read(+m[1], +m[2]).then(inflateRaw).then(glbOfPayload);
    }
  };
}

/** Empty the coarse copy of the mesh in the merged buffer, which the tiles now draw; put it back with tilesShowCoarse. */
function tilesHideCoarse(entry) {
  if (entry.saved || !entry.mesh) return;
  var index = entry.mesh.geometry.index, range = entry.range;
  entry.saved = index.array.slice(range.start, range.start + range.count);
  index.array.fill(0, range.start, range.start + range.count);        // degenerate triangles: nothing drawn
  index.needsUpdate = true;
}

function tilesShowCoarse(entry) {
  if (!entry.saved || !entry.mesh) { entry.saved = null; return; }
  entry.mesh.geometry.index.array.set(entry.saved, entry.range.start);
  entry.mesh.geometry.index.needsUpdate = true;
  entry.saved = null;
}

function tilesDispose(entry) {
  tilesShowCoarse(entry);
  entry.stage.scene.remove(entry.tiles.group);
  entry.tiles.dispose();
  entry.material.dispose();
}

/** The stage was cleared: the merged meshes the entries hold are gone, and each one is attached again by what paints next. */
function tilesReset(stage) {
  _tiles.generation++;
  _tiles.entries.forEach(function(entry) {
    entry.saved = null;
    entry.mesh = null;
    entry.attached = false;
    entry.tiles.group.visible = false;
  });
  if (stage && !stage.renderer.domElement.isConnected) {
    _tiles.entries.forEach(tilesDispose);
    _tiles.entries.clear();
    stage.beforeRender = null;
  }
}

/** Draw the mesh's tiles instead of its coarse copy once they come; same arguments as multiresAttach. */
function tilesAttach(ctx, stage, items, mesh) {
  var ranges = mesh.geometry.userData.ranges || [], wanted = [];
  items.forEach(function(item, i) { if (item.levels && ranges[i]) wanted.push({ item: item, range: ranges[i] }); });
  if (!wanted.length) return;
  var source = fragmentSourceOf(ctx.current, wanted[0].item.levels.file);
  if (!source) return;
  var generation = _tiles.generation, objectId = ctx.current.id;
  tilesLibrary().then(function(library) {
    if (generation !== _tiles.generation) return;            // painted again while the library loaded
    if (_tiles.stage !== stage) { _tiles.entries.forEach(tilesDispose); _tiles.entries.clear(); _tiles.stage = stage; _tiles.base = null; }
    _tiles.entries.forEach(function(entry, key) { if (entry.objectId !== objectId) { tilesDispose(entry); _tiles.entries.delete(key); } });
    // Every mesh of the scene shares one base error, so the same level is wanted at the same distance whichever mesh it is.
    if (_tiles.base === null) {
      _tiles.base = Math.min.apply(null, wanted.map(function(w){ return w.item.levels.levels[0].error; }));
    }
    stage.beforeRender = tilesUpdate;
    wanted.forEach(function(w) {
      var key = objectId + '|' + w.item.key, entry = _tiles.entries.get(key);
      if (!entry) {
        entry = { key: key, objectId: objectId, stage: stage, source: source, ready: false, saved: null };
        var made = tilesetOf(w.item.levels, _tiles.base);
        entry.json = made.json; entry.centre = made.centre; entry.radius = made.radius;
        entry.material = mesh.material.clone();
        entry.tiles = new library.TilesRenderer(new URL('tiles/' + encodeURIComponent(key) + '/tileset.json', location.href).href);
        entry.tiles.registerPlugin(tilesPlugin(entry));
        entry.tiles.errorTarget = TILES_ERROR_PX;
        entry.tiles.setCamera(stage.camera);
        entry.tiles.addEventListener('load-model', function(event) { tilesModel(entry, event.scene); });
        entry.tiles.addEventListener('needs-update', tilesRedraw);
        entry.tiles.addEventListener('load-error', function(event) { console.warn('a mesh tile would not load:', event.url, event.error); });
        stage.scene.add(entry.tiles.group);
        _tiles.entries.set(key, entry);
      }
      entry.attached = true;
      entry.mesh = mesh;
      entry.range = w.range;
      // What the merged mesh was given at this paint: its material's looks, the instance's colour, the explode as the group's place.
      var rgb = w.item.rgb, offset = w.item.offset || [0, 0, 0];
      entry.material.copy(mesh.material);
      entry.material.vertexColors = false;
      // The colour is already linear, as a vertex colour is; setRGB would take it for sRGB and wash it out.
      entry.material.color.setRGB(rgb[0], rgb[1], rgb[2], stage.THREE.LinearSRGBColorSpace);
      entry.tiles.group.position.set(offset[0], offset[1], offset[2]);
      entry.tiles.group.visible = true;
      entry.tiles.group.updateMatrixWorld(true);
      if (entry.ready) tilesHideCoarse(entry);
    });
    tilesRedraw();
  });
}

/** A tile arrived: it takes the mesh's material, and the first one covers the coarse copy, which is then emptied. */
function tilesModel(entry, scene) {
  scene.traverse(function(child) {
    if (!child.isMesh) return;
    child.material = entry.material;
    if (entry.mesh) { child.castShadow = entry.mesh.castShadow; child.receiveShadow = entry.mesh.receiveShadow; }
  });
  entry.ready = true;
  tilesHideCoarse(entry);
}

/** Before every frame: each mesh big enough on screen looks at the camera again; the others stay as their coarse copy. */
function tilesUpdate() {
  var stage = _tiles.stage;
  if (!stage) return;
  var THREE = stage.THREE, camera = stage.camera, posed = stage.hasPose && stage.hasPose();
  camera.updateMatrixWorld();
  var frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  var focalPx = (stage.renderer.domElement.clientHeight || 1) / (2 * Math.tan(camera.fov * Math.PI / 360));
  var sphere = new THREE.Sphere();
  _tiles.entries.forEach(function(entry) {
    if (!entry.attached) return;
    var offset = entry.tiles.group.position;
    sphere.center.set(entry.centre[0] + offset.x, entry.centre[1] + offset.y, entry.centre[2] + offset.z);
    sphere.radius = entry.radius;
    var px = entry.radius * focalPx / Math.max(camera.position.distanceTo(sphere.center), 1e-9);
    var on = !posed && px >= TILES_MIN_PX && frustum.intersectsSphere(sphere);
    entry.tiles.group.visible = on;
    if (!on) { tilesShowCoarse(entry); return; }
    entry.tiles.setResolutionFromRenderer(camera, stage.renderer);
    entry.tiles.update();
    if (entry.ready) tilesHideCoarse(entry);
  });
}

/** Something the library loaded or dropped changed what is drawn: one more frame, however many say so at once. */
function tilesRedraw() {
  if (_tiles.redraw) return;
  _tiles.redraw = requestAnimationFrame(function() {
    _tiles.redraw = 0;
    var stage = _tiles.stage;
    if (stage && stage.renderer.domElement.isConnected) stage.draw();
  });
}

// Which of the two ways of drawing the big meshes is in use, said in the corner, since the two look alike.
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('DOMContentLoaded', function() {
    var note = document.createElement('div');
    note.textContent = TILES_ON ? '3D: 3d-tiles-renderer' : '3D: classic fragments (add ?tiles=1 for 3d-tiles-renderer)';
    note.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:9999;font:11px system-ui;color:#6a727c;background:rgba(255,255,255,.85);'
      + 'border:1px solid #d3cfc2;border-radius:9px;padding:1px 8px;pointer-events:none';
    document.body.appendChild(note);
  });
}
