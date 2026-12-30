// node test.js : runs whole races headless and checks the rules that would ruin the game if wrong.
import assert from 'node:assert';
import { track, layout, setMap, newRace, stepRace, autopilot, modeOf, nextModeOf, gateAt, nodeGap, standings, reachOf, resetObstacles, HW, LAPS, NODES } from './sim.js';
import { MODES } from './modes.js';
import { MAPS } from './maps.js';
import { KINDS } from './obstacles.js';
import { CARS, PAINT, choose } from './cars.js';

const all = Object.keys(MODES);
for (const [i, m] of MAPS.entries()) {
  setMap(i);
  const minR = 1 / Math.max(...track.pts.map((_, j) => Math.abs(track.at(j * 4).k)));
  assert(minR > 45, `${m.name}: corner too tight`);
  for (const o of [...layout.trees, ...layout.lamps, ...layout.buildings]) assert(track.distance(o.x, o.z) > HW + 1, `${m.name}: scenery on the road`);

  // Three races per circuit, together covering every style and every car.
  for (let g = 0; g < 3; g++) {
    const order = Array.from({ length: NODES + 1 }, (_, j) => all[((i * 3 + g) * 5 + j) % all.length]), spec = CARS[(i + g) % CARS.length];
    const race = newRace(order, spec); let t = 0, shifts = 0, laps = 0;
    assert.equal(race.nodes.length, 4);
    race.nodes.forEach((n, j) => assert(n > 200 && n < LAPS * track.len - 200 && (!j || n - race.nodes[j - 1] > 600), 'nodes bunched up'));
    const solid = race.obstacles.filter(o => !['sign', 'oil'].includes(o.kind)); let hits = 0; assert(solid.length > 15, 'hardly any obstacles');
    // Wherever you are there is a gap a car fits through, with room to spare.
    for (const o of solid) { const row = solid.filter(b => Math.abs(b.s - o.s) < 5).map(b => [b.x - KINDS[b.kind].r, b.x + KINDS[b.kind].r]).sort((a, b) => a[0] - b[0]); let gap = 0, edge = -HW; for (const [a, b] of [...row, [HW, HW]]) { gap = Math.max(gap, a - edge); edge = Math.max(edge, b); } assert(gap > 5, `${m.name}: road blocked`); }
    for (const o of race.obstacles) for (const n of race.nodes) if (o.kind !== 'sign') assert(Math.abs(reachOf(o, n)) > 50, 'obstacle on a node');
    while (!race.done && t < 600) {
      const p = race.player, d = p.d, v = p.v, next = nextModeOf(race);
      if (gateAt(race) !== null) assert(gateAt(race) - p.d < 800, 'a gate from a later lap is showing');
      const ev = stepRace(race, autopilot(race), 1 / 60, MODES[modeOf(race)]);
      if (ev.includes('node')) { shifts++; assert.equal(modeOf(race), next, 'gate label lied'); assert(p.d - d < 3 && (ev.some(e => e.hit) || Math.abs(p.v - v) < 5), 'shift must not move the car'); }
      if (ev.includes('lap')) laps++; hits += ev.filter(e => e.what && e.what !== 'oil').length;
      for (const c of race.cars) assert(Number.isFinite(c.d + c.x + c.v + c.psi) && Math.abs(c.x) <= HW, 'car left the road');
      t += 1 / 60;
    }
    assert(race.done, 'autopilot never finished'); assert.equal(shifts, 4); assert.equal(laps, LAPS - 1); assert.equal(nodeGap(race), Infinity);
    const down = race.obstacles.filter(o => o.hit); for (const o of down) assert(o.moving || Math.abs(o.x) > HW, 'wreckage left on the road'); assert(hits < 40, 'autopilot drives into everything');
    resetObstacles(race); assert(race.obstacles.every(o => !o.hit && o.y === 0 && o.x === o.home.x));
    console.log(`${m.name.padEnd(17)} ${spec.name.padEnd(12)} ${race.time.toFixed(0)} s, place ${standings(race).indexOf(race.player) + 1}, hit ${hits}, all ${down.length}/${solid.length}, gaps ${race.cars.slice(1).map(c => Math.round(c.d - race.player.d))}`);
  }
}
// Steering right must move the car right, in every style.
setMap(0);
for (const m of all) {
  const r = newRace(all); r.count = 0; r.player.d = 30; r.player.v = 40; const x = r.player.x;
  for (let i = 0; i < 40; i++) stepRace(r, { steer: 1, gas: 1, brake: 0 }, 1 / 60, MODES[m]);
  assert(r.player.x > x + 0.5, `${m}: steering right failed`);
}
// Oil must slide the car without breaking it, even at walking pace.
for (const v of [3, 60]) { const r = newRace(all), oil = r.obstacles.find(o => o.kind === 'oil') ?? Object.assign(r.obstacles[1], { kind: 'oil' }); r.count = 0; Object.assign(r.player, { d: oil.s - 4, x: oil.x, v }); let slid = false; for (let i = 0; i < 60; i++) { stepRace(r, { steer: 0, gas: 0.2, brake: 0 }, 1 / 60, MODES.modern); slid ||= r.player.slick > 0; } assert(Number.isFinite(r.player.d + r.player.x) && slid === v > 12, 'oil at ' + v); }
choose(-1, 8); assert.equal(PAINT.length, 6); assert.equal(new Set(PAINT).size, 6);
console.log('ok');

