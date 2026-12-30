// The 3D styles. Each is its own scene, camera rig and post chain built from the shared track and layout.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { AfterimagePass } from 'three/addons/postprocessing/AfterimagePass.js';
import { track, layout, height, HW, rng, clamp, ease, wrapPi, gateAt, nextModeOf, reachOf } from './sim.js';
import { MODES, inkOn } from './modes.js';
import { CARS, PAINT, garage, lineup } from './cars.js';
import { KINDS } from './obstacles.js';

export const lib = { cars: {}, city: {}, tex: {}, sky: {} };
const V = THREE.Vector3, mat4 = (x, y, z, ry = 0, sx = 1, sy = sx, sz = sx) =>
  new THREE.Matrix4().compose(new V(x, y, z), new THREE.Quaternion().setFromAxisAngle(new V(0, 1, 0), ry), new V(sx, sy, sz));

export async function loadAll(progress) {
  const gltf = new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath('node_modules/three/examples/jsm/libs/draco/gltf/'));
  const tl = new THREE.TextureLoader(), jobs = [];
  for (const c of ['ferrari', 'CarConcept', 'low1', 'low2', 'low3', 'low4', 'low5'])
    jobs.push(gltf.loadAsync(`assets/cars/${c}.glb`).then(g => { lib.cars[c] = normaliseCar(g.scene, c); }));
  for (const b of 'ABCDEFGH') jobs.push(gltf.loadAsync(`assets/city/building_${b}_withoutBase.gltf`).then(g => { lib.city[b] = flatten(g.scene)[0]; }));
  jobs.push(gltf.loadAsync('assets/city/streetlight.gltf').then(g => { lib.city.streetlight = flatten(g.scene)[0]; }));
  const tex = (n, srgb) => jobs.push(tl.loadAsync(`assets/tex/${n}.jpg`).then(t => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; lib.tex[n] = t; }));
  for (const f of ['002', '009', '017']) { tex(`Facade${f}_Color`, 1); tex(`Facade${f}_Emission`, 1); tex(`Facade${f}_NormalGL`); tex(`Facade${f}_Roughness`); }
  for (const f of ['Facade018A', 'Facade020A', 'Facade006', 'Asphalt031', 'Concrete034']) tex(`${f}_Color`, 1);
  tex('Asphalt031_NormalGL'); tex('Asphalt031_Roughness');
  for (const h of ['shanghai_bund', 'qwantani_dusk_2'])
    jobs.push(new HDRLoader().loadAsync(`assets/sky/${h}.hdr`).then(t => { t.mapping = THREE.EquirectangularReflectionMapping; lib.sky[h] = t; }));
  let n = 0; jobs.forEach(j => j.then(() => progress(++n / jobs.length)));
  await Promise.all(jobs); makeObstacles();
}

// ---------- geometry helpers ----------
function plain(g, matrix) {
  g = g.index ? g.toNonIndexed() : g.clone();
  if (matrix) g.applyMatrix4(matrix);
  const out = new THREE.BufferGeometry(), n = g.attributes.position.count;
  if (!g.attributes.normal) g.computeVertexNormals();
  for (const [k, size] of [['position', 3], ['normal', 3], ['uv', 2]]) {
    const src = g.attributes[k], a = new Float32Array(n * size);
    if (src) for (let i = 0; i < n; i++) { a[i * size] = src.getX(i); a[i * size + 1] = src.getY(i); if (size > 2) a[i * size + 2] = src.getZ(i); }
    out.setAttribute(k, new THREE.BufferAttribute(a, size));
  }
  return out;
}
// One mesh per material, transforms baked in: hundreds of draw calls become a handful.
function flatten(root, keep = () => true) {
  root.updateMatrixWorld(true);
  const by = new Map();
  root.traverse(o => { if (o.isMesh && keep(o)) { if (!by.has(o.material)) by.set(o.material, []); by.get(o.material).push(plain(o.geometry, o.matrixWorld)); } });
  return [...by].map(([m, gs]) => ({ geometry: mergeGeometries(gs), material: m }));
}
const PAINTED = /^Body_Color$|^Paint 1|^White$|^Orange$|^Material\.005$|^Atlas$/;
// The muscle car's yellow is baked into its texture; make it white so it can take any paint.
function bleach(t) {
  const c = Object.assign(document.createElement('canvas'), { width: t.image.width, height: t.image.height }), x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(t.image, 0, 0);
  const im = x.getImageData(0, 0, c.width, c.height), d = im.data;
  for (let i = 0; i < d.length; i += 4) { const hi = Math.max(d[i], d[i + 1], d[i + 2]); if (hi - Math.min(d[i], d[i + 1], d[i + 2]) > 60) d[i] = d[i + 1] = d[i + 2] = hi; }
  x.putImageData(im, 0, 0); const o = new THREE.CanvasTexture(c); o.flipY = t.flipY; o.colorSpace = t.colorSpace; o.wrapS = t.wrapS; o.wrapT = t.wrapT; return o;
}
function normaliseCar(root, name) {
  const seen = new Set(); root.traverse(o => { if (o.isMesh && PAINTED.test(o.material.name) && !seen.has(o.material)) { seen.add(o.material); o.material.map = o.material.name === 'Atlas' ? bleach(o.material.map) : null; } });
  const wheelRoot = o => { let w = null; for (; o; o = o.parent) if (/wheel/i.test(o.name) && !/steer/i.test(o.name)) w = o; return w; };
  const wheels = new Set(); root.traverse(o => { const w = o.isMesh && wheelRoot(o); if (w) wheels.add(w); });
  const skip = /interior|carpet|leather|engine|seat|floor|pedal/i;
  const label = o => o.name + (o.parent?.name || '') + o.material.name;
  const body = flatten(root, o => !wheelRoot(o) && !skip.test(label(o)));
  const cabin = flatten(root, o => !wheelRoot(o) && skip.test(label(o)));  // only seen in the menu
  const parts = [...wheels].map(w => ({ name: w.name, meshes: flatten(root, o => wheelRoot(o) === w) }));
  const box = new THREE.Box3(), all = [body, cabin, ...parts.map(p => p.meshes)].flat();
  all.forEach(m => { m.geometry.computeBoundingBox(); box.union(m.geometry.boundingBox); });
  const size = box.getSize(new V()), mid = box.getCenter(new V());
  let turn = size.x > size.z ? Math.PI / 2 : 0;
  const front = parts.find(p => /front|_f[lr]/i.test(p.name));
  if (front) { const b = new THREE.Box3(); front.meshes.forEach(m => b.union(m.geometry.boundingBox)); if (b.getCenter(new V()).z < mid.z) turn = Math.PI; }
  const k = 4.5 / Math.max(size.x, size.z);
  const fix = mat4(0, 0, 0, turn, k).multiply(mat4(-mid.x, -box.min.y, -mid.z));
  all.forEach(m => m.geometry.applyMatrix4(fix));
  for (const p of parts) {
    const b = new THREE.Box3(); p.meshes.forEach(m => { m.geometry.computeBoundingBox(); b.union(m.geometry.boundingBox); });
    p.at = b.getCenter(new V()); p.meshes.forEach(m => m.geometry.translate(-p.at.x, -p.at.y, -p.at.z));
  }
  // Rounds the shading of the simple cars; the styles that want facets ask for them in their material.
  if (/^low/.test(name)) all.forEach(m => { m.geometry = toCreasedNormals(m.geometry, 0.75); });
  return { name, body, parts, cabin };
}
// Obstacles are stored like cars, so every style paints, inks, wires or cubes them the same way.
function makeObstacles() {
  const add = (name, ...parts) => { lib.cars[name] = { name, parts: [], body: parts.map(([color, ...gs]) => ({ geometry: mergeGeometries(gs.map(g => plain(g))), material: new THREE.MeshBasicMaterial({ color, name }) })) }; };
  const tube = (r0, r1, y0, y1, n = 20) => new THREE.CylinderGeometry(r1, r0, y1 - y0, n).translate(0, (y0 + y1) / 2, 0), slab = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z), ORANGE = '#f0560f', WHITE = '#f2f0ea';
  const c = (y0, y1, out = 0) => tube(0.25 - 0.21 * y0 + out, 0.25 - 0.21 * y1 + out, y0, y1);
  add('cone', [ORANGE, slab(0.66, 0.07, 0.66, 0, 0.035, 0), c(0.07, 0.95)], [WHITE, c(0.4, 0.56, 0.008), c(0.66, 0.78, 0.008)]);
  add('drum', [ORANGE, tube(0.38, 0.38, 0.08, 1.08), tube(0.4, 0.4, 0.5, 0.56), tube(0.33, 0.33, 1.08, 1.13)], [WHITE, tube(0.387, 0.387, 0.24, 0.42), tube(0.387, 0.387, 0.68, 0.86)], ['#26262a', tube(0.47, 0.44, 0, 0.09)]);
  // A water-filled plastic barrier: wide foot, narrow top.
  const side = new THREE.Shape([[-0.3, 0], [0.3, 0], [0.3, 0.2], [0.15, 0.45], [0.12, 0.98], [-0.12, 0.98], [-0.15, 0.45], [-0.3, 0.2]].map(p => new THREE.Vector2(...p))), block = i => new THREE.ExtrudeGeometry(side, { depth: 0.54, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 1 }).rotateY(Math.PI / 2).translate(-1.12 + i * 0.56, 0, 0);
  add('barrier', ['#d3261c', block(0), block(2)], [WHITE, block(1), block(3)]);
  const ring = (x, y) => new THREE.TorusGeometry(0.33, 0.15, 10, 22).rotateX(Math.PI / 2).scale(1, 0.9, 1).translate(x, 0.14 + y * 0.27, 0);
  add('tyres', ['#1d1d21', ring(-0.49, 0), ring(-0.49, 2), ring(0.49, 1), ring(0.49, 3), ring(-0.49, 3)], [WHITE, ring(-0.49, 1), ring(0.49, 2)], ['#d3261c', ring(0.49, 0)]);
  const beams = []; for (const a of [-0.56, 0.56]) for (const b of [-0.56, 0.56]) beams.push(slab(0.14, 1.26, 0.14, a, 0.63, b), slab(1.26, 0.14, 0.14, 0, 0.63 + a, b), slab(0.14, 0.14, 1.26, a, 0.63 + b, 0));
  add('crate', ['#b98246', slab(1.14, 1.14, 1.14, 0, 0.63, 0)], ['#7d5229', ...beams]);
  const tri = (r, z) => new THREE.CylinderGeometry(r, r, 0.04, 3).rotateX(Math.PI / 2).rotateZ(Math.PI).translate(0, 2.1, z);
  add('sign', ['#8b9097', slab(0.08, 1.8, 0.08, 0, 0.9, 0.05)], ['#d3261c', tri(0.72, 0)], [WHITE, tri(0.5, -0.03)], ['#17171a', slab(0.1, 0.32, 0.03, 0, 2.17, -0.06), slab(0.1, 0.1, 0.03, 0, 1.92, -0.06)]);
  for (const k in lib.cars) if (KINDS[k] && k !== 'crate') lib.cars[k].body.forEach(m => { m.geometry = toCreasedNormals(m.geometry, 0.6); });
  add('oil', ['#0c0d13', ...[[0, 0, 1.7, 2.3], [0.8, -1.1, 1.1, 1.2], [-0.9, 1.2, 0.9, 1.1], [1.2, 1.5, 0.5, 0.6]].map(([x, z, a, b]) => new THREE.CircleGeometry(1, 28).rotateX(-Math.PI / 2).scale(a, 1, b).translate(x, 0.16, z))]);
}
// Places the obstacles near the player. Models are copied the first time each one comes into view.
function obstacleKit(S) {
  const make = S.prop ?? (k => buildCar(k, m => S.mat({ color: m.color }))), proto = Object.fromEntries(Object.keys(KINDS).map(k => [k, make(k)])), out = new Map(); Object.values(proto).forEach(o => S.scene.add(o)); let first = true;
  return (race, me) => {
    // The very first frame shows one of each, so the graphics card has them ready before the race.
    if (first) { first = false; let i = 0; const p = track.place(race.player.d + 8); for (const o of Object.values(proto)) o.position.set(p.x + i++, p.y, p.z); } else for (const o of Object.values(proto)) o.visible = false;
    for (const o of race.obstacles) {
      const g = reachOf(o, me.d); let m = out.get(o); if (g < -40 || g > 340) { if (m) m.visible = false; continue; }
      if (!m) { m = proto[o.kind].clone(); S.scene.add(m); out.set(o, m); }
      const p = track.place(o.s, o.x); m.visible = true; m.position.set(p.x, p.y + 0.06 + o.y + (o.hit ? 0.3 * Math.abs(Math.sin(o.tilt)) : 0), p.z); m.rotation.set(o.tilt, p.th + o.turn, o.roll, 'YXZ');
    }
  };
}

// Rival line-up for a style, with the player's chosen car in front.
export const roster = (rivals, kind = 'low') => lineup ? lineup.map(n => CARS[n][kind]) : [CARS[garage.car][kind], ...rivals];
// adapt(oldMaterial, isPaint) returns the style's version of a material.
export function buildCar(name, adapt, cabin = false) {
  const src = lib.cars[name], g = new THREE.Group(), cache = new Map(), wheels = [];
  const m = o => { if (!cache.has(o)) cache.set(o, adapt(o, PAINTED.test(o.name))); return cache.get(o); };
  const body = new THREE.Group(); g.add(body);
  [...src.body, ...(cabin ? src.cabin : [])].forEach(p => body.add(new THREE.Mesh(p.geometry, m(p.material))));
  for (const p of src.parts) { const w = new THREE.Group(); w.position.copy(p.at); p.meshes.forEach(q => w.add(new THREE.Mesh(q.geometry, m(q.material)))); body.add(w); wheels.push(w); }
  g.userData = { body, wheels };
  return g;
}

