// Mann-Whitney U, two-sided. A rank test: no assumption about the shape of the distributions.
// Exact for small samples (3 or 4 objects per condition is common), where the normal approximation can move p across 0.05.
// No ties: the null is tabulated. Ties: all arrangements are enumerated with midranks. Too large to enumerate: tie-corrected normal approximation.

// Above this the exact table is too slow.
var EXACT_U_MAX = 20;
// Arrangements enumerated before falling back to the approximation.
var PERMUTATION_MAX = 300000;

/**
 * The exact two-sided p of a rank-sum test with ties: every arrangement of the pooled midranks into groups of the given sizes.
 * `ranked` is :func:`rankedPair`'s result. Null where there are too many arrangements.
 */
function permutationP(ranked, n1, n2) {
  var n = n1 + n2, rank = ranked.ranks;
  var arrangements = Math.round(Math.exp(logChoose(n, n1)));
  if (!(arrangements <= PERMUTATION_MAX)) return null;
  var centre = n1 * (n + 1) / 2, far = Math.abs(ranked.rankSumA - centre) - 1e-9;
  var count = 0;
  var walk = function(from, left, sum) {
    if (!left) { if (Math.abs(sum - centre) >= far) count++; return; }
    for (var at = from; at <= n - left; at++) walk(at + 1, left - 1, sum + rank[at]);
  };
  walk(0, n1, 0);
  return count / arrangements;
}

/** The smallest two-sided p a rank test can return for samples of this size. */
function smallestPossibleP(n1, n2) {
  return Math.min(1, 2 / Math.exp(logChoose(n1 + n2, n1)));
}

/**
 * The size of a difference: Cliff's delta (share of pairs with the first above the second, minus the reverse; -1 to +1)
 * and the Hodges-Lehmann shift (median of all first-minus-second differences, in the measurement's unit).
 * Null for samples too large to pair up.
 */
function effectOf(a, b) {
  if (a.length * b.length > 250000) return null;
  var above = 0, below = 0, gaps = [];
  a.forEach(function(x) {
    b.forEach(function(y) {
      if (x > y) above++; else if (x < y) below++;
      gaps.push(x - y);
    });
  });
  gaps.sort(function(x, y){ return x - y; });
  return { delta: (above - below) / (a.length * b.length), shift: quantileSorted(gaps, 0.5) };
}

/** Ranks with ties averaged, and the tie sizes the variance correction needs. */
function rankedPair(a, b) {
  var all = a.map(function(v){ return { v:v, g:0 }; })
    .concat(b.map(function(v){ return { v:v, g:1 }; }))
    .sort(function(x, y){ return x.v - y.v; });
  var ranks = new Array(all.length), ties = [], i = 0;
  while (i < all.length) {
    var j = i;
    while (j + 1 < all.length && all[j + 1].v === all[i].v) j++;
    var rank = (i + j) / 2 + 1;
    for (var k = i; k <= j; k++) ranks[k] = rank;
    ties.push(j - i + 1);
    i = j + 1;
  }
  var rankSumA = 0;
  all.forEach(function(entry, at){ if (entry.g === 0) rankSumA += ranks[at]; });
  return { ranks: ranks, rankSumA: rankSumA, ties: ties, tied: ties.some(function(t){ return t > 1; }) };
}

/** How many of the C(n1+n2, n1) arrangements give each value of U, by the standard recurrence. */
function exactUCounts(n1, n2) {
  var width = n1 * n2 + 1;
  var counts = [];
  for (var i = 0; i <= n1; i++) {
    counts.push([]);
    for (var j = 0; j <= n2; j++) counts[i].push(null);
  }
  var of = function(a, b) {
    if (counts[a][b]) return counts[a][b];
    var row = new Float64Array(width);
    if (a === 0 || b === 0) {
      row[0] = 1;
    } else {
      var left = of(a - 1, b), down = of(a, b - 1);
      for (var u = 0; u < width; u++) {
        row[u] = (u >= b ? left[u - b] : 0) + down[u];
      }
    }
    counts[a][b] = row;
    return row;
  };
  return of(n1, n2);
}

