import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  Grid,
  CombatLoop,
  ENGINE_VERSION_V2,
  DROP_FIRST_ROUND,
  DROP_SPAWN_INTERVAL,
  DROP_TELEGRAPH_ROUNDS,
  DROP_HEAL_AMOUNT,
  DROP_TYPES,
  V2_MAP_TEMPLATES,
  generateV2Map,
  isSymmetricMap,
  simulateMatch,
  REFERENCE_BOT_STRATEGIES,
  DEFAULT_BALANCE_STRATEGIES,
  createReferenceBotDecisionFn,
  runBalanceSimulation,
  formatBalanceReport,
} from '../services/engine/index.js';

describe('Lot 1 v2.0 - Issue #151 : Éléments dynamiques équitables', () => {
  it('génère des portails liés et cases tactiques symétriques déterministes', () => {
    for (const template of Object.keys(V2_MAP_TEMPLATES)) {
      const m1 = generateV2Map({
        width: 14,
        height: 10,
        template,
        mapSeed: 202612,
      });
      const m2 = generateV2Map({
        width: 14,
        height: 10,
        template,
        mapSeed: 202612,
      });

      assert.deepEqual(m1, m2);
      assert.ok(
        isSymmetricMap({
          width: m1.width,
          height: m1.height,
          obstacles: m1.obstacles,
          symmetry: 'central',
        })
      );

      if (template === 'open_arena') {
        assert.equal(m1.portals.length, 0);
      } else {
        assert.equal(m1.portals.length, 2);
        const [p1, p2] = m1.portals;
        assert.equal(p1.linkedPortalId, p2.id);
        assert.equal(p2.linkedPortalId, p1.id);
        assert.equal(p1.x + p2.x, m1.width - 1);
        assert.equal(p1.y + p2.y, m1.height - 1);
        assert.equal(p1.cooldownTurns, 2);
      }

      assert.equal(m1.tacticalTiles.length, 4);
      const highs = m1.tacticalTiles.filter((t) => t.type === 'HIGH_GROUND');
      const hazards = m1.tacticalTiles.filter((t) => t.type === 'HAZARD');
      assert.equal(highs.length, 2);
      assert.equal(hazards.length, 2);
      assert.equal(highs[0].x + highs[1].x, m1.width - 1);
      assert.equal(highs[0].y + highs[1].y, m1.height - 1);
      assert.equal(hazards[0].x + hazards[1].x, m1.width - 1);
      assert.equal(hazards[0].y + hazards[1].y, m1.height - 1);

      const obsKeys = new Set(m1.obstacles.map((o) => `${o.x},${o.y}`));
      for (const p of m1.portals) {
        assert.equal(obsKeys.has(`${p.x},${p.y}`), false);
      }
      for (const t of m1.tacticalTiles) {
        assert.equal(obsKeys.has(`${t.x},${t.y}`), false);
      }
    }
  });

  it('télégraphe au round 3, active au round 5 et s’arrête en Mort Subite', () => {
    assert.equal(DROP_FIRST_ROUND, 3);
    assert.equal(DROP_SPAWN_INTERVAL, 4);
    assert.equal(DROP_TELEGRAPH_ROUNDS, 2);
    assert.equal(DROP_TYPES.length, 4);

    const grid = new Grid({ width: 14, height: 10, obstacles: [] });
    const bot1 = { id: 'b1', name: 'A', class: 'Guerrier' };
    const bot2 = { id: 'b2', name: 'B', class: 'Tank' };
    const combat = new CombatLoop({
      grid,
      bot1,
      bot2,
      engineVersion: ENGINE_VERSION_V2,
      mapSeed: 4242,
      suddenDeath: { startRound: 6 },
    });
    combat.initCombat();

    const r1 = combat.applyRoundEnvironment();
    assert.equal(r1.upcomingDrops.length, 0);
    assert.equal(r1.activeDrops.length, 0);

    combat.roundNumber = 3;
    const r3 = combat.applyRoundEnvironment();
    assert.ok(r3.upcomingDrops.length >= 1);
    assert.ok(r3.events.some((e) => e.type === 'DROP_TELEGRAPHED'));
    assert.equal(r3.upcomingDrops[0].activatesAtRound, 5);

    combat.roundNumber = 5;
    const r5 = combat.applyRoundEnvironment();
    assert.equal(r5.upcomingDrops.length, 0);
    assert.ok(r5.activeDrops.length >= 1);
    assert.ok(r5.events.some((e) => e.type === 'DROP_SPAWNED'));

    combat.roundNumber = 7;
    const r7 = combat.applyRoundEnvironment();
    assert.equal(r7.suddenDeathActive, true);
    assert.equal(r7.upcomingDrops.length, 0);
    assert.equal(
      r7.events.some((e) => e.type === 'DROP_TELEGRAPHED'),
      false
    );
  });

  it('applique les 4 effets de drops (HEAL, ENERGY, POWER, SHIELD)', () => {
    const grid = new Grid({ width: 14, height: 10, obstacles: [] });
    const bot1 = { id: 'b1', name: 'A', class: 'Guerrier', hp: 80, maxHp: 130 };
    const bot2 = { id: 'b2', name: 'B', class: 'Tank' };
    const combat = new CombatLoop({
      grid,
      bot1,
      bot2,
      engineVersion: ENGINE_VERSION_V2,
      suddenDeath: false,
    });
    combat.initCombat();
    grid.placeBot(bot1, { x: 2, y: 2 });

    combat.activeDrops = [
      { id: 'd1', type: 'HEAL_ORB', x: 3, y: 2 },
      { id: 'd2', type: 'ENERGY_BOOST', x: 4, y: 2, bonus: { ap: 2, mp: 0 } },
      { id: 'd3', type: 'POWER_CELL', x: 5, y: 2 },
      { id: 'd4', type: 'SHIELD_ORB', x: 6, y: 2 },
    ];

    const m1 = combat.executeAction('b1', { type: 'MOVE', direction: 'RIGHT' });
    assert.equal(m1.success, true);
    assert.equal(bot1.hp, 80 + DROP_HEAL_AMOUNT);
    assert.ok(m1.events.some((e) => e.type === 'DROP_PICKED'));

    combat.executeAction('b1', { type: 'MOVE', direction: 'RIGHT' });
    assert.equal(bot1.apBonusNextTurn, 2);

    combat.executeAction('b1', { type: 'MOVE', direction: 'RIGHT' });
    assert.equal(combat.hasStatus(bot1, 'DAMAGE_BOOST'), true);

    combat.executeAction('b1', { type: 'MOVE', direction: 'RIGHT' });
    assert.equal(combat.hasStatus(bot1, 'SHIELD'), true);
    assert.equal(combat.activeDrops.length, 0);
  });

  it('téléporte via un portail lié, applique le cooldown et gère PORTAL_BLOCKED', () => {
    const portals = [
      {
        id: 'p1',
        pairId: 'pair_a',
        x: 3,
        y: 2,
        linkedPortalId: 'p2',
        cooldownTurns: 2,
      },
      {
        id: 'p2',
        pairId: 'pair_a',
        x: 10,
        y: 7,
        linkedPortalId: 'p1',
        cooldownTurns: 2,
      },
    ];
    const grid = new Grid({ width: 14, height: 10, obstacles: [], portals });
    const bot1 = { id: 'b1', name: 'A', class: 'Guerrier' };
    const bot2 = { id: 'b2', name: 'B', class: 'Tank' };
    const combat = new CombatLoop({
      grid,
      bot1,
      bot2,
      engineVersion: ENGINE_VERSION_V2,
      suddenDeath: false,
    });
    combat.initCombat();
    grid.placeBot(bot1, { x: 2, y: 2 });
    grid.placeBot(bot2, { x: 10, y: 7 });

    // Sortie occupée par bot2 => PORTAL_BLOCKED
    const blocked = combat.executeAction('b1', {
      type: 'MOVE',
      direction: 'RIGHT',
    });
    assert.equal(blocked.success, true);
    assert.deepEqual(bot1.position, { x: 3, y: 2 });
    assert.ok(blocked.events.some((e) => e.type === 'PORTAL_BLOCKED'));

    // Libère la sortie puis retraverse
    grid.placeBot(bot2, { x: 12, y: 8 });
    grid.placeBot(bot1, { x: 2, y: 2 });
    const used = combat.executeAction('b1', {
      type: 'MOVE',
      direction: 'RIGHT',
    });
    assert.equal(used.success, true);
    assert.deepEqual(bot1.position, { x: 10, y: 7 });
    assert.ok(used.events.some((e) => e.type === 'PORTAL_USED'));
    assert.equal(grid.getPortalById('p1').remainingCooldown, 2);
    assert.equal(grid.getPortalById('p2').remainingCooldown, 2);

    // Tick d'environnement au round suivant décrémente le cooldown
    combat.roundNumber = 2;
    const env2 = combat.applyRoundEnvironment();
    assert.equal(grid.getPortalById('p1').remainingCooldown, 1);
    assert.ok(env2.events.some((e) => e.type === 'PORTAL_COOLDOWN_TICK'));
  });

  it('journalise portails et drops dans replay_log v2 via simulateMatch', () => {
    const sim = simulateMatch({
      bot1: { id: 'bot1', name: 'A', class: 'Guerrier' },
      bot2: { id: 'bot2', name: 'B', class: 'Tank' },
      engineVersion: ENGINE_VERSION_V2,
      mapSeed: 9001,
      maxRounds: 6,
      gridOptions: { width: 14, height: 10, template: 'central_pillars' },
      decisionFn1: () => ({ type: 'PASS' }),
      decisionFn2: () => ({ type: 'PASS' }),
    });
    assert.equal(sim.log.metadata.grid.portals.length, 2);
    assert.equal(sim.log.metadata.grid.tacticalTiles.length, 4);
    assert.equal(sim.log.rounds.length, 6);
  });
});

