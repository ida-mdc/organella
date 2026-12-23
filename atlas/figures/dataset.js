// The dataset as a whole: every file that was read, drawn whole at one scale in group order, each object in it shaded by its size;
// what each group holds; and what each structure takes up of an object, group by group.
import { chosen, choose } from '../kit/state.js';
import * as THREE from 'three';
import { Figure, esc } from '../kit/figure.js';
import { coarseShapesOf, pointsOf, viewOfPoints, drawShapes, pooled as inParallel } from '../kit/cell.js';
import { meshGeometry, outlineFill } from '../kit/geometry.js';
import { volumeDrawing } from '../kit/volume.js';
import { INK, MUTED, RULE, pretty, fmt, fitName, wrapName, splitId, textHue } from '../kit/style.js';
import { packByGroup, rowTops, groupHeading, bestCols } from '../kit/layout.js';
import { quantile } from '../kit/stats.js';
import { axis, scale, niceRange, strip } from '../kit/charts.js';

const W = 720, GAP = 10;
// Objects are shaded from light to dark by their size among all of them; those the volume's edge cuts are left pale.
const SMALL = new THREE.Color('#d3d9df'), LARGE = new THREE.Color('#4d6479');
// How many vertices a file's surfaces may have in a figure, together.
// At first each group shows up to FIRST of its files, evenly spaced from small to large, and says how many more it holds; shown all,
// up to MAXFILES files are drawn, past it an even sample again.
const BUDGET = 600000, MAXFILES = 96, FIRST = 8;

export async function dataset(host, R, opts) {
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  let all = chosen('dataset', 'all') === '1';
  const draw = async () => {
    wrap.innerHTML = '';
    const fig = await build(wrap, R, { ...opts, all });
    if (fig.more) {
      const b = document.createElement('button');
      b.textContent = all ? 'show fewer' : `show all ${fig.more.toLocaleString('en')} files`;
      b.onclick = () => { all = !all; choose('dataset', 'all', all ? '1' : null); draw(); };
      fig.controls.prepend(b, ' ');
    }
  };
  await draw();
}

