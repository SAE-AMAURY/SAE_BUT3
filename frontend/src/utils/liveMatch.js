/**
 * Match live côté joueur (issue #101), logique pure sans Vue.
 * L'émission Socket.io est injectée : testable avec un faux transport.
 *
 * Contrat (docs/architecture/v1-contracts.md §1.2, §1.3 et §2) :
 * - client → serveur : `round:submit_code { matchId, roundNumber, code_content }` ;
 * - serveur → client : `match:state`, `timer:tick`, `round:locked`,
 *   `round:simulating`, `round:result`, `round:intermission`,
 *   `match:opponent_disconnected` / `_reconnected`, `match:end`, `socket:error`.
 *
 * Les scores et l'ELO sont indexés par côté (`p1` / `p2`), que le serveur
 * n'indique pas au joueur : le côté est déduit dès qu'un événement le révèle
 * (manche gagnée, fin de match). Tant que les scores sont égaux, il est inutile.
 */

export const MATCH_PHASE = Object.freeze({
  PREPARING: 'preparing',
  CODING: 'coding',
  SIMULATING: 'simulating',
  INTERMISSION: 'intermission',
  FINISHED: 'finished',
  CANCELLED: 'cancelled',
  NOT_FOUND: 'not_found',
});

/** Le script de l'éditeur part tout seul à ce nombre de secondes de la fin. */
export const AUTO_SUBMIT_SECONDS = 3;
export const MAX_CODE_LENGTH = 50000;

const CODING_TIMER_PHASES = new Set(['CODING', 'ADAPTATION']);
const TERMINAL_PHASES = new Set([
  MATCH_PHASE.FINISHED,
  MATCH_PHASE.CANCELLED,
  MATCH_PHASE.NOT_FOUND,
]);
const STATUS_TO_PHASE = {
  CODING: MATCH_PHASE.CODING,
  SIMULATING: MATCH_PHASE.SIMULATING,
  INTERMISSION: MATCH_PHASE.INTERMISSION,
  FINISHED: MATCH_PHASE.FINISHED,
  CANCELLED: MATCH_PHASE.CANCELLED,
};
const SIDES = new Set(['p1', 'p2']);
const otherSide = (side) => (side === 'p1' ? 'p2' : 'p1');

const MESSAGES = {
  EMPTY: 'Le script est vide : écrivez au moins une fonction on_tick.',
  TOO_LONG: `Le script dépasse la limite autorisée (${MAX_CODE_LENGTH} caractères).`,
  UNREACHABLE:
    'Serveur de jeu injoignable : le script n’a pas été envoyé, réessayez.',
  NOT_FOUND: 'Ce match est terminé ou introuvable.',
};

const REASON_LABELS = {
  BO3_VICTORY: 'Deux manches gagnées',
  MAX_ROUNDS_DRAW: 'Égalité après trois manches',
};

function normalizeScores(scores) {
  return { p1: Number(scores?.p1 ?? 0), p2: Number(scores?.p2 ?? 0) };
}

/** Côté du vainqueur d'une manche : celui dont le score vient d'augmenter. */
function sideFromRound(previous, next) {
  if (next.p1 > previous.p1) return 'p1';
  if (next.p2 > previous.p2) return 'p2';
  return null;
}

/** Côté du joueur révélé par `match:end`. */
function sideFromEnd(end, { selfId, opponentElo }) {
  const before1 = end?.elo?.p1?.before;
  const before2 = end?.elo?.p2?.before;
  if (Number.isFinite(opponentElo) && before1 !== before2) {
    if (before1 === opponentElo) return 'p2';
    if (before2 === opponentElo) return 'p1';
  }
  if (end?.winnerId === null || end?.winnerId === undefined) return null;
  // Le vainqueur a le meilleur score ou, à défaut, la meilleure variation d'ELO.
  const scores = normalizeScores(end.scores);
  let winnerSide = null;
  if (scores.p1 !== scores.p2) winnerSide = scores.p1 > scores.p2 ? 'p1' : 'p2';
  else {
    const d1 = Number(end.elo?.p1?.delta ?? 0);
    const d2 = Number(end.elo?.p2?.delta ?? 0);
    if (d1 !== d2) winnerSide = d1 > d2 ? 'p1' : 'p2';
  }
  if (!winnerSide) return null;
  return end.winnerId === selfId ? winnerSide : otherSide(winnerSide);
}

