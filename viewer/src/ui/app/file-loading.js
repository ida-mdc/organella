/** Say what is being read, and let the browser paint it first. Each step holds the main thread for seconds. */
function loadingStep(text) {
  setText('loading-step', text);
  return new Promise(function(resolve) {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function(){ setTimeout(resolve, 0); });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/** Every row of the report, deep rows with only the columns they are read for. */
async function readReportRows(file, label) {
  var source = ' FROM read_parquet(' + esc(file) + ')';
  // One row is read first for the readability check, so an unreadable file is named as such and not as a binder error. It also gives the column list.
  await loadingStep('opening…');
  var probe = await queryRows('SELECT *' + source + ' LIMIT 1');
  checkReadable(probe, label);
  var present = Object.keys(probe[0]);
  var deep = Object.keys(DEEP_COLUMNS);

  // How many rows of each depth there are: shown to the reader, and a depth with none is skipped.
  var counts = {};
  (await queryRows('SELECT "row_type" AS type, COUNT(*) AS n' + source + ' GROUP BY 1'))
    .forEach(function(r) { counts[r.type] = Number(r.n); });
  var shallow = Object.keys(counts).filter(function(type) {
    return deep.indexOf(type) < 0;
  }).reduce(function(n, type) { return n + counts[type]; }, 0);

  // Everything but the deep rows, whole.
  await loadingStep('reading ' + fmtCount(shallow) + ' object, structure and instance rows…');
  var rows = await queryRows('SELECT *' + source + ' WHERE "row_type" IS NULL'
    + ' OR "row_type" NOT IN (' + deep.map(esc).join(', ') + ')');
  for (var i = 0; i < deep.length; i++) {
    if (!counts[deep[i]]) continue;
    var wanted = ['row_type'].concat(DEEP_COLUMNS[deep[i]]).filter(function(name) {
      return present.indexOf(name) >= 0;
    });
    await loadingStep('reading ' + counts[deep[i]].toLocaleString() + ' ' + deep[i] + ' rows…');
    rows = rows.concat(await queryRows('SELECT ' + wanted.map(escName).join(', ') + source
      + ' WHERE "row_type" = ' + esc(deep[i])));
  }
  await loadingStep('sorting ' + fmtCount(rows.length) + ' rows into the report…');
  return rows;
}

async function loadParquetBuffer(buffer, label) {
  // A file that cannot be read leaves the open report as it was: what the footer and the rows set is put back.
  var before = Object.assign({}, report);
  try {
    var file = await registerReport(buffer);
    var footer = await readFooter(file);
    var rows = await readReportRows(file, label);
    readFooterFields(footer);
    adapt(rows);
  } catch (error) {
    Object.assign(report, before);
    throw error;
  }
  resetLoadState();
  setText('report-source', 'Read from ' + label);
  var described = document.getElementById('report-description');
  renderDescription(described, report.description);
  described.classList.toggle('d-none', !report.description);
  var costEl = document.getElementById('run-cost');
  costEl.replaceChildren.apply(costEl, runCostLines(report.run).map(function(line) {
    var p = document.createElement('div');
    p.textContent = line;
    return p;
  }));
  await loadingStep('drawing…');
  onLoaded();
}

function resetLoadState() {
  geometryReset();
  tilesForgetAll();
  sceneReset();
  paletteReset();
  contactsReset();
  pinSpec(null);
  urlSceneReset();
  scene.state.objectId = null;
  view.only = ''; view.minSize = 0; view.statsEntity = null;
  view.polarRef = null; view.polarFold = null; view.polarHidden = {};
}

function isParquetName(name) {
  return /\.parquet$/i.test(name.split('?')[0].split('#')[0]);
}

function showLoadError(err) {
  // Loading has ended, so say again how to make a report.
  showMakeAReport(true);
  document.getElementById('landing').classList.remove('loading');
  document.getElementById('landing-loading').classList.add('d-none');
  document.getElementById('landing-error').classList.remove('d-none');
  var msg = err && err.message ? err.message : String(err);
  if (msg === 'Failed to fetch') msg = 'Could not reach the server. Check the URL and ensure the server allows cross-origin requests (CORS).';
  setText('landing-error-msg', msg);
}

/** Show or hide how a report is made. Hidden when `?data=` or `organella view` is opening one; shown again if the load fails. */
function showMakeAReport(show) {
  var commands = document.getElementById('landing-commands');
  if (!commands) return;
  if (show) commands.classList.remove('d-none');
  else commands.classList.add('d-none');
}

/** The "Copy" on the commands card. */
if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('DOMContentLoaded', function() {
  var button = document.getElementById('copy-cmd');
  if (!button) return;
  button.addEventListener('click', function() {
    var text = document.querySelector('#landing-commands code').innerText;
    var done = function(){ button.textContent = 'Copied'; setTimeout(function(){ button.textContent = 'Copy'; }, 1400); };
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, done); else done();
  });
});

/** Whether a report is on screen, so opening another floats over it. */
function reportIsOpen() {
  return !document.getElementById('main-content').classList.contains('d-none');
}

function showLoadingOverReport() {
  var landing = document.getElementById('landing');
  landing.classList.add('landing-over');
  landing.classList.remove('d-none');
}

/** Close the card floating over the report, leaving the report as it was. */
function dismissOverReport() {
  var landing = document.getElementById('landing');
  landing.classList.remove('landing-over');
  landing.classList.add('d-none');
  document.getElementById('landing-error').classList.add('d-none');
  document.getElementById('landing-loading').classList.add('d-none');
}

function showLandingForm() {
  if (reportIsOpen()) { dismissOverReport(); return; }
  showMakeAReport(true);
  document.getElementById('landing').classList.remove('loading');
  document.getElementById('landing-form').classList.remove('d-none');
  document.getElementById('landing-loading').classList.add('d-none');
  document.getElementById('topbar').classList.add('d-none');
  document.getElementById('load-btn').classList.add('d-none');
  document.getElementById('topbar-privacy').classList.add('d-none');
  document.getElementById('landing-error').classList.add('d-none');
}

function startLoading(label) {
  // First load: the landing shows the figure, the name and the loading text alone. Over an open report the card floats instead.
  if (reportIsOpen()) showLoadingOverReport();
  else document.getElementById('landing').classList.add('loading');
  document.getElementById('landing-form').classList.add('d-none');
  document.getElementById('landing-loading').classList.remove('d-none');
  document.getElementById('landing-error').classList.add('d-none');
  setText('loading-url', label);
}

function loadFile(file) {
  if (!isParquetName(file.name)) {
    if (reportIsOpen()) showLoadingOverReport(); else showLandingForm();
    showLoadError(new Error(file.name + ' is not a .parquet. An Organella report is one file, '
      + 'written by: organella process <folder> -o report.parquet'));
    return;
  }
  startLoading(file.name);
  setReportUrl(null);
  file.arrayBuffer()
    .then(function(buffer) {
      history.replaceState(null, '', window.location.pathname);
      return loadParquetBuffer(buffer, file.name + ' (' + (file.size/1024).toFixed(0) + ' KB)');
    })
    .catch(showLoadError);
}

function loadFromUrl(url) {
  startLoading(url);
  setReportUrl(new URL(url, window.location.href).href);
  fetch(url)
    .then(function(r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + r.statusText);
      return r.arrayBuffer();
    })
    .then(function(data) {
      // Another report opened over this one starts with none of the first one's view (cell, chart, geometry folder); a link keeps its own.
      var params = reportIsOpen() ? new URLSearchParams() : new URLSearchParams(window.location.search);
      params.set('data', url);
      history.replaceState(null, '', '?' + params);
      // Said only when it came from elsewhere: `organella view` serves page and report from one origin.
      var from = new URL(url, window.location.href);
      return loadParquetBuffer(data, url.split('/').pop()
        + (from.origin === window.location.origin ? '' : ' (' + from.host + ')'));
    })
    .catch(showLoadError);
}

