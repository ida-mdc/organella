// Every "how big / how far" panel is drawn here, for instances and for groups.
// Two styles, chosen for the whole report: distribution (a box per facet) and histogram (a shape per facet).

/** What every chart is drawn with: it follows its container, and has no toolbar. */
var PLOT_CONFIG = { responsive: true, displayModeBar: false };

/** A card for one chart in `host` (a fixed `width` in px, or `wide` to span two columns); the chart and its notes go inside it. */
function chartCell(host, opts) {
  opts = opts || {};
  var cell = document.createElement('div');
  cell.className = 'chart-cell' + (opts.wide ? ' wide' : '');
  if (opts.width) cell.style.width = opts.width + 'px';
  host.appendChild(cell);
  return cell;
}

/** Shared layout: titles on the left, one type size, one ink. */
function drawPlot(el, traces, layout, config) {
  layout = layout || {};
  config = config || PLOT_CONFIG;
  if (layout.title && layout.title.text) {
    layout.title = Object.assign({ x: 0, xref: 'container', xanchor: 'left', y: 0.98,
      yref: 'container', yanchor: 'top', font: { size: 14, color: CS.ink } }, layout.title);
  }
  layout.font = Object.assign({ size: 11, color: CS.ink2 }, layout.font);
  layout.paper_bgcolor = layout.paper_bgcolor || 'rgba(0,0,0,0)';
  return Plotly.newPlot(el, traces, layout, config);
}

// Up to this many values in one box and the numbers are drawn instead of quartiles.
var FEW_VALUES = 4;

// The outliers drawn are an even sample of those beyond the whiskers, extremes included.
var BOX_OUTLIERS_SHOWN = 120;

/** What a dot is called on hover: the object, and for an instance its structure and label. */
function pointText(ref) {
  if (ref === null || typeof ref !== 'object') return noun() + ' ' + ref;
  return noun() + ' ' + ref.id + (ref.label != null ? ' · ' + ref.entity + ' ' + ref.label : '');
}

/** A dot was pressed: its object is shown, and an instance is the one picked out in it. */
function showPointInViewer(ref) {
  if (ref !== null && typeof ref === 'object') showCellInViewer(ref.id, ref.label != null ? ref : null);
  else showCellInViewer(ref);
}

/** A box from quartiles computed here: Plotly's own box would draw every outlier as a node, and could not say whose each is.
 *  The outliers are dots of their own; where the series knows which object each value is from (`valueIds`), a dot is that
 *  object and pressing it shows it in the viewer. */
function boxTraces(f) {
  var refs = f.valueRefs, ids = refs || f.valueIds;
  var sum = boxSummary(f.values, BOX_OUTLIERS_SHOWN, ids);
  var tip = '%{y:.3g}<extra>' + f.name + '</extra>';
  if (sum.n <= 1) return [{ type:'box', name:f.label, y:f.values, boxpoints:false, marker:{ color:f.color },
    line:{ color:f.color }, showlegend:false, hovertemplate:tip }];
  // Quartiles of a handful of numbers say nothing: draw the numbers themselves, and the median as a bar across them.
  if (sum.n <= FEW_VALUES) {
    var sorted = f.values.slice().sort(function(a, b){ return a - b; });
    return [{ type:'scatter', mode:'markers', x:f.values.map(function(){ return f.tick || f.label; }), y:f.values,
      customdata: ids, text: ids ? ids.map(pointText) : undefined,
      marker:{ color:f.color, size:9, line:{ color:CS.ink, width:1 } }, showlegend:false,
      hovertemplate: ids ? '%{text}: %{y:.3g}<extra>' + f.name + ' (click to show)</extra>' : '%{y:.3g}<extra>' + f.name + '</extra>' },
      { type:'scatter', mode:'markers', x:[f.tick || f.label], y:[quantileSorted(sorted, 0.5)], showlegend:false, hoverinfo:'skip',
        marker:{ symbol:'line-ew', size:30, color:f.color, line:{ color:f.color, width:2.5 } } }];
  }
  var box = { type:'box', name:f.label, x:[f.tick || f.label], q1:[sum.q1], median:[sum.median], q3:[sum.q3],
    lowerfence:[sum.low], upperfence:[sum.high], marker:{ color:f.color }, line:{ color:f.color }, showlegend:false,
    hovertemplate:tip };
  var traces = [box];
  if (sum.outliers.length) {
    var named = !!f.valueIds;
    traces.push({ type:'scatter', mode:'markers', x:sum.outliers.map(function(){ return f.tick || f.label; }), y:sum.outliers,
      customdata: named ? sum.outlierIds : undefined,
      text: named ? sum.outlierIds.map(pointText) : undefined,
      marker:{ color:f.color, size:6 }, showlegend:false,
      hovertemplate: named ? '%{text}: %{y:.3g}<extra>' + f.name + ' (click to show)</extra>' : undefined,
      hoverinfo: named ? undefined : 'skip' });
  }
  return traces;
}

