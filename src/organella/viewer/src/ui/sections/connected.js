// Connected or not: one structure against another, with the distance that counts as connected set on the page.
// The report records distances, not connection, which depends on a distance the reader may change. The slider works on the recorded distances.

// The choice per structure, kept while the charts are drawn again: { target, gap, metric }.
var _connectChoice = {};

/** The slider's span: up to the furthest recorded distance, and never past where distances stop being measured. */
function connectSpan(rows, col) {
  var top = 0;
  rows.forEach(function(r) { if (r[col] != null && isFinite(r[col]) && r[col] > top) top = r[col]; });
  if (report.reachUm !== null) top = Math.min(top, report.reachUm);
  return top;
}

/** The rows that have a distance to the target, each with `__connected` (1 or 0) at this gap. */
function connectRows(rows, col, gap) {
  return rows.filter(function(r){ return r[col] != null && isFinite(r[col]); })
    // A distance equal to the cap means "further than the cap", not "exactly the cap", so it is never connected.
    .map(function(r){ return Object.assign({}, r, { __connected: r[col] <= gap && !(report.reachUm !== null && r[col] >= report.reachUm) ? 1 : 0 }); });
}

/**
 * The block's controls and charts, drawn into `host`.
 *
 *   rows     the instances of the structure `ent`
 *   dCols    the closest-point distance columns, one per target
 *   facets   facetsOf(rows)
 */
function renderConnected(host, rows, ent, dCols, facets) {
  var named = dataName(ent);
  var choice = _connectChoice[ent] = _connectChoice[ent] || {};
  if (dCols.indexOf(choice.target) < 0) choice.target = orderDistDims(dCols)[0];
  var metrics = nonDistMetricCols(rows);
  if (metrics.indexOf(choice.metric) < 0) choice.metric = metrics[0] || null;

  host.innerHTML = '<div class="d-flex flex-wrap align-items-end gap-3 mb-2">'
    + '<div><label class="form-label small mb-1">Connected to</label>'
    + '<select class="form-select form-select-sm" data-role="target">'
    + orderDistDims(dCols).map(function(c) {
        return '<option value="' + escHtml(c) + '">' + escHtml(distColLabel(c)) + '</option>';
      }).join('') + '</select></div>'
    + '<div class="gap-control"><label class="form-label small mb-1">'
    + 'if closer than <b data-role="gap-value">–</b> µm</label>'
    + '<input type="range" class="form-range" data-role="gap">'
    + '<div class="gap-scale"><span>0 µm, touching</span><span data-role="gap-max"></span></div></div>'
    + '<div><label class="form-label small mb-1">or type it</label><input type="number" min="0" step="any" class="form-control form-control-sm gap-num" data-role="gap-num"></div>'
    + (metrics.length
        ? '<div><label class="form-label small mb-1">Compare</label>'
          + '<select class="form-select form-select-sm" data-role="metric">'
          + metrics.map(function(c) {
              return '<option value="' + escHtml(c) + '">' + escHtml(axisColLabel(c)) + '</option>';
            }).join('') + '</select></div>' : '')
    + '</div><div class="chart-note mb-2" data-role="summary"></div>'
    + '<div class="charts-row" data-role="charts"></div>';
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
      choice.gap = top * 0.1;
    }
    choice.fitted = choice.target;
    gapEl.value = choice.gap;
    pick('gap-max').textContent = fmtGap(top) + ' µm' + (report.reachUm !== null && top >= report.reachUm ? ', the distance cap' : ', the furthest recorded');
    pick('gap-num').value = +(+choice.gap).toPrecision(3);
  };

  var draw = function() {
    pick('gap-value').textContent = fmtGap(choice.gap);
    if (document.activeElement !== pick('gap-num')) pick('gap-num').value = +(+choice.gap).toPrecision(3);
    scene.state.connectGaps[ent] = choice.gap;
    // The viewer shows connected or not at this gap: it follows the slider.
    if (scene.ctx && scene.ctx.loaded && scene.ctx.explain && scene.ctx.explain.connected && scene.ctx.explain.entity === ent) {
      scenePaint(scene.ctx);
      sceneWriteExplain(scene.ctx);
    }
    var col = choice.target;
    var label = distColLabel(col);
    var measured = connectRows(rows, col, choice.gap);
    var charts = pick('charts');
    charts.innerHTML = '';
    if (!measured.length) { pick('summary').textContent = 'No distances to ' + label + ' recorded.'; return; }
    var connected = measured.filter(function(r){ return r.__connected; }).length;
    pick('summary').innerHTML = '<b>' + fmtCount(connected) + '</b> of '
      + fmtCount(measured.length) + ' ' + named + ' ('
      + fmtPct(connected, measured.length) + ') are within ' + fmtGap(choice.gap) + ' µm of '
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
      width: 300, height: 268, showFacetTicks: !facets.many, range: [0, 104], explain: connectedSpec(ent, choice.target)
    });

    // Counts, connected and not, per facet.
    var split = facets.split(measured, fallback);
    var el = chartCell(charts, { width: 320 });
    var count = function(f, on) {
      return f.rows.filter(function(r){ return r.__connected === on; }).length;
    };
    // Shares of each facet, so groups of different size read alike; the counts are in the hover.
    drawPlot(el, [
      { type: 'bar', name: 'connected', x: split.map(function(f){ return f.label; }),
        y: split.map(function(f){ return count(f, 1); }), marker: { color: CS.ink },
        hovertemplate: '%{y} connected<extra>%{x}</extra>' },
      { type: 'bar', name: 'not connected', x: split.map(function(f){ return f.label; }),
        y: split.map(function(f){ return count(f, 0); }), marker: { color: CS.grey },
        hovertemplate: '%{y} not connected<extra>%{x}</extra>' }
    ], { barmode: 'stack', barnorm: 'percent', height: 268, margin: { l: 54, r: 6, t: 36, b: 50 },
         title: { text: ent + ' connected vs not' }, yaxis: { title: '% of instances', ticksuffix: '%' },
         xaxis: { type: 'category', automargin: true },
         legend: { orientation: 'h', y: -0.25 } });
    // Shown in 3D as the distance to the target, which is what "connected" is read from: the viewer's slider is the gap.
    explainButton(el, connectedSpec(ent, choice.target));

    // A measurement of the two kinds side by side: is what is connected different?
    if (choice.metric) {
      var parts = [['connected', 1, CS.ink], ['not connected', 0, CS.ink3]].map(function(p) {
        var mine = measured.filter(function(r){ return r.__connected === p[1]; });
        var values = [], valueIds = [], byObject = {};
        mine.forEach(function(r) {
          var v = r[choice.metric];
          if (v == null || !isFinite(v)) return;
          values.push(v);
          valueIds.push(String(r.object_id));
          (byObject[r.object_id] = byObject[r.object_id] || []).push(v);
        });
        return { name: p[0], label: p[0], color: p[2], values: values, valueIds: valueIds,
                 unitIds: Object.keys(byObject),
                 units: Object.keys(byObject).map(function(id) {
                   return quantileSorted(byObject[id].slice().sort(function(a, b){ return a - b; }), 0.5);
                 }) };
      });
      distributionPanel(charts, {
        series: parts, title: panelTitle(ent, axisColLabel(choice.metric)) + ': connected vs not',
        unit: axisColUnit(choice.metric) || null, noun: ent, width: 300, height: 268, explain: connectedSpec(ent, choice.target)
      });
    }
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
