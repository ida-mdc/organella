// The report asked in the ways every part of the page needs: its objects, structures and groups, and whether a column holds anything.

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

function hasValue(rows, col) {
  return rows.some(function(r){ return r[col] != null && isFinite(r[col]); });
}

function numOrNull(v) { return v === null || v === undefined ? null : Number(v); }
