// Contact groups: instances of one structure that chain together, each touching the next within a gap that the reader
// sets. Left, the drawn object with its largest groups each in their own colour; right, how large the groups are in
// every object, and how much of each object's instances sit in one.
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { boxes, boxScale, axis, strip, chip, groupKey, hist, GROUP_MARK } from '../kit/charts.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';
import { q, query } from '../kit/data.js';
import { INK, MUTED, pretty, prose, fmt, fitName } from '../kit/style.js';
import { quantile } from '../kit/stats.js';

const W = 720, LW = 300, TOPN = 6;
// The largest groups, told apart; the rest of the grouped instances share the structure's colour, lone ones are faint.
const DISTINCT = ['#1b6f8f', '#c2571a', '#6a4c93', '#2f8f46', '#b0263b', '#8a6d1d'];

export function canShowChains(R) { return R.has('contact_gap') && R.has('contact_label_a') && R.has('instance_entity'); }

export async function chains(host, R, { id, number, colours }) {
  const withContacts = (await query(`SELECT contact_entity AS s, count(*) AS n FROM ${R.src} WHERE row_type = 'contact' GROUP BY 1 ORDER BY 2 DESC`))
    .map(r => r.s).filter(x => R.manyInstances(x));
  if (!withContacts.length) return null;
  let s = withContacts.includes(chosen('chains', 'of')) ? chosen('chains', 'of') : withContacts[0];
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  const draw = async () => {
    wrap.innerHTML = '';
    const data = await load(R, s);
    const L = layout(R);
    const fig = new Figure(wrap, { width: W, height: L.H, number, title: 'Contact groups' });
    let gap = Math.min(data.top, +chosen('chains', 'gap', data.top / 4)) || data.top / 4;
    const shapes = await shapesOf(R, id, { structures: [R.mask, s].filter(Boolean) });
    const redraw = () => { paint(fig, R, s, id, colours, data, gap, shapes, L, number); };
    // The structure, and the gap within which two instances count as touching.
    if (withContacts.length > 1) {
      const sel = document.createElement('select');
      sel.innerHTML = withContacts.map(x => `<option value="${esc(x)}" ${x === s ? 'selected' : ''}>${esc(pretty(x))}</option>`).join('');
      sel.onchange = () => { s = sel.value; choose('chains', 'of', s, withContacts[0]); choose('chains', 'gap', null); draw(); };
      fig.controls.append(sel);
    }
    const range = document.createElement('input'), out = document.createElement('span');
    Object.assign(range, { type: 'range', min: 0, max: data.top, step: data.top / 200, value: gap });
    range.style.width = '120px';
    out.textContent = `${fmt(gap)} ${R.unit}`;
    let t;
    range.oninput = () => { gap = +range.value; choose('chains', 'gap', gap.toPrecision(3)); out.textContent = `${fmt(gap)} ${R.unit}`; clearTimeout(t); t = setTimeout(redraw, 60); };
    fig.controls.append(' within ', range, out);
    redraw();
  };
  await draw();
}

/** Every contact of one structure, and every instance of it, by object. */
async function load(R, s) {
  const c = await query(`SELECT object_id AS o, contact_label_a AS a, contact_label_b AS b, contact_gap AS g FROM ${R.src}
    WHERE row_type = 'contact' AND contact_entity = ${q(s)} AND isfinite(contact_gap)`);
  const inst = await query(`SELECT object_id AS o, instance_label AS l FROM ${R.src} WHERE row_type = 'instance' AND instance_entity = ${q(s)}`);
  const by = {};
  for (const r of inst) (by[r.o] ??= { labels: [], edges: [] }).labels.push(r.l);
  for (const r of c) by[r.o]?.edges.push(r);
  const gaps = c.map(r => r.g).sort((x, y) => x - y);
  return { by, top: gaps.at(-1) || 1 };
}

/** Groups at a gap: each instance's group, by union-find over the contacts no wider than the gap. */
function groupsAt(obj, gap) {
  const parent = new Map(obj.labels.map(l => [l, l]));
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (const e of obj.edges) if (e.g <= gap && parent.has(e.a) && parent.has(e.b)) { const ra = find(e.a), rb = find(e.b); if (ra !== rb) parent.set(ra, rb); }
  const members = new Map();
  for (const l of obj.labels) { const r = find(l); members.set(r, (members.get(r) || 0) + 1); }
  return { root: l => find(l), members };
}

