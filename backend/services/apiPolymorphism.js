import { createSeededRng, nextInt } from './engine/prng.js';

/**
 * Polymorphisme / obfuscation déterministe de l'API Bot à haut ELO (Issue #181).
 * Parité bit-à-bit avec sandbox/judge/polymorphism.py.
 */
export const POLYMORPHISM_ELO_THRESHOLD = Number(
  process.env.POLYMORPHISM_ELO_THRESHOLD || 1400
);

export const POLYMORPHIC_CANONICAL_METHODS = Object.freeze([
  'move',
  'move_towards',
  'attack',
  'cast',
  'wait',
  'pass_turn',
  'scan',
  'nearest_enemy',
  'distance_to',
  'has_line_of_sight',
  'get_cooldowns',
  'get_statuses',
  'get_pickups',
  'get_portals',
  'get_tactical_tiles',
]);

export const POLYMORPHIC_PREFIXES = Object.freeze([
  'nav',
  'vec',
  'ops',
  'act',
  'qry',
  'sig',
  'tac',
  'cmd',
  'sys',
  'ctx',
  'grid',
  'unit',
  'link',
  'flux',
  'core',
  'pulse',
  'step',
  'cast',
  'scan',
  'sync',
]);

/**
 * Détermine si le polymorphisme d'API doit être activé pour un match donné.
 */
export function shouldEnablePolymorphism({
  mode = 'RANKED',
  p1Elo = 1000,
  p2Elo = 1000,
  threshold = POLYMORPHISM_ELO_THRESHOLD,
} = {}) {
  if (String(mode || '').toUpperCase() !== 'RANKED') {
    return false;
  }
  const safeThreshold = Number.isFinite(Number(threshold))
    ? Number(threshold)
    : POLYMORPHISM_ELO_THRESHOLD;
  const maxElo = Math.max(Number(p1Elo) || 0, Number(p2Elo) || 0);
  return maxElo >= safeThreshold;
}

/**
 * Génère de façon déterministe la table d'alias polymorphes à partir de (mapSeed, engineVersion).
 * Parité bit-à-bit avec sandbox/judge/polymorphism.py.
 */
export function generatePolymorphicApi(
  mapSeed,
  engineVersion = '2.0.0',
  { strict = true } = {}
) {
  const seed = mapSeed === null || mapSeed === undefined ? 0 : mapSeed;
  const version = String(engineVersion || '2.0.0');
  const rng = createSeededRng(`poly:${version}:${seed}`);

  const aliases = {};
  const reverseAliases = {};
  const used = new Set();

  for (const method of POLYMORPHIC_CANONICAL_METHODS) {
    let alias = '';
    while (!alias || used.has(alias)) {
      const prefixIdx = nextInt(rng, 0, POLYMORPHIC_PREFIXES.length - 1);
      const suffix = nextInt(rng, 0, 0xffff).toString(16).padStart(4, '0');
      alias = `${POLYMORPHIC_PREFIXES[prefixIdx]}_${suffix}`;
    }
    used.add(alias);
    aliases[method] = alias;
    reverseAliases[alias] = method;
  }

  return {
    enabled: true,
    seed,
    engineVersion: version,
    strict: Boolean(strict),
    aliases,
    reverseAliases,
  };
}

/**
 * Résout la configuration de polymorphisme d'API pour un match complet.
 */
export function resolveMatchPolymorphism({
  mode = 'RANKED',
  p1Elo = 1000,
  p2Elo = 1000,
  mapSeed = 0,
  engineVersion = '2.0.0',
  threshold = POLYMORPHISM_ELO_THRESHOLD,
  strict = true,
} = {}) {
  if (!shouldEnablePolymorphism({ mode, p1Elo, p2Elo, threshold })) {
    return {
      enabled: false,
      seed: mapSeed,
      engineVersion: String(engineVersion || '2.0.0'),
      strict: false,
      aliases: {},
      reverseAliases: {},
    };
  }
  return generatePolymorphicApi(mapSeed, engineVersion, { strict });
}
