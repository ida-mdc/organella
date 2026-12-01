// What a served report shows, as a JSON fingerprint, so a change to the page's code can be checked to draw the same thing.
//
//   node snapshot.mjs URL [--png DIR] [--pins N] [timeoutSeconds]   print the fingerprint (a screenshot per step into DIR; only the first N pins)
//   node snapshot.mjs --compare A.json B.json              print what differs; exit 1 if anything does
//
// The fingerprint holds, for the page as drawn: every chart (title, axes, each trace's data), the text of every section, the gallery
// thumbnails, and the 3D scene after each "Show in 3D" button is pressed (the objects in it and the polarity overlay's geometry, colours
// and draw order). Numbers are rounded so a machine's last digit does not show. Exit 77 when there is no Chrome.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPage, sleep } from './chrome.mjs';

const hash = (text) => createHash('sha1').update(text).digest('hex').slice(0, 12);

if (process.argv[2] === '--compare') {
  const [left, right] = process.argv.slice(3).map((file) => JSON.parse(readFileSync(file, 'utf8')));
  const differences = [];
  const walk = (a, b, path) => {
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[key], b[key], `${path}/${key}`);
    } else if (JSON.stringify(a) !== JSON.stringify(b)) differences.push(`${path}: ${JSON.stringify(a)?.slice(0, 80)} != ${JSON.stringify(b)?.slice(0, 80)}`);
  };
  walk(left, right, '');
  console.log(differences.length ? differences.join('\n') : 'identical');
  process.exit(differences.length ? 1 : 0);
}

const args = process.argv.slice(2);
const pngAt = args.indexOf('--png');
const pngDir = pngAt >= 0 ? args.splice(pngAt, 2)[1] : null;
const pinsAt = args.indexOf('--pins');
const maxPins = pinsAt >= 0 ? Number(args.splice(pinsAt, 2)[1]) : 60;
const [url, timeoutSeconds = '120'] = args;
if (pngDir) mkdirSync(pngDir, { recursive: true });
const { evaluate, screenshot, problems, close } = await openPage(url, { width: 1400, height: 900 });

// Drawn: charts present and no longer growing, and, when there is geometry, the 3D stage built.
const ready = `JSON.stringify({ charts: document.querySelectorAll('.js-plotly-plot').length,
  stage: typeof scene !== 'undefined' && !!scene.stage, geometry: typeof report !== 'undefined' && hasGeometry() })`;
const deadline = Date.now() + Number(timeoutSeconds) * 1000;
let last = null, steady = 0;
while (Date.now() < deadline && steady < 4) {
  await sleep(1000);
  const raw = await evaluate(ready); if (!raw) continue;
  const now = JSON.parse(raw);
  steady = last && now.charts > 0 && now.charts === last.charts && (!now.geometry || now.stage) ? steady + 1 : 0;
  last = now;
}

const round = `const r = (v, d = 3) => typeof v === 'number' && isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : v;`;
const page = JSON.parse(await evaluate(`(() => { ${round}
  const text = (e) => e.innerText.trim();
  const charts = [...document.querySelectorAll('.js-plotly-plot')].map((el) => ({
    title: el.layout?.title?.text ?? null, x: el.layout?.xaxis?.title?.text ?? null, y: el.layout?.yaxis?.title?.text ?? null,
    traces: (el.data ?? []).map((t) => ({ type: t.type, name: t.name ?? null, mode: t.mode ?? null,
      x: Array.isArray(t.x) ? [...t.x].slice(0, 400).map((v) => typeof v === 'number' ? r(v) : v) : null,
      y: Array.isArray(t.y) ? [...t.y].slice(0, 400).map((v) => typeof v === 'number' ? r(v) : v) : null })) }));
  const sections = Object.fromEntries([...document.querySelectorAll('[id^="s-"]')].filter((e) => /^s-[a-z0-9]+$/.test(e.id)).map((e) => [e.id, text(e)]));
  const thumbs = [...document.querySelectorAll('.gallery-card')].map((card) => ({ caption: text(card), pixels: card.querySelector('canvas').toDataURL() }));
  return JSON.stringify({ charts, sections, thumbs }); })()`));

