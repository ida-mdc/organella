function setText(id, text) { var el = document.getElementById(id); if (el) el.textContent = text; }

/** A name that came out of the segmentation, marked as one: `mito` is a folder's word for a structure, not the page's. */
function dataName(value) {
  return '<span class="data-name">' + escHtml(value) + '</span>';
}

/** A colour read from a report, as `#rrggbb`, or null for anything else: colours go into style attributes, so only that form is let through. */
function safeColour(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : null;
}

/** A small coloured dot, the swatch of a legend entry, a heading or a table cell; `extra` adds classes (`square`, `lead`). */
function dotHtml(colour, extra) {
  return '<span class="dot' + (extra ? ' ' + extra : '') + '" style="background:' + colour + '"></span>';
}

/** One entry of a legend: a dot in `colour` and the (HTML) words beside it. */
function legendItem(colour, html, extra) {
  return '<span class="d-inline-flex align-items-center gap-1">' + dotHtml(colour, extra) + html + '</span>';
}

function setHtml(id, html) { var el = document.getElementById(id); if (el) el.innerHTML = html; }

// Percentage that never collapses a real fraction to "0%".
function fmtPct(part, whole) {
  if (!whole) return '0%';
  var p = 100 * part / whole;
  if (p <= 0) return '0%';
  if (p < 1) return '<1%';
  if (p < 10) return p.toFixed(1) + '%';
  return Math.round(p) + '%';
}

// Gap value with precision matched to the recorded gaps.
function fmtGap(v) {
  if (v == null) return '–';
  if (v >= 0.1) return (+v).toFixed(2);
  if (v >= 0.01) return (+v).toFixed(3);
  return (+v).toFixed(4);
}

/** A count with the reader's thousands separators. */
function fmtCount(n) { return n.toLocaleString(); }

/** Seconds as `42 s`, `3 min 05 s` or `1 h 02 min`; under a second, `< 1 s`. */
function fmtDuration(seconds) {
  var s = Math.round(seconds);
  if (s < 1) return '< 1 s';
  var m = Math.floor(s / 60), h = Math.floor(m / 60);
  if (h) return h + ' h ' + String(m % 60).padStart(2, '0') + ' min';
  return m ? m + ' min ' + String(s % 60).padStart(2, '0') + ' s' : s + ' s';
}

/** Bytes as `640 MB` or `11.2 GB`. */
function fmtBytes(bytes) {
  var gb = bytes / Math.pow(1024, 3);
  return gb >= 1 ? gb.toFixed(gb >= 10 ? 0 : 1) + ' GB' : Math.round(bytes / Math.pow(1024, 2)) + ' MB';
}

/** The footer's account of what the run cost, as two lines of plain text: totals, then the time of each step. */
function runCostLines(run) {
  if (!run) return [];
  var c = run.cost, parts = [fmtCount(run.objects) + (run.objects === 1 ? ' object' : ' objects') + ' measured in ' + fmtDuration(c.wall_s)];
  parts.push(fmtDuration(c.cpu_s) + ' of CPU time on ' + c.cores + (c.cores === 1 ? ' core' : ' cores'));
  if (c.peak_memory_bytes) parts.push('peak memory ' + fmtBytes(c.peak_memory_bytes) + (c.memory_total_bytes ? ' of ' + fmtBytes(c.memory_total_bytes) : ''));
  parts.push('Organella ' + c.organella + ', Python ' + c.python + ', ' + c.platform);
  var steps = Object.keys(c.phases_s || {}).sort(function(a, b){ return c.phases_s[b] - c.phases_s[a]; })
    .map(function(name){ return name + ' ' + fmtDuration(c.phases_s[name]); });
  return [parts.join(' · '), steps.length ? 'Time by step: ' + steps.join(' · ') : ''].filter(Boolean);
}

/** R, V or R² to two decimals. */
function fmtIndex(v) { return v.toFixed(2); }

function escHtml(v) {
  return String(v).replace(/[&<>"]/g, function(c) {
    return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c];
  });
}