var PANEL_WIDTH = 262;

var PANEL_HEIGHT = 236;

/** Panel title with the structure in it ("er volume", not "volume"), so a screenshot reads alone. */
function panelTitle(subject, metric) {
  return subject ? subject + ' ' + metric : metric;
}

/** One value per facet is a bar chart; a box over one observation is a line. */
function isSingleValued(series) {
  return series.every(function(f){ return f.values.length <= 1; });
}

/** The y range for a panel where every value is equal. Plotly pads by ±1, which draws a negative distance. */
function flatRange(span, opts) {
  if (span.max !== span.min) return null;
  if (opts.range) return opts.range.slice();
  var value = span.max;
  if (value === 0) return [0, 1];
  return value > 0 ? [0, value * 1.6] : [value * 1.6, 0];
}

/**
 * Draw one population as a panel, and say whether the groups differ.
 * `series` is one entry per facet: `{ name, label, color, values }`. `name` goes in the hover and brackets, `label` on the axis.
 */
function distributionPanel(host, opts) {
  var series = opts.series.filter(function(f){ return f.values.length; });
  if (!series.length) return null;
  var el = chartCell(host, { width: opts.width || PANEL_WIDTH });
  if (opts.explain) explainButton(el, opts.explain);
  var plotEl = document.createElement('div');
  el.appendChild(plotEl);

  var comparisons = opts.noSignificance ? [] : pairwiseSignificance(series);
  var bars = isSingleValued(series);
  var plot = bars ? barPlot(series, opts)
    : view.plotStyle === 'histogram' ? histogramPlot(series, opts)
    : boxPlot(series, opts, comparisons);
  var layout = plot.layout;

  // A histogram has the values along x, so its reference and cap lines stand upright.
  var across = view.plotStyle === 'histogram' && !bars;
  // The reference line (50% for baseline scores), drawn before the brackets append to the same list.
  if (opts.reference != null) {
    layout.shapes = layout.shapes || [];
    layout.shapes.push(across ? { type:'line', xref:'x', yref:'paper', x0:opts.reference, x1:opts.reference, y0:0, y1:1, line:{ color:CS.ink3, width:1, dash:'dot' } }
                              : { type:'line', xref:'paper', yref:'y', x0:0, x1:1, y0:opts.reference, y1:opts.reference, line:{ color:CS.ink3, width:1, dash:'dot' } });
  }
  // Where the run's reach caps a distance: whatever sits on this line is that far or further, not that far exactly.
  if (opts.cap != null) {
    layout.shapes = layout.shapes || [];
    layout.shapes.push(across ? { type:'line', xref:'x', yref:'paper', x0:opts.cap, x1:opts.cap, y0:0, y1:1, line:{ color:CS.ink3, width:1, dash:'dash' } }
                              : { type:'line', xref:'paper', yref:'y', x0:0, x1:1, y0:opts.cap, y1:opts.cap, line:{ color:CS.ink3, width:1, dash:'dash' } });
  }
  drawPlot(plotEl, plot.traces, layout);
  // A diamond is a cell, and so is an outlier dot whose series knows its object: press either and the viewer shows that cell.
  var dotsNamed = series.some(function(f){ return f.valueIds && !bars && view.plotStyle !== 'histogram'; });
  if ((plot.dotsDrawn || dotsNamed) && plotEl.on) {
    plotEl.on('plotly_click', function(event) {
      var point = event.points && event.points[0];
      if (!point || !point.data) return;
      if (point.data.xaxis === 'x2' && typeof point.text === 'string') showCellInViewer(point.text);
      else if (point.customdata != null) showPointInViewer(point.customdata);
    });
    plotEl.classList.add('has-cells');
  }
  addPanelNotes(el, opts, series, comparisons, plot.dotsDrawn);
  // No bracket (histogram: shared x axis; single-value bars: nothing to test): the comparison goes underneath as text.
  if (!plot.bracketed) significanceNote(el, comparisons, opts.unit);
  return el;
}

