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
import { createSelectClassHandler } from '../routes/arena.js';
import { createQueueValidator } from '../services/matchmakingQueue.js';
import { createMissionService } from '../services/missionService.js';

function createSignedToken(payload, options = { expiresIn: '1h' }) {
  return jwt.sign(payload, JWT_SECRET, options);
}

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function createStatefulMissionDb({
  missions = [
    {
      mission_id: 1,
      description: 'Remporter 3 victoires en duel',
      required_wins: 3,
      conditional_class_id: null,
    },
    {
      mission_id: 2,
      description: 'Remporter 2 victoires avec la classe Guerrier',
      required_wins: 2,
      conditional_class_id: 1,
    },
    {
      mission_id: 3,
      description: 'Remporter 2 victoires avec la classe Tank',
      required_wins: 2,
      conditional_class_id: 2,
    },
  ],
  classes = [
    {
      class_id: 1,
      name: 'Guerrier',
      description: 'Polyvalent',
      base_health: 100,
      base_range: 1,
      base_damage: 25,
      base_action_points: 3,
      available_functions: [],
      required_mission_id: null,
    },
    {
      class_id: 2,
      name: 'Tank',
      description: 'Robuste',
      base_health: 160,
      base_range: 1,
      base_damage: 20,
      base_action_points: 2,
      available_functions: [],
      required_mission_id: 1,
    },
    {
      class_id: 3,
      name: 'Sniper',
      description: 'Longue portée',
      base_health: 80,
      base_range: 4,
      base_damage: 35,
      base_action_points: 3,
      available_functions: [],
      required_mission_id: 2,
    },
  ],
  initialProgress = [],
  initialUnlocks = [],
} = {}) {
  const progress = new Map();
  for (const p of initialProgress) {
    progress.set(`${p.player_id}:${p.mission_id}`, { ...p });
  }
  const unlocks = new Map();
  for (const u of initialUnlocks) {
    unlocks.set(`${u.player_id}:${u.unlocked_class_id}`, {
      ...u,
      unlock_date: u.unlock_date ?? new Date().toISOString(),
    });
  }
  const users = new Map([
    [
      10,
      {
        player_id: 10,
        username: 'Alpha',
        elo_rank: 1000,
        selected_class_id: 1,
      },
    ],
    [
      20,
      { player_id: 20, username: 'Beta', elo_rank: 1000, selected_class_id: 1 },
    ],
  ]);

  const queries = [];

  return {
    progress,
    unlocks,
    users,
    queries,
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, params });

      if (normalized.includes('FROM mission_progression mp')) {
        const playerId = Number(params[0]);
        const rows = missions.map((m) => {
          const p = progress.get(`${playerId}:${m.mission_id}`);
          const condClass = classes.find(
            (c) => c.class_id === m.conditional_class_id
          );
          const rewardClass = classes.find(
            (c) => c.required_mission_id === m.mission_id
          );
          return {
            mission_id: m.mission_id,
            description: m.description,
            required_wins: m.required_wins,
            conditional_class_id: m.conditional_class_id,
            conditional_class_name: condClass?.name ?? null,
            current_wins: p?.current_wins ?? 0,
            completed: p?.completed ?? false,
            completed_at: p?.completed_at ?? null,
            reward_class_id: rewardClass?.class_id ?? null,
            reward_class_name: rewardClass?.name ?? null,
          };
        });
        return { rows };
      }

      if (normalized.startsWith('INSERT INTO player_mission_progress')) {
        const playerId = Number(params[0]);
        const missionId = Number(params[1]);
        const increment = Number(params[2]);
        const requiredWins = Number(params[3]);
        const key = `${playerId}:${missionId}`;
        const existing = progress.get(key);
        const nextWins = Math.min(
          (existing?.current_wins ?? 0) + increment,
          requiredWins
        );
        const completed =
          Boolean(existing?.completed) || nextWins >= requiredWins;
        const completedAt =
          existing?.completed_at ??
          (completed ? new Date().toISOString() : null);
        const row = {
          player_id: playerId,
          mission_id: missionId,
          current_wins: nextWins,
          completed,
          completed_at: completedAt,
        };
        progress.set(key, row);
        return { rows: [row] };
      }

      if (
        normalized.includes('FROM class') &&
        normalized.includes('required_mission_id = $1')
      ) {
        const missionId = Number(params[0]);
        return {
          rows: classes.filter((c) => c.required_mission_id === missionId),
        };
      }

      if (normalized.startsWith('INSERT INTO player_unlock')) {
        const playerId = Number(params[0]);
        const classId = Number(params[1]);
        const key = `${playerId}:${classId}`;
        if (unlocks.has(key)) {
          return { rows: [] };
        }
        const row = {
          player_id: playerId,
          unlocked_class_id: classId,
          unlock_date: new Date().toISOString(),
        };
        unlocks.set(key, row);
        return { rows: [row] };
      }

      if (normalized.includes('FROM class WHERE class_id = $1')) {
        const classId = Number(params[0]);
        const c = classes.find((x) => x.class_id === classId);
        return { rows: c ? [c] : [] };
      }

      if (normalized.includes('FROM player_unlock WHERE player_id = $1')) {
        const playerId = Number(params[0]);
        const classId = Number(params[1]);
        return {
          rows: unlocks.has(`${playerId}:${classId}`)
            ? [{ '?column?': 1 }]
            : [],
        };
      }

      if (normalized.startsWith('UPDATE "user" SET selected_class_id')) {
        const classId = Number(params[0]);
        const playerId = Number(params[1]);
        const u = users.get(playerId);
        if (!u) return { rows: [] };
        u.selected_class_id = classId;
        return { rows: [{ player_id: playerId, selected_class_id: classId }] };
      }

      if (normalized.includes('FROM match')) {
        return { rows: [] };
      }

      if (normalized.includes('FROM "user" WHERE player_id = $1')) {
        const u = users.get(Number(params[0]));
        return { rows: u ? [u] : [] };
      }

      throw new Error(
        `SQL inattendu dans test missions-unlock : ${normalized}`
      );
    },
  };
}

