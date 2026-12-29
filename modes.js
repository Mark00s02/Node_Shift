// assist: 0 = you steer every corner, 1 = the car follows the road (2D arcade feel). pace scales time.
// flat = drawn by scene2d.js. music = file in assets/music. aspect = screen shape of the era.
export const MODES = {
  modern:  { name: 'MIDNIGHT CITY',  sub: 'Modern 3D',            color: '#19e3ff', assist: 0.35, grip: 7,  pace: 1,    music: 'neon' },
  pixel:   { name: '16-BIT RUSH',    sub: '1991 pixel racer',     color: '#ff4fa3', assist: 1,    grip: 14, pace: 1,    music: 'chip', aspect: 4 / 3, flat: true },
  neo:     { name: 'NEO PIXEL',      sub: 'Animated 2D sprites',  color: '#ffb13d', assist: 0.85, grip: 9,  pace: 1,    music: 'sprinter', flat: true },
  lowpoly: { name: 'LOW POLY',       sub: 'Toy-box city',         color: '#7dff6a', assist: 0.45, grip: 8,  pace: 1,    music: 'sprinter' },
  ps2:     { name: 'STREET 2003',    sub: 'PS2 era',              color: '#ff8a2b', assist: 0.4,  grip: 6,  pace: 1,    music: 'roadway', aspect: 4 / 3 },
  topdown: { name: 'TOP-DOWN',       sub: 'Overhead arcade',      color: '#ffe93d', assist: 0.75, grip: 6,  pace: 0.6,  music: 'fever', flat: true },
  ps1:     { name: '32-BIT',         sub: 'PS1 era',              color: '#b9a2ff', assist: 0.5,  grip: 8,  pace: 1,    music: 'roadway', aspect: 4 / 3 },
  cel:     { name: 'INK & SPEED',    sub: 'Cel-shaded comic',     color: '#ff3b3b', assist: 0.35, grip: 5,  pace: 1,    music: 'guitar' },
  vector:  { name: 'VECTOR GRID',    sub: '1983 wireframe',       color: '#ff3df2', assist: 0.45, grip: 8,  pace: 1,    music: 'synth' },
  sketch:  { name: 'PENCIL TEST',    sub: 'Hand-drawn sketch',    color: '#ff6a4d', assist: 0.4,  grip: 6,  pace: 1,    music: 'guitar' },
  ascii:   { name: 'TERMINAL',       sub: 'Drawn in text',        color: '#4dff88', assist: 0.6,  grip: 9,  pace: 0.9,  music: 'synth', aspect: 4 / 3 },
  iso:     { name: 'ISOMETRIC',      sub: '1988 diagonal racer',  color: '#5cf0d0', assist: 0.75, grip: 7,  pace: 0.7,  music: 'fever', aspect: 4 / 3 },
  voxel:   { name: 'BLOCK WORLD',    sub: 'Everything is a cube', color: '#9be24a', assist: 0.45, grip: 8,  pace: 1,    music: 'sprinter' },
  mode7:   { name: 'FLAT KART',      sub: '1992 spinning floor',  color: '#ff9ad5', assist: 0.6,  grip: 7,  pace: 0.85, music: 'fever', aspect: 8 / 7, flat: true },
  pocket:  { name: 'POCKET',         sub: '1989 handheld',        color: '#c6de4a', assist: 1,    grip: 14, pace: 0.9,  music: 'chip', aspect: 10 / 9, flat: true },
};
