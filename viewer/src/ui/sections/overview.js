/** A fold for what is done once per object. `build` runs on first opening: a chart in a closed fold has no width. */
function perObjectFold(container, summary, build) {
  var fold = document.createElement('details');
  fold.className = 'per-object';
  var label = document.createElement('summary');
  label.textContent = summary;
  var body = document.createElement('div');
  body.className = 'per-object-body';
  fold.append(label, body);
  var built = false;
  fold.addEventListener('toggle', function() {
    if (!fold.open || built) return;
    built = true;
    build(body);
  });
  container.appendChild(fold);
  return fold;
}

/** One stacked bar per group, one scale, as shares of the region. Where structures overlap and sum past the region, bars are shares of the segmented total and the note says so. */
function compositionPanel(container, opt) {
  var terms = opt.terms;
  // The bounding mask is the whole, not a part.
  var maskName = boundingMaskName();
  var names = opt.entNames.filter(function(n){ return n !== maskName; });
  var rows = compositionRows(opt, names);
  if (!rows.length) {
    container.innerHTML = '<div class="text-muted small">No '
      + escHtml(terms.word) + ' was measured for any structure.</div>';
    return;
  }

  // One denominator: the region when every object has one and nothing overflows it, else the segmented total.
  var haveRegion = rows.every(function(r){ return r.region != null; });
  var overflows = haveRegion && rows.some(function(r){ return r.covered > r.region.value * 1.0005; });
  var useRegion = haveRegion && !overflows;
  var bounded = useRegion && rows[0].region.bounded;
  // Where structures overlap, each is its share of what they cover together; the hover gives its share of the whole.
  var overlapped = rows.some(function(r){ return r.sum > r.covered * 1.0005; });
  rows.forEach(function(r) { r.whole = useRegion ? r.region.value : r.covered; });

  var wholeLabel = useRegion ? (bounded ? 'the ' + noun() : 'the analysed region')
                             : 'the segmented ' + terms.word;

  // The legend is HTML above the plot; Plotly's would overlap the axis title.
  var keys = names.concat(useRegion ? [' rest'] : []);
  container.insertAdjacentHTML('beforeend', '<div class="chart-legend">'
    + keys.map(function(name) {
        var rest = name === ' rest';
        return legendItem(rest ? '#e4e8ed' : entColor(name), rest ? 'not in any structure' : dataName(name), 'square');
      }).join('') + '</div>');

  var objectBars = rows.map(function(r){ return compositionBar(r.oid || '(unnamed)', r); });
  var averaged = averagedBars(rows, objectBars, names);
  var draw = function(host, bars) {
    drawCompositionBars(host, bars, { names: names, terms: terms, wholeLabel: wholeLabel, useRegion: useRegion, single: rows.length === 1 });
  };
  draw(container, averaged || objectBars);
  if (averaged) {
    // Before the per-cell list; it is about the bars above.
    container.insertAdjacentHTML('beforeend', '<div class="chart-note">Each bar is the mean of its '
      + noun(true) + (averaged.some(function(b){ return b.partial; })
          ? ', over the ones that have each structure' : '') + '.</div>');
    perObjectFold(container, 'Show every ' + noun() + ' on its own', function(body) {
      draw(body, objectBars);
    });
  }
  var note = compositionNote(rows, { useRegion: useRegion, overflows: overflows, bounded: bounded, overlapped: overlapped });
  if (note) {
    container.insertAdjacentHTML('beforeend',
      '<div class="chart-note">' + note + '</div>');
  }
}

/** What each object has of each structure: its parts, their sum, the extent they cover together, and the region they lie in. */
function compositionRows(opt, names) {
  var rows = [];
  opt.objects.forEach(function(oid) {
    var object = report.objects.find(function(r){ return r.object_id === oid; });
    var parts = [], sum = 0;
    names.forEach(function(name) {
      var row = opt.entRows.find(function(r) {
        return r.object_id === oid && r.entity_name === name;
      });
      var value = row ? totalExtent(row) : null;
      if (value == null) return;
      parts.push({ name: name, value: +value });
      sum += +value;
    });
    // Structures may overlap, so totals can add up to more than they cover. The covered extent is measured on its own; if not, the sum.
    var covered = segmentedExtent(object);
    if (parts.length) rows.push({ oid: oid, parts: parts, sum: sum,
                                  covered: covered != null ? Math.min(covered, sum) : sum,
                                  region: analysedExtent(object) });
  });
  return rows;
}

