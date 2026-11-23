// ── painting the scene: which instances are faint, how each is coloured, and the meshes themselves ──────
//
// Every function takes the `ctx` of the render (see sceneBegin in dock.js). `scenePaint` is the entry point; what the
// readout under the viewer says is explain-panel.js's, and it is told when a paint has finished through `ctx.onPainted`.

/**
 * Remove the polarity overlay from the stage, so a slider can swap it alone. The overlay lives on the
 * stage, which outlasts a render, so one left by the last render is still in the scene.
 */
function sceneClearOverlay() {
  var stage = _objectStage;
  if (!stage || !stage.overlay) return;
  stage.scene.remove(stage.overlay);
  stage.overlay.traverse(function(node) {
    if (node.geometry) node.geometry.dispose();
    if (node.material) node.material.dispose();
  });
  stage.overlay = null;
}

/**
 * Each group's closest approach to what the chart measures it against: the nearest any member
 * gets to each structure, and - for two structures - the larger of the two. Null for an
 * instance touching nothing, which is not a group, and for a group with no value.
 */
function sceneGroupReach(ctx) {
  var items = ctx.loaded.instances.filter(function(i){ return i.entity === ctx.subject; });
  var groups = contactGroups(items.map(instanceKey), ctx.loaded.edges);
  var columns = (ctx.explain.metrics || []).length, best = new Map();
  items.forEach(function(item) {
    var root = groups.rootOf(instanceKey(item));
    var row = best.get(root);
    if (!row) { row = []; for (var j = 0; j < columns; j++) row.push(Infinity); best.set(root, row); }
    (item.vals || []).forEach(function(v, j){ if (v !== null && isFinite(v) && v < row[j]) row[j] = v; });
  });
  var values = new Map();
  best.forEach(function(row, root) {
    var done = groups.sizeOfRoot(root) >= 2 && row.length && row.every(isFinite);
    values.set(root, done ? Math.max.apply(null, row) : null);
  });
  return { values: values, groups: groups };
}

/** The closest approach half of the random groups of size k get beyond: the chance level a group is scored against. */
function sceneTypicalReach(pool, k) {
  for (var i = 0; i < pool.length; i++) if (baselineScore(pool, k, pool[i]) <= 0.5) return pool[i];
  return pool[pool.length - 1];
}

/**
 * What the baseline chart plots, for each group on show: the share of same-size groups it beats
 * (the pool being this cell's instances of the structure, measured to the same target), beside its own
 * closest approach and the one a group of that size typically has. Null for a group with no value.
 */
function sceneGroupScores(ctx) {
  var reach = sceneGroupReach(ctx), pool = [], typical = {}, scores = new Map();
  ctx.loaded.instances.forEach(function(i) {
    if (i.entity === ctx.subject && i.vals && i.vals[0] !== null && isFinite(i.vals[0])) pool.push(i.vals[0]);
  });
  pool.sort(function(a, b){ return a - b; });
  reach.values.forEach(function(v, root) {
    var k = reach.groups.sizeOfRoot(root), score = v === null ? null : baselineScore(pool, k, v);
    if (score === null) { scores.set(root, null); return; }
    if (!(k in typical)) typical[k] = sceneTypicalReach(pool, k);
    scores.set(root, { score: score * 100, reach: v, size: k, typical: typical[k] });
  });
  return { scores: scores, groups: reach.groups };
}

/**
 * Which instances a chart's slider has put out of play.
 *
 * A chart about "at most this far" or "within this angle" is a count of the instances
 * that qualify, so the ones that do not are drawn faint and kept: they are
 * still there, and where they sit is part of the picture.
 */
function sceneApplyThreshold(ctx) {
  if (!ctx.explain || !ctx.loaded) return;
  var subjects = ctx.loaded.instances.filter(function(i){ return i.entity === ctx.subject; });
  subjects.forEach(function(item){ item.dim = false; });
  if (ctx.explain.kind === 'polarity') {
    // Only the rose puts instances out of play - those outside the wedge. The others turn
    // the whole cell into a chart, and leave none behind.
    if (!ctx.loaded.frame || ctx.explain.aspect !== 'angle') return;
    var counted = new Set();
    ctx.loaded.frame.units.forEach(function(u) {
      if (!u.item) return;
      u.item.dim = polarBinOf(u.angle) !== sceneState.wedge;
      counted.add(u.item);
    });
    // Without a direction there is nothing to be inside the wedge.
    subjects.forEach(function(item){ if (!counted.has(item)) item.dim = true; });
  } else if (ctx.explain.kind === 'group' && groupHasReach(ctx.explain.aspect)) {
    // Only groups have a closest approach: what touches nothing is out of play, and so is a
    // group further than the slider's value.
    var reach = sceneGroupReach(ctx);
    subjects.forEach(function(item) {
      var v = reach.values.get(reach.groups.rootOf(instanceKey(item)));
      item.dim = v === null || v === undefined || (sceneState.threshold !== null && v > sceneState.threshold);
    });
  } else if (sceneState.colourBy === 'metric') {
    // An instance with no value is faint, never painted a colour of the scale; and past the
    // slider's value it is faint too.
    subjects.forEach(function(item) {
      item.dim = item.metric === null || !isFinite(item.metric)
        || (sceneState.threshold !== null && item.metric > sceneState.threshold);
    });
  }
}

