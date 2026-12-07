function renderEntityStats() {
  var container = document.getElementById('entity-stats-container');
  container.innerHTML = '';
  var onlyMasks = report.ents.length && !report.instances.length;
  setHtml('entity-coverage', onlyMasks ? '' : coverageNote('per-instance measurements'));
  // A report of whole-structure masks only has nothing per instance; say so once, before the reader looks for it.
  if (onlyMasks) {
    document.getElementById('entity-coverage').insertAdjacentHTML('beforeend', '<p class="callout">This report holds whole-structure masks, not their individual instances,'
      + ' so each structure has one number per ' + escHtml(noun()) + ' (its total, share and overall shape) and no per-instance distributions, distances or gallery.'
      + ' Shape of a mask that is a network or a membrane (low sphericity, high aspect ratio) describes the network, not a typical piece.</p>');
  }

  var instRows = filteredInstances();
  var entRows = filteredEnts();
  var terms = extentTerms();
  var facets = facetsOf(instRows);

  // Each chart says what its colours are (see sizeLine), so the block has no legend.
  var presentLabels = uniq(instRows.map(function(r){ return r.entity_name; }));
  var presentMasks = uniq(entRows.filter(function(r){ return r.entity_kind === 'mask'; })
                                  .map(function(r){ return r.entity_name; }));

  // One structure at a time: drawing every structure's charts is the main cost on a real batch.
  var allEnts = presentLabels.concat(presentMasks);
  if (view.statsEntity === null
      || (view.statsEntity !== '__all__' && allEnts.indexOf(view.statsEntity) === -1)) {
    view.statsEntity = allEnts.length ? allEnts[0] : '__all__';
  }
  // Structures as pills in the page's colours, so the choice stays visible.
  structurePills(document.getElementById('entity-pills'),
    [{ name: '__all__', label: 'All structures', colour: null, note: null }].concat(allEnts.map(function(e) {
      return { name: e, label: e, colour: entColor(e), note: presentMasks.indexOf(e) >= 0 ? 'mask' : null };
    })), function(name){ return view.statsEntity === name; }, function(name) {
      view.statsEntity = name;
      renderEntityStats();
      repinToRedrawnChart();
    });
  // The instance gallery goes where the charts go, once; a filter change keeps the reader's choice.
  if (view.statsEntity !== '__all__' && view.statsEntity !== scene.dock.followed) {
    scene.dock.followed = view.statsEntity;
    scene.dock.entity = view.statsEntity;
  }
  var showLabels = view.statsEntity === '__all__' ? presentLabels
    : presentLabels.filter(function(e){ return e === view.statsEntity; });
  var showMasks = view.statsEntity === '__all__' ? presentMasks
    : presentMasks.filter(function(e){ return e === view.statsEntity; });
  showLabels.forEach(function(ent) {
    renderLabelStructure(container, ent, instRows.filter(function(r){ return r.entity_name === ent; }), facets);
  });

  // Whole-structure masks: one shape, measured once per object.
  showMasks.forEach(function(ent) {
    renderMaskStructure(container, ent, entRows.filter(function(r){ return r.entity_name === ent && r.entity_kind === 'mask'; }), terms);
  });

  if (!showLabels.length && !showMasks.length) {
    container.innerHTML = '<div class="text-muted small">No structure matches the current'
      + ' filters.</div>';
  }
}

/** The charts of one label structure: its size and shape, its gallery, and how near it lies to the other structures. */
function renderLabelStructure(container, ent, rows, facets) {
  var color = entColor(ent);
  var named = dataName(ent);
  var block = document.createElement('div');
  block.className = 'entity-block';
  block.dataset.entity = ent;
  block.style.borderLeftColor = color;
  block.innerHTML = labelBlockHtml(named, ent);
  container.appendChild(block);
  // What each chart section needs of the structure; a slot is a place in the block, shown only when there is data for it.
  var part = {
    ent: ent, rows: rows, color: color, named: named, facets: facets, fallback: { name: ent, color: color },
    slot: function(name){ return block.querySelector('[data-slot="' + name + '"]'); },
    reveal: function(name) {
      var el = block.querySelector('[data-slot="' + name + '"]');
      if (el) el.style.display = '';
    },
    dCols: distCols(rows)
  };
  drawSizeAndShape(part);
  galleryOrPointer(part.slot('gallery'), ent);
  drawDistances(part);
  drawEndDistances(part);
  drawDistancePairs(part);
  drawConnected(part);
  drawBodyHistograms(part);
  drawCorrelation(part);
}

