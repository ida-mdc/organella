// The gallery sits inside the structure block under the distributions it explains: a sphericity outlier in the box is a thumbnail here.

/** How many thumbnails to ask for: whole rows of however many the grid fits. The grid is auto-fill, so its column count follows the width. */
function thumbsWanted(columns, rows) {
  columns = Math.max(1, columns);
  return Math.min(MAX_THUMBS - (MAX_THUMBS % columns), columns * rows);
}

var _thumbStage = null;

/** One small renderer, reused for every thumbnail: a canvas each would exhaust WebGL. */
async function thumbStage() {
  if (!_thumbStage) {
    var canvas = document.createElement('canvas');
    canvas.width = THUMB_PX * 2;
    canvas.height = THUMB_PX * 2;
    _thumbStage = makeStage(await loadThree(), canvas, { shadows: false });
    _thumbStage.resize(THUMB_PX * 2, THUMB_PX * 2);
  }
  return _thumbStage;
}

/** The material for an instance's geometry. A mesh with a skeleton is see-through, so the skeleton shows. */
function instanceMaterial(THREE, item) {
  return new THREE.MeshPhongMaterial(Object.assign({
    vertexColors: true, side: THREE.DoubleSide, shininess: 26, specular: 0x0d0d10
  }, item.skeleton ? { transparent: true, opacity: 0.35, depthWrite: false } : {}));
}

/** One instance into a stage: its shape in `hex`, and its skeleton over it in near-black. */
function addInstance(stage, item, hex) {
  var THREE = stage.THREE;
  var geometry = mergeInstances(THREE, [{ geometry: item.geometry, rgb: toLinearRgb(hex) }]);
  if (geometry) {
    stage.scene.add(item.flat
      ? drawnLines(THREE, geometry)
      : new THREE.Mesh(geometry, instanceMaterial(THREE, item)));
  }
  if (item.skeleton) {
    var lines = mergeInstances(THREE, [{ geometry: item.skeleton,
                                         rgb: [0.09, 0.08, 0.06].map(toLinear) }]);
    if (lines) {
      stage.scene.add(drawnLines(THREE, lines));
    }
  }
}

async function paintThumb(target, item, hex) {
  var stage = await thumbStage();
  stage.clear();
  stage.setPlanar(report.planar);
  addInstance(stage, item, hex);
  stage.fit();
  var context = target.getContext('2d');
  context.clearRect(0, 0, target.width, target.height);
  context.drawImage(stage.renderer.domElement, 0, 0, target.width, target.height);
}

var _modalStage = null;

/** The full-size look at one instance, with its skeleton if it has one. */
async function openInstance(item, title) {
  var overlay = document.createElement('div');
  overlay.className = 'instance-overlay';
  var panel = document.createElement('div');
  panel.className = 'instance-panel';
  var head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;gap:.6rem;color:' + CS.ink2
    + ';font-size:.8rem';
  head.append(title);
  var close = document.createElement('button');
  close.textContent = 'Close';
  close.className = 'btn btn-sm btn-outline-dark';
  close.style.marginLeft = 'auto';
  head.appendChild(close);
  var canvas = document.createElement('canvas');
  panel.append(head, canvas);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  var dismiss = function() {
    if (_modalStage) _modalStage.clear();
    overlay.remove();
  };
  close.addEventListener('click', dismiss);
  overlay.addEventListener('click', function(event){ if (event.target === overlay) dismiss(); });

  var THREE = await loadThree();
  // The modal keeps its stage across openings, as the gallery does.
  if (!_modalStage || _modalStage.renderer.domElement !== canvas) {
    if (_modalStage) _modalStage.dispose();
    _modalStage = makeStage(THREE, canvas, { shadows: false });
  }
  var stage = _modalStage;
  stage.clear();
  stage.setPlanar(report.planar);
  // The card is drawn from the coarsest level; the full-size look wants the finest, and shows the coarse one until it is read.
  if (item.levels && item.meshes) {
    tilesFinest(item.meshes, item.levels).then(function(geometry) {
      if (!geometry || !overlay.isConnected) return;
      stage.clear();
      addInstance(stage, Object.assign({}, item, { geometry: geometry }), item.hex);
      stage.draw();
    }, function(error){ console.warn('the full-detail mesh would not load; showing the coarse one:', error); });
  }
  addInstance(stage, item, item.hex);
  stage.resize(canvas.clientWidth, canvas.clientHeight);
  stage.fit();
}

