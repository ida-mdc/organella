// ── the geometry of the object on show: what its file holds, read and kept ───────────────────────────
//
// What is read is kept in `_geomCache` (scene-controls.js), so a different colouring or a pinned chart redraws
// without reading again; what a render draws is a thin copy of it.

/**
 * What is in this object's geometry file, and how big: the cheap query. One structure can
 * contribute both row kinds (a whole-structure mask and a mesh per instance), so counts
 * are folded into one entry per name, which is what the reader toggles.
 */
async function sceneReadSummary(ctx) {
  // Keyed on the file: another object, or geometry added since, starts the cache over.
  var key = sourceOf([ctx.current]);
  if (scene.cache.key !== key) scene.cache = { key: key, summary: null, byEntity: new Map() };
  if (scene.cache.summary) return scene.cache.summary;
  var rows = await queryRows(sceneSummarySql(sourceOf([ctx.current])));
  var gaps = await queryRows(sceneGapSql(sourceOf([ctx.current])));
  var byName = new Map();
  rows.forEach(function(row) {
    var name = String(row.name);
    var entry = byName.get(name) || { name: name, instances: 0, masks: 0, faces: 0 };
    if (row.row_type === 'file') entry.masks += Number(row.n);
    else entry.instances += Number(row.n);
    entry.faces += Number(row.faces || 0);
    byName.set(name, entry);
  });
  scene.cache.summary = { entities: [...byName.values()],
                         widestGap: numOrNull((gaps[0] || {}).widest) };
  return scene.cache.summary;
}

/** Read the structures not yet in the cache for this object, decoded, with the metrics the file carries. False if a newer
 *  render took over while it was reading. */
async function sceneReadMissing(ctx, summary, missing, metricCols) {
  var source = sourceOf([ctx.current]);
  if (ctx.current.hasLevels === undefined) ctx.current.hasLevels = await geometryHasColumn(ctx.current.path, 'multires');
  var rows = await queryRows(sceneGeometrySql(source, missing, metricCols, ctx.current.hasLevels));
  if (!ctx.isLatest()) return false;
  // Every instance of every structure that is switched on, so nothing is silently
  // missing; what gives instead is how finely each one is tessellated.
  setSurfaceDetail(summary.entities
    .filter(function(e){ return scene.state.entities.has(e.name); })
    .reduce(function(n, e){ return n + e.instances + e.masks; }, 0) || rows.length);
  missing.forEach(function(name){ scene.cache.byEntity.set(name, { instances: [], masks: [] }); });
  rows.forEach(function(row) {
    var drawable = decodeDrawable(row);
    if (!drawable) return;
    var vals = {};
    metricCols.forEach(function(col){ vals[col] = numOrNull(row[col]); });
    var entry = scene.cache.byEntity.get(String(row.entity));
    (row.row_type === 'file' ? entry.masks : entry.instances).push({
      entity: String(row.entity),
      label: row.label === null || row.label === undefined ? null : String(row.label),
      vals: vals,
      polar: { dist: numOrNull(row.polar_dist_um) || 0,
               n: [numOrNull(row.polar_nx) || 0, numOrNull(row.polar_ny) || 0,
                   numOrNull(row.polar_nz) || 0] },
      geometry: drawable.geometry,
      flat: drawable.flat,
      levels: levelsOf(row.multires),
      kind: String(row.surface_kind || 'mesh')
    });
  });
  return true;
}

