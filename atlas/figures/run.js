// The run: what was read and how it was measured. The settings that change what a number means, then a row per object
// with its group, file, voxel size, extent, its own size, which structures it holds, and how long it took;
// and any object the run could not process, with why.
import { esc } from '../kit/figure.js';
import { pretty, fmt } from '../kit/style.js';
import { fiveOf } from '../kit/stats.js';

const sig = v => v == null || !Number.isFinite(v) ? '' : Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en') : String(+v.toPrecision(3));
const json = s => { try { return JSON.parse(s); } catch { return null; } };
const duration = s => s == null ? '' : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;

export function runTable(host, R, { number, colours, typical }) {
  const stats = json(R.meta.organella_processing_stats || '') || {};
  const blur = json(R.meta.organella_mesh_blur || '');
  const voxel = o => [o.pixel_size_x, o.pixel_size_y, o.pixel_size_z].filter(v => v != null).map(v => sig(v)).join(' × ');
  const voxels = [...new Set(R.objects.map(voxel))];
  const facts = [
    ['Read', `${R.objects.length} ${R.noun}${R.objects.length === 1 ? '' : 's'}${R.groups.length > 1 ? ` in ${R.groups.length} groups` : ''}, ${(n => `${n} structure${n === 1 ? '' : 's'}`)(R.structures.filter(x => x.name !== R.mask).length)} in each, in ${R.dims}D`],
    [R.dims === 2 ? 'Pixel size' : 'Voxel size', voxels.length === 1 ? `${voxels[0]} ${R.unit}` : `${voxels.length} sizes, by ${R.noun} below`],
    R.reach != null && ['Distance cap', `${fmt(R.reach)} ${R.unit}: a distance further than this reads as the cap`],
    blur && ['Surface blur', `Gaussian, σ ${[].concat(blur).map(fmt).join(' × ')} ${R.dims === 2 ? 'pixel' : 'voxel'}${[].concat(blur).every(v => +v === 1) ? '' : 's'}, before the surfaces were drawn`],
    R.mask && ['Object', `${pretty(R.mask)}: every other structure is measured inside it`],
    stats.wall_s != null && ['Run time', `${duration(stats.wall_s)} for all ${R.objects.length} ${R.noun}${R.objects.length === 1 ? '' : 's'}${stats.resources?.cores ? `, on ${stats.resources.cores} cores` : ''}`],
    R.meta.organella_version && ['Organella', `version ${R.meta.organella_version}${R.meta.organella_created_at ? `, ${R.meta.organella_created_at.slice(0, 10)}` : ''}`],
  ].filter(Boolean);

  // Which structures each object holds: the instance count for one with instances, a tick for one without.
  const present = {};
  for (const e of R.entities) present[e.object_id + '|' + e.entity_name] = e;
  const objs = R.objects.slice().sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  const fileOf = o => R.files.find(f => f.key === String(o.object_file))?.name || o.object_file || '';
  const files = objs.some(o => fileOf(o) && fileOf(o) !== o.name);
  const extent = o => [o.size_x, o.size_y, o.size_z].filter(v => v != null).join(' × ');
  const secs = stats.seconds_per_object || {};
  const timed = objs.some(o => secs[o.object_id] != null);
  const groups = R.groups.length > 1, sized = objs.some(o => o.size != null);
  const head = `<tr>${groups ? '<th class="l">group</th>' : ''}<th class="l">${esc(R.noun)}</th>${files ? '<th class="l">file</th>' : ''}`
    + (voxels.length > 1 ? `<th>voxel, ${esc(R.unit)}</th>` : '') + `<th>image size, ${R.dims === 2 ? 'pixels' : 'voxels'}</th>` + (sized ? `<th>${esc(R.sizeWord)}, ${esc(R.unit)}${R.dims === 3 ? '³' : '²'}</th>` : '')
    + R.structures.filter(s => s.name !== R.mask).map(s => `<th><i style="background:${colours[s.name]}"></i>${esc(pretty(s.name))}</th>`).join('') + (timed ? '<th>time</th>' : '') + '</tr>';
  const failed = R.failed.length ? `<h4>Not processed</h4><div class="scroll"><table><tr><th class="l">${esc(R.noun)}</th><th class="l">why</th></tr>`
    + R.failed.map(o => `<tr><td class="m">${esc(o.object_id)}</td><td class="m">${esc(o.object_error)}</td></tr>`).join('') + '</table></div>' : '';
  // With hundreds of objects a row each is too long to read: then one row per file, its objects counted and their instances summed.
  const PER_FILE = 300;
  if (objs.length > PER_FILE && files) {
    const byFile = new Map();
    for (const o of objs) { const k = o.group + '|' + fileOf(o); if (!byFile.has(k)) byFile.set(k, []); byFile.get(k).push(o); }
    const med = v => { const a = v.filter(Number.isFinite).sort((p, q) => p - q); return a.length ? a[Math.floor(a.length / 2)] : null; };
    const headF = `<tr>${groups ? '<th class="l">group</th>' : ''}<th class="l">file</th><th>${esc(R.noun)}s</th><th>image size, ${R.dims === 2 ? 'pixels' : 'voxels'}</th>`
      + (sized ? `<th>median ${esc(R.sizeWord)}, ${esc(R.unit)}${R.dims === 3 ? '³' : '²'}</th>` : '')
      + R.structures.filter(s => s.name !== R.mask).map(s => `<th><i style="background:${colours[s.name]}"></i>${esc(pretty(s.name))}</th>`).join('') + (timed ? '<th>time</th>' : '') + '</tr>';
    const bodyF = [...byFile.values()].map(os => {
      const o = os[0], me = os.some(x => x.object_id === typical) ? ' class="me"' : '';
      return `<tr${me}>${groups ? `<td class="m">${esc(o.group)}</td>` : ''}<td class="m">${esc(fileOf(o))}</td><td>${os.length.toLocaleString('en')}</td><td>${extent(o)}</td>`
        + (sized ? `<td>${sig(med(os.map(x => x.size)))}</td>` : '')
        + R.structures.filter(s => s.name !== R.mask).map(s => {
          const es = os.map(x => present[x.object_id + '|' + s.name]).filter(Boolean);
          if (!es.length) return '<td><span class="miss">–</span></td>';
          return `<td>${es[0].entity_kind === 'label' ? es.reduce((t, e) => t + (e.instance_count || 0), 0).toLocaleString('en') : '✓'}</td>`;
        }).join('') + (timed ? `<td>${duration(os.reduce((t, x) => t + (secs[x.object_id] || 0), 0))}</td>` : '') + '</tr>';
    }).join('');
    return finish(headF, bodyF, `Each row is one file, and gives the number of ${esc(R.noun)}s in it, the size of its image${sized ? ` and the median ${esc(R.sizeWord)} of its ${esc(R.noun)}s` : ''}. For each structure, the row gives the number of instances in all its ${esc(R.noun)}s together, a tick for a structure measured as a whole, or a dash where the structure is missing. The file that holds the ${esc(R.noun)} the figures are drawn on is shaded${timed ? '; the time is the sum over its ' + esc(R.noun) + 's' : ''}.`);
  }
  const body = objs.map(o => {
    const me = o.object_id === typical ? ' class="me"' : '';
    return `<tr${me}>${groups ? `<td class="m">${esc(o.group)}</td>` : ''}<td class="m">${esc(o.name)}</td>${files ? `<td class="m">${esc(fileOf(o))}</td>` : ''}`
      + (voxels.length > 1 ? `<td>${voxel(o)}</td>` : '') + `<td>${extent(o)}</td>` + (sized ? `<td>${sig(o.size)}</td>` : '')
      + R.structures.filter(s => s.name !== R.mask).map(s => {
        const e = present[o.object_id + '|' + s.name];
        return `<td>${!e ? '<span class="miss">–</span>' : e.instance_count != null && e.entity_kind === 'label' ? e.instance_count.toLocaleString('en') : '✓'}</td>`;
      }).join('') + (timed ? `<td>${duration(secs[o.object_id])}</td>` : '') + '</tr>';
  }).join('');

  return finish(head, body, `Each row is one ${esc(R.noun)}${files ? ' with the file it lies in' : ''}, and gives the size of the image it lies in${sized ? ` and its own ${esc(R.sizeWord)}` : ''}. For each structure, the row gives the number of instances, a tick for a structure measured as a whole, or a dash where the structure is missing. The ${esc(R.noun)} that the figures are drawn on is shaded.`);

  function finish(head, body, says) {
  const el = document.createElement('section');
  el.className = 'fig table';
  el.innerHTML = `<header><span class="fnum">${esc(number)}</span><span class="ftitle">Run parameters</span></header>
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    <div class="scroll tall"><table>${head + body}</table></div>${failed}
    <figcaption><b><span class="fnum">${esc(number)}</span>.</b> What the run read. ${says}</figcaption>`;
  host.appendChild(el);
  return el;
  }
}
