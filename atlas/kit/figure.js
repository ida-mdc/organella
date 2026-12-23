// A figure is a page at print size (720 px = 180 mm) made of panels: 3D drawings, charts, and the words on them.
// Every 3D panel is drawn by one shared WebGL renderer and copied into a canvas of its own, so a page may hold
// any number of them, each can be turned on its own, and exporting is copying canvases at a higher scale.
import * as THREE from 'three';
import { chosen, choose, reloadWith } from './state.js';
import { INK, MUTED, PAPER, FONT, CSS, length, pretty } from './style.js';

/**
 * The button beside the export buttons: on the whole report, Permalink opens the page with this figure alone (&only=<figure>), an address
 * to share that loads only what the figure needs; on a page of one figure, All figures goes back to the whole report at this figure.
 * Not on a page made for print.
 */
const pageParams = () => new URLSearchParams(location.search);
export function permalink() {
  const P = pageParams();
  if (P.get('print')) return '';
  return P.get('only') ? '<button data-x="link" title="The whole report, at this figure">All figures</button>'
    : '<button data-x="link" title="This figure alone, under the dataset\'s title and description: an address to share">Permalink</button>';
}
/** Go to the figure (or table) that holds el alone, or back from it to the whole report; the figure's key is its host's id, fig-<key>. */
export function openAlone(el) {
  const k = el.closest('[id^="fig-"]')?.id.slice(4);
  if (!k) return;
  history.replaceState(null, '', '#fig-' + k);
  reloadWith({ only: pageParams().get('only') ? null : k });
}

let shared = null;
function renderer() {
  if (!shared) {
    shared = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    shared.localClippingEnabled = true;
    shared.setClearColor(0x000000, 0);
  }
  return shared;
}

// The enlarged view is lit as the report viewer lights its stage: a key light that rides with the camera, 35° to its side and
// raking from above, casting a shadow when the scene is small enough to draw twice; a weak fill from the other side, a rim from
// behind, and a low ambient and sky light. The panel's own two lights are off meanwhile; remove() puts everything back.
function stageLights(panel) {
  const R = renderer(), scene = panel.scene, group = new THREE.Group();
  // On the light page less ambient than the report viewer's dark stage needs, so the form still reads.
  const ambient = new THREE.AmbientLight(0xffffff, .35), sky = new THREE.HemisphereLight(0xffffff, 0x9c9caa, .55);
  const key = new THREE.DirectionalLight(0xffffff, 2.6), fill = new THREE.DirectionalLight(0xffffff, .45), rim = new THREE.DirectionalLight(0xffffff, .6);
  const target = new THREE.Object3D();
  for (const l of [key, fill, rim]) l.target = target;
  group.add(ambient, sky, key, fill, rim, target);
  scene.add(group);
  panel.hemi.visible = false; panel.sun.visible = false;
  // A shadow costs a second pass over every triangle: only below a few million.
  let tris = 0;
  const meshes = [];
  scene.traverse(o => { if (o.isMesh) { meshes.push([o, o.castShadow, o.receiveShadow]); tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position?.count || 0) / 3; } });
  const shadows = tris < 3e6, wasShadow = R.shadowMap.enabled;
  if (shadows) {
    R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFSoftShadowMap;
    key.castShadow = true; key.shadow.mapSize.set(2048, 2048);
    for (const [o] of meshes) { o.castShadow = true; o.receiveShadow = true; }
  }
  return {
    place() {
      const c = new THREE.Vector3(...panel.view.centre), size = panel.view.span * 2;
      const toCam = panel.cam.position.clone().sub(c).normalize(), up = panel.up.clone().normalize(), right = panel.right.clone().normalize();
      const a = 35 * Math.PI / 180, side = toCam.clone().multiplyScalar(Math.cos(a)).addScaledVector(right, Math.sin(a));
      target.position.copy(c);
      key.position.copy(c).addScaledVector(side, size * 2).addScaledVector(up, size * 1.4);
      fill.position.copy(c).addScaledVector(right, -size).addScaledVector(up, -size * .5).addScaledVector(toCam, size * .5);
      rim.position.copy(c).addScaledVector(toCam, -size * 1.6).addScaledVector(up, size * .4).addScaledVector(right, -size * .6);
      if (shadows) {
        const sc = key.shadow.camera;
        sc.left = -size; sc.right = size; sc.top = size; sc.bottom = -size; sc.near = size * .05; sc.far = size * 6;
        sc.updateProjectionMatrix();
        key.shadow.bias = -.0008; key.shadow.normalBias = size * .002;
      }
    },
    remove() {
      scene.remove(group); key.dispose?.(); key.shadow?.map?.dispose();
      panel.hemi.visible = true; panel.sun.visible = true;
      for (const [o, cs, rs] of meshes) { o.castShadow = cs; o.receiveShadow = rs; }
      R.shadowMap.enabled = wasShadow;
    },
  };
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export { esc };