/** A bar is shares of one whole: one object, or the mean of a group. */
function compositionBar(label, row) {
  var shares = {}, absolute = {}, own = {};
  row.parts.forEach(function(part) {
    shares[part.name] = row.whole && row.sum ? 100 * (part.value / row.sum) * (row.covered / row.whole) : 0;
    absolute[part.name] = part.value;
    own[part.name] = row.whole ? 100 * part.value / row.whole : 0;
  });
  return { label: label, shares: shares, absolute: absolute, own: own,
           rest: row.whole ? Math.max(0, 100 * (row.whole - row.covered) / row.whole) : 0,
           restAbsolute: Math.max(0, row.whole - row.covered) };
}

/** The mean over the objects that have the structure; one without it is not a zero. The rest is what the means do not cover. */
function meanBar(label, members, names) {
  var shares = {}, absolute = {}, own = {}, partial = false;
  names.forEach(function(name) {
    var have = members.filter(function(m){ return name in m.shares; });
    if (!have.length) return;
    if (have.length < members.length) partial = true;
    shares[name] = have.reduce(function(n, m){ return n + m.shares[name]; }, 0) / have.length;
    absolute[name] = have.reduce(function(n, m){ return n + m.absolute[name]; }, 0) / have.length;
    own[name] = have.reduce(function(n, m){ return n + m.own[name]; }, 0) / have.length;
  });
  var covered = Object.keys(shares).reduce(function(n, k){ return n + shares[k]; }, 0);
  return { label: label, shares: shares, absolute: absolute, own: own, partial: partial,
           rest: Math.max(0, 100 - covered), restAbsolute: 0 };
}

/** One mean bar per group, or one for everything; null for a single object, which is its own bar. */
function averagedBars(rows, objectBars, names) {
  if (rows.length < 2) return null;
  var groupOf = groupOfObject();
  var groupNamesHere = uniq(rows.map(function(r){ return groupOf[r.oid]; }).filter(Boolean));
  if (!groupNamesHere.length) return [meanBar('all ' + rows.length + ' ' + noun(true), objectBars, names)];
  return groupNamesHere.map(function(g) {
    var members = objectBars.filter(function(_, i){ return groupOf[rows[i].oid] === g; });
    return meanBar(g + ' (' + members.length + ' ' + noun(members.length !== 1) + ')', members, names);
  });
}

/** The stacked bars of `bars` in `host`: one per row, a segment per structure and, with a region, the part of it no structure covers. */
function drawCompositionBars(host, bars, o) {
  var plotEl = document.createElement('div');
  host.appendChild(plotEl);
  // Reversed data, not axis: a reversed autorange put the only bar out of range.
  var shown = bars.slice().reverse();
  var yLabels = shown.map(function(b){ return b.label; });
  var traces = o.names.map(function(name) {
    return {
      type: 'bar', orientation: 'h', name: String(name), y: yLabels,
      x: shown.map(function(b){ return b.shares[name] || 0; }),
      customdata: shown.map(function(b){ return [b.absolute[name] || 0, b.own[name] || 0]; }),
      marker: { color: entColor(name), line: { color: '#ffffff', width: 1 } },
      showlegend: false,
      hovertemplate: '%{customdata[0]:.3g} ' + o.terms.unit + '  ·  %{customdata[1]:.2g}% of '
        + o.wholeLabel + '<extra>' + escHtml(name) + '</extra>',
    };
  });
  if (o.useRegion) {
    traces.push({
      type: 'bar', orientation: 'h', name: 'not in any structure', y: yLabels,
      x: shown.map(function(b){ return b.rest; }),
      customdata: shown.map(function(b){ return b.restAbsolute; }),
      marker: { color: '#e4e8ed', line: { color: '#ffffff', width: 1 } },
      showlegend: false,
      hovertemplate: '%{x:.2g}% unsegmented<extra>not in any structure</extra>',
    });
  }
  // One bar needs no y tick; the table already names it.
  var single = bars.length === 1 && o.single;
  drawPlot(plotEl, traces, {
    barmode: 'stack', bargap: single ? 0.15 : 0.3,
    margin: { l: single ? 8 : 150, r: 16, t: 6, b: 40 },
    height: (single ? 62 : 30 * shown.length + 26) + 46,
    xaxis: { title: '% of ' + o.wholeLabel, range: [0, 100.4], dtick: 25, ticksuffix: '%' },
    yaxis: { type: 'category', automargin: !single, showticklabels: !single,
             ticks: '', showgrid: false, linecolor: 'rgba(0,0,0,0)' },
    showlegend: false, hovermode: 'closest',
  });
}

