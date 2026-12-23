// Where files hold many objects, the objects of one volume looked at together.
//   a  one file drawn whole, every object where it lies, shaded by a metric picked above the figure; objects cut by the image edge paler
//   b  that metric for every object, a row per file, with the median of the file; clicking a row draws that file in a
import * as THREE from 'three';
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { scale, axis, niceRange } from '../kit/charts.js';
import { viewOfPoints } from '../kit/cell.js';
import { volumeDrawing } from '../kit/volume.js';
import { ramp, continuousClasses, gradientKey } from '../kit/values.js';
import { INK, RULE, PAPER, fitName, pretty } from '../kit/style.js';
import { quantile } from '../kit/stats.js';

const W = 720, AW = 380, BX = AW + 30, MAX_ROWS = 40;

export function canShowVolumes(R) { return R.manyPerFile; }

export async function volumes(host, R, { number, id }) {
  const files = R.files.filter(f => f.objects.length > 1);
  const metrics = R.metrics.filter(m => Object.keys(m.values).length >= 3);
  if (!files.length || !metrics.length) return null;
  // The size of the object by default: what anyone asks first of a volume of cells.
  const first = metrics.find(m => m.key === `own:${R.dims === 2 ? 'area' : 'volume'}`) || metrics[0];
  const largest = files.slice().sort((a, b) => b.objects.length - a.objects.length)[0];
  // The file of the drawn object, where it shares one with others.
  const home = files.find(f => f.objects.some(o => o.object_id === id)) || largest;
  const wrap = document.createElement('div'); host.appendChild(wrap);
  const state = { file: chosen('volumes', 'file') || home.key, metric: chosen('volumes', 'metric') || first.key };
  if (!files.some(f => f.key === state.file)) state.file = home.key;
  if (!metrics.some(m => m.key === state.metric)) state.metric = first.key;
  const draw = async () => {
    choose('volumes', 'file', state.file, home.key); choose('volumes', 'metric', state.metric, first.key);
    wrap.innerHTML = '';
    await drawFigure(wrap, R, { number, id, files, metrics, state, redraw: draw });
  };
  await draw();
  return wrap;
}

