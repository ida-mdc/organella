

var _ctInited = false;

/** A report was opened: its controls are filled again. */
function contactsReset() { _ctInited = false; }

/** Fill the structure selector and the gap slider; return the structure chosen (the select is rebuilt, so do not read it back). */
function initContactsControls() {
  var sel = document.getElementById('ct-pair');
  var previous = sel.value;
  var structures = contactStructures();
  sel.innerHTML = structures.map(function(s) {
    return '<option value="' + escHtml(s) + '">' + escHtml(s) + '</option>';
  }).join('');
  var chosen = structures.indexOf(previous) >= 0 ? previous
    : structures.indexOf(view.statsEntity) >= 0 ? view.statsEntity
    : structures[0];
  sel.value = chosen;
  // Structures as pills pinned under the top bar, as in the structure section.
  structurePills(document.getElementById('ct-pills'), structures.map(function(name) {
    return { name: name, label: name, colour: entColor(name), note: null };
  }), function(name){ return name === chosen; }, function(name) {
    sel.value = name;
    renderContacts();
    repinToRedrawnChart();
  });

  // The slider spans the recorded gaps. It starts at a quarter of the range: at the maximum everything links into a few giant groups.
  var maxGap = contactMaxGap();
  var slider = document.getElementById('ct-thr');
  slider.max = maxGap;
  slider.step = maxGap / 100;
  setText('ct-thr-max', fmtGap(maxGap) + ' ' + U.len + ' (max recorded)');
  setText('ct-thr-end', fmtGap(maxGap) + ' ' + U.len + ', the furthest recorded');
  if (!_ctInited) {
    slider.value = maxGap * 0.25;
    setText('ct-thr-val', fmtGap(maxGap * 0.25));
    _ctInited = true;
    sel.onchange = function(){ renderContacts(); repinToRedrawnChart(); };
    slider.oninput = function() {
      setText('ct-thr-val', fmtGap(+this.value));
      renderContacts();
      syncViewerGap(+this.value);
    };
  } else if (+slider.value > maxGap) {
    slider.value = maxGap;
    setText('ct-thr-val', fmtGap(maxGap));
  }
  return chosen;
}

function renderContacts() {
  var section = document.getElementById('s-groups');
  if (!contactStructures().length) { section.classList.add('d-none'); return; }
  section.classList.remove('d-none');
  var entity = initContactsControls();
  var thr = +document.getElementById('ct-thr').value;
  if (!entity) { section.classList.add('d-none'); return; }
  var named = dataName(entity);

  // The example uses the reader's own structures. No articles: "a granules" would be wrong.
  setHtml('ct-subtitle',
    'A contact group is a set of ' + named + ' that touch, directly or through others in the chain. '
    + named + ' closer than the chosen gap belong to one group; one with none that close stands alone.');
  setHtml('ct-coverage', coverageNote('contacts'));

  var scope = uniq(filteredInstances().filter(function(r){ return r.entity_name === entity; })
                                      .map(function(r){ return r.object_id; }));
  if (!scope.length) scope = uniq(report.objects.filter(inScope).map(function(r){ return r.object_id; }));

  setHtml('ct-summary', '');
  setText('ct-count', 'within ' + fmtGap(thr) + ' ' + U.len + ' · ' + scope.length + ' '
    + noun(scope.length !== 1) + ' in scope');

  renderGroupSizes(scope, entity, thr, named);
  renderGroupReach(scope, entity, thr, named);
  renderGroupBaseline(scope, entity, thr, named);
}

/** How large the groups get, and the share of instances in one. The share is one number per object, so it gets a bracket. */
function renderGroupSizes(scope, entity, thr, named) {
  var wrap = document.getElementById('ct-compare-wrap');
  var groupOf = groupOfObject('(no group)');
  // One row per object: its group sizes, and its own share of instances in a group.
  var perObject = scope.map(function(oid) {
    var c = contactClusters(oid, entity, thr);
    var grouped = c.sizes.reduce(function(a, b){ return a + b; }, 0);
    return { object_id: oid, group_id: groupOf[oid], sizes: c.sizes,
             instances: c.instances, grouped: grouped,
             share: c.instances ? 100 * grouped / c.instances : 0,
             largest: c.sizes.reduce(function(m, v){ return Math.max(m, v); }, 0) };
  });
  if (!perObject.length) { wrap.classList.add('d-none'); return; }
  wrap.classList.remove('d-none');

  var facets = facetsOf(perObject);
  setHtml('ct-compare-title', 'How large do the ' + named + ' groups get?');
  setHtml('ct-compare-desc',
    '<b>Left:</b> how many instances chain into one group. <b>Right:</b> the share of '
    + named + ' instances that reach another, of all ' + named + ' instances including those that touch nothing.');
  setHtml('ct-legend', !facets.many ? '' : facets.values.map(function(v) {
    return legendItem(gColor(v), escHtml(v));
  }).join(''));
  drawGroupSizeCharts(document.getElementById('ct-compare-charts'), perObject, facets, entity);
  groupSizesTable(document.getElementById('ct-compare-table'), perObject, entity);
}