function ribbon(a, b, y, uScale = 8, vScale = 8, step = 1) {
  const pos = [], uv = [], idx = [], n = Math.floor(track.n / step);
  for (let i = 0; i <= n; i++) {
    const s = i === n ? track.len : i * step * 4;
    for (const off of [a, b]) { const p = track.place(s, off); pos.push(p.x, p.y + y, p.z); uv.push((off - a) / uScale, s / vScale); }
    if (i < n) { const q = i * 2; idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
  }
  return geo(pos, uv, idx);
}
function geo(pos, uv, idx) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals(); return g;
}
function wall(off, h, y = 0) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= track.n; i++) {
    const p = track.place(i * 4, off); pos.push(p.x, p.y + y, p.z, p.x, p.y + y + h, p.z); uv.push(i * 0.5, 0, i * 0.5, 1);
    if (i < track.n) { const q = i * 2; idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
  }
  return geo(pos, uv, idx);
}
function dashes(off, w, on, gap, y) {
  const gs = [];
  for (let s = 0; s < track.len - on; s += on + gap) {
    const p = [track.place(s, off - w), track.place(s, off + w), track.place(s + on, off - w), track.place(s + on, off + w)];
    gs.push(geo(p.flatMap(q => [q.x, q.y + y, q.z]), [0, 0, 1, 0, 0, 1, 1, 1], [0, 1, 2, 1, 3, 2]));
  }
  return mergeGeometries(gs);
}
function terrain(cell) {
  const { x0, x1, z0, z1 } = track.bounds, w = x1 - x0 + 1200, d = z1 - z0 + 1200;
  const g = new THREE.PlaneGeometry(w, d, Math.round(w / cell), Math.round(d / cell)).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, 0, (z0 + z1) / 2), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, height(p.getX(i), p.getZ(i)) - 0.12);
  g.computeVertexNormals(); return g;
}
function box(w, h, d, matrix, tile) {
  const g = new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0), n = g.attributes.normal, u = g.attributes.uv;
  if (tile) for (let i = 0; i < u.count; i++) {
    if (Math.abs(n.getY(i)) > 0.5) u.setXY(i, 0.01, 0.01);
    else u.setXY(i, u.getX(i) * Math.max(1, Math.round((Math.abs(n.getX(i)) > 0.5 ? d : w) / tile * 4)) / 4, u.getY(i) * Math.max(1, Math.round(h / tile * 4)) / 4);
  }
  return plain(g, matrix);
}
const bMat = b => mat4(b.x, b.y - 1.5, b.z, b.th);
const NOTHING = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(9, 3));
const merge = gs => (gs.length ? mergeGeometries(gs) : NOTHING);
const facades = (kinds, tile, grow = 0, cap = 999) => kinds.map((_, k) => merge(
  layout.buildings.filter(b => Math.floor(b.v * kinds.length) === k).map(b => box(b.w + grow, Math.min(b.h, cap) + grow, b.d + grow, bMat(b).multiply(mat4(0, -grow / 2, 0, Math.PI / 2)), tile))));

function canvasTex(w, h, draw, nearest) {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h }); draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  if (nearest) t.magFilter = t.minFilter = THREE.NearestFilter;
  return t;
}
// Shrinks a photo texture to console size: 128 px for PS2, 64 px and 15-bit colour for PS1.
const shrink = (t, n, nearest) => canvasTex(n, n, (c, w, h) => c.drawImage(t.image, 0, 0, w, h), nearest);
const glow = canvasTex(64, 64, (c, w) => { const g = c.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, '#fff'); g.addColorStop(0.3, '#fff8'); g.addColorStop(1, '#fff0'); c.fillStyle = g; c.fillRect(0, 0, w, w); });

export function treeGeometry(kind) {
  const r = rng(5), leaf = [], trunk = [];
  if (kind === 'palm') {
    trunk.push(plain(new THREE.CylinderGeometry(0.16, 0.28, 8, 6).translate(0, 4, 0)));
    for (let i = 0; i < 9; i++) for (let j = 0; j < 4; j++) leaf.push(plain(new THREE.BoxGeometry(1.1, 0.12, 0.75 - j * 0.13),
      new THREE.Matrix4().makeRotationY(i * 0.7).multiply(new THREE.Matrix4().makeTranslation(0.6 + j * 0.95, 8.1 + [0, 0.15, -0.3, -1.1][j], 0)).multiply(new THREE.Matrix4().makeRotationZ([0.3, -0.1, -0.6, -0.95][j]))));
  } else if (kind === 'block') {
    trunk.push(plain(new THREE.BoxGeometry(0.8, 3, 0.8).translate(0, 1.5, 0)));
    for (const [w, h, y] of [[4, 1.6, 3.6], [2.6, 1.6, 5.2]]) leaf.push(plain(new THREE.BoxGeometry(w, h, w).translate(0, y, 0)));
  } else if (kind === 'cone') {
    trunk.push(plain(new THREE.CylinderGeometry(0.25, 0.35, 2, 6).translate(0, 1, 0)));
    for (let i = 0; i < 3; i++) leaf.push(plain(new THREE.ConeGeometry(2.3 - i * 0.55, 2.8, 7).translate(0, 3 + i * 1.6, 0)));
  } else if (kind === 'ball') {
    trunk.push(plain(new THREE.CylinderGeometry(0.3, 0.42, 3, 10).translate(0, 1.5, 0)));
    for (const [x, y, z, q] of [[0, 4.6, 0, 1.9], [1.1, 3.8, 0.5, 1.2], [-1, 4, -0.6, 1.3]]) leaf.push(plain(new THREE.SphereGeometry(q, 14, 10).translate(x, y, z)));
  } else {  // a crown of leaf cards
    trunk.push(plain(new THREE.CylinderGeometry(0.14, 0.26, 4, 7).translate(0, 2, 0)));
    for (let i = 0; i < 260; i++) {
      const p = new V(r() - 0.5, r() - 0.5, r() - 0.5).normalize().multiplyScalar(1.1 + r() * 1.3); p.y = p.y * 1.1 + 5.2;
      leaf.push(plain(new THREE.PlaneGeometry(0.75, 0.75), new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromEuler(new THREE.Euler(r() * 6, r() * 6, r() * 6)), new V(1, 1, 1))));
    }
  }
  return { trunk: mergeGeometries(trunk), leaf: mergeGeometries(leaf) };
}
// Instanced scenery that only keeps what is near the player; call the returned function as the car moves.
const REACH = 380;
function scatter(S, geom, mat, list) {
  const im = new THREE.InstancedMesh(geom, mat, list.length); im.frustumCulled = false; im.castShadow = true; S.scene.add(im);
  (S.culls ??= []).push((x, z) => { let n = 0; for (const o of list) if (Math.hypot(o.x - x, o.z - z) < REACH) im.setMatrixAt(n++, o.m); im.count = n; im.instanceMatrix.needsUpdate = true; });
  return im;
}
function plantTrees(S, kind, leafMat, trunkMat, every = 1) {
  const g = treeGeometry(kind), list = layout.trees.filter((_, i) => i % every === 0).map(t => ({ x: t.x, z: t.z, m: mat4(t.x, t.y, t.z, t.v * 6, t.size) }));
  scatter(S, g.trunk, trunkMat, list); scatter(S, g.leaf, leafMat, list);
}
const mesh = (scene, g, m) => { const o = new THREE.Mesh(g, m); scene.add(o); return o; };

// PS1 look: vertices snap to the pixel grid, which makes the whole world shimmer.
function wobble(m) {
  m.onBeforeCompile = s => { s.vertexShader = s.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
    if (gl_Position.w > 0.0) { vec2 r = vec2(160.0, 120.0); gl_Position.xy = floor(gl_Position.xy / gl_Position.w * r + 0.5) / r * gl_Position.w; }`); };
  return m;
}
const HULLS = new Map();
function inkHull(g, w) {
  const key = g.uuid + w; if (HULLS.has(key)) return HULLS.get(key);
  let h = g.clone(); h.deleteAttribute('normal'); h.deleteAttribute('uv'); h = mergeVertices(h, 1e-3); h.computeVertexNormals();
  const p = h.attributes.position, n = h.attributes.normal;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + n.getX(i) * w, p.getY(i) + n.getY(i) * w, p.getZ(i) + n.getZ(i) * w);
  HULLS.set(key, h); return h;
}

// ---------- shared race furniture ----------
function lampMeshes(scene, poleMat, headMat, wantPools, poolColor) {
  const poles = [], heads = [], pools = [];
  for (const l of layout.lamps) {
    const m = mat4(l.x, l.y, l.z, l.th).multiply(mat4(0, 0, 0, l.side > 0 ? 0 : Math.PI)); // local +x points at the road
    poles.push(plain(new THREE.CylinderGeometry(0.09, 0.14, 8.5, 6).translate(0, 4.25, 0), m), plain(new THREE.BoxGeometry(3, 0.12, 0.12).translate(1.5, 8.5, 0), m));
    heads.push(plain(new THREE.BoxGeometry(1.1, 0.12, 0.45).translate(2.8, 8.4, 0), m));
    if (wantPools) { const c = track.place(l.s, l.off - l.side * 4.5); pools.push(plain(new THREE.PlaneGeometry(11, 22).rotateX(-Math.PI / 2), mat4(c.x, c.y + 0.09, c.z, c.th))); }
  }
  mesh(scene, mergeGeometries(poles), poleMat); mesh(scene, mergeGeometries(heads), headMat);
  if (wantPools) mesh(scene, mergeGeometries(pools), new THREE.MeshBasicMaterial({ map: glow, color: poolColor, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
}
function startLine(scene, wrap) {
  const tex = canvasTex(64, 16, (c) => { for (let x = 0; x < 16; x++) for (let y = 0; y < 4; y++) { c.fillStyle = (x + y) % 2 ? '#111' : '#f4f4f4'; c.fillRect(x * 4, y * 4, 4, 4); } }, true);
  const p = track.place(0), m = wrap(new THREE.MeshBasicMaterial({ map: tex }));
  mesh(scene, new THREE.PlaneGeometry(HW * 2, 3).rotateX(-Math.PI / 2).applyMatrix4(mat4(p.x, p.y + 0.2, p.z, p.th)), m);
  mesh(scene, new THREE.BoxGeometry(HW * 2 + 3, 2, 0.5).applyMatrix4(mat4(p.x, p.y + 8, p.z, p.th)), m);
  const post = wrap(new THREE.MeshBasicMaterial({ color: '#d8dde2' }));
  for (const side of [-1, 1]) { const q = track.place(0, side * (HW + 1.2)); mesh(scene, new THREE.BoxGeometry(0.5, 9, 0.5).applyMatrix4(mat4(q.x, q.y + 4.5, q.z, q.th)), post); }
}
// A blow-up arch like the ones at rallies, striped in the colour of the style behind it.
function makeGate(scene) {
  const g = new THREE.Group(), R = HW + 1.7, tube = canvasTex(512, 32, () => {}), cloth = canvasTex(1024, 192, () => {}), strip = canvasTex(8, 64, () => {}), flat = o => new THREE.MeshBasicMaterial({ fog: false, ...o });
  const arch = new THREE.Mesh(new THREE.TorusGeometry(R, 0.85, 12, 48, Math.PI).scale(1, 0.95, 1), flat({ map: tube })), sign = new THREE.Mesh(new THREE.PlaneGeometry(14, 2.625), flat({ map: cloth })), back = new THREE.Mesh(new THREE.PlaneGeometry(14, 2.625), flat({ color: '#d8d8d2' }));
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2, 3).rotateX(-Math.PI / 2), flat({ map: strip })); sign.rotation.y = Math.PI; sign.position.set(0, R * 0.95 - 1.2, -0.95); back.position.set(0, R * 0.95 - 1.2, -0.9); floor.position.y = 0.22;
  g.add(arch, sign, back, floor); scene.add(g); let shown, first = true;
  return race => {
    // Drawn once behind the loading screen, so the graphics card has it ready.
    if (first) { first = false; const p = track.place(race.player.d + 30); g.position.set(p.x, p.y, p.z); return; }
    const at = gateAt(race); g.visible = at !== null; if (!g.visible) return;
    const p = track.place(at), next = MODES[nextModeOf(race)]; g.position.set(p.x, p.y, p.z); g.rotation.y = p.th; if (shown === next) return; shown = next;
    const paint = (t, f) => { f(t.image.getContext('2d'), t.image.width, t.image.height); t.needsUpdate = true; };
    paint(tube, (c, w, h) => { for (let i = 0; i < 10; i++) { c.fillStyle = i % 2 ? '#f3f0e8' : next.color; c.fillRect(i * w / 10, 0, w / 10 + 1, h); } const l = c.createLinearGradient(0, 0, 0, h); [[0, '#0003'], [0.25, '#0000'], [0.5, '#0003'], [0.75, '#0007'], [1, '#0003']].forEach(a => l.addColorStop(...a)); c.fillStyle = l; c.fillRect(0, 0, w, h); });
    paint(strip, (c, w, h) => { for (let i = 0; i < 4; i++) { c.fillStyle = i % 2 ? '#f3f0e8' : next.color; c.fillRect(0, i * h / 4, w, h / 4); } });
    paint(cloth, (c, w, h) => { c.fillStyle = next.color; c.fillRect(0, 0, w, h); c.fillStyle = inkOn(next.color); c.textAlign = 'center'; c.font = 'italic 900 176px "Sofia Sans Extra Condensed"'; c.fillText(next.name, w / 2, h * 0.8, w - 60); });
  };
}
function carKit(scene, car, wrap, o) {
  const spr = (color, s, x, y, z) => { const p = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false })); p.scale.setScalar(s); p.position.set(x, y, z); car.add(p); return p; };
  const tail = [spr('#ff1a1a', 1, -0.7, 0.75, -2.3), spr('#ff1a1a', 1, 0.7, 0.75, -2.3)];
  const flame = [-0.35, 0.35].map(x => spr(o.flame, 1, x, 0.45, -2.7));
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 5.6).rotateX(-Math.PI / 2), wrap(new THREE.MeshBasicMaterial({ map: glow, color: 0, transparent: true, opacity: 0.85, depthWrite: false })));
  shadow.position.y = 0.17; car.add(shadow); scene.add(car);
  return (c, dt, t, me) => {
    const p = track.place(c.d, c.x), h = p.th - c.psi, f = [Math.sin(h) * 1.4, Math.cos(h) * 1.4];
    const slope = Math.atan2(height(p.x + f[0], p.z + f[1]) - height(p.x - f[0], p.z - f[1]), 2.8);
    car.position.set(p.x, p.y + 0.1, p.z); car.rotation.set(-slope, h, 0, 'YXZ');
    if (car.userData.far) { const off = Math.abs(c.d - me.d) > 38; car.userData.far.visible = off; car.userData.body.visible = !off; }
    const b = car.userData.body; b.position.y = 0.06; b.rotation.z = c.steer * Math.min(1, c.v / 40) * (o.roll ?? 0.035); b.rotation.x = c.braking ? 0.02 : c.boosting ? -0.025 : 0;
    car.userData.wheels.forEach(w => { w.rotation.x += Math.min(c.v, 45) * dt / 0.34; });
    tail.forEach(s => s.scale.setScalar(o.tail * (c.braking ? 1.7 : 0.7)));
    flame.forEach(s => { s.visible = c.boosting; s.scale.set(0.8, 0.8, 1).multiplyScalar(1 + 0.5 * Math.sin(t * 70)); });
  };
}
function smokePool(scene, color, opacity, n = 36) {
  const pool = Array.from({ length: n }, () => { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color, transparent: true, depthWrite: false, opacity: 0 })); scene.add(s); return s; });
  let i = 0;
  return (c, dt) => {
    if (c.drifting) for (const side of [-0.8, 0.8]) { const p = track.place(c.d - 1.6, c.x + side), s = pool[i++ % n]; s.position.set(p.x, p.y + 0.4, p.z); s.scale.setScalar(0.9); s.material.opacity = opacity; }
    for (const s of pool) { s.material.opacity = Math.max(0, s.material.opacity - dt * opacity * 1.4); s.scale.addScalar(dt * 3.5); s.position.y += dt; }
  };
}

const post = (frag, uniforms = {}) => new ShaderPass({ uniforms: { tDiffuse: { value: null }, res: { value: new THREE.Vector2(1, 1) }, k: { value: 0 }, ...uniforms },
  vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }', fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 res; uniform float k; varying vec2 vUv; ${frag}` });
