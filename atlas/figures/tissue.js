// The objects of one file where they lie: a tissue of cells, say, each drawn as a ball of its own volume at its centre, coloured by
// one measurement and cut open through the middle. Beside it, the colour's key as the measurement's distribution over the file, and
// how the measurement runs along the file's long axis.
import * as THREE from 'three';
import { Figure, esc } from '../kit/figure.js';
import { scale, axis, bin } from '../kit/charts.js';
import { INK, MUTED, RULE, pretty, prose } from '../kit/style.js';
import { fiveOf } from '../kit/stats.js';

const W = 720, H = 400, LW = 430, MIN = 20, BINS = 24;
// Light to dark: low values recede, high ones stand out.
const RAMP = ['#f3efe4', '#dcd3bd', '#bfb59c', '#9d9a86', '#727d7d', '#4b5d6c', '#2c3e52'];

/** Whether some file holds enough objects with a centre to be a tissue. */
export function canShowTissue(R) {
  return R.dims === 3 && filesOf(R).length > 0;
}

function filesOf(R) {
  const by = {};
  for (const o of R.objects) if (o.object_file && Number.isFinite(o.object_center_x) && Number.isFinite(o.size)) (by[o.object_file] ??= []).push(o);
  return Object.entries(by).filter(([, os]) => os.length >= MIN).sort((a, b) => b[1].length - a[1].length);
}

function rampAt(t) {
  const x = Math.max(0, Math.min(1, t)) * (RAMP.length - 1), i = Math.min(RAMP.length - 2, Math.floor(x));
  return new THREE.Color(RAMP[i]).lerp(new THREE.Color(RAMP[i + 1]), x - i);
}

/** The principal axes of a set of points, longest first, and their centre. */
function axesOf(pts) {
  const n = pts.length, c = [0, 1, 2].map(k => pts.reduce((s, p) => s + p[k], 0) / n);
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pts) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += (p[i] - c[i]) * (p[j] - c[j]) / n;
  // Power iteration with deflation: three axes of a 3 x 3 matrix.
  const axes = [];
  let M = C.map(r => r.slice());
  for (let k = 0; k < 3; k++) {
    let v = [1, .7, .3].map((x, i) => x + i * .01);
    for (let it = 0; it < 100; it++) {
      for (const a of axes) { const d = a[0] * v[0] + a[1] * v[1] + a[2] * v[2]; v = v.map((x, i) => x - d * a[i]); }
      const w = M.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
      const l = Math.hypot(...w) || 1; v = w.map(x => x / l);
    }
    axes.push(v);
  }
  return { centre: c, axes };
}