async function build(host, R, { number = 'Figure 1', colours, all, drawn: typical = null }) {
  // A file per object: each group's objects from small to large, so the panel reads as the spread of sizes.
  let files = R.manyPerFile ? R.files
    : R.groups.length ? R.groups.flatMap(g => R.files.filter(f => f.group === g).sort((a, b) => (a.objects[0]?.size ?? 0) - (b.objects[0]?.size ?? 0)))
    : R.files.slice().sort((a, b) => (a.objects[0]?.size ?? 0) - (b.objects[0]?.size ?? 0));
  const left = {}, total = files.length;
  const cap = all ? MAXFILES : FIRST * Math.max(1, R.groups.length);
  if (files.length > cap) {
    const per = Math.max(1, Math.floor(cap / Math.max(1, R.groups.length)));
    files = (R.groups.length ? R.groups : [undefined]).flatMap(g => {
      const fs = files.filter(f => g === undefined || f.group === g);
      if (fs.length <= per) return fs;
      left[g] = fs.length - per;
      const at = Array.from({ length: per }, (_, k) => Math.round(k * (fs.length - 1) / Math.max(1, per - 1)));
      // The file of the object the other figures draw is always among them, in place of the pick nearest it.
      const mine = fs.findIndex(f => f.objects.some(o => o.object_id === typical));
      if (mine >= 0 && !at.includes(mine)) at[at.reduce((b, v, i) => Math.abs(v - mine) < Math.abs(at[b] - mine) ? i : b, 0)] = mine;
      return at.sort((a, b) => a - b).map(i => fs[i]);
    });
  }
  // Each object's place among all of them by size, 0 to 1.
  const sizes = R.objects.map(o => o.size).filter(Number.isFinite).sort((a, b) => a - b);
  const rank = v => sizes.length > 1 ? Math.max(0, sizes.findIndex(s => s >= v)) / (sizes.length - 1) : .5;
  const shade = o => !o ? null : SMALL.clone().lerp(LARGE, rank(o.size));
  const sameSize = sizes.length > 0 && sizes[0] === sizes.at(-1);

  // What each file is drawn from, and the points that frame it.
  const drawn = await inParallel(files, 8, async f => {
    const vd = R.manyPerFile ? await volumeDrawing(R, f, BUDGET / Math.max(1, files.length)) : null;
    if (vd) return { f, kind: 'volume', vd, pts: vd.pts };
    // A file of one object: every structure it holds; the points that frame it are its outline's, where it has one.
    const only = f.objects[0], shapes = await coarseShapesOf(R, only.object_id, { structures: null, budget: BUDGET / Math.max(1, files.length) });
    const frame = R.mask && shapes[R.mask] ? [shapes[R.mask]] : Object.values(shapes);
    return { f, kind: 'shapes', shapes, pts: frame.flatMap(s => pointsOf(s, 5)) };
  });

  // One scale for every file: the largest decides it.
  // Up to eight files on one row; groups of up to eight files a row each; more, as many to a row as fit.
  const n = drawn.length, perGroup = Math.max(...R.groups.map(g => drawn.filter(d => d.f.group === g).length), 1);
  // Groups start a row each once there are more than eight files.
  const byGroup = n > 8 && R.groups.length > 1;
  const cols = n <= 8 ? n : byGroup && perGroup <= 8 && R.groups.length <= 4 ? Math.max(4, perGroup)
    : byGroup ? bestCols(drawn, n <= 36 ? [6, 5, 8] : [10, 12, 8], d => d.f.group) : n <= 15 ? 5 : n <= 36 ? 6 : 12;
  const tw = (W - (cols - 1) * GAP) / cols;
  const raw = drawn.map(d => viewOfPoints(d.pts, 1, { dims: R.dims, margin: 1.02 }));
  const ratio = Math.min(1.1, Math.max(.45, Math.max(...raw.map(v => v.extent[1] / Math.max(1e-9, v.extent[0])))));
  // A file or two alone would stand page-high: no tile is taller than 420 px.
  const th = Math.min(420, Math.round(tw * ratio));
  const views = drawn.map(d => viewOfPoints(d.pts, tw / th, { dims: R.dims, margin: 1.03 }));
  const span = Math.max(...views.map(v => v.span));

  // Group headings sit over their files; a file's tile carries its name and how many objects it holds.
  const sides = R.dims === 2 ? 2 : 3;
  const anyEdge = !R.manyPerFile && R.objects.some(o => o.cut) && !R.objects.every(o => o.edgeAxes && o.edgeAxes.length === sides);
  // A name too long for its tile takes a second line.
  const nameOf = d => R.manyPerFile ? d.f.name : d.f.objects[0].name, extra = drawn.some(d => splitId(nameOf(d), tw, 5).length > 1) ? 10 : 0;
  // A flat image fills its tile, so its scale bar goes under the names, in a line of its own.
  const barLine = R.dims === 2 ? 14 : 0;
  const below = (R.manyPerFile ? 40 : anyEdge ? 30 : 18) + extra + barLine, head = R.groups.length > 1 ? 16 : 0;
  // Groups in order, each starting a row only where it does not fit in what is left of the current one.
  const slots = byGroup ? packByGroup(drawn, cols, d => d.f.group).map(s => ({ ...s, d: s.item }))
    : drawn.map((d, k) => ({ d, col: k % cols, row: Math.floor(k / cols), first: k === 0 || d.f.group !== drawn[k - 1].f.group, group: d.f.group }));
  const rows = Math.max(...slots.map(s => s.row)) + 1;
  const rowTop = rowTops(slots, th + below, head);
  const headed = r => slots.some(s => s.row === r && s.first) ? head : 0;
  const aH = rowTop[rows];
  const lower = R.groups.length ? Math.max(1, R.groups.length) : 1;
  // Under the table in b, the size of every object, a row per group, when the objects have one.
  const sized = R.objects.filter(o => Number.isFinite(o.size));
  // All of one size (micrographs cut to one frame), the sizes say nothing and are not plotted.
  const sizeH = sized.length > 1 && !sameSize ? 44 + lower * 14 + 24 : 0;
  const bH = Math.max(40 + lower * 18 + 52, 40 + lower * 18 + sizeH + 10);
  // The heads of the composition table: a head too long for its column wraps, on up to three lines; three push the table down.
  const by = R.groups.length ? R.groups : [''];
  const inst = R.instanceStructures.filter(x => x.s !== R.mask).slice(0, 5);
  const oneFileEach = (R.groups.length ? R.groups : [undefined]).every(g => R.files.filter(f => f.group === g).length === 1);
  const headNames = [...(R.manyPerFile && !oneFileEach ? ['files'] : []), `${R.noun}s`, ...inst.map(x => pretty(x.s))];
  // Group names take the room their longest one needs, between 60 and 120 px.
  const GL = Math.round(Math.min(120, Math.max(60, 8 + 5.6 * Math.max(...by.map(g => String(g || 'all').length)))));
  const cw = Math.min(70, (380 - GL) / headNames.length);
  const heads = headNames.map(n => wrapName(n, cw - 4, 4.4, 3));
  const headX = (Math.max(...heads.map(h => h.length)) - 1) * 9;
  const H = 18 + aH + 12 + bH + headX;
  const fig = new Figure(host, { width: W, height: H, number, title: 'Dataset overview' });
  fig.heading(0, 0, 'a', !R.mask && !R.manyPerFile ? 'Files, with their structures'
    : R.manyPerFile ? `Files, ${R.noun}s shaded by ${R.sizeWord}` : `${Object.keys(left).length ? R.noun.charAt(0).toUpperCase() + R.noun.slice(1) : 'All ' + R.noun}s${sameSize ? '' : ', sorted by size'}`);
  let ink = '';

  slots.forEach(({ d, col, row, first }, k) => {
    const x = col * (tw + GAP), y = 18 + rowTop[row] + headed(row);
    const p = fig.panel3d({ x, y, w: tw, h: th }, { view: { ...views[k], span }, cut: false, bar: k === 0, barAt: barLine ? [x, y + th + below - 10] : null, enlarge: true });
    const mat = () => new THREE.MeshStandardMaterial({ roughness: .8, metalness: 0, side: THREE.DoubleSide });
    if (d.kind === 'volume') {
      d.vd.add(p, id => shade(R.byId[id]), { span });
    } else {
      const o = d.f.objects[0];
      // In a volume the object is drawn whole with what it holds, its outline see-through and shaded by its size.
      if (R.dims === 3) {
        drawShapes(p, d.shapes, { mask: R.mask, colours, dims: 3, whole: Object.keys(d.shapes), small: true,
          // Without an object mask, the largest structure (cells in a volume) is drawn see-through, so what it holds shows.
          style: name => name === (R.mask || R.structures[0]?.name) ? { opacity: .3 } : {} });
      } else for (const s of Object.values(d.shapes)) {
        // In a plane the object is filled in its size shade and what it holds is drawn over it, each in its colour, stacked in the
        // report's order (largest overall first), as in every other drawing.
        const own = s.name === R.mask, c = own ? (sameSize ? new THREE.Color(RULE) : shade(o)) : new THREE.Color(colours[s.name] || MUTED);
        if (R.dims === 2) {
          for (const ol of s.outlines) for (const g of outlineFill(ol.d).geos) {
            const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide, depthTest: false }));
            mesh.renderOrder = own ? 0 : 1 + R.order.indexOf(s.name);
            p.add(mesh);
          }
          continue;
        }
        for (const m of s.meshes) { const mm = mat(); mm.color = c; p.add(new THREE.Mesh(meshGeometry(m), mm)); }
      }
    }
    if (first && R.groups.length > 1) {
      const more = left[d.f.group] ? `${left[d.f.group].toLocaleString('en')} more files not drawn` : '';
      ink += groupHeading(slots, slots[k], x, y - 6, tw, GAP, more);
    }
    const fitText = t => fitName(t, tw, 5);
    const isDrawn = d.f?.objects.some(o => o.object_id === typical);
    splitId(nameOf(d), tw, 5).forEach((t, i) => { ink += `<text class="sub" x="${x}" y="${y + th + 11 + 10 * i}" style="fill:${INK}${isDrawn ? ';font-weight:600' : ''}">${esc(t)}</text>`; });
    const ty = y + th + extra;
    if (R.manyPerFile) {
      const cut = d.f.objects.filter(o => o.cut).length;
      ink += `<text class="sub" x="${x}" y="${ty + 22}">${esc(fitText(`${d.f.objects.length.toLocaleString('en')} ${R.noun}s`))}</text>`;
      if (cut) ink += `<text class="sub" x="${x}" y="${ty + 32}">${esc(fitText(`${cut.toLocaleString('en')} at the edge`))}</text>`;
    } else if (anyEdge && d.f.objects[0].cut) ink += edgeMark(x, ty + 15, d.f.objects[0].edgeAxes, R.dims);
  });

  // The key to the shading, in one line at the top right: the smallest size, the ramp, the largest size and its unit.
  const ky = 4, whole3d = !R.manyPerFile && R.dims === 3;
  if ((R.mask || R.manyPerFile) && !whole3d && sizes.length > 1 && !sameSize) {
    const stops = [0, .25, .5, .75, 1].map(t => `<stop offset="${t}" stop-color="#${SMALL.clone().lerp(LARGE, t).getHexString()}"/>`).join('');
    const hiText = `${fmt(sizes.at(-1))} ${R.unit}${R.dims === 2 ? '²' : '³'}`;
    const kx = W - hiText.length * 4.6 - 4 - 70;
    ink += `<defs><linearGradient id="sizeRamp">${stops}</linearGradient></defs>`
      + `<text class="tick" x="${kx - 4}" y="${ky + 6}" text-anchor="end">${esc(R.sizeWord)}: ${fmt(sizes[0])}</text>`
      + `<rect x="${kx}" y="${ky}" width="70" height="7" fill="url(#sizeRamp)"/>`
      + `<text class="tick" x="${kx + 74}" y="${ky + 6}">${esc(hiText)}</text>`;
  }

  const ey = (R.mask || R.manyPerFile) && !whole3d && sizes.length > 1 && !sameSize ? 14 : 2;
  if (anyEdge) ink += edgeMark(W - 168, ey, 'x', R.dims) + `<text class="tick" x="${W - 168 + 22 + (R.dims === 2 ? 2 : 3) * 11 + 3}" y="${ey + 7}">filled: the ${esc(R.noun)} reaches that side</text>`;

  // b: what each group holds, as a table whose numbers carry a bar of their size within the column.
  const yb = 18 + aH + 24 + headX;
  fig.heading(0, yb - 14 - headX, 'b', by.length > 1 ? 'Group composition' : 'Composition');
  const counts = await instanceCounts(R);
  const columns = [...(R.manyPerFile && !oneFileEach ? [['files', g => R.files.filter(f => f.group === g).length, INK]] : []), [`${R.noun}s`, g => R.objects.filter(o => o.group === g).length, INK],
    ...inst.map(x => [pretty(x.s), g => counts[g]?.[x.s] ?? 0, colours[x.s]])];
  const x0 = GL;
  // A head too long for its column takes two lines, the lower one where a short head sits.
  columns.forEach(([, , c], j) => { const ls = heads[j];
    ls.forEach((t, i) => { ink += `<text class="tick" x="${x0 + j * cw}" y="${yb + 8 - (ls.length - 1 - i) * 9}" style="fill:${c === INK ? MUTED : textHue(c)}">${esc(t)}</text>`; }); });
  by.forEach((g, r) => {
    const y = yb + 24 + r * 18;
    ink += `<text class="lab" x="0" y="${y}" style="font-size:9.5px">${esc(g || 'all')}</text>`;
    columns.forEach(([, f, c], j) => {
      const v = f(g), max = Math.max(...by.map(f));
      ink += `<rect x="${x0 + j * cw}" y="${y + 3}" width="${max ? (cw - 10) * v / max : 0}" height="2.5" fill="${c}"/>`
        + `<text class="sub" x="${x0 + j * cw}" y="${y}" style="fill:${INK}">${v.toLocaleString('en')}</text>`;
    });
  });

  // The size of each object by group: what the dataset figure is drawn to show, said with numbers.
  if (sizeH) {
    // Its own panel, d, under b: read row by row, b and c side by side, then d.
    const ys = yb + 24 + (by.length - 1) * 18 + 40, gi = Object.fromEntries(by.map((g, i) => [g, i]));
    const hasShares = !!R.mask && R.structures.some(x => x.name !== R.mask && R.metrics.some(m => m.key === `share:${x.name}`));
    fig.heading(0, ys - 14, hasShares ? 'd' : 'c', `${R.noun.charAt(0).toUpperCase() + R.noun.slice(1)} ${R.sizeWord}`);
    const vals = sized.map(o => ({ v: o.size, g: gi[o.group] ?? 0 }));
    const st = strip({ x: x0, y: ys + 8, w: 380 - x0, h: 20 }, { values: vals, groups: by.length, label: `${R.sizeWord}, ${R.unit}${R.dims === 2 ? '²' : '³'}`, rowH: 14,
      log: Math.max(...vals.map(d => d.v)) / Math.max(1e-12, Math.min(...vals.map(d => d.v))) > 20 });
    by.forEach((g, i) => { ink += `<text class="lab" x="0" y="${ys + 8 + 4 + i * 14 + 3}" style="font-size:9.5px">${esc(g || 'all')}</text>`; });
    ink += st.svg;
  }

  // c: what each structure takes up of an object: the median share of each, a bar per group.
  const shares = R.structures.filter(s => s.name !== R.mask).map(s => ({ s, m: R.metrics.find(m => m.key === `share:${s.name}`) })).filter(x => x.m);
  if (shares.length && R.mask) {
    const xc = 400, wc = W - xc;
    fig.heading(xc, yb - 14 - headX, 'c', `Structure fraction per ${R.noun}`);
    const med = (g, m) => { const v = R.objects.filter(o => o.group === g).map(o => m.values[o.object_id]).filter(Number.isFinite).sort((a, b) => a - b); return v.length ? quantile(v, .5) : 0; };
    const totals = by.map(g => shares.reduce((a, x) => a + med(g, x.m), 0));
    // The axis runs to a round share at or above the largest total, so it ends on a labelled tick.
    const full = niceRange(0, 100 * Math.max(...totals, 1e-9), false, 4).hi / 100;
    by.forEach((g, r) => {
      const y = yb + 24 + r * 18;
      let bx = xc + GL;
      ink += `<text class="lab" x="${xc}" y="${y}" style="font-size:9.5px">${esc(g || 'all')}</text>`;
      for (const x of shares) {
        const w = (wc - GL - 44) * med(g, x.m) / full;
        if (w > 0) ink += `<rect x="${bx}" y="${y - 7}" width="${w}" height="8" fill="${colours[x.s.name]}"/>`;
        bx += w;
      }
    });
    // An axis in percent of the object, under the bars.
    const ya = yb + 24 + (by.length - 1) * 18 + 6;
    ink += axis(scale(0, 100 * full, xc + GL, xc + wc - 44), ya, `median share of the ${R.noun}, %`, { ticks: 4 });
    // Which colour is which structure.
    let lx = xc + GL, ly = ya + 26;
    for (const x of shares) {
      const t = pretty(x.s.name), w = 12 + t.length * 4.8;
      if (lx + w > W) { lx = xc + GL; ly += 12; }
      ink += `<rect x="${lx}" y="${ly}" width="7" height="7" fill="${colours[x.s.name]}"/><text class="tick" x="${lx + 10}" y="${ly + 6}">${esc(t)}</text>`;
      lx += w + 8;
    }
  }
  fig.ink(ink);
  await fig.drawAll();
  const many = R.manyPerFile;
  const plane = R.dims === 2 && R.mask && !many ? ` Each ${esc(R.noun)} is filled${sameSize ? '' : ` from light to dark by its ${esc(R.sizeWord)}`}, with its structures drawn over it in their colours.` : '';
  const some = Object.keys(left).length ? `A sample of the files of each group, spread evenly (each group says how many more files it holds)` : '';
  fig.setCaption(`<b>${esc(number)} | Dataset overview.</b> <b>a</b>, All files at the same scale${R.groups.length > 1 ? ', grouped by condition' : ''}${some ? `; for each group, a sample of files ${sameSize ? 'is shown' : 'evenly spaced over the size range is shown'}, with the file of the ${esc(R.noun)} drawn in the other figures named in bold` : ''}.${plane}${anyEdge ? ` The boxes x, y${R.dims === 3 ? ' and z' : ''} under a ${esc(R.noun)} are filled where at least 1% of its cross-section lies on the first or last plane of the image volume along that axis.` : ''} <b>b</b>, Number of ${R.manyPerFile && !oneFileEach ? 'files, ' : ''}${esc(R.noun)}s and instances per structure${by.length > 1 ? ' in each group' : ''}.${shares.length && R.mask ? ` <b>c</b>, Median share of the ${esc(R.noun)} taken up by each structure${by.length > 1 ? ' in each group' : ''}; the medians are stacked and need not add up to a whole ${esc(R.noun)}.` : ''}${sizeH ? ` <b>${shares.length && R.mask ? 'd' : 'c'}</b>, ${esc(R.sizeWord.charAt(0).toUpperCase() + R.sizeWord.slice(1))} of each ${esc(R.noun)}.` : ''}` + R.cutNote);
  // How many files there are to show, where not all of them are drawn at first.
  fig.more = total > FIRST * Math.max(1, R.groups.length) ? total : 0;
  return fig;
}

