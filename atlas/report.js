// The atlas: a report read as a short illustrated paper about its own data. Every figure is drawn from the report
// for this dataset: which object is typical, which instances to show, which measurements differ.
//   ?report=<name or URL>   a published example by name, or any report URL
//   &base=<URL>             where the published examples are (default: the public store)
//   &only=<figure>&print=1  one figure alone, at print size, for export
import { Report } from './kit/data.js';
import { CSS, palette, pretty } from './kit/style.js';
import { esc, screen } from './kit/figure.js';
import { SETS, BASE as DEFAULT_BASE, setOf, setTitle } from './kit/sets.js';
import { plate } from './figures/plate.js';
import { measured } from './figures/measured.js';
import { groupsFigure } from './figures/groups.js';
import { every } from './figures/every.js';
import { structureFigure } from './figures/structure.js';
import { where, canShowWhere } from './figures/where.js';
import { near, canShowNear } from './figures/near.js';
import { touch, canShowTouch } from './figures/touch.js';
import { numbers } from './figures/numbers.js';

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
const home = document.getElementById('home');
if (home && P.get('base')) home.href = 'index.html?base=' + encodeURIComponent(P.get('base'));

// Figures are laid out at print size and shown as large as the column allows.
const main = document.querySelector('main');
const fit = () => {
  const z = P.get('print') ? 1 : Math.max(1, Math.min(1.9, (main.clientWidth - 96) / 720));
  screen.zoom = z; document.documentElement.style.setProperty('--zoom', z);
};
fit();
let resizing;
addEventListener('resize', () => { fit(); clearTimeout(resizing); resizing = setTimeout(() => screen.figures.forEach(f => f.drawAll()), 250); });

const figs = document.getElementById('figs'), toc = document.getElementById('toc'), mast = document.getElementById('mast');
const slot = (key, title) => {
  const d = document.createElement('div'); d.className = 'wait'; d.id = 'fig-' + key; d.textContent = title + ' …'; figs.appendChild(d); return d;
};
let tocPart = null;
const PARTS = { cell: 'The data', measured: 'The data', groups: 'The data', every: 'The data', where: 'Relations', near: 'Relations', touch: 'Relations', numbers: 'Numbers' };
const tocEntry = (key, n, title) => {
  const part = PARTS[key] || 'Structures';
  if (part !== tocPart) { const h = document.createElement('div'); h.className = 'part'; h.textContent = part; toc.appendChild(h); tocPart = part; }
  const a = document.createElement('a'); a.href = '#fig-' + key; a.innerHTML = `<span class="n">${n}</span>${title}`; toc.appendChild(a);
};

async function build() {
  mast.innerHTML = `<div class="kicker">Opening</div><h1>${esc(reportParam.split('/').pop())}</h1>`;
  const R = await Report.open(url);
  const colours = palette(R.structures.map(s => s.name), R.mask);
  R.colours = colours;
  const only = P.get('only');
  const known = setOf(reportParam) && setTitle(setOf(reportParam));
  // What the report holds, in a line: how many objects, in which groups, how many structures, in how many dimensions.
  const words = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
  const count = (n, noun) => `${n < words.length ? words[n] : n} ${n === 1 ? noun : noun + 's'}`;
  const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
  const groups = R.groups.length > 1 ? ` in ${count(R.groups.length, 'group')}, ${R.groups.map(esc).join(' and ')}` : '';
  const holds = cap(`${count(R.objects.length, R.noun)}${groups}; ${count(R.structures.filter(s => s.name !== R.mask).length, 'structure')}, in ${R.dims}D.`);
  mast.innerHTML = `<div class="kicker">${esc(setOf(reportParam)?.source || 'Organella atlas')}</div><h1>${esc(known || pretty(R.name))}</h1>`
    + `<p class="holds">${holds}</p>`
    + (R.meta.organella_description ? `<p>${esc(R.meta.organella_description)}</p>` : '')
    + `<div class="chips">${R.structures.map(s => `<span><i style="background:${colours[s.name]}"></i>${pretty(s.name)}</span>`).join('')}</div>`;

  const typical = P.get('object') || R.typical();
  const plan = [['cell', `The ${R.noun}`], ['measured', 'How it was measured']];
  if (R.groups.length > 1) plan.push(['groups', 'What differs between groups']);
  plan.push(['every', `Every ${R.noun}`]);
  if (canShowWhere(R)) plan.push(['where', 'Where things lie']);
  if (canShowNear(R)) plan.push(['near', 'Who lies near whom']);
  if (canShowTouch(R)) plan.push(['touch', 'What touches what']);
  for (const s of R.instanceStructures.slice(0, 6)) plan.push(['s:' + s.s, pretty(s.s)]);
  plan.push(['numbers', 'Every number']);
  const wanted = only ? plan.filter(p => p[0] === only) : plan;
  const slots = {};
  wanted.forEach(([k, t], i) => { slots[k] = slot(k, t); tocEntry(k, i + 1, t); });

  const jump = s => document.getElementById('fig-s:' + s)?.scrollIntoView({ behavior: 'smooth' });
  for (const [i, [k]] of wanted.entries()) {
    const host = document.createElement('div'); host.id = 'fig-' + k;
    const number = `Figure ${i + 1}`;
    try {
      if (k === 'cell') await plate(host, R, { id: typical, number, colours, onPick: jump });
      else if (k === 'measured') await measured(host, R, { id: typical, number, colours });
      else if (k === 'groups') await groupsFigure(host, R, { number, colours, a: P.get('a'), b: P.get('b') });
      else if (k === 'every') await every(host, R, { number, colours, typical });
      else if (k === 'where') await where(host, R, { id: typical, number, colours });
      else if (k === 'near') await near(host, R, { id: typical, number, colours });
      else if (k === 'touch') await touch(host, R, { id: typical, number, colours });
      else if (k === 'numbers') numbers(host, R, { number: 'Table 1', colours, typical });
      else if (k.startsWith('s:')) await structureFigure(host, R, { structure: k.slice(2), number, colours, id: typical, metric: P.get('metric') });
      slots[k].replaceWith(host);
      // A link to one figure lands on it once it is drawn.
      if (decodeURIComponent(location.hash) === '#fig-' + k) host.scrollIntoView();
    } catch (err) {
      console.error(err);
      slots[k].innerHTML = `<span class="error">${k}: ${err.message}</span>`;
    }
  }
  window.__ready = true;
}

build().catch(err => { console.error(err); mast.innerHTML += `<p class="error">${err.message}</p>`; window.__ready = true; window.__debug = String(err.stack); });
