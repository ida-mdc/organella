// The atlas: a report read as a short illustrated paper about its own data. Every figure is drawn from the report
// for this dataset: which object is typical, which instances to show, which measurements differ.
//   ?report=<name or URL>   a published example by name, or any report URL
//   &base=<URL>             where the published examples are (default: the public store)
//   &only=<figure>          one figure alone, under the dataset's title and description; with &print=1 at print size, for export
import { reloadWith, followFigures } from './kit/state.js';
import { Report } from './kit/data.js';
import { CSS, palette, pretty } from './kit/style.js';
import { esc, screen } from './kit/figure.js';
import { story } from './kit/story.js';
import { SETS, BASE as DEFAULT_BASE, setOf, setTitle } from './kit/sets.js';
import { plate, plateTitle } from './figures/plate.js';
import { dataset } from './figures/dataset.js';
import { volumes, canShowVolumes } from './figures/volumes.js';
import { measured } from './figures/measured.js';
import { groupsFigure } from './figures/groups.js';
import { every } from './figures/every.js';
import { structureFigure } from './figures/structure.js';
import { where, canShowWhere } from './figures/where.js';
import { near, canShowNear } from './figures/near.js';
import { numbers } from './figures/numbers.js';
import { measures, canShowMeasures } from './figures/measures.js';
import { polarityFigure, canShowPolarity } from './figures/polarity.js';
import { orient, canShowOrient } from './figures/orient.js';
import { runTable } from './figures/run.js';
import { chains, canShowChains } from './figures/chains.js';
import { connected, canShowConnected } from './figures/connected.js';

document.getElementById('kitcss').textContent = CSS;
const P = new URLSearchParams(location.search);
const BASE = P.get('base') || DEFAULT_BASE;
const reportParam = P.get('report') || SETS[0].key;
const url = /[/.]/.test(reportParam) ? reportParam : BASE + reportParam + '.parquet';

const pick = document.getElementById('pick');
pick.innerHTML = SETS.map(s => `<option value="${s.key}" ${s.key === reportParam ? 'selected' : ''}>${esc(setTitle(s))}</option>`).join('')
  + (setOf(reportParam) ? '' : `<option selected>${esc(reportParam.split('/').pop())}</option>`);
const go = r => { const p = new URLSearchParams(location.search); p.set('report', r); p.delete('object'); p.delete('structure'); location.search = p; };
pick.onchange = () => go(pick.value);
document.getElementById('url').onkeydown = e => { if (e.key === 'Enter' && e.target.value) go(e.target.value.trim()); };
if (P.get('print')) document.body.classList.add('print');

// Figures are laid out at print size and shown larger, up to about 970 px, so a caption as wide as its figure still reads.
const main = document.querySelector('main');
const fit = () => {
  const z = P.get('print') ? 1 : Math.max(1, Math.min(1.35, (main.clientWidth - 96) / 720));
  screen.zoom = z; document.documentElement.style.setProperty('--zoom', z);
};
fit();
let resizing;
addEventListener('resize', () => { fit(); clearTimeout(resizing); resizing = setTimeout(() => screen.figures.forEach(f => f.drawAll()), 250); });

const figs = document.getElementById('figs'), toc = document.getElementById('toc'), mast = document.getElementById('mast');
let pagePart = null;
const slot = (key, title) => {
  // The page carries the same part headings as the contents beside it.
  const part = PARTS[key] || 'Structures';
  if (part !== pagePart && !P.get('only')) { const h = document.createElement('h2'); h.className = 'parthead'; h.textContent = part; figs.appendChild(h); pagePart = part; }
  const d = document.createElement('div'); d.className = 'wait'; d.id = 'fig-' + key; d.textContent = title + ' …'; d.style.minHeight = '420px'; figs.appendChild(d); return d;
};
let tocPart = null;
const PARTS = { dataset: 'Data and metrics', volumes: 'Data and metrics', cell: 'Data and metrics', measured: 'Data and metrics', groups: 'Data and metrics', every: 'Supplementary', where: 'Relations', orient: 'Relations', polarity: 'Relations',
  near: 'Relations', connected: 'Relations', chains: 'Relations', numbers: 'Supplementary', run: 'Supplementary' };
