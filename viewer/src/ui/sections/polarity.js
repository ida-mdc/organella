/**
 * Direction, made comparable between objects: angles against a reference structure (model/stats/polarity.js).
 * Panels: the angle distributions, R and V per object, angle against distance, one circular map per object.
 * `renderPolarity` builds one context (`polarContext`) and hands it to one function per panel row.
 */
function renderPolarity() {
  var section = document.getElementById('s-polarity');
  ['pol-angle-charts', 'pol-angle-fold', 'pol-index-charts', 'pol-where-charts', 'pol-pool-charts', 'pol-map-charts', 'pol-map-fold']
    .forEach(function(id){ document.getElementById(id).innerHTML = ''; });

  var references = polarReferences();
  if (!references.length) {
    section.classList.add('d-none');
    return;
  }
  section.classList.remove('d-none');
  var ref = polarChooseReference(references);

  var angles = polarAngles(ref);
  if (!angles.structures.length) {
    section.classList.add('d-none');
    return;
  }
  var ctx = polarContext(ref, angles);
  polarLegends(ctx);
  polarRoses(ctx);
  polarOwnRoses(ctx);
  polarIndexPanels(ctx);
  polarWherePanels(ctx);
  polarPoolPanels(ctx);
  polarMaps(ctx);
  polarHideEmptyRows();
}

/** The rows of panels, each with the ids of its heading, text, legend and charts. A row that drew nothing for this report is not shown at all. */
var POLAR_ROWS = [
  { charts: 'pol-angle-charts', parts: ['pol-angle-label', 'pol-angle-desc', 'pol-legend', 'pol-angle-fold'] },
  { charts: 'pol-index-charts', parts: ['pol-index-label', 'pol-index-desc', 'pol-index-legend'] },
  { charts: 'pol-where-charts', parts: ['pol-where-label', 'pol-where-desc', 'pol-where-legend'] },
  { charts: 'pol-pool-charts', parts: ['pol-pool-label', 'pol-pool-desc', 'pol-pool-legend'] },
  { charts: 'pol-map-charts', parts: ['pol-map-label', 'pol-map-desc', 'pol-radius-wrap', 'pol-map-legend', 'pol-map-fold'] }
];

function polarHideEmptyRows() {
  POLAR_ROWS.forEach(function(row) {
    var charts = document.getElementById(row.charts);
    var empty = !charts || !charts.querySelector('.chart-cell, .js-plotly-plot, canvas, svg');
    [row.charts].concat(row.parts).forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.classList.toggle('d-none', empty);
    });
  });
}

/** The reference and the words that say what it is: the dropdown, the subtitle, and a note where some objects lack it. Starts with the most off-centre structure. */
function polarChooseReference(references) {
  if (view.polarRef == null || !references.some(function(r){ return r.name === view.polarRef; })) {
    view.polarRef = references[0].name;
  }
  var ref = view.polarRef;
  var select = document.getElementById('pol-reference');
  select.innerHTML = references.map(function(r) {
    return '<option value="' + escHtml(r.name) + '"' + (r.name === ref ? ' selected' : '')
      + '>' + escHtml(r.name) + ' (' + fmtGap(r.dist) + ' ' + U.len + ' off centre, in '
      + (r.objects === r.of ? 'all ' + r.of : r.objects + ' of ' + r.of) + ' '
      + noun(r.of !== 1) + ')</option>';
  }).join('');
  select.onchange = function() {
    view.polarRef = select.value;
    renderPolarity();
  };
  var chosen = references.filter(function(r){ return r.name === ref; })[0];
  setHtml('pol-subtitle',
    'Angles are measured against the line from the centre of the ' + noun() + ' to the centre of '
    + dataName(ref) + '. <b>0° points towards</b> ' + dataName(ref) + ', <b>180° away</b>.'
    + ' That makes them comparable between ' + noun(true) + '. The centre is the centroid of the ' + noun() + '’s mask'
    + (report.noun.bounded ? '' : ' (here the middle of what was segmented, as no mask bounds it)')
    + ': for a tissue or a field of view it is the middle of the picture, not a biological pole.');
  // Only what the dropdown does not say: the offset stands beside every option.
  setHtml('pol-axis', chosen.objects < chosen.of
    ? '<b>' + (chosen.of - chosen.objects) + ' of ' + chosen.of + ' ' + noun(true)
      + ' have no ' + escHtml(chosen.name) + ' to measure against, and are left out of'
      + ' everything below.</b>'
    : '');
  return ref;
}

/** What the panels read: readings by structure (`polarAngles`), objects in group order, the radius the maps use. */
function polarContext(ref, angles) {
  // The second radius needs a depth to read; only the maps use it.
  if (!angles.hasDepth) view.polarRadius = 'centre';
  var radiusChoices = [['centre', 'from the ' + noun() + ' centre (' + U.len + ')']];
  if (angles.hasDepth) radiusChoices.push(['membrane', 'to the ' + angles.mask + ' (' + U.len + ')']);
  document.getElementById('pol-radius-wrap').style.display = angles.hasDepth ? '' : 'none';
  var radiusSelect = document.getElementById('pol-radius');
  radiusSelect.innerHTML = radiusChoices.map(function(choice) {
    return '<option value="' + choice[0] + '"'
      + (choice[0] === view.polarRadius ? ' selected' : '') + '>'
      + escHtml(choice[1]) + '</option>';
  }).join('');
  radiusSelect.onchange = function() {
    view.polarRadius = radiusSelect.value;
    renderPolarity();
  };
  var toMask = view.polarRadius === 'membrane';
  var byObject = polarObjectGroups();
  var ctx = {
    ref: ref, relative: angles.relative, kinds: angles.kinds, structures: angles.structures,
    refDepth: angles.refDepth, mask: angles.mask, masksHaveDepth: angles.masksHaveDepth,
    toMask: toMask,
    radiusOf: function(r){ return toMask ? r.mask_depth : r.centre_dist; },
    groupOfObject: byObject.groupOf, mapObjects: byObject.objects, groups: byObject.groups,
    facetsFor: function(name){ return facetsOf(angles.relative[name]); }
  };
  ctx.legend = facetLegendHtml(ctx.facetsFor(ctx.structures[0]));
  return ctx;
}

