// Every number: each measurement of each object as a table, a row per measurement grouped by structure and a column
// per object, with the object nearest the middle marked. The same table downloads as CSV; the report itself is linked.
import { esc } from '../kit/figure.js';
import { pretty } from '../kit/style.js';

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
  let head = `<tr><th></th>${objs.map(o => `<th class="${o.object_id === typical ? 'me' : ''}" title="${esc(o.object_id)}">${groups ? `<span class="g">${esc(o.group)}</span>` : ''}${esc(o.name)}</th>`).join('')}</tr>`;
  let body = '', last = null;
  for (const m of metrics) {
    if (m.structure !== last) {
      body += `<tr class="sect"><td colspan="${objs.length + 1}"><i style="background:${colours[m.structure]}"></i>${esc(pretty(m.structure))}</td></tr>`;
      last = m.structure;
    }
    body += `<tr><td class="m">${esc(label(m))}</td>${objs.map(o => `<td class="${o.object_id === typical ? 'me' : ''}">${sig(val(m, o.object_id))}</td>`).join('')}</tr>`;
  }
  el.innerHTML = `<header><span class="fnum">${esc(number)}</span><span class="ftitle">Every number</span>
      <span class="fexport"><button data-x="csv">CSV</button><a class="btn" href="${esc(R.url)}" download>Report</a></span></header>
    <div class="scroll"><table>${head}${body}</table></div>
    <figcaption><b>${esc(number)}.</b> Each measurement of each ${esc(R.noun)}, by structure; medians are over the structure's instances in that ${esc(R.noun)}.
    The ${esc(R.noun)} the figures are drawn on is shaded. The report links to the file every figure is read from: one row per ${esc(R.noun)}, structure, instance, distance and contact.</figcaption>`;
  el.querySelector('[data-x=csv]').onclick = () => {
    const rows = [['structure', 'measurement', ...objs.map(o => o.object_id)], ...metrics.map(m => [m.structure, label(m), ...objs.map(o => val(m, o.object_id) ?? '')])];
    const csv = rows.map(r => r.map(c => /[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c).join(',')).join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = (R.name || 'report').replace(/[^\w.-]+/g, '_') + '-per-object.csv'; a.click();
  };
  host.appendChild(el);
  return el;
}
