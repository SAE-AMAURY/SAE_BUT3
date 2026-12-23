import { V2_MAP_TEMPLATES, generateV2Map } from './engine/mapGenerator.js';
import { hashSeed } from './engine/prng.js';
import { normalizeMatchMode, isRankedMode } from './matchModes.js';

/**
 * Modificateurs de partie et validation par mode (Issue #163).
 */
export const DEFAULT_MATCH_MODIFIERS = Object.freeze({
  hpMultiplier: 1,
  turbo: false,
  apBonus: 0,
  mpBonus: 0,
  fastSuddenDeath: false,
  bo3MapRotation: false,
  astConstraints: Object.freeze({}),
});

const AST_BOOL_KEYS = Object.freeze([
  'no_for',
  'no_while',
  'no_comprehensions',
  'no_globals',
]);

const AST_INT_KEYS = Object.freeze(['max_statements', 'max_lines']);
const V2_TEMPLATE_LIST = Object.freeze(Object.keys(V2_MAP_TEMPLATES));

/**
 * Normalise et valide un objet `modifiers` de partie.
 */
export function normalizeMatchModifiers(raw = {}) {
  if (raw === null || raw === undefined) {
    return { ...DEFAULT_MATCH_MODIFIERS, astConstraints: {} };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('modifiers doit être un objet JSON.');
  }

  let hpMultiplier = 1;
  if (raw.hpMultiplier !== undefined && raw.hpMultiplier !== null) {
    const parsed = Number(raw.hpMultiplier);
    if (!Number.isFinite(parsed) || parsed < 0.5 || parsed > 3) {
      throw new Error('hpMultiplier doit être compris entre 0.5 et 3.');
    }
    hpMultiplier = Math.round(parsed * 100) / 100;
  }

  let apBonus = 0;
  if (raw.apBonus !== undefined && raw.apBonus !== null) {
    const parsed = Number(raw.apBonus);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 4) {
      throw new Error('apBonus doit être un entier entre 0 et 4.');
    }
    apBonus = parsed;
  }

  let mpBonus = 0;
  if (raw.mpBonus !== undefined && raw.mpBonus !== null) {
    const parsed = Number(raw.mpBonus);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 3) {
      throw new Error('mpBonus doit être un entier entre 0 et 3.');
    }
    mpBonus = parsed;
  }

  const astConstraints = {};
  if (raw.astConstraints && typeof raw.astConstraints === 'object') {
    for (const key of AST_BOOL_KEYS) {
      if (raw.astConstraints[key] === true) {
        astConstraints[key] = true;
      }
    }
    for (const key of AST_INT_KEYS) {
      const val = raw.astConstraints[key];
      if (val !== undefined && val !== null) {
        const parsed = Number(val);
        if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 1000) {
          throw new Error(`${key} doit être un entier entre 1 et 1000.`);
        }
        astConstraints[key] = parsed;
      }
    }
  }

  return {
    hpMultiplier,
    turbo: Boolean(raw.turbo),
    apBonus,
    mpBonus,
    fastSuddenDeath: Boolean(raw.fastSuddenDeath),
    bo3MapRotation: Boolean(raw.bo3MapRotation),
    astConstraints,
  };
}

/**
 * Indique si au moins un modificateur est actif.
 */
export function hasActiveModifiers(modifiers) {
  if (!modifiers || typeof modifiers !== 'object') {
    return false;
  }
  return (
    (modifiers.hpMultiplier !== undefined && modifiers.hpMultiplier !== 1) ||
    Boolean(modifiers.turbo) ||
    (modifiers.apBonus || 0) > 0 ||
    (modifiers.mpBonus || 0) > 0 ||
    Boolean(modifiers.fastSuddenDeath) ||
    Boolean(modifiers.bo3MapRotation) ||
    Object.keys(modifiers.astConstraints || {}).length > 0
  );
}

/**
 * Valide l'autorisation des modificateurs selon le mode (OFFLINE/CASUAL/RANKED).
 */
export function validateModifiersForMode(rawModifiers, mode = 'RANKED') {
  const safeMode = normalizeMatchMode(mode, 'RANKED');
  let modifiers;
  try {
    modifiers = normalizeMatchModifiers(rawModifiers);
  } catch (err) {
    return { valid: false, errors: [err.message], modifiers: null };
  }

  if (!isRankedMode(safeMode)) {
    return { valid: true, errors: [], modifiers };
  }

  const errors = [];
  if (modifiers.hpMultiplier !== 1) {
    errors.push('hpMultiplier est interdit en mode RANKED.');
  }
  if (modifiers.turbo) {
    errors.push('Le modificateur Turbo est interdit en mode RANKED.');
  }
  if (modifiers.apBonus > 0 || modifiers.mpBonus > 0) {
    errors.push('Les bonus PA/PM sont interdits en mode RANKED.');
  }
  if (modifiers.fastSuddenDeath) {
    errors.push('La Mort Subite accélérée est interdite en mode RANKED.');
  }
  if (Object.keys(modifiers.astConstraints).length > 0) {
    errors.push('Les contraintes AST sont interdites en mode RANKED.');
  }

  return {
    valid: errors.length === 0,
    errors,
    modifiers,
  };
}

/**
 * Sélectionne une carte déterministe par manche BO3 lorsque `bo3MapRotation` est actif.
 */
export function resolveMapForBo3Round(
  baseMap,
  roundNumber = 1,
  modifiers = {}
) {
  if (!baseMap || !modifiers?.bo3MapRotation) {
    return baseMap;
  }
  if ((baseMap.width ?? 0) < 14 || (baseMap.height ?? 0) < 10) {
    return baseMap;
  }

  const safeRound = Math.max(1, Number(roundNumber) || 1);
  if (safeRound === 1) {
    return baseMap;
  }

  const baseTplIdx = Math.max(0, V2_TEMPLATE_LIST.indexOf(baseMap.template));
  const nextTpl =
    V2_TEMPLATE_LIST[(baseTplIdx + safeRound - 1) % V2_TEMPLATE_LIST.length];
  const roundSeed = hashSeed(`${baseMap.mapSeed ?? 1}:bo3:${safeRound}`);

  return generateV2Map({
    width: baseMap.width,
    height: baseMap.height,
    template: nextTpl,
    mapSeed: roundSeed,
  });
}
