import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { io as ioClient } from 'socket.io-client';
import { JWT_SECRET } from '../middleware/auth.js';
import * as socketModule from '../services/socketServer.js';
import {
  createMatchmakingQueue,
  createMatchmakingQueueController,
} from '../services/matchmakingQueue.js';
import {
  buildMatchFoundPayload,
  createMatchmakingService,
} from '../services/matchmakingService.js';
import {
  DEFAULT_READY_TIMEOUT_MS,
  buildMatchStateSnapshot,
  createMatchSocketHandler,
} from '../services/matchSocketHandler.js';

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
  const match = {
    match_id: matchId,
    player_1_id: 10,
    player_2_id: 20,
    score_p1: 0,
    score_p2: 0,
    status: 'CODING',
    current_round: 1,
  };
  const player1 = {
    playerId: 10,
    username: 'Alpha',
    eloRank: 1050,
    classId: 1,
    className: 'Guerrier',
  };
  const player2 = {
    playerId: 20,
    username: 'Beta',
    eloRank: 1020,
    classId: 3,
    className: 'Sniper',
  };
  const map = {
    width: 10,
    height: 6,
    symmetry: 'central',
    obstacles: [
      { x: 3, y: 2 },
      { x: 6, y: 3 },
    ],
  };

  return {
    match,
    player1,
    player2,
    map,
    payloads: {
      p1: buildMatchFoundPayload({
        match,
        self: player1,
        opponent: player2,
        map,
      }),
      p2: buildMatchFoundPayload({
        match,
        self: player2,
        opponent: player1,
        map,
      }),
    },
  };
}

