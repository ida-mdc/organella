/**
 * What is drawn over the cell for one polarity chart, in a group so a slider can swap it without touching the meshes.
 * `o.aspect` says which chart. All have the centre and the arrow to the reference. Each adds:
 *   - rose: a line to every instance, and the shell of angles one wedge stands for.
 *   - the two indices: the average direction as an arrow R long, reaching V along the axis. Lines shorten to unit length.
 *   - the three plots: a point per instance and the chart's grid. `o.t` moves both from the cell to the chart.
 * `d` below is what every piece draws with: three.js, the group, the frame and the options, and the sizes they set.
 */
function polarityOverlay(THREE, frame, o) {
  var L = frame.reach * 1.1;
  var d = {
    THREE: THREE, group: new THREE.Group(), frame: frame, o: o, c: frame.centre, a: frame.axis, L: L,
    // The wedge is a pale opaque solid drawn first; see-through objects draw later and would cover the instances.
    fill: new THREE.Color('#d9dce1'), rim: new THREE.Color('#a3abb6'),
    layout: POLAR_LAYOUTS[o.aspect], head: Math.max(L * 0.05, 1e-6)
  };
  if (o.aspect === 'angle') {
    if (o.planar) overlayPlanarSectors(d);
    else overlayConeShell(d);
  }
  if (d.layout) overlayChart(d);
  overlayReferenceArrow(d);
  if ((o.aspect === 'angle' || o.aspect === 'index') && frame.mean && frame.R > 0.01) overlayAverage(d);
  if (o.aspect === 'index' && frame.mean && frame.R > 0.01) overlayAxisReach(d);

  var dot = new THREE.Mesh(new THREE.SphereGeometry(d.head * 0.7, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0x1b222b, depthTest: false }));
  dot.position.copy(overlayVec(d, d.c));
  dot.renderOrder = 8;
  d.group.add(dot);
  return d.group;
}

function overlayVec(d, p) { return new d.THREE.Vector3(p[0], p[1], p[2]); }

/** A point `along` the axis and `up` the plot's second direction from the centre. */
function overlayPlotAt(d, x, y) {
  var c = d.c, a = d.a, u = d.frame.u;
  return [c[0] + a[0] * x + u[0] * y, c[1] + a[1] * x + u[1] * y, c[2] + a[2] * x + u[2] * y];
}

/** Text for arrows and rings; colour is only for structures. */
function overlayText(d, text, p, colour, width, opacity) {
  var THREE = d.THREE;
  // Drawn at twice the shown size on a canvas as wide as the words, so it is sharp and not cut.
  var canvas = document.createElement('canvas');
  var g2 = canvas.getContext('2d');
  g2.font = '600 68px system-ui, sans-serif';
  var wide = Math.max(768, Math.ceil(g2.measureText(text).width) + 40);
  canvas.width = wide; canvas.height = 144;
  g2.font = '600 68px system-ui, sans-serif';
  g2.textAlign = 'center'; g2.textBaseline = 'middle';
  g2.lineJoin = 'round'; g2.lineWidth = 9; g2.strokeStyle = 'rgba(255,255,255,.9)'; g2.strokeText(text, wide / 2, 76);
  g2.fillStyle = colour; g2.fillText(text, wide / 2, 76);
  var texture = new THREE.CanvasTexture(canvas);
  var sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture,
    depthTest: false, transparent: true, opacity: opacity === undefined ? 1 : opacity }));
  sprite.position.set(p[0], p[1], p[2]);
  sprite.scale.set(width * wide / 768, width * 144 / 768, 1);
  sprite.renderOrder = 12;
  d.group.add(sprite);
}

/** A diamond that always faces the viewer; a flat solid seen edge-on is a sliver. */
function overlayDiamond(d, p, colour, half, opacity, outlined, order) {
  var THREE = d.THREE;
  var canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  var g2 = canvas.getContext('2d');
  g2.beginPath();
  g2.moveTo(64, 6); g2.lineTo(122, 64); g2.lineTo(64, 122); g2.lineTo(6, 64); g2.closePath();
  g2.fillStyle = colour; g2.fill();
  if (outlined) { g2.lineJoin = 'round'; g2.lineWidth = 8; g2.strokeStyle = '#1b222b'; g2.stroke(); }
  var sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas),
    depthTest: false, transparent: true, opacity: opacity }));
  sprite.position.set(p[0], p[1], p[2]);
  sprite.scale.set(half * 2, half * 2, 1);
  sprite.renderOrder = order;
  d.group.add(sprite);
}

