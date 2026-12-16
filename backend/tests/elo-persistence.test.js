import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { io as ioClient } from 'socket.io-client';
import { JWT_SECRET } from '../middleware/auth.js';
import * as socketModule from '../services/socketServer.js';
import { createMatchSocketHandler } from '../services/matchSocketHandler.js';
import { createMatchTimerManager } from '../services/matchTimer.js';
import { createMatchSubmissionHandler } from '../services/matchSubmissionHandler.js';
import { createMatchOrchestrator } from '../services/matchOrchestrator.js';
import { createEloPersistenceService } from '../services/eloPersistenceService.js';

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

function createFakeTransactionalPool({
  matches = new Map(),
  users = new Map(),
  failOnQueryIndex = null,
} = {}) {
  const executed = [];
  let releaseCount = 0;
  let commitCount = 0;
  let rollbackCount = 0;

  let stagedMatches = null;
  let stagedUsers = null;

  const client = {
    async query(sql, params = []) {
      const idx = executed.length;
      const normalized = sql.replace(/\s+/g, ' ').trim();
      executed.push({ sql: normalized, params });

      if (failOnQueryIndex !== null && idx === failOnQueryIndex) {
        throw new Error('Simulated SQL failure');
      }

      if (normalized === 'BEGIN') {
        stagedMatches = new Map(
          [...matches.entries()].map(([k, v]) => [k, { ...v }])
        );
        stagedUsers = new Map(
          [...users.entries()].map(([k, v]) => [k, { ...v }])
        );
        return { rows: [] };
      }

      if (normalized === 'COMMIT') {
        if (stagedMatches) {
          matches.clear();
          for (const [k, v] of stagedMatches.entries()) {
            matches.set(k, v);
          }
        }
        if (stagedUsers) {
          users.clear();
          for (const [k, v] of stagedUsers.entries()) {
            users.set(k, v);
          }
        }
        stagedMatches = null;
        stagedUsers = null;
        commitCount += 1;
        return { rows: [] };
      }

      if (normalized === 'ROLLBACK') {
        stagedMatches = null;
        stagedUsers = null;
        rollbackCount += 1;
        return { rows: [] };
      }

      if (
        normalized.startsWith('SELECT') &&
        normalized.includes('FROM match')
      ) {
        const matchId = Number(params[0]);
        const row = stagedMatches?.get(matchId);
        return { rows: row ? [row] : [] };
      }

      if (
        normalized.startsWith('SELECT') &&
        normalized.includes('FROM "user"')
      ) {
        const ids = params.map(Number);
        const rows = [...(stagedUsers?.values() ?? [])]
          .filter((u) => ids.includes(u.player_id))
          .sort((a, b) => a.player_id - b.player_id);
        return { rows };
      }

      if (normalized.startsWith('UPDATE "user"')) {
        const playerId = Number(params[0]);
        const newElo = Number(params[1]);
        const row = stagedUsers?.get(playerId);
        if (!row) {
          return { rows: [] };
        }
        row.elo_rank = newElo;
        return { rows: [{ player_id: playerId, elo_rank: newElo }] };
      }

      if (normalized.startsWith('UPDATE match')) {
        const matchId = Number(params[0]);
        const row = stagedMatches?.get(matchId);
        if (!row) {
          return { rows: [] };
        }
        row.winner_id = params[1];
        row.score_p1 = params[2];
        row.score_p2 = params[3];
        row.p1_elo_before = params[4];
        row.p2_elo_before = params[5];
        row.p1_elo_delta = params[6];
        row.p2_elo_delta = params[7];
        row.status = 'FINISHED';
        row.finished_at = new Date().toISOString();
        return { rows: [{ ...row }] };
      }

      throw new Error(`Requête SQL inattendue : ${normalized}`);
    },
    release() {
      releaseCount += 1;
    },
  };

  return {
    matches,
    users,
    executed,
    getStats() {
      return { releaseCount, commitCount, rollbackCount };
    },
    async connect() {
      return client;
    },
  };
}

