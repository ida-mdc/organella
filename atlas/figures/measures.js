// Everything measured of one structure, a small panel per measurement on one shared set of rows: a row per object
// (or per group, pooled), each a box over the middle half of its instances. Size and shape first, then how far the
// structure lies from each other structure, then how far its ends do. A mask has one value per object: a dot.
import { chosen, choose } from '../kit/state.js';
import { Figure, esc } from '../kit/figure.js';
import { boxes, boxScale, axis, GROUP_MARK, groupKey, strip, stripWords } from '../kit/charts.js';
import { INSTANCE_METRICS, withUnit, query, q, col, capNote, capLabel } from '../kit/data.js';
import { INK, MUTED, RULE, pretty, prose, fitName } from '../kit/style.js';
import { fiveOf } from '../kit/stats.js';
import { shapesOf, viewOf, drawShapes } from '../kit/cell.js';

const W = 720, LAB = 78, COLS = 3, GAP = 16;
// The whole-structure measurements of a mask, and what they are called.
const MASK_METRICS = { volume: 'volume', area: 'area', surface_area: 'surface area', perimeter: 'perimeter', sphericity: 'sphericity',
  circularity: 'circularity', aspect_ratio_major_minor: 'aspect ratio', polar_dist: 'offset from the centre', polar_depth: 'depth below the boundary' };
const Q5 = '[0.05, 0.25, 0.5, 0.75, 0.95]';

/** Can this structure be shown: does it have instances, or whole-structure measurements in at least two objects? */
export function canShowMeasures(R, s) {
  return R.instanceStructures.some(x => x.s === s) || R.entities.filter(e => e.entity_name === s).length >= 2;
}

export async function measures(host, R, { structure, number, colours, id, by = null, onPick = null }) {
  const isMask = !R.instanceStructures.some(x => x.s === structure);
  const panels = isMask ? await maskPanels(R, structure) : await instancePanels(R, structure);
  // A measurement with one value everywhere (a distance that is always the cap, say) has nothing to show; the middle half of
  // every object is enough to tell, so a few instances off the cap do not keep it.
  for (let i = panels.length - 1; i >= 0; i--) {
    const v = panels[i].rows.flatMap(r => [r.q[1], r.q[3]]).filter(Number.isFinite);
    if (!v.length || Math.max(...v) - Math.min(...v) <= 1e-9 * Math.max(1, Math.abs(v[0]))) panels.splice(i, 1);
  }
  if (!panels.length) return null;
  // By default the groups pooled, with the drawn object under them; each object a row of its own when asked for, or when there are no groups.
  const many = R.objects.length > 24, home = R.groups.length > 1 ? 'group' : 'object';
  let mode = by || chosen('m:' + structure, 'rows') || home;
  const wrap = document.createElement('div');
  host.appendChild(wrap);
  const draw = async () => {
    wrap.innerHTML = '';
    // One value per object in every panel (a mask, or a structure each object holds one of): a strip per measurement, as in the
    // groups figure, a dot per object in a row per group.
    const single = panels.every(p => p.rows.every(r => r.single || r.q[0] === r.q[4]));
    // A mask is drawn as it lies in the circled cell, beside its values.
    const shapes = isMask && single ? await shapesOf(R, id, { structures: [R.mask, structure].filter(Boolean) }) : null;
    const fig = (single ? buildStrips : build)(wrap, R, { structure, number, colours, id, panels, mode, isMask, shapes });
    if (R.groups.length > 1 && !isMask && !many && !single) {
      const sel = document.createElement('select');
      sel.innerHTML = `<option value="object" ${mode === 'object' ? 'selected' : ''}>each ${esc(R.noun)}</option><option value="group" ${mode === 'group' ? 'selected' : ''}>each group, pooled</option>`;
      sel.onchange = () => { mode = sel.value; choose('m:' + structure, 'rows', mode, home); draw(); };
      fig.controls.append('rows: ', sel);
    }
    // A size or shape panel clicked shows that measurement in the structure's lettered figure.
    if (onPick) fig.svg.addEventListener('click', e => { const k = e.target.dataset?.k; if (k && INSTANCE_METRICS[k]) onPick(k); });
    await fig.drawAll();
  };
  await draw();
}

