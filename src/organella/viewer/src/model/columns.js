// Which columns of the instance table are what. The wide distance columns are built here (see distColumnsFor), so a distance is never sniffed from a name.
var NEVER_A_METRIC = new Set(['object_id','group_id','entity_name','entity_kind','label_id',
  'spatial_dims','polar_nz','polar_ny','polar_nx','polar_az_deg','polar_el_deg','polar_angle_deg',
  // Where an instance sits in the volume: a position, not a property of the instance.
  'centroid_x','centroid_y','centroid_z']);

function distColSet() {
  // The nearest of the same structure is a distance, so it is not a shape metric.
  var s = new Set(['distance_to_closest_same_type']);
  report.distTargets.forEach(function(t) {
    var c = distColumnsFor(t);
    s.add(c.min); s.add(c.mean); s.add(c.histMin); s.add(c.histMax); s.add(c.hist);
    s.add(c.end); s.add(c.endFar);
  });
  return s;
}

function hasValue(rows, col) {
  return rows.some(function(r){ return r[col] != null && isFinite(r[col]); });
}

/** Per-instance morphology metrics: no distances, no direction components. */
function nonDistMetricCols(rows) {
  var dists = distColSet();
  return report.cols.filter(function(c) {
    return !NEVER_A_METRIC.has(c) && !dists.has(c) && hasValue(rows, c);
  });
}

/** Closest-point distance per instance, one column per target. */
function distCols(rows) {
  return report.distTargets.map(function(t){ return distColumnsFor(t).min; })
    .filter(function(c){ return hasValue(rows, c); })
    .concat(hasValue(rows, 'distance_to_closest_same_type')
      ? ['distance_to_closest_same_type'] : []);
}

/** For trends: the mean over an instance's body where it was measured, else the closest point. */
function scatterDistCols(rows) {
  var out = [];
  report.distTargets.forEach(function(t) {
    var c = distColumnsFor(t);
    if (hasValue(rows, c.mean)) out.push(c.mean);
    else if (hasValue(rows, c.min)) out.push(c.min);
  });
  if (hasValue(rows, 'distance_to_closest_same_type')) out.push('distance_to_closest_same_type');
  return out;
}

/** Metrics the report has per instance that a geometry file does not: distances belong to a pair, so they are joined on by structure and label. */
function reportOnlyMetrics(objectId) {
  var rows = report.instances.filter(function(r) {
    return objectId == null || String(r.object_id) === String(objectId);
  });
  return distCols(rows).filter(function(col) {
    // The nearest of its own kind rides in the geometry file already.
    return col !== 'distance_to_closest_same_type';
  }).concat(endDistCols(rows));
}

/** The range a metric colouring spans for one structure: the report's instances if it has them, so a card's colour means the same at either end of the sort; for a mask, the cards. */
function metricSpan(entity, objects, metric, shownRows) {
  var ids = new Set((objects || []).map(function(o){ return String(o.id); }));
  var values = report.instances.filter(function(r) {
    return r.entity_name === entity && (!ids.size || ids.has(String(r.object_id)));
  }).map(function(r){ return r[metric]; })
    .filter(function(v){ return v != null && isFinite(v); });
  if (values.length < 2) {
    values = (shownRows || []).map(function(r){ return numOrNull(r.value); })
      .filter(function(v){ return v != null && isFinite(v); });
  }
  if (!values.length) return { low: 0, high: 1 };
  var low = Math.min.apply(null, values), high = Math.max.apply(null, values);
  return { low: low, high: high > low ? high : low + 1 };
}

/** ``{structure|label: value}`` of one report metric, for one object. */
function reportMetricValues(objectId, metric) {
  var out = {};
  report.instances.forEach(function(r) {
    if (String(r.object_id) !== String(objectId)) return;
    var value = r[metric];
    if (value != null && isFinite(value)) out[r.entity_name + '|' + r.label_id] = Number(value);
  });
  return out;
}

/** Nearest-tip distance per instance, one column per target, for the structures that have tips. */
function endDistCols(rows) {
  return report.distTargets.map(function(t){ return distColumnsFor(t).end; })
    .filter(function(c){ return hasValue(rows, c); });
}

/** Targets whose per-voxel histograms were recorded. */
function histTargets(rows) {
  return report.distTargets.filter(function(t) {
    var c = distColumnsFor(t);
    return rows.some(function(r){ return r[c.hist] != null; });
  });
}

function distColLabel(col) {
  if (col === 'distance_to_closest_same_type') return 'nearest of the same kind';
  return col.replace(/^distance_to_/, '')
    .replace(/_end_far$/, ' (far end)')
    .replace(/_end$/, ' (nearest end)')
    .replace(/_mean$/, ' (mean)')
    .replace(/_/g, ' ')
    .trim();
}

