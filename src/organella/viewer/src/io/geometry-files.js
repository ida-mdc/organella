/** Objects the report says have geometry, whether or not it has been handed over. */
function objectsClaimingGeometry() {
  return report.objects.filter(function(r){ return r.mesh_geometry_file != null; });
}

/** Every file in a dropped/chosen directory tree that is an object's geometry. */
function geometryFilesIn(fileList, named) {
  return [...fileList].filter(function(f) {
    // A folder is a whole tree: pick geometry by name. Chosen or dropped files are taken as meant; the object is read from the file.
    return named ? /\.parquet$/i.test(f.name)
                 : /(^|\/)geometry\.parquet$/.test(f.webkitRelativePath || f.name);
  });
}

/** The registered name DuckDB reports for a file: the last path segment. */
function registeredNameOf(path) { return String(path).split('/').pop(); }

/** Register a directory of geometry files and ask each which object it holds. The id is read from the file, so a renamed folder still lines up. */
async function useGeometryFiles(fileList, named) {
  var files = geometryFilesIn(fileList, named);
  if (!files.length) {
    throw new Error('No geometry found there. Pick the report_meshes directory a '
      + '--with-mesh run wrote (it holds one folder per object), or the '
      + 'geometry.parquet files themselves.');
  }
  var db = await getDuckDB();
  var registered = [];
  for (var i = 0; i < files.length; i++) {
    var name = 'geom_' + i + '_' + Math.random().toString(36).slice(2) + '.parquet';
    await db.registerFileBuffer(name, new Uint8Array(await files[i].arrayBuffer()));
    registered.push(name);
  }
  var owners = await queryRows(geometryOwnersSql(registered));
  var groupOf = groupOfObject();
  // Everything under a geometry file's folder (its tiles/) is kept with the entry, by path.
  var beside = {};
  files.forEach(function(f, i) {
    var path = f.webkitRelativePath || '';
    var folder = path.slice(0, path.lastIndexOf('/') + 1);
    var siblings = {};
    [...fileList].forEach(function(other) {
      var p = other.webkitRelativePath || '';
      if (folder && p.indexOf(folder) === 0) siblings[p.slice(folder.length)] = other;
    });
    beside[registeredNameOf(registered[i])] = siblings;
  });
  report.geometry = owners.map(function(r) {
    return { id: String(r.id), group: groupOf[String(r.id)], path: String(r.filename),
             meshes: { files: beside[registeredNameOf(String(r.filename))] || {} } };
  }).sort(function(a, b){ return a.id.localeCompare(b.id); });
  return report.geometry;
}

/**
 * Read the geometry over HTTP from `<base>/<object_id>/geometry.parquet`.
 * Resolved against the report's URL, or the page's for a report handed over as a file. Made absolute because DuckDB passes the string to XMLHttpRequest.
 */
async function useGeometryBase(base) {
  var db = await getDuckDB();
  var against = report.url || window.location.href;
  var trimmed = new URL(String(base).replace(/\/+$/, '') + '/', against).href;
  report.geometry = [];
  for (const object of objectsClaimingGeometry()) {
    var name = 'geom_url_' + object.object_id.replace(/[^A-Za-z0-9_.-]/g, '_') + '.parquet';
    // directIO reads by byte range. DuckDB-wasm decides from a probe whether the host answers ranges (see `getDuckDB`); a host that fails is read whole.
    await db.registerFileURL(name,
      trimmed + encodeURIComponent(object.object_id) + '/geometry.parquet',
      _duckdbModule.DuckDBDataProtocol.HTTP, true);
    report.geometry.push({ id: object.object_id, group: object.group_id, path: name,
                    meshes: { url: trimmed + encodeURIComponent(object.object_id) + '/' } });
  }
  return report.geometry;
}

/** `<name>_meshes/` beside a report URL: what `process --with-mesh` writes next to it. */
function defaultGeometryBase(reportUrl) {
  var name = reportUrl.split('/').pop().split('?')[0].split('#')[0];
  var stem = name.replace(/\.parquet$/i, '');
  return stem ? stem + '_meshes' : null;
}

function hasGeometry() { return report.geometry.length > 0; }

/** The geometry of these objects as one queryable source. */
function sourceOf(objects, byName) {
  // `byName` lets files with and without a column be read together: the ones without it give NULL.
  return 'read_parquet([' + objects.map(function(o){ return esc(o.path); }).join(', ') + ']' + (byName ? ', union_by_name = true' : '') + ')';
}

