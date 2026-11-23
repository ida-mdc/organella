/** The box of a population, worked out here: quartiles, whiskers at 1.5 interquartile ranges, the points beyond them
 *  (thinned to `maxOutliers`, always keeping both extremes). `n` counts the finite values; with none, only `n`. */
function boxSummary(values, maxOutliers) {
  var v = values.filter(function(x){ return x != null && isFinite(x); }).sort(function(a, b){ return a - b; });
  if (!v.length) return { n: 0 };
  var q1 = quantileSorted(v, 0.25), q3 = quantileSorted(v, 0.75), reach = 1.5 * (q3 - q1), k;
  for (k = 0; k < v.length && v[k] < q1 - reach; k++);
  var low = v[k];
  for (k = v.length - 1; k >= 0 && v[k] > q3 + reach; k--);
  var high = v[k];
  var outliers = v.filter(function(x){ return x < low || x > high; });
  if (outliers.length > maxOutliers) {
    var step = (outliers.length - 1) / (maxOutliers - 1);
    outliers = Array.from({ length: maxOutliers }, function(_, i){ return outliers[Math.round(i * step)]; });
  }
  return { n: v.length, q1: q1, median: quantileSorted(v, 0.5), q3: q3, low: low, high: high, outliers: outliers };
}

/** The share of the total weight in each of `bins` bins of `binDeg` degrees, by angle; an angle outside the bins
 *  still counts in the total. */
function weightedBinShares(angles, weights, bins, binDeg) {
  var counts = new Array(bins).fill(0), whole = 0;
  angles.forEach(function(angle, i) {
    var at = Math.min(bins - 1, Math.floor(angle / binDeg));
    if (at >= 0) counts[at] += weights[i];
    whole += weights[i];
  });
  return counts.map(function(c){ return c / (whole || 1); });
}

/** The share an isotropic population puts in each of `bins` angle bins: in a plane every direction is one angle, in a
 *  volume the bins are cones from the axis and the solid angle of each is what is filled. */
function isotropicShares(bins, planar) {
  var shares = [];
  for (var b = 0; b < bins; b++) {
    shares.push(planar ? 1 / bins : (Math.cos(b * Math.PI / bins) - Math.cos((b + 1) * Math.PI / bins)) / 2);
  }
  return shares;
}