/** Say how many objects have geometry now, and redraw the two sections that use it. */
function afterGeometry() {
  setText('geom-info', report.geometry.length + ' ' + noun(report.geometry.length !== 1) + ' with geometry');
  applyUrlScene();
  drawSections(function(section){ return section.usesGeometry; });
  pinFromUrl();
}

/** Take a handed-over geometry folder, then redraw the two sections that use it. */
function acceptGeometry(fileList, named) {
  setText('geom-info', 'reading geometry…');
  useGeometryFiles(fileList, named)
    .then(afterGeometry)
    .catch(function(err) {
      setText('geom-info', '');
      alert(err && err.message ? err.message : String(err));
    });
}

if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', syncTopbarHeight);

function onLoaded() {
  document.getElementById('landing').classList.remove('landing-over');
  document.getElementById('landing').classList.add('d-none');
  document.getElementById('main-content').classList.remove('d-none');
  document.getElementById('topbar').classList.remove('d-none');
  document.getElementById('load-btn').classList.remove('d-none');
  document.getElementById('topbar-privacy').classList.remove('d-none');
  document.getElementById('global-filters').classList.remove('d-none');
  fillNouns();
  syncTopbarHeight();
  var geomBtn = document.getElementById('geom-btn');
  if (objectsClaimingGeometry().length) geomBtn.classList.remove('d-none');
  initFilters();
  applyUrlView();
  renderAll();
  // With a base URL the geometry is read without choosing a folder (`organella view`). A report read from a URL looks beside itself for the `--with-mesh` folder.
  var base = new URLSearchParams(window.location.search).get('geometry')
    || (report.url ? defaultGeometryBase(report.url) : null);
  if (base && objectsClaimingGeometry().length) {
    useGeometryBase(base)
      .then(afterGeometry)
      .catch(function(err) { console.warn('organella: geometry base unusable', err); });
  }
}