const SPEEDBLUR = `void main(){ vec2 d=vUv-vec2(.5,.45); float r=dot(d,d); vec3 c=vec3(0.); for(int i=0;i<8;i++) c+=texture2D(tDiffuse,vUv-d*float(i)*k*r*.03).rgb; c/=8.;
  c.r=mix(c.r,texture2D(tDiffuse,vUv-d*r*.012*(1.+k)).r,.6); gl_FragColor=vec4(c*(1.-r*1.05),1.); }`;
const PSX = `float bayer(vec2 p){ int x=int(mod(p.x,4.)),y=int(mod(p.y,4.)); int i=x+y*4; float m[16]=float[16](0.,8.,2.,10.,12.,4.,14.,6.,3.,11.,1.,9.,15.,7.,13.,5.); return m[i]/16.-.5; }
  void main(){ vec3 c=texture2D(tDiffuse,vUv).rgb; gl_FragColor=vec4(floor(c*31.+bayer(gl_FragCoord.xy)+.5)/31.,1.); }`;
const PS2 = `void main(){ vec2 e=1.2/res; vec3 c=texture2D(tDiffuse,vUv).rgb*.6+.1*(texture2D(tDiffuse,vUv+vec2(e.x,0.)).rgb+texture2D(tDiffuse,vUv-vec2(e.x,0.)).rgb+texture2D(tDiffuse,vUv+vec2(0.,e.y)).rgb+texture2D(tDiffuse,vUv-vec2(0.,e.y)).rgb);
  vec3 b=vec3(0.); for(int i=0;i<8;i++){ float a=float(i)*.785; b+=max(texture2D(tDiffuse,vUv+vec2(cos(a),sin(a))*.018).rgb-.55,0.); }
  c+=b*.16; c=mix(vec3(dot(c,vec3(.33))),c,.92)*vec3(1.08,1.,.88); gl_FragColor=vec4(c*(.965+.035*sin(gl_FragCoord.y*3.14159)),1.); }`;
const INK = `void main(){ vec3 c=texture2D(tDiffuse,vUv).rgb; float l=dot(c,vec3(.3,.6,.1)); vec2 p=mat2(.707,-.707,.707,.707)*gl_FragCoord.xy/(res.y/170.); float d=length(fract(p)-.5);
  float dots=1.-smoothstep(.0,.08,d-(.5-l)*.85); gl_FragColor=vec4(c*(1.-.35*dots*step(l,.5)),1.); }`;

// ---------- the styles ----------
const CAMS = {
  modern:  { dist: 6.0, up: 1.95, look: 1.15, fov: 60, kick: 26, lag: 7 },
  ps2:     { dist: 6.6, up: 2.3, look: 1.1, fov: 58, kick: 18, lag: 6 },
  ps1:     { dist: 7.6, up: 2.9, look: 1.1, fov: 62, kick: 6, lag: 12 },
  lowpoly: { dist: 17, up: 11.5, look: 0.5, fov: 46, kick: 8, lag: 3.5 },
  cel:     { dist: 5.2, up: 1.5, look: 1.0, fov: 68, kick: 30, lag: 4.5, roll: 0.09 },
  vector:  { dist: 6.4, up: 2.4, look: 1.1, fov: 64, kick: 24, lag: 6 },
  sketch:  { dist: 6.2, up: 2.1, look: 1.0, fov: 60, kick: 16, lag: 5 },
  ascii:   { dist: 7.5, up: 3.4, look: 1.0, fov: 58, kick: 8, lag: 9 },
  voxel:   { dist: 7.6, up: 3.3, look: 1.0, fov: 62, kick: 14, lag: 6 },
  print:   { dist: 7.2, up: 3.0, look: 1.4, fov: 56, kick: 14, lag: 5 },
  clay:    { dist: 9.5, up: 5.2, look: 0.6, fov: 48, kick: 10, lag: 4.5, roll: 0.03 },
  tape:    { dist: -0.3, up: 1.36, look: 1.1, fov: 64, kick: 8, lag: 16, roll: 0.03 },
  heat:    { dist: 27, up: 23, look: 0, ahead: 17, fov: 46, kick: 5, lag: 1.6 },
  iso:     { ortho: 48, fov: 1, kick: 0, lag: 5, dist: 0, up: 0, look: 0 },
};

const ASCII = `uniform sampler2D font; void main(){ vec2 cs=vec2(6.,10.), id=floor(gl_FragCoord.xy/cs), f=fract(gl_FragCoord.xy/cs), e=cs/res*.25, uv=(id+.5)*cs/res;
  vec3 c=(texture2D(tDiffuse,uv+e).rgb+texture2D(tDiffuse,uv-e).rgb+texture2D(tDiffuse,uv+vec2(e.x,-e.y)).rgb+texture2D(tDiffuse,uv+vec2(-e.x,e.y)).rgb)*.25;
  float hi=max(c.r,max(c.g,c.b)), l=pow(hi,.8), sat=(hi-min(c.r,min(c.g,c.b)))/max(hi,.01), g=texture2D(font,vec2((floor(min(l,.999)*10.)+f.x)/10.,f.y)).r;
  vec3 ink=mix(vec3(.25,1.,.5),c/max(hi,.01),step(.45,sat)); gl_FragColor=vec4(ink*g*(.45+.75*l)+vec3(0.,.03,.015),1.); }`;
const NOISE = `uniform float t; float h(vec2 p){ return fract(sin(dot(p,vec2(12.9,78.2)))*43758.5); }
  float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
  float L(vec2 u){ return dot(texture2D(tDiffuse,u).rgb,vec3(.3,.6,.1)); }`;
const PENCIL = `${NOISE}
  void main(){ float s=res.y/720.; vec2 P=gl_FragCoord.xy/s, e=1.3*s/res, u=vUv+(vec2(n(P*.035+t),n(P*.035+9.+t))-.5)*3.*s/res;
    float gx=L(u+vec2(e.x,0.))-L(u-vec2(e.x,0.)), gy=L(u+vec2(0.,e.y))-L(u-vec2(0.,e.y)), edge=smoothstep(.035,.16,length(vec2(gx,gy)))*(.6+.5*n(P*.4));
    vec3 c=texture2D(tDiffuse,u).rgb; float l=dot(c,vec3(.3,.6,.1)), hi=max(c.r,max(c.g,c.b)), sat=(hi-min(c.r,min(c.g,c.b)))/max(hi,.01), g=n(P*.9);
    float a=abs(fract((P.x+P.y)*.11)-.5)*2., b=abs(fract((P.x-P.y)*.11)-.5)*2.; float hatch=smoothstep(.55,.95,a)*step(l,.62)*.45+smoothstep(.55,.95,b)*step(l,.36)*.45;
    vec3 paper=vec3(.96,.94,.89)-.05*g; vec3 col=mix(paper,c*(.85+.3*g),step(.5,sat)*.9); col*=1.-(hatch*(.6+.5*g)); col=mix(col,vec3(.13,.13,.17),min(edge,1.)); gl_FragColor=vec4(col,1.); }`;
// Colour blocks printed slightly out of line with the key block, on paper that shows the grain of the wood.
const PRINT = `${NOISE} void main(){ float s=res.y/720.; vec2 P=gl_FragCoord.xy/s, e=1.25*s/res, u=vUv+(vec2(n(P*.05),n(P*.05+7.))-.5)*1.6*s/res;
    float gx=L(u+vec2(e.x,0.))-L(u-vec2(e.x,0.)), gy=L(u+vec2(0.,e.y))-L(u-vec2(0.,e.y)), edge=smoothstep(.05,.15,length(vec2(gx,gy)))*(.75+.4*n(P*.25));
    vec3 c=texture2D(tDiffuse,vUv+vec2(1.8,-1.4)*s/res).rgb, paper=vec3(.945,.89,.765); float wood=n(vec2(P.x*.011+n(P*.012)*2.,P.y*.42)), speck=n(P*.8);
    c=mix(c,paper,.1+.2*smoothstep(.45,.95,wood)+.12*step(.8,speck)); gl_FragColor=vec4(mix(c,vec3(.1,.13,.19),min(edge,1.)*.92),1.); }`;
// A macro lens: only the strip around the car is in focus.
const MACRO = `void main(){ float b=smoothstep(.06,.5,abs(vUv.y-.36))*3.2*res.y/720.; vec3 c=texture2D(tDiffuse,vUv).rgb*2.; for(int i=0;i<8;i++){ float a=float(i)*2.4, q=sqrt((float(i)+.5)/8.); c+=texture2D(tDiffuse,vUv+vec2(cos(a),sin(a))*q*b/res).rgb; }
    vec2 d=vUv-.5; gl_FragColor=vec4(c/10.*(1.04-dot(d,d)*.45),1.); }`;
// Tape keeps sharp brightness but smears colour sideways, and the head skips along the bottom edge.
const TAPE = `${NOISE} void main(){ vec2 u=vUv; float y=floor(vUv.y*res.y), skip=step(vUv.y,.028+.01*h(vec2(t,2.))); u.x+=(h(vec2(y,t))-.5)*.0016+skip*(h(vec2(floor(y/2.),t+3.))-.35)*.07;
    vec3 c=texture2D(tDiffuse,u).rgb*.5+.25*(texture2D(tDiffuse,u+vec2(1.6/res.x,0.)).rgb+texture2D(tDiffuse,u-vec2(1.6/res.x,0.)).rgb); float l=dot(c,vec3(.3,.59,.11)); vec3 w=vec3(0.); for(int i=0;i<8;i++) w+=texture2D(tDiffuse,u+vec2((float(i)-5.5)*2.6/res.x,0.)).rgb; w/=8.;
    vec3 o=vec3(l)+(w-dot(w,vec3(.3,.59,.11)))*1.15; o+=max(l-.72,0.)*.5; o=o*.9+.055; o+=(h(gl_FragCoord.xy+t)-.5)*.07+skip*(h(vec2(floor(gl_FragCoord.x/5.),y+t))-.4)*.35; gl_FragColor=vec4(o*vec3(1.03,1.,.95),1.); }`;
