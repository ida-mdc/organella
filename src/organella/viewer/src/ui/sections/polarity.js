/**
 * Everything the report can say about direction, made comparable between objects.
 *
 * One reference structure turns every measured direction into an angle against something
 * inside the object (see model/stats/polarity.js): the distributions of that angle,
 * Polarity-JaM's R and V per object, the joint reading of angle against distance, and one
 * circular map per object. The reference is the reader's to choose, and the section is only
 * drawn where something has a direction at all.
 *
 * `renderPolarity` builds one context (see `polarContext`) and hands it to one function per
 * panel row.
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
}

// ── what every panel of the section shares ──────────────────────────────────

/**
 * The reference, and the words that say what it is: the dropdown, the subtitle, and a note where some objects lack it.
 * The most off-centre structure is the one to begin with: it makes the best-defined axis, and how far off centre each
 * one is stands beside the choice so a poor one is visible as one.
 */
function polarChooseReference(references) {
  if (st.polarRef == null || !references.some(function(r){ return r.name === st.polarRef; })) {
    st.polarRef = references[0].name;
  }
  var ref = st.polarRef;
  var select = document.getElementById('pol-reference');
  select.innerHTML = references.map(function(r) {
    return '<option value="' + escHtml(r.name) + '"' + (r.name === ref ? ' selected' : '')
      + '>' + escHtml(r.name) + ' (' + fmtGap(r.dist) + ' µm off centre, in '
      + (r.objects === r.of ? 'all ' + r.of : r.objects + ' of ' + r.of) + ' '
      + noun(r.of !== 1) + ')</option>';
  }).join('');
  select.onchange = function() {
    st.polarRef = select.value;
    renderPolarity();
  };
  var chosen = references.filter(function(r){ return r.name === ref; })[0];
  setHtml('pol-subtitle',
    'Directions in the data are measured from the centre of the ' + noun() + ', and a ' + noun()
    + ' can lie in any orientation, so an angle on its own cannot be compared between ' + noun(true)
    + '. Here every direction is measured against the line from the centre of the ' + noun()
    + ' to the centre of ' + dataName(ref) + ': <b>0° points towards</b> ' + dataName(ref)
    + ' and <b>180° points away</b> from it. Angles measured this way can be compared between '
    + noun(true) + ' and pooled.');
  // Only the thing the choice does not already say: how far off centre it is stands in
  // the dropdown beside every option.
  setHtml('pol-axis', chosen.objects < chosen.of
    ? '<b>' + (chosen.of - chosen.objects) + ' of ' + chosen.of + ' ' + noun(true)
      + ' have no ' + escHtml(chosen.name) + ' to measure against, and are left out of'
      + ' everything below.</b>'
    : '');
  return ref;
}

/**
 * What the panels read, built once from the reference and its angles (see `polarAngles`): the readings by structure, the
 * objects in group order, and the radius the maps are drawn against.
 */
