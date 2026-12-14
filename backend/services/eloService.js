/**
 * Module pur de calcul ELO conforme à v1-contracts.md §3.4 (Issue #55).
 */

export const DEFAULT_K_FACTOR = 32;
export const MIN_ELO = 100;
export const DEFAULT_INITIAL_ELO = 1000;

export const MATCH_SCORES = Object.freeze({
  WIN: 1,
  DRAW: 0.5,
  LOSS: 0,
});

const VALID_ACTUAL_SCORES = new Set([
  MATCH_SCORES.LOSS,
  MATCH_SCORES.DRAW,
  MATCH_SCORES.WIN,
]);

function assertFiniteNumber(value, label) {
  const num = Number(value);
  if (
    value === undefined ||
    value === null ||
    value === '' ||
    typeof value === 'boolean' ||
    !Number.isFinite(num)
  ) {
    throw new Error(`Paramètre ${label} invalide.`);
  }
  return num;
}

/**
 * Calcule le score attendu E_A d'un joueur A face à B : 1 / (1 + 10^((R_B - R_A) / 400)).
 */
export function calculateExpectedScore(ratingA, ratingB) {
  const safeA = assertFiniteNumber(ratingA, 'ELO joueur A');
  const safeB = assertFiniteNumber(ratingB, 'ELO joueur B');
  return 1 / (1 + 10 ** ((safeB - safeA) / 400));
}

/**
 * Calcule le nouvel ELO et le delta d'un joueur après un match.
 */
export function calculatePlayerElo({
  rating,
  opponentRating,
  actualScore,
  kFactor = DEFAULT_K_FACTOR,
  minElo = MIN_ELO,
} = {}) {
  const safeRating = assertFiniteNumber(rating, 'ELO joueur');
  const safeOpponent = assertFiniteNumber(opponentRating, 'ELO adversaire');
  const safeScore = assertFiniteNumber(actualScore, 'score réel');

  if (!VALID_ACTUAL_SCORES.has(safeScore)) {
    throw new Error('Le score réel doit être 0, 0.5 ou 1.');
  }

  const safeK = assertFiniteNumber(kFactor, 'kFactor');
  if (safeK <= 0) {
    throw new Error('Le facteur kFactor doit être strictement positif.');
  }

  const safeMinElo = assertFiniteNumber(minElo, 'minElo');
  if (safeMinElo < 0) {
    throw new Error('Le plancher minElo ne peut pas être négatif.');
  }

  const before = Math.round(safeRating);
  const expectedScore = calculateExpectedScore(before, safeOpponent);
  const after = Math.max(
    safeMinElo,
    Math.round(before + safeK * (safeScore - expectedScore))
  );

  return {
    before,
    after,
    delta: after - before,
    expectedScore,
  };
}

function resolveMatchActualScores({
  player1Id = null,
  player2Id = null,
  winnerId = null,
  outcome = null,
}) {
  if (outcome !== null && outcome !== undefined) {
    if (outcome === 'p1') {
      return { p1Score: MATCH_SCORES.WIN, p2Score: MATCH_SCORES.LOSS };
    }
    if (outcome === 'p2') {
      return { p1Score: MATCH_SCORES.LOSS, p2Score: MATCH_SCORES.WIN };
    }
    if (outcome === 'draw') {
      return { p1Score: MATCH_SCORES.DRAW, p2Score: MATCH_SCORES.DRAW };
    }
    throw new Error(`Issue outcome invalide : ${outcome}`);
  }

  if (winnerId === null || winnerId === undefined) {
    return { p1Score: MATCH_SCORES.DRAW, p2Score: MATCH_SCORES.DRAW };
  }

  const safeWinner = Number(winnerId);
  if (safeWinner === Number(player1Id)) {
    return { p1Score: MATCH_SCORES.WIN, p2Score: MATCH_SCORES.LOSS };
  }
  if (safeWinner === Number(player2Id)) {
    return { p1Score: MATCH_SCORES.LOSS, p2Score: MATCH_SCORES.WIN };
  }

  throw new Error(
    `winnerId (${winnerId}) ne correspond ni à player1Id ni à player2Id.`
  );
}

/**
 * Calcule les nouveaux rangs ELO et deltas des deux joueurs à l'issue d'un match.
 */
export function calculateMatchElo({
  player1Id = null,
  player2Id = null,
  p1Rating = DEFAULT_INITIAL_ELO,
  p2Rating = DEFAULT_INITIAL_ELO,
  winnerId = null,
  outcome = null,
  kFactor = DEFAULT_K_FACTOR,
  minElo = MIN_ELO,
} = {}) {
  const { p1Score, p2Score } = resolveMatchActualScores({
    player1Id,
    player2Id,
    winnerId,
    outcome,
  });

  const p1 = calculatePlayerElo({
    rating: p1Rating,
    opponentRating: p2Rating,
    actualScore: p1Score,
    kFactor,
    minElo,
  });
  const p2 = calculatePlayerElo({
    rating: p2Rating,
    opponentRating: p1Rating,
    actualScore: p2Score,
    kFactor,
    minElo,
  });

  return { p1, p2 };
}

/**
 * Formate le résultat ELO pour la charge utile `match:end.elo` (v1-contracts.md §1.3).
 */
export function formatMatchEloForEvent(eloResult) {
  return {
    p1: {
      before: eloResult.p1.before,
      after: eloResult.p1.after,
      delta: eloResult.p1.delta,
    },
    p2: {
      before: eloResult.p2.before,
      after: eloResult.p2.after,
      delta: eloResult.p2.delta,
    },
  };
}
