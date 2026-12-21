// The few statistics the figures draw: quantiles, the rank test the report uses between groups, and polarity indices.

/** The q-quantile of sorted values, by linear interpolation. */
export function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const at = (sorted.length - 1) * q, lo = Math.floor(at), hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** Five numbers that summarise a distribution: the 5th, 25th, 50th, 75th and 95th percentiles, and how many values. */
export function fiveOf(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  return { n: v.length, q: [.05, .25, .5, .75, .95].map(q => quantile(v, q)) };
}

function normalCdf(z) {
  const t = 1 / (1 + .2316419 * Math.abs(z));
  const upper = .3989422804014327 * Math.exp(-z * z / 2) * t * (.319381530 + t * (-.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - upper : upper;
}

/** How many of the C(n1+n2, n1) arrangements give each value of U. */
function exactU(n1, n2) {
  const memo = {};
  const of = (a, b) => {
    const k = a + ',' + b;
    if (memo[k]) return memo[k];
    const row = new Float64Array(n1 * n2 + 1);
    if (a === 0 || b === 0) row[0] = 1;
    else { const l = of(a - 1, b), d = of(a, b - 1); for (let u = 0; u < row.length; u++) row[u] = (u >= b ? l[u - b] : 0) + d[u]; }
    return memo[k] = row;
  };
  return of(n1, n2);
}

/**
 * Two-sided Mann–Whitney U on two sets of values: exact without ties up to 20 a side, else the normal approximation
 * with the tie correction. Also the smallest p these sizes allow. Null with fewer than two values on a side.
 */
export function mannWhitney(a, b) {
  a = a.filter(Number.isFinite); b = b.filter(Number.isFinite);
  const n1 = a.length, n2 = b.length;
  if (n1 < 2 || n2 < 2) return null;
  const all = a.map(v => ({ v, g: 0 })).concat(b.map(v => ({ v, g: 1 }))).sort((x, y) => x.v - y.v);
  const ranks = new Array(all.length), ties = [];
  for (let i = 0; i < all.length;) {
    let j = i;
    while (j + 1 < all.length && all[j + 1].v === all[i].v) j++;
    for (let k = i; k <= j; k++) ranks[k] = (i + j) / 2 + 1;
    ties.push(j - i + 1); i = j + 1;
  }
  if (ties.length === 1) return null;
  const rankA = all.reduce((s, e, i) => s + (e.g === 0 ? ranks[i] : 0), 0);
  const u1 = rankA - n1 * (n1 + 1) / 2, u = Math.min(u1, n1 * n2 - u1);
  let logC = 0;
  for (let k = 1; k <= n1; k++) logC += Math.log(n2 + k) - Math.log(k);
  const pMin = Math.min(1, 2 / Math.exp(logC));
  if (ties.every(t => t === 1) && n1 <= 20 && n2 <= 20) {
    const c = exactU(n1, n2);
    let total = 0, below = 0;
    c.forEach((x, k) => { total += x; if (k <= u) below += x; });
    return { p: Math.min(1, 2 * below / total), pMin, n1, n2 };
  }
  const n = n1 + n2, tieSum = ties.reduce((s, t) => s + t ** 3 - t, 0);
  const variance = n1 * n2 / 12 * ((n + 1) - tieSum / (n * (n - 1)));
  if (!(variance > 0)) return null;
  const z = (Math.max(u1, n1 * n2 - u1) - n1 * n2 / 2 - .5) / Math.sqrt(variance);
  return { p: Math.min(1, 2 * (1 - normalCdf(z))), pMin, n1, n2 };
}

/** Holm's adjustment over one family of tests, in place: each test's `p` becomes the adjusted value and `pRaw` keeps its own. */
export function holm(tests) {
  const live = tests.filter(Boolean).sort((x, y) => x.p - y.p);
  let floor = 0;
  live.forEach((t, i) => { t.pRaw = t.p; t.pMin = Math.min(1, t.pMin * live.length); floor = Math.max(floor, Math.min(1, t.p * (live.length - i))); t.p = floor; });
  return tests;
}

/** A p value as the report writes it: the stars and the p behind them. Nothing where this many objects cannot reach 0.05, after adjusting for the number of tests. */
export function pText(t) {
  if (!t || t.pMin > .05) return '';
  const p = t.p, stars = p <= 1e-4 ? '****' : p <= .001 ? '***' : p <= .01 ? '**' : p <= .05 ? '*' : 'ns';
  return `${stars} · ${p < .001 ? 'p < 0.001' : p > .995 ? 'p ≈ 1' : 'p ' + (p < .1 ? p.toFixed(3) : p.toFixed(2))}`;
}

/**
 * Polarity-JaM's indices of unit directions against an axis, each direction weighted (by size):
 * V the weighted mean cosine to the axis, R the length of the weighted mean direction.
 */
export function polarity(units, axis, weights) {
  if (!units.length) return null;
  let total = 0, cos = 0;
  const sum = new Array(axis.length).fill(0);
  units.forEach((u, i) => {
    const w = weights ? weights[i] : 1;
    total += w;
    let d = 0;
    for (let k = 0; k < axis.length; k++) { sum[k] += w * u[k]; d += u[k] * axis[k]; }
    cos += w * d;
  });
  return { V: cos / total, R: Math.hypot(...sum) / total, n: units.length };
}

/** The upper tail of the chi-square distribution with k degrees of freedom: Q(k/2, x/2), the regularized upper incomplete gamma. */
export function chiSquareTail(x, k) {
  if (!(x > 0)) return 1;
  const a = k / 2, z = x / 2;
  const lnGamma = v => { const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, .1208650973866179e-2, -.5395239384953e-5];
    let y = v, t = v + 5.5; t -= (v + .5) * Math.log(t); let s = 1.000000000190015; for (const ci of c) s += ci / ++y; return -t + Math.log(2.5066282746310005 * s / v); };
  const front = Math.exp(-z + a * Math.log(z) - lnGamma(a));
  if (z < a + 1) {             // the series for the lower part, then its complement
    let sum = 1 / a, term = sum;
    for (let n = 1; n < 500; n++) { term *= z / (a + n); sum += term; if (Math.abs(term) < Math.abs(sum) * 1e-14) break; }
    return Math.max(0, 1 - sum * front);
  }
  // Lentz's continued fraction for the upper part.
  let b = z + 1 - a, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a); b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d; const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return Math.min(1, front * h);
}