/** The group of each object, as a table to join: only an object's own row says which group it is in. */
const groupsOf = R => `(SELECT object_id, coalesce(imported_path_short, '') AS g FROM ${R.src} WHERE row_type = 'object')`;

/** Quantiles per object (and per group, pooled) of each instance measurement and of each distance. */
async function instancePanels(R, s) {
  const out = [];
  const ms = R.instMetrics.filter(m => R.metrics.some(x => x.key === `inst:${s}:${m}`) || m === 'instance_polar_dist');
  if (ms.length) {
    const sel = ms.map(m => `quantile_cont(${col(m)}, ${Q5}) FILTER (WHERE isfinite(${col(m)})) AS ${col(m)}`).join(', ');
    const [per, pooled] = await Promise.all([
      query(`SELECT object_id, ${sel} FROM ${R.src} WHERE row_type = 'instance' AND instance_entity = ${q(s)} GROUP BY 1`),
      query(`SELECT o.g, ${sel} FROM ${R.src} JOIN ${groupsOf(R)} o USING (object_id) WHERE row_type = 'instance' AND instance_entity = ${q(s)} GROUP BY 1`),
    ]);
    for (const m of ms) {
      const rows = per.filter(r => r[m]).map(r => ({ id: r.object_id, q: [...r[m]] }));
      if (rows.length < 1 || rows.every(r => r.q[0] === r.q[4] && r.q[0] == null)) continue;
      out.push({ part: 'Size and shape of each instance', title: withUnit(INSTANCE_METRICS[m], m, R.unit), rows,
        groups: pooled.filter(r => r[m]).map(r => ({ g: String(r.g ?? ''), q: [...r[m]] })),
        log: /volume|area|perimeter|length$/.test(m) ? null : false, key: m });
    }
  }
  if (R.targets.some(t => t.s === s)) {
    const ends = R.has('distance_end_min');
    const sel = `quantile_cont(distance, ${Q5}) FILTER (WHERE isfinite(distance)) AS d`
      + (ends ? `, quantile_cont(distance_end_min, ${Q5}) FILTER (WHERE isfinite(distance_end_min)) AS e` : '');
    const [per, pooled] = await Promise.all([
      query(`SELECT object_id, distance_target AS t, ${sel} FROM ${R.src} WHERE row_type = 'distance' AND distance_entity = ${q(s)} GROUP BY 1, 2`),
      query(`SELECT o.g, distance_target AS t, ${sel} FROM ${R.src} JOIN ${groupsOf(R)} o USING (object_id) WHERE row_type = 'distance' AND distance_entity = ${q(s)} GROUP BY 1, 2`),
    ]);
    const targets = [...new Set(per.map(r => r.t))].filter(t => t !== R.mask).sort((a, b) => R.structures.findIndex(x => x.name === a) - R.structures.findIndex(x => x.name === b));
    for (const [field, part, word] of [['d', 'Instance distance to structures' + capLabel(R), 'to'], ['e', 'Instance end distance to structures' + capLabel(R), 'end to']]) {
      if (field === 'e' && !ends) continue;
      for (const t of targets) {
        const rows = per.filter(r => r.t === t && r[field]).map(r => ({ id: r.object_id, q: [...r[field]] }));
        if (!rows.length) continue;
        out.push({ part, title: `${prose(t)}, ${R.unit}`, target: t, rows, distance: true,
          groups: pooled.filter(r => r.t === t && r[field]).map(r => ({ g: String(r.g ?? ''), q: [...r[field]] })), log: false, key: `${word}:${t}` });
      }
    }
  }
  return out;
}

