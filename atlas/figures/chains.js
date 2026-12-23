// Contact networks: instances of one structure that chain together, each touching the next within a gap the reader sets.
//   left   the drawn object, cut open: every contact within the gap as a line between the two centres, and each instance
//          shaded by the size of its network, alone pale
//   a      the share of the instances in the largest network at each gap: per group, the median over its units and their middle half
//   b      at the set gap, how the instances divide into networks by size: per group, the mean over its units, and the drawn object
import * as THREE from 'three';
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { scale, axis, chip, groupKey, groupKeyLines, GROUP_MARK } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { q, query } from '../kit/data.js';
import { quantile } from '../kit/stats.js';
import { shade } from '../kit/values.js';
import { INK, MUTED, pretty, prose, fmt, textHue, fitName, inkOn } from '../kit/style.js';

const W = 720, LW = 270, STEPS = 80, PALE = '#a9a49b';
// Taller with more groups: b takes a row each, and the group key may take more than one line.
const keyLines = R => R.groups.length > 1 ? groupKeyLines(R.groups, W - 8 - LW - 14) : 1;
const heightOf = R => 380 + Math.max(0, R.groups.length - 2) * 18 + 11 * (keyLines(R) - 1);
// Group sizes, from alone to large; the bars in b and the shading in 3D share them.
const BINS = [{ lo: 1, hi: 1, name: 'alone' }, { lo: 2, hi: 2, name: '2' }, { lo: 3, hi: 5, name: '3–5' }, { lo: 6, hi: 20, name: '6–20' }, { lo: 21, hi: Infinity, name: 'more than 20' }];
const binOf = n => BINS.findIndex(b => n >= b.lo && n <= b.hi);
// An instance alone is grey; the network sizes from 2 up take even steps of plasma, the scale of every metric in the atlas.
const binColour = i => i === 0 ? PALE : shade(i - 1, BINS.length - 1);

export function canShowChains(R) { return R.has('contact_gap') && R.has('contact_label_a') && R.has('instance_entity'); }

export async function chains(host, R, { id, number, colours }) {
  const withContacts = (await query(`SELECT contact_entity AS s, count(*) AS n FROM ${R.src} WHERE row_type = 'contact' GROUP BY 1 ORDER BY 2 DESC`))
    .map(r => r.s).filter(x => R.manyInstances(x));
  if (!withContacts.length) return null;
  let s = withContacts.includes(chosen('chains', 'of')) ? chosen('chains', 'of') : withContacts[0];
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  const draw = async () => {
    wrap.innerHTML = '';
    const data = await load(R, s, id);
    const fig = new Figure(wrap, { width: W, height: heightOf(R), number, title: 'Contact networks' });
    let gap = Math.min(data.top, +chosen('chains', 'gap', 0) || data.voxel * 1.001 || data.top / 4);
    const shapes = await shapesOf(R, id, { structures: [R.mask, s].filter(Boolean) });
    const redraw = () => paint(fig, R, { s, id, colours, data, gap, shapes, number });
    if (withContacts.length > 1) {
      const sel = document.createElement('select');
      sel.innerHTML = withContacts.map(x => `<option value="${esc(x)}" ${x === s ? 'selected' : ''}>${esc(pretty(x))}</option>`).join('');
      sel.onchange = () => { s = sel.value; choose('chains', 'of', s, withContacts[0]); choose('chains', 'gap', null); draw(); };
      fig.controls.append(sel);
    }
    const range = document.createElement('input'), out = document.createElement('span');
    Object.assign(range, { type: 'range', min: 0, max: data.top, step: data.top / 200, value: gap });
    range.style.width = '120px';
    out.textContent = `${fmt(gap)} ${R.unit}`;
    let t;
    range.oninput = () => { gap = +range.value; choose('chains', 'gap', gap.toPrecision(3)); out.textContent = `${fmt(gap)} ${R.unit}`; clearTimeout(t); t = setTimeout(redraw, 60); };
    // Touching: the gap runs between voxel centres, so two instances that share a voxel face are one side apart, and the longest
    // side covers a shared face in every direction. The button sets the slider there, a hair above, so exactly one side counts.
    const touch = document.createElement('button');
    touch.textContent = 'touching';
    if (data.voxel && data.voxel <= data.top) {
      touch.title = `Sets the gap to the longest side of one voxel, ${fmt(data.voxel)} ${R.unit}: two instances that share a voxel face are this far apart.`;
      touch.onclick = () => { range.value = data.voxel * 1.001; range.oninput(); };
    } else touch.disabled = true;
    // The contacts as lines between centres: off unless asked for, since in a dense cell they hide the instances.
    const lines = document.createElement('label'), box = document.createElement('input');
    box.type = 'checkbox'; box.checked = chosen('chains', 'lines', '0') === '1';
    box.onchange = () => { choose('chains', 'lines', box.checked ? '1' : null); redraw(); };
    lines.append(box, ' contacts as lines');
    fig.controls.append(' within ', range, out, ' ', touch, ' ', lines);
    redraw();
  };
  await draw();
}

