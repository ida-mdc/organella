// The "Show in 3D" button on a chart, the diamond that opens one cell, and the contacts slider that moves the viewer's gap.

/** Put a "Show in 3D" (or 2D) button on a chart cell; pressing it again lets go. Always built, shown by the stylesheet when the report has geometry. */
function explainButton(cell, spec) {
  if (!cell || !spec) return;
  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'pin-3d';
  // The same cube and word on every chart; pressed is the fill. Drawn here because an icon font needs the network.
  var shape = report.planar ? '<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/>'
    : '<path d="M8 1.5 14 4.8v6.4L8 14.5 2 11.2V4.8z"/><path d="M2 4.8 8 8l6-3.2M8 8v6.5"/>';
  button.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor"'
    + ' stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">' + shape + '</svg><span>' + dimsWord() + '</span>';
  button.title = 'Draw what this chart measures on a ' + noun() + ', in the viewer';
  button.setAttribute('aria-label', button.title);
  button.dataset.explain = explainKey(spec);
  button.spec = spec;
  button.addEventListener('click', function(){ pinToViewer(spec, pinIndexOf(button)); });
  cell.classList.add('pinnable');
  cell.appendChild(button);
  markPinned();
}

// When a dot last picked an instance: the click that did it must not also be the click that lets go.
var focusSetAt = 0;

/** Let go of the picked instance, and redraw. */
function clearFocus() {
  if (!scene.state.focus) return;
  scene.state.focus = null;
  if (hasGeometry()) renderScene();
}

/** A click anywhere but on the viewer (where a click is an orbit) or a dot that picks an instance lets go of the instance; so does Escape. */
function watchForLettingGo() {
  document.addEventListener('click', function(event) {
    if (!scene.state.focus || Date.now() - focusSetAt < 300) return;
    if (event.target.closest && event.target.closest('#s-3d, .pin-3d')) return;
    clearFocus();
  });
  document.addEventListener('keydown', function(event){ if (event.key === 'Escape') clearFocus(); });
}

/** Show one cell in the viewer, as a diamond in a chart was pressed. With an instance (`{entity, label}`) that one is picked
 *  out and the rest drawn faint; pressing the same instance again lets go. */
function showCellInViewer(id, instance) {
  var object = hasGeometry() && report.geometry.find(function(o){ return String(o.id) === String(id); });
  if (!object) return;
  setViewerHidden(false);
  var focus = instance ? { object: object.id, entity: instance.entity, label: String(instance.label) } : null;
  var same = focus && scene.state.focus && scene.state.focus.object === focus.object
    && scene.state.focus.entity === focus.entity && scene.state.focus.label === focus.label;
  scene.state.focus = same ? null : focus;
  focusSetAt = Date.now();
  scene.state.objectId = object.id;
  if (scene.state.explain) scene.state.entities = new Set(explainEntities(scene.state.explain));
  if (focus && scene.state.entities) scene.state.entities.add(focus.entity);
  scene.state.maxGap = null;
  var dock = document.getElementById('s-3d');
  if (dock) {
    dock.classList.remove('flash');
    void dock.offsetWidth;
    dock.classList.add('flash');
  }
  renderScene();
}

/** What a chart is, whichever structure it is drawn for: its key with the structure blanked. */
function familyKey(spec) {
  return explainKey(Object.assign({}, spec, { entity: '', structure: spec.kind === 'polarity' ? '' : spec.structure }));
}

/**
 * The charts were drawn again, perhaps for another structure (mito to granules). The viewer follows the one it explains:
 * the same chart, at the same place among its kind, of the structure now shown. Nothing happens when the chart is still
 * there, or when the new structure has no such chart.
 */
function repinToRedrawnChart() {
  var spec = scene.state.explain;
  if (!spec || !hasGeometry()) return;
  var key = explainKey(spec);
  var buttons = [].slice.call(document.querySelectorAll('.pin-3d'));
  if (buttons.some(function(b){ return b.dataset.explain === key; })) return;
  var family = familyKey(spec);
  var same = buttons.filter(function(b){ return b.spec && familyKey(b.spec) === family; });
  if (!same.length) return;
  pinToViewer(same[0].spec, pinIndexOf(same[0]));
}

/** The contacts slider moved: if the viewer is showing groups, it follows. */
function syncViewerGap(gap) {
  if (scene.ctx && scene.state.explain && scene.state.explain.kind === 'group') {
    sceneSetGap(scene.ctx, gap);
  }
}
