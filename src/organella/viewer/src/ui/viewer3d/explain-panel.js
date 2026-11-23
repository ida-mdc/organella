// ── the panel under the viewer: what the pinned chart's number is, counted on this object ───────────────
//
// The readout, the strip of group bars, the key to the colours, the wedge rail and the group menu. Built once per
// load (sceneBuildExplain) and rewritten in place by `sceneWriteExplain` as a slider moves.

var _wedgeTimer = null;

function stopWedge() { if (_wedgeTimer) { clearTimeout(_wedgeTimer); _wedgeTimer = null; } }

/** The range of what a metric-coloured chart plots, over the instances on screen. */
function sceneSubjectValues(ctx) {
  return ctx.loaded ? ctx.loaded.instances.filter(function(i){ return i.entity === ctx.subject; })
    .map(function(i){ return i.metric; })
    .filter(function(v){ return v !== null && isFinite(v); }) : [];
}

/** The groups on screen: their sizes, largest first, and how many instances touch nothing. */
function sceneCurrentGroups(ctx) {
  var keys = ctx.loaded.instances.filter(function(i){ return i.entity === ctx.subject; })
    .map(instanceKey);
  var groups = contactGroups(keys, ctx.loaded.edges);
  var seen = new Map();
  keys.forEach(function(k) {
    var root = groups.rootOf(k);
    seen.set(root, groups.sizeOfRoot(root));
  });
  var sizes = [], alone = 0;
  seen.forEach(function(size){ if (size < 2) alone++; else sizes.push(size); });
  sizes.sort(function(x, y){ return y - x; });
  return { sizes: sizes, alone: alone, total: keys.length };
}

/** The readout of a polarity chart: how many structures lie where, and R and V for the object. */
function scenePolarityReadout(ctx, live) {
  var named = dataName(ctx.subject || '');
  var frame = ctx.loaded.frame;
  if (!frame) return 'Nothing to measure from: ' + escHtml(ctx.explain.ref)
    + ' has no direction from the centre in this ' + noun() + '.';
  var total = frame.units.length.toLocaleString();
  var indices = 'R <b>' + (frame.R === null ? '–' : frame.R.toFixed(2)) + '</b>, V <b>'
    + (frame.V === null ? '–' : frame.V.toFixed(2)) + '</b> for this ' + noun();
  if (ctx.explain.aspect === 'angle') {
    var wedge = live === undefined ? sceneState.wedge : live;
    var width = 180 / POLAR_ANGLE_BINS;
    var here = frame.units.filter(function(u){ return polarBinOf(u.angle) === wedge; });
    var whole = frame.units.reduce(function(n, u){ return n + u.weight; }, 0);
    var share = here.reduce(function(n, u){ return n + u.weight; }, 0) / (whole || 1);
    return '<b>' + here.length.toLocaleString() + '</b> of <b>' + total + '</b> ' + named
      + ' lie between <b>' + Math.round(wedge * width) + '°</b> and <b>'
      + Math.round((wedge + 1) * width) + '°</b> of ' + dataName(ctx.explain.ref) + ', <b>'
      + fmtPct(share, 1) + '</b> of them by size: the height of this wedge<br>' + indices;
  }
  if (ctx.explain.aspect === 'index') return '<b>' + total + '</b> ' + named + '<br>' + indices;
  if (ctx.explain.aspect === 'where') {
    return '<b>' + total + '</b> ' + named + ', each at its angle to ' + dataName(ctx.explain.ref)
      + ' and its distance from the centre';
  }
  var counts = frame.groups.filter(function(g){ return g.units.length; }).map(function(g) {
    return '<b>' + g.units.length.toLocaleString() + '</b> ' + escHtml(g.name);
  });
  return counts.join(' · ') + '<br>in ' + escHtml(String(ctx.current.id))
    + ', each structure one diamond in the plot';
}