const tocEntry = (key, n, title) => {
  const part = PARTS[key] || 'Structures';
  if (part !== tocPart) { const h = document.createElement('div'); h.className = 'part'; h.textContent = part; toc.appendChild(h); tocPart = part; }
  const a = document.createElement('a'); a.href = '#fig-' + key; a.dataset.k = key;
  // A structure's per-object figure sits under its own name when the lettered one is just above it, with the rest of its title.
  const sub = key.startsWith('m:') && toc.lastElementChild?.dataset?.k === 's:' + key.slice(2);
  if (sub) a.className = 'sub';
  a.innerHTML = `<span class="n">${n}</span>${sub ? esc(title.slice(title.indexOf(': ') + 2)) : title}`;
  toc.appendChild(a);
};

async function build() {
  followFigures();
  mast.innerHTML = `<div class="kicker">Opening</div><h1>${esc(reportParam.split('/').pop())}</h1>`;
  const R = await Report.open(url);
  const colours = palette(R.structures.map(s => s.name), R.mask);
  R.colours = colours;
  const only = P.get('only');
  const known = setOf(reportParam) && setTitle(setOf(reportParam));
  // What the report holds, in a line: how many objects, in which groups, how many structures, in how many dimensions.
  // The report's description: a paragraph per blank-line block, with its web addresses as links.
  const describe = text => text.trim().split(/\n\s*\n/).filter(Boolean).map(block => `<p class="about">${
    esc(block.replace(/\s*\n\s*/g, ' ')).replace(/https?:\/\/[^\s<]+[^\s<.,;:)]/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`)}</p>`).join('');
  const words = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
  const count = (n, noun) => `${n < words.length ? words[n] : n} ${n === 1 ? noun : noun + 's'}`;
  const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
  const groups = R.groups.length > 1 ? ` in ${count(R.groups.length, 'group')}, ${R.groups.map(esc).join(' and ')}` : '';
  const holds = cap(`${count(R.objects.length, R.noun)}${groups}; ${count(R.structures.filter(s => s.name !== R.mask).length, 'structure')}, in ${R.dims}D.`);
  mast.innerHTML = `<div class="kicker">${esc(setOf(reportParam)?.source || 'Organella atlas')}</div><h1>${esc(known || pretty(R.name))}</h1>`
    + `<p class="holds">${holds}</p>` + factsLine(R)
    + describe(R.meta.organella_description || '')
    + `<div class="chips">${R.structures.map(s => `<span><i style="background:${colours[s.name]}"></i>${pretty(s.name)}</span>`).join('')}</div>`;

  // What groups are compared by, when files hold many objects: the files, or the objects.
  if (P.get('by') === 'object' || P.get('by') === 'file') R.by = P.get('by');
  if (R.manyPerFile && R.groups.length > 1) {
    const box = document.getElementById('by-box'), sel = document.getElementById('by');
    box.hidden = false;
    sel.innerHTML = `<option value="file" ${R.by === 'file' ? 'selected' : ''}>file against file</option><option value="object" ${R.by === 'object' ? 'selected' : ''}>${esc(R.noun)} against ${esc(R.noun)}</option>`;
    sel.onchange = () => reloadWith({ by: sel.value });
  }
  const typicalId = R.typical();
  const typical = R.byId[P.get('object')] ? P.get('object') : typicalId;
  cellPicker(R, typical, typicalId);
  const Noun = R.noun.charAt(0).toUpperCase() + R.noun.slice(1);
  const plan = [['dataset', 'Dataset overview']];
  if (canShowVolumes(R)) plan.push(['volumes', `${Noun}s in their volume`]);
  plan.push(['cell', plateTitle(R, typical)], ['measured', 'Metric overview']);
  if (R.groups.length > 1) plan.push(['groups', 'Differences between groups']);
  if (canShowWhere(R)) plan.push(['where', 'Spatial distribution of structures']);
  // The lean follows the depth figure directly: both turn every object so its axis points up, and share one reference.
  if (canShowPolarity(R)) plan.push(['polarity', 'Polarity']);
  if (canShowOrient(R)) plan.push(['orient', `${Noun} orientation`]);
  if (canShowNear(R)) plan.push(['near', `${R.dims === 2 ? 'Pixel' : 'Voxel'} proximity between structures`]);
  if (canShowConnected(R)) plan.push(['connected', 'Instance proximity to structures']);
  if (canShowChains(R)) plan.push(['chains', 'Contact networks']);
  // Every structure: one with instances gets its lettered figure and its measurements, a whole structure its measurements.
  const inst = new Set(R.instanceStructures.map(x => x.s));
  // The object itself first: its own size and shape.
  if (R.mask && canShowMeasures(R, R.mask)) plan.push(['m:' + R.mask, `${pretty(R.mask)}: metrics per ${R.noun}`]);
  for (const s of R.structures) {
    if (s.name === R.mask) continue;
    if (inst.has(s.name)) plan.push(['s:' + s.name, `${pretty(s.name)}: instance metrics`]);
    if (canShowMeasures(R, s.name)) plan.push(['m:' + s.name, `${pretty(s.name)}: metrics per ${R.noun}`]);
  }
  // The supplement: every object side by side, then the two tables.
  plan.push(['every', `Overview of all ${R.noun}s`], ['numbers', 'Measurement table'], ['run', 'Run parameters']);
  const wanted = only ? plan.filter(p => only.split(',').includes(p[0])) : plan;
  const slots = {};
  const numberOf = {};
  numberAll(wanted.map(w => w[0]), numberOf);
  wanted.forEach(([k, t]) => { slots[k] = slot(k, t); tocEntry(k, short(numberOf[k]), t); });
  findIndex(R, wanted);

  const jump = s => document.getElementById('fig-' + (inst.has(s) ? 's:' : 'm:') + s)?.scrollIntoView({ behavior: 'smooth' });
  // A measurement picked in a structure's per-object figure is drawn in its lettered figure.
  const showMetric = async (s, metric) => {
    const host = document.getElementById('fig-s:' + s);
    if (!host) return;
    host.innerHTML = '';
    await structureFigure(host, R, { structure: s, number: numberOf['s:' + s], colours, id: typical, metric });
    host.scrollIntoView({ behavior: 'smooth' });
  };
  // The structures share one paragraph, above the first of their figures.
  const firstOfStructures = wanted.map(w => w[0]).find(k => /^[sm]:/.test(k));
  // Figures are built one at a time, the ones on or near the screen first and the rest in page order, so a figure jumped to does not
  // wait for all those above it.
  const onScreen = new Set();
  const watch = new IntersectionObserver(es => { for (const e of es) (e.isIntersecting ? onScreen.add(e.target.id.slice(4)) : onScreen.delete(e.target.id.slice(4))); }, { rootMargin: '600px 0px' });
  Object.values(slots).forEach(el => watch.observe(el));
  // A link to one figure goes there at once, so that figure is the first built.
  if (location.hash.startsWith('#fig-')) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  const todo = wanted.map(w => w[0]);
  // The observer reports what is on screen after the first frame.
  await new Promise(r => setTimeout(r, 60));
  while (todo.length) {
    await new Promise(r => requestAnimationFrame(r));
    const i = Math.max(0, todo.findIndex(k => onScreen.has(k)));
    const [k] = todo.splice(i, 1);
    watch.unobserve(slots[k]);
    await buildOne(k);
  }
  watch.disconnect();
  renumber(wanted.map(w => w[0]).filter(k => k in numberOf), numberOf);
  // For a script driving the page: which figures failed, and why.
  window.__out = JSON.stringify({ report: reportParam, failed: [...document.querySelectorAll('#figs .error')].map(e => e.textContent) });
  window.__ready = true;

  async function buildOne(k) {
    const host = document.createElement('div'); host.id = 'fig-' + k;
    const number = numberOf[k];
    let result;
    try {
      if (k === 'dataset') await dataset(host, R, { number, colours });
      else if (k === 'volumes') result = await volumes(host, R, { number, id: typical });
      else if (k === 'cell') await plate(host, R, { id: typical, number, colours, onPick: jump });
      else if (k === 'measured') await measured(host, R, { id: typical, number, colours });
      else if (k === 'groups') await groupsFigure(host, R, { number, colours });
      else if (k === 'every') await every(host, R, { number, colours, typical });
      else if (k === 'where') result = await where(host, R, { number, colours });
      else if (k === 'near') await near(host, R, { id: typical, number, colours });
      else if (k === 'connected') result = await connected(host, R, { id: typical, number, colours });
      else if (k === 'chains') result = await chains(host, R, { id: typical, number, colours });
      else if (k === 'orient') result = await orient(host, R, { number, colours });
      else if (k === 'polarity') result = await polarityFigure(host, R, { id: typical, number, colours });
      else if (k === 'numbers') numbers(host, R, { number, colours, typical });
      else if (k === 'run') runTable(host, R, { number, colours, typical });
      else if (k.startsWith('m:')) result = await measures(host, R, { structure: k.slice(2), number, colours, id: typical, onPick: m => showMetric(k.slice(2), m) });
      else if (k.startsWith('s:')) result = await structureFigure(host, R, { structure: k.slice(2), number, colours, id: typical });
      // A figure with nothing to draw for this report leaves no trace, in the page or the contents.
      if (result === null) { slots[k].remove(); [...toc.querySelectorAll('a')].find(x => x.dataset.k === k)?.remove(); delete numberOf[k]; return; }
      slots[k].replaceWith(host);
      aloneButton(host, k, only);
      const text = /^[sm]:/.test(k) ? (k === firstOfStructures ? story('structures', R) : '') : story(k, R);
      if (text) { const p = document.createElement('p'); p.className = 'story'; p.textContent = text; host.before(p); }
      // A link to one figure lands on it once it is drawn.
      if (decodeURIComponent(location.hash) === '#fig-' + k) host.scrollIntoView();
    } catch (err) {
      console.error(err);
      slots[k].innerHTML = `<span class="error">${k}: ${err.message}</span>`; slots[k].style.minHeight = '';
    }
  }
}

build().catch(err => { console.error(err); mast.innerHTML += `<p class="error">${err.message}</p>`; window.__ready = true; window.__debug = String(err.stack); });

/**
 * A button beside the export buttons: on the whole report it opens the page with this figure alone (&only=<figure>), an address
 * to share that loads only what the figure needs; on a page of one figure it goes back to the whole report, at this figure.
 */
function aloneButton(host, k, only) {
  const bar = host.querySelector('.fexport');
  if (!bar || P.get('print')) return;
  const b = document.createElement('button');
  b.textContent = only ? 'All figures' : 'Alone';
  b.title = only ? 'The whole report, at this figure' : 'This figure alone, with the dataset title and description: an address to share';
  b.onclick = () => { history.replaceState(null, '', '#fig-' + k); reloadWith({ only: only ? null : k }); };
  bar.appendChild(b);
}

/** Which object the figures are drawn on: the typical one unless another is picked. */
function cellPicker(R, current, typical) {
  const sel = document.getElementById('cell');
  if (!sel) return;
  document.getElementById('cell-label').textContent = `${R.noun.charAt(0).toUpperCase() + R.noun.slice(1)} drawn`;
  const objs = R.objects.slice().sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  sel.innerHTML = objs.map(o => `<option value="${esc(o.object_id)}" ${o.object_id === current ? 'selected' : ''}>${esc((R.groups.length > 1 ? o.group + ' · ' : '') + o.name)}${o.object_id === typical ? ' (typical)' : ''}</option>`).join('');
  sel.onchange = () => reloadWith({ object: sel.value === typical ? null : sel.value });
}

/**
 * Find: every figure by its title, by the questions the report's sections asked, and by each measurement it draws.
 * With nothing typed it lists the report's sections and where each now is.
 */
function findIndex(R, wanted) {
  const input = document.getElementById('find'), out = document.getElementById('found');
  if (!input) return;
  const has = k => wanted.some(w => w[0] === k), title = k => wanted.find(w => w[0] === k)?.[1];
  const n = R.noun, entries = [];
  const add = (k, text, from = '') => { if (has(k)) entries.push({ k, text, from, title: title(k) }); };
  // The report's sections, by the names and questions it used.
  const SECTIONS = [
    ['Overview', ['run', 'every', 'groups'], ['facts', 'resolution', 'voxel size', 'distance cap', 'surface blur', `how much of each structure is there`, 'differences', 'significance', 'p value']],
    [`Looking at a single ${n}`, ['cell', 'measured'], ['3D', 'viewer', 'colour by structure', 'explode']],
    ['Structure by structure', R.structures.filter(s => s.name !== R.mask).flatMap(s => ['s:' + s.name, 'm:' + s.name]), ['inspecting individual instances', 'how big and what shape', 'how far from other structures', 'end', 'tip']],
    ['How much of the body lies near a structure', ['near'], ['every voxel', 'baseline', 'voxel density']],
    ['Connected to a structure', ['connected'], ['connected', 'not connected', 'within distance', 'how many are close to']],
    ['Contact groups', ['chains'], ['touching within', 'gap', 'chain', 'neighbours', 'how large do the networks get', 'contact networks']],
    ['Polarity', ['polarity', 'where'], ['which way does each structure point', 'how strongly does it lean', 'V', 'R', 'how far out does it sit', 'which space does each structure occupy', 'where does each structure sit']],
    ['List of files', ['run', 'numbers'], ['file', 'extent', 'csv']],
    ['Not processed', ['run'], ['failed', 'error']],
  ];
  const sections = SECTIONS.map(([name, keys, words]) => ({ name, keys: keys.filter(has), words })).filter(x => x.keys.length);
  for (const x of sections) for (const k of x.keys) add(k, [x.name, ...x.words].join(' '), x.name);
  for (const [k, t] of wanted) add(k, t);
  // Each measurement, under the structure's per-object figure.
  const order = new Set();
  for (const m of R.metrics) {
    const key = 'm:' + m.structure, text = `${pretty(m.structure)} ${m.label}`;
    if (order.has(key + text)) continue; order.add(key + text);
    add(key, text, `${pretty(m.structure)}: ${m.label}`);
  }
  const link = e => `<a href="#fig-${esc(e.k)}">${esc(e.title)}${e.from ? `<small>${esc(e.from)}</small>` : ''}</a>`;
  const show = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) {
      out.innerHTML = '<div class="hint">The report\'s sections</div>' + sections.map(x => `<div class="was">${esc(x.name)}</div>`
        + x.keys.slice(0, 4).map(k => link({ k, title: title(k) })).join('') + (x.keys.length > 4 ? `<div class="more">and ${x.keys.length - 4} more</div>` : '')).join('');
      return;
    }
    const hits = [], seen = new Set();
    for (const e of entries) {
      const t = (e.text + ' ' + e.title).toLowerCase();
      if (words.every(w => t.includes(w)) && !seen.has(e.k + e.from)) { seen.add(e.k + e.from); hits.push(e); }
    }
    out.innerHTML = hits.length ? hits.slice(0, 14).map(link).join('') : '<div class="hint">Nothing by that name</div>';
  };
  // The list floats over the page beside the column, under the box.
  const place = () => { const r = input.getBoundingClientRect(); out.style.left = r.left + 'px'; out.style.top = r.bottom + 4 + 'px'; };
  input.addEventListener('focus', () => { place(); out.hidden = false; show(); });
  input.addEventListener('input', show);
  input.addEventListener('keydown', e => { if (e.key === 'Escape') { input.blur(); out.hidden = true; } if (e.key === 'Enter') out.querySelector('a')?.click(); });
  document.addEventListener('click', e => { if (!e.target.closest('.findbox')) out.hidden = true; });
  out.addEventListener('click', e => { if (e.target.closest('a')) { out.hidden = true; input.value = ''; } });
}

/** The settings a reader checks first, in a line under the title: voxel size, distance cap, version. The run table has the rest. */
function factsLine(R) {
  const sig = v => String(+(+v).toPrecision(3));
  const vox = [...new Set(R.objects.map(o => [o.pixel_size_x, o.pixel_size_y, o.pixel_size_z].filter(v => v != null).map(sig).join(' × ')))];
  const parts = [vox.length === 1 ? `voxel ${vox[0]} ${R.unit}` : `${vox.length} voxel sizes`];
  if (R.reach != null) parts.push(`distances capped at ${sig(R.reach)} ${R.unit}`);
  if (R.meta.organella_version) parts.push(`organella ${R.meta.organella_version}`);
  return `<p class="facts">${parts.map(esc).join(' · ')} · <a href="#fig-run">the run</a></p>`;
}

/** Main figures are numbered as they come; the supplement has its own figures and tables. */
const SUPPLEMENT = new Set(['every']), TABLES = new Set(['numbers', 'run']);
function numberAll(keys, numberOf) {
  let f = 0, sf = 0, t = 0;
  for (const k of keys) numberOf[k] = TABLES.has(k) ? `Supplementary Table ${++t}` : SUPPLEMENT.has(k) ? `Supplementary Figure ${++sf}` : `Figure ${++f}`;
}
/** The short number in the contents: 4 for Figure 4, S1 for Supplementary Figure 1, T1 for Supplementary Table 1. */
const short = num => (/Table/.test(num) ? 'T' : /^Supp/.test(num) ? 'S' : '') + num.replace(/^\D+/, '');

/** Figures and tables numbered in order again once the ones with nothing to draw are gone: caption and contents. */
function renumber(keys, numberOf) {
  const now = {};
  numberAll(keys, now);
  for (const k of keys) {
    if (numberOf[k] === now[k]) continue;
    document.getElementById('fig-' + k)?.querySelectorAll('.fnum').forEach(x => { x.textContent = now[k]; });
    const a = [...toc.querySelectorAll('a')].find(x => x.dataset.k === k);
    if (a) a.querySelector('.n').textContent = short(now[k]);
    numberOf[k] = now[k];
  }
}