/** What the reader must know about the denominator and the overlap, or '' when there is nothing to say. */
function compositionNote(rows, o) {
  var note = '';
  if (!o.useRegion) {
    note = o.overflows
      ? 'The structures cover more than the region holds, so each bar is a share of what they cover together.'
      : 'No ' + noun() + ' extent was recorded, so each bar is a share of what the structures cover together.';
  } else if (!o.bounded) {
    note = 'No mask bounds ' + (rows.length > 1 ? 'these ' + noun(true) : 'this ' + noun())
      + ', so shares are of the image. Set --object-mask to read them as shares of the ' + noun() + '.';
  }
  if (o.overlapped) {
    note = (note ? note + ' ' : '') + 'Structures overlap, so each is drawn as its share of what they cover together. Hover for its own size.';
  }
  return note;
}

/** A long table is cut short and fades out past a few rows, with a button that opens the rest. */
var TABLE_FOLD_ROWS = 8;

function foldLongTable(host, rows) {
  if (rows <= TABLE_FOLD_ROWS) return;
  var wrap = host.querySelector('.table-wrap');
  wrap.classList.add('table-folded');
  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'table-fold-toggle';
  button.textContent = 'Show all';
  button.addEventListener('click', function() {
    var folded = wrap.classList.toggle('table-folded');
    button.textContent = folded ? 'Show all' : 'Show less';
  });
  host.appendChild(button);
}

/**
 * The voxel size of the objects in scope: "16 nm isotropic" when every axis is the same, else "21 × 16 × 16 nm (z, y, x)".
 * A report in µm shows it in nm; a report in another unit shows it in that unit, as the report has it.
 * Objects of different sizes are listed one after another; empty where the report does not say.
 */
function resolutionText() {
  var seen = [];
  var inNm = report.unit === 'um', scale = inNm ? 1000 : 1, name = inNm ? 'nm' : U.len;
  filteredObjects().forEach(function(object) {
    var axes = axisValue(object, 'pixel_size', 'Z') != null ? ['Z', 'Y', 'X'] : ['Y', 'X'];
    var sizes = axes.map(function(a){ return axisValue(object, 'pixel_size', a); });
    if (sizes.some(function(v){ return v == null || !isFinite(v); })) return;
    var nm = sizes.map(function(v){ return Number((v * scale).toPrecision(3)); });
    var text = nm.every(function(v){ return v === nm[0]; })
      ? nm[0] + ' ' + name + ' isotropic'
      : nm.join(' × ') + ' ' + name + ' (' + axes.join(', ').toLowerCase() + ')';
    if (seen.indexOf(text) < 0) seen.push(text);
  });
  return seen.join('; ');
}

/** One sentence when the groups are so small that no comparison can reach p < 0.05; empty otherwise (or without groups to compare). */
function smallGroupsNote() {
  var groupOf = groupOfObject();
  var sizes = {};
  filteredObjects().forEach(function(o){ var g = groupOf[o.object_id]; if (g) sizes[g] = (sizes[g] || 0) + 1; });
  var names = Object.keys(sizes);
  if (names.length < 2) return '';
  var best = 1, reachable = false;
  for (var i = 0; i < names.length; i++) for (var j = i + 1; j < names.length; j++) {
    var f = smallestPFor(sizes[names[i]], sizes[names[j]]);
    best = Math.min(best, f.p);
    if (f.reachable) reachable = true;
  }
  if (reachable) return '';
  return 'Groups of ' + names.map(function(n){ return sizes[n]; }).join(', ') + ' ' + noun(true) + ' are too small for any test to reach p &lt; 0.05 (the lowest possible is '
    + best.toFixed(3) + '). The charts show how far apart the groups are; they carry no significance brackets.';
}

function renderOverview() {
  var terms = extentTerms();
  var cols = structureColumns();
  var objects = scopedObjectNames();
  var summary = overviewSummary();
  overviewWarnings(summary);
  renderGlance();
  overviewFacts(summary, cols);

  // Presence and instance count.
  var groupOf = groupOfObject();
  var entRows = filteredEnts();
  var rowObjects = (objects.length ? objects.slice() : ['']).sort(function(a, b) {
    return (groupOf[a] || '').localeCompare(groupOf[b] || '') || a.localeCompare(b);
  });
  overviewPresenceTable(cols, rowObjects, groupOf, entRows, terms);

  // Share of the region per structure.
  var volContainer = document.getElementById('overview-volumes');
  volContainer.innerHTML = '';
  var entNames = cols.map(function(c){ return c.name; });
  if (!entNames.length) return;

  compositionPanel(volContainer, {
    objects: rowObjects, entNames: entNames, entRows: entRows, terms: terms,
  });

  // Count and total per object.
  if (rowObjects.length < 2) return;
  structureTotals(volContainer, {
    objects: rowObjects, groupOf: groupOf, entNames: entNames, entRows: entRows, terms: terms
  });
}

