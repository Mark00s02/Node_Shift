// The race itself. No rendering in here: every visual style draws this same state.
import { CatmullRomCurve3, Vector3 } from 'three';
import { MAPS } from './maps.js';
import { KINDS, SCENES } from './obstacles.js';

export const HW = 8, LAPS = 3, STEP = 4, CARS = 6, NODES = 4;
const SCALE = 1.35;
let hills = 1;

export const height = (x, z) => hills * (8 * Math.sin(x / 200) * Math.cos(z / 240) + 4 * Math.sin((x + z) / 150));
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// Share of the remaining distance to cover this frame. Looks the same at any frame rate.
export const ease = (dt, rate) => 1 - Math.exp(-dt * rate);
export const mod = (a, n) => ((a % n) + n) % n;
export const wrapPi = a => mod(a + Math.PI, 2 * Math.PI) - Math.PI;
export function rng(seed) { return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646; }

function buildTrack(points) {
  const c = new CatmullRomCurve3(points.map(([x, z]) => new Vector3(x * SCALE, 0, z * SCALE)), true);
  c.arcLengthDivisions = 4000;
  const n = Math.round(c.getLength() / STEP), pts = c.getSpacedPoints(n).slice(0, n);
  const len = n * STEP;
  const th = pts.map((p, i) => { const a = pts[mod(i - 1, n)], b = pts[(i + 1) % n]; return Math.atan2(b.x - a.x, b.z - a.z); });
  // Curvature, positive = left-hand bend, averaged over 10 samples so steering never twitches.
  const k = th.map((_, i) => wrapPi(th[(i + 5) % n] - th[mod(i - 5, n)]) / (10 * STEP));
  const at = s => {
    const f = mod(s, len) / STEP, i = Math.floor(f) % n, j = (i + 1) % n, t = f - Math.floor(f);
    const x = pts[i].x + (pts[j].x - pts[i].x) * t, z = pts[i].z + (pts[j].z - pts[i].z) * t;
    return { x, z, th: th[i] + wrapPi(th[j] - th[i]) * t, k: k[i] + (k[j] - k[i]) * t };
  };
  // World position of a point `off` metres right of the centre line.
  const place = (s, off = 0) => {
    const p = at(s), x = p.x - Math.cos(p.th) * off, z = p.z + Math.sin(p.th) * off;
    return { x, y: height(x, z), z, th: p.th, k: p.k };
  };
  const distance = (x, z) => { let d = 1e9; for (const p of pts) d = Math.min(d, Math.hypot(p.x - x, p.z - z)); return d; };
  const xs = pts.map(p => p.x), zs = pts.map(p => p.z);
  const bounds = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
  return { n, len, pts, at, place, distance, bounds };
}

// Scenery shared by all styles, so the city stays recognisable across a shift.
function buildLayout(map, seed) {
  const r = rng(seed), out = { buildings: [], trees: [], lamps: [] };
  const park = s => { const f = mod(s, track.len) / track.len; return map.parks.some(([a, b]) => f > a && f < b); };
  for (const side of [-1, 1]) for (const row of [0, 1]) {
    for (let s = 10; s < track.len - 10;) {
      const w = 16 + r() * 16, d = 14 + r() * 10, c = s + w / 2;
      const off = side * (HW + 9 + d / 2 + row * 32), p = track.place(c, off);
      const h = row ? 40 + r() * 85 : 12 + r() ** 2 * 50, v = r();
      if (!park(c) && track.distance(p.x, p.z) > HW + 4 + Math.hypot(w, d) / 2 - 4)
        out.buildings.push({ s: c, off, x: p.x, y: p.y, z: p.z, th: p.th, w, d, h, v });
      s += w + (2 + r() * (row ? 25 : 7)) / map.city;
    }
  }
  for (let s = 0; s < track.len; s += 9) for (const side of [-1, 1]) {
    if (!park(s) && r() > map.trees) continue;
    const off = side * (HW + 4 + r() * (park(s) ? 38 : 1)), p = track.place(s, off);
    if (track.distance(p.x, p.z) > HW + 3) out.trees.push({ s, off, x: p.x, y: p.y, z: p.z, size: 0.7 + r() * 0.7, v: r() });
  }
  for (let s = 20, side = 1; s < track.len - 20; s += 36, side = -side) {
    const off = side * (HW + 1.8), p = track.place(s, off);
    out.lamps.push({ s, off, side, x: p.x, y: p.y, z: p.z, th: p.th });
  }
  return out;
}

