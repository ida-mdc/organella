// Open a served report in headless Chrome and print what a reader would see, as JSON.
//
//   node browser-check.mjs http://127.0.0.1:8052/?data=/report.parquet [timeoutSeconds]
//
// Exit 77 when there is no Chrome (set CHROME to point at one) or the page's CDN scripts cannot be reached.
import { openPage } from './chrome.mjs';

const [url, timeoutSeconds = '120'] = process.argv.slice(2);
const { evaluate, problems, close } = await openPage(url);

const snapshot = `JSON.stringify({
  charts: document.querySelectorAll('.js-plotly-plot').length,
  planar: typeof report === 'undefined' ? null : report.planar,
  pin: (document.querySelector('.pin-3d span') || {}).textContent || null,
  failed: typeof report === 'undefined' ? null : report.failed,
  failedShown: !!document.getElementById('s-failed') && !document.getElementById('s-failed').classList.contains('d-none'),
  failedRows: [...document.querySelectorAll('#failed-body tr')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim()),
  objects: typeof report === 'undefined' ? null : report.objects.map((o) => o.object_id),
  nav: [...document.querySelectorAll('#subnav a')].map((a) => a.innerText.replace(/\\s+/g, ' ').trim()),
  loadError: document.getElementById('landing-error') && !document.getElementById('landing-error').classList.contains('d-none')
    ? document.getElementById('landing-error-msg').textContent : null,
  sections: Object.fromEntries([...document.querySelectorAll('section[id^="s-"], [id^="s-"]')].filter((e) => /^s-[a-z0-9]+$/.test(e.id))
    .map((e) => [e.id, { text: e.innerText.trim().length, charts: e.querySelectorAll('.js-plotly-plot').length }]))
})`;
const deadline = Date.now() + Number(timeoutSeconds) * 1000;
let last = null, steady = 0, now;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1000));
  const raw = await evaluate(snapshot);
  if (!raw) continue;
  now = JSON.parse(raw);
  if (now.loadError) break;
  steady = last && now.charts > 0 && now.charts === last.charts ? steady + 1 : 0;   // drawn, and no longer growing
  last = now;
  if (steady >= 3) break;
}
console.log(JSON.stringify({ ...now, problems, drawn: steady >= 3 }));
await close();
process.exit(0);