describe('Lot 1 v2.0 - Issue #153 : Simulateur d’équilibrage automatisé', () => {
  it('expose les 4 stratégies et génère une matrice complète + rapport', () => {
    assert.deepEqual(REFERENCE_BOT_STRATEGIES, [
      'AGGRO',
      'KITER',
      'TANKY',
      'HYBRID',
    ]);
    assert.equal(DEFAULT_BALANCE_STRATEGIES.Guerrier, 'AGGRO');
    assert.equal(typeof createReferenceBotDecisionFn('KITER'), 'function');

    const report = runBalanceSimulation({
      matchesCount: 12,
      baseSeed: 500,
      maxRounds: 25,
    });
    assert.equal(report.totalMatches, 12);
    assert.equal(Object.keys(report.byClass).length, 4);
    assert.equal(Object.keys(report.byTemplate).length, 4);
    for (const cls of Object.keys(report.byClass)) {
      assert.equal(report.byClass[cls].matches, 6);
      assert.ok(report.byClass[cls].winRate >= 0);
      assert.ok(report.byClass[cls].winRate <= 100);
    }

    const md = formatBalanceReport(report);
    assert.ok(md.includes('Rapport d’équilibrage') || md.includes('Classe'));
    assert.ok(md.includes('Technomancien'));
  });
});
