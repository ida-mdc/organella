// Levels of detail through the library 3d-tiles-renderer (three.js).
//
// A mesh with levels is a 3D Tiles tileset on disk (tiles/<mesh>/tileset.json and a Draco glb per tile, written by the
// geometry step), and the library picks, loads, caches and drops its tiles by how large each one's error looks on screen.
// Each mesh has a renderer and a group of its own, so the explode is the group's position, and its colour is its
// material's: moving or colouring an instance touches nothing else.

// How wide the error of a tile may look on screen before the next finer one is wanted.
var TILES_ERROR_PX = 1.5;
// An instance smaller than this on screen (its bounding sphere, in CSS pixels across) stays as the coarse copy in the merged buffer.
var TILES_MIN_PX = 24;
var DRACO_DECODERS = 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/';

var _tilesLibrary = null;
var _tilesLoader = null;
var _tiles = { stage: null, entries: new Map(), generation: 0, redraw: 0 };

/** The library, loaded once and only when a mesh with levels is about to be drawn. */
function tilesLibrary() {
  if (!_tilesLibrary) {
    _tilesLibrary = import('3d-tiles-renderer/three').catch(function(error) { _tilesLibrary = null; throw error; });
  }
  return _tilesLibrary;
}

/** The glTF loader that reads a tile: Draco-compressed, as the tiles are written. Shared by every mesh. */
function tilesGltfLoader() {
  if (!_tilesLoader) {
    _tilesLoader = Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/loaders/DRACOLoader.js')]).then(function(m) {
      var draco = new m[1].DRACOLoader().setDecoderPath(DRACO_DECODERS);
      return new m[0].GLTFLoader().setDRACOLoader(draco);
    });
  }
  return _tilesLoader;
}

/** The `multires` cell of a geometry row, parsed: where the mesh's tileset is and its bounding sphere; null for a mesh without levels. */
function levelsOf(bytes) {
  if (!bytes || !bytes.length) return null;
  try {
    var made = JSON.parse(new TextDecoder().decode(bytes));
    return made && made.tileset ? made : null;
  } catch (error) {
    return null;
  }
}

/** The bytes of a file beside an object's geometry, by its path from there: from the URL it is served at, or from the dropped File. */
function tileBytes(meshes, path) {
  if (meshes.files) {
    var file = meshes.files[path];
    return file ? file.arrayBuffer() : Promise.reject(new Error('no ' + path + ' in the dropped folder'));
  }
  return fetch(meshes.url + path).then(function(response) {
    if (!response.ok) throw new Error(path + ': HTTP ' + response.status);
    return response.arrayBuffer();
  });
}

/** What the library fetches for a mesh whose folder was dropped on the page: no URL serves it, so its tiles are read from their Files. */
function droppedFilesPlugin(meshes, prefix) {
  return { name: 'ORGANELLA_DROPPED_FILES', fetchData: function(url) {
    return url.indexOf(prefix) === 0 ? tileBytes(meshes, decodeURIComponent(url.slice(prefix.length))).then(function(buffer) {
      return new Response(buffer);
    }) : null;
  } };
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

/** Draw the mesh's tiles instead of its coarse copy once they come; `items` are what was merged, in order, and `mesh` the merged Mesh. */
function tilesAttach(ctx, stage, items, mesh) {
  var ranges = mesh.geometry.userData.ranges || [], wanted = [];
  items.forEach(function(item, i) { if (item.levels && ranges[i]) wanted.push({ item: item, range: ranges[i] }); });
  if (!wanted.length) return;
  var meshes = ctx.current.meshes;
  if (!meshes) return;
  var generation = _tiles.generation, objectId = ctx.current.id;
  Promise.all([tilesLibrary(), tilesGltfLoader()]).then(function(loaded) {
    var library = loaded[0];
    if (generation !== _tiles.generation) return;            // painted again while the library loaded
    if (_tiles.stage !== stage) { _tiles.entries.forEach(tilesDispose); _tiles.entries.clear(); _tiles.stage = stage; }
    _tiles.entries.forEach(function(entry, key) { if (entry.objectId !== objectId) { tilesDispose(entry); _tiles.entries.delete(key); } });
    stage.beforeRender = tilesUpdate;
    wanted.forEach(function(w) {
      var key = objectId + '|' + w.item.key, entry = _tiles.entries.get(key);
      if (!entry) {
        entry = { key: key, objectId: objectId, stage: stage, ready: false, saved: null,
                  levels: w.item.levels, centre: w.item.levels.centre, radius: w.item.levels.radius };
        entry.material = mesh.material.clone();
        // A dropped folder has no URL: tiles are asked for under a made-up one, and answered from the Files.
        var base = meshes.files ? 'https://dropped.invalid/' + encodeURIComponent(objectId) + '/' : meshes.url;
        entry.tiles = new library.TilesRenderer(base + w.item.levels.tileset);
        if (meshes.files) entry.tiles.registerPlugin(droppedFilesPlugin(meshes, base));
        entry.tiles.manager.addHandler(/\.glb$/i, loaded[1]);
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
    child.geometry.computeVertexNormals();       // the tiles carry triangles only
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

/**
 * The finest level of one mesh whole, for the look at a single instance: the leaves of its tileset (each the finest tile
 * of its place) read, decoded and joined into one geometry, in the (x, y, z) the 3D code draws.
 */
async function tilesFinest(meshes, levels) {
  var folder = levels.tileset.slice(0, levels.tileset.lastIndexOf('/') + 1);
  var tileset = JSON.parse(new TextDecoder().decode(await tileBytes(meshes, levels.tileset)));
  var uris = [], stack = [tileset.root];
  while (stack.length) {
    var tile = stack.pop();
    if (tile.children && tile.children.length) stack.push.apply(stack, tile.children);
    else if (tile.content) uris.push(tile.content.uri);
  }
  var loader = await tilesGltfLoader();
  var parts = await Promise.all(uris.map(async function(uri) {
    var gltf = await loader.parseAsync(await tileBytes(meshes, folder + uri), '');
    var geometry = null;
    gltf.scene.traverse(function(child) { if (child.isMesh) geometry = child.geometry; });
    return geometry;
  }));
  parts = parts.filter(Boolean);
  if (!parts.length) return null;
  var vertices = parts.reduce(function(n, g){ return n + g.attributes.position.count; }, 0);
  var positions = new Float32Array(vertices * 3);
  var indices = new Uint32Array(parts.reduce(function(n, g){ return n + g.index.count; }, 0));
  var at = 0, atIndex = 0;
  parts.forEach(function(g) {
    var p = g.attributes.position.array;
    for (var i = 0; i < p.length; i += 3) {        // glTF is Y-up: (x, z, -y) back to (x, y, z)
      positions[3 * at + i] = p[i]; positions[3 * at + i + 1] = -p[i + 2]; positions[3 * at + i + 2] = p[i + 1];
    }
    for (var j = 0; j < g.index.count; j++) indices[atIndex + j] = g.index.array[j] + at;
    at += g.attributes.position.count;
    atIndex += g.index.count;
  });
  return { positions: positions, indices: indices };
}
