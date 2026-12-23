/**
 * Modes de partie et politique stricte de visibilité du code (Issue #154).
 * Sépare OFFLINE (solo/sandbox), CASUAL (détente) et RANKED (compétitif).
 */

export const MATCH_MODES = Object.freeze({
  OFFLINE: 'OFFLINE',
  CASUAL: 'CASUAL',
  RANKED: 'RANKED',
});

export const ONLINE_QUEUE_MODES = Object.freeze(['CASUAL', 'RANKED']);

export const DEFAULT_MATCH_MODE = MATCH_MODES.RANKED;

/**
 * Normalise et valide un mode de partie.
 */
export function normalizeMatchMode(value, fallback = DEFAULT_MATCH_MODE) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  if (typeof value !== 'string') {
    throw new Error(`Mode de match invalide : ${value}`);
  }
  const normalized = value.trim().toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(MATCH_MODES, normalized)) {
    throw new Error(`Mode de match invalide : ${value}`);
  }
  return MATCH_MODES[normalized];
}

export function isRankedMode(mode) {
  return normalizeMatchMode(mode, DEFAULT_MATCH_MODE) === MATCH_MODES.RANKED;
}

export function isOnlineQueueMode(mode) {
  try {
    return ONLINE_QUEUE_MODES.includes(normalizeMatchMode(mode, ''));
  } catch {
    return false;
  }
}

/**
 * Le code adverse est visible uniquement en OFFLINE et CASUAL (jamais en RANKED).
 */
export function canViewOpponentCode(mode) {
  return !isRankedMode(mode);
}

/**
 * L'inventaire de scripts nommés est autorisé uniquement en OFFLINE et CASUAL.
 */
export function canLoadScriptInventory(mode) {
  return !isRankedMode(mode);
}

/**
 * Filtre strictement les codes sources d'une manche selon le mode et le lecteur.
 */
export function filterRoundForViewer(
  round,
  { mode = DEFAULT_MATCH_MODE, viewerPlayerId, player1Id, player2Id } = {}
) {
  if (!round || typeof round !== 'object') {
    return round;
  }

  if (canViewOpponentCode(mode)) {
    return {
      ...round,
      opponent_code_hidden: false,
    };
  }

  const viewer = Number(viewerPlayerId);
  const p1 = Number(player1Id);
  const p2 = Number(player2Id);

  if (viewer === p1) {
    return {
      ...round,
      p2_code: null,
      opponent_code_hidden: true,
    };
  }
  if (viewer === p2) {
    return {
      ...round,
      p1_code: null,
      opponent_code_hidden: true,
    };
  }

  return {
    ...round,
    p1_code: null,
    p2_code: null,
    opponent_code_hidden: true,
  };
}
