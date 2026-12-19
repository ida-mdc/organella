// Where each structure lies, seen from the object's centre. Every direction is unrolled onto a map of equal shares
// (around the z axis across, z up), the object's own reach in each direction shaded behind; below, how far out each
// instance lies as a share of the way from the centre to the object's edge in its direction.
import { Figure, esc } from '../kit/figure.js';
import { hist, chip, groupKey } from '../kit/charts.js';
import { q, col, query } from '../kit/data.js';
import { INK, MUTED, RULE, PAPER, pretty, prose } from '../kit/style.js';

const W = 720, GAP = 16, LM = 14;
const BINS = 32;

/** Which cell of the direction grid a unit vector (z, y, x) falls in: the same grid the report counts on. */
function cellOf(nz, ny, nx, dims) {
  if (dims === 2) return Math.min(359, Math.max(0, Math.floor((Math.atan2(ny, nx) + Math.PI) / (2 * Math.PI) * 360)));
  const zb = Math.min(BINS - 1, Math.max(0, Math.floor((nz + 1) / 2 * BINS)));
  const ab = Math.min(BINS - 1, Math.max(0, Math.floor((Math.atan2(ny, nx) + Math.PI) / (2 * Math.PI) * BINS)));
  return [zb, ab];
}

export function canShowWhere(R) {
  return R.has('polar_shape_reach') && R.has('instance_polar_nx') && R.has('instance_polar_dist') && R.instanceStructures.length > 0;
}

