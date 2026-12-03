// Which chart the viewer explains, and what the charts show of the viewer. State and marks only; dock.js redraws, pin.js has the button.

/** Mark the chart cells whose spec is the one the viewer is showing. */
function markPinned() {
  var current = scene.state.explain ? explainKey(scene.state.explain) : null;
  // Charts of one view are told apart by where they are.
  var seen = {};
  document.querySelectorAll('.pin-3d').forEach(function(button) {
    var key = button.dataset.explain;
    seen[key] = seen[key] === undefined ? 0 : seen[key] + 1;
    button.parentNode.classList.toggle('pinned',
      current !== null && key === current && seen[key] === (scene.state.pinnedIndex || 0));
  });
  syncRoseMarkers();
  syncMapMarkers();
}

/** Which of the charts with this button's spec it is, in page order. */
function pinIndexOf(button) {
  var same = [].filter.call(document.querySelectorAll('.pin-3d'), function(other) {
    return other.dataset.explain === button.dataset.explain;
  });
  return same.indexOf(button);
}

/**
 * Record in the scene state which chart the viewer explains. A `spec` already showing, or none, lets the chart go.
 * Returns false when only the chart changed (same view, another chart of it): nothing to redraw.
 * The object on screen stays if it has the structure, else the viewer moves to one that does.
 */
function pinSpec(spec, index) {
  var sameView = spec && scene.state.explain && explainKey(scene.state.explain) === explainKey(spec);
  if (sameView && index !== undefined && index !== (scene.state.pinnedIndex || 0)) {
    scene.state.pinnedIndex = index;
    return false;
  }
  scene.state.focus = null;    // another chart, or none: a picked instance belonged to the last one
  scene.state.threshold = null;
  scene.state.wedge = null;
  scene.state.t = 0;
  if (!spec || sameView) {
    scene.state.explain = null;
    scene.state.entities = null;
    scene.state.colourBy = 'entity';
    return true;
  }
  scene.state.explain = spec;
  scene.state.pinnedIndex = index || 0;
  scene.dock.tab = 'scene';
  scene.state.entities = new Set(explainEntities(spec));
  scene.state.groupAt = null;
  scene.state.explode = 0;
  // A chart's button only sets the viewer's options: which structures, what colours them, by which metric.
  scene.state.colourBy = spec.kind === 'group' ? 'group'
    : spec.connected ? 'connected'
    : (spec.kind === 'metric' || spec.kind === 'distance' || spec.kind === 'both')
      ? 'metric' : 'entity';
  var shownMetric = spec.metrics ? spec.metrics[0] : spec.metric;
  if (shownMetric && spec.kind !== 'group') scene.state.metric = shownMetric;
  var subject = spec.kind === 'polarity' ? spec.structure : spec.entity;
  var wanted = spec.objectId || scene.state.objectId;
  var here = report.geometry.filter(function(o){ return objectHasStructure(o.id, subject); });
  var keep = here.find(function(o){ return String(o.id) === String(wanted); }) || here[0];
  if (keep) scene.state.objectId = keep.id;
  scene.state.maxGap = null;
  return true;
}

/** The contacts slider's gap in µm, or null before there is a slider. The viewer forms its groups at the same gap. */
function contactGapUm() {
  var slider = document.getElementById('ct-thr');
  return slider ? +slider.value : null;
}

/** Keep one named trace on a chart in step with the viewer: add it, restyle it, or remove it when `trace` is null. Overlay traces are named with a leading `__`. */
function upsertOverlayTrace(plot, name, trace) {
  if (!plot.data || !window.Plotly) return;
  var at = plot.data.findIndex(function(t){ return t.name === name; });
  if (!trace) {
    if (at >= 0) Plotly.deleteTraces(plot, at);
  } else if (at >= 0) {
    Plotly.restyle(plot, trace.update, [at]);
  } else {
    Plotly.addTraces(plot, Object.assign({ name: name, showlegend: false, hoverinfo: 'skip' }, trace.add));
  }
}

/** The pinned chart's own plot (a chart pinned to the viewer is the one whose cell is marked `pinned`). */
function isPinnedPlot(plot) {
  return plot.parentNode.classList.contains('pinned');
}

/** The cell the viewer shows, ringed on the group plot it belongs to. */
function syncMapMarkers() {
  var spec = scene.state.explain;
  document.querySelectorAll('[data-map]').forEach(function(plot) {
    var mine = spec && spec.kind === 'polarity' && spec.aspect === 'map' && isPinnedPlot(plot)
      ? (plot._cells || {})[String(scene.state.objectId)] : null;
    if (!mine || !mine.length) return upsertOverlayTrace(plot, '__cell', null);
    var r = mine.map(function(q){ return q.r; }), theta = mine.map(function(q){ return q.theta; });
    upsertOverlayTrace(plot, '__cell', { update: { r: [r], theta: [theta] },
      add: { type: 'scatterpolar', mode: 'markers', r: r, theta: theta,
             marker: { symbol: 'circle-open', size: 22, color: CS.ink, line: { color: CS.ink, width: 2.2 } } } });
  });
}

/** The wedge being explained, marked on the polarity rose as a shaded sector. Only the pinned chart's. */
function syncRoseMarkers() {
  var spec = scene.state.explain;
  document.querySelectorAll('[data-rose]').forEach(function(plot) {
    var live = spec && spec.kind === 'polarity' && spec.aspect === 'angle'
      && isPinnedPlot(plot) && scene.state.wedge !== null;
    if (!live) return upsertOverlayTrace(plot, '__wedge', null);
    var width = 180 / POLAR_ANGLE_BINS, centre = (scene.state.wedge + 0.5) * width;
    upsertOverlayTrace(plot, '__wedge', { update: { theta: [[centre]] },
      add: { type: 'barpolar', r: [1.02], theta: [centre], width: [width],
             marker: { color: withAlpha(CS.accent, 0.14), line: { color: CS.accent, width: 1.5 } } } });
  });
}