/**
 * @param {Object} params
 * @param {number} params.matchId
 * @param {number} params.selfId - player_id du joueur connecté
 * @param {Object} [params.found] - payload match:found (absent après rechargement)
 * @param {(event: string, payload: Object) => boolean} params.emit - true si envoyé
 * @param {(state: Object) => void} [params.onChange]
 */
export function createLiveMatch({
  matchId,
  selfId,
  found = null,
  emit,
  onChange = () => {},
}) {
  let state = {
    matchId,
    selfId,
    phase: MATCH_PHASE.PREPARING,
    round: 1,
    nextRound: null,
    scores: { p1: 0, p2: 0 },
    side: SIDES.has(found?.side) ? found.side : null,
    opponent: found?.opponent ?? null,
    yourClass: found?.yourClass ?? null,
    locked: false,
    opponentLocked: false,
    submitting: false,
    timeUp: false,
    lastCode: null,
    // Script retenu par le serveur à la manche précédente (#54).
    previousRoundCode: null,
    // Code à écrire dans l'éditeur au début de l'adaptation : { round, code }.
    codeInjection: null,
    lastRound: null,
    opponentDisconnected: null,
    end: null,
    error: null,
  };
  let autoSubmittedRound = null;

  function setState(patch) {
    state = { ...state, ...patch };
    onChange(state);
  }

  const isThisMatch = (payload) => payload?.matchId === matchId;
  const isTerminal = () => TERMINAL_PHASES.has(state.phase);
  const isOpponent = (playerId) => playerId !== selfId;

  return {
    getState: () => state,

    /** Bouton « Valider / Prêt ». Renvoie true si le script est parti. */
    submit(code) {
      const canSubmit =
        state.phase === MATCH_PHASE.CODING &&
        !state.locked &&
        !state.submitting;
      if (!canSubmit) return false;

      if (typeof code !== 'string' || !code.trim()) {
        setState({ error: MESSAGES.EMPTY });
        return false;
      }
      if (code.length > MAX_CODE_LENGTH) {
        setState({ error: MESSAGES.TOO_LONG });
        return false;
      }

      const sent = emit('round:submit_code', {
        matchId,
        roundNumber: state.round,
        code_content: code,
      });
      setState({
        submitting: sent,
        error: sent ? null : MESSAGES.UNREACHABLE,
      });
      return sent;
    },

    /** `match:state` (au démarrage, à chaque manche et après reconnexion). */
    handleState(payload) {
      if (!isThisMatch(payload) || isTerminal()) return;
      const round = Number(payload.currentRound ?? state.round);
      const newRound = round !== state.round;
      const lastCode = payload.lastCode ?? state.lastCode;
      // Début d'adaptation : le serveur renvoie le script qu'il a retenu
      // (soumis par le joueur, ou brouillon / code précédent sur timeout).
      const adaptation = newRound && round > 1 && Boolean(lastCode);
      setState({
        phase: STATUS_TO_PHASE[payload.status] ?? state.phase,
        round,
        scores: normalizeScores(payload.scores),
        side: state.side ?? (SIDES.has(payload.side) ? payload.side : null),
        locked: Boolean(payload.locked),
        opponentLocked: Boolean(payload.opponentLocked),
        lastCode,
        previousRoundCode: adaptation ? lastCode : state.previousRoundCode,
        codeInjection: adaptation
          ? { round, code: lastCode }
          : state.codeInjection,
        submitting: newRound ? false : state.submitting && !payload.locked,
        timeUp: newRound ? false : state.timeUp,
        nextRound: null,
      });
    },

    /** `round:locked` */
    handleLocked(payload) {
      if (!isThisMatch(payload) || payload.roundNumber !== state.round) return;
      if (isOpponent(payload.playerId)) {
        setState({ opponentLocked: true });
      } else {
        setState({ locked: true, submitting: false });
      }
    },

    /** `round:simulating` */
    handleSimulating(payload) {
      if (!isThisMatch(payload) || isTerminal()) return;
      setState({ phase: MATCH_PHASE.SIMULATING, submitting: false });
    },

    /** `round:result` : résultat et replay de la manche jouée. */
    handleResult(payload) {
      if (!isThisMatch(payload)) return;
      const scores = normalizeScores(payload.scores);
      let side = state.side;
      if (
        !side &&
        payload.winnerId !== null &&
        payload.winnerId !== undefined
      ) {
        const winnerSide = sideFromRound(state.scores, scores);
        if (winnerSide) {
          side = isOpponent(payload.winnerId)
            ? otherSide(winnerSide)
            : winnerSide;
        }
      }
      const outcome =
        payload.winnerId === null || payload.winnerId === undefined
          ? 'draw'
          : isOpponent(payload.winnerId)
            ? 'lost'
            : 'won';
      setState({
        scores,
        side,
        lastRound: {
          roundNumber: payload.roundNumber,
          outcome,
          finishReason: payload.finishReason ?? null,
          replayLog: payload.replayLog ?? null,
        },
      });
    },

    /** `round:intermission` */
    handleIntermission(payload) {
      if (!isThisMatch(payload) || isTerminal()) return;
      setState({
        phase: MATCH_PHASE.INTERMISSION,
        nextRound: payload.nextRoundNumber ?? state.round + 1,
        scores: normalizeScores(payload.scores ?? state.scores),
      });
    },

    /**
     * `timer:tick` : renvoie true quand le script de l'éditeur doit partir
     * automatiquement (une fois par manche), avant que le serveur ne prenne
     * à sa place le code de la manche précédente ou le dernier brouillon.
     */
    handleTick(payload) {
      if (
        !isThisMatch(payload) ||
        !CODING_TIMER_PHASES.has(payload.phase) ||
        payload.roundNumber !== state.round ||
        state.phase !== MATCH_PHASE.CODING
      ) {
        return false;
      }
      const remaining = Number(payload.remainingSeconds);
      if (remaining <= 0 && !state.timeUp) setState({ timeUp: true });

      const shouldSubmit =
        remaining <= AUTO_SUBMIT_SECONDS &&
        !state.locked &&
        !state.submitting &&
        autoSubmittedRound !== state.round;
      if (shouldSubmit) autoSubmittedRound = state.round;
      return shouldSubmit;
    },

    /** `match:end` */
    handleEnd(payload) {
      if (!isThisMatch(payload)) return;
      const side =
        state.side ??
        sideFromEnd(payload, {
          selfId,
          opponentElo: state.opponent?.elo_rank,
        });
      setState({
        phase: MATCH_PHASE.FINISHED,
        scores: normalizeScores(payload.scores),
        side,
        end: payload,
        submitting: false,
        opponentDisconnected: null,
      });
    },

    /** `match:opponent_disconnected` */
    handleOpponentDisconnected(payload) {
      if (!isThisMatch(payload) || !isOpponent(payload.playerId)) return;
      setState({
        opponentDisconnected: { graceSeconds: payload.graceSeconds ?? null },
      });
    },

    /** `match:opponent_reconnected` */
    handleOpponentReconnected(payload) {
      if (!isThisMatch(payload) || !isOpponent(payload.playerId)) return;
      setState({ opponentDisconnected: null });
    },

    /** `socket:error` : seuls les codes liés au match sont traités. */
    handleServerError(payload) {
      if (isTerminal()) return;
      const message = payload?.message ?? null;
      switch (payload?.code) {
        case 'INVALID_CODE':
          setState({ submitting: false, error: message });
          break;
        case 'ROUND_LOCKED':
          setState({ submitting: false, locked: true });
          break;
        case 'SIMULATION_FAILED':
          setState({ phase: MATCH_PHASE.CANCELLED, error: message });
          break;
        case 'MATCH_NOT_FOUND':
        case 'NOT_IN_MATCH':
          setState({ phase: MATCH_PHASE.NOT_FOUND, error: MESSAGES.NOT_FOUND });
          break;
        default:
          break;
      }
    },
  };
}

