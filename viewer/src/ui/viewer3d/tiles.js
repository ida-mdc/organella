// Levels of detail through 3d-tiles-renderer (three.js).
// A structure with levels is a 3D Tiles tileset, tiles/<structure>.3tz: tileset.json and a Draco glb per tile. Each vertex has the id of its instance (_FEATURE_ID_0).
// A structure has one renderer and one material. A small texture with a row per instance holds its colour, explode offset and visibility.

// How wide the error of a tile may look on screen before the next finer one is wanted, one number for every structure. A level has a quarter of
// the vertices of the one below it, so each doubling of this takes a big structure to a quarter of the triangles and of the tiles read. A level's
// error is a distance (how far the finer surface lies from it), which says nothing of area: a coarse ER keeps a sixth of the finer's, so it has to
// be held to a few pixels, where the 3D Tiles default is 16.
var TILES_ERROR_PX = 16;
// An instance smaller than this on screen (its bounding sphere, in CSS pixels across) stays as the coarse copy in the merged buffer.
var TILES_MIN_PX = 24;
// The tile cache is shared by every structure. A turn of a zoomed-in cell touches around a gigabyte of distinct tiles, and the cache trims to its
// minimum, so one smaller than a lap loads every tile again on every lap. Machines that say they have little memory keep the library's default.
var TILES_CACHE_BYTES = { min: 1.1 * 1073741824, max: 1.3 * 1073741824 };
var DRACO_DECODERS = 'https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/libs/draco/gltf/';
var DRACO_FILES = ['draco_wasm_wrapper.js', 'draco_decoder.wasm'];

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

/** Room for a lap of tiles in the shared cache, unless the browser reports a small machine (``deviceMemory`` tops out at 8 GB). */
function tilesCacheSize(cache) {
  var memory = navigator.deviceMemory;
  if (memory && memory < 8) return;
  cache.minBytesSize = Math.max(cache.minBytesSize, TILES_CACHE_BYTES.min);
  cache.maxBytesSize = Math.max(cache.maxBytesSize, TILES_CACHE_BYTES.max);
}

