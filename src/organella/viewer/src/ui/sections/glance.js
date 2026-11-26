/** Bring up the chart of one measurement of one structure, scroll to it, flash it, and show it in the viewer as its own button would. */
function goToChart(ent, col) {
  if (view.statsEntity !== ent) {
    view.statsEntity = ent;
    renderEntityStats();
  }
  var needle = '|' + ent + '|' + col + '|';
  var button = [].find.call(document.querySelectorAll('.pin-3d'), function(b) {
    return b.dataset.explain.indexOf(needle) >= 0 && /^(metric|distance)\|/.test(b.dataset.explain);
  });
  var cell = button && button.parentNode;
  if (!cell) { document.getElementById('s-entities').scrollIntoView({ behavior: 'smooth' }); return; }
  cell.scrollIntoView({ behavior: 'smooth', block: 'center' });
  cell.classList.remove('flash');
  void cell.offsetWidth;
  cell.classList.add('flash');
  // Pressing the chart's button again lets go, so it is only pressed when the chart is not the one on show.
  if (!cell.classList.contains('pinned')) button.click();
}

/**
 * Who is set against whom: two groups; one group (or one of many) against the others; or the cells picked on the plot against the rest.
 * `{ mode, a: { label, ids, colour }, b: { label, ids, colour } }`, or null when nothing can be compared yet.
 */
function contrastSides() {
  var objects = scopedObjectNames();
  var groupOf = groupOfObject();
  var groups = uniq(objects.map(function(id){ return groupOf[id]; }).filter(Boolean));
  var picked = view.selected.map(String).filter(function(id){ return objects.indexOf(id) >= 0; });
  var rest = objects.filter(function(id){ return picked.indexOf(id) < 0; });
  var canSelect = picked.length >= 2 && rest.length >= 2;
  var mode = view.contrast.mode;
  if (mode === 'selection' && !canSelect) mode = 'groups';
  if (mode === 'groups' && groups.length < 2 && canSelect) mode = 'selection';
  if (mode === 'selection') {
    return { mode: mode, canSelect: canSelect, groups: groups,
      a: { label: picked.length + ' selected', ids: picked, colour: CS.ink },
      b: { label: 'the other ' + rest.length, ids: rest, colour: CS.grey } };
  }
  if (groups.length < 2) return null;
  var a = groups.indexOf(view.contrast.a) >= 0 ? view.contrast.a : groups[0];
  var b = view.contrast.b === '__rest__' && groups.length > 2 ? '__rest__'
    : groups.indexOf(view.contrast.b) >= 0 && view.contrast.b !== a ? view.contrast.b
    : groups.filter(function(g){ return g !== a; })[0];
  var members = function(g){ return objects.filter(function(id){ return groupOf[id] === g; }); };
  return { mode: 'groups', canSelect: canSelect, groups: groups, pickA: a, pickB: b,
    a: { label: a, ids: members(a), colour: groupColor(a) },
    b: b === '__rest__' ? { label: 'all the others', ids: objects.filter(function(id){ return groupOf[id] !== a; }), colour: CS.grey }
                        : { label: b, ids: members(b), colour: groupColor(b) } };
}

/** Per object, the median of one column of an structure's instances: the unit a test between sets of objects uses. */
function instanceUnits(byObject, ids, col) {
  var out = [];
  ids.forEach(function(id) {
    var rows = byObject[id];
    if (!rows) return;
    var xs = [];
    rows.forEach(function(r){ var v = r[col]; if (v != null && isFinite(v)) xs.push(v); });
    if (xs.length) out.push(quantileSorted(xs.sort(function(x, y){ return x - y; }), 0.5));
  });
  return out;
}

/**
 * Where two sets of objects differ most, one structure at a time. Every measurement gets a bar from the middle for how far apart the sets are
 * (Cliff's delta over one number per object, -1 to +1), largest first: the object-level numbers (size, counts, totals, shares, whole-structure shape for masks)
 * and the instance measurements (shape, distances) together. The sets come from `contrastSides`.
 */
