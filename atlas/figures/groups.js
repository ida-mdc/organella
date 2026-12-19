// What differs between groups: the typical object of each group drawn side by side at one scale, and beside them
// the measurements ranked by how completely they separate the groups. A row picked brings its structure forward.
import { Figure, esc } from '../kit/figure.js';
import { strip, chip, GROUP_MARK, scale } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { INK, MUTED, RULE, pretty } from '../kit/style.js';

const W = 720, LEFT = 330, ROW = 31, NROWS = 9;

export async function groupsFigure(host, R, { number = 'Figure 3', colours, a = null, b = null } = {}) {
  const [gA, gB] = [a || R.groups[0], b || R.groups[1]];
  const diffs = R.differences(gA, gB);
  // At most two measurements of one structure, so the list is not one structure told several ways.
  const per = {}, rows = [];
  for (const d of diffs) { if ((per[d.m.structure] = (per[d.m.structure] || 0) + 1) <= 2) rows.push(d); if (rows.length >= NROWS) break; }
  const H = Math.max(300, 34 + rows.length * ROW + 30);
  const fig = new Figure(host, { width: W, height: H, number, title: 'What differs between groups' });
  const ids = [gA, gB].map(g => R.typical(R.objects.filter(o => o.group === g).map(o => o.object_id)));
  const shapes = await Promise.all(ids.map(id => shapesOf(R, id)));

  // One scale for both: the larger object sets it.
  const pw = (LEFT - 10) / 2, ph = H - 34;
  const views = shapes.map(s => viewOf(s, R.mask, pw / ph, { dims: R.dims, margin: 1.03 }));
  const span = Math.max(...views.map(v => v.span));
  let focus = rows[0]?.m.structure || null;
  const landmark = R.structures.find(x => x.kind !== 'label' && x.name !== R.mask)?.name;
  const panels = ids.map((id, i) => fig.panel3d({ x: i * (pw + 10), y: 30, w: pw, h: ph }, { view: { ...views[i], span }, cut: R.dims === 3, slab: span * .16, bar: i === 0 }));
  // Lights survive a redraw: keep them aside.
  for (const p of panels) p.lights = p.scene.children.slice();
  const redraw = () => {
    panels.forEach((p, i) => {
      p.scene.children.slice().forEach(c => { if (!p.lights.includes(c)) p.scene.remove(c); });
      // The structure in focus in its colour; the largest other single structure stays as a grey landmark; the rest are left out.
      drawShapes(p, shapes[i], { mask: R.mask, colours, dims: R.dims,
        style: n => !focus || n === focus || n === R.mask ? {} : n === landmark ? { colour: '#d8d3c9' } : { show: false } });
      p.draw();
    });
    fig.layers.static = inkAll();
    fig.paint();
  };

  const x0 = LEFT + 16, labW = 128, sx = x0 + labW, sw = W - sx - 52;
  const inkAll = () => {
    let s = '';
    [gA, gB].forEach((g, i) => {
      const m = GROUP_MARK[i];
      s += `<circle cx="${i * (pw + 10) + 4}" cy="${10}" r="3" fill="${m.fill}" stroke="${m.stroke}" stroke-width=".9"/>`
        + `<text class="ptitle" x="${i * (pw + 10) + 12}" y="${14}">${esc(g)}</text><text class="sub" x="${i * (pw + 10) + 12}" y="${25}">${esc(ids[i])}</text>`;
    });
    s += `<text class="axis" x="${sx}" y="14">a dot per ${esc(R.noun)}, the drawn ones ringed</text>`
      + `<text class="axis" x="${W - 2}" y="14" text-anchor="end">separation</text>`;
    rows.forEach((d, k) => {
      const y = 30 + k * ROW, st = d.m.structure, on = st === focus;
      const vals = R.objects.filter(o => (o.group === gA || o.group === gB) && d.m.values[o.object_id] != null)
        .map(o => ({ v: d.m.values[o.object_id] * (d.m.word === 'share' ? 100 : 1), g: o.group === gA ? 0 : 1, me: ids.includes(o.object_id) }));
      if (on) s += `<rect x="${x0 - 6}" y="${y - 2}" width="${W - x0 + 6}" height="${ROW - 2}" fill="#efece5"/>`;
      s += chip(x0, y + 9, colours[st], pretty(st), { cls: 'name' });
      s += `<text class="sub" x="${x0 + 11}" y="${y + 20}">${esc(d.m.word === 'share' ? `share of the ${R.noun}, %` : d.m.label)}</text>`;
      s += strip({ x: sx, y: y + 2, w: sw, h: 16 }, { values: vals, groups: 2, rowH: 6 }).svg.replace(/<text class="axis"[^>]*>[^<]*<\/text>/g, '');
      // Separation as a bar from the middle: how often a cell of one group lies above one of the other, less the reverse.
      const bx = scale(-1, 1, W - 44, W - 2), mid = bx(0);
      s += `<line x1="${bx(-1)}" x2="${bx(1)}" y1="${y + 9}" y2="${y + 9}" stroke="${RULE}"/><line x1="${mid}" x2="${mid}" y1="${y + 4}" y2="${y + 14}" stroke="${MUTED}" stroke-width=".6"/>`
        + `<rect x="${Math.min(mid, bx(d.delta))}" y="${y + 6}" width="${Math.abs(bx(d.delta) - mid)}" height="6" fill="${INK}"/>`;
      s += `<rect class="hit" data-s="${esc(st)}" x="${x0 - 6}" y="${y - 2}" width="${W - x0 + 6}" height="${ROW - 2}" fill="transparent" style="cursor:pointer"/>`;
    });
    const by = 30 + rows.length * ROW + 4, bx = scale(-1, 1, W - 44, W - 2);
    s += `<text class="tick" x="${bx(-1)}" y="${by + 6}" text-anchor="middle">${esc(gB)}</text><text class="tick" x="${bx(1)}" y="${by + 6}" text-anchor="middle">${esc(gA)}</text>`
      + `<text class="tick" x="${bx(-1)}" y="${by + 15}" text-anchor="middle">higher</text><text class="tick" x="${bx(1)}" y="${by + 15}" text-anchor="middle">higher</text>`;
    return s;
  };
  fig.svg.addEventListener('click', e => { const s = e.target.dataset?.s; if (s) { focus = focus === s ? null : s; redraw(); } });
  redraw();
  fig.setCaption(`<b>${esc(number)}.</b> The ${esc(R.noun)} nearest the middle of each group, ${esc(gA)} and ${esc(gB)}, drawn at one scale${R.dims === 3 ? ' and cut open' : ''}, with one structure in colour and a single large structure in grey for orientation.
    Right: the measurements on which the groups differ most, a dot per ${esc(R.noun)} in a row per group, ordered by the bar: how often a ${esc(R.noun)} of one group lies above one of the other, less the reverse (Cliff's delta).
    Click a row to bring its structure forward.`);
  return fig;
}
