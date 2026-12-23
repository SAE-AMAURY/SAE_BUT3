/**
 * Garde-fous de sécurité Socket.io (Issue #165) :
 * validation de forme/taille des payloads et throttling par socket/utilisateur.
 */

export const SOCKET_SECURITY_ERROR_CODES = Object.freeze({
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  RATE_LIMITED: 'RATE_LIMITED',
});

export const MAX_SOCKET_TOKEN_LENGTH = 4096;
export const MAX_EVENT_NAME_LENGTH = 64;

const EVENT_NAME_REGEX = /^[a-z0-9:_-]+$/i;
const MATCH_ROOM_ID_REGEX = /^match:[1-9]\d*$/;
const MAX_LOADOUT_ITEMS = 5;
const MAX_LOADOUT_STRING_LENGTH = 40;

export const DEFAULT_SOCKET_PAYLOAD_LIMITS = Object.freeze({
  'queue:join': 2048,
  'queue:leave': 512,
  'match:ready': 1024,
  'match:reconnect': 1024,
  'match:select_loadout': 1024,
  'round:submit_code': 64 * 1024,
  default: 4096,
});

export const DEFAULT_SOCKET_RATE_LIMITS = Object.freeze({
  windowMs: 10000,
  maxEvents: 30,
  disconnectThreshold: 3,
  maxEntries: 10000,
  perEventLimits: Object.freeze({
    'queue:join': 5,
    'queue:leave': 10,
    'match:ready': 10,
    'match:reconnect': 10,
    'match:select_loadout': 10,
    'round:submit_code': 10,
  }),
});

