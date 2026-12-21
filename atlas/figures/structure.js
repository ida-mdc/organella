// One structure: five of its instances lettered along a distribution, shown where they are in the cell,
// where they fall among all instances, and on their own at one scale.
import { chosen, choose } from '../kit/state.js';
import * as THREE from 'three';
import { Figure, esc } from '../kit/figure.js';
import { decode, tube, segmentTubes, tubeSegments, ellipsoidMesh } from '../kit/geometry.js';
import { hist, strip, GROUP_MARK, groupKey, stripWords } from '../kit/charts.js';
import { shapesOf, coarseShapesOf, viewOf, drawShapes, pointsOf, pooled as inParallel } from '../kit/cell.js';
import { INSTANCE_METRICS, withUnit } from '../kit/data.js';
import { INK, PAPER, MUTED, pretty, prose, fitName } from '../kit/style.js';
import { classesOf, classOf, splitByValue, shade, continuousClasses, gradientKey, rampKey } from '../kit/values.js';

const W = 720, H = 330, LW = 300, LETTERS = 'abcde', Q = [.05, .25, .5, .75, .95];
const NONE = { meshes: [], ellipsoids: [], tubes: [], outlines: [] };

export async function structureFigure(host, R, { structure, number, colours, id, metric = null }) {
  const choices = R.instMetrics.filter(m => R.metrics.some(x => x.key === `inst:${structure}:${m}`));
  if (!choices.length) return null;
  const lengthy = choices.includes('instance_length');
  const first = lengthy ? 'instance_length' : choices[0], k = 's:' + structure;
  metric ??= chosen(k, 'by');
  let mcol = choices.includes(metric) ? metric : first;
  choose(k, 'by', mcol, first);
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  const draw = async () => {
    wrap.innerHTML = '';
    // A structure most objects hold only one or two of (a cell's nucleus) is shown one per object; one with many, instance by instance.
    const fig = await (R.manyInstances(structure) ? build : buildWhole)(wrap, R, { structure, number, colours, id, mcol });
    const sel = document.createElement('select');
    sel.innerHTML = choices.map(c => `<option value="${c}" ${c === mcol ? 'selected' : ''}>${INSTANCE_METRICS[c]}</option>`).join('');
    sel.onchange = () => { mcol = sel.value; choose(k, 'by', mcol, first); draw(); };
    fig.controls.append('by ', sel);
  };
  await draw();
}

/** The centre lines of some instances of a structure: a tube's own line, or the skeleton stored beside a mesh. */
async function skeletonsOf(R, id, structure, labels = null) {
  const rows = await R.geometry(id, { structures: [structure], rowTypes: ['instance'], ...(labels ? { labels } : {}) });
  const out = [];
  for (const r of rows) {
    const t = r.kind === 'tube' ? tube(r.surface) : r.skeleton ? decode(r.skeleton, 2) : null;
    if (t) out.push({ label: r.label, pos: t.pos, edges: t.edges || t.idx });
  }
  return out;
}

/** Centre lines into a panel, dark over the see-through surfaces, with a dot on every tip and fork. */
function drawSkeletons(p, lines, radius) {
  const seg = [], dots = [];
  for (const L of lines) {
    seg.push(...tubeSegments(L));
    const deg = new Map();
    for (const e of L.edges) deg.set(e, (deg.get(e) || 0) + 1);
    for (const [v, d] of deg) if (d !== 2) dots.push({ c: [L.pos[3 * v], L.pos[3 * v + 1], L.pos[3 * v + 2]], r: [radius * 2.2, radius * 2.2, radius * 2.2], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] });
  }
  if (!seg.length) return;
  const mat = new THREE.MeshStandardMaterial({ color: INK, roughness: .6, depthTest: false });
  const m = new THREE.Mesh(segmentTubes(new Float32Array(seg), radius), mat); m.renderOrder = 10; p.add(m);
  if (dots.length) { const d = ellipsoidMesh(dots, new THREE.MeshStandardMaterial({ color: INK, depthTest: false }), 1); d.renderOrder = 11; p.add(d); }
}

