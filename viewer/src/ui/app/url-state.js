// The page address carries what the reader has set, next to `data` and `geometry`, so a link opens the same view:
//   group (group plots by), only, plot, significance=0, structure (on the Structures page),
//   cell, colour, metric, show (drawn structures), explode, gap (structure:µm, connected or not), focus (structure:label), chart (the chart shown in 3D) and chartAt.

var URL_KEYS = ['group', 'only', 'minsize', 'plot', 'significance', 'structure', 'cell', 'colour', 'metric', 'show', 'explode', 'gap', 'focus', 'chart', 'chartAt'];
var urlWrite = 0;
var urlSceneDone = false;
// The address as the report was opened with it: the viewer's part is applied once its geometry has arrived, and the address is rewritten before that.
function urlSceneReset() { urlSceneDone = false; }
var urlStart = null;

function writeUrlState() {
  urlWrite = 0;
  if (!report.objects.length || document.getElementById('main-content').classList.contains('d-none')) return;
  var p = new URLSearchParams(window.location.search);
  URL_KEYS.forEach(function(k){ p.delete(k); });
  var set = function(k, v){ if (v !== null && v !== undefined && v !== '') p.set(k, String(v)); };
  if (view.groupBy !== defaultGroupBy()) set('group', view.groupBy);
  set('only', view.only);
  if (view.minSize > 0) set('minsize', view.minSize);
  if (view.plotStyle !== 'distribution') set('plot', view.plotStyle);
  if (!view.significance) set('significance', 0);
  set('structure', view.statsEntity);
  if (hasGeometry()) {
    var st = scene.state;
    set('cell', st.objectId);
    if (st.colourBy !== 'entity' && !st.explain) set('colour', st.colourBy);
    if (st.colourBy === 'metric' && !st.explain) set('metric', st.metric);
    if (st.entities && !st.explain) set('show', Array.from(st.entities).join(','));
    if (st.explode) set('explode', st.explode);
    if (st.focus && st.focus.object === st.objectId) set('focus', st.focus.entity + ':' + st.focus.label);
    if (st.explain) {
      set('chart', explainKey(st.explain));
      if (st.pinnedIndex) set('chartAt', st.pinnedIndex);
      if (st.explain.connected && st.connectGaps[st.explain.entity] != null) set('gap', st.explain.entity + ':' + +(+st.connectGaps[st.explain.entity]).toPrecision(4));
    }
  }
  var text = p.toString();
  history.replaceState(null, '', text ? '?' + text : window.location.pathname);
}

pageHooks.urlState = function() {
  if (!urlWrite) urlWrite = setTimeout(writeUrlState, 250);
};

/** The chart controls from the address, before the charts are drawn. */
function applyUrlView() {
  var p = urlStart = new URLSearchParams(window.location.search);
  var by = p.get('group'), groupBy = document.getElementById('plot-groupby');
  if (by && Array.from(groupBy.options).some(function(o){ return o.value === by; })) {
    view.groupBy = by;
    groupBy.value = by;
  }
  view.only = p.get('only') || '';
  var smallest = parseFloat(p.get('minsize'));
  if (hasInstanceSizes() && smallest > 0) { view.minSize = smallest; applyMinSize(); document.getElementById('flt-min-size').value = smallest; }
  fillFacetFilter();
  var style = p.get('plot');
  if (style === 'histogram' || style === 'distribution') { view.plotStyle = style; document.getElementById('plot-style').value = style; }
  if (p.get('significance') === '0') { view.significance = false; document.getElementById('show-significance').checked = false; }
  var ent = p.get('structure');
  // The chart shown in 3D is on its structure's page.
  if (p.get('chart')) ent = p.get('chart').split('|')[2] || ent;
  if (ent && report.ents.some(function(e){ return e.entity_name === ent; })) view.statsEntity = ent;
  // The connected-or-not distance is read by the chart that draws it.
  var gap = (p.get('gap') || '').split(':');
  if (gap.length === 2 && isFinite(+gap[1])) scene.state.connectGaps[gap[0]] = +gap[1];
  sayWhatIsTested();
}

/** The viewer's options from the address, once there is geometry to show. */
function applyUrlScene() {
  if (urlSceneDone || !hasGeometry()) return;
  urlSceneDone = true;
  var p = urlStart, st = scene.state;
  var cell = p.get('cell');
  if (cell && report.geometry.some(function(o){ return String(o.id) === cell; })) st.objectId = cell;
  var colour = p.get('colour');
  if (colour === 'metric' || colour === 'group') st.colourBy = colour;
  if (p.get('metric')) st.metric = p.get('metric');
  if (p.get('show')) st.entities = new Set(p.get('show').split(','));
  if (isFinite(+p.get('explode')) && p.get('explode')) st.explode = +p.get('explode');
  var focus = (p.get('focus') || '').split(':');
  if (focus.length === 2 && st.objectId) st.focus = { object: st.objectId, entity: focus[0], label: focus[1] };
}

/** The chart the address says is shown in 3D: its button is pressed once the charts are there. */
function pinFromUrl() {
  var p = urlStart, key = p.get('chart');
  if (!key || !hasGeometry() || scene.state.explain) return;
  var at = +(p.get('chartAt') || 0);
  var buttons = Array.from(document.querySelectorAll('.pin-3d')).filter(function(b){ return b.dataset.explain === key; });
  var button = buttons[at] || buttons[0];
  if (button) {
    var picked = scene.state.focus;     // pressing a chart lets go of a picked instance; the address's own pick stays
    button.click();
    scene.state.focus = picked;
    return;
  }
  // A connected-or-not view chosen in the viewer has no chart to press when the page is on another structure.
  var parts = key.split('|');
  if (parts[0] === 'distance' && parts[parts.length - 1] === 'connected') pinToViewer(connectedSpec(parts[2], parts[3]));
}
