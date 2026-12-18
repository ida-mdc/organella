// What one object is, as numbers: the table behind the cells plot, the flags for unusual objects, and the comparison of two sets of objects.
// No page in here. An object's size, how much the structures cover, and per structure its count, total and share of the object.

var _cellTable = null;

/** The quantities one object has, as `{ list, values }`: `list` is `{ key, label, unit, entity }` in the order to offer, `values[objectId][key]` a number. Built once per report. */
function cellTable() {
  if (_cellTable && _cellTable.objects === report.objects && _cellTable.ents === report.ents) return _cellTable;
  var terms = extentTerms(), maskName = boundingMaskName();
  var list = [], seen = {}, values = {};
  var add = function(key, label, unit, entity) {
    if (!seen[key]) { seen[key] = true; list.push({ key: key, label: label, unit: unit || '', entity: entity || null }); }
  };
  var nounWord = noun();
  var byObject = {};
  report.ents.forEach(function(r){ (byObject[r.object_id] = byObject[r.object_id] || []).push(r); });

  report.objects.forEach(function(o) {
    var row = values[o.object_id] = {};
    var own = analysedExtent(o);
    var region = own && own.bounded ? own.value : null;
    if (region != null) { row.size = region; add('size', nounWord + ' ' + terms.word, terms.unit); }
    var covered = segmentedExtent(o);
    if (region && covered != null) { row.coverage = 100 * covered / region; add('coverage', 'total structures ' + terms.word, '% of ' + nounWord); }
    if (o.contact_count != null && isFinite(o.contact_count)) { row.contacts = +o.contact_count; add('contacts', 'touching pairs', ''); }
    (byObject[o.object_id] || []).forEach(function(e) {
      var name = e.entity_name, total = totalExtent(e);
      var isBound = maskName && name === maskName;
      if (isBound) {
        if (e[terms.round] != null) { row['round:' + name] = +e[terms.round]; add('round:' + name, nounWord + ' ' + terms.roundLabel.toLowerCase(), '', name); }
        if (e.aspect_ratio_major_minor != null) { row['aspect:' + name] = +e.aspect_ratio_major_minor; add('aspect:' + name, nounWord + ' aspect ratio', '', name); }
        return;
      }
      if (e.entity_kind !== 'mask' && e.instance_count != null) {
        row['count:' + name] = +e.instance_count; add('count:' + name, name + ' count', '', name);
      }
      if (total != null && isFinite(total)) {
        row['total:' + name] = +total; add('total:' + name, 'total ' + name + ' ' + terms.word, terms.unit, name);
        if (region) { row['share:' + name] = 100 * total / region; add('share:' + name, name + ' ' + terms.word, '% of ' + nounWord, name); }
      }
      if (e.entity_kind === 'mask') {
        if (e[terms.boundary] != null && isFinite(e[terms.boundary])) { row['edge:' + name] = +e[terms.boundary]; add('edge:' + name, name + ' ' + terms.boundaryLabel.replace(/ \(.*\)$/, '').toLowerCase(), terms.boundaryUnit, name); }
        if (e[terms.round] != null && isFinite(e[terms.round])) { row['round:' + name] = +e[terms.round]; add('round:' + name, name + ' ' + terms.roundLabel.toLowerCase(), '', name); }
        if (e.aspect_ratio_major_minor != null && isFinite(e.aspect_ratio_major_minor)) { row['aspect:' + name] = +e.aspect_ratio_major_minor; add('aspect:' + name, name + ' aspect ratio', '', name); }
      }
    });
  });
  // Only what at least one object has a number for, and where it varies at all: a constant is not a thing to plot or rank.
  var keep = list.filter(function(f) {
    var seenValue = null, varies = false, any = false;
    for (var id in values) {
      var v = values[id][f.key];
      if (v == null || !isFinite(v)) continue;
      any = true;
      if (seenValue === null) seenValue = v; else if (v !== seenValue) varies = true;
    }
    f.varies = varies;
    return any;
  });
  _cellTable = { objects: report.objects, ents: report.ents, list: keep, values: values };
  return _cellTable;
}

function cellValue(id, key) {
  var row = cellTable().values[id];
  var v = row ? row[key] : null;
  return v != null && isFinite(v) ? v : null;
}

/** How a set of values compares with another, in one line per measurement: `{ test, medianA, medianB }`, null where a side has fewer than two numbers. */
function contrastValues(valuesA, valuesB) {
  var a = valuesA.filter(isFinite), b = valuesB.filter(isFinite);
  var test = mannWhitney(a, b);
  if (!test || test.delta == null) return null;
  var sa = a.slice().sort(function(x, y){ return x - y; }), sb = b.slice().sort(function(x, y){ return x - y; });
  return { test: test, medianA: quantileSorted(sa, 0.5), medianB: quantileSorted(sb, 0.5) };
}

/** Every object-level quantity, the objects of `idsA` against those of `idsB`, strongest first (Cliff's delta, ties by the size of the median shift against the spread). */
function contrastCells(idsA, idsB) {
  var items = [];
  cellTable().list.forEach(function(f) {
    if (!f.varies) return;
    var res = contrastValues(idsA.map(function(id){ return cellValue(id, f.key); }).filter(function(v){ return v != null; }),
                             idsB.map(function(id){ return cellValue(id, f.key); }).filter(function(v){ return v != null; }));
    if (!res) return;
    var spread = Math.abs(res.medianA) + Math.abs(res.medianB) || 1;
    items.push({ feature: f, test: res.test, medianA: res.medianA, medianB: res.medianB,
                 relative: Math.abs(res.medianA - res.medianB) / spread });
  });
  return rankContrast(items);
}

/** Strongest first; where the delta ties (it takes few values with few objects) the larger relative change goes first. */
function rankContrast(items) {
  return items.sort(function(x, y) {
    var d = Math.abs(y.test.delta) - Math.abs(x.test.delta);
    return Math.abs(d) > 1e-9 ? d : (y.relative || 0) - (x.relative || 0);
  });
}

/** The smallest two-sided p two sets of this many objects can give, and whether that is under 0.05. */
function smallestPFor(n1, n2) {
  var p = smallestPossibleP(n1, n2);
  return { p: p, reachable: p <= 0.05 };
}