// How much larger than print size figures are shown on screen; canvases are drawn this much finer so they stay sharp.
export const screen = { zoom: 1, figures: [], unit: 'µm' };

export class Figure {
  /** host: element to add to. width/height in page px. */
  constructor(host, { width = 720, height = 400, number = '', title = '', caption = '' } = {}) {
    this.w = width; this.h = height; this.panels = []; this.layers = { static: '' }; this.title = title;
    this.el = document.createElement('figure');
    this.el.className = 'fig';
    this.el.innerHTML = `<header><span class="fnum">${esc(number)}</span><span class="ftitle">${esc(title)}</span>
      <span class="fcontrols"></span><span class="fexport"><button data-x="png">PNG</button><button data-x="svg">SVG</button>${permalink()}</span></header>
      <div class="page" style="width:${width}px;height:${height}px"><svg class="ink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"></svg></div>
      <figcaption></figcaption>`;
    host.appendChild(this.el);
    screen.figures.push(this);
    this.page = this.el.querySelector('.page');
    this.svg = this.el.querySelector('svg.ink');
    this.controls = this.el.querySelector('.fcontrols');
    this.setCaption(caption);
    this.el.querySelector('.fexport').addEventListener('click', e => {
      const x = e.target.dataset.x; if (!x) return;
      if (x === 'link') { openAlone(this.el); return; }
      (x === 'png' ? this.downloadPNG() : this.downloadSVG());
    });
  }

  /**
   * The caption under the figure opens with its number and title in bold, as in a journal, then says how to read it.
   * A caption written with its own "<b>Figure n | Title.</b>" opening keeps that title; the number is always the figure's own.
   */
  setCaption(html) {
    const m = /^\s*<b>[^<|]*\|\s*([^<]*?)\.?<\/b>\s*/.exec(html || '');
    if (m) this.title = m[1].replace(/&amp;/g, '&');
    else this.title = this.title || this.el.querySelector('.ftitle').textContent;
    const num = this.el.querySelector('.fnum').textContent;
    this.el.querySelector('figcaption').innerHTML = `<b class="chead"><span class="fnum">${esc(num)}</span> | ${esc(this.title)}.</b> `
      + `<span class="cbody">${m ? html.slice(m[0].length) : html || ''}</span>`;
  }
  setHeight(h) { this.h = h; this.page.style.height = h + 'px'; this.svg.setAttribute('height', h); this.svg.setAttribute('viewBox', `0 0 ${this.w} ${h}`); }

  /** Anything drawn in ink that does not move: charts, titles, rules. */
  ink(s) { this.layers.static += s; this.paint(); }
  paint() {
    // A layer switched off stays in the drawing but is not shown, on the page or in an exported copy.
    const off = [...(this.off || [])].map(c => `<style>.${c}{display:none}</style>`).join('');
    this.svg.innerHTML = off + this.layers.static + this.panels.map(p => p.overlay || '').join('');
  }
  /** A checkbox in the figure's controls that shows the ink of class cls; kept in the address as key.cls, off unless on. */
  toggle(key, cls, label, on = false) {
    const box = document.createElement('input'), lab = document.createElement('label');
    box.type = 'checkbox'; box.checked = chosen(key, cls, on ? '1' : '0') === '1';
    this.off ??= new Set();
    const apply = () => { if (box.checked) this.off.delete(cls); else this.off.add(cls); this.paint(); };
    box.onchange = () => { choose(key, cls, box.checked ? '1' : '0', on ? '1' : '0'); apply(); };
    lab.append(box, ' ' + label);
    this.controls.append(' ', lab);
    apply();
  }

