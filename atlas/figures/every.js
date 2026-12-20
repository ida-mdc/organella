// The objects side by side, as a table: per group, objects at even steps along one measurement, a row each, with the object drawn
// whole beside it and its place among all objects on the measurements on which objects differ most.
import { Figure, esc } from '../kit/figure.js';
import { GROUP_MARK, scale } from '../kit/charts.js';
import { coarseShapesOf, viewOf, drawShapes, pooled as inParallel } from '../kit/cell.js';
import { INK, MUTED, RULE, pretty, fmt, fitName } from '../kit/style.js';

const W = 720, NAME = 124, GAP = 10, MAXROWS = 16, MAXCOLS = 6;
// The order columns are read in: the object itself, structures as a whole, instances, distances.
const ORDER = ['own', 'share', 'count', 'polar', 'inst', 'dist'];

export async function every(host, R, { number = 'Figure 5', colours, typical }) {
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  const sizeKey = R.metrics.find(m => m.key === `own:${R.sizeWord}`) ? `own:${R.sizeWord}` : R.metrics[0]?.key;
  let by = sizeKey;
  const draw = async () => {
    wrap.innerHTML = '';
    const fig = await build(wrap, R, { number, colours, typical, by });
    const sel = document.createElement('select');
    sel.innerHTML = R.metrics.map(m => `<option value="${esc(m.key)}" ${m.key === by ? 'selected' : ''}>by ${esc(m.structure === R.mask ? R.noun : pretty(m.structure))} ${esc(m.label)}</option>`).join('');
    sel.onchange = () => { by = sel.value; draw(); };
    fig.controls.prepend(sel, ' ');
  };
  await draw();
}

/** Of a group's objects with a value, `n` at even steps from lowest to highest; all of them when there are no more than n. */
// From WIDE objects on, the steps run from the 5th to the 95th percentile, so the ends are not pieces and strays.
const WIDE = 20;
function evenly(ids, values, n) {
  const s = ids.filter(id => Number.isFinite(values[id])).sort((a, b) => values[a] - values[b]);
  if (s.length <= n) return s;
  const [q0, q1] = s.length >= WIDE ? [.05, .95] : [0, 1], out = [];
  for (let k = 0; k < n; k++) { const id = s[Math.round((q0 + (q1 - q0) * k / (n - 1)) * (s.length - 1))]; if (!out.includes(id)) out.push(id); }
  return out;
}

/** How much objects differ on a measurement, against its middle: the middle half's width over the median. */
function spread(m) {
  const v = Object.values(m.values).filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length < 2) return 0;
  const q = p => v[Math.round(p * (v.length - 1))];
  return (q(.75) - q(.25)) / (Math.abs(q(.5)) || Math.abs(q(.75)) || 1);
}

/** Text in at most two lines of a width; the second cut short if it is still too long. */
function wrapped(t, width, charW) {
  const n = Math.floor(width / charW), words = String(t).split(' '), lines = [''];
  for (const w of words) {
    const cur = lines.at(-1);
    if (!cur || (cur + ' ' + w).length <= n || lines.length === 2) lines[lines.length - 1] = cur ? cur + ' ' + w : w;
    else lines.push(w);
  }
  return lines.map(l => l.length > n ? l.slice(0, n - 1) + '…' : l);
}

