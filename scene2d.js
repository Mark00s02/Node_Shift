// The 2D styles, drawn on a small canvas. Sprites are baked from the same 3D models at load time.
import * as THREE from 'three';
import { track, layout, height, HW, STEP, clamp, ease, mod, reachOf, rng, wrapPi, gateAt, nextModeOf } from './sim.js';
import { lib, buildCar, makeBaker, roster, treeGeometry } from './scene3d.js';
import { MODES } from './modes.js';
import { PAINT } from './cars.js';
import { KINDS } from './obstacles.js';

const canvas = (w, h, draw) => { const c = Object.assign(document.createElement('canvas'), { width: w, height: h }); draw?.(c.getContext('2d'), w, h); return c; };
const lerp = (a, b, t) => a + (b - a) * t;
const single = (g, m) => { const o = new THREE.Group(); o.add(new THREE.Mesh(g, m)); return o; };
const flat = o => new THREE.MeshLambertMaterial({ flatShading: true, side: THREE.DoubleSide, ...o });
const VIEW = 300, SEGS = VIEW / STEP;

// Everything standing beside the road, grouped by the 4 m road segment it belongs to.
let roadside;
function fillRoadside() {
  roadside = Array.from({ length: track.n }, () => []); const put = (s, o) => roadside[mod(Math.floor(s / STEP), track.n)].push(o);
  layout.buildings.forEach(b => put(b.s, { kind: 'b' + Math.floor(b.v * 8), off: b.off, size: b.w * 1.25, tall: Math.max(0.75, b.h / 26) }));
  layout.trees.forEach(t => put(t.s, { kind: 'tree', off: t.off, size: 7 * t.size, tall: 1 }));
  layout.lamps.forEach(l => put(l.s, { kind: l.side > 0 ? 'lampR' : 'lampL', off: l.off, size: 6.6, tall: 1 }));
  for (let i = 0; i < track.n; i += 5) { const k = track.at(i * STEP).k; if (Math.abs(k) > 0.006) roadside[i].push({ kind: k > 0 ? 'turnL' : 'turnR', off: Math.sign(k) * (HW + 2.4), size: 2.6, tall: 1 }); }
}

function lampModel(side) {
  const g = new THREE.Group(), m = flat({ color: '#7a8090' });
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 8.5, 6).translate(0, 4.25, 0), m), new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.22, 0.3).translate(side * 1.4, 8.5, 0), m),
    new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.3, 0.6).translate(side * 2.5, 8.3, 0), new THREE.MeshBasicMaterial({ color: '#fff2b0' })));
  return g;
}
// Width and height in metres of the picture each obstacle is baked into.
const SHOT = { cone: [0.9, 1.1], drum: [1.1, 1.3], crate: [1.7, 1.6], tyres: [2, 1.4], barrier: [2.5, 1.2], sign: [1.5, 3] };
const bakeObstacles = (ppm, o) => Object.fromEntries(Object.entries(SHOT).map(([k, [w, h]]) => [k, bake(buildCar(k, m => flat({ color: m.color, flatShading: false })), { w: Math.ceil(w * ppm), h: Math.ceil((o.top ? w : h) * ppm), metres: w, pitch: 0.2, ...o })]));
// Draws one with its foot at x, y; k is pixels per metre. Knocked ones tumble.
function stamp(c, imgs, o, x, y, k) {
  const img = imgs[o.kind], w = SHOT[o.kind][0] * k, h = w * img.height / img.width; if (w < 1.5) return; y -= o.y * k;
  if (!o.hit) { c.drawImage(img, Math.round(x - w / 2), Math.round(y - h), Math.round(w), Math.round(h)); return; }
  c.save(); c.translate(Math.round(x), Math.round(y - h / 2)); c.rotate(Math.round(o.tilt * 4) / 4); c.drawImage(img, -w / 2, -h / 2, w, h); c.restore();
}
const nearby = (race, back, ahead) => race.obstacles.filter(o => { const g = reachOf(o, race.player.d); return g > -back && g < ahead; });

function bakeWorld(bake, o) {
  const sprites = { obstacles: bakeObstacles(o.tw / 3.4, { levels: o.levels, outline: o.outline, tint: o.tint }) };
  'ABCDEFGH'.split('').forEach((k, i) => {
    const { geometry, material } = lib.city[k]; geometry.computeBoundingBox(); const s = geometry.boundingBox.getSize(new THREE.Vector3());
    for (const side of [-1, 1]) sprites[`b${i}${side}`] = bake(single(geometry, flat({ map: material.map })), { w: o.bw, h: Math.round(o.bw * 1.15 * s.y / (s.x * 1.35)), metres: s.x * 1.4, yaw: side > 0 ? 0.55 + Math.PI : -0.55 + Math.PI, pitch: 0.12, levels: o.levels, outline: o.outline, tint: o.tint });
  });
  const t = treeGeometry(o.tree), tree = new THREE.Group(); tree.add(new THREE.Mesh(t.trunk, flat({ color: '#a87848' })), new THREE.Mesh(t.leaf, flat({ color: o.leaf })));
  sprites.tree = bake(tree, { w: o.tw, h: Math.round(o.tw * 1.2), metres: 8.4, levels: o.levels, outline: o.outline, tint: o.tint, pitch: 0.05 });
  // Screen right is the car's right, so a lamp on the right-hand kerb hangs its arm to the left.
  sprites.lampR = bake(lampModel(1), { w: o.tw, h: Math.round(o.tw * 1.4), metres: 6.6, levels: o.levels, outline: o.outline, tint: o.tint, pitch: 0.05 });
  sprites.lampL = bake(lampModel(-1), { w: o.tw, h: Math.round(o.tw * 1.4), metres: 6.6, levels: o.levels, outline: o.outline, tint: o.tint, pitch: 0.05 });
  for (const [k, d] of [['turnL', -1], ['turnR', 1]]) sprites[k] = canvas(24, 24, c => { c.fillStyle = '#20232c'; c.fillRect(11, 14, 2, 10); c.fillStyle = '#ffd400'; c.fillRect(0, 0, 24, 15); c.fillStyle = '#c01818';
    for (const x of [6, 14]) for (let i = 0; i < 11; i++) c.fillRect(x + (d > 0 ? 1 : -1) * (5 - Math.abs(i - 5)) + (d > 0 ? -2 : 2), 2 + i, 4, 1); });
  return sprites;
}
// Car sprites as a strip of views, from hard left to hard right.
const bakeCar = (bake, model, frames, spread, o) => Array.from({ length: frames }, (_, i) => bake(model, { ...o, metres: 5, drop: 2.4 * Math.sin(o.pitch) + 0.1, yaw: lerp(spread, -spread, i / (frames - 1)) }));
const paintCar = (name, i) => buildCar(name, (m, paint) => new THREE.MeshLambertMaterial({ color: paint ? PAINT[i] : /tail|brake/i.test(m.name) ? '#ff2020' : /glass|window/i.test(m.name) ? '#1a2440' : m.color, map: m.map || null, emissive: /tail|brake/i.test(m.name) ? '#c00000' : '#000' }));

