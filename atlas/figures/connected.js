// Within reach of a structure: of the instances of one structure, those that lie within a chosen distance of another, per object
// and compared between groups.
//   left   the whole drawn object, its outline and the instances beyond the distance see-through: its instances within the distance in their colour, the others pale, the target in its own
//   a      the share (or number) of instances within each distance: per group, the median over its units and their middle half
//   b      the same at the chosen distance, one value per unit by group, with the two-sided Mann–Whitney U test between two groups
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { scale, niceRange, axis, strip, stripWords, chip, groupKey, groupKeyLines, GROUP_MARK } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { q, query, capNote, capLabel } from '../kit/data.js';
import { mannWhitney, pText, quantile } from '../kit/stats.js';
import { INK, MUTED, pretty, prose, fmt, textHue } from '../kit/style.js';

const W = 720, LW = 270, STEPS = 60, PALE = '#a9a49b';
// Taller with more groups: b takes a row each, and the group key may take more than one line.
const keyLines = R => R.groups.length > 1 ? groupKeyLines(R.groups, W - 8 - LW - 14) : 1;
const heightOf = R => 400 + Math.max(0, R.groups.length - 2) * 14 + 11 * (keyLines(R) - 1);

const pairsOf = R => (R.targets || []).filter(p => p.t !== p.s && R.manyInstances(p.s));
export function canShowConnected(R) { return R.has('distance_target') && pairsOf(R).length > 0; }