/** Where the centre is among the meshes, for the arrows a polarity chart is explained by; null for any other chart. */
function scenePolarFrame(ctx, instances, masks) {
  if (!(ctx.explain && ctx.explain.kind === 'polarity')) return null;
  var frame;
  var whole = ctx.explain.aspect === 'map' || ctx.explain.aspect === 'cellmap';
  var subjectsHere = whole ? polarSubjects(ctx.explain.ref) : [ctx.explain.structure];
  frame = polarityFrame(instances.concat(masks), ctx.current.id, ctx.explain.ref,
                        subjectsHere[0] || ctx.explain.structure, ctx.explain.radius,
                        subjectsHere.slice(1));
  // The wedge to begin on is the fullest: the tallest bar of the chart it explains.
  if (frame && scene.state.wedge === null) {
    var counts = new Array(POLAR_ANGLE_BINS).fill(0);
    frame.units.forEach(function(u){ counts[polarBinOf(u.angle)]++; });
    scene.state.wedge = counts.indexOf(Math.max.apply(null, counts));
  }
  return frame;
}

/** What is drawn for the object on show: the instances and masks of the structures switched on, with the contact edges and the
 *  polarity frame a chart needs. Null if a newer render took over while it was reading. */
async function sceneReadGeometry(ctx, summary) {
  var wanted = summary.entities
    .filter(function(e){ return scene.state.entities.has(e.name); })
    .map(function(e){ return e.name; });
  if (!wanted.length) return { instances: [], masks: [], edges: [] };

  // Every metric the file carries, not only the one on screen: what is read is kept, and a
  // different colouring should not mean reading it again.
  var metricCols = [...new Set(geometryMetrics().concat(
    ['polar_dist_um', 'polar_nx', 'polar_ny', 'polar_nz']))]
    .filter(function(col){ return ctx.fromReport.indexOf(col) < 0; });
  // A report-only metric is joined on by structure and label instead of selected. A chart
  // being explained always is: it plots a column of the report's own rows, which the
  // geometry file may not carry, and the join works for any of them.
  var joined = ctx.explain ? null : ctx.fromReport.indexOf(scene.state.metric) >= 0
    ? reportMetricValues(ctx.current.id, scene.state.metric) : null;
  var explained = ctx.explain ? explainValueCols(ctx.explain)
    .map(function(col){ return reportMetricValues(ctx.current.id, col); }) : null;

  // Only the structures not already read for this object.
  var missing = wanted.filter(function(name){ return !scene.cache.byEntity.has(name); });
  if (missing.length && !(await sceneReadMissing(ctx, summary, missing, metricCols))) return null;

  // What is drawn is a thin copy of what was read: the surfaces are shared, while the
  // value that colours an item and the marks a slider puts on it belong to this render.
  var instances = [], masks = [];
  var copy = function(read) {
    var key = read.entity + '|' + (read.label === null ? '' : read.label);
    var value = explained ? explainedValue(explained, key)
      : joined ? (key in joined ? joined[key] : null)
      : (read.vals[scene.state.metric] === undefined ? null : read.vals[scene.state.metric]);
    return { entity: read.entity, label: read.label, metric: value, polar: read.polar,
             // One value per column the chart reads, for a chart that reads several (a group's
             // closest approach to each of two structures).
             vals: explained ? explained.map(function(m){ return key in m ? m[key] : null; }) : null,
             geometry: read.geometry, flat: read.flat, kind: read.kind, levels: read.levels };
  };
  wanted.forEach(function(name) {
    var read = scene.cache.byEntity.get(name);
    if (!read) return;
    read.instances.forEach(function(item){ instances.push(copy(item)); });
    read.masks.forEach(function(item){ masks.push(copy(item)); });
  });

  var edges = await sceneReadEdges(ctx);
  // Where the centre is among the meshes, for the arrows a polarity chart is explained by.
  var frame = scenePolarFrame(ctx, instances, masks);
  return { instances: instances, masks: masks, edges: edges, frame: frame };
}

async function sceneReadEdges(ctx) {
  if (scene.state.colourBy !== 'group' || scene.state.gap === null) return [];
  return (await queryRows(sceneEdgesSql(sourceOf([ctx.current]), scene.state.gap)))
    .map(function(e){
      return { a: instanceKey({ entity: e.ea, label: e.la }), b: instanceKey({ entity: e.eb, label: e.lb }) };
    });
}
