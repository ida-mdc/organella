// Which columns of the instance table are worth asking about, and what the report holds in them.

/** Per-instance morphology metrics: no distances, no direction components. */
function nonDistMetricCols(rows) {
  var dists = distColSet();
  return report.cols.filter(function(c) {
    return !NEVER_A_METRIC.has(c) && !dists.has(c) && hasValue(rows, c);
  });
}

/** Closest-point distance per instance, one column per target. */
function distCols(rows) {
  return report.distTargets.map(function(t){ return distColumnsFor(t).min; })
    .filter(function(c){ return hasValue(rows, c); })
    .concat(hasValue(rows, 'distance_to_closest_same_type')
      ? ['distance_to_closest_same_type'] : []);
}

/** For trends: the mean over an instance's body where it was measured, else the closest point. */
function scatterDistCols(rows) {
  var out = [];
  report.distTargets.forEach(function(t) {
    var c = distColumnsFor(t);
    if (hasValue(rows, c.mean)) out.push(c.mean);
    else if (hasValue(rows, c.min)) out.push(c.min);
  });
  if (hasValue(rows, 'distance_to_closest_same_type')) out.push('distance_to_closest_same_type');
  return out;
}

/** Metrics the report has per instance that a geometry file does not: distances belong to a pair, so they are joined on by structure and label. */
function reportOnlyMetrics(objectId) {
  var rows = report.instances.filter(function(r) {
    return objectId == null || String(r.object_id) === String(objectId);
  });
  return distCols(rows).filter(function(col) {
    // The nearest of its own kind rides in the geometry file already.
    return col !== 'distance_to_closest_same_type';
  }).concat(endDistCols(rows));
}

/** The range a metric colouring spans for one structure: the report's instances if it has them, so a card's colour means the same at either end of the sort; for a mask, the cards. */
function metricSpan(entity, objects, metric, shownRows) {
  var ids = new Set((objects || []).map(function(o){ return String(o.id); }));
  var values = report.instances.filter(function(r) {
    return r.entity_name === entity && (!ids.size || ids.has(String(r.object_id)));
  }).map(function(r){ return r[metric]; })
    .filter(function(v){ return v != null && isFinite(v); });
  if (values.length < 2) {
    values = (shownRows || []).map(function(r){ return numOrNull(r.value); })
      .filter(function(v){ return v != null && isFinite(v); });
  }
  if (!values.length) return { low: 0, high: 1 };
  var low = Math.min.apply(null, values), high = Math.max.apply(null, values);
  return { low: low, high: high > low ? high : low + 1 };
}

/** ``{structure|label: value}`` of one report metric, for one object. */
function reportMetricValues(objectId, metric) {
  var out = {};
  report.instances.forEach(function(r) {
    if (String(r.object_id) !== String(objectId)) return;
    var value = r[metric];
    if (value != null && isFinite(value)) out[r.entity_name + '|' + r.label_id] = Number(value);
  });
  return out;
}

/** Nearest-tip distance per instance, one column per target, for the structures that have tips. */
function endDistCols(rows) {
  return report.distTargets.map(function(t){ return distColumnsFor(t).end; })
    .filter(function(c){ return hasValue(rows, c); });
}

/** Targets whose per-voxel histograms were recorded. */
function histTargets(rows) {
  return report.distTargets.filter(function(t) {
    var c = distColumnsFor(t);
    return rows.some(function(r){ return r[c.hist] != null; });
  });
}

function correlationAxisCols(rows) {
  // End distances are offered as axes, not as pair panels, which would be dozens.
  return nonDistMetricCols(rows).concat(scatterDistCols(rows)).concat(endDistCols(rows));
}

/** The metrics worth offering for this report, in curated order. */
function geometryMetrics() {
  var drop = report.planar ? METRICS_3D_ONLY : METRICS_2D_ONLY;
  return METRIC_ORDER.filter(function(m){ return !drop.has(m); });
}
