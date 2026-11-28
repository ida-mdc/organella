var _pairChoice = {};

/**
 * The order the pairs are offered in: the object's bounding mask first (the "how deep" axis), then the rest alphabetically,
 * then the same-structure distance (how clustered a structure is with itself).
 */
function orderDistDims(cols) {
  var maskName = boundingMaskName();
  var rank = function(c) {
    if (c === 'distance_to_closest_same_type') return 2;
    if (maskName && c.indexOf('distance_to_' + maskName) === 0) return 0;
    return 1;
  };
  return cols.slice().sort(function(a, b) {
    return rank(a) - rank(b) || distColLabel(a).localeCompare(distColLabel(b));
  });
}

function dimLabel(col) {
  return distColLabel(col).replace(/\s*\(mean\)$/, '');
}

/** Every unordered pair of the given columns, in the order they were given. */
function dimPairs(dims) {
  var out = [];
  for (var i = 0; i < dims.length; i++) {
    for (var j = i + 1; j < dims.length; j++) out.push([dims[i], dims[j]]);
  }
  return out;
}

/**
 * One panel per structure pair, side by side. The curve is the share of members at or below the larger of their two distances.
 * Every panel has the same axes, so they compare across the row. A row, not a triangle matrix: the pair is not read off a position.
 */
function pairPanels(host, opts) {
  var dims = opts.dims;
  if (dims.length < 2) return;
  var pairs = dimPairs(dims);
  // What one member is called ("mito", or "group"); noun() is the dataset's name.
  var member = opts.noun;
  var pooled = pooledSeries(opts.series);
  var series = pooled.series;

  // One legend for the whole row; Plotly's would repeat in every panel.
  if (series.length > 1) {
    var legend = document.createElement('div');
    legend.className = 'chart-legend';
    legend.innerHTML = series.map(function(f) {
      return legendItem(f.color, escHtml(f.name) + ' <span class="text-muted">(n=' + f.rows.length + ')</span>');
    }).join('');
    host.appendChild(legend);
  }

  var picker = document.createElement('select');
  host.appendChild(picker);
  var row = document.createElement('div');
  row.className = 'pair-panels';
  host.appendChild(row);

  var drawPair = function(pair) { drawPairPanel(row, opts, series, member, pair); };
  var pairLabel = function(pair){ return dimLabel(pair[0]) + ' + ' + dimLabel(pair[1]); };
  var choiceKey = (opts.noun || '') + '|' + (opts.entity || '');
  var chosenAt = Math.max(0, pairs.map(pairLabel).indexOf(_pairChoice[choiceKey]));
  picker.className = 'form-select form-select-sm pair-picker';
  picker.title = 'Pair of structures';
  picker.innerHTML = pairs.map(function(pair, i) {
    return '<option value="' + i + '"' + (i === chosenAt ? ' selected' : '') + '>' + escHtml(pairLabel(pair)) + '</option>';
  }).join('');
  picker.onchange = function() {
    _pairChoice[choiceKey] = pairLabel(pairs[+picker.value]);
    drawPair(pairs[+picker.value]);
  };
  drawPair(pairs[chosenAt]);

  var notes = [];
  if (pooled.pooling) {
    notes.push('Groups are too small for a curve each, so all ' + series[0].rows.length
      + ' are drawn as one curve.');
  }
  if (opts.allMean) {
    notes.push('Distances are each ' + member + '’s mean to that structure.');
  }
  if (notes.length) {
    var note = document.createElement('div');
    note.className = 'chart-note';
    note.textContent = notes.join(' ');
    host.appendChild(note);
  }
}

/** A facet may hold only one or two members (single-copy structures). Those are pooled into one curve and the chart says so. */
function pooledSeries(all) {
  var ECDF_MIN_PER_SERIES = 4;
  var thinnest = all.reduce(function(m, f){ return Math.min(m, f.rows.length); }, Infinity);
  var pooling = all.length > 1 && thinnest < ECDF_MIN_PER_SERIES;
  if (!pooling) return { pooling: false, series: all };
  return { pooling: true, series: [{ name:'all ' + (view.groupBy === 'group' ? 'groups' : noun(true)), label:'all',
    color:CS.ink2, rows:all.reduce(function(rows, f){ return rows.concat(f.rows); }, []) }] };
}