/** Scores vus du joueur : null si le côté est inconnu et les scores différents. */
function scoresForPlayer({ scores, side }) {
  if (side) return { mine: scores[side], theirs: scores[otherSide(side)] };
  if (scores.p1 === scores.p2) return { mine: scores.p1, theirs: scores.p2 };
  return { mine: null, theirs: null };
}

/** Bandeau de match et état de l'éditeur. */
export function describeLiveMatch(state) {
  const { mine, theirs } = scoresForPlayer(state);
  let label;
  let detail = null;
  let tone = 'neutral';

  switch (state.phase) {
    case MATCH_PHASE.CODING:
      if (state.locked) {
        label = state.opponentLocked
          ? 'Scripts validés · Lancement de la simulation…'
          : 'Script validé · En attente de l’adversaire';
        tone = 'waiting';
      } else if (state.timeUp || state.submitting) {
        label = state.timeUp
          ? 'Temps écoulé · Envoi du script…'
          : 'Envoi du script…';
        tone = 'waiting';
      } else {
        label =
          state.round === 1
            ? 'Manche 1 · Codez votre bot'
            : `Manche ${state.round} · Adaptez votre script`;
        tone = 'active';
        if (state.opponentLocked) {
          detail = 'Votre adversaire a déjà validé son script.';
        }
      }
      break;
    case MATCH_PHASE.SIMULATING:
      label = `Simulation de la manche ${state.round}…`;
      tone = 'waiting';
      break;
    case MATCH_PHASE.INTERMISSION:
      label = `Intermède · Manche ${state.nextRound ?? state.round + 1} à suivre`;
      break;
    case MATCH_PHASE.FINISHED:
      label = 'Match terminé';
      break;
    case MATCH_PHASE.CANCELLED:
      label = 'Match annulé';
      tone = 'error';
      detail = state.error;
      break;
    case MATCH_PHASE.NOT_FOUND:
      label = 'Match introuvable';
      tone = 'error';
      detail = state.error;
      break;
    default:
      label = 'Préparation du match…';
      tone = 'waiting';
  }

  if (state.opponentDisconnected) {
    const grace = state.opponentDisconnected.graceSeconds;
    detail = grace
      ? `Votre adversaire s’est déconnecté : victoire par forfait s’il ne revient pas sous ${grace} s.`
      : 'Votre adversaire s’est déconnecté.';
  }

  const canSubmit =
    state.phase === MATCH_PHASE.CODING &&
    !state.locked &&
    !state.submitting &&
    !state.timeUp;

  return {
    label,
    detail,
    tone,
    myScore: mine,
    opponentScore: theirs,
    neutralScore: `${state.scores.p1} – ${state.scores.p2}`,
    canSubmit,
    editorReadOnly: !canSubmit,
  };
}