/** Draw the polarity arrows and cone over the meshes. Cheap, so a slider can call it live. */
function scenePaintOverlay(ctx, andDraw) {
  var stage = _objectStage;
  if (!stage || !ctx.loaded || !ctx.isLatest()) return;
  sceneClearOverlay();
  if (ctx.explain && ctx.explain.kind === 'polarity' && ctx.loaded.frame) {
    var colours = {};
    polarSubjects(ctx.explain.ref).concat([ctx.explain.ref]).forEach(function(n){ colours[n] = litEntColour(n); });
    stage.overlay = polarityOverlay(stage.THREE, ctx.loaded.frame, {
      aspect: ctx.explain.aspect, wedge: sceneState.wedge || 0, t: sceneState.t,
      planar: PLANAR, radiusMode: ctx.explain.radius, colour: litEntColour(ctx.explain.structure),
      colours: colours, refName: ctx.explain.ref });
    stage.scene.add(stage.overlay);
  }
  if (andDraw !== false) stage.draw();
}

/**
 * Turn the cell into the chart, as far as the slider says: the whole cell rotated until the
 * chart's plane faces the camera, the cell itself fading as the points that stand for it
 * take over, and the camera swinging round to look at it square on. Put back, camera
 * included, when the slider is.
 */
function sceneApplyMorph(ctx) {
  var stage = _objectStage;
  if (!stage) return;
  var morph = ctx.explain && ctx.explain.kind === 'polarity' && POLAR_FLATTENS[ctx.explain.aspect]
    && ctx.loaded && ctx.loaded.frame;
  if (!morph) {
    stage.setPose(null);
    stage.fade(1);
    if (stage.morphFrom) { stage.view(stage.morphFrom, false); stage.morphFrom = null; }
    return;
  }
  var t = sceneState.t;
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
  var stage = _objectStage;
  if (!stage || !ctx.loaded || !ctx.isLatest()) return;
  scenePaintOverlay(ctx, false);
  sceneApplyMorph(ctx);
  stage.draw();
}

/** Colour by the value of a metric, on a ramp whose ends are the instances on screen. */
function sceneColourByMetric(ctx, inSubject) {
  var explain = ctx.explain, colourOf;
  var values = inSubject.map(function(i){ return i.metric; }).filter(function(v){ return v !== null && isFinite(v); });
  // The ends are the 2nd and 98th percentile, not the extremes: a few very large instances would otherwise leave all the
  // others one colour. A positive metric that spans more than a factor of thirty is spread on a log scale for the same reason.
  var sorted = values.slice().sort(function(a, b){ return a - b; });
  var at = function(q){ return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0; };
  // A chart being explained keeps its own full range.
  var low = explain ? at(0) : at(0.02), high = explain ? at(1 - 1e-9) : at(0.98);
  var logged = !explain && low > 0 && high / low > 30;
  var place = function(v){ return logged ? Math.log(v) : v; };
  var span = place(high) - place(low) || 1;
  var byDistance = !!explain && (explain.kind === 'distance' || explain.kind === 'both');
  var ramp = byDistance ? distRampAt : viridisAt;
  colourOf = function(item) {
    return isFinite(item.metric) && item.metric !== null
      ? ramp(Math.min(1, Math.max(0, (place(Math.max(item.metric, logged ? low : -Infinity)) - place(low)) / span))) : [0.4, 0.4, 0.4].map(toLinear);
  };
  // Which colour was which value, from the instances actually on screen.
  if (values.length) {
    ctx.rampHost.appendChild(colourRamp({
      label: explain && explain.valueLabel ? explain.valueLabel : labelFor(sceneState.metric),
      low: low, high: high, ramp: byDistance ? 'distance' : 'viridis' }));
  }
  return colourOf;
}

/** Colour by contact group: by size, by how close a group gets to a structure, or in-or-out of a group. The group on show
 *  keeps its colour and every other instance goes grey. */
