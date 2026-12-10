import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  Grid,
  CombatLoop,
  simulateMatch,
  hasLineOfSight,
  getLineOfSightTrace,
} from '../services/engine/index.js';
import { createSimulationService } from '../services/simulationService.js';

describe('Sprint 6 - Issue #40 : Algorithme ligne de vue (Line of Sight)', () => {
  describe('getLineOfSightTrace & Grid.hasLineOfSight', () => {
    it('autorise les tirs sans obstacle (horizontal, vertical, diagonal, adjacent)', () => {
      const grid = new Grid({
        width: 10,
        height: 6,
        obstacles: [{ x: 3, y: 2 }],
      });

      assert.equal(grid.hasLineOfSight({ x: 1, y: 3 }, { x: 6, y: 3 }), true);
      assert.deepEqual(
        grid.getLineOfSightCells({ x: 1, y: 3 }, { x: 6, y: 3 }),
        [
          { x: 2, y: 3 },
          { x: 3, y: 3 },
          { x: 4, y: 3 },
          { x: 5, y: 3 },
        ]
      );
      assert.equal(grid.hasLineOfSight({ x: 4, y: 0 }, { x: 4, y: 5 }), true);
      assert.equal(grid.hasLineOfSight({ x: 0, y: 0 }, { x: 5, y: 5 }), true);
      assert.equal(grid.hasLineOfSight({ x: 2, y: 3 }, { x: 3, y: 3 }), true);
      assert.equal(grid.hasLineOfSight({ x: 2, y: 3 }, { x: 2, y: 3 }), true);
    });

    it('bloque la ligne de vue si un obstacle coupe un axe horizontal, vertical, diagonal ou oblique', () => {
      const horizGrid = new Grid({
        width: 10,
        height: 6,
        obstacles: [{ x: 3, y: 3 }],
      });
      assert.equal(
        horizGrid.hasLineOfSight({ x: 1, y: 3 }, { x: 6, y: 3 }),
        false
      );

      const vertGrid = new Grid({
        width: 10,
        height: 6,
        obstacles: [{ x: 4, y: 3 }],
      });
      assert.equal(
        vertGrid.hasLineOfSight({ x: 4, y: 1 }, { x: 4, y: 5 }),
        false
      );

      const diagGrid = new Grid({
        width: 10,
        height: 6,
        obstacles: [{ x: 2, y: 2 }],
      });
      assert.equal(
        diagGrid.hasLineOfSight({ x: 1, y: 1 }, { x: 4, y: 4 }),
        false
      );

      const obliqueGrid = new Grid({
        width: 10,
        height: 6,
        obstacles: [{ x: 2, y: 1 }],
      });
      assert.equal(
        obliqueGrid.hasLineOfSight({ x: 0, y: 0 }, { x: 4, y: 2 }),
        false
      );
    });

    it('bloque un passage diagonal uniquement lorsque les deux coins adjacents sont des obstacles', () => {
      const oneCornerGrid = new Grid({
        width: 5,
        height: 5,
        obstacles: [{ x: 1, y: 2 }],
      });
      assert.equal(
        oneCornerGrid.hasLineOfSight({ x: 1, y: 1 }, { x: 2, y: 2 }),
        true
      );

      const sealedCornerGrid = new Grid({
        width: 5,
        height: 5,
        obstacles: [
          { x: 1, y: 2 },
          { x: 2, y: 1 },
        ],
      });
      assert.equal(
        sealedCornerGrid.hasLineOfSight({ x: 1, y: 1 }, { x: 2, y: 2 }),
        false
      );
    });

    it('garantit la symétrie stricte et rejette les coordonnées hors grille', () => {
      const grid = new Grid({
        width: 8,
        height: 8,
        obstacles: [
          { x: 2, y: 2 },
          { x: 4, y: 3 },
          { x: 5, y: 4 },
        ],
      });

      const pairs = [
        [
          { x: 0, y: 0 },
          { x: 6, y: 3 },
        ],
        [
          { x: 1, y: 2 },
          { x: 5, y: 2 },
        ],
        [
          { x: 1, y: 5 },
          { x: 6, y: 1 },
        ],
        [
          { x: 3, y: 1 },
          { x: 6, y: 6 },
        ],
      ];

      for (const [a, b] of pairs) {
        assert.equal(grid.hasLineOfSight(a, b), grid.hasLineOfSight(b, a));
      }

      assert.equal(grid.hasLineOfSight({ x: -1, y: 0 }, { x: 2, y: 2 }), false);
      assert.equal(grid.hasLineOfSight(null, { x: 2, y: 2 }), false);
      assert.deepEqual(
        grid.getLineOfSightCells({ x: -1, y: 0 }, { x: 2, y: 2 }),
        []
      );
      assert.equal(hasLineOfSight({ x: 0, y: 0 }, { x: 2, y: 2 }), true);
      assert.throws(() =>
        getLineOfSightTrace({ x: 1.5, y: 0 }, { x: 2, y: 2 })
      );
    });
  });

  describe('Intégration CombatLoop : blocage des attaques', () => {
    it('bloque l’attaque d’un Sniper si un obstacle coupe la ligne de vue, puis l’autorise après contournement', () => {
      const grid = new Grid({
        width: 8,
        height: 6,
        obstacles: [{ x: 3, y: 3 }],
      });
      const bot1 = { id: 'b1', name: 'EagleEye', class: 'Sniper' };
      const bot2 = { id: 'b2', name: 'Bastion', class: 'Tank' };
      const combat = new CombatLoop({ grid, bot1, bot2, maxRounds: 20 });
      combat.initCombat();

      grid.placeBot(bot1, { x: 2, y: 3 });
      grid.placeBot(bot2, { x: 5, y: 3 });

      const blocked = combat.executeAction('b1', {
        type: 'ATTACK',
        targetId: 'b2',
      });
      assert.equal(blocked.success, false);
      assert.equal(blocked.reason, 'LINE_OF_SIGHT_BLOCKED');
      assert.equal(bot1.ap, 3);
      assert.equal(bot2.hp, 160);

      const moved = combat.executeAction('b1', {
        type: 'MOVE',
        direction: 'UP',
      });
      assert.equal(moved.success, true);
      assert.deepEqual(bot1.position, { x: 2, y: 2 });
      assert.equal(bot1.ap, 2);

      const hit = combat.executeAction('b1', {
        type: 'ATTACK',
        targetId: 'b2',
      });
      assert.equal(hit.success, true);
      assert.equal(hit.damage, 35);
      assert.equal(bot2.hp, 125);
    });

    it('bloque un tir diagonal lorsqu’un obstacle se trouve sur la diagonale', () => {
      const grid = new Grid({
        width: 8,
        height: 6,
        obstacles: [{ x: 3, y: 3 }],
      });
      const bot1 = { id: 'b1', name: 'Sniper', class: 'Sniper' };
      const bot2 = { id: 'b2', name: 'Tank', class: 'Tank' };
      const combat = new CombatLoop({ grid, bot1, bot2, maxRounds: 20 });
      combat.initCombat();

      grid.placeBot(bot1, { x: 2, y: 2 });
      grid.placeBot(bot2, { x: 4, y: 4 });

      const blocked = combat.executeAction('b1', {
        type: 'ATTACK',
        targetId: 'b2',
      });
      assert.equal(blocked.success, false);
      assert.equal(blocked.reason, 'LINE_OF_SIGHT_BLOCKED');
      assert.equal(bot2.hp, 160);
    });
  });

  describe('Intégration simulateMatch & simulationService', () => {
    it('consigne un événement ATTACK_BLOCKED dans MatchLogger si la ligne de vue est obstruée', () => {
      let attempted = false;
      const result = simulateMatch({
        bot1: { id: 'bot1', name: 'Sniper', class: 'Sniper' },
        bot2: { id: 'bot2', name: 'Tank', class: 'Tank' },
        gridOptions: { width: 5, height: 6, obstacles: [{ x: 2, y: 3 }] },
        maxRounds: 1,
        decisionFn1: () => {
          if (!attempted) {
            attempted = true;
            return { type: 'ATTACK' };
          }
          return { type: 'PASS' };
        },
        decisionFn2: () => ({ type: 'PASS' }),
      });

      const firstTurn = result.log.rounds[0].turns[0];
      assert.equal(firstTurn.result.reason, 'LINE_OF_SIGHT_BLOCKED');
      assert.equal(firstTurn.events[0].type, 'ATTACK_BLOCKED');
      assert.equal(firstTurn.events[0].reason, 'LINE_OF_SIGHT_BLOCKED');
    });

    it('permet à simulationService de contourner un obstacle central pour obtenir la ligne de vue', async () => {
      const fakeDb = {
        async query() {
          return { rows: [] };
        },
      };
      const service = createSimulationService({ db: fakeDb });

      const simulation = await service.runSimulation({
        bot1: {
          code: 'def on_tick(g):\n    g.snipe()',
          name: 'Flanker',
          class: 'Sniper',
        },
        bot2: {
          code: 'def on_tick(g):\n    g.wait()',
          name: 'Dummy',
          class: 'Guerrier',
        },
        options: {
          gridWidth: 10,
          gridHeight: 6,
          obstacles: [{ x: 4, y: 3 }],
          maxRounds: 20,
        },
      });

      assert.equal(simulation.finishReason, 'ELIMINATION');
      assert.equal(simulation.winner.id, 'bot1');
      assert.deepEqual(simulation.log.metadata.grid.obstacles, [
        { x: 4, y: 3 },
      ]);
    });
  });
});
