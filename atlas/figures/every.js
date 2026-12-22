// The objects side by side, taken apart: per group, objects at even steps along one measurement, a row each; in a row the object
// drawn whole, then each of its structures on its own, all from one view and at one scale, each with how much of it there is.
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { GROUP_MARK } from '../kit/charts.js';
import { coarseShapesOf, viewOf, drawShapes, pointsOf, pooled as inParallel } from '../kit/cell.js';
import { INK, RULE, pretty, prose, fmt, fitName, textHue } from '../kit/style.js';
import { cellTerritories } from './where.js';

const W = 720, GAP = 6, MAXROWS = 8, MAXTILE = 110;
// From WIDE objects in a group on, the steps run from its 5th to its 95th percentile, so the ends are not pieces and strays.
const WIDE = 20;

export async function every(host, R, { number = 'Figure 5', colours, typical }) {
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  const first = R.metrics.find(m => m.key === `own:${R.sizeWord}`) ? `own:${R.sizeWord}` : R.metrics[0]?.key;
  let by = R.metrics.some(m => m.key === chosen('every', 'by')) ? chosen('every', 'by') : first;
  const draw = async () => {
    wrap.innerHTML = '';
    const fig = await build(wrap, R, { number, colours, typical, by });
    const sel = document.createElement('select');
    sel.innerHTML = R.metrics.map(m => `<option value="${esc(m.key)}" ${m.key === by ? 'selected' : ''}>${esc(m.structure === R.mask ? R.noun : pretty(m.structure))} ${esc(m.label)}</option>`).join('');
    sel.onchange = () => { by = sel.value; choose('every', 'by', by, first); draw(); };
    fig.controls.prepend('by ', sel, ' ');
  };
  await draw();
}

/** Of a group's objects with a value, `n` at even steps from lowest to highest; all of them when there are no more than n. */
function evenly(ids, values, n) {
  const s = ids.filter(id => Number.isFinite(values[id])).sort((a, b) => values[a] - values[b]);
  if (s.length <= n) return s;
  const [q0, q1] = s.length >= WIDE ? [.05, .95] : [0, 1], out = [];
  for (let k = 0; k < n; k++) { const id = s[Math.round((q0 + (q1 - q0) * k / (n - 1)) * (s.length - 1))]; if (!out.includes(id)) out.push(id); }
  return out;
}