// Online: a host and a guest on separate machines, talking with a tenth of a second of delay, must end up with the same race.
{
  const { pack, unpack, validPlan } = await import('./net.js'), { knock } = await import('./sim.js'); setMap(1); const order = all.slice(0, NODES + 1);
  // Grid: host 2, guest 4, the rest are rivals driven by the host.
  const H = newRace(order, CARS[0], { places: [2, 4, 0, 1, 3, 5], humans: [true, true, false, false, false, false], host: true }), G = newRace(order, CARS[2], { places: [4, 2, 0, 1, 3, 5], humans: [true, true, false, false, false, false], host: false });
  G.nodes = [...H.nodes]; G.obstacles = structuredClone(H.obstacles); const post = [], later = (at, f) => post.push([at, f]); let t = 0, n = 0, worst = 0, shiftsG = 0;
  // One second more after the finish, as on the results screen, so the last reports arrive.
  let after = 0; while ((!H.done || !G.done || after++ < 60) && t < 600) {
    stepRace(H, autopilot(H), 1 / 60, MODES[modeOf(H)]); if (stepRace(G, autopilot(G), 1 / 60, MODES[modeOf(G)]).includes('node')) shiftsG++;
    for (const [i, g] of H.out.splice(0)) later(t + 0.1, () => G.obstacles[i].hit || knock(G.obstacles[i], G.cars.find(c => c.g === g))); for (const [i, g] of G.out.splice(0)) later(t + 0.1, () => H.obstacles[i].hit || knock(H.obstacles[i], H.cars.find(c => c.g === g)));
    if (n++ % 3 === 0) { const shifts = H.shifts, cars = H.cars.map(c => [c.g, pack(c)]), me = pack(G.player); later(t + 0.1, () => { G.shiftTo = shifts; for (const [g, s] of cars) { const c = G.cars.find(c => c.g === g); if (c.remote) unpack(c, s); } unpack(H.cars.find(c => c.g === 4), me); }); }
    while (post.length && post[0][0] <= t) post.shift()[1](); t += 1 / 60; if (t > 5) for (const c of H.cars) worst = Math.max(worst, Math.abs(c.d - G.cars.find(k => k.g === c.g).d));
  }
  for (const [, f] of post) f(); const table = r => standings(r).filter(c => c.finish).map(c => c.g);
  assert(H.done && G.done, 'online race never finished'); assert.equal(H.shifts, NODES); assert.equal(shiftsG, NODES, 'guest missed a style change'); assert(worst < 45, 'cars drifted apart: ' + worst); assert.deepEqual(H.obstacles.map(o => o.hit), G.obstacles.map(o => o.hit), 'obstacles differ');
  const short = Math.min(table(H).length, table(G).length); assert.deepEqual(table(H).slice(0, short), table(G).slice(0, short), 'different results');
  const good = { map: 0, order, nodes: H.nodes, obstacles: H.obstacles.map(o => [o.kind, o.s, o.x, o.turn]), grid: [{ car: 0, color: 1 }], you: 0 }; assert(validPlan(good)); for (const bad of [null, { ...good, map: 9 }, { ...good, order: ['toString', ...order.slice(1)] }, { ...good, nodes: [1, 2, NaN, 4] }, { ...good, you: 3 }, { ...good, grid: [{ car: 99, color: 0 }] }]) assert(!validPlan(bad));
  const c = { d: 5 }; unpack(c, [1, 2, 'x']); assert(!c.net); console.log('online ok, cars at most', worst.toFixed(1), 'm apart, finished', table(H).join());
}
