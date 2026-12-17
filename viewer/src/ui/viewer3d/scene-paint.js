// Painting the scene: which instances are faint, each one's colour, the meshes.
// Each function takes the render's `ctx` (see sceneBegin in dock.js).

/** Remove the polarity overlay from the stage, so a slider can swap it. */
function sceneClearOverlay() {
  var stage = scene.stage;
  if (!stage || !stage.overlay) return;
  stage.scene.remove(stage.overlay);
  stage.overlay.traverse(function(node) {
    if (node.geometry) node.geometry.dispose();
    if (node.material) {
      if (node.material.map) node.material.map.dispose();     // a text sprite's or a diamond's canvas texture is its own
      node.material.dispose();
    }
  });
  stage.overlay = null;
}

/** Each group's closest approach to what the chart measures it against (see groupReachOf). */
function sceneGroupReach(ctx) {
  var items = ctx.loaded.instances.filter(function(i){ return i.entity === ctx.subject; });
  return groupReachOf(items, ctx.loaded.edges, (ctx.explain.metrics || []).length);
}

/** What the baseline chart plots, for each group on show (see groupScoresOf). */
function sceneGroupScores(ctx) {
  var pool = [];
  ctx.loaded.instances.forEach(function(i) {
    if (i.entity === ctx.subject && i.vals && i.vals[0] !== null && isFinite(i.vals[0])) pool.push(i.vals[0]);
  });
  return groupScoresOf(sceneGroupReach(ctx), pool);
}

/** The instances a chart's slider puts out of play. They are drawn faint, not removed. */
function sceneApplyThreshold(ctx) {
  if (!ctx.explain || !ctx.loaded) return;
  var subjects = ctx.loaded.instances.filter(function(i){ return i.entity === ctx.subject; });
  subjects.forEach(function(item){ item.dim = false; });
  if (ctx.explain.kind === 'polarity') {
    // Only the rose puts instances out of play (those outside the wedge).
    if (!ctx.loaded.frame || ctx.explain.aspect !== 'angle') return;
    var counted = new Set();
    ctx.loaded.frame.units.forEach(function(u) {
      if (!u.item) return;
      u.item.dim = polarBinOf(u.angle) !== scene.state.wedge;
      counted.add(u.item);
    });
    // Without a direction there is nothing to be inside the wedge.
    subjects.forEach(function(item){ if (!counted.has(item)) item.dim = true; });
  } else if (ctx.explain.kind === 'group' && groupHasReach(ctx.explain.aspect)) {
    // Only groups have a closest approach: a group that touches nothing or lies beyond the slider is out of play.
    var reach = sceneGroupReach(ctx);
    subjects.forEach(function(item) {
      var v = reach.values.get(reach.groups.rootOf(instanceKey(item)));
      item.dim = v === null || v === undefined || (scene.state.threshold !== null && v > scene.state.threshold);
    });
  } else if (scene.state.colourBy === 'metric') {
    // An instance with no value, or past the slider's value, is faint.
    subjects.forEach(function(item) {
      item.dim = item.metric === null || !isFinite(item.metric)
        || (scene.state.threshold !== null && item.metric > scene.state.threshold);
    });
  }
}

/** Draw the polarity arrows and cone over the meshes. Cheap, so a slider can call it live. */
function scenePaintOverlay(ctx, andDraw) {
  var stage = scene.stage;
  if (!stage || !ctx.loaded || !ctx.isLatest()) return;
  sceneClearOverlay();
  if (ctx.explain && ctx.explain.kind === 'polarity' && ctx.loaded.frame) {
    var colours = {};
    polarSubjects(ctx.explain.ref).concat([ctx.explain.ref]).forEach(function(n){ colours[n] = litEntColour(n); });
    stage.overlay = polarityOverlay(stage.THREE, ctx.loaded.frame, {
      aspect: ctx.explain.aspect, wedge: scene.state.wedge || 0, t: scene.state.t,
      planar: report.planar, radiusMode: ctx.explain.radius, colour: litEntColour(ctx.explain.structure),
      colours: colours, refName: ctx.explain.ref });
    stage.scene.add(stage.overlay);
  }
  if (andDraw !== false) stage.draw();
}