/** One value per object of each whole-structure measurement of a mask, and its distances to each other structure. */
async function maskPanels(R, s) {
  const mine = R.entities.filter(e => e.entity_name === s);
  const out = [];
  for (const [m, word] of Object.entries(MASK_METRICS)) {
    // The object's own mask has no offset from its own centre or depth below its own boundary worth showing.
    if ((s === R.mask || !R.mask) && (m === 'polar_dist' || m === 'polar_depth')) continue;
    // Without an object mask a whole structure pools the pieces of many cells, whose shape together is no shape of anything.
    if (!R.mask && (m === 'sphericity' || m === 'circularity' || m === 'aspect_ratio_major_minor')) continue;
    const rows = mine.filter(e => Number.isFinite(e[m])).map(e => ({ id: e.object_id, q: [e[m], e[m], e[m], e[m], e[m]], single: true }));
    if (rows.length < 2) continue;
    out.push({ part: `The whole ${prose(s)}, once per ${R.noun}`, title: withUnit(word, m, R.unit), rows, groups: pooledOf(R, rows), log: false, key: m });
  }
  if (R.targets.some(t => t.s === s)) {
    const per = await query(`SELECT object_id, distance_target AS t, min(distance) FILTER (WHERE isfinite(distance)) AS d
      FROM ${R.src} WHERE row_type = 'distance' AND distance_entity = ${q(s)} GROUP BY 1, 2`);
    for (const t of [...new Set(per.map(r => r.t))]) {
      const rows = per.filter(r => r.t === t && r.d != null).map(r => ({ id: r.object_id, q: [r.d, r.d, r.d, r.d, r.d], single: true }));
      if (rows.length < 2) continue;
      out.push({ part: 'Distance to structures' + capLabel(R), title: `${prose(t)}, ${R.unit}`, rows, groups: pooledOf(R, rows), log: false, distance: true, key: `to:${t}` });
    }
  }
  return out;
}

/** Per group, the spread of one value per object: what a mask's rows pool to. */
function pooledOf(R, rows) {
  return R.groups.map(g => ({ g, q: fiveOf(rows.filter(r => R.byId[r.id]?.group === g).map(r => r.q[2])).q })).filter(x => x.q.every(Number.isFinite));
}