function parsePositiveInt(rawValue, fallback) {
  if (
    rawValue === undefined ||
    rawValue === null ||
    rawValue === '' ||
    typeof rawValue === 'boolean'
  ) {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

/**
 * Vérifie qu'une valeur est un objet simple JSON (hors null, tableau, prototype custom).
 */
export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Estime la taille UTF-8 sérialisée d'un payload. Retourne Infinity si non sérialisable.
 */
export function estimatePayloadBytes(payload) {
  try {
    const serialized = JSON.stringify(payload);
    if (typeof serialized !== 'string') {
      return Infinity;
    }
    return Buffer.byteLength(serialized, 'utf8');
  } catch {
    return Infinity;
  }
}

/**
 * Valide la forme d'un champ roomId (ex. "match:42").
 */
export function validateRoomIdField(roomId) {
  if (typeof roomId !== 'string' || roomId.length > MAX_EVENT_NAME_LENGTH) {
    return false;
  }
  return MATCH_ROOM_ID_REGEX.test(roomId);
}

/**
 * Valide la forme d'un champ loadout (1 à 5 éléments uniques, IDs entiers ou codes sorts).
 */
export function validateLoadoutField(loadout) {
  if (
    !Array.isArray(loadout) ||
    loadout.length < 1 ||
    loadout.length > MAX_LOADOUT_ITEMS
  ) {
    return false;
  }

  const seen = new Set();
  for (const item of loadout) {
    if (typeof item === 'number') {
      if (!Number.isInteger(item) || item <= 0) {
        return false;
      }
      const key = `n:${item}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      continue;
    }

    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed || trimmed.length > MAX_LOADOUT_STRING_LENGTH) {
        return false;
      }
      const key = `s:${trimmed}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      continue;
    }

    return false;
  }

  return true;
}

/**
 * Valide la structure, le nom d'événement, le type et la taille d'un paquet Socket.io.
 */
export function validateSocketPacket(
  packet,
  { payloadLimits = DEFAULT_SOCKET_PAYLOAD_LIMITS } = {}
) {
  if (!Array.isArray(packet) || packet.length < 1 || packet.length > 3) {
    return {
      valid: false,
      code: SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD,
      message: 'Format de paquet Socket.io invalide.',
    };
  }

  const eventName = packet[0];
  if (
    typeof eventName !== 'string' ||
    !eventName ||
    eventName.length > MAX_EVENT_NAME_LENGTH ||
    !EVENT_NAME_REGEX.test(eventName)
  ) {
    return {
      valid: false,
      code: SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD,
      message: 'Nom d’événement Socket.io invalide.',
    };
  }

  const hasPayload = packet.length >= 2 && typeof packet[1] !== 'function';
  if (!hasPayload || packet[1] === undefined) {
    return { valid: true, eventName, payload: undefined };
  }

  const payload = packet[1];
  if (!isPlainObject(payload)) {
    return {
      valid: false,
      code: SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD,
      message: 'Charge utile d’événement invalide.',
    };
  }

  const maxBytes =
    payloadLimits?.[eventName] ??
    payloadLimits?.default ??
    DEFAULT_SOCKET_PAYLOAD_LIMITS.default;
  if (estimatePayloadBytes(payload) > maxBytes) {
    return {
      valid: false,
      code: SOCKET_SECURITY_ERROR_CODES.PAYLOAD_TOO_LARGE,
      message: 'Charge utile d’événement trop volumineuse.',
    };
  }

  if (payload.roomId !== undefined && !validateRoomIdField(payload.roomId)) {
    return {
      valid: false,
      code: SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD,
      message: 'Identifiant de salle invalide.',
    };
  }

  if (payload.loadout !== undefined && !validateLoadoutField(payload.loadout)) {
    return {
      valid: false,
      code: SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD,
      message: 'Configuration de loadout invalide.',
    };
  }

  return { valid: true, eventName, payload };
}

/**
 * Résout la configuration du throttling Socket.io depuis l'environnement et les surcharges.
 */
export function resolveSocketRateLimitConfig(
  env = process.env,
  overrides = {}
) {
  const windowMs = parsePositiveInt(
    overrides?.windowMs ?? env?.SOCKET_RATE_LIMIT_WINDOW_MS,
    DEFAULT_SOCKET_RATE_LIMITS.windowMs
  );
  const maxEvents = parsePositiveInt(
    overrides?.maxEvents ?? env?.SOCKET_RATE_LIMIT_MAX_EVENTS,
    DEFAULT_SOCKET_RATE_LIMITS.maxEvents
  );
  const disconnectThreshold = parsePositiveInt(
    overrides?.disconnectThreshold ??
      env?.SOCKET_RATE_LIMIT_DISCONNECT_THRESHOLD,
    DEFAULT_SOCKET_RATE_LIMITS.disconnectThreshold
  );
  const maxEntries = parsePositiveInt(
    overrides?.maxEntries,
    DEFAULT_SOCKET_RATE_LIMITS.maxEntries
  );
  const perEventLimits = {
    ...DEFAULT_SOCKET_RATE_LIMITS.perEventLimits,
    ...(isPlainObject(overrides?.perEventLimits)
      ? overrides.perEventLimits
      : {}),
  };

  return {
    windowMs,
    maxEvents,
    disconnectThreshold,
    maxEntries,
    perEventLimits,
  };
}

/**
 * Construit un limiteur de débit par fenêtre fixe à double clé (socket + player).
 */
export function createSocketRateLimiter({
  now = () => Date.now(),
  env = process.env,
  ...overrides
} = {}) {
  const config = resolveSocketRateLimitConfig(env, overrides);
  const buckets = new Map();
  const violationCounts = new Map();

  function pruneIfNeeded(currentMs) {
    if (buckets.size < config.maxEntries) {
      return;
    }

    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= currentMs) {
        buckets.delete(key);
        violationCounts.delete(key);
      }
    }

    while (buckets.size >= config.maxEntries) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      buckets.delete(oldestKey);
      violationCounts.delete(oldestKey);
    }
  }

  function incrementBucket(key, limit, currentMs) {
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= currentMs) {
      pruneIfNeeded(currentMs);
      const created = {
        count: 1,
        resetAt: currentMs + config.windowMs,
      };
      buckets.set(key, created);
      return {
        allowed: created.count <= limit,
        retryAfterMs: Math.max(0, created.resetAt - currentMs),
      };
    }

    existing.count += 1;
    return {
      allowed: existing.count <= limit,
      retryAfterMs: Math.max(0, existing.resetAt - currentMs),
    };
  }

  return {
    consume({ socketId, playerId, eventName } = {}) {
      const currentMs = Number(now());
      const checks = [];

      if (typeof socketId === 'string' && socketId) {
        checks.push([`socket:${socketId}`, config.maxEvents]);
      }
      if (Number.isInteger(playerId) && playerId > 0) {
        checks.push([`player:${playerId}`, config.maxEvents]);
      }

      const eventLimit =
        typeof eventName === 'string' &&
        Number.isInteger(config.perEventLimits[eventName]) &&
        config.perEventLimits[eventName] > 0
          ? config.perEventLimits[eventName]
          : null;

      if (eventLimit !== null) {
        if (typeof socketId === 'string' && socketId) {
          checks.push([`socket:${socketId}:${eventName}`, eventLimit]);
        }
        if (Number.isInteger(playerId) && playerId > 0) {
          checks.push([`player:${playerId}:${eventName}`, eventLimit]);
        }
      }

      let blockedRetryAfterMs = 0;
      for (const [key, limit] of checks) {
        const result = incrementBucket(key, limit, currentMs);
        if (!result.allowed) {
          blockedRetryAfterMs = Math.max(
            blockedRetryAfterMs,
            result.retryAfterMs
          );
        }
      }

      if (blockedRetryAfterMs === 0) {
        return {
          allowed: true,
          retryAfterMs: 0,
          violations: 0,
          shouldDisconnect: false,
        };
      }

      const violationKey =
        typeof socketId === 'string' && socketId
          ? `socket:${socketId}`
          : `player:${playerId}`;
      const nextViolations = (violationCounts.get(violationKey) ?? 0) + 1;
      violationCounts.set(violationKey, nextViolations);

      return {
        allowed: false,
        retryAfterMs: blockedRetryAfterMs,
        violations: nextViolations,
        shouldDisconnect: nextViolations >= config.disconnectThreshold,
      };
    },

    clearSocket(socketId) {
      if (typeof socketId !== 'string' || !socketId) {
        return;
      }
      const prefix = `socket:${socketId}`;
      for (const key of [...buckets.keys()]) {
        if (key === prefix || key.startsWith(`${prefix}:`)) {
          buckets.delete(key);
        }
      }
      violationCounts.delete(prefix);
    },

    reset() {
      buckets.clear();
      violationCounts.clear();
    },

    size() {
      return buckets.size;
    },

    getConfig() {
      return {
        ...config,
        perEventLimits: { ...config.perEventLimits },
      };
    },
  };
}

/**
 * Construit un garde `socket.use(...)` appliquant validation de paquet et throttling.
 */
export function createSocketPacketGuard({
  rateLimiter = createSocketRateLimiter(),
  payloadLimits = DEFAULT_SOCKET_PAYLOAD_LIMITS,
} = {}) {
  return (socket, packet, next) => {
    const validation = validateSocketPacket(packet, { payloadLimits });
    if (!validation.valid) {
      socket.emit('socket:error', {
        code: validation.code,
        message: validation.message,
      });
      return;
    }

    const rateResult = rateLimiter.consume({
      socketId: socket?.id,
      playerId: socket?.data?.user?.player_id,
      eventName: validation.eventName,
    });

    if (!rateResult.allowed) {
      socket.emit('socket:error', {
        code: SOCKET_SECURITY_ERROR_CODES.RATE_LIMITED,
        message: 'Trop de messages envoyés. Veuillez patienter.',
        retryAfterMs: rateResult.retryAfterMs,
      });
      if (rateResult.shouldDisconnect) {
        socket.disconnect(true);
      }
      return;
    }

    next();
  };
}