function skyline(w, h, seed, base, colours, windows) {
  return canvas(w, h, c => { const r = rng(seed); for (let x = 0; x < w;) { const bw = 8 + Math.floor(r() * 20), bh = Math.floor(h * (base + r() * (1 - base))), e = Math.min(bw, w - x); c.fillStyle = colours[Math.floor(r() * colours.length)]; c.fillRect(x, h - bh, e, bh);
    if (windows) { c.fillStyle = windows; for (let i = 0; i < bw * bh / 26; i++) c.fillRect(x + 1 + Math.floor(r() * (e - 2) / 2) * 2, h - bh + 2 + Math.floor(r() * bh / 3) * 3, 1, 1); } x += bw; } });
}

// Baked sprites are kept between races: same style, same car, same paint, same picture.
let bake; const cache = new Map(), once = (key, make) => cache.get(key) ?? cache.set(key, make()).get(key);
const carSprites = (style, rivals, frames, spread, opt) => roster(rivals).map((n, i) => once(`${style} ${n} ${PAINT[i]}`, () => bakeCar(bake, paintCar(n, i), frames, spread, opt)));
const LOOKS = { pixel: () => chase(pixelLook()), neo: () => chase(neoLook()), pocket: () => chase(pocketLook()), topdown, mode7 };
export function create2D(renderer, name) { bake ??= makeBaker(renderer); fillRoadside(); return LOOKS[name](); }

