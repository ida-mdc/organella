// What touches what: instances of one structure that lie within the contact distance of each other. For each structure
// with contacts, the object cut open with every instance shaded by how many others it touches, how those counts are
// spread, and how wide the gaps are.
import * as THREE from 'three';
import { Figure, esc } from '../kit/figure.js';
import { hist, chip, groupKey } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { q, query } from '../kit/data.js';
import { INK, MUTED, FAINT, pretty } from '../kit/style.js';

const W = 720, LW = 330, GAP = 22, MAXS = 3;
// Four classes of how many others an instance touches, by this object's own quarters, each a shade of the structure's colour.
function classesOf(values) {
  const v = values.slice().sort((a, b) => a - b), at = f => v[Math.min(v.length - 1, Math.floor(f * v.length))] ?? 0;
  const cuts = [...new Set([at(.25), at(.5), at(.75)])];
  const out = []; let lo = v[0] ?? 0;
  for (const c of cuts) { if (c >= lo) { out.push([lo, c]); lo = c + 1; } }
  out.push([lo, Infinity]);
  return out.slice(0, 4).map(([a, b]) => [a, b, b === Infinity ? `${a} or more` : a === b ? `${a}` : `${a}–${b}`]);
}

export function canShowTouch(R) { return R.has('contact_gap') && R.has('contact_label_a') && R.has('instance_entity'); }

const shade = (hex, k, n = 4) => {
  k = Math.round(k * 3 / Math.max(1, n - 1));
  const c = new THREE.Color(hex), paper = new THREE.Color('#e6e2da'), ink = new THREE.Color('#1d232b');
  return '#' + (k === 0 ? paper : k === 1 ? paper.clone().lerp(c, .55) : k === 2 ? c : c.clone().lerp(ink, .45)).getHexString();
};

