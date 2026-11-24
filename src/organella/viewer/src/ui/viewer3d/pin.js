// ── what a chart asks of the viewer ───────────────────────────────────────────────────────────────────
//
// The button on a chart that shows it in the viewer, the diamond that opens one cell, and the contacts slider that moves
// the viewer's gap.

/**
 * Put a "Show in 3D" (or 2D) button on a chart cell. Pressing it again lets go.
 *
 * Always built, shown only when the report has geometry (the stylesheet decides): geometry
 * can be added after the charts are drawn, and nothing then has to redraw them.
 */
function explainButton(cell, spec) {
  if (!cell || !spec) return;
  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'pin-3d';
  // The same small cube and the same word on every chart; pressed or not is the fill, never the
  // wording, so the button does not change size under the pointer. The cube is drawn here
  // because an icon font needs the network.
  var shape = report.planar ? '<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/>'
    : '<path d="M8 1.5 14 4.8v6.4L8 14.5 2 11.2V4.8z"/><path d="M2 4.8 8 8l6-3.2M8 8v6.5"/>';
  button.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor"'
    + ' stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">' + shape + '</svg><span>' + dimsWord() + '</span>';
  button.title = 'Draw what this chart measures on a ' + noun() + ', in the viewer';
  button.setAttribute('aria-label', button.title);
  button.dataset.explain = explainKey(spec);
  button.addEventListener('click', function(){ pinToViewer(spec, pinIndexOf(button)); });
  cell.classList.add('pinnable');
  cell.appendChild(button);
  markPinned();
}

/** Show one cell in the viewer, as a diamond in a chart was pressed. */
function showCellInViewer(id) {
  var object = hasGeometry() && report.geometry.find(function(o){ return String(o.id) === String(id); });
  if (!object) return;
  scene.state.objectId = object.id;
  if (scene.state.explain) scene.state.entities = new Set(explainEntities(scene.state.explain));
  scene.state.maxGap = null;
  var dock = document.getElementById('s-3d');
  if (dock) {
    dock.classList.remove('flash');
    void dock.offsetWidth;
    dock.classList.add('flash');
  }
  renderScene();
}

/** The contacts slider moved: if the viewer is showing groups, it follows. */
function syncViewerGap(gap) {
  if (scene.ctx && scene.state.explain && scene.state.explain.kind === 'group') {
    sceneSetGap(scene.ctx, gap);
  }
}