// The circuit being raced. Importers see the new values as soon as setMap runs.
export let track, layout, map;
export function setMap(i) { map = MAPS[i]; hills = map.hills; track = buildTrack(map.points); layout = buildLayout(map, 77 + i); }
setMap(0);

// Scenes stand well apart, on straight enough road, and never near the start line or a node.
function placeObstacles(nodes) {
  const out = [], bag = []; let s = 230;
  while (s < track.len - 160) {
    if (!bag.length) bag.push(...Object.keys(SCENES).map(k => [Math.random(), k]).sort((a, b) => a[0] - b[0]).map(a => a[1]));
    const scene = SCENES[bag[0]], span = scene.at(-1)[1]; let ok = s + span < track.len - 120;
    for (const n of nodes) { const g = mod(n - s, track.len); if (g < span + 90 || g > track.len - 90) ok = false; }
    for (let m = -20; m <= span; m += 10) if (Math.abs(track.at(s + m).k) > 0.012) ok = false;
    if (!ok) { s += 25; bag.push(bag.shift()); continue; }
    const side = Math.random() < 0.5 ? -1 : 1; bag.shift();
    for (const [kind, ds, x] of [['sign', -110, HW + 1.6], ...scene]) { const home = { s: s + ds, x: x * side, y: 0, tilt: 0, roll: 0, hit: false, moving: false }; out.push({ kind, turn: kind === 'crate' ? Math.random() * 1.5 : (Math.random() - 0.5) * 0.12, home, ...home }); }
    s += span + 230 + Math.random() * 190;
  }
  return out;
}
export const resetObstacles = r => r.obstacles.forEach(o => Object.assign(o, o.home));
// Metres from a car to an obstacle ahead of it. Slightly negative just after passing it.
export const reachOf = (o, d) => mod(o.s - d + 60, track.len) - 60;

// A hit obstacle flies ahead of the car and comes down behind the rail, so the wreckage never blocks the road.
export function knock(o, c) {
  const up = 4.5 + Math.random() * 3, air = up / 4.9, side = Math.sign(o.x - c.x) || 1;
  Object.assign(o, { hit: true, moving: true, vy: up, vs: c.v * (0.5 + Math.random() * 0.3), vx: (side * (HW + 2.2 + Math.random() * 3) - o.x) / air, spin: (Math.random() < 0.5 ? -1 : 1) * (4 + Math.random() * 7) });
}
function fly(o, dt) {
  o.s = mod(o.s + o.vs * dt, track.len); o.x += o.vx * dt; o.y += o.vy * dt; o.vy -= 9.8 * dt; o.tilt += o.spin * dt; o.roll += o.spin * 0.4 * dt; if (o.y > 0) return;
  o.y = 0; o.vs *= 0.35; o.vx *= 0.15; o.spin *= 0.4; o.vy *= -0.35; if (o.vy > 0.8) return;
  o.moving = false; o.tilt = Math.PI / 2 * Math.round(o.tilt / Math.PI * 2); o.roll = 0;
}
function stepObstacles(race, dt, hit) {
  for (const [i, o] of race.obstacles.entries()) {
    if (o.moving) fly(o, dt); if (o.hit || o.kind === 'sign') continue; const K = KINDS[o.kind];
    for (const c of race.cars) {
      if (c.remote) continue; // its own machine tells us
      if (Math.abs(reachOf(o, c.d)) > K.l + 2.1 || Math.abs(o.x - c.x) > K.r + 0.9) continue;
      if (o.kind === 'oil') { if (c.v < 12) continue; if (c.slick <= 0) { c.spin = Math.sign(c.psi + c.steer * 0.2) || 1; if (c === race.player) hit(3, 'oil'); } c.slick = 0.7; continue; }
      knock(o, c); c.v *= K.keep; if (race.online) race.out.push([i, c.g]); if (c === race.player) hit(K.thump, o.kind); break;
    }
  }
}
// The free line closest to where a driver wants to be.
export function freeLine(race, c, want) {
  const look = 30 + c.v * 1.4, near = race.obstacles.filter(o => !o.hit && o.kind !== 'sign' && Math.abs(reachOf(o, c.d) - look / 2) < look / 2 + 3); if (!near.length) return want;
  let best = want, low = Infinity;
  for (const x of [want, -6.4, -4.8, -3.2, -1.6, 0, 1.6, 3.2, 4.8, 6.4]) { let cost = Math.abs(x - want) * 0.3 + Math.abs(x - c.x) * 0.6; for (const o of near) if (Math.abs(x - o.x) < KINDS[o.kind].r + 1.5) cost += 12 + 90 * (1 - Math.max(0, reachOf(o, c.d)) / look); if (cost < low) { low = cost; best = x; } }
  return best;
}

