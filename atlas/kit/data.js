// A report, read with DuckDB in the browser: the file is read by byte range, so only the columns and rows asked for travel.
import * as duckdb from 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/+esm';
import { pretty, prose, commonEnd, nameObjectMask } from './style.js';
import { screen } from './figure.js';
import { markGroups } from './charts.js';

/** An object counts as cut along an axis when it has at least this share of its own cross-section on the volume's faces there. */
const EDGE_SHARE = .01;

let dbPromise = null;
function db() {
  if (!dbPromise) dbPromise = (async () => {
    const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
    // A worker must come from the page's own origin: a blob that imports the CDN script is.
    const url = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: 'text/javascript' }));
    const d = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(url));
    await d.instantiate(bundle.mainModule, bundle.pthreadWorker);
    URL.revokeObjectURL(url);
    await d.open({ filesystem: { reliableHeadRequests: true, allowFullHTTPReads: true } });
    return d;
  })();
  return dbPromise;
}

export const q = s => "'" + String(s).replace(/'/g, "''") + "'";
export const col = s => '"' + String(s).replace(/"/g, '""') + '"';

export async function query(sql) {
  const conn = await (await db()).connect();
  try {
    const res = await conn.query(sql);
    const names = res.schema.fields.map(f => f.name);
    return res.toArray().map(row => {
      const o = {};
      for (const n of names) { let v = row[n]; if (typeof v === 'bigint') v = Number(v); o[n] = v; }
      return o;
    });
  } finally { await conn.close(); }
}

let fileCount = 0;
async function register(url) {
  const name = `f${fileCount++}.parquet`;
  const abs = new URL(url, location.href).href;
  await (await db()).registerFileURL(name, abs, duckdb.DuckDBDataProtocol.HTTP, true);
  return name;
}

// Per-instance columns that are a measurement, in 3D and in 2D, and what they are called in prose.
export const INSTANCE_METRICS = {
  instance_volume: 'volume', instance_area: 'area',
  instance_surface_area: 'surface area', instance_perimeter: 'perimeter',
  instance_sphericity: 'sphericity', instance_circularity: 'circularity',
  instance_aspect_ratio_major_minor: 'aspect ratio',
  instance_length: 'length', instance_tortuosity: 'tortuosity', instance_soam: 'turning (SOAM)', instance_excess_length: 'excess length', instance_branches: 'branches',
  instance_distance_to_closest_same_type: 'nearest neighbour distance',
  instance_polar_dist: 'distance from the centre',
};

// What the object's own mask says about the object: its size and shape.
export const OWN_METRICS = { volume: 'volume', area: 'area', surface_area: 'surface area', perimeter: 'perimeter', sphericity: 'sphericity',
  circularity: 'circularity', aspect_ratio_major_minor: 'aspect ratio' };

export class Report {
  static async open(url) {
    const r = new Report();
    r.url = url;
    r.file = await register(url);
    r.src = `read_parquet(${q(r.file)})`;
    const kv = await query(`SELECT key, value FROM parquet_kv_metadata(${q(r.file)})`);
    const dec = v => typeof v === 'string' ? v : new TextDecoder().decode(v);
    r.meta = Object.fromEntries(kv.map(x => [dec(x.key), dec(x.value)]));
    r.name = r.meta.organella_project_name || url.split('/').pop().replace(/\.parquet$/, '');
    r.noun = r.meta.organella_object_noun || 'cell';
    r.unit = r.meta.organella_unit === 'um' ? 'µm' : (r.meta.organella_unit || 'µm');
    screen.unit = r.unit;      // the unit scale bars are read in: one report per page
    // How far a distance is exact: one further reads as this cap.
    r.reach = Number.isFinite(parseFloat(r.meta.organella_reach)) ? parseFloat(r.meta.organella_reach) : null;
    r.describe = JSON.parse(r.meta.organella_column_descriptions || '{}');
    r.columns = new Set((await query(`DESCRIBE SELECT * FROM ${r.src}`)).map(x => x.column_name));
    await r.load();
    return r;
  }

  has(c) { return this.columns.has(c); }
  pick(cols) { return cols.filter(c => this.has(c)); }

  async load() {
    const objCols = this.pick(['object_id', 'imported_path_short', 'object_volume', 'object_area', 'spatial_dims', 'mesh_geometry_file',
      'object_center_x', 'object_center_y', 'object_center_z', 'pixel_size_x', 'pixel_size_y', 'pixel_size_z', 'object_mask_name',
      'size_x', 'size_y', 'size_z', 'object_error', 'object_file', 'object_at_volume_edge', 'file_geometry_file',
      'object_volume_edge_area_x', 'object_volume_edge_area_y', 'object_volume_edge_area_z', 'object_offset_x', 'object_offset_y', 'object_offset_z']);
    const all = await query(`SELECT ${objCols.map(col).join(', ')} FROM ${this.src} WHERE row_type = 'object' ORDER BY object_id`);
    // An object the run could not process has a row saying why, and nothing else.
    this.failed = all.filter(o => o.object_error != null);
    this.objects = all.filter(o => o.object_error == null);
    for (const o of this.objects) {
      o.group = o.imported_path_short != null ? String(o.imported_path_short) : '';
      o.size = o.object_volume ?? o.object_area;
      // Where its input starts in the file's volume (x, y, z): non-zero for a cell cut out of a larger volume and measured alone.
      o.offset = [o.object_offset_x ?? 0, o.object_offset_y ?? 0, o.object_offset_z ?? 0];
      // Cut by the volume's edge: the axes along which it reaches it ('' for none; unknown in an older report). Where the report gives
      // the area on the faces, an axis counts only when that area is at least EDGE_SHARE of the object's own cross-section (of a sphere,
      // in 2D the diameter of a disc, of its size), so an object that only grazes the edge with a few voxels is not marked.
      o.edgeAxes = o.object_at_volume_edge == null ? null : [...String(o.object_at_volume_edge)].filter(a => {
        const area = o[`object_volume_edge_area_${a}`];
        if (area == null || !(o.size > 0)) return true;
        const section = o.object_volume != null ? Math.PI * (3 * o.size / (4 * Math.PI)) ** (2 / 3) : 2 * Math.sqrt(o.size / Math.PI);
        return area >= EDGE_SHARE * section;
      }).join('');
      o.cut = o.edgeAxes == null ? null : o.edgeAxes !== '';
      o.edge = o.cut ? [...o.edgeAxes].join(', ') : '';   // the axes along which it reaches the edge
      // The name drawn: the id without the group it already sits under.
      const id = String(o.object_id);
      o.name = o.group && id.startsWith(o.group + '-') ? id.slice(o.group.length + 1) : id;
    }
    // Objects in group order (as the report lists the groups), then by file and name as a person counts: field_2 before field_10.
    const order = [...new Set(this.objects.map(o => o.group))];
    const natural = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'en', { numeric: true });
    this.objects.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || natural(a.object_file, b.object_file) || natural(a.object_id, b.object_id));
    // Where every object of a group comes from one file, the file's name in an object's name says nothing the group does not: "cell 532".
    const filesIn = {};
    for (const o of this.objects) (filesIn[o.group] ??= new Set()).add(o.object_file);
    for (const o of this.objects) {
      const f = o.object_file;
      const id = String(o.object_id);
      if (f && filesIn[o.group].size === 1 && id.startsWith(f + '_')) o.name = `${this.noun} ${id.slice(f.length + 1)}`;
    }
    // Where a name is used in more than one group (field_1_2 in control and in treated), every name carries its group in front, so all read alike.
    const seen = {};
    for (const o of this.objects) (seen[o.name] ??= new Set()).add(o.group);
    if (this.objects.some(o => seen[o.name].size > 1)) for (const o of this.objects) o.name = `${o.group} ${o.name}`;
    // The files read, in group order: each with its objects. A file of one object is that object.
    this.files = [];
    const fileOf = {};
    for (const o of this.objects) {
      o.file = o.object_file != null ? String(o.object_file) : String(o.object_id);
      const f = fileOf[o.group + '|' + o.file] ??= { key: o.file, group: o.group, objects: [], geometry: null };
      if (!f.objects.length) this.files.push(f);
      f.objects.push(o);
      f.geometry ??= o.file_geometry_file ?? null;
    }
    for (const f of this.files) {
      const g = f.group && f.key.startsWith(f.group + '-') ? f.key.slice(f.group.length + 1) : f.key;
      f.name = g || f.key;
    }
    // What every name ends in says nothing about which one it is ("_segmentations"): it is left out of the names drawn.
    const oEnd = commonEnd(this.objects.map(o => o.name));
    if (oEnd) for (const o of this.objects) o.name = o.name.slice(0, -oEnd.length);
    const fEnd = commonEnd(this.files.map(f => f.name));
    if (fEnd) for (const f of this.files) f.name = f.name.slice(0, -fEnd.length);
    this.manyPerFile = this.files.some(f => f.objects.length > 1);
    // File against file needs at least two files in a group; with one file a group, its objects are what is compared.
    const filesPer = {};
    for (const f of this.files) filesPer[f.group] = (filesPer[f.group] || 0) + 1;
    this.by = this.manyPerFile && Object.values(filesPer).every(n => n >= 2) ? 'file' : 'object';
    this.dims = this.objects[0]?.spatial_dims ?? 3;
    this.sizeWord = this.dims === 2 ? 'area' : 'volume';
    this.groups = [...new Set(this.objects.map(o => o.group))];
    markGroups(this.groups.length);
    this.byId = Object.fromEntries(this.objects.map(o => [o.object_id, o]));
    const entCols = this.pick(['object_id', 'entity_name', 'entity_kind', 'total_volume', 'total_area', 'instance_count', 'volume', 'area',
      'surface_area', 'perimeter', 'sphericity', 'circularity', 'aspect_ratio_major_minor', 'polar_dist', 'polar_depth']);
    this.entities = await query(`SELECT ${entCols.map(col).join(', ')} FROM ${this.src} WHERE row_type = 'entity'`);
    // The object mask is the structure that is the object; everything else is inside it.
    this.mask = this.objects[0]?.object_mask_name || null;
    nameObjectMask(this.mask, this.noun);
    const names = {};
    for (const e of this.entities) {
      const n = names[e.entity_name] ??= { name: e.entity_name, kind: e.entity_kind, total: 0 };
      n.total += e.total_volume ?? e.total_area ?? e.volume ?? e.area ?? 0;
    }
    this.structures = Object.values(names).sort((a, b) => b.total - a.total);
    // The order structures are stacked in wherever they are drawn in a plane: largest over the whole report first.
    this.order = this.structures.map(x => x.name);
    this.instMetrics = this.pick(Object.keys(INSTANCE_METRICS));
    this.instanceStructures = this.has('instance_entity')
      ? (await query(`SELECT instance_entity AS s, COUNT(*) AS n FROM ${this.src} WHERE row_type = 'instance' GROUP BY 1 ORDER BY 2 DESC`))
      : [];
    this.targets = this.has('distance_target')
      // A distance to the object's own structure (its mask, when that is also listed as a structure) is from inside it to itself: left out.
      ? (await query(`SELECT DISTINCT distance_entity AS s, distance_target AS t FROM ${this.src} WHERE row_type = 'distance'`)).filter(r => r.t !== this.mask)
      : [];
    await this.objectTable();
  }

  structure(name) { return this.structures.find(s => s.name === name); }

  /**
   * One row per object, one column per measurement that says something about the whole object: what each structure
   * takes up, how many instances it has, their median size and shape, and how far they lie from each other structure.
   * Typical objects, group differences and outliers are all read from this table.
   */
  async objectTable() {
    const M = this.metrics = [];      // { key, structure, label, kind, values: {object_id: v} }
    const add = (key, structure, label, word, rows, field) => {
      const values = {};
      for (const r of rows) if (r[field] != null && Number.isFinite(r[field])) values[r.object_id] = r[field];
      // A measurement with one value for nearly every object (a distance at its cap in all but a few cells, say) says nothing and is left out.
      const all = Object.values(values), most = Math.max(0, ...Object.values(all.reduce((c, v) => (c[v] = (c[v] || 0) + 1, c), {})));
      if (all.length >= 2 && most < .95 * all.length) M.push({ key, structure, label: withUnit(label, field, this.unit), word, values });
    };
    const size = this.dims === 2 ? 'total_area' : 'total_volume';
    // The object itself, as its mask measures it: its size and its shape.
    if (this.mask) {
      const rows = this.entities.filter(e => e.entity_name === this.mask);
      for (const [field, word] of Object.entries(OWN_METRICS)) add(`own:${field}`, this.mask, word, word, rows, field);
    }
    for (const s of this.structures) {
      if (s.name === this.mask) continue;
      const rows = this.entities.filter(e => e.entity_name === s.name).map(e => ({ ...e, share: (e[size] ?? 0) / (this.byId[e.object_id]?.size || NaN) }));
      add(`share:${s.name}`, s.name, `share of the ${this.noun}`, 'share', rows, 'share');
      // How much of it there is and how much surface it has, all its instances together.
      add(`ent:${s.name}:${size}`, s.name, `total ${this.sizeWord}`, `total ${this.sizeWord}`, rows, size);
      const skin = this.dims === 2 ? 'perimeter' : 'surface_area';
      add(`ent:${s.name}:${skin}`, s.name, `total ${OWN_METRICS[skin]}`, `total ${OWN_METRICS[skin]}`, rows, skin);
      if (s.kind === 'label') add(`count:${s.name}`, s.name, 'instances', 'count', rows, 'instance_count');
      if (this.mask) add(`polar:${s.name}`, s.name, 'offset from the centre', 'offset', rows, 'polar_dist');
    }
    if (this.instMetrics.length) {
      const med = this.instMetrics.filter(m => m !== 'instance_polar_dist')
        .map(m => `median(${col(m)}) FILTER (WHERE isfinite(${col(m)})) AS ${col(m)}`).join(', ');
      const rows = await query(`SELECT object_id, instance_entity AS s, ${med} FROM ${this.src} WHERE row_type = 'instance' GROUP BY 1, 2`);
      for (const s of this.instanceStructures) {
        const mine = rows.filter(r => r.s === s.s);
        for (const m of this.instMetrics) if (m !== 'instance_polar_dist')
          add(`inst:${s.s}:${m}`, s.s, `median ${INSTANCE_METRICS[m]}`, INSTANCE_METRICS[m], mine, m);
      }
    }
    if (this.targets.length) {
      const rows = await query(`SELECT object_id, distance_entity AS s, distance_target AS t, median(distance) AS distance
        FROM ${this.src} WHERE row_type = 'distance' AND isfinite(distance) GROUP BY 1, 2, 3`);
      for (const { s, t } of this.targets) {
        add(`dist:${s}:${t}`, s, `median distance to ${prose(t)}`, `distance to ${t}`, rows.filter(r => r.s === s && r.t === t), 'distance');
        M.at(-1) && (M.at(-1).target = t);
      }
    }
  }

  /** Every object's place among the others (those of `among`, all by default) on each measurement, 0 to 1; objects with the same value share a place. */
  ranks(among = null) {
    const out = {};
    for (const m of this.metrics) {
      const ids = Object.keys(m.values).filter(id => !among || among.has(id)).sort((a, b) => m.values[a] - m.values[b]);
      for (let i = 0, j; i < ids.length; i = j + 1) {
        j = i;
        while (j + 1 < ids.length && m.values[ids[j + 1]] === m.values[ids[i]]) j++;
        for (let k = i; k <= j; k++) (out[ids[k]] ??= {})[m.key] = ids.length > 1 ? (i + j) / 2 / (ids.length - 1) : .5;
      }
    }
    return out;
  }

  /** The object nearest the middle on every measurement at once, as ranked among these objects only. */
  typical(ids = this.objects.map(o => o.object_id)) {
    // A small piece of an object is not a fair example: only objects at least half the median size compete.
    const sizes = ids.map(i => this.byId[i]?.size || 0).sort((x, y) => x - y), mid = sizes[Math.floor(sizes.length / 2)] || 0;
    if (mid > 0) ids = ids.filter(i => (this.byId[i]?.size || 0) >= mid / 2);
    // Nor is one cut off by the edge of the image, while any whole one is left.
    if (ids.some(i => !this.byId[i]?.cut)) ids = ids.filter(i => !this.byId[i]?.cut);
    const R = this.ranks(new Set(ids));
    let best = null, bestD = Infinity;
    for (const id of ids) {
      const r = R[id] || {}, ks = Object.keys(r);
      const d = ks.reduce((s, k) => s + Math.abs(r[k] - .5), 0) / Math.max(1, ks.length);
      if (d < bestD) { bestD = d; best = id; }
    }
    return best;
  }

  /** How far each object lies from the middle, over every measurement: the highest are the ones that stand out. */
  unusual() {
    const R = this.ranks();
    return this.objects.map(o => {
      const r = R[o.object_id] || {}, ks = Object.keys(r);
      const extremes = ks.map(k => ({ k, v: Math.abs(r[k] - .5) })).sort((a, b) => b.v - a.v);
      return { id: o.object_id, score: ks.reduce((s, k) => s + Math.abs(r[k] - .5), 0) / Math.max(1, ks.length), extremes };
    }).sort((a, b) => b.score - a.score);
  }

  /**
   * What groups are compared by: each object, or each file with the median of its objects (by default when files hold many objects,
   * so that the objects of one file do not count as if they were independent).
   */
  /** Whether objects typically hold several instances of structure s (the median object at least three): what groups, chains and
   * contacts between them need. */
  manyInstances(s) {
    const n = this.entities.filter(e => e.entity_name === s).map(e => e.instance_count ?? 0).sort((a, b) => a - b);
    return n.length > 0 && n[Math.floor(n.length / 2)] >= 3;
  }

  /** What a caption says when some objects reach the edge of the volume: they are measured like all the others. */
  get cutNote() {
    const sides = this.dims === 2 ? 2 : 3, whole = this.objects.every(o => o.edgeAxes && o.edgeAxes.length === sides);   // each object is its whole image
    return this.objects.some(o => o.cut) && !whole ? ` ${this.noun.charAt(0).toUpperCase() + this.noun.slice(1)}s that reach the edge of the image volume are included in all analyses.` : '';
  }

  units() {
    if (this.by === 'file') return this.files.map(f => ({ id: f.group + '|' + f.key, group: f.group, name: f.name, objects: f.objects.map(o => o.object_id) }));
    return this.objects.map(o => ({ id: o.object_id, group: o.group, name: o.name, objects: [o.object_id] }));
  }

  /** A unit's value on a measurement: its object's, or the median of its objects'. */
  unitValue(m, u) {
    const v = u.objects.map(i => m.values[i]).filter(Number.isFinite).sort((a, b) => a - b);
    return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : null;
  }

  /** Cliff's delta between two groups for every measurement, largest first, one value per unit. */
  differences(gA, gB, { few = false } = {}) {
    const inG = g => this.units().filter(u => u.group === g);
    const A = inG(gA), B = inG(gB);
    const median = v => { const s = v.slice().sort((x, y) => x - y), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
    // Too few in a group to rank by how often one lies above the other: ranked by how far apart the medians are, against their size.
    if (few) return this.metrics.map(m => {
      const a = A.map(u => this.unitValue(m, u)).filter(v => v != null), b = B.map(u => this.unitValue(m, u)).filter(v => v != null);
      if (!a.length || !b.length) return null;
      const ma = median(a), mb = median(b), size = Math.abs(ma) + Math.abs(mb);
      return { m, delta: null, rel: size ? (ma - mb) / size : 0, a, b };
    }).filter(Boolean).sort((x, y) => Math.abs(y.rel) - Math.abs(x.rel));
    return this.metrics.map(m => {
      const a = A.map(u => this.unitValue(m, u)).filter(v => v != null), b = B.map(u => this.unitValue(m, u)).filter(v => v != null);
      if (a.length < 2 || b.length < 2) return null;
      let gt = 0, lt = 0;
      for (const x of a) for (const y of b) { if (x > y) gt++; else if (x < y) lt++; }
      return { m, delta: (gt - lt) / (a.length * b.length), a, b };
    }).filter(Boolean).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
  }

  /** One structure's instances: label, object and the asked columns. */
  async instances(structure, cols) {
    const c = this.pick(cols);
    return query(`SELECT object_id, instance_label AS label, ${this.pick(['instance_centroid_x', 'instance_centroid_y', 'instance_centroid_z']).map(col).join(', ')}
      ${c.length ? ', ' + c.map(col).join(', ') : ''} FROM ${this.src} WHERE row_type = 'instance' AND instance_entity = ${q(structure)}`);
  }

  async distances(object, structure, target) {
    return query(`SELECT distance_label AS label, distance, ${this.pick(['distance_end_min', 'distance_end_max']).map(col).join(', ') || 'NULL AS none'}
      FROM ${this.src} WHERE row_type = 'distance' AND object_id = ${q(object)} AND distance_entity = ${q(structure)} AND distance_target = ${q(target)}`);
  }

  async contacts(object) {
    if (!this.has('contact_gap')) return [];
    return query(`SELECT contact_entity AS pair, contact_label_a AS a, contact_label_b AS b, contact_gap AS gap
      FROM ${this.src} WHERE row_type = 'contact' AND object_id = ${q(object)}`);
  }

  async baseline(object) {
    if (!this.has('baseline_target')) return [];
    return query(`SELECT baseline_target AS t, baseline_hist_counts AS counts, baseline_hist_min AS lo, baseline_hist_max AS hi
      FROM ${this.src} WHERE row_type = 'baseline' AND object_id = ${q(object)}`);
  }

  async histograms(object, structure, target) {
    if (!this.has('distance_hist_counts')) return [];
    return query(`SELECT distance_hist_counts AS counts, distance_hist_min AS lo, distance_hist_max AS hi FROM ${this.src}
      WHERE row_type = 'distance' AND object_id = ${q(object)} AND distance_entity = ${q(structure)} AND distance_target = ${q(target)}
      AND distance_hist_counts IS NOT NULL`);
  }

  /** Where an object's geometry is: <report>_meshes/<object>/geometry.parquet unless the report says otherwise. */
  geometryUrl(id) {
    const o = this.byId[id], base = this.url.replace(/[^/]*$/, '');
    if (o?.mesh_geometry_file) return base + o.mesh_geometry_file;
    return this.url.replace(/\.parquet$/, '') + '_meshes/' + encodeURIComponent(id) + '/geometry.parquet';
  }

  /**
   * A file of several objects drawn whole: its geometry file names, per object, where its surface lies in the structure's tileset
   * (3D) or holds its outline (2D). { tileset: URL, objectOf: id -> object id } or { outlines: [{ object, d }] }; null without one.
   */
  async fileGeometry(f) {
    if (!f.geometry) return null;
    const base = this.url.replace(/[^/]*$/, '') + f.geometry, dir = base.replace(/[^/]*$/, '');
    const name = await register(base);
    const cols = (await query(`DESCRIBE SELECT * FROM read_parquet(${q(name)})`)).map(x => x.column_name);
    const rows = await query(`SELECT label_id, ${cols.includes('multires') ? 'multires' : 'NULL AS multires'}, ${cols.includes('outline') ? 'outline' : 'NULL AS outline'}
      FROM read_parquet(${q(name)}) WHERE row_type = 'instance'`);
    const objectOf = new Map(), outlines = [];
    let tileset = null;
    const dec = v => typeof v === 'string' ? v : new TextDecoder().decode(v);
    for (const r of rows) {
      const object = `${f.key}_${r.label_id}`;
      if (r.multires) { const m = JSON.parse(dec(r.multires)); tileset ??= dir + m.tileset; objectOf.set(m.id, object); }
      else if (r.outline) outlines.push({ object, bytes: r.outline });
    }
    return tileset ? { tileset, objectOf } : outlines.length ? { outlines } : null;
  }

  /**
   * What an object is drawn from at a small size, without reading its full meshes: each structure's tileset (from the multires column),
   * and the instances fitted as ellipsoids or tubes, which have none. null when the file has no tilesets.
   */
  async coarseGeometry(id, { structures = null } = {}) {
    this._coarse ??= {};
    const key = id + '|' + (structures || []).join(',');
    if (this._coarse[key]) return this._coarse[key];
    this._geoFile ??= {};
    this._geoFile[id] ??= register(this.geometryUrl(id));
    const f = await this._geoFile[id];
    const only = structures ? ` AND entity_name IN (${structures.map(q).join(', ')})` : '';
    const dec = v => typeof v === 'string' ? v : new TextDecoder().decode(v);
    const seen = new Map();
    // An older file has no multires column: it is drawn from its meshes.
    let rows;
    try {
      rows = await query(`SELECT entity_name AS s, row_type AS rt, label_id AS label, multires FROM read_parquet(${q(f)})
        WHERE row_type IN ('file', 'instance') AND multires IS NOT NULL${only}`);
    } catch { return this._coarse[key] = null; }
    for (const r of rows) {
      const m = JSON.parse(dec(r.multires));
      if (!seen.has(m.tileset)) seen.set(m.tileset, { s: r.s, rt: r.rt, tileset: m.tileset, idOf: new Map() });
      // Which feature of the tileset each instance is.
      if (r.label != null) seen.get(m.tileset).idOf.set(Number(r.label), m.id);
    }
    const tiled = [...seen.values()];
    if (!tiled.length) return this._coarse[key] = null;
    const dir = this.geometryUrl(id).replace(/[^/]*$/, '');
    // Surfaces with no tileset: fitted instances, and meshes too small for a tileset of their own, read whole as they are small.
    // The object's own outline has no fitted instances.
    const small = structures && structures.every(x => x === this.mask) ? [] : await query(`SELECT entity_name AS s, row_type AS rt, label_id AS label, surface_kind AS kind, surface, NULL AS outline, skeleton
      FROM read_parquet(${q(f)}) WHERE row_type IN ('instance', 'file') AND surface IS NOT NULL
        AND (surface_kind IN ('ellipsoid', 'tube') OR multires IS NULL)${only}`);
    return this._coarse[key] = { tilesets: tiled.map(t => ({ s: t.s, rt: t.rt, url: dir + t.tileset, idOf: t.idOf })), small };
  }

  async geometry(id, { structures = null, rowTypes = ['file', 'instance'], labels = null } = {}) {
    const key = id + '|' + (structures || []).join(',') + '|' + rowTypes.join(',') + '|' + (labels ? labels.join(',') : '');
    this._geo ??= {};
    if (this._geo[key]) return this._geo[key];
    this._geoFile ??= {};
    this._geoFile[id] ??= register(this.geometryUrl(id));
    const f = await this._geoFile[id];
    const where = [`row_type IN (${rowTypes.map(q).join(', ')})`, `(surface IS NOT NULL OR outline IS NOT NULL)`];
    if (structures) where.push(`entity_name IN (${structures.map(q).join(', ')})`);
    if (labels) where.push(`label_id IN (${labels.join(', ')})`);
    return this._geo[key] = query(`SELECT entity_name AS s, row_type AS rt, label_id AS label, surface_kind AS kind, surface, outline, skeleton
      FROM read_parquet(${q(f)}) WHERE ${where.join(' AND ')}`);
  }
}

/** A measurement's name with its unit, read from the column it comes from. */
export function withUnit(label, field, unit) {
  const u = /soam/.test(field) ? `rad/${unit}` : /volume/.test(field) ? `${unit}³` : /area/.test(field) ? `${unit}²` : /length|perimeter|distance|polar_dist|polar_depth/.test(field) ? unit : '';
  return u ? `${label}, ${u}` : label;
}

/** The distance cap, in words: as a sentence for a caption, and as a note for an axis label. Empty when the run set none. */
export function capNote(R) {
  if (R.reach == null) return '';
  const v = `${+(+R.reach).toPrecision(3)} ${R.unit}`;
  return ` Distances to structures were measured up to ${v}; larger distances are recorded as ${v}.`;
}
export function capLabel(R) { return R.reach == null ? '' : `, capped at ${+(+R.reach).toPrecision(3)} ${R.unit}`; }
