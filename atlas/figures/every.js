// The objects side by side, taken apart: per group, objects at even steps along one measurement, a row each; in a row each of its
// structures on its own, all from one view and at one scale, each with how much of it there is.
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { GROUP_MARK } from '../kit/charts.js';
import { coarseShapesOf, viewOf, drawShapes, pointsOf, pooled as inParallel } from '../kit/cell.js';
import { INK, RULE, pretty, prose, fmt, fitName, wrapName, textHue } from '../kit/style.js';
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
  // Columns: every structure the object holds on its own, then the territories of its structures around its axis.
  const parts = R.structures.filter(s => s.name !== R.mask).map(s => s.name);
  const terrAll = R.mask ? await cellTerritories(R, colours) : null;
  // The column is left out when no object has a region to draw.
  const terr = terrAll && R.objects.some(o => terrAll.has(o.object_id)) ? terrAll : null;
  // A narrow column on the left names each object; the pictures follow, one per column. With few columns, several objects share a line.
  // With one picture per object, its name and values go under it instead, and the objects stand side by side.
  const ncol = parts.length + (terr ? 1 : 0), single = ncol === 1, LEFT = single ? 0 : 112;
  const tile = Math.min(MAXTILE, (W - LEFT - (ncol - 1) * GAP) / ncol);
  const BW = single ? tile + 12 : LEFT + ncol * tile + (ncol - 1) * GAP + 24, perLine = Math.max(1, Math.floor((W + (single ? 12 : 24)) / BW));
  const lines = Math.max(1, Math.floor(MAXROWS / groups.length));
  const per = Math.max(2, Math.min(6 * perLine, lines * perLine));
  const rows = groups.map(g => ({ g, ids: evenly(R.objects.filter(o => o.group === g).map(o => o.object_id), sortM.values, per) }));
  const nIn = g => R.objects.filter(o => o.group === g).length;

  const HEAD = parts.some(s => wrapName(pretty(s), tile + GAP - 2, 6).length > 1) ? 29 : 18, GH = groups.length > 1 ? 20 : 0, BELOW = single ? 48 : 14, ROWGAP = 14, RH = tile + BELOW + ROWGAP;
  let ox = 0;
  const colX = c => ox + LEFT + c * (tile + GAP);
  const H = HEAD + rows.reduce((s, r) => s + GH + Math.ceil(r.ids.length / perLine) * RH, 0);
  const fig = new Figure(host, { width: W, height: H, number, title: `Overview of all ${R.noun}s` });

  const ids = rows.flatMap(r => r.ids);
  const shapes = await inParallel(ids, 6, id => coarseShapesOf(R, id, { budget: 60000 }));
  const views = shapes.map(s => viewOf(s, R.mask, 1, { dims: R.dims, margin: 1.03 }));
  const span = Math.max(...views.map(v => v.span));
  const sizeCol = R.dims === 2 ? 'total_area' : 'total_volume';

  let ink = '';
  // Column heads: each structure in its colour, over every object of a line; with one picture per object, once.
  for (let b = 0; b < (single ? 1 : perLine); b++) {
    ox = b * BW;
    parts.forEach((s, c) => { const ls = wrapName(pretty(s), tile + GAP - 2, 6);
      ls.forEach((t, i) => { ink += `<text class="lab" x="${colX(c)}" y="${HEAD - 6 - (ls.length - 1 - i) * 11}" style="fill:${textHue(colours[s])}">${esc(t)}</text>`; }); });
    if (terr) ink += `<text class="lab" x="${colX(parts.length) + 4}" y="${HEAD - 6}">Territories</text>`;
  }

  let y = HEAD, k = 0;
  for (const { g, ids: gIds } of rows) {
    const gi = R.groups.indexOf(g), mark = GROUP_MARK[Math.max(0, gi) % GROUP_MARK.length];
    if (GH) {
      const more = nIn(g) > gIds.length ? `${gIds.length} of ${nIn(g)}, evenly spaced by ${sortM.structure === R.mask ? '' : prose(sortM.structure) + ' '}${sortM.label}` : `by ${sortM.structure === R.mask ? '' : prose(sortM.structure) + ' '}${sortM.label}`;
      ink += `<circle cx="4" cy="${y + 10}" r="3.2" fill="${mark.fill}" stroke="${mark.stroke}" stroke-width=".9"/>`
        + `<text class="lab" x="12" y="${y + 14}">${esc(g)}</text>`
        + `<line x1="${16 + String(g).length * 7}" x2="${W}" y1="${y + 10}" y2="${y + 10}" stroke="${RULE}" stroke-width=".8"/>`
        + `<rect x="${W - more.length * 4.8 - 10}" y="${y + 3}" width="${more.length * 4.8 + 10}" height="12" fill="#fff"/>`
        + `<text class="sub" x="${W}" y="${y + 13}" text-anchor="end">${esc(more)}</text>`;
      y += GH;
    }
    for (const [j, id] of gIds.entries()) {
      const o = R.byId[id], ty = y + Math.floor(j / perLine) * RH;
      ox = (j % perLine) * BW;
      // Left: its name, its value on the sorting measurement, and whether it is the typical one or cut by the edge.
      const v = sortM.values[id], value = Number.isFinite(v) ? `${fmt(sortM.word === 'share' ? 100 * v : v)}${sortM.word === 'share' ? '%' : unitOf(sortM.label)}` : 'none';
      // The name on one line if it fits, else its last two words ("cell 1098") on a second.
      const words = String(o.name).split(' '), two = o.name.length * 5.6 > LEFT - 6 && words.length >= 3;
      const nm = two && !single ? [words.slice(0, -2).join(' '), words.slice(-2).join(' ')] : [o.name], dy = two && !single ? 12 : 0;
      // Under the picture, below its share, when the object has one picture; else in the column on the left.
      const nx = ox, ny = single ? ty + tile + 9 + 11 : ty, nw = single ? tile : LEFT - 6;
      ink += nm.map((t, i) => `<text class="lab" x="${nx}" y="${ny + (single ? 0 : 14) + 12 * i}" style="font-size:10px">${esc(fitName(t, nw, 5.6))}</text>`).join('')
        + `<text class="sub" x="${nx}" y="${ny + (single ? 11 : 26) + dy}">${esc(fitName(`${sortM.structure === R.mask ? '' : pretty(sortM.structure) + ' '}${sortM.label.replace(/,.*$/, '')} ${value}`, nw, 4.6))}</text>`
        + [id === typical ? 'typical' : '', o.cut ? `at the edge (${o.edge})` : ''].filter(Boolean).map((t, i) => `<text class="sub" x="${nx}" y="${ny + (single ? 22 : 38) + dy + 11 * i}">${t}</text>`).join('');
      const size = o.size;
      // Each structure alone in the same view, the outline faint behind it.
      parts.forEach((s, c) => {
        const x = colX(c);
        const p = fig.panel3d({ x, y: ty, w: tile, h: tile }, { view: { ...views[k], span }, cut: false, turn: false, bar: k === 0 && c === 0 });
        drawShapes(p, shapes[k], { mask: R.mask, colours, dims: R.dims, order: R.order, whole: Object.keys(shapes[k]), small: true,
          style: n => n === R.mask ? { opacity: .16 } : n === s ? {} : { show: false } });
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
        const x = colX(parts.length), r = (tile + BELOW) / 2 * .86, cx = R.dims === 3 ? x + 6 : x + tile / 2, cy = ty + (tile + BELOW) / 2;
        ink += terr.draw(id, cx, cy, r);
      }
      k++;
    }
    y += Math.ceil(gIds.length / perLine) * RH;
  }
  fig.ink(ink);
  await fig.drawAll();
  const N = R.noun, some = rows.some(r => nIn(r.g) > r.ids.length);
  fig.setCaption(`<b>${esc(number)} | Overview of all ${esc(N)}s.</b> ${perLine > 1 ? `${esc(N.charAt(0).toUpperCase() + N.slice(1))}s are` : `One row per ${esc(N)},`} ${some ? 'sampled evenly along' : 'sorted by'} the metric selected in the menu. ${single ? `Each drawing shows the ${esc(prose(parts[0] || ''))} in its ${esc(N)}, all at the same scale.` : 'Each column shows one structure, all at the same scale.'} Under each drawing are the number of instances, where a structure has several, and the share of the ${esc(N)} that the structure takes up.${terr ? ` The last column shows the territories of the structures in that ${esc(N)}, as in the spatial distribution figure: the ${esc(N)} is rotated to place the ${esc(prose(terr.ref))} on the vertical axis above its centre, each region contains the densest half of a structure, and the dashed grey line shows that region for an even distribution.` : ''}`);
  return fig;
}

const unitOf = label => { const m = /, (\S+)$/.exec(label); return m ? ' ' + m[1] : ''; };
