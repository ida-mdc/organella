// The run: what was read and how it was measured. The settings that change what a number means, then a row per object
// with its group, file, voxel size, extent, its own size, which structures it holds, and how long it took;
// and any object the run could not process, with why.
import { esc } from '../kit/figure.js';
import { pretty, fmt } from '../kit/style.js';
import { fiveOf } from '../kit/stats.js';

const MANY = 40;

const sig = v => v == null || !Number.isFinite(v) ? '' : Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en') : String(+v.toPrecision(3));
const json = s => { try { return JSON.parse(s); } catch { return null; } };
const duration = s => s == null ? '' : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;

export function runTable(host, R, { number, colours, typical }) {
  const stats = json(R.meta.organella_processing_stats || '') || {};
  const blur = json(R.meta.organella_mesh_blur || '');
  const voxel = o => [o.pixel_size_x, o.pixel_size_y, o.pixel_size_z].filter(v => v != null).map(v => sig(v)).join(' × ');
  const voxels = [...new Set(R.objects.map(voxel))];
  const facts = [
    ['Read', `${R.objects.length} ${R.noun}${R.objects.length === 1 ? '' : 's'}${R.groups.length > 1 ? ` in ${R.groups.length} groups` : ''}, ${(n => `${n} structure${n === 1 ? '' : 's'}`)(R.structures.filter(x => x.name !== R.mask).length)} in it, in ${R.dims}D`],
    ['Voxel size', voxels.length === 1 ? `${voxels[0]} ${R.unit}` : `${voxels.length} sizes, by ${R.noun} below`],
    R.reach != null && ['Distance cap', `${fmt(R.reach)} ${R.unit}: a distance further than this reads as the cap`],
    blur && ['Surface blur', `Gaussian, σ ${[].concat(blur).map(fmt).join(' × ')} voxels, before the surfaces were drawn`],
    R.mask && ['Object', `${pretty(R.mask)}: every other structure is measured inside it`],
    stats.wall_s != null && ['Run time', `${duration(stats.wall_s)} for every ${R.noun}${stats.resources?.cores ? `, on ${stats.resources.cores} cores` : ''}`],
    R.meta.organella_version && ['Organella', `version ${R.meta.organella_version}${R.meta.organella_created_at ? `, ${R.meta.organella_created_at.slice(0, 10)}` : ''}`],
  ].filter(Boolean);

  // Which structures each object holds: the instance count for one with instances, a tick for one without.
  const present = {};
  for (const e of R.entities) present[e.object_id + '|' + e.entity_name] = e;
  const objs = R.objects.slice().sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  const files = objs.some(o => o.object_file && objs.some(p => p !== o && p.object_file === o.object_file));
  const extent = o => [o.size_x, o.size_y, o.size_z].filter(v => v != null).join(' × ');
  const secs = stats.seconds_per_object || {};
  const groups = R.groups.length > 1;
  const head = `<tr>${groups ? '<th class="l">group</th>' : ''}<th class="l">${esc(R.noun)}</th>${files ? '<th class="l">file</th>' : ''}`
    + (voxels.length > 1 ? `<th>voxel, ${esc(R.unit)}</th>` : '') + `<th>extent, voxels</th><th>${esc(R.sizeWord)}, ${esc(R.unit)}${R.dims === 3 ? '³' : '²'}</th>`
    + R.structures.filter(s => s.name !== R.mask).map(s => `<th><i style="background:${colours[s.name]}"></i>${esc(pretty(s.name))}</th>`).join('') + '<th>time</th></tr>';
  const body = objs.map(o => {
    const me = o.object_id === typical ? ' class="me"' : '';
    return `<tr${me}>${groups ? `<td class="m">${esc(o.group)}</td>` : ''}<td class="m">${esc(o.name)}</td>${files ? `<td class="m">${esc(R.files.find(f => f.key === String(o.object_file))?.name || o.object_file || '')}</td>` : ''}`
      + (voxels.length > 1 ? `<td>${voxel(o)}</td>` : '') + `<td>${extent(o)}</td><td>${sig(o.size)}</td>`
      + R.structures.filter(s => s.name !== R.mask).map(s => {
        const e = present[o.object_id + '|' + s.name];
        return `<td>${!e ? '<span class="miss">–</span>' : e.instance_count != null && e.entity_kind === 'label' ? e.instance_count.toLocaleString('en') : '✓'}</td>`;
      }).join('') + `<td>${duration(secs[o.object_id])}</td></tr>`;
  }).join('');
  // Many objects, several to a file: a row per file instead, saying how many objects it holds, how many reach the volume's edge, and how many hold each structure.
  const many = R.manyPerFile && objs.length > MANY;
  const byFile = Object.values(objs.reduce((acc, o) => { (acc[o.object_file || o.object_id] ??= []).push(o); return acc; }, {}));
  const fileHead = `<tr>${groups ? '<th class="l">group</th>' : ''}<th class="l">file</th><th>${esc(R.noun)}s</th><th>at the edge</th>`
    + `<th>${esc(R.sizeWord)}, ${esc(R.unit)}${R.dims === 3 ? '³' : '²'}<small>median, middle half</small></th>`
    + R.structures.filter(s => s.name !== R.mask).map(s => `<th><i style="background:${colours[s.name]}"></i>${esc(pretty(s.name))}<small>${esc(R.noun)}s with it</small></th>`).join('') + '<th>time</th></tr>';
  const fileBody = byFile.map(os => {
    const f = fiveOf(os.map(o => o.size).filter(Number.isFinite)), cut = os.filter(o => o.cut).length;
    const me = os.some(o => o.object_id === typical) ? ' class="me"' : '';
    return `<tr${me}>${groups ? `<td class="m">${esc(os[0].group)}</td>` : ''}<td class="m">${esc(R.files.find(f => f.key === String(os[0].object_file))?.name || os[0].object_file || os[0].name)}</td><td>${os.length.toLocaleString('en')}</td>`
      + `<td>${os.some(o => o.cut != null) ? cut.toLocaleString('en') : ''}</td><td>${sig(f.q[2])}<small>${sig(f.q[1])}–${sig(f.q[3])}</small></td>`
      + R.structures.filter(s => s.name !== R.mask).map(s => {
        const n = os.filter(o => { const e = present[o.object_id + '|' + s.name]; return e && (e.instance_count ?? 1) > 0; }).length;
        return `<td>${n.toLocaleString('en')}</td>`;
      }).join('') + `<td>${duration(os.reduce((t, o) => t + (secs[o.object_id] || 0), 0) || stats.seconds_per_object?.[os[0].object_file])}</td></tr>`;
  }).join('');
  const failed = R.failed.length ? `<h4>Not processed</h4><div class="scroll"><table><tr><th class="l">${esc(R.noun)}</th><th class="l">why</th></tr>`
    + R.failed.map(o => `<tr><td class="m">${esc(o.object_id)}</td><td class="m">${esc(o.object_error)}</td></tr>`).join('') + '</table></div>' : '';

  const el = document.createElement('section');
  el.className = 'fig table';
  el.innerHTML = `<header><span class="fnum">${esc(number)}</span><span class="ftitle">The run</span></header>
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    <div class="scroll"><table>${many ? fileHead + fileBody : head + body}</table></div>${failed}
    <figcaption><b>${esc(number)}.</b> What the run read and how. ${many
      ? `A row per file: how many ${esc(R.noun)}s it holds, how many of them the volume's edge cuts, their ${esc(R.sizeWord)}, and how many hold each structure; the file of the ${esc(R.noun)} the figures are drawn on is shaded. The CSV of every number has a column per ${esc(R.noun)}.`
      : `A row per ${esc(R.noun)}: its extent in voxels, its own ${esc(R.sizeWord)}, and for each structure the number of its instances, a tick for a structure measured as a whole, or a dash where it is missing; the ${esc(R.noun)} the figures are drawn on is shaded.`}</figcaption>`;
  host.appendChild(el);
  return el;
}