function buildStrips(host, R, { structure, number, id, panels, colours, shapes }) {
  // With a drawing, the strips take the width right of it, two to a line.
  const DW = shapes ? 230 : 0, X0 = shapes ? DW + 24 : 0, cols = shapes ? 2 : COLS;
  const G = Math.max(1, R.groups.length), rowH = R.objects.length > 40 ? 12 : 10, cw = (W - X0 - GAP * (cols - 1)) / cols;
  const ph = 16 + G * rowH + 26;
  let y = R.groups.length > 1 ? 20 : 4, c = 0, part = null, ink = R.groups.length > 1 ? groupKey(X0, 10, R.groups) : '';
  const placed = [];
  for (const p of panels) {
    if (p.part !== part) { if (c) { y += ph; c = 0; } y += 18; ink += `<text class="ptitle" x="${X0}" y="${y - 6}">${esc(p.part)}</text>`; part = p.part; }
    if (c === cols) { y += ph; c = 0; }
    placed.push({ p, x: X0 + c * (cw + GAP), y }); c++;
  }
  const H = Math.max(y + ph + 2, shapes ? DW + 40 : 0);
  const fig = new Figure(host, { width: W, height: H, number, title: `${pretty(structure)}: metrics per ${R.noun}` });
  if (shapes) {
    const rect = { x: 0, y: 24, w: DW, h: Math.min(H - 28, DW * 1.25) };
    const view = viewOf(shapes, R.mask, rect.w / rect.h, { dims: R.dims, margin: 1.03 });
    const panel = fig.panel3d(rect, { view, cut: false });
    const own = structure === R.mask;
    drawShapes(panel, shapes, { mask: R.mask, colours, dims: R.dims, order: R.order, whole: [structure], style: n => n === R.mask && !own ? { opacity: .12 } : {} });
    // The object itself is named alone ("Cell 5"); a structure in it as "Nucleus in cell 5".
    const nm = String(R.byId[id]?.name || '');
    ink += `<text class="ptitle" x="0" y="11">${esc(structure === R.mask ? (nm.startsWith(R.noun + ' ') ? nm.charAt(0).toUpperCase() + nm.slice(1) : `${pretty(structure)} ${nm}`) : `${pretty(structure)} in ${nm}`)}</text>`;
  }
  for (const { p, x, y } of placed) {
    const values = p.rows.map(r => ({ v: r.q[2], g: Math.max(0, R.groups.indexOf(R.byId[r.id]?.group)), me: r.id === id }));
    ink += `<text class="lab" x="${x}" y="${y + 9}">${esc(p.title)}</text>`;
    ink += strip({ x, y: y + 16, w: cw, h: G * rowH }, { values, groups: G, rowH, lo: p.distance ? 0 : undefined, names: R.groups }).svg;
  }
  fig.ink(ink);
  const named = esc(prose(structure)), cell = esc(R.byId[id]?.name || '');
  fig.setCaption(`<b>${esc(number)} | ${esc(pretty(structure))}: metrics per ${esc(R.noun)}.</b> ${shapes ? `The rendering shows ${structure === R.mask ? cell : `the ${named} of ${cell}`}, which is circled in each panel. ` : ''}Each panel shows one metric of the ${named} per ${esc(R.noun)}${R.groups.length > 1 ? ', with one row per group' : ''}${shapes ? '' : `; ${cell} is circled`}.` + (panels.some(p => p.distance) ? capNote(R) : ''));
  return fig;
}