function overlayLine(d, points, colour, opacity, parent) {
  var THREE = d.THREE;
  var geometry = new THREE.BufferGeometry().setFromPoints(points.map(function(p){ return overlayVec(d, p); }));
  var made = new THREE.Line(geometry, new THREE.LineBasicMaterial({
    color: colour, transparent: opacity < 1, opacity: opacity, depthTest: false }));
  made.renderOrder = 4;
  (parent || d.group).add(made);
  return made;
}

function overlaySegments(d, pairs, colour, opacity) {
  var THREE = d.THREE;
  var positions = [];
  pairs.forEach(function(p){ positions.push(p[0][0], p[0][1], p[0][2], p[1][0], p[1][1], p[1][2]); });
  var geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  var made = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    color: colour, transparent: opacity < 1, opacity: opacity, depthTest: false }));
  made.renderOrder = 4;
  d.group.add(made);
  return made;
}

/** An arrow is a shaft and a head; a line is always one pixel wide, too thin for a short average. */
function overlayArrow(d, dir, length, colour, order, width) {
  var THREE = d.THREE, head = d.head;
  var shaft = Math.max(length - head * 1.6, 0);
  var material = new THREE.MeshBasicMaterial({ color: colour, depthTest: false });
  var made = new THREE.Group();
  var rod = new THREE.Mesh(new THREE.CylinderGeometry(head * width, head * width, shaft, 8),
                           material);
  rod.position.y = shaft / 2;
  var tip = new THREE.Mesh(new THREE.ConeGeometry(head * 0.55, head * 1.6, 14), material);
  tip.position.y = shaft + head * 0.8;
  made.add(rod, tip);
  made.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), overlayVec(d, dir).normalize());
  made.position.copy(overlayVec(d, d.c));
  made.traverse(function(node){ node.renderOrder = order; });
  return made;
}

/** An object drawn at `order`, before or after the others. */
function overlayOrdered(object, order) { object.renderOrder = order; return object; }

/** A point `radius` from the centre at `angle` from the axis, in the plane that `side` points across. */
function overlayRimPoint(d, angle, side, sign) {
  var c = d.c, dir = polAdded(polScaled(d.a, Math.cos(angle)), polScaled(side, sign * Math.sin(angle)));
  return [c[0] + dir[0] * d.L, c[1] + dir[1] * d.L, c[2] + dir[2] * d.L];
}

/** In a plane an angle from the axis is two sectors, one either side. Every bin is outlined, the one on show is filled. */
function overlayPlanarSectors(d) {
  var THREE = d.THREE, c = d.c, a = d.a, o = d.o;
  var binRad = Math.PI / POLAR_ANGLE_BINS, side = [-a[1], a[0], 0];
  var rimAt = function(tt, sign) { return overlayRimPoint(d, tt, side, sign); };
  var edges = [];
  for (var e = 0; e <= POLAR_ANGLE_BINS; e++) {
    [1, -1].forEach(function(sign){ edges.push([c, rimAt(e * binRad, sign)]); });
  }
  overlayOrdered(overlaySegments(d, edges, d.rim, 1), -1);
  [1, -1].forEach(function(sign) {
    var arc = [], fan = [], STEPS = 12;
    for (var n = 0; n <= STEPS; n++) arc.push(rimAt((o.wedge + n / STEPS) * binRad, sign));
    for (var m = 0; m < STEPS; m++) fan.push(c, arc[m], arc[m + 1]);
    var sector = new THREE.BufferGeometry();
    sector.setAttribute('position', new THREE.Float32BufferAttribute([].concat.apply([], fan), 3));
    var fill = new THREE.Mesh(sector, new THREE.MeshBasicMaterial({
      color: d.fill, side: THREE.DoubleSide, depthWrite: false, depthTest: false }));
    fill.renderOrder = -2;
    d.group.add(fill);
    overlayOrdered(overlayLine(d, [c].concat(arc, [c]), d.rim, 1), -1);
  });
}

