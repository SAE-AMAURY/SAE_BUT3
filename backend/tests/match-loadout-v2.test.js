import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOADOUT_TIMER_PHASE,
  DEFAULT_LOADOUT_DURATION_SEC,
  resolveLoadoutDurationSec,
  getDurationForPhase,
  createMatchTimerManager,
} from '../services/matchTimer.js';
import {
  SOCKET_SECURITY_ERROR_CODES,
  DEFAULT_SOCKET_PAYLOAD_LIMITS,
  DEFAULT_SOCKET_RATE_LIMITS,
} from '../middleware/socketSecurity.js';
import { createMatchLoadoutHandler } from '../services/matchLoadoutHandler.js';
import { createMatchOrchestrator } from '../services/matchOrchestrator.js';
import { buildMatchStateSnapshot } from '../services/matchSocketHandler.js';
import { createMatchmakingQueue } from '../services/matchmakingQueue.js';
import {
  buildMatchFoundPayload,
  createMatchmakingService,
} from '../services/matchmakingService.js';
import {
  normalizeSimulationPayload,
  resolveBotClass,
} from '../services/simulationService.js';

function createFakeSocket(playerId) {
  const listeners = new Map();
  const emitted = [];
  return {
    data: { user: { player_id: playerId } },
    emitted,
    on(eventName, handler) {
      listeners.set(eventName, handler);
    },
    async trigger(eventName, payload) {
      const fn = listeners.get(eventName);
      if (fn) {
        await fn(payload);
      }
    },
    emit(eventName, payload) {
      emitted.push({ eventName, payload });
    },
  };
}

function createMemorySessionHarness({
  matchId = 404,
  engineVersion = '2.0.0',
  status = 'LOADOUT',
} = {}) {
  const roomEvents = [];
  const playerEvents = [];
  const session = {
    matchId,
    engineVersion,
    status,
    currentRound: 1,
    scores: { p1: 0, p2: 0 },
    phaseEndsAt: null,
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
      classId: 4,
      className: 'Technomancien',
    },
    map: {
      width: 14,
      height: 10,
      template: 'central_pillars',
      mapSeed: 777,
      obstacles: [],
      spawns: { p1: { x: 0, y: 0 }, p2: { x: 13, y: 9 } },
      portals: [],
      tacticalTiles: [],
    },
    lockedByPlayer: { 10: false, 20: false },
    lastCodeByPlayer: { 10: null, 20: null },
    loadoutLockedByPlayer: { 10: false, 20: false },
    loadoutByPlayer: { 10: [], 20: [] },
  };

  const matchSocketHandler = {
    getSession(id) {
      return Number(id) === matchId ? session : null;
    },
    updateSessionState(id, patch = {}) {
      if (Number(id) !== matchId) return null;
      if (typeof patch.status === 'string') session.status = patch.status;
      if (patch.currentRound) session.currentRound = patch.currentRound;
      if ('phaseEndsAt' in patch) session.phaseEndsAt = patch.phaseEndsAt;
      if (patch.scores) session.scores = { ...session.scores, ...patch.scores };
      if (patch.lockedByPlayer) {
        session.lockedByPlayer = {
          ...session.lockedByPlayer,
          ...patch.lockedByPlayer,
        };
      }
      if (patch.lastCodeByPlayer) {
        session.lastCodeByPlayer = {
          ...session.lastCodeByPlayer,
          ...patch.lastCodeByPlayer,
        };
      }
      if (patch.loadoutLockedByPlayer) {
        session.loadoutLockedByPlayer = {
          ...session.loadoutLockedByPlayer,
          ...patch.loadoutLockedByPlayer,
        };
      }
      if (patch.loadoutByPlayer) {
        session.loadoutByPlayer = {
          ...session.loadoutByPlayer,
          ...patch.loadoutByPlayer,
        };
      }
      return session;
    },
    emitToMatch(id, eventName, payload) {
      roomEvents.push({ matchId: id, eventName, payload });
    },
    unregisterMatch() {
      return true;
    },
  };

  const io = {
    to(room) {
      return {
        emit(eventName, payload) {
          playerEvents.push({ room, eventName, payload });
        },
      };
    },
  };

  return { session, matchSocketHandler, io, roomEvents, playerEvents };
}

