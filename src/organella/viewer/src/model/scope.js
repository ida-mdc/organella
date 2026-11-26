/** The objects whose geometry the filter leaves, so what is drawn is what the rest of the page is about. */
function filteredGeometry() {
  return report.geometry.filter(function(o) {
    if (view.subset && !view.subset.has(String(o.id))) return false;
    return !view.only || (view.groupBy === 'group' ? o.group : o.id) === view.only;
  });
}

/** Which column the "Showing" filter reads, which is whichever the charts are grouped by. */
function facetKey() { return view.groupBy === 'group' ? 'group_id' : 'object_id'; }

/** The values that filter can take, in the order it offers them. */
function facetChoices() {
  return view.groupBy === 'group' ? groupNames() : objectNames();
}

/** The global filter: everything, or one group / one object. */
function inScope(r) {
  if (view.subset && !view.subset.has(String(r.object_id))) return false;
  return !view.only || r[facetKey()] === view.only;
}

/** Each object's group by object id; `none` stands for an object without a group ('' unless given). */
function groupOfObject(none) {
  var groupOf = {};
  report.objects.forEach(function(r){ groupOf[r.object_id] = r.group_id || (none === undefined ? '' : none); });
  return groupOf;
}

function filteredInstances() { return report.instances.filter(inScope); }

function filteredEnts() { return report.ents.filter(inScope); }

function filteredObjects() { return report.objects.filter(inScope); }

/** The objects the filter leaves, by name. */
function scopedObjectNames() {
  return uniq(filteredObjects().map(function(r){ return r.object_id; }).filter(Boolean));
}