function polarContext(ref, angles) {
  // The radius is offered only where there is a depth to read: without a bounding mask, or on a report written without
  // per-instance distances, there is no second radius to switch to. Only the maps are drawn against it, which is why
  // the control sits with them.
  if (!angles.hasDepth) st.polarRadius = 'centre';
  var radiusChoices = [['centre', 'from the ' + noun() + ' centre (µm)']];
  if (angles.hasDepth) radiusChoices.push(['membrane', 'to the ' + angles.mask + ' (µm)']);
  document.getElementById('pol-radius-wrap').style.display = angles.hasDepth ? '' : 'none';
  var radiusSelect = document.getElementById('pol-radius');
  radiusSelect.innerHTML = radiusChoices.map(function(choice) {
    return '<option value="' + choice[0] + '"'
      + (choice[0] === st.polarRadius ? ' selected' : '') + '>'
      + escHtml(choice[1]) + '</option>';
  }).join('');
  radiusSelect.onchange = function() {
    st.polarRadius = radiusSelect.value;
    renderPolarity();
  };
  var toMask = st.polarRadius === 'membrane';
  var byObject = polarObjectGroups();
  var ctx = {
    ref: ref, relative: angles.relative, kinds: angles.kinds, structures: angles.structures,
    refDepth: angles.refDepth, mask: angles.mask, masksHaveDepth: angles.masksHaveDepth,
    toMask: toMask,
    radiusOf: function(r){ return toMask ? r.depth_um : r.dist_um; },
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
  return { range: range, angle: angle, nticks: 4, ticksuffix: ' µm', tickfont: { size: 9 } };
}

/**
 * The legends of the section. Those of the roses are the page's own, made clickable: a group pressed here is left out of
 * every rose below, and the arrows (one per object, its average direction) are switched on beside it.
 */
function polarLegends(ctx) {
  ['pol-index-legend', 'pol-where-legend', 'pol-pool-legend']
    .forEach(function(id){ setHtml(id, ctx.legend); });
  var roseFacets = ctx.facetsFor(ctx.structures[0]);
  var legendEl = document.getElementById('pol-legend');
  legendEl.innerHTML = (roseFacets.many ? roseFacets.values.map(function(v) {
      var off = !!st.polarHidden[String(v)];
      return '<button type="button" class="legend-toggle' + (off ? ' off' : '') + '" data-group="' + escHtml(String(v))
        + '" aria-pressed="' + !off + '" title="' + (off ? 'Show ' : 'Hide ') + escHtml(String(v)) + ' in these plots">'
        + dotHtml(gColor(v)) + escHtml(String(v)) + '</button>';
    }).join('') : '')
    + '<label class="legend-switch"><input type="checkbox" id="pol-arrows"' + (st.polarArrows ? ' checked' : '')
    + '> Show each ' + noun() + '’s average direction</label>';
  legendEl.onclick = function(event) {
    var chip = event.target.closest && event.target.closest('.legend-toggle');
    if (!chip) return;
    st.polarHidden[chip.dataset.group] = !st.polarHidden[chip.dataset.group];
    renderPolarity();
  };
  document.getElementById('pol-arrows').onchange = function() {
    st.polarArrows = this.checked;
    renderPolarity();
  };
}

// ── which way it points: the spread and the average in one picture ─────────
//
// Polarity-JaM's plot (their Fig 2C): the distribution of angles as a rose, with the mean direction over it as an
// arrow whose *length* is the polarity index. Both readings are in one panel because they are readings of one thing.
// Boxes of angles or indices would repeat the reading and invite a test over instances that are not independent
// of each other.
//
// The plot is half a disc. The angle to the axis runs 0° to 180°, and the rotation about it is arbitrary
// (see the maps below), so the missing half is not data. Polarity-JaM's hemirose plots are half for the same reason.

/**
 * The share chance gives each wedge, as a dotted line stepping across the wedge's own width at its height: a wedge and
 * what it is compared with are the same shape, and the step between two wedges is a radial line.
 */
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

/**
 * One arrow per object: its average direction, length R, at the angle to the axis. On the roses of the groups only when
 * asked for, since an arrow per object over the wedges of every group is more than a rose can carry.
 */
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
    if (st.polarHidden[String(group)] || st.polarHidden[String(id)]) return;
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
            + found.V.toFixed(2) + '<extra></extra>' });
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

/**
 * The traces of one structure's rose: a wedge per bin and group, and the share an isotropic population would have in
 * the same bin. All scaled by the same number, so the shapes can be read against each other. Instances count by size:
 * three labels of one nucleus, two of them specks, are one nucleus and not three.
 */