export async function connected(host, R, { id, number, colours }) {
  const pairs = pairsOf(R);
  if (!pairs.length) return null;
  // By default the pair that lies closest, by the median over the objects of their median distance: the one where proximity has something to show.
  // A pair at distance 0 in most objects is one structure inside or against the other (an axon in its fibre): it has nothing to show and goes last.
  // Within two voxel edges counts as at distance 0: the structures share their boundary.
  const o0 = R.objects[0] || {}, edge = 2 * Math.max(0, ...[o0.pixel_size_x, o0.pixel_size_y, o0.pixel_size_z].filter(Number.isFinite));
  const near = ({ s, t }) => { const m = R.metrics.find(x => x.key === `dist:${s}:${t}`); const v = m ? Object.values(m.values).sort((a, b) => a - b) : [];
    const mid = v.length ? v[Math.floor(v.length / 2)] : Infinity; return mid > edge ? mid : Infinity; };
  const best = pairs.slice().sort((a, b) => (near(a) - near(b)) || 0)[0];
  const sources = [...new Set([best.s, ...pairs.map(p => p.s)])];
  const targetsOf = x => { const ts = pairs.filter(p => p.s === x).map(p => p.t); return x === best.s ? [best.t, ...ts.filter(y => y !== best.t)] : ts; };
  let s = sources.includes(chosen('connected', 'of')) ? chosen('connected', 'of') : sources[0];
  let t = targetsOf(s).includes(chosen('connected', 'to')) ? chosen('connected', 'to') : targetsOf(s)[0];
  let as = chosen('connected', 'as') === 'number' ? 'number' : 'share';
  const wrap = document.createElement('div');
  host.appendChild(wrap);

  const draw = async () => {
    wrap.innerHTML = '';
    const data = await load(R, s, t);
    // The figure opens at the touching distance, one voxel, when the report gives the voxel size.
    // Where fewer than 2% of the instances touch the target, it opens instead at the median distance of all of them.
    const touchAt = data.voxel ? data.voxel * 1.001 : data.top / 5;
    const pooled = Object.values(data.by).flat().sort((a, b) => a - b);
    const atTouch = !pooled.length || countUpTo(pooled, touchAt) / pooled.length >= .02;
    const opening = atTouch ? touchAt : Math.min(data.top, quantile(pooled.filter(Number.isFinite), .5) || touchAt);
    let within = Math.min(data.top, +chosen('connected', 'within', 0) || opening);
    const shapes = await shapesOf(R, id, { structures: [R.mask, s, t].filter(Boolean) });
    const fig = new Figure(wrap, { width: W, height: heightOf(R), number, title: 'Instance proximity to structures' });
    const redraw = () => paint(fig, R, { s, t, data, within, as, shapes, colours, id, number, atTouch });
    const sel = (options, value, onPick) => {
      const e = document.createElement('select');
      e.innerHTML = options.map(([v, n]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(n)}</option>`).join('');
      e.onchange = () => onPick(e.value);
      return e;
    };
    fig.controls.append(
      sel(sources.map(x => [x, pretty(x)]), s, v => { s = v; t = targetsOf(s).includes(t) ? t : targetsOf(s)[0];
        choose('connected', 'of', s, sources[0]); choose('connected', 'to', t, targetsOf(s)[0]); choose('connected', 'within', null); draw(); }),
      ' to ',
      sel(targetsOf(s).map(x => [x, prose(x)]), t, v => { t = v; choose('connected', 'to', t, targetsOf(s)[0]); choose('connected', 'within', null); draw(); }));
    const range = document.createElement('input'), out = document.createElement('span');
    Object.assign(range, { type: 'range', min: 0, max: data.top, step: data.top / 200, value: within });
    range.style.width = '110px';
    out.textContent = `${fmt(within)} ${R.unit}`;
    let timer;
    range.oninput = () => {
      within = +range.value; out.textContent = `${fmt(within)} ${R.unit}`; choose('connected', 'within', within.toPrecision(3));
      clearTimeout(timer); timer = setTimeout(redraw, 60);
    };
    // Touching: two voxels that share a face have centres one voxel side apart, so an instance touching the target lies at most the
    // longest side of a voxel from it. The button sets the slider there, a hair above, so a distance of exactly one side counts.
    const touch = document.createElement('button');
    touch.textContent = 'touching';
    if (data.voxel && data.voxel <= data.top) {
      touch.title = `Sets the distance to the longest side of one voxel, ${fmt(data.voxel)} ${R.unit}: an instance that shares a voxel face with the target lies this far from it.`;
      touch.onclick = () => { range.value = data.voxel * 1.001; range.oninput(); };
    } else touch.disabled = true;
    fig.controls.append(' within ', range, out, ' ', touch, ' as ',
      sel([['share', 'share'], ['number', 'number']], as, v => { as = v; choose('connected', 'as', as === 'number' ? 'number' : null); redraw(); }));
    redraw();
  };
  await draw();
}

/** Every instance's distance to the target, sorted per object, so the number within any distance is a search. */
async function load(R, s, t) {
  const rows = await query(`SELECT object_id AS o, distance_label AS l, distance AS d FROM ${R.src}
    WHERE row_type = 'distance' AND distance_entity = ${q(s)} AND distance_target = ${q(t)} AND isfinite(distance)`);
  const by = {}, labels = {};
  // An instance at the run's reach lies at least that far: it is never within reach, whatever the slider says.
  const cap = R.reach ?? Infinity;
  for (const r of rows) { const d = r.d >= cap ? Infinity : r.d; (by[r.o] ??= []).push(d); (labels[r.o] ??= new Map()).set(Number(r.l), d); }
  for (const v of Object.values(by)) v.sort((a, b) => a - b);
  const all = rows.map(r => r.d).filter(d => d < cap).sort((a, b) => a - b);
  // The slider runs to where nearly every instance has been passed, and no further than the run measured.
  const p99 = all[Math.floor(.99 * (all.length - 1))] || 1;
  // The longest side of a voxel, the median over the objects: the distance at which an instance touches the target.
  const vox = R.has('pixel_size_x') ? await query(`SELECT median(greatest(pixel_size_x, pixel_size_y, ${R.dims === 3 && R.has('pixel_size_z') ? 'coalesce(pixel_size_z, 0)' : '0'})) AS v
    FROM ${R.src} WHERE row_type = 'object'`) : [];
  return { by, labels, top: Math.min(cap, p99 * 1.05), voxel: vox[0]?.v || null };
}

const countUpTo = (v, d) => { let lo = 0, hi = v.length; while (lo < hi) { const m = (lo + hi) >> 1; if (v[m] <= d) lo = m + 1; else hi = m; } return lo; };

function paint(fig, R, { s, t, data, within, as, shapes, colours, id, number, atTouch = true }) {
  const groups = R.groups.length > 1 ? R.groups : [R.groups[0]];
  const noun = R.by === 'file' ? 'file' : R.noun;
  // A unit's instances pooled: an object's own, or a file's from all its objects.
  const units = R.units().map(u => ({ ...u, d: u.objects.flatMap(o => data.by[o] || []).sort((a, b) => a - b), g: Math.max(0, groups.indexOf(u.group)) }))
    .filter(u => u.d.length);
  const value = (v, d) => as === 'number' ? countUpTo(v, d) : 100 * countUpTo(v, d) / v.length;

  // Left: the drawn object, its instances within the distance in colour.
  const near = data.labels[id] || new Map(), split = {};
  for (const [k, v] of Object.entries(shapes)) if (k !== s) split[k] = v;
  const part = k => split[k] ??= { name: k, meshes: [], ellipsoids: [], tubes: [], outlines: [] };
  part('within'); part('beyond');
  for (const kind of ['meshes', 'ellipsoids', 'tubes', 'outlines']) for (const it of shapes[s]?.[kind] || []) {
    const d = near.get(Number(it.label));
    part(d != null && d <= within ? 'within' : 'beyond')[kind].push(it);
  }
  const cols = { ...colours, within: colours[s], beyond: PALE };
  const H = heightOf(R), panelH = H - 24, KL = 11 * (keyLines(R) - 1);
  if (!fig.p) {
    const v = viewOf(shapes, R.mask, LW / panelH, { dims: R.dims, margin: 1.03 });
    fig.p = fig.panel3d({ x: 0, y: 20, w: LW, h: panelH }, { view: v, cut: false });
    fig.p.lights = fig.p.scene.children.slice();
  }
  const p = fig.p;
  p.scene.children.slice().forEach(c => { if (!p.lights.includes(c)) p.scene.remove(c); });
  const turned = p.turned; p.setTurned(false); p.outside = []; p.mats = [];
  drawShapes(p, split, { mask: R.mask, colours: cols, dims: R.dims, order: R.order, whole: ['within', 'beyond'], style: n => n === R.mask ? { opacity: .12 } : n === 'beyond' ? { opacity: .2 } : {} });

  // The key, over the drawing.
  const lab = `${pretty(s)} within`;
  let ink = chip(0, 12, colours[s], lab), kx = 16 + lab.length * 5.4;
  ink += `<rect x="${kx}" y="5" width="7" height="7" rx="1.5" fill="${PALE}"/><text class="sub" x="${kx + 10}" y="11">beyond</text>`;
  ink += chip(kx + 52, 12, colours[t], pretty(t));

  // a: within each distance, per group, the median over its units and their middle half.
  const x0 = LW + 44, x1 = W - 8;
  if (R.groups.length > 1) ink += groupKey(x0 - 30, 26, R.groups, { width: x1 - x0 + 30, down: true });
  const ay = 50 + KL, ah = 150;
  const xs = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS * data.top);
  const curves = groups.map((_, k) => {
    const mine = units.filter(u => u.g === k);
    return xs.map(d => { const v = mine.map(u => value(u.d, d)).sort((a, b) => a - b);
      return v.length ? [quantile(v, .25), quantile(v, .5), quantile(v, .75)] : null; });
  });
  // The axis runs to the highest upper quartile, rounded up; a share never past 100%.
  const top = Math.max(...curves.flat().filter(Boolean).map(c => c[2]), 0);
  const ymax = as === 'number' ? Math.max(1, niceRange(0, top || 1).hi) : Math.min(100, niceRange(0, Math.max(top, 1)).hi);
  const X = scale(0, data.top, x0 + 4, x1), Y = scale(0, ymax, ay + ah, ay);
  const word = as === 'number' ? 'Number' : 'Share';
  ink += `<text class="pletter" x="${x0 - 30}" y="${ay - 12}">a</text><text class="ptitle" x="${x0 - 18}" y="${ay - 12}">${word} of ${esc(prose(s))} within distance of the ${esc(prose(t))}</text>`;
  curves.forEach((c, k) => {
    const m = GROUP_MARK[k % GROUP_MARK.length], pts = f => xs.map((d, i) => c[i] && `${X(d).toFixed(1)},${Y(c[i][f]).toFixed(1)}`).filter(Boolean);
    const band = pts(2).concat(pts(0).reverse());
    // Past four groups the bands would cover each other: the medians alone.
    if (band.length && groups.length <= 4) ink += `<path d="M${band.join('L')}Z" fill="${colours[s]}" fill-opacity="${groups.length > 1 ? .12 : .25}"/>`;
    ink += `<path d="M${pts(1).join('L')}" fill="none" stroke="${m.line}" stroke-width="1.3" stroke-dasharray="${m.dash}"/>`;
  });
  ink += `<line x1="${X(within)}" x2="${X(within)}" y1="${ay - 2}" y2="${ay + ah}" stroke="${colours[s]}" stroke-width="1.5"/>`
    + `<text class="tick" x="${(X(within) + (X(within) > (x0 + x1) / 2 ? -4 : 4)).toFixed(1)}" y="${ay + 8}" text-anchor="${X(within) > (x0 + x1) / 2 ? 'end' : 'start'}" style="fill:${textHue(colours[s])}">set distance, ${esc(fmt(within))} ${esc(R.unit)}</text>`;
  ink += axis(X, null, `distance from ${prose(s)} to ${prose(t)} (${R.unit}${capLabel(R)})`, { y: ay + ah + 2, ticks: 4 });
  // The y axis, with its ticks and what it counts.
  ink += `<line x1="${x0}" x2="${x0}" y1="${ay}" y2="${ay + ah}" stroke="${MUTED}" stroke-width=".6"/>`;
  for (const v of [0, ymax / 2, ymax]) ink += `<line x1="${x0 - 3}" x2="${x0}" y1="${Y(v)}" y2="${Y(v)}" stroke="${MUTED}" stroke-width=".6"/>`
    + `<text class="tick" x="${x0 - 5}" y="${Y(v) + 3}" text-anchor="end">${fmt(v)}</text>`;
  ink += `<text class="tick" transform="translate(${x0 - 26},${ay + ah / 2}) rotate(-90)" text-anchor="middle">${as === 'number' ? `instances per ${esc(noun)}` : '% of instances'}</text>`;

  // b: at the set distance, one value per unit, and the test between two groups.
  const by0 = ay + ah + 62, rowH = 14;
  ink += `<text class="pletter" x="${x0 - 30}" y="${by0 - 12}">b</text><text class="ptitle" x="${x0 - 18}" y="${by0 - 12}">${word} within ${esc(fmt(within))} ${esc(R.unit)} per ${esc(noun)}</text>`;
  const vals = units.map(u => ({ v: value(u.d, within), g: u.g, me: u.objects.includes(id) }));
  ink += strip({ x: x0, y: by0, w: x1 - x0, h: groups.length * rowH }, { values: vals, groups: groups.length, rowH, colour: colours[s], names: R.groups,
    lo: 0, hi: as === 'number' ? undefined : 100, label: as === 'number' ? `instances per ${noun}` : '% of instances' }).svg;
  if (R.groups.length === 2) {
    const pt = pText(mannWhitney(vals.filter(d => d.g === 0).map(d => d.v), vals.filter(d => d.g === 1).map(d => d.v)));
    if (pt) ink += `<text class="tick" x="${x1}" y="${by0 - 12}" text-anchor="end">${esc(pt.replace(/^[*ns]+ · /, ""))}</text>`;
  }
  fig.layers.static = ink;
  fig.paint();
  if (turned) p.setTurned(true);
  p.draw();

  const S = esc(prose(s)), T = esc(prose(t)), N = esc(noun);
  const V = R.dims === 2 ? 'pixel' : 'voxel';
  fig.setCaption(`<b>${esc(number)} | Proximity of the ${esc(prose(s))} to the ${T}.</b> An instance counts as within distance when its closest ${V} lies at most the set distance from the ${T}. ${atTouch ? `The initial distance is the longest ${V} edge, at which two ${V}s share ${R.dims === 2 ? 'an edge' : 'a face'}, so the figure opens with the instances in contact with the ${T}.` : `Fewer than 2% of the ${esc(prose(s))} touch the ${T}, so the figure opens at the median distance of all of them; “touching” sets the distance to the longest ${V} edge.`} <b>a</b>, Median over the ${esc(R.noun)}s of each group${groups.length <= 4 ? ', with the interquartile range shaded' : ''}. <b>b</b>, The value at the set distance, one per ${esc(R.noun)}${R.groups.length === 2 ? '; two-sided Mann–Whitney U test' : ''}.` + capNote(R));
}
