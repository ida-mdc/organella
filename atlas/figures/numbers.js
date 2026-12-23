// Every number: each measurement of each object as a table, a row per measurement grouped by structure and a column
// per object, with the object nearest the middle marked. The same table downloads as CSV; the report itself is linked.
import { esc, permalink, openAlone } from '../kit/figure.js';
import { pretty } from '../kit/style.js';
import { fiveOf } from '../kit/stats.js';

const MANY = 40;

const sig = v => v == null || !Number.isFinite(v) ? '' : Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en')
  : String(+v.toPrecision(3));

export function numbers(host, R, { number, colours, typical }) {
  const objs = R.objects.slice().sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  const order = s => R.structures.findIndex(x => x.name === s);
  const metrics = R.metrics.slice().sort((a, b) => order(a.structure) - order(b.structure));
  const label = m => m.word === 'share' ? `share of the ${R.noun}, %` : m.label;
  const val = (m, id) => m.values[id] == null ? null : m.values[id] * (m.word === 'share' ? 100 : 1);

  const el = document.createElement('section');
  el.className = 'fig table';
  const groups = R.groups.length > 1;
  // A column per object while they fit; past that a column per group, with the median and the middle half of its objects.
  const many = objs.length > MANY;
  const cols = many ? R.groups.map(g => ({ key: g, head: `${groups ? esc(g) : 'every ' + esc(R.noun)}<span class="g">${objs.filter(o => o.group === g).length.toLocaleString('en')}</span>`,
    ids: objs.filter(o => o.group === g).map(o => o.object_id) }))
    : objs.map(o => ({ key: o.object_id, me: o.object_id === typical, title: o.object_id, ids: [o.object_id],
      head: `${groups ? `<span class="g">${esc(o.group)}</span>` : ''}${esc(o.name)}` }));
  // A distance at the cap was recorded as the cap: it reads as at least that.
  const capped = (m, v) => R.reach != null && /dist/.test(m.key) && v >= R.reach * .999;
  const num = (m, v) => capped(m, v) ? `≥ ${sig(R.reach)}` : sig(v);
  const cell = (m, c) => {
    const v = c.ids.map(id => val(m, id)).filter(x => x != null && Number.isFinite(x));
    if (!many) return num(m, v[0]);
    if (!v.length) return '';
    const f = fiveOf(v);
    return `${num(m, f.q[2])}<small>${num(m, f.q[1])}–${num(m, f.q[3])}</small>`;
  };
  let head = `<tr><th></th>${cols.map(c => `<th class="${c.me ? 'me' : ''}"${c.title ? ` title="${esc(c.title)}"` : ''}>${c.head}</th>`).join('')}</tr>`;
  let body = '', last = null;
  for (const m of metrics) {
    if (m.structure !== last) {
      body += `<tr class="sect"><td colspan="${cols.length + 1}"><i style="background:${colours[m.structure]}"></i>${esc(pretty(m.structure))}</td></tr>`;
      last = m.structure;
    }
    body += `<tr><td class="m">${esc(label(m))}</td>${cols.map(c => `<td class="${c.me ? 'me' : ''}">${cell(m, c)}</td>`).join('')}</tr>`;
  }
  el.innerHTML = `<header><span class="fnum">${esc(number)}</span><span class="ftitle">Measurement table</span>
      <span class="fexport"><button data-x="csv">CSV</button><a class="btn" href="${esc(R.url)}" download>Report</a>${permalink()}</span></header>
    <div class="scroll"><table class="${many ? 'pooled' : ''}">${head}${body}</table></div>
    <figcaption><b><span class="fnum">${esc(number)}</span>.</b> ${many
      ? `Each measurement of the ${esc(R.noun)}s, sorted by structure. For each ${groups ? 'group' : 'report'}, the table gives the median over its ${esc(R.noun)}s and, in small type, the range of the middle half of them. The number under each heading is the number of ${esc(R.noun)}s it holds. For measurements of single instances, the median is first taken within each ${esc(R.noun)}. The CSV file has a column for every ${esc(R.noun)}.`
      : `Each measurement of each ${esc(R.noun)}, sorted by structure. For measurements of single instances, the value is the median over the instances in that ${esc(R.noun)}. The ${esc(R.noun)} that the figures are drawn on is shaded.`}
    The link leads to the report file that every figure is read from, which has one row per ${esc(R.noun)}, structure, instance, distance and contact.${esc(R.cutNote)}</figcaption>`;
  el.querySelector('[data-x=link]')?.addEventListener('click', () => openAlone(el));
  el.querySelector('[data-x=csv]').onclick = () => {
    const rows = [['structure', 'measurement', ...objs.map(o => o.object_id)], ...metrics.map(m => [m.structure, label(m), ...objs.map(o => val(m, o.object_id) ?? '')])];
    const csv = rows.map(r => r.map(c => /[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c).join(',')).join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = (R.name || 'report').replace(/[^\w.-]+/g, '_') + '-per-object.csv'; a.click();
  };
  host.appendChild(el);
  return el;
}