async function build(host, R, { structure, number, colours, id, mcol }) {
  const word = INSTANCE_METRICS[mcol], fig = new Figure(host, { width: W, height: H, number, title: pretty(structure) });
  const all = (await R.instances(structure, [mcol])).filter(r => Number.isFinite(r[mcol]));
  const mine = all.filter(r => r.object_id === id).sort((a, b) => a[mcol] - b[mcol]), from = mine;
  // Sizes are drawn on a log axis. Zero values (an instance of one voxel has no length) cannot sit on it and are left out of the chart.
  const log = !/sphericity|circularity|branches/.test(mcol) && all.some(r => r[mcol] > 0);
  const zeros = log && all.some(r => r[mcol] <= 0);
  const onAxis = v => !log || v > 0;
  // Five instances of this object at fixed places along its own distribution.
  const picks = Q.map(q => from[Math.round(q * (from.length - 1))]).filter((r, i, a) => r && a.indexOf(r) === i);

  // Left: the object, this structure solid, the largest other single structure grey for orientation.
  // A count with a handful of values keeps a shade per value; anything else is shaded on a continuous scale.
  const vals = from.map(r => r[mcol]), integer = vals.every(Number.isInteger);
  const classes = (integer && new Set(vals).size <= 6 ? null : continuousClasses(vals)) || classesOf(vals, 5, { integer });
  const valueOf = new Map(mine.map(r => [r.label, r[mcol]]));
  const hue = colours[structure];
  const shapes0 = await shapesOf(R, id);
  // The structure split into fine steps of the measurement, each a shade of its colour, so the 3D and the chart read alike.
  const { shapes, colours: cls } = splitByValue(shapes0, structure, l => valueOf.get(l), classes, hue);
  const own = n => n === structure || n.startsWith(structure + '\u0000');
  const landmark = R.structures.find(x => x.kind !== 'label' && x.name !== R.mask && x.name !== structure)?.name;
  const rect = { x: 0, y: 40, w: LW, h: H - 44 };
  const view = viewOf(shapes0, R.mask, rect.w / rect.h, { dims: R.dims, margin: 1.03 });
  const panel = fig.panel3d(rect, { view, cut: R.dims === 3, slab: view.span * .25 });
  // A measurement of the skeleton: every centre line drawn over the see-through instances.
  const skeletal = /length|branches|tortuosity/.test(mcol);
  drawShapes(panel, shapes, { mask: R.mask, colours: { ...colours, ...cls }, dims: R.dims, whole: Object.keys(cls),
    style: n => own(n) ? (skeletal ? { opacity: .85 } : {}) : n === R.mask ? {} : n === landmark ? { colour: '#b9bcc2' } : { show: false } });
  if (skeletal) drawSkeletons(panel, await skeletonsOf(R, id, structure), view.span * .003);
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
  const series = R.groups.map((g, i) => ({ values: all.filter(r => R.byId[r.object_id]?.group === g).map(r => r[mcol]).filter(onAxis), line: INK, dash: GROUP_MARK[i % 4].dash, weight: .9 }));
  // This object's own instances filled, each bar in the shade of its value.
  series.unshift({ values: mine.map(r => r[mcol]).filter(onAxis), fill: hue, fillAt: v => shade(hue, classOf(classes, v), classes.length), opacity: 1 });
  // A ratio of a length to a shorter one is never below 1: its axis starts there.
  const h = hist({ x: x0, y: 36, w: rw, h: 112 }, { series, log, bins: 36, lo: /tortuosity|aspect/.test(mcol) ? 1 : undefined,
    label: unitLabel(R, mcol, word), ylabel: classes.scale ? 'share of instances' : '% of instances', smooth: !!classes.scale,
    marks: picks.map((r, i) => ({ v: r[mcol], t: LETTERS[i] })).filter(m => onAxis(m.v)) });
  let ink = h.svg + `<text class="ptitle" x="${x0}" y="11">${esc(pretty(word))} of each instance</text>` 
    + (classes.scale ? gradientKey(0, 2, hue, classes.scale, withUnit(`${pretty(word)} of each instance`, mcol, R.unit), 200)
      : rampKey(0, 2, hue, classes, withUnit(`${pretty(word)} of each instance`, mcol, R.unit) + ':').svg);
  if (R.groups.length > 1) ink += groupKey(x0 + rw - R.groups.reduce((a, g) => a + 32 + g.length * 5, 0), 11, R.groups);

  // Right bottom: the picks on their own, at one scale, each turned to show its longest side.
  const gy = 176, gh = H - gy - 4, gw = (rw - 4 * 8) / 5;
  const ps = await inParallel(picks, 5, r => shapesOf(R, r.object_id, { structures: [structure], labels: [r.label] }));
  const skelOf = new Map(R.metrics.some(x => x.key === `inst:${structure}:instance_length`)
    ? (await skeletonsOf(R, id, structure, picks.map(r => r.label))).map(L => [L.label, L]) : []);
  const spans = ps.map(s => { const v = pointsOf(s[structure] || NONE); return v.length ? viewOf({ x: s[structure] }, 'x', gw / gh, { dims: R.dims, margin: 1.1 }) : null; });
  // A tube is framed by its centre line: its thickness is added so the surface fits too.
  const thick = Math.max(0, ...ps.flatMap(s => (s[structure]?.tubes || []).map(t => Math.max(0, ...t.radii))));
  // span is half the panel's height; across, the panel holds span × its width over height, so the thickness is scaled to fit both ways.
  const span = Math.max(...spans.filter(Boolean).map(v => v.span)) + thick * 1.15 / Math.min(1, gw / gh);
  ps.forEach((s, i) => {
    if (!spans[i]) return;
    const r = { x: x0 + i * (gw + 8), y: gy, w: gw, h: gh };
    const p = fig.panel3d(r, { view: { ...spans[i], span }, bar: i === 0 });
    const one = splitByValue(s, structure, () => picks[i][mcol], classes, hue);
    // A structure with skeletons: the surface see-through and its centre line on top, tips and forks marked.
    const skel = skelOf.get(picks[i].label);
    drawShapes(p, one.shapes, { mask: null, colours: one.colours, dims: R.dims, style: () => skel ? { opacity: .7 } : {} });
    if (skel) drawSkeletons(p, [skel], span * .008);
    ink += `<text class="lab" x="${r.x + 2}" y="${r.y + 9}">${LETTERS[i]}</text>`;
  });
  ink += `<text class="ptitle" x="${x0}" y="${gy - 8}">The lettered instances, at one scale</text>`;
  fig.ink(ink);
  await fig.drawAll();
  const withSkel = R.metrics.some(x => x.key === `inst:${structure}:instance_length`);
  fig.setCaption(`<b>${esc(number)} | ${esc(pretty(structure))}, instance by instance.</b> On the left is ${esc(R.byId[id].name)}${R.dims === 3 ? ', cut open' : ''}. Every instance of the ${esc(prose(structure))} is shaded by its ${esc(word)}, from light for low values to dark for high values, as the key above gives, and ${landmark ? `the ${esc(prose(landmark))} is drawn in grey` : 'the outline is drawn'} for orientation.${withSkel ? ` The centre lines of the skeletons are drawn in black, with dots at tips and forks, over the see-through instances ${skeletal ? 'on the left and ' : ''}in the lettered instances. Choosing length, branches or tortuosity in the menu shows every skeleton on the left.` : ''}
    ${classes.scale ? `The chart at the top right gives the distribution of ${esc(word)} over the instances of this ${esc(R.noun)} as a smoothed curve, filled with the same shades as the instances on the left${R.groups.length > 1 ? `, and over all instances of each group as lines` : ''}. Each curve encloses the same area, so groups of different sizes compare.` : `The histogram at the top right gives the distribution of ${esc(word)} over the instances of this ${esc(R.noun)} (bars, shaded as on the left)${R.groups.length > 1 ? ` and over all instances of each group (lines)` : ''}, as a percentage of the instances.`}${zeros ? ` Instances with a ${esc(word)} of zero cannot be placed on the log axis and are left out of the histogram.` : ''} The five instances at the 5th, 25th, 50th, 75th and 95th percentiles of this ${esc(R.noun)} are lettered a to e on the histogram and in the drawing, and the bottom right shows the same five on their own at one scale.`);
  return fig;
}