/** The headings, descriptions and empty slots of a label structure's block. */
function labelBlockHtml(named, ent) {
  return '<div class="entity-title"><span>' + named + '</span>'
        + '<span class="cs-chip cs-chip-label">label</span></div>'
      + '<div class="subsection-label">Inspecting individual ' + named + ' instances</div>'
      + '<div data-slot="gallery"></div>'
      + '<div class="subsection-label">How big and what shape is each ' + named + '?</div>'
      + '<p class="subsection-desc">' + panelStyleSentence(ent) + '</p>'
      + '<div class="charts-row mb-3" data-slot="metrics"></div>'
      + '<div class="subsection-label" data-slot="dist-label" style="display:none">How far is'
        + ' each ' + named + ' from other structures?</div>'
      + '<p class="subsection-desc" data-slot="dist-desc" style="display:none">Distance from'
        + ' the closest point of each ' + named + ' to the nearest instance of each structure.'
        + ' 0 means they overlap. ' + reachSentence() + '</p>'
      + '<div class="charts-row" data-slot="dist"></div>'
      + '<div class="subsection-label mt-3" data-slot="end-label" style="display:none">How far'
        + ' is each ' + named + '’s <b>end</b> from other structures?</div>'
      + '<p class="subsection-desc" data-slot="end-desc" style="display:none">The distance of'
        + ' the nearest <b>tip</b> of each ' + named + ', where its skeleton stops. ' + reachSentence() + '</p>'
      + '<div class="charts-row" data-slot="end"></div>'
      + '<div class="subsection-label mt-3" data-slot="both-label" style="display:none">Is each'
        + ' ' + named + ' close to two structures at once?</div>'
      + '<p class="subsection-desc" data-slot="both-desc" style="display:none">One panel per'
        + ' pair of structures. The curve is the cumulative share of ' + named + ' by the larger'
        + ' of its two distances, the distance at which it reaches both.</p>'
      + '<div data-slot="both"></div>'
      + '<div class="subsection-label mt-3" data-slot="connect-label" style="display:none">Which'
        + ' ' + named + ' are connected to another structure?</div>'
      + '<p class="subsection-desc" data-slot="connect-desc" style="display:none">Pick a structure'
        + ' and a distance. A ' + named + ' closer than that distance to the structure counts as'
        + ' connected. The charts follow the slider.</p>'
      + '<div data-slot="connect"></div>'
      + '<div class="subsection-label mt-3" data-slot="hist-label" style="display:none">How much'
        + ' of the body of each ' + named + ' lies near a structure?</div>'
      + '<p class="subsection-desc" data-slot="hist-desc" style="display:none">Every voxel'
        + ' making up the ' + named + ' population, binned by its distance to a structure. A'
        + ' peak near 0 means the ' + named + ' lies against the structure. The dotted line is'
        + ' the same distance from every voxel of the ' + noun() + '.</p>'
      + '<div data-slot="hist-legend"></div>'
      + '<div class="charts-row" data-slot="hist"></div>'
      + '<div class="subsection-label mt-3" data-slot="corr-label" style="display:none">Free'
        + ' exploration: compare any two measurements of ' + named + '</div>'
      + '<p class="subsection-desc" data-slot="corr-desc" style="display:none">One point per ' + named + ' instance, with any two of'
        + ' its own measurements on the two axes. With enough instances the line is the median'
        + ' y per bin of x and the band the middle half; with only a few, the'
        + ' instances are drawn with a dotted fitted line through them. R² is given across all'
        + ' instances.</p>'
      + '<div class="charts-row" data-slot="corr"></div>';
}

