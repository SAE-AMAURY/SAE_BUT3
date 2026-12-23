import { pool } from '../db/pool.js';
import { SOCKET_ERROR_CODES } from './socketServer.js';
import {
  isPlainObject,
  SOCKET_SECURITY_ERROR_CODES,
} from '../middleware/socketSecurity.js';
import { resolveMatchTimerConfig } from './matchTimer.js';

export const MAX_CODE_LENGTH = 50000;
export const DEFAULT_PASSIVE_SCRIPT = 'def on_tick(game):\n    game.wait()\n';

function parsePositiveInt(value) {
  if (value === undefined || value === null || typeof value === 'boolean') {
    return null;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0 || String(num) !== String(value)) {
    return null;
  }
  return num;
}

/**
 * Valide le contenu d'un script soumis pendant un match (non vide, <= 50000 caractères).
 */
export function validateSubmittedCode(codeContent) {
  if (typeof codeContent !== 'string' || !codeContent.trim()) {
    return { valid: false, reason: 'EMPTY_CODE' };
  }
  if (codeContent.length > MAX_CODE_LENGTH) {
    return { valid: false, reason: 'CODE_TOO_LONG' };
  }
  return { valid: true, reason: null };
}

/**
 * Résout le script de repli à 0s selon l'ordre normatif (v1-contracts.md §2.4) :
 * 1) code précédent en manche 2/3, 2) dernier brouillon DB, 3) script passif wait().
 */
export async function resolveFallbackCode({
  playerId,
  previousCode = null,
  db = pool,
} = {}) {
  if (validateSubmittedCode(previousCode).valid) {
    return previousCode;
  }

  const safePlayerId = parsePositiveInt(playerId);
  if (safePlayerId !== null && db && typeof db.query === 'function') {
    try {
      const result = await db.query(
        `SELECT code_content
         FROM script
         WHERE player_id = $1
         ORDER BY updated_at DESC, script_id DESC
         LIMIT 1`,
        [safePlayerId]
      );
      const dbCode = result?.rows?.[0]?.code_content;
      if (validateSubmittedCode(dbCode).valid) {
        return dbCode;
      }
    } catch (err) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur lecture script fallback:', err);
      }
    }
  }

  return DEFAULT_PASSIVE_SCRIPT;
}

/**
 * Gestionnaire des soumissions (`round:submit_code`), verrouillage et déconnexions en match (#100).
 */