  heading(x, y, letter, title) {
    this.ink((letter ? `<text class="pletter" x="${x}" y="${y + 11}">${esc(letter)}</text>` : '')
      + (title ? `<text class="ptitle" x="${x + (letter ? 12 : 0)}" y="${y + 11}">${esc(title)}</text>` : ''));
  }

  panel3d(rect, opts = {}) { const p = new Panel3D(this, rect, opts); this.panels.push(p); return p; }

  async drawAll() { for (const p of this.panels) p.draw(); this.paint(); }

  /** The figure as one canvas at this many pixels per page pixel. */
  async canvas(scale = 4) {
    const c = document.createElement('canvas');
    c.width = Math.round(this.w * scale); c.height = Math.round(this.h * scale);
    const ctx = c.getContext('2d');
    ctx.fillStyle = PAPER; ctx.fillRect(0, 0, c.width, c.height);
    for (const p of this.panels) ctx.drawImage(p.draw(scale, true), p.r.x * scale, p.r.y * scale, p.r.w * scale, p.r.h * scale);
    for (const p of this.panels) p.draw();
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(this.svgText(false));
    await img.decode();
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  /** The ink as a standalone SVG; with pictures, each 3D panel goes in as a PNG at 4x. */
  svgText(withPictures = true) {
    const pics = withPictures ? this.panels.map(p => `<image x="${p.r.x}" y="${p.r.y}" width="${p.r.w}" height="${p.r.h}" href="${p.draw(4, true).toDataURL('image/png')}"/>`).join('') : '';
    if (withPictures) this.panels.forEach(p => p.draw());
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}">`
      + `<style>${CSS}</style>${withPictures ? `<rect width="100%" height="100%" fill="${PAPER}"/>` : ''}${pics}${this.svg.innerHTML}</svg>`;
  }

  name() { return (this.el.querySelector('.ftitle').textContent || 'figure').toLowerCase().replace(/[^a-z0-9]+/g, '-'); }
  async downloadPNG() { const c = await this.canvas(6); c.toBlob(b => save(b, this.name() + '.png')); }
  downloadSVG() { save(new Blob([this.svgText(true)], { type: 'image/svg+xml' }), this.name() + '.svg'); }
}

