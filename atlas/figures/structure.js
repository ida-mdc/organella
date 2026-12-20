// One structure: five of its instances lettered along a distribution, shown where they are in the cell,
// where they fall among all instances, and on their own at one scale.
import { Figure, esc } from '../kit/figure.js';
import { hist, GROUP_MARK, groupKey } from '../kit/charts.js';
import { shapesOf, coarseShapesOf, viewOf, drawShapes, pointsOf, pooled as inParallel } from '../kit/cell.js';
import { INSTANCE_METRICS, withUnit } from '../kit/data.js';
import { INK, PAPER, pretty } from '../kit/style.js';

const W = 720, H = 330, LW = 300, LETTERS = 'abcde', Q = [.05, .25, .5, .75, .95];
const NONE = { meshes: [], ellipsoids: [], tubes: [], outlines: [] };

export async function structureFigure(host, R, { structure, number, colours, id, metric = null }) {
  const choices = R.instMetrics.filter(m => R.metrics.some(x => x.key === `inst:${structure}:${m}`));
  if (!choices.length) return null;
  const lengthy = choices.includes('instance_length');
  let mcol = choices.includes(metric) ? metric : lengthy ? 'instance_length' : choices[0];
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  const draw = async () => {
    wrap.innerHTML = '';
    const fig = await build(wrap, R, { structure, number, colours, id, mcol });
    const sel = document.createElement('select');
    sel.innerHTML = choices.map(c => `<option value="${c}" ${c === mcol ? 'selected' : ''}>${INSTANCE_METRICS[c]}</option>`).join('');
    sel.onchange = () => { mcol = sel.value; draw(); };
    fig.controls.append('by ', sel);
  };
  await draw();
}

