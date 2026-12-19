// Every object, at one scale, in group order: what each looks like, what its structures take up, and the
// measurement on which it lies furthest from the others.
import { Figure, esc } from '../kit/figure.js';
import { GROUP_MARK } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { INK, MUTED, RULE, pretty, prose } from '../kit/style.js';

const W = 720, MAXN = 24;

export async function every(host, R, { number = 'Figure 4', colours, typical }) {
  // The objects shown: all of them when they fit, else the typical one and those that stand out most.
  const unusual = R.unusual();
  let ids = R.objects.map(o => o.object_id);
  if (ids.length > MAXN) ids = [typical, ...unusual.map(u => u.id).filter(i => i !== typical)].slice(0, MAXN);
  ids.sort((a, b) => R.groups.indexOf(R.byId[a].group) - R.groups.indexOf(R.byId[b].group) || a.localeCompare(b));
  const cols = ids.length <= 4 ? ids.length : ids.length <= 8 ? 4 : 6;
  const gap = 10, tw = (W - (cols - 1) * gap) / cols, th = tw * (cols <= 4 ? .8 : 1), below = 44;
  const rows = Math.ceil(ids.length / cols), H = rows * (th + below + 12);
  const fig = new Figure(host, { width: W, height: H, number, title: `Every ${R.noun}` });

  const shapes = [];
  for (const id of ids) shapes.push(await shapesOf(R, id));
  const views = shapes.map(s => viewOf(s, R.mask, tw / th, { dims: R.dims, margin: 1.02 }));
  const span = Math.max(...views.map(v => v.span));
  const byId = Object.fromEntries(unusual.map(u => [u.id, u]));
  const metricOf = Object.fromEntries(R.metrics.map(m => [m.key, m]));
  const sizeKey = R.dims === 2 ? 'total_area' : 'total_volume';
  let ink = '';
  ids.forEach((id, i) => {
    const x = (i % cols) * (tw + gap), y = Math.floor(i / cols) * (th + below + 12);
    const p = fig.panel3d({ x, y, w: tw, h: th }, { view: { ...views[i], span }, cut: R.dims === 3, slab: span * .16, bar: i === 0 });
    drawShapes(p, shapes[i], { mask: R.mask, colours, dims: R.dims });
    const o = R.byId[id], g = R.groups.indexOf(o.group), m = GROUP_MARK[g % GROUP_MARK.length];
    let yy = y + th + 10;
    ink += (R.groups.length > 1 ? `<circle cx="${x + 3}" cy="${yy - 3}" r="2.6" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".9"/>` : '')
      + `<text class="lab" x="${x + (R.groups.length > 1 ? 9 : 0)}" y="${yy}" style="font-size:9.5px">${esc(R.byId[id].name)}</text>`
      + (id === typical ? `<text class="sub" x="${x + tw}" y="${yy}" text-anchor="end">typical</text>` : '');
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
    const top = byId[id]?.extremes?.[0];
    if (top) {
      const mm = metricOf[top.k], vals = Object.values(mm.values).sort((a, b) => a - b), mine = mm.values[id];
      const end = mine >= vals[vals.length - 1] ? 'highest' : mine <= vals[0] ? 'lowest' : mine > vals[Math.floor(vals.length / 2)] ? 'high' : 'low';
      // Each line cut to the tile's width, so a long name does not run into the next tile.
      const fit = t => t.length * 4.7 <= tw ? t : t.slice(0, Math.max(4, Math.floor(tw / 4.7) - 1)) + '…';
      ink += `<text class="sub" x="${x}" y="${yy + 15}">${esc(fit(`${end} ${prose(mm.structure)}`))}</text>`
        + `<text class="sub" x="${x}" y="${yy + 25}">${esc(fit(mm.word === 'share' ? 'share' : mm.label))}</text>`;
    }
  });
  fig.ink(ink);
  await fig.drawAll();
  fig.setCaption(`<b>${esc(number)}.</b> ${ids.length < R.objects.length ? `The typical ${esc(R.noun)} and those furthest from the middle` : `Every ${esc(R.noun)}`}, drawn at one scale${R.dims === 3 ? ', cut open' : ''}, in group order.
    The bar under each is the ${esc(R.noun)} as a whole and what each structure takes up of it; below it, the measurement on which that ${esc(R.noun)} lies furthest from the others, and at which end.`);
  return fig;
}