/** Size and shape: one panel per measurement of the structure's instances. */
function drawSizeAndShape(part) {
  var ent = part.ent, rows = part.rows, facets = part.facets, fallback = part.fallback, slot = part.slot;
  var mcEl = slot('metrics');
  nonDistMetricCols(rows).forEach(function(metric) {
    distributionPanel(mcEl, {
      series: facets.valuesOf(rows, metric, fallback),
      title: panelTitle(ent, axisColLabel(metric)),
      unit: axisColUnit(metric) || null,
      help: metricHelp(metric, 'instance_'),
      noun: ent,
      explain: metricSpec(ent, metric),
      showFacetTicks: !facets.many
    });
  });
}

/** How far each instance is from the other structures. */
function drawDistances(part) {
  var ent = part.ent, rows = part.rows, facets = part.facets, fallback = part.fallback, dCols = part.dCols, slot = part.slot, reveal = part.reveal;
  if (dCols.length) {
    reveal('dist-label'); reveal('dist-desc');
    var dcEl = slot('dist');
    orderDistDims(dCols).forEach(function(col) {
      var title = distColLabel(col);
      distributionPanel(dcEl, {
        series: facets.valuesOf(rows, col, fallback),
        title: panelTitle(ent, 'to ' + title), unit: U.len,
        noun: ent, showFacetTicks: !facets.many,
        cap: report.reach,
        explain: distanceSpec(ent, col)
      });
    });
  }
}

/** The distance of the ends, for structures with ends. */
function drawEndDistances(part) {
  var ent = part.ent, rows = part.rows, facets = part.facets, fallback = part.fallback, slot = part.slot, reveal = part.reveal;
  var eCols = endDistCols(rows);
  if (eCols.length) {
    reveal('end-label'); reveal('end-desc');
    var ecEl = slot('end');
    orderDistDims(eCols).forEach(function(col) {
      var endTarget = col.replace(/^distance_to_/, '').replace(/_end$/, '');
      distributionPanel(ecEl, {
        series: facets.valuesOf(rows, col, fallback),
        title: panelTitle(ent, 'end to ' + endTarget.replace(/_/g, ' ')), unit: U.len,
        noun: ent, showFacetTicks: !facets.many,
        cap: report.reach,
        explain: distanceSpec(ent, col)
      });
    });
  }
}

/** Whether an instance is close to two structures at once. */
function drawDistancePairs(part) {
  var ent = part.ent, rows = part.rows, facets = part.facets, fallback = part.fallback, slot = part.slot, reveal = part.reveal;
  var d2cols = scatterDistCols(rows);
  if (d2cols.length >= 2) {
    reveal('both-label'); reveal('both-desc');
    var dims = orderDistDims(d2cols);
    pairPanels(slot('both'), {
      series: facets.split(rows, fallback), dims: dims, noun: ent, entity: ent,
      allMean: dims.every(function(c){ return /_mean$/.test(c); })
    });
  }
}

/** Connected to a structure within a distance the reader sets. */
function drawConnected(part) {
  var ent = part.ent, rows = part.rows, facets = part.facets, slot = part.slot, reveal = part.reveal;
  var cCols = part.dCols.filter(function(c){ return c !== 'distance_to_closest_same_type'; });
  if (cCols.length) {
    reveal('connect-label'); reveal('connect-desc');
    renderConnected(slot('connect'), rows, ent, cCols, facets);
  }
}