function save(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/**
 * A 3D drawing in a rectangle of the page, seen straight on with no perspective so lengths read alike everywhere.
 * view: { centre: [x,y,z], dir: towards the viewer, up, span: half the drawn height in µm }.
 * cut: drop everything on the viewer's side of the plane through the centre; a mesh marked backdrop shows its inside.
 * As drawn, a cut panel shows a section: the instances whose centre lies in it, kept whole. Turned, the cut is the plane through the
 * centre facing the reader, wherever they turn: everything is shown, and every surface is cut open by that plane.
 */
export class Panel3D {
  constructor(fig, rect, { view, cut = false, slab = 0, bar = true, barAt = null, turn = true, enlarge = false } = {}) {
    this.enlargeable = enlarge;
    this.fig = fig; this.r = rect; this.scene = new THREE.Scene(); this.labels = []; this.overlay = '';
    // slab: how deep the section behind the cut is, in µm; 0 keeps everything behind it.
    this.cut = cut; this.slab = slab; this.bar = bar; this.barAt = barAt;
    // What lies outside the section: built with the rest, shown once the reader turns the panel.
    this.outside = []; this.turned = false; this.mats = [];
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'p3d';
    Object.assign(this.canvas.style, { left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px' });
    fig.page.insertBefore(this.canvas, fig.svg);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0xb8b2a6, 1.6); this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 1.6); this.scene.add(this.sun);
    this.clip = new THREE.Plane(); this.back = new THREE.Plane();
    this.setView(view || { centre: [0, 0, 0], dir: [0, 0, 1], up: [0, 1, 0], span: 1 });
    this.home = JSON.parse(JSON.stringify(this.view));
    if (turn) this.listen();
  }

  setView(v) {
    this.view = v;
    const dir = new THREE.Vector3(...v.dir).normalize(), up = new THREE.Vector3(...v.up);
    up.sub(dir.clone().multiplyScalar(up.dot(dir))).normalize();
    this.dir = dir; this.up = up; this.right = new THREE.Vector3().crossVectors(up, dir).normalize();
    this.centre = new THREE.Vector3(...v.centre);
    const a = this.r.w / this.r.h, s = v.span;
    this.cam = new THREE.OrthographicCamera(-s * a, s * a, s, -s, -1e3 * s, 1e3 * s);
    this.cam.position.copy(this.centre).addScaledVector(dir, 100 * s);
    this.cam.up.copy(up); this.cam.lookAt(this.centre); this.cam.updateMatrixWorld();
    this.sun.position.copy(this.cam.position).addScaledVector(up, 60 * s).addScaledVector(this.right, -40 * s);
    this.planes(v);
    this.pxPerUm = this.r.h / (2 * s);
  }

  /** The cut through the centre of view v, facing away from its viewer (what is kept lies behind it), and the back of the section. */
  planes(v) {
    const dir = new THREE.Vector3(...v.dir).normalize(), at = new THREE.Vector3(...v.centre);
    this.clip.setFromNormalAndCoplanarPoint(dir.clone().negate(), at.clone().addScaledVector(dir, v.cutAt || 0));
    this.back.setFromNormalAndCoplanarPoint(dir.clone(), at.clone().addScaledVector(dir, (v.cutAt || 0) - (this.slab || 1e6)));
  }

  /** A material in a structure's colour; cut panels clip it unless told not to. */
  material(colour, { opacity = 1, clip = this.cut, slab = true, flat = false, side = THREE.FrontSide } = {}) {
    const m = new (flat ? THREE.MeshBasicMaterial : THREE.MeshStandardMaterial)({ color: colour, roughness: .75, metalness: 0, side,
      clippingPlanes: clip ? (slab && this.slab ? [this.clip, this.back] : [this.clip]) : [] });
    if (opacity < 1) Object.assign(m, { transparent: true, opacity, depthWrite: false });
    if (this.cut) { m.userData.home = { planes: m.clippingPlanes, side: m.side }; this.mats.push(m); }
    return m;
  }

  add(o) { this.scene.add(o); return o; }

  /** How far a point lies behind the cut, in µm: 0 on it, positive behind. */
  depth(p) { return -new THREE.Vector3(...p).sub(this.centre).dot(this.dir) + (this.view.cutAt || 0); }
  /** Whether a point lies behind the cut (anywhere, when the panel has none). */
  behindCut(p) { return !this.cut || this.depth(p) >= 0; }
  /** Whether a point is in what the panel shows: behind the cut, and within the slab if there is one. */
  inSection(p, pad = 0) { if (!this.cut) return true; const d = this.depth(p); return d >= -pad && (!this.slab || d <= this.slab + pad); }

  /** A label by the panel's edge, joined to a point of the drawing by a leader. pos: l r t b tl tr bl br. */
  label(t, at, pos, sub = '') { this.labels.push({ t, at, pos, sub }); }

  project(v) {
    const p = new THREE.Vector3(...v).project(this.cam);
    return [this.r.x + (p.x + 1) / 2 * this.r.w, this.r.y + (1 - p.y) / 2 * this.r.h];
  }

  /**
   * What the reader sees at each point of the drawing: the scene drawn once more off screen, every object tagged with a structure
   * (userData.s) in a flat colour of its own and clipped as it is drawn, see-through ones left out so they hide nothing.
   * Returns a function from a 3D point to the name of the structure in front there, or null.
   */
  seenAt() {
    const R = renderer(), W = Math.max(1, Math.round(this.r.w)), H = Math.max(1, Math.round(this.r.h));
    const names = [], swapped = [];
    this.scene.traverse(o => {
      if (!o.isMesh) return;
      const name = o.userData.s, m = o.material;
      if (name == null || m.transparent) { swapped.push([o, m, o.visible]); o.visible = false; return; }
      let k = names.indexOf(name); if (k < 0) { names.push(name); k = names.length - 1; }
      swapped.push([o, m, o.visible]);
      o.material = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB((k + 1) / 255, 0, 0, THREE.LinearSRGBColorSpace), clippingPlanes: m.clippingPlanes, side: m.side });
    });
    const target = new THREE.WebGLRenderTarget(W, H);
    R.setRenderTarget(target); R.setClearColor(0x000000, 1); R.clear(); R.render(this.scene, this.cam);
    const px = new Uint8Array(W * H * 4);
    R.readRenderTargetPixels(target, 0, 0, W, H, px);
    R.setRenderTarget(null); R.setClearColor(0x000000, 0); target.dispose();
    for (const [o, m, v] of swapped) { if (o.material !== m) o.material.dispose(); o.material = m; o.visible = v; }
    return p => {
      const q = new THREE.Vector3(...p).project(this.cam);
      const x = Math.round((q.x + 1) / 2 * (W - 1)), y = Math.round((q.y + 1) / 2 * (H - 1));
      if (x < 0 || y < 0 || x >= W || y >= H) return null;
      // The id is written as it is, in linear red, since a render target applies no colour conversion.
      const k = px[4 * (y * W + x)];
      return k ? names[k - 1] : null;
    };
  }

  /** Render; into the panel's own canvas, or (scale given, copy true) into a new canvas for export. */
  draw(scale = (window.devicePixelRatio || 1) * screen.zoom, copy = false) {
    const R = renderer(), W = Math.round(this.r.w * scale), H = Math.round(this.r.h * scale);
    R.setPixelRatio(1); R.setSize(W, H, false);
    R.clear(); R.render(this.scene, this.cam);
    const out = copy ? document.createElement('canvas') : this.canvas;
    out.width = W; out.height = H;
    out.getContext('2d').drawImage(R.domElement, 0, 0);
    if (!copy) { this.overlay = this.inkOverlay(); }
    return out;
  }

  inkOverlay() {
    let s = '';
    if (this.bar) s += scaleBar(this.r, this.pxPerUm, this.barAt);
    const leaders = [], texts = [];
    for (const L of this.labels) {
      const at = typeof L.at === 'function' ? L.at() : L.at;
      if (!at) continue;
      const [lx, ly, x, y, anchor] = place(L, this.r, this.project(at));
      if (lx != null) leaders.push(`<line x1="${lx}" y1="${ly}" x2="${this.project(at)[0]}" y2="${this.project(at)[1]}" stroke="${INK}" stroke-width=".7"/>`
        + `<circle cx="${this.project(at)[0]}" cy="${this.project(at)[1]}" r="1.4" fill="${INK}"/>`);
      for (const cls of ['halo', '']) {
        texts.push(`<text class="lab ${cls}" x="${x}" y="${y}" text-anchor="${anchor}">${esc(L.t)}</text>`);
        if (L.sub) texts.push(`<text class="sub ${cls}" x="${x}" y="${y + 10}" text-anchor="${anchor}">${esc(L.sub)}</text>`);
      }
    }
    return s + (this.extra ? this.extra() : '') + leaders.join('') + texts.join('');
  }

  /** Turned, a panel shows everything, cut open by the plane facing the reader; back home, the section it was drawn with. */
  setTurned(on) {
    if (on === this.turned) return;
    this.turned = on;
    for (const o of this.outside) o.visible = on;
    if (on) { this.homeSlab = this.slab; this.slab = 0; } else this.slab = this.homeSlab;
    for (const m of this.mats) {
      if (on) Object.assign(m, { clippingPlanes: [this.clip], side: THREE.DoubleSide });
      else Object.assign(m, { clippingPlanes: m.userData.home.planes, side: m.userData.home.side });
      m.needsUpdate = true;
    }
    this.planes(on ? this.view : this.home);
  }

  /** Something outside the section (beside it, or in front of the cut): in the scene, hidden until the panel is turned. */
  addOutside(o) { o.visible = this.turned; this.outside.push(o); return this.add(o); }

  /**
   * The panel drawn over the whole window: drag turns it, the wheel zooms towards the pointer, a double click goes back to the view it
   * opened with, and Escape or the close button closes it. It keeps the panel's height of view and shows more to the sides when the
   * window is wider. The panel in the figure is left as it was.
   */
  enlarge() {
    const keep = { r: this.r, view: JSON.parse(JSON.stringify(this.view)), turned: this.turned };
    const box = document.createElement('div');
    Object.assign(box.style, { position: 'fixed', inset: '0', background: PAPER, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' });
    const c = document.createElement('canvas'), bar = document.createElement('div'), hint = document.createElement('div'), shut = document.createElement('button');
    Object.assign(c.style, { cursor: 'grab', touchAction: 'none' });
    Object.assign(bar.style, { position: 'fixed', left: '24px', bottom: '22px', font: `12px ${FONT}`, color: INK });
    Object.assign(hint.style, { position: 'fixed', left: '50%', bottom: '22px', transform: 'translateX(-50%)', font: `12px ${FONT}`, color: MUTED });
    hint.textContent = 'Drag to turn it, scroll to zoom, and double-click to go back to the first view. Press Escape to close.';
    Object.assign(shut.style, { position: 'fixed', right: '20px', top: '16px', font: `22px ${FONT}`, background: 'none', border: 'none', cursor: 'pointer', color: INK });
    shut.textContent = '×'; shut.title = 'Close';
    Object.assign(c.style, { position: 'absolute', inset: '0' });
    // One row per structure drawn: shown as drawn, see-through, or hidden. Its material is shared with the finer tiles streamed for it.
    const looks = new Map();
    this.scene.traverse(o => {
      const name = o.userData.s, m = o.material;
      if (!name || !m || Array.isArray(m)) return;
      if (!looks.has(name)) looks.set(name, { mats: new Set(), colour: m.color ? '#' + m.color.getHexString() : MUTED });
      looks.get(name).mats.add(m);
    });
    const home = new Map([...looks.values()].flatMap(l => [...l.mats].map(m => [m, { opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite, visible: m.visible }])));
    const panelBox = document.createElement('div');
    Object.assign(panelBox.style, { position: 'fixed', left: '20px', top: '16px', font: `12px ${FONT}`, color: INK, background: 'rgba(255,255,255,.88)',
      borderRadius: '3px', boxShadow: '0 1px 4px rgba(29,35,43,.12)', padding: '8px 10px', zIndex: 1, display: looks.size ? 'block' : 'none' });
    const MODES = [['shown', 'Shown'], ['see', 'See-through'], ['hidden', 'Hidden']];
    const setLook = (l, mode) => {
      for (const m of l.mats) {
        const h = home.get(m);
        Object.assign(m, mode === 'shown' ? h : mode === 'see'
          ? { visible: true, transparent: true, opacity: Math.min(h.opacity, .25), depthWrite: false }
          : { visible: false });
        m.needsUpdate = true;
      }
    };
    panelBox.innerHTML = `<div style="color:${MUTED};margin-bottom:4px">Structures</div>` + [...looks].map(([name, l], i) =>
      `<div style="display:flex;align-items:center;gap:8px;margin:3px 0"><span style="width:10px;height:10px;border-radius:2px;background:${l.colour}"></span>`
      + `<span style="min-width:110px">${esc(pretty(name))}</span>`
      + MODES.map(([k, t]) => `<label style="cursor:pointer;color:${MUTED}"><input type="radio" name="look${i}" value="${k}"${k === 'shown' ? ' checked' : ''} style="margin:0 3px 0 0;vertical-align:-1px">${t}</label>`).join('')
      + `</div>`).join('');
    [...looks.values()].forEach((l, i) => panelBox.querySelectorAll(`input[name=look${i}]`).forEach(r => r.addEventListener('change', () => { setLook(l, r.value); render(); })));
    box.append(c, bar, hint, shut, panelBox); document.body.appendChild(box);
    let w, h, a;
    const fit = () => {
      w = innerWidth; h = innerHeight; a = w / h;
      c.style.width = w + 'px'; c.style.height = h + 'px';
      this.r = { x: 0, y: 0, w, h };
    };
    fit();
    if (this.cut) this.setTurned(true);
    const stage = stageLights(this);
    const start = JSON.parse(JSON.stringify(keep.view));
    let view = JSON.parse(JSON.stringify(start));
    // Finer levels of the meshes drawn from a tileset, read as the view needs them; drawn again as they come.
    let stream = null, queued = false;
    const again = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; if (box.isConnected) render(); }); };
    import('./stream.js').then(m => m.streamTiles(this, again)).then(s => { if (!box.isConnected) { s?.dispose(); return; } stream = s; if (s) render(); }).catch(e => console.warn('finer levels unavailable:', e));
    const render = () => {
      this.setView(view);
      stage.place();
      const dpr = window.devicePixelRatio || 1;
      stream?.update(Math.round(w * dpr), Math.round(h * dpr));
      const out = this.draw(dpr, true);
      c.width = out.width; c.height = out.height; c.getContext('2d').drawImage(out, 0, 0);
      const want = w * .18 / this.pxPerUm, p = 10 ** Math.floor(Math.log10(want)), um = [1, 2, 5].map(k => k * p).filter(v => v <= want).pop() || p;
      bar.innerHTML = `<span style="display:inline-block;width:${um * this.pxPerUm}px;border-top:2px solid ${INK};vertical-align:middle;margin-right:6px"></span>${length(um, screen.unit)}`;
    };
    let drag = null;
    c.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, v: JSON.parse(JSON.stringify(view)) }; c.setPointerCapture(e.pointerId); c.style.cursor = 'grabbing'; });
    c.addEventListener('pointerup', () => { drag = null; c.style.cursor = 'grab'; });
    c.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = (e.clientX - drag.x) / 160, dy = (e.clientY - drag.y) / 160;
      const d = new THREE.Vector3(...drag.v.dir), u = new THREE.Vector3(...drag.v.up), right = new THREE.Vector3().crossVectors(u, d).normalize();
      const q = new THREE.Quaternion().setFromAxisAngle(u, -dx).multiply(new THREE.Quaternion().setFromAxisAngle(right, -dy));
      d.applyQuaternion(q); u.applyQuaternion(q);
      view = { ...drag.v, dir: d.toArray(), up: u.toArray() }; render();
    });
    c.addEventListener('wheel', e => {
      e.preventDefault();
      const b = c.getBoundingClientRect(), nx = (e.clientX - b.left) / b.width * 2 - 1, ny = 1 - (e.clientY - b.top) / b.height * 2;
      const f = Math.min(4, Math.max(.25, Math.exp(e.deltaY * .0015))), s0 = view.span;
      // The point under the pointer stays where it is.
      const at = new THREE.Vector3(...view.centre).addScaledVector(this.right, nx * s0 * a).addScaledVector(this.up, ny * s0);
      const centre = new THREE.Vector3(...view.centre).lerp(at, 1 - f);
      view = { ...view, span: s0 * f, centre: centre.toArray() }; render();
    }, { passive: false });
    c.addEventListener('dblclick', () => { view = JSON.parse(JSON.stringify(start)); render(); });
    const close = () => {
      removeEventListener('keydown', key); removeEventListener('resize', resized); box.remove(); stream?.dispose(); stage.remove();
      for (const [m, h] of home) { Object.assign(m, h); m.needsUpdate = true; }
      this.r = keep.r; if (this.cut && !keep.turned) this.setTurned(false);
      this.setView(keep.view); this.draw(); this.fig.paint();
    };
    const key = e => { if (e.key === 'Escape') close(); };
    const resized = () => { fit(); render(); };
    addEventListener('keydown', key);
    addEventListener('resize', resized);
    shut.addEventListener('click', close);
    render();
  }

  listen() {
    let drag = null;
    this.canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, v: JSON.parse(JSON.stringify(this.view)), moved: false }; this.canvas.setPointerCapture(e.pointerId); });
    // A click that did not turn the panel opens it large, where it can be zoomed.
    this.canvas.addEventListener('pointerup', () => { const click = drag && !drag.moved; drag = null; if (click && this.enlargeable) this.enlarge(); });
    if (this.enlargeable) { this.canvas.style.cursor = 'zoom-in'; this.canvas.title = 'Click to open large and zoom'; }
    this.canvas.addEventListener('dblclick', () => { this.setTurned(false); this.setView(JSON.parse(JSON.stringify(this.home))); this.draw(); this.fig.paint(); });
    this.canvas.addEventListener('pointermove', e => {
      if (!drag) return;
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4 && !drag.moved) return;
      drag.moved = true;
      const dx = (e.clientX - drag.x) / 120, dy = (e.clientY - drag.y) / 120;
      const d = new THREE.Vector3(...drag.v.dir), u = new THREE.Vector3(...drag.v.up);
      const right = new THREE.Vector3().crossVectors(u, d).normalize();
      const q = new THREE.Quaternion().setFromAxisAngle(u, -dx).multiply(new THREE.Quaternion().setFromAxisAngle(right, -dy));
      d.applyQuaternion(q); u.applyQuaternion(q);
      this.setTurned(true);
      this.setView({ ...drag.v, dir: d.toArray(), up: u.toArray() });
      this.draw(); this.fig.paint();
    });
  }
}

