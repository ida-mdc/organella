// renderScene draws the viewer; `ctx` is built in sceneBegin and handed to every piece (page elements, object on show, loaded geometry, pinned chart).
// What outlives a render is in scene-controls.js: the stage, the geometry cache and `sceneState`.
// Pieces: scene-data.js reads, scene-paint.js paints, explain-panel.js is the panel under the viewer, chart-marks.js marks the pinned chart.

/** Show a chart's subject in the viewer, or, given the spec already showing, let it go (see `pinSpec`). */
function pinToViewer(spec, index) {
  if (!hasGeometry()) return;
  setViewerHidden(false);
  var redraw = pinSpec(spec, index);
  markPinned();
  if (!redraw) return;
  stopWedge();
  renderScene();
}

/** Show a structure connected or not to another in the viewer, at the gap it was last set to (a tenth of the recorded range to begin with). */
function showConnected(entity, target) {
  var spec = connectedSpec(entity, distColumnsFor(target).min);
  if (scene.state.connectGaps[entity] == null) scene.state.connectGaps[entity] = connectTop(entity, target) * 0.1;
  if (scene.state.explain && explainKey(scene.state.explain) === explainKey(spec)) return renderScene();
  scene.state.explain = null;
  pinToViewer(spec);
}

/** Called when the viewer docks beside the charts or leaves; the page redraws what depends on that. */
var dockChangeListeners = [];

