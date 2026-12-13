// The smallest instance the page shows: the instances below it are left out of every chart, table and count, as `--min-volume` leaves them out of a run.

/** How large an instance is: its volume, or its area in a plane; null where the report has no size for it. */
function instanceSize(r) {
  return r.volume != null ? r.volume : r.area != null ? r.area : null;
}

/** Whether the report says how large its instances are, so a smallest size means something. */
function hasInstanceSizes() {
  return report.cols.indexOf('volume') >= 0 || report.cols.indexOf('area') >= 0;
}

/** What the page shows is what the report holds, less the instances under `view.minSize` and what depended on them: their pairs, and their structure's count and total. */
function applyMinSize() {
  var whole = report.whole;
  if (!whole) return;
  if (!(view.minSize > 0)) {
    report.instances = whole.instances;
    report.ents = whole.ents;
    report.contacts = whole.contacts;
    return;
  }
  var kept = {}, count = {}, total = {};
  var key = function(r, label) { return r.object_id + '|' + r.entity_name + '|' + label; };
  var ofStructure = function(r) { return r.object_id + '|' + r.entity_name; };
  report.instances = whole.instances.filter(function(r) {
    var size = instanceSize(r);
    if (size != null && size < view.minSize) return false;
    kept[key(r, r.label_id)] = 1;
    count[ofStructure(r)] = (count[ofStructure(r)] || 0) + 1;
    total[ofStructure(r)] = (total[ofStructure(r)] || 0) + (size || 0);
    return true;
  });
  report.contacts = whole.contacts.filter(function(c) {
    return kept[key(c, c.label_a)] && kept[key(c, c.label_b)];
  });
  report.ents = whole.ents.map(function(r) {
    if (r.entity_kind !== 'label' || r.instance_count == null) return r;
    var name = ofStructure(r), terms = extentTerms(), out = Object.assign({}, r, { instance_count: count[name] || 0 });
    if (r[terms.total] != null) out[terms.total] = total[name] || 0;
    return out;
  });
}
