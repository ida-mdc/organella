// A spec is a chart's description of itself. The viewer draws the same quantity on one object.
// It is data: the chart says what it is, the viewer decides how to draw it.
//
//   kind   'metric'    one column of an instance, coloured on the instances
//          'distance'  the same, to a target structure (which is drawn faint behind)
//          'both'      the larger of two distances: close to two structures at once
//          'group'     contact groups at the contacts slider's gap
//          'polarity'  the reference axis and the directions measured against it
//          'structure' one whole-structure mask, on its own

/** Two panels are the same panel when their specs agree on what they are about. */
function explainKey(spec) {
  return [spec.kind, spec.aspect || '', spec.entity || '', spec.metric || '',
          (spec.targets || []).join(','), spec.ref || '', spec.structure || '',
          spec.objectId || '', spec.radius || '', spec.connected ? 'connected' : ''].join('|');
}

/** The structures a spec needs loaded, besides the mask that bounds the object. */
function explainEntities(spec) {
  var names;
  if (spec.kind === 'polarity' && (spec.aspect === 'map' || spec.aspect === 'cellmap')) {
    names = polarSubjects(spec.ref).concat([spec.ref]);
  } else if (spec.kind === 'polarity') names = [spec.structure, spec.ref];
  else names = [spec.entity].concat(spec.targets || []);
  var bounding = boundingMaskName();
  if (bounding) names.push(bounding);
  return uniq(names.filter(Boolean));
}

/** The structures drawn solid; every other loaded one is drawn faint behind them. */
function explainShown(spec) {
  if (spec.kind === 'polarity' && (spec.aspect === 'map' || spec.aspect === 'cellmap')) {
    return new Set(polarSubjects(spec.ref).concat([spec.ref]));
  }
  return new Set(spec.kind === 'polarity' ? [spec.structure, spec.ref] : [spec.entity]);
}

/** One instance's value from the joined columns: the larger of two for 'both', null if either is missing. */
function explainedValue(maps, key) {
  var values = maps.map(function(m){ return key in m ? m[key] : null; });
  if (values.some(function(v){ return v === null; })) return null;
  return Math.max.apply(null, values);
}

/** The report columns whose value colours the instances: one, or two for 'both'. */
function explainValueCols(spec) {
  return spec.metrics || (spec.metric ? [spec.metric] : []);
}

function objectHasStructure(objectId, name) {
  var matches = function(r){ return String(r.object_id) === String(objectId) && r.entity_name === name; };
  return report.instances.some(matches) || report.ents.some(matches);
}

/** Which structure a distance column measures to, whichever end or mean of it. */
function targetOfColumn(col) {
  var found = null;
  report.distTargets.forEach(function(t) {
    var c = distColumnsFor(t);
    if (c.min === col || c.mean === col || c.end === col) found = t;
  });
  return found;
}

// What each kind of chart says about itself: what is drawn, no figures. The viewer's readout has the counts.

function metricSpec(entity, col) {
  var label = labelFor(col);
  var named = dataName(entity);
  return { kind: 'metric', entity: entity, metric: col, valueLabel: label,
           unit: axisColUnit(col) || '',
           title: entity + ' · ' + label.replace(/ \(.*\)$/, ''),
           text: 'Every ' + named + ' instance of this ' + noun() + ', coloured by its '
             + escHtml(label.replace(/ \(.*\)$/, '').toLowerCase()) + '.' };
}

function distanceSpec(entity, col) {
  var target = targetOfColumn(col);
  var tip = /_end_/.test(col);
  var named = dataName(entity);
  var spec = { kind: 'distance', entity: entity, metric: col, unit: U.len,
               targets: target ? [target] : [] };
  spec.valueLabel = labelFor(col);
  spec.title = entity + (tip ? ' ends' : '') + ' to ' + (target || distColLabel(col));
  spec.text = target
    ? 'Every ' + named + ' instance is shaded by the distance '
      + (tip ? 'of its nearest end' : 'of its nearest point') + ' to ' + dataName(target)
      + '. Magenta is near, cyan is far. '
      + dataName(target) + ' is see-through, in amber. The slider keeps the instances within a distance. ' + reachSentence()
    : 'Every ' + named + ' instance is shaded by the distance to the nearest other '
      + named + '. Magenta is near, cyan is far. The slider keeps the instances within a distance. ' + reachSentence();
  return spec;
}

