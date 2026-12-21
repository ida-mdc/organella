// How it was measured: a schematic of each measurement the report holds, one panel each, drawn as a section through idealised shapes.
// Nothing here is data: the shapes are made up so that what is measured, and against what, can be seen plainly. A panel appears only
// when the report holds its measurement; the shapes take the hue of the structure the measurement is mostly read on.
import { Figure, esc } from '../kit/figure.js';
import { INK, MUTED, PAPER, prose } from '../kit/style.js';

const W = 720, COLS = 4, PW = 168, GAP = (W - COLS * PW) / (COLS - 1), TOP = 26, DH = 136, RH = TOP + DH + 14;
const GREY = '#9aa3ad', CELL = '#eeece6', REF = '#a7a39a';
const f1 = v => v.toFixed(1);

/** A closed, gently irregular shape: its outline, the SVG path through it, whether a point lies inside, and its area. */
function blob(cx, cy, r, { k = [.10, .07, .05], ph = [0, 1.3, 2.1], rot = 0, sx = 1, sy = 1 } = {}) {
  const rad = t => r * (1 + k[0] * Math.sin(3 * t + ph[0]) + k[1] * Math.cos(2 * t + ph[1]) + k[2] * Math.sin(5 * t + ph[2]));
  const at = t => { const q = rad(t), x = q * Math.cos(t) * sx, y = q * Math.sin(t) * sy, c = Math.cos(rot), s = Math.sin(rot);
    return [cx + x * c - y * s, cy + x * s + y * c]; };
  const pts = Array.from({ length: 96 }, (_, i) => at(i / 96 * 2 * Math.PI));
  const d = 'M' + pts.map(p => p.map(f1).join(',')).join('L') + 'Z';
  const inside = (x, y) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  let area = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) area += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]) / 2;
  return { d, pts, inside, area: Math.abs(area), at: t => at(t * 2 * Math.PI) };
}

const line = (a, b, { w = 1.1, c = INK, dash = '' } = {}) =>
  `<line x1="${f1(a[0])}" y1="${f1(a[1])}" x2="${f1(b[0])}" y2="${f1(b[1])}" stroke="${c}" stroke-width="${w}"${dash ? ` stroke-dasharray="${dash}"` : ''} stroke-linecap="round"/>`;
const dot = (p, r = 1.9, c = INK) => `<circle cx="${f1(p[0])}" cy="${f1(p[1])}" r="${r}" fill="${c}"/>`;
const shape = (b, fill, { stroke = null, w = 1 } = {}) => `<path d="${b.d}" fill="${fill}" stroke="${stroke || 'none'}" stroke-width="${w}"/>`;
/** A measuring line with short bars at its ends, as on a technical drawing. */
function measure(a, b, { c = INK, w = 1.1, bar = 3 } = {}) {
  const dx = b[0] - a[0], dy = b[1] - a[1], n = Math.hypot(dx, dy) || 1, px = -dy / n * bar, py = dx / n * bar;
  return line(a, b, { c, w }) + line([a[0] + px, a[1] + py], [a[0] - px, a[1] - py], { c, w }) + line([b[0] + px, b[1] + py], [b[0] - px, b[1] - py], { c, w });
}
/** A label at (x, y) with an optional second line, and a leader from it to a point. */
function label(x, y, t, sub = '', { anchor = 'start', to = null } = {}) {
  let s = '';
  if (to) {
    const ly = to[1] < y - 6 ? y - 9 : y + (sub ? 12 : 3);
    const w = Math.max(t.length * 5.4, sub.length * 4.4), left = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
    const lx = Math.max(left, Math.min(left + w, to[0]));
    s += line([lx, ly], to, { w: .6 }) + dot(to, 1.3);
  }
  for (const cls of ['halo', '']) {
    s += `<text class="lab ${cls}" x="${x}" y="${y}" text-anchor="${anchor}">${esc(t)}</text>`;
    if (sub) s += `<text class="sub ${cls}" x="${x}" y="${y + 10}" text-anchor="${anchor}">${esc(sub)}</text>`;
  }
  return s;
}
const darker = (hex, k = .72) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');
const lighter = (hex, k = .55) => '#' + [1, 3, 5].map(i => { const v = parseInt(hex.slice(i, i + 2), 16); return Math.round(v + (255 - v) * k).toString(16).padStart(2, '0'); }).join('');