/** The shell of angles between two cones about the axis: one wedge of the rose. */
function overlayConeShell(d) {
  var THREE = d.THREE, c = d.c, a = d.a, L = d.L, o = d.o;
  var loRad = o.wedge * Math.PI / POLAR_ANGLE_BINS, hiRad = loRad + Math.PI / POLAR_ANGLE_BINS;
  var across = acrossAxis(a);
  var K = 48, J = 4, rings = [];
  for (var j = 0; j <= J; j++) {
    var tt = loRad + (hiRad - loRad) * j / J, ring = [];
    for (var k = 0; k < K; k++) {
      var phi = 2 * Math.PI * k / K;
      var sideways = polAdded(polScaled(across[0], Math.cos(phi)), polScaled(across[1], Math.sin(phi)));
      var dir = polAdded(polScaled(a, Math.cos(tt)), polScaled(sideways, Math.sin(tt)));
      ring.push([c[0] + dir[0] * L, c[1] + dir[1] * L, c[2] + dir[2] * L]);
    }
    rings.push(ring);
  }
  var tri = [];
  for (var r = 1; r <= J; r++) {
    for (var q = 0; q < K; q++) {
      var q2 = (q + 1) % K;
      tri.push(rings[r - 1][q], rings[r - 1][q2], rings[r][q]);
      tri.push(rings[r - 1][q2], rings[r][q2], rings[r][q]);
    }
  }
  var shell = new THREE.BufferGeometry();
  shell.setAttribute('position', new THREE.Float32BufferAttribute([].concat.apply([], tri), 3));
  var body = new THREE.Mesh(shell, new THREE.MeshBasicMaterial({
    color: d.fill, side: THREE.DoubleSide, depthWrite: false, depthTest: false }));
  body.renderOrder = -2;
  d.group.add(body);
  [rings[0], rings[J]].forEach(function(rim) {
    var loop = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(rim.map(function(p){ return overlayVec(d, p); })),
      new THREE.LineBasicMaterial({ color: d.rim, depthTest: false }));
    d.group.add(overlayOrdered(loop, -1));
  });
}

/** How far a chart's points have come from the cell to the plot: `s0` and `sT` (eased) for the points, `kT` for a map's instances gathering into their structure. */
function overlayMorphState(d) {
  var o = d.o, t = o.t;
  var ease = function(x){ return x * x * (3 - 2 * x); };
  var collapses = o.aspect === 'map';
  var s0 = collapses ? Math.min(1, t / 0.6) : t;
  return { s0: s0, sT: ease(s0), kT: collapses ? ease(Math.max(0, Math.min(1, (t - 0.6) / 0.4))) : 0 };
}

/** The points that become the chart, its grid and its labels. */
function overlayChart(d) {
  var THREE = d.THREE, o = d.o, frame = d.frame;
  var whole = o.aspect === 'map' || o.aspect === 'cellmap';
  var p = Object.assign(overlayMorphState(d), {
    whole: whole, flat: !!POLAR_FLATTENS[o.aspect], R: frame.plotReach,
    gemSize: Math.max(frame.reach * 0.05, 1e-6),
    // A map has one point per structure: the instances gather into it. The circle and the scatter keep every instance.
    groups: whole ? frame.groups : [{ name: null, units: frame.units, diamond: frame.diamond }],
    colourOf: function(name) { return new THREE.Color((o.colours && name && o.colours[name]) || o.colour || '#1b222b'); }
  });
  p.label = function(text, x, y, colour, width) {
    overlayText(d, text, overlayPlotAt(d, x, y), colour, width, Math.min(1, p.sT * 1.5));
  };
  p.groups.forEach(function(g) { overlayGroupPoints(d, p, g); });
  overlayChartGrid(d, p);
  if (p.flat && d.layout === 'cart') overlayCartLabels(d, p);
  if (p.flat && p.whole) overlayMapLabels(d, p);
}

/** Where a group's diamond goes, a fraction `t` of the way. In the half plot it is the middle of the dots as drawn. */
function overlayDiamondSpot(d, g, t, out) {
  var o = d.o, frame = d.frame, a = d.a;
  if (d.layout === 'half') {
    var half = polarHalfCentre(g.units.map(function(u){ return u.angle; }),
                               g.units.map(function(u){ return polarPlotRadius(frame, u, o.radiusMode); }),
                               g.units.map(function(u){ return u.weight; }));
    if (half) {
      var n = a.map(function(v, k){ return Math.cos(half.angle) * v + Math.sin(half.angle) * frame.u[k]; });
      polarMorphPoint(frame, d.layout, n, half.radius, half.radius, t, out, 0);
      return;
    }
  }
  var radius = o.radiusMode === 'membrane' && g.diamond.depth != null && frame.depthReach != null
    ? frame.depthReach - g.diamond.depth : g.diamond.dist;
  polarMorphPoint(frame, d.layout, g.diamond.n, g.diamond.dist, radius, t, out, 0, g.diamond.theta);
}