function roseTraces(ctx, name) {
  var facets = ctx.facetsFor(name);
  var fallback = { name: name, color: entColor(name) };
  var traces = [], bins = POLAR_ANGLE_BINS, width = 180 / bins, centres = [], expected = [];
  for (var b = 0; b < bins; b++) {
    var lo = b * width, hi = lo + width;
    centres.push(lo + width / 2);
    // In a plane every direction is one angle; in a volume a cone of them, and the solid
    // angle of that cone is what an isotropic population fills.
    expected.push(PLANAR ? width / 180
      : (Math.cos(lo * Math.PI / 180) - Math.cos(hi * Math.PI / 180)) / 2);
  }
  var shares = facets.split(ctx.relative[name], fallback).map(function(f) {
    var counts = new Array(bins).fill(0);
    var sizes = polarWeights(f.rows), whole = 0;
    f.rows.forEach(function(r, i) {
      var at = Math.min(bins - 1, Math.floor(r.angle_deg / width));
      if (at >= 0) counts[at] += sizes[i];
      whole += sizes[i];
    });
    return { facet: f, share: counts.map(function(c){ return c / (whole || 1); }) };
  });
  // What each facet would have if its structure ignored the axis and lay anywhere in the object: the share of its
  // objects' own volume in each wedge. An object counts by how much of the structure it has, which is how the
  // wedges themselves are pooled. Null where the report did not measure the object's shape.
  var chance = shares.map(function(x) {
    var sum = new Array(bins).fill(0), whole = 0, byObject = {};
    var sizes = polarWeights(x.facet.rows);
    x.facet.rows.forEach(function(r, i){ byObject[r.object_id] = (byObject[r.object_id] || 0) + sizes[i]; });
    var complete = Object.keys(byObject).every(function(id) {
      var axis = polarOffset(id, ctx.ref), mine = axis && polarShapeShare(id, axis.unit);
      if (!mine) return false;
      mine.forEach(function(v, k){ sum[k] += v * byObject[id]; });
      whole += byObject[id];
      return true;
    });
    return complete && whole ? sum.map(function(v){ return v / whole; }) : null;
  });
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
        showlegend: false, visible: !st.polarHidden[x.facet.name],
        hovertemplate: '%{theta:.0f}°: %{customdata:.1f}% of ' + x.facet.name
          + '<extra></extra>',
        customdata: x.share.map(function(v){ return 100 * v; }) });
    });
    // One outline per facet where the shape of its objects is known; one for a uniform population where it is not.
    var outlines = chance.every(Boolean)
      ? chance.map(function(c, i){ return { share: c, colour: shares[i].facet.color, hidden: !!st.polarHidden[shares[i].facet.name] }; })
      : [{ share: expected, colour: CS.ink3, hidden: false }];
    outlines.forEach(function(o) {
      traces.push(steppedOutline(o.share, top, o.colour, o.hidden));
    });
  }
  // A structure with one centre per object has no wedges, so its readings are all there is to draw; for the others
  // the arrows are the reader's to switch on.
  if (ctx.kinds[name] === 'mask' || st.polarArrows) traces = traces.concat(roseArrows(ctx, name));
  return traces;
}

/** One rose per structure. */
function polarRoses(ctx) {
  setHtml('pol-angle-label', 'Which way does each structure point, relative to '
    + dataName(ctx.ref) + '?');
  setHtml('pol-angle-desc', 'Each <b>wedge</b> shows how much of the structure lies at that angle to the axis,'
    + ' with instances weighted by size. The <b>dotted outline</b>, one step across each wedge, is the share expected if the'
    + ' structure ignored the axis and lay anywhere in the ' + noun() + '. It is made from the directions of the ' + noun() + '’s own '
    + (PLANAR ? 'area' : 'volume') + ' seen from its centre, so it carries the shape of the ' + noun() + ', with one outline per group.'
    + ' Where a report did not measure that shape, the outline is that of ' + (PLANAR ? 'a circle' : 'a sphere') + ' instead.'
    + ' Wedge heights are relative: the tallest reaches the rim.'
    + ' With <b>Show each ' + noun() + '’s average direction</b> on, each <b>line with a dot at its end</b> is one ' + noun() + '. It runs from the centre in the average direction of the structure in that '
    + noun() + '. Its length is <b>R</b>, measured against the rim as 1, from 0 (the directions cancel) to 1'
    + ' (all directions agree). A structure with a single centre per ' + noun() + ' is drawn as one dot.');
  var host = document.getElementById('pol-angle-charts');
  ctx.structures.forEach(function(name) {
    var traces = roseTraces(ctx, name);
    if (!traces.length) return;
    var card = polarCard(host, {});
    drawPlot(card.plotEl, traces, roseLayout(ctx, name));
    // The wedge marker of the viewer is drawn on this plot, so it has to be findable.
    card.plotEl.dataset.rose = '1';
    explainButton(card.cell, polaritySpec(name, ctx.ref, 'angle'));
  });
}

