// What can stand on the road, and the scenes it is arranged in. r and l are half width and half length in metres,
// keep is how much speed a car has left after hitting it, thump how hard the hit feels.
export const KINDS = {
  cone:    { r: 0.3,  l: 0.3,  keep: 0.97, thump: 4 },
  drum:    { r: 0.4,  l: 0.4,  keep: 0.86, thump: 11 },
  crate:   { r: 0.65, l: 0.65, keep: 0.8,  thump: 14 },
  tyres:   { r: 0.95, l: 0.5,  keep: 0.62, thump: 19 },
  barrier: { r: 1.15, l: 0.3,  keep: 0.52, thump: 24 },
  oil:     { r: 2.1,  l: 2.6 },
  sign:    { r: 0 },
};
// Each scene lists [kind, metres from its start, metres from the centre line] for the right-hand side; it is mirrored at random.
export const SCENES = {
  roadworks: [['cone', 0, 6.7], ['cone', 7, 5.6], ['cone', 14, 4.5], ['cone', 21, 3.4], ['cone', 28, 2.4], ['barrier', 38, 3.3], ['barrier', 38, 5.8], ['drum', 44, 4.6], ['cone', 46, 2], ['cone', 54, 2], ['cone', 62, 2]],
  chicane: [['tyres', 0, 6.7], ['barrier', 0, 4.4], ['tyres', 0, 2.2], ['tyres', 95, -6.7], ['barrier', 95, -4.4], ['tyres', 95, -2.2]],
  dropped: [['crate', 0, 1.7], ['crate', 6, 3.6], ['crate', 9, 5.1], ['crate', 16, 2.7], ['oil', 30, 3.6]],
  oil: [['cone', 0, 1.1], ['cone', 0, 5.9], ['oil', 12, 3.5]],
  slalom: [['drum', 0, 2.2], ['drum', 0, 3.4], ['drum', 60, -2.2], ['drum', 60, -3.4], ['drum', 120, 2.2], ['drum', 120, 3.4]],
};
