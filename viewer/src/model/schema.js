// The names of the columns the page reads, and how the columns it builds are named. Facts about the report's shape, not what is computed from it.

/** `distance_target` → the columns that target's readings are widened into. */
function distColumnsFor(target) {
  return {
    min:  'distance_to_' + target,
    mean: 'distance_to_' + target + '_mean',
    histMin: 'distance_to_' + target + '_hist_min',
    histMax: 'distance_to_' + target + '_hist_max',
    hist: 'distance_to_' + target + '_hist',
    // The same distance read at the skeleton tips (its end); `min` is any part of it.
    end:  'distance_to_' + target + '_end',
    endFar: 'distance_to_' + target + '_end_far'
  };
}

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

// Metrics only one dimensionality has. A geometry file declares every column, so the switch reads the report.
var METRICS_3D_ONLY = new Set(['volume', 'surface_area', 'sphericity',
                               'polar_az_deg', 'polar_el_deg']);

var METRICS_2D_ONLY = new Set(['area', 'perimeter', 'circularity', 'polar_angle_deg']);
