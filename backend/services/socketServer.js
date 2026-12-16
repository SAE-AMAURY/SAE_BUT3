import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '../middleware/auth.js';
import { createCorsOptions } from '../middleware/corsConfig.js';
import { createSocketRegistry } from './socketRegistry.js';

export const SOCKET_ERROR_CODES = Object.freeze({
  AUTH_MISSING: 'AUTH_MISSING',
  AUTH_INVALID: 'AUTH_INVALID',
  ALREADY_IN_QUEUE: 'ALREADY_IN_QUEUE',
  ALREADY_IN_MATCH: 'ALREADY_IN_MATCH',
  INVALID_CLASS: 'INVALID_CLASS',
  CLASS_LOCKED: 'CLASS_LOCKED',
  MATCH_NOT_FOUND: 'MATCH_NOT_FOUND',
  NOT_IN_MATCH: 'NOT_IN_MATCH',
  ROUND_LOCKED: 'ROUND_LOCKED',
  INVALID_CODE: 'INVALID_CODE',
});

export function getPlayerRoom(playerId) {
  return `player:${playerId}`;
}

export function getMatchRoom(matchId) {
  return `match:${matchId}`;
}

function createAuthError(code) {
  const err = new Error(code);
  err.data = { code };
  return err;
}

/**
 * Extrait le jeton JWT depuis handshake.auth.token ou l'en-tête Authorization Bearer.
 */
export function extractSocketToken(socket) {
  const authToken = socket?.handshake?.auth?.token;
  if (typeof authToken === 'string' && authToken.trim()) {
    const trimmed = authToken.trim();
    return trimmed.startsWith('Bearer ')
      ? trimmed.slice('Bearer '.length).trim() || null
      : trimmed;
  }

  const authHeader = socket?.handshake?.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const extracted = authHeader.slice('Bearer '.length).trim();
    return extracted || null;
  }

  return null;
}

/**
 * Middleware Socket.io vérifiant le JWT au handshake (Issue #46).
 */
export function createSocketAuthMiddleware({ jwtSecret = JWT_SECRET } = {}) {
  return (socket, next) => {
    const token = extractSocketToken(socket);
    if (!token) {
      return next(createAuthError(SOCKET_ERROR_CODES.AUTH_MISSING));
    }

    try {
      const decoded = jwt.verify(token, jwtSecret);
      const playerId = Number(decoded?.player_id);
      if (!Number.isInteger(playerId) || playerId <= 0) {
        return next(createAuthError(SOCKET_ERROR_CODES.AUTH_INVALID));
      }

      socket.data.user = {
        player_id: playerId,
        username:
          typeof decoded.username === 'string' ? decoded.username : null,
      };
      return next();
    } catch {
      return next(createAuthError(SOCKET_ERROR_CODES.AUTH_INVALID));
    }
  };
}

/**
 * Initialise et configure l'instance Socket.io sur le serveur HTTP Express.
 */
export function createSocketServer(
  httpServer,
  {
    corsOrigin = process.env.CORS_ORIGIN,
    jwtSecret = JWT_SECRET,
    registry = createSocketRegistry(),
    onConnection = null,
    onDisconnect = null,
  } = {}
) {
  const io = new Server(httpServer, {
    cors: createCorsOptions(corsOrigin),
    maxHttpBufferSize: 128 * 1024,
  });

  io.use(createSocketAuthMiddleware({ jwtSecret }));

  io.on('connection', (socket) => {
    const user = socket.data.user;
    const { previousSocketId } = registry.register(user, socket.id);

    if (previousSocketId) {
      const previousSocket = io.sockets.sockets.get(previousSocketId);
      if (previousSocket) {
        previousSocket.disconnect(true);
      }
    }

    socket.join(getPlayerRoom(user.player_id));

    if (typeof onConnection === 'function') {
      onConnection(socket, user);
    }

    socket.on('disconnect', (reason) => {
      const removed = registry.unregisterBySocketId(socket.id);
      if (typeof onDisconnect === 'function') {
        onDisconnect(socket, removed ?? user, reason);
      }
    });
  });

  return { io, registry };
}