function build(host, R, { structure, number, colours, id, panels, mode, isMask }) {
  const colour = colours[structure];
  // The rows every panel shares: objects by group, or the groups pooled with the drawn object under them.
  // Pooled by group when asked, and always when there are too many objects for a row each.
  const byGroup = (!isMask && mode === 'group') || R.objects.length > 24;
  const order = R.objects.slice().sort((a, b) => R.groups.indexOf(a.group) - R.groups.indexOf(b.group));
  // The drawn object gets its own row under the groups only where it holds the structure.
  const holds = panels.some(p => p.rows.some(r => r.id === id));
  const rowsOf = byGroup
    ? [...R.groups.map((g, i) => ({ key: 'g:' + g, label: R.groups.length > 1 ? g : `every ${R.noun}`, g: i, group: g })),
      ...(holds ? [{ key: id, label: R.byId[id]?.name, g: R.groups.indexOf(R.byId[id]?.group), me: true, gap: true }] : [])]
    : order.map((o, k) => ({ key: o.object_id, label: o.name, g: R.groups.length > 1 ? R.groups.indexOf(o.group) : 0, me: o.object_id === id,
      gap: k > 0 && o.group !== order[k - 1].group }));
  const n = rowsOf.length, rowH = n <= 6 ? 13 : n <= 12 ? 11 : n <= 24 ? 8 : 4, gapH = 5;
  let yy = 0;
  for (const r of rowsOf) { if (r.gap) yy += gapH; r.dy = yy + rowH / 2; yy += rowH; }
  const bodyH = yy, panelH = 16 + bodyH + 26;
  // The name column is as wide as the longest name it shows, between 78 and 150 px.
  const shown = rowsOf.filter(r => n <= 24 || r.me || r.group != null).map(r => String(r.label ?? ''));
  const LAB = Math.round(Math.min(150, Math.max(78, 14 + 5.4 * Math.max(0, ...shown.map(t => t.length)))));
  const cw = (W - LAB - GAP * (COLS - 1)) / COLS;

  // Panels flow in reading order; a new part starts a new line under its own heading.
  let y = R.groups.length > 1 ? 18 : 4, c = 0, part = null, ink = '';
  const placed = [];
  for (const p of panels) {
    if (p.part !== part) { if (c) { y += panelH; c = 0; } y += 18; ink += `<text class="ptitle" x="0" y="${y - 6}">${esc(p.part)}</text>`; part = p.part; }
    if (c === COLS) { y += panelH; c = 0; }
    placed.push({ p, x: LAB + c * (cw + GAP), y });
    c++;
  }
  const H = y + panelH + 4;
  const fig = new Figure(host, { width: W, height: H, number, title: `${pretty(structure)}: metrics per ${R.noun}` });
  if (R.groups.length > 1) ink += groupKey(LAB, 10, R.groups);

  const lineStarts = [...new Set(placed.map(pl => pl.y))];
  for (const pl of placed) {
    const { p, x, y } = pl;
    const top = y + 16;
    const rows = rowsOf.map(r => {
      const src = r.group != null ? p.groups.find(gr => gr.g === r.group) : p.rows.find(x => x.id === r.key);
      return src && { q: src.q, y: top + r.dy, g: r.g > 0 ? r.g : 0, me: r.me, single: src.single || (src.q[0] === src.q[4]) };
    }).filter(Boolean);
    if (!rows.length) continue;
    const xs = boxScale(rows, x + 3, x + cw - 3, { log: p.log, lo: p.distance ? 0 : null });
    ink += `<text class="lab" x="${x}" y="${y + 9}">${esc(p.title)}</text>`;
    // A faint rule per row so the eye can follow it across the panels.
    for (const r of rowsOf) ink += `<line x1="${x}" x2="${x + cw}" y1="${top + r.dy}" y2="${top + r.dy}" stroke="${r.me ? '#e4dfd4' : '#f0ede6'}" stroke-width="${r.me ? rowH - 1 : .6}"/>`;
    if (p.distance && R.reach != null && R.reach < xs.hi) ink += `<line x1="${xs(R.reach)}" x2="${xs(R.reach)}" y1="${top}" y2="${top + bodyH}" stroke="${MUTED}" stroke-dasharray="2 2" stroke-width=".7"/>`;
    ink += boxes(rows, xs, { colour, h: Math.min(5, rowH - 2) });
    ink += axis(xs, null, '', { y: top + bodyH + 2, ticks: 3 });
    if (INSTANCE_METRICS[p.key] && !isMask)
      pl.hit = `<rect class="hit" data-k="${esc(p.key)}" style="cursor:pointer" x="${x}" y="${y}" width="${cw}" height="${panelH - 4}" fill="transparent"/>`;
  }
  // Row names once per line of panels, on the left.
  for (const ly of lineStarts) for (const r of rowsOf) {
    if (n > 24 && !r.me && r.group == null) continue;
    ink += `<text class="${r.me ? 'name' : 'tick'}" x="${LAB - 8}" y="${ly + 16 + r.dy + 2.5}" text-anchor="end">${esc(fitName(r.label, LAB - 10, 4.8))}</text>`;
  }
  fig.ink(ink + placed.map(pl => pl.hit || '').join(''));
  const named = esc(prose(structure)), cell = esc(R.byId[id]?.name || '');
  fig.setCaption(`<b>${esc(number)} | ${esc(pretty(structure))}: metrics per ${esc(R.noun)}.</b> ${isMask ? `Each panel shows one metric of the ${named} per ${esc(R.noun)}.` : `Each panel shows one metric over the instances of the ${named}, with ${byGroup ? (holds ? `one row per group and one for ${cell}` : 'one row per group') : `one row per ${esc(R.noun)}`}. Selecting a panel shows that metric in the instance figure of the ${named}.`}` + (panels.some(p => p.distance) ? capNote(R) : ''));
  return fig;
}