const STOCK = { top: 1, accel: 1, turn: 1, nitro: 1 };
// order: the starting style plus one per node. spec: the player's car.
// online: { places, humans, host } with the grid place of every car, yours first, and which of the cars people drive.
export function newRace(order, spec = STOCK, online = null) {
  const spot = i => online ? online.places[i] : i ? i - 1 : CARS - 1, cars = Array.from({ length: online ? online.places.length : CARS }, (_, i) => ({
    id: i, g: spot(i), remote: !!online && i > 0 && (!online.host || online.humans[i]), net: null, d: -8 - spot(i) * 9, x: spot(i) % 2 ? 3.2 : -3.2, v: 0,
    psi: 0, phi: 0, steer: 0, nitro: 0.5, boosting: false, drifting: false, braking: false,
    slick: 0, spin: 1, lane: spot(i) % 2 ? 3.2 : -3.2, skill: 0.91 + i * 0.014, finish: 0,
  }));
  // Four nodes per race, one somewhere in each quarter, so they never bunch up or land on the start line.
  const total = LAPS * track.len, nodes = Array.from({ length: NODES }, (_, i) => total * (0.06 + 0.225 * (i + Math.random() * 0.7)));
  return { cars, obstacles: placeObstacles(nodes), player: cars[0], time: 0, count: 3.5, order, spec, nodes, shifts: 0, nextNode: 0, done: false, online: !!online, host: !!online?.host, humans: online?.humans, out: [], told: 0, shiftTo: 0 };
}
export const modeOf = r => r.order[r.shifts];
export const nextModeOf = r => r.order[r.shifts + 1];
// Metres to the next node, or Infinity after the last one.
export const nodeGap = r => (r.done || r.nextNode >= NODES ? Infinity : r.nodes[r.nextNode] - r.player.d);
// Race distance of the next node once it is close enough to draw. A node on a later lap must stay hidden.
export const gateAt = r => (nodeGap(r) < 800 ? r.nodes[r.nextNode] : null);
export const standings = r => [...r.cars].sort((a, b) => (a.finish || 1e9) - (b.finish || 1e9) || b.d - a.d);

const VMAX = 84, LAT = 40;