/** The line above the viewer: what it shows and how to change that. */
function renderDockStatus() {
  var host = document.getElementById('dock-status');
  if (!host || !host.replaceChildren) return;
  host.replaceChildren();
  // Without geometry the section says how to get some.
  if (!hasGeometry()) return;
  var add = function(tag, className, html) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (html !== undefined) el.innerHTML = html;
    host.appendChild(el);
    return el;
  };
  var button = function(text, primary, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = primary ? 'primary' : '';
    b.textContent = text;
    b.addEventListener('click', onClick);
    host.appendChild(b);
  };
  var spec = scene.state.explain;
  if (spec) {
    add('span', 'dot pinned');
    add('span', '', '<b>Explaining</b> ' + escHtml(spec.title));
    add('span', 'grow');
    button('Go to the chart', false, function() {
      var cell = document.querySelector('.chart-cell.pinned');
      if (cell) cell.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    button('Unpin', true, function(){ pinToViewer(spec); });
  }
}

/** Draw the viewer for the object on show and the chart pinned, if any. Called whenever the page redraws, and by a pin. */
async function renderScene() {
  saveUrlState();
  var ctx = sceneBegin();
  if (!sceneChooseObject(ctx)) return;
  sceneAcquireStage(ctx);
  // The structure a chart is about is drawn solid; the other loaded ones are drawn faint to measure against.
  var explain = ctx.explain;
  ctx.subject = explain ? (explain.kind === 'polarity' ? explain.structure : explain.entity) : null;
  ctx.shown = explain ? explainShown(explain) : null;
  scene.ctx = ctx;
  await sceneDraw(ctx, true);
}

/** Clear the section for a new render, and return its context. */
function sceneBegin() {
  var ctx = {
    controls: document.getElementById('scene-controls'),
    holderWrap: document.getElementById('scene-holder'),
    noteEl: document.getElementById('scene-note'),
    explainEl: document.getElementById('scene-explain'),
    rampHost: document.getElementById('scene-scale'),
    explain: scene.state.explain,
    loaded: null,        // what was read for the object on show
    readoutEl: null,     // the readout under the explanation; a slider rewrites it
    stripEl: null,
    groupView: null,     // the groups on show, set by the painting for the group menu
    groupNoteEl: null,   // what the chart's number is for the group picked
    groupMenuEl: null,   // the menu choosing the group to highlight, set by sceneBuildExplain
    gapAsked: 0          // only the latest gap is drawn: dragging the slider asks faster than contacts are read
  };
  ctx.controls.replaceChildren();
  ctx.holderWrap.replaceChildren();
  ctx.explainEl.replaceChildren();
  ctx.noteEl.textContent = '';
  sceneDockLayout();
  renderDockStatus();
  var dockEl = document.getElementById('s-3d');
  if (dockEl) dockEl.classList.toggle('explaining', !!ctx.explain);
  syncDock();
  // Two renders can overlap; the older must not paint over the newer.
  var run = ++scene.run;
  ctx.isLatest = function() { return run === scene.run; };
  // After a paint the group menu and the readout follow the colours.
  ctx.onPainted = function() { sceneFillGroupMenu(ctx); sceneWriteExplain(ctx); };
  return ctx;
}

/** With geometry the viewer is its own column beside the charts; without it this section says how to get some. */
function sceneDockLayout() {
  var mainEl = document.getElementById('main-content');
  var wasDocked = mainEl.classList.contains('docked');
  mainEl.classList.toggle('docked', hasGeometry());
  var toggle = document.getElementById('viewer-toggle');
  if (toggle) {
    toggle.classList.toggle('d-none', !hasGeometry());
    toggle.onclick = function(){ setViewerHidden(!mainEl.classList.contains('viewer-hidden')); };
  }
  if (wasDocked !== hasGeometry()) dockChangeListeners.forEach(function(listen) { listen(); });
  // Charts drawn before the viewer took width would run on under the card.
  if (wasDocked !== hasGeometry()) resizeCharts();
  // The header stays up, so what sticks under it needs its real height (also when its controls wrap).
  var topbarEl = document.getElementById('topbar');
  if (topbarEl) document.documentElement.style.setProperty('--topbar-h', topbarEl.offsetHeight + 'px');
}

/** Every chart takes the width it now has, after the viewer column came or went. */
function resizeCharts() {
  if (!window.Plotly) return;
  requestAnimationFrame(function() {
    document.querySelectorAll('.js-plotly-plot').forEach(function(plot) {
      try { Plotly.Plots.resize(plot); } catch (e) { /* not on screen */ }
    });
  });
}

/** Hide the viewer column, so the charts take the page's width, or show it again. Pinning a chart or pressing a cell shows it. */
function setViewerHidden(hidden) {
  var mainEl = document.getElementById('main-content');
  if (mainEl.classList.contains('viewer-hidden') === hidden) return;
  mainEl.classList.toggle('viewer-hidden', hidden);
  var toggle = document.getElementById('viewer-toggle');
  if (toggle) {
    toggle.classList.toggle('active', !hidden);
    toggle.setAttribute('aria-pressed', String(!hidden));
  }
  resizeCharts();
}

/** Pick the object on show, and the metrics it can be coloured by. False when the filter leaves none. */
function sceneChooseObject(ctx) {
  // Only the objects the filter leaves.
  ctx.objects = filteredGeometry();
  if (!ctx.objects.length) {
    geometryHint(ctx.holderWrap, 'the ' + noun() + ' is drawn here');
    return false;
  }
  ctx.current = ctx.objects.find(function(o){ return o.id === scene.state.objectId; }) || ctx.objects[0];
  scene.state.objectId = ctx.current.id;
  // What the geometry file has, and what only the report has.
  ctx.fromReport = reportOnlyMetrics(ctx.current.id);
  ctx.metrics = geometryMetrics().concat(ctx.fromReport);
  if (!scene.state.metric || ctx.metrics.indexOf(scene.state.metric) < 0) scene.state.metric = ctx.metrics[0];
  return true;
}

/** Put the one stage canvas in the section. */
function sceneAcquireStage(ctx) {
  // The same canvas every time: a browser drops the oldest WebGL context after a handful.
  var stageParts = scene.holder;
  if (stageParts) {
    ctx.holderWrap.replaceChildren(stageParts.holder);
    stageParts.holder.querySelectorAll('.stage-busy').forEach(function(el){ el.remove(); });
    stageParts.holder.style.display = '';
  } else {
    stageParts = scene.holder = stageCanvas(ctx.holderWrap, 430);
  }
  ctx.holder = stageParts.holder;
  ctx.canvas = stageParts.canvas;
  // Filled by the painting, which knows the scale's ends from the instances on screen.
  ctx.rampHost.replaceChildren();
}

/** The chart's slider moved the contact gap: read the contacts for it and repaint. */
async function sceneSetGap(ctx, gap) {
  var mine = ++ctx.gapAsked;
  if (!ctx.loaded || !ctx.explain || ctx.explain.kind !== 'group') return;
  scene.state.gap = gap;
  var track = ctx.explainEl.querySelector('input[type=range]');
  if (track) {
    track.value = gap;
    track.dispatchEvent(new Event('input'));
  }
  var edges = await sceneReadEdges(ctx);
  if (mine !== ctx.gapAsked) return;
  ctx.loaded.edges = edges;
  scenePaint(ctx);
}

/** Read what the object on show needs and draw it, with the controls and the explanation. `refit` false keeps the camera where it is. */
async function sceneDraw(ctx, refit) {
  var done = busy(ctx.holder, scene.cache.summary ? 'Drawing…' : 'Reading geometry…');
  try {
    var summary = await sceneReadSummary(ctx);
    if (!ctx.isLatest()) return;
    if (scene.state.entities === null) {
      // Every structure the report holds is on to begin with.
      scene.state.entities = new Set(summary.entities.map(function(e){ return e.name; }));
    }
    if (scene.state.maxGap === null) {
      scene.state.maxGap = summary.widestGap;
      scene.state.gap = summary.widestGap === null ? null : summary.widestGap * 0.25;
    }
    // A chart of contact groups has its own gap; the viewer takes it from there.
    if (ctx.explain && ctx.explain.kind === 'group' && contactGapUm() !== null) {
      scene.state.gap = contactGapUm();
    }
    var read = await sceneReadGeometry(ctx, summary);
    if (!read || !ctx.isLatest()) return;
    ctx.loaded = read;
    if (!scene.stage) {
      scene.stage = makeStage(await loadThree(), ctx.canvas);
      new ResizeObserver(function() {
        if (scene.stage) scene.stage.resize(ctx.holder.clientWidth, ctx.holder.clientHeight);
      }).observe(ctx.holder);
    }
    scene.stage.setPlanar(report.planar);
    scenePaint(ctx);
    scene.stage.resize(ctx.holder.clientWidth, ctx.holder.clientHeight);
    // Framed once per object: pinning a chart must not undo the reader's camera.
    if (refit !== false && scene.framedFor !== ctx.current.id) {
      scene.stage.fit();
      scene.framedFor = ctx.current.id;
    }

    sceneBuildControls(ctx, summary);
    sceneBuildExplain(ctx);
    syncRoseMarkers();
    syncMapMarkers();
    // No geometry for this structure: say so.
    if (ctx.explain && !ctx.loaded.instances.concat(ctx.loaded.masks).some(function(i){ return i.entity === ctx.subject; })) {
      ctx.noteEl.textContent = 'No geometry for ' + ctx.subject + ' in this ' + noun() + '.';
    }
  } catch (error) {
    ctx.holder.style.display = 'none';
    ctx.noteEl.textContent = 'Could not read the geometry: ' + (error && error.message ? error.message : String(error));
  } finally {
    done();
  }
}

/** The controls above the viewer: which object, its group, and, when no chart is pinned, how to colour it. */
function sceneBuildControls(ctx, summary) {
  ctx.controls.replaceChildren();
  sceneObjectControls(ctx);
  // Turning a flat picture round is not what a 2D image needs.
  if (!report.planar) ctx.controls.appendChild(sceneRotateButton());
  var connectable = connectChoices();
  ctx.controls.appendChild(sceneColourSelector(ctx, summary, connectable));
  // Which structure is connected to which, and within what distance, is set beside the chart it is about; the readout under the viewer says what it is now.
  if (scene.state.colourBy === 'metric') sceneMetricControls(ctx);
  if (scene.state.colourBy === 'group' && scene.state.maxGap) {
    ctx.controls.appendChild(slider('Gap ≤', {
      min: 0, max: scene.state.maxGap, step: scene.state.maxGap / 100, value: scene.state.gap,
      format: function(v){ return v.toFixed(3) + ' ' + U.len; }
    }, function(value) {
      scene.state.gap = value;
      sceneDraw(ctx, false);
    }));
  }
  // Exploding needs each instance's direction, which is in the geometry file.
  if (!report.planar && ctx.loaded && (ctx.loaded.masks.filter(function(m){ return !m.flat; }).length > 1
      || ctx.loaded.instances.some(function(item){ return item.polar.dist > 0; }))) {
    ctx.controls.appendChild(slider('Explode', {
      min: 0, max: 2, step: 0.1, value: scene.state.explode,
      format: function(v){ return v.toFixed(1) + '×'; }
    }, function(value) {
      scene.state.explode = value;
      scenePaint(ctx);
      if (scene.stage) scene.stage.fit();
    }));
  }
  ctx.controls.appendChild(sceneStructureChips(ctx, summary));
}

/** Which object is on show: previous and next buttons and a picker when there is more than one, and the group it belongs to, in the colour the charts give that group. */
function sceneObjectControls(ctx) {
  if (ctx.objects.length > 1) {
    // In the order the report lists them (by id), with nothing added to the name: a cell is found by its name, and the cells plot is where size is read.
    var ordered = ctx.objects.slice();
    var shortOf = new Map(ordered.map(function(o) {
      return [o.id, o.id.length > 34 ? '…' + o.id.slice(-32) : o.id];
    }));
    var show = function(value) {
      scene.state.objectId = value;
      scene.state.entities = ctx.explain ? new Set(explainEntities(ctx.explain)) : null;
      scene.state.maxGap = null;
      renderScene();
    };
    var at = ordered.findIndex(function(o){ return o.id === ctx.current.id; });
    var step = function(label, to, title) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'cell-step'; b.textContent = label; b.title = title;
      b.addEventListener('click', function(){ show(ordered[(at + to + ordered.length) % ordered.length].id); });
      return b;
    };
    ctx.controls.appendChild(step('‹', -1, 'The previous ' + noun()));
    ctx.controls.appendChild(selector(Noun(), ordered.map(function(o){ return o.id; }), ctx.current.id, show, shortOf));
    ctx.controls.appendChild(step('›', 1, 'The next ' + noun()));
  }
  var currentRow = report.objects.find(function(o){ return String(o.object_id) === String(ctx.current.id); });
  if (currentRow && currentRow.group_id) {
    var badge = document.createElement('span');
    badge.className = 'cell-group';
    badge.innerHTML = dotHtml(groupColor(currentRow.group_id)) + escHtml(currentRow.group_id);
    ctx.controls.appendChild(badge);
  }
}

