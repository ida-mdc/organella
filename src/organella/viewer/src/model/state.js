/**
 * Everything the report holds, read once when it is opened and not changed after: written only by model/ and io/.
 * Replaced field by field as a report loads (adapt, readFooter, and the geometry registered beside it).
 */
var report = {
  objects: [],       // one per object folder (row_type='object')
  ents: [],          // one per object x structure (row_type='entity')
  instances: [],     // one per instance, distances widened onto it
  contacts: [],      // one per touching pair (row_type='contact')
  // object -> target -> the same distance from everywhere in the object (row_type='baseline'):
  // the chance distribution every measured distance is read against. Empty for a report
  // written before it was measured, and then the panels simply carry no reference line.
  chance: {},
  cols: [],          // the columns `instances` actually carry
  distTargets: [],   // structures instances were measured to
  planar: false,     // 2D objects: area and perimeter, not volume and surface
  mixedDims: false,
  columnHelp: {},
  givenNoun: null,   // what the run called an object, if it said; applied once the rows say whether anything bounds it
  reachUm: null,     // how far a distance is exact, from the footer; null for a report that does not say
  // Rows the report held that name no structure, and so could not be placed. Reported,
  // never quietly dropped: a report that loses rows should say so on its own face.
  dropped: 0,
  // What one measured thing is called here. A run can say (--object-noun cell). Otherwise the name depends on
  // whether a mask bounds it, which is a fact about the data and not a preference. With a bounding mask there
  // is a body with a centroid and an extent. Without one there is only a source image with labels lying in it,
  // and calling that an "object" promises a thing that is not there.
  noun: { one: 'object', many: 'objects', bounded: false },
  // Geometry is one geometry.parquet per object; the object row has the path in `mesh_geometry_file`. In a browser it
  // arrives as a dropped folder or from ?geometry=, and is registered into the DuckDB the report is read through.
  geometry: [],      // [{ id, group, path }] - the objects that have geometry
  // Where the report itself was read from, absolute, when it came from a URL. The geometry sits beside the report,
  // not beside the page, so this is what its base resolves against.
  url: null,
  // What the run said the data is: credits, a citation, a licence. Empty for a report whose run was not told.
  description: '',
  // Grouped once per report: an offset is asked for per object x structure by four rows of panels, and each answer
  // walks that structure's instances.
  polarOffsets: {},
  shapeCounts: {},   // each object's count of its voxels per direction, parsed once
  shapeReach: {}     // and how far out they reach in each, parsed once
};

/** The noun, capitalised for the start of a sentence or a heading. */
function Noun(plural) {
  var word = plural ? report.noun.many : report.noun.one;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function noun(plural) { return plural ? report.noun.many : report.noun.one; }

/**
 * More than one of something whose name came out of a folder.
 *
 * A structure called `granules` is already plural, and "% of granuless" is what a bare +'s'
 * gives you. Not a general pluraliser - it only declines to double a trailing s, which is
 * the case that actually turns up.
 */
function pluralise(word) {
  var text = String(word);
  return /s$/i.test(text) ? text : text + 's';
}

/**
 * Settle on the word, from what the run said and what the report turned out to hold.
 *
 * `singular/plural` where the plural is irregular, because guessing one from English
 * spelling is a losing game and the run already knew the answer.
 */
function settleNoun(given, bounded) {
  var fallback = bounded ? 'object' : 'dataset';
  var raw = (given || fallback).trim();
  var slash = raw.indexOf('/');
  var one = slash < 0 ? raw : raw.slice(0, slash);
  var many = slash < 0 ? pluralise(one) : raw.slice(slash + 1);
  report.noun = { one: one, many: many, bounded: bounded };
}

// `only` is one facet value to narrow to, read against whatever plotGroupBy is: a group
// when grouping by group, an object when grouping by object. Empty means all of them.
var st = { only: '', statsEntity: null, polarRef: null, polarRadius: 'centre',
           polarHidden: {}, polarArrows: false, polarFold: null };   // groups the roses' legend has switched off; whether each object's arrow is drawn

// Settled against the batch in initFilters, not fixed here: by group wherever there is
// more than one, by object where there is not.
var plotGroupBy = 'object';

// How a population is drawn, everywhere one is. There are two ways:
//   distribution  a box per facet, or a bar where there is one value per facet
//   histogram     a binned shape per facet, on one shared grid
// A box says where the middle and the spread are. A histogram says what the shape is, and shows a second mode that
// a box hides completely. Which reads better depends on the structure, so it is one choice for the whole report,
// and no panel carries a control of its own.
var plotStyle = 'distribution';

// Mann-Whitney between facets: the reader only turns it on or off. What the test is given is not the reader's
// choice (see pairwiseSignificance). It gets the objects behind a facet, never the instances inside them.
var showSignificance = true;

