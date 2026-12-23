/**
 * Présence temps réel Socket.io (#188) et émotes tactiques / messages rapides
 * prédéfinis sans chat libre, avec cooldown anti-spam et mute (#192).
 */
export const PRESENCE_STATUSES = Object.freeze({
  ONLINE: 'ONLINE',
  IN_MATCH: 'IN_MATCH',
  OFFLINE: 'OFFLINE',
});

export const EMOTE_COOLDOWN_MS = 3000;

/**
 * Catalogue fermé : AUCUN message texte libre n'est autorisé.
 */
export const TACTICAL_EMOTES = Object.freeze([
  Object.freeze({
    id: 'gg',
    label: 'Bien joué !',
    icon: '🤝',
    category: 'RESPECT',
  }),
  Object.freeze({
    id: 'glhf',
    label: 'Bonne chance !',
    icon: '⚡',
    category: 'GREETING',
  }),
  Object.freeze({
    id: 'nice_move',
    label: 'Joli coup !',
    icon: '🎯',
    category: 'PRAISE',
  }),
  Object.freeze({
    id: 'close',
    label: 'C’était serré !',
    icon: '🔥',
    category: 'REACTION',
  }),
  Object.freeze({
    id: 'thinking',
    label: 'Réflexion...',
    icon: '🧠',
    category: 'STATUS',
  }),
  Object.freeze({
    id: 'rematch',
    label: 'Revanche ?',
    icon: '🔁',
    category: 'SOCIAL',
  }),
  Object.freeze({
    id: 'oops',
    label: 'Oups !',
    icon: '😅',
    category: 'REACTION',
  }),
  Object.freeze({
    id: 'wp',
    label: 'Super script !',
    icon: '💻',
    category: 'PRAISE',
  }),
]);

const EMOTE_BY_ID = new Map(TACTICAL_EMOTES.map((e) => [e.id, e]));

export function getTacticalEmoteById(emoteId) {
  if (typeof emoteId !== 'string') return null;
  return EMOTE_BY_ID.get(emoteId.trim().toLowerCase()) || null;
}

/**
 * Calcule le statut de présence temps réel d'un joueur.
 */
export function resolvePlayerPresence(
  playerId,
  { registry = null, isPlayerInActiveMatch = null } = {}
) {
  const id = Number(playerId);
  if (!Number.isInteger(id) || id <= 0) {
    return PRESENCE_STATUSES.OFFLINE;
  }
  if (
    typeof isPlayerInActiveMatch === 'function' &&
    isPlayerInActiveMatch(id)
  ) {
    return PRESENCE_STATUSES.IN_MATCH;
  }
  if (
    registry &&
    typeof registry.isOnline === 'function' &&
    registry.isOnline(id)
  ) {
    return PRESENCE_STATUSES.ONLINE;
  }
  return PRESENCE_STATUSES.OFFLINE;
}

/**
 * Gestionnaire d'émotes tactiques avec anti-spam par joueur et mute individuel.
 */
export function createEmoteService({
  cooldownMs = EMOTE_COOLDOWN_MS,
  now = () => Date.now(),
} = {}) {
  const lastSentAt = new Map();
  const mutedPlayers = new Set();

  return {
    getCatalog() {
      return TACTICAL_EMOTES;
    },

    setMuted(playerId, muted) {
      const id = Number(playerId);
      if (muted) {
        mutedPlayers.add(id);
      } else {
        mutedPlayers.delete(id);
      }
      return { playerId: id, muted: mutedPlayers.has(id) };
    },

    isMuted(playerId) {
      return mutedPlayers.has(Number(playerId));
    },

    sendEmote({ senderId, matchId = null, emoteId, customText = null }) {
      if (
        customText !== null &&
        customText !== undefined &&
        String(customText).trim() !== ''
      ) {
        return {
          ok: false,
          statusCode: 400,
          code: 'FREE_TEXT_FORBIDDEN',
          error:
            'Le chat texte libre est désactivé. Utilisez le catalogue d’émotes prédéfinies.',
        };
      }

      const emote = getTacticalEmoteById(emoteId);
      if (!emote) {
        return {
          ok: false,
          statusCode: 400,
          code: 'UNKNOWN_EMOTE',
          error: 'Émote inconnue ou hors du catalogue autorisé.',
        };
      }

      const sender = Number(senderId);
      const currentMs = now();
      const prevMs = lastSentAt.get(sender) ?? 0;
      const elapsed = currentMs - prevMs;
      if (prevMs > 0 && elapsed < cooldownMs) {
        return {
          ok: false,
          statusCode: 429,
          code: 'EMOTE_COOLDOWN',
          error: 'Veuillez patienter avant d’envoyer une nouvelle émote.',
          retryAfterMs: cooldownMs - elapsed,
        };
      }

      lastSentAt.set(sender, currentMs);
      return {
        ok: true,
        event: {
          senderId: sender,
          matchId,
          emoteId: emote.id,
          label: emote.label,
          icon: emote.icon,
          category: emote.category,
          sentAt: new Date(currentMs).toISOString(),
        },
      };
    },
  };
}

/**
 * Attache la gestion de présence et d'émotes tactiques sur un socket Socket.io.
 */
export function createPresenceSocketHandler({
  io = null,
  registry = null,
  isPlayerInActiveMatch = null,
  emoteService = createEmoteService(),
} = {}) {
  function broadcastPresence(playerId) {
    if (!io) return;
    const status = resolvePlayerPresence(playerId, {
      registry,
      isPlayerInActiveMatch,
    });
    io.emit('presence:update', { playerId: Number(playerId), status });
  }

  function attachSocket(socket, user) {
    const playerId = Number(user?.player_id);
    if (!socket || !Number.isInteger(playerId) || playerId <= 0) {
      return;
    }
    broadcastPresence(playerId);

    socket.on('emote:send', (payload = {}) => {
      if (payload?.text !== undefined || payload?.message !== undefined) {
        socket.emit('emote:error', {
          code: 'FREE_TEXT_FORBIDDEN',
          error: 'Le chat texte libre est désactivé.',
        });
        return;
      }
      const res = emoteService.sendEmote({
        senderId: playerId,
        matchId: payload?.matchId ?? null,
        emoteId: payload?.emoteId,
      });
      if (!res.ok) {
        socket.emit('emote:error', { code: res.code, error: res.error });
        return;
      }
      if (io && payload?.matchId) {
        io.to(`match:${payload.matchId}`).emit('emote:received', res.event);
      } else {
        socket.emit('emote:received', res.event);
      }
    });
  }

  return {
    attachSocket,
    broadcastPresence,
    emoteService,
  };
}