function stepPlayer(c, input, dt, hd, hit, spec) {
  const { k } = track.at(c.d);
  c.slick = Math.max(0, c.slick - dt); const grip = c.slick > 0 ? 0.12 : 1; if (c.slick > 0) c.psi += c.spin * 1.5 * dt;
  c.steer += (input.steer - c.steer) * Math.min(1, dt * 9);
  c.boosting = input.nitro && c.nitro > 0 && input.gas > 0;
  c.nitro = clamp(c.nitro + (c.boosting ? -0.28 / spec.nitro : 0.035) * dt, 0, 1);
  c.braking = input.brake > 0;
  c.drifting = input.drift && c.v > 18 && Math.abs(c.psi - c.phi) + Math.abs(c.steer) > 0.25;
  if (c.drifting) c.nitro = Math.min(1, c.nitro + 0.09 * dt);

  const top = VMAX * spec.top * (c.boosting ? 1.2 : 1);
  let a = input.gas * spec.accel * (c.boosting ? 34 : 21) * (1 - c.v / top) - (1 - input.gas) * 5;
  if (c.v > top) a = -8;
  if (input.brake) a = -34 * input.brake;
  if (c.drifting) a -= 7;
  c.v = Math.max(0, c.v + a * dt);

  const ds = c.v * Math.cos(c.phi) / (1 + c.x * k) * dt;
  const yaw = c.steer * Math.min(1.5, c.v / 9, LAT * spec.turn / Math.max(c.v, 1)) * (c.drifting ? 1.7 : 1);
  const bend = k * ds * (1 - hd.assist);        // how much of the corner the player must steer himself
  c.psi += yaw * dt + bend;
  c.phi += bend + (c.psi - c.phi) * Math.min(1, dt * (c.drifting ? 1.8 : hd.grip) * grip);
  const settle = Math.exp(-dt * (1 + hd.assist * 5) * (1 - Math.min(1, Math.abs(c.steer) * 0.8)));
  c.psi *= settle; c.phi *= settle;
  c.psi = clamp(c.psi, -1.1, 1.1); c.phi = clamp(c.phi, -0.8, 0.8);
  c.d += ds;
  c.x += (c.v * Math.sin(c.phi) + k * c.v * c.v * 0.12 * hd.assist) * dt;  // assisted styles drift wide like OutRun

  const lim = HW - 1.1;
  if (Math.abs(c.x) > lim) {
    const side = Math.sign(c.x), into = Math.max(0, side * Math.sin(c.phi));
    c.x = side * lim;
    if (into > 0.06) hit(into * c.v);
    c.v *= Math.max(0.35, 1 - into * 0.9) * Math.exp(-dt * 0.5);
    if (side * c.phi > 0) c.phi = -side * 0.03;
    if (side * c.psi > 0) c.psi *= 0.3;
  }
}

function stepRival(c, race, dt) {
  const ahead = Math.max(...[10, 35, 65].map(m => Math.abs(track.at(c.d + m).k)));
  const gap = c.d - (race.online ? Math.max(...race.cars.filter((_, i) => race.humans[i]).map(h => h.d)) : race.player.d);
  const band = clamp(1 - gap / 1200, 0.86, 1.1);  // rubber band keeps the pack around the player
  const want = Math.min(VMAX * c.skill, Math.sqrt(LAT * 0.94 / Math.max(ahead, 1e-4))) * band;
  c.v += clamp(want - c.v, -30 * dt, 17 * (1.15 - c.v / VMAX) * dt);
  for (const o of race.cars) {
    const g = o.d - c.d;
    if (o !== c && g > 0 && g < 22 && Math.abs(o.x - c.x) < 2.6 && o.v < c.v + 2) c.lane = o.x > 0 ? o.x - 4 : o.x + 4;
  }
  if (Math.random() < dt * 0.12) c.lane = (Math.random() * 2 - 1) * (HW - 2.5);
  c.lane = clamp(c.lane, -HW + 2, HW - 2);
  const line = freeLine(race, c, c.lane), dodge = line !== c.lane, vx = clamp((line - c.x) * (dodge ? 1.8 : 0.9), dodge ? -8 : -5, dodge ? 8 : 5); c.slick = Math.max(0, c.slick - dt);
  c.x += vx * dt * Math.min(1, c.v / 15);
  c.psi = c.phi = Math.atan2(vx, Math.max(c.v, 12));
  c.d += c.v / (1 + c.x * track.at(c.d).k) * dt;
}