describe('Sprint 11 - Issues #61 & #62 : Missions post-match & déblocage de classes', () => {
  it('n’incrémente aucune mission en cas de match nul (winnerId: null)', async () => {
    const db = createStatefulMissionDb();
    const service = createMissionService({ db });

    const res = await service.processMatchMissions({
      matchId: 1,
      winnerId: null,
      player1Id: 10,
      player2Id: 20,
      p1ClassId: 1,
      p2ClassId: 1,
    });

    assert.deepEqual(res, { missionsUpdated: [], unlockedClasses: [] });
    assert.equal(db.progress.size, 0);
    assert.equal(db.unlocks.size, 0);
  });

  it('incrémente les missions éligibles (globale + classe jouée) et ignore les autres classes ou déjà complétées', async () => {
    const db = createStatefulMissionDb({
      initialProgress: [
        {
          player_id: 10,
          mission_id: 1,
          current_wins: 1,
          completed: false,
          completed_at: null,
        },
        {
          player_id: 10,
          mission_id: 2,
          current_wins: 2,
          completed: true,
          completed_at: '2026-12-01T10:00:00.000Z',
        },
      ],
    });
    const service = createMissionService({ db });

    const res = await service.processMatchMissions({
      matchId: 2,
      winnerId: 10,
      player1Id: 10,
      player2Id: 20,
      p1ClassId: 1,
      p2ClassId: 2,
    });

    // Mission 1 (globale) passe à 2/3 ; Mission 2 déjà complétée ; Mission 3 (Tank) ignorée car Guerrier joué
    assert.equal(res.missionsUpdated.length, 1);
    assert.equal(res.missionsUpdated[0].mission_id, 1);
    assert.equal(res.missionsUpdated[0].current_wins, 2);
    assert.equal(res.missionsUpdated[0].completed, false);
    assert.equal(res.unlockedClasses.length, 0);
    assert.equal(db.progress.has('10:3'), false);
    assert.equal(db.progress.has('20:1'), false);
  });

  it('débloque automatiquement la classe dans player_unlock et la rend immédiatement sélectionnable / jouable', async () => {
    const db = createStatefulMissionDb({
      initialProgress: [
        {
          player_id: 10,
          mission_id: 1,
          current_wins: 2,
          completed: false,
          completed_at: null,
        },
        {
          player_id: 10,
          mission_id: 2,
          current_wins: 1,
          completed: false,
          completed_at: null,
        },
      ],
    });
    const service = createMissionService({ db });

    // Avant victoire : Tank verrouillé à la sélection (403)
    const selectTank = createSelectClassHandler(db);
    const reqBefore = { user: { player_id: 10 }, body: { class_id: 2 } };
    const resBefore = createMockRes();
    await selectTank(reqBefore, resBefore);
    assert.equal(resBefore.statusCode, 403);

    // Victoire avec Guerrier -> complète Mission 1 (3/3 -> Tank) ET Mission 2 (2/2 -> Sniper)
    const res = await service.processMatchMissions({
      matchId: 3,
      winnerId: 10,
      player1Id: 10,
      player2Id: 20,
      p1ClassId: 1,
      p2ClassId: 1,
    });

    assert.equal(res.missionsUpdated.length, 2);
    assert.deepEqual(res.unlockedClasses.map((c) => c.class_id).sort(), [2, 3]);
    assert.equal(db.unlocks.has('10:2'), true);
    assert.equal(db.unlocks.has('10:3'), true);

    // Tank est maintenant immédiatement sélectionnable (200) et autorisé en file (#42)
    const resAfter = createMockRes();
    await selectTank(
      { user: { player_id: 10 }, body: { class_id: 2 } },
      resAfter
    );
    assert.equal(resAfter.statusCode, 200);
    assert.equal(resAfter.body.selected_class_id, 2);

    const validateQueue = createQueueValidator({ db });
    const queueCheck = await validateQueue({ playerId: 10, classId: 3 });
    assert.equal(queueCheck.classId, 3);
    assert.equal(queueCheck.className, 'Sniper');

    // Idempotence si unlockClassesForCompletedMission est rappelé
    const duplicate = await service.unlockClassesForCompletedMission(10, 1);
    assert.deepEqual(duplicate, []);
  });

  it('s’intègre avec createMatchOrchestrator et diffuse missionsUpdated + unlockedClasses dans match:end', async () => {
    const db = createStatefulMissionDb({
      initialProgress: [
        {
          player_id: 10,
          mission_id: 1,
          current_wins: 2,
          completed: false,
          completed_at: null,
        },
      ],
    });
    const missionService = createMissionService({ db });

    const httpServer = http.createServer((req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${httpServer.address().port}`;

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
      config: { tickIntervalMs: 50 },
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
      matchRepository: {
        async updateMatchState() {
          return {};
        },
        async saveMatchRound(r) {
          return { round_id: 1, ...r };
        },
        async finalizeMatchElo(id, patch) {
          return { match_id: id, ...patch };
        },
      },
      simulationService: {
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
      },
      async onMatchFinalize({ matchId, winnerId, session }) {
        const missionRes = await missionService.processMatchMissions({
          matchId,
          winnerId,
          player1Id: session.player1.playerId,
          player2Id: session.player2.playerId,
          p1ClassId: session.player1.classId,
          p2ClassId: session.player2.classId,
        });
        return {
          ...missionRes,
          persisted: false,
        };
      },
    });

    const clients = [];
    try {
      const c1 = ioClient(url, {
        auth: {
          token: createSignedToken({ player_id: 10, username: 'Alpha' }),
        },
        reconnection: false,
        transports: ['websocket'],
      });
      const c2 = ioClient(url, {
        auth: { token: createSignedToken({ player_id: 20, username: 'Beta' }) },
        reconnection: false,
        transports: ['websocket'],
      });
      clients.push(c1, c2);
      await Promise.all([
        new Promise((resolve) => c1.once('connect', resolve)),
        new Promise((resolve) => c2.once('connect', resolve)),
      ]);

      const endP = new Promise((resolve) => c1.once('match:end', resolve));
      matchHandler.registerMatch({
        match: {
          match_id: 801,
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

      await orchestrator.handleForfeit({ matchId: 801, winnerId: 10 });
      const end = await endP;
      assert.equal(end.winnerId, 10);
      assert.equal(end.missionsUpdated.length, 2);
      assert.deepEqual(
        end.unlockedClasses.map((c) => c.class_id),
        [2]
      );
    } finally {
      submissionHandler.cleanup();
      timerManager.stopAll();
      matchHandler.cleanup();
      for (const c of clients) c.disconnect();
      await new Promise((resolve) => io.close(() => resolve()));
      await new Promise((resolve) => httpServer.close(() => resolve()));
    }
  });
});
