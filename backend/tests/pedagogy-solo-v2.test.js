import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TUTORIAL_LEVELS,
  getTutorialLevelById,
  createTutorialEnemyDecisionFn,
  evaluateTutorialLevel,
} from '../services/tutorialCatalog.js';
import {
  CAMPAIGN_BOSSES,
  getCampaignBossById,
  evaluateBossChallenge,
  recordBossVictory,
} from '../services/campaignBosses.js';
import {
  DAILY_PUZZLE_POOL,
  getDailyPuzzleForDate,
  countNonEmptyLines,
  computeNextStreak,
  evaluateDailyPuzzle,
} from '../services/dailyPuzzles.js';
import {
  SKILL_TREE_NODES,
  buildPlayerSkillTree,
} from '../services/skillTreeService.js';
import {
  createListTutorialsHandler,
  createValidateTutorialHandler,
  createListBossesHandler,
  createChallengeBossHandler,
  createGetDailyPuzzleHandler,
  createSubmitDailyPuzzleHandler,
  createGetSkillTreeHandler,
} from '../routes/pedagogy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migration008Path = path.resolve(
  __dirname,
  '../db/migrations/008_v2_pedagogy_solo_skill_tree.sql'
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

describe('Lot 4 v2.0 - Migration 008 & Services pédagogiques (#171-#180)', () => {
  it('définit la migration SQL 008 idempotente complète', () => {
    assert.equal(fs.existsSync(migration008Path), true);
    const sql = fs.readFileSync(migration008Path, 'utf8');
    assert.ok(sql.includes('player_tutorial_progress'));
    assert.ok(sql.includes('player_boss_progress'));
    assert.ok(sql.includes('player_badge'));
    assert.ok(sql.includes('player_daily_puzzle_attempt'));
    assert.ok(sql.includes('player_puzzle_streak'));
  });

  it('#171 : expose 8 niveaux tutoriel et valide la réussite contre bot statique', async () => {
    assert.equal(TUTORIAL_LEVELS.length, 8);
    const lvl1 = getTutorialLevelById('level-1-move');
    assert.ok(lvl1);
    assert.ok(getTutorialLevelById('first-move'));
    assert.equal(typeof createTutorialEnemyDecisionFn('PATROL'), 'function');
    assert.equal(typeof createTutorialEnemyDecisionFn('GUARD'), 'function');

    const passRes = await evaluateTutorialLevel({
      level: lvl1,
      code: 'def on_tick(game):\n    return game.move_towards(game.enemy)\n',
    });
    assert.equal(passRes.passed, true);
    assert.equal(passRes.winnerId, 'bot1');

    const listRes = createMockRes();
    await createListTutorialsHandler({
      async query() {
        return { rows: [{ level_id: 'level-1-move', completed: true }] };
      },
    })({ user: { player_id: 5 } }, listRes);
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.body.levels[0].completed, true);

    const valRes = createMockRes();
    await createValidateTutorialHandler({
      async query() {
        return { rows: [] };
      },
    })(
      {
        user: { player_id: 5 },
        params: { id: 'level-1-move' },
        body: { code_content: 'def on_tick(g): g.attack()' },
      },
      valRes
    );
    assert.equal(valRes.statusCode, 200);
    assert.equal(valRes.body.passed, true);
  });

  it('#174 : gère les 3 Boss IA, débloque la classe et attribue le badge', async () => {
    assert.equal(CAMPAIGN_BOSSES.length, 3);
    const boss = getCampaignBossById('boss_tank_bastion');
    assert.ok(boss);

    const challenge = await evaluateBossChallenge({
      boss,
      code: 'def on_tick(g): g.attack()',
      playerClass: 'Guerrier',
    });
    assert.equal(challenge.bossId, 'boss_tank_bastion');
    assert.ok(challenge.roundsPlayed > 0);

    const sqlCalls = [];
    const reward = await recordBossVictory(
      {
        async query(sql, params) {
          sqlCalls.push({ sql, params });
          return { rows: [] };
        },
      },
      { playerId: 7, boss, roundsPlayed: 8 }
    );
    assert.equal(reward.unlockedClass, 'Tank');
    assert.equal(reward.badge.code, 'BADGE_BOSS_TANK');
    assert.ok(sqlCalls.some((c) => c.sql.includes('player_unlock')));
    assert.ok(sqlCalls.some((c) => c.sql.includes('player_badge')));

    const listRes = createMockRes();
    await createListBossesHandler({
      async query() {
        return { rows: [] };
      },
    })({ user: { player_id: 7 } }, listRes);
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.body.bosses.length, 3);

    const chRes = createMockRes();
    await createChallengeBossHandler(
      {
        async query() {
          return { rows: [] };
        },
      },
      {
        simulationService: {
          async runSimulation() {
            return {
              winner: { id: 'bot1' },
              finishReason: 'ELIMINATION',
              log: { result: { totalRounds: 5 } },
            };
          },
        },
      }
    )(
      {
        user: { player_id: 7 },
        params: { id: 'boss_sniper_hawkeye' },
        body: { code_content: 'def on_tick(g): g.attack()' },
      },
      chRes
    );
    assert.equal(chRes.statusCode, 200);
    assert.equal(chRes.body.defeated, true);
    assert.equal(chRes.body.reward.unlockedClass, 'Sniper');
  });

  it('#178 : sélectionne le puzzle quotidien UTC, vérifie maxLines et calcule le streak', async () => {
    assert.equal(DAILY_PUZZLE_POOL.length, 7);
    const pA = getDailyPuzzleForDate('2026-12-23');
    const pB = getDailyPuzzleForDate('2026-12-23');
    assert.deepEqual(pA, pB);

    assert.equal(countNonEmptyLines('# comment\n\na = 1\nb = 2\n'), 2);
    assert.deepEqual(
      computeNextStreak(
        { currentStreak: 2, bestStreak: 4, lastSolvedDate: '2026-12-22' },
        '2026-12-23'
      ),
      { currentStreak: 3, bestStreak: 4, lastSolvedDate: '2026-12-23' }
    );
    assert.deepEqual(
      computeNextStreak(
        { currentStreak: 3, bestStreak: 3, lastSolvedDate: '2026-12-20' },
        '2026-12-23'
      ),
      { currentStreak: 1, bestStreak: 3, lastSolvedDate: '2026-12-23' }
    );
    assert.deepEqual(
      computeNextStreak(
        { currentStreak: 3, bestStreak: 3, lastSolvedDate: '2026-12-23' },
        '2026-12-23'
      ),
      { currentStreak: 3, bestStreak: 3, lastSolvedDate: '2026-12-23' }
    );

    const tooLong = await evaluateDailyPuzzle({
      puzzle: { ...DAILY_PUZZLE_POOL[0], maxLines: 1 },
      code: 'def on_tick(g):\n    return g.attack()\n',
    });
    assert.equal(tooLong.solved, false);
    assert.equal(tooLong.reason, 'MAX_LINES_EXCEEDED');

    const getRes = createMockRes();
    await createGetDailyPuzzleHandler(
      {
        async query() {
          return { rows: [] };
        },
      },
      { now: () => new Date('2026-12-23T12:00:00Z') }
    )({ user: { player_id: 7 } }, getRes);
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.puzzle.puzzleDate, '2026-12-23');

    const subRes = createMockRes();
    await createSubmitDailyPuzzleHandler(
      {
        async query() {
          return { rows: [] };
        },
      },
      {
        now: () => new Date('2026-12-23T12:00:00Z'),
        simulationService: {
          async runSimulation() {
            return {
              winner: { id: 'bot1' },
              log: { result: { totalRounds: 3 } },
            };
          },
        },
      }
    )(
      {
        user: { player_id: 7 },
        body: { code_content: 'def on_tick(g): g.attack()' },
      },
      subRes
    );
    assert.equal(subRes.statusCode, 200);
    assert.equal(subRes.body.solved, true);
    assert.equal(subRes.body.streak.currentStreak, 1);
  });

  it('#180 : calcule le Skill Tree depuis tutoriels, boss et puzzles', async () => {
    assert.equal(SKILL_TREE_NODES.length, 9);
    const tree = buildPlayerSkillTree({
      completedTutorials: ['level-1-move', 'level-2-conditions'],
      defeatedBosses: ['boss_tank_bastion'],
      solvedPuzzleIds: ['puzzle-quick-duel'],
    });
    assert.equal(tree.totalNodes, 9);
    assert.ok(tree.completedCount >= 1);
    assert.ok(tree.masteryPercent > 0);
    const varsNode = tree.nodes.find((n) => n.id === 'variables');
    assert.equal(varsNode.unlocked, true);
    assert.equal(varsNode.completed, true);

    const treeRes = createMockRes();
    await createGetSkillTreeHandler({
      async query() {
        return { rows: [] };
      },
    })({ user: { player_id: 7 } }, treeRes);
    assert.equal(treeRes.statusCode, 200);
    assert.equal(treeRes.body.nodes.length, 9);
  });
});