/**
 * One object's own rose: its wedges, its chance outline and its average vector, with R and V in the title. Null where it
 * has nothing of the structure or no axis. In a plane an object's angle has a side, so its rose is the full circle; in a
 * volume the rotation about the axis is arbitrary and the half rose stays.
 */
function ownRose(ctx, name, id) {
  var BINS = PLANAR ? 2 * POLAR_ANGLE_BINS : POLAR_ANGLE_BINS, BIN_DEG = 180 / POLAR_ANGLE_BINS;
  var mine = ctx.relative[name].filter(function(r){ return String(r.object_id) === String(id); });
  var axis = polarOffset(id, ctx.ref);
  if (!mine.length || !axis) return null;
  // Where an angle goes on the circle: a plane's is signed (above the axis on screen is positive); a volume's folds onto 0..180.
  var thetaOf = function(unit) {
    return PLANAR ? polarSignedDeg(unit, axis.unit) : polarConeDeg(unit, axis.unit);
  };
  var weights = polarWeights(mine), share = new Array(BINS).fill(0), whole = 0;
  mine.forEach(function(r, i) {
    share[Math.min(BINS - 1, Math.floor(thetaOf(r.unit) / BIN_DEG))] += weights[i];
    whole += weights[i];
  });
  share = share.map(function(v){ return v / (whole || 1); });
  var group = ctx.groupOfObject[String(id)], colour = group ? gColor(group) : entColor(name);
  var chanceShare = (PLANAR ? polarShapeShareFull(id, axis.unit, BINS) : polarShapeShare(id, axis.unit))
    || share.map(function(_, b) {
      return PLANAR ? 1 / BINS : (Math.cos(b * Math.PI / POLAR_ANGLE_BINS) - Math.cos((b + 1) * Math.PI / POLAR_ANGLE_BINS)) / 2;
    });
  var found = polarityIndices(mine.map(function(r){ return r.unit; }), axis.unit, weights);
  var top = Math.max(Math.max.apply(null, share), Math.max.apply(null, chanceShare));
  var traces = [{ type: 'barpolar', name: String(id), showlegend: false,
    r: share.map(function(v){ return v / top; }),
    theta: share.map(function(_, b){ return (b + 0.5) * BIN_DEG; }), width: BIN_DEG,
    marker: { color: withAlpha(colour, 0.35), line: { color: colour, width: 1 } },
    hovertemplate: '%{theta:.0f}°: %{customdata:.1f}%<extra></extra>',
    customdata: share.map(function(v){ return 100 * v; }) },
    steppedOutline(chanceShare, top, colour, false)];
  // The arrow is R long, a stub where the directions mostly cancel: a faint ray carries its direction to the rim.
  if (found && found.mean) {
    var at = thetaOf(found.mean);
    traces.push({ type: 'scatterpolar', mode: 'lines', r: [0, 1], theta: [at, at], showlegend: false, hoverinfo: 'skip',
                  line: { color: '#1b222b', width: 1, dash: 'dash' }, opacity: 0.5 });
    traces.push({ type: 'scatterpolar', mode: 'lines+markers', name: String(id), r: [0, found.R], theta: [at, at],
                  line: { color: colour, width: 2 }, marker: { size: [0, 8], color: colour }, showlegend: false,
                  customdata: [found.R, found.R],
                  hovertemplate: 'R %{customdata:.2f} at %{theta:.0f}°<br>V ' + found.V.toFixed(2) + '<extra></extra>' });
  }
  var layout = roseLayout(ctx, name);
  layout.title = { text: escHtml(String(id)) + (found ? '<br><span style="font-size:11px">R ' + found.R.toFixed(2) + ' · V '
    + found.V.toFixed(2) + '</span>' : ''), y: 0.97, yanchor: 'top' };
  layout.height = 330; layout.margin.t = 84;
  if (PLANAR) {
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
      if (foldStructures.indexOf(st.polarFold) < 0) st.polarFold = foldStructures[0];
      pick.value = st.polarFold;
      pick.onchange = function() { st.polarFold = pick.value; draw(pick.value); };
      draw(st.polarFold);
    });
}

