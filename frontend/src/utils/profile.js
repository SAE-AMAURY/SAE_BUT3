/**
 * Profil joueur (issue #63), logique pure sans Vue ni DOM : avatar, rang,
 * statistiques, historique des matchs et manches à rejouer dans l'arène.
 */

/** Paliers de rang (badge de l'avatar), du plus haut au plus bas. */
const RANK_TIERS = [
  { min: 1700, name: 'Diamant', tone: 'diamond' },
  { min: 1500, name: 'Platine', tone: 'platinum' },
  { min: 1300, name: 'Or', tone: 'gold' },
  { min: 1100, name: 'Argent', tone: 'silver' },
  { min: -Infinity, name: 'Bronze', tone: 'bronze' },
];

const RESULTS = {
  WIN: { outcome: 'victory', label: 'Victoire' },
  LOSS: { outcome: 'defeat', label: 'Défaite' },
  DRAW: { outcome: 'draw', label: 'Match nul' },
};

/** Initiales de l'avatar : une lettre par mot, sinon les deux premières. */
export function initials(username) {
  const words = String(username ?? '')
    .split(/[\s_\-.]+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function rankTier(elo) {
  const value = Number.isFinite(Number(elo)) ? Number(elo) : 0;
  return RANK_TIERS.find((tier) => value >= tier.min);
}

/** Ratio victoires / défaites (« 2,50 »), une défaite minimum au dénominateur. */
export function winLossRatio(stats) {
  const wins = Number(stats?.wins ?? 0);
  const losses = Number(stats?.losses ?? 0);
  if (wins === 0 && losses === 0) return '—';
  return (wins / Math.max(1, losses)).toLocaleString('fr-FR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDelta(delta) {
  if (delta > 0) return `+${delta}`;
  if (delta < 0) return `−${Math.abs(delta)}`;
  return '±0';
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('fr-FR', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Ligne de l'historique (GET /api/matches/history), vue du joueur. */
export function describeHistoryMatch(match) {
  const result = RESULTS[match.result] ?? RESULTS.DRAW;
  const delta = Number(match.elo?.delta ?? 0);
  return {
    matchId: match.match_id,
    outcome: result.outcome,
    label: result.label,
    score: `${match.scores?.my ?? 0} – ${match.scores?.opponent ?? 0}`,
    eloDelta: formatDelta(delta),
    eloAfter: Number(match.elo?.after ?? 0),
    opponentName: match.opponent?.username || 'Adversaire',
    opponentClass: match.opponent?.class?.name ?? null,
    myClass: match.my_class?.name ?? null,
    dateLabel: formatDate(match.match_date ?? match.finished_at),
  };
}

function readReplayLog(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Manches rejouables d'un match (GET /api/matches/:id/rounds), triées,
 * avec leur issue pour le joueur. Les scripts des joueurs ne sont pas repris.
 */
export function buildRoundReplays(data, playerId) {
  const rounds = Array.isArray(data?.rounds) ? data.rounds : [];
  return rounds
    .map((round) => {
      const winnerId = round.winner_id ?? null;
      return {
        roundNumber: Number(round.round_number),
        outcome:
          winnerId === null
            ? 'draw'
            : Number(winnerId) === Number(playerId)
              ? 'won'
              : 'lost',
        finishReason: round.finish_reason ?? null,
        replayLog: readReplayLog(round.replay_log),
      };
    })
    .filter((round) => round.replayLog !== null)
    .sort((a, b) => a.roundNumber - b.roundNumber);
}

const toPositiveInt = (value) =>
  typeof value === 'string' && /^\d+$/.test(value) && Number(value) > 0
    ? Number(value)
    : null;

/** Replay demandé à l'arène (/arena?match=12&round=2), null sinon. */
export function parseReplayQuery(query) {
  const matchId = toPositiveInt(query?.match);
  if (matchId === null) return null;
  return { matchId, round: toPositiveInt(query?.round) ?? 1 };
}