/** How far out the reference's own marker sits on the maps in one object, in the radius they use; null where it has none. */
function polarRefRadius(ctx, id) {
  var axis = polarOffset(id, ctx.ref);
  var radius = ctx.toMask ? ctx.refDepth[id] : (axis && axis.dist);
  return radius != null && isFinite(radius) ? radius : null;
}

/** A card for one polar plot: a chart cell with an optional heading (HTML) over a div to draw the plot into. */
function polarCard(host, opts) {
  var cell = chartCell(host, opts);
  if (opts.heading) {
    var heading = document.createElement('div');
    heading.style.cssText = 'font-size:.72rem;font-weight:600;color:' + CS.ink
      + ';margin-bottom:2px;display:flex;align-items:center;gap:5px';
    heading.innerHTML = opts.heading;
    cell.appendChild(heading);
  }
  var plotEl = document.createElement('div');
  cell.appendChild(plotEl);
  return { cell: cell, plotEl: plotEl };
}

/** The angle axis of a polar plot with the reference at 0°: ticks at the given degrees, only the ones that mean anything. */
function polarAngularAxis(ref, degrees) {
  var names = { 0: ref, 90: '90°', 180: 'away', 270: '270°' };
  return { direction: 'counterclockwise', rotation: 0, tickmode: 'array', tickvals: degrees,
           ticktext: degrees.map(function(d){ return names[d]; }), tickfont: { size: 9 } };
}

/** The radius axis of a polar plot in µm, with its ticks up the spoke at `angle`. */
function polarRadialAxis(range, angle) {
  return { range: range, angle: angle, nticks: 4, ticksuffix: ' ' + U.len, tickfont: { size: 9 } };
}

/** The section's legends. The roses' are the page's own, clickable: a group pressed leaves every rose and switches the per-object arrows on. */
function polarLegends(ctx) {
  ['pol-index-legend', 'pol-where-legend', 'pol-pool-legend']
    .forEach(function(id){ setHtml(id, ctx.legend); });
  var roseFacets = ctx.facetsFor(ctx.structures[0]);
  var legendEl = document.getElementById('pol-legend');
  legendEl.innerHTML = (roseFacets.many ? roseFacets.values.map(function(v) {
      var off = !!view.polarHidden[String(v)];
      return '<button type="button" class="legend-toggle' + (off ? ' off' : '') + '" data-group="' + escHtml(String(v))
        + '" aria-pressed="' + !off + '" title="' + (off ? 'Show ' : 'Hide ') + escHtml(String(v)) + ' in these plots">'
        + dotHtml(gColor(v)) + escHtml(String(v)) + '</button>';
    }).join('') : '')
    + '<label class="legend-switch"><input type="checkbox" id="pol-arrows"' + (view.polarArrows ? ' checked' : '')
    + '> Show each ' + noun() + '’s average direction</label>';
  legendEl.onclick = function(event) {
    var chip = event.target.closest && event.target.closest('.legend-toggle');
    if (!chip) return;
    view.polarHidden[chip.dataset.group] = !view.polarHidden[chip.dataset.group];
    renderPolarity();
  };
  document.getElementById('pol-arrows').onchange = function() {
    view.polarArrows = this.checked;
    renderPolarity();
  };
}

// Polarity-JaM's plot (Fig 2C): the angle distribution as a rose with the mean direction as an arrow whose length is R.
// It is half a disc: the angle to the axis runs 0° to 180°, and the rotation about it is arbitrary.
/** The share chance gives each wedge, as a dotted line stepping across the wedge's width at its height. */
function steppedOutline(share, top, colour, hidden) {
  var ARC = 6, r = [], theta = [], width = 180 / POLAR_ANGLE_BINS;
  share.forEach(function(v, b) {
    for (var k = 0; k <= ARC; k++) { r.push(v / top); theta.push((b + k / ARC) * width); }
  });
  return { type: 'scatterpolar', mode: 'lines', showlegend: false, visible: !hidden,
    r: r, theta: theta, line: { color: colour, width: 1.6, dash: 'dot' },
    hovertemplate: 'chance: %{customdata:.1f}%<extra></extra>',
    customdata: share.reduce(function(all, v){ for (var k = 0; k <= ARC; k++) all.push(100 * v); return all; }, []) };
}