// The instances in the viewer: a tab beside the charts, cards of one structure at a time. The structure follows the one the charts are on until the reader picks another.

/** Structures with geometry to browse: labelled ones card by card, masks one per object. */
function galleryChoices() {
  var labels = uniq(report.instances.map(function(r){ return r.entity_name; }));
  var masks = uniq(report.ents.filter(function(r){ return r.entity_kind === 'mask'; })
                       .map(function(r){ return r.entity_name; }))
    .filter(function(name){ return labels.indexOf(name) < 0; });
  return { labels: labels, masks: masks };
}

function showDockTab(tab, entity) {
  if (!hasGeometry()) return;
  scene.dock.tab = tab;
  if (entity) scene.dock.entity = entity;
  syncDock();
}

/** Which of the viewer's two tabs is up; the gallery is only (re)drawn when it is. */
function syncDock() {
  var dockScene = document.getElementById('dock-scene');
  var gallery = document.getElementById('dock-gallery');
  var tabs = document.getElementById('dock-tabs');
  if (!dockScene || !gallery || !tabs) return;
  var browsing = hasGeometry() && scene.dock.tab === 'gallery';
  dockScene.classList.toggle('d-none', browsing);
  gallery.classList.toggle('d-none', !browsing);
  var status = document.getElementById('dock-status');
  if (status) status.classList.toggle('d-none', browsing);
  tabs.replaceChildren();
  [['scene', Noun()], ['gallery', 'Instances']].forEach(function(entry) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'dock-tab' + ((entry[0] === 'gallery') === browsing ? ' active' : '');
    button.textContent = entry[1];
    button.addEventListener('click', function(){ showDockTab(entry[0]); });
    tabs.appendChild(button);
  });
  if (browsing) renderDockGallery();
}

function renderDockGallery() {
  var host = document.getElementById('dock-gallery');
  var choices = galleryChoices();
  var all = choices.labels.concat(choices.masks);
  if (!all.length) { host.replaceChildren(); return; }
  if (all.indexOf(scene.dock.entity) < 0) {
    scene.dock.entity = all.indexOf(view.statsEntity) >= 0 ? view.statsEntity : all[0];
  }
  var kind = choices.labels.indexOf(scene.dock.entity) >= 0 ? 'label' : 'file';
  // Redrawn when what it shows changes; reading and drawing a strip of shapes is slow.
  var key = [scene.dock.entity, view.only, view.groupBy, report.geometry.length, kind].join('|');
  if (scene.dock.drawn === key && host.childNodes.length) return;
  scene.dock.drawn = key;
  host.replaceChildren();
  var bar = document.createElement('div');
  bar.className = 'ctrl-bar';
  var labelOf = new Map(all.map(function(name) {
    return [name, name + (choices.masks.indexOf(name) >= 0 ? ' (one per ' + noun() + ')' : '')];
  }));
  bar.appendChild(selector('Structure', all, scene.dock.entity, function(value) {
    scene.dock.entity = value;
    renderDockGallery();
  }, labelOf));
  var strip = document.createElement('div');
  host.append(bar, strip);
  // Two rows to begin with: one row of a wide column is a lot of empty card.
  renderGallery(strip, scene.dock.entity, kind === 'file' ? 'file' : undefined,
                { rows: GALLERY_ROWS[1] });
}

/** Where a structure's gallery goes: in the viewer if there is geometry (here only a pointer to it), else the gallery's explanation of how to get some. */
function galleryOrPointer(container, entity, rowType) {
  if (!hasGeometry()) { renderGallery(container, entity, rowType); return; }
  container.replaceChildren();
  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'explain-release';
  button.style.cssText = 'font-size:.78rem;padding:.25rem .8rem;margin-bottom:.8rem';
  button.textContent = 'Browse the ' + entity + (rowType === 'file' ? ' of every ' + noun()
    : ' instances') + ' in the viewer →';
  button.addEventListener('click', function(){ showDockTab('gallery', entity); });
  container.appendChild(button);
}

/**
 * The gallery strip for one structure, inside its block.
 * `rowType` says what a card is: one instance, or, for a structure segmented as one piece, that piece (one card per object).
 */
