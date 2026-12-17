// Both instances of a contact are of the same structure, so the section is about one structure at a time.
// A group is a chain of contacts at the slider's gap and has a position like an instance.
// Its distance to a structure is its closest approach, the nearest any member gets.

/** Structures with a recorded contact and more than one instance to form a group from. */
function contactStructures() {
  var instances = {};
  report.instances.forEach(function(r) {
    instances[r.entity_name] = (instances[r.entity_name] || 0) + 1;
  });
  return uniq(report.contacts.map(function(e){ return e.entity_name; }).filter(Boolean))
    .filter(function(name){ return (instances[name] || 0) > 1; });
}

// Largest recorded gap; sizes the slider (0.5 µm when none is recorded).
function contactMaxGap() {
  var m = 0;
  report.contacts.forEach(function(e){ if (e.gap != null && e.gap > m) m = e.gap; });
  return m > 0 ? m : 0.5;
}

/** Union-find over one object's instances of one structure. An instance touching nothing is a group of one. */
function contactClusters(objectId, entity, thr) {
  var parent = {};
  var find = function(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  var ensure = function(k) { if (!(k in parent)) parent[k] = k; };
  report.instances.forEach(function(r) {
    if (r.entity_name !== entity) return;
    if (objectId !== undefined && r.object_id !== objectId) return;
    ensure(String(r.label_id));
  });
  report.contacts.forEach(function(e) {
    if (e.entity_name !== entity) return;
    if (objectId !== undefined && e.object_id !== objectId) return;
    if (e.gap == null || e.gap > thr) return;
    var ka = String(e.label_a), kb = String(e.label_b);
    ensure(ka); ensure(kb);
    parent[find(ka)] = find(kb);
  });
  var members = {};
  Object.keys(parent).forEach(function(k) {
    var root = find(k);
    (members[root] = members[root] || []).push(k);
  });
  var groups = Object.keys(members).map(function(r){ return members[r]; });
  return {
    groups: groups.filter(function(m){ return m.length > 1; }),
    sizes: groups.filter(function(m){ return m.length > 1; }).map(function(m){ return m.length; }),
    instances: Object.keys(parent).length
  };
}

/** Every group in scope as a row, positioned like an instance: its object and group, its size, one closest-approach column per target. */
function groupRows(scope, entity, thr) {
  // Not the distance to the same structure: for a group that is one of its own members.
  var targets = distCols(report.instances.filter(function(r){ return r.entity_name === entity; }))
    .filter(function(col){ return col !== 'distance_to_closest_same_type'; });
  var groupOf = groupOfObject();
  var rows = [];
  scope.forEach(function(oid) {
    var byLabel = {};
    report.instances.forEach(function(r) {
      if (r.entity_name === entity && r.object_id === oid) byLabel[String(r.label_id)] = r;
    });
    contactClusters(oid, entity, thr).groups.forEach(function(members) {
      var row = { object_id: oid, group_id: groupOf[oid], size: members.length };
      targets.forEach(function(col) {
        var closest = Infinity;
        members.forEach(function(label) {
          var member = byLabel[label];
          if (!member) return;
          var v = member[col];
          if (v != null && isFinite(v) && v < closest) closest = v;
        });
        if (isFinite(closest)) row[col] = closest;
      });
      rows.push(row);
    });
  });
  return { rows: rows, targets: targets };
}

/** Every group scored against groups of its own size from the same object's instances. `<target>__reach` keeps the distance beside the score. */
function groupBaselineRows(scope, entity, thr) {
  var built = groupRows(scope, entity, thr);
  var pool = {};
  report.instances.forEach(function(r) {
    if (r.entity_name !== entity || scope.indexOf(r.object_id) < 0) return;
    var byTarget = pool[r.object_id] = pool[r.object_id] || {};
    built.targets.forEach(function(col) {
      var v = r[col];
      if (v == null || !isFinite(v)) return;
      (byTarget[col] = byTarget[col] || []).push(v);
    });
  });
  var rows = built.rows.map(function(group) {
    var out = { object_id: group.object_id, group_id: group.group_id, size: group.size };
    built.targets.forEach(function(col) {
      var distances = (pool[group.object_id] || {})[col];
      if (!distances) return;
      var score = baselineScore(distances, group.size, group[col]);
      if (score == null) return;
      out[col] = score * 100;
      out[col + '__reach'] = group[col];
    });
    return out;
  });
  return { rows: rows, targets: built.targets };
}

/** The key an instance goes by in contact groups and in the edges between them: its structure and its label. */
function instanceKey(item) {
  return item.entity + '|' + item.label;
}

/** Union-find over one object's contact edges: which instances chain at this gap. Every drawn instance is seeded, so one touching nothing is a singleton. */
function contactGroups(instances, edges) {
  var parent = new Map();
  var find = function(key) {
    while (parent.get(key) !== key) {
      parent.set(key, parent.get(parent.get(key)));
      key = parent.get(key);
    }
    return key;
  };
  var union = function(a, b) {
    var ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const key of instances) parent.set(key, key);
  for (const edge of edges) {
    if (parent.has(edge.a) && parent.has(edge.b)) union(edge.a, edge.b);
  }
  var members = new Map();
  for (const key of instances) {
    var root = find(key);
    members.set(root, (members.get(root) || 0) + 1);
  }
  return { rootOf: function(key){ return find(key); },
           sizeOfRoot: function(root){ return members.get(root) || 1; } };
}

/** Each group's closest approach to each of `columns` (an item's `vals`), and for two the larger. Null for an instance touching nothing. Returns `{ values: Map(root -> reach), groups }`. */
function groupReachOf(items, edges, columns) {
  var groups = contactGroups(items.map(instanceKey), edges), best = new Map();
  items.forEach(function(item) {
    var root = groups.rootOf(instanceKey(item));
    var row = best.get(root);
    if (!row) { row = []; for (var j = 0; j < columns; j++) row.push(Infinity); best.set(root, row); }
    (item.vals || []).forEach(function(v, j){ if (v !== null && isFinite(v) && v < row[j]) row[j] = v; });
  });
  var values = new Map();
  best.forEach(function(row, root) {
    var done = groups.sizeOfRoot(root) >= 2 && row.length && row.every(isFinite);
    values.set(root, done ? Math.max.apply(null, row) : null);
  });
  return { values: values, groups: groups };
}

/** The closest approach half of the random groups of size k get beyond: the chance level a group is scored against. `pool` is sorted;
 *  the score falls as the reach grows, so the first value scoring 0.5 or less is found by halving. */
function typicalReach(pool, k) {
  var low = 0, high = pool.length - 1;
  while (low < high) {
    var middle = (low + high) >> 1;
    if (baselineScore(pool, k, pool[middle]) <= 0.5) high = middle;
    else low = middle + 1;
  }
  return pool[low];
}

/** For each group of `reach` (from groupReachOf): the share of same-size groups it beats in percent, its closest approach, and the typical one for its size. `pool` is one object's instance distances to the target. */
function groupScoresOf(reach, pool) {
  var typical = {}, scores = new Map();
  pool = pool.slice().sort(function(a, b){ return a - b; });
  reach.values.forEach(function(v, root) {
    var k = reach.groups.sizeOfRoot(root), score = v === null ? null : baselineScore(pool, k, v);
    if (score === null) { scores.set(root, null); return; }
    if (!(k in typical)) typical[k] = typicalReach(pool, k);
    scores.set(root, { score: score * 100, reach: v, size: k, typical: typical[k] });
  });
  return { scores: scores, groups: reach.groups };
}