// Middle-ellipsis truncation.
function truncMid(s, n) {
  s = String(s);
  if (s.length <= n) return s;
  var h = Math.floor((n - 1) / 2);
  return s.slice(0, h) + '…' + s.slice(s.length - (n - 1 - h));
}

// Shorten facet labels for axis ticks by stripping the prefix and suffix they all share, e.g. "…_27-10-25_1_segmentations" to "1". Full names stay in the hover.
function shortFacetLabels(labels) {
  var strs = labels.map(String);
  if (strs.length < 2) return strs.map(function(s){ return truncMid(s, 22); });
  var pre = strs[0], suf = strs[0];
  strs.forEach(function(s){ while (pre && s.indexOf(pre) !== 0) pre = pre.slice(0, -1); });
  strs.forEach(function(s){ while (suf && s.slice(s.length - suf.length) !== suf) suf = suf.slice(1); });
  pre = pre.replace(/[^_\- ]*$/, '');   // back off to a separator so tokens stay whole
  suf = suf.replace(/^[^_\- ]*/, '');
  var trimmed = strs.map(function(s){
    return s.slice(pre.length, s.length - suf.length).replace(/^[_\- ]+|[_\- ]+$/g, '') || s;
  });
  // Widen the tick budget until two different names stop truncating to one label; identical labels become one Plotly category and merge their bars.
  for (var n = 22; n <= 64; n += 6) {
    var out = trimmed.map(function(s){ return truncMid(s, n); });
    if (uniq(out).length === out.length) return out;
  }
  return trimmed;   // names differ only past 64 chars, or are identical: show them raw
}

/**
 * What a measurement means, in the report's words, for the caption under its chart.
 * `prefer` says which column the panel is about: `volume` is a whole structure's volume on an entity row and one instance's on an instance row.
 * An instance metric loses its `instance_` prefix and the distance rows are widened per target; both are answered by the column they came from.
 */
function metricHelp(col, prefer) {
  var text = prefer && report.columnHelp[prefer + col] ? report.columnHelp[prefer + col]
    : report.columnHelp[col] ? report.columnHelp[col]
    : report.columnHelp['instance_' + col] ? report.columnHelp['instance_' + col] : '';
  // Older reports append examples to the description; cut them.
  if (text) return escHtml(text.replace(/\s*Flat or faceted shapes read well below[^]*$/, ''));
  var mean = /^distance_to_(.+)_mean$/.exec(col);
  if (mean && report.columnHelp.distance_mean) {
    return escHtml(report.columnHelp.distance_mean) + ' Measured to ' + dataName(mean[1]) + '.';
  }
  var end = /^distance_to_(.+)_end$/.exec(col);
  if (end && report.columnHelp.distance_end_min) {
    return escHtml(report.columnHelp.distance_end_min) + ' Measured to ' + dataName(end[1]) + '.';
  }
  var endFar = /^distance_to_(.+)_end_far$/.exec(col);
  if (endFar && report.columnHelp.distance_end_max) {
    return escHtml(report.columnHelp.distance_end_max) + ' Measured to ' + dataName(endFar[1]) + '.';
  }
  var closest = /^distance_to_(.+)$/.exec(col);
  if (closest && col !== 'distance_to_closest_same_type' && report.columnHelp.distance) {
    return escHtml(report.columnHelp.distance) + ' Measured to ' + dataName(closest[1]) + '.';
  }
  return '';
}