async function build(host, R, { number, colours, typical, by }) {
  const sortM = R.metrics.find(m => m.key === by);
  const groups = R.groups.length ? R.groups : [undefined];
  const per = Math.max(2, Math.min(6, Math.floor(MAXROWS / groups.length)));
  const rows = groups.map(g => ({ g, ids: evenly(R.objects.filter(o => o.group === g).map(o => o.object_id), sortM.values, per) }));
  const nIn = g => R.objects.filter(o => o.group === g).length;

  // Columns: the object whole, then every structure it holds on its own, largest first, then the territories of its structures around
  // its axis, as in the spatial distribution figure.
  const parts = R.structures.filter(s => s.name !== R.mask).map(s => s.name);
  const terr = await cellTerritories(R, colours);
  // A narrow column on the left names each object; the pictures follow, one per column.
  const LEFT = 112, ncol = 1 + parts.length + (terr ? 1 : 0), tile = Math.min(MAXTILE, (W - LEFT - (ncol - 1) * GAP) / ncol);
  const HEAD = 18, GH = groups.length > 1 ? 20 : 0, BELOW = 14, RH = tile + BELOW;
  const colX = c => LEFT + c * (tile + GAP);
  const H = HEAD + rows.reduce((s, r) => s + GH + r.ids.length * RH, 0);
  const fig = new Figure(host, { width: W, height: H, number, title: `Overview of all ${R.noun}s` });

  const ids = rows.flatMap(r => r.ids);
  const shapes = await inParallel(ids, 6, id => coarseShapesOf(R, id, { budget: 60000 }));
  const views = shapes.map(s => viewOf(s, R.mask, 1, { dims: R.dims, margin: 1.03 }));
  const span = Math.max(...views.map(v => v.span));
  const sizeCol = R.dims === 2 ? 'total_area' : 'total_volume';

  let ink = '';
  // Column heads: the object, then each structure in its colour.
  ink += `<text class="lab" x="${colX(0)}" y="12">${esc(pretty(R.noun))}, whole</text>`;
  parts.forEach((s, c) => { ink += `<text class="lab" x="${colX(c + 1)}" y="12" style="fill:${textHue(colours[s])}">${esc(fitName(pretty(s), tile, 6))}</text>`; });
  if (terr) ink += `<text class="lab" x="${colX(parts.length + 1) + 4}" y="12">Territories</text>`;

  let y = HEAD, k = 0;
  for (const { g, ids: gIds } of rows) {
    const gi = R.groups.indexOf(g), mark = GROUP_MARK[Math.max(0, gi) % GROUP_MARK.length];
    if (GH) {
      const more = nIn(g) > gIds.length ? `${gIds.length} of ${nIn(g)}, evenly spaced by ${sortM.structure === R.mask ? '' : prose(sortM.structure) + ' '}${sortM.label}` : `by ${sortM.structure === R.mask ? '' : prose(sortM.structure) + ' '}${sortM.label}`;
      ink += `<circle cx="4" cy="${y + 10}" r="3.2" fill="${mark.fill}" stroke="${mark.stroke}" stroke-width=".9"/>`
        + `<text class="lab" x="12" y="${y + 14}">${esc(g)}</text>`
        + `<line x1="${16 + String(g).length * 7}" x2="${W}" y1="${y + 10}" y2="${y + 10}" stroke="${RULE}" stroke-width=".8"/>`
        + `<rect x="${W - more.length * 4.8 - 10}" y="${y + 3}" width="${more.length * 4.8 + 10}" height="12" fill="#fbfaf7"/>`
        + `<text class="sub" x="${W}" y="${y + 13}" text-anchor="end">${esc(more)}</text>`;
      y += GH;
    }
    for (const id of gIds) {
      const o = R.byId[id], ty = y;
      // Left: its name, its value on the sorting measurement, and whether it is the typical one or cut by the edge.
      const v = sortM.values[id], value = Number.isFinite(v) ? `${fmt(sortM.word === 'share' ? 100 * v : v)}${sortM.word === 'share' ? '%' : unitOf(sortM.label)}` : 'none';
      ink += `<text class="lab" x="0" y="${ty + 14}" style="font-size:10px">${esc(fitName(o.name, LEFT - 6, 5.6))}</text>`
        + `<text class="sub" x="0" y="${ty + 26}">${esc(fitName(`${sortM.structure === R.mask ? '' : pretty(sortM.structure) + ' '}${sortM.label.replace(/,.*$/, '')} ${value}`, LEFT - 6, 4.6))}</text>`
        + [id === typical ? 'typical' : '', o.cut ? `at the edge (${o.edge})` : ''].filter(Boolean).map((t, i) => `<text class="sub" x="0" y="${ty + 38 + 11 * i}">${t}</text>`).join('');
      // The object whole, its outline see-through.
      const whole = fig.panel3d({ x: colX(0), y: ty, w: tile, h: tile }, { view: { ...views[k], span }, cut: false, bar: k === 0, turn: false });
      drawShapes(whole, shapes[k], { mask: R.mask, colours, dims: R.dims, whole: Object.keys(shapes[k]), small: true,
        style: s => s === R.mask ? { opacity: .16 } : {} });
      const size = o.size;
      if (Number.isFinite(size)) ink += `<text class="tick" x="${colX(0)}" y="${ty + tile + 9}">${esc(fmt(size))} ${esc(R.unit)}${R.dims === 2 ? '²' : '³'}</text>`;
      // Each structure alone in the same view, the outline faint behind it.
      parts.forEach((s, c) => {
        const x = colX(c + 1);
        const p = fig.panel3d({ x, y: ty, w: tile, h: tile }, { view: { ...views[k], span }, cut: false, turn: false, bar: false });
        drawShapes(p, shapes[k], { mask: R.mask, colours, dims: R.dims, whole: Object.keys(shapes[k]), small: true,
          style: n => n === R.mask ? { opacity: .07 } : n === s ? {} : { show: false } });
        const e = R.entities.find(e => e.object_id === id && e.entity_name === s);
        const share = (e?.[sizeCol] ?? 0) / (size || Infinity), count = e?.instance_count;
        // A structure too small to see at this scale (under a thousandth of the object) is ringed where each piece of it lies.
        if (share > 0 && share < 1e-3 && shapes[k][s]) {
          const cell = span * .1, bins = new Map();
          for (const q of pointsOf(shapes[k][s], 1)) {
            const b = q.map(v => Math.floor(v / cell)).join(',');
            const a = bins.get(b) || [0, 0, 0, 0];
            a[0] += q[0]; a[1] += q[1]; a[2] += q[2]; a[3]++; bins.set(b, a);
          }
          // Pieces whose bins touch are one ring.
          const centres = [];
          for (const c of [...bins.values()].map(a => [a[0] / a[3], a[1] / a[3], a[2] / a[3]]))
            if (!centres.some(d => Math.hypot(c[0] - d[0], c[1] - d[1], c[2] - d[2]) < cell * 3)) centres.push(c);
          p.extra = () => centres.map(c => { const [cx, cy] = p.project(c); return `<circle cx="${cx}" cy="${cy}" r="6" fill="none" stroke="${INK}" stroke-width=".8"/>`; }).join('');
        }
        const many = R.manyInstances(s);
        ink += `<text class="tick" x="${x}" y="${ty + tile + 9}">${e ? [many && count != null ? esc(fmt(count)) : '', Number.isFinite(size) ? `${esc(fmt(100 * share))}%` : ''].filter(Boolean).join(' · ') : 'none'}</text>`;
      });
      // Its territories, the axis up towards the reference; the densest half of an even spread dashed.
      if (terr?.has(id)) {
        const x = colX(parts.length + 1), r = (tile + BELOW) / 2 * .86, cx = R.dims === 3 ? x + 6 : x + tile / 2, cy = ty + (tile + BELOW) / 2;
        ink += terr.draw(id, cx, cy, r);
      }
      y += RH; k++;
    }
  }
  fig.ink(ink);
  await fig.drawAll();
  const N = R.noun, some = rows.some(r => nIn(r.g) > r.ids.length);
  fig.setCaption(`<b>${esc(number)} | Overview of all ${esc(N)}s.</b> One row per ${esc(N)}, ${some ? 'sampled evenly along' : 'sorted by'} the metric selected in the menu. The first column shows the whole ${esc(N)}; each further column shows one structure, all at the same scale.${terr ? ` The last column shows the territories of the structures in that ${esc(N)}, as in the spatial distribution figure: the ${esc(N)} is rotated to place the ${esc(prose(terr.ref))} on the vertical axis above its centre, each region contains the densest half of a structure, and the dashed grey line shows that region for an even distribution.` : ''}`);
  return fig;
}

const unitOf = label => { const m = /, (\S+)$/.exec(label); return m ? ' ' + m[1] : ''; };
