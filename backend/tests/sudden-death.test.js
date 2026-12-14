import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as suddenModule from '../services/engine/suddenDeath.js';
import { Grid, CombatLoop, simulateMatch } from '../services/engine/index.js';
import { parseMatchLog } from '../../frontend/src/utils/matchReplay.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const judgeMainPath = path.resolve(__dirname, '../../sandbox/judge/main.py');

describe('Phase 1 - Issue #58 : Mécanique de mort subite (JS <-> Python)', () => {
  describe('suddenDeath.js (calcul zone sûre et normalisation)', () => {
    it('normalise la configuration par défaut, false et surcharges partielles', () => {
      assert.ok(suddenModule.DEFAULT_SUDDEN_DEATH_CONFIG);
      assert.equal(typeof suddenModule.normalizeSuddenDeathConfig, 'function');

      assert.deepEqual(suddenModule.normalizeSuddenDeathConfig(), {
        enabled: true,
        startRound: 15,
        shrinkInterval: 3,
        damagePerRound: 15,
        clearObstaclesOnStart: true,
      });

      const disabled = suddenModule.normalizeSuddenDeathConfig(false);
      assert.equal(disabled.enabled, false);

      const custom = suddenModule.normalizeSuddenDeathConfig({
        startRound: 10,
        shrinkInterval: 2,
        damagePerRound: 20,
        clearObstaclesOnStart: false,
      });
      assert.deepEqual(custom, {
        enabled: true,
        startRound: 10,
        shrinkInterval: 2,
        damagePerRound: 20,
        clearObstaclesOnStart: false,
      });
    });

    it('rétrécit progressivement la safeZone et respecte le plancher 2x2', () => {
      assert.equal(typeof suddenModule.computeSafeZone, 'function');
      assert.equal(typeof suddenModule.isWithinSafeZone, 'function');

      const cfg = suddenModule.normalizeSuddenDeathConfig({
        startRound: 15,
        shrinkInterval: 3,
      });

      assert.deepEqual(suddenModule.computeSafeZone(10, 6, 14, cfg), {
        minX: 0,
        maxX: 9,
        minY: 0,
        maxY: 5,
      });

      const z15 = suddenModule.computeSafeZone(10, 6, 15, cfg);
      assert.deepEqual(z15, { minX: 1, maxX: 8, minY: 1, maxY: 4 });
      assert.equal(suddenModule.isWithinSafeZone({ x: 1, y: 1 }, z15), true);
      assert.equal(suddenModule.isWithinSafeZone({ x: 0, y: 1 }, z15), false);

      assert.deepEqual(suddenModule.computeSafeZone(10, 6, 17, cfg), {
        minX: 1,
        maxX: 8,
        minY: 1,
        maxY: 4,
      });

      assert.deepEqual(suddenModule.computeSafeZone(10, 6, 18, cfg), {
        minX: 2,
        maxX: 7,
        minY: 2,
        maxY: 3,
      });

      // Plancher 2x2 respecté même très tard (10x6 -> minY=2, maxY=3 ne rétrécit plus)
      assert.deepEqual(suddenModule.computeSafeZone(10, 6, 50, cfg), {
        minX: 4,
        maxX: 5,
        minY: 2,
        maxY: 3,
      });

      // Grille impaire 5x5 : plancher >= 2x2
      const z5 = suddenModule.computeSafeZone(5, 5, 40, cfg);
      assert.ok(z5.maxX - z5.minX + 1 >= 2);
      assert.ok(z5.maxY - z5.minY + 1 >= 2);
    });
  });

  describe('Grid.clearObstacles', () => {
    it('supprime tous les obstacles et libère immédiatement la ligne de vue', () => {
      const grid = new Grid({
        width: 10,
        height: 6,
        obstacles: [
          { x: 4, y: 3 },
          { x: 5, y: 2 },
        ],
      });
      assert.equal(typeof grid.clearObstacles, 'function');
      assert.equal(grid.hasLineOfSight({ x: 1, y: 3 }, { x: 8, y: 3 }), false);

      const removed = grid.clearObstacles();
      assert.equal(removed, 2);
      assert.equal(grid.obstacles.length, 0);
      assert.equal(grid.isObstacle(4, 3), false);
      assert.equal(grid.hasLineOfSight({ x: 1, y: 3 }, { x: 8, y: 3 }), true);
    });
  });

  describe('CombatLoop & simulateMatch (mort subite + MatchLogger)', () => {
    it('supprime les obstacles au startRound, applique ZONE_DAMAGE et reste compatible parseMatchLog', () => {
      const bot1 = { id: 'b1', name: 'Runner', class: 'Guerrier', maxHp: 60 };
      const bot2 = { id: 'b2', name: 'Camper', class: 'Tank', maxHp: 30 };

      // b1 avance vers le centre (x=2, y=3) puis passe ; b2 reste au spawn (x=8, y=3)
      // Avec startRound=3, shrinkInterval=1 sur 10x6:
      // round 3 -> safeZone x:[1..8], y:[1..4] (les deux sont dedans)
      // round 4 -> safeZone x:[2..7], y:[2..3] (b2 à x=8 est hors zone -> -15 HP -> 15 HP)
      // round 5 -> b2 hors zone -> -15 HP -> 0 HP -> ELIMINATION par mort subite
      const { log, winner, finishReason } = simulateMatch({
        bot1,
        bot2,
        gridOptions: {
          width: 10,
          height: 6,
          obstacles: [
            { x: 4, y: 3 },
            { x: 5, y: 2 },
          ],
        },
        maxRounds: 10,
        suddenDeath: {
          startRound: 3,
          shrinkInterval: 1,
          damagePerRound: 15,
          clearObstaclesOnStart: true,
        },
        decisionFn1: ({ self }) => {
          if (self.position.x < 2) {
            return { type: 'MOVE', direction: 'RIGHT' };
          }
          return { type: 'PASS' };
        },
        decisionFn2: () => ({ type: 'PASS' }),
      });

      assert.equal(finishReason, 'ELIMINATION');
      assert.equal(winner?.id, 'b1');
      assert.deepEqual(log.metadata.suddenDeath, {
        startRound: 3,
        shrinkInterval: 1,
        damagePerRound: 15,
        clearObstaclesOnStart: true,
      });

      const r2 = log.rounds.find((r) => r.roundNumber === 2);
      assert.equal(r2.obstaclesActive, true);
      assert.deepEqual(r2.environmentEvents, []);

      const r3 = log.rounds.find((r) => r.roundNumber === 3);
      assert.equal(r3.obstaclesActive, false);
      assert.deepEqual(r3.safeZone, { minX: 1, maxX: 8, minY: 1, maxY: 4 });
      assert.ok(
        r3.environmentEvents.some((e) => e.type === 'SUDDEN_DEATH_ACTIVATED')
      );
      assert.ok(
        r3.environmentEvents.some(
          (e) => e.type === 'OBSTACLES_CLEARED' && e.removedCount === 2
        )
      );
      assert.ok(r3.environmentEvents.some((e) => e.type === 'ZONE_SHRUNK'));

      const r4 = log.rounds.find((r) => r.roundNumber === 4);
      assert.ok(
        r4.environmentEvents.some(
          (e) =>
            e.type === 'ZONE_DAMAGE' &&
            e.botId === 'b2' &&
            e.damage === 15 &&
            e.remainingHp === 15
        )
      );

      const r5 = log.rounds.find((r) => r.roundNumber === 5);
      assert.ok(
        r5.environmentEvents.some(
          (e) =>
            e.type === 'BOT_ELIMINATED' &&
            e.botId === 'b2' &&
            e.reason === 'SUDDEN_DEATH'
        )
      );

      // Le log produit doit rester 100% valide pour le parseur frontend
      const parsed = parseMatchLog(log);
      assert.equal(parsed.result.winnerId, 'b1');
    });

    it('provoque DOUBLE_KO si les deux bots meurent hors zone en même temps', () => {
      const grid = new Grid({ width: 10, height: 6, obstacles: [] });
      const bot1 = { id: 'b1', name: 'A', class: 'Guerrier', maxHp: 15 };
      const bot2 = { id: 'b2', name: 'B', class: 'Guerrier', maxHp: 15 };
      const combat = new CombatLoop({
        grid,
        bot1,
        bot2,
        maxRounds: 10,
        suddenDeath: {
          startRound: 1,
          shrinkInterval: 1,
          damagePerRound: 15,
        },
      });
      combat.initCombat();
      // Round 1 -> safeZone x:[1..8], y:[1..4] : les deux spawns sont en (1,3) et (8,3), donc dedans
      const env1 = combat.applyRoundEnvironment();
      assert.equal(env1.suddenDeathActive, true);
      assert.equal(combat.isGameOver(), false);

      // Avance au round 2 -> safeZone x:[2..7], y:[2..3] -> les deux sont dehors -> -15 HP -> DOUBLE_KO
      combat.roundNumber = 2;
      const env2 = combat.applyRoundEnvironment();
      assert.equal(combat.isGameOver(), true);
      assert.equal(combat.finishReason, 'DOUBLE_KO');
      assert.equal(combat.winner, null);
      assert.equal(
        env2.events.filter((e) => e.type === 'BOT_ELIMINATED').length,
        2
      );
    });

    it('désactive la mort subite lorsque suddenDeath: false', () => {
      const { log, finishReason } = simulateMatch({
        bot1: { id: 'b1', name: 'A', class: 'Guerrier', maxHp: 20 },
        bot2: { id: 'b2', name: 'B', class: 'Guerrier', maxHp: 20 },
        maxRounds: 20,
        suddenDeath: false,
      });
      assert.equal(finishReason, 'MAX_ROUNDS_REACHED');
      assert.equal(log.metadata.suddenDeath, null);
    });
  });

  describe('Parité stricte JS <-> Python sandbox/judge', () => {
    it('produit des résultats et environmentEvents identiques entre JS et Python', () => {
      const suddenDeathConfig = {
        startRound: 2,
        shrinkInterval: 1,
        damagePerRound: 25,
        clearObstaclesOnStart: true,
      };
      const gridOptions = {
        width: 10,
        height: 6,
        obstacles: [
          { x: 4, y: 3 },
          { x: 5, y: 2 },
        ],
      };

      const jsResult = simulateMatch({
        matchId: 'parity_sd_1',
        bot1: { id: 'b1', name: 'Alpha', class: 'Guerrier', maxHp: 50 },
        bot2: { id: 'b2', name: 'Omega', class: 'Guerrier', maxHp: 50 },
        gridOptions,
        maxRounds: 10,
        suddenDeath: suddenDeathConfig,
        decisionFn1: ({ self }) =>
          self.position.x < 2
            ? { type: 'MOVE', direction: 'RIGHT' }
            : { type: 'PASS' },
        decisionFn2: () => ({ type: 'PASS' }),
      });

      const pythonPayload = {
        matchId: 'parity_sd_1',
        maxRounds: 10,
        gridOptions,
        suddenDeath: suddenDeathConfig,
        bot1: { id: 'b1', name: 'Alpha', class: 'Guerrier', maxHp: 50 },
        bot2: { id: 'b2', name: 'Omega', class: 'Guerrier', maxHp: 50 },
        code1: `def on_tick(game):\n    if game.self.x < 2:\n        return {'type': 'MOVE', 'direction': 'RIGHT'}\n    return {'type': 'PASS'}\n`,
        code2: `def on_tick(game):\n    return {'type': 'PASS'}\n`,
      };

      const proc = spawnSync('python3', ['-I', '-u', judgeMainPath], {
        input: JSON.stringify(pythonPayload),
        encoding: 'utf8',
      });
      assert.equal(proc.status, 0, proc.stderr);
      const pyResult = JSON.parse(proc.stdout);

      assert.deepEqual(
        pyResult.log.metadata.suddenDeath,
        jsResult.log.metadata.suddenDeath
      );
      assert.equal(jsResult.finishReason, 'ELIMINATION');
      assert.equal(pyResult.finishReason, jsResult.finishReason);
      assert.equal(pyResult.log.result.winnerId, jsResult.log.result.winnerId);
      assert.deepEqual(
        pyResult.log.result.finalBots,
        jsResult.log.result.finalBots
      );
      assert.equal(pyResult.log.rounds.length, jsResult.log.rounds.length);

      for (let i = 0; i < jsResult.log.rounds.length; i += 1) {
        assert.equal(
          pyResult.log.rounds[i].obstaclesActive,
          jsResult.log.rounds[i].obstaclesActive
        );
        assert.deepEqual(
          pyResult.log.rounds[i].safeZone,
          jsResult.log.rounds[i].safeZone
        );
        assert.deepEqual(
          pyResult.log.rounds[i].environmentEvents,
          jsResult.log.rounds[i].environmentEvents
        );
      }
    });
  });
});