function formatDelta(delta) {
  if (delta > 0) return `+${delta}`;
  if (delta < 0) return `−${Math.abs(delta)}`;
  return '±0';
}

function forfeitLabel(outcome) {
  return outcome === 'victory'
    ? 'Votre adversaire a quitté le match'
    : 'Défaite par forfait (déconnexion)';
}

/** Écran de fin : vainqueur, scores, ELO et récompenses du joueur. */
export function summarizeMatchEnd(state) {
  const end = state?.end;
  if (!end) return null;

  const winnerId = end.winnerId ?? null;
  const outcome =
    winnerId === null
      ? 'draw'
      : winnerId === state.selfId
        ? 'victory'
        : 'defeat';
  const { mine, theirs } = scoresForPlayer(state);
  // ELO : sans côté connu, les deux variations sont identiques (nul à ELO égal).
  const raw = end.elo?.[state.side ?? 'p1'] ?? null;
  const elo = raw
    ? {
        before: Number(raw.before),
        after: Number(raw.after),
        delta: Number(raw.delta),
      }
    : null;
  // Missions et classes débloquées ne concernent que le vainqueur.
  const isWinner = outcome === 'victory';

  return {
    outcome,
    title:
      outcome === 'victory'
        ? 'Victoire'
        : outcome === 'defeat'
          ? 'Défaite'
          : 'Match nul',
    reasonLabel:
      end.reason === 'FORFEIT'
        ? forfeitLabel(outcome)
        : (REASON_LABELS[end.reason] ?? ''),
    myScore: mine,
    opponentScore: theirs,
    neutralScore: `${state.scores.p1} – ${state.scores.p2}`,
    elo,
    eloLabel: elo ? formatDelta(elo.delta) : null,
    missions: isWinner ? (end.missionsUpdated ?? []) : [],
    unlockedClasses: isWinner ? (end.unlockedClasses ?? []) : [],
  };
}

