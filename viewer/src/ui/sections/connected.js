// Connected or not: one structure against another, with the distance that counts as connected set on the page.
// The report records distances, not connection, which depends on a distance the reader may change. The slider works on the recorded distances.

// The choice per structure, kept while the charts are drawn again: { target, gap, metric }.
var _connectChoice = {};

/** The slider's span: up to the furthest recorded distance, and never past where distances stop being measured. */
function connectSpan(rows, col) {
  var top = 0;
  rows.forEach(function(r) { if (r[col] != null && isFinite(r[col]) && r[col] > top) top = r[col]; });
  if (report.reach !== null) top = Math.min(top, report.reach);
  return top;
}

/** The rows that have a distance to the target, each with `__connected` (1 or 0) at this gap. */
function connectRows(rows, col, gap) {
  return rows.filter(function(r){ return r[col] != null && isFinite(r[col]); })
    // A distance equal to the cap means "further than the cap", not "exactly the cap", so it is never connected.
    .map(function(r){ return Object.assign({}, r, { __connected: r[col] <= gap && !(report.reach !== null && r[col] >= report.reach) ? 1 : 0 }); });
}

/**
 * The block's controls and charts, drawn into `host`.
 *
 *   rows     the instances of the structure `ent`
 *   dCols    the closest-point distance columns, one per target
 *   facets   facetsOf(rows)
 */
function renderConnected(host, rows, ent, dCols, facets) {
  var choice = _connectChoice[ent] = _connectChoice[ent] || {};
  if (dCols.indexOf(choice.target) < 0) choice.target = orderDistDims(dCols)[0];
  var metrics = nonDistMetricCols(rows);
  if (metrics.indexOf(choice.metric) < 0) choice.metric = metrics[0] || null;

  host.innerHTML = connectedControlsHtml(dCols, metrics);
  var pick = function(role){ return host.querySelector('[data-role="' + role + '"]'); };
  var targetEl = pick('target'), gapEl = pick('gap'), metricEl = pick('metric');
  targetEl.value = choice.target;
  if (metricEl) metricEl.value = choice.metric;

  // The slider is sized to the target it is about: a micrometre is a long way for one pair and nothing for another.
  var fitSlider = function() {
    var top = connectSpan(rows, choice.target);
    gapEl.max = top;
    gapEl.step = top / 200 || 0.001;
    if (choice.gap == null || choice.gap > top || choice.target !== choice.fitted) {
      // Opens tight, near "touching": opening at the furthest distance would call everything connected.
      choice.gap = scene.state.connectGaps[ent] != null ? Math.min(top, scene.state.connectGaps[ent]) : top * 0.1;
    }
    choice.fitted = choice.target;
    gapEl.value = choice.gap;
    pick('gap-max').textContent = fmtGap(top) + ' ' + U.len + (report.reach !== null && top >= report.reach ? ', the distance cap' : ', the furthest recorded');
    pick('gap-num').value = +(+choice.gap).toPrecision(3);
  };

  var draw = function() {
    pick('gap-value').textContent = fmtGap(choice.gap);
    if (document.activeElement !== pick('gap-num')) pick('gap-num').value = +(+choice.gap).toPrecision(3);
    scene.state.connectGaps[ent] = choice.gap;
    saveUrlState();
    // The viewer shows connected or not at this gap: it follows the slider.
    if (scene.ctx && scene.ctx.loaded && scene.ctx.explain && scene.ctx.explain.connected && scene.ctx.explain.entity === ent) {
      scenePaint(scene.ctx);
      sceneWriteExplain(scene.ctx);
    }
    drawConnectedCharts(pick('charts'), pick('summary'), rows, ent, choice, facets);
  };

  var frame = 0;
  gapEl.oninput = function() {
    choice.gap = +gapEl.value;
    pick('gap-value').textContent = fmtGap(choice.gap);
    // The slider is dragged faster than the charts can be drawn: once per frame is enough.
    if (!frame) frame = requestAnimationFrame(function(){ frame = 0; draw(); });
  };
  var numEl = pick('gap-num');
  numEl.onchange = function() {
    var v = parseFloat(numEl.value);
    if (!isFinite(v) || v < 0) return;
    choice.gap = Math.min(v, +gapEl.max);
    gapEl.value = choice.gap;
    draw();
  };
  targetEl.onchange = function(){ choice.target = targetEl.value; fitSlider(); draw(); };
  if (metricEl) metricEl.onchange = function(){ choice.metric = metricEl.value; draw(); };
  fitSlider();
  draw();
}

