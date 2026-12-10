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

// "n choose k", the number of ways to pick k of n, is n! / (k! (n-k)!). It is far too big for a float once n is in the thousands
// (C(8000, 4000) has about 2400 digits), so everything here is a logarithm: ln n! is the running sum ln 1 + ln 2 + ... + ln n,
// kept in a table that grows as larger n are asked for, and ln C(n, k) is ln n! - ln k! - ln (n-k)!.
var _logFactorials = [0];

function logFactorial(n) {
  for (var i = _logFactorials.length; i <= n; i++) _logFactorials.push(_logFactorials[i - 1] + Math.log(i));
  return _logFactorials[n];
}

/** ln C(n, k): the logarithm of the number of ways to pick k of n; minus infinity where there is no way (k outside 0..n). */
function logChoose(n, k) {
  if (k < 0 || k > n || n < 0) return -Infinity;
  if (k === 0 || k === n) return 0;
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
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