/** What the reader has to know before believing a distribution: an object may lack a structure or contacts, or be a plane in a batch of volumes. Read off here, apart from the drawing. */
function overviewSummary() {
  var cols = structureColumns();
  var objects = scopedObjectNames();
  var entRows = filteredEnts();
  var missing = [];
  objects.forEach(function(oid) {
    var have = new Set(entRows.filter(function(r){ return r.object_id === oid; })
                           .map(function(r){ return r.entity_name; }));
    var gone = cols.filter(function(c){ return !have.has(c.name); })
                   .map(function(c){ return c.name; });
    if (gone.length) missing.push({ object: oid, structures: gone });
  });
  var instances = filteredInstances();
  var contacts = report.contacts.filter(inScope);
  var withInstances = new Set(instances.map(function(r){ return r.object_id; }));
  var withContacts = new Set(contacts.map(function(r){ return r.object_id; }));
  var dims = {};
  filteredObjects().forEach(function(r) {
    var key = r.spatial_dims == null ? 'unknown' : String(r.spatial_dims);
    dims[key] = (dims[key] || 0) + 1;
  });
  return {
    objects: objects.length,
    groups: uniq(filteredObjects().map(function(r){ return r.group_id; }).filter(Boolean)).length,
    structures: cols.map(function(c){ return c.name; }),
    kinds: cols.map(function(c){ return c.kind; }),
    instances: instances.length,
    contacts: contacts.length,
    objectMask: boundingMaskName(),
    missing: missing,
    mixedDims: report.mixedDims,
    dims: dims,
    // "1 of 2 objects", the same way a column only some rows filled is reported.
    coverage: [
      { label: 'per-instance measurements', present: withInstances.size, of: objects.length },
      { label: 'contacts', present: withContacts.size, of: objects.length }
    ]
  };
}

/** "Not every liver has contacts", beside the charts it qualifies. */
function coverageNote(label) {
  var c = overviewSummary().coverage.find(function(e){ return e.label === label; });
  if (!c || !c.of || c.present >= c.of) return '';
  return '<p class="callout callout-warn">Not every ' + noun() + ' has ' + label
    + ', so this section is about those that do, not the whole batch.</p>';
}

/** What the run's distance cap means for every distance, or '' if the report does not say. A structure beyond the cap reads as the cap. */
function reachSentence() {
  if (report.reach === null) return '';
  return 'Distances are measured exactly up to ' + fmtValue(report.reach) + ' ' + U.len + '; anything further away reads as '
    + fmtValue(report.reach) + ' ' + U.len + '.';
}

/** A number for a readout: three figures, never an exponent for the sizes this page sees. */
function fmtValue(v) {
  if (v === null || v === undefined || !isFinite(v)) return '–';
  var a = Math.abs(v);
  return a >= 100 ? v.toFixed(0) : String(Number(v.toPrecision(3)));
}

/**
 * The report's description as text, with http and https URLs made clickable.
 * Built from text nodes and anchors, never HTML: the description comes from a file the reader was handed.
 */
function renderDescription(into, description) {
  into.textContent = '';
  var urls = /https?:\/\/[^\s<>"')\]]+/g;
  var at = 0, found;
  while ((found = urls.exec(description)) !== null) {
    if (found.index > at) {
      into.appendChild(document.createTextNode(description.slice(at, found.index)));
    }
    // A sentence's punctuation is not part of its URL.
    var url = found[0].replace(/[.,;:]+$/, '');
    var link = document.createElement('a');
    link.href = url;
    link.textContent = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    into.appendChild(link);
    at = found.index + url.length;
  }
  if (at < description.length) {
    into.appendChild(document.createTextNode(description.slice(at)));
  }
}

/** "2D" for a report of planes, "3D" otherwise. */
function dimsWord() { return report.planar ? '2D' : '3D'; }

/** How to move the viewer: a plane can only be panned and zoomed. */
function viewerHowTo() {
  return report.planar ? 'Drag to pan, scroll to zoom, double-click to fit.' : 'Drag to orbit, scroll to zoom, shift-drag to pan.';
}

/** Put the settled noun into the markup that was written before it was known. */
function fillNouns() {
  document.querySelectorAll('.unit-len').forEach(function(el){ el.textContent = U.len; });
  document.querySelectorAll('[data-noun]').forEach(function(el) {
    el.textContent = report.noun.one;
  });
  document.querySelectorAll('[data-noun-plural]').forEach(function(el) {
    el.textContent = report.noun.many;
  });
  document.querySelectorAll('[data-noun-label]').forEach(function(el) {
    el.textContent = Noun();
  });
  document.querySelectorAll('[data-howto]').forEach(function(el) {
    el.textContent = viewerHowTo();
  });
}