/** Every contact of one structure by object, sorted by gap; the drawn object's centres; and the longest side of a voxel. */
async function load(R, s, id) {
  const c = await query(`SELECT object_id AS o, contact_label_a AS a, contact_label_b AS b, contact_gap AS g FROM ${R.src}
    WHERE row_type = 'contact' AND contact_entity = ${q(s)} AND isfinite(contact_gap) ORDER BY contact_gap`);
  const inst = await query(`SELECT object_id AS o, instance_label AS l FROM ${R.src} WHERE row_type = 'instance' AND instance_entity = ${q(s)}`);
  const by = {};
  for (const r of inst) (by[r.o] ??= { labels: [], edges: [] }).labels.push(Number(r.l));
  for (const r of c) by[r.o]?.edges.push({ a: Number(r.a), b: Number(r.b), g: r.g });
  const top = c.length ? c.at(-1).g : 1;
  const cols = ['instance_centroid_x', 'instance_centroid_y', 'instance_centroid_z'].filter(k => R.has(k));
  const cen = cols.length >= 2 ? await query(`SELECT instance_label AS l, ${cols.map(k => `"${k}" AS ${k.at(-1)}`).join(', ')} FROM ${R.src}
    WHERE row_type = 'instance' AND instance_entity = ${q(s)} AND object_id = ${q(id)}`) : [];
  const centres = new Map(cen.map(r => [Number(r.l), [r.x, r.y, R.dims === 3 ? r.z ?? 0 : 0]]));
  const vox = R.has('pixel_size_x') ? await query(`SELECT median(greatest(pixel_size_x, pixel_size_y, ${R.dims === 3 && R.has('pixel_size_z') ? 'coalesce(pixel_size_z, 0)' : '0'})) AS v
    FROM ${R.src} WHERE row_type = 'object'`) : [];
  // Per object, the largest network at every step of the gap, by joining the contacts in order of their gap.
  const xs = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS * top);
  for (const obj of Object.values(by)) {
    const parent = new Map(obj.labels.map(l => [l, l])), size = new Map(obj.labels.map(l => [l, 1]));
    const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    let largest = obj.labels.length ? 1 : 0, k = 0;
    obj.largest = xs.map(x => {
      for (; k < obj.edges.length && obj.edges[k].g <= x; k++) {
        const e = obj.edges[k];
        if (!parent.has(e.a) || !parent.has(e.b)) continue;
        let ra = find(e.a), rb = find(e.b);
        if (ra === rb) continue;
        if (size.get(ra) < size.get(rb)) [ra, rb] = [rb, ra];
        parent.set(rb, ra); size.set(ra, size.get(ra) + size.get(rb)); largest = Math.max(largest, size.get(ra));
      }
      return largest;
    });
  }
  return { by, xs, top, centres, voxel: vox[0]?.v || null };
}

/** The network size of every instance of one object at a gap. */
function sizesAt(obj, gap) {
  const parent = new Map(obj.labels.map(l => [l, l]));
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (const e of obj.edges) { if (e.g > gap) break; if (parent.has(e.a) && parent.has(e.b)) { const ra = find(e.a), rb = find(e.b); if (ra !== rb) parent.set(ra, rb); } }
  const n = new Map();
  for (const l of obj.labels) { const r = find(l); n.set(r, (n.get(r) || 0) + 1); }
  return new Map(obj.labels.map(l => [l, n.get(find(l))]));
}