/**
 * The Kruskal–Wallis test over several groups of values: H with ties corrected, its p from the chi-square with groups − 1 degrees of
 * freedom, and ε², the share of the ranks' spread the groups explain (0 none, 1 all). pMin is the p the groups would get if fully apart,
 * so a p this many values cannot reach is not printed.
 */
export function kruskal(groups) {
  const gs = groups.map(g => g.filter(Number.isFinite)).filter(g => g.length > 0);
  if (gs.length < 2 || gs.some(g => g.length < 2)) return null;
  const all = gs.flatMap((g, i) => g.map(v => ({ v, i }))).sort((x, y) => x.v - y.v), n = all.length;
  const ranks = new Float64Array(n);
  let tie = 0;
  for (let i = 0; i < n;) {
    let j = i;
    while (j + 1 < n && all[j + 1].v === all[i].v) j++;
    for (let k = i; k <= j; k++) ranks[k] = (i + j) / 2 + 1;
    const t = j - i + 1; tie += t ** 3 - t; i = j + 1;
  }
  const C = 1 - tie / (n ** 3 - n);
  if (!(C > 0)) return null;
  const stat = sums => (12 / (n * (n + 1)) * sums.reduce((s, r, i) => s + r * r / gs[i].length, 0) - 3 * (n + 1));
  const sums = gs.map(() => 0);
  all.forEach((e, k) => { sums[e.i] += ranks[k]; });
  const H = stat(sums) / C, df = gs.length - 1;
  // Fully apart: the groups' ranks in one block each.
  let at = 0;
  const apart = gs.map(g => { const s = g.length * (at + 1 + at + g.length) / 2; at += g.length; return s; });
  return { p: chiSquareTail(H, df), pMin: chiSquareTail(stat(apart), df), H, eps2: H / (n - 1), df, n };
}
