// Screenshot pages with headless Chrome over CDP: node shot.mjs out.png url [out2.png url2 ...]
// SHOT=WxH@scale sets the window and pixel density; CLIP=<css selector> keeps one element.
import { spawn, execSync } from 'node:child_process';
// A kill from outside (timeout, Ctrl-C) still takes Chrome down with this script.
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { chrome.kill(); } catch {} process.exit(1); });
const args = process.argv.slice(2);
// Page size and pixel density: SHOT=WxH@S, default 1800x1060@1.
const [, SW, SH, SS] = /(\d+)x(\d+)@([\d.]+)/.exec(process.env.SHOT || '1800x1060@1').map(Number);
const profile = execSync('mktemp -d /tmp/cdpXXXXXX').toString().trim();
const chrome = spawn('/usr/bin/google-chrome', ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--window-size=' + SW + ',' + SH,
  '--hide-scrollbars', 'about:blank']);
const ws = await new Promise(res => chrome.stderr.on('data', d => { const m = /ws:\/\/\S+/.exec(d.toString()); if (m) res(m[0]); }));
const sock = new WebSocket(ws); await new Promise(r => sock.onopen = r);
let id = 0; const pending = {};
sock.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pending[m.id]) { pending[m.id](m); delete pending[m.id]; }
  // An exception the page throws, as the page's console would show it.
  if (m.method === 'Runtime.exceptionThrown') { const d = m.params.exceptionDetails; console.error('page:', d.exception?.description || d.text, d.url || '', d.lineNumber ?? ''); }
};
const send = (method, params = {}, sessionId) => new Promise(r => { const i = ++id; pending[i] = r; sock.send(JSON.stringify({ id: i, method, params, sessionId })); });
try {
  for (let a = 0; a < args.length; a += 2) {
    const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
    const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Emulation.setDeviceMetricsOverride', { width: SW, height: SH, deviceScaleFactor: SS, mobile: false }, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Page.navigate', { url: args[a + 1] }, sessionId);
    const t0 = Date.now();
    for (;;) {
      const r = await send('Runtime.evaluate', { expression: 'window.__ready === true', returnByValue: true }, sessionId);
      if (r.result?.result?.value) break;
      if (Date.now() - t0 > (Number(process.env.WAIT) || 240) * 1000) { console.error('timeout', args[a + 1]); break; }
      await new Promise(r => setTimeout(r, 1000));
    }
    const dbg = await send('Runtime.evaluate', { expression: 'window.__debug', returnByValue: true }, sessionId);
    if (dbg.result?.result?.value) console.log(dbg.result.result.value);
    // A page may leave a result for the caller in window.__out: it goes to OUT=<file>, one JSON line per page.
    const out = await send('Runtime.evaluate', { expression: 'window.__out', returnByValue: true }, sessionId);
    if (out.result?.result?.value && process.env.OUT) (await import('node:fs')).appendFileSync(process.env.OUT, out.result.result.value + '\n');
    // CLIP=<selector>: only that element, at the device scale.
    let clip;
    // EVAL: script run on the page once it is ready, before the picture; it may return a promise.
    // EVAL=<expression> runs before the shot; with EVALOUT=<file>, what it returns is written there.
    if (process.env.EVAL) {
      const r = await send('Runtime.evaluate', { expression: process.env.EVAL, awaitPromise: true, returnByValue: true }, sessionId);
      if (process.env.EVALOUT) (await import('node:fs')).writeFileSync(process.env.EVALOUT, String(r.result?.result?.value ?? ''));
    }
    if (process.env.CLIP) {
      const r = await send('Runtime.evaluate', { expression: `JSON.stringify(document.querySelector(${JSON.stringify(process.env.CLIP)})?.getBoundingClientRect())`, returnByValue: true }, sessionId);
      const b = JSON.parse(r.result?.result?.value || 'null');
      if (b && b.width > 0 && b.height > 0) clip = { x: b.x, y: b.y, width: b.width, height: b.height, scale: 1 };
    }
    // FIGS=1: every figure of the page as its own picture, <out>-NN.png, instead of the window.
    if (process.env.FIGS) {
      const r = await send('Runtime.evaluate', { expression: `JSON.stringify([...document.querySelectorAll('.fig')].map(e => { const b = e.getBoundingClientRect(); return { x: b.x + scrollX, y: b.y + scrollY, width: b.width, height: b.height }; }))`, returnByValue: true }, sessionId);
      const boxes = JSON.parse(r.result.result.value);
      for (const [i, b] of boxes.entries()) {
        if (!(b.width > 0 && b.height > 0)) continue;
        const s = await send('Page.captureScreenshot', { format: 'png', clip: { ...b, scale: 1 }, captureBeyondViewport: true }, sessionId);
        (await import('node:fs')).writeFileSync(args[a].replace(/\.png$/, '') + '-' + String(i + 1).padStart(2, '0') + '.png', Buffer.from(s.result.data, 'base64'));
      }
      console.log('wrote', boxes.length, 'figures', ((Date.now() - t0) / 1000).toFixed(1) + ' s');
      await send('Target.closeTarget', { targetId });
      continue;
    }
    const shot = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip, captureBeyondViewport: true } : {}) }, sessionId);
    (await import('node:fs')).writeFileSync(args[a], Buffer.from(shot.result.data, 'base64'));
    console.log('wrote', args[a], ((Date.now() - t0) / 1000).toFixed(1) + ' s');
    await send('Target.closeTarget', { targetId });
  }
} finally {
  const gone = new Promise(r => chrome.on('exit', r));
  chrome.kill();
  await gone;
  await new Promise(r => setTimeout(r, 500));
  execSync('rm -rf ' + profile);
}
process.exit(0);
