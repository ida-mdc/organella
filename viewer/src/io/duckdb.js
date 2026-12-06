function esc(v) { return "'" + String(v).replace(/'/g, "''") + "'"; }

// One database for the page: the report and the geometry files are registered in it.
var _duckdbPromise = null;

var _duckdbModule = null;

var DUCKDB_DIST = 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/dist/';
var DUCKDB_MODULE = 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/+esm';
var DUCKDB_BUNDLES = {
  mvp: { mainModule: DUCKDB_DIST + 'duckdb-mvp.wasm', mainWorker: DUCKDB_DIST + 'duckdb-browser-mvp.worker.js' },
  eh: { mainModule: DUCKDB_DIST + 'duckdb-eh.wasm', mainWorker: DUCKDB_DIST + 'duckdb-browser-eh.worker.js' },
};

function getDuckDB() {
  if (!_duckdbPromise) {
    _duckdbPromise = (async function() {
      var duckdb = await import(DUCKDB_MODULE);
      _duckdbModule = duckdb;
      // The library's own list of bundles points at files that are not pinned: the worker script and the wasm are fetched here instead.
      var bundle = await duckdb.selectBundle(DUCKDB_BUNDLES);
      var worker = new Worker(await pinnedBlobUrl(bundle.mainWorker, 'text/javascript'));
      var db = new duckdb.AsyncDuckDB(new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING), worker);
      await db.instantiate(await pinnedBlobUrl(bundle.mainModule, 'application/wasm'));
      // Without these DuckDB-wasm 1.32 downloads a whole file however little a query needs. With them it probes with HEAD + Range: bytes=0-; a 206 means ranges work.
      await db.open({ filesystem: { reliableHeadRequests: true, allowFullHTTPReads: true, forceFullHTTPReads: false } });
      return db;
    })();
  }
  return _duckdbPromise;
}

/** Rows out of a query, with BigInt label ids and counts narrowed to numbers. */
async function queryRows(sql) {
  var db = await getDuckDB();
  var conn = await db.connect();
  try {
    var result = await conn.query(sql);
    return result.toArray().map(function(row) {
      var obj = row.toJSON();
      for (var k in obj) { if (typeof obj[k] === 'bigint') obj[k] = Number(obj[k]); }
      return obj;
    });
  } finally {
    await conn.close();
  }
}

/** What each column means, from the footer of the report being opened: one key holding the map as JSON. DuckDB drops field metadata, so the footer is the only copy. */
async function readFooter(file) {
  try {
    var rows = await queryRows(
      "SELECT key, value FROM parquet_kv_metadata(" + esc(file) + ")");
    var out = {};
    rows.forEach(function(row) {
      // DuckDB hands a BLOB back as bytes.
      var read = function(v) {
        return typeof v === 'string' ? v : new TextDecoder().decode(v);
      };
      out[read(row.key)] = read(row.value);
    });
    return out;
  } catch (error) {
    console.warn('organella: could not read the report footer', error);
    return {};
  }
}

var _reportFile = null;

async function registerReport(buffer) {
  var db = await getDuckDB();
  if (_reportFile) await db.dropFile(_reportFile);
  _reportFile = 'report_' + Math.random().toString(36).slice(2) + '.parquet';
  await db.registerFileBuffer(_reportFile, new Uint8Array(buffer));
  return _reportFile;
}

/**
 * The columns each kind of deep row is read for.
 * Most rows are deep (one batch: 677k contacts, 197k distances, 49k instances). SELECT * would build seventy keys per row, where `adapt` reads five or nine.
 * Baseline rows are not here: there are few per object and they come with the object and entity rows.
 */
var DEEP_COLUMNS = {
  distance: ['object_id', 'distance_entity', 'distance_label', 'distance_target',
             'distance', 'distance_mean', 'distance_hist_counts',
             'distance_hist_min', 'distance_hist_max',
             'distance_end_min', 'distance_end_max'],
  contact: ['object_id', 'contact_entity', 'contact_label_a', 'contact_label_b',
            'contact_gap']
};

/** A column name as SQL, quoted: the names come from the file's own schema. */
function escName(name) { return '"' + String(name).replace(/"/g, '""') + '"'; }
