// hi is the detailed model for Midnight City, low the one every retro style uses. Stats are multipliers.
export const CARS = [
  { name: 'STALLION',    hi: 'ferrari',    low: 'low1', top: 1.02, accel: 1.02, turn: 1,    nitro: 1 },
  { name: 'CONCEPT GT',  hi: 'CarConcept', low: 'low3', top: 1.05, accel: 0.94, turn: 0.97, nitro: 1.1 },
  { name: 'MUSCLE',      hi: 'low4',       low: 'low4', top: 1.03, accel: 1.12, turn: 0.9,  nitro: 0.95 },
  { name: 'FORMULA',     hi: 'low2',       low: 'low2', top: 1,    accel: 1.05, turn: 1.14, nitro: 0.8 },
  { name: 'INTERCEPTOR', hi: 'low5',       low: 'low5', top: 0.98, accel: 1.03, turn: 1.04, nitro: 1.35 },
];
export const COLORS = [['Red', '#e3122d'], ['Yellow', '#ffc21a'], ['Blue', '#1d6bff'], ['Green', '#18b85a'], ['Purple', '#8d3bff'], ['White', '#e9eef2']];
const HEX = COLORS.map(c => c[1]);
export const garage = { car: 0, color: 0 };
// PAINT[id] is the colour of car id. The player takes the chosen colour and the rivals share the rest.
export const PAINT = [...HEX];
// Online: car number and colour number of every racer, you first. Null means the usual line-up.
export let lineup = null;
export function setLineup(list) { lineup = list.map(g => g.car); PAINT.splice(0, PAINT.length, ...list.map(g => HEX[g.color])); }
export function choose(car, color) {
  lineup = null;
  garage.car = (car + CARS.length) % CARS.length; garage.color = (color + COLORS.length) % COLORS.length;
  PAINT.splice(0, PAINT.length, HEX[garage.color], ...HEX.filter((_, i) => i !== garage.color));
}
