import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { io as ioClient } from 'socket.io-client';
import { JWT_SECRET } from '../middleware/auth.js';
import * as socketModule from '../services/socketServer.js';
import { validateTacticalMap } from '../services/engine/mapGenerator.js';
import {
  createMatchmakingQueue,
  createMatchmakingQueueController,
} from '../services/matchmakingQueue.js';
import {
  DEFAULT_MATCHMAKING_CONFIG,
  resolveMatchmakingConfig,
  computeAllowedEloGap,
  findBestMatchPair,
  buildMatchFoundPayload,
  createMatchmakingService,
} from '../services/matchmakingService.js';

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

function createFakeMatchRepository({ shouldFail = false, delayMs = 0 } = {}) {
  let nextMatchId = 100;
  const createdMatches = [];

  return {
    createdMatches,
    async createMatch(params) {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      if (shouldFail) {
        throw new Error('DB connection lost');
      }
      nextMatchId += 1;
      const row = {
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
        p1_elo_delta: 0,
        p2_elo_delta: 0,
        map_config: params.mapConfig,
      };
      createdMatches.push(row);
      return row;
    },
  };
}

function createMockDb(usersMap, classesMap) {
  return {
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized.includes('FROM match')) {
        return { rows: [] };
      }
      if (normalized.includes('FROM class')) {
        const c = classesMap.get(Number(params[0]));
        return { rows: c ? [c] : [] };
      }
      if (normalized.includes('FROM player_unlock')) {
        return { rows: [{ '?column?': 1 }] };
      }
      if (normalized.includes('FROM "user"')) {
        const u = usersMap.get(Number(params[0]));
        return { rows: u ? [u] : [] };
      }
      return { rows: [] };
    },
  };
}