// ---------- 1991: 320x224, few colours, three car frames, banded road ----------
function pixelLook() {
  const opt = { w: 72, h: 46, pitch: 0.3, levels: 6, outline: [16, 12, 32] };
  const clouds = canvas(640, 40, c => { const r = rng(4); for (let i = 0; i < 16; i++) { const x = Math.floor(r() * 600), y = 6 + Math.floor(r() * 22), w = 24 + Math.floor(r() * 34); c.fillStyle = '#ffffff'; c.fillRect(x, y, w, 5); c.fillRect(x + 6, y - 4, w - 16, 5); c.fillStyle = '#b8e0f8'; c.fillRect(x + 3, y + 5, w - 4, 2); } });
  return {
    W: 320, H: 224, horizon: 0.42, frames: 3, spread: 0.42, camUp: 3.3, back: 7.5, fogFrom: 1,
    sprites: once('pixel world', () => bakeWorld(bake, { bw: 64, tw: 48, levels: 5, outline: [16, 12, 32], tree: 'palm', leaf: '#30b040' })),
    cars: carSprites('pixel', ['low1', 'low5', 'low3', 'low1', 'low3'], 3, 0.42, opt),
    grass: ['#e8c070', '#d8a858'], road: ['#70707c', '#686874'], kerb: ['#f8f8f8', '#e02020'], walk: ['#c8b890', '#bca880'], line: '#f8f8f8',
    sky(c, W, y, turn) {
      const bands = ['#0870d0', '#1888e0', '#30a0e8', '#58b8f0', '#88d0f8', '#b8e8f8']; bands.forEach((b, i) => { c.fillStyle = b; const t = Math.floor(i * y / 6); c.fillRect(0, t, W, y); });
      wrapDraw(c, clouds, turn * 640 / 6.2832 * 1, Math.floor(y * 0.2), W); wrapDraw(c, this.far, turn * 640 / 6.2832 * 2, y - 34, W);
    },
    far: skyline(640, 36, 3, 0.25, ['#5080b0', '#6090c0', '#7098c8']),
  };
}
// ---------- modern pixel art: 480x270, 41 turning frames per car, sunset light, glow, reflections ----------
function neoLook() {
  const opt = { w: 132, h: 80, pitch: 0.26, levels: 20, outline: [20, 10, 36], tint: [1, 0.86, 0.86] }, F = 41;
  const near = skyline(960, 64, 8, 0.3, ['#3a1b52', '#44205c', '#301648'], '#ffb35c'), far = skyline(960, 84, 12, 0.35, ['#8a3a70', '#9a4474', '#7c3268'], '#ffce8a');
  const halo = canvas(64, 64, c => { const g = c.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, 'rgba(255,214,140,.75)'); g.addColorStop(0.35, 'rgba(255,150,80,.22)'); g.addColorStop(1, 'rgba(255,120,80,0)'); c.fillStyle = g; c.fillRect(0, 0, 64, 64); });
  return {
    W: 480, H: 270, horizon: 0.42, frames: F, spread: 0.85, camUp: 2.7, back: 7, fogFrom: 0.35, neo: true, halo,
    sprites: once('neo world', () => bakeWorld(bake, { bw: 150, tw: 100, levels: 16, outline: [28, 12, 44], tree: 'palm', leaf: '#3a7a58', tint: [0.86, 0.52, 0.66] })),
    cars: carSprites('neo', ['low3', 'low5', 'low1', 'low3', 'low1'], F, 0.85, opt),
    grass: ['#5a2f52', '#542b4d'], road: ['#3b3250', '#39304d'], kerb: ['#ffd9a8', '#e0356a'], walk: ['#7a4a68', '#744564'], line: '#ffe2b0',
    sky(c, W, y, turn) {
      const g = c.createLinearGradient(0, 0, 0, y); [[0, '#241246'], [0.35, '#6a2166'], [0.65, '#d1476a'], [0.88, '#ff9a5c'], [1, '#ffd890']].forEach(a => g.addColorStop(...a)); c.fillStyle = g; c.fillRect(0, 0, W, y + 1);
      const sun = mod(turn * 960 / 6.2832 + 480, 960) - 240; this.sunX = sun; c.fillStyle = '#fff0b8'; c.beginPath(); c.arc(sun, y - 26, 34, 0, 7); c.fill(); c.fillStyle = '#f0785e'; for (let i = 0; i < 5; i++) c.fillRect(sun - 36, y - 26 + i * 7, 72, 1 + i * 0.7);
      wrapDraw(c, far, turn * 960 / 6.2832, y - 76, W); wrapDraw(c, near, turn * 960 / 6.2832 * 2, y - 46, W);
    },
  };
}
// ---------- 1989: 160x144 in four shades of green ----------
function pocketLook() {
  const far = skyline(320, 22, 5, 0.3, ['#8a8a8a', '#9a9a9a']), shades = [[15, 56, 15], [48, 98, 48], [139, 172, 15], [202, 220, 90]], rgba = new Uint32Array(shades.map(([r, g, b]) => 255 << 24 | b << 16 | g << 8 | r)), dither = [0, 0.5, 0.75, 0.25];
  return {
    W: 160, H: 144, horizon: 0.4, frames: 3, spread: 0.42, camUp: 3.3, back: 7.5, fogFrom: 1,
    sprites: once('pocket world', () => bakeWorld(bake, { bw: 44, tw: 30, levels: 4, outline: [0, 0, 0], tree: 'cone', leaf: '#6a6a6a' })),
    cars: carSprites('pocket', ['low1', 'low5', 'low3', 'low1', 'low3'], 3, 0.42, { w: 46, h: 30, pitch: 0.3, levels: 4, outline: [0, 0, 0] }),
    grass: ['#a8a8a8', '#989898'], road: ['#ffffff', '#ffffff'], kerb: ['#000000', '#ffffff'], walk: ['#a0a0a0', '#a0a0a0'], line: '#585858',
    sky(c, W, y, turn) { c.fillStyle = '#ffffff'; c.fillRect(0, 0, W, y); wrapDraw(c, far, turn * 320 / 6.2832 * 2, y - 20, W); },
    post(c, W, H) { const im = c.getImageData(0, 0, W, H), d = im.data, o = new Uint32Array(d.buffer); for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) { const l = (d[i * 4] * 0.34 + d[i * 4 + 1] * 0.5 + d[i * 4 + 2] * 0.16) / 256 * 3; o[i] = rgba[Math.min(3, Math.floor(l + dither[(y & 1) * 2 + (x & 1)] * 0.4 + 0.3))]; } c.putImageData(im, 0, 0); },
  };
}
function wrapDraw(c, img, x, y, W) { for (let i = Math.floor(-mod(-x, img.width)); i < W; i += img.width) c.drawImage(img, i, Math.floor(y)); }

