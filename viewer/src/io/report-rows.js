// One table of typed rows becomes the four populations the sections ask about. Sections read from here, not from SQL:
//   * a deep row has only `object_id` and what was measured; the group, provenance and structure kind are joined back on from the row above, which is also what makes it honour the filter;
//   * distances are long (one row per instance x target) but every question is per instance, so they are widened onto the instance.

/** The unit and the noun go into the page's text as markup, so only plain words are taken from a report. */
var PLAIN_UNIT = /^[\p{L}µ][\p{L}µ0-9 .\/^-]{0,15}$/u, PLAIN_NOUN = /^\p{L}[\p{L} \/-]{0,39}$/u;

/** Take the unit a report says (`um` is the plain-text name of µm). */
function setUnit(name) {
  if (name && !PLAIN_UNIT.test(name)) throw new Error('The report names its unit ' + JSON.stringify(name) + ', which is not a plain unit such as um or nm.');
  report.unit = name || 'um';
}

/** Settle on the word from what the run said and what the report holds. `singular/plural` names an irregular plural. */
function settleNoun(given, bounded) {
  var fallback = bounded ? 'object' : 'dataset';
  var raw = (given || fallback).trim();
  if (!PLAIN_NOUN.test(raw)) throw new Error('The report names what it measures ' + JSON.stringify(raw) + ', which is not a plain word such as cell or tomogram.');
  var slash = raw.indexOf('/');
  var one = slash < 0 ? raw : raw.slice(0, slash);
  var many = slash < 0 ? pluralise(one) : raw.slice(slash + 1);
  report.noun = { one: one, many: many, bounded: bounded };
}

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
  // The unit is a footer field; a column that carries it (volume_um3) comes from a version this page does not read.
  if (cols.some(function(c){ return /_um[23]?$/.test(c); })) {
    // The site keeps every released page (versions.html beside this one); an older report opens in the page of its own version.
    var versions = new URL('versions.html', location.href.split(/[?#]/)[0].replace(/[^/]*$/, '')).href;
    throw new Error(label + ' was made by an older version of Organella, which this page does not read. Open it in the page of that '
      + 'version, listed at ' + versions + ', or measure it again with: organella process');
  }
}

function adapt(rows) {
  var byType = { object: [], entity: [], instance: [], distance: [], contact: [], baseline: [] };
  rows.forEach(function(r) { if (byType[r.row_type]) byType[r.row_type].push(r); });
  // An object that failed has a row with nothing in it but its name and the reason; it is listed, and nothing else reads it.
  var objectRows = byType.object.filter(function(r) { return r.object_error == null; });
  report.failed = byType.object.filter(function(r) { return r.object_error != null; })
    .map(function(r) { return { object_id: String(r.object_id), error: String(r.object_error) }; });
  if (!objectRows.length) {
    throw new Error('Every object failed, so there is nothing to show: '
      + report.failed.map(function(f) { return f.object_id + ': ' + f.error; }).join('; '));
  }
  report.dropped = 0;

  // What every deep row needs joined back on.
  var groupOf = {}, dimsOf = {}, maskOf = {};
  objectRows.forEach(function(r) {
    groupOf[r.object_id] = r.imported_path_short != null ? String(r.imported_path_short) : '';
    dimsOf[r.object_id] = dimsOfObject(r);
    maskOf[r.object_id] = r.object_mask_name != null ? String(r.object_mask_name) : null;
  });
  var kindOf = {};   // structures are one kind throughout a batch
  byType.entity.forEach(function(r) { if (r.entity_kind) kindOf[r.entity_name] = r.entity_kind; });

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

  var beforeDrop = byType.entity.length + byType.instance.length + byType.contact.length;
  var entityRows = named(byType.entity, 'entity_name', 'entity');
  var instanceRows = named(byType.instance, 'instance_entity', 'instance');
  var contactRows = named(byType.contact, 'contact_entity', 'contact');
  report.dropped = beforeDrop - (entityRows.length + instanceRows.length + contactRows.length);

  report.ents = entityRows.map(function(r) {
    return Object.assign({}, r, {
      object_id: String(r.object_id),
      group_id: r.imported_path_short != null ? String(r.imported_path_short) : groupOf[r.object_id],
      entity_name: nameOf(r.entity_name),
      spatial_dims: dimsOf[r.object_id]
    });
  });

  var instanceCols = {};
  report.instances = instanceRows.map(function(r) { return adaptInstance(r, groupOf, dimsOf, kindOf, instanceCols); });
  widenDistances(byType.distance, instanceCols);
  report.cols = Object.keys(instanceCols);
  report.chance = chanceByObject(byType.baseline);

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
  report.whole = { instances: report.instances, ents: report.ents, contacts: report.contacts };
}

/** An instance row with its `instance_*` columns read as the metric, the names of those that have a value added to `columns`. */
function adaptInstance(r, groupOf, dimsOf, kindOf, columns) {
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
    columns[name] = 1;
  }
  return out;
}

/** Distances, widened onto their instance as a column per target; sets the report's list of targets. */
function widenDistances(distanceRows, columns) {
  var byInstance = {};
  report.instances.forEach(function(r) { byInstance[r.object_id + '|' + r.entity_name + '|' + r.label_id] = r; });
  var targets = {};
  distanceRows.forEach(function(d) {
    var host = byInstance[d.object_id + '|' + d.distance_entity + '|' + d.distance_label];
    if (!host) return;                       // a distance whose instance was not measured
    var target = String(d.distance_target);
    targets[target] = 1;
    var col = distColumnsFor(target);
    var put = function(name, value) { host[name] = value; columns[name] = 1; };
    if (d.distance != null) put(col.min, d.distance);
    if (d.distance_mean != null) put(col.mean, d.distance_mean);
    if (d.distance_end_min != null) put(col.end, d.distance_end_min);
    if (d.distance_end_max != null) put(col.endFar, d.distance_end_max);
    if (d.distance_hist_counts != null) {
      put(col.hist, d.distance_hist_counts);
      put(col.histMin, d.distance_hist_min);
      put(col.histMax, d.distance_hist_max);
    }
  });
  report.distTargets = Object.keys(targets).sort();
}

/** The chance distributions, by object and structure: one per object x target, so a map of their own. */
function chanceByObject(baselineRows) {
  var chance = {};
  baselineRows.forEach(function(r) {
    if (r.baseline_target == null) return;
    var id = String(r.object_id);
    (chance[id] = chance[id] || {})[String(r.baseline_target)] = {
      counts: r.baseline_hist_counts,
      min: r.baseline_hist_min,
      max: r.baseline_hist_max,
      mean: r.baseline_mean,
      median: r.baseline_median,
      voxels: r.baseline_voxels,
      excluded: r.baseline_excluded != null ? String(r.baseline_excluded) : null
    };
  });
  return chance;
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
  report.meshBlur = footer.organella_mesh_blur ? JSON.parse(footer.organella_mesh_blur) : null;
  report.description = footer.organella_description || '';
  try {
    var stats = JSON.parse(footer.organella_processing_stats || '{}') || {};
    report.run = stats.resources && stats.resources.wall_s !== undefined ? { objects: stats.n_objects, failed: stats.n_failed, cost: stats.resources } : null;
  } catch (error) {
    report.run = null;
  }
}

/** Where the report was read from, absolute. */
function setReportUrl(url) { report.url = url; }
