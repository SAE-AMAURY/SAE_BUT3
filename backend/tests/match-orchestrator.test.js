import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { io as ioClient } from 'socket.io-client';
import { JWT_SECRET } from '../middleware/auth.js';
import * as socketModule from '../services/socketServer.js';
import { createMatchSocketHandler } from '../services/matchSocketHandler.js';
import {
  TIMER_PHASES,
  createMatchTimerManager,
} from '../services/matchTimer.js';
import { createMatchSubmissionHandler } from '../services/matchSubmissionHandler.js';
import {
  BO3_CONFIG,
  MATCH_END_REASONS,
  evaluateBo3Outcome,
  createMatchOrchestrator,
} from '../services/matchOrchestrator.js';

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

async function waitUntil(predicate, timeoutMs = 2500, stepMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  throw new Error('Timeout en attendant la condition de test');
}

function createSampleMatchEvent(matchId = 901) {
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
    map: {
      width: 10,
      height: 6,
      obstacles: [
        { x: 3, y: 2 },
        { x: 6, y: 3 },
      ],
    },
  };
}

function createFakeMatchRepository() {
  const stateUpdates = [];
  const savedRounds = [];
  const finalized = [];

  return {
    stateUpdates,
    savedRounds,
    finalized,
    async updateMatchState(matchId, patch) {
      stateUpdates.push({ matchId, ...patch });
      return { match_id: matchId, ...patch };
    },
    async saveMatchRound(round) {
      savedRounds.push(round);
      return { round_id: savedRounds.length, ...round };
    },
    async finalizeMatchElo(matchId, patch) {
      finalized.push({ matchId, ...patch });
      return { match_id: matchId, ...patch };
    },
  };
}

function createFakeSimulationService(
  outcomes = [],
  { shouldThrow = false } = {}
) {
  const calls = [];
  let index = 0;

  return {
    calls,
    async runSimulation(payload) {
      calls.push(payload);
      if (shouldThrow) {
        throw new Error('Sandbox engine crash');
      }
      const next = outcomes[index] ?? {
        winnerId: 'bot1',
        finishReason: 'ELIMINATION',
      };
      index += 1;

      return {
        matchId: payload.options?.matchId ?? null,
        mode: 'sandbox',
        winner: next.winnerId
          ? {
              id: next.winnerId,
              name: next.winnerId === 'bot1' ? 'Alpha' : 'Beta',
              class: 'Guerrier',
              hp: 40,
            }
          : null,
        finishReason: next.finishReason ?? 'ELIMINATION',
        log: {
          metadata: {
            matchId: payload.options?.matchId ?? null,
            grid: {
              width: payload.options?.gridWidth ?? 10,
              height: payload.options?.gridHeight ?? 6,
              obstacles: payload.options?.obstacles ?? [],
            },
            bots: [
              { id: 'bot1', name: 'Alpha' },
              { id: 'bot2', name: 'Beta' },
            ],
          },
          rounds: [],
          result: {
            winner: next.winnerId,
            reason: next.finishReason ?? 'ELIMINATION',
          },
        },
      };
    },
  };
}

