import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { io as ioClient } from 'socket.io-client';
import { JWT_SECRET } from '../middleware/auth.js';
import * as socketModule from '../services/socketServer.js';
import {
  QUEUE_ERROR_CODES,
  QueueError,
  createMatchmakingQueue,
  createQueueValidator,
  createMatchmakingQueueController,
} from '../services/matchmakingQueue.js';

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

function createMockDb({
  activeMatchPlayerIds = [],
  classes = new Map([
    [1, { class_id: 1, name: 'Guerrier', required_mission_id: null }],
    [2, { class_id: 2, name: 'Tank', required_mission_id: 1 }],
    [3, { class_id: 3, name: 'Sniper', required_mission_id: 2 }],
  ]),
  unlocks = new Set(), // format: `${playerId}:${classId}`
  users = new Map([
    [10, { player_id: 10, username: 'Alpha', elo_rank: 1050 }],
    [20, { player_id: 20, username: 'Beta', elo_rank: 980 }],
    [30, { player_id: 30, username: 'Gamma', elo_rank: 1200 }],
  ]),
  delayMs = 0,
} = {}) {
  const queries = [];
  const activeSet = new Set(activeMatchPlayerIds);

  return {
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      const normalized = sql.replace(/\s+/g, ' ').trim();

      if (normalized.includes('FROM match')) {
        const playerId = Number(params[0]);
        return {
          rows: activeSet.has(playerId) ? [{ '?column?': 1 }] : [],
        };
      }

      if (normalized.includes('FROM class')) {
        const classId = Number(params[0]);
        const row = classes.get(classId);
        return { rows: row ? [row] : [] };
      }

      if (normalized.includes('FROM player_unlock')) {
        const key = `${Number(params[0])}:${Number(params[1])}`;
        return {
          rows: unlocks.has(key) ? [{ '?column?': 1 }] : [],
        };
      }

      if (normalized.includes('FROM "user"')) {
        const playerId = Number(params[0]);
        const row = users.get(playerId);
        return { rows: row ? [row] : [] };
      }

      throw new Error(`Requête SQL inattendue dans le mock : ${normalized}`);
    },
  };
}