export async function touch(host, R, { id, number, colours }) {
  // Neighbours per instance, every object at once, instances with none included.
  const deg = await query(`WITH e AS (
      SELECT object_id, contact_entity AS s, contact_label_a AS label FROM ${R.src} WHERE row_type = 'contact'
      UNION ALL SELECT object_id, contact_entity, contact_label_b FROM ${R.src} WHERE row_type = 'contact'),
    d AS (SELECT object_id, s, label, count(*) AS n FROM e GROUP BY 1, 2, 3)
    SELECT i.object_id, i.instance_entity AS s, i.instance_label AS label, coalesce(d.n, 0) AS n
    FROM ${R.src} i LEFT JOIN d ON d.object_id = i.object_id AND d.s = i.instance_entity AND d.label = i.instance_label
    WHERE i.row_type = 'instance' AND i.instance_entity IN (SELECT DISTINCT s FROM d)`);
  // Contacts between instances say something only where an object holds several of them.
  const structures = [...new Set(deg.filter(r => r.n > 0).map(r => r.s))].filter(x => R.manyInstances(x))
    .sort((a, b) => R.structures.findIndex(x => x.name === a) - R.structures.findIndex(x => x.name === b)).slice(0, MAXS);
  if (!structures.length) return null;
  const gapTop = (await query(`SELECT quantile_cont(contact_gap, .995) AS g FROM ${R.src} WHERE row_type = 'contact'`))[0].g || 1;
  const NB = 24;
  const gaps = await query(`SELECT object_id, contact_entity AS s, least(${NB - 1}, floor(contact_gap / ${gapTop / NB}))::INT AS b, count(*) AS n
    FROM ${R.src} WHERE row_type = 'contact' GROUP BY 1, 2, 3`);

  const RH = 230, top = 18, H = top + structures.length * (RH + 26);
  const fig = new Figure(host, { width: W, height: H, number, title: 'What touches what' });
  let ink = R.groups.length > 1 ? groupKey(LW + GAP, 10, R.groups) : '';
  const mask = (await shapesOf(R, id, { structures: [R.mask].filter(Boolean) }))[R.mask];

  for (const [k, s] of structures.entries()) {
    const y0 = top + k * (RH + 26);
    const own = await shapesOf(R, id, { structures: [s] });
    const n = Object.fromEntries(deg.filter(r => r.s === s && r.object_id === id).map(r => [r.label, r.n]));
    const CLASSES = classesOf(Object.values(n));
    const cls = v => CLASSES.findIndex(([a, b]) => v >= a && v <= b);
    // The structure split into one shape per class, each drawn in its shade.
    const parts = {}, cols = {};
    CLASSES.forEach((c, i) => { parts['c' + i] = { name: 'c' + i, meshes: [], ellipsoids: [], tubes: [], outlines: [] }; cols['c' + i] = shade(colours[s], i, CLASSES.length); });
    const src = own[s] || { meshes: [], ellipsoids: [], tubes: [], outlines: [] };
    for (const kind of ['meshes', 'ellipsoids', 'tubes', 'outlines']) for (const it of src[kind] || []) parts['c' + Math.max(0, cls(n[it.label] ?? 0))][kind].push(it);
    const shapes = { ...(mask ? { [R.mask]: mask } : {}), ...parts };
    const view = viewOf({ ...(mask ? { [R.mask]: mask } : {}), [s]: src }, R.mask, LW / RH, { dims: R.dims, margin: 1.03 });
    const p = fig.panel3d({ x: 0, y: y0 + 14, w: LW, h: RH }, { view, cut: R.dims === 3, slab: view.span * .16 });
    drawShapes(p, shapes, { mask: R.mask, colours: cols, dims: R.dims });
    ink += chip(0, y0 + 9, colours[s], pretty(s));
    // The shades' key, under the name.
    let kx = 14 + pretty(s).length * 6.2;
    CLASSES.forEach((c, i) => { ink += `<rect x="${kx}" y="${y0 + 3}" width="7" height="7" rx="1.5" fill="${cols['c' + i]}"/><text class="sub" x="${kx + 10}" y="${y0 + 9}">${c[2]}</text>`; kx += 20 + c[2].length * 4.6; });
    ink += `<text class="sub" x="${kx}" y="${y0 + 9}">others touched</text>`;

    const rx = LW + GAP, rw = W - rx, hh = (RH - 20) / 2;
    const groupSeries = (val) => R.groups.map((g, i) => ({ line: INK, dash: ['', '3 2', '1 2'][i % 3], weight: .9, ...val(g) }));
    const mine = deg.filter(r => r.s === s && r.object_id === id).map(r => r.n);
    const nTop = Math.max(8, Math.ceil(deg.filter(r => r.s === s).map(r => r.n).sort((a, b) => a - b)[Math.floor(.99 * deg.filter(r => r.s === s).length)] || 8));
    ink += `<text class="ptitle" x="${rx}" y="${y0 + 26}">Others each instance touches</text>`;
    ink += hist({ x: rx, y: y0 + 34, w: rw, h: hh - 8 }, {
      series: [{ values: mine, fill: colours[s], opacity: .6 }, ...groupSeries(g => ({ values: deg.filter(r => r.s === s && R.byId[r.object_id]?.group === g).map(r => r.n) }))],
      lo: -.5, hi: nTop + .5, bins: nTop + 1, label: 'instances touched' }).svg;
    const gy = y0 + 34 + hh + 18;
    const gcount = obj => { const c = new Array(NB).fill(0); for (const r of gaps) if (r.s === s && obj(r.object_id)) c[r.b] += r.n; return c; };
    ink += `<text class="ptitle" x="${rx}" y="${gy - 8}">Gap between touching instances</text>`;
    ink += hist({ x: rx, y: gy, w: rw, h: hh - 8 }, {
      series: [{ counts: gcount(o => o === id), fill: colours[s], opacity: .6 }, ...groupSeries(g => ({ counts: gcount(o => R.byId[o]?.group === g) }))],
      lo: 0, hi: gapTop, bins: NB, label: `gap, ${R.unit}` }).svg;
  }
  fig.ink(ink);
  fig.setCaption(`<b>${esc(number)} | Neighbours within the contact distance.</b> For each structure, the instances that lie within the run's contact distance of one another, in ${esc(R.byId[id].name)}${R.dims === 3 ? ', cut open' : ''}.
    Left, each instance shaded by the number of other instances within the contact distance (classes by this ${esc(R.noun)}'s quartiles). Right, top, the distribution of that number; bottom, the gap between neighbouring instances. Bars, this ${esc(R.noun)}; ${R.groups.length > 1 ? 'lines, each group' : `line, every ${esc(R.noun)}`}.`);
  await fig.drawAll();
  return fig;
}