/** What bars and boxes share: a category axis, with the facets' names under it only when nothing else names them. */
function categoryLayout(opts) {
  return { margin:{l:54,r:6,t:28,b:opts.showFacetTicks ? 52 : 22}, height:opts.height || PANEL_HEIGHT,
    title:{ text: opts.title }, showlegend:false,
    xaxis: opts.showFacetTicks ? { type:'category', automargin:true } : { type:'category', showticklabels:false, ticks:'' } };
}

/** One value per facet: a bar each. */
function barPlot(series, opts) {
  var layout = categoryLayout(opts);
  layout.yaxis = { title: opts.unit || null, rangemode:'tozero',
                   range: opts.range ? opts.range.slice() : undefined };
  return { layout: layout, traces: [{ type:'bar', width: series.map(function(){ return 0.4; }),
    x: series.map(function(f){ return f.tick || f.label; }),
    customdata: series.map(function(f){ return f.name; }),
    y: series.map(function(f){ return f.values[0]; }),
    marker:{ color: series.map(function(f){ return f.color; }) },
    showlegend:false,
    hovertemplate:'%{customdata}: %{y:.3g}<extra></extra>' }] };
}

/** Every facet binned on one grid, as a share of its own population; boxes where there is nothing to bin. */
function histogramPlot(series, opts) {
  var grid = histogramOf(series, 24);
  var traces = grid ? series.map(function(f) {
    var binned = grid.of(f.values);
    return { type:'scatter', mode:'lines', name:f.label + ' (n=' + f.values.length + ')',
      x: binned.x, y: binned.y,
      line:{ color:f.color, width: series.length > 4 ? 1.5 : 2, shape:'hv' },
      fill: series.length === 1 ? 'tozeroy' : undefined,
      fillcolor: series.length === 1 ? withAlpha(f.color, 0.22) : undefined,
      showlegend:false,
      hovertemplate:'%{x:.3g}: %{y:.1f}% of ' + f.name + '<extra></extra>' };
  }) : [];
  var span = seriesSpan(series);
  var layout = { margin:{l:54,r:6,t:28,b:44}, height:opts.height || PANEL_HEIGHT,
    title:{ text: opts.title }, showlegend:false,
    xaxis:{ title: opts.unit || null, rangemode:'tozero',
            range: flatRange(span, opts)
              || (opts.range ? opts.range.slice() : undefined) },
    yaxis:{ title:'% of ' + (opts.noun ? pluralise(opts.noun) : 'them'), rangemode:'tozero',
            ticksuffix:'%' } };
  if (!traces.length) {
    // Nothing to bin: fall back to the boxes, which can always draw a single value.
    traces = series.map(function(f) {
      return { type:'box', name:f.label, y:f.values, marker:{ color:f.color },
               line:{ color:f.color }, showlegend:false };
    });
    layout.xaxis = { type:'category', showticklabels:false, ticks:'' };
    layout.yaxis = { title: opts.unit || null,
                     range: flatRange(span, opts) || undefined };
  }
  return { traces: traces, layout: layout };
}

