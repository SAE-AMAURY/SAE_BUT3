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
  DEFAULT_MATCH_TIMER_CONFIG,
  resolveMatchTimerConfig,
  getDurationForPhase,
  createMatchTimerManager,
} from '../services/matchTimer.js';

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

async function waitUntil(predicate, timeoutMs = 2000, stepMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  throw new Error('Timeout en attendant la condition de test');
}

describe('Sprint 8 - Issue #48 : Horloge serveur temps réel', () => {
  describe('resolveMatchTimerConfig & getDurationForPhase', () => {
    it('charge les valeurs par défaut, priorise .env.dist, accepte les fallbacks v1-contracts.md et ignore les valeurs invalides', () => {
      assert.deepEqual(TIMER_PHASES, {
        CODING: 'CODING',
        ADAPTATION: 'ADAPTATION',
        INTERMISSION: 'INTERMISSION',
      });
      assert.deepEqual(DEFAULT_MATCH_TIMER_CONFIG, {
        codingSeconds: 120,
        adaptationSeconds: 60,
        intermissionSeconds: 15,
        disconnectGraceSeconds: 30,
        tickIntervalMs: 1000,
      });

      assert.deepEqual(resolveMatchTimerConfig({}), DEFAULT_MATCH_TIMER_CONFIG);

      const envDist = resolveMatchTimerConfig({
        MATCH_CODING_TIMER_SECONDS: '180',
        MATCH_ROUND_1_DURATION_SEC: '300',
        MATCH_ROUND_TIMER_SECONDS: '90',
        MATCH_ADAPTATION_DURATION_SEC: '75',
        MATCH_INTERMISSION_DURATION_SEC: '20',
        MATCH_RECONNECT_GRACE_SECONDS: '45',
        MATCH_DISCONNECT_GRACE_SEC: '35',
      });
      assert.equal(envDist.codingSeconds, 180);
      assert.equal(envDist.adaptationSeconds, 75);
      assert.equal(envDist.intermissionSeconds, 20);
      assert.equal(envDist.disconnectGraceSeconds, 45);

      const fallbackContracts = resolveMatchTimerConfig({
        MATCH_ROUND_1_DURATION_SEC: '300',
        MATCH_ROUND_TIMER_SECONDS: '90',
        MATCH_DISCONNECT_GRACE_SEC: '35',
      });
      assert.equal(fallbackContracts.codingSeconds, 300);
      assert.equal(fallbackContracts.adaptationSeconds, 90);
      assert.equal(fallbackContracts.disconnectGraceSeconds, 35);

      const invalid = resolveMatchTimerConfig(
        {
          MATCH_CODING_TIMER_SECONDS: '-10',
          MATCH_ROUND_TIMER_SECONDS: 'abc',
          MATCH_RECONNECT_GRACE_SECONDS: '0',
        },
        { tickIntervalMs: 500 }
      );
      assert.equal(invalid.codingSeconds, 120);
      assert.equal(invalid.adaptationSeconds, 60);
      assert.equal(invalid.disconnectGraceSeconds, 30);
      assert.equal(invalid.tickIntervalMs, 500);
    });

    it('retourne la durée correspondante par phase et rejette une phase inconnue', () => {
      const cfg = {
        codingSeconds: 200,
        adaptationSeconds: 80,
        intermissionSeconds: 12,
      };
      assert.equal(getDurationForPhase(TIMER_PHASES.CODING, cfg), 200);
      assert.equal(getDurationForPhase(TIMER_PHASES.ADAPTATION, cfg), 80);
      assert.equal(getDurationForPhase(TIMER_PHASES.INTERMISSION, cfg), 12);
      assert.throws(() => getDurationForPhase('UNKNOWN', cfg), /phase/i);
    });
  });

  describe('createMatchTimerManager (décompte monotone, anti-dérive, contrôle)', () => {
    it('émet le tick initial puis décrémente jusqu’à 0 et déclenche onExpire une seule fois', async () => {
      const emitted = [];
      const expired = [];
      const sessionUpdates = [];

      const fakeIo = {
        to(room) {
          return {
            emit(eventName, payload) {
              emitted.push({ room, eventName, payload });
            },
          };
        },
      };
      const fakeMatchHandler = {
        emitToMatch(matchId, eventName, payload) {
          emitted.push({ room: `match:${matchId}`, eventName, payload });
        },
        updateSessionState(matchId, patch) {
          sessionUpdates.push({ matchId, patch });
        },
      };

      const manager = createMatchTimerManager({
        io: fakeIo,
        matchSocketHandler: fakeMatchHandler,
        now: () => 100000,
        config: { tickIntervalMs: 30 },
      });

      try {
        manager.startPhase({
          matchId: 101,
          roundNumber: 1,
          phase: TIMER_PHASES.CODING,
          durationSeconds: 3,
          onExpire(info) {
            expired.push(info);
          },
        });

        assert.equal(manager.hasActiveTimer(101), true);
        assert.equal(manager.getTimerState(101).totalSeconds, 3);
        assert.equal(emitted.length, 1);
        assert.equal(emitted[0].room, 'match:101');
        assert.equal(emitted[0].eventName, 'timer:tick');
        assert.equal(emitted[0].payload.matchId, 101);
        assert.equal(emitted[0].payload.roundNumber, 1);
        assert.equal(emitted[0].payload.phase, 'CODING');
        assert.equal(emitted[0].payload.remainingSeconds, 3);
        assert.equal(emitted[0].payload.totalSeconds, 3);
        assert.ok(!Number.isNaN(Date.parse(emitted[0].payload.serverTime)));

        await waitUntil(
          () => expired.length === 1 && !manager.hasActiveTimer(101)
        );

        assert.deepEqual(
          emitted.map((e) => e.payload.remainingSeconds),
          [3, 2, 1, 0]
        );
        assert.equal(expired.length, 1);
        assert.equal(expired[0].matchId, 101);
        assert.equal(expired[0].phase, 'CODING');
        assert.equal(manager.hasActiveTimer(101), false);
        assert.equal(manager.getTimerState(101), null);
        assert.equal(sessionUpdates[0].patch.phaseEndsAt !== null, true);
        assert.equal(
          sessionUpdates[sessionUpdates.length - 1].patch.phaseEndsAt,
          null
        );
      } finally {
        manager.stopAll();
      }
    });

    it('rattrape la dérive sans jamais émettre de valeur négative et gère durationSeconds: 0', async () => {
      let currentNow = 100000;
      const emitted = [];
      const expired = [];

      const fakeIo = {
        to() {
          return {
            emit(eventName, payload) {
              emitted.push({ eventName, payload });
            },
          };
        },
      };

      const manager = createMatchTimerManager({
        io: fakeIo,
        now: () => currentNow,
        config: { tickIntervalMs: 25 },
      });

      try {
        // durationSeconds: 0 -> émet 0 immédiatement et expire une fois
        manager.startPhase({
          matchId: 201,
          roundNumber: 1,
          phase: TIMER_PHASES.INTERMISSION,
          durationSeconds: 0,
          onExpire(info) {
            expired.push(info.matchId);
          },
        });
        assert.equal(emitted.length, 1);
        assert.equal(emitted[0].payload.remainingSeconds, 0);
        assert.equal(manager.hasActiveTimer(201), false);
        assert.deepEqual(expired, [201]);

        // Dérive importante de l'horloge : rattrapage immédiat à 0 sans négatif
        emitted.length = 0;
        expired.length = 0;
        manager.startPhase({
          matchId: 202,
          roundNumber: 2,
          phase: TIMER_PHASES.ADAPTATION,
          durationSeconds: 5,
          onExpire(info) {
            expired.push(info.matchId);
          },
        });
        assert.equal(emitted[0].payload.remainingSeconds, 5);

        currentNow += 200; // 200ms / 25ms = 8 unités écoulées (> 5)
        await new Promise((resolve) => setTimeout(resolve, 45));

        const remainingValues = emitted.map((e) => e.payload.remainingSeconds);
        assert.ok(remainingValues.every((v) => v >= 0));
        assert.equal(remainingValues[remainingValues.length - 1], 0);
        assert.deepEqual(expired, [202]);
      } finally {
        manager.stopAll();
      }
    });

    it('annule proprement avec stopTimer, remplace un timer existant sans onExpire et isole plusieurs matchs', async () => {
      const emitted = [];
      const expired = [];

      const fakeIo = {
        to(room) {
          return {
            emit(eventName, payload) {
              emitted.push({ room, payload });
            },
          };
        },
      };

      const manager = createMatchTimerManager({
        io: fakeIo,
        config: { tickIntervalMs: 30 },
      });

      try {
        manager.startPhase({
          matchId: 301,
          roundNumber: 1,
          phase: TIMER_PHASES.CODING,
          durationSeconds: 4,
          onExpire() {
            expired.push('301-old');
          },
        });
        manager.startPhase({
          matchId: 302,
          roundNumber: 1,
          phase: TIMER_PHASES.CODING,
          durationSeconds: 2,
          onExpire() {
            expired.push('302');
          },
        });

        // Remplacement du timer 301 : l'ancien ne doit pas expirer
        manager.startPhase({
          matchId: 301,
          roundNumber: 1,
          phase: TIMER_PHASES.ADAPTATION,
          durationSeconds: 5,
          onExpire() {
            expired.push('301-new');
          },
        });

        // Arrêt manuel du 301 avant expiration
        assert.equal(manager.stopTimer(301), true);
        assert.equal(manager.stopTimer(301), false);
        assert.equal(manager.hasActiveTimer(301), false);

        await waitUntil(
          () => expired.length === 1 && !manager.hasActiveTimer(302)
        );

        assert.deepEqual(expired, ['302']);
        assert.equal(manager.hasActiveTimer(302), false);
      } finally {
        manager.stopAll();
      }
    });
  });

  describe('Intégration Socket.io réelle avec matchSocketHandler (#47 + #48)', () => {
    it('démarre le chronomètre quand les 2 joueurs sont ready, diffuse timer:tick dans match:<id> et met à jour phaseEndsAt', async () => {
      const { httpServer, url } = await startHttpServer();
      const expiredEvents = [];
      let handler = null;
      let timerManager = null;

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
        onBothPlayersReady(session) {
          timerManager.startPhase({
            matchId: session.matchId,
            roundNumber: session.currentRound,
            phase: TIMER_PHASES.CODING,
            durationSeconds: 3,
            onExpire(info) {
              expiredEvents.push(info);
            },
          });
        },
      });

      timerManager = createMatchTimerManager({
        io,
        matchSocketHandler: handler,
        now: () => 100000,
        config: { tickIntervalMs: 40 },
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

        const c1Ticks = [];
        const c2Ticks = [];
        let outsiderTicks = 0;
        c1.on('timer:tick', (p) => c1Ticks.push(p));
        c2.on('timer:tick', (p) => c2Ticks.push(p));
        outsider.on('timer:tick', () => {
          outsiderTicks += 1;
        });

        handler.registerMatch({
          match: { match_id: 888, status: 'CODING', current_round: 1 },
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

        const firstTickP = waitForEvent(
          c1,
          'timer:tick',
          (t) => t.remainingSeconds === 3
        );
        const zeroTickP = waitForEvent(
          c1,
          'timer:tick',
          (t) => t.remainingSeconds === 0
        );
        const zeroTickC2P = waitForEvent(
          c2,
          'timer:tick',
          (t) => t.remainingSeconds === 0
        );

        c1.emit('match:ready', { matchId: 888 });
        c2.emit('match:ready', { matchId: 888 });

        // Dès le premier tick, vérifie que match:reconnect expose phaseEndsAt
        await firstTickP;
        const reconStateP = waitForEvent(c1, 'match:state');
        c1.emit('match:reconnect', { matchId: 888 });
        const reconState = await reconStateP;
        assert.ok(reconState.phaseEndsAt);

        await Promise.all([zeroTickP, zeroTickC2P]);
        await waitUntil(() => expiredEvents.length === 1);

        assert.deepEqual(
          c1Ticks.map((t) => t.remainingSeconds),
          [3, 2, 1, 0]
        );
        assert.deepEqual(
          c2Ticks.map((t) => t.remainingSeconds),
          [3, 2, 1, 0]
        );
        assert.equal(outsiderTicks, 0);
        assert.equal(expiredEvents.length, 1);
        assert.equal(expiredEvents[0].matchId, 888);
      } finally {
        timerManager.stopAll();
        handler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });
  });
});