/** Left, how large the groups are; right, the share of instances in one, a point per object. */
function drawGroupSizeCharts(chartsEl, perObject, facets, entity) {
  chartsEl.innerHTML = '';
  // Group sizes pooled per facet to draw; one median per object to test on.
  var sizeSeries = facets.split(perObject, { name: entity, color: entColor(entity) })
    .map(function(f) {
      var medians = f.rows.map(function(r) {
        return r.sizes.length
          ? quantileSorted(r.sizes.slice().sort(function(a, b){ return a - b; }), 0.5) : null;
      }).filter(function(v){ return v != null; });
      return { name: f.name, label: f.label, color: f.color,
               values: f.rows.reduce(function(all, r){ return all.concat(r.sizes); }, []),
               units: medians };
    }).filter(function(f){ return f.values.length; });
  if (sizeSeries.length) {
    distributionPanel(chartsEl, {
      series: sizeSeries, title: entity + ' per group (groups of 2+)',
      unit: 'instances', noun: 'group', width: 340, height: 268,
      showFacetTicks: !facets.many,
      help: 'How many instances chained together into one group at the current gap.',
      explain: groupSpec(entity, 'size')
    });
  } else {
    chartsEl.innerHTML = '<div class="text-muted small">No groups of 2+ at this gap.</div>';
  }
  // The share, one point per object: the level a condition has replicates at.
  distributionPanel(chartsEl, {
    series: facets.valuesOf(perObject, 'share', { name: entity, color: entColor(entity) }),
    title: '% of ' + entity + ' reaching another', unit: '%', noun: noun(),
    width: 340, height: 268, showFacetTicks: !facets.many,
    // Out of a hundred.
    range: [0, 104], explain: groupSpec(entity, 'share')
  });
}

/** The numbers behind both charts, one row per object, folded away. */
function groupSizesTable(tableEl, perObject, entity) {
  var share = function(part, whole) {
    return whole ? (part + ' <span class="text-muted" style="font-size:.7em">'
      + fmtPct(part, whole) + '</span>') : '–';
  };
  var rows = perObject.slice().sort(function(a, b) {
    return String(a.group_id).localeCompare(String(b.group_id))
      || String(a.object_id).localeCompare(String(b.object_id));
  });
  var hasGroups = groupNames().length > 0;
  tableEl.replaceChildren();
  perObjectFold(tableEl, 'Show the numbers for each ' + noun(), function(body) {
    body.innerHTML = '<table class="table table-sm table-hover mb-0" style="min-width:420px">'
      + '<thead class="table-light"><tr>'
      + (hasGroups ? '<th>group</th>' : '')
      + '<th>' + escHtml(noun()) + '</th><th class="text-end">' + escHtml(entity) + ' (n)</th>'
      + '<th class="text-end">reaching another</th><th class="text-end">groups (≥2)</th>'
      + '<th class="text-end">largest</th><th class="text-end">mean size</th></tr></thead><tbody>'
      + rows.map(function(r) {
          var mean = r.sizes.length
            ? r.sizes.reduce(function(a, b){ return a + b; }, 0) / r.sizes.length : 0;
          return '<tr>'
            + (hasGroups ? '<td><span style="display:inline-block;width:.7em;height:.7em;'
                + 'border-radius:2px;background:' + groupColor(r.group_id)
                + ';margin-right:.4em"></span>' + escHtml(r.group_id) + '</td>' : '')
            + '<td>' + escHtml(r.object_id) + '</td>'
            + '<td class="text-end">' + r.instances + '</td>'
            + '<td class="text-end">' + share(r.grouped, r.instances) + '</td>'
            + '<td class="text-end">' + r.sizes.length + '</td>'
            + '<td class="text-end">' + (r.largest || '–') + '</td>'
            + '<td class="text-end">' + (mean ? mean.toFixed(1) : '–') + '</td></tr>';
        }).join('')
      + '</tbody></table>';
  });
}

