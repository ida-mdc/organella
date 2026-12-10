var SUBNAV = [['s-overview', 'Overview'], ['s-3d', null],
              ['s-entities', 'Structures'], ['s-groups', 'Contact groups'],
              ['s-polarity', 'Polarity'], ['s-structure', 'Files'], ['s-failed', 'Not processed']];

/** The section nav under the top bar: only the sections there are, numbered as they are. */
function buildSubnav() {
  var nav = document.getElementById('subnav');
  if (!nav) return;
  nav.replaceChildren();
  var docked = document.getElementById('main-content').classList.contains('docked');
  var count = 0;
  SUBNAV.forEach(function(entry) {
    var section = document.getElementById(entry[0]);
    // The viewer is a column beside the page when there is geometry, and not a section of it.
    if (!section || section.classList.contains('d-none') || (entry[0] === 's-3d' && docked)) return;
    count++;
    var link = document.createElement('a');
    link.href = '#' + entry[0];
    link.dataset.target = entry[0];
    link.innerHTML = '<span class="num">' + (count < 10 ? '0' : '') + count + '</span>'
      + escHtml(entry[1] || 'The ' + noun() + ' in ' + dimsWord());
    link.addEventListener('click', function(event) {
      event.preventDefault();
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    nav.appendChild(link);
  });
  markSection();
}

/** Which section the reader is in: the last one whose top has passed the bar. */
function markSection() {
  var nav = document.getElementById('subnav');
  if (!nav || !nav.querySelectorAll) return;
  var edge = (document.getElementById('topbar') || { offsetHeight: 0 }).offsetHeight + 40;
  var current = null;
  nav.querySelectorAll('a').forEach(function(link) {
    var section = document.getElementById(link.dataset.target);
    if (section && section.getBoundingClientRect().top <= edge) current = link;
  });
  nav.querySelectorAll('a').forEach(function(link) {
    link.classList.toggle('active', link === (current || nav.querySelector('a')));
  });
}

var _markQueued = false;

// Not in node, where the page's own code is run to be tested and there is no window.
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('scroll', function() {
    if (_markQueued) return;
    _markQueued = true;
    requestAnimationFrame(function(){ _markQueued = false; markSection(); });
  }, { passive: true });
}

/**
 * Structures as pills in `host`, in the colours the rest of the page gives them. `entries` are
 * `{ name, label, colour, note }` (colour and note may be null); `isActive(name)` marks the
 * chosen one and `onPick(name)` runs on a click.
 */
function structurePills(host, entries, isActive, onPick) {
  if (!host || !host.replaceChildren) return;
  host.replaceChildren();
  var label = document.createElement('span');
  label.className = 'pill-label';
  label.textContent = 'Structure';
  host.appendChild(label);
  entries.forEach(function(entry) {
    var pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'pill' + (isActive(entry.name) ? ' active' : '');
    if (entry.colour) pill.style.setProperty('--c', entry.colour);
    pill.innerHTML = (entry.colour ? '<i style="background:' + entry.colour + '"></i>' : '')
      + escHtml(entry.label) + (entry.note ? ' <small>' + entry.note + '</small>' : '');
    pill.addEventListener('click', function(){ onPick(entry.name); });
    host.appendChild(pill);
  });
}
