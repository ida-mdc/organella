// What a chart's "Show in 3D" and a picked instance do when the page changes under them, as JSON.
//
//   node pin-check.mjs URL [timeoutSeconds]
//
// Exit 77 when there is no Chrome.
import { openPage, sleep } from './chrome.mjs';

const [url] = process.argv.slice(2);
const { evaluate, problems, close } = await openPage(url, { width: 1400, height: 900 });
const state = `JSON.stringify({ explain: scene.state.explain && { entity: scene.state.explain.entity, metric: scene.state.explain.metric, kind: scene.state.explain.kind },
  focus: scene.state.focus, marked: [...document.querySelectorAll('.chart-cell.pinned')].length })`;
const look = async () => JSON.parse(await evaluate(state));
for (let i = 0; i < 120 && !(await evaluate(`typeof report !== 'undefined' && hasGeometry() && document.querySelectorAll('.pin-3d').length > 0`)); i++) await sleep(1000);

const seen = { problems };
// A metric chart of the structure on show, pressed.
const entity = await evaluate(`view.statsEntity`);
await evaluate(`[...document.querySelectorAll('.pin-3d')].find((b) => b.spec.kind === 'metric').click()`);
await sleep(1500);
seen.pinned = await look();
const first = { entity: seen.pinned.explain.entity, metric: seen.pinned.explain.metric };

// An instance picked from a dot, then a click on the page elsewhere.
const pick = `(() => { const o = report.geometry[0]; const i = report.instances.find((r) => String(r.object_id) === String(o.id)); showCellInViewer(o.id, { entity: i.entity_name, label: i.instance_label }); })()`;
await evaluate(pick); await sleep(800);
seen.picked = await look();
await evaluate(`document.body.click()`); await sleep(800);
seen.afterBackgroundClick = await look();                     // inside the 300 ms that the pick itself is allowed: still picked is fine, so look again after a pause
await sleep(400);
await evaluate(pick); await sleep(800);
await evaluate(`document.body.click()`); await sleep(800);
seen.afterClick = await look();

// Escape.
await evaluate(pick); await sleep(800);
await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`); await sleep(600);
seen.afterEscape = await look();

// Another chart's button.
await evaluate(pick); await sleep(800);
await evaluate(`[...document.querySelectorAll('.pin-3d')].find((b) => b.spec.kind === 'metric' && b.spec.metric !== ${JSON.stringify(first.metric)}).click()`); await sleep(1200);
seen.afterOtherChart = await look();

// Another structure: the pinned chart's kind and metric, for the new structure.
await evaluate(`[...document.querySelectorAll('.pin-3d')].find((b) => b.spec.kind === 'metric' && b.spec.metric === ${JSON.stringify(first.metric)}).click()`); await sleep(1200);
const others = JSON.parse(await evaluate(`JSON.stringify([...document.querySelectorAll('#entity-pills .pill')].map((p) => p.textContent.trim()))`));
seen.structures = others;
const target = others.find((name) => name !== 'All structures' && name !== entity && !/mask/.test(name));
if (target) {
  await evaluate(`[...document.querySelectorAll('#entity-pills .pill')].find((p) => p.textContent.trim().startsWith(${JSON.stringify(target)})).click()`);
  await sleep(2500);
  seen.afterStructure = await look();
}
seen.first = { entity, ...first };
console.log(JSON.stringify(seen));
await close();
process.exit(0);
