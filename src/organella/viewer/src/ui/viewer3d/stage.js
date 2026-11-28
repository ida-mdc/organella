// Most thumbnails drawn; each is its own WebGL render.
var MAX_THUMBS = 60;

var THUMB_PX = 104;

var GALLERY_ROWS = [1, 2, 4];

var _threePromise = null;

/** three.js as an ES module (the import map in index.html says where from), loaded once and only when something is about to be drawn. */
function loadThree() {
  if (!_threePromise) {
    _threePromise = import('three').catch(function(err) {
      _threePromise = null;
      throw err;
    });
  }
  return _threePromise;
}

// The paper surface, and the light tuning it needs.
var STAGE = {
  background: 0x0d1218, ambient: 0.95, sky: 0xffffff, ground: 0x9c9caa, hemisphere: 0.6,
  key: 2.15, fill: 0.34, rim: 0.28
};

// How far the key light stands off the camera. The light rides with the camera, so the side being looked at is lit and shadows still travel as you orbit.
var LIGHT_OFFSET = (35 * Math.PI) / 180;

/** Turn everything drawn by one matrix, or put it back (null): the cell rotated about its centre, no vertex moved. */
function posedScene(world, pose) {
  world.children.forEach(function(child) {
    if (!(child.isMesh || child.isLineSegments || child.isGroup || child.isPoints)) return;
    if (pose) {
      child.matrixAutoUpdate = false;
      child.matrix.copy(pose);
      child.matrixWorldNeedsUpdate = true;
      child.userData.posed = true;
    } else if (child.userData.posed) {
      child.matrixAutoUpdate = true;
      child.userData.posed = false;
      child.updateMatrix();
    }
  });
}

/** Fade what is drawn, remembering each thing's opacity. */
function fadeScene(world, amount) {
  world.children.forEach(function(child) {
    var material = child.material;
    if (!material || !(child.isMesh || child.isLineSegments)) return;
    if (!material.userData.base) {
      material.userData.base = { opacity: material.opacity, transparent: material.transparent,
                                 depthWrite: material.depthWrite };
    }
    var base = material.userData.base;
    material.opacity = base.opacity * amount;
    material.transparent = base.transparent || amount < 1;
    material.depthWrite = base.depthWrite && amount > 0.999;
    material.needsUpdate = true;
    child.visible = amount > 0.02;
  });
}

/** Drop every object drawn so far, freeing its GPU buffers. */
function clearScene(world) {
  world.children.slice().forEach(function(child) {
    if (!child.isMesh && !child.isLineSegments) return;
    if (child.geometry) child.geometry.dispose();
    if (child.material) child.material.dispose();
    world.remove(child);
  });
}

/** The camera on its sphere round the target. A plane has its rows running down the screen. */
function placeCamera(camera, target, spherical, planar) {
  var sinPhi = Math.sin(spherical.phi);
  camera.position.set(
    target.x + spherical.radius * sinPhi * Math.sin(spherical.theta),
    target.y + spherical.radius * Math.cos(spherical.phi),
    target.z + spherical.radius * sinPhi * Math.cos(spherical.theta));
  camera.up.set(0, planar ? -1 : 1, 0);
  camera.lookAt(target);
}

/** While the cell is being turned, zoomed or panned a screen with more than one device pixel to a CSS pixel is drawn at one, and sharp again
 *  once nothing has moved for a moment: a ratio of 2 is four times the pixels, the cost that decides the frame rate on a weak GPU.
 *  Returns the function to call on every movement. */
function motionSoftener(renderer, sharpRatio, stageOf, redraw) {
  var moveTimer = 0, soft = false;
  return function() {
    var stage = stageOf();
    if (sharpRatio > 1 && !soft && stage.width) {
      soft = true;
      renderer.setPixelRatio(1);
      renderer.setSize(stage.width, stage.height, false);
    }
    clearTimeout(moveTimer);
    moveTimer = setTimeout(function() {
      if (!soft) return;
      soft = false;
      renderer.setPixelRatio(sharpRatio);
      renderer.setSize(stage.width, stage.height, false);
      redraw();
    }, 200);
  };
}