describe('Lot 1 v2.0 - Issue #149 : Phase pré-match LOADOUT', () => {
  it('configure LOADOUT dans matchTimer et socketSecurity sans casser v1', () => {
    assert.equal(LOADOUT_TIMER_PHASE, 'LOADOUT');
    assert.equal(DEFAULT_LOADOUT_DURATION_SEC, 30);
    assert.equal(resolveLoadoutDurationSec({}), 30);
    assert.equal(
      resolveLoadoutDurationSec({ MATCH_LOADOUT_DURATION_SEC: '45' }),
      45
    );
    assert.equal(getDurationForPhase('LOADOUT', { loadoutSeconds: 25 }), 25);
    assert.equal(DEFAULT_SOCKET_PAYLOAD_LIMITS['match:select_loadout'], 1024);
    assert.equal(
      DEFAULT_SOCKET_RATE_LIMITS.perEventLimits['match:select_loadout'],
      10
    );
    assert.ok(SOCKET_SECURITY_ERROR_CODES.INVALID_PAYLOAD);

    const timer = createMatchTimerManager({
      env: { MATCH_LOADOUT_DURATION_SEC: '20' },
      config: { tickIntervalMs: 50 },
    });
    assert.equal(timer.getLoadoutDurationSec(), 20);
    timer.stopAll();
  });

  it('valide la sélection, verrouille, persiste et lance CODING avec loadout privé', async () => {
    const harness = createMemorySessionHarness();
    const savedLoadouts = [];
    const stateUpdates = [];

    const repo = {
      async savePlayerLoadout(matchId, slot, spells) {
        savedLoadouts.push({ matchId, slot, spells });
      },
      async updateMatchState(matchId, patch) {
        stateUpdates.push({ matchId, ...patch });
      },
    };

    const timerManager = createMatchTimerManager({
      io: harness.io,
      matchSocketHandler: harness.matchSocketHandler,
      config: { loadoutSeconds: 30, codingSeconds: 120, tickIntervalMs: 500 },
    });

    let orchestrator = null;
    const loadoutHandler = createMatchLoadoutHandler({
      matchSocketHandler: harness.matchSocketHandler,
      matchTimerManager: timerManager,
      matchRepository: repo,
      onBothLoadoutsLocked(evt) {
        return orchestrator.handleLoadoutsComplete(evt);
      },
    });

    const submissionHandler = {
      handleCodingTimerExpired() {},
      clearMatchState() {},
      resetRoundLockState() {},
    };

    const simCalls = [];
    orchestrator = createMatchOrchestrator({
      io: harness.io,
      matchSocketHandler: harness.matchSocketHandler,
      matchTimerManager: timerManager,
      matchSubmissionHandler: submissionHandler,
      matchLoadoutHandler: loadoutHandler,
      matchRepository: repo,
      simulationService: {
        async runSimulation(payload) {
          simCalls.push(payload);
          return { winner: null, finishReason: 'MAX_ROUNDS_REACHED', log: {} };
        },
      },
    });

    try {
      const s1 = createFakeSocket(10);
      const s2 = createFakeSocket(20);
      const sOut = createFakeSocket(99);
      loadoutHandler.attachSocket(s1, s1.data.user);
      loadoutHandler.attachSocket(s2, s2.data.user);
      loadoutHandler.attachSocket(sOut, sOut.data.user);

      orchestrator.startMatch(404);
      assert.equal(timerManager.getTimerState(404).phase, 'LOADOUT');

      // Intrus refusé
      await sOut.trigger('match:select_loadout', {
        matchId: 404,
        spells: ['brutal_strike', 'charge'],
      });
      assert.equal(sOut.emitted[0].payload.code, 'NOT_IN_MATCH');

      // Loadout invalide (mauvaise classe ou 1 seul sort)
      await s1.trigger('match:select_loadout', {
        matchId: 404,
        spells: ['brutal_strike'],
      });
      assert.equal(s1.emitted[0].payload.code, 'INVALID_LOADOUT');

      // P1 valide 2 sorts
      await s1.trigger('match:select_loadout', {
        matchId: 404,
        spells: ['brutal_strike', 'rage'],
      });
      assert.equal(savedLoadouts.length, 1);
      assert.deepEqual(savedLoadouts[0], {
        matchId: 404,
        slot: 1,
        spells: ['brutal_strike', 'rage'],
      });

      // Double verrouillage refusé
      await s1.trigger('match:select_loadout', {
        matchId: 404,
        spells: ['charge', 'rage'],
      });
      assert.equal(s1.emitted[1].payload.code, 'LOADOUT_LOCKED');

      // P2 valide 3 sorts -> bascule CODING
      await s2.trigger('match:select_loadout', {
        matchId: 404,
        spells: ['arc_discharge', 'hamstring', 'overload'],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));

      assert.equal(harness.session.status, 'CODING');
      assert.equal(stateUpdates.length, 1);
      assert.equal(stateUpdates[0].status, 'CODING');

      const completeEvents = harness.playerEvents.filter(
        (e) => e.eventName === 'match:loadout_complete'
      );
      assert.equal(completeEvents.length, 2);
      const p1Evt = completeEvents.find((e) => e.room === 'player:10');
      const p2Evt = completeEvents.find((e) => e.room === 'player:20');
      assert.deepEqual(p1Evt.payload.yourLoadout, ['brutal_strike', 'rage']);
      assert.equal('opponentLoadout' in p1Evt.payload, false);
      assert.deepEqual(p2Evt.payload.yourLoadout, [
        'arc_discharge',
        'hamstring',
        'overload',
      ]);

      const snap = buildMatchStateSnapshot(harness.session, 10);
      assert.equal(snap.engineVersion, '2.0.0');
      assert.equal(snap.loadoutLocked, true);
      assert.deepEqual(snap.yourLoadout, ['brutal_strike', 'rage']);
    } finally {
      loadoutHandler.cleanup();
      timerManager.stopAll();
    }
  });

  it('applique les 3 premiers sorts par défaut à l’expiration du timer LOADOUT', async () => {
    const harness = createMemorySessionHarness({ matchId: 505 });
    const saved = [];
    const repo = {
      async savePlayerLoadout(matchId, slot, spells) {
        saved.push({ matchId, slot, spells });
      },
      async updateMatchState() {},
    };

    const loadoutHandler = createMatchLoadoutHandler({
      matchSocketHandler: harness.matchSocketHandler,
      matchRepository: repo,
    });

    const defaults = await loadoutHandler.handleLoadoutTimerExpired({
      matchId: 505,
    });
    assert.deepEqual(defaults.p1, ['brutal_strike', 'charge', 'tactical_leap']);
    assert.deepEqual(defaults.p2, [
      'arc_discharge',
      'short_blink',
      'hamstring',
    ]);
    assert.equal(saved.length, 2);
  });

  it('supporte engineVersion 2.0.0 dans matchmakingService et simulationService', async () => {
    const norm = normalizeSimulationPayload({
      engineVersion: '2.0.0',
      mapSeed: 123,
      bot1: {
        code: 'def on_tick(g): g.wait()',
        class: 'Guerrier',
        loadout: ['brutal_strike', 'rage'],
      },
      bot2: {
        code: 'def on_tick(g): g.wait()',
        class: 'Technomancien',
      },
      options: {
        gridWidth: 14,
        gridHeight: 10,
        template: 'corridors',
      },
    });
    assert.equal(norm.engineVersion, '2.0.0');
    assert.equal(norm.mapSeed, 123);
    assert.equal(norm.gridOptions.template, 'corridors');
    assert.deepEqual(norm.bot1.loadout, ['brutal_strike', 'rage']);

    const cls = await resolveBotClass(
      { query: async () => ({ rows: [] }) },
      { classId: null, className: 'Technomancien' },
      '2.0.0'
    );
    assert.equal(cls.maxMp, 4);
    assert.equal(cls.maxAp, 7);

    const payload = buildMatchFoundPayload({
      match: { match_id: 9, engine_version: '2.0.0' },
      self: { playerId: 1, classId: 1, className: 'Guerrier' },
      opponent: {
        playerId: 2,
        username: 'B',
        eloRank: 1000,
        classId: 4,
        className: 'Technomancien',
      },
      map: {
        width: 14,
        height: 10,
        template: 'corridors',
        mapSeed: 55,
        obstacles: [],
        portals: [],
        tacticalTiles: [],
      },
    });
    assert.equal(payload.engineVersion, '2.0.0');
    assert.equal(payload.map.template, 'corridors');

    const created = [];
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
      eloRank: 1010,
      classId: 4,
      className: 'Technomancien',
      socketId: 's2',
    });
    const mm = createMatchmakingService({
      queue,
      engineVersion: '2.0.0',
      now: () => 100000,
      matchRepository: {
        async createMatch(params) {
          created.push(params);
          return {
            match_id: 77,
            engine_version: params.engineVersion,
            status: params.status,
          };
        },
      },
    });
    await mm.tryPair();
    assert.equal(queue.size(), 0);
    assert.equal(created.length, 1);
    assert.equal(created[0].status, 'LOADOUT');
    assert.equal(created[0].engineVersion, '2.0.0');
    assert.equal(created[0].mapConfig.width, 14);
  });
});
