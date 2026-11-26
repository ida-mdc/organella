// "Compare the cells": one point per object, any two of its numbers on the axes, boxes or lassos to pick some, and what to do with the pick.
// The numbers come from model/cells.js. The pick (`view.selected`) feeds the viewer, the comparison below, and the "only these" filter.

var cellsAxes = { x: null, y: null, mark: true };

/** A quantity spanning decades is read on a log axis; one that is a share or a ratio is not. */
function cellsLogAxis(key) {
  if (!/^(size|total:|count:|edge:)/.test(key)) return false;
  var xs = Object.keys(cellTable().values).map(function(id){ return cellValue(id, key); }).filter(function(v){ return v != null && v > 0; });
  return xs.length > 2 && Math.max.apply(null, xs) / Math.min.apply(null, xs) > 30;
}

function cellsFeature(key) { return cellTable().list.filter(function(f){ return f.key === key; })[0]; }

function cellsAxisTitle(f, log) {
  return f.label + (f.unit ? ' (' + f.unit + ')' : '') + (log ? ', log scale' : '');
}

/** The ids as chips that show the object in the viewer when pressed. */
function cellChips(ids, limit) {
  var shown = ids.slice(0, limit || 14);
  return shown.map(function(id) {
    return '<button type="button" class="cell-chip" data-cell="' + escHtml(id) + '">' + escHtml(id) + '</button>';
  }).join('') + (ids.length > shown.length ? '<span class="cell-more">+ ' + (ids.length - shown.length) + ' more</span>' : '');
}

var cellsOpen = false;

/** Whether there is anything to plot: three objects or more, and two numbers that vary. */
function cellsPlottable() {
  var table = cellTable();
  return Object.keys(table.values).length >= 3 && table.list.filter(function(f){ return f.varies; }).length >= 2;
}

/** Open the comparison, as pressing its line does. */
function showCellsPlot() { cellsOpen = true; renderCells(); }

/** One quiet line under the table. Opening it draws the plot; nothing is drawn, or shown, until it is asked for. */
function renderCells() {
  var host = document.getElementById('cells-panel');
  if (!host) return;
  host.innerHTML = '';
  if (!cellsPlottable()) return;
  var fold = document.createElement('details');
  fold.className = 'per-object cells-fold';
  fold.open = cellsOpen;
  var label = document.createElement('summary');
  label.textContent = 'Compare the ' + noun(true) + ' one against another, pick some, look at them';
  var body = document.createElement('div');
  body.id = 'cells-body';
  fold.append(label, body);
  host.appendChild(fold);
  var drawn = false;
  var draw = function() { if (drawn) return; drawn = true; drawCells(body); };
  fold.addEventListener('toggle', function() { cellsOpen = fold.open; if (fold.open) draw(); });
  if (cellsOpen) draw();
}

