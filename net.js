// Online races. One player's browser hosts the lobby and the others connect straight to it (WebRTC); a public PeerJS
// server only introduces them, using a code. Everyone drives their own car on their own machine and tells the rest where
// it is. The host also drives the computer rivals and decides when the style changes.
// shortcut: the host believes where players say they are, fine among friends; needs a real server for strangers.
import { track, LAPS, HW, NODES, clamp, knock } from './sim.js';
import { MODES } from './modes.js';
import { MAPS } from './maps.js';
import { KINDS } from './obstacles.js';
import { CARS, COLORS } from './cars.js';

export const SEATS = 6, VERSION = 1;
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', ID = c => 'node-shift-lobby-' + c, num = Number.isFinite, int = (v, n) => Number.isInteger(v) && v >= 0 && v < n, r3 = v => Math.round(v * 1000) / 1000;
export const cleanName = s => String(s ?? '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 14) || 'Player';
// players: [{ seat, name, car, color }], the host is seat 0. map: circuit number, or -1 for a random one.
export const net = { role: null, code: '', seat: 0, players: [], map: -1, fill: true, racing: false };
let peer = null, conns = [], up = null, hooks = {}, lastSend = 0, waiting = null;

const loadPeer = () => (window.Peer ? Promise.resolve() : new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'node_modules/peerjs/dist/peerjs.min.js'; s.onload = ok; s.onerror = () => no(new Error('Could not load the online part of the game.')); document.head.append(s); }));
const explain = e => new Error({ 'peer-unavailable': 'No lobby with that code. Check it with your friend, and that their game is still open.', network: 'Cannot reach the matchmaking server. Check your internet connection.', 'browser-incompatible': 'This browser cannot play online. Try Chrome, Edge or Firefox.' }[e?.type] || e?.message || 'The connection failed.');
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), v => LETTERS[v % LETTERS.length]).join('');
const open = id => new Promise((ok, no) => { const p = new window.Peer(id); p.on('open', () => ok(p)); p.on('error', e => { if (e.type === 'unavailable-id') { p.destroy(); open(ID(net.code = newCode())).then(ok, no); } else no(explain(e)); }); });
const send = (c, d) => { if (c.open) c.send(d); }, tell = (d, but) => { for (const c of conns) if (c !== but) send(c, d); };
export function leave() { clearTimeout(waiting); for (const c of conns) c.close(); up?.close(); peer?.destroy(); peer = up = null; conns = []; Object.assign(net, { role: null, code: '', seat: 0, players: [], racing: false }); }

// A computer that crashes or loses its network never says goodbye, so silence counts as leaving. Loading a race can freeze
// a slow computer for a while, so there the limit is longer.
let heard = 0, driving = false;
export const setDriving = v => { driving = v; heard = performance.now(); for (const c of conns) c.heard = heard; };
if (typeof window !== 'undefined') setInterval(() => {
  const now = performance.now(), limit = driving ? 10000 : 45000; if (net.role === 'host') { tell({ t: 'hi' }); for (const c of conns) if (now - c.heard > limit) { c.gone(); c.close(); } }
  else if (net.role === 'guest') { if (up?.open) up.send({ t: 'hi' }); if (now - heard > limit) { leave(); hooks.lost(); } }
}, 2000);

// ---------- what travels ----------
export const pack = c => [r3(c.d), r3(c.x), r3(c.v), r3(c.psi), r3(c.phi), r3(c.steer), (c.boosting ? 1 : 0) | (c.drifting ? 2 : 0) | (c.braking ? 4 : 0), r3(c.finish)];
export function unpack(c, s) {
  if (!Array.isArray(s) || s.length !== 8 || !s.every(num)) return; const [d, x, v, psi, phi, steer, f, finish] = s, total = LAPS * track.len;
  c.net = { d: clamp(d, -200, total * 3), x: clamp(x, -HW, HW), v: clamp(v, 0, 130), psi: clamp(psi, -1.6, 1.6), phi: clamp(phi, -1.6, 1.6), steer: clamp(steer, -1, 1), finish: c.net?.finish || c.finish || 0 };
  Object.assign(c, { boosting: !!(f & 1), drifting: !!(f & 2), braking: !!(f & 4) }); if (finish > 0 && d > total - 100) c.finish = c.net.finish = c.finish || finish;
}
// A race as the host describes it. Anything malformed is refused.
export function validPlan(p) {
  return int(p?.map, MAPS.length) && Array.isArray(p.order) && p.order.length === NODES + 1 && p.order.every(m => typeof m === 'string' && Object.hasOwn(MODES, m)) && Array.isArray(p.nodes) && p.nodes.length === NODES && p.nodes.every(num)
    && Array.isArray(p.obstacles) && p.obstacles.length < 400 && p.obstacles.every(o => Array.isArray(o) && Object.hasOwn(KINDS, o[0]) && o.slice(1).length === 3 && o.slice(1).every(num))
    && Array.isArray(p.grid) && p.grid.length > 0 && p.grid.length <= SEATS && p.grid.every(g => int(g?.car, CARS.length) && int(g.color, COLORS.length)) && int(p.you, p.grid.length);
}

