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

function initFilters() {
  var gs = groupNames();
  // Group by group wherever a batch has groups; the run was set up to compare conditions.
  // With one group the facets are the objects and the control is not offered.
  view.groupBy = gs.length > 1 ? 'group' : 'object';
  document.getElementById('plot-groupby-wrap').style.display = gs.length > 1 ? 'flex' : 'none';
  // The select opens on its first option unless set.
  document.getElementById('plot-groupby').value = view.groupBy;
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
  // Always offered, whatever the faceting: opting in or out is the reader's call.
  var sigWrap = document.getElementById('sig-wrap');
  sigWrap.classList.remove('d-none');
  sigWrap.classList.add('d-flex');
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