const WINS_REQUIRED = 2;
const MAX_MATCH_ROUNDS = 3;

const ROUND_TITLES = {
  won: (n) => `Manche ${n} gagnée !`,
  lost: (n) => `Manche ${n} perdue`,
  draw: (n) => `Manche ${n} nulle`,
};

/** Raison de fin d'un round (moteur : CombatLoop.checkWinConditions). */
function roundReasonLabel(finishReason, outcome) {
  switch (finishReason) {
    case 'ELIMINATION':
      return outcome === 'won'
        ? 'Bot adverse éliminé'
        : 'Votre bot a été éliminé';
    case 'DOUBLE_KO':
      return 'Double K.O. : les deux bots sont tombés';
    case 'MAX_ROUNDS_REACHED':
      if (outcome === 'won') {
        return 'Limite de tours atteinte : vous aviez plus de PV';
      }
      if (outcome === 'lost') {
        return 'Limite de tours atteinte : l’adversaire avait plus de PV';
      }
      return 'Limite de tours atteinte : PV à égalité';
    case 'FORFEIT':
      return 'Victoire par forfait';
    default:
      return 'Manche terminée';
  }
}

function roundStakes({ mine, theirs }, scores) {
  const best = Math.max(scores.p1, scores.p2);
  if (best < WINS_REQUIRED - 1) return null;
  if (scores.p1 === scores.p2)
    return 'Manche décisive : le vainqueur remporte le match';
  if (mine === null) return 'Balle de match';
  return mine > theirs
    ? 'Balle de match pour vous'
    : 'Balle de match pour l’adversaire';
}

/**
 * Écran d'intermède (issue #53) : affiché dès `round:result` et jusqu'au
 * `match:state` de la manche suivante. Null pendant le code, après la
 * manche décisive (l'écran de fin prend le relais) et une fois le match fini.
 */
export function describeIntermission(state) {
  const round = state?.lastRound;
  if (
    !round ||
    round.roundNumber !== state.round ||
    TERMINAL_PHASES.has(state.phase)
  ) {
    return null;
  }

  const { scores } = state;
  const decided =
    Math.max(scores.p1, scores.p2) >= WINS_REQUIRED ||
    round.roundNumber >= MAX_MATCH_ROUNDS;
  if (decided) return null;

  const playerScores = scoresForPlayer(state);
  return {
    roundNumber: round.roundNumber,
    nextRound: state.nextRound ?? round.roundNumber + 1,
    outcome: round.outcome,
    title: ROUND_TITLES[round.outcome](round.roundNumber),
    reasonLabel: roundReasonLabel(round.finishReason, round.outcome),
    myScore: playerScores.mine,
    opponentScore: playerScores.theirs,
    neutralScore: `${scores.p1} – ${scores.p2}`,
    stakes: roundStakes(playerScores, scores),
    hasReplay: Boolean(round.replayLog),
  };
}

/** Bouton « Rétablir le code du round précédent » (#54). */
export function canRestorePreviousCode(state, currentCode) {
  return (
    Boolean(state?.previousRoundCode) &&
    currentCode !== state.previousRoundCode &&
    describeLiveMatch(state).canSubmit
  );
}
