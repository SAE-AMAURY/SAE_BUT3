import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { io as ioClient } from 'socket.io-client';
import { JWT_SECRET } from '../middleware/auth.js';
import {
  SOCKET_SECURITY_ERROR_CODES,
  MAX_SOCKET_TOKEN_LENGTH,
  isPlainObject,
  validateRoomIdField,
  validateLoadoutField,
  validateSocketPacket,
  createSocketRateLimiter,
} from '../middleware/socketSecurity.js';
import {
  createSocketAuthMiddleware,
  createSocketServer,
} from '../services/socketServer.js';
import {
  createMatchmakingQueue,
  createMatchmakingQueueController,
} from '../services/matchmakingQueue.js';
import { createMatchSocketHandler } from '../services/matchSocketHandler.js';
import { createMatchSubmissionHandler } from '../services/matchSubmissionHandler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const auditDocPath = path.resolve(__dirname, '../../docs/SECURITY_AUDIT.md');

function createSignedToken(payload, options = { expiresIn: '1h' }) {
  return jwt.sign(payload, JWT_SECRET, options);
}

async function startHttpServer() {
  const httpServer = http.createServer((req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const { port } = httpServer.address();
  return { httpServer, url: `http://127.0.0.1:${port}` };
}

async function closeAll({ httpServer, io, clients = [] }) {
  for (const client of clients) {
    if (client && client.connected) {
      client.disconnect();
    } else if (client) {
      client.close();
    }
  }
  if (io) {
    await new Promise((resolve) => io.close(() => resolve()));
  }
  if (httpServer && httpServer.listening) {
    await new Promise((resolve) => httpServer.close(() => resolve()));
  }
}

function connectClient(url, token) {
  return new Promise((resolve, reject) => {
    const client = ioClient(url, {
      auth: { token },
      reconnection: false,
      timeout: 3000,
      transports: ['websocket'],
    });
    const onConnect = () => {
      cleanup();
      resolve(client);
    };
    const onError = (err) => {
      cleanup();
      client.close();
      reject(err);
    };
    const cleanup = () => {
      client.off('connect', onConnect);
      client.off('connect_error', onError);
    };
    client.on('connect', onConnect);
    client.on('connect_error', onError);
  });
}

function waitForEvent(client, eventName, predicate = null, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off(eventName, handler);
      reject(new Error(`Timeout en attendant l'événement ${eventName}`));
    }, timeoutMs);

    const handler = (payload) => {
      if (predicate && !predicate(payload)) {
        return;
      }
      clearTimeout(timer);
      client.off(eventName, handler);
      resolve(payload);
    };

    client.on(eventName, handler);
  });
}

function createSampleMatchEvent(matchId = 501) {
  return {
    match: {
      match_id: matchId,
      player_1_id: 10,
      player_2_id: 20,
      score_p1: 0,
      score_p2: 0,
      status: 'CODING',
      current_round: 1,
    },
    player1: {
      playerId: 10,
      username: 'Alpha',
      eloRank: 1050,
      classId: 1,
      className: 'Guerrier',
    },
    player2: {
      playerId: 20,
      username: 'Beta',
      eloRank: 1020,
      classId: 3,
      className: 'Sniper',
    },
    map: { width: 10, height: 6, obstacles: [] },
  };
}