async function drawFigure(host, R, { number, id, files, metrics, state, redraw }) {
  const f = files.find(x => x.key === state.file), m = metrics.find(x => x.key === state.metric);
  const N = R.noun, Ns = N + 's';
  // Files in group order, as many as fit; the drawn file always among them.
  let rows = files.slice(0, MAX_ROWS);
  if (!rows.includes(f)) rows = [...rows.slice(0, MAX_ROWS - 1), f];
  // Rows top to bottom, a heading row where a new group starts.
  // Group headings only where a group holds more than one file; otherwise the file's name says it.
  const grouped = R.groups.length > 1 && R.groups.some(g => files.filter(x => x.group === g).length > 1), ys = [], heads = [];
  // Rows share the height of the drawing in a, between 15 and 34 px; in a taller row the dots spread up and down so their density shows.
  const nHeads = grouped ? new Set(rows.map(x => x.group)).size : 0;
  const ROW = Math.max(15, Math.min(34, Math.floor(260 / (rows.length + nHeads))));
  let yy = 28 + ROW / 2;
  rows.forEach((x, i) => {
    if (grouped && (i === 0 || x.group !== rows[i - 1].group)) { heads.push({ g: x.group, y: yy + 2 }); yy += ROW; }
    ys.push(yy); yy += ROW;
  });
  const aH = 330, bH = yy + 40;
  const H = 18 + Math.max(aH + 48, bH);
  const fig = new Figure(host, { width: W, height: H, number, title: `${N.charAt(0).toUpperCase() + N.slice(1)}s in their volume` });

  const fileSel = document.createElement('select');
  fileSel.innerHTML = files.map(x => `<option value="${esc(x.key)}" ${x === f ? 'selected' : ''}>${esc((R.groups.length > 1 && x.group !== x.name ? x.group + ' · ' : '') + x.name)}</option>`).join('');
  fileSel.onchange = () => { state.file = fileSel.value; redraw(); };
  const metricSel = document.createElement('select');
  metricSel.innerHTML = metrics.map(x => `<option value="${esc(x.key)}" ${x === m ? 'selected' : ''}>${esc(label(R, x))}</option>`).join('');
  metricSel.onchange = () => { state.metric = metricSel.value; redraw(); };
  fig.controls.append('file: ', fileSel, ' shaded by: ', metricSel);

  // One colour scale for both panels: from the lowest to the highest value of any object.
  const all = Object.values(m.values);
  const classes = continuousClasses(all);
  const t = v => classes ? classes.scale.t(v) : .5;
  const colourOf = oid => {
    const o = R.byId[oid], v = m.values[oid];
    if (!o) return null;
    if (!Number.isFinite(v)) return new THREE.Color(RULE);
    return new THREE.Color(ramp(t(v)));
  };
  let ink = '';

  // a: the file whole.
  fig.heading(0, 0, 'a', fitName(`${f.name}, ${f.objects.length} ${Ns}`, AW - 20, 6));
  const vd = await volumeDrawing(R, f, 600000);
  if (vd) {
    const rect = { x: 0, y: 22, w: AW, h: aH - 22 };
    const p = fig.panel3d(rect, { view: viewOfPoints(vd.pts, rect.w / rect.h, { dims: R.dims, margin: 1.04 }), cut: false, enlarge: true });
    vd.add(p, colourOf, { span: 1, faint: oid => !!R.byId[oid]?.cut });
  } else ink += `<text class="sub" x="${AW / 2}" y="${aH / 2}" text-anchor="middle">No geometry was written for this file.</text>`;
  if (classes) ink += gradientKey(10, aH + 6, classes.scale, label(R, m), 200);
  if (R.objects.some(o => o.cut)) {
    const kx = 10, ky = aH + 44, c = ramp(.6);
    ink += `<circle cx="${kx + 4}" cy="${ky + 4}" r="3.4" fill="${c}"/><text class="sub" x="${kx + 12}" y="${ky + 7}">whole</text>`
      + `<circle cx="${kx + 54}" cy="${ky + 4}" r="3" fill="${PAPER}" stroke="${c}" stroke-width="1.3"/><text class="sub" x="${kx + 62}" y="${ky + 7}">cut by the image edge (see-through in a)</text>`;
  }

  // b: every file, a row each.
  fig.heading(BX, 0, 'b', `${label(R, m).replace(/^./, c => c.toUpperCase())}, per file`);
  const vals = rows.flatMap(x => x.objects.map(o => m.values[o.object_id])).filter(Number.isFinite);
  const log = !!classes?.scale.log;
  const { lo, hi } = niceRange(Math.min(...vals), Math.max(...vals), log);
  const LAB = 112, x0 = BX + LAB, x1 = W - 6, X = scale(lo, hi, x0, x1, log);
  for (const h of heads) ink += `<text class="lab" x="${BX}" y="${h.y}">${esc(h.g)}</text>`;
  rows.forEach((x, i) => {
    const y = ys[i], here = x === f;
    if (here) ink += `<rect x="${BX - 4}" y="${y - ROW / 2}" width="${W - BX + 4}" height="${ROW}" fill="#efece5"/>`;
    const cut = x.objects.filter(o => o.cut).length;
    const name = fitName(x.name, LAB - 40, 5);
    ink += `<g data-file="${esc(x.key)}" style="cursor:pointer"><rect x="${BX - 4}" y="${y - ROW / 2}" width="${W - BX + 4}" height="${ROW}" fill="transparent" data-file="${esc(x.key)}"/>`
      + `<text class="${here ? 'lab' : 'sub'}" x="${BX + (grouped ? 8 : 0)}" y="${y + 3}" data-file="${esc(x.key)}" style="fill:${INK}">${esc(name)}</text>`
      + `<text class="tick" x="${x0 - 6}" y="${y + 3}" text-anchor="end" data-file="${esc(x.key)}">${x.objects.length}${cut ? ` (${cut})` : ''}</text></g>`;
    ink += `<line x1="${x0}" x2="${x1}" y1="${y}" y2="${y}" stroke="${RULE}" stroke-width=".5"/>`;
    const mine = x.objects.map(o => ({ o, v: m.values[o.object_id] })).filter(d => Number.isFinite(d.v));
    const spread = ROW > 18 && mine.length > 30 ? (ROW - 9) / 2 : 0;
    for (const [k, { o, v }] of mine.entries()) {
      const c = '#' + colourOf(o.object_id).getHexString(), drawn = o.object_id === id;
      // A fixed scatter by position in the list, the same on every draw; the drawn object stays on the line.
      const yo = drawn ? y : y + spread * (((k * 0.6180339887) % 1) * 2 - 1);
      ink += o.cut ? `<circle cx="${X(v)}" cy="${yo}" r="2.4" fill="${PAPER}" stroke="${drawn ? INK : c}" stroke-width="1.2"/>`
        : `<circle cx="${X(v)}" cy="${yo}" r="${drawn ? 3.6 : spread ? 2 : 2.8}" fill="${c}" stroke="${drawn ? INK : 'none'}" stroke-width="1"/>`;
    }
    if (mine.length >= 2) {
      const med = quantile(mine.map(d => d.v).sort((a, b) => a - b), .5);
      ink += `<line x1="${X(med)}" x2="${X(med)}" y1="${y - Math.max(5.5, spread + 2)}" y2="${y + Math.max(5.5, spread + 2)}" stroke="${INK}" stroke-width="1.6"/>`;
    }
  });
  const yAxis = ys.at(-1) + 10;
  ink += axis(X, null, label(R, m), { y: yAxis, ticks: 4 });
  ink += `<text class="tick" x="${x0 - 6}" y="${22}" text-anchor="end">${Ns}${R.objects.some(o => o.cut) ? ' (at edge)' : ''}</text>`;
  if (files.length > rows.length) ink += `<text class="sub" x="${BX}" y="${yAxis + 30}">${files.length - rows.length} more files not shown</text>`;
  fig.ink(ink);
  fig.svg.addEventListener('click', e => { const k = e.target.dataset?.file; if (k && k !== state.file) { state.file = k; redraw(); } });
  await fig.drawAll();
  const M = esc(label(R, m));
  fig.setCaption(`<b>${esc(number)} | ${esc(N.charAt(0).toUpperCase() + N.slice(1))}s in their volume.</b> <b>a</b>, Every ${esc(N)} of one file where it lies in the volume, shaded by ${M}; ${esc(Ns)} cut by the image edge are see-through in <b>a</b> and open circles in <b>b</b>. <b>b</b>, The ${M} of every ${esc(N)}, one row per file, with the median of the file as a vertical line${grouped ? ', files grouped under their group' : ''}. The number after each file counts its ${esc(Ns)}${R.objects.some(o => o.cut) ? ', with those cut by the image edge in brackets' : ''}. Selecting a row draws that file in <b>a</b>.`);
}

/** A metric's name with its structure where it is not the object itself: "volume", "mitochondria: share of the cell". */
function label(R, m) {
  return m.key.startsWith('own:') ? m.label : `${pretty(m.structure)}: ${m.label}`;
}