/** The rows the right side shares, a row per object by group, and the height they make. */
function layout(R) {
  const objs = R.objects.slice().sort((a, b) => R.groups.indexOf(a.group) - R.groups.indexOf(b.group));
  // Past a few dozen objects a row is a group, its objects pooled.
  if (objs.length > 48) {
    const rowH = 12, top = R.groups.length > 1 ? 34 : 22;
    const rows = R.groups.map((g, k) => ({ o: { group: g, name: g || 'all', object_id: null }, os: objs.filter(o => o.group === g).map(o => o.object_id), dy: k * rowH + rowH / 2 }));
    const yy = R.groups.length * rowH;
    return { rows, yy, top, many: false, pooled: true, rowH, H: Math.max(380, top + yy + 220) };
  }
  const many = objs.length > 24, rowH = objs.length <= 12 ? 10 : many ? 4 : 7;
  const top = R.groups.length > 1 ? 34 : 22;
  let yy = 0;
  const rows = objs.map((o, k) => { if (k && o.group !== objs[k - 1].group) yy += 5; const r = { o, dy: yy + rowH / 2 }; yy += rowH; return r; });
  return { rows, yy, top, many, rowH, H: Math.max(380, top + yy + 220) };
}

function paint(fig, R, s, id, colours, data, gap, shapes, { rows, yy, top, many, pooled, rowH, H }, number) {
  const view = { shapes };
  // Per object: the members of each group of two or more, and the share of instances in one.
  const per = Object.entries(data.by).map(([o, obj]) => {
    const g = groupsAt(obj, gap), sizes = [...g.members.values()].filter(n => n > 1).sort((a, b) => a - b);
    return { o, g, sizes, share: (sizes.at(-1) || 0) / Math.max(1, obj.labels.length) };
  });

  // Left: the drawn object, its largest groups each in a colour.
  const mine = per.find(p => p.o === id);
  const roots = mine ? [...mine.g.members.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, TOPN).map(([r]) => r) : [];
  const parts = { lone: [], rest: [] }, cols = { lone: '#a9a49b', rest: colours[s] };
  roots.forEach((r, i) => { parts['g' + i] = []; cols['g' + i] = DISTINCT[i]; });
  const src = view.shapes[s] || {};
  const split = {};
  for (const k of Object.keys(parts)) split[k] = { name: k, meshes: [], ellipsoids: [], tubes: [], outlines: [] };
  for (const kind of ['meshes', 'ellipsoids', 'tubes', 'outlines']) for (const it of src[kind] || []) {
    const r = mine?.g.root(it.label), i = roots.indexOf(r);
    split[i >= 0 ? 'g' + i : (mine?.g.members.get(r) || 1) > 1 ? 'rest' : 'lone'][kind].push(it);
  }
  const panelH = H - 24;
  if (!fig.p) {
    const v = viewOf({ [R.mask]: view.shapes[R.mask], [s]: src }, R.mask, LW / panelH, { dims: R.dims, margin: 1.03 });
    fig.p = fig.panel3d({ x: 0, y: 20, w: LW, h: panelH }, { view: v, cut: R.dims === 3, slab: v.span * .16 });
    fig.p.lights = fig.p.scene.children.slice();
  }
  const p = fig.p;
  p.scene.children.slice().forEach(c => { if (!p.lights.includes(c)) p.scene.remove(c); });
  const turned = p.turned; p.setTurned(false); p.outside = []; p.mats = [];
  drawShapes(p, { ...(R.mask ? { [R.mask]: view.shapes[R.mask] } : {}), ...split }, { mask: R.mask, colours: cols, dims: R.dims });

  // Right: members per group, a row per object; and the share of instances in a group.
  const x0 = LW + 24, lab = 66, bx = x0 + lab, bw = W - bx - 6;
  const perOf = Object.fromEntries(per.map(x => [x.o, x]));
  const boxRows = rows.map(r => { const sz = (r.os || [r.o.object_id]).flatMap(o => perOf[o]?.sizes || []).sort((a, b) => a - b);
    return sz.length ? { q: [.05, .25, .5, .75, .95].map(f => quantile(sz, f)), y: top + 14 + r.dy, g: Math.max(0, R.groups.indexOf(r.o.group)), me: r.o.object_id === id } : null; }).filter(Boolean);
  let ink = R.groups.length > 1 ? groupKey(x0, 12, R.groups) : '';
  ink += `<text class="ptitle" x="${bx}" y="${top + 6}">Instances in each group</text>`;
  if (boxRows.length) {
    const xs = boxScale(boxRows, bx + 3, bx + bw - 3, { log: true, lo: 2 });
    ink += boxes(boxRows, xs, { colour: colours[s], h: Math.min(6, rowH - 2) }) + axis(xs, null, 'instances', { y: top + 14 + yy + 2 });
  }
  if (!many) for (const r of rows) ink += `<text class="${r.o.object_id === id ? 'name' : 'tick'}" x="${bx - 6}" y="${top + 14 + r.dy + 2.5}" text-anchor="end">${esc(fitName(r.o.name, lab - 8, 4.8))}</text>`;
  const sy = top + 14 + yy + 40;
  ink += `<text class="ptitle" x="${bx}" y="${sy}">Share of the instances in the largest group</text>`;
  ink += strip({ x: bx, y: sy + 8, w: bw, h: 20 }, { values: per.map(pp => ({ v: pp.share * 100, g: Math.max(0, R.groups.indexOf(R.byId[pp.o]?.group)), me: pp.o === id })),
    groups: Math.max(1, R.groups.length > 1 ? R.groups.length : 1), lo: 0, hi: 100, label: `%, one per ${R.noun}`, colour: colours[s] }).svg;
  // The colours' key, under the drawing.
  let kx = 0;
  ink += chip(kx, 12, colours[s], pretty(s)); kx += 14 + pretty(s).length * 6.4;
  roots.forEach((r, i) => { ink += `<rect x="${kx}" y="${5}" width="7" height="7" rx="1.5" fill="${DISTINCT[i]}"/>`; kx += 10; });
  ink += `<text class="sub" x="${kx + 2}" y="${11}">${roots.length ? 'the largest groups' : ''}</text>`
    + `<rect x="${kx + (roots.length ? 84 : 2)}" y="5" width="7" height="7" rx="1.5" fill="#a9a49b"/><text class="sub" x="${kx + (roots.length ? 94 : 12)}" y="11">alone</text>`;
  // Neighbours: how many other instances lie within the gap of each instance, this object's as bars, each group's as a line.
  const ny = sy + 58;
  const degrees = o => { const obj = data.by[o]; if (!obj) return []; const d = new Map(obj.labels.map(l => [l, 0]));
    for (const e of obj.edges) if (e.g <= gap) { if (d.has(e.a)) d.set(e.a, d.get(e.a) + 1); if (d.has(e.b)) d.set(e.b, d.get(e.b) + 1); } return [...d.values()]; };
  const all = Object.keys(data.by).map(o => ({ o, d: degrees(o) }));
  const top99 = Math.max(4, quantile(all.flatMap(x => x.d).sort((a, b) => a - b), .99) || 4);
  ink += `<text class="ptitle" x="${bx}" y="${ny}">Neighbours of each instance within the gap</text>`;
  ink += hist({ x: bx, y: ny + 8, w: bw, h: H - ny - 14 }, { bins: Math.min(30, Math.round(top99) + 1), lo: -.5, hi: Math.round(top99) + .5, label: 'other instances within the gap', ylabel: '% of instances',
    series: [{ values: all.find(x => x.o === id)?.d || [], fill: colours[s], opacity: .6 },
      ...(R.groups.length > 1 ? R.groups.map((g, i) => ({ values: all.filter(x => R.byId[x.o]?.group === g).flatMap(x => x.d), line: INK, dash: GROUP_MARK[i % 4].dash, weight: .9 })) : [])] }).svg;
  fig.layers.static = ink;
  fig.paint();
  if (turned) p.setTurned(true);
  p.draw();
  const V = R.dims === 2 ? 'pixel' : 'voxel';
  fig.setCaption(`<b>${esc(number)} | Contacts and contact groups of the ${esc(prose(s))}.</b> Two instances of the ${esc(prose(s))} are in contact when the distance between the centres of their closest ${V}s is at most the gap set with the slider. The run recorded every pair up to its contact distance${data.top ? ` (${esc(fmt(data.top))} ${esc(R.unit)}, the end of the slider)` : ''}. A contact group is a chain of instances in which each one is in contact with the next.
    On the left is ${esc(R.byId[id].name)}${R.dims === 3 ? ', cut open' : ''}. The largest groups each have their own colour, the other instances in groups have the colour of the structure, and instances without a contact are pale.
    The charts on the right show, from the top, the number of instances in each group of two or more ${pooled ? 'with a row for each group of ' + esc(R.noun) + 's' : `with a row for each ${esc(R.noun)}${R.groups.length > 1 ? ', sorted by group' : ''}`}, the fraction of the instances of each ${esc(R.noun)} that lie in its largest group, and the number of other instances in contact with each instance (bars for ${esc(R.byId[id].name)}${R.groups.length > 1 ? ', lines for each group' : ''}). All three charts follow the slider.`);
}
