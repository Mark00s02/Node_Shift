import * as THREE from 'three';
import { track, map, setMap, newRace, stepRace, autopilot, modeOf, nextModeOf, nodeGap, standings, resetObstacles, clamp, LAPS, NODES } from './sim.js';
import { MODES, inkOn } from './modes.js';
import { MAPS } from './maps.js';
import { CARS, COLORS, PAINT, garage, choose, setLineup } from './cars.js';
import * as online from './net.js';
import { loadAll, createStyle, createShowroom } from './scene3d.js';
import { create2D } from './scene2d.js';

const $ = id => document.getElementById(id), frame = $('frame'), gl = $('gl'), px = $('px'), snap = $('snap'), hud = $('hud');
const title = s => s.toLowerCase().replace(/(^|\s)[a-z]/g, c => c.toUpperCase()).replace('Gt', 'GT');
const { net } = online, NOBODY = { steer: 0, gas: 0, brake: 0, nitro: false, drift: false };
let names = [], run = 0, green = null, overview = 0;
const NAMES = ['YOU', 'VEGA', 'KURO', 'MOSS', 'JINX', 'FROST'], pen = px.getContext('2d');
const forced = new URLSearchParams(location.search).get('mode');
let renderer, showroom, race, styles = {}, state = 'loading', current = null, shake = 0, slow = 0, snapT = 0, slowFrames = 0, last = 0, clock = 0;