function axisColLabel(col) {
  if (col.indexOf('distance_to_') === 0) {
    if (col === 'distance_to_closest_same_type') return 'distance to the nearest of the same kind';
    // In full: "membrane (mean)" on an axis does not say it is a distance.
    var target = distColLabel(col).replace(/\s*\([^)]*\)$/, '');
    var how = /_end_far$/.test(col) ? 'far end' : /_end$/.test(col) ? 'nearest end'
      : /_mean$/.test(col) ? 'average over its whole body' : 'nearest point';
    return 'distance to ' + target + ', ' + how;
  }
  // The curated name where there is one, without its unit (callers add that). De-underscoring is the fallback.
  var known = labelFor(col);
  if (known && known !== col) return known.replace(/\s*\([^)]*\)\s*$/, '').toLowerCase();
  return col.replace(/_deg$/, '').replace(/_/g, ' ').trim();
}

// Which columns are lengths, areas and volumes: the report's unit, its square and its cube.
var LENGTH_COLUMNS = new Set(['polar_dist', 'length', 'perimeter', 'polar_depth', 'distance_to_closest_same_type']);
var AREA_COLUMNS = new Set(['area', 'surface_area', 'object_area', 'segmented_area', 'total_area']);
var VOLUME_COLUMNS = new Set(['volume', 'object_volume', 'segmented_volume', 'total_volume']);

function axisColUnit(col) {
  if (col.indexOf('distance_to_') === 0 || LENGTH_COLUMNS.has(col)) return U.len;
  if (VOLUME_COLUMNS.has(col)) return U.vol;
  if (AREA_COLUMNS.has(col)) return U.area;
  if (/_deg$/.test(col)) return '°';
  return '';
}

function axisColTitle(col) {
  var u = axisColUnit(col);
  return axisColLabel(col) + (u ? ' (' + u + ')' : '');
}

function correlationAxisCols(rows) {
  // End distances are offered as axes, not as pair panels, which would be dozens.
  return nonDistMetricCols(rows).concat(scatterDistCols(rows)).concat(endDistCols(rows));
}

var METRIC_LABELS = {
  volume: function(){ return 'Volume (' + U.vol + ')'; },
  area: function(){ return 'Area (' + U.area + ')'; },
  surface_area: function(){ return 'Surface area (' + U.area + ')'; },
  perimeter: function(){ return 'Perimeter (' + U.len + ')'; },
  sphericity: 'Sphericity',
  circularity: 'Circularity',
  aspect_ratio_major_minor: 'Aspect ratio (major/minor)',
  branches: 'Skeleton branches',
  length: function(){ return 'Skeleton length (' + U.len + ')'; },
  tortuosity: 'Tortuosity',
  distance_to_closest_same_type: function(){ return 'Distance to nearest same type (' + U.len + ')'; },
  // The polarity metrics name the centre, which the run names, so they are built.
  polar_dist: null,
  polar_az_deg: null,
  polar_el_deg: null,
  polar_angle_deg: null
};

var POLARITY_LABELS = {
  polar_dist: function(){ return 'Distance from ' + noun() + ' centre (' + U.len + ')'; },
  polar_az_deg: function(){ return 'Azimuth from ' + noun() + ' centre (°)'; },
  polar_el_deg: function(){ return 'Elevation from ' + noun() + ' centre (°)'; },
  polar_angle_deg: function(){ return 'Angle from ' + noun() + ' centre (°)'; }
};

var METRIC_ORDER = Object.keys(METRIC_LABELS);

// Metrics only one dimensionality has. A geometry file declares every column, so the switch reads the report.
var METRICS_3D_ONLY = new Set(['volume', 'surface_area', 'sphericity',
                               'polar_az_deg', 'polar_el_deg']);

var METRICS_2D_ONLY = new Set(['area', 'perimeter', 'circularity', 'polar_angle_deg']);

/** The metrics worth offering for this report, in curated order. */
function geometryMetrics() {
  var drop = report.planar ? METRICS_3D_ONLY : METRICS_2D_ONLY;
  return METRIC_ORDER.filter(function(m){ return !drop.has(m); });
}

function labelFor(col) {
  if (POLARITY_LABELS[col]) return POLARITY_LABELS[col]();
  if (METRIC_LABELS[col]) return typeof METRIC_LABELS[col] === 'function' ? METRIC_LABELS[col]() : METRIC_LABELS[col];
  // A widened distance column, which is named after the structure it was measured to.
  if (col.indexOf('distance_to_') === 0) {
    return 'Distance to ' + distColLabel(col) + ' (' + U.len + ')';
  }
  return col;
}

function numOrNull(v) { return v === null || v === undefined ? null : Number(v); }