function overviewWarnings(summary) {
  var warnings = [];
  if (summary.mixedDims) {
    warnings.push('This batch mixes 2D and 3D ' + noun(true) + '. The extent charts hold areas and volumes together.');
  }
  if (report.dropped) {
    warnings.push('Some rows of this report name no structure and could not be placed. They are'
      + ' left out of everything below.');
  }
  var few = smallGroupsNote();
  if (few) warnings.push(few);
  setHtml('overview-warnings', warnings.map(function(w) {
    return '<p class="callout callout-warn">' + w + '</p>';
  }).join(''));
}

/** The facts beside the table: how many objects, the resolution, the reach cap, the structures. */
function overviewFacts(summary, cols) {
  setText('fact-cells-label', Noun(summary.objects !== 1));
  setText('fact-cells', String(summary.objects || 1));
  var resolution = resolutionText();
  document.getElementById('fact-resolution-row').style.display = resolution ? '' : 'none';
  setText('fact-resolution', resolution);
  document.getElementById('fact-blur-row').style.display = report.meshBlur === null ? 'none' : '';
  setText('fact-blur', report.meshBlur === null ? '' : 'Gaussian, σ ' + [].concat(report.meshBlur).map(fmtValue).join(' × ')
    + ([].concat(report.meshBlur).length === 1 ? ' voxels of the finest axis' : ' voxels (z × y × x)') + ', before surfaces were drawn');
  document.getElementById('fact-reach-row').style.display = report.reach === null ? 'none' : '';
  setText('fact-reach', report.reach === null ? '' : fmtValue(report.reach) + ' ' + U.len + ': a distance further than this reads as the cap');
  setText('fact-structures-label', 'Structure' + (cols.length === 1 ? '' : 's'));
  setHtml('fact-structures', cols.map(function(c) {
    return '<span class="item"><i style="background:' + entColor(c.name) + '"></i>' + escHtml(c.name) + '</span>';
  }).join(''));
}

/** One row per object: which structures were found in it and how many instances. */
function overviewPresenceTable(cols, rowObjects, groupOf, entRows, terms) {
  var hasGroups = groupNames().length > 0;
  // A file column only where a file holds several objects: the others are named after their file already.
  var fileOf = {};
  report.objects.forEach(function(r){ fileOf[r.object_id] = r.object_file; });
  var hasFiles = rowObjects.some(function(oid){ return rowObjects.some(function(other){ return other !== oid && fileOf[other] && fileOf[other] === fileOf[oid]; }); });
  var presence = {};
  entRows.forEach(function(r){ presence[r.object_id + '|' + r.entity_name] = r; });

  var thead = '<tr>'
    + (hasGroups ? '<th>group</th>' : '')
    + (hasFiles ? '<th>file</th>' : '')
    + '<th>' + escHtml(noun()) + '</th>'
    + cols.map(function(c) {
        return '<th class="text-center">' + escHtml(c.name)
          + '<br><span class="cs-chip-kind">' + escHtml(c.kind) + '</span></th>';
      }).join('')
    // The extent column exists only with a bounding mask.
    + (report.noun.bounded
        ? '<th class="text-end">' + escHtml(noun()) + ' ' + escHtml(terms.word)
          + ' <span class="unit">(' + terms.unit + ')</span></th>'
        : '')
    + '</tr>';
  var tbody = rowObjects.map(function(oid) {
    var gid = groupOf[oid] || '';
    var dot = gid ? dotHtml(groupColor(gid), 'lead') : '';
    var object = report.objects.find(function(r){ return r.object_id === oid; }) || {};
    var own = object.object_volume != null ? object.object_volume : object.object_area;
    return '<tr>'
      + (hasGroups ? '<td>' + dot + escHtml(gid) + '</td>' : '')
      + (hasFiles ? '<td>' + escHtml(fileOf[oid] || '') + '</td>' : '')
      + '<td>' + escHtml(oid || '(unnamed)') + '</td>'
      + cols.map(function(c) { return presenceCell(c, presence[oid + '|' + c.name], oid); }).join('')
      + (report.noun.bounded
          ? '<td class="text-end">' + (own != null ? (+own).toFixed(1) : '–') + '</td>'
          : '')
      + '</tr>';
  }).join('');
  setHtml('overview-table-wrap',
    '<div class="table-wrap"><table class="table table-sm table-hover mb-0">'
    + '<thead class="table-light">' + thead + '</thead><tbody>' + tbody + '</tbody></table></div>');
  foldLongTable(document.getElementById('overview-table-wrap'), rowObjects.length);
}