/** The options are always here. A chart's "Show in 3D" has only set them (and the explanation under the viewer says what it set);
 *  changing one that the chart chose lets the chart go, and what is on screen is the reader's from then on. */
function sceneChanged(afterwards) {
  var wasPinned = !!scene.state.explain;
  if (wasPinned) { scene.state.explain = null; scene.state.pinnedIndex = 0; markPinned(); }
  if (wasPinned) renderScene(); else afterwards();
}

/** "Colour by": structure, a metric, contact group, or, where a structure has distances, connected or not. */
function sceneColourSelector(ctx, summary, connectable) {
  var connectables = Object.keys(connectable);
  var colourings = ['entity', 'metric'];
  if (summary.widestGap !== null) colourings.push('group');
  if (connectables.length) colourings.push('connected');
  return selector('Colour by', colourings, scene.state.colourBy, function(value) {
    if (value === 'connected') {
      var entity = ctx.explain && connectable[ctx.explain.entity] ? ctx.explain.entity : connectables[0];
      var target = ctx.explain && ctx.explain.connected && connectable[entity].indexOf(targetOfColumn(ctx.explain.metric)) >= 0
        ? targetOfColumn(ctx.explain.metric) : connectable[entity][0];
      scene.state.explain = null;
      showConnected(entity, target);
      return;
    }
    scene.state.colourBy = value;
    sceneChanged(function() {
      sceneBuildControls(ctx, summary);
      if (value === 'group') sceneDraw(ctx, false);
      else scenePaint(ctx);
    });
  }, new Map([['entity', 'structure'], ['metric', 'a metric'], ['group', 'contact group'], ['connected', 'connected or not']]));
}

