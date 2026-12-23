/**
 * PRNG déterministe Mulberry32 partagé JS <-> Python (Issue #146 / v2-contracts.md §2.2).
 * Toute génération procédurale v2 passe exclusivement par ce module.
 */

/**
 * Normalise une graine numérique ou chaîne UTF-8 en entier non signé 32 bits (FNV-1a).
 *
 * @param {number|string} seed
 * @returns {number}
 */
export function hashSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return seed >>> 0;
  }
  const text = String(seed ?? '0');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Construit un générateur Mulberry32 retournant des flottants dans [0, 1[.
 * Parité bit-à-bit avec sandbox/judge/prng.py.
 *
 * @param {number|string} seed
 * @returns {() => number}
 */
export function createSeededRng(seed) {
  let state = hashSeed(seed);
  return function nextFloat() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state) >>> 0;
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) >>> 0;
    t = (t ^ (t >>> 14)) >>> 0;
    return t / 4294967296;
  };
}

/**
 * Tire un entier déterministe dans [min, max] inclus.
 *
 * @param {() => number} rng
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function nextInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}
