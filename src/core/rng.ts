// Seeded RNG. Worldgen and rosters use ONLY salted streams from these.
// Never Math.random() in deterministic systems.

export type RNG = () => number;

export function mulberry32(seed: number): RNG {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function saltStream(seed: number, salt: number): RNG {
  return mulberry32((seed ^ Math.imul(salt, 0x9e3779b1)) >>> 0);
}

// numeric salts (hex literals must be valid — defined explicitly)
export const SALTS = {
  world: 0x1a2b3c,
  peds: 0x4d5e6f,
  gang: 0x7a8b9c,
  cops: 0xd4e5f6,
  props: 0x123456,
  quests: 0xabcdef,
};

export function range(rng: RNG, min: number, max: number): number {
  return min + rng() * (max - min);
}

export function rangeInt(rng: RNG, min: number, max: number): number {
  return Math.floor(range(rng, min, max + 1));
}

export function pick<T>(rng: RNG, arr: T[]): T {
  return arr[Math.floor(rng() * arr.length) % arr.length];
}