// ---------- lobby ----------
const freeColor = (want, seat) => { for (let i = 0; i < COLORS.length; i++) { const c = (want + i) % COLORS.length; if (!net.players.some(p => p.seat !== seat && p.color === c)) return c; } return want; };
function shareLobby() { net.players.sort((a, b) => a.seat - b.seat); for (const c of conns) send(c, { t: 'lobby', you: c.seat, players: net.players, map: net.map, fill: net.fill, racing: net.racing }); hooks.lobby(); }
export function setup(o) { Object.assign(net, o); shareLobby(); }
export function choosing(car, color) { if (net.role === 'guest') up.send({ t: 'pick', car, color }); else { const me = net.players[0]; me.car = car; me.color = freeColor(color, 0); shareLobby(); } }

export async function host(me, h) {
  leave(); hooks = h; await loadPeer(); net.code = newCode(); peer = await open(ID(net.code)); Object.assign(net, { role: 'host', players: [{ seat: 0, name: cleanName(me.name), car: me.car, color: me.color }] });
  peer.on('connection', c => {
    c.on('data', d => { c.heard = performance.now(); try { fromGuest(c, d); } catch (e) { console.warn('Ignored a bad message', e); } });
    const gone = () => { if (!conns.includes(c)) return; conns = conns.filter(x => x !== c); net.players = net.players.filter(p => p.seat !== c.seat); if (c.g !== undefined) { hooks.left(c.g); tell({ t: 'left', g: c.g }); allBuilt(); } shareLobby(); }; c.gone = gone; c.on('close', gone); c.on('error', gone);
  });
  peer.on('disconnected', () => { if (net.role === 'host') setTimeout(() => peer?.disconnected && !peer.destroyed && peer.reconnect(), 2000); }); shareLobby();
}
function fromGuest(c, d) {
  if (!d || typeof d !== 'object') return;
  if (d.t === 'join' && c.seat === undefined) {
    const refuse = why => { send(c, { t: 'no', why }); setTimeout(() => c.close(), 500); }; if (d.v !== VERSION) return refuse('version'); const seat = [1, 2, 3, 4, 5].find(s => !net.players.some(p => p.seat === s)); if (!seat) return refuse('full');
    c.seat = seat; conns.push(c); net.players.push({ seat, name: cleanName(d.name), car: int(d.car, CARS.length) ? d.car : 0, color: freeColor(int(d.color, COLORS.length) ? d.color : 0, seat) }); return shareLobby();
  }
  const me = net.players.find(p => p.seat === c.seat); if (!me) return;
  if (d.t === 'pick' && int(d.car, CARS.length) && int(d.color, COLORS.length)) { me.car = d.car; me.color = freeColor(d.color, c.seat); return shareLobby(); }
  if (d.t === 'built' && c.g !== undefined) { c.built = true; return allBuilt(); } // may come before this machine is ready itself
  const race = hooks.race(), car = race?.online && c.g !== undefined && race.cars.find(k => k.g === c.g); if (!car) return;
  if (d.t === 'me') unpack(car, d.s); else if (d.t === 'hit' && race.obstacles[d.i] && !race.obstacles[d.i].hit) { knock(race.obstacles[d.i], car); tell({ t: 'hit', i: d.i, g: c.g }, c); }
}