/** One arrow per object: its average direction, length R, at the angle to the axis. Only when asked for. */
function roseArrows(ctx, name) {
  var isMask = ctx.kinds[name] === 'mask', traces = [];
  ctx.mapObjects.forEach(function(id) {
    var axis = polarOffset(id, ctx.ref);
    var mine = ctx.relative[name].filter(function(r){ return r.object_id === id; });
    var units = mine.map(function(r){ return r.unit; });
    if (!axis || !units.length) return;
    var found = polarityIndices(units, axis.unit, polarWeights(mine));
    if (!found || !found.mean) return;
    var at = polarConeDeg(found.mean, axis.unit);
    var group = ctx.groupOfObject[String(id)];
    if (view.polarHidden[String(group)] || view.polarHidden[String(id)]) return;
    var colour = group ? gColor(group) : entColor(name);
    traces.push(isMask
      ? { type: 'scatterpolar', mode: 'markers', name: String(id), r: [1], theta: [at],
          marker: { size: 9, color: colour, line: { color: '#fff', width: 1 } },
          showlegend: false,
          hovertemplate: String(id) + ': ' + escName(name) + ' at %{theta:.0f}°'
            + '<extra></extra>' }
      : { type: 'scatterpolar', mode: 'lines+markers', name: String(id),
          r: [0, found.R], theta: [at, at],
          line: { color: colour, width: 2 },
          marker: { size: [0, 8], color: colour }, showlegend: false,
          // The tip's R, whichever end of the arrow is hovered: its start has r = 0.
          customdata: [found.R, found.R],
          hovertemplate: String(id) + ': R %{customdata:.2f} at %{theta:.0f}°<br>V '
            + fmtIndex(found.V) + '<extra></extra>' });
  });
  return traces;
}

/** The layout of a half rose for one structure (a rose per object, in the fold below, starts from it too). */
function roseLayout(ctx, name) {
  return {
    margin: { l: 44, r: 44, t: 40, b: 12 }, height: 340,
    title: { text: panelTitle(name, 'towards ' + ctx.ref) }, showlegend: false,
    polar: {
      sector: [0, 180], barmode: 'overlay',
      radialaxis: { range: [0, 1.02], angle: 90, nticks: 3, showticklabels: false },
      angularaxis: polarAngularAxis(ctx.ref, [0, 90, 180])
    }
  };
}

/** The traces of one structure's rose: a wedge per bin and group, and the share an isotropic population would have. All scaled alike; instances count by size. */
function roseTraces(ctx, name) {
  var facets = ctx.facetsFor(name);
  var fallback = { name: name, color: entColor(name) };
  var traces = [], bins = POLAR_ANGLE_BINS, width = 180 / bins, centres = [];
  for (var b = 0; b < bins; b++) centres.push(b * width + width / 2);
  var expected = isotropicShares(bins, report.planar);
  var shares = facets.split(ctx.relative[name], fallback).map(function(f) {
    return { facet: f, share: weightedBinShares(f.rows.map(function(r){ return r.angle_deg; }),
                                                polarWeights(f.rows), bins, width) };
  });
  // What each facet would have if its structure ignored the axis: its objects' shape share per wedge, weighted by structure size. Null without shape counts.
  var chance = shares.map(function(x){ return polarChanceShare(x.facet.rows, ctx.ref, bins); });
  var top = Math.max.apply(null, [Math.max.apply(null, expected)].concat(
    shares.map(function(x){ return Math.max.apply(null, x.share); }),
    chance.filter(Boolean).map(function(c){ return Math.max.apply(null, c); })));
  if (ctx.kinds[name] !== 'mask') {
    shares.forEach(function(x) {
      traces.push({ type: 'barpolar', name: x.facet.label,
        r: x.share.map(function(v){ return v / top; }), theta: centres, width: width,
        marker: { color: withAlpha(x.facet.color, 0.35),
                  line: { color: x.facet.color, width: 1 } },
        // A group the legend above has switched off is left out, its outline with it.
        showlegend: false, visible: !view.polarHidden[x.facet.name],
        hovertemplate: '%{theta:.0f}°: %{customdata:.1f}% of ' + x.facet.name
          + '<extra></extra>',
        customdata: x.share.map(function(v){ return 100 * v; }) });
    });
    // One outline per facet where the shape of its objects is known; one for a uniform population where it is not.
    var outlines = chance.every(Boolean)
      ? chance.map(function(c, i){ return { share: c, colour: shares[i].facet.color, hidden: !!view.polarHidden[shares[i].facet.name] }; })
      : [{ share: expected, colour: CS.ink3, hidden: false }];
    outlines.forEach(function(o) {
      traces.push(steppedOutline(o.share, top, o.colour, o.hidden));
    });
  }
  // A mask has one centre per object and no wedges, so its readings are drawn; for the others the arrows are optional.
  if (ctx.kinds[name] === 'mask' || view.polarArrows) traces = traces.concat(roseArrows(ctx, name));
  return traces;
}

/** One rose per structure. */
function polarRoses(ctx) {
  setHtml('pol-angle-label', 'Which way does each structure point, relative to '
    + dataName(ctx.ref) + '?');
  setHtml('pol-angle-desc', 'A <b>wedge</b> is the share of the structure at that angle to the axis, weighted by instance size.'
    + ' The <b>dotted outline</b> is the share expected if the structure ignored the axis; it follows the shape of the '
    + noun() + ', one outline per group. Without a measured shape it is that of ' + (report.planar ? 'a circle' : 'a sphere') + '.'
    + ' With <b>Show each ' + noun() + '’s average direction</b> on, a <b>line with a dot</b> is one ' + noun()
    + ': its average direction, with length <b>R</b>. A structure with one centre per ' + noun() + ' is one dot.');
  var host = document.getElementById('pol-angle-charts');
  ctx.structures.forEach(function(name) {
    var traces = roseTraces(ctx, name);
    if (!traces.length) return;
    var card = polarCard(host, {});
    drawPlot(card.plotEl, traces, roseLayout(ctx, name));
    // The viewer marks the wedge on this plot, so it must be findable.
    card.plotEl.dataset.rose = '1';
    explainButton(card.cell, polaritySpec(name, ctx.ref, 'angle'));
  });
}