/** The share of the structure's body near another structure, against the same distances over the whole object. */
function drawBodyHistograms(part) {
  var rows = part.rows, slot = part.slot, reveal = part.reveal;
  var allObjects = uniq(rows.map(function(r){ return r.object_id; }));
  var objectsOf = {};
  part.facets.split(rows, part.fallback).forEach(function(f) {
    objectsOf[f.name] = uniq(f.rows.map(function(r){ return r.object_id; }));
  });
  var hTargets = histTargets(rows);
  if (!hTargets.length && part.dCols.length) {
    // Not recorded in this run; say so.
    reveal('hist-label'); reveal('hist-desc');
    slot('hist-desc').innerHTML =
      'Distance histograms were not recorded in this run. Re-run with'
      + ' <code>--distance-histograms</code>.';
  }
  if (!hTargets.length) return;
  reveal('hist-label'); reveal('hist-desc');
  var dhEl = slot('hist');
  var unbinnable = [];
  var drewChance = false;
  hTargets.forEach(function(target) {
    var el = chartCell(dhEl);
    var histEl = document.createElement('div');
    el.appendChild(histEl);
    var traces = bodyHistogramTraces(part, target, allObjects, objectsOf);
    if (!traces.length) {
      // The column exists but cannot be binned; say so.
      unbinnable.push(target);
      el.remove();
      return;
    }
    if (traces.some(function(t){ return t.name && /\(chance\)$/.test(t.name); })) drewChance = true;
    drawPlot(histEl, traces, {
      margin:{l:54,r:6,t:36,b:50}, height:270,
      title:{text:part.ent + ' body to ' + target + ', every voxel'},
      xaxis:{title:'distance to ' + target + ' (' + U.len + ')', rangemode:'tozero'},
      yaxis:{title:'voxel density', rangemode:'tozero'},
      showlegend:false   // facets are named by the block's shared legend
    });
  });
  if (drewChance) bodyHistogramLegend(part, hTargets, allObjects);
  if (unbinnable.length) {
    var trouble = document.createElement('div');
    trouble.className = 'chart-note';
    trouble.innerHTML = 'No distribution could be drawn to '
      + unbinnable.map(dataName).join(', ')
      + ': the recorded histograms for it are all at one distance, so there is no range '
      + 'to bin over.';
    dhEl.appendChild(trouble);
  }
}

/** The lines of one body-to-structure histogram: each facet's distribution, each with the same distances taken anywhere in the object, dotted. */
function bodyHistogramTraces(part, target, allObjects, objectsOf) {
  var ent = part.ent, rows = part.rows, color = part.color, facets = part.facets;
  // One grid for all facets, wide enough for the chance distribution, which reaches further than any population.
  var span = spanUnion(histSpan(rows, target), histSpan(chanceRows(allObjects, target), target));
  var traces = [];
  var addChance = function(objects, name, colour) {
    var curve = chanceCurve(objects, target, span);
    if (!curve) return;
    traces.push({ type:'scatter', mode:'lines', name:name + ' (chance)',
      x:curve.centers, y:curve.density,
      line:{color:colour, width:1.5, dash:'dot', shape:'hv'},
      hovertemplate:'%{x:.2f} ' + U.len + ': %{y:.4f}<extra>anywhere in ' + name + '</extra>' });
  };
  if (facets.many) {
    facets.values.forEach(function(v) {
      var agg = aggregateHistograms(
        rows.filter(function(r){ return r[facets.key] === v; }), target, 30, span);
      if (!agg) return;
      traces.push({ type:'scatter', mode:'lines', name:facets.labelOf(v),
        x:agg.centers, y:agg.density, line:{color:gColor(v), width:2, shape:'hv'},
        hovertemplate:'%{x:.2f} ' + U.len + ': %{y:.4f}<extra>' + v + '</extra>' });
      addChance(objectsOf[String(v)], String(v), gColor(v));
    });
  } else {
    var agg = aggregateHistograms(rows, target, 30, span);
    if (agg) {
      traces.push({ type:'scatter', mode:'lines', name:ent, fill:'tozeroy',
        x:agg.centers, y:agg.density, line:{color:color, width:2, shape:'hv'},
        fillcolor: withAlpha(color, 0.22),
        hovertemplate:'%{x:.2f} ' + U.len + ': %{y:.4f}<extra></extra>' });
      addChance(allObjects, noun(), CS.ink3);
    }
  }
  return traces;
}

