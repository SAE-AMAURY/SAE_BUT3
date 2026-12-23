/**
 * Tournois à élimination directe (brackets 4 / 8 / 16 joueurs) (Issue #191).
 */
export const ALLOWED_BRACKET_SIZES = Object.freeze([4, 8, 16]);

/**
 * Construit l'arbre d'un tournoi à élimination directe à partir des participants.
 */
export function generateSingleEliminationBracket(participants, bracketSize) {
  const size = Number(bracketSize);
  if (!ALLOWED_BRACKET_SIZES.includes(size)) {
    throw new Error(
      `Taille de bracket invalide (${size}). Valeurs autorisées : ${ALLOWED_BRACKET_SIZES.join(', ')}.`
    );
  }
  if (!Array.isArray(participants) || participants.length < 2) {
    throw new Error('Au moins 2 participants sont requis.');
  }
  if (participants.length > size) {
    throw new Error(
      `Trop de participants (${participants.length}) pour un bracket de ${size}.`
    );
  }

  const ordered = participants.slice(0, size).map((p, idx) => ({
    playerId: Number(p.player_id ?? p.playerId),
    username: p.username ?? `Player ${p.player_id ?? p.playerId}`,
    seed: idx + 1,
  }));

  // Complète avec des BYE jusqu'à la puissance de 2 choisie
  while (ordered.length < size) {
    ordered.push(null);
  }

  const totalRounds = Math.log2(size);
  const rounds = [];

  const firstRoundMatches = [];
  for (let i = 0; i < size / 2; i += 1) {
    const p1 = ordered[i];
    const p2 = ordered[size - 1 - i];
    const match = {
      matchIndex: i,
      player1: p1,
      player2: p2,
      winnerId: null,
      status: 'PENDING',
    };
    if (p1 && !p2) {
      match.winnerId = p1.playerId;
      match.status = 'BYE';
    } else if (!p1 && p2) {
      match.winnerId = p2.playerId;
      match.status = 'BYE';
    }
    firstRoundMatches.push(match);
  }
  rounds.push({ round: 1, matches: firstRoundMatches });

  for (let r = 2; r <= totalRounds; r += 1) {
    const matchCount = size / 2 ** r;
    const matches = Array.from({ length: matchCount }, (_, idx) => ({
      matchIndex: idx,
      player1: null,
      player2: null,
      winnerId: null,
      status: 'WAITING',
    }));
    rounds.push({ round: r, matches });
  }

  const bracket = {
    bracketSize: size,
    totalRounds,
    rounds,
    championId: null,
  };

  // Propage immédiatement les BYE du premier tour
  for (const m of firstRoundMatches) {
    if (m.status === 'BYE' && m.winnerId !== null) {
      propagateWinner(bracket, 1, m.matchIndex, m.winnerId);
    }
  }

  return bracket;
}

function findPlayerInMatch(match, playerId) {
  if (match.player1 && Number(match.player1.playerId) === Number(playerId)) {
    return match.player1;
  }
  if (match.player2 && Number(match.player2.playerId) === Number(playerId)) {
    return match.player2;
  }
  return null;
}

function propagateWinner(bracket, roundNumber, matchIndex, winnerId) {
  const currentRound = bracket.rounds.find((r) => r.round === roundNumber);
  const currentMatch = currentRound?.matches[matchIndex];
  if (!currentMatch) return;
  const winnerObj = findPlayerInMatch(currentMatch, winnerId);
  if (!winnerObj) return;

  if (roundNumber >= bracket.totalRounds) {
    bracket.championId = Number(winnerObj.playerId);
    return;
  }

  const nextRound = bracket.rounds.find((r) => r.round === roundNumber + 1);
  const nextMatchIndex = Math.floor(matchIndex / 2);
  const nextMatch = nextRound?.matches[nextMatchIndex];
  if (!nextMatch) return;

  if (matchIndex % 2 === 0) {
    nextMatch.player1 = winnerObj;
  } else {
    nextMatch.player2 = winnerObj;
  }
  if (
    nextMatch.player1 &&
    nextMatch.player2 &&
    nextMatch.status === 'WAITING'
  ) {
    nextMatch.status = 'PENDING';
  }
}

/**
 * Enregistre le vainqueur d'un match et le fait progresser dans le bracket.
 */
export function advanceBracketWinner(bracket, { round, matchIndex, winnerId }) {
  const cloned = JSON.parse(JSON.stringify(bracket));
  const roundObj = cloned.rounds.find((r) => r.round === Number(round));
  if (!roundObj) {
    throw new Error(`Tour ${round} introuvable dans le bracket.`);
  }
  const match = roundObj.matches[Number(matchIndex)];
  if (!match) {
    throw new Error(`Match ${matchIndex} introuvable au tour ${round}.`);
  }
  const winnerObj = findPlayerInMatch(match, winnerId);
  if (!winnerObj) {
    throw new Error('Le vainqueur déclaré ne participe pas à ce match.');
  }

  match.winnerId = Number(winnerId);
  match.status = 'FINISHED';
  propagateWinner(cloned, Number(round), Number(matchIndex), Number(winnerId));
  return cloned;
}
