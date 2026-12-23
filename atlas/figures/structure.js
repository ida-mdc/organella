// One structure: five of its instances lettered along a distribution, shown where they are in the cell,
// where they fall among all instances, and on their own at one scale.
import { chosen, choose } from '../kit/state.js';
import * as THREE from 'three';
import { Figure, esc } from '../kit/figure.js';
import { decode, tube, segmentTubes, tubeSegments, ellipsoidMesh } from '../kit/geometry.js';
import { hist, strip, GROUP_MARK, groupKey, groupKeyLines, stripWords } from '../kit/charts.js';
import { shapesOf, coarseShapesOf, viewOf, drawShapes, pointsOf, pooled as inParallel } from '../kit/cell.js';
import { INSTANCE_METRICS, withUnit } from '../kit/data.js';
import { INK, PAPER, MUTED, pretty, prose, fitName } from '../kit/style.js';
import { classesOf, classOf, splitByValue, shade, ramp, continuousClasses, gradientKey, rampKey } from '../kit/values.js';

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
  // An object with fewer than three of these instances has little to show: the most typical object that holds at least three is drawn instead.
  if (all.filter(r => r.object_id === id).length < 3) {
    const n = {};
    for (const r of all) n[r.object_id] = (n[r.object_id] || 0) + 1;
    const holders = [...new Set(all.map(r => r.object_id))].filter(k => n[k] >= 3);
    if (holders.length) id = R.typical(holders) || holders[0];
  }
  const mine = all.filter(r => r.object_id === id).sort((a, b) => a[mcol] - b[mcol]), from = mine;
  // Sizes are drawn on a log axis. Zero values (an instance of one voxel has no length) cannot sit on it and are left out of the chart.
  // A log axis only where the values are positive and spread over more than a factor of four, as the colour scale.
  const pos = all.map(r => r[mcol]).filter(v => v > 0);
  const log = !/sphericity|circularity|branches/.test(mcol) && pos.length > 1 && pos.reduce((a, b) => Math.max(a, b)) / pos.reduce((a, b) => Math.min(a, b)) > 4;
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
  const { shapes, colours: cls } = splitByValue(shapes0, structure, l => valueOf.get(l), classes);
  const own = n => n === structure || n.startsWith(structure + '\u0000');
  const landmark = R.structures.find(x => x.kind !== 'label' && x.name !== R.mask && x.name !== structure)?.name;
  const rect = { x: 0, y: 40, w: LW, h: H - 44 };
  const view = viewOf(shapes0, R.mask, rect.w / rect.h, { dims: R.dims, margin: 1.03 });
  const panel = fig.panel3d(rect, { view, cut: false });
  // A measurement of the skeleton: every centre line drawn over the see-through instances.
  const skeletal = /length|branches|tortuosity/.test(mcol);
  drawShapes(panel, shapes, { mask: R.mask, colours: { ...colours, ...cls }, dims: R.dims, order: R.order, whole: Object.keys(cls),
    style: n => own(n) ? (skeletal ? { opacity: .85 } : {}) : n === R.mask ? { opacity: .12 } : n === landmark ? { colour: '#b9bcc2', opacity: .35 } : { show: false } });
  if (skeletal) drawSkeletons(panel, await skeletonsOf(R, id, structure), view.span * .003);
  const C = r => R.dims === 2 ? [r.instance_centroid_x, r.instance_centroid_y, 0] : [r.instance_centroid_x, r.instance_centroid_y, r.instance_centroid_z];
  // The letters sit on the picked instances wherever they are.
  panel.extra = () => picks.map((r, i) => {
    if (r.instance_centroid_x == null || r.object_id !== id) return '';
    const [px, py] = panel.project(C(r));
    return `<circle cx="${px}" cy="${py}" r="6.5" fill="${PAPER}" fill-opacity=".85" stroke="${INK}" stroke-width=".9"/>`
      + `<text class="lab" x="${px}" y="${py + 3.3}" text-anchor="middle" style="font-size:9px">${LETTERS[i]}</text>`;
  }).join('');

  // Right top: every instance of every object, by group, this object's filled, the picks lettered.
  const x0 = LW + 22, rw = W - x0;
  const series = R.groups.map((g, i) => ({ values: all.filter(r => R.byId[r.object_id]?.group === g).map(r => r[mcol]).filter(onAxis), line: GROUP_MARK[i % GROUP_MARK.length].line, dash: GROUP_MARK[i % GROUP_MARK.length].dash, weight: .9 }));
  // This object's own instances filled, each bar in the shade of its value.
  series.unshift({ values: mine.map(r => r[mcol]).filter(onAxis), fill: hue, fillAt: v => shade(classOf(classes, v), classes.length), opacity: 1 });
  // A ratio of a length to a shorter one is never below 1: its axis starts there.
  const ratio = /tortuosity|aspect/.test(mcol);
  // Past four groups the key takes lines of its own under the title, and the histogram starts under them.
  const kl = R.groups.length > 4 ? groupKeyLines(R.groups, rw) : 0;
  const h = hist({ x: x0, y: 36 + 11 * kl, w: rw, h: 112 - 11 * kl }, { series, log, bins: 36, lo: ratio ? 1 : undefined, floor: ratio,
    label: unitLabel(R, mcol, word), ylabel: classes.scale ? 'share of instances' : '% of instances', smooth: !!classes.scale,
    marks: picks.map((r, i) => ({ v: r[mcol], t: LETTERS[i] })).filter(m => onAxis(m.v)) });
  let ink = h.svg + `<text class="ptitle" x="${x0}" y="11">${esc(pretty(word))} per instance</text>` 
    + (classes.scale ? gradientKey(0, 2, classes.scale, withUnit(`${pretty(word)} of each instance`, mcol, R.unit), 200)
      : rampKey(0, 2, classes, withUnit(`${pretty(word)} of each instance`, mcol, R.unit) + ':').svg);
  if (R.groups.length > 4) ink += groupKey(x0, 25, R.groups, { width: rw, down: true });
  else if (R.groups.length > 1) ink += groupKey(x0 + rw - R.groups.reduce((a, g) => a + 32 + g.length * 5, 0), 11, R.groups);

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
    const one = splitByValue(s, structure, () => picks[i][mcol], classes);
    // A structure with skeletons: the surface see-through and its centre line on top, tips and forks marked.
    const skel = skelOf.get(picks[i].label);
    drawShapes(p, one.shapes, { mask: null, colours: one.colours, dims: R.dims, order: R.order, style: () => skel ? { opacity: .7 } : {} });
    if (skel) drawSkeletons(p, [skel], span * .008);
    ink += `<text class="lab" x="${r.x + 2}" y="${r.y + 9}">${LETTERS[i]}</text>`;
  });
  ink += `<text class="ptitle" x="${x0}" y="${gy - 8}">Selected instances, same scale</text>`;
  fig.ink(ink);
  await fig.drawAll();
  const withSkel = R.metrics.some(x => x.key === `inst:${structure}:instance_length`);
  fig.setCaption(`<b>${esc(number)} | ${esc(pretty(structure))}: instance metrics.</b> In the rendering, each instance in ${esc(R.byId[id].name)} is coloured by its ${esc(word)}.${R.groups.length > 1 ? ' In the distribution, lines show the groups.' : ''}${zeros ? ` Instances with a ${esc(word)} of zero are excluded from the distribution.` : ''} Instances at the 5th, 25th, 50th, 75th and 95th percentiles are labelled a–e.`);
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
  const cw = Math.min(230, (W - (N - 1) * 8) / N), GH = Math.max(110, Math.min(200, cw)), sy = 44, rowH = 12;
  const sh = R.groups.length * rowH + 30, gy = sy + sh + 26, H2 = gy + GH + 42;
  const fig = new Figure(host, { width: W, height: H2, number, title: pretty(structure) });
  // Top: a dot per object, a row per group, the drawn ones lettered (all are drawn when there are eight or fewer).
  const st = strip({ x: 90, y: sy, w: W - 100, h: sh }, { values: units.map(u => ({ v: u.v, g: u.g, me: u.id === id })), groups: R.groups.length, rowH, names: R.groups, label: unitLabel(R, mcol, word) });
  let ink = `<text class="ptitle" x="0" y="11">${esc(pretty(word))} of the ${esc(prose(structure))} per ${esc(R.noun)}</text>` + st.svg;
  // Up to four groups the strip leaves its rows unnamed; then they are named here.
  if (R.groups.length <= 4) R.groups.forEach((g, i) => { ink += `<text class="sub" x="84" y="${sy + 7 + i * rowH}" text-anchor="end">${esc(fitName(g, 80, 4.6))}</text>`; });
  // Letters too close to the one before step up a line, so none run together.
  if (lettered) { let prev = -Infinity, up = 0; picks.forEach((u, i) => { const x = st.x(u.v); up = x - prev < 9 ? (up + 1) % 2 : 0; prev = x;
    ink += `<text class="lab" x="${x}" y="${sy - 4 - up * 10}" text-anchor="middle" style="font-size:9px">${'abcdefgh'[i]}</text>`; }); }
  // Bottom: each drawn object's structure whole, at one scale, in the shade of its value.
  const ps = await inParallel(picks, 4, u => u.id === id ? shapesOf(R, u.id, { structures: [structure] }) : coarseShapesOf(R, u.id, { structures: [structure], budget: 60000 }));
  const x0 = (W - (N * cw + (N - 1) * 8)) / 2;
  const views = ps.map(s => pointsOf(s[structure] || NONE).length ? viewOf({ x: s[structure] }, 'x', cw / GH, { dims: R.dims, margin: 1.08 }) : null);
  const span = Math.max(...views.filter(Boolean).map(v => v.span));
  ps.forEach((s, i) => {
    if (!views[i]) return;
    const r = { x: x0 + i * (cw + 8), y: gy, w: cw, h: GH };
    const p = fig.panel3d(r, { view: { ...views[i], span }, bar: i === 0 });
    drawShapes(p, s, { mask: null, colours: { [structure]: ramp(t(picks[i].v)) }, dims: R.dims, order: R.order });
    const name = R.byId[picks[i].id].name, mk = GROUP_MARK[picks[i].g % GROUP_MARK.length];
    ink += (lettered ? `<text class="lab" x="${r.x + 2}" y="${r.y + 9}">${'abcdefgh'[i]}</text>` : '')
      + `<circle cx="${r.x + 4}" cy="${r.y + GH + 12}" r="2.6" fill="${mk.fill}" stroke="${mk.stroke}" stroke-width=".8"/>`
      + nameLines(name, r.x + 10, r.y + GH + 15, cw - 12, picks[i].id === id ? 'style="font-weight:600;fill:#1d232b"' : '');
  });
  ink += `<text class="ptitle" x="0" y="${gy - 10}">${lettered ? `Selected ${esc(R.noun)}s` : `All ${esc(R.noun)}s`}, same scale, sorted by value</text>`;
  fig.ink(ink);
  await fig.drawAll();
  fig.setCaption(`<b>${esc(number)} | ${esc(pretty(structure))}: metrics per ${esc(R.noun)}.</b> ${units.some(u => u.id === id) ? `${esc(R.byId[id].name)} is circled.` : `${esc(R.byId[id].name)} holds no ${esc(prose(structure))}.`}${lettered ? ` Eight ${esc(R.noun)}s evenly spaced along the distribution are shown.` : ''}`);
  return fig;
}

/** An object's name under its drawing: on one line if it fits, otherwise its last two words ("cell 685") on a second line. */
function nameLines(name, x, y, w, style) {
  const words = String(name).split(' ');
  const lines = name.length * 4.6 <= w || words.length < 3 ? [name] : [words.slice(0, -2).join(' '), words.slice(-2).join(' ')];
  return lines.map((t, k) => `<text class="sub" x="${x}" y="${y + k * 11}" ${style}>${esc(fitName(t, w, 4.6))}</text>`).join('');
}

/** A measurement's name with its unit: cubed for a volume, squared for an area, none for a ratio or a count. */
export function unitLabel(R, col, word) {
  return withUnit(word, col, R.unit);
}