// White hot, with the dark ring a thermal sensor leaves around anything warm.
const HEAT = `${NOISE} void main(){ vec2 e=1./vec2(640.,360.); float l=(L(vUv)*2.+L(vUv+vec2(e.x,0.))+L(vUv-vec2(e.x,0.))+L(vUv+vec2(0.,e.y))+L(vUv-vec2(0.,e.y)))/6., w=0.; for(int i=0;i<8;i++){ float a=float(i)*.785; w+=L(vUv+vec2(cos(a),sin(a))*e*6.); } w/=8.;
    l+=(l-w)*.45; vec2 q=floor(vUv/e); l+=(h(q+t)-.5)*.055+(h(vec2(q.x,4.))-.5)*.022; vec2 d=vUv-.5; l*=1.04-dot(d,d)*.5; gl_FragColor=vec4(vec3(clamp(l,0.,1.))*vec3(.97,1.,.98),1.); }`;
const NES = `void main(){ vec3 c=texture2D(tDiffuse,vUv).rgb; gl_FragColor=vec4(floor(c*5.+.5)/5.,1.); }`;

// A plain world from one material factory. Styles built on it differ in colours, textures and post effect.
function world(S, L, o) {
  const { scene } = S;
  mesh(scene, terrain(26), L({ color: o.land, map: o.landMap ?? null })); mesh(scene, ribbon(-HW, HW, 0.06), L({ color: o.road, map: o.roadMap ?? null }));
  for (const s of [-1, 1]) {
    mesh(scene, ribbon(...(s > 0 ? [HW + 0.4, HW + 9] : [-HW - 9, -HW - 0.4]), 0.2), L({ color: o.walk, map: o.walkMap ?? null }));
    mesh(scene, wall(s * (HW + 0.4), o.wallH ?? 0.8), L({ color: o.wall, map: o.wallMap ?? null, side: THREE.DoubleSide }));
  }
  for (const x of [-4, 0, 4]) mesh(scene, dashes(x, 0.16, 4, 8, 0.14), L({ color: o.line }));
  facades(o.fronts, o.tile, 0, o.cap).forEach((g, i) => mesh(scene, g, L(o.fronts[i])));
  lampMeshes(scene, L({ color: o.pole }), new THREE.MeshBasicMaterial({ color: o.lamp }), false);
  plantTrees(S, o.tree, L({ color: o.leaf, side: THREE.DoubleSide }), L({ color: o.trunk }));
}
const windowTex = (wall, glass, frame, n = 64) => canvasTex(n, n, c => { const u = n / 16; c.fillStyle = wall; c.fillRect(0, 0, n, n); for (const x of [1, 9]) for (const y of [2, 10]) { c.fillStyle = frame; c.fillRect(x * u, y * u, 6 * u, 5 * u); c.fillStyle = glass; c.fillRect((x + 0.7) * u, (y + 0.7) * u, 4.6 * u, 3.6 * u); } }, n <= 16);
const speckle = (a, b, seed, n = 16) => canvasTex(n, n, c => { const q = rng(seed); for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) { c.fillStyle = q() < 0.5 ? a : b; c.fillRect(x, y, 1, 1); } }, true);

const EDGES = new Map();
function edgesOf(g, angle) { if (!EDGES.has(g)) EDGES.set(g, new THREE.EdgesGeometry(mergeVertices(g.clone().deleteAttribute('uv').deleteAttribute('normal'), 1e-3), angle)); return EDGES.get(g); }
const lineSet = (scene, points, color) => { const l = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3)), new THREE.LineBasicMaterial({ color })); scene.add(l); return l; };

// Rebuilds a car out of cubes: sample its triangles, fill a grid, keep only the faces that show.
function voxelCar(name, paint) {
  const G = 0.17, grid = new Map(), key = (x, y, z) => (x + 64) * 16384 + (y + 8) * 128 + z + 64, src = lib.cars[name], q = rng(11), a = new V(), b = new V(), c = new V(), col = new THREE.Color();
  const fill = (g, m, at) => {
    const p = g.attributes.position, uv = g.attributes.uv; col.set(PAINTED.test(m.name) ? paint : m.color); const base = col.clone(); let img = null;
    if (m.map) { const cv = m.map.image, x = cv.getContext('2d'); img = { d: x.getImageData(0, 0, cv.width, cv.height).data, w: cv.width, h: cv.height }; }
    for (let i = 0; i < p.count; i += 3) {
      a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2); b.sub(a); c.sub(a);
      let color = base; if (img) { const o = (Math.floor(uv.getY(i) * img.h) % img.h * img.w + Math.floor(uv.getX(i) * img.w) % img.w) * 4; color = new THREE.Color().setRGB(img.d[o] / 255, img.d[o + 1] / 255, img.d[o + 2] / 255, THREE.SRGBColorSpace).multiply(base); }
      const n = Math.ceil(new V().crossVectors(b, c).length() / (G * G) * 3) + 3;
      for (let j = 0; j < n; j++) { let u = q(), v = q(); if (u + v > 1) { u = 1 - u; v = 1 - v; } const x = Math.round((a.x + b.x * u + c.x * v + at.x) / G), y = Math.round((a.y + b.y * u + c.y * v + at.y) / G), z = Math.round((a.z + b.z * u + c.z * v + at.z) / G), k = key(x, y, z); if (!grid.has(k)) grid.set(k, { x, y, z, color }); }
    }
  };
  // Lights and glass first, so paint never hides them.
  [...src.body].sort((m, n) => PAINTED.test(m.material.name) - PAINTED.test(n.material.name)).forEach(m => fill(m.geometry, m.material, new V())); src.parts.forEach(p => p.meshes.forEach(m => fill(m.geometry, m.material, p.at)));
  const pos = [], nor = [], cs = [];
  for (const o of grid.values()) for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    if (grid.has(key(o.x + dx, o.y + dy, o.z + dz))) continue;
    const n = new V(dx, dy, dz), t = new V(dy, dz, dx), s = new V().crossVectors(n, t), at = (i, j) => [o.x + (dx + t.x * i + s.x * j) / 2, o.y + (dy + t.y * i + s.y * j) / 2, o.z + (dz + t.z * i + s.z * j) / 2].map(v => v * G);
    for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) { pos.push(...at(i, j)); nor.push(dx, dy, dz); cs.push(o.color.r, o.color.g, o.color.b); }
  }
  const g = new THREE.BufferGeometry(), out = new THREE.Group(), body = new THREE.Group(); [['position', pos], ['normal', nor], ['color', cs]].forEach(([k, v]) => g.setAttribute(k, new THREE.Float32BufferAttribute(v, 3)));
  body.add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }))); out.add(body); out.userData = { body, wheels: [] }; return out;
}