/** The key under the histograms, and the note on ground the dotted reference leaves out (--baseline-exclude). */
function bodyHistogramLegend(part, hTargets, allObjects) {
  var facets = part.facets, slot = part.slot;
  var leftOut = {};
  hTargets.forEach(function(t) {
    chanceRows(allObjects, t).forEach(function(r) {
      String(r.chance_excluded || '').split(',').forEach(function(n) {
        if (n.trim()) leftOut[n.trim()] = true;
      });
    });
  });
  var leftOutNames = Object.keys(leftOut);
  var withoutWords = leftOutNames.length ? ', without the ' + escHtml(leftOutNames.join(', ')) : '';
  if (leftOutNames.length) {
    slot('hist-desc').insertAdjacentHTML('beforeend',
      ' That reference leaves out the ' + escHtml(leftOutNames.join(', '))
      + ', where no ' + part.named + ' can be.');
  }
  var key = function(swatch, words) {
    return '<span class="d-inline-flex align-items-center gap-1">' + swatch + words + '</span>';
  };
  slot('hist-legend').innerHTML = '<div class="chart-legend">'
    + (facets.many ? facets.values.map(function(v) {
        return key(dotHtml(gColor(v)), escHtml(v));
      }).join('') : '')
    + key('<span style="display:inline-block;width:20px;border-top:2px dotted ' + CS.ink3 + '"></span>',
          'every voxel of the ' + escHtml(noun()) + withoutWords) + '</div>';
}

/** Free exploration: any two measurements of the instances against each other. */
function drawCorrelation(part) {
  var rows = part.rows, ent = part.ent, color = part.color, facets = part.facets, slot = part.slot, reveal = part.reveal;
  var axisCols = correlationAxisCols(rows);
  if (axisCols.length >= 2) {
    reveal('corr-label'); reveal('corr-desc');
    renderCorrelation(slot('corr'), rows, ent, color, {
      axisCols: axisCols, facets: facets
    });
  }
}

/** A whole-structure mask: one shape, measured once per object. */
function renderMaskStructure(container, ent, mRows, terms) {
  var color = entColor(ent);
  var named = dataName(ent);
  var maskFacets = facetsOf(mRows);
  var block = document.createElement('div');
  block.className = 'entity-block';
  block.dataset.entity = ent;
  block.style.borderLeftColor = color;
  block.innerHTML = '<div class="entity-title"><span>' + named + '</span>'
      + '<span class="cs-chip cs-chip-mask">mask</span></div>'
    + '<div class="subsection-label">How big and what shape is the whole ' + named + '?</div>'
    + '<p class="subsection-desc">A mask has no instances to distribute, so this is one'
      + ' measurement per ' + noun() + '.</p>'
    + '<div class="charts-row" data-slot="mask"></div>'
    + '<div class="subsection-label">What does each ' + named + ' look like?</div>'
    + '<p class="subsection-desc">The shape behind each measurement above, one card per '
      + noun() + ', with the value under it. Click one to look at it properly.</p>'
    + '<div data-slot="mask-gallery"></div>';
  container.appendChild(block);
  galleryOrPointer(block.querySelector('[data-slot="mask-gallery"]'), ent, 'file');
  if (!mRows.length) return;
  var mkEl = block.querySelector('[data-slot="mask"]');

  [
    { col:terms.total, label:terms.word.charAt(0).toUpperCase() + terms.word.slice(1),
      unit:terms.unit },
    { col:terms.boundary, label:terms.boundaryLabel.replace(/ \(.*\)$/, ''),
      unit:terms.boundaryUnit },
    { col:terms.round, label:terms.roundLabel, unit:'' },
    { col:'aspect_ratio_major_minor', label:'Aspect ratio', unit:'' },
    { col:'polar_dist', label:'Distance from ' + noun() + ' centre', unit:U.len }
  ].forEach(function(m) {
    if (!hasValue(mRows, m.col)) return;
    distributionPanel(mkEl, {
      series: maskFacets.valuesOf(mRows, m.col, { name: ent, color: color }),
      title: panelTitle(ent, m.label.toLowerCase()), unit: m.unit || null,
      help: metricHelp(m.col), noun: noun(), width: 280,
      explain: structureSpec(ent),
      showFacetTicks: !maskFacets.many
    });
  });
}


