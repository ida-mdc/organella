// The axis both relation figures share: from an object's centre towards one structure, the reference. Each object's
// direction to every structure, the list of structures that can be the reference, one choice of it kept for both
// figures, and the sketch of the turned-up frame that heads both.
import { query } from './data.js';
import { chosen, choose } from './state.js';
import { INK, MUTED, PAPER, prose } from './style.js';
import { quantile } from './stats.js';
import { esc } from './figure.js';

/**
 * Each object's direction towards each structure: { [structure]: { [object]: { u: [x, y, z], d, whole } } }. A structure with
 * instances points to the size-weighted mean of its instances' offsets; a structure measured whole to its one centre.
 */
export async function axesOf(R) {
  const out = {};
  const w = R.has('instance_volume') ? 'instance_volume' : 'instance_area';
  const nz = R.has('instance_polar_nz') ? 'coalesce(instance_polar_nz, 0)' : '0';
  const rows = R.has('instance_polar_nx') ? await query(`SELECT object_id, instance_entity AS s,
      sum(${w} * instance_polar_dist * instance_polar_nx) / sum(${w}) AS x, sum(${w} * instance_polar_dist * instance_polar_ny) / sum(${w}) AS y,
      sum(${w} * instance_polar_dist * ${nz}) / sum(${w}) AS z
    FROM ${R.src} WHERE row_type = 'instance' AND isfinite(instance_polar_nx) AND ${w} > 0 GROUP BY 1, 2`) : [];
  for (const r of rows) { const d = Math.hypot(r.x, r.y, r.z); if (d > 0) (out[r.s] ??= {})[r.object_id] = { u: [r.x / d, r.y / d, r.z / d], d }; }
  if (R.has('polar_dist')) {
    const z = R.has('polar_nz') ? 'coalesce(polar_nz, 0)' : '0';
    const ent = await query(`SELECT object_id, entity_name AS s, polar_dist AS d, polar_nx AS x, polar_ny AS y, ${z} AS z
      FROM ${R.src} WHERE row_type = 'entity' AND polar_dist > 0 AND isfinite(polar_nx)`);
    for (const r of ent) if (!out[r.s]?.[r.object_id]) (out[r.s] ??= {})[r.object_id] = { u: [r.x, r.y, r.z], d: r.d, whole: true };
  }
  return out;
}

/**
 * The structures that can be the reference: those at least half the objects have, a structure measured whole first (an axis
 * towards the mean of a structure's own instances would make them gather on it), then the furthest off centre.
 */
export function referencesOf(R, axes) {
  const med = s => quantile(Object.values(axes[s]).map(x => x.d).sort((a, b) => a - b), .5);
  const whole = s => Object.values(axes[s]).some(x => x.whole);
  return Object.keys(axes).filter(s => s !== R.mask && Object.keys(axes[s]).length >= Math.max(1, R.objects.length / 2))
    .sort((a, b) => whole(b) - whole(a) || med(b) - med(a));
}

/** The reference both figures use: the one in the address if it is offered, else the first. */
export function chosenReference(choices) {
  const c = chosen('axis', 'towards');
  return choices.includes(c) ? c : choices[0] ?? null;
}

const listeners = new Set();

/**
 * Pick the reference for both figures: kept in the address, and every figure that follows it redraws. A figure follows with
 * follow(element, redraw); it stops following once its element has left the page.
 */
export function pickReference(ref, choices) {
  choose('axis', 'towards', ref, choices[0]);
  for (const l of [...listeners]) {
    if (!l.el.isConnected) { listeners.delete(l); continue; }
    l.redraw(ref);
  }
}
export function follow(el, redraw) { listeners.add({ el, redraw }); }

/** The reference menu of a figure, offering the choices it can draw and showing the shared one. */
export function referenceMenu(choices, ref, label = 'axis towards') {
  const sel = document.createElement('select');
  sel.innerHTML = choices.map(c => `<option value="${c.replace(/"/g, '&quot;')}" ${c === ref ? 'selected' : ''}>${label} ${prose(c)}</option>`).join('');
  sel.onchange = () => pickReference(sel.value, choices);
  return sel;
}