const fingerprint = {
  charts: page.charts,
  sections: Object.fromEntries(Object.entries(page.sections).map(([id, text]) => [id, { length: text.length, hash: hash(text) }])),
  thumbs: page.thumbs.map((t) => ({ caption: t.caption, pixels: hash(t.pixels) })),
  sceneSteps: [],
};

// The scene as three.js holds it: every object with what draws it, and the geometry's vertices.
const sceneOf = `(() => { ${round}
  const stage = scene.stage; if (!stage) return null;
  const describe = (o) => { const m = o.material, g = o.geometry, p = g?.attributes?.position;
    let sum = 0; if (p) for (let i = 0; i < p.array.length; i++) sum += p.array[i] * (1 + (i % 7));
    return { type: o.type, name: o.name || null, order: o.renderOrder, visible: o.visible, position: o.position.toArray().map((v) => r(v)),
      scale: o.scale.toArray().map((v) => r(v)), colour: m?.color ? m.color.getHexString() : null, opacity: m ? r(m.opacity) : null,
      vertices: p ? p.count : null, positions: p ? r(sum, 2) : null, children: o.children.map(describe) }; };
  const view = stage.view();
  return JSON.stringify({ view: Object.fromEntries(Object.entries(view).map(([k, v]) => [k, typeof v === 'number' ? r(v) : v])),
    scene: stage.scene.children.map(describe), overlay: stage.overlay ? describe(stage.overlay) : null,
    status: (document.getElementById('s-3d')?.innerText ?? '').trim().replace(/\d+ fps · /g, '') }); })()`;

const buttons = await evaluate(`document.querySelectorAll('.pin-3d').length`);
for (let i = 0; i < Math.min(buttons, maxPins); i++) {
  const key = await evaluate(`(() => { const b = document.querySelectorAll('.pin-3d')[${i}]; b.click(); return b.dataset.explain; })()`);
  await sleep(2500);
  const seen = await evaluate(sceneOf);
  if (pngDir) writeFileSync(join(pngDir, `pin-${String(i).padStart(2, '0')}.png`), await screenshot());
  fingerprint.sceneSteps.push({ key, ...(seen ? JSON.parse(seen) : {}) });
  await evaluate(`document.querySelectorAll('.pin-3d')[${i}].click()`);   // pressed again lets go
  await sleep(500);
}

// The gallery: each structure's cards, then one opened full size in the pop-up's own stage.
fingerprint.gallery = [];
const structures = JSON.parse(await evaluate(`typeof galleryChoices === 'function' && hasGeometry() ? JSON.stringify(galleryChoices().labels.concat(galleryChoices().masks)) : '[]'`));
for (const [at, name] of structures.entries()) {
  await evaluate(`showDockTab('gallery', ${JSON.stringify(name)})`);
  await sleep(4000);
  const cards = JSON.parse(await evaluate(`JSON.stringify([...document.querySelectorAll('#dock-gallery .gallery-card')].map((c) => ({ caption: c.innerText.trim(), pixels: c.querySelector('canvas').toDataURL() })))`));
  await evaluate(`document.querySelector('#dock-gallery .gallery-card')?.click()`);
  await sleep(2500);
  const opened = await evaluate(`(() => { ${round}
    const stage = typeof _modalStage !== 'undefined' && _modalStage; if (!stage) return null;
    const count = (o) => 1 + o.children.reduce((n, c) => n + count(c), 0);
    return JSON.stringify({ objects: stage.scene.children.map(count), title: document.querySelector('.instance-panel')?.innerText.trim().slice(0, 120) ?? null }); })()`);
  if (pngDir) writeFileSync(join(pngDir, `gallery-${String(at).padStart(2, '0')}.png`), await screenshot());
  fingerprint.gallery.push({ name, cards: cards.map((c) => ({ caption: c.caption, pixels: hash(c.pixels) })), opened: opened ? JSON.parse(opened) : null });
  await evaluate(`document.querySelector('.instance-overlay .btn')?.click()`);
  await sleep(300);
}
if (pngDir) writeFileSync(join(pngDir, 'page.png'), await screenshot());
console.log(JSON.stringify({ ...fingerprint, problems }, null, 1));
await close();
process.exit(0);