/** Instances of each structure per group. */
async function instanceCounts(R) {
  const out = {};
  for (const e of R.entities) {
    const g = R.byId[e.object_id]?.group; if (g == null || e.instance_count == null) continue;
    (out[g] ??= {})[e.entity_name] = (out[g][e.entity_name] ?? 0) + e.instance_count;
  }
  if (!R.groups.length) out[''] = Object.values(out).reduce((a, x) => { for (const k in x) a[k] = (a[k] ?? 0) + x[k]; return a; }, {});
  return out;
}

/** Thin lines between touching shapes in a plane. */
/**
 * Which sides of the image volume an object reaches: one small box per axis, x, y and z, filled where it touches that axis's
 * first or last plane and left open where it does not.
 */
function edgeMark(x, y, axes, dims) {
  const all = dims === 2 ? ['x', 'y'] : ['x', 'y', 'z'];
  let s = `<text class="tick" x="${x}" y="${y + 7}">edge</text>`;
  all.forEach((a, i) => {
    const on = axes.includes(a), bx = x + 22 + i * 11;
    s += `<rect x="${bx}" y="${y}" width="9" height="9" rx="1.5" fill="${on ? INK : 'none'}" stroke="${on ? INK : RULE}" stroke-width=".8"/>`
      + `<text x="${bx + 4.5}" y="${y + 6.8}" text-anchor="middle" style="font-size:7px;font-weight:600;fill:${on ? '#fff' : MUTED}">${a}</text>`;
  });
  return s;
}