function createMockDb() {
  return {
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized.includes('FROM match')) {
        return { rows: [] };
      }
      if (normalized.includes('FROM class')) {
        return {
          rows: [{ class_id: 1, name: 'Guerrier', required_mission_id: null }],
        };
      }
      if (normalized.includes('FROM player_unlock')) {
        return { rows: [{ '?column?': 1 }] };
      }
      if (normalized.includes('FROM "user"')) {
        const id = Number(params[0]);
        return {
          rows: [
            {
              player_id: id,
              username: id === 10 ? 'Alpha' : 'Beta',
              elo_rank: 1000,
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
}

function createFakeMatchRepository() {
  let nextMatchId = 700;
  return {
    async createMatch(params) {
      nextMatchId += 1;
      return {
        match_id: nextMatchId,
        player_1_id: params.player1Id,
        player_2_id: params.player2Id,
        score_p1: 0,
        score_p2: 0,
        status: params.status ?? 'CODING',
        current_round: 1,
        winner_id: null,
        p1_class_id: params.p1ClassId,
        p2_class_id: params.p2ClassId,
        p1_elo_before: params.p1EloBefore,
        p2_elo_before: params.p2EloBefore,
        map_config: params.mapConfig,
      };
    },
  };
}

describe('Sprint 8 - Issue #47 : Événements mise en relation sockets', () => {
  describe('buildMatchStateSnapshot', () => {
    it('construit un snapshot match:state conforme selon le point de vue joueur 1 vs joueur 2', () => {
      assert.equal(DEFAULT_READY_TIMEOUT_MS, 10000);

      const session = {
        matchId: 501,
        player1: { playerId: 10 },
        player2: { playerId: 20 },
        status: 'CODING',
        currentRound: 2,
        scores: { p1: 1, p2: 0 },
        phaseEndsAt: '2026-12-14T12:00:00.000Z',
        lockedByPlayer: { 10: true, 20: false },
        lastCodeByPlayer: {
          10: 'def on_tick(g):\n    g.wait()',
          20: null,
        },
      };

      assert.deepEqual(buildMatchStateSnapshot(session, 10), {
        matchId: 501,
        status: 'CODING',
        currentRound: 2,
        scores: { p1: 1, p2: 0 },
        phaseEndsAt: '2026-12-14T12:00:00.000Z',
        locked: true,
        opponentLocked: false,
        lastCode: 'def on_tick(g):\n    g.wait()',
      });

      assert.deepEqual(buildMatchStateSnapshot(session, 20), {
        matchId: 501,
        status: 'CODING',
        currentRound: 2,
        scores: { p1: 1, p2: 0 },
        phaseEndsAt: '2026-12-14T12:00:00.000Z',
        locked: false,
        opponentLocked: true,
        lastCode: null,
      });
    });
  });

  describe('Intégration Socket.io (rooms match:<id>, match:found, match:ready, reconnexion)', () => {
    it('enregistre le match, rejoint match:<id>, émet match:found et diffuse uniquement dans la room du match', async () => {
      const { httpServer, url } = await startHttpServer();
      let handler = null;
      const { io, registry } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        onConnection(socket, user) {
          handler?.attachSocket(socket, user);
        },
      });

      handler = createMatchSocketHandler({
        io,
        registry,
        readyTimeoutMs: 0,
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
        const outsider = await connectClient(
          url,
          createSignedToken({ player_id: 30, username: 'Gamma' })
        );
        clients.push(c1, c2, outsider);

        const found1Promise = waitForEvent(c1, 'match:found');
        const found2Promise = waitForEvent(c2, 'match:found');

        const event = createSampleMatchEvent(501);
        const session = handler.registerMatch(event);

        assert.ok(session);
        assert.equal(handler.isPlayerInActiveMatch(10), true);
        assert.equal(handler.isPlayerInActiveMatch(20), true);
        assert.equal(handler.isPlayerInActiveMatch(30), false);
        assert.equal(handler.getActiveMatchIdForPlayer(10), 501);

        const [found1, found2] = await Promise.all([
          found1Promise,
          found2Promise,
        ]);
        assert.equal(found1.matchId, 501);
        assert.equal(found1.opponent.player_id, 20);
        assert.equal(found1.yourClass.name, 'Guerrier');
        assert.equal(found2.matchId, 501);
        assert.equal(found2.opponent.player_id, 10);
        assert.equal(found2.yourClass.name, 'Sniper');

        let outsiderReceived = false;
        outsider.on('timer:tick', () => {
          outsiderReceived = true;
        });

        const tick1 = waitForEvent(c1, 'timer:tick');
        const tick2 = waitForEvent(c2, 'timer:tick');
        handler.emitToMatch(501, 'timer:tick', {
          matchId: 501,
          remainingSeconds: 120,
        });

        const [t1, t2] = await Promise.all([tick1, tick2]);
        assert.equal(t1.remainingSeconds, 120);
        assert.equal(t2.remainingSeconds, 120);
        await new Promise((resolve) => setTimeout(resolve, 40));
        assert.equal(outsiderReceived, false);
      } finally {
        handler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });

    it('synchronise match:ready des deux joueurs (idempotent) avant de déclencher onBothPlayersReady', async () => {
      const { httpServer, url } = await startHttpServer();
      const readyCalls = [];
      let handler = null;

      const { io, registry } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        onConnection(socket, user) {
          handler?.attachSocket(socket, user);
        },
      });

      handler = createMatchSocketHandler({
        io,
        registry,
        readyTimeoutMs: 0,
        onBothPlayersReady(session, meta) {
          readyCalls.push({ matchId: session.matchId, trigger: meta.trigger });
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
        clients.push(c1, c2);

        const found1 = waitForEvent(c1, 'match:found');
        const found2 = waitForEvent(c2, 'match:found');
        handler.registerMatch(createSampleMatchEvent(502));
        await Promise.all([found1, found2]);

        // Un seul joueur ready + doublon -> ne lance pas encore onBothPlayersReady
        const state1 = waitForEvent(c1, 'match:state');
        c1.emit('match:ready', { matchId: 502 });
        const snap1 = await state1;
        assert.equal(snap1.matchId, 502);
        assert.equal(snap1.status, 'CODING');

        c1.emit('match:ready', { matchId: 502 });
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(readyCalls.length, 0);

        // Le second joueur émet match:ready -> déclenche une seule fois
        const state2 = waitForEvent(c2, 'match:state');
        c2.emit('match:ready', { matchId: 502 });
        await state2;
        await new Promise((resolve) => setTimeout(resolve, 30));

        assert.deepEqual(readyCalls, [{ matchId: 502, trigger: 'both_ready' }]);

        // Ré-émission ultérieure sans effet
        c2.emit('match:ready', { matchId: 502 });
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(readyCalls.length, 1);
      } finally {
        handler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });

    it('déclenche le fallback readyTimeoutMs si un joueur ne répond pas à temps', async () => {
      const { httpServer, url } = await startHttpServer();
      const readyCalls = [];
      let handler = null;

      const { io, registry } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        onConnection(socket, user) {
          handler?.attachSocket(socket, user);
        },
      });

      handler = createMatchSocketHandler({
        io,
        registry,
        readyTimeoutMs: 60,
        onBothPlayersReady(session, meta) {
          readyCalls.push({ matchId: session.matchId, trigger: meta.trigger });
        },
      });

      const clients = [];
      try {
        const c1 = await connectClient(
          url,
          createSignedToken({ player_id: 10, username: 'Alpha' })
        );
        clients.push(c1);

        handler.registerMatch(createSampleMatchEvent(503));
        c1.emit('match:ready', { matchId: 503 });

        await new Promise((resolve) => setTimeout(resolve, 110));
        assert.deepEqual(readyCalls, [{ matchId: 503, trigger: 'timeout' }]);
      } finally {
        handler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });

    it('renvoie MATCH_NOT_FOUND et NOT_IN_MATCH, gère la reconnexion et nettoie avec unregisterMatch', async () => {
      const { httpServer, url } = await startHttpServer();
      const reconnected = [];
      let handler = null;

      const { io, registry } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        onConnection(socket, user) {
          handler?.attachSocket(socket, user);
        },
      });

      handler = createMatchSocketHandler({
        io,
        registry,
        readyTimeoutMs: 0,
        onPlayerReconnected(session, playerId) {
          reconnected.push({ matchId: session.matchId, playerId });
        },
      });

      const clients = [];
      try {
        const token10 = createSignedToken({ player_id: 10, username: 'Alpha' });
        const c1 = await connectClient(url, token10);
        const c2 = await connectClient(
          url,
          createSignedToken({ player_id: 20, username: 'Beta' })
        );
        const outsider = await connectClient(
          url,
          createSignedToken({ player_id: 99, username: 'Intruder' })
        );
        clients.push(c1, c2, outsider);

        handler.registerMatch(createSampleMatchEvent(504));
        handler.updateSessionState(504, {
          currentRound: 2,
          scores: { p1: 1, p2: 0 },
          lockedByPlayer: { 10: true },
          lastCodeByPlayer: { 10: 'def on_tick(g):\n    g.move("N")' },
        });

        // MATCH_NOT_FOUND
        const errMissingP = waitForEvent(c1, 'socket:error');
        c1.emit('match:ready', { matchId: 99999 });
        assert.equal((await errMissingP).code, 'MATCH_NOT_FOUND');

        const errInvalidP = waitForEvent(c1, 'socket:error');
        c1.emit('match:reconnect', { matchId: 'abc' });
        assert.equal((await errInvalidP).code, 'MATCH_NOT_FOUND');

        // NOT_IN_MATCH
        const errOutsiderReady = waitForEvent(outsider, 'socket:error');
        outsider.emit('match:ready', { matchId: 504 });
        assert.equal((await errOutsiderReady).code, 'NOT_IN_MATCH');

        const errOutsiderReconnect = waitForEvent(outsider, 'socket:error');
        outsider.emit('match:reconnect', { matchId: 504 });
        assert.equal((await errOutsiderReconnect).code, 'NOT_IN_MATCH');

        // Reconnexion du joueur 10 avec un nouveau socket
        const c1OldDisconnected = new Promise((resolve) =>
          c1.once('disconnect', resolve)
        );
        const c1New = await connectClient(url, token10);
        clients.push(c1New);
        await c1OldDisconnected;

        // Le nouveau socket a automatiquement rejoint match:504
        const tickNew = waitForEvent(c1New, 'timer:tick');
        handler.emitToMatch(504, 'timer:tick', {
          matchId: 504,
          remainingSeconds: 55,
        });
        assert.equal((await tickNew).remainingSeconds, 55);

        // match:reconnect renvoie l'état à jour et déclenche onPlayerReconnected
        const statePromise = waitForEvent(c1New, 'match:state');
        c1New.emit('match:reconnect', { matchId: 504 });
        const snap = await statePromise;
        assert.equal(snap.currentRound, 2);
        assert.deepEqual(snap.scores, { p1: 1, p2: 0 });
        assert.equal(snap.locked, true);
        assert.equal(snap.lastCode, 'def on_tick(g):\n    g.move("N")');
        assert.deepEqual(reconnected, [{ matchId: 504, playerId: 10 }]);

        // unregisterMatch libère tout
        assert.equal(handler.unregisterMatch(504), true);
        assert.equal(handler.unregisterMatch(504), false);
        assert.equal(handler.getSession(504), null);
        assert.equal(handler.isPlayerInActiveMatch(10), false);
        assert.equal(handler.isPlayerInActiveMatch(20), false);
      } finally {
        handler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });

    it('s’intègre bout-en-bout avec #42 et #43 (queue -> pairing -> match:found -> ALREADY_IN_MATCH -> match:ready)', async () => {
      const { httpServer, url } = await startHttpServer();
      const db = createMockDb();
      const matchRepository = createFakeMatchRepository();
      const queue = createMatchmakingQueue();
      const readyEvents = [];

      let queueController = null;
      let matchHandler = null;
      let matchmakingService = null;

      const { io, registry } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        onConnection(socket, user) {
          queueController?.attachSocket(socket, user);
          matchHandler?.attachSocket(socket, user);
        },
        onDisconnect(socket, user) {
          queueController?.handleDisconnect(socket, user);
        },
      });

      matchHandler = createMatchSocketHandler({
        io,
        registry,
        readyTimeoutMs: 0,
        onBothPlayersReady(session) {
          readyEvents.push(session.matchId);
        },
      });

      queueController = createMatchmakingQueueController({
        io,
        registry,
        queue,
        db,
        isPlayerInActiveMatch: (playerId) =>
          matchHandler.isPlayerInActiveMatch(playerId),
        onQueueJoined() {
          matchmakingService?.tryPair();
        },
      });

      matchmakingService = createMatchmakingService({
        queue,
        matchRepository,
        queueController,
        registry,
        onMatchCreated(event) {
          matchHandler.registerMatch(event);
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
        clients.push(c1, c2);

        const found1P = waitForEvent(c1, 'match:found');
        const found2P = waitForEvent(c2, 'match:found');
        c1.emit('queue:join', { class_id: 1 });
        c2.emit('queue:join', { class_id: 1 });

        const [found1, found2] = await Promise.all([found1P, found2P]);
        assert.equal(found1.matchId, found2.matchId);

        // Un joueur en match ne peut pas rejoindre la file
        const alreadyErrP = waitForEvent(c1, 'socket:error');
        c1.emit('queue:join', { class_id: 1 });
        assert.equal((await alreadyErrP).code, 'ALREADY_IN_MATCH');

        // Les 2 joueurs confirment match:ready -> readyEvents déclenché
        c1.emit('match:ready', { matchId: found1.matchId });
        c2.emit('match:ready', { matchId: found1.matchId });
        await new Promise((resolve) => setTimeout(resolve, 40));

        assert.deepEqual(readyEvents, [found1.matchId]);
      } finally {
        matchmakingService.stop();
        matchHandler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });
  });
});
