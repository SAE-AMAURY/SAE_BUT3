import { pool } from '../db/pool.js';
import { getPlayerRoom } from './socketServer.js';
import {
  isPlainObject,
  SOCKET_SECURITY_ERROR_CODES,
} from '../middleware/socketSecurity.js';

import {
  DEFAULT_MATCH_MODE,
  isOnlineQueueMode,
  normalizeMatchMode,
} from './matchModes.js';

export const QUEUE_ERROR_CODES = Object.freeze({
  ALREADY_IN_QUEUE: 'ALREADY_IN_QUEUE',
  ALREADY_IN_MATCH: 'ALREADY_IN_MATCH',
  INVALID_CLASS: 'INVALID_CLASS',
  CLASS_LOCKED: 'CLASS_LOCKED',
  INVALID_MODE: 'INVALID_MODE',
});

const EMPTY_QUEUE_STATUS = Object.freeze({
  inQueue: false,
  position: null,
  classId: null,
  joinedAt: null,
});

/**
 * Erreur métier normalisée de file d'attente (alignée sur v1-contracts.md §1.4).
 */
export class QueueError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'QueueError';
    this.code = code;
  }
}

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

function normalizePlayerId(rawPlayerId) {
  const parsed = parsePositiveInt(rawPlayerId);
  if (parsed === null) {
    throw new Error('Identifiant de joueur invalide pour la file d’attente.');
  }
  return parsed;
}

/**
 * Construit le store en mémoire FIFO de la file d'attente matchmaking (Issue #42).
 */
export function createMatchmakingQueue({ now = () => Date.now() } = {}) {
  const entries = new Map();

  function getPosition(playerId) {
    const parsed = parsePositiveInt(playerId);
    if (parsed === null || !entries.has(parsed)) {
      return null;
    }
    const targetMode = entries.get(parsed).mode ?? DEFAULT_MATCH_MODE;
    let index = 0;
    for (const [id, entry] of entries.entries()) {
      if ((entry.mode ?? DEFAULT_MATCH_MODE) !== targetMode) {
        continue;
      }
      index += 1;
      if (id === parsed) {
        return index;
      }
    }
    return null;
  }

  function getStatus(playerId) {
    const parsed = parsePositiveInt(playerId);
    if (parsed === null || !entries.has(parsed)) {
      return { ...EMPTY_QUEUE_STATUS };
    }
    const entry = entries.get(parsed);
    const status = {
      inQueue: true,
      position: getPosition(parsed),
      classId: entry.classId,
      joinedAt: entry.joinedAt,
    };
    if (entry.hasExplicitMode) {
      status.mode = entry.mode;
    }
    return status;
  }

  return {
    enqueue({
      playerId,
      username = null,
      eloRank = 1000,
      classId,
      className = null,
      socketId = null,
      joinedAtMs = null,
      mode = null,
    }) {
      const safePlayerId = normalizePlayerId(playerId);
      const safeClassId = parsePositiveInt(classId);
      if (safeClassId === null) {
        throw new QueueError(
          QUEUE_ERROR_CODES.INVALID_CLASS,
          'Identifiant de classe invalide.'
        );
      }

      const hasExplicitMode =
        mode !== null && mode !== undefined && mode !== '';
      let resolvedMode = DEFAULT_MATCH_MODE;
      if (hasExplicitMode) {
        if (!isOnlineQueueMode(mode)) {
          throw new QueueError(
            QUEUE_ERROR_CODES.INVALID_MODE,
            'Mode de file invalide (attendu : CASUAL ou RANKED).'
          );
        }
        resolvedMode = normalizeMatchMode(mode);
      }

      if (entries.has(safePlayerId)) {
        throw new QueueError(
          QUEUE_ERROR_CODES.ALREADY_IN_QUEUE,
          'Vous êtes déjà dans la file d’attente.'
        );
      }

      const resolvedJoinedAtMs =
        joinedAtMs !== null &&
        joinedAtMs !== undefined &&
        Number.isFinite(Number(joinedAtMs))
          ? Number(joinedAtMs)
          : Number(now());
      const parsedElo = Number(eloRank);
      const entry = {
        playerId: safePlayerId,
        username: typeof username === 'string' ? username : null,
        eloRank: Number.isFinite(parsedElo) ? parsedElo : 1000,
        classId: safeClassId,
        className: typeof className === 'string' ? className : null,
        socketId: typeof socketId === 'string' && socketId ? socketId : null,
        joinedAt: new Date(resolvedJoinedAtMs).toISOString(),
        joinedAtMs: resolvedJoinedAtMs,
        mode: resolvedMode,
        hasExplicitMode,
      };

      entries.set(safePlayerId, entry);
      return {
        entry,
        status: getStatus(safePlayerId),
      };
    },

    dequeue(playerId) {
      const parsed = parsePositiveInt(playerId);
      if (parsed === null || !entries.has(parsed)) {
        return {
          removed: false,
          entry: null,
          status: { ...EMPTY_QUEUE_STATUS },
        };
      }

      const entry = entries.get(parsed);
      entries.delete(parsed);

      return {
        removed: true,
        entry,
        status: { ...EMPTY_QUEUE_STATUS },
      };
    },

    removeMany(playerIds = []) {
      const removed = [];
      for (const rawId of playerIds) {
        const res = this.dequeue(rawId);
        if (res.removed) {
          removed.push(res.entry);
        }
      }
      return removed;
    },

    has(playerId) {
      const parsed = parsePositiveInt(playerId);
      return parsed !== null && entries.has(parsed);
    },

    get(playerId) {
      const parsed = parsePositiveInt(playerId);
      return parsed !== null ? (entries.get(parsed) ?? null) : null;
    },

    getPosition,
    getStatus,

    updateSocketId(playerId, socketId) {
      const parsed = parsePositiveInt(playerId);
      if (
        parsed === null ||
        !entries.has(parsed) ||
        typeof socketId !== 'string' ||
        !socketId
      ) {
        return false;
      }
      const existing = entries.get(parsed);
      existing.socketId = socketId;
      return true;
    },

    list() {
      return [...entries.values()];
    },

    size() {
      return entries.size;
    },

    clear() {
      entries.clear();
    },
  };
}