/**
 * One object's own rose: wedges, chance outline, average vector, R and V in the title. Null without the structure or an axis.
 * A plane gets the full circle (an angle has a side); a volume keeps the half rose.
 */
function ownRose(ctx, name, id) {
  var BINS = report.planar ? 2 * POLAR_ANGLE_BINS : POLAR_ANGLE_BINS, BIN_DEG = 180 / POLAR_ANGLE_BINS;
  var mine = ctx.relative[name].filter(function(r){ return String(r.object_id) === String(id); });
  var axis = polarOffset(id, ctx.ref);
  if (!mine.length || !axis) return null;
  // Where an angle goes on the circle: a plane's is signed (above the axis on screen is positive); a volume's folds onto 0..180.
  var thetaOf = function(unit) {
    return report.planar ? polarSignedDeg(unit, axis.unit) : polarConeDeg(unit, axis.unit);
  };
  var weights = polarWeights(mine);
  var share = weightedBinShares(mine.map(function(r){ return thetaOf(r.unit); }), weights, BINS, BIN_DEG);
  var group = ctx.groupOfObject[String(id)], colour = group ? gColor(group) : entColor(name);
  var chanceShare = (report.planar ? polarShapeShareFull(id, axis.unit, BINS) : polarShapeShare(id, axis.unit))
    || isotropicShares(BINS, report.planar);
  var found = polarityIndices(mine.map(function(r){ return r.unit; }), axis.unit, weights);
  var top = Math.max(Math.max.apply(null, share), Math.max.apply(null, chanceShare));
  var traces = [{ type: 'barpolar', name: String(id), showlegend: false,
    r: share.map(function(v){ return v / top; }),
    theta: share.map(function(_, b){ return (b + 0.5) * BIN_DEG; }), width: BIN_DEG,
    marker: { color: withAlpha(colour, 0.35), line: { color: colour, width: 1 } },
    hovertemplate: '%{theta:.0f}°: %{customdata:.1f}%<extra></extra>',
    customdata: share.map(function(v){ return 100 * v; }) },
    steppedOutline(chanceShare, top, colour, false)];
  // The arrow is R long; a faint ray carries its direction to the rim.
  if (found && found.mean) {
    var at = thetaOf(found.mean);
    traces.push({ type: 'scatterpolar', mode: 'lines', r: [0, 1], theta: [at, at], showlegend: false, hoverinfo: 'skip',
                  line: { color: '#1b222b', width: 1, dash: 'dash' }, opacity: 0.5 });
    traces.push({ type: 'scatterpolar', mode: 'lines+markers', name: String(id), r: [0, found.R], theta: [at, at],
                  line: { color: colour, width: 2 }, marker: { size: [0, 8], color: colour }, showlegend: false,
                  customdata: [found.R, found.R],
                  hovertemplate: 'R %{customdata:.2f} at %{theta:.0f}°<br>V ' + fmtIndex(found.V) + '<extra></extra>' });
  }
  var layout = roseLayout(ctx, name);
  layout.title = { text: escHtml(String(id)) + (found ? '<br><span style="font-size:11px">R ' + fmtIndex(found.R) + ' · V '
    + fmtIndex(found.V) + '</span>' : ''), y: 0.97, yanchor: 'top' };
  layout.height = 330; layout.margin.t = 84;
  if (report.planar) {
    layout.margin.b = 24;
    layout.polar.sector = [0, 360];
    layout.polar.angularaxis = polarAngularAxis(ctx.ref, [0, 90, 180, 270]);
  }
  return { traces: traces, layout: layout };
}

/** Each object's own rose, kept out of the way in a fold, for the one structure chosen above them. */
function polarOwnRoses(ctx) {
  var foldStructures = ctx.structures.filter(function(name){ return ctx.kinds[name] !== 'mask'; });
  if (!foldStructures.length) return;
  perObjectFold(document.getElementById('pol-angle-fold'),
    'Show each ' + noun() + '’s own rose, with its average vector',
    function(body) {
      var bar = document.createElement('div');
      bar.className = 'd-flex align-items-center mb-2';
      bar.style.gap = '.4rem';
      var pick = document.createElement('select');
      pick.className = 'form-select form-select-sm';
      pick.style.width = 'auto';
      pick.innerHTML = foldStructures.map(function(n){ return '<option value="' + escHtml(n) + '">' + escHtml(n) + '</option>'; }).join('');
      var word = document.createElement('span');
      word.className = 'small';
      word.style.color = 'var(--ink-3)';
      word.textContent = 'Structure';
      bar.append(word, pick);
      var grid = document.createElement('div');
      grid.className = 'charts-row';
      body.append(bar, grid);
      var draw = function(name) {
        grid.innerHTML = '';
        ctx.mapObjects.forEach(function(id) {
          var rose = ownRose(ctx, name, id);
          if (!rose) return;
          drawPlot(polarCard(grid, {}).plotEl, rose.traces, rose.layout);
        });
      };
      if (foldStructures.indexOf(view.polarFold) < 0) view.polarFold = foldStructures[0];
      pick.value = view.polarFold;
      pick.onchange = function() { view.polarFold = pick.value; draw(pick.value); };
      draw(view.polarFold);
    });
}