function setupBo3Stack({
  simulationService,
  matchRepository = createFakeMatchRepository(),
  graceMs = 60,
  onMatchFinalize = null,
  onMatchEnded = null,
} = {}) {
  let matchHandler = null;
  let timerManager = null;
  let submissionHandler = null;
  let orchestrator = null;

  const setup = async () => {
    const { httpServer, url } = await startHttpServer();
    const { io, registry } = socketModule.createSocketServer(httpServer, {
      corsOrigin: '*',
      jwtSecret: JWT_SECRET,
      onConnection(socket, user) {
        matchHandler?.attachSocket(socket, user);
        submissionHandler?.attachSocket(socket, user);
      },
      onDisconnect(socket, user) {
        submissionHandler?.handleDisconnect(socket, user);
      },
    });

    matchHandler = createMatchSocketHandler({
      io,
      registry,
      readyTimeoutMs: 0,
      onBothPlayersReady(session) {
        orchestrator.startMatch(session.matchId);
      },
      onPlayerReconnected(session, playerId) {
        submissionHandler.handlePlayerReconnected(session.matchId, playerId);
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
      graceMs,
      onBothPlayersLocked(evt) {
        orchestrator.handleRoundLocked(evt);
      },
      onPlayerForfeit(evt) {
        orchestrator.handleForfeit(evt);
      },
    });

    orchestrator = createMatchOrchestrator({
      io,
      matchSocketHandler: matchHandler,
      matchTimerManager: timerManager,
      matchSubmissionHandler: submissionHandler,
      matchRepository,
      simulationService,
      onMatchFinalize,
      onMatchEnded,
    });

    return {
      httpServer,
      url,
      io,
      registry,
      matchHandler,
      timerManager,
      submissionHandler,
      orchestrator,
      matchRepository,
    };
  };

  return setup();
}

describe('Sprint 9 - Issue #52 : Machine à états de partie BO3', () => {
  describe('Règle pure evaluateBo3Outcome (v1-contracts.md §2.1)', () => {
    it('évalue la victoire rapide 2-0, la continuité, la manche 3 et le nul MAX_ROUNDS_DRAW', () => {
      assert.deepEqual(BO3_CONFIG, { winsRequired: 2, maxRounds: 3 });
      assert.deepEqual(MATCH_END_REASONS, {
        BO3_VICTORY: 'BO3_VICTORY',
        MAX_ROUNDS_DRAW: 'MAX_ROUNDS_DRAW',
        FORFEIT: 'FORFEIT',
      });

      assert.deepEqual(
        evaluateBo3Outcome({
          scores: { p1: 1, p2: 0 },
          currentRound: 1,
          player1Id: 10,
          player2Id: 20,
        }),
        { finished: false, winnerId: null, reason: null, nextRoundNumber: 2 }
      );

      assert.deepEqual(
        evaluateBo3Outcome({
          scores: { p1: 2, p2: 0 },
          currentRound: 2,
          player1Id: 10,
          player2Id: 20,
        }),
        {
          finished: true,
          winnerId: 10,
          reason: 'BO3_VICTORY',
          nextRoundNumber: null,
        }
      );

      assert.deepEqual(
        evaluateBo3Outcome({
          scores: { p1: 1, p2: 1 },
          currentRound: 2,
          player1Id: 10,
          player2Id: 20,
        }),
        { finished: false, winnerId: null, reason: null, nextRoundNumber: 3 }
      );

      assert.deepEqual(
        evaluateBo3Outcome({
          scores: { p1: 0, p2: 1 },
          currentRound: 3,
          player1Id: 10,
          player2Id: 20,
        }),
        {
          finished: true,
          winnerId: 20,
          reason: 'BO3_VICTORY',
          nextRoundNumber: null,
        }
      );

      assert.deepEqual(
        evaluateBo3Outcome({
          scores: { p1: 1, p2: 1 },
          currentRound: 3,
          player1Id: 10,
          player2Id: 20,
        }),
        {
          finished: true,
          winnerId: null,
          reason: 'MAX_ROUNDS_DRAW',
          nextRoundNumber: null,
        }
      );
    });
  });

  describe('Orchestration complète BO3 avec Socket.io (#47 + #48 + #100 + #52)', () => {
    it('enchaîne Manche 1 -> Simulation -> Intermède -> Manche 2 -> Victoire 2-0 et hook onMatchFinalize', async () => {
      const sim = createFakeSimulationService([
        { winnerId: 'bot1', finishReason: 'ELIMINATION' },
        { winnerId: 'bot1', finishReason: 'ELIMINATION' },
      ]);
      const repo = createFakeMatchRepository();
      const finalizeHookCalls = [];
      const stack = await setupBo3Stack({
        simulationService: sim,
        matchRepository: repo,
        onMatchFinalize({ matchId, winnerId, reason, scores }) {
          finalizeHookCalls.push({ matchId, winnerId, reason, scores });
          return {
            elo: {
              p1: { before: 1050, after: 1065, delta: 15 },
              p2: { before: 1020, after: 1005, delta: -15 },
            },
            missionsUpdated: [{ mission_id: 1, current_wins: 1 }],
            unlockedClasses: [],
            persisted: false,
          };
        },
      });

      const clients = [];
      try {
        const c1 = await connectClient(
          stack.url,
          createSignedToken({ player_id: 10, username: 'Alpha' })
        );
        const c2 = await connectClient(
          stack.url,
          createSignedToken({ player_id: 20, username: 'Beta' })
        );
        clients.push(c1, c2);

        const simR1P = waitForEvent(
          c1,
          'round:simulating',
          (e) => e.roundNumber === 1
        );
        const resR1P = waitForEvent(
          c1,
          'round:result',
          (e) => e.roundNumber === 1
        );
        const interR1P = waitForEvent(c1, 'round:intermission');
        const stateR2P = waitForEvent(
          c1,
          'match:state',
          (s) => s.currentRound === 2 && s.status === 'CODING'
        );

        stack.matchHandler.registerMatch(createSampleMatchEvent(901));
        c1.emit('match:ready', { matchId: 901 });
        c2.emit('match:ready', { matchId: 901 });

        await waitForEvent(
          c1,
          'timer:tick',
          (t) => t.roundNumber === 1 && t.phase === TIMER_PHASES.CODING
        );

        c1.emit('round:submit_code', {
          matchId: 901,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.attack()',
        });
        c2.emit('round:submit_code', {
          matchId: 901,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.wait()',
        });

        const [simR1, resR1, interR1, stateR2] = await Promise.all([
          simR1P,
          resR1P,
          interR1P,
          stateR2P,
        ]);

        assert.deepEqual(simR1, { matchId: 901, roundNumber: 1 });
        assert.equal(resR1.winnerId, 10);
        assert.deepEqual(resR1.scores, { p1: 1, p2: 0 });
        assert.equal(interR1.nextRoundNumber, 2);
        assert.deepEqual(interR1.scores, { p1: 1, p2: 0 });
        assert.equal(stateR2.locked, false);
        assert.equal(stateR2.lastCode, 'def on_tick(g):\n    g.attack()');

        // Manche 2 -> seconde victoire P1 -> BO3_VICTORY (2-0)
        const matchEndC1P = waitForEvent(c1, 'match:end');
        const matchEndC2P = waitForEvent(c2, 'match:end');

        c1.emit('round:submit_code', {
          matchId: 901,
          roundNumber: 2,
          code_content: 'def on_tick(g):\n    g.charge("E")',
        });
        c2.emit('round:submit_code', {
          matchId: 901,
          roundNumber: 2,
          code_content: 'def on_tick(g):\n    g.snipe(1)',
        });

        const [end1, end2] = await Promise.all([matchEndC1P, matchEndC2P]);
        assert.equal(end1.matchId, 901);
        assert.equal(end1.winnerId, 10);
        assert.equal(end1.reason, 'BO3_VICTORY');
        assert.deepEqual(end1.scores, { p1: 2, p2: 0 });
        assert.deepEqual(end1.elo, {
          p1: { before: 1050, after: 1065, delta: 15 },
          p2: { before: 1020, after: 1005, delta: -15 },
        });
        assert.deepEqual(end1.missionsUpdated, [
          { mission_id: 1, current_wins: 1 },
        ]);
        assert.equal(end2.winnerId, 10);

        assert.equal(repo.savedRounds.length, 2);
        assert.equal(repo.finalized.length, 1);
        assert.equal(repo.finalized[0].p1EloDelta, 15);
        assert.equal(repo.finalized[0].p2EloDelta, -15);
        assert.equal(finalizeHookCalls.length, 1);
        assert.equal(stack.matchHandler.isPlayerInActiveMatch(10), false);
        assert.equal(stack.matchHandler.isPlayerInActiveMatch(20), false);
      } finally {
        stack.submissionHandler.cleanup();
        stack.timerManager.stopAll();
        stack.matchHandler.cleanup();
        await closeAll({
          httpServer: stack.httpServer,
          io: stack.io,
          clients,
        });
      }
    });

    it('joue les 3 manches avec égalités (0-0, 1-0, 1-1) et conclut MAX_ROUNDS_DRAW', async () => {
      const sim = createFakeSimulationService([
        { winnerId: null, finishReason: 'DOUBLE_KO' },
        { winnerId: 'bot1', finishReason: 'ELIMINATION' },
        { winnerId: 'bot2', finishReason: 'ELIMINATION' },
      ]);
      const repo = createFakeMatchRepository();
      const stack = await setupBo3Stack({
        simulationService: sim,
        matchRepository: repo,
      });

      const clients = [];
      try {
        const c1 = await connectClient(
          stack.url,
          createSignedToken({ player_id: 10, username: 'Alpha' })
        );
        const c2 = await connectClient(
          stack.url,
          createSignedToken({ player_id: 20, username: 'Beta' })
        );
        clients.push(c1, c2);

        const endP = waitForEvent(c1, 'match:end');
        stack.matchHandler.registerMatch(createSampleMatchEvent(902));
        c1.emit('match:ready', { matchId: 902 });
        c2.emit('match:ready', { matchId: 902 });

        for (const roundNumber of [1, 2, 3]) {
          if (roundNumber > 1) {
            await waitForEvent(
              c1,
              'match:state',
              (s) => s.currentRound === roundNumber && s.status === 'CODING'
            );
          } else {
            await waitForEvent(
              c1,
              'timer:tick',
              (t) => t.roundNumber === 1 && t.phase === TIMER_PHASES.CODING
            );
          }

          c1.emit('round:submit_code', {
            matchId: 902,
            roundNumber,
            code_content: `def on_tick(g):\n    g.wait() # r${roundNumber}`,
          });
          c2.emit('round:submit_code', {
            matchId: 902,
            roundNumber,
            code_content: `def on_tick(g):\n    g.wait() # r${roundNumber}`,
          });
        }

        const end = await endP;
        assert.equal(end.winnerId, null);
        assert.equal(end.reason, 'MAX_ROUNDS_DRAW');
        assert.deepEqual(end.scores, { p1: 1, p2: 1 });
        assert.equal(repo.savedRounds.length, 3);
        assert.equal(repo.finalized[0].winnerId, null);
        assert.equal(stack.matchHandler.isPlayerInActiveMatch(10), false);
      } finally {
        stack.submissionHandler.cleanup();
        stack.timerManager.stopAll();
        stack.matchHandler.cleanup();
        await closeAll({
          httpServer: stack.httpServer,
          io: stack.io,
          clients,
        });
      }
    });

    it('finalise le match en FORFEIT après expiration du délai de grâce', async () => {
      const sim = createFakeSimulationService();
      const repo = createFakeMatchRepository();
      const stack = await setupBo3Stack({
        simulationService: sim,
        matchRepository: repo,
        graceMs: 50,
      });

      const clients = [];
      try {
        const c1 = await connectClient(
          stack.url,
          createSignedToken({ player_id: 10, username: 'Alpha' })
        );
        const c2 = await connectClient(
          stack.url,
          createSignedToken({ player_id: 20, username: 'Beta' })
        );
        clients.push(c1, c2);

        stack.matchHandler.registerMatch(createSampleMatchEvent(903));
        c1.emit('match:ready', { matchId: 903 });
        c2.emit('match:ready', { matchId: 903 });

        const endP = waitForEvent(c1, 'match:end');
        c2.disconnect();
        const end = await endP;

        assert.equal(end.matchId, 903);
        assert.equal(end.winnerId, 10);
        assert.equal(end.reason, 'FORFEIT');
        assert.equal(repo.finalized.length, 1);
        assert.equal(repo.finalized[0].winnerId, 10);
        assert.equal(stack.matchHandler.isPlayerInActiveMatch(10), false);
        assert.equal(stack.matchHandler.isPlayerInActiveMatch(20), false);
      } finally {
        stack.submissionHandler.cleanup();
        stack.timerManager.stopAll();
        stack.matchHandler.cleanup();
        await closeAll({
          httpServer: stack.httpServer,
          io: stack.io,
          clients,
        });
      }
    });

    it('passe le match en CANCELLED, émet socket:error et libère les joueurs si la simulation plante', async () => {
      const sim = createFakeSimulationService([], { shouldThrow: true });
      const repo = createFakeMatchRepository();
      const stack = await setupBo3Stack({
        simulationService: sim,
        matchRepository: repo,
      });

      const clients = [];
      try {
        const c1 = await connectClient(
          stack.url,
          createSignedToken({ player_id: 10, username: 'Alpha' })
        );
        const c2 = await connectClient(
          stack.url,
          createSignedToken({ player_id: 20, username: 'Beta' })
        );
        clients.push(c1, c2);

        const errP = waitForEvent(c1, 'socket:error');
        stack.matchHandler.registerMatch(createSampleMatchEvent(904));
        c1.emit('match:ready', { matchId: 904 });
        c2.emit('match:ready', { matchId: 904 });

        c1.emit('round:submit_code', {
          matchId: 904,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.wait()',
        });
        c2.emit('round:submit_code', {
          matchId: 904,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.wait()',
        });

        const err = await errP;
        assert.equal(err.code, 'SIMULATION_FAILED');
        await waitUntil(() => !stack.matchHandler.isPlayerInActiveMatch(10));
        assert.equal(repo.finalized[0].status, 'CANCELLED');
        assert.equal(stack.matchHandler.isPlayerInActiveMatch(20), false);
      } finally {
        stack.submissionHandler.cleanup();
        stack.timerManager.stopAll();
        stack.matchHandler.cleanup();
        await closeAll({
          httpServer: stack.httpServer,
          io: stack.io,
          clients,
        });
      }
    });
  });
});
