import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listMigrationFiles } from '../db/migrate.js';
import {
  DEFAULT_ENGINE_VERSION,
  createMatchRepository,
  normalizeEngineVersion,
} from '../services/matchRepository.js';
import {
  createGetMatchHistoryHandler,
  createGetMatchRoundsHandler,
} from '../routes/meta.js';
import {
  Grid,
  CombatLoop,
  MatchLogger,
  ENGINE_VERSION_V2,
  MAX_ACTIONS_PER_TURN,
  V2_MAP_LIMITS,
  V2_MAP_TEMPLATES,
  hashSeed,
  createSeededRng,
  nextInt,
  getV2DefaultSpawns,
  generateV2Map,
  hasValidPath,
  isSymmetricMap,
  simulateMatch,
} from '../services/engine/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const initSqlPath = path.resolve(__dirname, '../db/init.sql');
const migration004Path = path.resolve(
  __dirname,
  '../db/migrations/004_match_engine_version.sql'
);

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

describe('Lot 1 v2.0 - Issue #145 : Versioning moteur (engine_version)', () => {
  it('définit la migration SQL idempotente 004 et met à jour init.sql', () => {
    assert.equal(fs.existsSync(migration004Path), true);
    const files = listMigrationFiles();
    const idx003 = files.indexOf('003_player_mission_progress.sql');
    const idx004 = files.indexOf('004_match_engine_version.sql');
    assert.ok(idx003 >= 0);
    assert.ok(idx004 > idx003);

    const migSql = fs.readFileSync(migration004Path, 'utf8');
    assert.ok(migSql.includes('ALTER TABLE match'));
    assert.ok(migSql.includes('ADD COLUMN IF NOT EXISTS engine_version'));
    assert.ok(migSql.includes("DEFAULT '1.0.0'"));

    const initSql = fs.readFileSync(initSqlPath, 'utf8');
    assert.ok(
      initSql.includes("engine_version VARCHAR(20) NOT NULL DEFAULT '1.0.0'")
    );
  });

  it('valide engine_version SemVer dans matchRepository et expose la version par défaut 1.0.0', async () => {
    assert.equal(DEFAULT_ENGINE_VERSION, '1.0.0');
    assert.equal(normalizeEngineVersion(undefined), '1.0.0');
    assert.equal(normalizeEngineVersion('2.0.0'), '2.0.0');
    assert.throws(() => normalizeEngineVersion('v2'), /engineVersion/i);

    const calls = [];
    const repo = createMatchRepository({
      async query(sql, params) {
        calls.push({ sql, params });
        return {
          rows: [
            {
              match_id: 90,
              player_1_id: params[0],
              player_2_id: params[1],
              engine_version: params[8],
            },
          ],
        };
      },
    });

    const v1Match = await repo.createMatch({ player1Id: 1, player2Id: 2 });
    assert.equal(v1Match.engine_version, '1.0.0');
    assert.ok(calls[0].sql.includes('engine_version'));

    const v2Match = await repo.createMatch({
      player1Id: 1,
      player2Id: 2,
      engineVersion: '2.0.0',
    });
    assert.equal(v2Match.engine_version, '2.0.0');
    assert.equal(calls[1].params[8], '2.0.0');
  });

  it('expose engine_version sur /api/matches/history et /api/matches/:id/rounds', async () => {
    const historyDb = {
      async query(sql) {
        if (sql.includes('COUNT(*)')) {
          return { rows: [{ total: 1 }] };
        }
        return {
          rows: [
            {
              match_id: 700,
              player_1_id: 10,
              player_2_id: 20,
              score_p1: 2,
              score_p2: 0,
              winner_id: 10,
              status: 'FINISHED',
              p1_elo_before: 1000,
              p2_elo_before: 1000,
              p1_elo_delta: 16,
              p2_elo_delta: -16,
              p1_username: 'Alpha',
              p2_username: 'Beta',
            },
          ],
        };
      },
    };
    const resHist = createMockRes();
    await createGetMatchHistoryHandler(historyDb)(
      { user: { player_id: 10 }, query: { page: '1', limit: '10' } },
      resHist
    );
    assert.equal(resHist.statusCode, 200);
    assert.equal(resHist.body.matches[0].engine_version, '1.0.0');

    const resRounds = createMockRes();
    await createGetMatchRoundsHandler(null, {
      async getMatchById() {
        return { match_id: 701, player_1_id: 10, player_2_id: 20 };
      },
      async getMatchRounds() {
        return [{ round_number: 1, replay_log: { metadata: {} } }];
      },
    })({ user: { player_id: 10 }, params: { id: '701' } }, resRounds);
    assert.equal(resRounds.statusCode, 200);
    assert.equal(resRounds.body.match.engine_version, '1.0.0');
  });
});

