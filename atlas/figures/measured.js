// How it was measured: a schematic of each measurement the report holds, one card each, drawn on made-up shapes. Under each
// drawing: the method by its established name and the report columns that hold the measurement. A card appears only when the
// report holds its measurement; the shapes take the hue of the structure the measurement is mostly read on. Each drawing is
// made in a 168 x 136 frame and scaled into its card, its labels at their full size.
import { Figure, esc } from '../kit/figure.js';
import { INK, MUTED, PAPER, RULE, FAINT, prose } from '../kit/style.js';

const W = 720, COLS = 4, FW = 168, FH = 136, K = .84, PW = FW * K, GAP = (W - COLS * PW) / (COLS - 1), TOP = 52, RH = TOP + FH * K + 22;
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
    s += `<text class="lab ${cls}" x="${x}" y="${y}" text-anchor="${anchor}" style="font-size:${(9.5 / K).toFixed(2)}px">${esc(t)}</text>`;
    if (sub) s += `<text class="sub ${cls}" x="${x}" y="${y + 10.5}" text-anchor="${anchor}" style="font-size:${(8.5 / K).toFixed(2)}px">${esc(sub)}</text>`;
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

/** The grid cells of a square grid from (x, y) to (x + w, y + h) whose centre lies inside any of the shapes. */
function voxels(x, y, w, h, s, ...shapes) {
  const out = [];
  for (let gx = x + 2; gx + s <= x + w; gx += s) for (let gy = y + 2; gy + s <= y + h; gy += s)
    if (shapes.some(b => b.inside(gx + s / 2, gy + s / 2))) out.push([gx, gy]);
  return out;
}
const squares = (cells, s, fill) => cells.map(([gx, gy]) => `<rect x="${f1(gx + .5)}" y="${f1(gy + .5)}" width="${f1(s - 1)}" height="${f1(s - 1)}" fill="${fill}"/>`).join('');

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
  const flat = dims === 2;
  const vol = flat ? 'area' : 'volume', surf = flat ? 'perimeter' : 'surface area', vox = flat ? 'pixel' : 'voxel', block = flat ? '2 × 2' : '2 × 2 × 2';
  const V = flat ? 'A' : 'V', Sf = flat ? 'P' : 'A';
  const noun = R.noun, solid = flat ? 'circle' : 'sphere';
  const P = [];   // { title, formula, draw(x, y, w, h) -> svg, text }

  // Volume: the voxels inside an instance, counted.
  if (shapeS && hasM(shapeS, size)) P.push({ title: flat ? 'Area' : 'Volume', sub: [`The ${vox}s inside are counted and multiplied by the ${vol} of one ${vox}.`], draw(x, y, w, h) {
    const b = blob(x + w * .42, y + h * .54, 44), s = 7.2;
    return squares(voxels(x, y, w, h, s, b), s, lighter(A, .35)) + shape(b, 'none', { stroke: darker(A), w: 1 })
      + label(x + w - 2, y + 4, `n ${vox}s`, 'inside, counted', { anchor: 'end', to: [x + w * .42 + 6, y + h * .5] });
  }, text: `${flat ? 'Area' : 'Volume'}: the number of ${vox}s in an instance, multiplied by the ${flat ? 'area' : 'volume'} of one ${vox}.`});

  // Surface area: ITK's Crofton estimate, a weight for each block of neighbouring voxels on the boundary, by the pattern it holds.
  if (shapeS && R.has(flat ? 'instance_perimeter' : 'instance_surface_area')) P.push({ title: flat ? 'Perimeter' : 'Surface area', sub: [`Each ${block} block on the boundary adds a small ${flat ? 'length' : 'area'}.`], draw(x, y, w, h) {
    const b = blob(x + w * .42, y + h * .54, 44), s = 7.2, cells = voxels(x, y, w, h, s, b);
    const inside = new Set(cells.map(c => c.map(f1).join()));
    const has = (gx, gy) => inside.has([gx, gy].map(f1).join());
    // Three blocks on the boundary, spread around it: windows of 2 x 2 cells holding both inside and outside.
    const mixed = [];
    for (const [gx, gy] of cells) {
      const n = [has(gx, gy), has(gx + s, gy), has(gx, gy + s), has(gx + s, gy + s)].filter(Boolean).length;
      if (n > 0 && n < 4) mixed.push([gx, gy]);
    }
    const c = [x + w * .42, y + h * .54], ang = p => Math.atan2(p[1] + s - c[1], p[0] + s - c[0]);
    const pick = [-.6, 1.3, 2.9].map(t => mixed.reduce((m, p) => Math.abs(Math.sin((ang(p) - t) / 2)) < Math.abs(Math.sin((ang(m) - t) / 2)) ? p : m, mixed[0]));
    return squares(cells, s, lighter(A, .35)) + shape(b, 'none', { stroke: darker(A), w: 1.8 })
      + pick.map(([gx, gy]) => `<rect x="${f1(gx)}" y="${f1(gy)}" width="${f1(2 * s)}" height="${f1(2 * s)}" fill="none" stroke="${INK}" stroke-width="1.1"/>`).join('')
      + label(x + w - 2, y + 4, `${block} block`, 'weighted by its pattern', { anchor: 'end', to: [pick[0][0] + 2 * s, pick[0][1] + s] })
      + label(x + w - 2, y + h - 10, surf, 'the sum over the blocks', { anchor: 'end', to: b.at(.12) });
  }, text: `${flat ? 'Perimeter' : 'Surface area'}: each ${block} block of ${vox}s on the boundary (squares) adds ${flat ? 'a length' : 'an area'} that depends on which of its ${flat ? 'four' : 'eight'} ${vox}s lie inside the instance, and the ${surf} is the sum over all blocks. This is the Crofton formula as implemented in ITK. The estimate follows the smooth boundary that the ${vox}s sample (line), not the staircase of their ${flat ? 'edges' : 'faces'}.`});

  // Roundness: the boundary of the sphere holding the same volume against the instance's own.
  if (shapeS && hasM(shapeS, round)) P.push({ title: flat ? 'Circularity' : 'Sphericity', sub: [`It is 1 for a ${solid} and smaller for any other shape.`], draw(x, y, w, h) {
    const cx = x + w * .42, cy = y + h * .54, b = blob(cx, cy, 44), r = Math.sqrt(b.area / Math.PI);
    return shape(b, lighter(A, .35), { stroke: darker(A), w: 1.8 })
      + `<circle cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(r)}" fill="none" stroke="${INK}" stroke-width="1.1" stroke-dasharray="3 2.5"/>`
      + label(x + w - 2, y + 4, solid, `of the same ${vol}`, { anchor: 'end', to: [cx + r * Math.cos(-.75), cy + r * Math.sin(-.75)] })
      + label(x + w - 2, y + h - 10, surf, 'of the instance', { anchor: 'end', to: b.at(.08) });
  }, text: `${flat ? 'Circularity' : 'Sphericity'}: the ${surf} of a ${solid} with the same ${vol} as the instance (dashed), divided by the ${surf} of the instance. It is 1 for a ${solid} and smaller for any other shape.`});

  // Aspect ratio: the longest principal axis against the shortest.
  if (shapeS && hasM(shapeS, 'instance_aspect_ratio_major_minor')) P.push({ title: 'Aspect ratio', sub: ['The longest axis divided by the shortest axis.'], draw(x, y, w, h) {
    const cx = x + w * .46, cy = y + h * .56, a = 58, bb = 27, rot = -.35, c = Math.cos(rot), s = Math.sin(rot);
    const b = blob(cx, cy, 1, { k: [.04, .03, .02], sx: a, sy: bb, rot });
    const L0 = [cx - a * c, cy - a * s], L1 = [cx + a * c, cy + a * s], S0 = [cx + bb * s, cy - bb * c], S1 = [cx - bb * s, cy + bb * c];
    return shape(b, lighter(A, .35), { stroke: darker(A), w: 1.8 }) + measure(L0, L1) + measure(S0, S1, { c: MUTED })
      + label(x + w - 8, y + 4, 'longest axis', '', { anchor: 'end', to: [cx + a * .75 * c, cy + a * .75 * s] })
      + label(x + 2, y + h - 10, 'shortest axis', '', { to: [cx - bb * .6 * s, cy + bb * .6 * c] });
  }, text: `Aspect ratio: the ${vox} positions of an instance have a longest and a shortest principal axis, and the aspect ratio is the ratio of the two. It is 1 for a ${solid} and grows as the instance becomes more elongated or flattened.`});

  // Skeleton: the centre line traced through an instance, its length and its branches.
  if (skelS) P.push({ title: 'Skeleton', sub: ['The smoothed centre line. Its length is the sum over the branches.'], draw(x, y, w, h) {
    const J = [x + w * .44, y + h * .56];
    const arms = [curve(t => [J[0] - t * 56, J[1] + Math.sin(t * 3) * 8 + t * 10]), curve(t => [J[0] + t * 56, J[1] - t * 36 + Math.sin(t * 4) * 5]),
      curve(t => [J[0] + t * 46, J[1] + t * 30 - Math.sin(t * 3) * 4])];
    const piece = curve(t => [x + w - 30 + t * 22, y + h * .28 + t * 4]);
    let s = [...arms, piece].map(a => tube(a, S)).join('') + [...arms, piece].map(a => polyline(a, { c: darker(S, .6), w: 1.5 })).join('');
    s += dot(J, 2.6) + [...arms, piece].map(a => dot(a[a.length - 1], 2.2)).join('') + dot(piece[0], 2.2);
    const num = (m, i) => `<circle cx="${f1(m[0])}" cy="${f1(m[1])}" r="5.6" fill="${PAPER}" stroke="${INK}" stroke-width=".7"/><text class="tick" x="${f1(m[0])}" y="${f1(m[1] + 3)}" text-anchor="middle" style="fill:${INK};font-size:${(8 / K).toFixed(1)}px">${i}</text>`;
    s += arms.map((a, i) => { const m = a[Math.round(a.length * .6)]; return num([m[0], m[1] + (i === 2 ? 12 : -12)], i + 1); }).join('') + num([piece[20][0], piece[20][1] + 12], 4);
    return s + label(x + 2, y + 4, 'length', 'along each branch', { to: arms[0][12] })
      + label(x + 2, y + h - 10, 'branches', 'tip or fork to tip or fork', { to: J });
  }, text: `Skeleton: the centre line of each instance${skelS ? ` of the ${prose(skelS)}` : ''}, traced through its ${vox}s and smoothed once to remove the ${vox} staircase. The smoothed line is the one that is measured, stored and drawn. A branch runs from a tip or a fork to the next tip or fork, and a separate piece of the same instance counts as a branch of its own (4). The length is the sum of the branch lengths.`});

  // Tortuosity: the length along each branch against the straight line between its ends.
  if (skelS && hasM(skelS, 'instance_tortuosity')) P.push({ title: 'Tortuosity', sub: ['The length of a branch divided by the straight distance between its ends.'], draw(x, y, w, h) {
    const pts = curve(t => [x + 14 + t * (w - 30), y + h * .56 + Math.sin(t * Math.PI * 2.4) * 22 - t * 10]);
    const a = pts[0], b = pts[pts.length - 1];
    return tube(pts, S) + polyline(pts, { c: darker(S, .6), w: 1.5 }) + line(a, b, { dash: '3 2.5', w: 1.1 }) + dot(a, 2.2) + dot(b, 2.2)
      + label(x + 2, y + 4, 'length', 'along the branch', { to: pts[8] })
      + label(x + w - 2, y + h - 10, 'straight line', 'end to end', { anchor: 'end', to: mid(a, b) });
  }, text: 'Tortuosity: the length of a branch divided by the straight distance between its ends. The value for an instance is the mean over its branches, weighted by branch length. A straight line has a tortuosity of 1.'});

  // Local tortuosity: the same ratio over a short stretch, slid along the line.
  if (skelS && hasM(skelS, 'instance_tortuosity_local')) P.push({ title: 'Local tortuosity', sub: ['The same ratio, taken for each 1 µm piece of a branch.'], draw(x, y, w, h) {
    const pts = curve(t => [x + 14 + t * (w - 30), y + h * .56 + Math.sin(t * Math.PI * 2.4) * 22 - t * 10]);
    // The line cut into equal pieces from its start, each with its straight line across; what is left at the end is not used.
    const along = pts.reduce((acc, p, i) => (acc.push(i ? acc[i - 1] + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), acc), []);
    const at = d => along.findIndex(v => v >= d);
    const cuts = [0, 1, 2, 3].map(k => at(k / 3.5 * along[along.length - 1]));
    let pieces = '';
    for (let k = 0; k < 3; k++) {
      const c = k % 2 ? MUTED : INK;
      pieces += polyline(pts.slice(cuts[k], cuts[k + 1] + 1), { c, w: 3.4 }) + line(pts[cuts[k]], pts[cuts[k + 1]], { dash: '3 2.5', w: 1.4, c }) + dot(pts[cuts[k]], 1.8, c);
    }
    pieces += dot(pts[cuts[3]], 1.8, INK);
    return tube(pts, S) + polyline(pts, { c: darker(S, .6), w: 1 }) + pieces
      + label(x + 2, y + 4, 'piece', '1 µm along the line', { to: pts[Math.round((cuts[0] + cuts[1]) / 2)] })
      + label(x + w - 2, y + h - 10, 'straight line', 'across each piece', { anchor: 'end', to: mid(pts[cuts[1]], pts[cuts[2]]) });
  }, text: 'Local tortuosity: each branch is cut into consecutive pieces of 1 µm, and for each piece the length along the line is divided by the straight distance between its ends. The value is the mean over all pieces, each counting equally. The remainder at the end of a branch is not used, and a branch shorter than 1 µm counts as a single piece. The measure picks up bends along a branch whose ends lie far apart.'});

  // Distance to another structure: closest point to closest point; with skeletons, from each tip as well.
  const tips = R.has('distance_end_min') && skelS && pairs.some(t => t.s === skelS);
  if (dpair) P.push({ title: 'Distance to a structure', sub: [`The distance from the closest ${vox} to the target.`], draw(x, y, w, h) {
    const tc = [x + w + 66, y + h * .5], tr = 108;
    const toEdge = p => { const dx = p[0] - tc[0], dy = p[1] - tc[1], n = Math.hypot(dx, dy); return [tc[0] + dx / n * tr, tc[1] + dy / n * tr]; };
    let s = `<circle cx="${tc[0]}" cy="${tc[1]}" r="${tr}" fill="${lighter(T, .45)}" stroke="${darker(T)}" stroke-width="1.6"/>`;
    if (tips) {
      // A curved instance whose middle comes closest: the distance and its two tip distances are then three different lines.
      const pts = curve(t => [x + 22 + Math.sin(t * Math.PI) * 58 + t * 16, y + 30 + t * 84]);
      const near = pts[pts.length - 1], far = pts[0], np = toEdge(near), fp = toEdge(far);
      const close = nearest(pts, tc), cp = toEdge(close);
      s += line(far, fp, { c: MUTED, dash: '3 2.5', w: 1 }) + line(near, np, { c: MUTED, dash: '3 2.5', w: 1 });
      s += tube(pts, S, 11) + polyline(pts, { c: darker(S, .6), w: 1.2 }) + dot(near, 2) + dot(far, 2) + measure(close, cp);
      s += label(x + 2, y + 4, 'from each tip', 'nearest and farthest', { to: mid(far, fp) });
      s += label(x + 2, y + h - 10, 'distance d', 'closest voxels', { to: mid(close, cp) });
    } else {
      const b = blob(x + 38, y + h * .56, 22), p = nearest(b.pts, tc), e = toEdge(p);
      s += shape(b, lighter(A, .35), { stroke: darker(A), w: 1.6 }) + measure(p, e);
      s += label(x + 2, y + 4, 'distance d', 'closest voxels', { to: mid(p, e) });
    }
    return s + label(x + w - 2, y + h - 10, 'target', '', { anchor: 'end' });
  }, text: `Distance to a structure: the distance from the closest ${vox} of the instance to the closest ${vox} of the target, measured between ${vox} centres. It is 0 only where the two overlap and one ${vox} where they share a face. Distances are exact up to the distance cap of the run, and larger distances are recorded as the cap${tips ? `. For a structure with a skeleton, the same distance is also measured from each tip of its centre line (dashed), and the nearest and the farthest tip are kept` : ''}.` });

  // The structure whose instances the contact panel is drawn in.
  const nS = labelled.find(s => hasM(s, 'instance_distance_to_closest_same_type'));

  // Contact: two instances within the contact distance, the gap between their closest voxels; a chain of such pairs is a contact group.
  if (R.has('contact_gap')) P.push({ title: 'Contact', sub: [`The gap between the closest ${vox}s of two instances.`], draw(x, y, w, h) {
    const s0 = 7.2, H = hue(nS || shapeS);
    const b1 = blob(x + 44, y + 50, 25), b2 = blob(x + 116, y + 52, 23, { ph: [2, 0, 1] });
    const cells = voxels(x, y + 14, w - 4, 80, s0, b1, b2);
    // The closest voxels of the two, centre to centre.
    const A1 = cells.filter(([gx, gy]) => b1.inside(gx + s0 / 2, gy + s0 / 2)), B1 = cells.filter(([gx, gy]) => b2.inside(gx + s0 / 2, gy + s0 / 2));
    let best = null;
    for (const p of A1) for (const q of B1) { const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (!best || d < best.d) best = { p, q, d }; }
    const pc = [best.p[0] + s0 / 2, best.p[1] + s0 / 2], qc = [best.q[0] + s0 / 2, best.q[1] + s0 / 2];
    const ch = [[x + 20, y + 120], [x + 44, y + 113], [x + 68, y + 121], [x + 92, y + 112], [x + 146, y + 119]];
    let chain = ch.slice(0, 4).map((c, i) => i ? line(ch[i - 1], c, { w: .9 }) : '').join('');
    chain += ch.map((c, i) => `<circle cx="${c[0]}" cy="${c[1]}" r="8" fill="${lighter(H, i < 4 ? .3 : .72)}" stroke="${darker(H)}" stroke-width="${i < 4 ? 1.2 : .7}"/>`).join('');
    return squares(cells, s0, lighter(H, .35)) + shape(b1, 'none', { stroke: darker(H), w: 1.2 }) + shape(b2, 'none', { stroke: darker(H), w: 1.2 })
      + [best.p, best.q].map(([gx, gy]) => `<rect x="${f1(gx)}" y="${f1(gy)}" width="${s0}" height="${s0}" fill="none" stroke="${INK}" stroke-width="1"/>`).join('')
      + measure(pc, qc, { bar: 2.5 }) + chain
      + label(x + w / 2 + 6, y + 2, 'gap', `${vox} centre to ${vox} centre`, { anchor: 'middle', to: mid(pc, qc) })
      + label(x + w - 2, y + 96, 'contact group', '', { anchor: 'end', to: [ch[3][0] + 6, ch[3][1] - 6] });
  }, text: `Contact: two instances of one structure are in contact when their closest ${vox}s (outlined) lie within the contact distance of the run. The gap is measured between the centres of those ${vox}s, so instances that share a face are one ${vox} apart. A contact group is a chain of instances in which each one is in contact with the next, and an instance farther away (pale) is on its own.` });

  // Position: where a structure lies in its object, from the object's centre and below its boundary.
  const posS = R.structures.find(s => s.name !== R.mask && R.metrics.some(m => m.key === `polar:${s.name}`));
  if (posS || R.has('instance_polar_dist')) P.push({ title: `Position in the ${noun}`, sub: [`The distance from the ${noun}'s centre to an instance or a structure.`], draw(x, y, w, h) {
    const C = [x + w * .46, y + h * .56], cell = blob(C[0], C[1], 60, { k: [.06, .05, .03] });
    const H = hue(posS ? posS.name : shapeS), g = [C[0] + 28, C[1] - 20];
    const st = blob(g[0], g[1], 13, { k: [.05, .04, .02] }), bp = nearest(cell.pts, g);
    return shape(cell, CELL, { stroke: GREY, w: 1.6 }) + shape(st, lighter(H, .35), { stroke: darker(H), w: 1.3 })
      + line(C, g, { w: 1.2 }) + line(g, bp, { c: MUTED, w: 1.1 }) + `<path d="M${f1(C[0] - 4)},${f1(C[1])}h8M${f1(C[0])},${f1(C[1] - 4)}v8" stroke="${INK}" stroke-width="1.3"/>` + dot(g, 1.8)
      + label(x + 2, y + h - 10, 'distance', 'and its direction', { to: mid(C, g) })
      + label(x + w - 2, y + 4, 'depth', 'to the boundary', { anchor: 'end', to: mid(g, bp) });
  }, text: `Position: the distance from the centre of the ${noun} (cross) to the centre of an instance or of a whole structure, together with its direction. Depth is the distance from the centre of a whole structure to the nearest point of the boundary of the ${noun}, which lies half way between its outermost ${vox}s and the ${vox}s just outside.` });

  // Baseline: the distances of a structure's voxels to a target, read against those of every voxel of the object.
  const bl = R.has('baseline_hist_counts') && R.has('distance_hist_counts') && dpair;
  if (bl) P.push({ title: 'Baseline', sub: [`The distance of every ${vox} to the target, for comparison.`], draw(x, y, w, h) {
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
    bars += line([hx, hy], [hx + hw, hy], { c: GREY, w: .8 }) + `<text class="tick" x="${hx + hw}" y="${hy + 10}" text-anchor="end" style="font-size:${(8 / K).toFixed(1)}px">d →</text>`;
    const key = `<rect x="${hx}" y="${y + 2}" width="8" height="7" fill="#d3cec4"/><text class="sub" x="${hx + 11}" y="${y + 9}" style="font-size:${(8.5 / K).toFixed(1)}px">every ${vox}</text>`
      + line([hx, y + 19], [hx + 8, y + 19], { c: darker(A, .85), w: 1.6 }) + `<text class="sub" x="${hx + 11}" y="${y + 22}" style="font-size:${(8.5 / K).toFixed(1)}px">${esc(prose(dpair.s))}</text>`;
    return `<defs><clipPath id="${cid}"><path d="${cell.d}"/></clipPath></defs>` + shape(cell, CELL, { stroke: GREY, w: 1.4 })
      + `<g clip-path="url(#${cid})">${rings}</g><circle cx="${tc[0]}" cy="${tc[1]}" r="10" fill="${lighter(T, .3)}" stroke="${darker(T)}" stroke-width="1.2"/>`
      + inst.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="4.6" fill="${lighter(A, .3)}" stroke="${darker(A)}" stroke-width=".9"/>`).join('')
      + bars + key;
  }, text: `Baseline: the distance to the target from every ${vox} of the ${noun} (grey rings and bars). The distances of the ${vox}s of a structure (line) are compared with it, and a structure that gathers near the target lies closer than the baseline.`});

  // Lean: which way instances lie from the centre, against an axis towards a reference structure.
  if (R.has('instance_polar_nx')) P.push({ title: 'Lean to a structure', sub: ['It is +1 towards the reference and −1 away from it.'], draw(x, y, w, h) {
    const C = [x + w * .5, y + h * .6], rc = 52;
    let s = `<circle cx="${C[0]}" cy="${C[1]}" r="${rc}" fill="${CELL}" stroke="${GREY}" stroke-width="1.4"/>`;
    s += `<ellipse cx="${C[0]}" cy="${C[1] - 38}" rx="14" ry="7" fill="${lighter(T, .3)}" stroke="${darker(T)}" stroke-width="1.1"/>`;
    s += line(C, [C[0], C[1] - rc - 6], { c: MUTED, w: 1 }) + `<path d="M${C[0] - 3},${C[1] - rc - 3}l3,-6l3,6z" fill="${MUTED}"/>`;
    const th = 1.0, p = [C[0] + Math.sin(th) * 36, C[1] - Math.cos(th) * 36];
    s += [[-.6, 30], [.45, 22], [2.4, 28], [-1.5, 36], [3.4, 40]].map(([t, r]) =>
      `<circle cx="${f1(C[0] + Math.sin(t) * r)}" cy="${f1(C[1] - Math.cos(t) * r)}" r="4.2" fill="${lighter(A, .55)}" stroke="${darker(A)}" stroke-width=".7"/>`).join('');
    s += `<circle cx="${f1(p[0])}" cy="${f1(p[1])}" r="5" fill="${lighter(A, .2)}" stroke="${darker(A)}" stroke-width="1.1"/>` + line(C, p, { w: 1.1 }) + dot(C, 1.8);
    s += `<path d="M${C[0]},${C[1] - 16} A16,16 0 0 1 ${f1(C[0] + Math.sin(th) * 16)},${f1(C[1] - Math.cos(th) * 16)}" fill="none" stroke="${INK}" stroke-width=".9"/>`;
    s += `<text class="sub" x="${f1(C[0] + 5)}" y="${f1(C[1] - 19)}" style="fill:${INK};font-style:italic;font-size:${(9 / K).toFixed(1)}px">θ</text>`;
    return s + label(x + 2, y + 4, 'axis', 'centre to the reference', { to: [C[0], C[1] - rc + 4] })
      + label(x + w - 8, y + h - 10, 'angle θ', 'of each instance', { anchor: 'end', to: p });
  }, text: `Lean to a structure: the axis runs from the centre of the ${noun} to the centre of a reference structure, and each instance lies at an angle θ to this axis, seen from the centre. V is the mean of cos θ, with larger instances weighted more. It is +1 when the whole structure lies towards the reference and −1 when it lies away from it. R is the length of the mean direction of the instances. It is 0 when their directions cancel out and 1 when they all point the same way.` });

  // Under each card: the method by its established name, and the report columns the measurement is stored in.
  const META = {
    Volume: ['Voxel count', ['instance_volume', 'volume']], Area: ['Pixel count', ['instance_area', 'area']],
    'Surface area': ['Crofton formula (Lehmann and Legland, 2012), as implemented in ITK', ['instance_surface_area', 'surface_area']],
    Perimeter: ['Crofton formula (Lehmann and Legland, 2012), as implemented in ITK', ['instance_perimeter', 'perimeter']],
    Sphericity: ['Wadell sphericity, from the volume and the Crofton surface area', ['instance_sphericity', 'sphericity']],
    Circularity: ['Circularity, from the area and the Crofton perimeter', ['instance_circularity', 'circularity']],
    'Aspect ratio': [`Principal component analysis of the ${vox} positions`, ['instance_aspect_ratio_major_minor']],
    Skeleton: [flat ? 'Zhang–Suen thinning (scikit-image), then Laplacian smoothing' : 'TEASAR (Sato et al., 2000) in kimimaro, then Laplacian smoothing', ['instance_length', 'instance_branches']],
    Tortuosity: ['Arc–chord ratio per branch, weighted by branch length', ['instance_tortuosity']],
    'Local tortuosity': ['Arc–chord ratio over 1 µm pieces of each branch', ['instance_tortuosity_local']],
    'Distance to a structure': ['Exact Euclidean distance transform (Maurer et al., 2003), as implemented in ITK', ['distance', ...(tips ? ['distance_end_min', 'distance_end_max'] : [])]],
    Contact: ['Nearest-neighbour search in a k-d tree (SciPy)', ['contact_gap']],
    Baseline: ['Exact Euclidean distance transform (Maurer et al., 2003), as implemented in ITK', ['baseline_hist_counts', 'distance_hist_counts']],
    'Lean to a structure': ['Weighted mean cosine and mean resultant length (circular statistics)', ['instance_polar_nx', 'instance_polar_ny', ...(flat ? [] : ['instance_polar_nz'])]],
  };
  META[`Position in the ${noun}`] = ['Centroids; depth by nearest-neighbour search in a k-d tree (SciPy)', ['instance_polar_dist', 'polar_dist', 'polar_depth']];
  // Words cut into lines of about n characters.
  const wrap = (t, n) => t.split(' ').reduce((ls, w) => { const l = ls[ls.length - 1]; if (l && (l + ' ' + w).length <= n) ls[ls.length - 1] = l + ' ' + w; else ls.push(w); return ls; }, []);
  P.forEach(p => { const [m, c] = META[p.title] || ['', []]; p.method = m ? wrap(m, 38) : []; p.cols = c.filter(x => R.has(x)); p.sub = wrap(p.sub.join(' '), 29); });

  // Cards in a grid: each its own white card, the drawing clipped to it; the cards of a row share their height.
  const CG = 10, CW = (W - (COLS - 1) * CG) / COLS, PAD = 9, KC = (CW - 2 * PAD) / FW, DH = FH * KC, LH = 10.5;
  // The drawing starts below the longest subtitle, with room for the labels at its top.
  const DTOP = 31 + (Math.max(...P.map(p => p.sub.length)) - 1) * 11 + 24;
  const nrow = Math.ceil(P.length / COLS), rowH = [];
  for (let r = 0; r < nrow; r++) rowH.push(DTOP + DH + 14 + Math.max(...P.slice(r * COLS, r * COLS + COLS).map(p => (p.method.length + p.cols.length) * LH)) + 6);
  const rowTop = rowH.reduce((acc, h, i) => (acc.push(i ? acc[i - 1] + rowH[i - 1] + CG : 0), acc), []);
  const fig = new Figure(host, { width: W, height: rowTop[nrow - 1] + rowH[nrow - 1] + 2, number, title: 'How the numbers are made' });
  const letters = 'abcdefghijklmnop';
  let svg = '';
  P.forEach((p, k) => {
    const r = Math.floor(k / COLS), x = (k % COLS) * (CW + CG), y = rowTop[r], h = rowH[r], id = `mcard${k0++}`;
    svg += `<defs><clipPath id="${id}"><rect x="${f1(x + .5)}" y="${f1(y + .5)}" width="${f1(CW - 1)}" height="${f1(h - 1)}" rx="6"/></clipPath></defs>`;
    svg += `<rect x="${f1(x + .5)}" y="${f1(y + .5)}" width="${f1(CW - 1)}" height="${f1(h - 1)}" rx="6" fill="#ffffff" stroke="${RULE}" stroke-width="1"/>`;
    svg += `<text class="pletter" x="${f1(x + PAD)}" y="${y + 18}">${letters[k]}</text><text class="ptitle" x="${f1(x + PAD + 14)}" y="${y + 18}">${esc(p.title)}</text>`;
    svg += p.sub.map((t, i) => `<text class="fsub" x="${f1(x + PAD + 14)}" y="${y + 31 + i * 11}">${esc(t)}</text>`).join('');
    svg += `<g clip-path="url(#${id})"><g transform="translate(${f1(x + PAD)},${y + DTOP}) scale(${KC.toFixed(4)})">${p.draw(0, 0, FW, FH).replace(/style="font-size:([\d.]+)px/g, (m, v) => `style="font-size:${(v * K / KC).toFixed(2)}px`)}</g></g>`;
    const fy = y + DTOP + DH + 8;
    svg += `<line x1="${f1(x + PAD)}" x2="${f1(x + CW - PAD)}" y1="${f1(fy)}" y2="${f1(fy)}" stroke="${FAINT}" stroke-width="1"/>`;
    svg += p.method.map((t, i) => `<text class="mmethod" x="${f1(x + PAD)}" y="${f1(fy + 11 + i * LH)}">${esc(t)}</text>`).join('');
    svg += p.cols.map((t, i) => `<text class="mcol" x="${f1(x + PAD)}" y="${f1(fy + 11 + (p.method.length + i) * LH)}">${esc(t)}</text>`).join('');
  });
  fig.ink(svg);
  fig.setCaption(`<b>${esc(number)} | How the numbers are made.</b> The shapes are made up and are not data. What is measured is drawn in black, and what it is compared with is drawn in grey. Under each sketch are the method and the report columns that hold the measurement. `
    + P.map((p, k) => ({ p, k })).filter(({ p }) => !OBVIOUS.has(p.title)).map(({ p, k }) => `<b>${letters[k]}</b>, ${p.text}`).join(' '));
  return fig;
}
let k0 = 0;
/** The panels whose subtitle and drawing say it all: the caption has nothing to add. */
const OBVIOUS = new Set(['Volume', 'Area', 'Sphericity', 'Circularity', 'Aspect ratio', 'Tortuosity']);