export async function join(code, me, h) {
  code = String(code).toUpperCase().replace(/[^A-Z0-9]/g, ''); if (code.length !== 5) throw new Error('A lobby code is 5 letters or numbers.'); leave(); hooks = h; await loadPeer(); peer = await open(undefined);
  await new Promise((ok, no) => {
    const c = up = peer.connect(ID(code), { reliable: true, serialization: 'json' }), fail = e => { clearTimeout(slow); const inside = net.role; leave(); inside ? hooks.lost() : no(explain(e)); }, slow = setTimeout(() => fail(new Error('No answer. The connection may be blocked by a strict network or firewall.')), 15000);
    peer.on('error', e => { if (!net.role || !c.open) fail(e); }); c.on('error', fail); c.on('open', () => c.send({ t: 'join', v: VERSION, name: me.name, car: me.car, color: me.color })); c.on('close', () => { if (up === c) fail(new Error('The lobby was closed.')); });
    c.on('data', d => { if (up !== c) return; heard = performance.now(); if (d?.t === 'no') return fail(new Error(d.why === 'full' ? 'That lobby is full.' : 'Your friend has a different version of the game. Both of you need the newest one.')); if (d?.t === 'lobby') { clearTimeout(slow); net.role = 'guest'; net.code = code; ok(); } fromHost(d); });
  });
}
function fromHost(d) {
  const race = hooks.race();
  if (d?.t === 'lobby' && Array.isArray(d.players)) { Object.assign(net, { seat: d.you, map: d.map, fill: !!d.fill, racing: !!d.racing, players: d.players.filter(p => int(p?.seat, SEATS) && int(p.car, CARS.length) && int(p.color, COLORS.length)).map(p => ({ seat: p.seat, car: p.car, color: p.color, name: cleanName(p.name) })) }); hooks.lobby(); }
  else if (d?.t === 'race' && validPlan(d.plan)) hooks.begin(d.plan); else if (d?.t === 'go') hooks.go(); else if (d?.t === 'back') hooks.back(); if (!race?.online) return;
  if (d?.t === 's' && Array.isArray(d.cars)) for (const c of race.cars) { if (c.remote && d.cars[c.g]) unpack(c, d.cars[c.g]); } else if (d?.t === 'shift' && int(d.n, NODES + 1)) race.shiftTo = d.n; else if (d?.t === 'left') hooks.left(d.g);
  else if (d?.t === 'hit' && race.obstacles[d.i] && !race.obstacles[d.i].hit) knock(race.obstacles[d.i], race.cars.find(c => c.g === d.g) || race.player);
}

// ---------- race ----------
// Host: deals out the grid at random. Rivals fill the empty places if wanted.
export function dealGrid(rivals) {
  const seats = net.players.map(p => ({ seat: p.seat, name: p.name, car: p.car, color: p.color, human: true })), used = seats.map(p => p.color), left = COLORS.map((_, i) => i).filter(i => !used.includes(i));
  while (net.fill && seats.length < SEATS) seats.push({ seat: -1, name: rivals[seats.length - 1], car: Math.floor(Math.random() * CARS.length), color: left.shift(), human: false });
  return seats.map(s => [Math.random(), s]).sort((a, b) => a[0] - b[0]).map(a => a[1]);
}
export function announce(plan) { net.racing = true; for (const c of conns) { c.g = plan.grid.findIndex(g => g.seat === c.seat); c.built = false; send(c, { t: 'race', plan: { ...plan, you: c.g } }); } shareLobby(); }
let mineBuilt = false;
export const missing = () => conns.filter(c => c.g !== undefined && !c.built).map(c => net.players.find(p => p.seat === c.seat)?.name);
function allBuilt(late) { if (net.role !== 'host' || !mineBuilt || (missing().length && !late)) return void (mineBuilt && hooks.waiting()); clearTimeout(waiting); mineBuilt = false; tell({ t: 'go' }); hooks.go(); }
// Everyone starts together once the slowest computer is ready, or after 40 seconds.
export function built() { if (net.role === 'guest') up?.send({ t: 'built' }); else { mineBuilt = true; waiting = setTimeout(() => allBuilt(true), 40000); allBuilt(); } }
export function back() { clearTimeout(waiting); mineBuilt = false; net.racing = false; for (const c of conns) c.g = undefined; tell({ t: 'back' }); shareLobby(); }
// Called every frame: hits and style changes go out at once, positions twenty times a second.
export function sync(race, now) {
  const hits = race.out.splice(0), isHost = net.role === 'host'; for (const [i, g] of hits) isHost ? tell({ t: 'hit', i, g }) : up?.open && up.send({ t: 'hit', i });
  if (isHost && race.told !== race.shifts) { race.told = race.shifts; tell({ t: 'shift', n: race.shifts }); }
  if (now - lastSend < 48) return; lastSend = now; if (!isHost) { if (up?.open) up.send({ t: 'me', s: pack(race.player) }); return; }
  const cars = []; for (const c of race.cars) cars[c.g] = c.remote && c.net ? pack({ ...c, ...c.net }) : pack(c); for (const c of conns) if (c.g !== undefined) send(c, { t: 's', cars });
}