describe('Lot 1 v2.0 - Issue #146 : PRNG, Grilles 14x10-16x12 & PA/PM', () => {
  it('produit une séquence Mulberry32 déterministe reproductible', () => {
    const h1 = hashSeed('codearena-v2-seed');
    const h2 = hashSeed('codearena-v2-seed');
    assert.equal(h1, h2);
    assert.equal(hashSeed(-1), 0xffffffff);

    const rngA = createSeededRng(1847291032);
    const rngB = createSeededRng(1847291032);
    for (let i = 0; i < 10; i += 1) {
      const a = rngA();
      const b = rngB();
      assert.equal(a, b);
      assert.ok(a >= 0 && a < 1);
    }

    const intRng = createSeededRng(42);
    const val = nextInt(intRng, 1, 6);
    assert.ok(Number.isInteger(val) && val >= 1 && val <= 6);
  });

  it('génère les 4 gabarits symétriques connexes en 14x10 et 16x12', () => {
    assert.throws(
      () => getV2DefaultSpawns(10, 6),
      /Dimensions de carte v2 invalides/
    );
    assert.throws(
      () => generateV2Map({ width: 14, height: 10, template: 'unknown' }),
      /Gabarit de carte v2 inconnu/
    );

    for (const template of Object.keys(V2_MAP_TEMPLATES)) {
      const m1 = generateV2Map({
        width: V2_MAP_LIMITS.defaultWidth,
        height: V2_MAP_LIMITS.defaultHeight,
        template,
        mapSeed: 123456,
      });
      const m2 = generateV2Map({
        width: V2_MAP_LIMITS.defaultWidth,
        height: V2_MAP_LIMITS.defaultHeight,
        template,
        mapSeed: 123456,
      });

      assert.deepEqual(m1, m2);
      assert.equal(m1.width, 14);
      assert.equal(m1.height, 10);
      assert.equal(m1.symmetry, 'central');
      assert.ok(
        isSymmetricMap({
          width: m1.width,
          height: m1.height,
          obstacles: m1.obstacles,
          symmetry: 'central',
        })
      );
      assert.ok(
        hasValidPath({
          width: m1.width,
          height: m1.height,
          obstacles: m1.obstacles,
          start: m1.spawns.p1,
          goal: m1.spawns.p2,
        })
      );
      const obsKeys = new Set(m1.obstacles.map((o) => `${o.x},${o.y}`));
      for (const safeCell of [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
        { x: 13, y: 9 },
        { x: 12, y: 9 },
        { x: 13, y: 8 },
      ]) {
        assert.equal(obsKeys.has(`${safeCell.x},${safeCell.y}`), false);
      }
    }

    const large = generateV2Map({
      width: 16,
      height: 12,
      template: 'corridors',
      mapSeed: 'arena-16x12',
    });
    assert.equal(large.width, 16);
    assert.equal(large.height, 12);
    assert.deepEqual(large.spawns, {
      p1: { x: 0, y: 0 },
      p2: { x: 15, y: 11 },
    });
  });

  it('sépare strictement PA et PM et permet MOVE avant et après ATTACK', () => {
    const grid = new Grid({ width: 14, height: 10 });
    const bot1 = { id: 'b1', name: 'Alpha', class: 'Guerrier' };
    const bot2 = { id: 'b2', name: 'Omega', class: 'Tank' };
    const combat = new CombatLoop({
      grid,
      bot1,
      bot2,
      engineVersion: ENGINE_VERSION_V2,
    });
    combat.initCombat();

    assert.equal(bot1.maxHp, 130);
    assert.equal(bot1.maxAp, 6);
    assert.equal(bot1.maxMp, 4);
    assert.equal(bot2.maxHp, 170);
    assert.equal(bot2.maxAp, 6);
    assert.equal(bot2.maxMp, 3);
    assert.deepEqual(bot1.position, { x: 0, y: 0 });
    assert.deepEqual(bot2.position, { x: 13, y: 9 });

    grid.placeBot(bot1, { x: 5, y: 5 });
    grid.placeBot(bot2, { x: 7, y: 5 });

    const move1 = combat.executeAction('b1', {
      type: 'MOVE',
      direction: 'RIGHT',
    });
    assert.equal(move1.success, true);
    assert.equal(move1.apSpent, 0);
    assert.equal(move1.mpSpent, 1);
    assert.equal(bot1.ap, 6);
    assert.equal(bot1.mp, 3);

    const attack = combat.executeAction('b1', {
      type: 'ATTACK',
      targetId: 'b2',
    });
    assert.equal(attack.success, true);
    assert.equal(attack.apSpent, 2);
    assert.equal(attack.mpSpent, 0);
    assert.equal(bot1.ap, 4);
    assert.equal(bot1.mp, 3);
    assert.equal(bot2.hp, 152);

    assert.equal(
      combat.executeAction('b1', { type: 'MOVE', direction: 'LEFT' }).success,
      true
    );
    assert.equal(
      combat.executeAction('b1', { type: 'MOVE', direction: 'LEFT' }).success,
      true
    );
    assert.equal(
      combat.executeAction('b1', { type: 'MOVE', direction: 'LEFT' }).success,
      true
    );
    assert.equal(bot1.mp, 0);
    assert.equal(bot1.ap, 4);

    const noMp = combat.executeAction('b1', {
      type: 'MOVE',
      direction: 'LEFT',
    });
    assert.equal(noMp.success, false);
    assert.equal(noMp.reason, 'INSUFFICIENT_MP');

    combat.executeAction('b1', { type: 'PASS' });
    combat.executeAction('b2', { type: 'PASS' });
    assert.equal(combat.roundNumber, 2);
    assert.equal(bot1.ap, 6);
    assert.equal(bot1.mp, 4);
    assert.equal(bot2.ap, 6);
    assert.equal(bot2.mp, 3);
  });

  it('applique MAX_ACTIONS_PER_TURN = 12 et écrit metadata.engineVersion dans MatchLogger', () => {
    assert.equal(MAX_ACTIONS_PER_TURN, 12);
    const grid = new Grid({ width: 14, height: 10 });
    const logger = new MatchLogger({ matchId: 'v2-log' });
    logger.startMatch({
      matchId: 'v2-log',
      grid,
      bots: [
        {
          id: 'b1',
          name: 'Alpha',
          class: 'Technomancien',
          maxHp: 110,
          range: 3,
          damage: 14,
          maxAp: 7,
          maxMp: 4,
          position: { x: 0, y: 0 },
        },
      ],
      engineVersion: '2.0.0',
      mapSeed: 99,
      template: 'open_arena',
      symmetry: 'central',
    });
    const meta = logger.toJSON().metadata;
    assert.equal(meta.engineVersion, '2.0.0');
    assert.equal(meta.mapSeed, 99);
    assert.equal(meta.grid.template, 'open_arena');
    assert.equal(meta.bots[0].maxMp, 4);

    const sim = simulateMatch({
      bot1: { id: 'bot1', name: 'A', class: 'Guerrier' },
      bot2: { id: 'bot2', name: 'B', class: 'Tank' },
      gridOptions: { width: 14, height: 10, template: 'central_pillars' },
      engineVersion: '2.0.0',
      mapSeed: 777,
      maxRounds: 2,
      decisionFn1: () => ({ type: 'PASS' }),
      decisionFn2: () => ({ type: 'PASS' }),
    });
    assert.equal(sim.log.metadata.engineVersion, '2.0.0');
    assert.equal(sim.log.metadata.grid.width, 14);
    assert.equal(sim.log.metadata.grid.height, 10);
    assert.equal(sim.log.rounds[0].turns[0].snapshot[0].maxMp, 4);
  });
});