/** The readout of a contact-group chart: how many instances are in a group, and how close the groups get. */
function sceneGroupReadout(ctx, live) {
  var named = dataName(ctx.subject || '');
  var gap = live === undefined ? sceneState.gap : live;
  var found = sceneCurrentGroups(ctx);
  var grouped = found.sizes.reduce(function(n, v){ return n + v; }, 0);
  var largest = found.sizes[0] || 0;
  var within = '<b>' + fmtGap(gap) + ' µm</b>';
  if (ctx.explain.aspect === 'share') {
    return '<b>' + grouped.toLocaleString() + '</b> of <b>' + found.total.toLocaleString() + '</b> ' + named
      + ' (<b>' + fmtPct(grouped, found.total) + '</b>) are in a group when touching means within ' + within
      + '<br><b>' + found.alone.toLocaleString() + '</b> touch nothing';
  }
  if (groupHasReach(ctx.explain.aspect)) {
    var reach = sceneGroupReach(ctx), values = [];
    reach.values.forEach(function(v){ if (v !== null) values.push(v); });
    if (!values.length) return 'No group of ' + named + ' has a measured distance here.';
    var at = live !== undefined && ctx.explain.__sliding ? live : (sceneState.threshold === null ? Math.max.apply(null, values) : sceneState.threshold);
    var close = values.filter(function(v){ return v <= at; }).length;
    return '<b>' + close.toLocaleString() + '</b> of <b>' + values.length.toLocaleString() + '</b> groups come within <b>'
      + fmtValue(at) + ' µm</b><br>groups formed at ' + within + '; the nearest gets to <b>' + fmtValue(Math.min.apply(null, values))
      + ' µm</b>';
  }
  return '<b>' + grouped.toLocaleString() + '</b> of <b>' + found.total.toLocaleString()
    + '</b> ' + named + ' touch another within ' + within + ', in <b>'
    + found.sizes.length.toLocaleString() + '</b> group' + (found.sizes.length === 1 ? '' : 's')
    + (largest ? '<br>the largest holds <b>' + largest.toLocaleString() + '</b> ('
        + fmtPct(largest, found.total) + ')' : '');
}

/** What the chart's number is, counted on this object, as the slider currently has it. */
function sceneReadoutHtml(ctx, live) {
  if (!ctx.explain || !ctx.loaded) return '';
  var named = dataName(ctx.subject || '');
  if (ctx.explain.kind === 'polarity') return scenePolarityReadout(ctx, live);
  if (ctx.explain.kind === 'group') return sceneGroupReadout(ctx, live);
  if (ctx.explain.kind === 'structure') return '';
  var values = sceneSubjectValues(ctx);
  if (!values.length) return 'None of the ' + named + ' here has this measurement.';
  var top = Math.max.apply(null, values);
  var at = live !== undefined ? live : (sceneState.threshold === null ? top : sceneState.threshold);
  var under = values.filter(function(v){ return v <= at; }).length;
  return '<b>' + under.toLocaleString() + '</b> of <b>' + values.length.toLocaleString()
    + '</b> ' + named + ' at or below <b>' + fmtValue(at) + (ctx.explain.unit ? ' ' + ctx.explain.unit : '')
    + '</b>';
}

/**
 * One bar per group, tallest first, in the colour that group has in the cell: the very
 * values the group-size chart plots, set out so a bar can be matched to a blob.
 */
