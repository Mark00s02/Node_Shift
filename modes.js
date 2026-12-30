// assist: 0 = you steer every corner, 1 = the car follows the road (2D arcade feel). pace scales time.
// flat = drawn by scene2d.js. music = file in assets/music. aspect = screen shape of the era.
export const MODES = {
  modern:  { name: 'MIDNIGHT CITY',  sub: 'Modern 3D',            color: '#f2b84b', assist: 0.35, grip: 7,  pace: 1,    music: 'neon' },
  pixel:   { name: '16-BIT RUSH',    sub: '1991 pixel racer',     color: '#e8447a', assist: 1,    grip: 14, pace: 1,    music: 'chip', aspect: 4 / 3, flat: true },
  neo:     { name: 'NEO PIXEL',      sub: 'Animated 2D sprites',  color: '#f0a03c', assist: 0.85, grip: 9,  pace: 1,    music: 'sprinter', flat: true },
  lowpoly: { name: 'LOW POLY',       sub: 'Toy-box city',         color: '#6cbf4b', assist: 0.45, grip: 8,  pace: 1,    music: 'sprinter' },
  ps2:     { name: 'STREET 2003',    sub: 'PS2 era',              color: '#e8782a', assist: 0.4,  grip: 6,  pace: 1,    music: 'roadway', aspect: 4 / 3 },
  topdown: { name: 'TOP-DOWN',       sub: 'Overhead arcade',      color: '#f0d23c', assist: 0.75, grip: 6,  pace: 0.6,  music: 'fever', flat: true },
  ps1:     { name: '32-BIT',         sub: 'PS1 era',              color: '#7c8fd0', assist: 0.5,  grip: 8,  pace: 1,    music: 'roadway', aspect: 4 / 3 },
  cel:     { name: 'INK & SPEED',    sub: 'Cel-shaded comic',     color: '#e8352e', assist: 0.35, grip: 5,  pace: 1,    music: 'guitar' },
  vector:  { name: 'VECTOR GRID',    sub: '1983 wireframe',       color: '#46d160', assist: 0.45, grip: 8,  pace: 1,    music: 'synth' },
  sketch:  { name: 'PENCIL TEST',    sub: 'Hand-drawn sketch',    color: '#d9593d', assist: 0.4,  grip: 6,  pace: 1,    music: 'guitar' },
  ascii:   { name: 'TERMINAL',       sub: 'Drawn in text',        color: '#4dcc7a', assist: 0.6,  grip: 9,  pace: 0.9,  music: 'synth', aspect: 4 / 3 },
  iso:     { name: 'ISOMETRIC',      sub: '1988 diagonal racer',  color: '#3fa88f', assist: 0.75, grip: 7,  pace: 0.7,  music: 'fever', aspect: 4 / 3 },
  voxel:   { name: 'BLOCK WORLD',    sub: 'Everything is a cube', color: '#8cc04a', assist: 0.45, grip: 8,  pace: 1,    music: 'sprinter' },
  mode7:   { name: 'FLAT KART',      sub: '1992 spinning floor',  color: '#e88bb8', assist: 0.6,  grip: 7,  pace: 0.85, music: 'fever', aspect: 8 / 7, flat: true },
  pocket:  { name: 'POCKET',         sub: '1989 handheld',        color: '#a8bc3a', assist: 1,    grip: 14, pace: 0.9,  music: 'chip', aspect: 10 / 9, flat: true },
  print:   { name: 'WOODBLOCK',      sub: 'Carved and printed',   color: '#c8452f', assist: 0.45, grip: 7,  pace: 1,    music: 'roadway' },
  clay:    { name: 'PLASTICINE',     sub: 'Tabletop stop motion', color: '#e0a03a', assist: 0.45, grip: 7,  pace: 0.95, music: 'sprinter' },
  tape:    { name: 'HOME VIDEO',     sub: 'Camcorder, 1994',      color: '#cfc8b4', assist: 0.5,  grip: 8,  pace: 0.9,  music: 'guitar', aspect: 4 / 3 },
  heat:    { name: 'HEAT CAMERA',    sub: 'Police helicopter',    color: '#e8e8e2', assist: 0.55, grip: 7,  pace: 0.9,  music: 'neon' },
  side:    { name: 'SIDE-ON',        sub: '1985 dirt racer',      color: '#e8a040', assist: 1,    grip: 14, pace: 0.65, music: 'chip', aspect: 4 / 3, flat: true },
  lcd:     { name: 'TOY LCD',        sub: '1982, two batteries',  color: '#8fa08a', assist: 1,    grip: 14, pace: 0.7,  music: 'chip', aspect: 16 / 9, flat: true },
};
// Black or white, whichever reads better on a colour.
export const inkOn = c => { const n = parseInt(c.slice(1), 16); return (n >> 16) * 0.3 + (n >> 8 & 255) * 0.59 + (n & 255) * 0.11 > 135 ? '#17171a' : '#ffffff'; };
