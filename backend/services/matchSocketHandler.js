import {
  SOCKET_ERROR_CODES,
  getMatchRoom,
  getPlayerRoom,
} from './socketServer.js';
import {
  isPlainObject,
  SOCKET_SECURITY_ERROR_CODES,
} from '../middleware/socketSecurity.js';
import { buildMatchFoundPayload } from './matchmakingService.js';
import { isV2Engine } from './engine/CombatLoop.js';

export const DEFAULT_READY_TIMEOUT_MS = 10000;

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
 * Construit le snapshot `match:state` conforme à v1-contracts.md §1.3 pour un joueur donné.
 */
export function buildMatchStateSnapshot(session, playerId) {
  const safePlayerId = parsePositiveInt(playerId);
  const p1Id = session?.player1?.playerId;
  const p2Id = session?.player2?.playerId;
  const opponentId = safePlayerId === p1Id ? p2Id : p1Id;

  const snapshot = {
    matchId: session.matchId,
    status: session.status,
    currentRound: session.currentRound,
    scores: {
      p1: Number(session.scores?.p1 ?? 0),
      p2: Number(session.scores?.p2 ?? 0),
    },
    phaseEndsAt: session.phaseEndsAt ?? null,
    locked: Boolean(session.lockedByPlayer?.[safePlayerId]),
    opponentLocked: Boolean(session.lockedByPlayer?.[opponentId]),
    lastCode: session.lastCodeByPlayer?.[safePlayerId] ?? null,
  };

  if (isV2Engine(session?.engineVersion) || session?.status === 'LOADOUT') {
    snapshot.engineVersion = session.engineVersion ?? '2.0.0';
    snapshot.loadoutLocked = Boolean(
      session.loadoutLockedByPlayer?.[safePlayerId]
    );
    snapshot.opponentLoadoutLocked = Boolean(
      session.loadoutLockedByPlayer?.[opponentId]
    );
    const yourLoadout = session.loadoutByPlayer?.[safePlayerId];
    snapshot.yourLoadout = Array.isArray(yourLoadout) ? [...yourLoadout] : [];
  }

  if (session?.apiPolymorphism?.enabled === true) {
    snapshot.apiPolymorphism = session.apiPolymorphism;
  }

  return snapshot;
}

/**
 * Gestionnaire des rooms `match:<id>`, de `match:found`, `match:ready` et `match:reconnect` (Issue #47).
 */