// A row has a surface (a volume) or an outline (a plane); surface_kind says mesh, ellipsoid or tube. SURFACE_BUILDERS makes positions and indices.
var HAS_GEOMETRY_SQL = '("surface" IS NOT NULL OR "outline" IS NOT NULL)';

// The size to rank by, whichever the object has. Both columns exist in every geometry file.
var GEOMETRY_SIZE_SQL = 'COALESCE("volume_um3", "area_um2")';

// The queries the geometry sections build. The Python suite runs every one through DuckDB, so a binder error fails a test.

/** Which object each registered geometry file holds. */
function geometryOwnersSql(files) {
  return 'SELECT DISTINCT "object_id" AS id, filename FROM read_parquet(['
    + files.map(esc).join(', ') + '], filename = true)';
}

/** What is in an object's geometry file, and how big: the cheap query. */
function sceneSummarySql(source) {
  return 'SELECT "entity_name" AS name, "row_type" AS row_type, COUNT(*) AS n,'
    + ' SUM("surface_elements") AS faces'
    + ' FROM ' + source + ' WHERE ' + HAS_GEOMETRY_SQL
    + ' GROUP BY 1, 2 ORDER BY 1';
}

/** The widest gap any pair in this object was recorded at, which sizes the gap slider. */
function sceneGapSql(source) {
  return 'SELECT MAX("gap_um") AS widest FROM ' + source + " WHERE \"row_type\" = 'contact'";
}

/** The geometry to draw: the largest instances of the chosen structures, bounded, with the colouring and explode columns. */
function sceneGeometrySql(source, names, metricCols, withLevels) {
  return 'SELECT "entity_name" AS entity, "row_type" AS row_type, "label_id" AS label, '
    + metricCols.map(function(m){ return '"' + m + '"'; }).join(', ')
    // multires only where the file has the column; older files fail on it.
    + ', "surface" AS surface, "surface_kind" AS surface_kind, "outline" AS outline'
    + (withLevels ? ', "multires" AS multires' : '')
    + ' FROM ' + source
    + ' WHERE ' + HAS_GEOMETRY_SQL
    + ' AND "entity_name" IN (' + names.map(esc).join(', ') + ')'
    // Every structure with geometry is read, biggest first.
    + ' ORDER BY ' + GEOMETRY_SIZE_SQL + ' DESC NULLS LAST';
}

/** The contact edges at one gap, which is what "colour by contact group" unions over. */
function sceneEdgesSql(source, gap) {
  return 'SELECT "entity_a" AS ea, "label_a" AS la, "entity_b" AS eb, "label_b" AS lb'
    + ' FROM ' + source
    + " WHERE \"row_type\" = 'contact' AND \"gap_um\" <= " + Number(gap);
}

/** One structure's drawable shapes that have the gallery's metric. `rowType` picks label instances or whole-structure masks. */
function galleryWhereSql(entity, metric, rowType) {
  return ' WHERE "row_type" = ' + esc(rowType || 'instance') + ' AND ' + HAS_GEOMETRY_SQL
    + ' AND "entity_name" = ' + esc(entity) + ' AND isfinite("' + metric + '")';
}

/** How many there are in total, which is what the caption is a fraction of. */
function galleryCountSql(source, entity, metric, rowType) {
  return 'SELECT COUNT(*) AS n FROM ' + source + galleryWhereSql(entity, metric, rowType);
}

/** The instances to draw: the tails of a metric, or a sample. "random" samples first and sorts after, so the grid reads in metric order. */
function gallerySql(source, entity, metric, order, limit, rowType, withLevels) {
  var pick = order === 'random'
    ? 'ORDER BY random() LIMIT ' + limit
    : 'ORDER BY "' + metric + '"' + (order === 'lowest' ? ' ASC' : ' DESC') + ' LIMIT ' + limit;
  return 'SELECT * FROM (SELECT "object_id" AS object_id, "label_id" AS label, "'
    + metric + '" AS value, "surface" AS surface, "surface_kind" AS surface_kind,'
    + ' "outline" AS outline, "skeleton" AS skeleton' + (withLevels ? ', "multires" AS multires' : '')
    + ' FROM ' + source + galleryWhereSql(entity, metric, rowType) + ' ' + pick
    + ') ORDER BY value DESC';
}

/** Whether a registered geometry file has a column, read from its footer: how a file with levels of detail is told from one without. */
async function geometryHasColumn(path, column) {
  var rows = await queryRows('SELECT 1 AS found FROM parquet_schema(' + esc(path) + ') WHERE name = ' + esc(column) + ' LIMIT 1');
  return rows.length > 0;
}
