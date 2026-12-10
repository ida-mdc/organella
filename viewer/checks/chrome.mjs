// Headless Chrome driven over the DevTools protocol with node's own WebSocket, for the browser checks in this folder.
//
//   const page = await openPage(url, { domains: ['Network'], onEvent });
//   await page.evaluate('1 + 1');  await page.screenshot();  await page.close();
//
// Exits 77 when there is no Chrome (set CHROME to point at one) or the page's CDN scripts cannot be reached.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const skip = (why) => { console.error(why); process.exit(77); };

export async function openPage(url, { domains = [], width = null, height = null, onEvent = () => {}, warnings = false } = {}) {
  const chrome = process.env.CHROME ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
  if (!chrome) skip('no chrome found');
  try { await fetch('https://cdn.jsdelivr.net/npm/plotly.js@2.27.0/dist/plotly.min.js', { method: 'HEAD', signal: AbortSignal.timeout(8000) }); }
  catch { skip('the CDN the page loads its libraries from is unreachable'); }

  const profile = mkdtempSync(join(tmpdir(), 'cdp'));   // a long user-data-dir makes Chrome refuse its socket path
  const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-sandbox',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'], detached: true });   // own process group: Chrome forks helpers
  const close = async () => {
    await new Promise((done) => { browser.once('exit', done); process.kill(-browser.pid); });
    await sleep(500);   // helpers still write to the profile for a moment
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a temp dir, not worth failing for */ }
  };

  const endpoint = await new Promise((resolve, reject) => {
    let seen = '';
    browser.stderr.on('data', (chunk) => { seen += chunk; const m = seen.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
    browser.on('exit', () => reject(new Error(`chrome exited: ${seen.slice(-300)}`)));
  });
  if (typeof WebSocket === 'undefined') throw new Error(`these checks drive Chrome over a WebSocket, which Node has built in from version 22; this is ${process.version}`);
  const socket = new WebSocket(endpoint);
  await new Promise((resolve) => socket.addEventListener('open', resolve));

  let nextId = 0, session;
  const waiting = new Map(), problems = [];
  const shown = warnings ? ['error', 'warning'] : ['error'];
  socket.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data);
    if (m.id !== undefined) { waiting.get(m.id)?.(m); return; }
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && shown.includes(m.params.type)) problems.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url ?? '')) problems.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    onEvent(m);
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++nextId; waiting.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
  });
  const evaluate = async (expression) => {
    const r = (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result;
    if (r?.exceptionDetails) console.error('evaluate failed:', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r?.result?.value;
  };

  const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
  session = (await send('Target.attachToTarget', { targetId, flatten: true })).result.sessionId;
  await Promise.all(['Runtime', 'Log', 'Page', ...domains].map((d) => send(`${d}.enable`)));
  if (width) await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  const screenshot = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64');
  return { evaluate, send, screenshot, problems, close };
}