/** A box per facet, the cells over it as diamonds, and brackets for the pairs that differ while they fit. */
function boxPlot(series, opts, comparisons) {
  var traces = [], dotsDrawn = false, bracketed = false;
  series.forEach(function(f){ boxTraces(f).forEach(function(t){ traces.push(t); }); });
  // Cells drawn over the boxes, on their own axis so they can spread round the centre line.
  series.forEach(function(f, at) {
    if (!f.units || f.units.length >= f.values.length || isUngrouped(series)) return;
    dotsDrawn = true;
    traces.push({ type:'scatter', mode:'markers', xaxis:'x2', showlegend:false,
      x: f.units.map(function(_, k) {
        return at + (f.units.length > 1 ? (k / (f.units.length - 1) - 0.5) * 0.4 : 0);
      }),
      y: f.units, text: f.unitIds || f.units.map(function(_, k){ return noun() + ' ' + (k + 1); }),
      // Past a couple of dozen the diamonds are small and see-through, so a crowd reads as density and not as a block.
      marker: f.units.length > 25 ? { symbol:'diamond', size:5, color:f.color, opacity:0.55, line:{ width:0 } }
                                  : { symbol:'diamond', size:9, color:f.color, line:{ color:CS.ink, width:1.2 } },
      hovertemplate:'%{text}: %{y:.3g}<extra>median of one ' + noun() + '</extra>' });
  });
  var span = seriesSpan(series);
  // Category axis: Plotly would read group names such as "6" and "7" as numbers and misplace the diamonds.
  var layout = categoryLayout(opts);
  layout.yaxis = { title: opts.unit || null,
                   range: flatRange(span, opts)
                     || (opts.range ? opts.range.slice() : undefined) };
  if (dotsDrawn) {
    layout.xaxis2 = { overlaying:'x', range:[-0.5, series.length - 0.5], visible:false,
                      fixedrange:true };
  }
  // Brackets only on boxes, only while they fit, and only for pairs with p <= 0.05; all pairs stay in the tooltips and in "Where this comes from".
  // A bracket sets the range itself; a panel with an explicit range states the comparison in text.
  // No bracket where this many cells cannot reach 0.05.
  var forBrackets = comparisons.filter(function(c){ return !c.test || (!c.test.floor && c.test.p <= 0.05); });
  if (!layout.yaxis.range && comparisons.length && bracketRungs(forBrackets) <= MAX_BRACKETS) {
    if (forBrackets.length) bracketLayout(layout, forBrackets, span);
    bracketed = true;
  }
  return { traces: traces, layout: layout, dotsDrawn: dotsDrawn, bracketed: bracketed };
}

/** Under a chart: how many it is made of, where it comes from, a footnote, and what the measurement is. */
function addPanelNotes(el, opts, series, comparisons, dotsDrawn) {
  // Size line on the chart, so a panel reads alone.
  if (!opts.noSizeLine) el.appendChild(sizeLine(series, opts.noun, dotsDrawn));
  var from = sourceFold(opts, series, comparisons);
  if (from) el.appendChild(from);
  if (opts.footnote) {
    var footnote = document.createElement('div');
    footnote.className = 'chart-note';
    footnote.innerHTML = opts.footnote;
    el.appendChild(footnote);
  }
  // What the measurement is, beside the chart.
  if (opts.help) {
    var help = document.createElement('div');
    help.className = 'metric-help';
    help.innerHTML = opts.help;
    el.appendChild(help);
  }
}

/**
 * For a distance chart: how many values of each group sit at the run's reach, which is where a distance further than the reach is
 * written, so they are "that far or further". Where more than half of a group does, its median is only a lower bound. Empty when none do.
 */
function cappedLine(opts, series) {
  if (opts.cap == null) return '';
  var floor = opts.cap * (1 - 1e-6);
  var counted = series.map(function(f) {
    return { name: f.label || f.name, at: f.values.filter(function(v){ return v >= floor; }).length, of: f.values.length };
  }).filter(function(c){ return c.at > 0; });
  if (!counted.length) return '';
  var bound = counted.filter(function(c){ return c.at * 2 > c.of; }).map(function(c){ return escHtml(c.name); });
  return '<b>At the reach:</b> ' + counted.map(function(c){ return escHtml(c.name) + ' ' + c.at + ' of ' + c.of; }).join('; ')
    + ' sit on the dashed line, ' + fmtValue(opts.cap) + ' ' + U.len + ': they are that far or further.'
    + (bound.length ? ' For ' + bound.join(', ') + ' the median is therefore that far or further, not an exact distance.' : '');
}