export function createMatchSubmissionHandler({
  matchSocketHandler,
  matchTimerManager = null,
  registry = null,
  db = pool,
  env = process.env,
  config = {},
  graceMs = null,
  onBothPlayersLocked = null,
  onPlayerForfeit = null,
} = {}) {
  const timerConfig = resolveMatchTimerConfig(env, config);
  const graceSeconds = timerConfig.disconnectGraceSeconds;
  const graceDurationMs =
    typeof graceMs === 'number' && Number.isFinite(graceMs) && graceMs >= 0
      ? graceMs
      : graceSeconds * 1000;

  const roundStates = new Map();
  const graceTimers = new Map();

  function roundKey(matchId, roundNumber) {
    return `${matchId}:${roundNumber}`;
  }

  function graceKey(matchId, playerId) {
    return `${matchId}:${playerId}`;
  }

  function getOrCreateRoundState(matchId, roundNumber) {
    const key = roundKey(matchId, roundNumber);
    if (!roundStates.has(key)) {
      roundStates.set(key, {
        matchId,
        roundNumber,
        codes: { p1: null, p2: null },
        finalizing: false,
        completed: false,
      });
    }
    return roundStates.get(key);
  }

  function emitLocked(matchId, roundNumber, playerId, allLocked) {
    matchSocketHandler.emitToMatch(matchId, 'round:locked', {
      matchId,
      roundNumber,
      playerId,
      allLocked,
    });
  }

  function clearMatchGraceTimers(matchId) {
    for (const [key, entry] of [...graceTimers.entries()]) {
      if (entry.matchId === matchId) {
        clearTimeout(entry.timer);
        graceTimers.delete(key);
      }
    }
  }

  function finalizeRoundIfReady(session, roundState, trigger) {
    if (
      roundState.completed ||
      session.status === 'FINISHED' ||
      session.status === 'CANCELLED'
    ) {
      return false;
    }

    if (roundState.codes.p1 === null || roundState.codes.p2 === null) {
      return false;
    }

    roundState.completed = true;
    matchTimerManager?.stopTimer?.(session.matchId);

    if (typeof onBothPlayersLocked === 'function') {
      try {
        Promise.resolve(
          onBothPlayersLocked({
            matchId: session.matchId,
            roundNumber: roundState.roundNumber,
            codes: {
              p1: roundState.codes.p1,
              p2: roundState.codes.p2,
            },
            trigger,
            session,
          })
        ).catch((err) => {
          if (process.env.NODE_ENV !== 'test') {
            console.error('Erreur onBothPlayersLocked:', err);
          }
        });
      } catch (err) {
        if (process.env.NODE_ENV !== 'test') {
          console.error('Erreur onBothPlayersLocked:', err);
        }
      }
    }

    return true;
  }

  function handlePlayerReconnected(matchId, playerId) {
    const safeMatchId = parsePositiveInt(matchId);
    const safePlayerId = parsePositiveInt(playerId);
    if (safeMatchId === null || safePlayerId === null) {
      return false;
    }

    const key = graceKey(safeMatchId, safePlayerId);
    const entry = graceTimers.get(key);
    if (!entry) {
      return false;
    }

    clearTimeout(entry.timer);
    graceTimers.delete(key);

    matchSocketHandler.emitToMatch(safeMatchId, 'match:opponent_reconnected', {
      matchId: safeMatchId,
      playerId: safePlayerId,
    });
    return true;
  }

  function attachSocket(socket, user) {
    const playerId = parsePositiveInt(
      user?.player_id ?? socket?.data?.user?.player_id
    );
    if (playerId === null) {
      return;
    }

    const activeMatchId =
      matchSocketHandler.getActiveMatchIdForPlayer(playerId);
    if (activeMatchId !== null) {
      handlePlayerReconnected(activeMatchId, playerId);
    }

    socket.on('round:submit_code', (payload = {}) => {
      if (!isPlainObject(payload)) {
        socket.emit('socket:error', {
          code: SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD,
          message: 'Charge utile round:submit_code invalide.',
        });
        return;
      }

      const matchId = parsePositiveInt(payload?.matchId);
      const session =
        matchId !== null ? matchSocketHandler.getSession(matchId) : null;

      if (!session) {
        socket.emit('socket:error', {
          code: SOCKET_ERROR_CODES.MATCH_NOT_FOUND,
          message: 'Match introuvable ou terminé.',
        });
        return;
      }

      const p1Id = session.player1.playerId;
      const p2Id = session.player2.playerId;
      if (playerId !== p1Id && playerId !== p2Id) {
        socket.emit('socket:error', {
          code: SOCKET_ERROR_CODES.NOT_IN_MATCH,
          message: 'Vous ne participez pas à ce match.',
        });
        return;
      }

      const roundNumber = parsePositiveInt(payload?.roundNumber);
      if (
        session.status !== 'CODING' ||
        roundNumber === null ||
        roundNumber !== session.currentRound ||
        Boolean(session.lockedByPlayer?.[playerId])
      ) {
        socket.emit('socket:error', {
          code: SOCKET_ERROR_CODES.ROUND_LOCKED,
          message: 'Cette manche est déjà verrouillée.',
        });
        return;
      }

      const validation = validateSubmittedCode(payload?.code_content);
      if (!validation.valid) {
        socket.emit('socket:error', {
          code: SOCKET_ERROR_CODES.INVALID_CODE,
          message:
            validation.reason === 'CODE_TOO_LONG'
              ? `Le script dépasse la limite autorisée (${MAX_CODE_LENGTH} caractères).`
              : 'Le contenu du script est invalide ou vide.',
        });
        return;
      }

      const roundState = getOrCreateRoundState(matchId, roundNumber);
      if (roundState.completed || roundState.finalizing) {
        socket.emit('socket:error', {
          code: SOCKET_ERROR_CODES.ROUND_LOCKED,
          message: 'Cette manche est déjà verrouillée.',
        });
        return;
      }

      const slot = playerId === p1Id ? 'p1' : 'p2';
      roundState.codes[slot] = payload.code_content;

      matchSocketHandler.updateSessionState(matchId, {
        lockedByPlayer: { [playerId]: true },
        lastCodeByPlayer: { [playerId]: payload.code_content },
      });

      const allLocked =
        roundState.codes.p1 !== null && roundState.codes.p2 !== null;
      emitLocked(matchId, roundNumber, playerId, allLocked);

      if (allLocked) {
        finalizeRoundIfReady(session, roundState, 'all_locked');
      }
    });
  }

  async function handleCodingTimerExpired({ matchId, roundNumber } = {}) {
    const safeMatchId = parsePositiveInt(matchId);
    const safeRound = parsePositiveInt(roundNumber);
    if (safeMatchId === null || safeRound === null) {
      return null;
    }

    const session = matchSocketHandler.getSession(safeMatchId);
    if (
      !session ||
      session.status === 'FINISHED' ||
      session.status === 'CANCELLED' ||
      session.currentRound !== safeRound
    ) {
      return null;
    }

    const roundState = getOrCreateRoundState(safeMatchId, safeRound);
    if (roundState.completed || roundState.finalizing) {
      return null;
    }

    roundState.finalizing = true;
    try {
      const participants = [
        ['p1', session.player1.playerId],
        ['p2', session.player2.playerId],
      ];

      for (const [slot, pid] of participants) {
        if (roundState.codes[slot] !== null) {
          continue;
        }
        const fallbackCode = await resolveFallbackCode({
          playerId: pid,
          previousCode: session.lastCodeByPlayer?.[pid] ?? null,
          db,
        });

        if (roundState.codes[slot] === null) {
          roundState.codes[slot] = fallbackCode;
          matchSocketHandler.updateSessionState(safeMatchId, {
            lockedByPlayer: { [pid]: true },
            lastCodeByPlayer: { [pid]: fallbackCode },
          });
          const allLocked =
            roundState.codes.p1 !== null && roundState.codes.p2 !== null;
          emitLocked(safeMatchId, safeRound, pid, allLocked);
        }
      }

      finalizeRoundIfReady(session, roundState, 'timer_expired');
      return roundState;
    } finally {
      roundState.finalizing = false;
    }
  }

  function handleDisconnect(socket, user) {
    const playerId = parsePositiveInt(
      user?.player_id ?? socket?.data?.user?.player_id
    );
    if (playerId === null) {
      return;
    }

    if (registry && registry.isOnline(playerId)) {
      return;
    }

    const matchId = matchSocketHandler.getActiveMatchIdForPlayer(playerId);
    if (matchId === null) {
      return;
    }

    const session = matchSocketHandler.getSession(matchId);
    if (
      !session ||
      session.status === 'FINISHED' ||
      session.status === 'CANCELLED'
    ) {
      return;
    }

    const key = graceKey(matchId, playerId);
    if (graceTimers.has(key)) {
      return;
    }

    matchSocketHandler.emitToMatch(matchId, 'match:opponent_disconnected', {
      matchId,
      playerId,
      graceSeconds,
    });

    const timer = setTimeout(() => {
      graceTimers.delete(key);

      if (registry && registry.isOnline(playerId)) {
        return;
      }

      const currentSession = matchSocketHandler.getSession(matchId);
      if (
        !currentSession ||
        currentSession.status === 'FINISHED' ||
        currentSession.status === 'CANCELLED'
      ) {
        return;
      }

      matchTimerManager?.stopTimer?.(matchId);
      clearMatchGraceTimers(matchId);
      matchSocketHandler.updateSessionState(matchId, {
        status: 'FINISHED',
        phaseEndsAt: null,
      });

      const winnerId =
        currentSession.player1.playerId === playerId
          ? currentSession.player2.playerId
          : currentSession.player1.playerId;

      if (typeof onPlayerForfeit === 'function') {
        try {
          Promise.resolve(
            onPlayerForfeit({
              matchId,
              winnerId,
              forfeitedPlayerId: playerId,
              reason: 'FORFEIT',
              session: currentSession,
            })
          ).catch((err) => {
            if (process.env.NODE_ENV !== 'test') {
              console.error('Erreur onPlayerForfeit:', err);
            }
          });
        } catch (err) {
          if (process.env.NODE_ENV !== 'test') {
            console.error('Erreur onPlayerForfeit:', err);
          }
        }
      }
    }, graceDurationMs);

    timer.unref?.();
    graceTimers.set(key, { matchId, playerId, timer });
  }

  function resetRoundLockState(matchId, nextRoundNumber) {
    const safeMatchId = parsePositiveInt(matchId);
    const safeRound = parsePositiveInt(nextRoundNumber);
    if (safeMatchId === null || safeRound === null) {
      return null;
    }

    const session = matchSocketHandler.getSession(safeMatchId);
    if (!session) {
      return null;
    }

    return matchSocketHandler.updateSessionState(safeMatchId, {
      currentRound: safeRound,
      lockedByPlayer: {
        [session.player1.playerId]: false,
        [session.player2.playerId]: false,
      },
    });
  }

  function getRoundSubmissions(matchId, roundNumber) {
    const safeMatchId = parsePositiveInt(matchId);
    const safeRound = parsePositiveInt(roundNumber);
    if (safeMatchId === null || safeRound === null) {
      return null;
    }
    return roundStates.get(roundKey(safeMatchId, safeRound)) ?? null;
  }

  function clearMatchState(matchId) {
    const safeMatchId = parsePositiveInt(matchId);
    if (safeMatchId === null) {
      return;
    }
    clearMatchGraceTimers(safeMatchId);
    for (const [key, entry] of [...roundStates.entries()]) {
      if (entry.matchId === safeMatchId) {
        roundStates.delete(key);
      }
    }
  }

  function cleanup() {
    for (const entry of graceTimers.values()) {
      clearTimeout(entry.timer);
    }
    graceTimers.clear();
    roundStates.clear();
  }

  return {
    attachSocket,
    handleCodingTimerExpired,
    handleDisconnect,
    handlePlayerReconnected,
    resetRoundLockState,
    getRoundSubmissions,
    clearMatchState,
    cleanup,
  };
}
