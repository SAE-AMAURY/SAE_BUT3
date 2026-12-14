/**
 * Mécanique de mort subite (Sudden Death) du moteur CodeArena (Issue #58).
 * Parité stricte JS <-> sandbox/judge/engine.py.
 */

export const DEFAULT_SUDDEN_DEATH_CONFIG = Object.freeze({
  enabled: true,
  startRound: 15,
  shrinkInterval: 3,
  damagePerRound: 15,
  clearObstaclesOnStart: true,
});

function toPositiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Normalise la configuration de mort subite (accepte false, null, undefined ou surcharges).
 */
export function normalizeSuddenDeathConfig(options) {
  if (options === false) {
    return {
      ...DEFAULT_SUDDEN_DEATH_CONFIG,
      enabled: false,
    };
  }

  if (!options || typeof options !== 'object') {
    return { ...DEFAULT_SUDDEN_DEATH_CONFIG };
  }

  return {
    enabled: options.enabled !== false,
    startRound: toPositiveInt(
      options.startRound,
      DEFAULT_SUDDEN_DEATH_CONFIG.startRound
    ),
    shrinkInterval: toPositiveInt(
      options.shrinkInterval,
      DEFAULT_SUDDEN_DEATH_CONFIG.shrinkInterval
    ),
    damagePerRound: toPositiveInt(
      options.damagePerRound,
      DEFAULT_SUDDEN_DEATH_CONFIG.damagePerRound
    ),
    clearObstaclesOnStart:
      options.clearObstaclesOnStart !== undefined
        ? Boolean(options.clearObstaclesOnStart)
        : DEFAULT_SUDDEN_DEATH_CONFIG.clearObstaclesOnStart,
  };
}

/**
 * Calcule la zone sûre pour un round donné en garantissant au minimum un cœur 2x2.
 */
export function computeSafeZone(
  width,
  height,
  roundNumber,
  config = DEFAULT_SUDDEN_DEATH_CONFIG
) {
  const fullZone = {
    minX: 0,
    maxX: width - 1,
    minY: 0,
    maxY: height - 1,
  };

  if (!config?.enabled || roundNumber < config.startRound) {
    return fullZone;
  }

  const shrinkSteps =
    Math.floor((roundNumber - config.startRound) / config.shrinkInterval) + 1;
  const maxShrinkX = Math.max(0, Math.floor((width - 2) / 2));
  const maxShrinkY = Math.max(0, Math.floor((height - 2) / 2));

  const shrinkX = Math.min(shrinkSteps, maxShrinkX);
  const shrinkY = Math.min(shrinkSteps, maxShrinkY);

  return {
    minX: shrinkX,
    maxX: width - 1 - shrinkX,
    minY: shrinkY,
    maxY: height - 1 - shrinkY,
  };
}

/**
 * Vérifie si une position est strictement à l'intérieur de la zone sûre.
 */
export function isWithinSafeZone(pos, safeZone) {
  if (!pos || !safeZone) {
    return false;
  }
  return (
    pos.x >= safeZone.minX &&
    pos.x <= safeZone.maxX &&
    pos.y >= safeZone.minY &&
    pos.y <= safeZone.maxY
  );
}