export function createMatchSocketHandler({
  io,
  registry = null,
  readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
  onBothPlayersReady = null,
  onPlayerReconnected = null,
  getMatchStateSnapshot = null,
} = {}) {
  const sessions = new Map();
  const playerToMatch = new Map();

  function findActiveSocket(playerId) {
    if (!io?.sockets?.sockets) {
      return null;
    }
    if (registry) {
      const socketId = registry.getSocketId(playerId);
      return socketId ? (io.sockets.sockets.get(socketId) ?? null) : null;
    }
    for (const sock of io.sockets.sockets.values()) {
      if (parsePositiveInt(sock?.data?.user?.player_id) === playerId) {
        return sock;
      }
    }
    return null;
  }

  function joinPlayerToMatchRoom(playerId, matchId) {
    const socket = findActiveSocket(playerId);
    if (socket) {
      socket.join(getMatchRoom(matchId));
    }
  }

  function emitMatchState(session, playerId) {
    const snapshot =
      typeof getMatchStateSnapshot === 'function'
        ? getMatchStateSnapshot(session, playerId)
        : buildMatchStateSnapshot(session, playerId);
    io.to(getPlayerRoom(playerId)).emit('match:state', snapshot);
  }

  function triggerReadyIfNeeded(session, trigger) {
    if (!session || session.started || !sessions.has(session.matchId)) {
      return;
    }
    session.started = true;
    if (session.readyTimer) {
      clearTimeout(session.readyTimer);
      session.readyTimer = null;
    }

    if (typeof onBothPlayersReady === 'function') {
      Promise.resolve(onBothPlayersReady(session, { trigger })).catch((err) => {
        if (process.env.NODE_ENV !== 'test') {
          console.error('Erreur onBothPlayersReady:', err);
        }
      });
    }
  }

  function resolveAndAuthorizeSession(socket, playerId, rawMatchId) {
    const matchId = parsePositiveInt(rawMatchId);
    const session = matchId !== null ? (sessions.get(matchId) ?? null) : null;

    if (!session) {
      socket.emit('socket:error', {
        code: SOCKET_ERROR_CODES.MATCH_NOT_FOUND,
        message: 'Match introuvable ou terminé.',
      });
      return null;
    }

    if (
      session.player1.playerId !== playerId &&
      session.player2.playerId !== playerId
    ) {
      socket.emit('socket:error', {
        code: SOCKET_ERROR_CODES.NOT_IN_MATCH,
        message: 'Vous ne participez pas à ce match.',
      });
      return null;
    }

    return session;
  }

  function registerMatch(matchEvent) {
    const match = matchEvent?.match;
    const player1 = matchEvent?.player1;
    const player2 = matchEvent?.player2;
    const map = matchEvent?.map ?? { width: 10, height: 6, obstacles: [] };

    const matchId = parsePositiveInt(match?.match_id);
    const p1Id = parsePositiveInt(player1?.playerId);
    const p2Id = parsePositiveInt(player2?.playerId);

    if (matchId === null || p1Id === null || p2Id === null) {
      throw new Error(
        'Données de match invalides pour registerMatch (matchId, player1, player2 requis).'
      );
    }

    const session = {
      matchId,
      match,
      player1,
      player2,
      map,
      engineVersion: match.engine_version ?? '1.0.0',
      status: match.status ?? 'CODING',
      currentRound: Number(match.current_round ?? 1),
      scores: {
        p1: Number(match.score_p1 ?? 0),
        p2: Number(match.score_p2 ?? 0),
      },
      phaseEndsAt: null,
      lockedByPlayer: { [p1Id]: false, [p2Id]: false },
      lastCodeByPlayer: { [p1Id]: null, [p2Id]: null },
      loadoutLockedByPlayer: { [p1Id]: false, [p2Id]: false },
      loadoutByPlayer: {
        [p1Id]: Array.isArray(match.p1_loadout) ? [...match.p1_loadout] : [],
        [p2Id]: Array.isArray(match.p2_loadout) ? [...match.p2_loadout] : [],
      },
      readyPlayers: new Set(),
      started: false,
      readyTimer: null,
    };

    sessions.set(matchId, session);
    playerToMatch.set(p1Id, matchId);
    playerToMatch.set(p2Id, matchId);

    joinPlayerToMatchRoom(p1Id, matchId);
    joinPlayerToMatchRoom(p2Id, matchId);

    const p1Payload =
      matchEvent.payloads?.p1 ??
      buildMatchFoundPayload({ match, self: player1, opponent: player2, map });
    const p2Payload =
      matchEvent.payloads?.p2 ??
      buildMatchFoundPayload({ match, self: player2, opponent: player1, map });

    io.to(getPlayerRoom(p1Id)).emit('match:found', p1Payload);
    io.to(getPlayerRoom(p2Id)).emit('match:found', p2Payload);

    if (Number.isFinite(readyTimeoutMs) && readyTimeoutMs > 0) {
      session.readyTimer = setTimeout(() => {
        triggerReadyIfNeeded(session, 'timeout');
      }, readyTimeoutMs);
      session.readyTimer.unref?.();
    }

    return session;
  }

  function attachSocket(socket, user) {
    const playerId = parsePositiveInt(
      user?.player_id ?? socket?.data?.user?.player_id
    );
    if (playerId === null) {
      return;
    }

    const activeMatchId = playerToMatch.get(playerId) ?? null;
    if (activeMatchId !== null && sessions.has(activeMatchId)) {
      socket.join(getMatchRoom(activeMatchId));
    }

    socket.on('match:ready', (payload = {}) => {
      if (payload !== undefined && !isPlainObject(payload)) {
        socket.emit('socket:error', {
          code: SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD,
          message: 'Charge utile match:ready invalide.',
        });
        return;
      }

      const session = resolveAndAuthorizeSession(
        socket,
        playerId,
        payload?.matchId
      );
      if (!session) {
        return;
      }

      if (
        payload?.roomId !== undefined &&
        payload.roomId !== getMatchRoom(session.matchId)
      ) {
        socket.emit('socket:error', {
          code: SOCKET_ERROR_CODES.NOT_IN_MATCH,
          message: 'Vous ne participez pas à cette salle.',
        });
        return;
      }

      socket.join(getMatchRoom(session.matchId));
      session.readyPlayers.add(playerId);
      emitMatchState(session, playerId);

      if (
        session.readyPlayers.has(session.player1.playerId) &&
        session.readyPlayers.has(session.player2.playerId)
      ) {
        triggerReadyIfNeeded(session, 'both_ready');
      }
    });

    socket.on('match:reconnect', async (payload = {}) => {
      if (payload !== undefined && !isPlainObject(payload)) {
        socket.emit('socket:error', {
          code: SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD,
          message: 'Charge utile match:reconnect invalide.',
        });
        return;
      }

      const session = resolveAndAuthorizeSession(
        socket,
        playerId,
        payload?.matchId
      );
      if (!session) {
        return;
      }

      if (
        payload?.roomId !== undefined &&
        payload.roomId !== getMatchRoom(session.matchId)
      ) {
        socket.emit('socket:error', {
          code: SOCKET_ERROR_CODES.NOT_IN_MATCH,
          message: 'Vous ne participez pas à cette salle.',
        });
        return;
      }

      socket.join(getMatchRoom(session.matchId));

      if (typeof onPlayerReconnected === 'function') {
        try {
          await onPlayerReconnected(session, playerId);
        } catch (err) {
          if (process.env.NODE_ENV !== 'test') {
            console.error('Erreur onPlayerReconnected:', err);
          }
        }
      }

      emitMatchState(session, playerId);
    });
  }

  function updateSessionState(matchId, patch = {}) {
    const safeMatchId = parsePositiveInt(matchId);
    const session =
      safeMatchId !== null ? (sessions.get(safeMatchId) ?? null) : null;
    if (!session) {
      return null;
    }

    if (typeof patch.status === 'string') {
      session.status = patch.status;
    }
    if (Number.isInteger(patch.currentRound) && patch.currentRound >= 1) {
      session.currentRound = patch.currentRound;
    }
    if (patch.scores && typeof patch.scores === 'object') {
      session.scores = {
        ...session.scores,
        ...patch.scores,
      };
    }
    if ('phaseEndsAt' in patch) {
      session.phaseEndsAt = patch.phaseEndsAt;
    }
    if (patch.lockedByPlayer && typeof patch.lockedByPlayer === 'object') {
      session.lockedByPlayer = {
        ...session.lockedByPlayer,
        ...patch.lockedByPlayer,
      };
    }
    if (patch.lastCodeByPlayer && typeof patch.lastCodeByPlayer === 'object') {
      session.lastCodeByPlayer = {
        ...session.lastCodeByPlayer,
        ...patch.lastCodeByPlayer,
      };
    }
    if (
      patch.loadoutLockedByPlayer &&
      typeof patch.loadoutLockedByPlayer === 'object'
    ) {
      session.loadoutLockedByPlayer = {
        ...session.loadoutLockedByPlayer,
        ...patch.loadoutLockedByPlayer,
      };
    }
    if (patch.loadoutByPlayer && typeof patch.loadoutByPlayer === 'object') {
      session.loadoutByPlayer = {
        ...session.loadoutByPlayer,
        ...patch.loadoutByPlayer,
      };
    }

    return session;
  }

  function unregisterMatch(matchId) {
    const safeMatchId = parsePositiveInt(matchId);
    const session =
      safeMatchId !== null ? (sessions.get(safeMatchId) ?? null) : null;
    if (!session) {
      return false;
    }

    if (session.readyTimer) {
      clearTimeout(session.readyTimer);
      session.readyTimer = null;
    }

    if (playerToMatch.get(session.player1.playerId) === safeMatchId) {
      playerToMatch.delete(session.player1.playerId);
    }
    if (playerToMatch.get(session.player2.playerId) === safeMatchId) {
      playerToMatch.delete(session.player2.playerId);
    }

    sessions.delete(safeMatchId);
    io?.in?.(getMatchRoom(safeMatchId))?.socketsLeave?.(
      getMatchRoom(safeMatchId)
    );
    return true;
  }

  function emitToMatch(matchId, eventName, payload) {
    const safeMatchId = parsePositiveInt(matchId);
    if (safeMatchId === null) {
      return;
    }
    io.to(getMatchRoom(safeMatchId)).emit(eventName, payload);
  }

  function getSession(matchId) {
    const safeMatchId = parsePositiveInt(matchId);
    return safeMatchId !== null ? (sessions.get(safeMatchId) ?? null) : null;
  }

  function getActiveMatchIdForPlayer(playerId) {
    const safePlayerId = parsePositiveInt(playerId);
    return safePlayerId !== null
      ? (playerToMatch.get(safePlayerId) ?? null)
      : null;
  }

  function isPlayerInActiveMatch(playerId) {
    return getActiveMatchIdForPlayer(playerId) !== null;
  }

  function cleanup() {
    for (const matchId of [...sessions.keys()]) {
      unregisterMatch(matchId);
    }
  }

  return {
    registerMatch,
    attachSocket,
    updateSessionState,
    unregisterMatch,
    emitToMatch,
    getSession,
    getActiveMatchIdForPlayer,
    isPlayerInActiveMatch,
    cleanup,
  };
}
