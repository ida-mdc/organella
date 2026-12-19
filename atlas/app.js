// The atlas: a report read as a short illustrated paper about its own data. Every figure is drawn from the report
// for this dataset: which object is typical, which instances to show, which measurements differ.
//   ?report=<name or URL>   a published example by name, or any report URL
//   &base=<URL>             where the published examples are (default: the public store)
//   &only=<figure>&print=1  one figure alone, at print size, for export
import { Report } from './kit/data.js';
import { CSS, palette, pretty } from './kit/style.js';
import { esc } from './kit/figure.js';
import { plate } from './figures/plate.js';
import { measured } from './figures/measured.js';
import { groupsFigure } from './figures/groups.js';
import { every } from './figures/every.js';
import { structureFigure } from './figures/structure.js';

document.getElementById('kitcss').textContent = CSS;
const P = new URLSearchParams(location.search);
const BASE = P.get('base') || 'https://hifis-storage.desy.de/Helmholtz/HIP/collaborations/Organella/reports/';
const EXAMPLES = [
  ['betacells_published', 'Beta cells, two glucose conditions (FIB-SEM)'],
  ['jrc_hela-2', 'HeLa cells (OpenOrganelle)'], ['jrc_hela-3', 'HeLa cells, second volume (OpenOrganelle)'],
  ['jrc_mus-liver-6', 'Mouse liver (OpenOrganelle)'], ['jrc_mus-liver-7', 'Mouse liver, second volume (OpenOrganelle)'],
  ['jrc_ctl-id8-2', 'Cytotoxic T cells (OpenOrganelle)'], ['jrc_choroid-plexus-2', 'Choroid plexus (OpenOrganelle)'],
  ['cardiomyocyte', 'Cardiomyocyte'], ['axon', 'Axons'], ['ovule', 'Ovule'], ['platelet', 'Platelets, 2D'],
  ['cryoet', 'Cryo-ET'], ['empiar', 'EMPIAR-12017'],
];
const reportParam = P.get('report') || EXAMPLES[0][0];
const url = /[/.]/.test(reportParam) ? reportParam : BASE + reportParam + '.parquet';

const pick = document.getElementById('pick');
pick.innerHTML = EXAMPLES.map(([k, t]) => `<option value="${k}" ${k === reportParam ? 'selected' : ''}>${t}</option>`).join('')
  + (EXAMPLES.some(e => e[0] === reportParam) ? '' : `<option selected>${reportParam.split('/').pop()}</option>`);
const go = r => { const p = new URLSearchParams(location.search); p.set('report', r); p.delete('object'); p.delete('structure'); location.search = p; };
pick.onchange = () => go(pick.value);
document.getElementById('url').onkeydown = e => { if (e.key === 'Enter' && e.target.value) go(e.target.value.trim()); };
if (P.get('print')) document.body.classList.add('print');

const figs = document.getElementById('figs'), toc = document.getElementById('toc'), mast = document.getElementById('mast');
const slot = (key, title) => {
  const d = document.createElement('div'); d.className = 'wait'; d.id = 'fig-' + key; d.textContent = title + ' …'; figs.appendChild(d); return d;
};
const tocEntry = (key, n, title) => {
  const a = document.createElement('a'); a.href = '#fig-' + key; a.innerHTML = `<span class="n">${n}</span>${title}`; toc.appendChild(a);
};

async function build() {
  mast.innerHTML = `<div class="kicker">Reading the report</div><h1>${reportParam.split('/').pop()}</h1>`;
  const R = await Report.open(url);
  const colours = palette(R.structures.map(s => s.name), R.mask);
  R.colours = colours;
  const only = P.get('only');
  const known = EXAMPLES.find(e => e[0] === reportParam)?.[1];
  // What the report holds, in a line: how many objects, in which groups, measured in how many dimensions.
  const n = R.objects.length, nouns = n === 1 ? R.noun : R.noun + 's';
  const groups = R.groups.length > 1 ? ` in ${R.groups.length} groups, ${R.groups.map(esc).join(', ')}` : '';
  const holds = `${n} ${nouns}${groups}, ${R.structures.filter(s => s.name !== R.mask).length} structures, measured in ${R.dims}D.`;
  mast.innerHTML = `<div class="kicker">Atlas of a report</div><h1>${esc(known || pretty(R.name))}</h1>`
    + `<p class="holds">${holds}</p>`
    + (R.meta.organella_description ? `<p>${esc(R.meta.organella_description)}</p>` : '')
    + `<div class="chips">${R.structures.map(s => `<span><i style="background:${colours[s.name]}"></i>${pretty(s.name)}</span>`).join('')}</div>`;

  const typical = P.get('object') || R.typical();
  const plan = [['cell', `The ${R.noun}`], ['measured', 'How it was measured']];
  if (R.groups.length > 1) plan.push(['groups', 'What differs between groups']);
  plan.push(['every', `Every ${R.noun}`]);
  for (const s of R.instanceStructures.slice(0, 6)) plan.push(['s:' + s.s, pretty(s.s)]);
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
      else if (k.startsWith('s:')) await structureFigure(host, R, { structure: k.slice(2), number, colours, id: typical, metric: P.get('metric') });
      slots[k].replaceWith(host);
    } catch (err) {
      console.error(err);
      slots[k].innerHTML = `<span class="error">${k}: ${err.message}</span>`;
    }
  }
  window.__ready = true;
}

build().catch(err => { console.error(err); mast.innerHTML += `<p class="error">${err.message}</p>`; window.__ready = true; window.__debug = String(err.stack); });