/** One group's points, hidden at the start and faint at the end, and the cell's average for it once the cell starts turning into the plot. */
function overlayGroupPoints(d, p, g) {
  var THREE = d.THREE, o = d.o, frame = d.frame;
  var tint = p.colourOf(g.name);
  var target = null;
  if (g.diamond) {
    target = new Float32Array(3);
    overlayDiamondSpot(d, g, 1, target);
  }
  var coords = new Float32Array(g.units.length * 3);
  g.units.forEach(function(unit, i) {
    polarMorphPoint(frame, d.layout, unit.n, unit.dist,
                    polarPlotRadius(frame, unit, o.radiusMode), p.sT, coords, 3 * i);
    if (p.kT > 0 && target) {
      for (var q = 0; q < 3; q++) coords[3 * i + q] += (target[q] - coords[3 * i + q]) * p.kT;
    }
  });
  var dots = new THREE.BufferGeometry();
  dots.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
  var points = new THREE.Points(dots, new THREE.PointsMaterial({
    color: tint, size: 3.2, sizeAttenuation: false, transparent: true,
    opacity: Math.min(1, p.s0 * 6) * (1 - 0.88 * p.kT), depthTest: false }));
  points.renderOrder = 6;
  d.group.add(points);

  if (g.diamond && (d.layout === 'half' || d.layout === 'circle') && p.sT > 0.02) {
    var where = new Float32Array(3);
    overlayDiamondSpot(d, g, p.sT, where);
    overlayDiamond(d, where, '#' + new THREE.Color(tint).getHexString(),
                   p.gemSize * (0.8 + 0.7 * Math.max(p.sT, p.kT)), Math.min(1, p.sT * 3), true, 9);
  }
}

/** The chart's grid: rungs and a baseline for the scatter, rings and spokes for the circle and the half plot. None where the dots only move along their own directions. */
function overlayChartGrid(d, p) {
  var R = p.R, layout = d.layout, grid = [];
  var at = function(x, y){ return overlayPlotAt(d, x, y); };
  var arc = function(radius, from, to) {
    var pieces = [], steps = 48;
    for (var i = 0; i < steps; i++) {
      var s = from + (to - from) * i / steps, e = from + (to - from) * (i + 1) / steps;
      pieces.push([at(radius * Math.cos(s), radius * Math.sin(s)),
                   at(radius * Math.cos(e), radius * Math.sin(e))]);
    }
    return pieces;
  };
  if (!p.flat) {
    // No grid: the dots only move along their own directions.
  } else if (layout === 'cart') {
    grid.push([at(-R, 0), at(R, 0)], [at(-R, 0), at(-R, R)]);
    [1 / 3, 2 / 3, 1].forEach(function(f){ grid.push([at(-R, R * f), at(R, R * f)]); });
    [0, 1, 2, 3, 4].forEach(function(i) {
      var x = -R + 2 * R * i / 4;
      grid.push([at(x, 0), at(x, R)]);
    });
  } else {
    var sweep = layout === 'half' ? [0, Math.PI] : [0, 2 * Math.PI];
    [1 / 3, 2 / 3, 1].forEach(function(f){ grid = grid.concat(arc(R * f, sweep[0], sweep[1])); });
    grid.push([at(0, 0), at(R, 0)], [at(0, 0), at(0, R)]);
    if (layout === 'circle') grid.push([at(0, 0), at(-R, 0)], [at(0, 0), at(0, -R)]);
    else grid.push([at(0, 0), at(-R, 0)]);
  }
  if (grid.length) {
    var gridLines = overlaySegments(d, grid, 0x6b7c93, 0.75 * p.sT);
    gridLines.renderOrder = 3;
  }
}

/** The scatter's axes: the angle along the bottom, the distance up the side. */
function overlayCartLabels(d, p) {
  var R = p.R, o = d.o;
  var ink = '#1b222b', soft = '#3c4a5d';
  [[-R, '180°'], [0, '90°'], [R, '0°']].forEach(function(e) { p.label(e[1], e[0], -R * 0.1, ink, R * 0.6); });
  p.label('angle to ' + (o.refName || 'the reference') + '  (0° = towards it)', 0, -R * 0.24, ink, R * 0.65);
  [1 / 3, 2 / 3, 1].forEach(function(f) { p.label(fmtValue(R * f) + ' ' + U.len, -R * 0.84, R * f + R * 0.06, soft, R * 0.6); });
  p.label('distance from the ' + noun() + ' centre', -R * 0.45, R * 1.12, ink, R * 0.65);
}