/**
 * Construit le validateur d'entrée en file d'attente (match actif, classe et déblocage).
 */
export function createQueueValidator({
  db = pool,
  isPlayerInActiveMatch = null,
} = {}) {
  return async ({ playerId, classId }) => {
    const safePlayerId = normalizePlayerId(playerId);
    const safeClassId = parsePositiveInt(classId);

    if (safeClassId === null) {
      throw new QueueError(
        QUEUE_ERROR_CODES.INVALID_CLASS,
        'Identifiant de classe invalide.'
      );
    }

    if (typeof isPlayerInActiveMatch === 'function') {
      const activeInMemory = await isPlayerInActiveMatch(safePlayerId);
      if (activeInMemory) {
        throw new QueueError(
          QUEUE_ERROR_CODES.ALREADY_IN_MATCH,
          'Vous participez déjà à un match en cours.'
        );
      }
    }

    const activeMatchRes = await db.query(
      `SELECT 1
       FROM match
       WHERE (player_1_id = $1 OR player_2_id = $1)
         AND status IN ('LOADOUT', 'CODING', 'SIMULATING', 'INTERMISSION')
       LIMIT 1`,
      [safePlayerId]
    );
    if (activeMatchRes.rows.length > 0) {
      throw new QueueError(
        QUEUE_ERROR_CODES.ALREADY_IN_MATCH,
        'Vous participez déjà à un match en cours.'
      );
    }

    const classRes = await db.query(
      'SELECT class_id, name, required_mission_id FROM class WHERE class_id = $1',
      [safeClassId]
    );
    if (classRes.rows.length === 0) {
      throw new QueueError(
        QUEUE_ERROR_CODES.INVALID_CLASS,
        'Classe introuvable.'
      );
    }

    const classRow = classRes.rows[0];
    if (classRow.required_mission_id !== null) {
      const unlockRes = await db.query(
        'SELECT 1 FROM player_unlock WHERE player_id = $1 AND unlocked_class_id = $2',
        [safePlayerId, safeClassId]
      );
      if (unlockRes.rows.length === 0) {
        throw new QueueError(
          QUEUE_ERROR_CODES.CLASS_LOCKED,
          'Classe verrouillée : mission requise non complétée.'
        );
      }
    }

    const userRes = await db.query(
      'SELECT player_id, username, elo_rank FROM "user" WHERE player_id = $1',
      [safePlayerId]
    );
    const userRow = userRes.rows[0] ?? null;
    const rawElo = Number(userRow?.elo_rank);

    return {
      classId: classRow.class_id,
      className: classRow.name,
      eloRank: Number.isFinite(rawElo) ? rawElo : 1000,
      username: typeof userRow?.username === 'string' ? userRow.username : null,
    };
  };
}

/**
 * Contrôleur Socket.io gérant `queue:join`, `queue:leave` et le nettoyage sur déconnexion (Issue #42).
 */