/** What the panels in this block are showing, given the style and the faceting. */
function panelStyleSentence(ent) {
  var by = view.groupBy === 'group' ? 'group' : noun();
  if (view.groupBy === 'all') {
    return view.plotStyle === 'histogram'
      ? 'One histogram of every ' + dataName(ent) + ' instance in all ' + noun(true) + ' together. Set <b>Group plots by</b> above to split it.'
      : 'One box of every ' + dataName(ent) + ' instance in all ' + noun(true) + ' together: the line is the median, the box the middle half,'
        + ' dots those outside the whiskers (press one to see its ' + noun() + '). Set <b>Group plots by</b> above to split it.';
  }
  if (view.plotStyle === 'histogram') {
    return 'One histogram per ' + by + ' on a shared grid, as a share of that ' + by + '’s '
      + dataName(ent) + ' instances. Switch <b>Charts</b> above back to <b>Distributions</b> for boxes.';
  }
  return 'One box per ' + by + '. The box spans the middle half of the instances, the line is the'
    + ' median, dots are ' + dataName(ent) + ' instances outside the whiskers.';
}

/**
 * Any two measurements against each other: the median of y per equal-count bin of x with the middle half as a band.
 * With too few instances: the points and a fitted line, pooled over objects if none can carry one.
 * R² always uses every instance.
 */
function renderCorrelation(host, rows, ent, color, opts) {
  var axisCols = opts.axisCols;
  var defaults = correlationDefaults(axisCols);

  // Wide: two selectors, a chart and a fit note per facet.
  var wrap = chartCell(host, { wide: true });

  var ctrl = document.createElement('div');
  ctrl.className = 'ctrl-bar';
  var ySel = document.createElement('select'), xSel = document.createElement('select');
  ySel.className = xSel.className = 'form-select form-select-sm';
  ySel.style.cssText = xSel.style.cssText = 'width:auto;font-size:.7rem';
  axisCols.forEach(function(c) {
    ySel.innerHTML += '<option value="' + escHtml(c) + '"' + (c === defaults.y ? ' selected' : '')
      + '>' + escHtml(axisColLabel(c)) + '</option>';
    xSel.innerHTML += '<option value="' + escHtml(c) + '"' + (c === defaults.x ? ' selected' : '')
      + '>' + escHtml(axisColLabel(c)) + '</option>';
  });
  var yLbl = document.createElement('span'); yLbl.textContent = 'y:';
  var xLbl = document.createElement('span'); xLbl.textContent = 'vs x:';
  ctrl.append(yLbl, ySel, xLbl, xSel);
  wrap.appendChild(ctrl);

  var plotEl = document.createElement('div');
  plotEl.style.cssText = 'width:620px;height:360px';
  wrap.appendChild(plotEl);
  // Per-facet fit as text under the chart; as legend entries the lines wrap over the x-axis title.
  var fitEl = document.createElement('div');
  fitEl.className = 'fit-note';
  wrap.appendChild(fitEl);

  var draw = function() {
    var colX = xSel.value, colY = ySel.value;
    var lblX = axisColTitle(colX), lblY = axisColTitle(colY);
    var drawn = correlationTraces(rows, ent, color, opts.facets, colX, colY);
    fitEl.innerHTML = correlationFitNote(drawn.fits, opts.facets);
    if (!drawn.traces.length) { Plotly.purge(plotEl); return; }
    drawPlot(plotEl, drawn.traces, {
      margin:{l:62, r:12, t:32, b:52}, height:360,
      title:{text:lblY + ' vs ' + lblX},
      xaxis:{title:lblX}, yaxis:{title:lblY},
      showlegend:false   // facets are named by the block's shared legend
    });
  };
  xSel.onchange = draw;
  ySel.onchange = draw;
  draw();
}