/** With "a metric" on: which one, and the colour map it is shown in. */
function sceneMetricControls(ctx) {
  var metrics = ctx.metrics.indexOf(scene.state.metric) < 0 ? ctx.metrics.concat([scene.state.metric]) : ctx.metrics;
  ctx.controls.appendChild(selector('Metric', metrics, scene.state.metric, function(value) {
    scene.state.metric = value;
    sceneChanged(function(){ sceneDraw(ctx, false); });
  }, new Map(metrics.map(function(m){ return [m, labelFor(m)]; }))));
  ctx.controls.appendChild(selector('Colours', Array.from(COLOURMAP_LABELS.keys()), scene.state.colormap, function(value) {
    scene.state.colormap = value;
    scenePaint(ctx);
  }, COLOURMAP_LABELS));
}

/** Whether a structure's instances are drawn in its own colour: not where a metric, contact groups or a polarity wedge colour them, which
 *  with a chart pinned is only the chart's own structure. */
function drawnInOwnColour(ctx, name) {
  var subject = !ctx.explain || name === ctx.subject;
  if (scene.state.colourBy === 'metric' || scene.state.colourBy === 'connected' || scene.state.colourBy === 'group') return !subject;
  return !(ctx.explain && ctx.explain.kind === 'polarity' && ctx.explain.aspect === 'angle' && name === ctx.subject);
}