/**
 * A renderer, scene and camera for one canvas, plus the interaction: orbit in 3D, and for a plane (``setPlanar``) a fixed
 * view straight down onto it that can only be panned and zoomed.
 */
function makeStage(THREE, canvas, opts) {
  var shadows = !opts || opts.shadows !== false;
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  var sharpRatio = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(sharpRatio);
  // Self-shadowing shows which blob is in front. One extra pass; the gallery leaves it off.
  renderer.shadowMap.enabled = shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // Transparent, so the CSS vignette shows; the fog is the stage's edge colour.
  renderer.setClearColor(0x000000, 0);
  var world = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(45, 1, 0.001, 1e6);
  var target = new THREE.Vector3();
  var spherical = { radius: 5, theta: Math.PI * 0.25, phi: Math.PI * 0.35 };
  var planar = false;                // a plane has no side to look from: the camera is fixed square on to it
  var lighting = stageLighting(THREE, world, shadows);
  var noteFrame = frameMeter(canvas, renderer);

  // A turn laid over everything drawn: the cell rotated about its centre, no vertex moved.
  var pose = null;
  var applyPose = function() { posedScene(world, pose); };

  var spinning = false, lastCost = 0;
  var inMotion = motionSoftener(renderer, sharpRatio, function() { return stage; }, function() { apply(); });
  var apply = function() {
    var began = performance.now();
    var done = apply_();
    lastCost = performance.now() - began;
    return done;
  };
  var apply_ = function() {
    applyPose();
    placeCamera(camera, target, spherical, planar);
    lighting.place(spherical);               // the light rides with the camera
    if (stage.beforeRender) stage.beforeRender();   // whatever draws by what the camera sees looks before the frame is made
    renderer.render(world, camera);
    noteFrame();
    if (stage.onCamera) stage.onCamera();    // whatever draws by what the camera sees (levels of detail) looks again
  };

  var stage = {
    THREE: THREE, scene: world, camera: camera, renderer: renderer,
    draw: apply, frameShadow: function() { lighting.frame(spherical); },
    /** Turn slowly, for as long as it is on: only the reader's own button changes that. A hand on the cell pauses the turn and letting go resumes it;
     *  a hidden tab, a plane and a turned pose do not turn. The speed is per second, so a slow frame does not slow the turn. */
    spin: function(on) {
      spinning = on;
      if (!on || stage.spinLoop) return;
      stage.spinLoop = true;
      var before = performance.now();
      var tick = function(now) {
        if (!spinning || !canvas.isConnected) { stage.spinLoop = false; return; }
        var seconds = Math.min(0.1, (now - before) / 1000);
        before = now;
        if (!document.hidden && !pose && !planar && !controls.isDragging()) {
          spherical.theta += 0.2 * seconds;
          inMotion();
          apply();
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    isSpinning: function() { return spinning; },
    /** The key light's shadow is a second pass over every triangle: on for a scene that is cheap to draw twice, off for a big one. */
    shadows: function(on) {
      if (!shadows || renderer.shadowMap.enabled === on) return;
      renderer.shadowMap.enabled = on;
      lighting.key.castShadow = on;
      world.traverse(function(object) { if (object.material) object.material.needsUpdate = true; });
    },
    /** The camera's angles, read or set: how far round, and how far up from the pole. */
    view: function(to, andDraw) {
      if (to && !planar) {
        spherical.theta = to.theta; spherical.phi = to.phi;
        if (andDraw !== false) apply();
      }
      return { theta: spherical.theta, phi: spherical.phi };
    },
    /** A plane is looked at square on and only panned and zoomed. Back to 3D restores the orbit. */
    setPlanar: function(on) {
      if (on === planar) return;
      planar = on;
      if (on) { spherical.theta = Math.PI; spherical.phi = Math.PI / 2; }
      else { spherical.theta = Math.PI * 0.25; spherical.phi = Math.PI * 0.35; }
      world.fog = null;
    },
    isPlanar: function() { return planar; },
    /** Turn what is drawn (a Matrix4), or put it back (null). Drawn by the next draw. */
    setPose: function(matrix) { pose = matrix; },
    hasPose: function() { return !!pose; },
    /** Fade what is drawn, remembering each thing's opacity. */
    fade: function(amount) { fadeScene(world, amount); },
    /** Frame the geometry. The lights are in the scene too, and sit outside it. */
    fit: function() {
      lighting.frame(spherical);
      var framed = lighting.framed();
      if (!framed) return;
      target.copy(framed.centre);
      spherical.radius = framed.size * 1.1;
      camera.near = framed.size / 1000;
      camera.far = framed.size * 100;
      camera.updateProjectionMatrix();
      // Fog over the object's depth, starting behind the near face.
      world.fog = planar ? null : new THREE.Fog(STAGE.background, spherical.radius * 0.85, spherical.radius * 2.8);
      apply();
    },
    resize: function(width, height) {
      if (!width || !height) return;
      // No redraw for a resize to the same size.
      if (stage.width === width && stage.height === height) return;
      stage.width = width; stage.height = height;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      apply();
    },
    /** Drop every object drawn so far, freeing its GPU buffers. */
    clear: function() { clearScene(world); },
    dispose: function() {
      stage.clear();
      renderer.dispose();
      if (renderer.forceContextLoss) renderer.forceContextLoss();
    }
  };

  var controls = stageControls(canvas, stage, {
    camera: camera, target: target, spherical: spherical, isPlanar: function(){ return planar; },
    moved: function() { inMotion(); apply(); }
  });
  return stage;
}

/** The lights: a key that rides with the camera, a weak fill and a rim, and the key's shadow fitted to what is drawn. */
function stageLighting(THREE, world, shadows) {
  // Low ambient; a key from above front, a weak fill, and a rim from behind.
  var ambient = new THREE.AmbientLight(0xffffff, STAGE.ambient);
  var hemisphere = new THREE.HemisphereLight(STAGE.sky, STAGE.ground, STAGE.hemisphere);
  var key = new THREE.DirectionalLight(0xffffff, STAGE.key);
  var keyAt = new THREE.Object3D();      // a directional light shadows towards its target
  key.castShadow = shadows;
  key.shadow.mapSize.set(1024, 1024);
  key.target = keyAt;
  var fill = new THREE.DirectionalLight(0xffffff, STAGE.fill);
  fill.position.set(-1, -0.5, 0.5);
  var rim = new THREE.DirectionalLight(0xffffff, STAGE.rim);
  rim.position.set(-0.6, 0.4, -1.6);
  world.add(ambient, hemisphere, key, keyAt, fill, rim);

  var framed = null;                 // { centre, size } of what is drawn
  var lighting = { key: key, framed: function() { return framed; } };
  lighting.place = function(spherical) {
    if (!framed) return;
    var centre = framed.centre, size = framed.size;
    var theta = spherical.theta + LIGHT_OFFSET;
    // Above the camera, but never straight overhead: a raking light is what shows the form.
    var phi = Math.max(0.25, spherical.phi - 0.45);
    var sinPhi = Math.sin(phi);
    key.position.set(
      centre.x + size * 2 * sinPhi * Math.sin(theta),
      centre.y + size * 2 * Math.cos(phi),
      centre.z + size * 2 * sinPhi * Math.cos(theta));
    keyAt.position.copy(centre);
  };
  /** Fit the key light's shadow frustum to what is drawn. Called on every repaint: a stale frustum clips the shadow. */
  lighting.frame = function(spherical) {
    var box = new THREE.Box3();
    world.children.forEach(function(child) {
      if (child.isMesh || child.isLineSegments) box.expandByObject(child);
    });
    if (box.isEmpty()) return;
    var size = box.getSize(new THREE.Vector3()).length() || 1;
    framed = { centre: box.getCenter(new THREE.Vector3()), size: size };
    lighting.place(spherical);
    var shadow = key.shadow.camera;
    shadow.left = -size * 0.75; shadow.right = size * 0.75;
    shadow.top = size * 0.75; shadow.bottom = -size * 0.75;
    shadow.near = size * 0.05; shadow.far = size * 6;
    shadow.updateProjectionMatrix();
    key.shadow.bias = -0.0008;               // acne otherwise, at grazing angles
    if ('normalBias' in key.shadow) key.shadow.normalBias = size * 0.003;
  };
  return lighting;
}

/** How fast frames come while the cell is moving, and how much each draws, in the corner of the stage. Idle, only the triangles show. Returns what to call once per frame. */
function frameMeter(canvas, renderer) {
  var frames = [], lastShown = 0, meter = null;
  return function() {
    var now = performance.now();
    frames.push(now);
    while (frames.length && now - frames[0] > 1000) frames.shift();
    if (now - lastShown < 250 || !canvas.parentElement) return;
    lastShown = now;
    if (!meter) {
      meter = document.createElement('div');
      meter.className = 'stage-fps';
      canvas.parentElement.appendChild(meter);
    }
    var triangles = renderer.info.render.triangles, text = (triangles / 1e6).toFixed(1) + ' M triangles';
    if (frames.length > 2) text = Math.round(1000 * (frames.length - 1) / (now - frames[0])) + ' fps · ' + text;
    meter.textContent = text;
  };
}

/**
 * Orbit, dolly and pan by hand: three's OrbitControls imports three by bare specifier, which needs an import map this page lacks.
 * `look` holds the camera, its target and angles, whether the stage is a plane, and `moved()`, called after each move.
 */
function stageControls(canvas, stage, look) {
  var camera = look.camera, target = look.target, spherical = look.spherical;
  var dragging = null;
  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', function(event) {
    dragging = { x: event.clientX, y: event.clientY, pan: look.isPlanar() || event.button === 2 || event.shiftKey };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', function(event) {
    if (!dragging) return;
    var dx = event.clientX - dragging.x, dy = event.clientY - dragging.y;
    dragging.x = event.clientX; dragging.y = event.clientY;
    if (dragging.pan) {
      camera.updateMatrixWorld();
      var e = camera.matrixWorld.elements;
      var scale = spherical.radius * 0.0015;
      target.x -= (e[0] * dx - e[4] * dy) * scale;
      target.y -= (e[1] * dx - e[5] * dy) * scale;
      target.z -= (e[2] * dx - e[6] * dy) * scale;
    } else {
      spherical.theta -= dx * 0.006;
      spherical.phi = Math.max(0.02, Math.min(Math.PI - 0.02, spherical.phi - dy * 0.006));
    }
    look.moved();
  });
  var stop = function(event) {
    if (!dragging) return;
    dragging = null;
    if (canvas.releasePointerCapture) canvas.releasePointerCapture(event.pointerId);
  };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  // Zooming a plane keeps the point under the pointer fixed.
  var zoomAbout = function(event, factor) {
    var box = canvas.getBoundingClientRect();
    var x = ((event.clientX - box.left) / box.width) * 2 - 1, y = -(((event.clientY - box.top) / box.height) * 2 - 1);
    var half = spherical.radius * Math.tan((camera.fov * Math.PI) / 360), shift = half * (1 - factor);
    camera.updateMatrixWorld();
    var e = camera.matrixWorld.elements;
    target.x += (e[0] * x * camera.aspect + e[4] * y) * shift;
    target.y += (e[1] * x * camera.aspect + e[5] * y) * shift;
    target.z += (e[2] * x * camera.aspect + e[6] * y) * shift;
  };
  canvas.addEventListener('dblclick', function() { if (look.isPlanar()) stage.fit(); });
  canvas.addEventListener('contextmenu', function(event){ event.preventDefault(); });
  canvas.addEventListener('wheel', function(event) {
    event.preventDefault();
    var factor = 1 + Math.sign(event.deltaY) * 0.12;
    if (look.isPlanar()) zoomAbout(event, factor);
    spherical.radius = Math.max(1e-4, spherical.radius * factor);
    look.moved();
  }, { passive: false });
  return { isDragging: function() { return !!dragging; } };
}