/** V and R of each structure, one value per object, as a distribution plot of their own like every other measurement. */
function polarIndexPanels(ctx) {
  var ref = ctx.ref;
  setHtml('pol-index-label', 'How strongly does each structure lean towards '
    + dataName(ref) + '?');
  setHtml('pol-index-desc', '<b>V</b> is the average direction projected onto the axis: +1 towards '
    + dataName(ref) + ', −1 away. <b>R</b> is the length of the average direction: 0 when directions cancel,'
    + ' 1 when they agree. One point per ' + noun() + '.'
    + ' After Polarity-JaM (Giese et al., <i>Nat Commun</i> 2025).');
  var host = document.getElementById('pol-index-charts');
  ctx.structures.forEach(function(name) {
    var byObject = {};
    ctx.relative[name].forEach(function(r) {
      (byObject[r.object_id] = byObject[r.object_id] || []).push(r);
    });
    var rows = Object.keys(byObject).map(function(id) {
      var axis = polarOffset(id, ref);
      var found = polarityIndices(byObject[id].map(function(r){ return r.unit; }), axis.unit,
                                  polarWeights(byObject[id]));
      return { object_id: id, group_id: byObject[id][0].group_id,
               V: found.V, R: found.R, n: found.n };
    });
    var facets = facetsOf(rows);
    var fallback = { name: name, color: entColor(name) };
    var panel = function(measure, range, help) {
      distributionPanel(host, {
        series: facets.valuesOf(rows, measure, fallback),
        title: panelTitle(name, measure + ' towards ' + ref), unit: measure,
        noun: noun(), showFacetTicks: !facets.many,
        explain: polaritySpec(name, ref, 'index'),
        range: range, help: help
      });
    };
    panel('V', [-1, 1], '<b>V</b>, the signed polarity index: <b>+1</b> every ' + dataName(name)
      + ' towards ' + dataName(ref) + ', <b>0</b> spread evenly about the axis, <b>−1</b>'
      + ' every one away.');
    // A mask has one direction, so R is 1; only the V panel is kept.
    if (ctx.kinds[name] === 'mask') return;
    panel('R', [0, 1], '<b>R</b>, how much the directions agree: <b>1</b> every ' + dataName(name) + ' points the same way,'
      + ' <b>0</b> they cancel out.');
  });
}

/** For each structure with instances, its instances by angle to the axis against distance from the centre. */
function polarWherePanels(ctx) {
  var ref = ctx.ref;
  setHtml('pol-where-label', 'How far out does it sit, and which way?');
  setHtml('pol-where-desc', 'Each point is one instance, placed by its angle to the axis towards '
    + dataName(ref) + ' and its distance from the centre of the ' + noun() + '. The line is the median'
    + ' in bins of equal count; the band is the middle half. Structures with one centre per '
    + noun() + ' are left out.');
  var host = document.getElementById('pol-where-charts');
  ctx.structures.forEach(function(name) {
    if (ctx.kinds[name] !== 'label') return;
    var fallback = { name: name, color: entColor(name) };
    var card = polarCard(host, {});
    var traces = [];
    ctx.facetsFor(name).split(ctx.relative[name], fallback).forEach(function(f) {
      var points = f.rows.map(function(r){ return [r.angle_deg, r.centre_dist]; });
      var trend = binnedTrend(points, 9);
      if (trend) {
        traces = traces.concat(trendTraces(trend, f.label, f.color,
          { band: true, xlabel: 'angle', ylabel: 'distance' }));
      } else {
        traces.push(pointTrace(points, f.label, f.color,
          { xlabel: 'angle', ylabel: 'distance' }));
      }
    });
    drawPlot(card.plotEl, traces, {
      margin: { l: 54, r: 6, t: 36, b: 44 }, height: PANEL_HEIGHT,
      title: { text: panelTitle(name, 'distance by angle') }, showlegend: false,
      xaxis: { title: 'angle to ' + ref + ' (°)', range: [180, 0], dtick: 45 },
      yaxis: { title: U.len + ' from the ' + noun() + ' centre', rangemode: 'tozero' },
      shapes: [{ type: 'line', xref: 'x', yref: 'paper', x0: 90, x1: 90, y0: 0, y1: 1,
                 line: { color: CS.ink3, width: 1, dash: 'dot' } }]
    });
    explainButton(card.cell, polaritySpec(name, ref, 'where'));
  });
}