export function createMatchmakingQueueController({
  io,
  registry = null,
  queue = createMatchmakingQueue(),
  db = pool,
  validator = null,
  isPlayerInActiveMatch = null,
  onQueueJoined = null,
  onQueueLeft = null,
} = {}) {
  const validateJoin =
    validator ?? createQueueValidator({ db, isPlayerInActiveMatch });
  const pendingJoins = new Set();

  function emitQueueStatus(playerId, status) {
    io.to(getPlayerRoom(playerId)).emit('queue:status', status);
  }

  function snapshotPositions() {
    const positions = new Map();
    const counters = new Map();
    const list = queue.list();
    for (const entry of list) {
      const m = entry.mode ?? DEFAULT_MATCH_MODE;
      const next = (counters.get(m) ?? 0) + 1;
      counters.set(m, next);
      positions.set(entry.playerId, next);
    }
    return positions;
  }

  function notifyPositionUpdates(previousPositions) {
    const remaining = queue.list();
    const counters = new Map();
    for (const entry of remaining) {
      const m = entry.mode ?? DEFAULT_MATCH_MODE;
      const nextPosition = (counters.get(m) ?? 0) + 1;
      counters.set(m, nextPosition);
      if (previousPositions.get(entry.playerId) !== nextPosition) {
        const status = {
          inQueue: true,
          position: nextPosition,
          classId: entry.classId,
          joinedAt: entry.joinedAt,
        };
        if (entry.hasExplicitMode) {
          status.mode = entry.mode;
        }
        emitQueueStatus(entry.playerId, status);
      }
    }
  }

  function leaveQueue(playerId, reason) {
    const previousPositions = snapshotPositions();
    const { removed, entry, status } = queue.dequeue(playerId);
    if (!removed) {
      return false;
    }

    if (reason === 'queue:leave') {
      emitQueueStatus(playerId, status);
    }

    notifyPositionUpdates(previousPositions);

    if (typeof onQueueLeft === 'function') {
      onQueueLeft(entry, reason);
    }
    return true;
  }

  function attachSocket(socket, user) {
    const playerId = parsePositiveInt(
      user?.player_id ?? socket?.data?.user?.player_id
    );
    if (playerId === null) {
      return;
    }

    if (queue.has(playerId)) {
      queue.updateSocketId(playerId, socket.id);
    }

    socket.on('queue:join', async (payload = {}) => {
      if (payload !== undefined && !isPlainObject(payload)) {
        socket.emit('socket:error', {
          code: SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD,
          message: 'Charge utile queue:join invalide.',
        });
        return;
      }

      if (queue.has(playerId) || pendingJoins.has(playerId)) {
        socket.emit('socket:error', {
          code: QUEUE_ERROR_CODES.ALREADY_IN_QUEUE,
          message: 'Vous êtes déjà dans la file d’attente.',
        });
        return;
      }

      pendingJoins.add(playerId);
      try {
        const validated = await validateJoin({
          playerId,
          classId: payload?.class_id,
        });

        const currentSocketId = registry
          ? registry.getSocketId(playerId)
          : null;
        const stillConnected = registry
          ? currentSocketId === socket.id && socket.connected
          : socket.connected;

        if (!stillConnected) {
          return;
        }

        const { entry, status } = queue.enqueue({
          playerId,
          username: validated.username ?? user?.username ?? null,
          eloRank: validated.eloRank,
          classId: validated.classId,
          className: validated.className,
          socketId: currentSocketId ?? socket.id,
          mode: payload?.mode ?? null,
        });

        emitQueueStatus(playerId, status);

        if (typeof onQueueJoined === 'function') {
          onQueueJoined(entry, status);
        }
      } catch (err) {
        if (err instanceof QueueError) {
          socket.emit('socket:error', {
            code: err.code,
            message: err.message,
          });
          return;
        }

        if (process.env.NODE_ENV !== 'test') {
          console.error('Erreur queue:join:', err);
        }
        socket.emit('socket:error', {
          code: 'INTERNAL_ERROR',
          message: 'Impossible de rejoindre la file d’attente.',
        });
      } finally {
        pendingJoins.delete(playerId);
      }
    });

    socket.on('queue:leave', () => {
      leaveQueue(playerId, 'queue:leave');
    });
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

    if (!registry) {
      const existing = queue.get(playerId);
      if (existing && existing.socketId && existing.socketId !== socket.id) {
        return;
      }
    }

    leaveQueue(playerId, 'disconnect');
  }

  return {
    queue,
    attachSocket,
    handleDisconnect,
    leaveQueue,
    notifyPositionUpdates,
    snapshotPositions,
  };
}