/** The picker of the structure connected to, the distance as a slider and a box, and, with measurements to compare, which one. */
function connectedControlsHtml(dCols, metrics) {
  return '<div class="d-flex flex-wrap align-items-end gap-3 mb-2">'
    + '<div><label class="form-label small mb-1">Connected to</label>'
    + '<select class="form-select form-select-sm" data-role="target">'
    + orderDistDims(dCols).map(function(c) {
        return '<option value="' + escHtml(c) + '">' + escHtml(distColLabel(c)) + '</option>';
      }).join('') + '</select></div>'
    + '<div class="gap-control"><label class="form-label small mb-1">'
    + 'if closer than <b data-role="gap-value">–</b> ' + U.len + '</label>'
    + '<input type="range" class="form-range" data-role="gap">'
    + '<div class="gap-scale"><span>0 ' + U.len + ', touching</span><span data-role="gap-max"></span></div></div>'
    + '<div><label class="form-label small mb-1">or type it</label><input type="number" min="0" step="any" class="form-control form-control-sm gap-num" data-role="gap-num"></div>'
    + (metrics.length
        ? '<div><label class="form-label small mb-1">Compare</label>'
          + '<select class="form-select form-select-sm" data-role="metric">'
          + metrics.map(function(c) {
              return '<option value="' + escHtml(c) + '">' + escHtml(axisColLabel(c)) + '</option>';
            }).join('') + '</select></div>' : '')
    + '</div><div class="chart-note mb-2" data-role="summary"></div>'
    + '<div class="charts-row" data-role="charts"></div>';
}

/** The sentence and the charts for the distance and target on show: the share connected, and a measurement of the two kinds. */
function drawConnectedCharts(charts, summaryEl, rows, ent, choice, facets) {
  var named = dataName(ent);
  var col = choice.target;
  var label = distColLabel(col);
  var measured = connectRows(rows, col, choice.gap);
  charts.innerHTML = '';
  if (!measured.length) { summaryEl.textContent = 'No distances to ' + label + ' recorded.'; return; }
  var connected = measured.filter(function(r){ return r.__connected; }).length;
  summaryEl.innerHTML = '<b>' + fmtCount(connected) + '</b> of '
    + fmtCount(measured.length) + ' ' + named + ' ('
    + fmtPct(connected, measured.length) + ') are within ' + fmtGap(choice.gap) + ' ' + U.len + ' of '
    + dataName(label) + '. ' + reachSentence()
    + (connected === 0 ? ' None is connected at this distance: widen it.' : connected === measured.length ? ' Every one is connected at this distance: narrow it.' : '');

  var fallback = { name: ent, color: entColor(ent) };
  // One share per object: the level a condition has replicates at.
  var objects = uniq(measured.map(function(r){ return r.object_id; }));
  var groupOf = {};
  measured.forEach(function(r){ groupOf[r.object_id] = r.group_id; });
  var perObject = objects.map(function(id) {
    var mine = measured.filter(function(r){ return r.object_id === id; });
    return { object_id: id, group_id: groupOf[id],
             share: 100 * mine.filter(function(r){ return r.__connected; }).length / mine.length };
  });
  distributionPanel(charts, {
    series: facets.valuesOf(perObject, 'share', fallback),
    title: '% of ' + ent + ' connected to ' + label, unit: '%', noun: noun(),
    width: 300, height: 268, showFacetTicks: !facets.many, range: [0, 104], explain: connectedSpec(ent, col)
  });
  if (choice.metric) connectedMetricPanel(charts, measured, ent, choice, facets, fallback);
}

/** A measurement of the two kinds side by side: is what is connected different? With groups (or objects) as facets, one such pair per facet, the not-connected one paler. */
function connectedMetricPanel(charts, measured, ent, choice, facets, fallback) {
  var metric = choice.metric;
  var withState = function(flag) {
    return facets.valuesOf(measured.filter(function(r){ return r.__connected === flag; }), metric, fallback);
  };
  var yes = withState(1), no = withState(0), parts = [];
  if (facets.many) {
    facets.split(measured, fallback).forEach(function(f) {
      var a = yes.find(function(x){ return x.name === f.name; }), b = no.find(function(x){ return x.name === f.name; });
      if (a) parts.push(Object.assign({}, a, { label: f.label + ' connected', tick: f.label + '<br>connected', color: f.color }));
      if (b) parts.push(Object.assign({}, b, { label: f.label + ' not connected', tick: f.label + '<br>not', color: withAlpha(f.color, 0.5) }));
    });
  } else {
    yes.forEach(function(a){ parts.push(Object.assign({}, a, { name: 'connected', label: 'connected', color: CS.ink })); });
    no.forEach(function(b){ parts.push(Object.assign({}, b, { name: 'not connected', label: 'not connected', color: CS.ink3 })); });
  }
  distributionPanel(charts, {
    series: parts, title: panelTitle(ent, axisColLabel(metric)) + ': connected vs not',
    unit: axisColUnit(metric) || null, noun: ent, width: 300, height: 268, explain: connectedSpec(ent, choice.target)
  });
}