// ── the two collective measures, one per object ────────────────────────────

/** V and R of each structure, one value per object, as a distribution plot of their own like every other measurement. */
function polarIndexPanels(ctx) {
  var ref = ctx.ref;
  setHtml('pol-index-label', 'How strongly does each structure lean towards '
    + dataName(ref) + '?');
  setHtml('pol-index-desc', '<b>V</b> is the average direction projected onto the axis, from +1 (all instances'
    + ' on the side of ' + dataName(ref) + ') to −1 (all on the opposite side). <b>R</b> is the length of'
    + ' the average direction, from 0 (the directions cancel) to 1 (all point the same way). A V near 0'
    + ' with a high R means the structure lies to one side that is not the side of ' + dataName(ref)
    + '; with a low R it means the structure is spread evenly around the ' + noun() + '. Each point'
    + ' is one ' + noun() + ', because instances within a ' + noun() + ' are not independent samples.'
    + ' V and R follow Polarity-JaM (Giese et al., <i>Nat Commun</i> 2025).');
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
    // A mask is one centre and so one direction: its R is 1 whatever it does, and a point
    // plotted against R would read as a measurement. It keeps the one-number panel for V.
    if (ctx.kinds[name] === 'mask') return;
    panel('R', [0, 1], '<b>R</b>, how much the directions agree: <b>1</b> every ' + dataName(name) + ' points the same way,'
      + ' <b>0</b> they cancel out.');
  });
}

// ── angle against distance ─────────────────────────────────────────────────

/** For each structure with instances, its instances by angle to the axis against distance from the centre. */
function polarWherePanels(ctx) {
  var ref = ctx.ref;
  setHtml('pol-where-label', 'How far out does it sit, and which way?');
  setHtml('pol-where-desc', 'Each point is one instance, placed by its angle to the axis towards '
    + dataName(ref) + ' and its distance from the centre of the ' + noun() + '. The line is the median'
    + ' in bins holding equal numbers of instances, and the band covers the middle 50 percent.'
    + ' Structures with a single centre per ' + noun() + ' are not shown, since one point per '
    + noun() + ' gives no trend.');
  var host = document.getElementById('pol-where-charts');
  ctx.structures.forEach(function(name) {
    if (ctx.kinds[name] !== 'label') return;
    var fallback = { name: name, color: entColor(name) };
    var card = polarCard(host, {});
    var traces = [];
    ctx.facetsFor(name).split(ctx.relative[name], fallback).forEach(function(f) {
      var points = f.rows.map(function(r){ return [r.angle_deg, r.dist_um]; });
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
      yaxis: { title: 'µm from the ' + noun() + ' centre', rangemode: 'tozero' },
      shapes: [{ type: 'line', xref: 'x', yref: 'paper', x0: 90, x1: 90, y0: 0, y1: 1,
                 line: { color: CS.ink3, width: 1, dash: 'dot' } }]
    });
    explainButton(card.cell, polaritySpec(name, ref, 'where'));
  });
}

// ── where each structure lies, pooled over the cells of a group ─────────────