// Pseudo-3D road: real perspective on the real track, painted in flat scanlines like the arcade boards did.
function chase(L) {
  const { W, H } = L, f = W * 0.66, puffs = [], P = Array.from({ length: SEGS + 2 }, () => ({}));
  let turnSmooth = 0;
  // Styles that recolour the finished frame draw off screen first, on a canvas that is quick to read back.
  const own = L.post && canvas(W, H).getContext('2d', { willReadFrequently: true });
  return { W, H, render(out, race, dt, t, shake) {
    const c = own || out;
    const p = race.player, cd = p.d - L.back, cam = track.at(cd), a = track.at(cd + 3), th = a.th, cx = p.x * 0.8;
    const eye = track.place(cd, cx), ex = eye.x, ez = eye.z, eyeY = eye.y + L.camUp, sin = Math.sin(th), cos = Math.cos(th);
    const slope = (track.place(cd + 40).y - track.place(cd).y) / 40, hor = Math.round(H * L.horizon + slope * f * 0.7 + Math.sin(t * 40) * shake * 7);
    // World to screen. Screen right is the track's right.
    const project = (x, y, z) => { const dx = x - ex, dz = z - ez, depth = Math.max(dx * sin + dz * cos, 0.1), side = -dx * cos + dz * sin, k = f / depth; return { X: W / 2 + side * k, Y: hor + (eyeY - y) * k, k, depth }; };
    c.imageSmoothingEnabled = false; L.sky(c, W, Math.max(hor, 0) + 2, th);

    const first = Math.floor(cd / STEP) + 1;
    for (let i = 0; i <= SEGS; i++) { const q = track.place((first + i) * STEP); Object.assign(P[i], project(q.x, q.y, q.z)); }
    const cars = new Map(); for (const car of race.cars) { const i = Math.floor(car.d / STEP) - first; if (i >= 0 && i < SEGS) (cars.get(i) || cars.set(i, []).get(i)).push(car); }
    const things = new Map(), oil = []; for (const o of nearby(race, 6, VIEW - 8)) { if (o.kind === 'oil') { oil.push(o); continue; } const i = Math.floor(mod(o.s - first * STEP, track.len) / STEP); if (i < SEGS) (things.get(i) || things.set(i, []).get(i)).push(o); }
    const gateSeg = gateAt(race) === null ? -1 : Math.floor(gateAt(race) / STEP) - first;

    for (let i = SEGS - 1; i >= 0; i--) {
      const n = P[i], q = P[i + 1], id = mod(first + i, track.n), band = Math.floor(id / 2) % 2, wide = Math.floor(id / 3) % 2;
      const y0 = Math.max(0, Math.floor(q.Y)), y1 = i === 0 ? H : Math.min(H, Math.ceil(n.Y));
      const haze = L.neo ? clamp((i / SEGS - L.fogFrom) / (1 - L.fogFrom), 0, 1) * 0.75 : 0;
      for (let y = y0; y < y1; y++) {
        const u = clamp((y - q.Y) / Math.max(n.Y - q.Y, 0.01), 0, 1.5), X = lerp(q.X, n.X, u), k = lerp(q.k, n.k, u), bar = (l, r, col) => { const a = Math.round(X + l * k), b = Math.round(X + r * k); if (b > 0 && a < W) { c.fillStyle = col; c.fillRect(a, y, Math.max(1, b - a), 1); } };
        c.fillStyle = L.grass[wide]; c.fillRect(0, y, W, 1);
        bar(-HW - 8, HW + 8, L.walk[wide]); bar(-HW - 0.9, HW + 0.9, L.kerb[band]); bar(-HW, HW, L.road[wide]);
        if (id < 1) bar(-HW, HW, '#ffffff');
        if (id % 3 === 0) for (const x of [-4, 0, 4]) bar(x - 0.14, x + 0.14, L.line);
        for (const o of oil) { const v = (mod((first + i + 1 - u) * STEP - o.s + 50, track.len) - 50) / KINDS.oil.l; if (Math.abs(v) < 1) { const r = KINDS.oil.r * Math.sqrt(1 - v * v); bar(o.x - r, o.x + r, L.oil || '#15121f'); if (v > 0.2 && v < 0.55) bar(o.x - r * 0.6, o.x - r * 0.1, L.shine || '#5b5a86'); } }
        if (L.neo) { const s = (L.sunX - W / 2) * 0.6 + W / 2, wob = Math.sin(y * 1.7 + t * 5) * 3, w = 16 + (y - hor) * 0.12; c.fillStyle = 'rgba(255,170,100,.2)'; const l = Math.max(s - w + wob, X - HW * k), r = Math.min(s + w + wob, X + HW * k); if (r > l) c.fillRect(Math.round(l), y, Math.round(r - l), 1); }
      }
      if (haze > 0 && y1 > y0) { c.fillStyle = `rgba(255,150,100,${haze})`; c.fillRect(0, y0, W, y1 - y0); }
      if (n.depth < 1.5) continue;

      for (const o of roadside[id]) {
        const img = L.sprites[o.kind[0] === 'b' ? o.kind + Math.sign(o.off) : o.kind], w = o.size * n.k, h = w * img.height / img.width * o.tall, X = n.X + o.off * n.k;
        if (X + w / 2 < 0 || X - w / 2 > W || w < 2) continue;
        c.globalAlpha = L.neo ? 1 - haze * 0.5 : 1; c.drawImage(img, Math.round(X - w / 2), Math.round(n.Y - h), Math.round(w), Math.round(h) + 1); c.globalAlpha = 1;
        if (L.neo && o.kind.startsWith('lamp')) { const g = 5.5 * n.k, lx = X - Math.sign(o.off) * 2.5 * n.k; c.globalCompositeOperation = 'lighter'; c.drawImage(L.halo, lx - g / 2, n.Y - h * 0.9 - g / 2, g, g); c.globalAlpha = 0.35; c.drawImage(L.halo, lx - g * 0.7, n.Y - g * 0.12, g * 1.4, g * 0.3); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; }
      }
      for (const o of things.get(i) || []) { const q = track.place(o.s, o.x), a = project(q.x, q.y, q.z); if (a.depth > 2) stamp(c, L.sprites.obstacles, o, a.X, a.Y, a.k); }
      if (i === gateSeg) gate2D(c, n, nextModeOf(race), t, W);
      for (const car of cars.get(i) || []) if (car !== p) drawCar(car);
    }
    drawCar(p, true);

    function drawCar(car, me) {
      const w = track.place(car.d, car.x), s = project(w.x, w.y, w.z); if (s.depth < 2) return;
      let view = (th - (w.th - car.psi)) + Math.atan2(s.X - W / 2, f) * -1;
      if (me) { turnSmooth += (car.steer * 0.34 + car.psi * 0.7 - turnSmooth) * ease(dt, 10); view = turnSmooth; }
      const fr = L.cars[car.id], i = clamp(Math.round((view / L.spread + 1) / 2 * (L.frames - 1)), 0, L.frames - 1), img = fr[i];
      const ww = Math.round(5 * s.k * 0.92), hh = Math.round(ww * img.height / img.width), x = Math.round(s.X - ww / 2), bounce = car.v > 5 && Math.sin(t * 38 + car.id) > 0.6 ? 1 : 0, y = Math.round(s.Y - hh + 0.32 * s.k) + bounce;
      c.fillStyle = 'rgba(10,6,24,.5)'; c.beginPath(); c.ellipse(s.X, s.Y - 1, ww * 0.42, Math.max(1, ww * 0.055), 0, 0, 7); c.fill();
      if (L.neo) { c.save(); c.globalAlpha = 0.2; c.translate(0, 2 * Math.round(s.Y)); c.scale(1, -1); c.drawImage(img, x, y, ww, hh); c.restore(); }
      if (L.neo && me) { c.save(); c.translate(s.X, s.Y); c.rotate(car.steer * Math.min(1, car.v / 50) * 0.045); c.translate(-s.X, -s.Y); c.drawImage(img, x, y, ww, hh); c.restore(); } else c.drawImage(img, x, y, ww, hh);
      const lx = s.X - Math.sin(view) * 1.6 * s.k, ly = s.Y - 0.72 * s.k;
      if (car.braking) { c.fillStyle = '#ff4040'; for (const d of [-0.62, 0.62]) c.fillRect(Math.round(lx + d * s.k - s.k * 0.18), Math.round(ly), Math.max(1, Math.round(s.k * 0.36)), Math.max(1, Math.round(s.k * 0.14))); }
      if (car.boosting) for (const d of [-0.35, 0.35]) for (let j = 0; j < 3; j++) { c.fillStyle = ['#ffffff', '#58d8ff', '#3070ff'][j]; const z = s.k * (0.16 + j * 0.05) * (0.8 + Math.random() * 0.5); c.fillRect(Math.round(lx + d * s.k - z / 2), Math.round(s.Y - 0.42 * s.k + j * s.k * 0.09), Math.max(1, Math.round(z)), Math.max(1, Math.round(z))); }
      if (me && car.drifting) for (const d of [-0.8, 0.8]) puffs.push({ x: s.X + d * s.k, y: s.Y, r: 3, a: 1, v: -car.steer * 60 });
    }
    for (const u of puffs) { u.a -= dt * 2.6; u.r += dt * 26; u.x += u.v * dt; u.y -= dt * 12; if (u.a > 0) { c.fillStyle = L.neo ? `rgba(255,220,210,${u.a * 0.5})` : '#f0f0f0'; if (L.neo) { c.beginPath(); c.arc(u.x, u.y, u.r, 0, 7); c.fill(); } else for (let j = 0; j < 5; j++) c.fillRect(Math.round(u.x + (Math.random() - 0.5) * u.r * 2), Math.round(u.y - Math.random() * u.r), 2, 2); } }
    while (puffs.length && puffs[0].a <= 0) puffs.shift();
    if (p.boosting) { c.fillStyle = L.neo ? 'rgba(255,240,220,.5)' : '#ffffff'; for (let i = 0; i < 14; i++) { const a = Math.random() * 6.3, r = W * (0.3 + Math.random() * 0.25); c.fillRect(Math.round(W / 2 + Math.cos(a) * r), Math.round(hor + 20 + Math.sin(a) * r * 0.7), 1 + Math.round(Math.abs(Math.cos(a)) * 14), 1); } }
    if (own) { L.post(c, W, H); out.drawImage(c.canvas, 0, 0); }
  } };
}
function gate2D(c, n, mode, t, W) {
  const m = MODES[mode], r = (HW + 1.5) * n.k, y = n.Y; if (r < 2) return;
  c.save(); c.beginPath(); c.rect(-10, -999, W + 20, y + 999); c.clip();
  c.globalCompositeOperation = 'lighter'; c.fillStyle = m.color + '38'; c.beginPath(); c.arc(n.X, y, r, 0, 7); c.fill();
  c.strokeStyle = m.color; for (let i = 0; i < 4; i++) { c.lineWidth = Math.max(1, n.k * (i ? 0.12 : 0.6)); c.beginPath(); c.arc(n.X, y, r * (i ? mod(i / 3 - t * 0.7, 1) : 1), 0, 7); c.stroke(); }
  c.restore(); if (r < 26) return;
  const s = Math.min(16, Math.round(r / 7)); c.font = `${s}px "Press Start 2P"`; c.textAlign = 'center'; const w = c.measureText(m.name).width + s; c.fillStyle = '#08060f'; c.fillRect(Math.round(n.X - w / 2), Math.round(y - r - s * 2), Math.round(w), Math.round(s * 1.8)); c.fillStyle = m.color; c.fillText(m.name, Math.round(n.X), Math.round(y - r - s * 0.45));
}