const BUILD = {
  modern(S) {
    const { scene } = S;
    const night = canvasTex(4, 256, (c, w, h) => { const g = c.createLinearGradient(0, 0, 0, h); [[0, '#05080c'], [0.3, '#0c141c'], [0.42, '#22262a'], [0.5, '#6a5232'], [0.52, '#0c0f12']].forEach(a => g.addColorStop(...a)); c.fillStyle = g; c.fillRect(0, 0, w, h); });
    night.mapping = THREE.EquirectangularReflectionMapping; scene.background = night; scene.fog = new THREE.FogExp2('#231f1b', 0.0038);
    scene.environment = lib.sky.shanghai_bund; scene.environmentIntensity = 0.16; // the sky has hot spots that would white out the wet road
    scene.add(new THREE.HemisphereLight('#5a6b80', '#241d16', 0.75));
    const moon = new THREE.DirectionalLight('#b8c8dc', 0.5); moon.position.set(-3, 6, 2); scene.add(moon);
    const T = lib.tex;
    mesh(scene, terrain(20), new THREE.MeshStandardMaterial({ color: '#10141c', roughness: 1 }));
    mesh(scene, ribbon(-HW, HW, 0.05, 6, 6), new THREE.MeshStandardMaterial({ map: T.Asphalt031_Color, normalMap: T.Asphalt031_NormalGL, normalScale: new THREE.Vector2(0.5, 0.5), roughnessMap: T.Asphalt031_Roughness, roughness: 0.6, metalness: 0.2, color: '#8790a0' }));
    const walk = new THREE.MeshStandardMaterial({ map: T.Concrete034_Color, color: '#7d8494', roughness: 0.6 });
    mesh(scene, ribbon(-HW - 9, -HW - 0.4, 0.2, 4, 4), walk); mesh(scene, ribbon(HW + 0.4, HW + 9, 0.2, 4, 4), walk);
    const paint = new THREE.MeshStandardMaterial({ color: '#dfe6f2', roughness: 0.5, emissive: '#8890a0', emissiveIntensity: 0.25 });
    for (const x of [-4, 4]) mesh(scene, dashes(x, 0.09, 4, 8, 0.1), paint);
    for (const x of [-0.18, 0.18]) mesh(scene, ribbon(x - 0.07, x + 0.07, 0.1), new THREE.MeshStandardMaterial({ color: '#ffb62e', emissive: '#ff9a10', emissiveIntensity: 0.3 }));
    const rail = new THREE.MeshStandardMaterial({ color: '#8d96a8', roughness: 0.35, metalness: 0.7, side: THREE.DoubleSide });
    for (const s of [-1, 1]) {
      mesh(scene, wall(s * (HW + 0.4), 0.55, 0.35), rail);
      // Reflectors on the rail: red on the right, white on the left.
      const dots = []; for (let d = 0; d < track.len; d += 12) { const q = track.place(d, s * (HW + 0.36)); dots.push(plain(new THREE.BoxGeometry(0.06, 0.16, 0.3), mat4(q.x, q.y + 0.72, q.z, q.th))); }
      mesh(scene, mergeGeometries(dots), new THREE.MeshBasicMaterial({ color: new THREE.Color(s > 0 ? '#d8281c' : '#e8e4d8').multiplyScalar(1.1) }));
    }
    const kinds = ['002', '009', '017'];
    facades(kinds, 34).forEach((g, i) => { const f = `Facade${kinds[i]}_`; mesh(scene, g, new THREE.MeshStandardMaterial({ map: T[f + 'Color'], normalMap: T[f + 'NormalGL'], roughnessMap: T[f + 'Roughness'], emissiveMap: T[f + 'Emission'], emissive: '#ffffff', emissiveIntensity: [0.95, 0.6, 0.9][i], metalness: 0.4, color: '#aab4cc' })); });
    // Shop fronts, vertical light boxes, and their smeared reflections on the wet road.
    const neon = ['#c8281e', '#efe8d6', '#e8a030', '#2a5f9e', '#2f8a56', '#d8d2c0'], words = ['HOTEL', 'TYRES', 'CAFE', 'PARKING', 'CHEMIST', 'LAUNDRY'], r = rng(9);
    const signs = neon.map(() => []), strips = neon.map(() => []), smears = neon.map(() => []);
    for (const b of layout.buildings) {
      const side = Math.sign(b.off), face = Math.abs(b.off) - b.d / 2; if (face > HW + 12) continue;
      const i = Math.floor(r() * 6), q = track.place(b.s, side * (face - 0.1));
      strips[i].push(plain(new THREE.BoxGeometry(0.15, 0.3, b.w * 0.9), mat4(q.x, q.y + 4.4, q.z, q.th)));
      if (r() < 0.65) { const p = track.place(b.s + (r() - 0.5) * b.w * 0.6, side * (face - 1.3)), y = 6.5 + r() * 5; for (const flip of [0, Math.PI]) signs[i].push(plain(new THREE.PlaneGeometry(2, 7), mat4(p.x, p.y + y, p.z, p.th + Math.PI + flip))); }
      const c = track.place(b.s, side * (HW - 2.5)); smears[i].push(plain(new THREE.PlaneGeometry(6, b.w * 1.4).rotateX(-Math.PI / 2), mat4(c.x, c.y + 0.08, c.z, c.th)));
    }
    neon.forEach((c, i) => {
      const hot = new THREE.Color(c).multiplyScalar(1.2);
      if (strips[i].length) mesh(scene, mergeGeometries(strips[i]), new THREE.MeshBasicMaterial({ color: hot }));
      if (smears[i].length) mesh(scene, mergeGeometries(smears[i]), new THREE.MeshBasicMaterial({ map: glow, color: new THREE.Color(c).multiplyScalar(0.3), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      if (signs[i].length) mesh(scene, mergeGeometries(signs[i]), new THREE.MeshBasicMaterial({ color: '#ffffff', map: canvasTex(128, 448, (x, w, h) => {
        x.fillStyle = '#1a1a1a'; x.fillRect(0, 0, w, h); x.fillStyle = c; x.fillRect(5, 5, w - 10, h - 10); x.fillStyle = inkOn(c); x.font = '700 62px "Sofia Sans Semi Condensed", sans-serif'; x.textAlign = 'center';
        [...words[i]].forEach((ch, j, a) => x.fillText(ch, w / 2, h / 2 + 22 + (j - (a.length - 1) / 2) * 58)); }) }));
    });
    lampMeshes(scene, new THREE.MeshStandardMaterial({ color: '#30343c', metalness: 0.8, roughness: 0.4 }), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffd9a0').multiplyScalar(2) }), true, '#6b4d28');
    plantTrees(S, 'leafy', new THREE.MeshStandardMaterial({ color: '#2c4a33', side: THREE.DoubleSide, roughness: 0.8 }), new THREE.MeshStandardMaterial({ color: '#2a221c' }));
    S.headlight = new THREE.SpotLight('#dfeaff', 110, 75, 0.5, 0.7, 1.4); scene.add(S.headlight, S.headlight.target);
    S.lampLights = [0].map(() => { const l = new THREE.PointLight('#ffcf90', 60, 34, 1.5); scene.add(l); return l; });
    const rain = new Float32Array(900 * 6); S.rain = mesh(scene, new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(rain, 3)), null);
    scene.remove(S.rain); S.rain = new THREE.LineSegments(S.rain.geometry, new THREE.LineBasicMaterial({ color: '#9fc0ff', transparent: true, opacity: 0.22 })); S.rain.frustumCulled = false; scene.add(S.rain);
    S.drops = Array.from({ length: 900 }, () => [r() * 40 - 20, r() * 14, r() * 40 - 20]);
    const names = roster(['CarConcept', 'ferrari', 'CarConcept', 'ferrari', 'CarConcept'], 'hi');
    S.cars = names.map((n, i) => buildCar(n, (m, paint) => { m = m.clone(); m.transmission = 0; if (/glass|window/i.test(m.name)) { m.color.set('#0b1018'); m.transparent = false; m.metalness = 0.6; m.roughness = 0.08; }
      if (paint) { m = new THREE.MeshPhysicalMaterial({ color: PAINT[i], map: m.map, metalness: 0.55, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.03 }); } m.envMap = lib.sky.shanghai_bund; m.envMapIntensity = 0.8; return m; }));
    // Full-detail rivals are swapped for a 3k-triangle car once they are too far away to tell.
    S.cars.forEach((c, i) => { if (!i) return; const far = buildCar(i % 2 ? 'low1' : 'low3', (m, paint) => new THREE.MeshStandardMaterial({ color: paint ? PAINT[i] : m.color, metalness: 0.5, roughness: 0.35 })); c.add(far); c.userData.far = far; });
    // Reflective tape: obstacles stay readable at night.
    S.mat = o => new THREE.MeshStandardMaterial({ roughness: 0.55, emissive: o.color, emissiveIntensity: 0.22, ...o }); S.kit = { flame: '#5fa8ff', tail: 0.55 }; S.smoke = smokePool(scene, '#a8b4cc', 0.25);
    S.passes = [new UnrealBloomPass(new THREE.Vector2(640, 360), 0.32, 0.5, 1), new OutputPass(), S.fx = post(SPEEDBLUR)];
    S.passes[0].setSize = function (w, h) { UnrealBloomPass.prototype.setSize.call(this, w / 2, h / 2); };
    S.tone = [THREE.ACESFilmicToneMapping, 1.15];
  },

  ps2(S) {
    const { scene } = S;
    const sky = canvasTex(4, 256, (c, w, h) => { const g = c.createLinearGradient(0, 0, 0, h); [[0, '#3b3f63'], [0.3, '#a86a5c'], [0.47, '#f3a45a'], [0.52, '#e59a62']].forEach(a => g.addColorStop(...a)); c.fillStyle = g; c.fillRect(0, 0, w, h); });
    sky.mapping = THREE.EquirectangularReflectionMapping; scene.background = sky; scene.fog = new THREE.Fog('#d99560', 60, 430);
    scene.add(new THREE.HemisphereLight('#ffc890', '#5a4a58', 2.1)); const sun = new THREE.DirectionalLight('#ffb870', 2.2); sun.position.set(4, 3, 5); scene.add(sun);
    const t = n => shrink(lib.tex[n], 128), L = o => new THREE.MeshLambertMaterial(o);
    mesh(scene, terrain(26), L({ color: '#8a7a5e' })); mesh(scene, ribbon(-HW, HW, 0.05, 8, 8), L({ map: t('Asphalt031_Color'), color: '#c8bcb4' }));
    const walk = L({ map: t('Concrete034_Color'), color: '#d8c4ac' }); mesh(scene, ribbon(-HW - 9, -HW - 0.4, 0.2, 4, 4), walk); mesh(scene, ribbon(HW + 0.4, HW + 9, 0.2, 4, 4), walk);
    for (const x of [-4, 0, 4]) mesh(scene, dashes(x, 0.11, 4, 8, 0.12), L({ color: '#fff1d8' }));
    for (const s of [-1, 1]) mesh(scene, wall(s * (HW + 0.4), 0.95), L({ side: THREE.DoubleSide, map: canvasTex(64, 32, c => { c.fillStyle = '#b9b0a6'; c.fillRect(0, 0, 64, 32); c.fillStyle = '#c33a22'; c.fillRect(0, 6, 32, 12); c.fillStyle = '#efe6d8'; c.fillRect(32, 6, 32, 12); }) }));
    const kinds = ['Facade018A_Color', 'Facade020A_Color', 'Facade006_Color']; facades(kinds, 20).forEach((g, i) => mesh(scene, g, L({ map: t(kinds[i]) })));
    lampMeshes(scene, L({ color: '#5a5450' }), new THREE.MeshBasicMaterial({ color: '#ffe9b8' }), false);
    plantTrees(S, 'leafy', L({ color: '#6c7a34', side: THREE.DoubleSide }), L({ color: '#6b4d34' }), 2);
    S.cars = roster(['low3', 'low1', 'low5', 'low3', 'low1']).map((n, i) => buildCar(n, (m, paint) => {
      const o = new THREE.MeshPhongMaterial({ color: paint ? PAINT[i] : m.color, map: m.map || null, shininess: 90, specular: '#ffddaa' });
      if (paint || m.map || /window|atlas/i.test(m.name)) { o.envMap = lib.sky.qwantani_dusk_2; o.reflectivity = paint || m.map ? 0.22 : 0.5; } return o; }));
    S.mat = L; S.kit = { flame: '#ffb040', tail: 0.5 }; S.smoke = smokePool(scene, '#fff0dc', 0.4);
    S.passes = [S.after = new AfterimagePass(0.4), new OutputPass(), S.fx = post(PS2)]; S.size = [640, 448];
  },

  ps1(S) {
    const { scene } = S; scene.background = new THREE.Color('#8f9fc0'); scene.fog = new THREE.Fog('#8f9fc0', 40, 190); S.far = 200;
    scene.add(new THREE.AmbientLight('#ffffff', 2)); const sun = new THREE.DirectionalLight('#ffffff', 1.6); sun.position.set(2, 4, -3); scene.add(sun);
    const t = n => shrink(lib.tex[n], 64, true), L = o => wobble(new THREE.MeshLambertMaterial({ flatShading: true, ...o }));
    mesh(scene, terrain(26), L({ map: null, color: '#5f7d4a' })); mesh(scene, ribbon(-HW, HW, 0.08, 8, 8, 2), L({ map: t('Asphalt031_Color'), color: '#d0d0dc' }));
    const walk = L({ map: t('Concrete034_Color') }); mesh(scene, ribbon(-HW - 9, -HW - 0.4, 0.3, 8, 8, 2), walk); mesh(scene, ribbon(HW + 0.4, HW + 9, 0.3, 8, 8, 2), walk);
    for (const x of [-4, 0, 4]) mesh(scene, dashes(x, 0.16, 4, 8, 0.2), L({ color: '#ffffff' }));
    for (const s of [-1, 1]) mesh(scene, wall(s * (HW + 0.4), 1.1), L({ side: THREE.DoubleSide, map: canvasTex(16, 8, c => { c.fillStyle = '#e8e8e8'; c.fillRect(0, 0, 16, 8); c.fillStyle = '#c02828'; c.fillRect(0, 0, 8, 8); }, true) }));
    const kinds = ['Facade018A_Color', 'Facade006_Color', 'Facade020A_Color']; facades(kinds, 20).forEach((g, i) => mesh(scene, g, L({ map: t(kinds[i]) })));
    lampMeshes(scene, L({ color: '#606878' }), L({ color: '#ffffd0' }), false); plantTrees(S, 'cone', L({ color: '#3c7a3c' }), L({ color: '#6a4a2a' }));
    S.cars = roster(['low1', 'low5', 'low3', 'low1', 'low3']).map((n, i) => buildCar(n, (m, paint) => L({ color: paint ? PAINT[i] : m.color, map: m.map })));
    S.mat = L; S.kit = { flame: '#ffd040', tail: 0.35, roll: 0.06 }; S.smoke = smokePool(scene, '#ffffff', 0.5, 16);
    S.passes = [new OutputPass(), S.fx = post(PSX)]; S.size = [320, 240]; S.wrap = wobble;
  },

  lowpoly(S) {
    const { scene } = S; scene.background = new THREE.Color('#9fe0ff'); scene.fog = new THREE.Fog('#b5e8ff', 140, 520);
    scene.add(new THREE.HemisphereLight('#dff4ff', '#8fbf78', 2.2)); S.sun = new THREE.DirectionalLight('#fff0d0', 3); scene.add(S.sun);
    const L = o => new THREE.MeshLambertMaterial({ flatShading: true, ...o });
    const land = mesh(scene, terrain(26), L({ color: '#86cf62' })), road = mesh(scene, ribbon(-HW, HW, 0.05), L({ color: '#59607a' }));
    const w1 = mesh(scene, ribbon(-HW - 7, -HW - 0.4, 0.2), L({ color: '#e9dfc9' })), w2 = mesh(scene, ribbon(HW + 0.4, HW + 7, 0.2), L({ color: '#e9dfc9' })); [land, road, w1, w2].forEach(m => { m.receiveShadow = true; });
    for (const x of [-4, 0, 4]) mesh(scene, dashes(x, 0.14, 4, 6, 0.12), L({ color: '#ffffff' }));
    const kerb = canvasTex(8, 2, c => { c.fillStyle = '#fff'; c.fillRect(0, 0, 8, 2); c.fillStyle = '#ff5a4f'; c.fillRect(0, 0, 4, 2); }, true); for (const s of [-1, 1]) mesh(scene, wall(s * (HW + 0.4), 0.6), L({ map: kerb, side: THREE.DoubleSide }));
    const by = {}; for (const b of layout.buildings) { const k = 'ABCDEFGH'[Math.floor(b.v * 8)]; (by[k] ??= []).push(b); }
    for (const [k, list] of Object.entries(by)) {
      const g = lib.city[k].geometry; g.computeBoundingBox(); const s = g.boundingBox.getSize(new V());
      scatter(S, g, L({ map: lib.city[k].material.map }), list.map(b => ({ x: b.x, z: b.z, m: mat4(b.x, b.y - 0.4, b.z, b.th + (b.off > 0 ? Math.PI / 2 : -Math.PI / 2), b.w / s.x, Math.min(b.h, 26) / s.y * 0.9, b.d / s.z) }))).receiveShadow = true;
    }
    const lg = lib.city.streetlight.geometry; lg.computeBoundingBox(); const ls = 7 / lg.boundingBox.max.y;
    scatter(S, lg, L({ map: lib.city.streetlight.material.map }), layout.lamps.map(l => ({ x: l.x, z: l.z, m: mat4(l.x, l.y, l.z, l.th + (l.side > 0 ? 0 : Math.PI), ls) })));
    plantTrees(S, 'cone', L({ color: '#3fae5a' }), L({ color: '#9a6a42' }));
    S.cars = roster(['low4', 'low3', 'low1', 'low3', 'low5']).map((n, i) => buildCar(n, (m, paint) => L({ color: paint ? PAINT[i] : m.color, map: m.map })));
    S.mat = L; S.kit = { flame: '#ffe060', tail: 0.22, roll: 0.09 }; S.smoke = smokePool(scene, '#ffffff', 0.8); S.passes = [new OutputPass()];
  },

  cel(S) {
    const { scene } = S; scene.background = canvasTex(8, 256, (c, w, h) => { const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#1377d8'); g.addColorStop(0.6, '#ffe27a'); c.fillStyle = g; c.fillRect(0, 0, w, h); });
    scene.fog = new THREE.Fog('#ffd66e', 120, 620); scene.add(new THREE.HemisphereLight('#ffffff', '#8877cc', 1.5)); S.sun = new THREE.DirectionalLight('#fff4d8', 2.6); scene.add(S.sun);
    const ramp = new THREE.DataTexture(new Uint8Array([90, 170, 255]), 3, 1, THREE.RedFormat); ramp.needsUpdate = true;
    const L = o => new THREE.MeshToonMaterial({ gradientMap: ramp, ...o }), ink = new THREE.MeshBasicMaterial({ color: '#0c0a14', side: THREE.BackSide }), black = new THREE.MeshBasicMaterial({ color: '#0c0a14' });
    mesh(scene, terrain(26), L({ color: '#f2a65a' })); mesh(scene, ribbon(-HW, HW, 0.05), L({ color: '#4c4a78' })).receiveShadow = true;
    for (const s of [-1, 1]) { mesh(scene, ribbon(...(s > 0 ? [HW + 0.4, HW + 8] : [-HW - 8, -HW - 0.4]), 0.2), L({ color: '#ffe9c0' })); mesh(scene, ribbon(s * HW - 0.22, s * HW + 0.22, 0.14), black); mesh(scene, wall(s * (HW + 0.4), 0.9), L({ color: '#ff3b3b', side: THREE.DoubleSide })); mesh(scene, wall(s * (HW + 0.38), 0.13, 0.9), new THREE.MeshBasicMaterial({ color: '#0c0a14', side: THREE.DoubleSide })); }
    for (const x of [-4, 0, 4]) mesh(scene, dashes(x, 0.2, 5, 7, 0.12), L({ color: '#ffffff' }));
    const cols = ['#19b5a5', '#ff6b57', '#ffd23f', '#5a6bff', '#f7f3e8'];
    facades(cols, 12).forEach((g, i) => mesh(scene, g, L({ map: canvasTex(128, 128, c => { c.fillStyle = cols[i]; c.fillRect(0, 0, 128, 128); for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) { c.fillStyle = '#0c0a14'; c.fillRect(8 + x * 41, 7 + y * 42, 28, 30); c.fillStyle = (x * y + i) % 3 ? '#2b3a78' : '#bfeaff'; c.fillRect(11 + x * 41, 10 + y * 42, 22, 24); c.fillStyle = '#ffffff66'; c.fillRect(11 + x * 41, 10 + y * 42, 7, 24); } }) })));
    facades([0], 0, 0.7).forEach(g => mesh(scene, g, ink));
    lampMeshes(scene, black, L({ color: '#ffffff' }), false); plantTrees(S, 'cone', L({ color: '#12a06a' }), black);
    S.cars = roster(['low1', 'low3', 'low5', 'low1', 'low3']).map((n, i) => { const c = buildCar(n, (m, paint) => L({ color: paint ? PAINT[i] : m.color, map: m.map })); c.traverse(o => { if (o.isMesh) o.castShadow = true; });
      for (const p of lib.cars[n].body) if (/White|Orange|Atlas|Black|Material/i.test(p.material.name)) c.userData.body.add(new THREE.Mesh(inkHull(p.geometry, 0.04), ink)); return c; });
    S.prop = k => { const c = buildCar(k, m => L({ color: m.color })); if (k !== 'oil') for (const p of lib.cars[k].body) c.userData.body.add(new THREE.Mesh(inkHull(p.geometry, 0.035), ink)); return c; };
    S.kit = { flame: '#30f0ff', tail: 0.22, roll: 0.1 }; S.smoke = smokePool(scene, '#ffffff', 0.95); S.passes = [new OutputPass(), S.fx = post(INK)];
  },

  vector(S) {
    const { scene } = S, black = new THREE.MeshBasicMaterial({ color: '#000000', polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 });
    scene.background = new THREE.Color('#000000'); scene.fog = new THREE.Fog('#000000', 60, 420);
    const { x0, x1, z0, z1 } = track.bounds, grid = [], P = (x, z) => grid.push(x, height(x, z) - 0.1, z);
    for (let x = x0 - 300; x < x1 + 300; x += 20) for (let z = z0 - 300; z < z1 + 300; z += 20) { P(x, z); P(x + 20, z); P(x, z); P(x, z + 20); }
    mesh(scene, terrain(20), black).position.y = -0.4; lineSet(scene, grid, '#0c3a18');
    mesh(scene, ribbon(-HW - 0.5, HW + 0.5, 0.03), black);
    const rails = [], rungs = [], at = (l, s, off, up) => { const p = track.place(s, off); l.push(p.x, p.y + up, p.z); };
    for (let s = 0; s < track.len; s += 4) { for (const side of [-1, 1]) for (const up of [0.1, 0.9]) { at(rails, s, side * (HW + 0.4), up); at(rails, s + 4, side * (HW + 0.4), up); } if (s % 12 === 0) { at(rungs, s, -HW, 0.12); at(rungs, s, HW, 0.12); for (const side of [-1, 1]) { at(rails, s, side * (HW + 0.4), 0.1); at(rails, s, side * (HW + 0.4), 0.9); } } }
    lineSet(scene, rails, '#46d160'); lineSet(scene, rungs, '#1f6f34'); mesh(scene, dashes(0, 0.1, 4, 8, 0.14), new THREE.MeshBasicMaterial({ color: '#e8e8e0' }));
    mesh(scene, facades([0], 0)[0], black); const cols = ['#dcdcd4', '#4a86d8', '#d8553a'], sets = cols.map(() => []), unit = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)).attributes.position, v = new V();
    for (const b of layout.buildings) { const m = bMat(b).multiply(mat4(0, 0, 0, Math.PI / 2, 1)), out = sets[Math.floor(b.v * 3)]; for (const y of [0, 0.33, 0.66]) for (let i = 0; i < unit.count; i++) { v.fromBufferAttribute(unit, i); if (y && v.y < 0.5) v.y = 1; v.set(v.x * b.w, (y ? v.y * y : v.y) * b.h, v.z * b.d).applyMatrix4(m); out.push(v.x, v.y, v.z); } }
    sets.forEach((p, i) => lineSet(scene, p, cols[i]));
    const tree = new THREE.EdgesGeometry(new THREE.ConeGeometry(2, 5, 5).translate(0, 4, 0)).attributes.position, trees = []; for (const t of layout.trees) { const m = mat4(t.x, t.y, t.z, t.v * 6, t.size); for (let i = 0; i < tree.count; i++) { v.fromBufferAttribute(tree, i).applyMatrix4(m); trees.push(v.x, v.y, v.z); } } lineSet(scene, trees, '#2a9a48');
    S.cars = roster(['low1', 'low3', 'low5', 'low1', 'low3']).map((n, i) => { const c = buildCar(n, () => black), line = new THREE.LineBasicMaterial({ color: PAINT[i] }); c.traverse(o => { if (o.isMesh) o.add(new THREE.LineSegments(edgesOf(o.geometry, 28), line)); }); return c; });
    S.prop = k => { const c = buildCar(k, () => black); for (const p of lib.cars[k].body) c.userData.body.add(new THREE.LineSegments(edgesOf(p.geometry, k === 'tyres' ? 38 : 20), new THREE.LineBasicMaterial({ color: k === 'oil' ? '#d8553a' : '#ffb31a' }))); return c; };
    S.kit = { flame: '#ffffff', tail: 0.28 }; S.smoke = smokePool(scene, '#dcdcd4', 0.3, 16);
    const bloom = new UnrealBloomPass(new THREE.Vector2(640, 360), 0.35, 0.3, 0.1); bloom.setSize = function (w, h) { UnrealBloomPass.prototype.setSize.call(this, w / 2, h / 2); }; S.passes = [bloom, new OutputPass()];
  },

  sketch(S) {
    const { scene } = S, L = o => new THREE.MeshLambertMaterial(o); scene.background = new THREE.Color('#ffffff'); scene.fog = new THREE.Fog('#ffffff', 90, 420);
    scene.add(new THREE.HemisphereLight('#ffffff', '#c8c8c8', 1.9)); const sun = new THREE.DirectionalLight('#ffffff', 1.7); sun.position.set(3, 5, -4); scene.add(sun);
    world(S, L, { land: '#f4f4f4', road: '#b4b4b4', walk: '#efefef', wall: '#dddddd', line: '#ffffff', tile: 12, fronts: ['#f2f2f2', '#d0d0d0', '#a8a8a8'].map(c => ({ map: windowTex(c, '#6c6c6c', '#fafafa') })), pole: '#444', lamp: '#fff', tree: 'cone', leaf: '#8e8e8e', trunk: '#666' });
    S.cars = roster(['low1', 'low3', 'low5', 'low1', 'low3']).map((n, i) => buildCar(n, (m, paint) => L({ color: paint ? PAINT[i] : m.color, map: m.map })));
    S.mat = L; S.kit = { flame: '#ff8a5c', tail: 0.2, roll: 0.07 }; S.smoke = smokePool(scene, '#b0b0b0', 0.8); S.passes = [new OutputPass(), S.fx = post(PENCIL, { t: { value: 0 } })];
  },

  ascii(S) {
    const { scene } = S, L = o => new THREE.MeshLambertMaterial(o); scene.background = new THREE.Color('#000000'); scene.fog = new THREE.Fog('#000000', 50, 300);
    scene.add(new THREE.HemisphereLight('#ffffff', '#707070', 2.2)); const sun = new THREE.DirectionalLight('#ffffff', 1.6); sun.position.set(3, 5, -4); scene.add(sun);
    world(S, L, { land: '#0b0b0b', road: '#1c1c1c', walk: '#080808', wall: '#ffffff', wallH: 0.6, line: '#ffffff', tile: 18, fronts: ['#2a2a2a', '#4a4a4a', '#1a1a1a'].map(c => ({ map: windowTex(c, '#c8c8c8', c) })), pole: '#888', lamp: '#fff', tree: 'cone', leaf: '#3c3c3c', trunk: '#555' });
    const font = canvasTex(60, 10, c => { c.fillStyle = '#000'; c.fillRect(0, 0, 60, 10); c.fillStyle = '#fff'; c.font = 'bold 10px Consolas, monospace'; c.textAlign = 'center'; [...' .:-=+*#%@'].forEach((g, i) => c.fillText(g, i * 6 + 3, 8)); }, true); font.colorSpace = THREE.NoColorSpace; font.generateMipmaps = false;
    S.cars = roster(['low1', 'low3', 'low5', 'low1', 'low3']).map((n, i) => buildCar(n, (m, paint) => new THREE.MeshLambertMaterial({ color: paint ? PAINT[i] : m.color, map: m.map, emissive: paint ? PAINT[i] : '#000', emissiveIntensity: 0.35 })));
    S.mat = o => L({ emissive: o.color, emissiveIntensity: 0.4, ...o }); S.kit = { flame: '#7affff', tail: 0.5 }; S.smoke = smokePool(scene, '#ffffff', 0.5, 16); S.passes = [new OutputPass(), S.fx = post(ASCII, { font: { value: font } })]; S.size = [960, 720];
  },

  voxel(S) {
    const { scene } = S, L = o => new THREE.MeshLambertMaterial(o); scene.background = new THREE.Color('#7fbcff'); scene.fog = new THREE.Fog('#a9d3ff', 90, 380);
    scene.add(new THREE.HemisphereLight('#ffffff', '#9a9a8a', 2)); const sun = new THREE.DirectionalLight('#fff4dc', 1.9); sun.position.set(3, 6, -2); scene.add(sun);
    world(S, L, { land: '#ffffff', landMap: (() => { const t = speckle('#69a83e', '#5b9636', 3); t.repeat.set(160, 160); return t; })(), road: '#ffffff', roadMap: speckle('#62626a', '#57575f', 4), walk: '#ffffff', walkMap: speckle('#b9b2a2', '#aaa393', 5), wall: '#ffffff', wallMap: speckle('#8a8a8a', '#777777', 6), wallH: 1, line: '#f4f4f4', tile: 8,
      fronts: [['#a5583f', '#9fd8ff'], ['#c8b27a', '#9fd8ff'], ['#8d8d92', '#ffe08a'], ['#7a5a36', '#9fd8ff']].map(([w, g]) => ({ map: windowTex(w, g, '#4a3a2a', 16) })), pole: '#6b4d2c', lamp: '#ffe9a0', tree: 'block', leaf: '#3f8a34', trunk: '#6b4d2c' });
    const q = rng(21), { x0, x1, z0, z1 } = track.bounds; mesh(scene, mergeGeometries(Array.from({ length: 70 }, () => plain(new THREE.BoxGeometry(30 + q() * 50, 6, 20 + q() * 40).translate(x0 - 200 + q() * (x1 - x0 + 400), 105, z0 - 200 + q() * (z1 - z0 + 400))))), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85, fog: false }));
    S.cars = roster(['low1', 'low3', 'low5', 'low1', 'low3']).map((n, i) => voxelCar(n, PAINT[i])); S.prop = k => voxelCar(k, '#fff'); S.kit = { flame: '#ffb030', tail: 0.4, roll: 0.05 }; S.smoke = smokePool(scene, '#e8e0d0', 0.8); S.passes = [new OutputPass()];
  },

  print(S) {
    const { scene } = S, flat = o => new THREE.MeshToonMaterial({ gradientMap: ramp, ...o }), ramp = new THREE.DataTexture(new Uint8Array([165, 255]), 2, 1, THREE.RedFormat); ramp.needsUpdate = true;
    // The sky is one brushed gradient: deep blue at the top edge, bare paper, a warm band at the horizon.
    scene.background = canvasTex(8, 512, (c, w, h) => { const g = c.createLinearGradient(0, 0, 0, h); [[0, '#1f4a6e'], [0.1, '#3f6f8c'], [0.24, '#d9d3b4'], [0.4, '#efdfb8'], [0.56, '#e2a583'], [1, '#e2a583']].forEach(a => g.addColorStop(...a)); c.fillStyle = g; c.fillRect(0, 0, w, h); });
    scene.fog = new THREE.Fog('#dfc29c', 130, 620); scene.add(new THREE.HemisphereLight('#ffffff', '#d8c8a8', 1.7)); const sun = new THREE.DirectionalLight('#fff3dc', 1.6); sun.position.set(4, 5, -2); scene.add(sun);
    const wallTex = (plaster, wood, shutter) => canvasTex(128, 128, c => { c.fillStyle = plaster; c.fillRect(0, 0, 128, 128); c.fillStyle = wood; c.fillRect(0, 0, 128, 10); c.fillRect(0, 60, 128, 7); c.fillRect(0, 0, 7, 128); c.fillRect(62, 0, 6, 128); for (const [x, y] of [[14, 18], [76, 76]]) { c.fillStyle = shutter; c.fillRect(x, y, 42, 34); c.fillStyle = wood; for (let i = 0; i < 6; i++) c.fillRect(x + i * 8, y, 2.5, 34); } });
    world(S, flat, { land: '#8f9a63', road: '#a39d8e', walk: '#d8c69a', wall: '#2f5a78', wallH: 0.75, line: '#f1e6c9', tile: 13, cap: 34, fronts: [['#e9dbb6', '#4a3a30', '#f6ecd0'], ['#c9a25a', '#3d3028', '#efdfb8'], ['#7f9aa0', '#26394a', '#e9dbb6'], ['#b9583e', '#3a2a26', '#efdfb8']].map(a => ({ map: wallTex(...a) })), pole: '#3d3028', lamp: '#f6ecd0', tree: 'cone', leaf: '#3f6349', trunk: '#4a3a30' });
    // The mountain never gets closer, as in the prints.
    const hill = (w, h, cols) => { const pts = Array.from({ length: 13 }, (_, i) => new THREE.Vector2(w * (0.07 + 0.93 * (i / 12) ** 1.7), h * (1 - i / 12))), g = new THREE.LatheGeometry(pts, 40), p = g.attributes.position, col = [], q = new THREE.Color(); for (let i = 0; i < p.count; i++) { const a = Math.atan2(p.getZ(i), p.getX(i)); q.set(p.getY(i) > h * (0.66 + 0.09 * Math.sin(a * 9) + 0.04 * Math.sin(a * 23)) ? cols[0] : cols[1]); col.push(q.r, q.g, q.b); } g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); return g; };
    S.follow = new THREE.Group(); const m = new THREE.Mesh(hill(420, 215, ['#f4ead2', '#50748c']), new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide })); m.position.set(330, -12, 640); S.follow.add(m); scene.add(S.follow);
    S.cars = roster(['low1', 'low3', 'low5', 'low1', 'low3']).map((n, i) => buildCar(n, (m, paint) => flat({ color: paint ? new THREE.Color(PAINT[i]).lerp(new THREE.Color('#a08a60'), 0.18) : m.color, map: m.map })));
    S.mat = flat; S.kit = { flame: '#e2703a', tail: 0.18, roll: 0.06 }; S.smoke = smokePool(scene, '#f4ead2', 0.9, 20); S.passes = [new OutputPass(), S.fx = post(PRINT, { t: { value: 0 } })];
  },

  clay(S) {
    const { scene } = S; scene.background = canvasTex(8, 256, (c, w, h) => { const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#7fa9b8'); g.addColorStop(0.6, '#d5e0d6'); c.fillStyle = g; c.fillRect(0, 0, w, h); }); scene.fog = new THREE.Fog('#d0dcd2', 110, 460);
    scene.add(new THREE.HemisphereLight('#fff6e6', '#8a7a68', 1.5)); S.sun = new THREE.DirectionalLight('#ffe6c0', 3); scene.add(S.sun);
    // Thumb prints: patches of curved ridges pressed in at random.
    const q = rng(31), prints = canvasTex(256, 256, c => { c.fillStyle = '#808080'; c.fillRect(0, 0, 256, 256); for (let i = 0; i < 34; i++) { const x = q() * 256, y = q() * 256, a = q() * 6, w = 14 + q() * 16; for (const [ox, oy] of [[0, 0], [256, 0], [-256, 0], [0, 256], [0, -256]]) { c.save(); c.translate(x + ox, y + oy); c.rotate(a); c.beginPath(); c.ellipse(0, 0, w, w * 1.4, 0, 0, 7); c.fillStyle = '#6c6c6c'; c.fill(); c.clip(); for (let k = 0; k < 16; k++) { c.strokeStyle = k % 2 ? '#8e8e8e' : '#5c5c5c'; c.lineWidth = 1.6; c.beginPath(); c.ellipse(0, w * 0.5, k * 2.6, k * 3.4, 0, 0, 7); c.stroke(); } c.restore(); } } }); prints.colorSpace = THREE.NoColorSpace;
    S.boil = { value: 0 };
    // lump moves the surface a little, and differently every few frames: the model was touched between two pictures.
    const clay = (o, lump = 0, rep = 1) => { const map = prints.clone(); map.repeat.set(rep, rep); const m = new THREE.MeshPhongMaterial({ shininess: 14, specular: '#3a342c', bumpMap: map, bumpScale: 1.6, ...o }); if (lump) { m.onBeforeCompile = s => { s.uniforms.boil = S.boil; s.vertexShader = 'uniform float boil;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      { vec3 b = position * 2.1 + boil * 1.7; transformed += ${lump.toFixed(3)} * vec3(sin(b.y * 1.3 + b.z), sin(b.x + b.z * 1.7), sin(b.x * 1.4 + b.y)); }`); }; m.customProgramCacheKey = () => 'clay' + lump; } return m; };
    const faint = canvasTex(256, 256, c => { c.fillStyle = '#808080'; c.fillRect(0, 0, 256, 256); c.globalAlpha = 0.3; c.drawImage(prints.image, 0, 0); }); faint.colorSpace = THREE.NoColorSpace;
    // Big flat areas take the prints as shading, which costs far less than relief.
    const pressed = (color, rep = 1) => { const map = faint.clone(); map.repeat.set(rep, rep); return new THREE.MeshLambertMaterial({ map, color: new THREE.Color(color).multiplyScalar(2) }); };
    const land = mesh(scene, terrain(26), pressed('#7a9a4e', 130)), road = mesh(scene, ribbon(-HW, HW, 0.06), pressed('#5d5a58')), w1 = mesh(scene, ribbon(-HW - 7, -HW - 0.4, 0.2), pressed('#d9b98a')), w2 = mesh(scene, ribbon(HW + 0.4, HW + 7, 0.2), pressed('#d9b98a')); [land, road, w1, w2].forEach(m => { m.receiveShadow = true; });
    for (const x of [-4, 0, 4]) mesh(scene, dashes(x, 0.2, 3.4, 7, 0.13), clay({ color: '#f0e6d0' }));
    for (const s of [-1, 1]) { const c = new THREE.CatmullRomCurve3(track.pts.filter((_, i) => i % 2 === 0).map((_, i) => { const p = track.place(i * 8, s * (HW + 0.5)); return new V(p.x, p.y + 0.36, p.z); }), true); c.arcLengthDivisions = track.n * 3; mesh(scene, new THREE.TubeGeometry(c, track.n, 0.42, 7, true), clay({ color: s > 0 ? '#c8452f' : '#e9dcc0' })); }
    const cols = ['#c8653f', '#e0b04a', '#5f8f9a', '#d9c7a4', '#a85a6a'], walls = cols.map(() => []), roofs = [], panes = [];
    for (const b of layout.buildings) { const h = Math.min(b.h, 34) * 0.8, m = bMat(b).multiply(mat4(0, 0, 0, Math.PI / 2)); walls[Math.floor(b.v * 5)].push(plain(new RoundedBoxGeometry(b.w, h, b.d, 2, 1.6).translate(0, h / 2, 0), m)); roofs.push(plain(new RoundedBoxGeometry(b.w * 1.08, 1.6, b.d * 1.08, 2, 0.75).translate(0, h, 0), m));
      const side = b.off > 0 ? 1 : -1, nx = Math.max(2, Math.round(b.w / 6)), ny = Math.max(1, Math.round(h / 6.5)); if (Math.abs(b.off) < 32) for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) panes.push(plain(new THREE.SphereGeometry(1, 8, 5).scale(1.15 + q() * 0.25, 1.4 + q() * 0.3, 0.3).translate((i + 0.5 - nx / 2) * b.w / nx, (j + 0.62) * h / ny, side * b.d / 2), m)); }
    [...walls.map((g, i) => [g, cols[i]]), [roofs, '#6a4636'], [panes, '#f2e3bd']].forEach(([g, color]) => { const o = mesh(scene, merge(g), clay({ color }, 0, 1)); o.castShadow = g !== panes; o.receiveShadow = true; });
    lampMeshes(scene, clay({ color: '#5a4a40' }), new THREE.MeshBasicMaterial({ color: '#fff0c0' }), false); plantTrees(S, 'ball', clay({ color: '#4f8a48' }, 0.07), clay({ color: '#7a5236' }));
    S.cars = roster(['low1', 'low3', 'low5', 'low1', 'low3']).map((n, i) => { const c = buildCar(n, (m, paint) => clay({ color: paint ? PAINT[i] : m.color, map: m.map, bumpScale: 0.8 }, 0.016)); c.traverse(o => { if (o.isMesh) o.castShadow = true; }); return c; });
    S.mat = o => clay(o, 0.02); S.kit = { flame: '#ffd070', tail: 0.2, roll: 0.09 }; S.smoke = smokePool(scene, '#f4ecdc', 0.9, 24); S.passes = [new OutputPass(), S.fx = post(MACRO)];
  },

  tape(S) {
    const { scene } = S, L = o => new THREE.MeshLambertMaterial(o), t = lib.tex; scene.background = canvasTex(8, 256, (c, w, h) => { const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#8fb0cf'); g.addColorStop(0.55, '#eef0ea'); c.fillStyle = g; c.fillRect(0, 0, w, h); }); scene.fog = new THREE.Fog('#dfe3de', 90, 520);
    scene.add(new THREE.HemisphereLight('#f2f6ff', '#8a8468', 2.3)); const sun = new THREE.DirectionalLight('#fff2d8', 2.4); sun.position.set(4, 6, -3); scene.add(sun);
    world(S, L, { land: '#7f8c4e', road: '#b9b6b0', roadMap: t.Asphalt031_Color, walk: '#d6d0c2', walkMap: t.Concrete034_Color, wall: '#a9adb0', wallH: 0.8, line: '#f4f2ea', tile: 20, fronts: ['Facade018A_Color', 'Facade020A_Color', 'Facade006_Color'].map(k => ({ map: t[k] })), pole: '#7a7d80', lamp: '#e8e8e0', tree: 'leafy', leaf: '#5c7a36', trunk: '#5a4632' });
    S.cars = roster(['low3', 'low1', 'low5', 'low3', 'low1']).map((n, i) => buildCar(n, (m, paint) => new THREE.MeshPhongMaterial({ color: paint ? PAINT[i] : m.color, map: m.map || null, shininess: 60, specular: '#888880' })));
    // Filmed through the windscreen: only the bonnet of your own car is in the picture.
    S.cars[0].userData.body.visible = false; const paint = new THREE.MeshPhongMaterial({ color: PAINT[0], shininess: 80, specular: '#99968c', envMap: lib.sky.qwantani_dusk_2, reflectivity: 0.16 }), dark = L({ color: '#1b1c1e' });
    for (const [w, h, d, x, y, z, m] of [[1.74, 0.34, 1.75, 0, 0.62, 1.4, paint], [0.62, 0.12, 1.5, 0, 0.79, 1.42, paint], [1.7, 0.12, 0.3, 0, 0.8, 0.58, dark]]) S.cars[0].add(new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 4, Math.min(h, 0.3) / 2.1).translate(x, y, z), m));
    S.mat = L; S.kit = { flame: '#ffb060', tail: 0.35 }; S.smoke = smokePool(scene, '#f0ece2', 0.45, 20); S.passes = [new OutputPass(), S.fx = post(TAPE, { t: { value: 0 } })]; S.size = [640, 480];
  },

  heat(S) {
    // Colour is temperature: engines and lamps white, asphalt still warm, trees and water cold.
    const { scene } = S, L = o => new THREE.MeshLambertMaterial(o), T = (a, b) => L({ color: a, emissive: b }); scene.background = new THREE.Color('#0a0a0a'); scene.fog = new THREE.Fog('#141414', 80, 420);
    scene.add(new THREE.HemisphereLight('#ffffff', '#909090', 1.6)); const sun = new THREE.DirectionalLight('#ffffff', 0.7); sun.position.set(-3, 5, 2); scene.add(sun);
    world(S, L, { land: '#3a3a3a', road: '#686868', roadMap: speckle('#ffffff', '#e4e4e4', 12, 64), walk: '#4a4a4a', wall: '#2c2c2c', line: '#8c8c8c', tile: 14, cap: 26, fronts: ['#4e4e4e', '#3c3c3c', '#5a5a5a'].map(c => ({ map: windowTex(c, '#b4b4b4', c) })), pole: '#6a6a6a', lamp: '#ffffff', tree: 'leafy', leaf: '#1d1d1d', trunk: '#444' });
    S.cars = roster(['low1', 'low3', 'low5', 'low1', 'low3']).map((n, i) => buildCar(n, (m, paint) => paint ? T('#b4b4b4', i ? '#3a3a3a' : '#6a6a6a') : /glass|window/i.test(m.name) ? T('#181818', '#000') : T('#dcdcdc', '#6a6a6a')));
    const box = canvasTex(64, 64, c => { c.strokeStyle = '#fff'; c.lineWidth = 3; for (const [x, y] of [[4, 4], [60, 4], [60, 60], [4, 60]]) { const a = x < 30 ? 14 : -14, b = y < 30 ? 14 : -14; c.beginPath(); c.moveTo(x + a, y); c.lineTo(x, y); c.lineTo(x, y + b); c.stroke(); } }), mark = new THREE.Sprite(new THREE.SpriteMaterial({ map: box, depthTest: false, transparent: true, fog: false })); mark.scale.setScalar(7.5); mark.position.y = 0.8; S.cars[0].add(mark);
    S.mat = o => o.color.getHexString() === '0c0d13' ? T('#000000', '#000') : T('#f4f4f4', '#707070'); S.kit = { flame: '#ffffff', tail: 0.5 }; S.smoke = smokePool(scene, '#ffffff', 0.35, 20); S.passes = [new OutputPass(), S.fx = post(HEAT, { t: { value: 0 } })];
  },

  iso(S) {
    const { scene } = S, L = o => new THREE.MeshLambertMaterial({ flatShading: true, ...o }); scene.background = new THREE.Color('#1f7a3a');
    scene.add(new THREE.HemisphereLight('#ffffff', '#808080', 1.6)); const sun = new THREE.DirectionalLight('#ffffff', 2.2); sun.position.set(-1, 5, -4); scene.add(sun);
    // Buildings are capped low: anything taller would hide the road from this angle.
    world(S, L, { land: '#2f9a4a', road: '#6a6a72', walk: '#d8cfae', wall: '#ffffff', wallMap: canvasTex(16, 4, c => { c.fillStyle = '#fff'; c.fillRect(0, 0, 16, 4); c.fillStyle = '#e02828'; c.fillRect(0, 0, 8, 4); }, true), wallH: 0.9, line: '#ffffff', tile: 9, cap: 7, fronts: ['#d86a4a', '#4a8ad8', '#e0b84a', '#b8b8c8'].map(c => ({ map: windowTex(c, '#203050', '#ffffff') })), pole: '#404048', lamp: '#fff6b0', tree: 'cone', leaf: '#187838', trunk: '#8a5a30' });
    S.cars = roster(['low4', 'low3', 'low5', 'low1', 'low3']).map((n, i) => { const c = buildCar(n, (m, paint) => L({ color: paint ? PAINT[i] : m.color, map: m.map })); c.userData.body.scale.setScalar(1.25); return c; });
    S.mat = L; S.kit = { flame: '#ffe060', tail: 0.3, roll: 0.05 }; S.smoke = smokePool(scene, '#ffffff', 0.8, 20); S.passes = [new OutputPass(), S.fx = post(NES)]; S.size = [400, 300]; S.far = 400;
  },
};
const levels = {};  // quality level each style settled on, remembered between races

export function createStyle(renderer, name) {
  const S = { name, scene: new THREE.Scene(), tone: [THREE.NoToneMapping, 1], wrap: m => m, far: 900 };
  BUILD[name](S);
  const cfg = CAMS[name], cam = S.camera = cfg.ortho ? new THREE.OrthographicCamera(-1, 1, 1, -1, 1, S.far) : new THREE.PerspectiveCamera(cfg.fov, 1, 0.3, S.far), scene = S.scene;
  startLine(scene, S.wrap); const gate = makeGate(scene), obstacles = obstacleKit(S), kits = S.cars.map(c => carKit(scene, c, S.wrap, S.kit));
  if (S.sun) { S.sun.castShadow = true; const c = S.sun.shadow.camera; c.left = c.bottom = -70; c.right = c.top = 70; c.far = 260; S.sun.shadow.mapSize.set(2048, 2048); S.sun.shadow.bias = -0.0006; S.sun.shadow.normalBias = 0.3; scene.add(S.sun.target); }
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: S.size ? 0 : 4 });
  if (name === 'ps1' || name === 'iso') target.texture.minFilter = target.texture.magFilter = THREE.NearestFilter;
  const comp = new EffectComposer(renderer, target); comp.setPixelRatio(1); comp.addPass(new RenderPass(scene, cam)); S.comp = comp; S.passes.forEach(p => comp.addPass(p));
  let culled = null, yaw = null, fov = cfg.fov, roll = 0, W = 0, H = 0;
  // Quality levels: multisampling goes first, then resolution.
  S.level = 0; const LEVELS = [[4, 1], [0, 1], [0, 0.8], [0, 0.65], [0, 0.5]]; let full = [1, 1];
  S.lower = () => { if (S.size || S.level >= LEVELS.length - 1) return false; levels[name] = ++S.level; for (const t of [comp.renderTarget1, comp.renderTarget2]) { t.samples = LEVELS[S.level][0]; t.dispose(); } S.resize(...full); return true; };

  S.resize = (w, h) => {
    full = [w, h]; [W, H] = S.size || full.map(v => Math.round(v * LEVELS[S.level][1])); renderer.setSize(W, H, false); comp.setSize(W, H); if (cfg.ortho) { const v = cfg.ortho / 2, u = v * w / h; Object.assign(cam, { left: -u, right: u, top: v, bottom: -v }); } cam.aspect = w / h; cam.updateProjectionMatrix(); if (S.fx) S.fx.uniforms.res.value.set(W, H);
    renderer.toneMapping = S.tone[0]; renderer.toneMappingExposure = S.tone[1];
  };
  S.known = name in levels; for (let n = levels[name] || 0; n > 0; n--) S.lower();
  S.enter = () => { yaw = null; };
  S.dispose = () => {
    const kill = m => { for (const k of ['map', 'emissiveMap', 'normalMap', 'roughnessMap']) m[k]?.dispose(); m.dispose(); };
    scene.traverse(o => { o.geometry?.dispose(); if (o.material) [o.material].flat().forEach(kill); if (o.isInstancedMesh) o.dispose(); });
    if (scene.background?.isTexture) scene.background.dispose(); S.sun?.shadow.dispose(); S.passes.forEach(p => p.dispose()); comp.dispose();
  };
  S.render = (race, dt, t, shake) => {
    const p = race.player, me = track.place(p.d, p.x), dir = me.th - p.phi * 0.8 - p.psi * 0.2;
    yaw = yaw === null ? dir : yaw + wrapPi(dir - yaw) * ease(dt, cfg.lag);
    if (S.culls && (culled === null || Math.abs(culled - p.d) > 25)) { culled = p.d; S.culls.forEach(f => f(me.x, me.z)); }
    race.cars.forEach((c, i) => kits[i](c, dt, t, p)); gate(race); obstacles(race, p); S.smoke(p, dt);
    const fx = Math.sin(yaw), fz = Math.cos(yaw), k = clamp(p.v / 84, 0, 1.2);
    fov += (cfg.fov + cfg.kick * k * k * 0.7 + (p.boosting ? cfg.kick * 0.4 : 0) - fov) * ease(dt, 4); cam.fov = fov; cam.updateProjectionMatrix();
    if (cfg.ortho) {
      const a = yaw, tx = me.x + Math.sin(a) * p.v * 0.13, tz = me.z + Math.cos(a) * p.v * 0.13, q = shake * 0.6, j = n => Math.sin(t * 43 + n * 2.1) * 0.5;
      cam.position.set(tx - 90 + j(1) * q, me.y + 105, tz - 90 + j(2) * q); cam.lookAt(tx, me.y, tz); comp.render(dt); return;
    }
    const cx = me.x - fx * cfg.dist, cz = me.z - fz * cfg.dist, j = n => (Math.sin(t * 37 + n * 2.1) + Math.sin(t * 61 + n * 4.7)) * 0.25 * shake;
    cam.position.set(cx + j(1), Math.max(me.y + cfg.up, height(cx, cz) + cfg.up * 0.8) + j(2), cz + j(3));
    const a = cfg.ahead ?? (name === 'lowpoly' ? 7 : 5); cam.lookAt(me.x + fx * a, me.y + cfg.look, me.z + fz * a);
    roll += ((cfg.roll || 0.02) * p.steer * k - roll) * ease(dt, 5); cam.rotateZ(-roll);
    if (S.sun) { S.sun.position.set(me.x + 45, me.y + 90, me.z - 50); S.sun.target.position.set(me.x + fx * 25, me.y, me.z + fz * 25); }
    if (S.headlight) {
      const h = me.th - p.psi, hx = Math.sin(h), hz = Math.cos(h); S.headlight.position.set(me.x + hx * 1.8, me.y + 1, me.z + hz * 1.8); S.headlight.target.position.set(me.x + hx * 25, me.y - 0.5, me.z + hz * 25);
      const near = Math.floor((((p.d % track.len) + track.len) % track.len - 20) / 36);
      S.lampLights.forEach((l, i) => { const q = layout.lamps[clamp(near + 1 + i, 0, layout.lamps.length - 1)], c = track.place(q.s, q.off - q.side * 2.8); l.position.set(c.x, c.y + 7.6, c.z); });
      const a = S.rain.geometry.attributes.position, sx = fx * p.v * 0.02, sz = fz * p.v * 0.02;
      S.drops.forEach((d, i) => { d[1] -= dt * 26; if (d[1] < -1) d[1] += 14; a.setXYZ(i * 2, me.x + d[0], me.y + d[1], me.z + d[2]); a.setXYZ(i * 2 + 1, me.x + d[0] - sx * 0.4, me.y + d[1] + 0.55, me.z + d[2] - sz * 0.4); }); a.needsUpdate = true;
    }
    S.follow?.position.set(me.x, 0, me.z); if (S.boil) S.boil.value = Math.floor(t * 7) % 5;
    if (S.fx) S.fx.uniforms.k.value = p.boosting ? 1.8 : k * k * 0.45;
    if (S.fx?.uniforms.t) S.fx.uniforms.t.value = Math.floor(t * 8) * 7.3;
    if (S.after) S.after.uniforms.damp.value = p.boosting ? 0.75 : 0.35;
    comp.render(dt);
  };
  return S;
}

// Renders a 3D model to a small canvas: this is where every 2D sprite in the game comes from.
export function makeBaker(renderer) {
  const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 400);
  scene.add(new THREE.HemisphereLight('#ffffff', '#8080a0', 2.4)); const sun = new THREE.DirectionalLight('#ffffff', 2.6); sun.position.set(-3, 6, -4); scene.add(sun);
  return (obj, { w, h, metres, yaw = 0, pitch = 0.2, top = false, levels = 0, outline = null, drop = 0.02 * metres, tint = [1, 1, 1] }) => {
    renderer.toneMapping = THREE.NoToneMapping; renderer.setSize(w, h, false); renderer.setClearColor(0, 0); scene.add(obj);
    const half = metres / 2, tall = metres * h / w; obj.rotation.y = yaw;
    Object.assign(cam, { left: -half, right: half, top: top ? tall / 2 : tall - drop, bottom: top ? -tall / 2 : -drop }); cam.updateProjectionMatrix();
    if (top) { cam.up.set(0, 0, 1); cam.position.set(0, 200, 0); } else { cam.up.set(0, 1, 0); cam.position.set(0, Math.sin(pitch) * 150, -Math.cos(pitch) * 150); }
    cam.lookAt(0, 0, 0); renderer.setRenderTarget(null); renderer.render(scene, cam); scene.remove(obj);
    const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(renderer.domElement, 0, 0);
    const im = x.getImageData(0, 0, w, h), d = im.data, solid = i => d[i + 3] > 110, q = 255 / (levels - 1);
    const edge = []; for (let i = 0; i < d.length; i += 4) { if (levels && solid(i)) for (let j = 0; j < 3; j++) d[i + j] = Math.round(d[i + j] * tint[j] / q) * q; const X = i / 4 % w; if (outline && !solid(i) && ((X > 0 && solid(i - 4)) || (X < w - 1 && solid(i + 4)) || (i >= w * 4 && solid(i - w * 4)) || (i + w * 4 < d.length && solid(i + w * 4)))) edge.push(i); }
    for (let i = 3; i < d.length; i += 4) d[i] = d[i] > 110 ? 255 : 0;
    for (const i of edge) { [d[i], d[i + 1], d[i + 2]] = outline; d[i + 3] = 255; }
    x.putImageData(im, 0, 0); return c;
  };
}

