// What the columns are called on screen, and in which unit: the curated names of the metrics, and the names built for a distance to a structure.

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

function labelFor(col) {
  if (POLARITY_LABELS[col]) return POLARITY_LABELS[col]();
  if (METRIC_LABELS[col]) return typeof METRIC_LABELS[col] === 'function' ? METRIC_LABELS[col]() : METRIC_LABELS[col];
  // A widened distance column, which is named after the structure it was measured to.
  if (col.indexOf('distance_to_') === 0) {
    return 'Distance to ' + distColLabel(col) + ' (' + U.len + ')';
  }
  return col;
}