function normalCdf(z) {
  // Abramowitz & Stegun 26.2.17 on |z|, mirrored: the upper tail from a degree-5 polynomial in t = 1 / (1 + 0.2316419 |z|),
  // with an absolute error under 7.5e-8, enough for a p-value shown to three places.
  var t = 1 / (1 + 0.2316419 * Math.abs(z));
  var poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937
    + t * (-1.821255978 + t * 1.330274429))));
  var upper = 0.3989422804014327 * Math.exp(-z * z / 2) * poly;
  return z >= 0 ? 1 - upper : upper;
}

/** Two-sided Mann-Whitney U. Null with fewer than two values on a side, or one constant value in both. */
function mannWhitney(a, b) {
  var finite = function(v){ return v != null && isFinite(v); };
  a = a.filter(finite);
  b = b.filter(finite);
  var n1 = a.length, n2 = b.length;
  if (n1 < 2 || n2 < 2) return null;
  var ranked = rankedPair(a, b);
  var u1 = ranked.rankSumA - n1 * (n1 + 1) / 2;
  var u2 = n1 * n2 - u1;
  var u = Math.min(u1, u2);

  if (!ranked.tied && n1 <= EXACT_U_MAX && n2 <= EXACT_U_MAX) {
    var counts = exactUCounts(n1, n2);
    var total = 0, atOrBelow = 0;
    for (var k = 0; k < counts.length; k++) {
      total += counts[k];
      if (k <= u) atOrBelow += counts[k];
    }
    return withEffect({ u: u, n1: n1, n2: n2, method: 'exact',
                        p: Math.min(1, 2 * atOrBelow / total) }, a, b);
  }
  // One constant value: nothing to rank.
  if (ranked.ties.length === 1) return null;
  if (ranked.tied) {
    var walked = permutationP(ranked, n1, n2);
    if (walked !== null) {
      return withEffect({ u: u, n1: n1, n2: n2, method: 'permutation', p: walked }, a, b);
    }
  }

  var n = n1 + n2;
  var tieSum = ranked.ties.reduce(function(sum, t){ return sum + (t * t * t - t); }, 0);
  var variance = (n1 * n2 / 12) * ((n + 1) - tieSum / (n * (n - 1)));
  if (!(variance > 0)) return null;
  // Larger of the two U's with a half-step continuity correction, as scipy's asymptotic branch does.
  var z = (Math.max(u1, u2) - n1 * n2 / 2 - 0.5) / Math.sqrt(variance);
  return withEffect({ u: u, n1: n1, n2: n2, method: 'asymptotic',
                      p: Math.min(1, 2 * (1 - normalCdf(z))) }, a, b);
}

/** A test result with the smallest p its sample sizes allow, and how big the difference is. */
function withEffect(test, a, b) {
  test.pMin = smallestPossibleP(test.n1, test.n2);
  // Below 0.05 is out of reach for this sample size.
  test.floor = test.pMin > 0.05;
  var effect = effectOf(a, b);
  test.delta = effect ? effect.delta : null;
  test.shift = effect ? effect.shift : null;
  return test;
}

/**
 * Holm's step-down adjustment of the p of every test in one family: the pairs of one chart, or the measurements of one table. Many tests
 * at 0.05 each give a star by chance somewhere, so the p of the smallest is multiplied by how many there are, the next by one fewer,
 * and so on, never falling below the one before. `p` becomes the adjusted value, the test's own is kept as `pRaw`, and `adjustedOver`
 * says how many tests it was adjusted for. `floor` stays what the sample size alone allows (the smallest p it can give is above 0.05); `pMinAdjusted` is that smallest p after the adjustment.
 */