async function build(host, R, { structure, number, colours, id, mcol }) {
  const word = INSTANCE_METRICS[mcol], fig = new Figure(host, { width: W, height: H, number, title: pretty(structure) });
  const all = (await R.instances(structure, [mcol])).filter(r => Number.isFinite(r[mcol]));
  // Five instances at fixed places along the typical object's own distribution; where objects hold only a few each (a cell's
  // nucleus), along every object's, each pick drawn from its own object.
  const pooled = !R.manyInstances(structure);
  const mine = all.filter(r => r.object_id === id).sort((a, b) => a[mcol] - b[mcol]);
  const from = pooled ? all.slice().sort((a, b) => a[mcol] - b[mcol]) : mine;
  const log = !/sphericity|circularity|branches/.test(mcol) && all.every(r => r[mcol] > 0);
  // Five instances of this object at fixed places along its own distribution.
  const picks = Q.map(q => from[Math.round(q * (from.length - 1))]).filter((r, i, a) => r && a.indexOf(r) === i);

  // Left: the object, this structure solid, the largest other single structure grey for orientation.
  const shapes = await shapesOf(R, id);
  const landmark = R.structures.find(x => x.kind !== 'label' && x.name !== R.mask && x.name !== structure)?.name;
  const rect = { x: 0, y: 4, w: LW, h: H - 8 };
  const view = viewOf(shapes, R.mask, rect.w / rect.h, { dims: R.dims, margin: 1.03 });
  const panel = fig.panel3d(rect, { view, cut: R.dims === 3, slab: view.span * .25 });
  drawShapes(panel, shapes, { mask: R.mask, colours, dims: R.dims, whole: [structure],
    style: n => n === structure || n === R.mask ? {} : n === landmark ? { colour: '#d8d3c9' } : { show: false } });
  const C = r => R.dims === 2 ? [r.instance_centroid_x, r.instance_centroid_y, 0] : [r.instance_centroid_x, r.instance_centroid_y, r.instance_centroid_z];
  // The letters sit on the picked instances wherever they are, in front of or behind the cut.
  panel.extra = () => picks.map((r, i) => {
    if (r.instance_centroid_x == null || r.object_id !== id) return '';
    const [px, py] = panel.project(C(r));
    return `<circle cx="${px}" cy="${py}" r="6.5" fill="${PAPER}" fill-opacity=".85" stroke="${INK}" stroke-width=".9"/>`
      + `<text class="lab" x="${px}" y="${py + 3.3}" text-anchor="middle" style="font-size:9px">${LETTERS[i]}</text>`;
  }).join('');

  // Right top: every instance of every object, by group, this object's filled, the picks lettered.
  const x0 = LW + 22, rw = W - x0;
  const series = R.groups.map((g, i) => ({ values: all.filter(r => R.byId[r.object_id]?.group === g).map(r => r[mcol]), line: INK, dash: GROUP_MARK[i % 4].dash, weight: .9 }));
  // This object's own instances filled; pooled, every instance is, as the picks come from all of them.
  series.unshift({ values: (pooled ? all : mine).map(r => r[mcol]), fill: colours[structure], opacity: .6 });
  // A ratio of a length to a shorter one is never below 1: its axis starts there.
  const h = hist({ x: x0, y: 28, w: rw, h: 118 }, { series, log, bins: 36, lo: /tortuosity|aspect/.test(mcol) ? 1 : undefined,
    label: unitLabel(R, mcol, word),
    marks: picks.map((r, i) => ({ v: r[mcol], t: LETTERS[i] })) });
  let ink = h.svg + `<text class="ptitle" x="${x0}" y="11">${esc(pretty(word))} of each instance</text>`;
  if (R.groups.length > 1) ink += groupKey(x0, 23, R.groups);

  // Right bottom: the picks on their own, at one scale, each turned to show its longest side.
  const gy = 176, gh = H - gy - 4, gw = (rw - 4 * 8) / 5;
  // Picks from other objects are drawn from the coarse levels of their tilesets: one whole structure each would mean reading its every mesh.
  const ps = await inParallel(picks, 5, r => pooled && r.object_id !== id
    ? coarseShapesOf(R, r.object_id, { structures: [structure], labels: [r.label], budget: 80000 })
    : shapesOf(R, r.object_id, { structures: [structure], labels: [r.label] }));
  const spans = ps.map(s => { const v = pointsOf(s[structure] || NONE); return v.length ? viewOf({ x: s[structure] }, 'x', gw / gh, { dims: R.dims, margin: 1.1 }) : null; });
  const span = Math.max(...spans.filter(Boolean).map(v => v.span));
  ps.forEach((s, i) => {
    if (!spans[i]) return;
    const r = { x: x0 + i * (gw + 8), y: gy, w: gw, h: gh };
    const p = fig.panel3d(r, { view: { ...spans[i], span }, bar: i === 0 });
    drawShapes(p, s, { mask: null, colours, dims: R.dims, tubeRadius: span * .025 });
    ink += `<text class="lab" x="${r.x + 2}" y="${r.y + 9}">${LETTERS[i]}</text>`;
  });
  ink += `<text class="ptitle" x="${x0}" y="${gy - 8}">The lettered instances, at one scale</text>`;
  fig.ink(ink);
  await fig.drawAll();
  fig.setCaption(`<b>${esc(number)}.</b> ${esc(pretty(structure))} in ${esc(R.byId[id].name)}, the other structures left out but for one in grey.
    ${pooled
      ? `Five instances from across every ${esc(R.noun)}, lettered at fixed places along the distribution of ${esc(word)} of them all (filled${R.groups.length > 1 ? '; each group\'s as a line' : ''}), are marked on it and drawn on their own below.`
      : `Five of its instances, lettered at fixed places along its own distribution of ${esc(word)}, are marked in the ${esc(R.noun)}, on the distribution of every instance (this ${esc(R.noun)}'s filled${R.groups.length > 1 ? ', each group\'s as a line' : ''}), and drawn on their own below.`}`);
  return fig;
}

/** A measurement's name with its unit: cubed for a volume, squared for an area, none for a ratio or a count. */
export function unitLabel(R, col, word) {
  return withUnit(word, col, R.unit);
}