// Paints the whole circuit from above, in metres, onto whatever the context is scaled to.
function roadPainter() {
  const line = off => { const p = new Path2D(); for (let i = 0; i < track.n; i++) { const q = track.place(i * STEP, off); i ? p.lineTo(q.x, q.z) : p.moveTo(q.x, q.z); } p.closePath(); return p; }, mid = line(0), lanes = [line(-4), line(4)];
  return c => { const stroke = (path, w, col, dash = []) => { c.lineWidth = w; c.strokeStyle = col; c.setLineDash(dash); c.stroke(path); }; c.lineJoin = 'round';
    stroke(mid, HW * 2 + 18, '#b9b2a4'); stroke(mid, HW * 2 + 17, '#cbc4b4'); stroke(mid, HW * 2 + 1.8, '#f4f4f4'); stroke(mid, HW * 2 + 1.8, '#d43a30', [3, 3]); stroke(mid, HW * 2, '#4b4e5a'); lanes.forEach(l => stroke(l, 0.35, '#e6e6e6', [4, 6])); stroke(mid, 0.4, '#ffcb3d'); c.setLineDash([]); };
}

// ---------- 1992: the whole track is one flat picture that spins under the kart ----------
function mode7() {
  const W = 256, H = 224, HOR = 74, UP = 5.6, BACK = 10, f = W * 0.82, M = 1.6, PAD = 130, FR = 32, { x0, x1, z0, z1 } = track.bounds, ox = x0 - PAD, oz = z0 - PAD;
  const mw = Math.round((x1 - x0 + PAD * 2) * M), mh = Math.round((z1 - z0 + PAD * 2) * M), art = canvas(mw, mh), g = art.getContext('2d', { willReadFrequently: true }), r = rng(8);
  g.fillStyle = '#58b848'; g.fillRect(0, 0, mw, mh); g.fillStyle = '#4ca840'; for (let y = 0; y < mh; y += 32) for (let x = (y / 32 % 2) * 32; x < mw; x += 64) g.fillRect(x, y, 32, 32);
  g.save(); g.scale(M, M); g.translate(-ox, -oz); roadPainter()(g); const st = track.place(0); g.translate(st.x, st.z); g.rotate(-st.th); for (let i = 0; i < 8; i++) for (let j = 0; j < 2; j++) { g.fillStyle = (i + j) % 2 ? '#fff' : '#111'; g.fillRect(-HW + i * 2, j * 2, 2, 2); } g.restore();
  const floor = new Uint32Array(g.getImageData(0, 0, mw, mh).data.buffer), im = new ImageData(W, H - HOR), out = new Uint32Array(im.data.buffer), GRASS = 0xff48b858;
  const cars = carSprites('mode7', ['low4', 'low3', 'low5', 'low1', 'low3'], FR, Math.PI, { w: 60, h: 48, pitch: 0.42, levels: 7, outline: [20, 16, 40] }), sprites = once('mode7 world', () => bakeWorld(bake, { bw: 64, tw: 44, levels: 6, outline: [20, 16, 40], tree: 'cone', leaf: '#38a048' }));
  const hills = canvas(512, 30, c => { for (let i = 0; i < 16; i++) { c.fillStyle = i % 2 ? '#78c878' : '#60b078'; c.beginPath(); c.arc(i * 32 + 16, 40, 24 + r() * 14, 0, 7); c.fill(); } });
  const props = [...layout.buildings.filter(b => Math.abs(b.off) < 32).map(b => ({ x: b.x, z: b.z, img: sprites['b' + Math.floor(b.v * 8) + Math.sign(b.off)], size: b.w * 1.2 })), ...layout.trees.map(t => ({ x: t.x, z: t.z, img: sprites.tree, size: 7 * t.size }))];
  let yaw = null; const puffs = [];
  return { W, H, enter() { yaw = null; puffs.length = 0; }, render(c, race, dt, t, shake) {
    const p = race.player, me = track.place(p.d, p.x), dir = me.th - p.phi * 0.8 - p.psi * 0.2; yaw = yaw === null ? dir : yaw + wrapPi(dir - yaw) * ease(dt, 6);
    const s = Math.sin(yaw), k = Math.cos(yaw), ex = me.x - s * BACK, ez = me.z - k * BACK, wob = Math.sin(t * 40) * shake * 5;
    c.imageSmoothingEnabled = false; c.fillStyle = '#58a8f8'; c.fillRect(0, 0, W, HOR); c.fillStyle = '#a8d8f8'; c.fillRect(0, HOR - 34, W, 34); wrapDraw(c, hills, yaw * 512 / 6.2832 * 2, HOR - 30, W);
    for (let y = 0, i = 0; y < H - HOR; y++) { const depth = f * UP / (y + 1 + wob * 0.1), side = depth / f; let wx = (ex + s * depth + k * side * W / 2 - ox) * M, wz = (ez + k * depth - s * side * W / 2 - oz) * M; const sx = -k * side * M, sz = s * side * M; for (let x = 0; x < W; x++, i++, wx += sx, wz += sz) out[i] = wx >= 0 && wz >= 0 && wx < mw && wz < mh ? floor[(wz | 0) * mw + (wx | 0)] : GRASS; }
    c.putImageData(im, 0, HOR);
    const project = (x, z) => { const dx = x - ex, dz = z - ez, depth = dx * s + dz * k, q = f / depth; return { X: W / 2 + (-dx * k + dz * s) * q, Y: HOR + UP * q, k: q, depth }; }, list = [];
    for (const o of props) { const a = project(o.x, o.z); if (a.depth > 4 && a.depth < 230) list.push([a, () => { const w = o.size * a.k, h = w * o.img.height / o.img.width; if (a.X + w / 2 > 0 && a.X - w / 2 < W) c.drawImage(o.img, Math.round(a.X - w / 2), Math.round(a.Y - h), Math.round(w), Math.round(h)); }]); }
    for (const o of nearby(race, 5, 200)) { const q = track.place(o.s, o.x), a = project(q.x, q.z); if (a.depth < 4) continue;
      if (o.kind === 'oil') { c.fillStyle = '#15121f'; c.beginPath(); c.ellipse(a.X, a.Y, KINDS.oil.r * a.k, UP * f * KINDS.oil.l / a.depth ** 2, 0, 0, 7); c.fill(); } else list.push([a, () => stamp(c, sprites.obstacles, o, a.X, a.Y, a.k)]); }
    if (gateAt(race) !== null) { const q = track.place(gateAt(race)), a = project(q.x, q.z); if (a.depth > 4) list.push([a, () => gate2D(c, a, nextModeOf(race), t, W)]); }
    for (const car of race.cars) { const q = track.place(car.d, car.x), a = project(q.x, q.z); if (a.depth > 3 && a.depth < 230) list.push([a, () => {
      const view = wrapPi(yaw - (q.th - car.psi) - Math.atan2(a.X - W / 2, f)) + (car === p ? car.steer * 0.25 : 0), img = cars[car.id][clamp(Math.round((wrapPi(view) / Math.PI + 1) / 2 * (FR - 1)), 0, FR - 1)], w = Math.round(5 * a.k), h = Math.round(w * img.height / img.width);
      c.fillStyle = 'rgba(0,0,0,.35)'; c.beginPath(); c.ellipse(a.X, a.Y, w * 0.36, w * 0.12, 0, 0, 7); c.fill(); if (car.boosting) { c.fillStyle = Math.random() < 0.5 ? '#f8f858' : '#f87820'; c.fillRect(Math.round(a.X - 3), Math.round(a.Y - 2), 6, 4 + Math.random() * 8); }
      c.drawImage(img, Math.round(a.X - w / 2), Math.round(a.Y - h + 0.5 * a.k), w, h); if (car.drifting && car === p) puffs.push({ x: a.X - car.steer * 16, y: a.Y, a: 1 }); }]); }
    list.sort((a, b) => b[0].depth - a[0].depth).forEach(o => o[1]());
    for (const u of puffs) { u.a -= dt * 3; u.y -= dt * 14; c.fillStyle = '#ffffff'; if (u.a > 0) c.fillRect(Math.round(u.x + (Math.random() - 0.5) * 8), Math.round(u.y), 3, 3); } while (puffs.length && puffs[0].a <= 0) puffs.shift();
  } };
}