/** The cumulative curve of one pair of distances: how many members lie within a distance of both structures. */
function drawPairPanel(row, opts, series, member, pair) {
  row.innerHTML = '';
  var panel = chartCell(row);
  panel.style.maxWidth = '520px';
  // A pair of distances is for instances of one structure; a group's pair is for groups.
  if (opts.noun === 'group' && opts.entity) explainButton(panel, groupSpec(opts.entity, 'both', [pair[0], pair[1]]));
  else if (opts.entity) explainButton(panel, bothSpec(opts.entity, pair[0], pair[1]));
  var plotEl = document.createElement('div');
  panel.appendChild(plotEl);

  var traces = [];
  series.forEach(function(f) {
    var reach = finitePairs(f.rows.map(function(r){ return r[pair[0]]; }), f.rows.map(function(r){ return r[pair[1]]; }))
      .map(function(q){ return Math.max(q[0], q[1]); });
    if (!reach.length) return;
    var curve = ecdfCurve(reach);
    traces.push({ type:'scatter', name:f.label + ' (n=' + curve.n + ')',
      x:curve.x, y:curve.y,
      line:{ color:f.color, width: series.length > 4 ? 1.5 : 2, shape:'hv' },
      // Markers only while the steps are countable.
      mode: curve.n <= 20 ? 'lines+markers' : 'lines',
      marker:{ color:f.color, size:5 }, showlegend:false,
      hovertemplate:'within %{x:.3g} ' + U.len + ' of both<br>%{y:.0f}% of ' + pluralise(member)
        + '<extra>' + f.name + '</extra>' });
  });
  if (!traces.length) {
    panel.innerHTML = '<div class="text-muted small">Not measured for this pair.</div>';
    return;
  }
  drawPlot(plotEl, traces, {
    margin:{l:56, r:12, t:34, b:48}, height:300,
    title:{ text: dimLabel(pair[0]) + ' + ' + dimLabel(pair[1]) },
    xaxis:{ title:'within (' + U.len + ') of both', rangemode:'tozero' },
    yaxis:{ title:'% of ' + pluralise(member), range:[0, 103], dtick:25, ticksuffix:'%' },
    showlegend:false
  });
}

/** The facets of a block, named in one legend above its rows of panels. */
function facetLegendHtml(facets) {
  if (!facets.many) return '';
  return '<div class="chart-legend">' + facets.values.map(function(v) {
    return legendItem(gColor(v), escHtml(v));
  }).join('') + '</div>';
}

/** The facets a population is split into, one per object or group, for the panels above. */
function facetsOf(rows) {
  var key = view.groupBy === 'group' ? 'group_id' : 'object_id';
  // Pooled: no facets at all, one series of everything; each value still knows its object.
  var values = view.groupBy === 'all' ? [] : uniq(rows.map(function(r){ return r[key]; }).filter(Boolean));
  var short = {};
  shortFacetLabels(values).forEach(function(label, i){ short[values[i]] = label; });
  return {
    key: key,
    word: view.groupBy === 'group' ? 'group' : noun(),
    values: values,
    many: values.length > 1,
    labelOf: function(v){ return short[v] != null ? short[v] : String(v); },
    /** `{ name, label, color, rows }` per facet, or one entry for the lot. */
    split: function(subset, fallback) {
      if (values.length < 2) {
        return subset.length
          ? [{ name: fallback.name, label: fallback.name, color: fallback.color, rows: subset }]
          : [];
      }
      return values.map(function(v) {
        return { name: String(v), label: short[v] != null ? short[v] : String(v),
                 color: gColor(v),
                 rows: subset.filter(function(r){ return r[key] === v; }) };
      }).filter(function(f){ return f.rows.length; });
    },
    /**
     * The same, with one metric read off each row. `values` is every row, for boxes and histograms.
     * `units` is one number per object, the median of its rows: the unit a test between facets uses.
     */
    valuesOf: function(subset, column, fallback) {
      return this.split(subset, fallback).map(function(f) {
        var values = [], valueIds = [], valueRefs = [], byObject = {};
        f.rows.forEach(function(r) {
          var value = r[column];
          if (value == null || !isFinite(value)) return;
          values.push(value);
          var id = String(r.object_id == null ? '' : r.object_id);
          valueIds.push(id);
          valueRefs.push({ id: id, entity: r.entity_name, label: r.label_id });
          (byObject[id] = byObject[id] || []).push(value);
        });
        return { name: f.name, label: f.label, color: f.color, values: values, valueIds: valueIds,
                 // One reference per value; an instance row also says which structure and label it is.
                 valueRefs: f.rows.some(function(r){ return r.label_id != null; }) ? valueRefs : undefined,
                 unitIds: Object.keys(byObject),
                 units: Object.keys(byObject).map(function(id) {
                   return quantileSorted(
                     byObject[id].slice().sort(function(a, b){ return a - b; }), 0.5);
                 }) };
      }).filter(function(f){ return f.values.length; });
    }
  };
}