function renderDifferences() {
  var host = document.getElementById('glance-diff');
  if (!host) return;
  host.innerHTML = '';
  var sides = contrastSides();
  var N = noun(true);
  if (!sides) {
    if (cellTable().list.some(function(f){ return f.varies; }) && Object.keys(cellTable().values).length >= 5) {
      host.innerHTML = '<p class="diff-hint">Open “Compare the ' + escHtml(N) + '” above and select some to see how they differ from the rest.</p>';
    }
    return;
  }
  var A = sides.a, B = sides.b;
  var inA = new Set(A.ids), inB = new Set(B.ids);
  var forEntity = {}, entityOrder = [];
  var push = function(ent, item) {
    if (!forEntity[ent]) { forEntity[ent] = []; entityOrder.push(ent); }
    forEntity[ent].push(item);
  };

  // Object-level numbers.
  contrastCells(A.ids, B.ids).forEach(function(c) {
    push(c.feature.entity || '', { kind: 'cell', key: c.feature.key, label: c.feature.label, unit: c.feature.unit, test: c.test, relative: c.relative,
                                    medians: [c.medianA, c.medianB] });
  });
  // Instance measurements, from the instances of the objects on either side.
  var rows = filteredInstances().filter(function(r){ return inA.has(r.object_id) || inB.has(r.object_id); });
  uniq(rows.map(function(r){ return r.entity_name; })).forEach(function(ent) {
    var mine = rows.filter(function(r){ return r.entity_name === ent; });
    var byObject = {};
    mine.forEach(function(r){ (byObject[r.object_id] = byObject[r.object_id] || []).push(r); });
    nonDistMetricCols(mine).concat(distCols(mine)).forEach(function(col) {
      var ua = instanceUnits(byObject, A.ids, col), ub = instanceUnits(byObject, B.ids, col);
      var res = contrastValues(ua, ub);
      if (!res) return;
      var spread = Math.abs(res.medianA) + Math.abs(res.medianB) || 1;
      push(ent, { kind: 'instance', key: col, ent: ent, test: res.test, relative: Math.abs(res.medianA - res.medianB) / spread,
                  medians: [res.medianA, res.medianB] });
    });
  });
  if (!entityOrder.length) return;
  // The whole object first, then structures as the report lists them.
  entityOrder.sort(function(x, y){ return (x === '' ? -1 : 0) - (y === '' ? -1 : 0); });

  var diffLabel = function(item) {
    if (item.kind === 'cell') return item.label;
    var col = item.key;
    if (col === 'distance_to_closest_same_type_um') return 'distance to its own kind';
    return col.indexOf('distance_to_') === 0 ? 'distance to ' + distColLabel(col) : axisColLabel(col);
  };
  var rowHtml = function(item, ent) {
    var t = item.test;
    var unit = item.kind === 'cell' ? item.unit : axisColUnit(item.key);
    var width = Math.min(50, Math.abs(t.delta) * 50);
    var bar = t.delta >= 0 ? 'left:50%;width:' + width + '%' : 'right:50%;width:' + width + '%';
    var side = t.delta >= 0 ? A : B;
    var medians = item.medians.map(function(m){ return fmtValue(m); });
    return '<div class="diff-row" data-kind="' + item.kind + '" data-ent="' + escHtml(ent || item.ent || '') + '" data-col="' + escHtml(item.key)
      + '" role="button" tabindex="0" title="' + escHtml('Go to the chart. ' + diffLabel(item) + ': median ' + A.label + ' ' + medians[0] + ' vs ' + B.label + ' ' + medians[1]
        + (t.floor ? '' : ', ' + formatP(t.p) + ', ' + t.n1 + ' vs ' + t.n2 + ' ' + N)) + '">'
      + '<span class="diff-label">' + escHtml(diffLabel(item)) + (unit ? ' <span class="unit">(' + escHtml(unit) + ')</span>' : '') + '</span>'
      + '<span class="diff-bar"><span style="' + bar + ';background:' + side.colour + '"></span></span>'
      + '<span class="diff-num">' + (t.delta >= 0 ? '+' : '−') + Math.abs(t.delta).toFixed(2)
      + (significanceLabel(t) ? ' · ' + escHtml(significanceLabel(t)) : '') + '</span></div>';
  };
  host.onclick = host.onkeydown = function(event) {
    if (event.type === 'keydown' && event.key !== 'Enter') return;
    var row = event.target.closest && event.target.closest('.diff-row');
    if (!row) return;
    if (row.dataset.kind === 'cell') {
      // An object-level number is drawn on the cells plot, against the size.
      cellsAxes.y = row.dataset.col === cellsAxes.x ? cellsAxes.y : row.dataset.col;
      showCellsPlot();
      var plot = document.getElementById('cells-panel');
      if (plot) plot.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      goToChart(row.dataset.ent, row.dataset.col);
    }
  };

  // What can be said about this many objects, and what the ordering means.
  var notes = [];
  var floor = smallestPFor(A.ids.length, B.ids.length);
  if (!floor.reachable) {
    notes.push('With ' + A.ids.length + ' and ' + B.ids.length + ' ' + N + ' no difference can reach p &lt; 0.05, so the bars say how far apart they are, not whether it is real.');
  }
  var saturated = 0;
  entityOrder.forEach(function(ent){ forEntity[ent].forEach(function(i){ if (Math.abs(i.test.delta) > 0.999) saturated++; }); });
  if (saturated >= 4) {
    notes.push(saturated + ' bars are at the maximum, where every one of ' + escHtml(A.label) + ' is above (or below) every one of ' + escHtml(B.label)
      + '. Within those, rows are ordered by the size of the change.');
  }

  // The controls: which sets.
  var controls = '';
  if (sides.canSelect && sides.groups.length >= 2) {
    controls += '<span class="diff-switch">'
      + '<button type="button" data-mode="groups" class="' + (sides.mode === 'groups' ? 'active' : '') + '">Groups</button>'
      + '<button type="button" data-mode="selection" class="' + (sides.mode === 'selection' ? 'active' : '') + '">Selection</button></span>';
  }
  if (sides.mode === 'groups' && sides.groups.length > 2) {
    var opt = function(list, current, extra) {
      return list.map(function(g){ return '<option value="' + escHtml(g) + '"' + (g === current ? ' selected' : '') + '>' + escHtml(g) + '</option>'; }).join('') + (extra || '');
    };
    controls += '<span class="diff-pick"><select data-side="a" class="form-select form-select-sm">' + opt(sides.groups, sides.pickA) + '</select> against '
      + '<select data-side="b" class="form-select form-select-sm">' + opt(sides.groups.filter(function(g){ return g !== sides.pickA; }), sides.pickB,
          '<option value="__rest__"' + (sides.pickB === '__rest__' ? ' selected' : '') + '>all the others</option>') + '</select></span>';
  }
  // One key for every block: which colour is which side. Bars to the right are the first set's, to the left the second's.
  var head = '';
  var key = '<div class="diff-key"><span><i style="background:' + B.colour + '"></i>← ' + escHtml(B.label) + ' higher</span>'
    + '<span><i style="background:' + A.colour + '"></i>' + escHtml(A.label) + ' higher →</span></div>';
  host.innerHTML = '<div class="diff-title">Where do ' + escHtml(A.label) + ' and ' + escHtml(B.label) + ' differ most?</div>'
    + (controls ? '<div class="diff-controls">' + controls + '</div>' : '')
    + key + (notes.length ? '<div class="diff-notes">' + notes.map(function(n){ return '<p>' + n + '</p>'; }).join('') + '</div>' : '')
    + '<div class="diff-blocks">' + entityOrder.map(function(ent) {
        var items = rankContrast(forEntity[ent]);
        var first = items.slice(0, 6).map(function(i){ return rowHtml(i, ent); }).join('');
        var rest = items.slice(6).map(function(i){ return rowHtml(i, ent); }).join('');
        return '<div class="diff-block"><h4>' + (ent === '' ? 'The whole ' + escHtml(noun()) : dataName(ent)) + '</h4>' + head + first
          + (rest ? '<details class="per-object diff-more"><summary>Show the other ' + (items.length - 6) + '</summary>' + rest + '</details>' : '') + '</div>';
      }).join('') + '</div>'
    + '<p class="diff-note">Press a row to go to its chart (an object-level number is drawn on the plot above). The bar is Cliff’s delta between the two sets, from −1 to +1.</p>';
  host.querySelectorAll('.diff-switch button').forEach(function(b) {
    b.onclick = function(){ view.contrast.mode = b.dataset.mode; renderDifferences(); };
  });
  host.querySelectorAll('.diff-pick select').forEach(function(sel) {
    sel.onchange = function(){
      view.contrast.mode = 'groups';
      view.contrast[sel.dataset.side] = sel.value;
      if (sel.dataset.side === 'a' && view.contrast.b === sel.value) view.contrast.b = '';
      renderDifferences();
    };
  });
}

pageHooks.differences = renderDifferences;

/** The top of the report: the groups in the charts' colours, what the batch's size allows a test to say, how to read what follows, and which part of the file each section is made of. */
function renderGlance() {
  var host = document.getElementById('glance-groups');
  if (!host) return;
  var groups = groupNames();
  var members = {};
  filteredObjects().forEach(function(o) {
    if (o.group_id) (members[o.group_id] = members[o.group_id] || []).push(o.object_id);
  });
  document.getElementById('fact-groups-row').style.display = groups.length < 2 ? 'none' : '';
  host.innerHTML = groups.length < 2 ? '' : groups.map(function(g) {
      var ids = members[g] || [];
      return '<span class="item" title="' + escHtml(ids.join(', ')) + '"><i style="background:'
        + groupColor(g) + '"></i>' + escHtml(g) + ' <span class="muted">' + ids.length + ' '
        + noun(ids.length !== 1) + '</span></span>';
    }).join('');

  renderDifferences();
}
