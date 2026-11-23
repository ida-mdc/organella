// Levels of detail through the library 3d-tiles-renderer (three.js).
//
// A structure with levels is one 3D Tiles tileset on disk. The geometry step writes it as tiles/<structure>.3tz,
// an archive of its tileset.json and a Draco glb per tile. The tileset holds every big instance of the structure,
// and each vertex carries the id of its instance (_FEATURE_ID_0).
// The library picks, loads, caches and drops tiles by how large each one's error looks on screen.
// A structure has one renderer and one material. A small texture with a row per instance says what each instance
// looks like: its colour, how far the explode moves it, and whether it is drawn at all.
// Colouring, hiding or moving an instance is a write into that texture.

// How wide the error of a tile may look on screen before the next finer one is wanted.
var TILES_ERROR_PX = 1.5;
// An instance smaller than this on screen (its bounding sphere, in CSS pixels across) stays as the coarse copy in the merged buffer.
var TILES_MIN_PX = 24;
var DRACO_DECODERS = 'https://cdn.jsdelivr.net/npm/three@0.186.1/examples/jsm/libs/draco/gltf/';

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

/** What the library fetches for a mesh whose folder was dropped on the page: no URL serves it, so its tiles are read from their Files. */
function droppedFilesPlugin(meshes, prefix) {
  return { name: 'ORGANELLA_DROPPED_FILES', fetchData: function(url) {
    return url.indexOf(prefix) === 0 ? tileBytes(meshes, decodeURIComponent(url.slice(prefix.length))).then(function(buffer) {
      return new Response(buffer);
    }) : null;
  } };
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

/** Empty the coarse copies of the structure's instances in the merged buffer, which the tiles now draw; put them back with tilesShowCoarse. */
function tilesHideCoarse(entry) {
  if (!entry.mesh) return;
  var index = entry.mesh.geometry.index;
  entry.members.forEach(function(m) {
    if (m.saved) return;
    m.saved = index.array.slice(m.range.start, m.range.start + m.range.count);
    index.array.fill(0, m.range.start, m.range.start + m.range.count);        // degenerate triangles: nothing drawn
  });
  index.needsUpdate = true;
}

function tilesShowCoarse(entry) {
  entry.members.forEach(function(m) {
    if (m.saved && entry.mesh) { entry.mesh.geometry.index.array.set(m.saved, m.range.start); entry.mesh.geometry.index.needsUpdate = true; }
    m.saved = null;
  });
}

function tilesDispose(entry) {
  tilesShowCoarse(entry);
  entry.stage.scene.remove(entry.tiles.group);
  entry.tiles.dispose();
  entry.material.dispose();
  entry.depthMaterial.dispose();
  entry.lookup.texture.dispose();
}

/** The stage was cleared: the merged meshes the entries hold are gone, and each one is attached again by what paints next. */
function tilesReset(stage) {
  _tiles.generation++;
  _tiles.entries.forEach(function(entry) {
    entry.members.forEach(function(m) { m.saved = null; });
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
  if (!wanted.length) return;
  var meshes = ctx.current.meshes;
  if (!meshes) return;
  var generation = _tiles.generation, objectId = ctx.current.id;
  Promise.all([tilesLibrary(), tilesGltfLoader()]).then(function(loaded) {
    var library = loaded[0], THREE = stage.THREE;
    if (generation !== _tiles.generation) return;            // painted again while the library loaded
    if (_tiles.stage !== stage) { _tiles.entries.forEach(tilesDispose); _tiles.entries.clear(); _tiles.stage = stage; }
    _tiles.entries.forEach(function(entry, key) { if (entry.objectId !== objectId) { tilesDispose(entry); _tiles.entries.delete(key); } });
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
        // A tileset written before structures shared one has a single mesh in it: id 0 of 1, and its own sphere.
        var count = first.count || 1;
        entry = { key: key, objectId: objectId, stage: stage, ready: false, members: [], count: count, maxOffset: 0, levels: first,
                  centre: first.tileset_centre || first.centre, radius: first.tileset_radius || first.radius };
        entry.lookup = makeLookup(THREE, count);
        entry.material = patchedWithLookup(mesh.material.clone(), entry.lookup, true);
        entry.depthMaterial = patchedWithLookup(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), entry.lookup, false);
        // A dropped folder has no URL: tiles are asked for under a made-up one, and answered from the Files.
        var base = meshes.files ? 'https://dropped.invalid/' + encodeURIComponent(objectId) + '/' : meshes.url;
        // A tileset in a .3tz is asked for as <archive>/tileset.json, so the tiles it names come as <archive>/<tile>.glb and the plugin
        // answers each from the archive; a tileset written as a folder is read file by file.
        var packed = /\.3tz$/i.test(path);
        var archive = packed && tilesArchive(meshes, path);
        if (packed && !archive) { console.warn('the dropped folder has no ' + path); return; }
        entry.tiles = new library.TilesRenderer(base + path + (packed ? '/tileset.json' : ''));
        if (packed) entry.tiles.registerPlugin(archivePlugin(archive, base + path + '/'));
        else if (meshes.files) entry.tiles.registerPlugin(droppedFilesPlugin(meshes, base));
        entry.tiles.manager.addHandler(/\.glb$/i, loaded[1]);
        entry.tiles.errorTarget = TILES_ERROR_PX;
        entry.tiles.setCamera(stage.camera);
        entry.tiles.addEventListener('load-model', function(event) { tilesModel(entry, event.scene); });
        // Every tile asked for has come: the tiles cover the surface now, so the coarse copies can go (not at the first tile, which
        // covers its own corner and no more).
        entry.tiles.addEventListener('tiles-load-end', function() { entry.ready = true; if (entry.attached) tilesHideCoarse(entry); tilesRedraw(); });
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
      if (entry.ready) tilesHideCoarse(entry);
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
function tilesModel(entry, scene) {
  scene.traverse(function(child) {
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
 * The finest level of one instance whole, for the look at a single instance.
 * It reads and decodes the leaves of the instance's structure's tileset that lie where the instance does (each is
 * the finest tile of its place). The triangles with the instance's id are joined into one geometry, in the (x, y, z)
 * that the 3D code draws.
 */
async function tilesFinest(meshes, levels) {
  var archive = /\.3tz$/i.test(levels.tileset) ? tilesArchive(meshes, levels.tileset) : null;
  if (/\.3tz$/i.test(levels.tileset) && !archive) throw new Error('the dropped folder has no ' + levels.tileset);
  // A file of the tileset: by its name in the archive, or by its path beside the object's geometry for a tileset written as a folder.
  var folder = archive ? '' : levels.tileset.slice(0, levels.tileset.lastIndexOf('/') + 1);
  var fileOf = async function(name) {
    var bytes = await (archive ? archive(name) : tileBytes(meshes, name));
    if (!bytes) throw new Error(name + ' is not in ' + levels.tileset);
    return bytes;
  };
  var tileset = JSON.parse(new TextDecoder().decode(await fileOf(archive ? 'tileset.json' : levels.tileset)));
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
    var gltf = await loader.parseAsync(await fileOf(folder + uri), '');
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