/** The glTF loader that reads a tile: Draco-compressed, as the tiles are written. Shared by every mesh. */
function tilesGltfLoader() {
  if (!_tilesLoader) {
    _tilesLoader = Promise.all([import('three/addons/loaders/GLTFLoader.js'), import('three/addons/loaders/DRACOLoader.js'), import('three')]).then(async function(m) {
      // The decoder is read through the pins: the loader asks for these addresses and is handed the checked copies.
      var copies = {};
      for (var file of DRACO_FILES) copies[DRACO_DECODERS + file] = await pinnedBlobUrl(DRACO_DECODERS + file, file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
      var manager = new m[2].LoadingManager();
      manager.setURLModifier(function(url) { return copies[url] || url; });
      var draco = new m[1].DRACOLoader(manager).setDecoderPath(DRACO_DECODERS);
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

// The archives opened so far, so each one's central directory is read once: by URL, or by the File of a dropped folder.
var _archives = new Map(), _droppedArchives = new WeakMap();

/** A reader of the tileset archive at ``path`` (a .3tz beside an object's geometry): ``read(name)`` gives a file of it. */
function tilesArchive(meshes, path) {
  if (meshes.files) {
    var file = meshes.files[path];
    if (!file) return null;
    if (!_droppedArchives.has(file)) _droppedArchives.set(file, archiveReader(archiveFromFile(file)));
    return _droppedArchives.get(file);
  }
  var url = meshes.url + path;
  if (!_archives.has(url)) _archives.set(url, archiveReader(archiveFromUrl(url)));
  return _archives.get(url);
}

// The texture a structure is drawn from: two RGBA float texels per instance id. The first is the colour (linear) and whether it is drawn
// (alpha 1 or 0), the second the explode offset in µm along the volume's x, y, z.
var LOOKUP_WIDTH = 512;

function makeLookup(THREE, count) {
  var height = Math.max(1, Math.ceil(2 * count / LOOKUP_WIDTH));
  var data = new Float32Array(LOOKUP_WIDTH * height * 4);
  var texture = new THREE.DataTexture(data, LOOKUP_WIDTH, height, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return { data: data, texture: texture };
}

/** Say what every instance of the structure looks like at this paint: the ones in ``members`` as given, the others not drawn. */
function tilesWriteLookup(entry) {
  var data = entry.lookup.data;
  data.fill(0);
  entry.maxOffset = 0;
  entry.members.forEach(function(m) {
    var at = 8 * m.id, offset = m.offset || [0, 0, 0];
    data[at] = m.rgb[0]; data[at + 1] = m.rgb[1]; data[at + 2] = m.rgb[2]; data[at + 3] = 1;
    data[at + 4] = offset[0]; data[at + 5] = offset[1]; data[at + 6] = offset[2];
    entry.maxOffset = Math.max(entry.maxOffset, Math.hypot(offset[0], offset[1], offset[2]));
  });
  entry.lookup.texture.needsUpdate = true;
}

// What the vertex shader does with the lookup, for the surface material and for the shadow's depth material alike: the instance's
// explode offset (taken from world space back into the tile's own, Y-up, frame) and, for an instance not drawn, a place outside the view.
var LOOKUP_VERTEX_DECLARATIONS = [
  'attribute float _feature_id_0;', 'uniform sampler2D uLookup;', 'varying vec3 vInstanceColour;',
  'vec4 lookupTexel(int k) { ivec2 size = textureSize(uLookup, 0); return texelFetch(uLookup, ivec2(k % size.x, k / size.x), 0); }'].join('\n');
var LOOKUP_VERTEX_OFFSET = [
  'int instanceId = int(_feature_id_0 + 0.5);', 'vec4 instanceLook = lookupTexel(2 * instanceId);',
  'vInstanceColour = instanceLook.rgb;', 'transformed += inverse(mat3(modelMatrix)) * lookupTexel(2 * instanceId + 1).xyz;'].join('\n');
var LOOKUP_VERTEX_HIDE = 'if (instanceLook.a < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);';

function patchedWithLookup(material, lookup, colours) {
  material.onBeforeCompile = function(shader) {
    shader.uniforms.uLookup = { value: lookup.texture };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + LOOKUP_VERTEX_DECLARATIONS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + LOOKUP_VERTEX_OFFSET)
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + LOOKUP_VERTEX_HIDE);
    if (colours) shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vInstanceColour;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vInstanceColour;');
  };
  material.customProgramCacheKey = function() { return colours ? 'organella-lookup-colour' : 'organella-lookup-depth'; };
  return material;
}

/** Leave the coarse copies of the structure's instances out of the merged buffer, which the tiles now draw; put them back with tilesShowCoarse.
 *  The buffer's index is rebuilt by tilesApplyIndex once all the changes of a frame are in. */
function tilesHideCoarse(entry) {
  if (!entry.mesh) return;
  var hidden = tilesHiddenOf(entry.mesh);
  entry.members.forEach(function(m) {
    if (m.saved) return;
    m.saved = true;
    hidden.add(m.range);
    entry.mesh.userData.indexDirty = true;
  });
}

function tilesShowCoarse(entry) {
  entry.members.forEach(function(m) {
    if (m.saved && entry.mesh) { tilesHiddenOf(entry.mesh).delete(m.range); entry.mesh.userData.indexDirty = true; }
    m.saved = false;
  });
}

function tilesHiddenOf(mesh) {
  return mesh.userData.hiddenRanges || (mesh.userData.hiddenRanges = new Set());
}

/** The merged mesh's index without the copies that are hidden, so they are neither drawn nor shaded nor cast shadows.
 *  The geometry keeps the one index buffer it was made with: the kept copies are written into it from the start and the geometry
 *  draws that many, so a change leaves no buffer behind on the GPU. */
function tilesApplyIndex(mesh) {
  if (!mesh || !mesh.userData.indexDirty) return;
  mesh.userData.indexDirty = false;
  var geometry = mesh.geometry, ranges = geometry.userData.ranges || [], hidden = tilesHiddenOf(mesh), live = geometry.index;
  // The index is only copied once something is hidden; until then the live array is still the whole one.
  if (!hidden.size && !geometry.userData.fullIndex) return;
  var full = geometry.userData.fullIndex || (geometry.userData.fullIndex = live.array.slice());
  var total = full.length;
  if (!hidden.size) live.array.set(full);
  else {
    total = 0;
    ranges.forEach(function(r) {
      if (hidden.has(r)) return;
      live.array.set(full.subarray(r.start, r.start + r.count), total);
      total += r.count;
    });
  }
  live.needsUpdate = true;
  geometry.setDrawRange(0, total);
}

function tilesDispose(entry) {
  tilesShowCoarse(entry);
  entry.stage.scene.remove(entry.tiles.group);
  entry.tiles.dispose();
  entry.material.dispose();
  entry.depthMaterial.dispose();
  entry.lookup.texture.dispose();
}

/** Free the tiles of every object but this one. */
function tilesDropOthers(objectId) {
  _tiles.entries.forEach(function(entry, key) { if (entry.objectId !== objectId) { tilesDispose(entry); _tiles.entries.delete(key); } });
}

/** A report was opened: the tiles of the one before, and the archives read for them, are not this report's. */
function tilesForgetAll() {
  _tiles.generation++;
  _tiles.entries.forEach(tilesDispose);
  _tiles.entries.clear();
  _archives.clear();
}

/** The stage was cleared: the merged meshes the entries hold are gone, and each one is attached again by what paints next. */
function tilesReset(stage) {
  _tiles.generation++;
  _tiles.entries.forEach(function(entry) {
    entry.members.forEach(function(m) { m.saved = false; });
    entry.members = [];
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

/** Draw each structure's tiles instead of the coarse copies of its instances once they come; ``items`` are what was merged, in order,
 *  and ``mesh`` the merged Mesh. An item's ``levels`` say which tileset it is in and which id its vertices carry there. */
function tilesAttach(ctx, stage, items, mesh) {
  var ranges = mesh.geometry.userData.ranges || [], wanted = [];
  items.forEach(function(item, i) { if (item.levels && ranges[i]) wanted.push({ item: item, range: ranges[i] }); });
  if (!wanted.length) { tilesDropOthers(ctx.current.id); return; }       // a cell without tilesets frees the last cell's
  var meshes = ctx.current.meshes;
  if (!meshes) return;
  var generation = _tiles.generation, objectId = ctx.current.id;
  Promise.all([tilesLibrary(), tilesGltfLoader()]).then(function(loaded) {
    var library = loaded[0], THREE = stage.THREE;
    if (generation !== _tiles.generation) return;            // painted again while the library loaded
    if (_tiles.stage !== stage) { _tiles.entries.forEach(tilesDispose); _tiles.entries.clear(); _tiles.stage = stage; }
    tilesDropOthers(objectId);
    stage.beforeRender = tilesUpdate;
    var structures = new Map();
    wanted.forEach(function(w) {
      var path = w.item.levels.tileset;
      if (!structures.has(path)) structures.set(path, []);
      structures.get(path).push(w);
    });
    structures.forEach(function(group, path) {
      var key = objectId + '|' + path, entry = _tiles.entries.get(key), first = group[0].item.levels;
      if (!entry) {
        // A dropped folder has no URL: tiles are asked for under a made-up one, and answered from the Files.
        var base = meshes.files ? 'https://dropped.invalid/' + encodeURIComponent(objectId) + '/' : meshes.url;
        // A tileset in a .3tz is asked for as <archive>/tileset.json; the plugin answers each tile from the archive.
        var archive = tilesArchive(meshes, path);
        if (!archive) { console.warn('the dropped folder has no ' + path); return; }
        entry = { key: key, objectId: objectId, stage: stage, ready: false, members: [], count: first.count, maxOffset: 0, levels: first,
                  centre: first.tileset_centre, radius: first.tileset_radius };
        entry.lookup = makeLookup(THREE, first.count);
        entry.material = patchedWithLookup(mesh.material.clone(), entry.lookup, true);
        entry.depthMaterial = patchedWithLookup(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), entry.lookup, false);
        entry.tiles = new library.TilesRenderer(base + path + '/tileset.json');
        entry.tiles.registerPlugin(archivePlugin(archive, base + path + '/'));
        entry.tiles.manager.addHandler(/\.glb$/i, loaded[1]);
        entry.tiles.errorTarget = TILES_ERROR_PX;
        tilesCacheSize(entry.tiles.lruCache);
        entry.tiles.setCamera(stage.camera);
        entry.tiles.addEventListener('load-model', function(event) { tilesModel(entry, event.scene); });
        // Every tile asked for has come: the coarse copies can go (not at the first tile, which covers its own corner).
        entry.tiles.addEventListener('tiles-load-end', function() { entry.ready = true; if (entry.attached) { tilesHideCoarse(entry); tilesApplyIndex(entry.mesh); } tilesRedraw(); });
        entry.tiles.addEventListener('needs-update', tilesRedraw);
        entry.tiles.addEventListener('load-error', function(event) { console.warn('a mesh tile would not load:', event.url, event.error); });
        stage.scene.add(entry.tiles.group);
        _tiles.entries.set(key, entry);
      }
      entry.attached = true;
      entry.mesh = mesh;
      // What the merged mesh was given at this paint: the material's looks, and for each instance its colour and its place in the explode.
      entry.members = group.map(function(w) {
        return { id: w.item.levels.id || 0, range: w.range, rgb: w.item.rgb, offset: w.item.offset || [0, 0, 0], saved: null };
      });
      var copy = mesh.material;
      entry.material.copy(copy);
      entry.material.vertexColors = false;
      entry.material.color.setRGB(1, 1, 1, THREE.LinearSRGBColorSpace);      // the colour comes from the lookup, already linear
      tilesWriteLookup(entry);
      entry.tiles.group.visible = true;
      entry.tiles.group.updateMatrixWorld(true);
      if (entry.ready) { tilesHideCoarse(entry); tilesApplyIndex(mesh, THREE); }
    });
    tilesRedraw();
  });
}

/** The glTF loader reads a vertex attribute under a lower-case name; the shader and the readers here ask for _feature_id_0. Null for a
 *  tile written without ids (one mesh to a tileset). */
function tilesIdsOf(geometry) {
  var attributes = geometry.attributes;
  if (!attributes._feature_id_0 && attributes._FEATURE_ID_0) geometry.setAttribute('_feature_id_0', attributes._FEATURE_ID_0);
  return geometry.attributes._feature_id_0 || null;
}

/** A tile arrived: it takes the structure's material and the lookup shader. */
function tilesModel(entry, modelScene) {
  modelScene.traverse(function(child) {
    if (!child.isMesh) return;
    child.geometry.computeVertexNormals();       // the tiles carry triangles only
    // A tile without ids is all instance 0 (id 0 of 1, which is what its row says).
    if (!tilesIdsOf(child.geometry)) child.geometry.setAttribute('_feature_id_0', new entry.stage.THREE.BufferAttribute(new Float32Array(child.geometry.attributes.position.count), 1));
    var ids = child.geometry.attributes._feature_id_0.array;
    entry.idsSeen = entry.idsSeen || new Set();
    for (var i = 0; i < ids.length; i++) entry.idsSeen.add(Math.round(ids[i]));       // which instances' triangles have come, for the checks
    child.material = entry.material;
    child.customDepthMaterial = entry.depthMaterial;
    if (entry.mesh) { child.castShadow = entry.mesh.castShadow; child.receiveShadow = entry.mesh.receiveShadow; }
  });
}

/** Before every frame: each structure big enough on screen looks at the camera again; the others stay as their coarse copies. */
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
    // The explode moves instances out of the structure's sphere, by at most the largest offset.
    sphere.center.set(entry.centre[0], entry.centre[1], entry.centre[2]);
    sphere.radius = entry.radius + entry.maxOffset;
    var px = sphere.radius * focalPx / Math.max(camera.position.distanceTo(sphere.center), 1e-9);
    var on = !posed && px >= TILES_MIN_PX && frustum.intersectsSphere(sphere);
    entry.tiles.group.visible = on;
    if (!on) { tilesShowCoarse(entry); return; }
    entry.tiles.setResolutionFromRenderer(camera, stage.renderer);
    entry.tiles.update();
    // The coarse copies go only while the tiles in view have all arrived. A view that needs other tiles (the window was resized, the
    // camera moved) brings the copies back until they have, so no instance is ever drawn by neither.
    // Tiles wanted and not yet asked for (queued; or never asked for because the cache is full of tiles in use) and tiles that failed all
    // leave a gap where the coarse copy was, so none of them counts as settled.
    var stats = entry.tiles.stats;
    var settled = stats.queued + stats.downloading + stats.parsing === 0 && stats.failed === 0 && stats.visible > 0 && !entry.tiles.lruCache.isFull();
    if (entry.ready && settled) tilesHideCoarse(entry);
    else if (!settled) tilesShowCoarse(entry);
  });
  _tiles.entries.forEach(function(entry) { if (entry.mesh) tilesApplyIndex(entry.mesh, THREE); });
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

/** The finest level of one instance whole, for the single-instance view: the leaves of its structure's tileset where the instance lies, with its triangles joined into one geometry in x, y, z. */
async function tilesFinest(meshes, levels) {
  var archive = tilesArchive(meshes, levels.tileset);
  if (!archive) throw new Error('the dropped folder has no ' + levels.tileset);
  var fileOf = async function(name) {
    var bytes = await archive(name);
    if (!bytes) throw new Error(name + ' is not in ' + levels.tileset);
    return bytes;
  };
  var tileset = JSON.parse(new TextDecoder().decode(await fileOf('tileset.json')));
  var wantedId = levels.id || 0, centre = levels.centre, radius = levels.radius;
  // A tile's box is [centre, three half-axes] in the volume's µm; the instance's sphere reaches into it or it is not this instance's tile.
  var near = function(tile) {
    var box = tile.boundingVolume && tile.boundingVolume.box;
    if (!box || !centre) return true;
    return Math.abs(centre[0] - box[0]) <= box[3] + radius && Math.abs(centre[1] - box[1]) <= box[7] + radius
        && Math.abs(centre[2] - box[2]) <= box[11] + radius;
  };
  var uris = [], stack = [tileset.root];
  while (stack.length) {
    var tile = stack.pop();
    if (tile.children && tile.children.length) stack.push.apply(stack, tile.children);
    else if (tile.content && near(tile)) uris.push(tile.content.uri);
  }
  var loader = await tilesGltfLoader();
  var parts = await Promise.all(uris.map(async function(uri) {
    var gltf = await loader.parseAsync(await fileOf(uri), '');
    var geometry = null;
    gltf.scene.traverse(function(child) { if (child.isMesh) geometry = child.geometry; });
    return geometry;
  }));
  var positions = [], indices = [], at = 0;
  parts.filter(Boolean).forEach(function(g) {
    var p = g.attributes.position.array, ids = tilesIdsOf(g), index = g.index.array, remap = new Map();
    for (var t = 0; t < index.length; t += 3) {
      if (ids && Math.round(ids.array[index[t]]) !== wantedId) continue;        // another instance's triangle
      for (var k = 0; k < 3; k++) {
        var v = index[t + k], made = remap.get(v);
        if (made === undefined) {
          made = at++; remap.set(v, made);
          positions.push(p[3 * v], -p[3 * v + 2], p[3 * v + 1]);               // glTF is Y-up: (x, z, -y) back to (x, y, z)
        }
        indices.push(made);
      }
    }
  });
  if (!indices.length) return null;
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}