/** The map's labels, its rings in distance (or depth) and the reference as a star on the 0° line. */
function overlayMapLabels(d, p) {
  var THREE = d.THREE, R = p.R, o = d.o, frame = d.frame;
  var inkText = '#1b222b', wide = R * 1.0;
  p.label('towards ' + (o.refName || 'the reference') + '  0°', R * 0.62, -R * 0.13, inkText, wide * 0.9);
  p.label('away  180°', -R * 0.78, -R * 0.13, inkText, wide * 0.7);
  p.label('90°', 0, R * 1.12, inkText, wide * 0.35);
  [1 / 3, 2 / 3, 1].forEach(function(f) {
    var value = o.radiusMode === 'membrane' && frame.depthReach
      ? frame.depthReach * (1 - f) : R * f;
    p.label(fmtValue(value) + ' ' + U.len + (o.radiusMode === 'membrane' ? ' in' : ''),
            R * 0.2, R * f, '#3c4a5d', wide * 0.5);
  });
  var starAt = new Float32Array(3);
  var refRadius = o.radiusMode === 'membrane' && frame.refDepth != null && frame.depthReach != null
    ? frame.depthReach - frame.refDepth : frame.refDist;
  polarMorphPoint(frame, d.layout, frame.axis, frame.refDist, refRadius, p.sT, starAt, 0);
  overlayDiamond(d, starAt, '#' + new THREE.Color(p.colourOf(o.refName)).getHexString(),
                 p.gemSize * 1.1, 1, true, 11);
}

/** The arrow from the centre to the reference, and its label unless the cell is turning into a chart that has its own. */
function overlayReferenceArrow(d) {
  var o = d.o, c = d.c, a = d.a, L = d.L;
  d.group.add(overlayArrow(d, a, L, 0x5a6e88, 6, 0.1));
  var flattened = POLAR_FLATTENS[o.aspect] ? o.t : 0;
  if (!POLAR_FLATTENS[o.aspect] || flattened < 0.05) {
    overlayText(d, 'towards ' + (o.refName || 'the reference') + '  0°',
                [c[0] + a[0] * L * 0.78, c[1] + a[1] * L * 0.78 + L * 0.09, c[2] + a[2] * L * 0.78], '#2b3644', L * 0.62);
  }
}

/** The average direction: an arrow R long, short when directions cancel; a thin ray reaches the rim and the label stands there. */
function overlayAverage(d) {
  var c = d.c, L = d.L, frame = d.frame;
  overlayLine(d, [c, [c[0] + frame.mean[0] * L, c[1] + frame.mean[1] * L, c[2] + frame.mean[2] * L]], 0x1b222b, 0.8);
  d.group.add(overlayArrow(d, frame.mean, frame.R * L, 0x1b222b, 7, 0.26));
  overlayText(d, 'average  R ' + fmtIndex(frame.R), [c[0] + frame.mean[0] * L * 1.04, c[1] + frame.mean[1] * L * 1.04 - L * 0.08,
              c[2] + frame.mean[2] * L * 1.04], '#1b222b', L * 0.5);
}

/** V: the average's reach along the axis, dropped from the arrow's tip. */
function overlayAxisReach(d) {
  var THREE = d.THREE, c = d.c, a = d.a, L = d.L, frame = d.frame;
  var tip = [c[0] + frame.mean[0] * frame.R * L, c[1] + frame.mean[1] * frame.R * L,
             c[2] + frame.mean[2] * frame.R * L];
  var foot = [c[0] + a[0] * frame.V * L, c[1] + a[1] * frame.V * L, c[2] + a[2] * frame.V * L];
  overlayLine(d, [tip, foot], 0x1b222b, 0.9);
  var bar = overlayLine(d, [c, foot], 0x1b222b, 1);
  bar.material.linewidth = 2;
  var mark = new THREE.Mesh(new THREE.SphereGeometry(d.head * 0.45, 12, 8),
    new THREE.MeshBasicMaterial({ color: 0x1b222b, depthTest: false }));
  mark.position.set(foot[0], foot[1], foot[2]);
  overlayText(d, 'V ' + fmtIndex(frame.V), [foot[0], foot[1] - L * 0.1, foot[2]], '#1b222b', L * 0.4);
  mark.renderOrder = 9;
  d.group.add(mark);
}

