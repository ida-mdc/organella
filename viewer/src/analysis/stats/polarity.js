// What is worked out once per report and asked for again by several panels: each object's counts of voxels per direction and how far
// they reach, and each object's offsets. A new report has a new `report.ents`, which starts them over.
var _polar = null;
function polarCache() {
  if (!_polar || _polar.of !== report.ents) _polar = { of: report.ents, counts: {}, reach: {}, offsets: {} };
  return _polar;
}

// Polarity columns are measured from the object mask's centroid.
// An azimuth means nothing across objects; an angle to a structure inside the object does.
// 0° is the direction from the object centre to that structure's centre.
// Rotating needs a direction: an instance has its centroid, a whole-structure mask one centre, so a mask is a point.
//
// R and V as in Polarity-JaM (Giese et al., Nat Commun 2025).
// R is the length of the mean unit vector: 0 when directions cancel, 1 when they agree.
// V = R * cos(mean direction - reference): -1 away from the reference, +1 towards it.
// One R and one V per object; instances inside an object are not independent.

// Most dots drawn per polar panel.
var POLAR_DOT_BUDGET = 300;

function polDot(a, b) {
  var sum = 0;
  for (var i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function polNorm(a) { return Math.sqrt(polDot(a, a)); }

function polScaled(a, k) { return a.map(function(v){ return v * k; }); }

function polAdded(a, b) { return a.map(function(v, i){ return v + b[i]; }); }

/** The weight an average gives an instance: its volume, or its area in a plane. */
function polarWeight(row) {
  var size = row.volume != null ? row.volume : row.area;
  return size != null && isFinite(size) && size > 0 ? Number(size) : null;
}

/** Weights for a population of rows, or all equal if any row has no size. */
function polarWeights(rows) {
  var sizes = rows.map(function(r) {
    return r.weight !== undefined ? r.weight : polarWeight(r);
  });
  return sizes.every(function(w){ return w !== null && w !== undefined; })
    ? sizes : rows.map(function(){ return 1; });
}

/**
 * The share of an object's own volume (area, in a plane) in each wedge of the rose, for one axis.
 * Null for a report without the voxel counts per direction.
 */
function polarShapeShare(objectId, axis) {
  var counts = polarCache().counts[objectId];
  if (counts === undefined) {
    var row = report.objects.find(function(o){ return o.object_id === String(objectId); });
    try { counts = row && row.polar_shape_counts ? JSON.parse(row.polar_shape_counts) : null; } catch (error) { counts = null; }
    polarCache().counts[objectId] = counts;
  }
  if (!counts || !axis) return null;
  var share = new Array(POLAR_ANGLE_BINS).fill(0), total = 0;
  if (!Array.isArray(counts[0])) {
    // A plane: one count per degree of angle round the centre; the angle to the axis folds onto 0..180.
    var at = Math.atan2(axis[0], axis[1]);
    counts.forEach(function(n, i) {
      if (!n) return;
      var diff = Math.abs(((-Math.PI + (i + 0.5) * 2 * Math.PI / counts.length - at + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
      share[polarBinOf(diff * 180 / Math.PI)] += n;
      total += n;
    });
  } else {
    // A volume: each bin is sampled at several points, not at its middle.
    var nz = counts.length, naz = counts[0].length, SUB = 3;
    counts.forEach(function(rowOf, zi) {
      rowOf.forEach(function(n, ai) {
        if (!n) return;
        for (var a = 0; a < SUB; a++) {
          for (var b = 0; b < SUB; b++) {
            var z = -1 + (zi + (a + 0.5) / SUB) * 2 / nz;
            var az = -Math.PI + (ai + (b + 0.5) / SUB) * 2 * Math.PI / naz;
            var ring = Math.sqrt(Math.max(0, 1 - z * z));
            var along = z * axis[0] + ring * Math.sin(az) * axis[1] + ring * Math.cos(az) * axis[2];
            share[polarBinOf(Math.acos(Math.max(-1, Math.min(1, along))) * 180 / Math.PI)] += n / (SUB * SUB);
          }
        }
        total += n;
      });
    });
  }
  return total ? share.map(function(v){ return v / total; }) : null;
}

/**
 * The outline of an object seen from its centre, folded onto the half plane through an axis.
 * A list of [angle in degrees, µm]: the furthest reach of the object's voxels per angle to the axis.
 * Null for a report without the reach per direction.
 */
function polarOutline(objectId, axis, bins) {
  var reach = polarCache().reach[objectId];
  if (reach === undefined) {
    var row = report.objects.find(function(o){ return o.object_id === String(objectId); });
    try { reach = row && row.polar_shape_reach ? JSON.parse(row.polar_shape_reach) : null; } catch (error) { reach = null; }
    polarCache().reach[objectId] = reach;
  }
  if (!reach || !axis) return null;
  var best = new Array(bins).fill(0);
  var put = function(deg, value) {
    var k = Math.min(bins - 1, Math.floor(deg / 180 * bins));
    if (value > best[k]) best[k] = value;
  };
  if (!Array.isArray(reach[0])) {
    var at = Math.atan2(axis[0], axis[1]);
    reach.forEach(function(value, i) {
      if (!value) return;
      var diff = Math.abs(((-Math.PI + (i + 0.5) * 2 * Math.PI / reach.length - at + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
      put(diff * 180 / Math.PI, value);
    });
  } else {
    var nz = reach.length, naz = reach[0].length, SUB = 3;
    reach.forEach(function(rowOf, zi) {
      rowOf.forEach(function(value, ai) {
        if (!value) return;
        for (var a = 0; a < SUB; a++) {
          for (var b = 0; b < SUB; b++) {
            var z = -1 + (zi + (a + 0.5) / SUB) * 2 / nz;
            var az = -Math.PI + (ai + (b + 0.5) / SUB) * 2 * Math.PI / naz;
            var ring = Math.sqrt(Math.max(0, 1 - z * z));
            var along = z * axis[0] + ring * Math.sin(az) * axis[1] + ring * Math.cos(az) * axis[2];
            put(Math.acos(Math.max(-1, Math.min(1, along))) * 180 / Math.PI, value);
          }
        }
      });
    });
  }
  var out = [];
  best.forEach(function(value, k){ if (value > 0) out.push([(k + 0.5) * 180 / bins, value]); });
  return out.length ? out : null;
}

/** A plane's angle to the axis in degrees: 0 along the axis, positive above it on screen. */
function polarSignedDeg(unit, axis) {
  // y runs down the screen, so a positive turn there is clockwise.
  var cross = axis[1] * unit[0] - axis[0] * unit[1];
  var deg = Math.atan2(-cross, polDot(unit, axis)) * 180 / Math.PI;
  return (deg + 360) % 360;
}

/** `polarShapeShare` for a plane, on the full circle in `bins` equal parts, in the angles `polarSignedDeg` gives. */
function polarShapeShareFull(objectId, axis, bins) {
  polarShapeShare(objectId, axis);   // reads the object's counts into the cache
  var counts = polarCache().counts[objectId];
  if (!counts || Array.isArray(counts[0])) return null;
  var share = new Array(bins).fill(0), total = 0, here = Math.atan2(axis[0], axis[1]);
  counts.forEach(function(n, i) {
    if (!n) return;
    var around = -Math.PI + (i + 0.5) * 2 * Math.PI / counts.length - here;
    var deg = (Math.atan2(-Math.sin(around), Math.cos(around)) * 180 / Math.PI + 360) % 360;
    share[Math.min(bins - 1, Math.floor(deg / (360 / bins)))] += n;
    total += n;
  });
  return total ? share.map(function(v){ return v / total; }) : null;
}

/** The value a fraction `q` of the total weight lies at or below: a median that counts by size. */
function weightedQuantile(values, weights, q) {
  if (!values.length) return null;
  var order = values.map(function(_, i){ return i; })
    .sort(function(a, b){ return values[a] - values[b]; });
  var total = weights.reduce(function(n, w){ return n + w; }, 0), seen = 0;
  for (var k = 0; k < order.length; k++) {
    seen += weights[order[k]];
    if (seen >= q * total - 1e-12) return values[order[k]];
  }
  return values[order[order.length - 1]];
}

/** A row's direction from the object centre, as a unit vector in array axis order. */
function polarUnit(row) {
  var keys = (row.spatial_dims === 2 || (row.spatial_dims == null && report.planar))
    ? ['polar_ny', 'polar_nx'] : ['polar_nz', 'polar_ny', 'polar_nx'];
  var out = [];
  for (var i = 0; i < keys.length; i++) {
    var value = row[keys[i]];
    if (value == null || !isFinite(value)) return null;
    out.push(Number(value));
  }
  return out;
}

/**
 * Where a structure's centre sits from the object centre: direction and distance.
 * A label structure uses the mean offset of its instances, a mask its one centre.
 * Null where the structure sits on the centre.
 */
function polarOffset(objectId, structure) {
  var key = objectId + '|' + structure;
  if (key in polarCache().offsets) return polarCache().offsets[key];
  var rows = [], offsets = [];
  report.instances.forEach(function(r) {
    if (r.object_id !== objectId || r.entity_name !== structure) return;
    var unit = polarUnit(r);
    if (!unit || r.polar_dist == null || !isFinite(r.polar_dist)) return;
    rows.push(r);
    offsets.push(polScaled(unit, r.polar_dist));
  });
  var n = rows.length;
  var found = null;
  if (n) {
    // Weighted by size, so a stray fragment barely moves the centre.
    var weights = polarWeights(rows), total = 0, sum = null;
    offsets.forEach(function(offset, i) {
      var scaled = polScaled(offset, weights[i]);
      sum = sum ? polAdded(sum, scaled) : scaled;
      total += weights[i];
    });
    var mean = polScaled(sum, 1 / total), length = polNorm(mean);
    if (length > 0) found = { unit: polScaled(mean, 1 / length), dist: length,
                              of: 'instances', n: n };
  } else {
    report.ents.forEach(function(r) {
      if (found || r.object_id !== objectId || r.entity_name !== structure) return;
      var unit = polarUnit(r);
      if (unit && r.polar_dist != null && isFinite(r.polar_dist) && r.polar_dist > 0) {
        found = { unit: unit, dist: r.polar_dist, of: 'centre', n: 1 };
      }
    });
  }
  polarCache().offsets[key] = found;
  return found;
}

/**
 * The structures that can be the reference: those every object has, most off-centre first.
 * A structure on the object's centre has no direction. Both counts are shown next to each choice.
 */
function polarReferences() {
  var objects = scopedObjectNames();
  var out = [];
  entityNames().forEach(function(name) {
    if (report.objects.some(function(o){ return o.object_mask_name === name; })) return;
    var distances = [];
    objects.forEach(function(id) {
      var offset = polarOffset(id, name);
      if (offset) distances.push(offset.dist);
    });
    if (!distances.length) return;
    distances.sort(function(a, b){ return a - b; });
    out.push({ name: name, dist: quantileSorted(distances, 0.5),
               objects: distances.length, of: objects.length });
  });
  return out.sort(function(a, b) {
    return (b.objects - a.objects) || (b.dist - a.dist);
  });
}

/**
 * The plane a circular plot is drawn in: the reference axis and one direction across it.
 * In a volume the rotation about the axis is arbitrary; this takes the volume axis furthest from the reference.
 * So circular plots are per object.
 */
function polarFrame(axis) {
  if (axis.length === 2) return { a: axis, u: [axis[1], -axis[0]] };
  var best = null;
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]].forEach(function(candidate) {
    var across = polAdded(candidate, polScaled(axis, -polDot(candidate, axis)));
    var length = polNorm(across);
    if (!best || length > best.length) best = { length: length, u: polScaled(across, 1 / length) };
  });
  return { a: axis, u: best.u };
}

/**
 * What a facet's rows would put in each of `bins` wedges if their structure ignored the axis.
 * Each object's shape share, weighted by the structure's size in it. Null without shape counts.
 */
function polarChanceShare(rows, ref, bins) {
  var sum = new Array(bins).fill(0), whole = 0, byObject = {};
  var sizes = polarWeights(rows);
  rows.forEach(function(r, i){ byObject[r.object_id] = (byObject[r.object_id] || 0) + sizes[i]; });
  var complete = Object.keys(byObject).every(function(id) {
    var axis = polarOffset(id, ref), mine = axis && polarShapeShare(id, axis.unit);
    if (!mine) return false;
    mine.forEach(function(v, k){ sum[k] += v * byObject[id]; });
    whole += byObject[id];
    return true;
  });
  return complete && whole ? sum.map(function(v){ return v / whole; }) : null;
}

/** Signed angle in degrees from the reference axis, in the plane of that frame. */
function polarAngleDeg(unit, frame) {
  return Math.atan2(polDot(unit, frame.u), polDot(unit, frame.a)) * 180 / Math.PI;
}

/**
 * The centre of a circle plot's dots in degrees: the weighted circular mean of the angles they are drawn at.
 * Not the angle of the 3D mean: a direction mostly out of the plane barely moves that. Null when the angles cancel.
 */
function polarCentreAngleDeg(units, frame, weights) {
  var x = 0, y = 0;
  units.forEach(function(unit, i) {
    var angle = Math.atan2(polDot(unit, frame.u), polDot(unit, frame.a));
    var w = weights && weights.length === units.length ? weights[i] : 1;
    x += w * Math.cos(angle);
    y += w * Math.sin(angle);
  });
  return Math.hypot(x, y) > 1e-9 ? Math.atan2(y, x) * 180 / Math.PI : null;
}

/**
 * The centre of a half plot's dots: the weighted mean of the points as drawn, at angle to the axis (degrees) and radius.
 * Null without a point.
 */
function polarHalfCentre(angles, radii, weights) {
  var x = 0, y = 0, total = 0;
  angles.forEach(function(angle, i) {
    var r = radii[i], w = weights && weights.length === angles.length ? weights[i] : 1;
    if (r == null || !isFinite(r)) return;
    x += w * r * Math.cos(angle * Math.PI / 180);
    y += w * r * Math.sin(angle * Math.PI / 180);
    total += w;
  });
  if (!total) return null;
  return { radius: Math.hypot(x, y) / total, angle: Math.atan2(y, x) };   // y is never negative, so the angle is 0..180
}

/**
 * Density of a structure in the half plane through the reference axis, averaged over objects.
 * Each instance is a Gaussian of width `sigma` at its distance and angle, mirrored at y = 0. Each object's points sum to 1 by size.
 * In a volume the density is divided by the ring circumference.
 * `cells` is [{ angles (degrees), dists, weights }] per object. The grid is `nx` columns over -extent..extent and `ny` rows over 0..extent.
 * Null without a point.
 */
function polarPooledDensity(cells, extent, nx, ny, sigma, planar) {
  var z = [], xs = [], ys = [], used = 0;
  for (var j = 0; j < ny; j++) ys.push((j + 0.5) * extent / ny);
  for (var i = 0; i < nx; i++) xs.push(-extent + (i + 0.5) * 2 * extent / nx);
  for (var j2 = 0; j2 < ny; j2++) z.push(new Array(nx).fill(0));
  var reach = 4 * sigma, inv = 1 / (2 * sigma * sigma);
  cells.forEach(function(cell) {
    var total = 0;
    cell.weights.forEach(function(w){ total += w; });
    if (!(total > 0)) return;
    used++;
    cell.angles.forEach(function(angle, k) {
      var px = cell.dists[k] * Math.cos(angle * Math.PI / 180);
      var py = cell.dists[k] * Math.sin(angle * Math.PI / 180);
      var w = cell.weights[k] / total;
      for (var j = 0; j < ny; j++) {
        var dy = Math.min(Math.abs(ys[j] - py), Math.abs(ys[j] + py));
        if (dy > reach) continue;
        var down = Math.exp(-(ys[j] - py) * (ys[j] - py) * inv) + Math.exp(-(ys[j] + py) * (ys[j] + py) * inv);
        for (var i = 0; i < nx; i++) {
          var dx = xs[i] - px;
          if (Math.abs(dx) > reach) continue;
          z[j][i] += w * down * Math.exp(-dx * dx * inv);
        }
      }
    });
  });
  if (!used) return null;
  for (var j3 = 0; j3 < ny; j3++) {
    var ring = planar ? 1 : Math.max(ys[j3], sigma);
    for (var i3 = 0; i3 < nx; i3++) z[j3][i3] /= used * ring;
  }
  return { x: xs, y: ys, z: z, cells: used };
}

/** The circle plot's diamond angle; the 3D mean where the angles cancel. */
function centreAngle(units, frame, weights, mean) {
  var angle = polarCentreAngleDeg(units, frame, weights);
  return angle === null ? polarAngleDeg(mean, frame) : angle;
}

/** Angle in degrees between a direction and the reference axis: 0 towards, 180 away. */
function polarConeDeg(unit, axis) {
  return Math.acos(Math.max(-1, Math.min(1, polDot(unit, axis)))) * 180 / Math.PI;
}

/**
 * Polarity-JaM's R and V for directions against an axis.
 * V is the mean cosine to the axis. `weights` (instance sizes) make both means weighted.
 */
function polarityIndices(units, axis, weights) {
  if (!units.length) return null;
  // Weighted by instance size where given, else by one.
  var w = weights && weights.length === units.length ? weights : units.map(function(){ return 1; });
  var sum = null, cosines = 0, total = 0;
  units.forEach(function(unit, i) {
    var scaled = polScaled(unit, w[i]);
    sum = sum ? polAdded(sum, scaled) : scaled;
    cosines += w[i] * polDot(unit, axis);
    total += w[i];
  });
  var mean = polScaled(sum, 1 / total), R = polNorm(mean);
  return { n: units.length, R: R, V: cosines / total,
           mean: R > 0 ? polScaled(mean, 1 / R) : null };
}

/** The mean of a mesh's vertices. */
function meshCentroid(geometry) {
  var p = geometry.positions, n = p.length / 3;
  if (!n) return null;
  var sum = [0, 0, 0];
  for (var i = 0; i < p.length; i += 3) { sum[0] += p[i]; sum[1] += p[i + 1]; sum[2] += p[i + 2]; }
  return [sum[0] / n, sum[1] / n, sum[2] / n];
}

function medianOf(values) {
  if (!values.length) return null;
  var sorted = values.slice().sort(function(a, b){ return a - b; });
  return quantileSorted(sorted, 0.5);
}

/**
 * How deep a reading sits inside the bounding mask: its distance row for an instance,
 * the depth of its centre for a whole-structure mask.
 */
function polarDepth(row, maskName) {
  var col = maskName ? distColumnsFor(maskName).min : null;
  var fromDistance = col == null ? null : row[col];
  if (fromDistance != null && isFinite(fromDistance)) return Number(fromDistance);
  var ofCentre = row.polar_depth;
  return ofCentre != null && isFinite(ofCentre) ? Number(ofCentre) : null;
}

function polCross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/**
 * The object's centre among the meshes, the axis towards the reference, and the direction of every instance of the structure.
 * Directions and distances are the report's rows, turned from array order into the meshes' x, y, z.
 * A geometry file has no centre, so each instance implies one (its mesh centroid minus direction x distance); the median is where arrows start.
 * `u` is the direction across the axis the circular charts are drawn in, `w` completes the three. Per instance:
 *   `angle`  to the axis
 *   `phi`    round the axis
 *   `theta`  signed angle once projected onto the plane of `axis` and `u`
 * Null when there is nothing to measure towards.
 */
function polarityFrame(items, objectId, ref, structure, radiusMode, extra) {
  var axisAt = polarOffset(objectId, ref);
  if (!axisAt) return null;
  var toXyz = function(u){ return u.length === 3 ? [u[2], u[1], u[0]] : [u[1], u[0], 0]; };
  var axis = toXyz(axisAt.unit);
  var across = toXyz(polarFrame(axisAt.unit).u);
  var third = polCross(axis, across);
  var mask = boundingMaskName();
  var byKey = new Map();
  items.forEach(function(item) {
    byKey.set(item.entity + '|' + (item.label === null ? '' : item.label), item);
  });
  var readings = function(name) { return polarReadings(objectId, name, toXyz, mask, byKey); };

  var names = [structure].concat(extra || []);
  var read = names.map(readings);
  var refUnits = readings(ref);
  var centre = polarCentre(items, read.concat([refUnits]));
  if (!centre) return null;

  var frame = { axis: axis, across: across, third: third };
  var groups = read.map(function(units, i) {
    var d = describePolarUnits(units, frame);
    d.name = names[i];
    d.whole = !!units.whole;
    return d;
  });
  // How far out the chart must reach: the farthest dot or the reference, and the deepest in the mask.
  var reach = axisAt.dist, depthReach = null;
  groups.forEach(function(g) {
    g.units.forEach(function(u) {
      if (u.dist > reach) reach = u.dist;
      if (u.depth != null && (depthReach === null || u.depth > depthReach)) depthReach = u.depth;
    });
  });
  // The star: where the reference sits, and its depth in the mask.
  var refDepth = null;
  refUnits.forEach(function(u) {
    if (u.depth != null && (refDepth === null || u.depth > refDepth)) refDepth = u.depth;
  });
  if (refDepth !== null && (depthReach === null || refDepth > depthReach)) depthReach = refDepth;
  var first = groups[0];
  return { centre: centre, axis: axis, u: across, w: third, refDist: axisAt.dist, refDepth: refDepth,
           reach: reach, depthReach: depthReach, units: first.units, diamond: first.diamond,
           groups: groups,
           // Radius the chart's grid is drawn to.
           plotReach: radiusMode === 'membrane' && depthReach ? depthReach : reach,
           R: first.found ? first.found.R : null, V: first.found ? first.found.V : null,
           mean: first.found && first.found.mean ? first.found.mean : null };
}

/** What one object's instances of a structure say about polarity: a unit vector, its distance and depth, and the instance's drawn item.
 *  A structure with instances reads as them; a whole one has one row. */
function polarReadings(objectId, name, toXyz, mask, byKey) {
  var rows = report.instances.filter(function(r) {
    return String(r.object_id) === String(objectId) && r.entity_name === name;
  });
  var whole = !rows.length;
  if (whole) {
    rows = report.ents.filter(function(r) {
      return String(r.object_id) === String(objectId) && r.entity_name === name;
    });
  }
  var out = [];
  rows.forEach(function(r) {
    var unit = polarUnit(r), dist = r.polar_dist;
    if (!unit || !(dist > 0) || !isFinite(dist)) return;
    var key = name + '|' + (r.label_id === undefined || r.label_id === null ? '' : r.label_id);
    out.push({ n: toXyz(unit), dist: Number(dist), depth: polarDepth(r, mask),
               weight: polarWeight(r), item: byKey.get(key) || null });
  });
  out.whole = whole;
  return out;
}

/** Where the polarity origin is in the drawn scene: each instance's centroid minus its offset, the median over them. With no mesh placed, the
 *  middle of what is drawn; null when nothing is. */
function polarCentre(items, lists) {
  var votes = [[], [], []];
  lists.forEach(function(list) {
    list.forEach(function(u) {
      var at = u.item && meshCentroid(u.item.geometry);
      if (at) for (var k = 0; k < 3; k++) votes[k].push(at[k] - u.n[k] * u.dist);
    });
  });
  if (votes[0].length) return votes.map(medianOf);
  var sum = [0, 0, 0], n = 0;
  items.forEach(function(item) {
    var at = meshCentroid(item.geometry);
    if (at) { for (var k = 0; k < 3; k++) sum[k] += at[k]; n++; }
  });
  return n ? sum.map(function(v){ return v / n; }) : null;
}

/** Angles, weights and the summary diamond of one structure's readings about the axis. */
function describePolarUnits(units, frame) {
  var sizes = polarWeights(units);
  units.forEach(function(u, i) {
    u.weight = sizes[i];
    u.angle = polarConeDeg(u.n, frame.axis);
    u.phi = Math.atan2(polDot(u.n, frame.third), polDot(u.n, frame.across));
    u.theta = Math.atan2(polDot(u.n, frame.across), polDot(u.n, frame.axis));
  });
  var found = polarityIndices(units.map(function(u){ return u.n; }), frame.axis, sizes);
  var diamond = null;
  if (found && found.mean) {
    var withDepth = units.filter(function(u){ return u.depth !== null; });
    // The circle plot puts the diamond at the middle of its dots' angles.
    var cx = 0, cy = 0;
    units.forEach(function(u, i) { cx += sizes[i] * Math.cos(u.theta); cy += sizes[i] * Math.sin(u.theta); });
    diamond = { n: found.mean,
                theta: Math.hypot(cx, cy) > 1e-9 ? Math.atan2(cy, cx) : null,
                dist: weightedQuantile(units.map(function(u){ return u.dist; }), sizes, 0.5),
                depth: withDepth.length
                  ? weightedQuantile(withDepth.map(function(u){ return u.depth; }),
                                     withDepth.map(function(u){ return u.weight; }), 0.5)
                  : null };
  }
  return { units: units, diamond: diamond, found: found };
}

/**
 * The structures a whole-cell map shows: instances first, then whole masks.
 * Excludes the reference and the bounding mask.
 */
function polarSubjects(ref) {
  var bounding = boundingMaskName();
  var labels = uniq(report.instances.filter(function(r){ return polarUnit(r); })
                             .map(function(r){ return r.entity_name; }))
    .filter(function(n){ return n !== ref && n !== bounding; });
  var masks = uniq(report.ents.filter(function(r){ return r.entity_kind === 'mask' && polarUnit(r); })
                       .map(function(r){ return r.entity_name; }))
    .filter(function(n){ return n !== ref && n !== bounding && labels.indexOf(n) < 0; });
  return labels.concat(masks);
}

/** The wedges of the rose. */
var POLAR_ANGLE_BINS = 12;

/** The rose wedge an angle to the axis falls in; the last includes 180°. */
function polarBinOf(angle) {
  return Math.min(POLAR_ANGLE_BINS - 1, Math.floor(angle / (180 / POLAR_ANGLE_BINS)));
}

/**
 * Every direction in the report as an angle to the axis towards `ref`, by structure.
 * Returns relative (readings per structure: object, group, unit, weight, angle, distance, depth), kinds ('label' or 'mask'),
 * structures (instances first), refDepth per object, mask (the bounding mask's name), hasDepth and masksHaveDepth.
 */
function polarAngles(ref) {
  var relative = {}, kinds = {};
  var mask = boundingMaskName();
  var take = function(name, kind, row) {
    var axis = polarOffset(row.object_id, ref);
    var unit = polarUnit(row);
    if (!axis || !unit || row.polar_dist == null || !isFinite(row.polar_dist)) return;
    kinds[name] = kind;
    // A mask has no distance row to the bounding mask; its row holds the depth of its centre.
    (relative[name] = relative[name] || []).push({
      object_id: row.object_id, group_id: row.group_id, unit: unit, weight: polarWeight(row),
      angle_deg: polarConeDeg(unit, axis.unit), centre_dist: row.polar_dist,
      mask_depth: polarDepth(row, mask)
    });
  };
  // The depth of the reference's centre, for the marker at 0°.
  var refDepth = {};
  filteredEnts().forEach(function(r) {
    if (r.entity_name !== ref) return;
    var depth = r.polar_depth;
    if (depth != null && isFinite(depth)) refDepth[r.object_id] = depth;
  });
  filteredInstances().forEach(function(r) {
    if (r.entity_name !== ref) take(r.entity_name, 'label', r);
  });
  filteredEnts().forEach(function(r) {
    if (r.entity_kind !== 'mask' || r.entity_name === ref) return;
    if (report.objects.some(function(o){ return o.object_mask_name === r.entity_name; })) return;
    if (relative[r.entity_name] && kinds[r.entity_name] === 'label') return;
    take(r.entity_name, 'mask', r);
  });
  var structures = Object.keys(relative).sort(function(a, b) {
    return (kinds[a] === kinds[b]) ? a.localeCompare(b) : (kinds[a] === 'label' ? -1 : 1);
  });
  var hasDepthIn = function(names) {
    return names.some(function(name){ return relative[name].some(function(r){ return r.mask_depth != null; }); });
  };
  return { relative: relative, kinds: kinds, structures: structures, refDepth: refDepth, mask: mask,
           hasDepth: hasDepthIn(structures),
           masksHaveDepth: hasDepthIn(structures.filter(function(name){ return kinds[name] === 'mask'; })) };
}

/**
 * The objects in scope by group, then name, so panels of a group sit together.
 * `groupOf` maps an object to its group ('' for none); `groups` is [{ group, ids }].
 */
function polarObjectGroups() {
  var groupOf = groupOfObject();
  var objects = scopedObjectNames().slice().sort(function(a, b) {
    return String(groupOf[a]).localeCompare(String(groupOf[b])) || String(a).localeCompare(String(b));
  });
  var groups = [];
  objects.forEach(function(id) {
    var g = groupOf[String(id)] || '';
    var entry = groups.find(function(e){ return e.group === g; });
    if (!entry) groups.push(entry = { group: g, ids: [] });
    entry.ids.push(id);
  });
  return { groupOf: groupOf, objects: objects, groups: groups };
}