function renderGallery(container, entity, rowType, opts) {
  container.replaceChildren();
  var masks = rowType === 'file';
  var thing = masks ? 'mask' : 'instance';
  var objects = filteredGeometry();
  if (!objects.length) {
    geometryHint(container, 'the ' + thing + 's are drawn here');
    return;
  }

  var metrics = geometryMetrics();
  var state = { metric: metrics[0], order: 'highest',
                rows: (opts && opts.rows) || GALLERY_ROWS[0] };
  var shell = galleryShell(container);
  var draw = function() {
    return drawGallery(shell, { entity: entity, rowType: rowType, masks: masks, thing: thing, objects: objects, state: state });
  };
  shell.bar.appendChild(selector('Sort by', metrics, state.metric, function(value) {
    state.metric = value;
    draw();
  }, new Map(metrics.map(function(m){ return [m, labelFor(m)]; }))));
  shell.bar.appendChild(selector('Pick', ['highest', 'lowest', 'random'], state.order, function(value) {
    state.order = value;
    draw();
  }));
  shell.bar.appendChild(selector('Rows', GALLERY_ROWS, state.rows, function(value) {
    state.rows = Number(value);
    draw();
  }));
  draw();
}

/** The parts of a gallery in `container`: the controls, what a card's border means, the cards, the colour scale and a line of text. */
function galleryShell(container) {
  var shell = {};
  shell.bar = document.createElement('div');
  shell.bar.className = 'ctrl-bar';
  shell.grid = document.createElement('div');
  shell.grid.className = 'gallery-grid';
  // Under the cards, filled once they are read and the scale's ends are known.
  shell.rampHost = document.createElement('div');
  shell.rampHost.className = 'metric-scale';
  shell.footer = document.createElement('div');
  shell.footer.className = 'chart-note';
  // What the border of a card means: the group (or cell) it belongs to, in the colour the charts give it.
  shell.borderKey = document.createElement('div');
  shell.borderKey.className = 'chart-legend';
  container.append(shell.bar, shell.borderKey, shell.grid, shell.rampHost, shell.footer);
  return shell;
}

/** Read the cards the controls ask for and draw them, one at a time. */
async function drawGallery(shell, g) {
  var grid = shell.grid, state = g.state;
  grid.replaceChildren();
  var loading = document.createElement('p');
  loading.className = 'chart-note';
  loading.textContent = 'Reading geometry…';
  grid.appendChild(loading);
  try {
    var read = await readGalleryRows(shell, g);
    grid.replaceChildren();
    if (!read.rows.length) {
      shell.footer.textContent = 'No ' + g.entity + ' ' + g.thing + ' has a '
        + labelFor(state.metric) + '.';
      return;
    }
    // Two encodings: the shape's colour is the sort metric on the 3D scene's scale; the border is the object or group, in the charts' colour.
    // The scale spans the whole population of the structure, not the cards on screen; scaled to each other the largest cards would span the full range.
    var scale = metricSpan(g.entity, g.objects, state.metric, read.rows);
    var colourFor = function(value) {
      return isFinite(value) ? viridisHexAt((value - scale.low) / (scale.high - scale.low))
                             : '#9aa0a6';
    };
    shell.rampHost.replaceChildren();
    shell.rampHost.appendChild(colourRamp({ label: labelFor(state.metric),
                                            low: scale.low, high: scale.high }));
    // A mask card is named after its object. Object names are paths that differ in the middle, so the shared prefix and suffix come off, as on the chart ticks.
    var owners = uniq(read.rows.map(function(r){ return String(r.object_id); }));
    var shortOwner = {};
    shortFacetLabels(owners).forEach(function(short, i){ shortOwner[owners[i]] = short; });
    var seenBorders = {};
    shell.borderKey.replaceChildren();
    for (const row of read.rows) {
      var drawable = decodeDrawable(row);
      if (!drawable) continue;
      var card = galleryCard(row, drawable, g, colourFor, shortOwner);
      grid.appendChild(card.element);
      addBorderKey(shell.borderKey, seenBorders, card.borderOwner, shortOwner[card.owner]);
      // Sequential: one WebGL stage draws them all.
      await paintThumb(card.thumb, card.item, card.hex);
    }
    shell.footer.textContent = galleryFooter(read, g);
  } catch (error) {
    grid.replaceChildren();
    shell.footer.textContent = 'Could not read the geometry: ' + (error && error.message ? error.message : String(error));
  }
}

