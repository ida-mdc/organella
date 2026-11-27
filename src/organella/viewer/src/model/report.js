// One table of typed rows becomes the four populations the sections ask about. Sections read from here, not from SQL:
//   * a deep row has only `object_id` and what was measured; the group, provenance and structure kind are joined back on from the row above, which is also what makes it honour the filter;
//   * distances are long (one row per instance x target) but every question is per instance, so they are widened onto the instance.

var INSTANCE_PREFIX = 'instance_';

/** 2 or 3, as the object row's spatial_dims column says; null when it holds none. */
function dimsOfObject(row) {
  return row.spatial_dims != null ? Number(row.spatial_dims) : null;
}

/** A name from the report as a string, or '' for none; "undefined" must not reach the screen. */
function nameOf(value) {
  return value === null || value === undefined ? '' : String(value);
}

/** Drop the rows a population cannot be built from, and say how many there were. */
function named(rows, key, what) {
  var kept = rows.filter(function(r){ return nameOf(r[key]) !== ''; });
  if (kept.length !== rows.length) {
    console.warn('organella: ' + (rows.length - kept.length) + ' ' + what
      + ' row(s) name no structure and were left out');
  }
  return kept;
}

/** `distance_target` → the columns that target's readings are widened into. */
function distColumnsFor(target) {
  return {
    min:  'distance_to_' + target,
    mean: 'distance_to_' + target + '_mean',
    histMin: 'distance_to_' + target + '_hist_min',
    histMax: 'distance_to_' + target + '_hist_max',
    hist: 'distance_to_' + target + '_hist',
    // The same distance read at the skeleton tips (its end); `min` is any part of it.
    end:  'distance_to_' + target + '_end',
    endFar: 'distance_to_' + target + '_end_far'
  };
}

/** Refuse a parquet this page cannot read: not a report, a report from before rows were typed, or one with no columns (a run where every object failed). */
function checkReadable(rows, label) {
  var cols = rows.length ? Object.keys(rows[0]) : [];
  if (!rows.length) {
    throw new Error(label + ' holds no rows. A run where every object failed writes '
      + 'a report like this; re-run it and see what it says about each object.');
  }
  if (!cols.includes('row_type')) {
    throw new Error(label + ' has no row_type column, so it is not an Organella report. Produce one '
      + 'with: organella process <folder> -o report.parquet --object-mask NAME');
  }
  // Before the unit was a footer field the columns carried it (volume_um3, distance_um).
  if (cols.some(function(c){ return /_um[23]?$/.test(c); })) {
    throw new Error(label + ' was made by an older version of Organella: its columns carry the unit in their names. '
      + 'Bring it up to date with: organella edit REPORT --upgrade');
  }
}

