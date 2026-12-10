// The sections of the page. Each section file registers itself with one object:
//   { id,                 the page's `s-<id>` element
//     order,              where it is drawn among the others
//     usesGeometry,       true when it is drawn again once geometry has been read
//     render }            a function that draws it; one that throws is reported in its section and the others still draw
// Nothing else knows the list of sections: the page draws, and redraws after geometry, whatever has registered.

var SECTIONS = [];

function registerSection(section) {
  SECTIONS.push(section);
  SECTIONS.sort(function(a, b){ return a.order - b.order; });
}

/** Draw the registered sections, or only those `filter` accepts. */
function drawSections(filter) {
  SECTIONS.filter(function(section){ return !filter || filter(section); }).forEach(function(section) {
    try {
      section.render();
    } catch (error) {
      console.error('organella: could not draw the ' + section.id + ' section', error);
      var element = document.getElementById('s-' + section.id);
      if (!element) return;
      element.classList.remove('d-none');
      var note = document.createElement('p');
      note.className = 'callout callout-warn';
      note.textContent = 'This section could not be drawn: ' + (error && error.message ? error.message : String(error));
      element.appendChild(note);
    }
  });
}
