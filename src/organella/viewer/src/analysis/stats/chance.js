// The run measures, per object and target, the distance to the target from every voxel of the object (the chance distribution).
// The panels read it as the stored histograms, in the columns an instance's own histogram uses.

/** The stored chance histograms for these objects, shaped like instance rows. */
function chanceRows(objectIds, target) {
  var col = distColumnsFor(target);
  var out = [];
  (objectIds || []).forEach(function(id) {
    var found = (report.chance[String(id)] || {})[target];
    if (!found || found.counts == null) return;
    var row = { object_id: String(id), chance_voxels: found.voxels,
                chance_median: found.median, chance_mean: found.mean,
                chance_excluded: found.excluded };
    row[col.hist] = found.counts;
    row[col.histMin] = found.min;
    row[col.histMax] = found.max;
    out.push(row);
  });
  return out;
}

/** The chance distribution as a curve on a given grid, to draw a measured one against. */
function chanceCurve(objectIds, target, span) {
  var rows = chanceRows(objectIds, target);
  if (!rows.length || !span) return null;
  var own = histSpan(rows, target);
  return aggregateHistograms(rows, target, 30,
    { min: span.min, max: span.max, srcWidth: own ? own.srcWidth : null });
}

/** Two spans as one, so a measured distribution and its reference share an axis. */
function spanUnion(a, b) {
  if (!a) return b;
  if (!b) return a;
  return { min: Math.min(a.min, b.min), max: Math.max(a.max, b.max),
           srcWidth: a.srcWidth != null ? a.srcWidth : b.srcWidth };
}

// Each group is scored against groups of its own size from the same object's instances of the structure.
// A larger group reaches closer whatever it is made of, so raw distance against size shows the minimum, not the network.
// The score is the share of the C(n, k) subsets the group beats by reaching closer; 50% under the null. Exact, no simulation.
// P(a random k-subset stays beyond reach) = C(n - closer - equal, k) / C(n, k). Ties are split evenly.

// Lanczos log-gamma. Everything is in logs: C(8000, 4000) does not fit a float.
var LANCZOS = [676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012,
  9.9843695780195716e-6, 1.5056327351493116e-7];

function logGamma(z) {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  z -= 1;
  var x = 0.99999999999980993;
  for (var i = 0; i < LANCZOS.length; i++) x += LANCZOS[i] / (z + i + 1);
  var t = z + LANCZOS.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

function logChoose(n, k) {
  if (k < 0 || k > n || n < 0) return -Infinity;
  if (k === 0 || k === n) return 0;
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

/** The share of same-size groups this one beats, 0..1. `distances` is the pool (one object's instances measured to one target), `k` the group's size, `reach` its closest approach. */
function baselineScore(distances, k, reach) {
  var n = distances.length;
  if (!n || k < 1 || k > n || reach == null || !isFinite(reach)) return null;
  var closer = 0, equal = 0;
  distances.forEach(function(v) {
    if (v < reach) closer++;
    else if (v === reach) equal++;
  });
  var total = logChoose(n, k);
  // Beyond it: every member drawn from the instances further out than `reach`.
  var beyond = Math.exp(logChoose(n - closer - equal, k) - total);
  // At it or beyond: every member drawn from those not closer. The difference is the tie.
  var notCloser = Math.exp(logChoose(n - closer, k) - total);
  var tied = Math.max(0, notCloser - beyond);
  return Math.min(1, beyond + tied / 2);
}