/** Rotate the cell until the chart's plane faces the camera, as far as the slider says. The cell fades as its points appear. Slider back restores both. */
function sceneApplyMorph(ctx) {
  var stage = scene.stage;
  if (!stage) return;
  var morph = ctx.explain && ctx.explain.kind === 'polarity' && POLAR_FLATTENS[ctx.explain.aspect]
    && ctx.loaded && ctx.loaded.frame;
  if (!morph) {
    stage.setPose(null);
    stage.fade(1);
    if (stage.morphFrom) { stage.view(stage.morphFrom, false); stage.morphFrom = null; }
    return;
  }
  var t = scene.state.t;
  stage.setPose(polarMorphPose(stage.THREE, ctx.loaded.frame, t));
  stage.fade(1 - Math.min(1, t * 2));
  if (t > 0 && !stage.morphFrom) stage.morphFrom = stage.view();
  if (!stage.morphFrom) return;
  if (t === 0) {
    stage.view(stage.morphFrom, false);
    stage.morphFrom = null;
  } else {
    // Round the short way, to straight on: the plane's normal is the camera's z.
    var from = stage.morphFrom;
    var turn = ((-from.theta + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    stage.view({ theta: from.theta + turn * t, phi: from.phi + (Math.PI / 2 - from.phi) * t },
               false);
  }
}

/** A slider moved a polarity view: redraw what is over the cell and turn it, no more. */
function sceneRefreshPolar(ctx) {
  var stage = scene.stage;
  if (!stage || !ctx.loaded || !ctx.isLatest()) return;
  scenePaintOverlay(ctx, false);
  sceneApplyMorph(ctx);
  stage.draw();
}

/** Colour by the value of a metric, on a ramp whose ends are the instances on screen. */
function sceneColourByMetric(ctx, inSubject) {
  var explain = ctx.explain, colourOf;
  var values = inSubject.map(function(i){ return i.metric; }).filter(function(v){ return v !== null && isFinite(v); });
  // The ramp ends at the 2nd and 98th percentile. A positive metric spanning more than 30x is log-scaled.
  var sorted = values.slice().sort(function(a, b){ return a - b; });
  var at = function(q){ return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0; };
  // A chart being explained keeps its own full range.
  var low = explain ? at(0) : at(0.02), high = explain ? at(1 - 1e-9) : at(0.98);
  var logged = !explain && low > 0 && high / low > 30;
  var place = function(v){ return logged ? Math.log(v) : v; };
  var span = place(high) - place(low) || 1;
  // Connected or not: two colours at the page's gap, no scale.
  if (explain && explain.connected) {
    var within = toLinearRgb(litEntColour(explain.entity)), apart = [0.34, 0.37, 0.42].map(toLinear);
    return function(item) {
      var gap = connectedGapUm(explain);
      return isFinite(item.metric) && item.metric !== null && gap !== null && item.metric <= gap ? within : apart;
    };
  }
  var map = scene.state.colormap || 'cool';
  var ramp = function(t){ return colourmapAt(map, t); };
  colourOf = function(item) {
    return isFinite(item.metric) && item.metric !== null
      ? ramp(Math.min(1, Math.max(0, (place(Math.max(item.metric, logged ? low : -Infinity)) - place(low)) / span))) : [0.4, 0.4, 0.4].map(toLinear);
  };
  // Which colour was which value, from the instances actually on screen.
  if (values.length) {
    ctx.rampHost.appendChild(colourRamp({
      label: explain && explain.valueLabel ? explain.valueLabel : labelFor(scene.state.metric),
      low: low, high: high, map: map }));
  }
  return colourOf;
}

/** Colour by contact group: by size, by how close a group gets to a structure, or in-or-out of a group. The group on show keeps its colour; every other instance goes grey. */
function sceneColourByGroup(ctx, inSubject) {
  var explain = ctx.explain, colourOf, offFocus = function(){ return false; };
  var keys = inSubject.map(instanceKey);
  var groups = contactGroups(keys, ctx.loaded.edges);
  var aspect = explain && explain.kind === 'group' ? explain.aspect : 'size';
  var alone = [0.34, 0.37, 0.42].map(toLinear);
  var rootOfItem = function(item){ return groups.rootOf(instanceKey(item)); };
  if (aspect === 'share') {
    // In a group or not.
    var own = toLinearRgb(litEntColour(ctx.subject));
    colourOf = function(item){ return groups.sizeOfRoot(rootOfItem(item)) < 2 ? alone : own; };
  } else if (aspect === 'baseline') {
    // The chart's own number: the share of same-size groups this one beats.
    var scored = sceneGroupScores(ctx);
    colourOf = function(item) {
      var s = scored.scores.get(rootOfItem(item));
      return s ? viridisAt(s.score / 100) : alone;
    };
    ctx.rampHost.appendChild(colourRamp({ label: explain.valueLabel, low: 0, high: 100, whole: true }));
  } else if (aspect === 'reach' || aspect === 'both') {
    // How close a group gets to the structure, on the hue-free ramp.
    var reach = sceneGroupReach(ctx), all = [];
    reach.values.forEach(function(v){ if (v !== null) all.push(v); });
    var lowest = Math.min.apply(null, all), highest = Math.max.apply(null, all);
    colourOf = function(item) {
      var v = reach.values.get(rootOfItem(item));
      return v === null || v === undefined ? alone : distRampAt((v - lowest) / ((highest - lowest) || 1));
    };
    if (all.length) {
      ctx.rampHost.appendChild(colourRamp({ label: explain.valueLabel, low: lowest, high: highest, ramp: 'distance' }));
    }
  } else {
    // By size, on the report's colour scale. A single large network is one colour, the small groups another.
    var biggest = 2;
    keys.forEach(function(k){ biggest = Math.max(biggest, groups.sizeOfRoot(groups.rootOf(k))); });
    var span = Math.log(biggest / 2) || 1;
    colourOf = function(item) {
      var size = groups.sizeOfRoot(rootOfItem(item));
      // A singleton touches nothing: grey, so the groups are what stands out.
      if (size < 2) return alone;
      return viridisAt(biggest > 2 ? Math.log(size / 2) / span : 0.5);
    };
    ctx.rampHost.appendChild(colourRamp({ label: 'Instances in the group (log scale)', low: 2, high: biggest, whole: true }));
  }
  // Every group is coloured by the metric; the menu under the scene picks one to stand out, the rest go faint.
  if (explain && explain.kind === 'group' && aspect !== 'share') {
    var order = [], seen = {};
    keys.forEach(function(k) {
      var root = groups.rootOf(k);
      if (!seen[root] && groups.sizeOfRoot(root) >= 2) { seen[root] = true; order.push(root); }
    });
    var scoredGroups = aspect === 'baseline' ? sceneGroupScores(ctx).scores : null;
    var reached = scoredGroups || aspect === 'size' || !aspect ? null : sceneGroupReach(ctx).values;
    var rank = function(root) {
      if (scoredGroups) return scoredGroups.get(root) ? -scoredGroups.get(root).score : Infinity;
      if (aspect === 'size' || !aspect) return -groups.sizeOfRoot(root);
      var v = reached.get(root);
      return v === null || v === undefined ? Infinity : v;
    };
    order.sort(function(a, b){ return rank(a) - rank(b); });
    // The groups change with the contact gap; a pick that no longer exists falls back to all.
    if (scene.state.groupAt !== null && scene.state.groupAt >= order.length) scene.state.groupAt = null;
    if (scene.state.groupAt !== null) {
      var focus = order[scene.state.groupAt];
      offFocus = function(item) { return item.entity === ctx.subject && rootOfItem(item) !== focus; };
    }
    // What the group menu under the viewer lists (see sceneFillGroupMenu): the groups in order, their sizes, their scores.
    ctx.groupView = { order: order, groups: groups, scores: scoredGroups };
  }
  return { colourOf: colourOf, offFocus: offFocus };
}

/** How each instance is coloured: by structure, by a metric, or by contact group, and which ones sit out of the group on show.
 *  Fills the scale under the scene as a side effect, since its ends come from the instances on screen. */
function sceneColouring(ctx) {
  // Colours come from the full structure list, so turning a structure off does not recolour the rest.
  var colourOf;
  var offFocus = function(){ return false; };
  ctx.rampHost.replaceChildren();
  var inSubject = ctx.loaded.instances.filter(function(item){
    return !ctx.explain || item.entity === ctx.subject;
  });
  if (scene.state.colourBy === 'metric' || scene.state.colourBy === 'connected') {
    colourOf = sceneColourByMetric(ctx, inSubject);
  } else if (scene.state.colourBy === 'group') {
    var byGroup = sceneColourByGroup(ctx, inSubject);
    colourOf = byGroup.colourOf;
    offFocus = byGroup.offFocus;
  } else if (ctx.explain && ctx.explain.kind === 'polarity' && ctx.explain.aspect === 'angle') {
    // What lies in the wedge is the subject: a strong colour of its own, the wedge behind it.
    var inWedge = toLinearRgb(POLAR_FOCUS_COLOUR);
    colourOf = function(item){ return item.entity === ctx.subject ? inWedge : toLinearRgb(litEntColour(item.entity)); };
  } else {
    colourOf = function(item){ return toLinearRgb(litEntColour(item.entity)); };
  }
  return { colourOf: colourOf, offFocus: offFocus };
}

/** What a painted item looks like: its colour, whether it is faint, and whether it is what a distance is measured to. */
/** How opaque the reader set a structure: 1 where they did not. */
function opacityOf(entity) {
  var v = scene.state.opacity[entity];
  return v === undefined ? 1 : v;
}

function sceneStyle(ctx, colouring) {
  var explain = ctx.explain, colourOf = colouring.colourOf, offFocus = colouring.offFocus;
  // Faint where the chart is not about it: structures it only measures against, and whatever a slider put out of play.
  var focus = scene.state.focus && scene.state.focus.object === scene.state.objectId ? scene.state.focus : null;
  var ghostly = function(item) {
    if (focus && !(item.entity === focus.entity && String(item.label) === focus.label)) return true;
    return !!explain && (!ctx.shown.has(item.entity) || item.dim === true || offFocus(item));
  };
  var asItem = function(item) {
    return { geometry: item.geometry, kind: item.kind, flat: item.flat, rgb: colourOf(item),
             offset: explodeOffset(item.polar, scene.state.explode), levels: item.levels, key: instanceKey(item) };
  };
  // Put out of play by a slider: grey. Only measured against: its own colour, faint.
  var asGhost = function(item) {
    var out = asItem(item);
    out.rgb = item.dim === true || offFocus(item) ? [0.62, 0.64, 0.68].map(toLinear)
      : toLinearRgb(litEntColour(item.entity));
    return out;
  };
  // What a distance is measured to: its own colour, see-through so the measured instances show against it.
  var isTarget = function(item){ return !!explain && (explain.targets || []).indexOf(item.entity) >= 0; };
  return { colourOf: colourOf, ghostly: ghostly, asItem: asItem, asGhost: asGhost, isTarget: isTarget };
}

/** The instances: solid, faint where the chart is not about them, and what a distance is measured to see-through. */
function sceneAddInstances(ctx, stage, style) {
  var THREE = stage.THREE;
  var drawn = ctx.loaded.instances.filter(function(i){ return !i.flat && !style.ghostly(i); });
  var solid = drawn.filter(function(i){ return opacityOf(i.entity) >= 0.99; }).map(style.asItem);
  // A structure the reader made see-through is drawn on its own, so its opacity is its own.
  var thinned = {};
  drawn.forEach(function(i) {
    if (opacityOf(i.entity) < 0.99) (thinned[i.entity] = thinned[i.entity] || []).push(style.asItem(i));
  });
  var faint = ctx.loaded.instances.filter(function(i){ return !i.flat && style.ghostly(i) && !style.isTarget(i); })
    .map(style.asGhost);
  var targetItems = ctx.loaded.instances.filter(function(i){ return !i.flat && style.isTarget(i); })
    .map(function(i) { var o = style.asItem(i); o.rgb = toLinearRgb(REFERENCE_COLOUR); return o; });

  // A plane has no surface to shade: same merge, built as LineSegments.
  var surfaces = mergeInstances(THREE, solid);
  if (surfaces) {
    var mesh = new THREE.Mesh(surfaces, new THREE.MeshPhongMaterial({
      vertexColors: true, side: THREE.DoubleSide, flatShading: false,
      // A grey specular washes out a saturated surface; near-black keeps the colour.
      shininess: 5, specular: 0x050505
    }));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    stage.scene.add(mesh);
    // The big meshes in it have levels of detail: refine them where the camera is close enough to tell.
    tilesAttach(ctx, stage, solid, mesh);
  }
  Object.keys(thinned).forEach(function(entity) {
    var part = mergeInstances(THREE, thinned[entity]);
    if (!part) return;
    var seen = new THREE.Mesh(part, new THREE.MeshPhongMaterial({
      vertexColors: true, side: THREE.DoubleSide, shininess: 5, specular: 0x050505,
      transparent: true, opacity: opacityOf(entity), depthWrite: false }));
    stage.scene.add(seen);
    tilesAttach(ctx, stage, thinned[entity], seen);
  });
  var faintSurfaces = mergeInstances(THREE, faint);
  if (faintSurfaces) {
    stage.scene.add(new THREE.Mesh(faintSurfaces, new THREE.MeshPhongMaterial({
      vertexColors: true, side: THREE.DoubleSide, shininess: 5, specular: 0x050505,
      transparent: true, opacity: 0.16, depthWrite: false })));
  }
  var outlines = mergeInstances(THREE, ctx.loaded.instances
    .filter(function(i){ return i.flat && !style.ghostly(i); }).map(style.asItem));
  if (outlines) {
    stage.scene.add(drawnLines(THREE, outlines));
  }
  var targetSurfaces = mergeInstances(THREE, targetItems);
  if (targetSurfaces) {
    stage.scene.add(new THREE.Mesh(targetSurfaces, new THREE.MeshPhongMaterial({
      vertexColors: true, side: THREE.DoubleSide, shininess: 20, specular: 0x0d0d10,
      transparent: true, opacity: 0.5, depthWrite: false })));
  }
  var faintOutlines = mergeInstances(THREE, ctx.loaded.instances
    .filter(function(i){ return i.flat && style.ghostly(i); }).map(style.asGhost));
  if (faintOutlines) {
    stage.scene.add(drawnLines(THREE, faintOutlines, 0.3));
  }
  sceneAddFocusBox(ctx, stage, style);
}

/** A box round the instance a chart's dot picked out, drawn over everything so a small one can be found. */
function sceneAddFocusBox(ctx, stage, style) {
  var focus = scene.state.focus;
  if (!focus || focus.object !== scene.state.objectId) return;
  var item = ctx.loaded.instances.find(function(i){ return i.entity === focus.entity && String(i.label) === focus.label; });
  if (!item || !item.geometry.positions.length) return;
  var THREE = stage.THREE, p = item.geometry.positions, shift = style.asItem(item).offset || [0, 0, 0];
  var box = new THREE.Box3();
  for (var i = 0; i + 2 < p.length; i += 3) box.expandByPoint(new THREE.Vector3(p[i] + shift[0], p[i + 1] + shift[1], p[i + 2] + shift[2]));
  // A margin of a tenth of the cell's own extent, at least, so a speck is not drawn as a point.
  var cell = new THREE.Box3().setFromObject(stage.scene), reach = cell.isEmpty() ? 0 : cell.getSize(new THREE.Vector3()).length();
  box.expandByVector(new THREE.Vector3(1, 1, 1).multiplyScalar(Math.max(reach * 0.01, box.getSize(new THREE.Vector3()).length() * 0.15)));
  var helper = new THREE.Box3Helper(box, 0x111827);
  helper.material.depthTest = false;
  helper.material.transparent = true;
  helper.renderOrder = 10;
  stage.scene.add(helper);
}

/** The middle of a geometry's bounding box. */
function boxCentre(geometry) {
  var p = geometry.positions, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (var i = 0; i + 2 < p.length; i += 3) {
    for (var k = 0; k < 3; k++) { if (p[i + k] < lo[k]) lo[k] = p[i + k]; if (p[i + k] > hi[k]) hi[k] = p[i + k]; }
  }
  return [0, 1, 2].map(function(k){ return (lo[k] + hi[k]) / 2; });
}

/**
 * Where each whole-structure mask goes when the explode slider is up: out from the object's middle by its distance from it.
 * A mask has no direction of its own, so it takes the one from the bounding mask's middle (or else all of them) to its own.
 * The bounding mask stays where it is.
 */
function maskOffsets(ctx) {
  var factor = scene.state.explode, out = new Map();
  var bounding = boundingMaskName();
  var masks = ctx.loaded.masks.filter(function(m){ return !m.flat; });
  if (!factor || !masks.length) return out;
  var centres = new Map(masks.map(function(m){ return [m, boxCentre(m.geometry)]; }));
  var whole = masks.find(function(m){ return bounding != null && m.entity === String(bounding); });
  var middle = whole ? centres.get(whole) : [0, 1, 2].map(function(k) {
    return masks.reduce(function(sum, m){ return sum + centres.get(m)[k]; }, 0) / masks.length; });
  masks.forEach(function(m) {
    out.set(m, m === whole ? [0, 0, 0] : [0, 1, 2].map(function(k){ return (centres.get(m)[k] - middle[k]) * factor; }));
  });
  return out;
}

/** The whole-structure masks. Only the one that bounds the object is see-through; the rest are shapes of their own. */
function sceneAddMasks(ctx, stage, style) {
  var THREE = stage.THREE, explain = ctx.explain;
  // Only the bounding mask is see-through; drawn solid it would hide everything inside. The others are drawn solid, never merged.
  // In a plane a boundary line does the enclosing.
  var bounding = boundingMaskName();
  // The structure with the fewest vertices is drawn nearest: a part (sheets, tubules) shows over the whole it sits in (the ER).
  var bySize = ctx.loaded.masks.slice().sort(function(a, b){ return b.geometry.positions.length - a.geometry.positions.length; });
  var shifts = maskOffsets(ctx);
  ctx.loaded.masks.forEach(function(mask) {
    var rank = bySize.indexOf(mask);
    var shift = shifts.get(mask) || [0, 0, 0];
    // The refined tiles of a big mask are painted the colour its coarse surface has: the one the legend names.
    var rgb = explain ? toLinearRgb(((explain.targets || []).indexOf(mask.entity) >= 0) ? REFERENCE_COLOUR : litEntColour(mask.entity)) : style.colourOf(mask);
    var geometry = mergeInstances(THREE, [{ geometry: mask.geometry, rgb: rgb }]);
    if (!geometry) return;
    var asContext = style.ghostly(mask);
    if (mask.flat) {
      stage.scene.add(drawnLines(THREE, geometry, asContext ? 0.3 : 0.55));
      return;
    }
    var encloses = bounding != null && mask.entity === String(bounding);
    var seeThrough = encloses || asContext;
    var mine = opacityOf(mask.entity);
    var targeted = !!explain && (explain.targets || []).indexOf(mask.entity) >= 0;
    var surface = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({
      vertexColors: true, side: THREE.DoubleSide,
      shininess: 5, specular: 0x050505,
      transparent: seeThrough || mine < 0.99,
      opacity: (encloses ? (targeted ? 0.3 : 0.12) : targeted ? 0.5 : asContext ? 0.16 : 1) * mine,
      depthWrite: !seeThrough && mine >= 0.99,
      // Structures sharing a membrane put surfaces in the same place. Offset by rank so the smallest wins (z-fighting).
      // A larger step buries what lies behind a surface by that much.
      polygonOffset: true, polygonOffsetFactor: -rank, polygonOffsetUnits: -40 * rank
    }));
    if (!seeThrough && mine >= 0.99) { surface.castShadow = true; surface.receiveShadow = true; }
    surface.position.set(shift[0], shift[1], shift[2]);
    stage.scene.add(surface);
    // A big mask has levels of detail too: refined where the camera is close, like the instances.
    if (!mask.flat && mask.levels) tilesAttach(ctx, stage, [{ levels: mask.levels, key: mask.entity + '|mask', offset: shift,
      rgb: rgb }], surface);
  });
}

// Above this many triangles in the scene the shadow pass is left out; a frame of it costs as much as the picture itself.
var SHADOW_TRIANGLES = 1500000;

/** The triangles the shown structures' stored meshes hold (refined tiles come on top). */
function sceneTriangles(ctx) {
  var n = 0;
  ctx.loaded.instances.concat(ctx.loaded.masks).forEach(function(item) {
    if (!item.flat && item.geometry && item.geometry.indices) n += item.geometry.indices.length / 3;
  });
  return n;
}

/** Paint what is loaded, with the current colouring and explode factor. */
function scenePaint(ctx) {
  saveUrlState();
  var stage = scene.stage;
  if (!stage || !ctx.loaded || !ctx.isLatest()) return;
  tilesReset(stage);
  stage.clear();
  sceneApplyThreshold(ctx);
  var style = sceneStyle(ctx, sceneColouring(ctx));
  sceneAddInstances(ctx, stage, style);
  sceneAddMasks(ctx, stage, style);

  scenePaintOverlay(ctx, false);
  sceneApplyMorph(ctx);
  stage.frameShadow();
  stage.draw();
  // A scene of millions of triangles is drawn once, not twice: the shadow pass goes (the light still shades it).
  stage.shadows(sceneTriangles(ctx) <= SHADOW_TRIANGLES);
  // The cell turns only when the reader's Rotate button is on.
  stage.spin(scene.state.spin);
  ctx.onPainted();
}