function sceneColourByGroup(ctx, inSubject) {
  var explain = ctx.explain, colourOf, offFocus = function(){ return false; };
  var keys = inSubject.map(instanceKey);
  var groups = contactGroups(keys, ctx.loaded.edges);
  var aspect = explain && explain.kind === 'group' ? explain.aspect : 'size';
  var alone = [0.34, 0.37, 0.42].map(toLinear);
  var rootOfItem = function(item){ return groups.rootOf(instanceKey(item)); };
  if (aspect === 'share') {
    // In a group or not, and nothing more: the chart is the share that are.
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
    // By size, on the report's one colour scale: what the group charts plot is how large
    // groups are, and a palette of arbitrary colours says only that there are several. A
    // single network that holds nearly everything is then one colour, and the small groups
    // beside it are another.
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
  // Every group is coloured by the metric; the menu under the scene picks one to stand out, and
  // every other instance of the structure goes faint.
  if (explain && explain.kind === 'group' && aspect !== 'share') {
    var order = [], seen = {};
    keys.forEach(function(k) {
      var root = groups.rootOf(k);
      if (!seen[root] && groups.sizeOfRoot(root) >= 2) { seen[root] = true; order.push(root); }
    });
    var scoredGroups = aspect === 'baseline' ? sceneGroupScores(ctx).scores : null;
    var rank = function(root) {
      if (scoredGroups) return scoredGroups.get(root) ? -scoredGroups.get(root).score : Infinity;
      if (aspect === 'size' || !aspect) return -groups.sizeOfRoot(root);
      var v = sceneGroupReach(ctx).values.get(root);
      return v === null || v === undefined ? Infinity : v;
    };
    order.sort(function(a, b){ return rank(a) - rank(b); });
    // The groups change with the contact gap: a pick that no longer exists falls back to all.
    if (sceneState.groupAt !== null && sceneState.groupAt >= order.length) sceneState.groupAt = null;
    if (sceneState.groupAt !== null) {
      var focus = order[sceneState.groupAt];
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
  // Colours come from the report's full structure list, not the drawn subset, so turning a
  // structure off does not recolour the ones left.
  var colourOf;
  var offFocus = function(){ return false; };
  ctx.rampHost.replaceChildren();
  var inSubject = ctx.loaded.instances.filter(function(item){
    return !ctx.explain || item.entity === ctx.subject;
  });
  if (sceneState.colourBy === 'metric') {
    colourOf = sceneColourByMetric(ctx, inSubject);
  } else if (sceneState.colourBy === 'group') {
    var byGroup = sceneColourByGroup(ctx, inSubject);
    colourOf = byGroup.colourOf;
    offFocus = byGroup.offFocus;
  } else if (ctx.explain && ctx.explain.kind === 'polarity' && ctx.explain.aspect === 'angle') {
    // What lies in the wedge is the subject of the picture, so it is in a strong colour of its own and the wedge is behind it.
    var inWedge = toLinearRgb(POLAR_FOCUS_COLOUR);
    colourOf = function(item){ return item.entity === ctx.subject ? inWedge : toLinearRgb(litEntColour(item.entity)); };
  } else {
    colourOf = function(item){ return toLinearRgb(litEntColour(item.entity)); };
  }
  return { colourOf: colourOf, offFocus: offFocus };
}

/** What a painted item looks like: its colour, whether it is faint, and whether it is what a distance is measured to. */
function sceneStyle(ctx, colouring) {
  var explain = ctx.explain, colourOf = colouring.colourOf, offFocus = colouring.offFocus;
  // Faint where the chart being explained is not about it: the structures it only
  // measures against, and whatever a slider has put out of play.
  var ghostly = function(item) {
    return !!explain && (!ctx.shown.has(item.entity) || item.dim === true || offFocus(item));
  };
  var asItem = function(item) {
    return { geometry: item.geometry, kind: item.kind, flat: item.flat, rgb: colourOf(item),
             offset: explodeOffset(item.polar, sceneState.explode), levels: item.levels, key: instanceKey(item) };
  };
  // Put out of play by a slider: grey. Only measured against: its own colour, faint.
  var asGhost = function(item) {
    var out = asItem(item);
    out.rgb = item.dim === true || offFocus(item) ? [0.62, 0.64, 0.68].map(toLinear)
      : toLinearRgb(litEntColour(item.entity));
    return out;
  };
  // What a distance is measured to: its own colour (the one it has in every legend), see-through
  // so the instances measured can be seen against it, and unmistakably there.
  var isTarget = function(item){ return !!explain && (explain.targets || []).indexOf(item.entity) >= 0; };
  return { colourOf: colourOf, ghostly: ghostly, asItem: asItem, asGhost: asGhost, isTarget: isTarget };
}

/** The instances: solid, faint where the chart is not about them, and what a distance is measured to see-through. */
function sceneAddInstances(ctx, stage, style) {
  var THREE = stage.THREE;
  var solid = ctx.loaded.instances.filter(function(i){ return !i.flat && !style.ghostly(i); })
    .map(style.asItem);
  var faint = ctx.loaded.instances.filter(function(i){ return !i.flat && style.ghostly(i) && !style.isTarget(i); })
    .map(style.asGhost);
  var targetItems = ctx.loaded.instances.filter(function(i){ return !i.flat && style.isTarget(i); })
    .map(function(i) { var o = style.asItem(i); o.rgb = toLinearRgb(REFERENCE_COLOUR); return o; });

  // A plane has no surface to shade: same merge, built as LineSegments.
  var surfaces = mergeInstances(THREE, solid);
  if (surfaces) {
    var mesh = new THREE.Mesh(surfaces, new THREE.MeshPhongMaterial({
      vertexColors: true, side: THREE.DoubleSide, flatShading: false,
      // A grey specular makes a saturated surface look chalky. It adds the same amount to all three channels, so the
      // brightest faces, the ones being looked at, lose their chroma. With a grey specular the highlights come back
      // at a third of the saturation they were handed. A nearly black specular keeps the sheen and the colour.
      shininess: 5, specular: 0x050505
    }));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    stage.scene.add(mesh);
    // The big meshes in it have levels of detail: refine them where the camera is close enough to tell.
    tilesAttach(ctx, stage, solid, mesh);
  }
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
 * Where each whole-structure mask goes when the explode slider is up: out from the middle of the object by its own
 * distance from it, as an instance goes along its direction. A mask is one piece with no direction of its own, so
 * its direction is the one from the object's middle (the mask that bounds it, or else all of them) to its own middle.
 * The mask that bounds the object stays where it is.
 */
function maskOffsets(ctx) {
  var factor = sceneState.explode, out = new Map();
  var bounding = (OBJECTS[0] || {}).object_mask_name;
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
  // Only the mask that bounds the object is see-through, and it has to be: it encloses
  // everything else, so drawn solid it is the only thing you would see. The other
  // whole-structure masks are shapes in their own right and are drawn like the instances
  // are - solid, shaded, and lit. Never merged, so each keeps its own material.
  // In a plane a boundary line does the enclosing job without any transparency.
  var bounding = (OBJECTS[0] || {}).object_mask_name;
  // The structure with the fewest vertices is drawn nearest: a part (sheets, tubules) shows over the whole it sits in (the ER).
  var bySize = ctx.loaded.masks.slice().sort(function(a, b){ return b.geometry.positions.length - a.geometry.positions.length; });
  var shifts = maskOffsets(ctx);
  ctx.loaded.masks.forEach(function(mask) {
    var rank = bySize.indexOf(mask);
    var shift = shifts.get(mask) || [0, 0, 0];
    var geometry = mergeInstances(THREE, [{ geometry: mask.geometry,
      rgb: explain ? toLinearRgb(((explain.targets || []).indexOf(mask.entity) >= 0) ? REFERENCE_COLOUR : litEntColour(mask.entity)) : style.colourOf(mask) }]);
    if (!geometry) return;
    var asContext = style.ghostly(mask);
    if (mask.flat) {
      stage.scene.add(drawnLines(THREE, geometry, asContext ? 0.3 : 0.55));
      return;
    }
    var encloses = bounding != null && mask.entity === String(bounding);
    var seeThrough = encloses || asContext;
    var targeted = !!explain && (explain.targets || []).indexOf(mask.entity) >= 0;
    var surface = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({
      vertexColors: true, side: THREE.DoubleSide,
      shininess: 5, specular: 0x050505,
      transparent: seeThrough, opacity: encloses ? (targeted ? 0.3 : 0.12) : targeted ? 0.5 : asContext ? 0.16 : 1,
      depthWrite: !seeThrough,
      // Structures that share a membrane (the ER and its sheets and tubules) put surfaces in the same place, and the
      // depth buffer then picks a winner pixel by pixel.
      // The camera's depth range gives about a nanometre per unit here, and the meshes of one membrane differ by some
      // tens of nanometres. A step of a few dozen units therefore makes the smallest structure win where they meet.
      // A larger step buries whatever lies behind a surface by that much.
      polygonOffset: true, polygonOffsetFactor: -rank, polygonOffsetUnits: -40 * rank
    }));
    if (!seeThrough) { surface.castShadow = true; surface.receiveShadow = true; }
    surface.position.set(shift[0], shift[1], shift[2]);
    stage.scene.add(surface);
    // A big mask has levels of detail too: refined where the camera is close, like the instances.
    if (!mask.flat && mask.levels) tilesAttach(ctx, stage, [{ levels: mask.levels, key: mask.entity + '|mask', offset: shift,
      rgb: style.colourOf(mask) }], surface);
  });
}

/** Paint what is loaded, with the current colouring and explode factor. */
function scenePaint(ctx) {
  var stage = _objectStage;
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
  // Still pictures spin gently; a chart being explained holds still, so what the slider
  // does is the only thing that moves.
  stage.spin(!ctx.explain);
  ctx.onPainted();
}
