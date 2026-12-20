// Every object, at one scale, in group order: what each looks like, what its structures take up, and the
// measurement on which it lies furthest from the others.
import { Figure, esc } from '../kit/figure.js';
import { GROUP_MARK } from '../kit/charts.js';
import { packByGroup, rowTops, groupHeading, bestCols } from '../kit/layout.js';
import { shapesOf, coarseShapesOf, viewOf, drawShapes, pooled as inParallel } from '../kit/cell.js';
import { INK, MUTED, RULE, pretty, prose, fitName } from '../kit/style.js';

// Up to MAXN objects all are shown, past COMPACT in a gallery of small tiles; more than MAXN are sampled by size.
const W = 720, MAXN = 72, COMPACT = 24, NOTED = 8;
const SIZES = [[.05, 'small'], [.25, 'smaller than most'], [.5, 'median size'], [.75, 'larger than most'], [.95, 'large']];

export async function every(host, R, { number = 'Figure 4', colours, typical }) {
  // The objects shown: all of them when they fit, else the typical one and those that stand out most.
  const unusual = R.unusual();
  let ids = R.objects.map(o => o.object_id);
  // Too many to show: a row per group, five of its objects at fixed places along its own size distribution.
  const sampled = ids.length > MAXN;
  const place = {};
  if (sampled) {
    ids = [];
    for (const g of R.groups.slice(0, 6)) {
      const os = R.objects.filter(o => o.group === g && o.size > 0).sort((a, b) => a.size - b.size);
      SIZES.forEach(([q, word]) => { const o = os[Math.round(q * (os.length - 1))]; if (o && !place[o.object_id]) { ids.push(o.object_id); place[o.object_id] = word; } });
    }
  }
  const compact = !sampled && ids.length > COMPACT;
  // The gallery is laid out by group, each under its name; the other layouts mark a group by its dot.
  const headed = compact && R.groups.length > 1, head = headed ? 16 : 0, groupOf = id => R.byId[id].group;
  // A gallery takes the column count that packs its groups into the fewest rows.
  const cols = sampled ? SIZES.length : compact ? (headed ? bestCols(ids, [10, 12, 8], groupOf) : 10) : ids.length <= 4 ? ids.length : ids.length <= 8 ? 4 : 6;
  const gap = compact ? 6 : 10, tw = (W - (cols - 1) * gap) / cols, th = tw * (cols <= 4 ? .8 : 1), below = compact ? 16 : 44;
  // In the gallery only the objects furthest from the others say on what.
  const noted = new Set(unusual.slice(0, NOTED).map(u => u.id));
  const slots = headed ? packByGroup(ids, cols, groupOf) : ids.map((id, k) => ({ item: id, col: k % cols, row: Math.floor(k / cols), first: false }));
  // A gallery row is taller only where a tile in it says more than its name.
  const lines = id => (id === typical && compact ? 1 : 0) + (compact && noted.has(id) ? 2 : 0);
  const extra = r => compact ? 10 * Math.max(0, ...slots.filter(s => s.row === r).map(s => lines(s.item))) : 0;
  const tops = rowTops(slots, r => th + below + 12 + extra(r), head), H = tops.at(-1);
  const fig = new Figure(host, { width: W, height: H, number, title: sampled ? `${pretty(R.noun)}s, small to large` : `Every ${R.noun}` });

  // A gallery of small tiles draws each object from the coarse levels of its tilesets, so many objects do not mean reading every mesh.
  const shapes = await inParallel(ids, 8, id => compact ? coarseShapesOf(R, id, { budget: 300000 / ids.length }) : shapesOf(R, id));
  const views = shapes.map(s => viewOf(s, R.mask, tw / th, { dims: R.dims, margin: 1.02 }));
  const span = Math.max(...views.map(v => v.span));
  const byId = Object.fromEntries(unusual.map(u => [u.id, u]));
  const metricOf = Object.fromEntries(R.metrics.map(m => [m.key, m]));
  const sizeKey = R.dims === 2 ? 'total_area' : 'total_volume';
  let ink = '';
  ids.forEach((id, i) => {
    const sl = slots[i], x = sl.col * (tw + gap), y = tops[sl.row] + (slots.some(t => t.row === sl.row && t.first) ? head : 0);
    if (sl.first) ink += groupHeading(slots, sl, x, y - 5, tw, gap);
    const p = fig.panel3d({ x, y, w: tw, h: th }, { view: { ...views[i], span }, cut: R.dims === 3, slab: span * .16, bar: i === 0 });
    drawShapes(p, shapes[i], { mask: R.mask, colours, dims: R.dims });
    const o = R.byId[id], g = R.groups.indexOf(o.group), m = GROUP_MARK[g % GROUP_MARK.length];
    let yy = y + th + 10;
    ink += (R.groups.length > 1 && !headed ? `<circle cx="${x + 3}" cy="${yy - 3}" r="2.6" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".9"/>` : '')
      + `<text class="lab" x="${x + (R.groups.length > 1 && !headed ? 9 : 0)}" y="${yy}" style="font-size:9.5px">${esc(fitName(R.byId[id].name, tw - (R.groups.length > 1 && !headed ? 9 : 0) - (id === typical && !compact ? 34 : 0), 5.4))}</text>`
      + (id === typical ? (compact ? `<text class="sub" x="${x}" y="${yy + 16}">typical</text>` : `<text class="sub" x="${x + tw}" y="${yy}" text-anchor="end">typical</text>`) : '')
      + (sampled ? `<text class="sub" x="${x}" y="${yy + 20}">${esc(place[id])}${i % cols === 0 && o.group ? ` in ${esc(o.group)}` : ''}</text>` : '');
    // What the structures take up, as parts of the whole object.
    yy += 5;
    let bx = x;
    ink += `<rect x="${x}" y="${yy}" width="${tw}" height="5" fill="none" stroke="${RULE}" stroke-width=".6"/>`;
    for (const s of R.structures) {
      if (s.name === R.mask) continue;
      const e = R.entities.find(e => e.object_id === id && e.entity_name === s.name);
      const share = (e?.[sizeKey] ?? 0) / (o.size || Infinity);
      if (share > 0 && bx < x + tw) { const w = Math.min(share, 1, (x + tw - bx) / tw) * tw; ink += `<rect x="${bx}" y="${yy}" width="${w}" height="5" fill="${colours[s.name]}"/>`; bx += w; }
    }
    // The measurement on which this object lies furthest from the middle, said as which end it is at.
    const top = !sampled && (!compact || noted.has(id)) && byId[id]?.extremes?.[0];
    if (top) {
      const mm = metricOf[top.k], vals = Object.values(mm.values).sort((a, b) => a - b), mine = mm.values[id];
      const end = mine >= vals[vals.length - 1] ? 'highest' : mine <= vals[0] ? 'lowest' : mine > vals[Math.floor(vals.length / 2)] ? 'high' : 'low';
      // Each line cut to the tile's width, so a long name does not run into the next tile.
      const fit = t => t.length * 4.7 <= tw ? t : t.slice(0, Math.max(4, Math.floor(tw / 4.7) - 1)) + '…';
      const dy = id === typical && compact ? 10 : 0;
      ink += `<text class="sub" x="${x}" y="${yy + 15 + dy}">${esc(fit(`${end} ${prose(mm.structure)}`))}</text>`
        + `<text class="sub" x="${x}" y="${yy + 25 + dy}">${esc(fit(mm.word === 'share' ? 'share' : mm.label))}</text>`;
    }
  });
  fig.ink(ink);
  await fig.drawAll();
  fig.setCaption(sampled
    ? `<b>${esc(number)} | ${esc(R.noun.charAt(0).toUpperCase() + R.noun.slice(1))}s across the range of sizes.</b> Five ${esc(R.noun)}s per group, at the 5th, 25th, 50th, 75th and 95th percentiles of the group's ${esc(R.sizeWord)}, drawn at one scale${R.dims === 3 ? ' and cut open' : ''}.
    The bar under each ${esc(R.noun)} shows its ${esc(R.sizeWord)} and the fraction taken up by each structure.`
    : `<b>${esc(number)} | Every ${esc(R.noun)}.</b> All ${esc(R.noun)}s, drawn at one scale${R.dims === 3 ? ' and cut open' : ''}, by group.
    The bar under each shows its ${esc(R.sizeWord)} and the fraction taken up by each structure; below it${compact ? `, for the ${NOTED} ${esc(R.noun)}s that differ most from the rest,` : ','} the measurement on which the ${esc(R.noun)} lies farthest from the others, and in which direction.`);
  return fig;
}