async function build(host, R, { number, colours, typical, by }) {
  const sortM = R.metrics.find(m => m.key === by);
  const groups = R.groups.length ? R.groups : [undefined];
  const per = Math.max(2, Math.min(12, Math.floor(MAXROWS / groups.length)));
  const rows = groups.map(g => ({ g, ids: evenly(R.objects.filter(o => o.group === g).map(o => o.object_id), sortM.values, per) }));
  const nIn = g => R.objects.filter(o => o.group === g).length;

  // The columns: the sorting measurement, then those on which objects differ most, at most one per structure until each has had one.
  const kind = m => m.key.split(':')[0];
  const pool = R.metrics.filter(m => m !== sortM && spread(m) > 0).sort((a, b) => spread(b) - spread(a));
  const cols = [sortM], used = new Set([sortM.structure]);
  for (const m of pool) if (cols.length < MAXCOLS && !used.has(m.structure)) { cols.push(m); used.add(m.structure); }
  for (const m of pool) if (cols.length < MAXCOLS && !cols.includes(m)) cols.push(m);
  const rest = cols.slice(1).sort((a, b) => ORDER.indexOf(kind(a)) - ORDER.indexOf(kind(b)));
  cols.splice(1, cols.length, ...rest);

  // Few rows: each object drawn larger.
  const nRows = rows.reduce((s, r) => s + r.ids.length, 0), TH = nRows <= 4 ? 120 : nRows <= 8 ? 80 : 54;
  const x0 = TH + GAP + NAME + GAP, cw = (W - x0) / cols.length;
  const HEAD = 44, GH = groups.length > 1 ? 20 : 0, RH = TH + 6;
  const H = HEAD + rows.reduce((s, r) => s + GH + r.ids.length * RH, 0) + 4;
  const fig = new Figure(host, { width: W, height: H, number, title: `${pretty(R.noun)}s side by side` });

  // Every drawn object at one scale, whole, its outline see-through so what it holds shows.
  const ids = rows.flatMap(r => r.ids);
  const shapes = await inParallel(ids, 8, id => coarseShapesOf(R, id, { budget: 40000 }));
  const views = shapes.map(s => viewOf(s, R.mask, 1, { dims: R.dims, margin: 1.02 }));
  const span = Math.max(...views.map(v => v.span));

  let ink = '';
  // Column heads: the structure in its colour, what is measured under it; the sorting one marked.
  cols.forEach((m, c) => {
    const x = x0 + c * cw, own = m.structure === R.mask;
    ink += `<text class="lab" x="${x}" y="10" style="font-size:9.5px;fill:${own ? INK : colours[m.structure] || INK}">${esc(fitName(own ? pretty(R.noun) : pretty(m.structure), cw - 6, 5.6))}</text>`
      + wrapped((m === sortM ? '↓ ' : '') + m.label, cw - 6, 4.4).map((t, i) => `<text class="sub" x="${x}" y="${21 + 9 * i}" style="font-size:8.5px">${esc(t)}</text>`).join('');
  });
  ink += `<line x1="0" x2="${W}" y1="${HEAD - 6}" y2="${HEAD - 6}" stroke="${RULE}" stroke-width=".8"/>`;

  // Each column's axis over every object of the dataset, so a dot's place reads against all of them.
  const axes = cols.map(m => {
    const v = Object.values(m.values).filter(Number.isFinite);
    const lo = Math.min(...v), hi = Math.max(...v), log = lo > 0 && hi / lo > 30;
    const q = p => { const s = v.slice().sort((a, b) => a - b); return s[Math.round(p * (s.length - 1))]; };
    return { x: c => scale(lo, hi, x0 + c * cw + 3, x0 + (c + 1) * cw - 16, log), q: [q(.05), q(.25), q(.75), q(.95)] };
  });

  let y = HEAD, k = 0;
  for (const { g, ids: gIds } of rows) {
    const gi = R.groups.indexOf(g), mark = GROUP_MARK[Math.max(0, gi) % GROUP_MARK.length];
    if (GH) {
      const more = nIn(g) > gIds.length ? `${gIds.length} of ${nIn(g)}, evenly spaced by ${sortM.label}` : '';
      ink += `<circle cx="4" cy="${y + 9}" r="3" fill="${mark.fill}" stroke="${mark.stroke}" stroke-width=".9"/>`
        + `<text class="lab" x="12" y="${y + 13}">${esc(g)}</text>`
        + (more ? `<text class="sub" x="${12 + String(g).length * 7 + 8}" y="${y + 13}">${esc(more)}</text>` : '');
      y += GH;
    }
    for (const id of gIds) {
      const o = R.byId[id], top = y, mid = y + TH / 2;
      if (k % 2 === 0) ink += `<rect x="${TH + GAP - 4}" y="${top - 2}" width="${W - TH - GAP + 4}" height="${RH - 2}" fill="#f3f1ec"/>`;
      const p = fig.panel3d({ x: 0, y: top, w: TH, h: TH }, { view: { ...views[k], span }, cut: false, bar: k === 0, turn: false });
      drawShapes(p, shapes[k], { mask: R.mask, colours, dims: R.dims, whole: Object.keys(shapes[k]), small: true,
        style: s => s === R.mask ? { opacity: .16 } : {} });
      // Its name, whether it is the typical one or cut by the volume's edge, and what its structures take up of it.
      const nx = TH + GAP;
      ink += `<text class="lab" x="${nx}" y="${top + 14}" style="font-size:9.5px">${esc(fitName(o.name, NAME, 5.3))}</text>`;
      const notes = [id === typical ? 'typical' : '', o.cut ? 'cut by the edge' : ''].filter(Boolean).join(', ');
      if (notes) ink += `<text class="sub" x="${nx}" y="${top + 25}" style="font-size:8.5px">${esc(notes)}</text>`;
      let bx = nx;
      const by0 = top + TH - 14;
      ink += `<rect x="${nx}" y="${by0}" width="${NAME - 8}" height="5" fill="none" stroke="${RULE}" stroke-width=".6"/>`;
      for (const s of R.structures) {
        if (s.name === R.mask) continue;
        const e = R.entities.find(e => e.object_id === id && e.entity_name === s.name);
        const share = (e?.[R.sizeWord === 'area' ? 'total_area' : 'total_volume'] ?? 0) / (o.size || Infinity);
        if (share > 0 && bx < nx + NAME - 8) { const w = Math.min(share * (NAME - 8), nx + NAME - 8 - bx); ink += `<rect x="${bx}" y="${by0}" width="${w}" height="5" fill="${colours[s.name]}"/>`; bx += w; }
      }
      // Each measurement: a tick for every object of the dataset, a dot for this one, its value under it.
      cols.forEach((m, c) => {
        const ax = axes[c], x = ax.x(c), v = m.values[id];
        const [p5, p25, p75, p95] = ax.q.map(x);
        ink += `<line x1="${x(x.lo)}" x2="${x(x.hi)}" y1="${mid}" y2="${mid}" stroke="${RULE}" stroke-width=".8"/>`
          + `<line x1="${p5}" x2="${p95}" y1="${mid}" y2="${mid}" stroke="#b9b5ad" stroke-width="1.4"/>`
          + `<rect x="${p25}" y="${mid - 3.5}" width="${Math.max(1, p75 - p25)}" height="7" fill="#dedbd4"/>`;
        if (!Number.isFinite(v)) { ink += `<text class="sub" x="${x0 + c * cw}" y="${mid + 15}" style="font-size:8.5px">none</text>`; return; }
        ink += `<circle cx="${x(v)}" cy="${mid}" r="3.4" fill="${mark.fill}" stroke="${mark.stroke}" stroke-width="1.1"/>`
          + `<text class="tick" x="${Math.min(x(v), x0 + (c + 1) * cw - 18)}" y="${mid + 15}" text-anchor="middle" style="font-size:8.5px">${esc(fmt(m.word === 'share' ? 100 * v : v))}${m.word === 'share' ? '%' : ''}</text>`;
      });
      y += RH; k++;
    }
  }
  fig.ink(ink);
  await fig.drawAll();
  const N = R.noun, some = rows.some(r => nIn(r.g) > r.ids.length);
  fig.setCaption(`<b>${esc(number)} | ${esc(pretty(N))}s side by side.</b> One row per ${esc(N)}${some ? `; in each group, ${per} ${esc(N)}s evenly spaced in ${esc(sortM.label)}, from the lowest to the highest or, where a group holds ${WIDE} or more, from its 5th to its 95th percentile` : `, in each group from the lowest to the highest ${esc(sortM.label)}`} (the menu sets the measurement).
    Left, the ${esc(N)} drawn whole at one scale${R.dims === 3 && R.mask ? `, its ${esc(pretty(R.mask).toLowerCase())} see-through` : ''}; beside it, its name and the fraction of its ${esc(R.sizeWord)} taken up by each structure.
    Each further column is one measurement over every ${esc(N)} of the dataset (grey: line from the 5th to the 95th percentile, box the middle half), the dot this ${esc(N)}, with its value below. After the first, the columns are the measurements on which ${esc(N)}s differ most, relative to their median.`);
  return fig;
}
