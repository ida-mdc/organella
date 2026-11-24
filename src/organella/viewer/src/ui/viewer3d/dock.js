// ── the viewer docked beside the charts ───────────────────────────────────────────────────────────────
//
// renderScene draws it. Every piece of the scene takes the `ctx` of that one render:
//   the page elements it draws into,
//   the object on show,
//   the geometry loaded for it,
//   the chart being explained (null when none is pinned).
// What outlives a render is at module scope in scene-controls.js: the stage, the geometry cache and `sceneState`.
// The pieces are in scene-data.js (reading), scene-paint.js (painting), explain-panel.js (the panel under the viewer)
// and chart-marks.js (which chart is pinned). This file runs them in order and lays the dock out.

/** Show a chart's subject in the viewer, or - given the spec already showing - let it go (see `pinSpec`). */
function pinToViewer(spec, index) {
  if (!hasGeometry()) return;
  var redraw = pinSpec(spec, index);
  markPinned();
  if (!redraw) return;
  stopWedge();
  renderScene();
}

/** Called when the viewer docks beside the charts or leaves; the page redraws what depends on that. */
var dockChangeListeners = [];

/** The context of the scene on show, which the contacts slider reaches (see `syncViewerGap`). */

/** The line above the viewer: what it shows, why, and the way to change that. */
function renderDockStatus() {
  var host = document.getElementById('dock-status');
  if (!host || !host.replaceChildren) return;
  host.replaceChildren();
  // Nothing to follow or to explain in without geometry: the section says how to get some.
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
    button('Release', true, function(){ pinToViewer(spec); });
  } else {
    add('span', 'hint', 'Press <b>' + dimsWord() + '</b> on any chart to see what it measures on a ' + escHtml(noun()) + '.');
  }
}

/** Draw the viewer section for the object on show and the chart pinned (if any). Called whenever the page redraws, and by a pin. */
async function renderScene() {
  var ctx = sceneBegin();
  if (!sceneChooseObject(ctx)) return;
  sceneAcquireStage(ctx);
  // The structure a chart is about, and the ones drawn solid for it. The rest of what is
  // loaded is there to measure against and is drawn faint.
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
    loaded: null,        // what was read for the object on show, and is drawn
    readoutEl: null,     // the readout under the explanation, kept so a slider can rewrite it as it moves
    stripEl: null,
    groupView: null,    // the groups on show, set by the painting for the group menu to list
    groupNoteEl: null,  // what the chart's number is for the group picked
    groupMenuEl: null,  // the menu choosing the group to highlight, set by sceneBuildExplain
    gapAsked: 0          // only the latest gap is drawn: dragging the chart's slider asks faster than contacts can be read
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
  // Two renders can overlap - a second pin before the first has read anything - and the
  // older must not paint over the newer.
  var run = ++scene.run;
  ctx.isLatest = function() { return run === scene.run; };
  // What a finished paint tells the panel under the viewer: the group menu and the readout follow the colours.
  ctx.onPainted = function() { sceneFillGroupMenu(ctx); sceneWriteExplain(ctx); };
  return ctx;
}

/** With geometry the viewer is a column of its own, beside the charts (see the stylesheet); without it, this section is
 *  where the page says how to get some. */
function sceneDockLayout() {
  var mainEl = document.getElementById('main-content');
  var wasDocked = mainEl.classList.contains('docked');
  mainEl.classList.toggle('docked', hasGeometry());
  if (wasDocked !== hasGeometry()) dockChangeListeners.forEach(function(listen) { listen(); });
  // The charts were drawn at the width the page had, and the viewer takes some of it: a
  // chart only follows the window, so the ones already drawn would run on under the card.
  if (wasDocked !== hasGeometry() && window.Plotly) {
    requestAnimationFrame(function() {
      document.querySelectorAll('.js-plotly-plot').forEach(function(plot) {
        try { Plotly.Plots.resize(plot); } catch (e) { /* not on screen */ }
      });
    });
  }
  var topbarEl = document.getElementById('topbar');
  mainEl.style.setProperty('--topbar-h', (topbarEl ? topbarEl.offsetHeight : 0) + 'px');
}

/** Pick the object on show, and the metrics it can be coloured by. False when the filter leaves none. */
function sceneChooseObject(ctx) {
  // Only the objects the filter leaves, so "the object in 3D" is one the rest of the page
  // is also about.
  ctx.objects = filteredGeometry();
  if (!ctx.objects.length) {
    geometryHint(ctx.holderWrap, 'the ' + noun() + ' is drawn here');
    return false;
  }
  ctx.current = ctx.objects.find(function(o){ return o.id === scene.state.objectId; }) || ctx.objects[0];
  scene.state.objectId = ctx.current.id;
  // Both kinds: what the geometry file carries, and what only the report does.
  ctx.fromReport = reportOnlyMetrics(ctx.current.id);
  ctx.metrics = geometryMetrics().concat(ctx.fromReport);
  if (!scene.state.metric || ctx.metrics.indexOf(scene.state.metric) < 0) scene.state.metric = ctx.metrics[0];
  return true;
}