function adapt(rows) {
  var objectRows = [], entityRows = [], instanceRows = [], distanceRows = [], contactRows = [];
  var baselineRows = [];
  report.dropped = 0;
  rows.forEach(function(r) {
    if (r.row_type === 'object') objectRows.push(r);
    else if (r.row_type === 'entity') entityRows.push(r);
    else if (r.row_type === 'instance') instanceRows.push(r);
    else if (r.row_type === 'distance') distanceRows.push(r);
    else if (r.row_type === 'contact') contactRows.push(r);
    else if (r.row_type === 'baseline') baselineRows.push(r);
  });

  // What every deep row needs joined back on.
  var groupOf = {}, dimsOf = {}, maskOf = {};
  objectRows.forEach(function(r) {
    groupOf[r.object_id] = r.imported_path_short != null ? String(r.imported_path_short) : '';
    dimsOf[r.object_id] = dimsOfObject(r);
    maskOf[r.object_id] = r.object_mask_name != null ? String(r.object_mask_name) : null;
  });
  var kindOf = {};   // structures are one kind throughout a batch
  entityRows.forEach(function(r) { if (r.entity_kind) kindOf[r.entity_name] = r.entity_kind; });

  var dims = uniq(objectRows.map(dimsOfObject).filter(function(d){ return d != null; }));
  report.planar = dims.length > 0 && dims.every(function(d){ return d === 2; });
  report.mixedDims = dims.length > 1;
  // A bounding mask decides the noun. Without one there is no extent column; the polarity columns exist either way (centre of everything segmented).
  settleNoun(report.givenNoun,
             objectRows.some(function(r){ return r.object_mask_name != null; }));

  report.objects = objectRows.map(function(r) {
    return Object.assign({}, r, {
      object_id: String(r.object_id),
      group_id: groupOf[r.object_id],
      spatial_dims: dimsOf[r.object_id],
      object_mask_name: maskOf[r.object_id]
    });
  });

  var beforeDrop = entityRows.length + instanceRows.length + contactRows.length;
  entityRows = named(entityRows, 'entity_name', 'entity');
  instanceRows = named(instanceRows, 'instance_entity', 'instance');
  contactRows = named(contactRows, 'contact_entity', 'contact');
  report.dropped = beforeDrop - (entityRows.length + instanceRows.length + contactRows.length);

  report.ents = entityRows.map(function(r) {
    return Object.assign({}, r, {
      object_id: String(r.object_id),
      group_id: r.imported_path_short != null ? String(r.imported_path_short) : groupOf[r.object_id],
      entity_name: nameOf(r.entity_name),
      spatial_dims: dimsOf[r.object_id]
    });
  });

  // Instances, with instance_* read as the metric.
  var instanceCols = {};
  report.instances = instanceRows.map(function(r) {
    var out = {
      object_id: String(r.object_id),
      group_id: groupOf[r.object_id],
      entity_name: nameOf(r.instance_entity),
      entity_kind: kindOf[r.instance_entity] || 'label',
      label_id: r.instance_label,
      spatial_dims: dimsOf[r.object_id]
    };
    for (var key in r) {
      if (key.indexOf(INSTANCE_PREFIX) !== 0) continue;
      var name = key.slice(INSTANCE_PREFIX.length);
      if (name === 'entity' || name === 'label') continue;
      if (r[key] === null || r[key] === undefined) continue;
      out[name] = r[key];
      instanceCols[name] = 1;
    }
    return out;
  });

  // Distances, widened onto their instance.
  var byInstance = {};
  report.instances.forEach(function(r) { byInstance[r.object_id + '|' + r.entity_name + '|' + r.label_id] = r; });
  var targets = {};
  distanceRows.forEach(function(d) {
    var host = byInstance[d.object_id + '|' + d.distance_entity + '|' + d.distance_label];
    if (!host) return;                       // a distance whose instance was not measured
    var target = String(d.distance_target);
    targets[target] = 1;
    var col = distColumnsFor(target);
    if (d.distance != null) { host[col.min] = d.distance; instanceCols[col.min] = 1; }
    if (d.distance_mean != null) { host[col.mean] = d.distance_mean; instanceCols[col.mean] = 1; }
    if (d.distance_end_min != null) {
      host[col.end] = d.distance_end_min; instanceCols[col.end] = 1;
    }
    if (d.distance_end_max != null) {
      host[col.endFar] = d.distance_end_max; instanceCols[col.endFar] = 1;
    }
    if (d.distance_hist_counts != null) {
      host[col.hist] = d.distance_hist_counts;
      host[col.histMin] = d.distance_hist_min;
      host[col.histMax] = d.distance_hist_max;
      instanceCols[col.hist] = 1;
      instanceCols[col.histMin] = 1;
      instanceCols[col.histMax] = 1;
    }
  });
  report.distTargets = Object.keys(targets).sort();
  report.cols = Object.keys(instanceCols);

  // The chance distributions, by object and structure. One per object x target, so a map of their own.
  report.chance = {};
  // Per object x structure, and both change with the report.
  report.polarOffsets = {};
  report.shapeCounts = {};
  report.shapeReach = {};
  baselineRows.forEach(function(r) {
    if (r.baseline_target == null) return;
    var id = String(r.object_id);
    (report.chance[id] = report.chance[id] || {})[String(r.baseline_target)] = {
      counts: r.baseline_hist_counts,
      min: r.baseline_hist_min,
      max: r.baseline_hist_max,
      mean: r.baseline_mean,
      median: r.baseline_median,
      voxels: r.baseline_voxels,
      excluded: r.baseline_excluded != null ? String(r.baseline_excluded) : null
    };
  });

  // Contacts: both instances of a pair are of one structure.
  report.contacts = contactRows.map(function(r) {
    return {
      object_id: String(r.object_id),
      group_id: groupOf[r.object_id],
      entity_name: nameOf(r.contact_entity),
      label_a: r.contact_label_a,
      label_b: r.contact_label_b,
      gap: r.contact_gap
    };
  });

}

function uniq(arr) { return [...new Set(arr)].sort(); }

function objectNames() { return uniq(report.objects.map(function(r){ return r.object_id; }).filter(Boolean)); }

function entityNames() { return uniq(report.ents.map(function(r){ return r.entity_name; })); }

function groupNames() { return uniq(report.objects.map(function(r){ return r.group_id; }).filter(Boolean)); }

function kindOrder(kind) { return kind === 'mask' ? 0 : 1; }

/** The mask that bounds every object, where they agree on one. A map can be read to it: depth inside it compares between cells. */
function boundingMaskName() {
  var names = uniq(report.objects.map(function(o){ return o.object_mask_name; }).filter(Boolean));
  return names.length === 1 ? names[0] : null;
}

/** The structures of the batch, masks first, the object's own mask leading them. */
function structureColumns() {
  var maskName = boundingMaskName();
  return uniq(report.ents.map(function(r){ return r.entity_name + '|' + r.entity_kind; }))
    .map(function(s){ var p = s.split('|'); return { name: p[0], kind: p[1] }; })
    .sort(function(a, b) {
      var ko = kindOrder(a.kind) - kindOrder(b.kind);
      if (ko) return ko;
      if (a.kind === 'mask' && maskName) {
        var am = a.name === maskName ? 0 : 1, bm = b.name === maskName ? 0 : 1;
        if (am !== bm) return am - bm;
      }
      return a.name.localeCompare(b.name);
    });
}

/** What the run wrote beside the rows: column descriptions, the object noun, how far a distance is exact, the description. */
function readFooterFields(footer) {
  try {
    report.columnHelp = JSON.parse(footer.organella_column_descriptions || '{}') || {};
  } catch (error) {
    report.columnHelp = {};
  }
  report.givenNoun = footer.organella_object_noun || null;
  setUnit(footer.organella_unit);
  report.reach = isFinite(parseFloat(footer.organella_reach)) ? parseFloat(footer.organella_reach) : null;
  report.description = footer.organella_description || '';
}

/** Where the report was read from, absolute. */
function setReportUrl(url) { report.url = url; }
