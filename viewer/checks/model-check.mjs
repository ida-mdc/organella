// Call the page's model functions on small fixed inputs and compare with numbers worked out by hand or by numpy/scipy.
//
//   node model-check.mjs page.html     prints "ok" and exits 0, or lists every mismatch and exits 1
//
// The built script runs in `vm` with no DOM, as in load-check.mjs; the expected values were computed with
// numpy.percentile, numpy.corrcoef, scipy.stats.mannwhitneyu(method='exact') and exact binomial counts.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(process.argv[2], 'utf8');
const script = [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)][0][1];
const context = vm.createContext({ console, setTimeout, clearTimeout });
vm.runInContext(script, context);
const call = (source) => vm.runInContext(`JSON.stringify(${source})`, context);
const run = (source) => JSON.parse(call(source));

const failures = [];
function near(name, got, want, tolerance = 1e-9) {
  const flat = (v) => (Array.isArray(v) ? v : [v]);
  const g = flat(got), w = flat(want);
  if (g.length !== w.length || g.some((x, i) => !(Math.abs(x - w[i]) <= tolerance))) {
    failures.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
}

// A colour from a report goes into a style attribute: only #rrggbb passes.
if (run("safeColour('#d62728')") !== '#d62728') failures.push('safeColour drops a hex colour');
for (const bad of ['red', '#fff', '#d62728;x', 'red" onmouseover="x', 5, null]) {
  if (run(`safeColour(${JSON.stringify(bad)})`) !== null) failures.push(`safeColour lets ${JSON.stringify(bad)} through`);
}

// The footer's account of the run: totals, then the steps longest first.
const cost = run(`runCostLines({ objects: 2, failed: 0, cost: { wall_s: 62, cpu_s: 190, cores: 8, peak_memory_bytes: 1288490188, memory_total_bytes: 68719476736,
  organella: '0.3.0', python: '3.12.3', platform: 'Linux 6.8', phases_s: { sizes: 0.2, distances: 40, surface: 5.4 } } })`);
if (cost[0] !== '2 objects measured in 1 min 02 s · 3 min 10 s of CPU time on 8 cores · peak memory 1.2 GB of 64 GB · Organella 0.3.0, Python 3.12.3, Linux 6.8')
  failures.push('run cost line: ' + cost[0]);
if (cost[1] !== 'Time by step: distances 40 s · surface 5 s · sizes < 1 s') failures.push('run cost steps: ' + cost[1]);
if (run('runCostLines(null)').length !== 0) failures.push('run cost without stats');

// Box: 1..20 plus three outliers. numpy: quartiles 4.5, 10, 15.5; whiskers 1 and 20; outliers -50, -40, 100.
const box = run('boxSummary([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,100,-50,-40,null,NaN], 120)');
near('box n', box.n, 23);
near('box quartiles', [box.q1, box.median, box.q3], [4.5, 10, 15.5]);
near('box whiskers', [box.low, box.high], [1, 20]);
near('box outliers', box.outliers, [-50, -40, 100]);
// Thinned to two outliers: the two extremes stay.
near('box thinned', run('boxSummary([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,100,-50,-40], 2)').outliers, [-50, 100]);
near('box empty', run('boxSummary([], 5)').n, 0);

// Weighted shares in 4 bins of 45 degrees; 200 falls in the last bin, -5 in none but counts in the total (21).
near('bin shares', run('weightedBinShares([10,50,100,170,200,-5], [1,2,3,4,5,6], 4, 45)'),
     [1 / 21, 2 / 21, 3 / 21, 9 / 21]);
near('isotropic cones', run('isotropicShares(4, false)'),
     [0.1464466094067262, 0.35355339059327373, 0.3535533905932738, 0.14644660940672627]);
near('isotropic plane', run('isotropicShares(4, true)'), [0.25, 0.25, 0.25, 0.25]);

// Mann-Whitney, exact: scipy gives U = 4 and p = 0.05194805194805195.
const mw = run('mannWhitney([1.1,2.3,3.2,4.8,5.1,6.7], [3.9,5.5,7.2,8.1,9.4])');
near('mannWhitney u, p', [mw.u, mw.p], [4, 0.05194805194805195]);

// Holm's adjustment, as statsmodels multipletests(method='holm') gives it: [0.01, 0.04, 0.03] becomes [0.03, 0.06, 0.06].
const holm = run('(function(){ var t = [{p:0.01,pMin:0.01},{p:0.04,pMin:0.01},{p:0.03,pMin:0.01}]; holmAdjust(t); return t; })()');
near('holmAdjust', holm.map((t) => t.p), [0.03, 0.06, 0.06]);
near('holmAdjust keeps the raw p', holm.map((t) => t.pRaw), [0.01, 0.04, 0.03]);

// A distance chart says which groups have values on the run's reach, and that their median is then only a bound.
const capped = run("cappedLine({ cap: 1 }, [{ label: 'a', values: [0.2, 1, 1] }, { label: 'b', values: [0.5, 0.4] }])");
if (!capped.includes('a 2 of 3') || capped.includes('b ') || !capped.includes('For a the median')) failures.push('cappedLine: ' + capped);
if (run("cappedLine({ cap: 1 }, [{ label: 'a', values: [0.2, 0.9] }])") !== '' || run("cappedLine({}, [{ label: 'a', values: [1] }])") !== '') failures.push('cappedLine speaks without values at the reach');

// Pearson r against numpy.corrcoef.
near('pearsonR', run('pearsonR([1,2,3,4,5,6,7], [2.1,3.9,6.2,7.8,10.5,11.9,14.2])'), 0.9985361029462119, 1e-12);

// Share of same-size groups beaten: pool of six, group of two, reach 1.5 -> (C(3,2)/15 + tie half) = 0.3.
near('baselineScore', run('baselineScore([0.5,1,1.5,2,2.5,3], 2, 1.5)'), 0.3);

// Contact groups: a|1 and a|2 touch, a|3 and b|1 stand alone. Reach per column is the nearest member; for two
// columns the larger of the two (2). The group of two beats 2/15 of random pairs from the pool; chance is 1.5.
const outcome = run(`(function() {
  var items = [{ entity: 'a', label: 1, vals: [0.5, 2] }, { entity: 'a', label: 2, vals: [1, 3] },
               { entity: 'a', label: 3, vals: [4, 4] }, { entity: 'b', label: 1, vals: [0.3, 0.2] }];
  var reach = groupReachOf(items, [{ a: 'a|1', b: 'a|2' }], 2);
  var scored = groupScoresOf(reach, [3, 0.5, 2.5, 1, 2, 1.5]);
  var pair = reach.groups.rootOf('a|1');
  return { size: reach.groups.sizeOfRoot(pair), reach: reach.values.get(pair),
           alone: [reach.values.get(reach.groups.rootOf('a|3')), reach.values.get(reach.groups.rootOf('b|1'))],
           score: scored.scores.get(pair), single: scored.scores.get(reach.groups.rootOf('a|3')) };
})()`);
near('group size and reach', [outcome.size, outcome.reach], [2, 2]);
if (outcome.alone.some((v) => v !== null) || outcome.single !== null) failures.push('instances touching nothing must have no value');
near('group score', [outcome.score.score, outcome.score.reach, outcome.score.size, outcome.score.typical],
     [100 * 2 / 15, 2, 2, 1.5]);

// The object table behind the differences: eight objects, one a sliver; a structure's share is its total over the object's volume.
const cells = run(`(function() {
  var vols = [100, 110, 95, 105, 98, 102, 5, 108];
  report.objects = vols.map(function(v, i) { return { object_id: 'c' + i, object_volume: v, segmented_volume: v * 0.5, object_mask_name: 'cell', group_id: i < 4 ? 'a' : 'b' }; });
  report.ents = [];
  vols.forEach(function(v, i) {
    report.ents.push({ object_id: 'c' + i, entity_name: 'cell', entity_kind: 'mask', total_volume: v });
    report.ents.push({ object_id: 'c' + i, entity_name: 'mito', entity_kind: 'label', total_volume: v * 0.2, instance_count: 10 + i });
  });
  var table = cellTable();
  var picked = contrastCells(['c0', 'c1', 'c2'], ['c3', 'c4', 'c5']);
  return { keys: table.list.map(function(f){ return f.key; }), share: cellValue('c0', 'share:mito'), coverage: cellValue('c3', 'coverage'),
           first: picked.length ? picked[0].feature.key : null, floor: smallestPFor(3, 4) };
})()`);
if (!['size', 'coverage', 'count:mito', 'total:mito', 'share:mito'].every((k) => cells.keys.includes(k))) failures.push(`cell table keys: ${cells.keys}`);
near('cell share and coverage', [cells.share, cells.coverage], [20, 50]);
near('smallest p for 3 v 4', [cells.floor.p], [2 / 35], 1e-12);
if (cells.floor.reachable) failures.push('3 v 4 cannot reach p < 0.05');

// The unit and the noun of a report are written into the page as markup: markup in either is refused, plain words pass.
for (const bad of ['<img src=x onerror=alert(1)>', 'um"onload="x', 'a'.repeat(40)]) {
  if (!/Error/.test(String(run(`(() => { try { setUnit(${JSON.stringify(bad)}); return 'accepted'; } catch (e) { return String(e); } })()`))))
    failures.push(`setUnit takes ${JSON.stringify(bad)}`);
}
for (const bad of ['<b>cell</b>', 'cell"x', '<i>/x', '1cell']) {
  if (!/Error/.test(String(run(`(() => { try { settleNoun(${JSON.stringify(bad)}, true); return 'accepted'; } catch (e) { return String(e); } })()`))))
    failures.push(`settleNoun takes ${JSON.stringify(bad)}`);
}
for (const good of ['um', 'nm', 'µm', 'Å', 'pixel']) {
  if (run(`(setUnit(${JSON.stringify(good)}), report.unit)`) !== good) failures.push(`setUnit refuses ${good}`);
}
if (run(`(settleNoun('tomogram/tomograms', true), report.noun)`).many !== 'tomograms') failures.push('settleNoun refuses an irregular plural');

// The smallest instance shown: instances under it, their pairs, and their share of a structure's count and total go; a size the report lacks stays.
const sized = run(`(function() {
  report.planar = false; report.cols = ['volume'];
  var inst = function(label, volume) { return { object_id: 'a', entity_name: 'mito', label_id: label, volume: volume }; };
  report.whole = {
    instances: [inst(1, 0.5), inst(2, 2), inst(3, 5), { object_id: 'a', entity_name: 'mito', label_id: 4 }],
    ents: [{ object_id: 'a', entity_name: 'mito', entity_kind: 'label', instance_count: 4, total_volume: 7.5 },
           { object_id: 'a', entity_name: 'cell', entity_kind: 'mask', total_volume: 100 }],
    contacts: [{ object_id: 'a', entity_name: 'mito', label_a: 1, label_b: 2 }, { object_id: 'a', entity_name: 'mito', label_a: 2, label_b: 3 }]
  };
  view.minSize = 1; applyMinSize();
  var shown = { labels: report.instances.map(function(r){ return r.label_id; }), pairs: report.contacts.length,
                count: report.ents[0].instance_count, total: report.ents[0].total_volume, mask: report.ents[1].total_volume, sizes: hasInstanceSizes() };
  view.minSize = 0; applyMinSize();
  shown.back = [report.instances.length, report.ents[0].instance_count, report.contacts.length];
  return shown;
})()`);
if (JSON.stringify(sized.labels) !== '[2,3,4]') failures.push('smallest instance keeps ' + JSON.stringify(sized.labels));
if (sized.pairs !== 1 || sized.count !== 3 || sized.total !== 7 || sized.mask !== 100 || !sized.sizes) failures.push('smallest instance: ' + JSON.stringify(sized));
if (JSON.stringify(sized.back) !== '[4,4,2]') failures.push('no smallest instance does not restore everything: ' + JSON.stringify(sized.back));

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('ok');