/** "Where this comes from", folded under a chart: the rows and column it is made of, what a box and a diamond are, what was compared. */
function sourceFold(opts, series, comparisons) {
  var spec = opts.explain;
  var cols = spec ? (spec.metrics || (spec.metric ? [spec.metric] : [])) : [];
  var perCell = opts.noun === noun(), perGroup = opts.noun === 'group';
  if (!cols.length && !perGroup) return null;
  var total = series.reduce(function(n, f){ return n + f.values.length; }, 0);
  var lines = [];
  if (cols.length) {
    lines.push('<b>What:</b> the report’s <code>' + cols.map(escHtml).join('</code>, <code>')
      + '</code>' + (perCell ? ', one value per ' + escHtml(noun()) + '.'
        : ' of every ' + escHtml(opts.noun ? singularOf(opts.noun) : 'instance') + ' - '
          + fmtCount(total) + ' rows, one value each.'));
  } else {
    lines.push('<b>What:</b> one value per group of touching instances at the current gap, taken from the'
      + ' contact rows (' + fmtCount(total) + ' groups).');
  }
  var withUnits = !isUngrouped(series) && series.some(function(f){ return f.units && f.units.length < f.values.length; });
  lines.push('<b>Drawn:</b> ' + (withUnits
    ? 'the box is every value of a group; each diamond is the median of one ' + escHtml(noun()) + '.'
    : 'one box per ' + (isUngrouped(series) ? escHtml(noun()) : 'group') + ', over the values above.'));
  var capped = cappedLine(opts, series);
  if (capped) lines.push(capped);
  var tested = comparisons.filter(function(c){ return c.test; })[0];
  if (tested) {
    var t = tested.test;
    lines.push('<b>Compared:</b> Mann–Whitney U, two-sided (' + t.method + '), on one median per '
      + escHtml(noun()) + '.' + (t.adjustedOver ? ' Each p is adjusted for the ' + t.adjustedOver + ' pairs in this chart (Holm).' : ''));
    var hidden = comparisons.filter(function(c){ return c.test && !c.test.floor && c.test.p > 0.05; });
    var shownBrackets = comparisons.filter(function(c){ return c.test && c.test.p <= 0.05; });
    if (hidden.length && shownBrackets.length !== comparisons.length) {
      lines.push('<b>Not drawn:</b> the ' + hidden.length + ' pair' + (hidden.length > 1 ? 's' : '') + ' with p above 0.05: '
        + hidden.map(function(c){ return escHtml((c.aLabel || c.aName) + ' vs ' + (c.bLabel || c.bName)) + ' (' + formatP(c.test.p, true) + ')'; }).join('; ') + '.');
    }
  }
  var fold = document.createElement('details');
  fold.className = 'cc-source';
  fold.innerHTML = '<summary>Where this comes from</summary><p>' + lines.join('<br>') + '</p>';
  return fold;
}

/** "granules" for a structure's plural that is already one, "cell" for "cells". */
function singularOf(word) {
  return /ss$/i.test(word) ? word : String(word).replace(/s$/i, '');
}

/** "● high  40,125 granules · 4 cells" under a chart: each group's size, and what the diamond is where cells are drawn. */
function sizeLine(series, word, dotsDrawn) {
  var line = document.createElement('div');
  line.className = 'cc-foot';
  var plural = word ? pluralise(word) : 'values';
  var parts = series.map(function(f) {
    var cells = f.units && f.units.length < f.values.length && !isUngrouped(series)
      ? ' · ' + f.units.length + ' ' + noun(f.units.length !== 1) : '';
    var of = word && f.values.length === 1 ? word : plural;
    return '<span class="cc-n"><i style="background:' + f.color + '"></i>' + escHtml(f.label)
      + ' <b>' + fmtCount(f.values.length) + '</b> ' + escHtml(of) + cells + '</span>';
  });
  line.innerHTML = parts.join('')
    + (dotsDrawn ? '<span class="cc-key">◆ median per ' + escHtml(noun()) + '</span>' : '');
  return line;
}