/**
 * A small sketch of how a position in a cell is read, with every part labelled by a leader line.
 *   angle  the axis from the centre to the reference, one instance, and the angle θ between them
 *   depth  the centre, one instance and the edge in its direction: depth is the distance a over a + b, 0 at the centre, 1 at the edge
 */
export function axisSketch(cx, cy, r, { refColour = MUTED, refName, instColour = MUTED, mode = 'angle' }) {
  const ia = mode === 'angle' ? .95 : .9, id = mode === 'angle' ? .62 : .55;
  const inst = [cx + Math.sin(ia) * r * id, cy - Math.cos(ia) * r * id];
  const edge = [cx + Math.sin(ia) * r, cy - Math.cos(ia) * r];
  const lx = cx + r + 14;
  // A label at (x, y), with a thin line from its start to the point it names.
  const named = (x, y, text, to) => `<line x1="${x - 3}" y1="${y - 3}" x2="${to[0].toFixed(1)}" y2="${to[1].toFixed(1)}" stroke="${MUTED}" stroke-width=".6"/>`
    + `<text class="sub" x="${x}" y="${y}">${esc(text)}</text>`;
  let s = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#f1eee8" stroke="#b9b5ad"/>`;
  if (mode === 'angle') {
    const top = [cx, cy - r * .74], a0 = [cx, cy - 17], a1 = [cx + Math.sin(ia) * 17, cy - Math.cos(ia) * 17];
    s += `<line x1="${cx}" y1="${cy}" x2="${cx}" y2="${top[1] + 6}" stroke="${INK}" stroke-width="1.4"/>`
      + `<path d="M${cx},${top[1] + 1} l-3.2,6 l6.4,0 Z" fill="${INK}"/>`
      + `<circle cx="${top[0]}" cy="${top[1] - 5}" r="6" fill="${refColour}"/>`
      + `<line x1="${cx}" y1="${cy}" x2="${inst[0]}" y2="${inst[1]}" stroke="${INK}" stroke-width=".9" stroke-dasharray="2.5 2"/>`
      + `<path d="M${a0[0]},${a0[1]} A17,17 0 0 1 ${a1[0].toFixed(1)},${a1[1].toFixed(1)}" fill="none" stroke="${INK}" stroke-width=".8"/>`
      + `<text class="lab" x="${cx + 7}" y="${cy - 21}" style="font-size:10px">θ</text>`
      + `<ellipse cx="${inst[0]}" cy="${inst[1]}" rx="5" ry="3.5" fill="${instColour}"/>`
      + named(lx, top[1] - 8, `the ${prose(refName)}`, [top[0] + 6, top[1] - 5])
      + named(lx, inst[1] + 14, 'an instance', [inst[0] + 5, inst[1]]);
  } else {
    const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], ma = mid([cx, cy], inst), mb = mid(inst, edge);
    s += `<line x1="${cx}" y1="${cy}" x2="${inst[0]}" y2="${inst[1]}" stroke="${INK}" stroke-width="1.2"/>`
      + `<line x1="${inst[0]}" y1="${inst[1]}" x2="${edge[0]}" y2="${edge[1]}" stroke="${INK}" stroke-width="1.2" stroke-dasharray="2.5 2"/>`
      + `<ellipse cx="${inst[0]}" cy="${inst[1]}" rx="5" ry="3.5" fill="${instColour}"/>`
      + `<text class="lab" x="${(ma[0] - 7).toFixed(1)}" y="${(ma[1] - 3).toFixed(1)}" text-anchor="end" style="font-size:10px">a</text>`
      + `<text class="lab" x="${(mb[0] - 6).toFixed(1)}" y="${(mb[1] - 4).toFixed(1)}" text-anchor="end" style="font-size:10px">b</text>`
      + named(lx, edge[1] - 6, 'the edge', edge)
      + named(lx, inst[1] + 14, 'an instance', [inst[0] + 5, inst[1]])
      + `<text class="sub" x="${lx - 3}" y="${cy + r * .5}">depth = a ÷ (a + b)</text><text class="sub" x="${lx - 3}" y="${cy + r * .5 + 11}">0 at the centre, 1 at the edge</text>`;
  }
  s += `<circle cx="${cx}" cy="${cy}" r="2.6" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>`
    + `<text class="sub" x="${cx}" y="${cy + 13}" text-anchor="middle">centre</text>`;
  return s;
}
