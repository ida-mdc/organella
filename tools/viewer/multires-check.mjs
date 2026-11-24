// Open a served report whose big meshes are 3D Tiles tilesets in headless Chrome, zoom in, and print what was refined, as JSON.
//
//   node multires-check.mjs http://127.0.0.1:8052/?data=/report.parquet [timeoutSeconds]
//
// Exit 77 when there is no Chrome (set CHROME to point at one) or the page's CDN scripts cannot be reached.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url, timeoutSeconds = '120'] = process.argv.slice(2);
const chrome = process.env.CHROME ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
const skip = (why) => { console.error(why); process.exit(77); };
if (!chrome) skip('no chrome found');
try { await fetch('https://cdn.jsdelivr.net/npm/plotly.js@2.27.0/dist/plotly.min.js', { method: 'HEAD', signal: AbortSignal.timeout(8000) }); }
catch { skip('the CDN the page loads its libraries from is unreachable'); }

const profile = mkdtempSync(join(tmpdir(), 'cdp'));   // a long user-data-dir makes Chrome refuse its socket path
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-sandbox',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });   // own process group: Chrome forks helpers
const closeBrowser = async () => {
  await new Promise((done) => { browser.once('exit', done); process.kill(-browser.pid); });
  await new Promise((r) => setTimeout(r, 500));   // helpers still write to the profile for a moment
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a temp dir, not worth failing for */ }
};

const endpoint = await new Promise((resolve, reject) => {
  let seen = '';
  browser.stderr.on('data', (chunk) => { seen += chunk; const m = seen.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
  browser.on('exit', () => reject(new Error(`chrome exited: ${seen.slice(-300)}`)));
});

const socket = new WebSocket(endpoint);
await new Promise((resolve) => socket.addEventListener('open', resolve));
let nextId = 0, session;
const waiting = new Map(), problems = [], requests = new Map();
socket.addEventListener('message', ({ data }) => {
  const m = JSON.parse(data);
  if (m.id !== undefined) { waiting.get(m.id)?.(m); return; }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Network.requestWillBeSent') requests.set(m.params.requestId, { url: m.params.request.url, range: m.params.request.headers.Range ?? m.params.request.headers.range ?? null });
  if (m.method === 'Network.loadingFailed') Object.assign(requests.get(m.params.requestId) ?? {}, { status: 'failed' });
  if (m.method === 'Network.responseReceived') Object.assign(requests.get(m.params.requestId) ?? {}, { url: m.params.response.url, status: m.params.response.status });
});
const send = (method, params = {}, sessionId = session) => new Promise((resolve) => {
  const id = ++nextId; waiting.set(id, resolve);
  socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});
const evaluate = async (expression) => { const r = (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.error("evaluate failed:", r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
session = (await send('Target.attachToTarget', { targetId, flatten: true })).result.sessionId;
await Promise.all(['Runtime', 'Log', 'Page', 'Network'].map((d) => send(`${d}.enable`)));
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });

// A structure is refined once all the tiles it asked for have come; the finest tiles are the ones named 0_*.glb in the archive.
const state = `JSON.stringify(typeof _tiles === 'undefined' ? { records: 0 } : {
  records: _tiles.entries.size,
  members: [..._tiles.entries.values()].reduce((n, e) => n + e.members.length, 0),
  shared: [..._tiles.entries.values()].filter((e) => e.members.length > 1).length,
  stray: [..._tiles.entries.values()].filter((e) => e.idsSeen && [...e.idsSeen].some((id) => id >= e.count)).length,
  refined: [..._tiles.entries.values()].filter((e) => e.ready).length,
  finest: [..._archives.values()].reduce((n, read) => n + [...read.served].filter((name) => /^0_[\\d_]+\\.glb$/.test(name)).length, 0) })`;
const deadline = Date.now() + Number(timeoutSeconds) * 1000;
let now = { records: 0 };
while (Date.now() < deadline && !now.records) { await sleep(1000); const raw = await evaluate(state); if (raw) now = JSON.parse(raw); }
const first = now;
// Zoom in at the canvas until an instance is drawn at its finest level, or the time is up.
for (let step = 0; step < 60 && Date.now() < deadline && !(now.finest > 0); step++) {
  await evaluate(`document.querySelector('#scene-holder canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: -150, bubbles: true, cancelable: true }))`);
  await sleep(700);
  const raw = await evaluate(state); if (raw) now = JSON.parse(raw);
}
// Stopped zooming: the tiles asked for come, and the structures switch from their coarse copies to them.
for (let k = 0; k < 40 && Date.now() < deadline + 30000 && !now.refined; k++) { await sleep(500); const raw = await evaluate(state); if (raw) now = JSON.parse(raw); }
// The full-size look at one instance reads its finest level whole: its vertices must be the finest level's.
const whole = await evaluate(`(async () => {
  const entry = [..._tiles.entries.values()][0]; if (!entry) return null;
  const geometry = await tilesFinest(report.geometry[0].meshes, entry.levels);
  return JSON.stringify({ read: geometry ? geometry.positions.length / 3 : 0 });
})()`);
// Pinning a chart repaints the scene in its explaining form: the big meshes must still be refined there.
const pinned = await evaluate(`(async () => {
  const entry = [..._tiles.entries.values()].find((e) => !e.key.endsWith('_mask.3tz')); if (!entry) return null;
  const entity = entry.key.split('|')[1].split('/')[1], col = Object.keys(report.instances[0]).find((k) => /volume/.test(k) && typeof report.instances[0][k] === 'number');
  pinToViewer(metricSpec(entity, col));
  await new Promise((r) => setTimeout(r, 6000));
  return JSON.stringify({ explain: !!scene.state.explain, records: _tiles.entries.size,
    refined: [..._tiles.entries.values()].filter((e) => e.ready).length });
})()`);
// A tile is a range of a .3tz: the directory at its end, then each tile where it lies.
const meshBin = [...requests.values()].filter((r) => /\.3tz$/.test(r.url));
console.log(JSON.stringify({ first, ...now, whole: whole ? JSON.parse(whole) : null, pinned: pinned ? JSON.parse(pinned) : null, statuses: [...new Set(meshBin.map((r) => r.status).filter((v) => v !== undefined))],
  tileRequests: meshBin.length,
  geometry: [...requests.values()].filter((r) => /geometry\.parquet/.test(r.url)).map((r) => [r.status, r.range]), problems }));
await closeBrowser();
process.exit(0);