function drawCells(host) {
  host.innerHTML = '';
  var table = cellTable();
  var ids = Object.keys(table.values);
  var features = table.list.filter(function(f){ return f.varies; });
  // Two objects, or one quantity, leave nothing to plot.
  if (ids.length < 3 || features.length < 2) return;

  if (!cellsFeature(cellsAxes.x) || !cellsFeature(cellsAxes.y) || cellsAxes.x === cellsAxes.y) {
    cellsAxes.x = (features.filter(function(f){ return f.key === 'size'; })[0] || features[0]).key;
    var other = features.filter(function(f){ return f.key !== cellsAxes.x; });
    cellsAxes.y = (other.filter(function(f){ return f.key === 'coverage'; })[0] || other[0]).key;
  }
  var unusual = unusualCells();
  var flagged = Object.keys(unusual);
  var groupOf = groupOfObject();
  var hasGroups = groupNames().length > 1;
  var N = Noun(true).toLowerCase();

  var options = function(current) {
    return features.map(function(f) {
      return '<option value="' + escHtml(f.key) + '"' + (f.key === current ? ' selected' : '') + '>' + escHtml(f.label + (f.unit ? ' (' + f.unit + ')' : '')) + '</option>';
    }).join('');
  };
  host.innerHTML = '<div class="subsection-label">How do the ' + escHtml(N) + ' compare with each other?</div>'
    + '<p class="subsection-desc">One point per ' + escHtml(noun()) + '. Pick any two of its numbers; drag a box or a lasso round points to select them,'
    + ' or press one to see it in 3D.' + (hasGroups ? ' Colours are the groups.' : '') + '</p>'
    + '<div class="cells-controls"><label>Across <select id="cells-x" class="form-select form-select-sm">' + options(cellsAxes.x) + '</select></label>'
    + '<label>Up <select id="cells-y" class="form-select form-select-sm">' + options(cellsAxes.y) + '</select></label>'
    + (flagged.length ? '<label class="cells-mark"><input type="checkbox" id="cells-mark"' + (cellsAxes.mark ? ' checked' : '') + '> Ring the unusual ('
        + flagged.length + ')</label>' : '')
    + '</div><div class="cells-plot" id="cells-plot"></div>'
    + '<div id="cells-select" class="cells-select"></div>'
    + (flagged.length ? '<div id="cells-unusual" class="cells-unusual"></div>' : '');

  host.querySelector('#cells-x').onchange = function(){ cellsAxes.x = this.value; if (cellsAxes.y === this.value) cellsAxes.y = features.filter(function(f){ return f.key !== cellsAxes.x; })[0].key; drawCells(host); };
  host.querySelector('#cells-y').onchange = function(){ cellsAxes.y = this.value; if (cellsAxes.x === this.value) cellsAxes.x = features.filter(function(f){ return f.key !== cellsAxes.y; })[0].key; drawCells(host); };
  var mark = host.querySelector('#cells-mark');
  if (mark) mark.onchange = function(){ cellsAxes.mark = this.checked; drawCells(host); };

  var fx = cellsFeature(cellsAxes.x), fy = cellsFeature(cellsAxes.y);
  var logX = cellsLogAxis(fx.key), logY = cellsLogAxis(fy.key);
  var picked = new Set(view.selected.map(String));
  var tip = function(id) {
    var reasons = (unusual[id] || []).map(function(u){ return u.label + (u.z > 0 ? ' high' : ' low'); });
    return '<b>' + escHtml(id) + '</b>' + (groupOf[id] ? '<br>' + escHtml(groupOf[id]) : '') + (reasons.length ? '<br>unusual: ' + escHtml(reasons.join(', ')) : '');
  };

  // One trace per group, or one for all; selected points are drawn full, the rest paler once something is selected.
  var series = hasGroups ? uniq(ids.map(function(id){ return groupOf[id] || '(no group)'; })) : [null];
  var traces = [];
  series.forEach(function(g) {
    var members = ids.filter(function(id){ return g === null || (groupOf[id] || '(no group)') === g; })
      .filter(function(id){ return cellValue(id, fx.key) != null && cellValue(id, fy.key) != null; });
    if (!members.length) return;
    var colour = g === null ? CS.accent : groupColor(g);
    traces.push({
      type: 'scatter', mode: 'markers', name: g === null ? noun(true) : g, showlegend: hasGroups,
      x: members.map(function(id){ return cellValue(id, fx.key); }), y: members.map(function(id){ return cellValue(id, fy.key); }),
      customdata: members, text: members.map(tip), hovertemplate: '%{text}<br>' + escHtml(fx.label) + ': %{x:.3g}<br>' + escHtml(fy.label) + ': %{y:.3g}<extra></extra>',
      marker: {
        color: colour, size: 10,
        opacity: members.map(function(id){ return picked.size && !picked.has(id) ? 0.35 : 0.9; }),
        line: { width: members.map(function(id){ return picked.has(id) ? 2.5 : cellsAxes.mark && unusual[id] ? 2 : 0.8; }),
                color: members.map(function(id){ return picked.has(id) ? CS.ink : cellsAxes.mark && unusual[id] ? '#c0392b' : '#ffffff'; }) }
      }
    });
  });
  var layout = {
    height: 360, margin: { l: 60, r: 16, t: 8, b: 48 }, dragmode: 'select', hovermode: 'closest',
    xaxis: { type: logX ? 'log' : 'linear', title: { text: cellsAxisTitle(fx, logX) } },
    yaxis: { type: logY ? 'log' : 'linear', title: { text: cellsAxisTitle(fy, logY) } },
    legend: { orientation: 'h', y: 1.08 }
  };
  var plotEl = host.querySelector('#cells-plot');
  drawPlot(plotEl, traces, layout, { responsive: true, displaylogo: false,
    modeBarButtonsToRemove: ['zoom2d', 'pan2d', 'zoomIn2d', 'zoomOut2d', 'autoScale2d', 'resetScale2d', 'toImage'] });
  plotEl.on('plotly_selected', function(event) {
    if (!event || !event.points) return;
    var chosen = uniq(event.points.map(function(p){ return String(p.customdata); }));
    setSelection(chosen, false);
  });
  plotEl.on('plotly_deselect', function(){ setSelection([], false); });
  plotEl.on('plotly_click', function(event) {
    var point = event && event.points && event.points[0];
    if (point && point.customdata != null) showCellInViewer(String(point.customdata));
  });

  renderCellSelection();
  var unusualHost = host.querySelector('#cells-unusual');
  if (unusualHost) {
    unusualHost.innerHTML = '<span class="cells-label">Unusual ' + escHtml(N) + '</span>'
      + flagged.sort(function(a, b){ return Math.abs(unusual[b][0].z) - Math.abs(unusual[a][0].z); }).slice(0, 12).map(function(id) {
          var why = unusual[id].slice(0, 2).map(function(u){ return u.label + (u.z > 0 ? ' high' : ' low'); }).join(', ');
          return '<button type="button" class="cell-chip" data-cell="' + escHtml(id) + '" title="' + escHtml(why) + '">' + escHtml(id)
            + ' <small>' + escHtml(why) + '</small></button>';
        }).join('')
      + '<button type="button" class="cells-btn" id="cells-pick-unusual">Select them</button>';
    unusualHost.querySelector('#cells-pick-unusual').onclick = function(){ setSelection(flagged, true); };
  }
  host.onclick = function(event) {
    var chip = event.target.closest && event.target.closest('.cell-chip');
    if (chip) showCellInViewer(chip.dataset.cell);
  };
}