describe('Sprint 7 - Issue #43 : Algorithme d’appairage ELO & orchestration', () => {
  describe('resolveMatchmakingConfig & computeAllowedEloGap', () => {
    it('charge les valeurs par défaut, lit MATCHMAKING_TIMEOUT_MS et ignore les valeurs invalides', () => {
      assert.deepEqual(DEFAULT_MATCHMAKING_CONFIG, {
        baseEloRange: 100,
        eloExpansionStep: 50,
        eloExpansionIntervalMs: 5000,
        maxEloRange: 1000,
        timeoutMs: 30000,
        sweepIntervalMs: 2000,
      });

      assert.deepEqual(
        resolveMatchmakingConfig({}),
        DEFAULT_MATCHMAKING_CONFIG
      );
      assert.equal(
        resolveMatchmakingConfig({ MATCHMAKING_TIMEOUT_MS: '45000' }).timeoutMs,
        45000
      );
      assert.equal(
        resolveMatchmakingConfig({ MATCHMAKING_TIMEOUT_MS: '-5' }).timeoutMs,
        DEFAULT_MATCHMAKING_CONFIG.timeoutMs
      );
      assert.equal(
        resolveMatchmakingConfig({ MATCHMAKING_TIMEOUT_MS: 'abc' }).timeoutMs,
        DEFAULT_MATCHMAKING_CONFIG.timeoutMs
      );
      assert.equal(
        resolveMatchmakingConfig(
          { MATCHMAKING_TIMEOUT_MS: '45000' },
          { baseEloRange: 150 }
        ).baseEloRange,
        150
      );
    });

    it('élargit progressivement la fenêtre ELO puis autorise tout appairage au timeoutMs', () => {
      const cfg = DEFAULT_MATCHMAKING_CONFIG;
      const joinedAtMs = 100000;

      assert.equal(computeAllowedEloGap({ joinedAtMs }, joinedAtMs, cfg), 100);
      assert.equal(
        computeAllowedEloGap({ joinedAtMs }, joinedAtMs + 4999, cfg),
        100
      );
      assert.equal(
        computeAllowedEloGap({ joinedAtMs }, joinedAtMs + 5000, cfg),
        150
      );
      assert.equal(
        computeAllowedEloGap({ joinedAtMs }, joinedAtMs + 10000, cfg),
        200
      );
      assert.equal(
        computeAllowedEloGap({ joinedAtMs }, joinedAtMs + 29999, cfg),
        350
      );
      assert.equal(
        computeAllowedEloGap({ joinedAtMs }, joinedAtMs + 30000, cfg),
        Infinity
      );

      // Plafonné par maxEloRange si timeoutMs > maxEloRange palier
      const highTimeoutCfg = { ...cfg, timeoutMs: 200000, maxEloRange: 300 };
      assert.equal(
        computeAllowedEloGap(
          { joinedAtMs },
          joinedAtMs + 150000,
          highTimeoutCfg
        ),
        300
      );
    });
  });

  describe('findBestMatchPair', () => {
    it('retourne null si < 2 joueurs ou si aucun couple ne respecte la fenêtre ELO', () => {
      const nowMs = 100000;
      assert.equal(findBestMatchPair([], { nowMs }), null);
      assert.equal(
        findBestMatchPair([{ playerId: 1, eloRank: 1000, joinedAtMs: nowMs }], {
          nowMs,
        }),
        null
      );

      const tooFar = [
        { playerId: 1, eloRank: 1000, joinedAtMs: nowMs },
        { playerId: 2, eloRank: 1350, joinedAtMs: nowMs },
      ];
      assert.equal(findBestMatchPair(tooFar, { nowMs }), null);
    });

    it('appaire le joueur le plus ancien avec l’adversaire le plus proche en ELO et tie-break FIFO', () => {
      const nowMs = 100000;
      const entries = [
        { playerId: 1, eloRank: 1000, joinedAtMs: nowMs - 2000 },
        { playerId: 2, eloRank: 1080, joinedAtMs: nowMs - 1500 },
        { playerId: 3, eloRank: 1020, joinedAtMs: nowMs - 1000 },
        { playerId: 4, eloRank: 1020, joinedAtMs: nowMs - 500 },
      ];

      const pair = findBestMatchPair(entries, { nowMs });
      assert.ok(pair);
      assert.equal(pair[0].playerId, 1);
      assert.equal(pair[1].playerId, 3);
    });

    it('appaire après élargissement temporel ou dépassement timeoutMs et exclut les auto-appairages', () => {
      const nowMs = 100000;
      // Écart 200 : bloqué à t=0, autorisé après 10s (100 + 2*50 = 200)
      const pair10s = findBestMatchPair(
        [
          { playerId: 10, eloRank: 1000, joinedAtMs: nowMs - 10000 },
          { playerId: 20, eloRank: 1200, joinedAtMs: nowMs },
        ],
        { nowMs }
      );
      assert.deepEqual(
        pair10s.map((p) => p.playerId),
        [10, 20]
      );

      // Écart 900 : appairé dès timeoutMs (30s)
      const pairTimeout = findBestMatchPair(
        [
          { playerId: 10, eloRank: 800, joinedAtMs: nowMs - 30000 },
          { playerId: 20, eloRank: 1700, joinedAtMs: nowMs },
        ],
        { nowMs }
      );
      assert.deepEqual(
        pairTimeout.map((p) => p.playerId),
        [10, 20]
      );

      // Ne jamais appairer un joueur avec lui-même même en cas de doublon d'entrée
      assert.equal(
        findBestMatchPair(
          [
            { playerId: 10, eloRank: 1000, joinedAtMs: nowMs },
            { playerId: 10, eloRank: 1000, joinedAtMs: nowMs },
          ],
          { nowMs }
        ),
        null
      );
    });
  });

  describe('buildMatchFoundPayload', () => {
    it('construit un payload conforme au contrat v1-contracts.md §1.3', () => {
      const match = { match_id: 42 };
      const p1 = {
        playerId: 1,
        username: 'Alpha',
        eloRank: 1050,
        classId: 1,
        className: 'Guerrier',
      };
      const p2 = {
        playerId: 2,
        username: 'Beta',
        eloRank: 990,
        classId: 3,
        className: 'Sniper',
      };
      const map = {
        width: 10,
        height: 6,
        obstacles: [
          { x: 3, y: 2 },
          { x: 6, y: 3 },
        ],
      };

      const payload = buildMatchFoundPayload({
        match,
        self: p1,
        opponent: p2,
        map,
      });

      assert.deepEqual(payload, {
        matchId: 42,
        opponent: {
          player_id: 2,
          username: 'Beta',
          elo_rank: 990,
          class: {
            class_id: 3,
            name: 'Sniper',
          },
        },
        yourClass: {
          class_id: 1,
          name: 'Guerrier',
        },
        map: {
          width: 10,
          height: 6,
          obstacles: [
            { x: 3, y: 2 },
            { x: 6, y: 3 },
          ],
        },
        bo3: {
          maxRounds: 3,
          winsRequired: 2,
        },
      });
    });
  });

  describe('createMatchmakingService (orchestration & robustesse)', () => {
    it('retire la paire de la file, génère une carte symétrique valide, crée le match et notifie onMatchCreated', async () => {
      const queue = createMatchmakingQueue({ now: () => 100000 });
      queue.enqueue({
        playerId: 1,
        username: 'Alpha',
        eloRank: 1000,
        classId: 1,
        className: 'Guerrier',
        socketId: 's1',
      });
      queue.enqueue({
        playerId: 2,
        username: 'Beta',
        eloRank: 1060,
        classId: 2,
        className: 'Tank',
        socketId: 's2',
      });

      const matchRepository = createFakeMatchRepository();
      const createdEvents = [];
      const service = createMatchmakingService({
        queue,
        matchRepository,
        now: () => 100000,
        onMatchCreated(event) {
          createdEvents.push(event);
        },
      });

      const matches = await service.tryPair();
      assert.equal(matches.length, 1);
      assert.equal(queue.size(), 0);
      assert.equal(matchRepository.createdMatches.length, 1);

      const saved = matchRepository.createdMatches[0];
      assert.equal(saved.player_1_id, 1);
      assert.equal(saved.player_2_id, 2);
      assert.equal(saved.p1_class_id, 1);
      assert.equal(saved.p2_class_id, 2);
      assert.equal(saved.p1_elo_before, 1000);
      assert.equal(saved.p2_elo_before, 1060);
      assert.equal(saved.status, 'CODING');

      const mapCheck = validateTacticalMap(saved.map_config);
      assert.equal(mapCheck.valid, true);

      assert.equal(createdEvents.length, 1);
      assert.equal(createdEvents[0].payloads.p1.matchId, saved.match_id);
      assert.equal(createdEvents[0].payloads.p2.opponent.player_id, 1);
    });

    it('appaire plusieurs paires en une passe et évite les doubles appairages concurrents', async () => {
      let t = 100000;
      const queue = createMatchmakingQueue({ now: () => t });
      for (const [id, elo] of [
        [1, 1000],
        [2, 1020],
        [3, 1500],
        [4, 1540],
      ]) {
        t += 100;
        queue.enqueue({
          playerId: id,
          username: `P${id}`,
          eloRank: elo,
          classId: 1,
          className: 'Guerrier',
          socketId: `s${id}`,
        });
      }

      const matchRepository = createFakeMatchRepository({ delayMs: 25 });
      const service = createMatchmakingService({
        queue,
        matchRepository,
        now: () => 101000,
      });

      const [resA, resB] = await Promise.all([
        service.tryPair(),
        service.tryPair(),
      ]);

      assert.equal(resA.length + resB.length, 2);
      assert.equal(matchRepository.createdMatches.length, 2);
      assert.equal(queue.size(), 0);
    });

    it('restaure les joueurs avec leur ancienneté si createMatch échoue et ignore les joueurs hors ligne', async () => {
      const queue = createMatchmakingQueue();
      queue.enqueue({
        playerId: 1,
        username: 'Alpha',
        eloRank: 1000,
        classId: 1,
        className: 'Guerrier',
        socketId: 's1',
        joinedAtMs: 50000,
      });
      queue.enqueue({
        playerId: 2,
        username: 'Beta',
        eloRank: 1010,
        classId: 1,
        className: 'Guerrier',
        socketId: 's2',
        joinedAtMs: 55000,
      });

      const failedErrors = [];
      const failingRepo = createFakeMatchRepository({ shouldFail: true });
      const service = createMatchmakingService({
        queue,
        matchRepository: failingRepo,
        now: () => 60000,
        onMatchCreationFailed(err, pair) {
          failedErrors.push({ err, ids: pair.map((p) => p.playerId) });
        },
      });

      const created = await service.tryPair();
      assert.equal(created.length, 0);
      assert.equal(failedErrors.length, 1);
      assert.deepEqual(failedErrors[0].ids, [1, 2]);
      assert.equal(queue.size(), 2);
      assert.equal(queue.get(1).joinedAtMs, 50000);
      assert.equal(queue.get(2).joinedAtMs, 55000);

      // Ignore un joueur marqué hors ligne dans le registry
      const onlineRepo = createFakeMatchRepository();
      const onlineService = createMatchmakingService({
        queue,
        matchRepository: onlineRepo,
        registry: { isOnline: (id) => id === 1 },
        now: () => 60000,
      });
      const offlineRes = await onlineService.tryPair();
      assert.equal(offlineRes.length, 0);
      assert.equal(onlineRepo.createdMatches.length, 0);
    });

    it('s’intègre avec Socket.io + queueController (appairage immédiat et promotion du 3e joueur)', async () => {
      const { httpServer, url } = await startHttpServer();
      const db = createMockDb(
        new Map([
          [10, { player_id: 10, username: 'Alpha', elo_rank: 1000 }],
          [20, { player_id: 20, username: 'Beta', elo_rank: 1020 }],
          [30, { player_id: 30, username: 'Gamma', elo_rank: 1600 }],
        ]),
        new Map([
          [1, { class_id: 1, name: 'Guerrier', required_mission_id: null }],
        ])
      );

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
      const matchRepository = createFakeMatchRepository();
      const matchesCreated = [];
      let service = null;

      controller = createMatchmakingQueueController({
        io,
        registry,
        queue,
        db,
        onQueueJoined() {
          service?.tryPair();
        },
      });

      service = createMatchmakingService({
        queue,
        matchRepository,
        queueController: controller,
        registry,
        onMatchCreated(evt) {
          matchesCreated.push(evt);
        },
      });

      const clients = [];
      try {
        const c3 = await connectClient(
          url,
          createSignedToken({ player_id: 30, username: 'Gamma' })
        );
        const c1 = await connectClient(
          url,
          createSignedToken({ player_id: 10, username: 'Alpha' })
        );
        const c2 = await connectClient(
          url,
          createSignedToken({ player_id: 20, username: 'Beta' })
        );
        clients.push(c3, c1, c2);

        const s3 = waitForEvent(c3, 'queue:status');
        c3.emit('queue:join', { class_id: 1 });
        assert.equal((await s3).position, 1);

        const s1 = waitForEvent(c1, 'queue:status');
        c1.emit('queue:join', { class_id: 1 });
        assert.equal((await s1).position, 2);

        // Dès que c2 rejoint, 10 et 20 sont appairés ; 30 reste position 1
        const s2 = waitForEvent(c2, 'queue:status');
        c2.emit('queue:join', { class_id: 1 });
        await s2;

        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.equal(matchesCreated.length, 1);
        assert.deepEqual(
          [
            matchesCreated[0].player1.playerId,
            matchesCreated[0].player2.playerId,
          ],
          [10, 20]
        );
        assert.equal(queue.size(), 1);
        assert.equal(queue.getPosition(30), 1);
      } finally {
        service.stop();
        await closeAll({ httpServer, io, clients });
      }
    });

    it('gère le balayage périodique start()/stop()/isRunning() avec élargissement automatique', async () => {
      let currentNow = 100000;
      const queue = createMatchmakingQueue({ now: () => 100000 });
      queue.enqueue({
        playerId: 1,
        username: 'Alpha',
        eloRank: 1000,
        classId: 1,
        className: 'Guerrier',
        socketId: 's1',
      });
      queue.enqueue({
        playerId: 2,
        username: 'Beta',
        eloRank: 1200,
        classId: 1,
        className: 'Guerrier',
        socketId: 's2',
      });

      const matchRepository = createFakeMatchRepository();
      const service = createMatchmakingService({
        queue,
        matchRepository,
        now: () => currentNow,
        config: {
          baseEloRange: 100,
          eloExpansionStep: 100,
          eloExpansionIntervalMs: 5000,
          timeoutMs: 30000,
          sweepIntervalMs: 25,
        },
      });

      assert.equal(service.isRunning(), false);
      service.start();
      assert.equal(service.isRunning(), true);

      try {
        await new Promise((resolve) => setTimeout(resolve, 40));
        assert.equal(matchRepository.createdMatches.length, 0);

        // Avance l'horloge de 6s -> fenêtre passe à 200 -> le sweep doit appairer
        currentNow = 106000;
        await new Promise((resolve) => setTimeout(resolve, 80));
        assert.equal(matchRepository.createdMatches.length, 1);
      } finally {
        service.stop();
        assert.equal(service.isRunning(), false);
      }
    });
  });
});