/** Where a label goes and where its leader starts. */
function place(L, r, [px, py]) {
  const pad = 4, pos = L.pos;
  let x = px, y = py, anchor = 'middle';
  if (pos.includes('l')) { x = r.x + pad; anchor = 'start'; }
  if (pos.includes('r')) { x = r.x + r.w - pad; anchor = 'end'; }
  if (pos.startsWith('t')) y = r.y + 12;
  if (pos.startsWith('b')) y = r.y + r.h - (L.sub ? 24 : 14);
  if (pos === 'l' || pos === 'r') y = Math.max(r.y + 12, Math.min(r.y + r.h - 26, py - 10));
  if (pos === 't' || pos === 'b') x = Math.max(r.x + 40, Math.min(r.x + r.w - 40, px));
  const w = Math.max(L.t.length * 5.6, (L.sub || '').length * 4.6);
  const left = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
  const lx = Math.max(left, Math.min(left + w, px)), ly = py < y - 8 ? y - 9 : y + (L.sub ? 13 : 3);
  return Math.hypot(px - lx, py - ly) > 8 ? [lx, ly, x, y, anchor] : [null, null, x, y, anchor];
}

/** A bar a round length long, bottom left. */
export function scaleBar(r, pxPerUm, at = null, unit = screen.unit) {
  const want = r.w * .22 / pxPerUm, p = 10 ** Math.floor(Math.log10(want));
  const um = [1, 2, 5].map(k => k * p).filter(v => v <= want).pop() || p;
  const px = um * pxPerUm, [x, y] = at || [r.x + 3, r.y + r.h - 3];
  // Inside a drawing the bar sits on a pale ground, so a structure under it does not hide it.
  const label = length(um, unit), ground = at ? '' : `<rect x="${x - 3}" y="${y - 8}" width="${px + 10 + 5.2 * label.length}" height="14" rx="2" fill="#fff" fill-opacity=".85"/>`;
  return ground + `<line x1="${x}" x2="${x + px}" y1="${y}" y2="${y}" stroke="${INK}" stroke-width="1.5"/>`
    + `<text class="axis halo" x="${x + px + 4}" y="${y + 3}">${length(um, unit)}</text><text class="axis" x="${x + px + 4}" y="${y + 3}">${length(um, unit)}</text>`;
}