/** One chip per structure: whether it is drawn. */
function sceneStructureChips(ctx, summary) {
  var chips = document.createElement('div');
  chips.className = 'scene-structures';
  summary.entities.forEach(function(entity) {
    var label = document.createElement('label');
    label.title = [
      entity.instances
        ? fmtCount(entity.instances)
          + (entity.instances === 1 ? ' instance' : ' instances') : '',
      entity.masks ? 'whole-structure mask' : ''
    ].filter(Boolean).join(', ');
    var box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = scene.state.entities.has(entity.name);
    box.addEventListener('change', function() {
      if (box.checked) scene.state.entities.add(entity.name);
      else scene.state.entities.delete(entity.name);
      sceneDraw(ctx, false);
    });
    label.className = 'scene-chip';
    label.append(box);
    // The structure's own colour, only where it is drawn in it (see sceneColouring).
    if (drawnInOwnColour(ctx, entity.name)) {
      var swatch = document.createElement('span');
      swatch.className = 'dot';
      swatch.style.background = litEntColour(entity.name);
      label.append(swatch);
    }
    label.append(entity.name);
    chips.appendChild(label);
  });
  return chips;
}

/** The Rotate button: the cell turns while it is pressed in, and the reader's hand on the cell only pauses it. */
function sceneRotateButton() {
  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-sm scene-rotate';
  var show = function() {
    button.setAttribute('aria-pressed', scene.state.spin ? 'true' : 'false');
    button.textContent = 'Rotate';
    button.title = scene.state.spin ? 'Stop turning the cell' : 'Turn the cell slowly';
  };
  show();
  button.addEventListener('click', function() {
    scene.state.spin = !scene.state.spin;
    if (scene.stage) scene.stage.spin(scene.state.spin);
    show();
  });
  return button;
}

// The 3D section: the viewer docked beside the charts, drawn by renderScene above.
registerSection({ id: '3d', order: 2, usesGeometry: true, render: renderScene });