// The menu: the chosen car in a daylight studio, with stripes in its own paint running under it and up the back wall.
export function createShowroom(renderer) {
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, 1, 0.1, 120), WALL = '#b7c7cb'; scene.background = new THREE.Color(WALL); scene.environment = lib.sky.qwantani_dusk_2; scene.environmentIntensity = 0.4;
  const key = new THREE.DirectionalLight('#fff6e8', 1.7); key.position.set(4, 9, 6); scene.add(new THREE.HemisphereLight('#ffffff', '#8d9ea6', 1), key);
  const stripe = (x0, x1, color) => {  // along the floor, round a curve, up the wall
    const path = [[3.4, 0], [-7, 0]]; for (let i = 1; i <= 16; i++) { const a = i / 16 * Math.PI / 2; path.push([-7 - Math.sin(a) * 5, 5 - Math.cos(a) * 5]); } path.push([-12, 40]);
    const pos = path.flatMap(([z, y]) => [x0, y, z, x1, y, z]), idx = path.slice(1).flatMap((_, i) => [i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2]);
    return mesh(stripes, geo(pos, path.flatMap(() => [0, 0, 1, 1]), idx), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, toneMapped: false }));
  };
  const stripes = new THREE.Group(); scene.add(stripes); stripes.rotation.y = -0.5; stripe(-1.75, -1.2, '#14263c'); const broad = stripe(-0.95, 1.75, '#fff');
  const shade = mesh(scene, new THREE.PlaneGeometry(3.4, 6.2).rotateX(-Math.PI / 2).translate(0, 0.012, 0), new THREE.MeshBasicMaterial({ map: glow, color: '#0a1420', transparent: true, opacity: 0.9, depthWrite: false }));
  // Drawn through a multisampled target, for clean edges.
  const comp = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 })); comp.setPixelRatio(1); comp.addPass(new RenderPass(scene, cam)); comp.addPass(new OutputPass());
  let shown = '', car = null, angle = 0.75;
  return {
    resize(w, h, panel) { renderer.setSize(w, h, false); comp.setSize(w, h); cam.aspect = w / h; const wide = w > h; cam.setViewOffset(w, h, wide ? -w * (panel ? 0.22 : 0.1) : 0, wide ? h * 0.01 : h * (panel ? -0.12 : 0.04), w, h); cam.position.set(0, 2.7, wide ? 11 : 17); cam.lookAt(0, 0.75, 0); cam.updateProjectionMatrix(); },
    render(dt) {
      const id = garage.car + PAINT[0];
      if (id !== shown) {
        if (car) { scene.remove(car); car.traverse(o => o.material?.dispose()); } shown = id; broad.material.color.set(PAINT[0]);
        car = buildCar(CARS[garage.car].hi, (m, paint) => { m = m.clone(); m.transmission = 0; if (/glass|window/i.test(m.name)) { m.color.set('#0b1018'); m.transparent = false; m.metalness = 0.6; m.roughness = 0.08; } return paint ? new THREE.MeshPhysicalMaterial({ color: PAINT[0], map: m.map, metalness: 0.2, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.04 }) : m; }, true); scene.add(car);
      }
      car.rotation.y = shade.rotation.y = angle += dt * 0.22; renderer.toneMapping = THREE.NoToneMapping; renderer.toneMappingExposure = 1; comp.render(dt);
    },
  };
}