/** Connected or not: the same measurement as the distance, but drawn as two colours, the instances within the page's gap of the target and the rest. */
function connectedSpec(entity, col) {
  var spec = distanceSpec(entity, col);
  var target = targetOfColumn(col);
  var named = dataName(entity);
  spec.connected = true;
  spec.title = entity + ' connected to ' + (target || distColLabel(col));
  spec.text = 'Every ' + named + ' instance within the set distance of ' + (target ? dataName(target) : 'the nearest other ' + named)
    + ' is coloured, the rest are grey. ' + (target ? dataName(target) + ' is see-through, in amber. ' : '')
    + 'The distance is the one set above the charts; moving it changes which instances are connected. ' + reachSentence();
  return spec;
}

/** Which structures can be shown connected or not, and to which: `{ structure: [targets] }`, from the distances the instances carry. */
function connectChoices() {
  var found = {};
  report.instances.forEach(function(r) {
    report.distTargets.forEach(function(t) {
      var col = distColumnsFor(t).min;
      if (r[col] == null || !isFinite(r[col])) return;
      var mine = found[r.entity_name] = found[r.entity_name] || [];
      if (mine.indexOf(t) < 0) mine.push(t);
    });
  });
  return found;
}

/** The furthest recorded distance of a structure's instances to a target, which is where the gap slider ends. */
function connectTop(entity, target) {
  var col = distColumnsFor(target).min, top = 0;
  report.instances.forEach(function(r) {
    if (r.entity_name === entity && r[col] != null && isFinite(r[col]) && r[col] > top) top = r[col];
  });
  return top;
}

/** The distance in µm below which a connected view counts an instance as connected: the one set on the page. */
function connectedGapUm(spec) {
  var gap = scene.state.connectGaps[spec.entity];
  return gap == null ? null : gap;
}

function bothSpec(entity, colA, colB) {
  // The nearest of the structure's own kind has no target but itself.
  var own = 'distance_to_closest_same_type';
  var a = colA === own ? entity : targetOfColumn(colA);
  var b = colB === own ? entity : targetOfColumn(colB);
  var named = dataName(entity);
  return { kind: 'both', entity: entity, metric: colA + '+' + colB, metrics: [colA, colB],
           targets: [a, b].filter(Boolean), unit: U.len,
           valueLabel: 'Distance to the further of ' + (a || colA) + ' and ' + (b || colB) + ' (' + U.len + ')',
           title: entity + ' near ' + (a || colA) + ' and ' + (b || colB),
           text: 'Each ' + named + ' instance is shaded by the larger of its distances to '
             + dataName(a || colA) + ' and to ' + dataName(b || colB) + '. Magenta is near both,'
             + ' cyan is far from at least one. The two structures are see-through, in amber.'
             + ' The slider keeps the instances within a distance of both.' };
}

/** Whether a group aspect is about how close a group gets to a structure: `reach`, `both` and `baseline`. `size` and `share` are not. */
function groupHasReach(aspect) {
  return aspect === 'reach' || aspect === 'both' || aspect === 'baseline';
}