/** For each structure with instances, the half plane through the axis, shaded where the groups' objects hold it. */
function polarPoolPanels(ctx) {
  var ref = ctx.ref;
  setHtml('pol-pool-label', 'Which space does each structure occupy?');
  setHtml('pol-pool-desc', 'The half plane through the axis towards ' + dataName(ref) + ': distance along the axis across the page ('
    + dataName(ref) + ' on the right), distance from the axis up the page, from the centre of the ' + noun()
    + ' (black dot). Darker is more of the structure. Each ' + noun() + ' counts once and the ' + noun(true)
    + ' of a group are averaged, one colour per group, with a line round the densest part. Thin lines are the outline of each '
    + noun() + '. The star is ' + dataName(ref) + '.');
  var host = document.getElementById('pol-pool-charts');
  var poolReach = 0;
  ctx.structures.forEach(function(name) {
    ctx.relative[name].forEach(function(r){ if (r.centre_dist > poolReach) poolReach = r.centre_dist; });
  });
  if (!(poolReach > 0)) return;
  ctx.structures.filter(function(name){ return ctx.kinds[name] === 'label'; }).forEach(function(name) {
    var fields = ctx.groups.map(function(entry) {
      var cells = entry.ids.map(function(id) {
        var rows = ctx.relative[name].filter(function(r){ return r.object_id === id; });
        return rows.length ? { angles: rows.map(function(r){ return r.angle_deg; }),
                               dists: rows.map(function(r){ return r.centre_dist; }),
                               weights: polarWeights(rows) } : null;
      }).filter(Boolean);
      return { entry: entry, field: polarPooledDensity(cells, poolReach * 1.05, 52, 26, poolReach * 0.07, report.planar) };
    }).filter(function(f){ return f.field; });
    if (!fields.length) return;
    // One scale per structure, so groups are shaded alike where they hold alike.
    var top = 0;
    fields.forEach(function(f) {
      f.field.z.forEach(function(row){ row.forEach(function(v){ if (v > top) top = v; }); });
    });
    var traces = [];
    fields.forEach(function(f) {
      var colour = f.entry.group ? groupColor(f.entry.group) : entColor(name);
      traces.push({ type: 'heatmap', x: f.field.x, y: f.field.y, z: f.field.z, zmin: 0, zmax: top,
        showscale: false, hoverinfo: 'skip', zsmooth: 'best',
        colorscale: [[0, withAlpha(colour, 0)], [1, withAlpha(colour, 0.8)]] });
      // Outline at a fixed share of the darkest, so overlaps stay readable.
      traces.push({ type: 'contour', x: f.field.x, y: f.field.y, z: f.field.z, showscale: false, hoverinfo: 'skip',
        contours: { type: 'levels', start: top * 0.4, end: top * 0.4, size: top, coloring: 'none', showlabels: false },
        line: { color: colour, width: 1.5 } });
    });
    // Each object's outline, faint, in its group's colour.
    fields.forEach(function(f) {
      var colour = f.entry.group ? groupColor(f.entry.group) : '#888';
      f.entry.ids.forEach(function(id) {
        var axis = polarOffset(id, ref);
        var line = axis && polarOutline(id, axis.unit, 60);
        if (!line) return;
        traces.push({ type: 'scatter', mode: 'lines', hoverinfo: 'skip',
          x: line.map(function(q){ return q[1] * Math.cos(q[0] * Math.PI / 180); }),
          y: line.map(function(q){ return q[1] * Math.sin(q[0] * Math.PI / 180); }),
          line: { color: withAlpha(colour, 0.45), width: 1, shape: 'spline', smoothing: 0.6 } });
      });
    });
    var stars = [];
    ctx.groups.forEach(function(entry) {
      entry.ids.forEach(function(id){ var a = polarOffset(id, ref); if (a) stars.push(a.dist); });
    });
    traces.push({ type: 'scatter', mode: 'markers', x: [0], y: [0], hoverinfo: 'skip', marker: { color: '#222', size: 7 } });
    if (stars.length) {
      traces.push({ type: 'scatter', mode: 'markers', hoverinfo: 'skip',
        x: [stars.reduce(function(n, d){ return n + d; }, 0) / stars.length], y: [0],
        marker: { symbol: 'star', size: 13, color: entColor(ref), line: { color: '#fff', width: 1 } } });
    }
    drawPlot(polarCard(host, { width: 420 }).plotEl, traces, {
      margin: { l: 44, r: 8, t: 34, b: 38 }, height: 260, showlegend: false,
      title: { text: panelTitle(name, 'space occupied'), font: { size: 12 } },
      xaxis: { title: U.len + ' along the axis', range: [-poolReach * 1.05, poolReach * 1.05], zeroline: false },
      yaxis: { title: U.len + ' from the axis', range: [0, poolReach * 1.05], scaleanchor: 'x', zeroline: false }
    });
  });
}

/** How far out the maps reach: the furthest reading, or the reference's own marker where that is further. */
function polarMapReach(ctx) {
  var reach = 0;
  ctx.structures.forEach(function(name) {
    ctx.relative[name].forEach(function(r) {
      var radius = ctx.radiusOf(r);
      if (radius != null && radius > reach) reach = radius;
    });
  });
  // The reference marker counts: it is often the most peripheral structure and would fall off the plot.
  scopedObjectNames().forEach(function(id) {
    var radius = polarRefRadius(ctx, id);
    if (radius != null && radius > reach) reach = radius;
  });
  return reach;
}

/** The structure the viewer draws for a map: the first with instances of its own, and the viewer lets the reader change it. */
function polarMappedStructure(ctx) {
  return ctx.structures.filter(function(n){ return ctx.kinds[n] === 'label'; })[0] || ctx.structures[0];
}

