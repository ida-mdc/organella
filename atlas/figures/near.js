// Who lies near whom: for each structure (rows) and each structure it was measured against (columns), how far its own
// voxels lie from that target, drawn over how far every voxel of the object lies from it. Both are counts of voxels, so
// the grey is what any place in the object would give.
import { Figure, esc } from '../kit/figure.js';
import { scale, axis, rebin, chip } from '../kit/charts.js';
import { q, query } from '../kit/data.js';
import { INK, MUTED, RULE, FAINT, pretty, prose } from '../kit/style.js';

const W = 720, N = 40;

export function canShowNear(R) { return R.has('distance_hist_counts') && R.has('baseline_hist_counts') && R.targets.length > 0; }

export async function near(host, R, { id, number, colours }) {
  const own = await query(`WITH h AS (
      SELECT distance_entity AS s, distance_target AS t, distance_hist_min AS lo, distance_hist_max AS hi,
             CAST(distance_hist_counts AS BIGINT[]) AS c
      FROM ${R.src} WHERE row_type = 'distance' AND object_id = ${q(id)} AND distance_hist_counts IS NOT NULL)
    SELECT s, t, min(lo) AS lo, max(hi) AS hi, list(c) AS cs FROM h GROUP BY s, t`);
  const base = await R.baseline(id);
  const excluded = R.has('baseline_excluded') ? (await query(`SELECT DISTINCT baseline_excluded AS e FROM ${R.src} WHERE row_type = 'baseline' AND object_id = ${q(id)}`))[0]?.e : null;
  // Element-wise sums of every instance's counts: the structure's own voxels at each distance.
  const pairs = own.map(r => {
    const lists = (r.cs?.toArray ? r.cs.toArray() : r.cs).map(l => Array.from(l?.toArray ? l.toArray() : l, Number));
    const sum = new Array(lists[0]?.length || 0).fill(0);
    for (const l of lists) l.forEach((v, i) => { sum[i] += v; });
    return { s: r.s, t: r.t, lo: r.lo, hi: r.hi, counts: sum };
  }).filter(p => p.t !== R.mask && p.counts.some(v => v > 0));
  const rowsS = [...new Set(pairs.map(p => p.s))].sort((a, b) => R.structures.findIndex(x => x.name === a) - R.structures.findIndex(x => x.name === b));
  const colsT = [...new Set(pairs.map(p => p.t))].sort((a, b) => R.structures.findIndex(x => x.name === a) - R.structures.findIndex(x => x.name === b));
  const bOf = Object.fromEntries(base.map(b => [b.t, { counts: JSON.parse(b.counts), lo: b.lo, hi: b.hi }]));

  // One panel per target, four to a row; in each, every structure measured against it over the object's own grey.
  const COLS = Math.min(4, Math.max(2, colsT.length)), GAP = 16, PW = (W - (COLS - 1) * GAP) / COLS, PH = Math.max(70, PW * .45);
  const top = 30, RH = PH + 44, H = top + Math.ceil(colsT.length / COLS) * RH;
  const fig = new Figure(host, { width: W, height: H, number, title: 'Who lies near whom' });
  let ink = '', kx = 0;
  ink += `<rect x="0" y="4" width="14" height="7" fill="${FAINT}"/><text class="sub" x="18" y="11">every voxel of the ${esc(R.noun)}${excluded ? ` outside the ${esc(prose(excluded))}` : ''}</text>`;
  kx = 30 + (24 + R.noun.length + (excluded ? 13 + prose(excluded).length : 0)) * 4.6;
  for (const s of rowsS) { ink += chip(kx, 11, colours[s], pretty(s), { cls: 'sub' }); kx += 18 + pretty(s).length * 4.6; }
  ink += `<text class="sub" x="${kx}" y="11">: the structure's own voxels</text>`;

  colsT.forEach((t, j) => {
    const x0 = (j % COLS) * (PW + GAP), y = top + Math.floor(j / COLS) * RH + 14, h = PH - 22;
    ink += `<text class="lab" x="${x0}" y="${y - 4}">to ${esc(prose(t))}</text>`;
    // The distance axis runs to where nearly every voxel of the object has fallen.
    const b = bOf[t];
    let hi = Math.max(...pairs.filter(p => p.t === t).map(p => p.hi));
    if (b) {
      const tot = b.counts.reduce((a, v) => a + v, 0); let run = 0;
      for (let i = 0; i < b.counts.length; i++) { run += b.counts[i]; if (run >= tot * .99) { hi = Math.min(hi, b.lo + (i + 1) * (b.hi - b.lo) / b.counts.length); break; } }
    }
    // A distance past the cap reads as the cap, so the last bar of a histogram that reaches it holds every voxel further away:
    // that bar is set apart at the right, under "further", and the scale is set by the others.
    const capped = R.reach != null && hi >= R.reach * .999, CW = capped ? 20 : 0;
    const x = scale(0, hi, x0 + 2, x0 + PW - 2 - (capped ? CW + 10 : 0));
    // As fine as the coarsest histogram drawn here, so the grey is not finer than what it is set against.
    const widths = pairs.filter(p => p.t === t).map(p => (p.hi - p.lo) / p.counts.length);
    const n = Math.max(4, Math.min(N, Math.round(hi / Math.max(...widths, hi / N))));
    const atCap = (counts, hiR) => capped && hiR >= R.reach * .999;
    const share = (counts, lo, hiR) => {
      const tot = counts.reduce((a, v) => a + v, 0) || 1, cut = atCap(counts, hiR);
      const c = rebin(cut ? counts.slice(0, -1) : counts, lo, cut ? hiR - (hiR - lo) / counts.length : hiR, 0, hi, n);
      return { sh: c.map(v => v / tot), far: cut ? counts.at(-1) / tot : 0 };
    };
    const ref = b ? share(b.counts, b.lo, b.hi) : null;
    const mine = rowsS.filter(s => s !== t).map(s => ({ s, p: pairs.find(p => p.s === s && p.t === t) })).filter(m => m.p).map(m => ({ s: m.s, ...share(m.p.counts, m.p.lo, m.p.hi) }));
    const peak = Math.max(...mine.flatMap(m => m.sh), ...(ref?.sh || [0])) || 1, bw = (x(hi) - x(0)) / n;
    const path = (sh, close) => { let d = `M${x(0)},${y + h}`; sh.forEach((v, k) => { const yy = y + h - v / peak * h; d += `L${x(0) + k * bw},${yy}L${x(0) + (k + 1) * bw},${yy}`; }); return d + (close ? `L${x(hi)},${y + h}Z` : ''); };
    if (ref) ink += `<path d="${path(ref.sh, true)}" fill="${FAINT}"/>`;
    for (const m of mine) ink += `<path d="${path(m.sh, true)}" fill="${colours[m.s]}" fill-opacity="${mine.length > 1 ? .22 : .4}"/><path d="${path(m.sh, false)}" fill="none" stroke="${colours[m.s]}" stroke-width="1.1"/>`;
    ink += axis(x, null, `${R.unit}`, { y: y + h, ticks: 3 });
    if (capped) {
      // Further than the cap: one bar each, on the same scale, cut at the panel's top with a break where it is taller.
      const cx = x(hi) + 10, top = y;
      const bar = (v, fill, stroke, op) => {
        const tall = v / peak * h, hh = Math.min(h, tall);
        return `<rect x="${cx}" y="${y + h - hh}" width="${CW}" height="${hh}" fill="${fill}" fill-opacity="${op}" stroke="${stroke || 'none'}" stroke-width="1.1"/>`
          + (tall > h ? `<path d="M${cx - 2},${top + 5}l${CW + 4},-3M${cx - 2},${top + 8}l${CW + 4},-3" stroke="#fbfaf7" stroke-width="1.6"/>` : '');
      };
      if (ref?.far) ink += bar(ref.far, FAINT, null, 1);
      for (const m of mine) if (m.far) ink += bar(m.far, colours[m.s], colours[m.s], mine.length > 1 ? .22 : .4);
      ink += `<line x1="${cx}" x2="${cx + CW}" y1="${y + h}" y2="${y + h}" stroke="${RULE}" stroke-width=".8"/><text class="tick" x="${cx + CW / 2}" y="${y + h + 21}" text-anchor="middle">further</text>`;
    }
  });
  fig.ink(ink);
  fig.setCaption(`<b>${esc(number)}.</b> How far the voxels of each structure lie from each structure it was measured against, one panel per target, in ${esc(R.byId[id].name)}, each as a share of its own voxels;
    behind each, in grey, the same for every voxel of the ${esc(R.noun)}${excluded ? ` outside the ${esc(prose(excluded))}` : ''}. Each panel has its own distance axis, out to where nearly every voxel of the ${esc(R.noun)} has fallen; the bar set apart at the right holds the voxels further than the distance cap, cut short where it is taller than the panel.`);
  return fig;
}