function groupSpec(entity, aspect, cols) {
  aspect = aspect || 'size';
  var named = dataName(entity);
  var targets = (cols || []).map(function(c){ return targetOfColumn(c); }).filter(Boolean);
  var spec = { kind: 'group', aspect: aspect, entity: entity, metrics: cols || null,
               metric: (cols || []).join('+') || null, targets: targets, unit: U.len };
  var gap = ' Instances closer than the gap chain into a group. The slider is the chart’s gap.';
  if (aspect === 'share') {
    spec.title = '% of ' + entity + ' reaching another';
    spec.text = 'Each ' + named + ' instance in a group of two or more is drawn in its own colour; one that touches nothing is dim.' + gap;
  } else if (aspect === 'baseline') {
    var tb = targets[0];
    spec.valueLabel = 'Same-size groups beaten (%)';
    spec.title = entity + ' group to ' + (tb || (cols && cols[0]) || 'a structure');
    spec.text = 'Each group of ' + named + ' is compared with random groups of its own size from this ' + noun()
      + '. Cyan groups reach ' + dataName(tb || 'the structure') + ' closer than their size explains, magenta ones further.'
      + ' Pick a group to see its nearest member against that of a random group of its size.'
      + ' ' + dataName(tb || 'It') + ' is see-through, in amber. Instances touching nothing stay faint.' + gap;
  } else if (aspect === 'reach') {
    var t = targets[0];
    spec.valueLabel = 'Closest approach of the group to ' + (t || 'the structure') + ' (' + U.len + ')';
    spec.title = entity + ' group to ' + (t || (cols && cols[0]) || 'a structure');
    spec.text = 'Each group of ' + named + ' is shaded by its closest approach to ' + dataName(t || 'the structure')
      + ': the nearest any member gets. Magenta is near, cyan is far. '
      + dataName(t || 'It') + ' is see-through, in amber. Instances touching nothing stay faint.'
      + gap;
  } else if (aspect === 'both') {
    spec.valueLabel = 'Closest approach to the further of ' + targets.join(' and ') + ' (' + U.len + ')';
    spec.title = entity + ' groups near ' + targets.join(' and ');
    spec.text = 'Each group of ' + named + ' is shaded by the larger of its closest approaches to '
      + targets.map(dataName).join(' and ') + '. Magenta is near both. The'
      + ' two structures are see-through, in amber.' + gap;
  } else {
    spec.title = entity + ' groups';
    spec.text = 'Each group of ' + named + ' is shown on its own, coloured by its size on the scale below the ' + noun() + ','
      + ' with everything else grey. The groups play through largest first.' + gap;
  }
  return spec;
}

function structureSpec(entity) {
  return { kind: 'structure', entity: entity, title: 'The whole ' + entity,
           text: 'The ' + dataName(entity) + ' as one shape in this ' + noun() + '.' };
}

/** The polarity charts share one picture, the centre and the arrow to the reference; each adds its own. */
function polaritySpec(structure, ref, aspect, objectId, radius) {
  var named = dataName(structure);
  var common = 'From the ' + noun() + ' centre (the dot), the grey arrow points at '
    + dataName(ref) + '. That direction is 0°. ';
  var tail = {
    angle: 'The ' + named + ' in the chosen wedge of angles are solid, the rest faint.'
      + ' The slider steps round the wedges. The thick dark arrow is the average direction, with length R.',
    index: 'Each dot is one ' + named + '. The orange arrow is their average direction, with length R.'
      + ' The orange dot where it reaches along the grey arrow is V.'
      + ' The slider moves every instance to the same distance.',
    where: 'Each dot is one ' + named + '. The slider lays them flat into the chart: the angle from the grey arrow'
      + ' becomes the place across, the distance from the centre the height.',
    map: 'Each dot is one instance, in its structure’s colour. The slider turns the '
      + noun() + ' into the plot. Each instance is swung round the grey arrow into one half plane, keeping its angle to the arrow and its distance.'
      + ' The instances of each structure then gather into one diamond, their average.'
      + ' The ring on the chart marks this ' + noun() + '’s diamonds; the faint ones are the rest of its group.',
    cellmap: 'Each dot is one ' + named + '. The slider lays the ' + noun() + ' flat into the full circle:'
      + ' each instance is projected onto a plane through the grey arrow; its angle in that plane is its angle round the circle,'
      + ' its distance from the centre the radius. Up in that plane is arbitrary.'
  };
  return { kind: 'polarity', structure: structure, ref: ref, aspect: aspect,
           objectId: objectId || null, radius: radius || 'centre',
           title: (aspect === 'map' || aspect === 'cellmap' ? 'Every structure' : structure) + ' towards ' + ref,
           text: common + tail[aspect] };
}
