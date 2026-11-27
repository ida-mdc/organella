/** Fill the "Showing" filter from the current grouping. A choice not on offer falls back to all. */
function fillFacetFilter() {
  var choices = facetChoices();
  if (choices.indexOf(view.only) < 0) view.only = '';
  var all = view.groupBy === 'group' ? 'All groups' : 'All ' + noun(true);
  setHtml('flt-only', '<option value="">' + all + '</option>'
    + choices.map(function(v) {
        return '<option value="' + escHtml(v) + '">' + escHtml(v) + '</option>';
      }).join(''));
  document.getElementById('flt-only').value = view.only;
}

/** Say what a bracket compares, or why there is none: grouping by object leaves one object per box. */
function sayWhatIsTested() {
  // A test needs groups to compare: with a facet per object or everything pooled there is nothing to bracket, so the control is not offered.
  var sigWrap = document.getElementById('sig-wrap');
  if (sigWrap) {
    var testable = view.groupBy === 'group';
    sigWrap.classList.toggle('d-none', !testable);
    sigWrap.classList.toggle('d-flex', testable);
  }
  var hint = document.getElementById('sig-hint');
  if (!hint) return;
  var objects = uniq(report.objects.map(function(r){ return r.object_id; })).length;
  hint.textContent = !view.significance ? ''
    : (view.groupBy === 'object' && objects > 1 ? 'one ' + noun() + ' per box: nothing to test' : '');
}

/** Redraw the whole report after a control changed, with a notice up. The redraw freezes the page, so the notice waits a frame to be seen. */
function renderAllWithNotice(text) {
  var notice = document.createElement('div');
  notice.className = 'render-busy';
  notice.setAttribute('role', 'status');
  notice.textContent = text;
  document.body.appendChild(notice);
  requestAnimationFrame(function() {
    setTimeout(function() {
      try { renderAll(); } finally { notice.remove(); }
    }, 0);
  });
}

/** More objects than this and a report without groups opens pooled, not one box per object. */
var POOL_ABOVE = 8;

/** How the charts are split when the reader has not said: by group where there are groups, else a box per object, or everything pooled when there are many. */
function defaultGroupBy() {
  return groupNames().length > 1 ? 'group' : objectNames().length > POOL_ABOVE ? 'all' : 'object';
}

function initFilters() {
  pageHooks.redraw = renderAllWithNotice;
  var gs = groupNames();
  // Group by group wherever a batch has groups; the run was set up to compare conditions. Without, a few objects get a facet each;
  // many are pooled, since a box per object (and a colour per object) says nothing past a dozen.
  var objectCount = objectNames().length;
  view.groupBy = defaultGroupBy();
  // Always offered where there is more than one object: pooling or splitting is the reader's call, not the data's.
  var choices = (gs.length > 1 ? [['group', 'Group']] : [])
    .concat(objectCount > 1 ? [['object', Noun()], ['all', 'All together']] : []);
  var groupBy = document.getElementById('plot-groupby');
  groupBy.innerHTML = choices.map(function(c){ return '<option value="' + c[0] + '">' + escHtml(c[1]) + '</option>'; }).join('');
  document.getElementById('plot-groupby-wrap').style.display = choices.length > 1 ? 'flex' : 'none';
  groupBy.value = view.groupBy;
  fillFacetFilter();
  document.getElementById('flt-only').onchange = function(){
    view.only = this.value;
    renderAllWithNotice(this.value ? 'Showing ' + this.value + '…' : 'Showing ' + this.options[0].textContent.toLowerCase() + '…');
  };
  document.getElementById('plot-groupby').onchange = function(){
    view.groupBy = this.value;
    fillFacetFilter();
    sayWhatIsTested();
    renderAllWithNotice('Regrouping the charts…');
  };
  var style = document.getElementById('plot-style');
  style.value = view.plotStyle;
  style.onchange = function(){
    view.plotStyle = this.value;
    renderAllWithNotice('Redrawing the charts…');
  };
  // Offered whenever the charts are grouped (see sayWhatIsTested).
  var sigBox = document.getElementById('show-significance');
  sigBox.checked = view.significance;
  sigBox.onchange = function(){
    view.significance = this.checked;
    sayWhatIsTested();
    renderAllWithNotice('Redrawing the charts…');
  };
  sayWhatIsTested();
}

/** Draw every section. One that throws is reported where it happened; the others still draw. */
function renderAll() {
  // Set here: every path that redraws comes through here.
  sayWhatIsTested();
  var sections = [
    ['overview', renderOverview], ['3d', renderScene], ['entities', renderEntityStats],
    ['groups', renderContacts], ['polarity', renderPolarity], ['structure', renderFileTable],
    ['nav', buildSubnav]
  ];
  sections.forEach(function(entry) {
    try {
      entry[1]();
    } catch (error) {
      console.error('organella: could not draw the ' + entry[0] + ' section', error);
      var section = document.getElementById('s-' + entry[0]);
      if (!section) return;
      section.classList.remove('d-none');
      var note = document.createElement('p');
      note.className = 'callout callout-warn';
      note.textContent = 'This section could not be drawn: '
        + (error && error.message ? error.message : String(error));
      section.appendChild(note);
    }
  });
  syncStickyBars();
}
