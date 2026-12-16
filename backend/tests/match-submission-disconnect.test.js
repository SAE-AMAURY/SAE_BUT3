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
import {
  MAX_CODE_LENGTH,
  DEFAULT_PASSIVE_SCRIPT,
  validateSubmittedCode,
  resolveFallbackCode,
  createMatchSubmissionHandler,
} from '../services/matchSubmissionHandler.js';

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

function createSampleMatchEvent(matchId = 601) {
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

function createScriptDb({
  scriptsByPlayer = new Map(),
  shouldFail = false,
} = {}) {
  const queries = [];
  return {
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (shouldFail) {
        throw new Error('DB read error');
      }
      const playerId = Number(params[0]);
      const code = scriptsByPlayer.get(playerId);
      return {
        rows: code ? [{ code_content: code }] : [],
      };
    },
  };
}

describe('Sprint 9 - Issue #100 : Soumission de code, verrouillage et déconnexions', () => {
  describe('validateSubmittedCode & resolveFallbackCode', () => {
    it('valide les contraintes de taille et de contenu du code soumis', () => {
      assert.equal(MAX_CODE_LENGTH, 50000);
      assert.equal(
        DEFAULT_PASSIVE_SCRIPT,
        'def on_tick(game):\n    game.wait()\n'
      );

      for (const bad of [
        null,
        undefined,
        123,
        '',
        '   \n\t  ',
        'x'.repeat(50001),
      ]) {
        assert.equal(validateSubmittedCode(bad).valid, false);
      }

      assert.equal(
        validateSubmittedCode('def on_tick(game):\n    game.wait()').valid,
        true
      );
      assert.equal(validateSubmittedCode('a'.repeat(50000)).valid, true);
    });

    it('applique strictement la priorité de fallback (précédent -> brouillon DB -> passif)', async () => {
      const dbWithDraft = createScriptDb({
        scriptsByPlayer: new Map([
          [20, 'def on_tick(game):\n    game.move("E")'],
        ]),
      });

      // 1. previousCode prioritaire sans requête DB
      const fromPrev = await resolveFallbackCode({
        playerId: 20,
        previousCode: 'def on_tick(game):\n    game.attack()',
        db: dbWithDraft,
      });
      assert.equal(fromPrev, 'def on_tick(game):\n    game.attack()');
      assert.equal(dbWithDraft.queries.length, 0);

      // 2. Brouillon en base avec requête SQL paramétrée
      const fromDb = await resolveFallbackCode({
        playerId: 20,
        previousCode: null,
        db: dbWithDraft,
      });
      assert.equal(fromDb, 'def on_tick(game):\n    game.move("E")');
      assert.equal(dbWithDraft.queries.length, 1);
      assert.deepEqual(dbWithDraft.queries[0].params, [20]);
      assert.match(dbWithDraft.queries[0].sql, /\$1/);

      // 3. Aucun script en base -> script passif
      const dbEmpty = createScriptDb();
      const fromDefault = await resolveFallbackCode({
        playerId: 99,
        previousCode: null,
        db: dbEmpty,
      });
      assert.equal(fromDefault, DEFAULT_PASSIVE_SCRIPT);

      // 4. Erreur DB -> repli sûr sur script passif sans crash
      const dbFail = createScriptDb({ shouldFail: true });
      const fromFail = await resolveFallbackCode({
        playerId: 20,
        previousCode: null,
        db: dbFail,
      });
      assert.equal(fromFail, DEFAULT_PASSIVE_SCRIPT);
    });
  });

  describe('Soumission round:submit_code, verrouillage et fallback 0s', () => {
    it('valide les erreurs, verrouille les joueurs, stoppe le timer quand allLocked=true et supporte resetRoundLockState', async () => {
      const { httpServer, url } = await startHttpServer();
      const bothLockedCalls = [];
      let matchHandler = null;
      let timerManager = null;
      let submissionHandler = null;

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
      });
      timerManager = createMatchTimerManager({
        io,
        matchSocketHandler: matchHandler,
        now: () => 100000,
        config: { tickIntervalMs: 50 },
      });
      submissionHandler = createMatchSubmissionHandler({
        matchSocketHandler: matchHandler,
        matchTimerManager: timerManager,
        registry,
        db: createScriptDb(),
        onBothPlayersLocked(evt) {
          bothLockedCalls.push(evt);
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
        const outsider = await connectClient(
          url,
          createSignedToken({ player_id: 99, username: 'Intruder' })
        );
        clients.push(c1, c2, outsider);

        matchHandler.registerMatch(createSampleMatchEvent(601));
        timerManager.startPhase({
          matchId: 601,
          roundNumber: 1,
          phase: TIMER_PHASES.CODING,
          durationSeconds: 30,
        });

        // MATCH_NOT_FOUND
        const errMissingP = waitForEvent(c1, 'socket:error');
        c1.emit('round:submit_code', {
          matchId: 99999,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.wait()',
        });
        assert.equal((await errMissingP).code, 'MATCH_NOT_FOUND');

        // NOT_IN_MATCH
        const errOutsiderP = waitForEvent(outsider, 'socket:error');
        outsider.emit('round:submit_code', {
          matchId: 601,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.wait()',
        });
        assert.equal((await errOutsiderP).code, 'NOT_IN_MATCH');

        // INVALID_CODE
        const errEmptyP = waitForEvent(c1, 'socket:error');
        c1.emit('round:submit_code', {
          matchId: 601,
          roundNumber: 1,
          code_content: '   ',
        });
        assert.equal((await errEmptyP).code, 'INVALID_CODE');

        // Mauvais roundNumber -> ROUND_LOCKED
        const errRoundP = waitForEvent(c1, 'socket:error');
        c1.emit('round:submit_code', {
          matchId: 601,
          roundNumber: 2,
          code_content: 'def on_tick(g):\n    g.wait()',
        });
        assert.equal((await errRoundP).code, 'ROUND_LOCKED');

        // Joueur 1 soumet -> allLocked: false
        const lock1C1P = waitForEvent(
          c1,
          'round:locked',
          (e) => e.playerId === 10
        );
        const lock1C2P = waitForEvent(
          c2,
          'round:locked',
          (e) => e.playerId === 10
        );
        c1.emit('round:submit_code', {
          matchId: 601,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.move("E")',
        });
        const [lock1C1, lock1C2] = await Promise.all([lock1C1P, lock1C2P]);
        assert.deepEqual(lock1C1, {
          matchId: 601,
          roundNumber: 1,
          playerId: 10,
          allLocked: false,
        });
        assert.equal(lock1C2.allLocked, false);
        assert.equal(matchHandler.getSession(601).lockedByPlayer[10], true);
        assert.equal(timerManager.hasActiveTimer(601), true);

        // Seconde soumission joueur 1 -> ROUND_LOCKED
        const errRelockP = waitForEvent(c1, 'socket:error');
        c1.emit('round:submit_code', {
          matchId: 601,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.wait()',
        });
        assert.equal((await errRelockP).code, 'ROUND_LOCKED');

        // Joueur 2 soumet -> allLocked: true, timer stoppé, callback unique
        const lock2P = waitForEvent(
          c1,
          'round:locked',
          (e) => e.playerId === 20
        );
        c2.emit('round:submit_code', {
          matchId: 601,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.attack()',
        });
        const lock2 = await lock2P;
        assert.deepEqual(lock2, {
          matchId: 601,
          roundNumber: 1,
          playerId: 20,
          allLocked: true,
        });
        assert.equal(timerManager.hasActiveTimer(601), false);
        assert.equal(bothLockedCalls.length, 1);
        assert.equal(bothLockedCalls[0].trigger, 'all_locked');
        assert.deepEqual(bothLockedCalls[0].codes, {
          p1: 'def on_tick(g):\n    g.move("E")',
          p2: 'def on_tick(g):\n    g.attack()',
        });

        // Reset pour round 2 : déverrouille tout en gardant lastCodeByPlayer
        submissionHandler.resetRoundLockState(601, 2);
        const session = matchHandler.getSession(601);
        assert.equal(session.currentRound, 2);
        assert.equal(session.lockedByPlayer[10], false);
        assert.equal(session.lockedByPlayer[20], false);
        assert.equal(
          session.lastCodeByPlayer[10],
          'def on_tick(g):\n    g.move("E")'
        );
      } finally {
        submissionHandler.cleanup();
        timerManager.stopAll();
        matchHandler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });

    it('applique le fallback automatique à 0s (DB en Manche 1, précédent en Manche 2) de manière idempotente', async () => {
      const { httpServer, url } = await startHttpServer();
      const db = createScriptDb({
        scriptsByPlayer: new Map([[20, 'def on_tick(g):\n    g.move("W")']]),
      });
      const bothLockedCalls = [];
      let matchHandler = null;
      let submissionHandler = null;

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
      });
      submissionHandler = createMatchSubmissionHandler({
        matchSocketHandler: matchHandler,
        registry,
        db,
        onBothPlayersLocked(evt) {
          bothLockedCalls.push(evt);
        },
      });

      const clients = [];
      try {
        const c1 = await connectClient(
          url,
          createSignedToken({ player_id: 10, username: 'Alpha' })
        );
        clients.push(c1);

        matchHandler.registerMatch(createSampleMatchEvent(602));

        // Manche 1 : seul joueur 1 soumet ; joueur 2 absent -> fallback DB
        const lockP1P = waitForEvent(
          c1,
          'round:locked',
          (e) => e.roundNumber === 1 && e.playerId === 10
        );
        c1.emit('round:submit_code', {
          matchId: 602,
          roundNumber: 1,
          code_content: 'def on_tick(g):\n    g.charge("E")',
        });
        await lockP1P;

        const lockP2AutoP = waitForEvent(
          c1,
          'round:locked',
          (e) => e.roundNumber === 1 && e.playerId === 20
        );
        await submissionHandler.handleCodingTimerExpired({
          matchId: 602,
          roundNumber: 1,
        });
        const lockP2Auto = await lockP2AutoP;
        assert.equal(lockP2Auto.allLocked, true);
        assert.equal(bothLockedCalls.length, 1);
        assert.equal(bothLockedCalls[0].trigger, 'timer_expired');
        assert.deepEqual(bothLockedCalls[0].codes, {
          p1: 'def on_tick(g):\n    g.charge("E")',
          p2: 'def on_tick(g):\n    g.move("W")',
        });

        // Idempotence : rappel sur Manche 1 déjà clôturée -> sans effet
        await submissionHandler.handleCodingTimerExpired({
          matchId: 602,
          roundNumber: 1,
        });
        assert.equal(bothLockedCalls.length, 1);

        // Manche 2 : aucun des deux ne soumet -> hérite des codes Manche 1 sans DB
        submissionHandler.resetRoundLockState(602, 2);
        const queriesBeforeR2 = db.queries.length;
        await submissionHandler.handleCodingTimerExpired({
          matchId: 602,
          roundNumber: 2,
        });
        assert.equal(db.queries.length, queriesBeforeR2);
        assert.equal(bothLockedCalls.length, 2);
        assert.deepEqual(bothLockedCalls[1].codes, {
          p1: 'def on_tick(g):\n    g.charge("E")',
          p2: 'def on_tick(g):\n    g.move("W")',
        });
      } finally {
        submissionHandler.cleanup();
        matchHandler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });
  });

  describe('Déconnexions, délai de grâce, reconnexion et FORFEIT', () => {
    it('émet match:opponent_disconnected puis match:opponent_reconnected si reconnexion dans le délai, et ignore le remplacement de socket', async () => {
      const { httpServer, url } = await startHttpServer();
      const forfeits = [];
      let matchHandler = null;
      let submissionHandler = null;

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
        onPlayerReconnected(session, playerId) {
          submissionHandler.handlePlayerReconnected(session.matchId, playerId);
        },
      });
      submissionHandler = createMatchSubmissionHandler({
        matchSocketHandler: matchHandler,
        registry,
        db: createScriptDb(),
        config: { disconnectGraceSeconds: 30 },
        graceMs: 120,
        onPlayerForfeit(evt) {
          forfeits.push(evt);
        },
      });

      const clients = [];
      try {
        const token10 = createSignedToken({ player_id: 10, username: 'Alpha' });
        const token20 = createSignedToken({ player_id: 20, username: 'Beta' });
        const c1 = await connectClient(url, token10);
        const c2 = await connectClient(url, token20);
        clients.push(c1, c2);

        matchHandler.registerMatch(createSampleMatchEvent(603));

        // 1. Remplacement direct de socket -> ne doit PAS déclencher opponent_disconnected
        let falseDisconnects = 0;
        c1.on('match:opponent_disconnected', () => {
          falseDisconnects += 1;
        });
        const c2OldOff = new Promise((resolve) =>
          c2.once('disconnect', resolve)
        );
        const c2Replaced = await connectClient(url, token20);
        clients.push(c2Replaced);
        await c2OldOff;
        await new Promise((resolve) => setTimeout(resolve, 40));
        assert.equal(falseDisconnects, 0);

        // 2. Déconnexion réelle du joueur 2 -> opponent_disconnected reçu par joueur 1
        const oppDiscP = waitForEvent(c1, 'match:opponent_disconnected');
        c2Replaced.disconnect();
        const oppDisc = await oppDiscP;
        assert.deepEqual(oppDisc, {
          matchId: 603,
          playerId: 20,
          graceSeconds: 30,
        });

        // 3. Reconnexion avant la fin du délai de grâce -> opponent_reconnected (une seule fois) + pas de forfait
        let reconnectCount = 0;
        c1.on('match:opponent_reconnected', () => {
          reconnectCount += 1;
        });
        const oppReconP = waitForEvent(c1, 'match:opponent_reconnected');
        const c2Back = await connectClient(url, token20);
        clients.push(c2Back);
        c2Back.emit('match:reconnect', { matchId: 603 });
        const oppRecon = await oppReconP;
        assert.deepEqual(oppRecon, {
          matchId: 603,
          playerId: 20,
        });

        await new Promise((resolve) => setTimeout(resolve, 150));
        assert.equal(reconnectCount, 1);
        assert.equal(forfeits.length, 0);
      } finally {
        submissionHandler.cleanup();
        matchHandler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });

    it('déclenche FORFEIT, stoppe le timer et passe la session en FINISHED si la grâce expire', async () => {
      const { httpServer, url } = await startHttpServer();
      const forfeits = [];
      let matchHandler = null;
      let timerManager = null;
      let submissionHandler = null;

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
      });
      timerManager = createMatchTimerManager({
        io,
        matchSocketHandler: matchHandler,
        config: { tickIntervalMs: 50 },
      });
      submissionHandler = createMatchSubmissionHandler({
        matchSocketHandler: matchHandler,
        matchTimerManager: timerManager,
        registry,
        db: createScriptDb(),
        graceMs: 60,
        onPlayerForfeit(evt) {
          forfeits.push(evt);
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

        matchHandler.registerMatch(createSampleMatchEvent(604));
        timerManager.startPhase({
          matchId: 604,
          roundNumber: 1,
          phase: TIMER_PHASES.CODING,
          durationSeconds: 30,
        });

        const oppDiscP = waitForEvent(c1, 'match:opponent_disconnected');
        c2.disconnect();
        await oppDiscP;

        await waitUntil(() => forfeits.length === 1);
        await new Promise((resolve) => setTimeout(resolve, 40));

        assert.equal(forfeits.length, 1);
        assert.equal(forfeits[0].matchId, 604);
        assert.equal(forfeits[0].winnerId, 10);
        assert.equal(forfeits[0].forfeitedPlayerId, 20);
        assert.equal(forfeits[0].reason, 'FORFEIT');
        assert.equal(matchHandler.getSession(604).status, 'FINISHED');
        assert.equal(timerManager.hasActiveTimer(604), false);
      } finally {
        submissionHandler.cleanup();
        timerManager.stopAll();
        matchHandler.cleanup();
        await closeAll({ httpServer, io, clients });
      }
    });
  });
});