/** A thick tube along a polyline; its centre line is drawn on top separately. */
const tube = (pts, hue, width = 13) =>
  `<path d="M${pts.map(p => p.map(f1).join(',')).join('L')}" fill="none" stroke="${lighter(hue, .45)}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const polyline = (pts, { c = INK, w = 1.2, dash = '' } = {}) =>
  `<path d="M${pts.map(p => p.map(f1).join(',')).join('L')}" fill="none" stroke="${c}" stroke-width="${w}"${dash ? ` stroke-dasharray="${dash}"` : ''} stroke-linecap="round" stroke-linejoin="round"/>`;
const curve = (f, n = 40) => Array.from({ length: n + 1 }, (_, i) => f(i / n));
const nearest = (pts, p) => pts.reduce((m, q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < Math.hypot(m[0] - p[0], m[1] - p[1]) ? q : m);
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

export async function measured(host, R, { number = 'Figure 2', colours }) {
  const dims = R.dims, size = dims === 2 ? 'instance_area' : 'instance_volume';
  const round = dims === 2 ? 'instance_circularity' : 'instance_sphericity';
  const labelled = R.instanceStructures.map(x => x.s).filter(s => s !== R.mask);
  const hasM = (s, m) => R.metrics.some(x => x.key === `inst:${s}:${m}`);
  const skelS = labelled.find(s => hasM(s, 'instance_length'));
  const shapeS = labelled.find(s => hasM(s, round) && s !== skelS) || labelled.find(s => hasM(s, round)) || labelled[0];
  const pairs = R.targets.filter(t => t.s !== R.mask && t.t !== R.mask && labelled.includes(t.s) && t.s !== t.t);
  const dpair = pairs.find(t => t.s === shapeS) || pairs[0];
  const hue = n => colours[n] || '#b5a33a';
  const A = hue(shapeS), T = dpair ? hue(dpair.t) : '#8e7cc3', S = skelS ? hue(skelS) : A;
  const vol = dims === 2 ? 'area' : 'volume', surf = dims === 2 ? 'perimeter' : 'surface area', vox = dims === 2 ? 'pixel' : 'voxel';
  const noun = R.noun, solid = dims === 2 ? 'circle' : 'sphere';
  const P = [];   // { title, draw(x, y, w, h) -> svg, text }

  // Size: the voxels inside an instance counted, and the boundary they make.
  if (shapeS && hasM(shapeS, size)) P.push({ title: dims === 2 ? 'Area and perimeter' : 'Volume and surface area', draw(x, y, w, h) {
    const b = blob(x + w * .42, y + h * .54, 44), s = 7.2;
    let cells = '';
    for (let gx = x + 2; gx < x + w; gx += s) for (let gy = y + 2; gy < y + h; gy += s)
      if (b.inside(gx + s / 2, gy + s / 2)) cells += `<rect x="${f1(gx + .5)}" y="${f1(gy + .5)}" width="${f1(s - 1)}" height="${f1(s - 1)}" fill="${lighter(A, .35)}"/>`;
    return cells + shape(b, 'none', { stroke: darker(A), w: 1.8 })
      + label(x + w - 2, y + 4, vol, `${vox}s inside, counted`, { anchor: 'end', to: [x + w * .42 + 6, y + h * .5] })
      + label(x + w - 2, y + h - 10, surf, 'along the boundary', { anchor: 'end', to: b.at(.08) });
  }, text: `${dims === 2 ? 'Area' : 'Volume'}: the ${vox}s of an instance counted, times the size of one ${vox}. ${dims === 2 ? 'Perimeter' : 'Surface area'}: estimated along the instance's boundary.` });

  // Roundness: the boundary against that of the sphere holding the same volume.
  if (shapeS && hasM(shapeS, round)) P.push({ title: dims === 2 ? 'Circularity' : 'Sphericity', draw(x, y, w, h) {
    const cx = x + w * .42, cy = y + h * .54, b = blob(cx, cy, 44), r = Math.sqrt(b.area / Math.PI);
    return shape(b, lighter(A, .35), { stroke: darker(A), w: 1.8 })
      + `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r)}" fill="none" stroke="${INK}" stroke-width="1.1" stroke-dasharray="3 2.5"/>`
      + label(x + w - 2, y + 4, solid, `of the same ${vol}`, { anchor: 'end', to: [cx + r * Math.cos(-.75), cy + r * Math.sin(-.75)] })
      + label(x + w - 2, y + h - 10, surf, 'of the instance', { anchor: 'end', to: b.at(.08) });
  }, text: `${dims === 2 ? 'Circularity' : 'Sphericity'}: the ${surf} of a ${solid} of the same ${vol} (dashed) divided by the instance's own; 1 for a ${solid}, lower the less round.` });

  // Aspect ratio: the longest principal axis against the shortest.
  if (shapeS && hasM(shapeS, 'instance_aspect_ratio_major_minor')) P.push({ title: 'Aspect ratio', draw(x, y, w, h) {
    const cx = x + w * .46, cy = y + h * .56, a = 58, bb = 27, rot = -.35, c = Math.cos(rot), s = Math.sin(rot);
    const b = blob(cx, cy, 1, { k: [.04, .03, .02], sx: a, sy: bb, rot });
    const L0 = [cx - a * c, cy - a * s], L1 = [cx + a * c, cy + a * s], S0 = [cx + bb * s, cy - bb * c], S1 = [cx - bb * s, cy + bb * c];
    return shape(b, lighter(A, .35), { stroke: darker(A), w: 1.8 }) + measure(L0, L1) + measure(S0, S1, { c: MUTED })
      + label(x + w - 2, y + 4, 'longest axis', '', { anchor: 'end', to: [cx + a * .75 * c, cy + a * .75 * s] })
      + label(x + 2, y + h - 2, 'shortest axis', '', { to: [cx - bb * .6 * s, cy + bb * .6 * c] });
  }, text: 'Aspect ratio: the longest principal axis of an instance divided by its shortest; 1 for a sphere, higher the more elongated or flattened.' });

  // Skeleton: the centre line traced through an instance, its length and its branches.
  if (skelS) P.push({ title: 'Skeleton', draw(x, y, w, h) {
    const J = [x + w * .5, y + h * .58];
    const arms = [curve(t => [J[0] - t * 64, J[1] + Math.sin(t * 3) * 8 + t * 10]), curve(t => [J[0] + t * 60, J[1] - t * 36 + Math.sin(t * 4) * 5]),
      curve(t => [J[0] + t * 50, J[1] + t * 30 - Math.sin(t * 3) * 4])];
    let s = arms.map(a => tube(a, S)).join('') + arms.map(a => polyline(a, { c: darker(S, .6), w: 1.5 })).join('');
    s += dot(J, 2.6) + arms.map(a => dot(a[a.length - 1], 2.2)).join('');
    s += arms.map((a, i) => { const m = a[Math.round(a.length * .6)], o = i === 2 ? 12 : -12;
      return `<circle cx="${f1(m[0])}" cy="${f1(m[1] + o)}" r="5.2" fill="${PAPER}" stroke="${INK}" stroke-width=".7"/><text class="tick" x="${f1(m[0])}" y="${f1(m[1] + o + 2.8)}" text-anchor="middle" style="fill:${INK}">${i + 1}</text>`; }).join('');
    return s + label(x + 2, y + 4, 'length', 'along the line, every branch', { to: arms[0][12] })
      + label(x + 2, y + h - 10, 'branches', 'tip to fork, fork to fork', { to: J });
  }, text: `Skeleton: the centre line of each instance${skelS ? ` of ${prose(skelS)}` : ''}, traced through its ${vox}s with the staircase smoothed out. Length: along the line, summed over every branch. Branches: the pieces between tips and forks (numbered).` });

  // Tortuosity: the length along the line against the straight line between its ends.
  if (skelS && hasM(skelS, 'instance_tortuosity')) P.push({ title: 'Tortuosity', draw(x, y, w, h) {
    const pts = curve(t => [x + 14 + t * (w - 30), y + h * .56 + Math.sin(t * Math.PI * 2.4) * 22 - t * 10]);
    const a = pts[0], b = pts[pts.length - 1];
    return tube(pts, S) + polyline(pts, { c: darker(S, .6), w: 1.5 }) + line(a, b, { dash: '3 2.5', w: 1.1 }) + dot(a, 2.2) + dot(b, 2.2)
      + label(x + 2, y + 4, 'length', 'along the line', { to: pts[8] })
      + label(x + w - 2, y + h - 10, 'chord', 'straight, end to end', { anchor: 'end', to: mid(a, b) });
  }, text: 'Tortuosity: the length along the centre line divided by the straight line between its ends, each branch weighted by its length; 1 for a straight line.' });

  // Local tortuosity: the same ratio over a short stretch, slid along the line.
  if (skelS && hasM(skelS, 'instance_tortuosity_local')) P.push({ title: 'Local tortuosity', draw(x, y, w, h) {
    const pts = curve(t => [x + 14 + t * (w - 30), y + h * .56 + Math.sin(t * Math.PI * 2.4) * 22 - t * 10]);
    const n = pts.length, i0 = Math.round(n * .3), i1 = Math.round(n * .52), j0 = Math.round(n * .58), j1 = Math.round(n * .8);
    const win = (i, j, c) => polyline(pts.slice(i, j + 1), { c, w: 3 }) + line(pts[i], pts[j], { dash: '3 2.5', w: 1.1 }) + dot(pts[i], 1.8) + dot(pts[j], 1.8);
    return tube(pts, S) + polyline(pts, { c: darker(S, .6), w: 1 }) + win(i0, i1, INK) + win(j0, j1, MUTED)
      + label(x + 2, y + 4, '1 µm along', 'over its chord', { to: pts[Math.round((i0 + i1) / 2)] })
      + label(x + w - 2, y + h - 10, 'the next stretch', 'and so on, averaged', { anchor: 'end', to: pts[Math.round((j0 + j1) / 2)] });
  }, text: 'Local tortuosity: the same ratio over every 1 µm stretch of every branch, averaged; a bend along a long branch counts even where the ends lie far apart.' });

  // Distance to another structure: closest point to closest point; with skeletons, from each tip as well.
  const tips = R.has('distance_end_min') && skelS && pairs.some(t => t.s === skelS);
  if (dpair) P.push({ title: 'Distance to another structure', draw(x, y, w, h) {
    const tc = [x + w + 66, y + h * .5], tr = 108, id = `mclip${k0++}`;
    const toEdge = p => { const dx = p[0] - tc[0], dy = p[1] - tc[1], n = Math.hypot(dx, dy); return [tc[0] + dx / n * tr, tc[1] + dy / n * tr]; };
    let s = `<defs><clipPath id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}"/></clipPath></defs>`
      + `<g clip-path="url(#${id})"><circle cx="${tc[0]}" cy="${tc[1]}" r="${tr}" fill="${lighter(T, .45)}" stroke="${darker(T)}" stroke-width="1.6"/></g>`;
    if (tips) {
      // A curved instance whose middle comes closest: the distance and its two tip distances are then three different lines.
      const pts = curve(t => [x + 22 + Math.sin(t * Math.PI) * 58 + t * 16, y + 30 + t * 84]);
      const near = pts[pts.length - 1], far = pts[0], np = toEdge(near), fp = toEdge(far);
      const close = nearest(pts, tc), cp = toEdge(close);
      s += line(far, fp, { c: MUTED, dash: '3 2.5', w: 1 }) + line(near, np, { c: MUTED, dash: '3 2.5', w: 1 });
      s += tube(pts, S, 11) + polyline(pts, { c: darker(S, .6), w: 1.2 }) + dot(near, 2) + dot(far, 2) + measure(close, cp);
      s += label(x + 2, y + 4, 'from each tip', 'dashed', { to: mid(far, fp) });
      s += label(x + 2, y + h - 10, 'distance', 'closest points', { to: mid(close, cp) });
    } else {
      const b = blob(x + 38, y + h * .56, 22), p = nearest(b.pts, tc), e = toEdge(p);
      s += shape(b, lighter(A, .35), { stroke: darker(A), w: 1.6 }) + measure(p, e);
      s += label(x + 2, y + 4, 'distance', 'closest point to closest point', { to: mid(p, e) });
    }
    return s + label(x + w - 2, y + h - 10, 'target', '', { anchor: 'end' });
  }, text: `Distance to another structure: from the closest ${vox} of an instance to the closest ${vox} of the target, 0 where they touch or overlap; past the run's distance cap a distance reads as the cap${tips ? `. For a structure with a skeleton, the same from each of its tips (dashed), giving the nearest and the farthest tip` : ''}.` });

  // The same structure: centre to centre, to the nearest other instance.
  const nS = labelled.find(s => hasM(s, 'instance_distance_to_closest_same_type'));
  if (nS) P.push({ title: 'Nearest of the same', draw(x, y, w, h) {
    const H = hue(nS), cs = [[x + 44, y + 74], [x + 98, y + 56], [x + 128, y + 108], [x + 46, y + 120], [x + 146, y + 34]];
    let s = cs.map((c, i) => shape(blob(c[0], c[1], i ? 14 : 16, { ph: [i, 2 * i, i / 2] }), lighter(H, i ? .55 : .3), { stroke: darker(H), w: i ? 1 : 1.6 })).join('');
    s += cs.slice(2).map(c => line(cs[0], c, { c: REF, dash: '2 2', w: .8 })).join('');
    s += measure(cs[0], cs[1]) + cs.map(c => dot(c, 1.8)).join('');
    return s + label(x + 2, y + 4, 'nearest centre', 'centre to centre', { to: mid(cs[0], cs[1]) });
  }, text: `Nearest of the same structure: from the centre of an instance to the centre of the nearest other instance of its structure (dashed: farther ones).` });

  // Contact: two instances within the contact distance, the gap between them in whole steps; a chain of such pairs is a contact group.
  if (R.has('contact_gap')) P.push({ title: 'Contact', draw(x, y, w, h) {
    const s0 = 7.2, H = hue(nS || shapeS), gy0 = y + 16;
    const b1 = blob(x + 44, y + 52, 25), b2 = blob(x + 114, y + 54, 23, { ph: [2, 0, 1] });
    let grid = '', gap = '';
    for (let gx = x + 2; gx < x + w - 4; gx += s0) for (let gy = gy0; gy < y + 92; gy += s0) {
      const m = [gx + s0 / 2, gy + s0 / 2];
      if (b1.inside(...m) || b2.inside(...m)) grid += `<rect x="${f1(gx + .5)}" y="${f1(gy + .5)}" width="${f1(s0 - 1)}" height="${f1(s0 - 1)}" fill="${lighter(H, .35)}"/>`;
    }
    // The steps across the gap, on the row through both middles.
    const row = gy0 + Math.floor((53 - 16) / s0) * s0;
    let first = null, last = null;
    for (let gx = x + 2; gx < x + w - 4; gx += s0) {
      const m = [gx + s0 / 2, row + s0 / 2];
      if (b1.inside(...m)) first = gx + s0;
      else if (b2.inside(...m) && last == null && first != null) last = gx;
    }
    if (first != null && last != null) for (let gx = first; gx < last - 1; gx += s0)
      gap += `<rect x="${f1(gx + .5)}" y="${f1(row + .5)}" width="${f1(s0 - 1)}" height="${f1(s0 - 1)}" fill="none" stroke="${INK}" stroke-width="1"/>`;
    const ch = [[x + 20, y + 120], [x + 44, y + 113], [x + 68, y + 121], [x + 92, y + 112], [x + 146, y + 119]];
    let chain = ch.slice(0, 4).map((c, i) => i ? line(ch[i - 1], c, { w: .9 }) : '').join('');
    chain += ch.map((c, i) => `<circle cx="${c[0]}" cy="${c[1]}" r="8" fill="${lighter(H, i < 4 ? .3 : .72)}" stroke="${darker(H)}" stroke-width="${i < 4 ? 1.2 : .7}"/>`).join('');
    return grid + shape(b1, 'none', { stroke: darker(H), w: 1.4 }) + shape(b2, 'none', { stroke: darker(H), w: 1.4 }) + gap + chain
      + label(x + w / 2 + 6, y + 4, 'gap', `whole ${vox} steps`, { anchor: 'middle', to: [first != null ? first + s0 : x + w / 2, row + s0 / 2] })
      + label(x + w - 2, y + 96, 'contact group', '', { anchor: 'end', to: [ch[3][0] + 6, ch[3][1] - 6] });
  }, text: `Contact: two instances of one structure whose surfaces lie within the contact distance; the gap is counted in whole ${vox} steps (outlined), so instances sharing a face are one step apart. Contact group: instances chained by contacts, each within the contact distance of the next; one farther away (pale) stands alone.` });

  // Position: where a structure lies in its object, from the object's centre and below its boundary.
  const posS = R.structures.find(s => s.name !== R.mask && R.metrics.some(m => m.key === `polar:${s.name}`));
  if (posS || R.has('instance_polar_dist')) P.push({ title: `Position in the ${noun}`, draw(x, y, w, h) {
    const C = [x + w * .46, y + h * .56], cell = blob(C[0], C[1], 60, { k: [.06, .05, .03] });
    const H = hue(posS ? posS.name : shapeS), g = [C[0] + 28, C[1] - 20];
    const st = blob(g[0], g[1], 13, { k: [.05, .04, .02] }), bp = nearest(cell.pts, g);
    return shape(cell, CELL, { stroke: GREY, w: 1.6 }) + shape(st, lighter(H, .35), { stroke: darker(H), w: 1.3 })
      + line(C, g, { w: 1.2 }) + line(g, bp, { c: MUTED, w: 1.1 }) + `<path d="M${f1(C[0] - 4)},${f1(C[1])}h8M${f1(C[0])},${f1(C[1] - 4)}v8" stroke="${INK}" stroke-width="1.3"/>` + dot(g, 1.8)
      + label(x + 2, y + h - 10, 'distance from the centre', 'and its direction', { to: mid(C, g) })
      + label(x + w - 2, y + 4, 'depth', 'to the boundary', { anchor: 'end', to: mid(g, bp) });
  }, text: `Position: the distance and direction from the centre of the ${noun} (cross, the centroid of its mask) to the centroid of a structure or instance; depth, the distance from that centroid to the ${noun}'s boundary.` });

  // Baseline: the distances of a structure's voxels to a target, read against those of every voxel of the object.
  const bl = R.has('baseline_hist_counts') && R.has('distance_hist_counts') && dpair;
  if (bl) P.push({ title: 'Baseline', draw(x, y, w, h) {
    const C = [x + 44, y + h * .56], cell = blob(C[0], C[1], 42, { k: [.06, .05, .03] }), tc = [C[0] + 6, C[1] + 4], cid = `mclip${k0++}`;
    let rings = '';
    for (let r = 16; r < 100; r += 7) rings += `<circle cx="${tc[0]}" cy="${tc[1]}" r="${r}" fill="none" stroke="${REF}" stroke-width=".6"/>`;
    const inst = [[C[0] - 22, C[1] - 2], [C[0] + 20, C[1] - 22], [C[0] - 12, C[1] + 26], [C[0] + 26, C[1] + 20], [C[0] - 4, C[1] - 28]];
    // Two idealised histograms over distance: every voxel (bars) and the structure's voxels (line), the latter closer to the target.
    const hx = x + 96, hw = w - 98, hy = y + h - 12, hh = 62, n = 9;
    const base = Array.from({ length: n }, (_, i) => Math.sin((i + .6) / n * Math.PI) * .75 + .2);
    const mine = Array.from({ length: n }, (_, i) => Math.exp(-((i - 2) ** 2) / 4.5));
    let bars = base.map((v, i) => `<rect x="${f1(hx + i * hw / n + .4)}" y="${f1(hy - v * hh)}" width="${f1(hw / n - .8)}" height="${f1(v * hh)}" fill="#d3cec4"/>`).join('');
    bars += polyline(mine.flatMap((v, i) => [[hx + i * hw / n, hy - v * hh], [hx + (i + 1) * hw / n, hy - v * hh]]), { c: darker(A, .85), w: 1.5 });
    bars += line([hx, hy], [hx + hw, hy], { c: GREY, w: .8 }) + `<text class="tick" x="${hx + hw}" y="${hy + 9}" text-anchor="end">distance →</text>`;
    const key = `<rect x="${hx}" y="${y + 2}" width="8" height="7" fill="#d3cec4"/><text class="sub" x="${hx + 11}" y="${y + 9}">every ${vox}</text>`
      + line([hx, y + 17], [hx + 8, y + 17], { c: darker(A, .85), w: 1.6 }) + `<text class="sub" x="${hx + 11}" y="${y + 20}">${esc(prose(dpair.s))}</text>`;
    return `<defs><clipPath id="${cid}"><path d="${cell.d}"/></clipPath></defs>` + shape(cell, CELL, { stroke: GREY, w: 1.4 })
      + `<g clip-path="url(#${cid})">${rings}</g><circle cx="${tc[0]}" cy="${tc[1]}" r="10" fill="${lighter(T, .3)}" stroke="${darker(T)}" stroke-width="1.2"/>`
      + inst.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="4.6" fill="${lighter(A, .3)}" stroke="${darker(A)}" stroke-width=".9"/>`).join('')
      + bars + key;
  }, text: `Baseline: the distance to the target from every ${vox} of the ${noun} (grey rings and bars), against which the distances of a structure's own ${vox}s (line) are read; a structure that gathers near the target lies closer than its baseline.` });

  // Lean: which way instances lie from the centre, against an axis towards a reference structure.
  if (R.has('instance_polar_nx')) P.push({ title: 'Lean towards a structure', draw(x, y, w, h) {
    const C = [x + w * .5, y + h * .6], rc = 52;
    let s = `<circle cx="${C[0]}" cy="${C[1]}" r="${rc}" fill="${CELL}" stroke="${GREY}" stroke-width="1.4"/>`;
    s += `<ellipse cx="${C[0]}" cy="${C[1] - 38}" rx="14" ry="7" fill="${lighter(T, .3)}" stroke="${darker(T)}" stroke-width="1.1"/>`;
    s += line(C, [C[0], C[1] - rc - 6], { c: MUTED, w: 1 }) + `<path d="M${C[0] - 3},${C[1] - rc - 3}l3,-6l3,6z" fill="${MUTED}"/>`;
    const th = 1.0, p = [C[0] + Math.sin(th) * 36, C[1] - Math.cos(th) * 36];
    s += [[-.6, 30], [.45, 22], [2.4, 28], [-1.5, 36], [3.4, 40]].map(([t, r]) =>
      `<circle cx="${f1(C[0] + Math.sin(t) * r)}" cy="${f1(C[1] - Math.cos(t) * r)}" r="4.2" fill="${lighter(A, .55)}" stroke="${darker(A)}" stroke-width=".7"/>`).join('');
    s += `<circle cx="${f1(p[0])}" cy="${f1(p[1])}" r="5" fill="${lighter(A, .2)}" stroke="${darker(A)}" stroke-width="1.1"/>` + line(C, p, { w: 1.1 }) + dot(C, 1.8);
    s += `<path d="M${C[0]},${C[1] - 16} A16,16 0 0 1 ${f1(C[0] + Math.sin(th) * 16)},${f1(C[1] - Math.cos(th) * 16)}" fill="none" stroke="${INK}" stroke-width=".9"/>`;
    s += `<text class="sub" x="${f1(C[0] + 5)}" y="${f1(C[1] - 19)}" style="fill:${INK};font-style:italic">θ</text>`;
    return s + label(x + 2, y + 4, 'axis', 'centre to the reference', { to: [C[0], C[1] - rc + 4] })
      + label(x + w - 2, y + h - 10, 'cos θ', 'per instance', { anchor: 'end', to: p });
  }, text: `Lean: the axis runs from the centre of the ${noun} to a reference structure; θ is the angle between the axis and the direction from the centre to an instance. V, the mean of cos θ weighted by size, runs from −1 (all away) to +1 (all towards); R, the length of the mean direction, from 0 (directions cancel) to 1 (all agree).` });

  const rows = Math.ceil(P.length / COLS);
  const fig = new Figure(host, { width: W, height: rows * RH - 10, number, title: 'How it was measured' });
  let svg = '';
  P.forEach((p, k) => {
    const x = Math.round((k % COLS) * (PW + GAP)), y = Math.floor(k / COLS) * RH;
    svg += `<text class="pletter" x="${x}" y="${y + 11}">${'abcdefghijkl'[k]}</text><text class="ptitle" x="${x + 12}" y="${y + 11}">${esc(p.title)}</text>`;
    svg += p.draw(x, y + TOP, PW, DH);
  });
  fig.ink(svg);
  fig.setCaption(`<b>${esc(number)} | How each measurement is made.</b> Schematic sections through idealised shapes, not data: what is measured in ink, references in grey. `
    + P.map((p, k) => `<b>${'abcdefghijkl'[k]}</b>, ${p.text}`).join(' '));
  return fig;
}
let k0 = 0;