function presenceCell(col, row, oid) {
  if (!row) return '<td class="text-center cs-missing" title="' + escHtml(col.name)
    + ' not found for ' + escHtml(oid) + '">missing</td>';
  // A mask that is there but covers nothing is not the same as one that was not found, nor as one that is present.
  if (col.kind === 'mask') {
    return totalExtent(row) === 0
      ? '<td class="text-center cs-missing" title="' + escHtml(col.name) + ' is empty in ' + escHtml(oid) + '">empty</td>'
      : '<td class="text-center">✓</td>';
  }
  var n = row.instance_count;
  return '<td class="text-center">' + (n != null ? (+n).toLocaleString() : '–') + '</td>';
}

/** Count and total of each structure per object, as box panels in two rows with a column per structure. A mask has no count, so its columns come last. */
function structureTotals(host, o) {
  var groups = uniq(o.objects.map(function(oid){ return o.groupOf[oid]; }).filter(Boolean));
  var grouped = view.groupBy === 'group' && groups.length > 1;
  var inObjects = o.entRows.filter(function(r){ return o.objects.indexOf(r.object_id) >= 0; });
  var facets = facetsOf(inObjects);
  var count = { head: 'count', unit: '', value: function(r){ return r.instance_count != null ? +r.instance_count : null; } };
  var total = { head: 'total ' + o.terms.word, unit: o.terms.unit, value: totalExtent };
  var counted = o.entNames.filter(function(e) {
    return inObjects.some(function(r){ return r.entity_name === e && r.instance_count != null; });
  });
  var names = counted.concat(o.entNames.filter(function(e){ return counted.indexOf(e) < 0; }));

  var container = document.createElement('div');
  container.className = 'totals-card';
  if (grouped) {
    container.insertAdjacentHTML('beforeend', '<div class="totals-legend">' + groups.map(function(g) {
      return '<span><i style="background:' + groupColor(g) + '"></i>' + escHtml(g) + '</span>';
    }).join('') + '</div>');
  } else if (facets.many) {          // one colour per object: the key says which is which
    container.insertAdjacentHTML('beforeend', '<div class="totals-legend">' + facets.values.map(function(v) {
      return '<span><i style="background:' + gColor(v) + '"></i>' + escHtml(facets.labelOf(v)) + '</span>';
    }).join('') + '</div>');
  }
  var grid = document.createElement('div');
  grid.className = 'totals-grid';
  grid.style.gridTemplateColumns = '92px repeat(' + names.length + ', minmax(200px, 1fr))';
  container.appendChild(grid);
  // In the page before the charts are drawn, so that each takes the width of its cell.
  host.appendChild(container);

  var cellOf = function(html) {
    var cell = document.createElement('div');
    cell.className = 'totals-cell';
    if (html) cell.innerHTML = html;
    grid.appendChild(cell);
    return cell;
  };
  cellOf('');
  names.forEach(function(e) {
    var head = cellOf(escHtml(e));
    head.className = 'totals-head';
    head.style.borderTopColor = entColor(e);
  });
  [count, total].forEach(function(m) {
    var head = cellOf(escHtml(m.head) + (m.unit ? '<br><span class="unit">' + escHtml(m.unit) + '</span>' : ''));
    head.className = 'totals-row';
    names.forEach(function(e) {
      var cell = cellOf('');
      var have = inObjects.filter(function(r){ return r.entity_name === e && m.value(r) != null; });
      // One row per object, so these values are the units a test compares.
      var series = facets.split(have, { name: e, color: entColor(e) }).map(function(f) {
        var values = f.rows.map(m.value);
        return { name: f.name, label: f.label, color: f.color, values: values, units: values };
      }).filter(function(f){ return f.values.length; });
      distributionPanel(cell, { series: series, unit: m.unit || null, noun: noun(), width: 200, height: 170,
                                showFacetTicks: false, noSizeLine: true });
    });
  });
}

registerSection({ id: 'overview', order: 1, render: renderOverview });
