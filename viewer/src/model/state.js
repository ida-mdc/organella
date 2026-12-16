/** Everything the report holds, read once on opening. Written only by io/, which reads it. */
var report = {
  objects: [],       // one per object folder that was measured (row_type='object')
  failed: [],        // the object folders that could not be measured, with why: [{ object_id, error }]
  ents: [],          // one per object x structure (row_type='entity')
  instances: [],     // one per instance, distances widened onto it
  contacts: [],      // one per touching pair (row_type='contact')
  // object -> target -> the distance from everywhere in the object (row_type='baseline').
  chance: {},
  cols: [],          // the columns `instances` actually carry
  distTargets: [],   // structures instances were measured to
  planar: false,     // 2D objects: area and perimeter, not volume and surface
  mixedDims: false,
  columnHelp: {},
  givenNoun: null,   // what the run called an object, applied once the rows say whether a mask bounds it
  unit: 'um',        // what every length in the report is in, from the footer; areas are its square, volumes its cube
  whole: null,       // everything the report holds, before the smallest-instance filter (view.minSize) leaves out instances of `instances`, `ents` and `contacts`
  meshBlur: null,  // the Gaussian blur, in voxels of the finest axis or one per axis, applied before surfaces were drawn; null if none were
  reach: null,     // how far a distance is exact, from the footer; null if the report does not say
  // Rows that name no structure. They are counted and shown.
  dropped: 0,
  // What one measured thing is called ("object", "cell"): from the run (--object-noun), else decided by whether a mask bounds the data.
  noun: { one: 'object', many: 'objects', bounded: false },
  // Geometry is one geometry.parquet per object; the object row has its path in `mesh_geometry_file`.
  // A browser gets it as a dropped folder or from ?geometry=, registered into the same DuckDB.
  geometry: [],      // [{ id, group, path }] - the objects that have geometry
  // Where the report was read from, when it came from a URL. Geometry is resolved against it.
  url: null,
  // What the run says the data is: credits, a citation, a licence.
  description: '',
  run: null,         // what the run cost, from the footer: seconds, CPU seconds, peak memory, machine, seconds per step
};

/** What the reader has chosen. Written by the controls in ui/, read by everything that draws. model/scope.js uses `only` and `groupBy`. */
var view = {
  // One facet value to narrow to: a group or an object, depending on groupBy. Empty means all.
  only: '',
  // The smallest instance shown, in the report's unit cubed (squared in a plane); 0 shows all.
  minSize: 0,
  // Set in initFilters: by group where there is more than one, else by object.
  groupBy: 'object',     // 'group', 'object' (one facet per object) or 'all' (everything pooled)
  // How a population is drawn: 'distribution' (a box per facet) or 'histogram' (a binned shape per facet on a shared grid).
  plotStyle: 'distribution',
  // Mann-Whitney between facets, on the objects behind a facet (see pairwiseSignificance).
  significance: true,
  // What "where do they differ" compares: one group against another, or against all the others.
  contrast: { a: '', b: '' },
  statsEntity: null,
  polarRef: null,
  polarRef: null,
  polarRadius: 'centre',
  polarHidden: {},   // groups the roses' legend has switched off
  polarArrows: false,   // whether each object's arrow is drawn
  polarFold: null
};

/** Things the page layer fills in so that sections below it can ask for a redraw: `redraw(notice)` draws every section again. */
var pageHooks = { redraw: function(){}, differences: function(){}, urlState: function(){} };

/** What the reader has set changed: the page address follows, so a link opens the same view. */
function saveUrlState() { pageHooks.urlState(); }