// ---------- overhead arcade racer ----------
function topdown() {
  const W = 480, H = 270, Z = 3.1;
  const cars = roster(['low1', 'low5', 'low3', 'low4', 'low3']).map((n, i) => once(`top ${n} ${PAINT[i]}`, () => bake(paintCar(n, i), { w: 28, h: 28, metres: 5, top: true, levels: 9, outline: [14, 12, 24] })));
  const tops = once('top obstacles', () => bakeObstacles(6, { top: true, levels: 9, outline: [14, 12, 24] }));
  const trees = [0, 1].map(k => canvas(26, 26, c => { const r = rng(3 + k); for (let i = 0; i < 46; i++) { const a = r() * 6.3, d = r() * 9; c.fillStyle = ['#1f6b34', '#2f8a3f', '#48a94c', '#6cc85a'][Math.min(3, Math.floor(i / 12))]; c.beginPath(); c.arc(13 + Math.cos(a) * d - i / 23, 13 + Math.sin(a) * d - i / 23, 3.4, 0, 7); c.fill(); } }));
  const grass = canvas(64, 64, c => { const r = rng(6); c.fillStyle = '#4f8f3e'; c.fillRect(0, 0, 64, 64); for (let i = 0; i < 260; i++) { c.fillStyle = r() < 0.5 ? '#5a9d47' : '#468238'; c.fillRect(Math.floor(r() * 64), Math.floor(r() * 64), 2, 1); } });
  const paintRoad = roadPainter(), skids = [], roofs = ['#b85c4a', '#8c93a6', '#c9a66b', '#6d8f9c', '#a77fa3', '#d0cfc4'];
  let cam = null, pattern;
  return { W, H, enter() { cam = null; skids.length = 0; }, render(c, race, dt, t, shake) {
    const p = race.player, ahead = track.place(p.d + 6 + p.v * 0.32, p.x * 0.5), want = { x: ahead.x, z: ahead.z };
    cam = cam ? { x: lerp(cam.x, want.x, ease(dt, 5)), z: lerp(cam.z, want.z, ease(dt, 5)) } : want;
    const ox = cam.x + Math.sin(t * 40) * shake, oz = cam.z + Math.sin(t * 33 + 1) * shake, sx = x => (x - ox) * Z + W / 2, sy = z => (z - oz) * Z + H / 2, seen = (o, m) => Math.abs(o.x - ox) < W / 2 / Z + m && Math.abs(o.z - oz) < H / 2 / Z + m;
    c.imageSmoothingEnabled = false; pattern ??= c.createPattern(grass, 'repeat');
    c.save(); c.translate(W / 2 - ox * Z, H / 2 - oz * Z); c.fillStyle = pattern; c.fillRect(ox * Z - W / 2, oz * Z - H / 2, W, H); c.scale(Z, Z); c.lineJoin = 'round';
    paintRoad(c);
    if (p.drifting || p.braking) for (const d of [-0.7, 0.7]) { const q = track.place(p.d - 1.4, p.x + d); skids.push(q); if (skids.length > 500) skids.shift(); }
    c.fillStyle = 'rgba(20,20,26,.55)'; for (const q of skids) c.fillRect(q.x - 0.25, q.z - 0.25, 0.6, 0.6);
    const st = track.place(0); c.save(); c.translate(st.x, st.z); c.rotate(-st.th); for (let i = 0; i < 16; i++) for (let j = 0; j < 3; j++) { c.fillStyle = (i + j) % 2 ? '#fff' : '#111'; c.fillRect(-HW + i, j, 1, 1); } c.restore(); c.restore();

    for (const o of nearby(race, 90, 130)) { const q = track.place(o.s, o.x), x = Math.round(sx(q.x)), y = Math.round(sy(q.z)); if (!seen(q, 4)) continue;
      if (o.kind === 'oil') { c.fillStyle = '#17151f'; c.beginPath(); c.ellipse(x, y, KINDS.oil.r * Z, KINDS.oil.l * Z, -q.th, 0, 7); c.fill(); c.fillStyle = '#5b5a86'; c.fillRect(x - 3, y - 3, 3, 1); continue; }
      if (o.kind === 'sign') { c.save(); c.translate(x, y); c.fillStyle = '#d3261c'; c.beginPath(); c.moveTo(0, -7); c.lineTo(7, 5); c.lineTo(-7, 5); c.fill(); c.fillStyle = '#fff'; c.fillRect(-1, -3, 2, 4); c.fillRect(-1, 2, 2, 2); c.restore(); continue; }
      const w = SHOT[o.kind][0] * 1.25 * Z * (1 + o.y * 0.12); c.save(); c.translate(x, y); c.fillStyle = 'rgba(0,0,0,.35)'; c.fillRect(-w * 0.3 + 2 + o.y * 3, -w * 0.3 + 2 + o.y * 3, w * 0.6, w * 0.6); c.rotate(Math.PI - q.th - o.turn + o.tilt); c.drawImage(tops[o.kind], -w / 2, -w / 2, w, w); c.restore(); }

    if (gateAt(race) !== null) { const g = track.place(gateAt(race)), m = MODES[nextModeOf(race)]; if (seen(g, 20)) {
      c.save(); c.translate(sx(g.x), sy(g.z)); c.rotate(-g.th); c.globalCompositeOperation = 'lighter'; for (let i = 0; i < 6; i++) { c.fillStyle = m.color; c.globalAlpha = 0.75 - i * 0.12; c.fillRect(-(HW + 1) * Z, Math.round(mod(i * 4 - t * 14, 24)) - 12, (HW + 1) * 2 * Z, 3); } c.restore();
      c.font = '10px "Press Start 2P"'; c.textAlign = 'center'; const w = c.measureText(m.name).width + 8, x = clamp(sx(g.x), w / 2 + 2, W - w / 2 - 2), y = clamp(sy(g.z) - 26, 16, H - 8); c.fillStyle = '#08060f'; c.fillRect(Math.round(x - w / 2), y - 12, w, 15); c.fillStyle = m.color; c.fillText(m.name, Math.round(x), y); } }

    for (const car of race.cars) { const q = track.place(car.d, car.x); if (!seen(q, 5)) continue; const h = Math.PI - (q.th - car.psi), S = 4.5 * 1.3 * Z * 5 / 4.5, a = Math.round(h / (Math.PI / 24)) * Math.PI / 24; c.save(); c.translate(Math.round(sx(q.x)), Math.round(sy(q.z)));
      c.save(); c.translate(3, 3); c.rotate(a); c.fillStyle = 'rgba(0,0,0,.4)'; c.fillRect(-S * 0.2, -S * 0.44, S * 0.4, S * 0.88); c.restore(); c.rotate(a);
      if (car.boosting) { c.fillStyle = '#58d8ff'; c.fillRect(-2, S * 0.42, 4, 4 + Math.random() * 8); c.fillStyle = '#fff'; c.fillRect(-1, S * 0.42, 2, 4); } if (car.braking) { c.fillStyle = '#ff3030'; c.fillRect(-S * 0.18, S * 0.42, 4, 2); c.fillRect(S * 0.18 - 4, S * 0.42, 4, 2); }
      c.drawImage(cars[car.id], -S / 2, -S / 2, S, S); c.restore(); }

    // Buildings lean away from the camera, so towers gain height as they near the edge of the screen.
    const tall = [];
    for (const o of layout.trees) if (seen(o, 6)) tall.push([o, 0]); for (const o of layout.buildings) if (seen(o, 45)) tall.push([o, 1]);
    tall.sort((a, b) => Math.hypot(b[0].x - ox, b[0].z - oz) - Math.hypot(a[0].x - ox, a[0].z - oz));
    for (const [o, isB] of tall) {
      if (!isB) { const s = 6.4 * o.size * Z; c.fillStyle = 'rgba(0,0,0,.28)'; c.beginPath(); c.arc(sx(o.x) + 4, sy(o.z) + 4, s * 0.36, 0, 7); c.fill(); c.drawImage(trees[o.v < 0.5 ? 0 : 1], Math.round(sx(o.x) - s / 2), Math.round(sy(o.z) - s / 2), Math.round(s), Math.round(s)); continue; }
      const fx = [Math.sin(o.th), Math.cos(o.th)], rx = [-fx[1], fx[0]], k = 1 + Math.min(o.h, 60) * 0.0065, B = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [sx(o.x + rx[0] * a * o.d / 2 + fx[0] * b * o.w / 2), sy(o.z + rx[1] * a * o.d / 2 + fx[1] * b * o.w / 2)]), R = B.map(([x, y]) => [W / 2 + (x - W / 2) * k, H / 2 + (y - H / 2) * k]);
      const poly = (q, col) => { c.fillStyle = col; c.beginPath(); q.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y)); c.closePath(); c.fill(); };
      for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; poly([B[i], B[j], R[j], R[i]], ['#3e4354', '#565c70', '#4a5063', '#333746'][i]); c.strokeStyle = '#ffe9a055'; c.lineWidth = 1; for (let n = 1; n < 4; n++) { const u = n / 4; c.beginPath(); c.moveTo(lerp(B[i][0], R[i][0], u), lerp(B[i][1], R[i][1], u)); c.lineTo(lerp(B[j][0], R[j][0], u), lerp(B[j][1], R[j][1], u)); c.stroke(); } }
      const cx = (R[0][0] + R[2][0]) / 2, cy = (R[0][1] + R[2][1]) / 2, inset = s => R.map(([x, y]) => [cx + (x - cx) * s, cy + (y - cy) * s]); poly(R, '#e8e2d4'); poly(inset(0.92), roofs[Math.floor(o.v * 6)]); poly(inset(0.35).map(([x, y]) => [x + 3, y + 3]), 'rgba(0,0,0,.3)'); poly(inset(0.32), '#d9dde4');
    }
  } };
}