/** The maps: one diamond per object and structure, one plot per group, and a fold with each object's whole layout. */
function polarMaps(ctx) {
  var ref = ctx.ref, mask = ctx.mask, toMask = ctx.toMask;
  setHtml('pol-map-label', 'Where does each structure sit in the ' + noun() + '?');
  var cellMapDesc = ('One panel per ' + noun() + '. The angle is the angle to the axis towards ' + dataName(ref)
    + ', 0° at the right. The radius is '
    + (toMask
        ? 'the depth inside the ' + dataName(mask) + ', with the boundary at the rim'
        : 'the distance from the centre of the ' + noun())
    + '. A diamond marks the centre of each structure.'
    + (toMask && !ctx.masksHaveDepth
        ? ' Structures measured as one whole mask are left out.'
        : '')
    + (toMask && ctx.masksHaveDepth
        ? ' A whole-structure mask is drawn at the depth of its own centre.'
        : '')
    + ' The rotation about the axis is arbitrary, so read each panel on its own.');
  // A legend names the structures this view can draw; the panels are titled by object.
  // colour that is not there.
  setHtml('pol-map-legend', ctx.structures.filter(function(name) {
    return ctx.relative[name].some(function(r){ return ctx.radiusOf(r) != null; });
  }).map(function(name) {
    return legendItem(entColor(name), dataName(name));
  }).concat(['<span class="d-inline-flex align-items-center gap-1">'
      + '<span style="color:' + entColor(ref) + '">★</span>' + dataName(ref)
      + ', the reference, on 0°</span>',
    '<span class="d-inline-flex align-items-center gap-1">◆ a structure’s centre in one '
      + noun() + '</span>'
  ]).join(''));
  ctx.reach = polarMapReach(ctx);

  polarGroupMaps(ctx, document.getElementById('pol-map-charts'));

  // Full circles, one per cell.
  perObjectFold(document.getElementById('pol-map-fold'), 'Show each ' + noun() + '’s own map: every instance, round the full circle',
    function(body) {
      var words = document.createElement('p');
      words.className = 'subsection-desc';
      words.innerHTML = cellMapDesc;
      body.appendChild(words);
      var holder = document.createElement('div');
      holder.className = 'charts-row';
      body.appendChild(holder);
      polarCellMaps(ctx, holder);
    });
}

/** The full circle of each object: every instance at its angle to the axis and its radius, a diamond at each structure's centre. */
function polarCellMaps(ctx, host) {
  var ref = ctx.ref, mask = ctx.mask, toMask = ctx.toMask, radiusOf = ctx.radiusOf;
  ctx.mapObjects.forEach(function(id) {
    var axis = polarOffset(id, ref);
    if (!axis) return;
    var frame = polarFrame(axis.unit);
    var traces = [], sampled = [];
    ctx.structures.forEach(function(name) {
      var rows = ctx.relative[name].filter(function(r) {
        return r.object_id === id && radiusOf(r) != null;
      });
      if (!rows.length) return;
      // A stride, not a random draw: the same panel twice is the same panel.
      var step = Math.max(1, Math.ceil(rows.length / POLAR_DOT_BUDGET));
      var shown = rows.filter(function(_, i){ return i % step === 0; });
      if (step > 1) sampled.push(dataName(name) + ' 1 in ' + step);
      traces.push({ type: 'scatterpolar', mode: 'markers', name: name,
        r: shown.map(radiusOf),
        theta: shown.map(function(r){ return polarAngleDeg(r.unit, frame); }),
        marker: { color: entColor(name), size: rows.length > 1 ? 4 : 9,
                  opacity: rows.length > 1 ? 0.5 : 0.9, line: { width: 0 } },
        hovertemplate: (toMask ? '%{r:.2f} ' + U.len + ' inside the ' + mask : '%{r:.2f} ' + U.len + ' out')
          + ' at %{theta:.0f}°<extra>' + name + '</extra>' });
      var sizes = polarWeights(rows);
      var found = polarityIndices(rows.map(function(r){ return r.unit; }), axis.unit, sizes);
      if (!found || !found.mean) return;
      traces.push({ type: 'scatterpolar', mode: 'markers', showlegend: false,
        r: [weightedQuantile(rows.map(radiusOf), sizes, 0.5)],
        theta: [centreAngle(rows.map(function(r){ return r.unit; }), frame, sizes, found.mean)],
        marker: { symbol: 'diamond', size: 11, color: entColor(name),
                  line: { color: '#fff', width: 1.5 } },
        hovertemplate: 'centre of ' + name + ': %{r:.2f} ' + U.len + ' '
          + (toMask ? 'inside the ' + mask : 'out') + ' at %{theta:.0f}°'
          + '<br>R ' + fmtIndex(found.R) + ', V ' + fmtIndex(found.V) + '<extra></extra>' });
    });
    // The reference on its own axis: 0° by construction; its distance differs between objects.
    var refRadius = polarRefRadius(ctx, id);
    if (refRadius != null) {
      traces.push({ type: 'scatterpolar', mode: 'markers', showlegend: false,
        r: [refRadius], theta: [0],
        marker: { symbol: 'star', size: 13, color: entColor(ref),
                  line: { color: '#fff', width: 1 } },
        hovertemplate: ref + ', the reference: %{r:.2f} ' + U.len + ' '
          + (toMask ? 'inside the ' + mask : 'from the centre') + '<extra></extra>' });
    }
    if (!traces.length) return;
    var group = ctx.groupOfObject[String(id)];
    var card = polarCard(host, { width: 330, heading: group ? dotHtml(gColor(group)) + escHtml(group) : '' });
    drawPlot(card.plotEl, traces, {
      margin: { l: 52, r: 52, t: 34, b: 26 }, height: 320,
      title: { text: String(id) }, showlegend: false,
      polar: {
        // Ticks go up the 45° spoke; along 0° they would sit on the dots. Plain µm.
        // Reversed for a depth: the boundary stays at the rim.
        radialaxis: polarRadialAxis(toMask ? [ctx.reach * 1.02, 0] : [0, ctx.reach * 1.02], 45),
        // Only 0° and 180° are named; the perpendicular is arbitrary.
        angularaxis: polarAngularAxis(ref, [0, 180])
      }
    });
    explainButton(card.cell, polaritySpec(polarMappedStructure(ctx), ref, 'cellmap', id, toMask ? 'membrane' : 'centre'));
    if (sampled.length) {
      var note = document.createElement('div');
      note.className = 'chart-note';
      note.innerHTML = 'Drawn from a sample: ' + sampled.join(', ') + '. The diamonds are'
        + ' from all of them.';
      card.cell.appendChild(note);
    }
  });
}