// Another player's car: carries on as last seen and glides toward each new report.
function stepRemote(c, dt) {
  const n = c.net; if (!n) return; n.d += n.v * Math.cos(n.phi) / (1 + n.x * track.at(n.d).k) * dt; const k = ease(dt, 9), far = Math.abs(n.d - c.d) > 40;
  c.d = far ? n.d : c.d + n.v * Math.cos(n.phi) * dt + (n.d - c.d - n.v * Math.cos(n.phi) * dt) * k; for (const q of ['x', 'v', 'psi', 'phi', 'steer']) c[q] += (n[q] - c[q]) * (far ? 1 : k);
}

// Advances the race and returns what happened: 'go' | 'node' | 'lap' | 'finish' | {hit}.
export function stepRace(race, input, dt, hd) {
  const ev = [];
  if (race.count > 0) { race.count -= dt; if (race.count <= 0) ev.push('go'); else return ev; }
  race.time += dt;
  const p = race.player, lap0 = Math.floor(p.d / track.len), T = dt * hd.pace;
  for (const c of race.cars) c === p ? stepPlayer(c, input, T, hd, power => ev.push({ hit: power }), race.spec) : c.remote ? stepRemote(c, T) : stepRival(c, race, T);

  stepObstacles(race, T, (power, what) => ev.push({ hit: power, what }));

  for (let i = 0; i < race.cars.length; i++) for (let j = i + 1; j < race.cars.length; j++) {
    const a = race.cars[i], b = race.cars[j], dd = b.d - a.d, dx = b.x - a.x;
    if (Math.abs(dd) > 4.4 || Math.abs(dx) > 2) continue;
    if (2 - Math.abs(dx) < (4.4 - Math.abs(dd)) * 0.8) {          // side swipe
      const push = (2 - Math.abs(dx)) / 2 * (dx < 0 ? -1 : 1);
      if (!a.remote) a.x = clamp(a.x - push, -HW + 1.1, HW - 1.1); if (!b.remote) b.x = clamp(b.x + push, -HW + 1.1, HW - 1.1);
    } else {                                                       // nose to tail
      const [f, r] = dd > 0 ? [b, a] : [a, b], over = (4.4 - Math.abs(dd)) / 2;
      if (!f.remote) f.d += over; if (!r.remote) r.d -= over;
      if (r.v > f.v) { if (a === p) ev.push({ hit: r.v - f.v }); const v = r.v, w = f.v; if (!r.remote) r.v = w * 0.94; if (!f.remote) f.v = w * 0.4 + v * 0.6; }
    }
  }

  for (const c of race.cars) if (!c.remote && !c.finish && c.d >= LAPS * track.len) { c.finish = race.time; if (c === p) { race.done = true; ev.push('finish'); } }
  // Online the whole field changes style together, when the first car reaches the node: the host decides, the others follow.
  if (race.online ? (race.host ? race.shifts < NODES && race.cars.some(c => c.d >= race.nodes[race.nextNode]) : race.shifts < race.shiftTo) : nodeGap(race) <= 0) { race.nextNode++; race.shifts++; ev.push('node'); }
  if (!race.done && Math.floor(p.d / track.len) > Math.max(lap0, 0)) ev.push('lap');
  return ev;
}

// Drives the player's car on the menu, after the finish and in the test.
export function autopilot(race) {
  const c = race.player, k = Math.max(...[15, 45, 80].map(m => Math.abs(track.at(c.d + m).k)));
  const vmax = Math.sqrt(LAT * 0.9 / Math.max(k, 1e-4)), here = track.at(c.d + c.v * 0.12).k;
  const line = freeLine(race, c, 0), steer = clamp((line - c.x) * (line ? 0.09 : 0.05) - c.psi * 3 - here * c.v / Math.min(1.5, LAT / Math.max(c.v, 1)), -1, 1);
  return { steer, gas: c.v < vmax ? 1 : 0, brake: c.v > vmax + 4 ? 1 : 0, nitro: k < 0.002 && c.nitro > 0.4, drift: false };
}