function paint(fig, R, { s, id, colours, data, gap, shapes, number }) {
  const groups = R.groups.length > 1 ? R.groups : [R.groups[0]];
  const noun = R.by === 'file' ? 'file' : R.noun, hue = colours[s];
  const units = R.units().map(u => ({ ...u, objs: u.objects.map(o => data.by[o]).filter(Boolean), g: Math.max(0, groups.indexOf(u.group)) }))
    .filter(u => u.objs.some(o => o.labels.length));

  // Left: the drawn object, each instance shaded by the size of its network, and its contacts within the gap as lines.
  const mine = data.by[id], size = mine ? sizesAt(mine, gap) : new Map();
  const split = {};
  if (R.mask && shapes[R.mask]) split[R.mask] = shapes[R.mask];
  BINS.forEach((_, i) => { split['b' + i] = { name: 'b' + i, meshes: [], ellipsoids: [], tubes: [], outlines: [] }; });
  for (const kind of ['meshes', 'ellipsoids', 'tubes', 'outlines']) for (const it of shapes[s]?.[kind] || []) split['b' + Math.max(0, binOf(size.get(Number(it.label)) || 1))][kind].push(it);
  const cols = { ...colours, ...Object.fromEntries(BINS.map((_, i) => ['b' + i, binColour(i)])) };
  const H = heightOf(R), panelH = H - 24, KL = 11 * (keyLines(R) - 1);
  if (!fig.p) {
    const v = viewOf(shapes, R.mask, LW / panelH, { dims: R.dims, margin: 1.03 });
    // The whole cell, not a section: a network runs through the cell, and a cut would break it apart.
    fig.p = fig.panel3d({ x: 0, y: 20, w: LW, h: panelH }, { view: v, cut: false });
    fig.p.lights = fig.p.scene.children.slice();
  }
  const p = fig.p;
  p.scene.children.slice().forEach(c => { if (!p.lights.includes(c)) p.scene.remove(c); });
  const turned = p.turned; p.setTurned(false); p.outside = []; p.mats = [];
  drawShapes(p, split, { mask: R.mask, colours: cols, dims: R.dims, order: R.order, whole: BINS.map((_, i) => 'b' + i), style: n => n === R.mask ? { opacity: .12 } : {} });
  const seg = { in: [], out: [] };
  if (chosen('chains', 'lines', '0') === '1') for (const e of mine?.edges || []) {
    if (e.g > gap) break;
    const a = data.centres.get(e.a), b = data.centres.get(e.b);
    if (!a || !b) continue;
    (p.inSection(a) && p.behindCut(a) && p.inSection(b) && p.behindCut(b) ? seg.in : seg.out).push(...a, ...b);
  }
  for (const [k, v] of Object.entries(seg)) if (v.length) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: .5, depthTest: false }));
    l.renderOrder = 10;
    if (k === 'in') p.add(l); else p.addOutside(l);
  }

  // The key, over the drawing: the size classes, and the lines.
  let ink = `<text class="sub" x="0" y="11">${esc(pretty(s))} in a network of</text>`, kx = 10 + (pretty(s).length + 14) * 4.7;
  BINS.forEach((b, i) => { ink += `<rect x="${kx}" y="4" width="8" height="8" rx="1.5" fill="${binColour(i)}"/><text class="sub" x="${kx + 11}" y="11">${esc(b.name === 'alone' ? 'one, alone' : b.name)}</text>`; kx += 20 + (b.name === 'alone' ? 10 : b.name.length) * 4.7; });

  // a: the share of the instances in the largest network, at each gap.
  const x0 = LW + 44, x1 = W - 8;
  if (R.groups.length > 1) ink += groupKey(x0 - 30, 30, R.groups, { width: x1 - x0 + 30, down: true });
  const ay = 76 + KL, ah = 130;
  const shareOf = (u, i) => { const n = u.objs.reduce((a, o) => a + o.labels.length, 0); return 100 * u.objs.reduce((a, o) => a + o.largest[i], 0) / Math.max(1, n); };
  const curves = groups.map((_, k) => { const mineU = units.filter(u => u.g === k);
    return data.xs.map((_, i) => { const v = mineU.map(u => shareOf(u, i)).sort((a, b) => a - b); return v.length ? [quantile(v, .25), quantile(v, .5), quantile(v, .75)] : null; }); });
  const X = scale(0, data.top, x0 + 4, x1), Y = scale(0, 100, ay + ah, ay);
  ink += `<text class="pletter" x="${x0 - 30}" y="${ay - 18}">a</text><text class="ptitle" x="${x0 - 18}" y="${ay - 18}">Share of the ${esc(prose(s))} in the largest network, by contact gap</text>`;
  curves.forEach((c, k) => {
    const m = GROUP_MARK[k % GROUP_MARK.length], pts = f => data.xs.map((d, i) => c[i] && `${X(d).toFixed(1)},${Y(c[i][f]).toFixed(1)}`).filter(Boolean);
    const band = pts(2).concat(pts(0).reverse());
    // Past four groups the bands would cover each other: the medians alone.
    if (band.length && groups.length <= 4) ink += `<path d="M${band.join('L')}Z" fill="${hue}" fill-opacity="${groups.length > 1 ? .12 : .25}"/>`;
    ink += `<path d="M${pts(1).join('L')}" fill="none" stroke="${m.line}" stroke-width="1.3" stroke-dasharray="${m.dash}"/>`;
  });
  const right = X(gap) > (x0 + x1) / 2;
  const atTouch = data.voxel && Math.abs(gap - data.voxel) < data.top / 150;
  ink += `<line x1="${X(gap)}" x2="${X(gap)}" y1="${ay}" y2="${ay + ah}" stroke="${hue}" stroke-width="1.5"/>`
    + `<text class="tick" x="${(X(gap) + (right ? -4 : 4)).toFixed(1)}" y="${ay - 3}" text-anchor="${right ? 'end' : 'start'}" style="fill:${textHue(hue)}">set gap, ${esc(fmt(gap))} ${esc(R.unit)}${atTouch ? ', touching' : ''}</text>`;
  if (data.voxel && data.voxel <= data.top && !atTouch) ink += `<line x1="${X(data.voxel)}" x2="${X(data.voxel)}" y1="${ay + ah - 6}" y2="${ay + ah}" stroke="${INK}" stroke-width="1"/>`
    + `<text class="tick" x="${X(data.voxel) + 3}" y="${ay + ah - 4}">touching</text>`;
  ink += axis(X, null, `gap between two instances (${R.unit})`, { y: ay + ah + 2, ticks: 4 });
  ink += `<line x1="${x0}" x2="${x0}" y1="${ay}" y2="${ay + ah}" stroke="${MUTED}" stroke-width=".6"/>`;
  for (const v of [0, 50, 100]) ink += `<line x1="${x0 - 3}" x2="${x0}" y1="${Y(v)}" y2="${Y(v)}" stroke="${MUTED}" stroke-width=".6"/><text class="tick" x="${x0 - 5}" y="${Y(v) + 3}" text-anchor="end">${v}</text>`;
  ink += `<text class="tick" transform="translate(${x0 - 26},${ay + ah / 2}) rotate(-90)" text-anchor="middle">% of instances</text>`;

  // b: at the set gap, the instances by the size of their network, as one stacked bar per group and one for the drawn object.
  const by0 = ay + ah + 62, rowH = 18, bx = x0 + 74, bw = x1 - bx;
  ink += `<text class="pletter" x="${x0 - 30}" y="${by0 - 14}">b</text><text class="ptitle" x="${x0 - 18}" y="${by0 - 14}">Network size distribution of the ${esc(prose(s))}</text>`;
  const shares = objs => { const c = BINS.map(() => 0); let n = 0;
    for (const o of objs) for (const v of sizesAt(o, gap).values()) { c[binOf(v)]++; n++; }
    return n ? c.map(x => 100 * x / n) : null; };
  const rows = groups.map((g, k) => { const per = units.filter(u => u.g === k).map(u => shares(u.objs)).filter(Boolean);
    return { name: R.groups.length > 1 ? g : `every ${noun}`, mark: R.groups.length > 1 ? k : null, v: per.length ? BINS.map((_, i) => per.reduce((a, x) => a + x[i], 0) / per.length) : null }; });
  if (mine) rows.push({ name: R.byId[id]?.name || 'this one', me: true, v: shares([mine]) });
  rows.forEach((r, j) => {
    const y = by0 + j * rowH + (r.me ? 6 : 0);
    ink += `<text class="${r.me ? 'name' : 'tick'}" x="${bx - 6}" y="${y + 9}" text-anchor="end">${esc(fitName(r.name, r.mark != null ? 84 : 100, 4.6))}</text>`;
    if (r.mark != null) { const m = GROUP_MARK[r.mark % GROUP_MARK.length]; ink += `<circle cx="${x0 - 22}" cy="${y + 6}" r="3" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".9"/>`; }
    if (!r.v) return;
    let x = bx;
    r.v.forEach((v, i) => { const w = v / 100 * bw; if (w > 0) ink += `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="12" fill="${binColour(i)}"/>`;
      if (w > 22) ink += `<text class="tick" x="${(x + w / 2).toFixed(1)}" y="${y + 9}" text-anchor="middle" style="fill:${inkOn(binColour(i))}">${Math.round(v)}</text>`; x += w; });
  });
  const ay2 = by0 + rows.length * rowH + 10;
  ink += axis(scale(0, 100, bx, bx + bw), null, '% of instances', { y: ay2, ticks: 4 });
  fig.layers.static = ink;
  fig.paint();
  if (turned) p.setTurned(true);
  p.draw();

  const S = esc(prose(s)), N = esc(noun), V = R.dims === 2 ? 'pixel' : 'voxel';
  fig.setCaption(`<b>${esc(number)} | Contact networks of the ${S}.</b> Two instances are in contact when the centres of their closest ${V}s are at most the set gap apart; “touching” sets the gap to the longest ${V} edge. A network is a set of instances connected through contacts. In the rendering, each instance of ${esc(R.byId[id]?.name || '')} is coloured by the size of its network; with “contacts as lines”, lines connect instances in contact. <b>a</b>, Median over the ${esc(R.noun)}s of each group${groups.length <= 4 ? ', with the interquartile range shaded' : ''}. <b>b</b>, Mean share of the instances in networks of each size${R.groups.length > 1 ? ', per group,' : ''} and for the drawn ${esc(R.noun)}, at the set gap.`);
}