function sceneDrawGroupStrip(ctx) {
  if (!ctx.stripEl || !ctx.loaded) return;
  var found = sceneCurrentGroups(ctx);
  var width = ctx.stripEl.clientWidth || 300, height = 64, ratio = window.devicePixelRatio || 1;
  ctx.stripEl.width = width * ratio; ctx.stripEl.height = height * ratio;
  ctx.stripEl.style.height = height + 'px';
  var g = ctx.stripEl.getContext('2d');
  g.scale(ratio, ratio);
  g.clearRect(0, 0, width, height);
  var aspect = ctx.explain.aspect;
  if (aspect === 'share') {
    // The two parts of the share, as one bar: in a group, and touching nothing.
    var inGroup = found.sizes.reduce(function(n, v){ return n + v; }, 0);
    var wide = found.total ? width * inGroup / found.total : 0;
    g.fillStyle = litEntColour(ctx.subject); g.fillRect(0, 16, wide, 32);
    g.fillStyle = '#586070'; g.fillRect(wide, 16, width - wide, 32);
    return;
  }
  if (aspect === 'baseline') {
    // One bar per group, as tall as the share of same-size groups it beats.
    var beaten = [];
    sceneGroupScores(ctx).scores.forEach(function(v){ if (v) beaten.push(v.score); });
    beaten.sort(function(x, y){ return y - x; });
    beaten = beaten.slice(0, 120);
    var gapB = beaten.length > 60 ? 0 : 1, eachB = Math.max(1.5, (width - gapB * (beaten.length - 1)) / (beaten.length || 1));
    beaten.forEach(function(v, i) {
      g.fillStyle = viridisHexAt(v / 100);
      g.fillRect(i * (eachB + gapB), height - Math.max(3, v / 100 * (height - 4)), eachB, Math.max(3, v / 100 * (height - 4)));
    });
    return;
  }
  if (aspect === 'reach' || aspect === 'both') {
    var values = [];
    sceneGroupReach(ctx).values.forEach(function(v){ if (v !== null) values.push(v); });
    values.sort(function(x, y){ return x - y; });
    values = values.slice(0, 120);
    if (!values.length) return;
    var top = values[values.length - 1] || 1, first = values[0];
    var gapPx = values.length > 60 ? 0 : 1, each = Math.max(1.5, (width - gapPx * (values.length - 1)) / values.length);
    values.forEach(function(v, i) {
      var h = Math.max(3, (v / top) * (height - 4));
      g.fillStyle = distRampHexAt((v - first) / ((top - first) || 1));
      g.fillRect(i * (each + gapPx), height - h, each, h);
    });
    return;
  }
  var sizes = found.sizes.slice(0, 90);
  if (!sizes.length) return;
  var big = sizes[0], span = Math.log(big / 2) || 1, gap = sizes.length > 45 ? 1 : 2;
  var each2 = Math.max(2, (width - gap * (sizes.length - 1)) / sizes.length);
  sizes.forEach(function(size, i) {
    var h = Math.max(2, (Math.log(size) / Math.log(big)) * (height - 4));
    g.fillStyle = viridisHexAt(big > 2 ? Math.log(size / 2) / span : 0.5);
    g.fillRect(i * (each2 + gap), height - h, each2, h);
  });
}

/** Rewrite the readout in place; called on every repaint and live from the sliders. */
function sceneWriteExplain(ctx, live) {
  if (ctx.readoutEl) ctx.readoutEl.innerHTML = sceneReadoutHtml(ctx, live);
  sceneDrawGroupStrip(ctx);
}

/** What is drawn, in what: the boundary, the structure being measured and - for a distance - the one it is measured to,
 *  each in the colour it has everywhere. */
function sceneExplainLegend(ctx) {
  var legend = document.createElement('div');
  legend.className = 'explain-key';
  var chip = function(colour, words, outline) {
    return '<span><i class="sw" style="background:' + colour + (outline ? ';box-shadow:0 0 0 1px rgba(20,24,29,.3)' : '')
      + '"></i>' + words + '</span>';
  };
  var parts = [];
  if (ctx.explain.kind === 'distance' || ctx.explain.kind === 'both') {
    parts.push('<span><i class="sw ramp lum"></i>' + escHtml(ctx.explain.entity)
      + ', by distance – magenta is near, cyan is far</span>');
  }
  (ctx.explain.targets || []).forEach(function(t) {
    parts.push(chip(REFERENCE_COLOUR, escHtml(t) + ' – measured to, drawn see-through'));
  });
  if (ctx.explain.kind === 'group') {
    var aspect = ctx.explain.aspect;
    if (aspect === 'share') parts.push(chip(litEntColour(ctx.explain.entity), escHtml(ctx.explain.entity) + ' in a group'));
    else if (aspect === 'size' || !aspect) parts.push('<span><i class="sw ramp viridis"></i>groups, by size</span>');
    else if (aspect === 'baseline') parts.push('<span><i class="sw ramp viridis"></i>groups, by share of same-size groups beaten – cyan beats many, magenta few</span>');
    else parts.push('<span><i class="sw ramp lum"></i>groups, by closest approach – magenta is near</span>');
    parts.push(chip(ctx.explain.aspect === 'share' ? '#586070' : '#c5c9d0', ctx.explain.aspect === 'share' ? 'touches nothing' : 'faint: in no group, past the slider, or not highlighted', ctx.explain.aspect !== 'share'));
  }
  if (ctx.explain.kind === 'structure') parts.push(chip(litEntColour(ctx.explain.entity), escHtml(ctx.explain.entity)));
  if (ctx.loaded && ctx.explain.kind !== 'metric' && (ctx.explain.targets || []).indexOf(boundingMaskName()) < 0
      && ctx.loaded.masks.concat(ctx.loaded.instances).some(function(i){ return i.entity === boundingMaskName(); })) {
    parts.push(chip(litEntColour(boundingMaskName()), 'the ' + noun() + ' boundary', true));
  }
  legend.innerHTML = parts.join('');
  ctx.explainEl.appendChild(legend);
}