/** For each structure with instances, the half plane through the axis, shaded where the groups' objects hold it. */
function polarPoolPanels(ctx) {
  var ref = ctx.ref;
  setHtml('pol-pool-label', 'Which space does each structure occupy?');
  setHtml('pol-pool-desc', 'The half plane through the axis towards ' + dataName(ref) + ': across the page the distance'
    + ' along the axis (' + dataName(ref) + ' on the right), up the page the distance from the axis. Both are in µm from the'
    + ' centre of the ' + noun() + ', marked by the black dot. Darker means more of the structure lies there; each '
    + noun() + ' counts once, and the ' + noun(true) + ' of a group are averaged. Groups lie on top of each other, each in its own colour, with a line round where it is densest. A thin line in the same colour is the outline of each ' + noun() + ' itself, the space the structure could have filled. The side of the axis is arbitrary, so both'
    + ' sides are folded together' + (PLANAR ? '.' : ', and the shading is per volume, so an even spread is an even colour.')
    + ' A star marks the average position of ' + dataName(ref) + '.');
  var host = document.getElementById('pol-pool-charts');
  var poolReach = 0;
  ctx.structures.forEach(function(name) {
    ctx.relative[name].forEach(function(r){ if (r.dist_um > poolReach) poolReach = r.dist_um; });
  });
  if (!(poolReach > 0)) return;
  ctx.structures.filter(function(name){ return ctx.kinds[name] === 'label'; }).forEach(function(name) {
    var fields = ctx.groups.map(function(entry) {
      var cells = entry.ids.map(function(id) {
        var rows = ctx.relative[name].filter(function(r){ return r.object_id === id; });
        return rows.length ? { angles: rows.map(function(r){ return r.angle_deg; }),
                               dists: rows.map(function(r){ return r.dist_um; }),
                               weights: polarWeights(rows) } : null;
      }).filter(Boolean);
      return { entry: entry, field: polarPooledDensity(cells, poolReach * 1.05, 52, 26, poolReach * 0.07, PLANAR) };
    }).filter(function(f){ return f.field; });
    if (!fields.length) return;
    // One scale for the structure, so that two groups are shaded alike where they hold alike.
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
      // An outline at a fixed share of the darkest, so where two groups overlap each is still readable.
      traces.push({ type: 'contour', x: f.field.x, y: f.field.y, z: f.field.z, showscale: false, hoverinfo: 'skip',
        contours: { type: 'levels', start: top * 0.4, end: top * 0.4, size: top, coloring: 'none', showlabels: false },
        line: { color: colour, width: 1.5 } });
    });
    // Each cell's own outline, faint, in its group's colour: the space the structure could have filled.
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
      xaxis: { title: 'µm along the axis', range: [-poolReach * 1.05, poolReach * 1.05], zeroline: false },
      yaxis: { title: 'µm from the axis', range: [0, poolReach * 1.05], scaleanchor: 'x', zeroline: false }
    });
  });
}

// ── the maps: where each structure sits in the object ──────────────────────