/** The columns the correlation starts on: the distance to the bounding mask against a shape measure. */
function correlationDefaults(axisCols) {
  var maskName = boundingMaskName();
  var x = axisCols.find(function(c) {
      return maskName && c.indexOf('distance_to_' + maskName) === 0;
    })
    || axisCols.find(function(c){ return c.indexOf('distance_to_') === 0; })
    || axisCols[0];
  var y = ['branches','sphericity','circularity','aspect_ratio_major_minor','length',
           'tortuosity','polar_dist']
    .filter(function(c){ return axisCols.indexOf(c) >= 0 && c !== x; })[0]
    || axisCols.find(function(c){ return c !== x; })
    || axisCols[0];
  return { x: x, y: y };
}

/** One binned trend (or points and a fitted line) per facet, and each facet's R². When no facet can be summarised the pooled instances are fitted. */
function correlationTraces(rows, ent, color, facets, colX, colY) {
  var lblX = axisColTitle(colX), lblY = axisColTitle(colY);
  var traces = [], fits = [];
  var band = (facets.many ? facets.values.length : 1) <= TREND_MAX_BANDS;
  var series = facets.split(rows, { name: ent, color: color }).map(function(f) {
    return { name: f.label, full: f.name, color: f.color, rows: f.rows };
  });
  var pooled = [], anyTrend = false, anyFitted = false;
  series.forEach(function(sr) {
    var pts = finitePairs(sr.rows.map(function(r){ return r[colX]; }),
                          sr.rows.map(function(r){ return r[colY]; }));
    if (!pts.length) return;
    pooled = pooled.concat(pts);
    var rr = pearsonR(pts.map(function(q){ return q[0]; }), pts.map(function(q){ return q[1]; }));
    fits.push({ facet:sr.full, r2: rr != null ? rr * rr : null, n: pts.length });
    var traceOpts = { band:band, xlabel:lblX, ylabel:lblY,
                      width: series.length > TREND_MAX_BANDS ? 1.5 : 2 };
    var t = binnedTrend(pts, 12);
    if (t) { anyTrend = true; traces.push.apply(traces, trendTraces(t, sr.name, sr.color, traceOpts)); }
    else {
      traces.push(pointTrace(pts, sr.name, sr.color, traceOpts));
      var fit = fitLine(pts);
      if (fit) { anyFitted = true; traces.push(fitTrace(fit, sr.color, traceOpts)); }
    }
  });
  if (!anyTrend && !anyFitted) {
    var pfit = fitLine(pooled);
    if (pfit) {
      traces.push(fitTrace(pfit, CS.grey, { xlabel:lblX, ylabel:lblY, pooled:true }));
      // The per-object rows all have n=1, so the line gets its own number.
      var prr = pearsonR(pooled.map(function(q){ return q[0]; }),
                         pooled.map(function(q){ return q[1]; }));
      fits.push({ facet:'all ' + facets.word + 's pooled',
                  r2: prr != null ? prr * prr : null, n: pooled.length, pooled:true });
    }
  }
  return { traces: traces, fits: fits };
}

function correlationFitNote(fits, facets) {
  if (!fits.length) return '';
  return '<span class="fit-note-lbl">correlation per ' + facets.word + '</span>'
    + fits.map(function(f) {
        return '<span class="fit-note-item">'
          + dotHtml(f.pooled ? CS.grey : gColor(f.facet))
          + escHtml(f.pooled ? f.facet : facets.labelOf(f.facet)) + ' <b>R²&nbsp;'
          + (f.r2 != null ? fmtIndex(f.r2) : '–') + '</b> <span class="text-muted">n='
          + f.n + '</span></span>';
      }).join('');
}

registerSection({ id: 'entities', order: 3, usesGeometry: true, render: renderEntityStats });