/** Which way a chart lays the instances out. */
var POLAR_LAYOUTS = { map: 'half', cellmap: 'circle', where: 'cart', index: 'unit' };

/** The ones that lay the cell flat into a chart, and so turn it to face the camera. */
var POLAR_FLATTENS = { map: true, cellmap: true, where: true };

/** The radius the chart plots for one reading: its distance, or its depth read to the boundary. */
function polarPlotRadius(frame, unit, radiusMode) {
  if (radiusMode === 'membrane' && unit.depth != null && frame.depthReach != null) {
    // The boundary at the rim, the deepest in the middle.
    return frame.depthReach - unit.depth;
  }
  return unit.dist;
}

/**
 * Where one direction and distance is, a fraction `t` of the way from the cell (0) to the chart (1).
 *   `half`    angle to the axis against distance: turned about the axis into the half plane of `axis` and `u`.
 *   `circle`  the angle once projected onto that plane, at its distance.
 *   `cart`    angle across, distance up. `circle` and `cart` move in a straight line.
 * `centreTheta`, where given, is the angle a diamond takes in `circle` instead of its direction's own.
 * Writes x, y, z into `out` at `at`.
 */
function polarMorphPoint(frame, layout, n, dist, radius, t, out, at, centreTheta) {
  var c = frame.centre, a = frame.axis, u = frame.u, w = frame.w;
  var na = polDot(n, a), nu = polDot(n, u), nw = polDot(n, w);
  var k;
  if (layout === 'half') {
    var r = dist + (radius - dist) * t;
    var cone = Math.acos(Math.max(-1, Math.min(1, na)));
    var phi = Math.atan2(nw, nu) * (1 - t);
    var side = Math.sin(cone);
    for (k = 0; k < 3; k++) {
      out[at + k] = c[k] + r * (na * a[k] + side * (Math.cos(phi) * u[k] + Math.sin(phi) * w[k]));
    }
    return;
  }
  if (layout === 'unit') {
    // Out along its direction to one common distance: R and V ignore distance.
    var common = frame.reach * 1.1, reachNow = dist + (common - dist) * t;
    for (k = 0; k < 3; k++) out[at + k] = c[k] + n[k] * reachNow;
    return;
  }
  var along, up;
  if (layout === 'cart') {
    var coneAngle = Math.acos(Math.max(-1, Math.min(1, na)));
    var span = frame.plotReach;
    along = span - (coneAngle / Math.PI) * 2 * span;
    up = radius;
  } else {
    var theta = centreTheta != null ? centreTheta : Math.atan2(nu, na);
    along = radius * Math.cos(theta);
    up = radius * Math.sin(theta);
  }
  for (k = 0; k < 3; k++) {
    var here = c[k] + dist * n[k];
    var there = c[k] + along * a[k] + up * u[k];
    out[at + k] = here + (there - here) * t;
  }
}

/** The turn that lays the plot's plane flat to the camera (axis right, `u` up, `w` towards the viewer), a fraction `t` of the way, about the centre. */
function polarMorphPose(THREE, frame, t) {
  var a = frame.axis, u = frame.u, w = frame.w, c = frame.centre;
  var turn = new THREE.Matrix4().set(a[0], a[1], a[2], 0, u[0], u[1], u[2], 0,
                                     w[0], w[1], w[2], 0, 0, 0, 0, 1);
  var full = new THREE.Quaternion().setFromRotationMatrix(turn);
  var part = new THREE.Quaternion().slerpQuaternions(new THREE.Quaternion(), full, t);
  return new THREE.Matrix4().makeTranslation(c[0], c[1], c[2])
    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(part))
    .multiply(new THREE.Matrix4().makeTranslation(-c[0], -c[1], -c[2]));
}

/** Two unit vectors across an axis, so a cone about it can be walked round. */
function acrossAxis(axis) {
  var seed = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  var u = polAdded(seed, polScaled(axis, -polDot(seed, axis)));
  u = polScaled(u, 1 / polNorm(u));
  var v = [axis[1] * u[2] - axis[2] * u[1], axis[2] * u[0] - axis[0] * u[2],
           axis[0] * u[1] - axis[1] * u[0]];
  return [u, v];
}
