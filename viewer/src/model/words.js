// The words the page uses for what the report holds: what one object is called, and the unit lengths, areas and volumes are written in.
// Read-only: what the run said is written into `report` where the report is read (io/report-rows).

/** The report's unit as it is written on screen: a length, and its square and cube. Read when a label is built, so it follows the report on show (`um` reads as µm). */
var U = {
  get len() { return report.unit === 'um' ? 'µm' : report.unit; },
  get area() { return this.len + '²'; },
  get vol() { return this.len + '³'; }
};

/** The noun, capitalised for the start of a sentence or a heading. */
function Noun(plural) {
  var word = plural ? report.noun.many : report.noun.one;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function noun(plural) { return plural ? report.noun.many : report.noun.one; }

/** The plural of a word from a folder name; a trailing s is not doubled ("granules"). */
function pluralise(word) {
  var text = String(word);
  return /s$/i.test(text) ? text : text + 's';
}