/** Put the one stage canvas in the section. */
function sceneAcquireStage(ctx) {
  // The same canvas every time: a new one would need a new WebGL context, and a browser
  // gives up the oldest of those after a handful.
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
  // Under the scene, filled by the painting - which is where the scale's ends are known,
  // since they come from the instances on screen and not from the whole report.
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

/**
 * Read what the object on show needs and draw it, with the controls and the explanation under it. `refit` false keeps the
 * camera where it is (see below); it is what a colour, a gap or a structure switched on asks for.
 */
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
    // A chart of contact groups has a gap of its own; the viewer takes it from there.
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
    // Framed once per object: pinning a chart changes what is drawn and how, not where the
    // reader was looking, and turning the camera back each time would undo their work.
    if (refit !== false && scene.framedFor !== ctx.current.id) {
      scene.stage.fit();
      scene.framedFor = ctx.current.id;
    }

    sceneBuildControls(ctx, summary);
    sceneBuildExplain(ctx);
    syncRoseMarkers();
    syncMapMarkers();
    // Said, not left as an empty box: the chart is about something this object has no
    // surface for - a structure written without geometry, say.
    if (ctx.explain && !ctx.loaded.instances.concat(ctx.loaded.masks).some(function(i){ return i.entity === ctx.subject; })) {
      ctx.noteEl.textContent = 'There is no geometry for ' + ctx.subject + ' in this ' + noun()
        + ', so there is nothing to draw it from.';
    }
  } catch (error) {
    ctx.holder.style.display = 'none';
    ctx.noteEl.textContent = 'Could not read the geometry: ' + (error && error.message ? error.message : String(error));
  } finally {
    done();
  }
}

/** The controls above the viewer: which object, the group it is in, and - when no chart is pinned - how to colour it. */
function sceneBuildControls(ctx, summary) {
  ctx.controls.replaceChildren();
  if (ctx.objects.length > 1) {
    var shortOf = new Map(ctx.objects.map(function(o) {
      return [o.id, o.id.length > 34 ? '…' + o.id.slice(-32) : o.id];
    }));
    ctx.controls.appendChild(selector(Noun(), ctx.objects.map(function(o){ return o.id; }),
      ctx.current.id, function(value) {
        scene.state.objectId = value;
        scene.state.entities = ctx.explain ? new Set(explainEntities(ctx.explain)) : null;
        scene.state.maxGap = null;
        renderScene();
      }, shortOf));
  }
  // Which group the cell on show belongs to, in the colour the charts give that group.
  var currentRow = report.objects.find(function(o){ return String(o.object_id) === String(ctx.current.id); });
  if (currentRow && currentRow.group_id) {
    var badge = document.createElement('span');
    badge.className = 'cell-group';
    badge.innerHTML = dotHtml(groupColor(currentRow.group_id)) + escHtml(currentRow.group_id);
    ctx.controls.appendChild(badge);
  }

  // A chart being explained has already said how things are coloured and which structures
  // matter, so the free ctx.controls would only contradict it.
  if (ctx.explain) return;
  var colourings = ['entity', 'metric'];
  if (summary.widestGap !== null) colourings.push('group');
  ctx.controls.appendChild(selector('Colour by', colourings, scene.state.colourBy, function(value) {
    scene.state.colourBy = value;
    sceneBuildControls(ctx, summary);
    if (value === 'group') sceneDraw(ctx, false);
    else scenePaint(ctx);
  }, new Map([['entity', 'structure'], ['metric', 'a metric'], ['group', 'contact group']])));

  if (scene.state.colourBy === 'metric') {
    ctx.controls.appendChild(selector('Metric', ctx.metrics, scene.state.metric, function(value) {
      scene.state.metric = value;
      sceneDraw(ctx, false);
    }, new Map(ctx.metrics.map(function(m){ return [m, labelFor(m)]; }))));
  }
  if (scene.state.colourBy === 'group' && scene.state.maxGap) {
    ctx.controls.appendChild(slider('Gap ≤', {
      min: 0, max: scene.state.maxGap, step: scene.state.maxGap / 100, value: scene.state.gap,
      format: function(v){ return v.toFixed(3) + ' µm'; }
    }, function(value) {
      scene.state.gap = value;
      sceneDraw(ctx, false);
    }));
  }

  // Exploding needs each instance's direction from the object centre, which rides in the
  // geometry file. Geometry written before that was carried has none, and a slider that
  // silently does nothing is worse than no slider.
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

  var chips = document.createElement('div');
  chips.style.cssText = 'display:flex;flex-wrap:wrap;gap:.5rem;align-items:center';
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
    var swatch = document.createElement('span');
    swatch.className = 'dot';
    swatch.style.background = litEntColour(entity.name);
    label.className = 'scene-chip';
    label.append(box, swatch, entity.name);
    chips.appendChild(label);
  });
  ctx.controls.appendChild(chips);
}