export async function where(host, R, { id, number, colours }) {
  const dims = R.dims;
  const reachRows = await query(`SELECT object_id, polar_shape_reach AS reach FROM ${R.src} WHERE row_type = 'object' AND polar_shape_reach IS NOT NULL`);
  const reachOf = Object.fromEntries(reachRows.map(r => [r.object_id, JSON.parse(r.reach)]));
  const size = R.pick([dims === 2 ? 'instance_area' : 'instance_volume'])[0];
  const rows = await query(`SELECT object_id, instance_entity AS s, instance_polar_nx AS nx, instance_polar_ny AS ny,
      ${R.has('instance_polar_nz') ? 'instance_polar_nz' : '0'} AS nz, instance_polar_dist AS d${size ? `, ${col(size)} AS v` : ''}
    FROM ${R.src} WHERE row_type = 'instance' AND instance_polar_dist IS NOT NULL`);
  // Masks (the nucleus, say) have one direction each: landmarks on every map.
  const marks = R.has('polar_nx') ? await query(`SELECT entity_name AS s, polar_nx AS nx, polar_ny AS ny, ${R.has('polar_nz') ? 'polar_nz' : '0'} AS nz, polar_dist AS d
    FROM ${R.src} WHERE row_type = 'entity' AND object_id = ${q(id)} AND polar_dist IS NOT NULL AND entity_name <> ${q(R.mask || '')}`) : [];

  // Share of the way out: the instance's distance over the object's reach in its direction.
  for (const r of rows) {
    const g = reachOf[r.object_id];
    if (!g) continue;
    const c = cellOf(r.nz, r.ny, r.nx, dims), reach = dims === 2 ? g[c] : g[c[0]]?.[c[1]];
    r.out = reach > 0 ? r.d / reach : null;
  }
  const structures = R.instanceStructures.map(s => s.s).filter(s => rows.some(r => r.s === s && r.object_id === id)).slice(0, 8);
  // As few columns as the structures need, so two structures get half the page each.
  const COLS = Math.min(4, Math.max(2, structures.length));
  const MW = (W - LM - (COLS - 1) * GAP) / COLS, MH = MW / 2, HH = Math.max(62, MW * .3);
  const nRows = Math.ceil(structures.length / COLS);
  const top = 30, rowH = (dims === 3 ? MH + 22 : 0) + HH + 40;
  const H = top + nRows * rowH;
  const fig = new Figure(host, { width: W, height: H, number, title: 'Where things lie' });
  const grid = reachOf[id];

  let ink = '';
  if (R.groups.length > 1) ink += groupKey(W - 4 - R.groups.reduce((a, g) => a + 32 + g.length * 5, 0), 12, R.groups);
  if (dims === 3 && grid) {
    // The shading's key: darker where the object reaches farther.
    ink += `<text class="sub" x="0" y="12">shaded: how far the ${esc(R.noun)} reaches in each direction, darker farther</text>`;
    ink += marks.length ? `<text class="sub" x="0" y="23">⊕ the direction of a whole structure's centre</text>` : '';
  }

  structures.forEach((s, k) => {
    const x = LM + (k % COLS) * (MW + GAP), y0 = top + Math.floor(k / COLS) * rowH;
    ink += chip(x, y0 + 9, colours[s], pretty(s));
    let y = y0 + 16;
    const mine = rows.filter(r => r.s === s && r.object_id === id);
    if (dims === 3 && grid) {
      const far = Math.max(...grid.flat()) || 1;
      const cw = MW / BINS, ch = MH / BINS;
      // The reach, bin by bin: z bins run up the map, azimuths across.
      for (let zb = 0; zb < BINS; zb++) for (let ab = 0; ab < BINS; ab++) {
        const v = grid[zb][ab] / far, g = Math.round(245 - 150 * v);
        ink += `<rect x="${(x + ab * cw).toFixed(2)}" y="${(y + (BINS - 1 - zb) * ch).toFixed(2)}" width="${(cw + .3).toFixed(2)}" height="${(ch + .3).toFixed(2)}" fill="rgb(${g},${g - 2},${g - 6})"/>`;
      }
      ink += `<rect x="${x}" y="${y}" width="${MW}" height="${MH}" fill="none" stroke="${RULE}" stroke-width=".6"/>`;
      const vmax = Math.max(...mine.map(r => r.v || 0)) || 1;
      const px = r => x + (Math.atan2(r.ny, r.nx) + Math.PI) / (2 * Math.PI) * MW, py = r => y + (1 - (r.nz + 1) / 2) * MH;
      // Big instances last, so the many small ones do not hide behind them.
      // Many instances are drawn fainter and smaller, so where they crowd still reads.
      const fade = Math.min(.6, Math.max(.08, 40 / Math.sqrt(mine.length))), rmax = Math.min(2.4, Math.max(.9, 60 / Math.sqrt(mine.length)));
      for (const r of mine.slice().sort((a, b) => (b.v || 0) - (a.v || 0)))
        ink += `<circle cx="${px(r).toFixed(1)}" cy="${py(r).toFixed(1)}" r="${(.4 + rmax * Math.cbrt((r.v || vmax) / vmax)).toFixed(2)}" fill="${colours[s]}" fill-opacity="${fade.toFixed(2)}"/>`;
      for (const m of marks) {
        const mx = px(m), my = py(m), right = mx < x + MW - 50;
        ink += `<circle cx="${mx}" cy="${my}" r="3.6" fill="${PAPER}" fill-opacity=".75" stroke="${INK}" stroke-width=".9"/><path d="M${mx - 3.6},${my}H${mx + 3.6}M${mx},${my - 3.6}V${my + 3.6}" stroke="${INK}" stroke-width=".7"/>`;
        for (const cls of ['halo', '']) ink += `<text class="tick ${cls}" x="${right ? mx + 6 : mx - 6}" y="${my + 3}" text-anchor="${right ? 'start' : 'end'}" style="fill:${INK}">${esc(prose(m.s))}</text>`;
      }
      if (k === 0) ink += `<text class="tick" x="${x + 2}" y="${y + MH + 8}">around z →</text><text class="tick" x="${x - 2}" y="${y + 6}" text-anchor="end">+z</text><text class="tick" x="${x - 2}" y="${y + MH}" text-anchor="end">−z</text>`;
      y += MH + 22;
    }
    const series = R.groups.map((g, i) => ({ values: rows.filter(r => r.s === s && R.byId[r.object_id]?.group === g).map(r => r.out),
      line: INK, dash: ['', '3 2', '1 2'][i % 3], weight: .9 }));
    series.unshift({ values: mine.map(r => r.out), fill: colours[s], opacity: .6 });
    ink += hist({ x, y, w: MW, h: HH }, { series, lo: 0, hi: 1.2, bins: 24, label: k % COLS === 0 ? 'centre → edge' : '' }).svg;
    // The edge itself: a share of one.
    const ex = x + 2 + (1 / 1.2) * (MW - 4);
    ink += `<line x1="${ex}" x2="${ex}" y1="${y - 2}" y2="${y + HH - 22}" stroke="${MUTED}" stroke-dasharray="2 2" stroke-width=".7"/>`;
  });
  fig.ink(ink);
  fig.setCaption(`<b>${esc(number)}.</b> Where each structure lies in ${esc(R.byId[id].name)}, seen from its centre.
    ${dims === 3 ? `Top: every direction from the centre unrolled, around the z axis across and z up, so that equal areas are equal shares of all directions; each dot is an instance, larger for larger ones. ` : ''}
    ${dims === 3 ? 'Below' : 'For each structure'}: how far out each instance lies, as a share of the way from the centre to the ${esc(R.noun)}'s edge in its direction (dashed); this ${esc(R.noun)}'s filled${R.groups.length > 1 ? ', each group\'s as a line' : ', every ' + esc(R.noun) + '\'s as a line'}.`);
  return fig;
}
