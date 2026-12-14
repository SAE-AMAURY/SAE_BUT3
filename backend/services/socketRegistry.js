/**
 * Registre en mémoire reliant chaque joueur authentifié (player_id) à son socket actif.
 * Issue #46 : Configuration Socket.io.
 */
function normalizePlayerId(rawPlayerId) {
  const parsed = Number(rawPlayerId);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error('Identifiant de joueur invalide pour le registre socket.');
  }
  return parsed;
}

/**
 * Construit un registre thread-safe (dans l'event loop) playerId <-> socketId.
 */
export function createSocketRegistry() {
  const playerToSocket = new Map();
  const socketToPlayer = new Map();

  return {
    register(player, socketId) {
      const playerId = normalizePlayerId(player?.player_id);
      if (typeof socketId !== 'string' || !socketId) {
        throw new Error('Identifiant de socket invalide.');
      }

      const previousSocketId = playerToSocket.get(playerId) ?? null;
      if (previousSocketId && previousSocketId !== socketId) {
        socketToPlayer.delete(previousSocketId);
      }

      const entry = {
        player_id: playerId,
        username: player.username ?? null,
      };

      playerToSocket.set(playerId, socketId);
      socketToPlayer.set(socketId, entry);

      return {
        previousSocketId:
          previousSocketId && previousSocketId !== socketId
            ? previousSocketId
            : null,
        player: entry,
      };
    },

    unregisterBySocketId(socketId) {
      const entry = socketToPlayer.get(socketId);
      if (!entry) {
        return null;
      }
      socketToPlayer.delete(socketId);

      if (playerToSocket.get(entry.player_id) === socketId) {
        playerToSocket.delete(entry.player_id);
      }
      return entry;
    },

    getSocketId(playerId) {
      const normalized = Number(playerId);
      if (!Number.isInteger(normalized) || normalized <= 0) {
        return null;
      }
      return playerToSocket.get(normalized) ?? null;
    },

    getPlayerBySocketId(socketId) {
      return socketToPlayer.get(socketId) ?? null;
    },

    isOnline(playerId) {
      return this.getSocketId(playerId) !== null;
    },

    getOnlinePlayerIds() {
      return [...playerToSocket.keys()];
    },

    size() {
      return playerToSocket.size;
    },
  };
}