/** Set the pick; the plot redraws to show it when asked (a drag already shows its own box). */
function setSelection(ids, redraw) {
  view.selected = ids;
  var body = document.getElementById('cells-body');
  if (redraw && body) drawCells(body); else renderCellSelection();
  pageHooks.differences();
}

/** The line under the plot: who is picked and what can be done with them. */
function renderCellSelection() {
  var bar = document.getElementById('cells-select');
  if (!bar) return;
  var ids = view.selected;
  if (!ids.length) { bar.innerHTML = '<span class="cells-hint">Nothing selected.</span>'; return; }
  var rest = Object.keys(cellTable().values).length - ids.length;
  bar.innerHTML = '<span class="cells-label">' + ids.length + ' selected</span>' + cellChips(ids, 12)
    + (rest >= 2 && ids.length >= 2 ? '<button type="button" class="cells-btn" id="cells-compare">Where do they differ from the other ' + rest + '?</button>' : '')
    + '<button type="button" class="cells-btn" id="cells-only">Only these in the report</button>'
    + '<button type="button" class="cells-btn quiet" id="cells-clear">Clear</button>';
  bar.querySelector('#cells-clear').onclick = function(){ setSelection([], true); };
  bar.querySelector('#cells-only').onclick = function() {
    view.subset = new Set(ids.map(String));
    view.only = '';
    pageHooks.redraw('Narrowing to the ' + ids.length + ' selected…');
  };
  var compare = bar.querySelector('#cells-compare');
  if (compare) compare.onclick = function() {
    view.contrast = { mode: 'selection', a: '', b: '' };
    pageHooks.differences();
    var target = document.getElementById('glance-diff');
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
}

/** A chip in the header says the report is narrowed to a pick, and lets go of it. */
function renderSubsetChip() {
  var chip = document.getElementById('subset-chip');
  if (!chip) return;
  chip.classList.toggle('d-none', !view.subset);
  if (!view.subset) return;
  chip.innerHTML = 'Only ' + view.subset.size + ' selected ' + escHtml(noun(view.subset.size !== 1)) + ' <span aria-hidden="true">✕</span>';
  chip.title = 'Show every ' + noun() + ' again';
  chip.onclick = function() {
    view.subset = null;
    pageHooks.redraw('Showing everything…');
  };
}
