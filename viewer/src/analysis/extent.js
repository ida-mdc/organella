// How big an object is, from the rows that say so, whichever dimensionality it was measured in, and what a batch of this dimensionality calls its size and shape.

/** What a batch of this dimensionality calls its size and shape metrics. The same names as `measure/columns.py` on the Python side. */
function extentTerms() {
  return report.planar
    ? { total:'total_area', one:'area', unit:U.area, word:'area',
        boundary:'perimeter', boundaryLabel:'Perimeter (' + U.len + ')', boundaryUnit:U.len,
        round:'circularity', roundLabel:'Circularity' }
    : { total:'total_volume', one:'volume', unit:U.vol, word:'volume',
        boundary:'surface_area', boundaryLabel:'Surface area (' + U.area + ')', boundaryUnit:U.area,
        round:'sphericity', roundLabel:'Sphericity' };
}

/** A structure's total extent, whichever dimensionality it was measured in. */
function totalExtent(row) {
  var v = row.total_volume;
  return v != null ? v : row.total_area;
}

/** An object's `<prefix>_<axis>` column, which a report names with the axis in capitals (size_Z) or without (size_z). */
function axisValue(object, prefix, axis) {
  var v = object[prefix + '_' + axis];
  return v != null ? v : object[prefix + '_' + axis.toLowerCase()];
}

/** The region a structure's share is measured against. A bounded object's own extent is the denominator; without a mask it is the analysed box, and the chart says which. */
function analysedExtent(object) {
  if (!object) return null;
  var own = object.object_volume != null ? object.object_volume : object.object_area;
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
  var v = object.segmented_volume != null ? object.segmented_volume : object.segmented_area;
  return v != null && isFinite(v) ? +v : null;
}