/** Where the groups sit: the instance section's two questions asked of groups. A group's distance is its closest approach, the nearest any member gets. */
function renderGroupReach(scope, entity, thr, named) {
  var farWrap = document.getElementById('ct-far-wrap');
  var bothWrap = document.getElementById('ct-both-wrap');
  var farEl = document.getElementById('ct-far-charts');
  var bothEl = document.getElementById('ct-both-charts');
  farEl.innerHTML = '';
  bothEl.innerHTML = '';

  var built = groupRows(scope, entity, thr);
  var rows = built.rows;
  var targets = built.targets.filter(function(col){ return hasValue(rows, col); });
  if (!rows.length || !targets.length) {
    farWrap.classList.add('d-none');
    bothWrap.classList.add('d-none');
    return;
  }
  var facets = facetsOf(rows);
  var fallback = { name: entity + ' groups', color: entColor(entity) };

  farWrap.classList.remove('d-none');
  setHtml('ct-far-label', 'How far is each ' + named + ' group from other structures?');
  setHtml('ct-far-desc',
    'One value per group: its <b>closest approach</b> to that structure, the nearest any of'
    + ' its members gets. ' + fmtCount(rows.length) + ' group'
    + (rows.length === 1 ? '' : 's') + ' of 2+ at the current gap.');
  orderDistDims(targets).forEach(function(col) {
    distributionPanel(farEl, {
      series: facets.valuesOf(rows, col, fallback),
      title: entity + ' group to ' + distColLabel(col), unit: U.len, noun: 'group',
      // Not the instance help text, which talks about instance voxels.
      help: 'The nearest any member of the group gets to ' + dataName(distColLabel(col))
        + '. 0 means the group overlaps it somewhere.',
      showFacetTicks: !facets.many, explain: groupSpec(entity, 'reach', [col])
    });
  });

  if (targets.length >= 2) {
    bothWrap.classList.remove('d-none');
    setHtml('ct-both-label', 'Is each ' + named + ' group close to two structures at once?');
    setHtml('ct-both-desc',
      'One panel per pair. The curve is the cumulative share of groups by the larger of their two'
      + ' closest approaches, the distance at which a group reaches both.');
    pairPanels(bothEl, {
      series: facets.split(rows, fallback), dims: orderDistDims(targets), noun: 'group',
      entity: entity
    });
  } else {
    bothWrap.classList.add('d-none');
  }
}

/**
 * Each group scored against random groups of its own size from the same object, so 50% is chance at every size.
 * No bracket: groups of one object are not independent. The distances behind the scores stay under the panel.
 */
function renderGroupBaseline(scope, entity, thr, named) {
  var wrap = document.getElementById('ct-baseline-wrap');
  var host = document.getElementById('ct-baseline-charts');
  host.innerHTML = '';

  var built = groupBaselineRows(scope, entity, thr);
  var targets = built.targets.filter(function(col){ return hasValue(built.rows, col); });
  if (!built.rows.length || !targets.length) {
    wrap.classList.add('d-none');
    return;
  }
  wrap.classList.remove('d-none');
  var facets = facetsOf(built.rows);
  var fallback = { name: entity + ' groups', color: entColor(entity) };

  setHtml('ct-baseline-label',
    'Are groups of ' + named + ' instances forming bridges to other structures?');
  setHtml('ct-baseline-desc',
    'Each group is scored against random groups of its own size from the same ' + noun() + '.'
    + ' The dotted line is the level of chance; above it a group reaches closer than its size explains.');

  orderDistDims(targets).forEach(function(col) {
    var series = facets.valuesOf(built.rows, col, fallback);
    if (!series.length) return;
    // The concrete distances behind the scores, per facet, in the same order.
    var footnote = facets.split(built.rows, fallback).map(function(f) {
      var reaches = f.rows.map(function(r){ return r[col + '__reach']; })
                          .filter(function(v){ return v != null && isFinite(v); })
                          .sort(function(a, b){ return a - b; });
      if (!reaches.length) return '';
      return '<span class="fit-note-item">' + dotHtml(f.color)
        + escHtml(f.label) + ' median '
        + quantileSorted(reaches, 0.5).toPrecision(3) + ' ' + U.len + '</span>';
    }).filter(Boolean).join(' ');
    distributionPanel(host, {
      series: series, title: entity + ' group to ' + distColLabel(col),
      unit: '% of same-size groups beaten',
      noun: 'group', showFacetTicks: !facets.many, range: [0, 104], reference: 50,
      noSignificance: true, width: 300, explain: groupSpec(entity, 'baseline', [col]),
      footnote: footnote ? '<div class="fit-note">' + footnote + '</div>' : ''
    });
  });
}

registerSection({ id: 'groups', order: 4, render: renderContacts });