/**
 * One point per cell, one plot per group: each cell's average for a structure is a diamond (median distance, mean direction).
 * Only the angle to the axis is drawn, 0° to 180°; the rotation about it is arbitrary, so half circles can be overlaid.
 */
function polarGroupMaps(ctx, host) {
  var ref = ctx.ref, mask = ctx.mask, toMask = ctx.toMask, radiusOf = ctx.radiusOf;
  var cellPoint = function(id, name) {
    var axis = polarOffset(id, ref);
    if (!axis) return null;
    var rows = ctx.relative[name].filter(function(r) {
      return r.object_id === id && radiusOf(r) != null;
    });
    if (!rows.length) return null;
    var sizes = polarWeights(rows);
    var found = polarityIndices(rows.map(function(r){ return r.unit; }), axis.unit, sizes);
    if (!found || !found.mean) return null;
    // The middle of the instances as drawn: angle to the axis and radius. From the membrane the radial axis runs inwards, so a depth is
    // drawn at the reach less that depth from the plot's centre.
    var drawn = function(radius){ return toMask ? ctx.reach - radius : radius; };
    var centre = polarHalfCentre(rows.map(function(r){ return r.angle_deg; }), rows.map(function(r){ return drawn(radiusOf(r)); }), sizes);
    return { id: id, r: drawn(centre.radius), cone: centre.angle * 180 / Math.PI,
             R: found.R, V: found.V, n: rows.length };
  };
  setHtml('pol-map-desc', 'One diamond per ' + noun() + ' and structure, one plot per group: the average position of its instances. The radius is '
    + (toMask ? 'the depth inside the ' + dataName(mask) : 'the distance from the centre of the ' + noun())
    + ', the angle is to the axis towards ' + dataName(ref) + ' (<b>0° towards</b>, <b>180° away</b>). A star marks '
    + dataName(ref) + '.');
  ctx.groups.forEach(function(entry) {
    var traces = [];
    var byCell = {};
    ctx.structures.forEach(function(name) {
      var points = entry.ids.map(function(id){ return cellPoint(id, name); })
                            .filter(Boolean);
      points.forEach(function(q) { (byCell[q.id] = byCell[q.id] || []).push({ r: q.r, theta: q.cone }); });
      if (!points.length) return;
      traces.push({ type: 'scatterpolar', mode: 'markers', name: name, showlegend: false,
        r: points.map(function(q){ return q.r; }),
        theta: points.map(function(q){ return q.cone; }),
        text: points.map(function(q){ return String(q.id); }),
        marker: { symbol: 'diamond', size: 11, color: entColor(name),
                  line: { color: '#fff', width: 1.5 } },
        hovertemplate: '%{text}: ' + escName(name) + ' %{r:.2f} ' + U.len + ' '
          + (toMask ? 'inside the ' + mask : 'out') + ' at %{theta:.0f}°<extra></extra>' });
    });
    var stars = entry.ids.map(function(id) {
      var radius = polarRefRadius(ctx, id);
      return radius != null ? { id: id, r: radius } : null;
    }).filter(Boolean);
    if (stars.length) {
      traces.push({ type: 'scatterpolar', mode: 'markers', showlegend: false,
        r: stars.map(function(q){ return q.r; }), theta: stars.map(function(){ return 0; }),
        text: stars.map(function(q){ return String(q.id); }),
        marker: { symbol: 'star', size: 12, color: entColor(ref),
                  line: { color: '#fff', width: 1 } },
        hovertemplate: '%{text}: ' + escName(ref) + ', the reference, %{r:.2f} ' + U.len + '<extra></extra>' });
    }
    if (!traces.length) return;
    var heading = entry.group
      ? dotHtml(groupColor(entry.group)) + escHtml(entry.group) + ' · ' + entry.ids.length + ' ' + noun(entry.ids.length !== 1)
      : '';
    var card = polarCard(host, { width: 380, heading: heading });
    drawPlot(card.plotEl, traces, {
      margin: { l: 52, r: 52, t: 8, b: 26 }, height: 240,
      showlegend: false,
      polar: {
        sector: [0, 180],
        radialaxis: polarRadialAxis(toMask ? [ctx.reach * 1.02, 0] : [0, ctx.reach * 1.02], 90),
        angularaxis: polarAngularAxis(ref, [0, 90, 180])
      }
    });
    // A group's plot opens one of the group's own cells.
    card.plotEl.dataset.map = '1';
    card.plotEl._cells = byCell;
    explainButton(card.cell, polaritySpec(polarMappedStructure(ctx), ref, 'map', entry.ids[0],
                                          toMask ? 'membrane' : 'centre'));
  });
}

registerSection({ id: 'polarity', order: 5, render: renderPolarity });
