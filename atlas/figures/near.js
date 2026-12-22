// Who lies near whom: for each structure, a panel per structure it was measured against. In each panel, how far the
// structure's own voxels lie from the target, pooled over every object of a group (a line per group), drawn over how far every voxel
// of the objects lies from it (grey): where the line rises above the grey near zero, the structure gathers by its target.
import { Figure, esc } from '../kit/figure.js';
import { scale, axis, rebin, GROUP_MARK, groupKey } from '../kit/charts.js';
import { query, capNote, capLabel } from '../kit/data.js';
import { RULE, FAINT, pretty, prose, fmt, textHue, MUTED } from '../kit/style.js';

const W = 720;

export function canShowNear(R) { return R.has('distance_hist_counts') && R.has('baseline_hist_counts') && R.targets.length > 0; }

const arr = l => Array.from(l?.toArray ? l.toArray() : l, Number);

export async function near(host, R, { number, colours }) {
  // Every instance's histogram summed per object, structure and target (each object's range may differ, so not yet across objects).
  const own = await query(`WITH h AS (
      SELECT object_id, distance_entity AS s, distance_target AS t, distance_hist_min AS lo, distance_hist_max AS hi,
             CAST(distance_hist_counts AS BIGINT[]) AS c FROM ${R.src}
      WHERE row_type = 'distance' AND distance_hist_counts IS NOT NULL),
    u AS (SELECT object_id, s, t, lo, hi, i, c[i] AS v FROM h, LATERAL (SELECT unnest(generate_series(1, len(h.c))) AS i))
    SELECT object_id, s, t, lo, hi, list(v::DOUBLE ORDER BY i) AS counts FROM (SELECT object_id, s, t, lo, hi, i, sum(v) AS v FROM u GROUP BY ALL) GROUP BY ALL`);
  const base = (await query(`SELECT object_id, baseline_target AS t, baseline_hist_counts AS counts, baseline_hist_min AS lo, baseline_hist_max AS hi
    FROM ${R.src} WHERE row_type = 'baseline'`)).map(b => ({ ...b, counts: JSON.parse(b.counts) }));
  const excluded = R.has('baseline_excluded') ? (await query(`SELECT DISTINCT baseline_excluded AS e FROM ${R.src} WHERE row_type = 'baseline' AND baseline_excluded IS NOT NULL`))[0]?.e : null;
  const order = n => R.structures.findIndex(x => x.name === n);
  const pairs = own.filter(r => r.t !== R.mask && r.s !== r.t).map(r => ({ ...r, counts: arr(r.counts) }));
  const rowsS = [...new Set(pairs.map(p => p.s))].sort((a, b) => order(a) - order(b));
  const colsT = [...new Set(pairs.map(p => p.t))].sort((a, b) => order(a) - order(b));
  if (!rowsS.length || !colsT.length) return null;
  const groups = R.groups.length ? R.groups : [''];
  const groupOf = id => Math.max(0, R.groups.indexOf(R.byId[id]?.group));
  for (const f of R.files) f.ids ??= new Set(f.objects.map(o => o.object_id));

  // Each target's distance axis: out to where 99% of every voxel of the objects has fallen; marked when the run capped distances there.
  const axisOf = {};
  const vox = Math.max(0, ...R.objects.flatMap(o => [o.pixel_size_x, o.pixel_size_y, R.dims === 3 ? o.pixel_size_z : 0]).filter(Number.isFinite));
  for (const t of colsT) {
    const bs = base.filter(b => b.t === t);
    let hi = Math.max(...pairs.filter(p => p.t === t).map(p => p.hi), ...bs.map(b => b.hi));
    if (bs.length) {
      const top = Math.max(...bs.map(b => b.hi)), pooled = new Array(200).fill(0);
      for (const b of bs) rebin(b.counts, b.lo, b.hi, 0, top, 200).forEach((v, i) => pooled[i] += v);
      const tot = pooled.reduce((a, v) => a + v, 0); let run = 0;
      for (let i = 0; i < 200; i++) { run += pooled[i]; if (run >= tot * .99) { hi = Math.min(hi, (i + 1) / 200 * top); break; } }
    }
    // As many bins as the coarsest histogram has over the axis, so no bin is made of a different number of source bins than its neighbours.
    const widths = pairs.filter(p => p.t === t).map(p => (p.hi - p.lo) / p.counts.length);
    const capped = R.reach != null && (pairs.some(p => p.t === t && p.hi >= R.reach * .999) || bs.some(b => b.hi >= R.reach * .999));
    // Capped, the last source bin holds the distances recorded at the cap and goes to the column beside the panel; the axis ends
    // where the bin before it ends, so the panel's last bin is never left half empty.
    if (capped) hi = Math.min(hi, R.reach - Math.max(...widths, ...bs.map(b => (b.hi - b.lo) / b.counts.length), 0));
    // Bins at least one voxel edge wide: distances on a voxel grid take few distinct values, and finer bins alternate between holding
    // one of them and none.
    const n = Math.max(6, Math.min(20, Math.floor(hi / Math.max(...widths, vox, hi / 20))));
    axisOf[t] = { hi, capped, n };
  }
  // Counts onto the panel's bins as shares of their total; what lies past the panel's axis, the cap's bin with it, apart.
  const share = (counts, lo, hiR, t) => {
    const { hi, n } = axisOf[t], tot = counts.reduce((a, v) => a + v, 0) || 1, cut = R.reach != null && hiR >= R.reach * .999;
    const c = rebin(cut ? counts.slice(0, -1) : counts, lo, cut ? hiR - (hiR - lo) / counts.length : hiR, 0, hi, n);
    const sh = c.map(v => v / tot);
    // What the panel does not show: past its axis, and past the cap.
    return { sh, far: Math.max(0, 1 - sh.reduce((a, v) => a + v, 0)) };
  };
  // Pooled per group: every object's counts added before they are made shares, so an object counts by its voxels.
  const pooledShare = (rows, t) => {
    const sum = new Array(axisOf[t].n).fill(0); let far = 0, tot = 0;
    for (const r of rows) {
      const n = r.counts.reduce((a, v) => a + v, 0), s = share(r.counts, r.lo, r.hi, t);
      s.sh.forEach((v, i) => sum[i] += v * n); far += s.far * n; tot += n;
    }
    return tot ? { sh: sum.map(v => v / tot), far: far / tot } : null;
  };

  // Each structure has a heading and under it a panel for each of its own targets only, three to a line, so no space stands empty.
  const PER = 3, GAP = 26, YL = 14, PW = (W - YL - (PER - 1) * GAP) / PER, PT = 16, PLOT = 96, PB = 30, PANEL = PT + PLOT + PB, HEADH = 22;
  const top = groups.length > 1 ? 44 : 30;
  // A target that holds the structure (every voxel of it at distance zero, as for a filled cell mask) has nothing to show.
  const inside = (s, t) => { const p = pooledShare(pairs.filter(r => r.s === s && r.t === t), t); return p && p.sh[0] >= .98; };
  const targetsOf = s => colsT.filter(t => pairs.some(p => p.s === s && p.t === t) && !inside(s, t));
  const blocks = []; let yy = top;
  for (const s of rowsS) { const n = targetsOf(s).length; if (!n) continue; blocks.push({ s, y: yy }); yy += HEADH + Math.ceil(n / PER) * PANEL + 6; }
  const H = yy + 4;
  const fig = new Figure(host, { width: W, height: H, number, title: `${R.dims === 2 ? 'Pixel' : 'Voxel'} proximity between structures` });
  if (R.manyPerFile) fig.toggle('near', 'perfile', 'a line per file');
  const VX = R.dims === 2 ? 'pixel' : 'voxel';
  const greyText = `every ${VX} of the ${R.noun}s${excluded ? ` outside the ${prose(excluded)}` : ''}`;
  let ink = `<rect x="0" y="4" width="14" height="7" fill="${FAINT}"/><text class="sub" x="18" y="11">${esc(greyText)}</text>`
    + `<line x1="${30 + greyText.length * 4.6}" x2="${44 + greyText.length * 4.6}" y1="7.5" y2="7.5" stroke="#6b7380" stroke-width="1.3"/><text class="sub" x="${48 + greyText.length * 4.6}" y="11">the structure's own ${VX}s</text>`;
  if (groups.length > 1) ink += groupKey(0, 26, R.groups);

  blocks.forEach(({ s, y: by }) => {
    ink += `<rect x="0" y="${by + 6}" width="8" height="8" rx="1.5" fill="${colours[s]}"/><text class="name" x="12" y="${by + 14}">${esc(pretty(s))}</text>`
      + `<line x1="0" x2="${W}" y1="${by + 19}" y2="${by + 19}" stroke="${RULE}" stroke-width=".6"/>`;
    targetsOf(s).forEach((t, j) => {
      const x0 = YL + (j % PER) * (PW + GAP), y = by + HEADH + Math.floor(j / PER) * PANEL + PT, h = PLOT;
      ink += `<text class="lab" x="${x0}" y="${y - 4}">to ${esc(prose(t))}</text>`;
      ink += `<line x1="${x0}" x2="${x0}" y1="${y}" y2="${y + h}" stroke="${RULE}" stroke-width=".8"/>`
        + `<text class="tick" transform="translate(${x0 - 9},${y + h / 2}) rotate(-90)" text-anchor="middle">share of ${VX}s</text>`;
      const mine = pairs.filter(p => p.s === s && p.t === t);
      const { hi, capped } = axisOf[t], CW = capped ? 40 : 0;
      const x = scale(0, hi, x0 + 2, x0 + PW - 2 - (capped ? CW + 6 : 0));
      const ref = pooledShare(base.filter(b => b.t === t), t);
      const lines = groups.map((g, k) => pooledShare(mine.filter(r => groupOf(r.object_id) === k), t));
      // Where a file holds many objects, each file's objects pooled: a thin line under the groups', in its group's dash.
      const fileLines = R.manyPerFile ? R.files.map(f => ({ k: groupOf(f.objects[0]?.object_id), l: pooledShare(mine.filter(r => f.ids.has(r.object_id)), t) })) : [];
      const peak = Math.max(...lines.filter(Boolean).flatMap(l => l.sh), ...(ref?.sh || [0])) || 1, bw = (x(hi) - x(0)) / axisOf[t].n;
      const path = (sh, close) => { let d = `M${x(0)},${y + h}`; sh.forEach((v, k) => { const yy = y + h - v / peak * h; d += `L${x(0) + k * bw},${yy}L${x(0) + (k + 1) * bw},${yy}`; }); return d + (close ? `L${x(hi)},${y + h}Z` : ''); };
      if (ref) ink += `<path d="${path(ref.sh, true)}" fill="${FAINT}"/>`;
      // The y axis: zero and the tallest bin, as a percentage of the voxels.
      for (const v of [0, peak]) ink += `<line x1="${x0 - 2}" x2="${x0}" y1="${y + h - v / peak * h}" y2="${y + h - v / peak * h}" stroke="${MUTED}" stroke-width=".6"/>`
        + `<text class="tick" x="${x0 + 2}" y="${y + h - v / peak * h + (v ? 7 : -2)}" style="font-size:7px">${v ? `${+(100 * v).toPrecision(2)}%` : ''}</text>`;
      fileLines.forEach(({ k, l }) => { if (l) ink += `<path class="perfile" d="${path(l.sh.map(v => Math.min(v, peak)), false)}" fill="none" stroke="${colours[s]}" stroke-opacity=".45" stroke-width=".6" stroke-dasharray="${GROUP_MARK[k % GROUP_MARK.length].dash}"/>`; });
      lines.forEach((l, k) => { if (l) ink += `<path d="${path(l.sh, false)}" fill="none" stroke="${groups.length > 4 ? GROUP_MARK[k % GROUP_MARK.length].line : colours[s]}" stroke-width="1.3" stroke-dasharray="${GROUP_MARK[k % GROUP_MARK.length].dash}"/>`; });
      ink += axis(x, null, '', { y: y + h, ticks: 3 }) + `<text class="tick" x="${x(hi)}" y="${y + h + 22}" text-anchor="end">distance to ${esc(prose(t))}, ${esc(R.unit)}${esc(capLabel(R))}</text>`;
      if (capped) {
        // Past the axis the distances are not shown, only how much lies farther: a column set apart by a dashed break, headed by the
        // distance it starts at, with the share of the voxels for every voxel (grey) and for the structure in each group, as a small
        // bar from 0 to 100% under its number.
        const cx = x(hi) + 8, pct = v => v < .005 ? '0%' : `${v >= .095 ? Math.round(100 * v) : (100 * v).toPrecision(1)}%`;
        ink += `<line x1="${cx - 4}" x2="${cx - 4}" y1="${y - 6}" y2="${y + h}" stroke="${MUTED}" stroke-width=".6" stroke-dasharray="2 2"/>`
          + `<text class="tick" x="${cx}" y="${y - 6}">farther</text><text class="tick" x="${cx}" y="${y + 2}">than ${esc(fmt(hi))} ${esc(R.unit)}</text>`;
        // Each row: its key and number, and under them a bar from 0 to 100% of the column's width.
        // Rows close up to fit every group in the panel's height; packed tight, a row is its bar alone.
        let ty = y + 13;
        const nrow = lines.filter(Boolean).length + (ref ? 1 : 0), step = Math.min(15, (h + 4 - 13) / nrow), words = step >= 12;
        const row = (key, v, fill, stroke, colour) => {
          if (!words) { ink += key(ty + 3) + `<rect x="${cx + 9}" y="${ty - 1}" width="${CW - 9}" height="3" fill="#eeebe5"/><rect x="${cx + 9}" y="${ty - 1}" width="${Math.max(.6, (CW - 9) * v)}" height="3" fill="${fill}" stroke="${stroke}" stroke-width=".5"/>`; ty += step; return; }
          ink += key(ty) + `<text class="tick" x="${cx + 9}" y="${ty}" style="fill:${colour}">${pct(v)}</text>`
            + `<rect x="${cx}" y="${ty + 2}" width="${CW}" height="3.5" fill="#eeebe5"/><rect x="${cx}" y="${ty + 2}" width="${Math.max(.6, CW * v)}" height="3.5" fill="${fill}" stroke="${stroke}" stroke-width=".6"/>`;
          ty += step;
        };
        if (ref) row(yy => `<rect x="${cx}" y="${yy - 6}" width="6" height="6" fill="${FAINT}"/>`, ref.far, '#c9c4ba', 'none', MUTED);
        lines.forEach((l, k) => {
          if (!l) return;
          const m = GROUP_MARK[k % GROUP_MARK.length];
          row(yy => groups.length > 1 ? `<circle cx="${cx + 3}" cy="${yy - 3}" r="2.3" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".8"/>` : `<rect x="${cx}" y="${yy - 4}" width="6" height="2" fill="${colours[s]}"/>`,
            l.far, groups.length > 4 ? m.line : k === 0 || groups.length === 1 ? colours[s] : '#fff', groups.length > 4 ? m.line : colours[s], textHue(colours[s]));
        });
      }
    });
  });

  fig.ink(ink);
  const capped = Object.values(axisOf).some(a => a.capped);
  const V = R.dims === 2 ? 'pixel' : 'voxel';
  fig.setCaption(`<b>${esc(number)} | ${R.dims === 2 ? 'Pixel' : 'Voxel'} proximity between structures.</b> Each panel shows the distribution of distances from the ${V}s of a structure to one target structure${groups.length > 4 ? ' (a line of its own colour per group)' : groups.length > 1 ? ' (solid and dashed lines: groups)' : ''}, compared with the distribution for all ${V}s of the ${esc(R.noun)}s (grey).${R.manyPerFile ? ` The option “a line per file” adds thin lines that each pool the ${esc(R.noun)}s of one file.` : ''}${capped ? ' The column right of the dashed line gives the fraction beyond the axis range.' : ''}` + capNote(R));
  return fig;
}