function holmAdjust(tests) {
  var live = tests.filter(function(t){ return t; });
  var m = live.length;
  if (m < 2) return;
  var running = 0;
  live.slice().sort(function(x, y){ return x.p - y.p; }).forEach(function(t, i) {
    running = Math.max(running, Math.min(1, (m - i) * t.p));
    t.pRaw = t.p; t.p = running; t.adjustedOver = m;
  });
  live.forEach(function(t){ t.pMinAdjusted = Math.min(1, t.pMin * m); });
}

/** The conventional stars, with "ns" spelled out where a blank might stand. */
function significanceStars(p) {
  if (p == null) return '';
  if (p <= 0.0001) return '****';
  if (p <= 0.001) return '***';
  if (p <= 0.01) return '**';
  if (p <= 0.05) return '*';
  return 'ns';
}

function formatP(p, compact) {
  if (p == null) return '–';
  if (p < 0.001) return 'p < 0.001';
  // Not printed to the last digit: a p of 1 is "nothing to tell apart", not proof of equality.
  if (p > 0.995) return 'p ≈ 1';
  return 'p ' + (compact ? '' : '= ') + (p < 0.1 ? p.toFixed(3) : p.toFixed(2));
}

/** The stars and the p behind them, always both. */
function significanceLabel(test) {
  // No label when this many cells cannot reach p < 0.05.
  if (test.floor) return '';
  return significanceStars(test.p) + ' · ' + formatP(test.p, true);
}

/** Every facet is a single object: a folder of cells run without -p. There is no group to compare. */
function isUngrouped(series) {
  return series.length > 1 && series.every(function(s){ return s.units != null && s.units.length < 2; });
}

/**
 * Every pair of facets, tested on the objects behind them, not on their instances.
 * Where the caller gives `units` (one median per object) those are compared and n counts objects.
 * A pair is always returned. With fewer than two objects in a facet, `test` is null and `why` says why.
 * The panel does not fall back to instances.
 */

function pairwiseSignificance(series) {
  if (!view.significance || series.length < 2) return [];
  if (isUngrouped(series)) return [];
  var out = [];
  for (var i = 0; i < series.length; i++) {
    for (var j = i + 1; j < series.length; j++) {
      var a = series[i], b = series[j];
      // A series without `units` is tested on its rows.
      var known = a.units != null && b.units != null;
      var why = null, loneName = null;
      if (known && (a.units.length < 2 || b.units.length < 2)) {
        var lone = a.units.length < 2 ? a : b;
        why = lone.units.length + ' ' + noun(lone.units.length !== 1);
        loneName = lone.label || lone.name;
      }
      var test = why ? null : mannWhitney(known ? a.units : a.values, known ? b.units : b.values);
      // All values equal on both sides: no test.
      if (!why && !test) why = 'identical';
      out.push({ a: i, b: j, test: test, why: why, lone: loneName, perObject: known,
                 aName: a.name, bName: b.name, aLabel: a.label, bLabel: b.label });
    }
  }
  holmAdjust(out.map(function(c){ return c.test; }));
  return out;
}

/**
 * Why pairs were not tested, as lines: "macrophage (1 cell)" for a group too small, "a vs b" for equal values.
 * One annotation, not one bracket per pair. A line breaks after the colon once it is wider than a thumbnail.
 */
function untestedLines(comparisons) {
  var seen = {}, parts = [];
  comparisons.forEach(function(c) {
    if (c.test || c.why === 'identical') return;
    var part = c.lone ? c.lone + ' (' + c.why + ')'
      : (c.aLabel || c.aName) + ' vs ' + (c.bLabel || c.bName) + ' (' + c.why + ')';
    if (!seen[part]) { seen[part] = true; parts.push(part); }
  });
  if (!parts.length) return [];
  var text = parts.join('; ');
  return text.length > 14 ? ['not tested:', text] : ['not tested: ' + text];
}