/** Not a slider: the wedges of the rose are a sequence the cell is walked through, so it plays by itself. The strip is the
 *  rose's own bar heights, and pressing a bar stops on that wedge. */
function sceneWedgeRail(ctx) {
  var binWidth = 180 / POLAR_ANGLE_BINS;
  var rail = document.createElement('div');
  rail.className = 'wedge-rail';
  var play = document.createElement('button');
  play.type = 'button';
  play.className = 'wedge-play';
  var bars = document.createElement('div');
  bars.className = 'wedge-bars';
  var shares = [], whole = ctx.loaded.frame.units.reduce(function(n, u){ return n + u.weight; }, 0) || 1;
  for (var w = 0; w < POLAR_ANGLE_BINS; w++) shares.push(0);
  ctx.loaded.frame.units.forEach(function(u){ shares[polarBinOf(u.angle)] += u.weight / whole; });
  var tallest = Math.max.apply(null, shares) || 1;
  var buttons = shares.map(function(share, i) {
    var bar = document.createElement('button');
    bar.type = 'button';
    bar.className = 'wedge-bar';
    bar.title = Math.round(i * binWidth) + '°–' + Math.round((i + 1) * binWidth) + '°: '
      + fmtPct(share, 1) + ' of the ' + ctx.explain.structure + ', by size';
    bar.setAttribute('aria-label', bar.title);
    var fill = document.createElement('i');
    fill.style.height = Math.max(6, 100 * share / tallest) + '%';
    bar.appendChild(fill);
    bar.addEventListener('click', function() { pauseWedge(true); goToWedge(i); });
    bars.appendChild(bar);
    return bar;
  });
  var show = function() {
    var w2 = sceneState.wedge || 0;
    buttons.forEach(function(bar, i){ bar.classList.toggle('on', i === w2); });
    play.textContent = sceneState.wedgePaused ? '▶' : '❚❚';
    play.title = sceneState.wedgePaused ? 'Play: step through the wedges' : 'Pause';
    play.setAttribute('aria-label', play.title);
  };
  var goToWedge = function(i) {
    sceneState.wedge = i;
    show();
    scenePaint(ctx);
    sceneWriteExplain(ctx);
    syncRoseMarkers();
  };
  var pauseWedge = function(on) { sceneState.wedgePaused = on; stopWedge(); if (!on) startWedge(); show(); };
  // One step at a time. The next step is scheduled when this one has finished, never on a clock that can run
  // ahead of it. If a step is slow, because the machine cannot draw the cell several times a second, the walk
  // stops itself and the page never freezes. The bars still work.
  var startWedge = function() {
    stopWedge();
    if (sceneState.wedgePaused) return;
    var step = function() {
      _wedgeTimer = null;
      if (!document.body.contains(rail)) return;
      if (!document.hidden) {
        var began = performance.now();
        goToWedge(((sceneState.wedge || 0) + 1) % POLAR_ANGLE_BINS);
        if (performance.now() - began > 1200) { sceneState.wedgePaused = true; show(); return; }
      }
      _wedgeTimer = setTimeout(step, 1400);
    };
    _wedgeTimer = setTimeout(step, 1400);
  };
  play.addEventListener('click', function(){ pauseWedge(!sceneState.wedgePaused); });
  // Motion is the explanation here, but it is never forced on someone who has asked for less of it.
  if (sceneState.wedgePaused === undefined || sceneState.wedgePaused === null) {
    sceneState.wedgePaused = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  rail.append(play, bars);
  ctx.explainEl.appendChild(rail);
  show();
  startWedge();
}

/** The slider that turns the cell into the chart. */
function sceneTurnSlider(ctx, aspect) {
  ctx.explainEl.appendChild(slider('Showing', {
    min: 0, max: 1, step: 0.01, value: sceneState.t,
    format: function(v) {
      if (aspect === 'map') {
        return v < 0.005 ? 'the ' + noun() : v > 0.995 ? 'the plot, one diamond per structure'
          : v < 0.6 ? 'turning the ' + noun() + ' into the plot'
          : 'gathering each structure into its diamond';
      }
      return v < 0.005 ? 'the ' + noun() : v > 0.995 ? 'the chart'
        : Math.round(100 * v) + '% of the way to the chart';
    },
    onInput: function(v){ sceneState.t = v; sceneRefreshPolar(ctx); }
  }, function(v){ sceneState.t = v; sceneRefreshPolar(ctx); }));
}

/** The key to what is drawn over the cell, and what moves it: the wedge rail, or a slider. */
function scenePolarityExplain(ctx) {
  var key = document.createElement('div');
  key.className = 'explain-key';
  var swatch = function(colour, words) {
    return '<span><i style="background:' + colour + '"></i>' + words + '</span>';
  };
  var aspect = ctx.explain.aspect;
  key.innerHTML = swatch('#5a6e88', 'towards ' + escHtml(ctx.explain.ref) + ' (0°)')
    + (aspect === 'angle'
        ? swatch(POLAR_FOCUS_COLOUR, escHtml(ctx.explain.structure) + ', in the wedge')
          + swatch('#c5c9d0', 'outside the wedge, faint')
          + swatch('#d9dce1', 'the wedge of angles')
          + swatch('#1b222b', 'the average direction (length R)')
        : aspect === 'index'
          ? swatch(litEntColour(ctx.explain.structure), escHtml(ctx.explain.structure) + ', one dot each')
            + swatch('#1b222b', 'the average (length R); the dark dot is V')
          : (aspect === 'map' || aspect === 'cellmap')
            ? polarSubjects(ctx.explain.ref).map(function(n){ return swatch(litEntColour(n), escHtml(n)); }).join('')
              + swatch(litEntColour(ctx.explain.ref), escHtml(ctx.explain.ref) + ' (the reference)')
              + '<span>◆ one point per structure</span>'
            : swatch(litEntColour(ctx.explain.structure), escHtml(ctx.explain.structure) + ', one dot each'));
  ctx.explainEl.appendChild(key);
  if (aspect === 'angle') sceneWedgeRail(ctx);
  else if (aspect !== 'index') sceneTurnSlider(ctx, aspect);
}

/** In words, what the baseline chart's number is for the group on show, or for all of them. */
function sceneBaselineNote(ctx, order, scores) {
  var target = dataName(ctx.explain.targets[0] || 'the structure'), named = dataName(ctx.subject);
  if (sceneState.groupAt === null) {
    var closer = 0, valued = 0;
    order.forEach(function(root) {
      var s = scores.get(root);
      if (s) { valued++; if (s.score > 50) closer++; }
    });
    return closer + ' of ' + valued + ' groups reach ' + target + ' closer than a random group of their size: cyan groups beat'
      + ' many random groups of their size, magenta ones few. Pick a group to see its numbers.';
  }
  var s2 = scores.get(order[sceneState.groupAt]);
  if (!s2) return 'This group has no measured distance to ' + target + '.';
  return 'Its nearest ' + dataName(ctx.subject) + ' is ' + fmtValue(s2.reach) + ' µm from ' + target + '. Half of the random groups of '
    + s2.size + ', drawn from this ' + noun() + '’s ' + named + ', get as near as ' + fmtValue(s2.typical) + ' µm; this one is nearer than '
    + Math.round(s2.score) + '% of them.';
}

/** The menu that picks which contact group stands out; its entries are filled in on every paint, since the groups follow the gap. */
function sceneGroupRail(ctx) {
  var rail = document.createElement('div');
  rail.className = 'group-pick';
  var label = document.createElement('label');
  label.textContent = 'Highlight';
  label.className = 'small';
  ctx.groupMenuEl = document.createElement('select');
  ctx.groupMenuEl.className = 'form-select form-select-sm';
  ctx.groupMenuEl.addEventListener('change', function() {
    sceneState.groupAt = ctx.groupMenuEl.value === '' ? null : +ctx.groupMenuEl.value;
    scenePaint(ctx);
  });
  label.appendChild(ctx.groupMenuEl);
  ctx.groupNoteEl = document.createElement('p');
  ctx.groupNoteEl.className = 'explain-scope mb-0 mt-1';
  rail.append(label, ctx.groupNoteEl);
  ctx.explainEl.insertBefore(rail, ctx.explainEl.firstChild);
  sceneFillGroupMenu(ctx);
}

/** The menu's entries: all groups, then one per group, with the pick kept, and the note on what the chart's number is for the pick.
 *  The first paint comes before the menu exists, so what it lists waits on `ctx.groupView`. */
function sceneFillGroupMenu(ctx) {
  var menu = ctx.groupMenuEl, view = ctx.groupView;
  if (!menu) return;
  var names = !view ? [] : view.order.map(function(root, i) {
    var beaten = view.scores && view.scores.get(root);
    return 'Group ' + (i + 1) + ' · ' + view.groups.sizeOfRoot(root).toLocaleString() + ' instances'
      + (beaten ? ' · beats ' + Math.round(beaten.score) + '%' : '');
  });
  ctx.groupNoteEl.innerHTML = view && view.scores ? sceneBaselineNote(ctx, view.order, view.scores) : '';
  menu.replaceChildren();
  [['', 'All groups (' + names.length + ')']].concat(names.map(function(n, i){ return [String(i), n]; }))
    .forEach(function(pair) {
      var option = document.createElement('option');
      option.value = pair[0];
      option.textContent = pair[1];
      menu.appendChild(option);
    });
  menu.value = sceneState.groupAt === null ? '' : String(sceneState.groupAt);
}

/**
 * The panel under the viewer: what the pinned chart is about, the slider that ties the
 * picture to it, and a count of what the picture shows. Built once per load - the
 * sliders keep their grip while the scene repaints behind them.
 */
function sceneBuildExplain(ctx) {
  stopWedge();
  ctx.explainEl.replaceChildren();
  ctx.readoutEl = null;
  ctx.stripEl = null;
  ctx.groupMenuEl = null;
  ctx.groupNoteEl = null;
  // Nothing pinned: the status line above the viewer says what it is showing, so there is
  // no box here repeating it.
  if (!ctx.explain) return;
  var body = document.createElement('p');
  body.className = 'explain-body';
  body.innerHTML = ctx.explain.text;
  var scope = document.createElement('p');
  scope.className = 'explain-scope';
  var pooled = scopedObjectNames().length;
  scope.textContent = 'Drawn for ' + ctx.current.id + ' alone' + (pooled > 1
    ? '; the chart pools ' + pooled + ' ' + noun(true) + '.' : '.');
  // What to touch and what it says come first, under the picture; the words explaining the
  // picture follow, since they are read once and the slider is used again and again.
  if (ctx.explain.kind !== 'polarity') sceneExplainLegend(ctx);
  if (ctx.explain.kind === 'polarity' && ctx.loaded && ctx.loaded.frame) scenePolarityExplain(ctx);
  if (ctx.explain.kind === 'group' && ctx.explain.aspect !== 'share') sceneGroupRail(ctx);
  // A chart of one measurement is explained by the status line above the viewer and the key
  // under it, so it gets no slider, count or caption of its own.
  if (ctx.explain.kind !== 'structure') return;
  ctx.readoutEl = document.createElement('div');
  ctx.readoutEl.className = 'explain-readout';
  ctx.explainEl.append(ctx.readoutEl, body, scope);
  sceneWriteExplain(ctx);
}
