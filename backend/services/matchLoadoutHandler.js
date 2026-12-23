import { SOCKET_ERROR_CODES } from './socketServer.js';
import {
  isPlainObject,
  SOCKET_SECURITY_ERROR_CODES,
} from '../middleware/socketSecurity.js';
import { getDefaultLoadout, validateLoadout } from './engine/spells.js';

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
 * Gestionnaire de la phase pré-match LOADOUT (v2-contracts.md §5.5, Issue #149).
 * Chaque joueur sélectionne 2 à 3 sorts distincts parmi les 5 de sa classe.
 */
export function createMatchLoadoutHandler({
  matchSocketHandler,
  matchTimerManager = null,
  matchRepository = null,
  onBothLoadoutsLocked = null,
} = {}) {
  const completedMatches = new Set();

  function emitLoadoutLocked(matchId, playerId, allLocked) {
    matchSocketHandler.emitToMatch(matchId, 'match:loadout_locked', {
      matchId,
      playerId,
      allLocked,
    });
  }

  function finalizeLoadoutPhase(session, trigger) {
    const matchId = session.matchId;
    if (
      completedMatches.has(matchId) ||
      session.status === 'FINISHED' ||
      session.status === 'CANCELLED'
    ) {
      return false;
    }

    const p1Id = session.player1.playerId;
    const p2Id = session.player2.playerId;
    const p1Loadout = session.loadoutByPlayer?.[p1Id] ?? [];
    const p2Loadout = session.loadoutByPlayer?.[p2Id] ?? [];

    completedMatches.add(matchId);
    matchTimerManager?.stopTimer?.(matchId);

    if (typeof onBothLoadoutsLocked === 'function') {
      try {
        Promise.resolve(
          onBothLoadoutsLocked({
            matchId,
            loadouts: {
              p1: [...p1Loadout],
              p2: [...p2Loadout],
            },
            trigger,
            session,
          })
        ).catch((err) => {
          if (process.env.NODE_ENV !== 'test') {
            console.error('Erreur onBothLoadoutsLocked:', err);
          }
        });
      } catch (err) {
        if (process.env.NODE_ENV !== 'test') {
          console.error('Erreur onBothLoadoutsLocked:', err);
        }
      }
    }

    return true;
  }

  async function persistLoadoutSafe(matchId, slot, spells) {
    if (typeof matchRepository?.savePlayerLoadout !== 'function') {
      return;
    }
    try {
      await matchRepository.savePlayerLoadout(matchId, slot, spells);
    } catch (err) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur persistance loadout:', err);
      }
    }
  }

  function attachSocket(socket, user) {
    const playerId = parsePositiveInt(
      user?.player_id ?? socket?.data?.user?.player_id
    );
    if (playerId === null) {
      return;
    }

    socket.on('match:select_loadout', async (payload = {}) => {
      if (!isPlainObject(payload)) {
        socket.emit('socket:error', {
          code: SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD,
          message: 'Charge utile match:select_loadout invalide.',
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

      if (
        completedMatches.has(matchId) ||
        session.status !== 'LOADOUT' ||
        Boolean(session.loadoutLockedByPlayer?.[playerId])
      ) {
        socket.emit('socket:error', {
          code: SOCKET_ERROR_CODES.LOADOUT_LOCKED,
          message: 'La sélection de loadout est déjà verrouillée.',
        });
        return;
      }

      const player = playerId === p1Id ? session.player1 : session.player2;
      const rawSpells =
        payload.spells !== undefined ? payload.spells : payload.loadout;
      const validation = validateLoadout(player.className, rawSpells);

      if (!validation.valid) {
        socket.emit('socket:error', {
          code: SOCKET_ERROR_CODES.INVALID_LOADOUT,
          message: 'Loadout invalide (2 à 3 sorts distincts de votre classe).',
        });
        return;
      }

      const slot = playerId === p1Id ? 1 : 2;
      matchSocketHandler.updateSessionState(matchId, {
        loadoutByPlayer: { [playerId]: [...validation.spells] },
        loadoutLockedByPlayer: { [playerId]: true },
      });

      await persistLoadoutSafe(matchId, slot, validation.spells);

      const currentSession = matchSocketHandler.getSession(matchId) ?? session;
      const allLocked =
        Boolean(currentSession.loadoutLockedByPlayer?.[p1Id]) &&
        Boolean(currentSession.loadoutLockedByPlayer?.[p2Id]);

      emitLoadoutLocked(matchId, playerId, allLocked);

      if (allLocked) {
        finalizeLoadoutPhase(currentSession, 'all_locked');
      }
    });
  }

  async function handleLoadoutTimerExpired({ matchId } = {}) {
    const safeMatchId = parsePositiveInt(matchId);
    if (safeMatchId === null) {
      return null;
    }

    const session = matchSocketHandler.getSession(safeMatchId);
    if (
      !session ||
      completedMatches.has(safeMatchId) ||
      session.status !== 'LOADOUT'
    ) {
      return null;
    }

    const p1Id = session.player1.playerId;
    const p2Id = session.player2.playerId;
    const participants = [
      [1, session.player1],
      [2, session.player2],
    ];

    for (const [slot, player] of participants) {
      if (session.loadoutLockedByPlayer?.[player.playerId]) {
        continue;
      }
      const defaults = getDefaultLoadout(player.className);
      matchSocketHandler.updateSessionState(safeMatchId, {
        loadoutByPlayer: { [player.playerId]: [...defaults] },
        loadoutLockedByPlayer: { [player.playerId]: true },
      });
      await persistLoadoutSafe(safeMatchId, slot, defaults);

      const currentSession =
        matchSocketHandler.getSession(safeMatchId) ?? session;
      const allLocked =
        Boolean(currentSession.loadoutLockedByPlayer?.[p1Id]) &&
        Boolean(currentSession.loadoutLockedByPlayer?.[p2Id]);
      emitLoadoutLocked(safeMatchId, player.playerId, allLocked);
    }

    const latest = matchSocketHandler.getSession(safeMatchId) ?? session;
    finalizeLoadoutPhase(latest, 'timer_expired');
    return {
      p1: [...(latest.loadoutByPlayer?.[p1Id] ?? [])],
      p2: [...(latest.loadoutByPlayer?.[p2Id] ?? [])],
    };
  }

  function clearMatchState(matchId) {
    const safeMatchId = parsePositiveInt(matchId);
    if (safeMatchId !== null) {
      completedMatches.delete(safeMatchId);
    }
  }

  function cleanup() {
    completedMatches.clear();
  }

  return {
    attachSocket,
    handleLoadoutTimerExpired,
    clearMatchState,
    cleanup,
  };
}