describe('Issue #165 : Durcissement sécurité Socket.io', () => {
  describe('Handshake JWT & immutabilité de socket.data.user', () => {
    it('refuse un secret faible ou absent en production via resolveJwtSecret', () => {
      assert.throws(() => {
        createSocketAuthMiddleware({ env: { NODE_ENV: 'production' } });
      }, /JWT_SECRET/);

      assert.throws(() => {
        createSocketAuthMiddleware({
          env: { NODE_ENV: 'production', JWT_SECRET: 'short' },
        });
      }, /JWT_SECRET/);
    });

    it('rejette un token surdimensionné et gèle socket.data.user', () => {
      const middleware = createSocketAuthMiddleware({ jwtSecret: JWT_SECRET });
      const oversized = 'a'.repeat(MAX_SOCKET_TOKEN_LENGTH + 1);
      let errOversized = null;

      middleware(
        { handshake: { auth: { token: oversized }, headers: {} }, data: {} },
        (err) => {
          errOversized = err;
        }
      );
      assert.equal(errOversized?.message, 'AUTH_INVALID');

      const token = createSignedToken({ player_id: 12, username: 'Secure' });
      const sock = {
        handshake: { auth: { token }, headers: {} },
        data: {},
      };
      let nextErr = 'unset';
      middleware(sock, (err) => {
        nextErr = err;
      });
      assert.equal(nextErr, undefined);
      assert.equal(Object.isFrozen(sock.data.user), true);
      assert.throws(() => {
        sock.data.user.player_id = 999;
      });
    });
  });

  describe('Validation des payloads (socketSecurity.js)', () => {
    it('valide les objets simples, roomId et loadout', () => {
      assert.equal(isPlainObject({ a: 1 }), true);
      assert.equal(isPlainObject(null), false);
      assert.equal(isPlainObject(['a']), false);
      assert.equal(isPlainObject('str'), false);

      assert.equal(validateRoomIdField('match:501'), true);
      assert.equal(validateRoomIdField('match:0'), false);
      assert.equal(validateRoomIdField('player:10'), false);
      assert.equal(validateRoomIdField('match:abc'), false);

      assert.equal(validateLoadoutField([1, 2, 3]), true);
      assert.equal(validateLoadoutField(['strike', 'dash']), true);
      assert.equal(validateLoadoutField([]), false);
      assert.equal(validateLoadoutField([1, 1]), false);
      assert.equal(validateLoadoutField([1, 2, 3, 4, 5, 6]), false);
      assert.equal(validateLoadoutField([0]), false);
      assert.equal(validateLoadoutField(['x'.repeat(41)]), false);
    });

    it('rejette les paquets invalides ou trop volumineux', () => {
      const badType = validateSocketPacket(['queue:join', 'not-an-object']);
      assert.equal(badType.valid, false);
      assert.equal(badType.code, SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD);

      const badArray = validateSocketPacket(['match:ready', [1, 2]]);
      assert.equal(badArray.valid, false);
      assert.equal(badArray.code, SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD);

      const badRoom = validateSocketPacket([
        'match:ready',
        { matchId: 501, roomId: 'player:10' },
      ]);
      assert.equal(badRoom.valid, false);
      assert.equal(badRoom.code, SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD);

      const badLoadout = validateSocketPacket([
        'queue:join',
        { class_id: 1, loadout: [1, 1] },
      ]);
      assert.equal(badLoadout.valid, false);
      assert.equal(
        badLoadout.code,
        SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD
      );

      const tooBig = validateSocketPacket([
        'queue:join',
        { class_id: 1, extra: 'x'.repeat(3000) },
      ]);
      assert.equal(tooBig.valid, false);
      assert.equal(tooBig.code, SOCKET_SECURITY_ERROR_CODES.PAYLOAD_TOO_LARGE);

      const valid = validateSocketPacket([
        'match:ready',
        { matchId: 501, roomId: 'match:501' },
      ]);
      assert.equal(valid.valid, true);
      assert.equal(valid.eventName, 'match:ready');
    });
  });

  describe('Throttling anti-flood (createSocketRateLimiter)', () => {
    it('bloque après la limite, survit à une reconnexion et demande déconnexion après abus', () => {
      let currentMs = 1000;
      const limiter = createSocketRateLimiter({
        now: () => currentMs,
        windowMs: 10000,
        maxEvents: 3,
        disconnectThreshold: 2,
        perEventLimits: { 'queue:join': 3 },
      });

      assert.equal(
        limiter.consume({
          socketId: 's1',
          playerId: 7,
          eventName: 'queue:join',
        }).allowed,
        true
      );
      assert.equal(
        limiter.consume({
          socketId: 's1',
          playerId: 7,
          eventName: 'queue:join',
        }).allowed,
        true
      );
      assert.equal(
        limiter.consume({
          socketId: 's1',
          playerId: 7,
          eventName: 'queue:join',
        }).allowed,
        true
      );

      const firstBlock = limiter.consume({
        socketId: 's1',
        playerId: 7,
        eventName: 'queue:join',
      });
      assert.equal(firstBlock.allowed, false);
      assert.equal(firstBlock.shouldDisconnect, false);
      assert.ok(firstBlock.retryAfterMs > 0);

      const secondBlock = limiter.consume({
        socketId: 's1',
        playerId: 7,
        eventName: 'queue:join',
      });
      assert.equal(secondBlock.allowed, false);
      assert.equal(secondBlock.shouldDisconnect, true);

      // Reconnexion avec un nouveau socketId : le playerId reste bloqué dans la fenêtre
      limiter.clearSocket('s1');
      const reconnectAttempt = limiter.consume({
        socketId: 's2',
        playerId: 7,
        eventName: 'queue:join',
      });
      assert.equal(reconnectAttempt.allowed, false);

      // Après expiration de la fenêtre, l'accès redevient autorisé
      currentMs += 10001;
      assert.equal(
        limiter.consume({
          socketId: 's2',
          playerId: 7,
          eventName: 'queue:join',
        }).allowed,
        true
      );
    });
  });

  describe('Intégration Socket.io réelle : usurpation, ownership & flood', () => {
    it('ignore les player_id forgés, vérifie ownership/roomId et rejette les payloads invalides', async () => {
      const { httpServer, url } = await startHttpServer();
      const queue = createMatchmakingQueue();
      let queueController = null;
      let matchSocketHandler = null;
      let matchSubmissionHandler = null;

      const { io, registry } = createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        rateLimitOptions: {
          windowMs: 10000,
          maxEvents: 20,
          disconnectThreshold: 5,
        },
        onConnection(socket, user) {
          queueController.attachSocket(socket, user);
          matchSocketHandler.attachSocket(socket, user);
          matchSubmissionHandler.attachSocket(socket, user);
        },
      });

      queueController = createMatchmakingQueueController({
        io,
        registry,
        queue,
        validator: async ({ classId }) => ({
          classId,
          className: 'Guerrier',
          eloRank: 1000,
          username: 'RealAlpha',
        }),
      });
      matchSocketHandler = createMatchSocketHandler({ io, registry });
      matchSubmissionHandler = createMatchSubmissionHandler({
        matchSocketHandler,
        registry,
      });

      const clients = [];
      try {
        const c10 = await connectClient(
          url,
          createSignedToken({ player_id: 10, username: 'Alpha' })
        );
        const c99 = await connectClient(
          url,
          createSignedToken({ player_id: 99, username: 'Intruder' })
        );
        clients.push(c10, c99);

        // Usurpation de player_id sur queue:join
        const statusPromise = waitForEvent(c10, 'queue:status');
        c10.emit('queue:join', {
          class_id: 1,
          playerId: 99,
          player_id: 99,
          username: 'Spoofed',
        });
        await statusPromise;
        assert.equal(queue.has(10), true);
        assert.equal(queue.has(99), false);

        // Payload malformé rejeté sans crash
        const badPayloadErr = waitForEvent(c10, 'socket:error');
        c10.emit('queue:join', 'invalid-payload');
        assert.equal((await badPayloadErr).code, 'INVALID_PAYLOAD');

        // Enregistre un match entre 10 et 20
        matchSocketHandler.registerMatch(createSampleMatchEvent(501));

        // L'intrus 99 tente d'accéder ou soumettre au nom de 10
        const readyDenied = waitForEvent(c99, 'socket:error');
        c99.emit('match:ready', { matchId: 501, playerId: 10 });
        assert.equal((await readyDenied).code, 'NOT_IN_MATCH');

        const reconnectDenied = waitForEvent(c99, 'socket:error');
        c99.emit('match:reconnect', { matchId: 501, player_id: 10 });
        assert.equal((await reconnectDenied).code, 'NOT_IN_MATCH');

        const submitDenied = waitForEvent(c99, 'socket:error');
        c99.emit('round:submit_code', {
          matchId: 501,
          roundNumber: 1,
          playerId: 10,
          code_content: 'def on_tick(g):\n    g.wait()',
        });
        assert.equal((await submitDenied).code, 'NOT_IN_MATCH');

        // Joueur 10 envoie un roomId incohérent pour le match 501
        const badRoomMatch = waitForEvent(c10, 'socket:error');
        c10.emit('match:ready', { matchId: 501, roomId: 'match:999' });
        assert.equal((await badRoomMatch).code, 'NOT_IN_MATCH');

        const session = matchSocketHandler.getSession(501);
        assert.equal(session.readyPlayers.size, 0);
        assert.equal(session.lockedByPlayer[10], false);
      } finally {
        matchSubmissionHandler.cleanup();
        matchSocketHandler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });

    it('renvoie RATE_LIMITED et déconnecte un socket en flood', async () => {
      const { httpServer, url } = await startHttpServer();
      const { io } = createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        rateLimitOptions: {
          windowMs: 10000,
          maxEvents: 2,
          disconnectThreshold: 2,
        },
        onConnection(socket) {
          socket.on('ping:test', () => {
            socket.emit('pong:test', { ok: true });
          });
        },
      });

      const clients = [];
      try {
        const client = await connectClient(
          url,
          createSignedToken({ player_id: 42, username: 'Flooder' })
        );
        clients.push(client);

        const errors = [];
        client.on('socket:error', (err) => errors.push(err));
        const disconnected = waitForEvent(client, 'disconnect');

        client.emit('ping:test', {});
        client.emit('ping:test', {});
        client.emit('ping:test', {});
        client.emit('ping:test', {});

        await disconnected;
        assert.ok(errors.some((e) => e.code === 'RATE_LIMITED'));
        assert.ok(errors.every((e) => e.retryAfterMs > 0));
      } finally {
        await closeAll({ httpServer, io, clients });
      }
    });
  });

  describe('Checklist docs/SECURITY_AUDIT.md Section 3', () => {
    it('marque comme complétés tous les points de la Section 3', () => {
      const content = fs.readFileSync(auditDocPath, 'utf8');
      const sectionMatch = content.match(
        /## 3\. Audit Socket\.io[\s\S]*?(?=## 4\.)/
      );
      assert.ok(sectionMatch, 'Section 3 introuvable dans SECURITY_AUDIT.md');
      assert.equal(sectionMatch[0].includes('- [ ]'), false);
      const checkedCount = (sectionMatch[0].match(/- \[x\]/g) || []).length;
      assert.equal(checkedCount, 5);
    });
  });
});