describe('Sprint 10 - Issue #56 : Persistance ELO et historique en transaction', () => {
  describe('Transactions PostgreSQL (createEloPersistenceService)', () => {
    it('met à jour les deux joueurs et le match dans une transaction SQL paramétrée', async () => {
      const dbPool = createFakeTransactionalPool({
        matches: new Map([
          [
            101,
            {
              match_id: 101,
              player_1_id: 10,
              player_2_id: 20,
              score_p1: 0,
              score_p2: 0,
              status: 'CODING',
              winner_id: null,
              p1_elo_before: 1000,
              p2_elo_before: 1000,
              p1_elo_delta: 0,
              p2_elo_delta: 0,
              finished_at: null,
            },
          ],
        ]),
        users: new Map([
          [10, { player_id: 10, elo_rank: 1000 }],
          [20, { player_id: 20, elo_rank: 1000 }],
        ]),
      });

      const service = createEloPersistenceService({ dbPool });
      const res = await service.persistMatchResult({
        matchId: 101,
        winnerId: 10,
        scores: { p1: 2, p2: 0 },
      });

      assert.equal(res.alreadyFinalized, false);
      assert.equal(res.persisted, true);
      assert.deepEqual(res.elo, {
        p1: { before: 1000, after: 1016, delta: 16 },
        p2: { before: 1000, after: 984, delta: -16 },
      });
      assert.equal(dbPool.users.get(10).elo_rank, 1016);
      assert.equal(dbPool.users.get(20).elo_rank, 984);
      assert.equal(dbPool.matches.get(101).winner_id, 10);
      assert.equal(dbPool.matches.get(101).score_p1, 2);
      assert.equal(dbPool.matches.get(101).score_p2, 0);
      assert.equal(dbPool.matches.get(101).p1_elo_delta, 16);
      assert.equal(dbPool.matches.get(101).p2_elo_delta, -16);
      assert.equal(dbPool.matches.get(101).status, 'FINISHED');
      assert.ok(dbPool.matches.get(101).finished_at);

      assert.deepEqual(dbPool.getStats(), {
        releaseCount: 1,
        commitCount: 1,
        rollbackCount: 0,
      });

      // Vérifie l'ordre BEGIN -> FOR UPDATE -> COMMIT et le paramétrage SQL
      assert.equal(dbPool.executed[0].sql, 'BEGIN');
      assert.equal(dbPool.executed[dbPool.executed.length - 1].sql, 'COMMIT');
      const userLockQuery = dbPool.executed.find((q) =>
        q.sql.includes('FROM "user"')
      );
      assert.match(userLockQuery.sql, /ORDER BY player_id ASC FOR UPDATE/i);
      for (const q of dbPool.executed.filter(
        (x) => !['BEGIN', 'COMMIT', 'ROLLBACK'].includes(x.sql)
      )) {
        assert.match(q.sql, /\$1/);
      }
    });

    it('gère les égalités asymétriques et respecte le plancher MIN_ELO = 100', async () => {
      const dbPool = createFakeTransactionalPool({
        matches: new Map([
          [
            102,
            {
              match_id: 102,
              player_1_id: 10,
              player_2_id: 20,
              status: 'SIMULATING',
              finished_at: null,
            },
          ],
          [
            103,
            {
              match_id: 103,
              player_1_id: 30,
              player_2_id: 40,
              status: 'SIMULATING',
              finished_at: null,
            },
          ],
        ]),
        users: new Map([
          [10, { player_id: 10, elo_rank: 800 }],
          [20, { player_id: 20, elo_rank: 1200 }],
          [30, { player_id: 30, elo_rank: 105 }],
          [40, { player_id: 40, elo_rank: 105 }],
        ]),
      });

      const service = createEloPersistenceService({ dbPool });

      const drawRes = await service.persistMatchResult({
        matchId: 102,
        winnerId: null,
        scores: { p1: 1, p2: 1 },
      });
      assert.deepEqual(drawRes.elo, {
        p1: { before: 800, after: 813, delta: 13 },
        p2: { before: 1200, after: 1187, delta: -13 },
      });
      assert.equal(dbPool.users.get(10).elo_rank, 813);
      assert.equal(dbPool.users.get(20).elo_rank, 1187);

      const floorRes = await service.persistMatchResult({
        matchId: 103,
        winnerId: 40,
        scores: { p1: 0, p2: 2 },
      });
      assert.equal(floorRes.elo.p1.after, 100);
      assert.equal(floorRes.elo.p1.delta, -5);
      assert.equal(dbPool.users.get(30).elo_rank, 100);
      assert.equal(dbPool.getStats().releaseCount, 2);
    });

    it('reste idempotent si le match est déjà FINISHED sans réappliquer les deltas', async () => {
      const dbPool = createFakeTransactionalPool({
        matches: new Map([
          [
            104,
            {
              match_id: 104,
              player_1_id: 10,
              player_2_id: 20,
              score_p1: 2,
              score_p2: 1,
              status: 'FINISHED',
              winner_id: 10,
              p1_elo_before: 1000,
              p2_elo_before: 1000,
              p1_elo_delta: 16,
              p2_elo_delta: -16,
              finished_at: '2026-12-14T12:00:00.000Z',
            },
          ],
        ]),
        users: new Map([
          [10, { player_id: 10, elo_rank: 1016 }],
          [20, { player_id: 20, elo_rank: 984 }],
        ]),
      });

      const service = createEloPersistenceService({ dbPool });
      const res = await service.persistMatchResult({
        matchId: 104,
        winnerId: 10,
        scores: { p1: 2, p2: 1 },
      });

      assert.equal(res.alreadyFinalized, true);
      assert.equal(res.persisted, true);
      assert.deepEqual(res.elo, {
        p1: { before: 1000, after: 1016, delta: 16 },
        p2: { before: 1000, after: 984, delta: -16 },
      });
      assert.equal(
        dbPool.executed.some((q) => q.sql.startsWith('UPDATE')),
        false
      );
      assert.deepEqual(dbPool.getStats(), {
        releaseCount: 1,
        commitCount: 1,
        rollbackCount: 0,
      });
    });

    it('exécute ROLLBACK et libère le client en cas d’erreur SQL ou de match/joueur introuvable', async () => {
      // Échec au 4e step (UPDATE user #2) -> rien ne doit être commité
      const dbFailSql = createFakeTransactionalPool({
        matches: new Map([
          [
            105,
            {
              match_id: 105,
              player_1_id: 10,
              player_2_id: 20,
              status: 'SIMULATING',
              finished_at: null,
            },
          ],
        ]),
        users: new Map([
          [10, { player_id: 10, elo_rank: 1000 }],
          [20, { player_id: 20, elo_rank: 1000 }],
        ]),
        failOnQueryIndex: 4,
      });

      const serviceFail = createEloPersistenceService({ dbPool: dbFailSql });
      await assert.rejects(
        () =>
          serviceFail.persistMatchResult({
            matchId: 105,
            winnerId: 10,
            scores: { p1: 2, p2: 0 },
          }),
        /Simulated SQL failure/
      );

      assert.equal(dbFailSql.users.get(10).elo_rank, 1000);
      assert.equal(dbFailSql.users.get(20).elo_rank, 1000);
      assert.equal(dbFailSql.matches.get(105).status, 'SIMULATING');
      assert.deepEqual(dbFailSql.getStats(), {
        releaseCount: 1,
        commitCount: 0,
        rollbackCount: 1,
      });

      // Match introuvable -> ROLLBACK + release
      const dbMissing = createFakeTransactionalPool();
      const serviceMissing = createEloPersistenceService({ dbPool: dbMissing });
      await assert.rejects(
        () =>
          serviceMissing.persistMatchResult({
            matchId: 999,
            winnerId: null,
            scores: { p1: 0, p2: 0 },
          }),
        /introuvable/i
      );
      assert.deepEqual(dbMissing.getStats(), {
        releaseCount: 1,
        commitCount: 0,
        rollbackCount: 1,
      });
    });
  });

  describe('Intégration avec createMatchOrchestrator (#52 + #55 + #56)', () => {
    it('persiste l’ELO en transaction à la fin du match et diffuse les vrais deltas dans match:end', async () => {
      const dbPool = createFakeTransactionalPool({
        matches: new Map([
          [
            777,
            {
              match_id: 777,
              player_1_id: 10,
              player_2_id: 20,
              score_p1: 0,
              score_p2: 0,
              status: 'CODING',
              winner_id: null,
              p1_elo_before: 1000,
              p2_elo_before: 1000,
              p1_elo_delta: 0,
              p2_elo_delta: 0,
              finished_at: null,
            },
          ],
        ]),
        users: new Map([
          [10, { player_id: 10, elo_rank: 1000 }],
          [20, { player_id: 20, elo_rank: 1000 }],
        ]),
      });

      const eloPersistenceService = createEloPersistenceService({ dbPool });

      let finalizeCalls = 0;
      const fakeMatchRepository = {
        async updateMatchState() {
          return {};
        },
        async saveMatchRound(r) {
          return { round_id: 1, ...r };
        },
        async finalizeMatchElo() {
          finalizeCalls += 1;
          return {};
        },
      };

      const fakeSimulationService = {
        async runSimulation() {
          return {
            winner: { id: 'bot1', name: 'Alpha', hp: 50 },
            finishReason: 'ELIMINATION',
            log: {
              metadata: { bots: [] },
              rounds: [],
              result: { winner: 'bot1' },
            },
          };
        },
      };

      const { httpServer, url } = await startHttpServer();
      let matchHandler = null;
      let timerManager = null;
      let submissionHandler = null;
      let orchestrator = null;

      const { io, registry } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        onConnection(socket, user) {
          matchHandler?.attachSocket(socket, user);
          submissionHandler?.attachSocket(socket, user);
        },
      });

      matchHandler = createMatchSocketHandler({
        io,
        registry,
        readyTimeoutMs: 0,
        onBothPlayersReady(session) {
          orchestrator.startMatch(session.matchId);
        },
      });
      timerManager = createMatchTimerManager({
        io,
        matchSocketHandler: matchHandler,
        now: () => 100000,
        config: {
          codingSeconds: 10,
          adaptationSeconds: 10,
          intermissionSeconds: 1,
          tickIntervalMs: 25,
        },
      });
      submissionHandler = createMatchSubmissionHandler({
        matchSocketHandler: matchHandler,
        matchTimerManager: timerManager,
        registry,
        db: {
          async query() {
            return { rows: [] };
          },
        },
        onBothPlayersLocked(evt) {
          orchestrator.handleRoundLocked(evt);
        },
      });
      orchestrator = createMatchOrchestrator({
        io,
        matchSocketHandler: matchHandler,
        matchTimerManager: timerManager,
        matchSubmissionHandler: submissionHandler,
        matchRepository: fakeMatchRepository,
        simulationService: fakeSimulationService,
        onMatchFinalize({ matchId, winnerId, scores }) {
          return eloPersistenceService.persistMatchResult({
            matchId,
            winnerId,
            scores,
          });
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

        const endP = waitForEvent(c1, 'match:end');
        matchHandler.registerMatch({
          match: {
            match_id: 777,
            player_1_id: 10,
            player_2_id: 20,
            status: 'CODING',
            current_round: 1,
          },
          player1: {
            playerId: 10,
            username: 'Alpha',
            eloRank: 1000,
            classId: 1,
            className: 'Guerrier',
          },
          player2: {
            playerId: 20,
            username: 'Beta',
            eloRank: 1000,
            classId: 1,
            className: 'Guerrier',
          },
          map: { width: 10, height: 6, obstacles: [] },
        });

        c1.emit('match:ready', { matchId: 777 });
        c2.emit('match:ready', { matchId: 777 });

        c1.emit('round:submit_code', {
          matchId: 777,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.attack()',
        });
        c2.emit('round:submit_code', {
          matchId: 777,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.wait()',
        });

        await waitForEvent(
          c1,
          'match:state',
          (s) => s.currentRound === 2 && s.status === 'CODING'
        );

        c1.emit('round:submit_code', {
          matchId: 777,
          roundNumber: 2,
          code_content: 'def on_tick(g):\n    g.attack()',
        });
        c2.emit('round:submit_code', {
          matchId: 777,
          roundNumber: 2,
          code_content: 'def on_tick(g):\n    g.wait()',
        });

        const end = await endP;
        assert.deepEqual(end.elo, {
          p1: { before: 1000, after: 1016, delta: 16 },
          p2: { before: 1000, after: 984, delta: -16 },
        });
        assert.equal(dbPool.users.get(10).elo_rank, 1016);
        assert.equal(dbPool.users.get(20).elo_rank, 984);
        assert.equal(dbPool.matches.get(777).p1_elo_delta, 16);
        assert.equal(finalizeCalls, 0);
      } finally {
        submissionHandler.cleanup();
        timerManager.stopAll();
        matchHandler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });
  });
});