export async function tissue(host, R, { number, colours, id, file = null, metric = null }) {
  const files = filesOf(R);
  if (!files.length) return null;
  const mine = R.byId[id]?.object_file;
  let fileKey = file && files.some(f => f[0] === file) ? file : files.some(f => f[0] === mine) ? mine : files[0][0];
  const choices = R.metrics.filter(m => Object.keys(m.values).length >= MIN);
  let key = metric && choices.some(m => m.key === metric) ? metric : (choices.find(m => m.key === 'own:volume') || choices[0])?.key;
  const wrap = document.createElement('div');
  host.appendChild(wrap);

  const draw = async () => {
    wrap.innerHTML = '';
    const objs = files.find(f => f[0] === fileKey)[1];
    const m = choices.find(c => c.key === key);
    const name = m ? `${m.structure === R.mask ? `the ${R.noun}'s own` : prose(m.structure)} ${m.label}` : R.sizeWord;
    const fig = new Figure(wrap, { width: W, height: H, number, title: `The ${R.noun}s in place` });

    // Header: which file, and which measurement colours the objects.
    if (files.length > 1) {
      const sel = document.createElement('select');
      sel.innerHTML = files.map(([f, os]) => `<option value="${esc(f)}" ${f === fileKey ? 'selected' : ''}>${esc(os[0].group ? os[0].group : f)} (${os.length.toLocaleString('en')})</option>`).join('');
      sel.onchange = () => { fileKey = sel.value; draw(); };
      fig.controls.append(sel);
    }
    const pick = document.createElement('select');
    pick.innerHTML = choices.map(c => `<option value="${esc(c.key)}" ${c.key === key ? 'selected' : ''}>${esc(pretty(c.structure))}: ${esc(c.label)}</option>`).join('');
    pick.onchange = () => { key = pick.value; draw(); };
    fig.controls.append(' colour: ', pick);

    // The value of each object as its place among the file's objects, 0 to 1, so the ramp is used evenly whatever the spread.
    const vals = objs.map(o => m?.values[o.object_id]);
    const sorted = vals.filter(Number.isFinite).sort((a, b) => a - b);
    const rank = v => { if (!Number.isFinite(v) || sorted.length < 2) return null; let lo = 0, hi = sorted.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; } return lo / (sorted.length - 1); };

    // The view: looking down the file's shortest axis, its longest across; cut through the middle, a slab a few objects deep.
    const pts = objs.map(o => [o.object_center_x, o.object_center_y, o.object_center_z]);
    const { centre, axes } = axesOf(pts);
    const radius = o => Math.cbrt(3 * o.size / (4 * Math.PI));
    const rMed = fiveOf(objs.map(radius)).q[2];
    const along = p => (p[0] - centre[0]) * axes[0][0] + (p[1] - centre[1]) * axes[0][1] + (p[2] - centre[2]) * axes[0][2];
    const across = p => (p[0] - centre[0]) * axes[1][0] + (p[1] - centre[1]) * axes[1][1] + (p[2] - centre[2]) * axes[1][2];
    const a = pts.map(along), b = pts.map(across);
    const pad = rMed * 2.5;
    const spanX = (Math.max(...a) - Math.min(...a)) / 2 + pad, spanY = (Math.max(...b) - Math.min(...b)) / 2 + pad;
    const ph = H - 34, aspect = LW / ph;
    const mid = [0, 1, 2].map(k => centre[k] + axes[0][k] * (Math.max(...a) + Math.min(...a)) / 2 + axes[1][k] * (Math.max(...b) + Math.min(...b)) / 2);
    const view = { centre: mid, dir: axes[2], up: axes[1], span: Math.max(spanY, spanX / aspect), cutAt: 0 };
    // A layer through the middle: the objects whose centre lies within one typical radius of the middle plane, each drawn whole.
    const depth = q => (q[0] - mid[0]) * axes[2][0] + (q[1] - mid[1]) * axes[2][1] + (q[2] - mid[2]) * axes[2][2];
    const inLayer = objs.map((o, i) => Math.abs(depth(pts[i])) <= rMed);
    const p = fig.panel3d({ x: 0, y: 0, w: LW, h: ph }, { view, cut: false, bar: true });
    const geo = new THREE.SphereGeometry(1, 18, 12);
    const layer = objs.filter((_, i) => inLayer[i]);
    const mesh = new THREE.InstancedMesh(geo, p.material('#ffffff'), Math.max(1, layer.length));
    const mat = new THREE.Matrix4(), none = new THREE.Color('#e4e0d6');
    let n = 0;
    objs.forEach((o, i) => {
      if (!inLayer[i]) return;
      const r = radius(o) * .92;
      mat.makeScale(r, r, r).setPosition(...pts[i]);
      mesh.setMatrixAt(n, mat);
      const t = rank(vals[i]);
      mesh.setColorAt(n++, t == null ? none : rampAt(t));
    });
    mesh.count = n;
    p.add(mesh);
    const me = objs.find(o => o.object_id === id);
    if (me && inLayer[objs.indexOf(me)]) p.label(`the ${R.noun} drawn`, [me.object_center_x, me.object_center_y, me.object_center_z], 'tl');

    // Right: the key, as the distribution over this file's objects, each bar in its colour; then the measurement along the long axis.
    const x0 = LW + 24, rw = W - x0 - 6;
    let ink = `<text class="name" x="${x0}" y="12">${esc(name.charAt(0).toUpperCase() + name.slice(1))}</text>`
      + `<text class="sub" x="${x0}" y="24">${objs.length.toLocaleString('en')} ${esc(R.noun)}s in this file; colour by their order</text>`;
    if (sorted.length >= 2) {
      const lo = sorted[0], hi = sorted[sorted.length - 1], log = lo > 0 && hi / lo > 30;
      const x = scale(lo, hi, x0, x0 + rw, log);
      const counts = bin(sorted, x, BINS), top = Math.max(...counts), hh = 70, base = 40 + hh, bw = rw / BINS;
      counts.forEach((c, k) => {
        if (!c) return;
        // The bar's colour is the colour of the objects at its middle.
        const v = log ? Math.exp(Math.log(lo) + (k + .5) / BINS * (Math.log(hi) - Math.log(lo))) : lo + (k + .5) / BINS * (hi - lo);
        ink += `<rect x="${x0 + k * bw + .3}" y="${base - c / top * hh}" width="${bw - .6}" height="${c / top * hh}" fill="#${rampAt(rank(v)).getHexString()}" stroke="${RULE}" stroke-width=".4"/>`;
      });
      if (me && Number.isFinite(m?.values[id])) {
        const mx = x(m.values[id]);
        ink += `<line x1="${mx}" x2="${mx}" y1="${base + 2}" y2="${base - hh - 4}" stroke="${INK}" stroke-width=".7" stroke-dasharray="1.5 1.5"/>`;
      }
      ink += axis(x, base, '', { y: base });

      // Along the long axis: every object a dot, and the median of the objects in each stretch as a line.
      const y0 = 172, yh = H - y0 - 40;
      const ax = scale(Math.min(...a), Math.max(...a), x0, x0 + rw, false);
      const ay = scale(lo, hi, y0 + yh, y0, log);
      ink += `<text class="name" x="${x0}" y="${y0 - 14}">Along the long axis</text>`;
      const shown = objs.length > 3000 ? objs.filter((_, i) => i % Math.ceil(objs.length / 3000) === 0) : objs;
      for (const o of shown) {
        const v = m.values[o.object_id];
        if (!Number.isFinite(v)) continue;
        const i = objs.indexOf(o);
        ink += `<circle cx="${ax(a[i]).toFixed(1)}" cy="${ay(v).toFixed(1)}" r="1" fill="${MUTED}" fill-opacity=".35"/>`;
      }
      const stretches = 16, med = [];
      for (let k = 0; k < stretches; k++) {
        const l = ax.lo + k / stretches * (ax.hi - ax.lo), h = l + (ax.hi - ax.lo) / stretches;
        const here = objs.map((o, i) => [a[i], m.values[o.object_id]]).filter(([t, v]) => t >= l && t <= h && Number.isFinite(v)).map(([, v]) => v);
        if (here.length >= 5) med.push([(l + h) / 2, fiveOf(here).q[2]]);
      }
      if (med.length > 1) ink += `<path d="${med.map(([t, v], i) => `${i ? 'L' : 'M'}${ax(t).toFixed(1)},${ay(v).toFixed(1)}`).join('')}" fill="none" stroke="${INK}" stroke-width="1.4"/>`;
      // The vertical axis: its ends and middle, written on the left of the plot.
      for (const t of ay.ticks(3)) ink += `<line x1="${x0}" x2="${x0 + rw}" y1="${ay(t)}" y2="${ay(t)}" stroke="${RULE}" stroke-width=".4"/>`
        + `<text class="tick" x="${x0 + rw}" y="${ay(t) - 2}" text-anchor="end">${esc(fmtTick(t))}</text>`;
      ink += axis(ax, y0 + yh, `position along the long axis, ${R.unit}`, { y: y0 + yh, ticks: 4 });
    }
    fig.ink(ink);
    await fig.drawAll();
    fig.setCaption(`<b>${esc(number)}.</b> The ${esc(R.noun)}s of one file where they lie, each drawn as a ball of its own ${esc(R.sizeWord)} at its centre, looking down the file's shortest axis: those whose centre lies in a layer one typical ${esc(R.noun)} thick through the middle.
      Colour is ${esc(name)}, by each ${esc(R.noun)}'s place in order among the file's ${esc(R.noun)}s, light to dark; grey where it was not measured.
      Right: the same colours over the distribution of the ${esc(R.noun)}s, over every ${esc(R.noun)} of the file, the ${esc(R.noun)} drawn in the other figures dashed; below, each ${esc(R.noun)} by its position along the file's longest axis, the line the median of each stretch.`);
  };
  await draw();
}

const fmtTick = v => Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en') : String(+v.toPrecision(3));