// ---------- input ----------
const keys = new Set(), GAME_KEYS = /^(Arrow|Space|Shift|Key[WASD]$)/;
// What each screen does with a command, shared by keyboard and controller.
const COMMANDS = {
  menu: { ok: () => start(), left: () => pick(-1, 0), right: () => pick(1, 0), up: () => pick(0, -1), down: () => pick(0, 1) },
  race: { pause: () => pause(true) },
  paused: { ok: () => pause(false), pause: () => pause(false), restart: () => restart(), garage: () => race.online || menu() },
  done: { ok: () => again(), restart: () => again(), garage: () => race.online || menu() },
};
const command = c => COMMANDS[state]?.[c]?.();
const KEYMAP = { Enter: 'ok', Escape: 'pause', KeyP: 'pause', KeyR: 'restart', KeyG: 'garage', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down' };
addEventListener('keydown', e => {
  if (e.target.closest?.('input, select')) { if (e.code === 'Enter' && e.target.id === 'code') $('join').click(); return; }
  if (GAME_KEYS.test(e.code) && (state === 'race' || state === 'menu') && !(e.code === 'Space' && e.target.closest('button'))) e.preventDefault();
  if (e.repeat) return; keys.add(e.code); wakeAudio();
  if (e.code === 'KeyM') setMute(!muted); else if (e.code === 'KeyN') { musicOn = !musicOn; toast(musicOn ? 'MUSIC ON' : 'MUSIC OFF'); }
  else if (KEYMAP[e.code] && !(e.code === 'Enter' && e.target.closest('button'))) command(KEYMAP[e.code]);
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('pointerdown', () => wakeAudio());
addEventListener('blur', () => { keys.clear(); if (state === 'race' && !race.online) pause(true); });
const down = (...k) => k.some(x => keys.has(x)) ? 1 : 0;

// Standard controller: stick or d-pad steers, RT gas, LT brake, A nitro, X or B drift, Start pauses.
const PADMAP = { 0: 'ok', 2: 'restart', 3: 'garage', 9: 'pause', 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
let pad = null, held = {};
function pollPad() {
  pad = [...navigator.getGamepads()].find(p => p?.connected && p.mapping === 'standard') || null; if (!pad) { held = {}; return; }
  const now = {}; for (const b in PADMAP) now[PADMAP[b]] = pad.buttons[b]?.pressed;
  const [x, y] = pad.axes; if (x < -0.6) now.left = true; if (x > 0.6) now.right = true; if (y < -0.6) now.up = true; if (y > 0.6) now.down = true;
  const before = held; held = now; for (const c in now) if (now[c] && !before[c]) { wakeAudio(); command(c); }
}
addEventListener('gamepadconnected', e => toast(e.gamepad.mapping === 'standard' ? 'CONTROLLER READY' : 'CONTROLLER NOT SUPPORTED'));
addEventListener('gamepaddisconnected', () => { toast('CONTROLLER DISCONNECTED'); if (state === 'race') pause(true); });
const rumble = v => pad?.vibrationActuator?.playEffect?.('dual-rumble', { duration: 160, strongMagnitude: clamp(v / 20, 0.2, 1), weakMagnitude: 0.4 }).catch(() => {});
function input() {
  const b = i => pad?.buttons[i]?.value || 0, x = pad?.axes[0] || 0, stick = Math.abs(x) < 0.12 ? 0 : Math.sign(x) * ((Math.abs(x) - 0.12) / 0.88) ** 1.4;
  return { steer: clamp(down('ArrowRight', 'KeyD') - down('ArrowLeft', 'KeyA') + stick + b(15) - b(14), -1, 1), gas: Math.max(down('ArrowUp', 'KeyW'), b(7)), brake: Math.max(down('ArrowDown', 'KeyS'), b(6) > 0.05 ? b(6) : 0),
    nitro: !!down('ShiftLeft', 'ShiftRight') || b(0) > 0.5, drift: !!down('Space') || b(2) > 0.5 || b(1) > 0.5 };
}

// ---------- sound ----------
let ac, snd = null, muted = false;
async function initAudio() {
  if (ac) return ac.resume();
  ac = new AudioContext(); const out = ac.createGain(); out.connect(ac.destination); out.gain.value = muted ? 0 : 0.6;
  const gain = (v, to = out) => { const g = ac.createGain(); g.gain.value = v; g.connect(to); return g; };
  const load = async n => ac.decodeAudioData(await (await fetch(`assets/audio/${n}.ogg`)).arrayBuffer());
  const [engine, skid, impact] = await Promise.all(['engine', 'skid', 'impact'].map(load));
  const loop = (buffer, g) => { const s = new AudioBufferSourceNode(ac, { buffer, loop: true }); s.connect(g); s.start(); return s; };
  const eg = gain(0), sg = gain(0), cg = gain(0), chip = new OscillatorNode(ac, { type: 'square', frequency: 60 }); chip.connect(cg); chip.start();
  snd = { out, eg, sg, cg, chip, engine: loop(engine, eg), skid: loop(skid, sg),
    hit(v) { const s = new AudioBufferSourceNode(ac, { buffer: impact }); s.connect(gain(clamp(v / 25, 0.15, 1))); s.start(); },
    tone(type, from, to, len, vol) { const o = new OscillatorNode(ac, { type, frequency: from }), g = gain(vol); o.connect(g); o.frequency.exponentialRampToValueAtTime(to, ac.currentTime + len); g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + len); o.start(); o.stop(ac.currentTime + len); } };
}
function setMute(m) { muted = m; if (snd) snd.out.gain.value = m ? 0 : 0.6; toast(m ? 'MUTED' : 'SOUND ON'); }
// Browsers allow sound only after a key, click or button press, so every one of them retries.
function wakeAudio() { initAudio().catch(e => console.warn('No sound:', e)); if (song) tracks[song]?.audio?.play().catch(() => {}); }

// Volumes level the tracks to the same loudness.
const SONGS = { menu: ['menu.mp3', 0.43], neon: ['neon.ogg', 0.49], chip: ['chip.ogg', 0.79], sprinter: ['sprinter.ogg', 0.56], synth: ['synth.ogg', 0.42], roadway: ['roadway.ogg', 0.26], fever: ['fever.ogg', 0.32], guitar: ['guitar.mp3', 0.7] };
const tracks = {}; let song = null, musicOn = true;
async function music(name) {
  song = name; if (tracks[name]) return; const t = tracks[name] = {};
  try { const a = t.audio = new Audio(URL.createObjectURL(await (await fetch('assets/music/' + SONGS[name][0])).blob())); a.loop = true; a.volume = 0; if (song === name) await a.play().catch(() => {}); } catch (e) { console.warn('No music:', e); }
}
function mixMusic(dt) {
  for (const n in tracks) { const a = tracks[n].audio; if (!a) continue; const want = n === song && musicOn && !muted ? SONGS[n][1] * (state === 'paused' ? 0.3 : 1) : 0;
    a.volume = clamp(a.volume + (want - a.volume) * Math.min(1, dt * 4), 0, 1); if (!want && a.volume < 0.01) { if (!a.paused) a.pause(); } else if (a.paused && ac) a.play().catch(() => {}); }
}
const gearOf = v => { const g = clamp(Math.floor(v / 15) + 1, 1, 6); return { g, rev: clamp(0.35 + 0.65 * (v - (g - 1) * 15) / (g === 6 ? 27 : 15), 0.2, 1) }; };
function engineSound(p, on) {
  if (!snd) return; const { rev } = gearOf(p.v), retro = MODES[current]?.flat, t = ac.currentTime, set = (a, v) => a.setTargetAtTime(v, t, 0.05);
  set(snd.eg.gain, on && !retro ? 0.5 : 0); set(snd.cg.gain, on && retro ? 0.05 : 0); set(snd.sg.gain, on && p.drifting ? 0.45 : 0);
  set(snd.engine.playbackRate, 0.6 + rev * 1.5 + (p.boosting ? 0.3 : 0)); set(snd.chip.frequency, 45 + rev * 130 + (p.boosting ? 40 : 0));
}

// ---------- frame, styles, node shift ----------
function layoutFrame() {
  if (state === 'menu') { frame.style.width = '100vw'; frame.style.height = '100vh'; const q = Math.min(devicePixelRatio, 1.5); return showroom.resize(Math.round(innerWidth * q), Math.round(innerHeight * q), !$('online').hidden); }
  const a = MODES[current].aspect, w = innerWidth, h = innerHeight, W = a ? Math.min(w, h * a) : w, H = a ? Math.min(h, w / a) : h;
  frame.style.width = W + 'px'; frame.style.height = H + 'px';
  const q = Math.min(1, 1920 / W) * Math.min(devicePixelRatio, 1.5);
  if (!MODES[current].flat) styles[current].resize(Math.round(W * q), Math.round(H * q));
}
addEventListener('resize', () => { if (state !== 'loading') layoutFrame(); });
function setMode(name) {
  document.body.style.removeProperty('--c');
  current = name; const m = MODES[name], flat = MODES[name].flat; document.body.dataset.mode = name; document.body.style.setProperty('--c', m.color);
  gl.hidden = flat; px.hidden = !flat; if (flat) { px.width = styles[name].W; px.height = styles[name].H; }
  layoutFrame(); styles[name].enter?.(); music(m.music);
  $('title').innerHTML = `<b>${m.name}</b><i>${m.sub}</i>`; $('title').classList.remove('show'); void $('title').offsetWidth; $('title').classList.add('show');
}
const draw = dt => styles[current].render(...(MODES[current].flat ? [pen] : []), race, dt, clock, shake);
// Freeze the old world into an overlay, then tear it away in strips to reveal the new one.
let still;
function shiftWorld(name) {
  draw(0); const src = MODES[current].flat ? px : gl, r = frame.getBoundingClientRect(); still = document.createElement('canvas'); still.width = snap.width = innerWidth; still.height = snap.height = innerHeight;
  const c = still.getContext('2d'); c.imageSmoothingEnabled = !MODES[current].flat; c.fillStyle = '#000'; c.fillRect(0, 0, still.width, still.height); c.drawImage(src, r.x, r.y, r.width, r.height);
  setMode(name); snapT = 1; slow = 1; snd?.tone('sawtooth', 90, 1400, 0.45, 0.16); snd?.tone('square', 1200, 60, 0.6, 0.06);
}
function drawSnap(dt) {
  if (snapT <= 0) { snap.hidden = true; return; } snapT -= dt * 1.7; snap.hidden = false;
  const c = snap.getContext('2d'), W = snap.width, H = snap.height, n = 26, e = 1 - Math.max(snapT, 0); c.clearRect(0, 0, W, H);
  for (let i = 0; i < n; i++) { const local = clamp(e * 1.9 - (i * 7 % n) / n * 0.9, 0, 1), y = H * i / n, h = Math.ceil(H / n); if (local >= 1) continue; const x = (i % 2 ? 1 : -1) * local ** 2 * W * 1.05; c.drawImage(still, 0, y, W, h, x, y, W, h); c.fillStyle = MODES[current].color; c.globalAlpha = local; c.fillRect(i % 2 ? x - 14 : x + W, y, 14, h); c.globalAlpha = 1; }
}

// ---------- HUD ----------
const fmt = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`, dot = $('map').getContext('2d');
let B, mapLine;
function drawMap() {
  const { x0, x1, z0, z1 } = track.bounds, k = 136 / Math.max(x1 - x0, z1 - z0); B = p => [12 + (p.x - x0) * k, 12 + (p.z - z0) * k];
  const line = 'M' + track.pts.map(p => p.x.toFixed(0) + ' ' + p.z.toFixed(0)).join('L') + 'Z'; $('route').setAttribute('viewBox', `${x0} ${z0} ${x1 - x0} ${z1 - z0}`); $('route').querySelectorAll('path').forEach(e => e.setAttribute('d', line)); const o = track.pts[0], u = Math.max(x1 - x0, z1 - z0) / 75;
  $('flag').setAttribute('transform', `translate(${o.x} ${o.z}) rotate(${-track.at(0).th * 180 / Math.PI}) scale(${u})`); $('route').removeAttribute('hidden');
  mapLine = new Path2D(); track.pts.forEach((p, i) => i ? mapLine.lineTo(...B(p)) : mapLine.moveTo(...B(p))); mapLine.closePath();
}
// The finish: a chequered bar across the road, wide enough to show behind the cars.
function markFinish() {
  const [x, y] = B(track.pts[0]); dot.save(); dot.translate(x, y); dot.rotate(-track.at(0).th); dot.fillStyle = '#000'; dot.fillRect(-13, -5, 26, 10);
  for (let i = 0; i < 6; i++) for (let j = 0; j < 2; j++) { dot.fillStyle = (i + j) % 2 ? '#17171a' : '#fff'; dot.fillRect(-12 + i * 4, -4 + j * 4, 4, 4); } dot.restore();
}
function drawHud() {
  const p = race.player, { g, rev } = gearOf(p.v), rank = standings(race).indexOf(p) + 1, next = MODES[nextModeOf(race)], gap = nodeGap(race);
  $('pos').innerHTML = `${rank}<small>/${race.cars.length}</small>`; $('lap').textContent = `LAP ${clamp(Math.floor(p.d / track.len) + 1, 1, LAPS)}/${LAPS}`; $('time').textContent = fmt(race.time);
  $('speed').textContent = Math.round(p.v * 3.6); $('gear').textContent = p.v < 1 ? 'N' : g; $('rev').style.setProperty('--v', rev); $('nos').style.setProperty('--v', p.nitro); $('nos').classList.toggle('on', p.boosting);
  $('next').innerHTML = next ? `Node ${race.nextNode + 1}/${NODES} <b style="background:${next.color};color:${inkOn(next.color)}">${next.name}</b> ${Math.max(0, Math.round(gap))} m` : `<b class="flag">FINISH</b> ${Math.max(0, Math.round(LAPS * track.len - p.d))} m`; $('lines').hidden = !(p.boosting && current === 'cel');
  dot.clearRect(0, 0, 160, 160); dot.lineJoin = 'round'; dot.lineWidth = 7; dot.strokeStyle = '#000a'; dot.stroke(mapLine); dot.lineWidth = 3; dot.strokeStyle = '#fff'; dot.stroke(mapLine); markFinish();
  const mark = (s, c, r) => { const [x, y] = B(track.place(s)); dot.fillStyle = c; dot.beginPath(); dot.arc(x, y, r, 0, 7); dot.fill(); };
  if (gap < Infinity) mark(p.d + gap, next.color, 6); [...race.cars].reverse().forEach(c => mark(c.d, PAINT[c.id], c.id ? 4 : 6));
}
// Online: who is where, by car colour. Rebuilt four times a second.
function drawOrder() {
  $('order').hidden = !race.online; if (!race.online || clock < overview) return; overview = clock + 0.25;
  $('order').replaceChildren(...standings(race).map(c => { const row = document.createElement('div'), chip = document.createElement('i'); chip.style.background = PAINT[c.id]; row.append(chip, names[c.id]); row.className = c.id ? '' : 'me'; return row; })); if (state === 'done') results();
}
function toast(text) { const e = $('toast'); e.textContent = text; e.classList.remove('show'); void e.offsetWidth; e.classList.add('show'); }
function flash(text) { const e = $('big'); e.textContent = text; e.classList.remove('show'); void e.offsetWidth; e.classList.add('show'); }

// ---------- game flow ----------
// Shuffled bags: every style and every circuit comes up once before any repeats.
const bags = {};
function fromBag(name, all, n) {
  const out = []; while (out.length < n) { const bag = bags[name] ??= [], fresh = all.filter(x => !out.includes(x)); let i = bag.findIndex(x => fresh.includes(x));
    if (i < 0) { bags[name] = [...bag, ...fresh.map(x => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map(x => x[1])]; continue; } out.push(...bag.splice(i, 1)); }
  return out;
}
function show(s) { state = s; document.body.dataset.state = s; document.activeElement?.blur(); }
const breathe = () => new Promise(r => setTimeout(r, 20));

// Times real frames (reading a pixel back waits for the GPU) and lowers quality until the style can hold 60 fps.
function calibrate(S) {
  const ctx = renderer.getContext(), buf = new Uint8Array(4), once = () => { S.render(race, 0.016, 0, 0); ctx.readPixels(0, 0, 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, buf); };
  do { once(); if (S.known || S.size) return; once(); const t = performance.now(); for (let i = 0; i < 4; i++) once(); if ((performance.now() - t) / 4 < 15) return; } while (S.lower());
}
// What the host decides before an online race. The grid is dealt at random, so nobody always starts in front.
function planRace() {
  const circuit = net.map < 0 ? fromBag('map', MAPS.map((_, i) => i), 1)[0] : net.map, order = fromBag('style', Object.keys(MODES), NODES + 1); if (MODES[forced]) { order.unshift(forced); order.splice(order.indexOf(forced, 1) > 0 ? order.indexOf(forced, 1) : NODES + 1, 1); }
  setMap(circuit); const r = newRace(order), grid = online.dealGrid(NAMES.slice(1).map(title));
  return { map: circuit, order, nodes: r.nodes, obstacles: r.obstacles.map(o => [o.kind, o.s, o.x, o.turn]), grid, you: grid.findIndex(g => g.seat === 0) };
}
function start() {
  if (state === 'loading' || net.role === 'guest') return; if (net.role !== 'host') return begin(); const plan = planRace(); online.announce(plan); begin(plan);
}
// A new race: random circuit, five random styles, four random node positions. Only those five worlds are built.
async function begin(plan) {
  const mine = ++run, stale = () => mine !== run; green = false; online.setDriving(false); show('loading'); snapT = 0; shake = 0;
  const circuit = plan?.map ?? fromBag('map', MAPS.map((_, i) => i), 1)[0];
  const order = plan?.order ?? fromBag('style', Object.keys(MODES), NODES + 1); if (!plan && MODES[forced]) order.splice(0, order.length, forced, ...order.filter(m => m !== forced)); order.length = NODES + 1;
  setMap(circuit); drawMap(); $('circuit').textContent = title(map.name); $('loadtext').textContent = `${LAPS} laps, ${NODES} nodes. Watch for the warning signs.`; $('route').style.setProperty('--v', 0); await breathe(); if (stale()) return;
  try {
    Object.values(styles).forEach(S => S.dispose?.()); styles = {}; if (plan) {
      const line = [plan.you, ...plan.grid.keys()].filter((g, i, a) => a.indexOf(g) === i), grid = line.map(g => plan.grid[g]); setLineup(grid); names = grid.map((g, i) => (i ? online.cleanName(g.name) : 'You'));
      race = newRace(order, CARS[grid[0].car], { places: line, humans: grid.map(g => !!g.human), host: net.role === 'host' }); race.nodes = plan.nodes;
      race.obstacles = plan.obstacles.map(([kind, s, x, turn]) => { const home = { s, x, y: 0, tilt: 0, roll: 0, hit: false, moving: false }; return { kind, turn, home, ...home }; });
    } else { names = NAMES.map(title); race = newRace(order, CARS[garage.car]); }
    for (const [i, m] of order.entries()) {
      if (MODES[m].flat) styles[m] = create2D(renderer, m); else { styles[m] = createStyle(renderer, m); current = m; layoutFrame(); calibrate(styles[m]); }
      $('route').style.setProperty('--v', (i + 1) / order.length); await breathe(); if (stale()) return;
    }
    if (plan) { $('loadtext').textContent = 'Waiting for the others'; online.built(); while (!green) { await breathe(); if (stale()) return; } }
    setMode(modeOf(race)); show('race'); online.setDriving(!!plan);
  } catch (e) { fail(e); }
}
function restart() { if (race.online) return; const { order, nodes, spec, obstacles } = race; race = newRace(order, spec); race.nodes = nodes; race.obstacles = obstacles; resetObstacles(race); shake = snapT = 0; setMode(modeOf(race)); show('race'); }
function pause(on) { $('pausehead').textContent = race.online ? 'Still racing' : 'Paused'; $('pausenote').hidden = $('quit').hidden = !race.online; $('restart').hidden = $('paused').querySelector('.garage').hidden = race.online; show(on ? 'paused' : 'race'); }
const again = () => (race.online ? net.role === 'host' && (online.back(), menu()) : start());
function menu() { run++; online.setDriving(false); show('menu'); current = null; snapT = 0; snap.hidden = px.hidden = true; gl.hidden = false; document.body.dataset.mode = 'modern'; layoutFrame(); pick(0, 0); music('menu'); drawLobby(); }
function pick(car, color) {
  if (net.role === 'guest' && car + color === 0) return; if (net.role) return online.choosing((garage.car + car + CARS.length) % CARS.length, (garage.color + color + COLORS.length) % COLORS.length);
  wear(garage.car + car, garage.color + color);
}
function wear(car, color) {
  choose(car, color); const c = CARS[garage.car]; $('carname').textContent = title(c.name); [...$('paints').children].forEach((b, i) => b.setAttribute('aria-pressed', i === garage.color)); document.body.style.setProperty('--c', PAINT[0]);
  for (const k of ['top', 'accel', 'turn', 'nitro']) $('s-' + k).style.setProperty('--v', clamp((c[k] - (k === 'top' ? 0.9 : 0.7)) / (k === 'top' ? 0.17 : 0.7), 0.08, 1));
  try { localStorage.garage = JSON.stringify(garage); } catch { /* private window: the choice just is not remembered */ }
}
function finish() {
  show('done'); results(); const o = race.online; $('again').textContent = o ? 'Back to lobby' : 'Next race'; $('again').hidden = o && net.role !== 'host'; $('done').querySelector('.garage').hidden = o; $('quit2').hidden = !o; $('donenote').hidden = !o; $('donenote').textContent = net.role === 'host' ? 'Going back ends the race for anyone still driving.' : 'The host takes everyone back to the lobby.';
}
function results() {
  const s = standings(race), place = s.indexOf(race.player) + 1; $('result').textContent = place === 1 ? 'You won' : `You finished ${place}${['', 'st', 'nd', 'rd'][place] || 'th'}`;
  $('table').innerHTML = s.map((c, i) => `<tr class="${c.id ? '' : 'me'}"><td>${i + 1}</td><td><span style="background:${PAINT[c.id]}"></span>${names[c.id]}</td><td>${c.finish ? fmt(c.finish) : race.online ? Math.max(1, Math.round(LAPS * track.len - c.d)) + ' m to go' : '+' + Math.max(1, Math.round(race.player.d - c.d)) + ' m'}</td></tr>`).join('');
}

// ---------- lobby ----------
const HOOKS = {
  race: () => race, lobby: () => { const me = net.players.find(p => p.seat === net.seat); if (me && state === 'menu') wear(me.car, me.color); drawLobby(); }, begin: plan => begin(plan), go: () => { green = true; },
  waiting: () => { $('loadtext').textContent = `Waiting for ${online.missing().join(', ')}`; }, back: () => { if (state !== 'menu') menu(); HOOKS.lobby(); }, lost: () => { if (state !== 'menu') menu(); drawLobby(); note('The lobby was closed.'); $('online').hidden = false; },
  left(g) { const c = race?.cars.find(c => c.g === g); if (!c || !race.online) return; toast(`${names[c.id]} left`); race.humans[race.cars.indexOf(c)] = false; if (race.host) Object.assign(c, { remote: false, lane: c.x }); },
};
const note = text => { $('netnote').textContent = text; };
function drawLobby() {
  document.body.dataset.net = net.role || ''; if (net.role) $('online').hidden = false; if (state === 'menu') layoutFrame(); [...$('paints').children].forEach((b, i) => { b.disabled = net.players.some(p => p.seat !== net.seat && p.color === i); }); $('go').disabled = net.role === 'guest'; $('go').textContent = net.role === 'guest' ? (net.racing ? 'Race running' : 'Host starts') : 'Start race'; if (!net.role) return;
  $('lobbycode').textContent = net.code; $('circuits').value = net.map; $('fill').checked = net.fill; $('circuits').disabled = $('fill').disabled = net.role === 'guest';
  $('seats').replaceChildren(...Array.from({ length: online.SEATS }, (_, s) => { const p = net.players.find(p => p.seat === s), li = document.createElement('li'), chip = document.createElement('i'), who = document.createElement('b'), what = document.createElement('span');
    if (p) { chip.style.background = COLORS[p.color][1]; who.textContent = p.name + (s === net.seat ? ' (you)' : s === 0 ? ' (host)' : ''); what.textContent = title(CARS[p.car].name); } else { li.className = 'free'; who.textContent = net.fill ? 'Computer rival' : 'Empty'; } li.append(chip, who, what); return li; }));
  if (net.role === 'guest') note(net.racing ? 'A race is running. You are in the next one.' : ''); else note(net.players.length > 1 ? '' : 'Friends can join with this code at mark00s02.github.io/Node_Shift');
}
async function connect(how) {
  const me = { name: $('name').value, car: garage.car, color: garage.color }; try { localStorage.racer = online.cleanName(me.name); } catch { /* private window */ } note('Connecting'); $('open').disabled = $('join').disabled = true;
  try { await (how === 'host' ? online.host(me, HOOKS) : online.join($('code').value, me, HOOKS)); HOOKS.lobby(); } catch (e) { online.leave(); drawLobby(); note(e.message); } $('open').disabled = $('join').disabled = false;
}
const quit = () => { online.leave(); if (state !== 'menu') menu(); drawLobby(); note(''); };
$('play').onclick = () => { $('online').hidden = !$('online').hidden; layoutFrame(); if (!$('online').hidden) $('name').focus(); }; $('open').onclick = () => connect('host'); $('join').onclick = () => connect('join'); $('leave').onclick = $('quit').onclick = $('quit2').onclick = quit;
$('copy').onclick = () => navigator.clipboard.writeText(net.code).then(() => note('Code copied.'), () => note('Select the code and copy it.')); $('circuits').append(...[['Random', -1], ...MAPS.map((m, i) => [title(m.name), i])].map(([t, v]) => new Option(t, v)));
$('circuits').onchange = e => online.setup({ map: +e.target.value }); $('fill').onchange = e => online.setup({ fill: e.target.checked }); try { $('name').value = localStorage.racer || ''; } catch { /* private window */ }
// Browsers stop drawing a hidden tab. An online race has to go on for the others.
let hiddenAt = 0; setInterval(() => { const now = performance.now(), gone = Math.min(1.5, (now - hiddenAt) / 1000); hiddenAt = now; if (!document.hidden || !race?.online || !['race', 'paused', 'done'].includes(state)) return; for (let i = 0; i < gone * 30; i++) tick(1 / 30); online.sync(race, now); }, 200);

$('go').onclick = start; $('again').onclick = again; $('resume').onclick = () => pause(false); $('restart').onclick = restart;
document.querySelectorAll('.garage').forEach(b => { b.onclick = menu; });
$('prev').onclick = () => pick(-1, 0); $('nextcar').onclick = () => pick(1, 0);
$('paints').append(...COLORS.map(([name, c], i) => { const b = document.createElement('button'); b.style.setProperty('--p', c); b.ariaLabel = name; b.onclick = () => pick(0, i - garage.color); return b; }));

function tick(dt) {
  const n0 = Math.ceil(race.count), human = state === 'race' && !race.done;
  // Two fixed sub-steps keep collisions solid when the frame rate drops.
  slow = Math.max(0, slow - dt * 1.4); const T = dt * (1 - slow * 0.6);
  for (let i = 0; i < 2; i++) for (const e of stepRace(race, race.done ? autopilot(race) : human ? input() : NOBODY, T / 2, MODES[current])) {
    if (e === 'node') shiftWorld(modeOf(race));
    else if (e === 'go' && human) { flash('GO!'); snd?.tone('square', 880, 880, 0.5, 0.1); }
    else if (e === 'lap' && human) flash(Math.floor(race.player.d / track.len) + 1 === LAPS ? 'FINAL LAP' : `LAP ${Math.floor(race.player.d / track.len) + 1}`);
    else if (e === 'finish') finish();
    else if (e.hit && state === 'race') { shake = Math.min(0.9, shake + e.hit * 0.03); e.what === 'oil' ? snd?.tone('sawtooth', 700, 420, 0.35, 0.05) : snd?.hit(e.hit); rumble(e.hit); }
  }
  if (human && race.count > 0 && Math.ceil(race.count) !== n0 && Math.ceil(race.count) <= 3) { flash(Math.ceil(race.count)); snd?.tone('square', 440, 440, 0.2, 0.1); }
  shake *= Math.exp(-dt * 6);
}
function loop(now) {
  requestAnimationFrame(loop); const raw = (now - last) / 1000, dt = Math.min(0.05, raw); last = now; pollPad(); mixMusic(dt); if (state === 'loading') { if (race) engineSound(race.player, false); return; }
  if (state === 'menu') { showroom.render(dt); if (race) engineSound(race.player, false); return; }
  if (state !== 'paused' || race.online) { clock += dt; tick(dt); draw(dt); drawHud(); drawOrder(); drawSnap(dt); if (race.online) online.sync(race, now); }
  engineSound(race.player, state === 'race');
  // Slow GPU: lower the internal resolution of the sharp 3D styles step by step.
  if (state === 'race' && raw < 0.2 && !styles[current].size && !MODES[current].flat) { slowFrames = raw > 1 / 50 ? slowFrames + 1 : Math.max(0, slowFrames - 2); if (slowFrames > 50) { slowFrames = 0; styles[current].lower(); } }
}

function fail(e) { console.error(e); show('loading'); $('loadtext').textContent = 'Could not start: ' + e.message; }
try {
  renderer = new THREE.WebGLRenderer({ canvas: gl, alpha: true, antialias: false, powerPreference: 'high-performance' }); renderer.shadowMap.enabled = true;
  await Promise.all(['italic 900 20px "Sofia Sans Extra Condensed"', '500 20px "Sofia Sans Semi Condensed"', '20px "Press Start 2P"', '20px Bangers'].map(f => document.fonts.load(f)));
  await loadAll(p => { $('loadtext').textContent = `Loading cars and circuits, ${Math.round(p * 100)}%`; }); showroom = createShowroom(renderer);
  try { const g = JSON.parse(localStorage.garage); if (CARS[g.car] && Number.isInteger(g.color)) choose(g.car, g.color); } catch { /* first visit */ }
  menu(); requestAnimationFrame(loop);
  window.game = { get race() { return race; }, get mode() { return current; }, get state() { return state; }, get styles() { return styles; }, get song() { return song; }, tracks, start, renderer, garage, net };
} catch (e) { fail(e); }