/** How far out the maps reach: the furthest reading, or the reference's own marker where that is further. */
function polarMapReach(ctx) {
  var reach = 0;
  ctx.structures.forEach(function(name) {
    ctx.relative[name].forEach(function(r) {
      var radius = ctx.radiusOf(r);
      if (radius != null && radius > reach) reach = radius;
    });
  });
  // The reference's own marker counts towards the reach: it is often the most peripheral
  // structure there is (which is why it is the default axis) and would be drawn off the
  // edge of the plot otherwise.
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
  var cellMapDesc = ('One panel per ' + noun() + ', showing the whole layout. The angle around the circle is'
    + ' the angle to the axis towards ' + dataName(ref) + ', with 0° at the right. The radius is '
    + (toMask
        ? 'the depth inside the ' + dataName(mask) + ', with the ' + dataName(mask) + ' at the rim and the'
          + ' deepest instances at the centre'
        : 'the distance from the centre of the ' + noun())
    + '. A diamond marks the centre of each structure.'
    + (toMask && !ctx.masksHaveDepth
        ? ' Structures measured as one whole mask are left out, because their depth was not measured.'
        : '')
    + (toMask && ctx.masksHaveDepth
        ? ' A whole-structure mask is drawn at the depth of its own centre.'
        : '')
    + ' Only the angle to the axis is fixed by the data. The rotation about the axis is arbitrary and'
    + ' differs from panel to panel, so each panel is read on its own.');
  // Named by colour. Every other row titles its panels by the structure, but these are titled by the object,
  // so without a legend the diamonds would be unlabelled. The legend names only what this view can draw.
  // Reading to the boundary leaves the masks out, and a legend naming them would have a reader hunting for a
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

  // The full circles, one per cell: what the points above were taken from, for whoever wants
  // to look at one cell's whole layout.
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
        hovertemplate: (toMask ? '%{r:.2f} µm inside the ' + mask : '%{r:.2f} µm out')
          + ' at %{theta:.0f}°<extra>' + name + '</extra>' });
      var sizes = polarWeights(rows);
      var found = polarityIndices(rows.map(function(r){ return r.unit; }), axis.unit, sizes);
      if (!found || !found.mean) return;
      traces.push({ type: 'scatterpolar', mode: 'markers', showlegend: false,
        r: [weightedQuantile(rows.map(radiusOf), sizes, 0.5)],
        theta: [centreAngle(rows.map(function(r){ return r.unit; }), frame, sizes, found.mean)],
        marker: { symbol: 'diamond', size: 11, color: entColor(name),
                  line: { color: '#fff', width: 1.5 } },
        hovertemplate: 'centre of ' + name + ': %{r:.2f} µm '
          + (toMask ? 'inside the ' + mask : 'out') + ' at %{theta:.0f}°'
          + '<br>R ' + found.R.toFixed(2) + ', V ' + found.V.toFixed(2) + '<extra></extra>' });
    });
    // The reference on its own axis: 0° by construction, and its distance is the thing
    // that differs between objects - how far out the structure everything is measured
    // against actually sits in this one.
    var refRadius = polarRefRadius(ctx, id);
    if (refRadius != null) {
      traces.push({ type: 'scatterpolar', mode: 'markers', showlegend: false,
        r: [refRadius], theta: [0],
        marker: { symbol: 'star', size: 13, color: entColor(ref),
                  line: { color: '#fff', width: 1 } },
        hovertemplate: ref + ', the reference: %{r:.2f} µm '
          + (toMask ? 'inside the ' + mask : 'from the centre') + '<extra></extra>' });
    }
    if (!traces.length) return;
    var group = ctx.groupOfObject[String(id)];
    var card = polarCard(host, { width: 330, heading: group ? dotHtml(gColor(group)) + escHtml(group) : '' });
    drawPlot(card.plotEl, traces, {
      margin: { l: 52, r: 52, t: 34, b: 26 }, height: 320,
      title: { text: String(id) }, showlegend: false,
      polar: {
        // Ticks go up the 45° spoke, and only a few of them. Along 0° they would sit on the dots and on each other.
        // The radius is the one axis here that is plain µm.
        // Reversed for a depth, so the boundary stays at the rim where it belongs and deeper is further in.
        // That is the picture the right way round, from the number as it was measured.
        radialaxis: polarRadialAxis(toMask ? [ctx.reach * 1.02, 0] : [0, ctx.reach * 1.02], 45),
        // Only the two directions that mean anything are named. The perpendicular is the arbitrary part of the
        // frame, so a tick saying 90° there would read as a measurement of something.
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
 * One point per cell, one plot per group. It keeps the full circles to what a reader compares.
 * Each cell's average for a structure is one diamond: how far out it sits (the median) and which way it points
 * (the mean direction). A group's cells sit in one plot, so a group of seven is seven points and not seven circles.
 * Only the angle *to the axis* is drawn, 0° to 180°, never the rotation about it. Nothing in the data fixes that
 * rotation, so full circles cannot be laid over one another, and half ones can.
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
    // The middle of the instances as the plot would draw them, each at its angle to the axis and its radius.
    var centre = polarHalfCentre(rows.map(function(r){ return r.angle_deg; }), rows.map(radiusOf), sizes);
    return { id: id, r: centre.radius, cone: centre.angle * 180 / Math.PI,
             R: found.R, V: found.V, n: rows.length };
  };
  setHtml('pol-map-desc', 'One diamond per ' + noun() + ' and structure, one plot per group. The radius is '
    + (toMask ? 'the depth inside the ' + dataName(mask) : 'the distance from the centre of the ' + noun())
    + ' and the angle to the axis towards ' + dataName(ref) + ' (<b>0° towards</b>, <b>180° away</b>) at which the structure lies: the'
    + ' average position of its instances, each placed at its own radius and angle. A star marks '
    + dataName(ref) + '. Only the angle to the axis is fixed by the data; the side of the axis on which a'
    + ' structure falls is arbitrary, so the ' + noun(true) + ' of a group can share a plot.');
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
        hovertemplate: '%{text}: ' + escName(name) + ' %{r:.2f} µm '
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
        hovertemplate: '%{text}: ' + escName(ref) + ', the reference, %{r:.2f} µm<extra></extra>' });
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
