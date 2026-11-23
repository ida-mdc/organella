/** What a batch of this dimensionality calls its size and shape metrics. */
function extentTerms() {
  return report.planar
    ? { total:'total_area_um2', one:'area_um2', unit:'µm²', word:'area',
        boundary:'perimeter_um', boundaryLabel:'Perimeter (µm)', boundaryUnit:'µm',
        round:'circularity', roundLabel:'Circularity' }
    : { total:'total_volume_um3', one:'volume_um3', unit:'µm³', word:'volume',
        boundary:'surface_area_um2', boundaryLabel:'Surface area (µm²)', boundaryUnit:'µm²',
        round:'sphericity', roundLabel:'Sphericity' };
}

/** A structure's total extent, whichever dimensionality it was measured in. */
function totalExtent(row) {
  var v = row.total_volume_um3;
  return v != null ? v : row.total_area_um2;
}

/** An object's `<prefix>_<axis>` column, which a report names with the axis in capitals (size_Z) or without (size_z). */
function axisValue(object, prefix, axis) {
  var v = object[prefix + '_' + axis];
  return v != null ? v : object[prefix + '_' + axis.toLowerCase()];
}

/** The region a structure's share is measured against, and where that number came from.
 *
 * A bounded object has an extent of its own, and that is the denominator: the share *of the
 * cell*. Without a mask there is no cell, but there is still the region that was analysed,
 * so the denominator is that box and the chart says which it used, and does not quietly
 * normalise to the segmented total and call the result a share of something.
 */
function analysedExtent(object) {
  if (!object) return null;
  var own = object.object_volume_um3 != null ? object.object_volume_um3 : object.object_area_um2;
  if (own != null) return { value: +own, bounded: true };
  var shape = object.object_shape;
  if (shape && shape.length == null && shape.toArray) shape = shape.toArray();  // Arrow list
  // Without an object_shape list the region's size is on each axis, in size_Z, size_Y, size_X.
  if (!shape || !shape.length) {
    var axes = axisValue(object, 'size', 'Z') != null ? ['Z', 'Y', 'X'] : ['Y', 'X'];
    shape = axes.map(function(a){ return axisValue(object, 'size', a); });
    if (shape.some(function(v){ return v == null; })) return null;
  }
  var sizes = (shape.length === 3 ? ['Z', 'Y', 'X'] : ['Y', 'X']).map(function(a){ return axisValue(object, 'pixel_size', a); });
  var value = 1;
  for (var i = 0; i < shape.length; i++) {
    if (sizes[i] == null) return null;
    value *= (+shape[i]) * (+sizes[i]);
  }
  return { value: value, bounded: false };
}

/** The extent that at least one structure covers, each overlap counted once; null for a report that did not measure it. */
function segmentedExtent(object) {
  if (!object) return null;
  var v = object.segmented_volume_um3 != null ? object.segmented_volume_um3 : object.segmented_area_um2;
  return v != null && isFinite(v) ? +v : null;
}