/**
 * A structure each object holds one or two of (a cell's nucleus): its value per object as a strip, a dot per object in a row per group,
 * and the structure of up to eight objects along that strip drawn whole, side by side at one scale, each shaded by its value.
 */
async function buildWhole(host, R, { structure, number, colours, id, mcol }) {
  const word = INSTANCE_METRICS[mcol], hue = colours[structure];
  const m = R.metrics.find(x => x.key === `inst:${structure}:${mcol}`);
  const units = R.objects.filter(o => m.values[o.object_id] != null).map(o => ({ id: o.object_id, v: m.values[o.object_id], g: Math.max(0, R.groups.indexOf(o.group)) }))
    .sort((a, b) => a.v - b.v);
  if (!units.length) return null;
  // Every object when there are few; past eight, eight at even steps along the strip.
  const N = Math.min(8, units.length);
  const picks = N === units.length ? units : Array.from({ length: N }, (_, i) => units[Math.round(i / (N - 1) * (units.length - 1))]);
  const lo = units[0].v, hi = units.at(-1).v, t = v => hi > lo ? (v - lo) / (hi - lo) : .5;
  const lettered = N < units.length;
  const cw = Math.min(230, (W - (N - 1) * 8) / N), GH = Math.max(110, Math.min(200, cw)), sy = 34, rowH = 12;
  const sh = R.groups.length * rowH + 30, gy = sy + sh + 26, H2 = gy + GH + 30;
  const fig = new Figure(host, { width: W, height: H2, number, title: pretty(structure) });
  // Top: a dot per object, a row per group, the drawn ones lettered (all are drawn when there are eight or fewer).
  const st = strip({ x: 90, y: sy, w: W - 100, h: sh }, { values: units.map(u => ({ v: u.v, g: u.g, me: u.id === id })), groups: R.groups.length, rowH, label: unitLabel(R, mcol, word) });
  let ink = `<text class="ptitle" x="0" y="11">${esc(pretty(word))} of the ${esc(prose(structure))}, one per ${esc(R.noun)}</text>` + st.svg;
  R.groups.forEach((g, i) => { ink += `<text class="sub" x="84" y="${sy + 7 + i * rowH}" text-anchor="end">${esc(fitName(g, 80, 4.6))}</text>`; });
  if (lettered) picks.forEach((u, i) => { ink += `<text class="lab" x="${st.x(u.v)}" y="${sy - 4}" text-anchor="middle" style="font-size:9px">${'abcdefgh'[i]}</text>`; });
  // Bottom: each drawn object's structure whole, at one scale, in the shade of its value.
  const ps = await inParallel(picks, 4, u => u.id === id ? shapesOf(R, u.id, { structures: [structure] }) : coarseShapesOf(R, u.id, { structures: [structure], budget: 60000 }));
  const x0 = (W - (N * cw + (N - 1) * 8)) / 2;
  const views = ps.map(s => pointsOf(s[structure] || NONE).length ? viewOf({ x: s[structure] }, 'x', cw / GH, { dims: R.dims, margin: 1.08 }) : null);
  const span = Math.max(...views.filter(Boolean).map(v => v.span));
  ps.forEach((s, i) => {
    if (!views[i]) return;
    const r = { x: x0 + i * (cw + 8), y: gy, w: cw, h: GH };
    const p = fig.panel3d(r, { view: { ...views[i], span }, bar: i === 0 });
    drawShapes(p, s, { mask: null, colours: { [structure]: shade(hue, 1 + t(picks[i].v) * 3, 5) }, dims: R.dims });
    const name = R.byId[picks[i].id].name, mk = GROUP_MARK[picks[i].g % GROUP_MARK.length];
    ink += (lettered ? `<text class="lab" x="${r.x + 2}" y="${r.y + 9}">${'abcdefgh'[i]}</text>` : '')
      + `<circle cx="${r.x + 4}" cy="${r.y + GH + 12}" r="2.6" fill="${mk.fill}" stroke="${mk.stroke}" stroke-width=".8"/>`
      + `<text class="sub" x="${r.x + 10}" y="${r.y + GH + 15}" ${picks[i].id === id ? 'style="font-weight:600;fill:#1d232b"' : ''}>${esc(fitName(name, cw - 12, 4.6))}</text>`;
  });
  ink += `<text class="ptitle" x="0" y="${gy - 10}">${lettered ? `The lettered ${esc(R.noun)}s' ${esc(prose(structure))}` : `Each ${esc(R.noun)}'s ${esc(prose(structure))}`}, at one scale, lowest to highest</text>`;
  fig.ink(ink);
  await fig.drawAll();
  fig.setCaption(`<b>${esc(number)} | ${esc(pretty(structure))}, one value per ${esc(R.noun)}.</b> The strip at the top gives the ${esc(word)} of the ${esc(prose(structure))} in each ${esc(R.noun)} (the median where a ${esc(R.noun)} holds several pieces), shown as ${stripWords(R, R.noun, R.objects)}${R.groups.length > 1 ? ', with a row per group (filled and open marks)' : ''}. ${esc(R.byId[id].name)} is ringed.
    The drawings at the bottom show the ${esc(prose(structure))} of ${lettered ? `eight ${esc(R.noun)}s at even steps along the strip (lettered on it)` : `every ${esc(R.noun)}`}, whole and at one scale, ordered and shaded from the lowest (light) to the highest (dark) ${esc(word)}.`);
  return fig;
}

/** A measurement's name with its unit: cubed for a volume, squared for an area, none for a ratio or a count. */
export function unitLabel(R, col, word) {
  return withUnit(word, col, R.unit);
}