/** The cards the controls ask for, and how many there are in all. */
async function readGalleryRows(shell, g) {
  var state = g.state;
  var columns = Math.max(1, getComputedStyle(shell.grid).gridTemplateColumns.split(' ')
    .filter(Boolean).length);
  var wanted = thumbsWanted(columns, state.rows);
  // Objects whose geometry has levels of detail give the look at one instance its finest level.
  var hasLevels = await Promise.all(g.objects.map(async function(o) {
    if (o.hasLevels === undefined) o.hasLevels = await geometryHasColumn(o.path, 'multires');
    return o.hasLevels;
  }));
  var withLevels = hasLevels.some(Boolean);
  var source = sourceOf(g.objects, withLevels && !hasLevels.every(Boolean));
  var totals = await queryRows(
    galleryCountSql(source, g.entity, state.metric, g.rowType));
  var rows = await queryRows(
    gallerySql(source, g.entity, state.metric, state.order, wanted, g.rowType, withLevels));
  return { rows: rows, total: Number((totals[0] || {}).n || 0) };
}

/** One card: a canvas for the thumbnail and a caption, with what pressing it opens. */
function galleryCard(row, drawable, g, colourFor, shortOwner) {
  var state = g.state;
  var owner = String(row.object_id);
  var object = g.objects.find(function(o){ return o.id === owner; });
  var element = document.createElement('figure');
  element.className = 'gallery-card';
  element.style.borderColor = gColor(view.groupBy === 'group' && object
    ? object.group : owner);
  var thumb = document.createElement('canvas');
  thumb.width = THUMB_PX * 2;
  thumb.height = THUMB_PX * 2;
  var caption = document.createElement('figcaption');
  var value = numOrNull(row.value);
  var hex = colourFor(value);
  // A mask card is named by its object, an instance by its label number. The full name is the hover.
  var name = g.masks ? shortOwner[owner] : '#' + row.label;
  caption.textContent = name + ' · ' + (isFinite(value) ? value.toPrecision(3) : '-');
  caption.title = owner + ': ' + labelFor(state.metric) + ' ' + value;
  element.append(thumb, caption);
  var item = { geometry: drawable.geometry, flat: drawable.flat, skeleton: decodePayload(row.skeleton, 2),
               levels: levelsOf(row.multires), meshes: object && object.meshes };
  var title = owner + ' · ' + g.entity + (g.masks ? '' : ' #' + row.label);
  element.addEventListener('click', function() {
    openInstance(Object.assign({ hex: hex }, item),
      title + ' · ' + labelFor(state.metric) + ' ' + (isFinite(value) ? value.toPrecision(4) : '-'));
  });
  return { element: element, thumb: thumb, item: item, hex: hex, owner: owner,
           borderOwner: view.groupBy === 'group' && object ? object.group : owner };
}

/** One entry in the key to the card borders, the first time its group or object comes up. */
function addBorderKey(borderKey, seen, borderOwner, shortName) {
  if (seen[borderOwner]) return;
  seen[borderOwner] = true;
  borderKey.insertAdjacentHTML('beforeend', '<span class="d-inline-flex align-items-center gap-1">'
    + '<span style="display:inline-block;width:11px;height:11px;border-radius:3px;border:2px solid '
    + gColor(borderOwner) + '"></span>' + escHtml(view.groupBy === 'group' ? String(borderOwner) : shortName) + '</span>');
}

/** The line under the cards: how many of how many, how they were picked, and what a click does. */
function galleryFooter(read, g) {
  var state = g.state;
  return read.rows.length + ' of '
    + read.total.toLocaleString() + ' ' + g.entity + ' '
    + g.thing + 's, '
    + (state.order === 'random' ? 'a random sample' : state.order) + ' by '
    + labelFor(state.metric).toLowerCase() + ', across ' + g.objects.length + ' '
    + noun(g.objects.length !== 1) + '. Click one to look at it properly'
    // Only instances are skeletonised, so only their strip is worth the caveat.
    + (g.masks ? '.' : '; one with a skeleton is drawn see-through.');
}