describe('Sprint 7 - Issue #42 : Logique de file d’attente', () => {
  describe('Module mémoire createMatchmakingQueue', () => {
    it('ajoute en FIFO, expose queue:status conforme et maintient les positions 1-based', () => {
      let tick = 1700000000000;
      const queue = createMatchmakingQueue({
        now: () => {
          tick += 1000;
          return tick;
        },
      });

      assert.equal(queue.size(), 0);
      assert.deepEqual(queue.getStatus(1), {
        inQueue: false,
        position: null,
        classId: null,
        joinedAt: null,
      });

      const res1 = queue.enqueue({
        playerId: 1,
        username: 'Alpha',
        eloRank: 1000,
        classId: 1,
        className: 'Guerrier',
        socketId: 'sock-1',
      });

      assert.equal(queue.size(), 1);
      assert.equal(queue.has(1), true);
      assert.equal(queue.getPosition(1), 1);
      assert.equal(res1.entry.playerId, 1);
      assert.equal(res1.entry.joinedAtMs, 1700000001000);
      assert.deepEqual(res1.status, {
        inQueue: true,
        position: 1,
        classId: 1,
        joinedAt: new Date(1700000001000).toISOString(),
      });

      const res2 = queue.enqueue({
        playerId: 2,
        username: 'Beta',
        eloRank: 1050,
        classId: 2,
        className: 'Tank',
        socketId: 'sock-2',
      });

      assert.equal(queue.size(), 2);
      assert.equal(res2.status.position, 2);
      assert.deepEqual(
        queue.list().map((e) => e.playerId),
        [1, 2]
      );
    });

    it('empêche les doublons avec QueueError(ALREADY_IN_QUEUE)', () => {
      const queue = createMatchmakingQueue();
      queue.enqueue({
        playerId: 7,
        username: 'Pilot7',
        eloRank: 1000,
        classId: 1,
        className: 'Guerrier',
        socketId: 'sock-7',
      });

      assert.throws(
        () =>
          queue.enqueue({
            playerId: 7,
            username: 'Pilot7',
            eloRank: 1000,
            classId: 2,
            className: 'Tank',
            socketId: 'sock-7',
          }),
        (err) =>
          err instanceof QueueError &&
          err.code === QUEUE_ERROR_CODES.ALREADY_IN_QUEUE
      );
      assert.equal(queue.size(), 1);
    });

    it('retire un joueur avec dequeue, recalcule les positions et supporte removeMany/updateSocketId/clear', () => {
      const queue = createMatchmakingQueue();
      queue.enqueue({
        playerId: 1,
        username: 'P1',
        eloRank: 1000,
        classId: 1,
        className: 'Guerrier',
        socketId: 's1',
      });
      queue.enqueue({
        playerId: 2,
        username: 'P2',
        eloRank: 1020,
        classId: 1,
        className: 'Guerrier',
        socketId: 's2',
      });
      queue.enqueue({
        playerId: 3,
        username: 'P3',
        eloRank: 1040,
        classId: 1,
        className: 'Guerrier',
        socketId: 's3',
      });

      assert.equal(queue.updateSocketId(2, 's2-new'), true);
      assert.equal(queue.get(2).socketId, 's2-new');
      assert.equal(queue.updateSocketId(999, 'nope'), false);

      const left = queue.dequeue(1);
      assert.equal(left.removed, true);
      assert.equal(left.entry.playerId, 1);
      assert.deepEqual(left.status, {
        inQueue: false,
        position: null,
        classId: null,
        joinedAt: null,
      });

      assert.equal(queue.getPosition(1), null);
      assert.equal(queue.getPosition(2), 1);
      assert.equal(queue.getPosition(3), 2);
      assert.equal(queue.dequeue(1).removed, false);

      const removedEntries = queue.removeMany([2, 3, 999]);
      assert.deepEqual(
        removedEntries.map((e) => e.playerId),
        [2, 3]
      );
      assert.equal(queue.size(), 0);

      queue.enqueue({
        playerId: 4,
        username: 'P4',
        eloRank: 1000,
        classId: 1,
        className: 'Guerrier',
        socketId: 's4',
      });
      queue.clear();
      assert.equal(queue.size(), 0);
    });
  });

  describe('Validateur createQueueValidator (SQL paramétré)', () => {
    it('rejette un class_id invalide sans requêter la DB', async () => {
      const db = createMockDb();
      const validate = createQueueValidator({ db });

      for (const badClassId of [undefined, null, 0, -3, 1.5, 'abc', '1.0']) {
        await assert.rejects(
          () => validate({ playerId: 10, classId: badClassId }),
          (err) =>
            err instanceof QueueError &&
            err.code === QUEUE_ERROR_CODES.INVALID_CLASS
        );
      }

      assert.equal(db.queries.length, 0);
    });

    it('rejette ALREADY_IN_MATCH via le hook mémoire ou la table match', async () => {
      const dbHook = createMockDb();
      const validateHook = createQueueValidator({
        db: dbHook,
        isPlayerInActiveMatch: (playerId) => playerId === 10,
      });

      await assert.rejects(
        () => validateHook({ playerId: 10, classId: 1 }),
        (err) =>
          err instanceof QueueError &&
          err.code === QUEUE_ERROR_CODES.ALREADY_IN_MATCH
      );
      assert.equal(dbHook.queries.length, 0);

      const dbSql = createMockDb({ activeMatchPlayerIds: [10] });
      const validateSql = createQueueValidator({ db: dbSql });

      await assert.rejects(
        () => validateSql({ playerId: 10, classId: 1 }),
        (err) =>
          err instanceof QueueError &&
          err.code === QUEUE_ERROR_CODES.ALREADY_IN_MATCH
      );
      assert.equal(dbSql.queries.length, 1);
      assert.deepEqual(dbSql.queries[0].params, [10]);
      assert.match(dbSql.queries[0].sql, /\$1/);
    });

    it('rejette INVALID_CLASS si la classe est absente en DB et CLASS_LOCKED si non débloquée', async () => {
      const db = createMockDb({ unlocks: new Set() });
      const validate = createQueueValidator({ db });

      await assert.rejects(
        () => validate({ playerId: 10, classId: 999 }),
        (err) =>
          err instanceof QueueError &&
          err.code === QUEUE_ERROR_CODES.INVALID_CLASS
      );

      await assert.rejects(
        () => validate({ playerId: 10, classId: 2 }),
        (err) =>
          err instanceof QueueError &&
          err.code === QUEUE_ERROR_CODES.CLASS_LOCKED
      );

      for (const q of db.queries) {
        assert.match(q.sql, /\$1/);
      }
    });

    it('valide une classe gratuite ou débloquée et retourne les infos joueur/classe', async () => {
      const db = createMockDb({ unlocks: new Set(['10:2']) });
      const validate = createQueueValidator({ db });

      const freeRes = await validate({ playerId: 20, classId: 1 });
      assert.deepEqual(freeRes, {
        classId: 1,
        className: 'Guerrier',
        eloRank: 980,
        username: 'Beta',
      });

      const unlockedRes = await validate({ playerId: 10, classId: 2 });
      assert.deepEqual(unlockedRes, {
        classId: 2,
        className: 'Tank',
        eloRank: 1050,
        username: 'Alpha',
      });
    });
  });

  describe('Intégration Socket.io réelle (createMatchmakingQueueController)', () => {
    it('gère queue:join, file FIFO, doublons concurrents, erreurs et queue:leave', async () => {
      const { httpServer, url } = await startHttpServer();
      const db = createMockDb({
        unlocks: new Set(['10:2']),
        activeMatchPlayerIds: [30],
        delayMs: 25,
      });
      const joinedCallbacks = [];
      const leftCallbacks = [];

      let controller = null;
      const { io } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        onConnection(socket, user) {
          controller?.attachSocket(socket, user);
        },
        onDisconnect(socket, user) {
          controller?.handleDisconnect(socket, user);
        },
      });

      const queue = createMatchmakingQueue();
      controller = createMatchmakingQueueController({
        io,
        queue,
        db,
        onQueueJoined(entry) {
          joinedCallbacks.push(entry);
        },
        onQueueLeft(entry, reason) {
          leftCallbacks.push({ playerId: entry.playerId, reason });
        },
      });

      const clients = [];
      try {
        const c1 = await connectClient(
          url,
          createSignedToken({ player_id: 10, username: 'Alpha' })
        );
        const c2 = await connectClient(
          url,
          createSignedToken({ player_id: 20, username: 'Beta' })
        );
        const c3 = await connectClient(
          url,
          createSignedToken({ player_id: 30, username: 'Gamma' })
        );
        clients.push(c1, c2, c3);

        // Doublon concurrent pendant la validation async
        const status1Promise = waitForEvent(c1, 'queue:status');
        const errDupPromise = waitForEvent(c1, 'socket:error');
        c1.emit('queue:join', { class_id: 2 });
        c1.emit('queue:join', { class_id: 2 });

        const [status1, errDup] = await Promise.all([
          status1Promise,
          errDupPromise,
        ]);
        assert.equal(status1.inQueue, true);
        assert.equal(status1.position, 1);
        assert.equal(status1.classId, 2);
        assert.equal(typeof status1.joinedAt, 'string');
        assert.equal(errDup.code, 'ALREADY_IN_QUEUE');
        assert.equal(queue.size(), 1);
        assert.equal(joinedCallbacks.length, 1);

        // Doublon une fois déjà en file
        const errDup2Promise = waitForEvent(c1, 'socket:error');
        c1.emit('queue:join', { class_id: 1 });
        const errDup2 = await errDup2Promise;
        assert.equal(errDup2.code, 'ALREADY_IN_QUEUE');

        // Classe verrouillée pour joueur 20 (Tank non débloqué)
        const errLockedPromise = waitForEvent(c2, 'socket:error');
        c2.emit('queue:join', { class_id: 2 });
        const errLocked = await errLockedPromise;
        assert.equal(errLocked.code, 'CLASS_LOCKED');

        // Joueur 30 déjà en match actif
        const errInMatchPromise = waitForEvent(c3, 'socket:error');
        c3.emit('queue:join', { class_id: 1 });
        const errInMatch = await errInMatchPromise;
        assert.equal(errInMatch.code, 'ALREADY_IN_MATCH');

        // Joueur 20 rejoint avec Guerrier (classe 1) -> position 2
        const status2Promise = waitForEvent(c2, 'queue:status');
        c2.emit('queue:join', { class_id: 1 });
        const status2 = await status2Promise;
        assert.equal(status2.inQueue, true);
        assert.equal(status2.position, 2);
        assert.equal(status2.classId, 1);

        // Joueur 10 quitte avec queue:leave -> joueur 20 passe position 1
        const c1LeavePromise = waitForEvent(
          c1,
          'queue:status',
          (s) => s.inQueue === false
        );
        const c2PromotePromise = waitForEvent(
          c2,
          'queue:status',
          (s) => s.inQueue === true && s.position === 1
        );
        c1.emit('queue:leave', {});
        const [c1Leave, c2Promote] = await Promise.all([
          c1LeavePromise,
          c2PromotePromise,
        ]);
        assert.deepEqual(c1Leave, {
          inQueue: false,
          position: null,
          classId: null,
          joinedAt: null,
        });
        assert.equal(c2Promote.position, 1);
        assert.equal(queue.size(), 1);
        assert.deepEqual(leftCallbacks, [
          { playerId: 10, reason: 'queue:leave' },
        ]);
      } finally {
        await closeAll({ httpServer, io, clients });
      }
    });

    it('nettoie la file à la déconnexion, notifie les suivants et préserve la file lors d’une reconnexion', async () => {
      const { httpServer, url } = await startHttpServer();
      const db = createMockDb();
      const leftReasons = [];
      let controller = null;

      const { io, registry } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        onConnection(socket, user) {
          controller?.attachSocket(socket, user);
        },
        onDisconnect(socket, user) {
          controller?.handleDisconnect(socket, user);
        },
      });

      const queue = createMatchmakingQueue();
      controller = createMatchmakingQueueController({
        io,
        registry,
        queue,
        db,
        onQueueLeft(entry, reason) {
          leftReasons.push({ playerId: entry.playerId, reason });
        },
      });

      const clients = [];
      try {
        const token10 = createSignedToken({ player_id: 10, username: 'Alpha' });
        const token20 = createSignedToken({ player_id: 20, username: 'Beta' });

        const c1 = await connectClient(url, token10);
        const c2 = await connectClient(url, token20);
        clients.push(c1, c2);

        const s1Promise = waitForEvent(c1, 'queue:status');
        c1.emit('queue:join', { class_id: 1 });
        await s1Promise;

        const s2Promise = waitForEvent(c2, 'queue:status');
        c2.emit('queue:join', { class_id: 1 });
        const s2 = await s2Promise;
        assert.equal(s2.position, 2);

        // Reconnexion du joueur 10 avec un nouveau socket : ne doit PAS le retirer de la file
        const c1OldDisconnected = new Promise((resolve) =>
          c1.once('disconnect', resolve)
        );
        const c1New = await connectClient(url, token10);
        clients.push(c1New);
        await c1OldDisconnected;
        await new Promise((resolve) => setTimeout(resolve, 40));

        assert.equal(queue.has(10), true);
        assert.equal(queue.get(10).socketId, c1New.id);
        assert.equal(queue.size(), 2);

        // Déconnexion réelle du joueur 10 -> retrait automatique + promotion du joueur 20 en position 1
        const c2PromotePromise = waitForEvent(
          c2,
          'queue:status',
          (s) => s.inQueue === true && s.position === 1
        );
        c1New.disconnect();
        const c2Promote = await c2PromotePromise;

        assert.equal(c2Promote.position, 1);
        assert.equal(queue.has(10), false);
        assert.equal(queue.size(), 1);
        assert.deepEqual(leftReasons, [{ playerId: 10, reason: 'disconnect' }]);
      } finally {
        await closeAll({ httpServer, io, clients });
      }
    });

    it('n’enfile pas un joueur qui se déconnecte pendant la validation DB asynchrone', async () => {
      const { httpServer, url } = await startHttpServer();
      const db = createMockDb({ delayMs: 80 });
      let controller = null;

      const { io, registry } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        onConnection(socket, user) {
          controller?.attachSocket(socket, user);
        },
        onDisconnect(socket, user) {
          controller?.handleDisconnect(socket, user);
        },
      });

      const queue = createMatchmakingQueue();
      controller = createMatchmakingQueueController({
        io,
        registry,
        queue,
        db,
      });

      const clients = [];
      try {
        const c1 = await connectClient(
          url,
          createSignedToken({ player_id: 10, username: 'Alpha' })
        );
        clients.push(c1);

        c1.emit('queue:join', { class_id: 1 });
        await new Promise((resolve) => setTimeout(resolve, 20));
        c1.disconnect();

        await new Promise((resolve) => setTimeout(resolve, 150));
        assert.equal(queue.size(), 0);
        assert.equal(queue.has(10), false);
      } finally {
        await closeAll({ httpServer, io, clients });
      }
    });
  });

  describe('Contrat socketServer.js (SOCKET_ERROR_CODES)', () => {
    it('expose tous les codes d’erreur normalisés de v1-contracts.md', () => {
      for (const code of [
        'AUTH_MISSING',
        'AUTH_INVALID',
        'ALREADY_IN_QUEUE',
        'ALREADY_IN_MATCH',
        'INVALID_CLASS',
        'CLASS_LOCKED',
        'MATCH_NOT_FOUND',
        'NOT_IN_MATCH',
        'ROUND_LOCKED',
        'INVALID_CODE',
      ]) {
        assert.equal(socketModule.SOCKET_ERROR_CODES[code], code);
      }
    });
  });
});
