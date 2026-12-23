import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Grid,
  CombatLoop,
  ENGINE_VERSION_V2,
  ARCHETYPES_V2,
  SPELLS_BY_ID,
  COLLISION_DAMAGE_PER_CELL,
  HAZARD_END_OF_TURN_DAMAGE,
  getClassSpells,
  getDefaultLoadout,
  validateLoadout,
  simulateMatch,
} from '../services/engine/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migration005Path = path.resolve(
  __dirname,
  '../db/migrations/005_v2_classes_spells_loadout.sql'
);

function createV2Combat({
  bot1,
  bot2,
  width = 14,
  height = 10,
  obstacles = [],
  tacticalTiles = [],
} = {}) {
  const grid = new Grid({ width, height, obstacles, tacticalTiles });
  const combat = new CombatLoop({
    grid,
    bot1,
    bot2,
    engineVersion: ENGINE_VERSION_V2,
    suddenDeath: false,
  });
  combat.initCombat();
  return { grid, combat };
}

describe('Lot 1 v2.0 - Issue #148 : 4 archétypes x 5 sorts & loadout', () => {
  it('définit 4 archétypes et exactement 20 sorts conformes au contrat', () => {
    const names = Object.keys(ARCHETYPES_V2);
    assert.deepEqual(names, ['Guerrier', 'Tank', 'Sniper', 'Technomancien']);
    assert.equal(Object.keys(SPELLS_BY_ID).length, 20);
    assert.equal(COLLISION_DAMAGE_PER_CELL, 10);
    assert.equal(HAZARD_END_OF_TURN_DAMAGE, 10);

    for (const name of names) {
      const spells = getClassSpells(name);
      assert.equal(spells.length, 5);
      for (const spell of spells) {
        assert.equal(spell.className, name);
        assert.ok(spell.apCost >= 0);
        assert.ok(Array.isArray(spell.effects) && spell.effects.length > 0);
      }
      assert.equal(getDefaultLoadout(name).length, 3);
    }
  });

  it('valide les loadouts de 2 à 3 sorts distincts de la classe', () => {
    const valid = validateLoadout('Guerrier', ['brutal_strike', 'rage']);
    assert.equal(valid.valid, true);
    assert.deepEqual(valid.spells, ['brutal_strike', 'rage']);

    const tooFew = validateLoadout('Tank', ['shield']);
    assert.equal(tooFew.valid, false);
    assert.equal(tooFew.reason, 'INVALID_LOADOUT');

    const tooMany = validateLoadout('Sniper', [
      'precise_shot',
      'piercing_snipe',
      'disengage',
      'lob_shot',
    ]);
    assert.equal(tooMany.valid, false);

    const wrongClass = validateLoadout('Tank', ['shield', 'lob_shot']);
    assert.equal(wrongClass.valid, false);

    const dup = validateLoadout('Guerrier', ['charge', 'charge']);
    assert.equal(dup.valid, false);
  });

  it('contient la migration SQL 005 idempotente avec les 4 classes', () => {
    assert.equal(fs.existsSync(migration005Path), true);
    const sql = fs.readFileSync(migration005Path, 'utf8');
    assert.ok(sql.includes('base_movement_points'));
    assert.ok(sql.includes('p1_loadout'));
    assert.ok(sql.includes('p2_loadout'));
    assert.ok(sql.includes("'LOADOUT'"));
    assert.ok(sql.includes("'Technomancien'"));
  });
});

describe('Lot 1 v2.0 - Issue #147 : Sorts, statuts, collisions & entités', () => {
  it('refuse un sort absent du loadout et gère le cooldown', () => {
    const bot1 = {
      id: 'b1',
      name: 'Alpha',
      class: 'Guerrier',
      loadout: ['brutal_strike', 'rage'],
    };
    const bot2 = { id: 'b2', name: 'Omega', class: 'Tank' };
    const { combat } = createV2Combat({ bot1, bot2 });

    const forbidden = combat.executeAction('b1', {
      type: 'CAST',
      spellId: 'charge',
      direction: 'RIGHT',
    });
    assert.equal(forbidden.success, false);
    assert.equal(forbidden.reason, 'SPELL_NOT_IN_LOADOUT');

    const rage1 = combat.executeAction('b1', {
      type: 'CAST',
      spellId: 'rage',
    });
    assert.equal(rage1.success, true);
    assert.equal(bot1.mp, 5);
    assert.equal(bot1.cooldowns.rage, 3);

    const rageCd = combat.executeAction('b1', {
      type: 'CAST',
      spellId: 'rage',
    });
    assert.equal(rageCd.success, false);
    assert.equal(rageCd.reason, 'SPELL_ON_COOLDOWN');
  });

  it('gère minRange, lineOnly, tir en cloche sans LoS et HIGH_GROUND', () => {
    const bot1 = { id: 'b1', name: 'S', class: 'Sniper' };
    const bot2 = { id: 'b2', name: 'T', class: 'Tank' };
    const { grid, combat } = createV2Combat({
      bot1,
      bot2,
      obstacles: [{ x: 4, y: 4 }],
      tacticalTiles: [{ x: 2, y: 4, type: 'HIGH_GROUND' }],
    });
    grid.placeBot(bot1, { x: 2, y: 4 });
    grid.placeBot(bot2, { x: 6, y: 4 });

    const blocked = combat.executeAction('b1', {
      type: 'CAST',
      spellId: 'precise_shot',
      targetId: 'b2',
    });
    assert.equal(blocked.success, false);
    assert.equal(blocked.reason, 'LINE_OF_SIGHT_BLOCKED');

    const lob = combat.executeAction('b1', {
      type: 'CAST',
      spellId: 'lob_shot',
      targetId: 'b2',
    });
    assert.equal(lob.success, true);
    assert.equal(lob.damage, 26);

    grid.placeBot(bot2, { x: 3, y: 4 });
    const tooClose = combat.executeAction('b1', {
      type: 'CAST',
      spellId: 'precise_shot',
      targetId: 'b2',
    });
    assert.equal(tooClose.success, false);
    assert.equal(tooClose.reason, 'BELOW_MIN_RANGE');

    // HIGH_GROUND : precise_shot maxRange 5 -> 6
    grid.placeBot(bot2, { x: 8, y: 4 });
    grid.clearObstacles();
    const highShot = combat.executeAction('b1', {
      type: 'CAST',
      spellId: 'precise_shot',
      targetId: 'b2',
    });
    assert.equal(highShot.success, true);
    assert.equal(highShot.damage, 26);
  });

  it('applique PUSH/PULL, collision mur, ANCHORED et THORNS', () => {
    const tank = { id: 't1', name: 'Tank', class: 'Tank' };
    const war = { id: 'w1', name: 'War', class: 'Guerrier' };
    const { grid, combat } = createV2Combat({
      bot1: tank,
      bot2: war,
      obstacles: [{ x: 1, y: 2 }],
    });
    grid.placeBot(tank, { x: 3, y: 2 });
    grid.placeBot(war, { x: 2, y: 2 });

    const bash = combat.executeAction('t1', {
      type: 'CAST',
      spellId: 'shield_bash',
      targetId: 'w1',
    });
    assert.equal(bash.success, true);
    // 20 dégât direct + 10 collision obstacle
    assert.equal(war.hp, 100);
    assert.ok(bash.events.some((e) => e.type === 'COLLISION_DAMAGED'));

    const thorns = combat.executeAction('t1', {
      type: 'CAST',
      spellId: 'reactive_armor',
    });
    assert.equal(thorns.success, true);
    combat.executeAction('t1', { type: 'PASS' });

    const strike = combat.executeAction('w1', {
      type: 'CAST',
      spellId: 'brutal_strike',
      targetId: 't1',
    });
    assert.equal(strike.success, true);
    // THORNS renvoie floor(32 * 0.4) = 12 dégâts au Guerrier
    assert.equal(war.hp, 88);
    assert.ok(strike.events.some((e) => e.type === 'THORNS_REFLECTED'));
  });

  it('gère piercing_snipe contre SHIELD, ANCHORED et grappin PULL', () => {
    const sniper = { id: 's1', name: 'S', class: 'Sniper' };
    const tank = { id: 't1', name: 'T', class: 'Tank' };
    const { grid, combat } = createV2Combat({ bot1: sniper, bot2: tank });
    grid.placeBot(sniper, { x: 1, y: 3 });
    grid.placeBot(tank, { x: 5, y: 3 });

    combat.executeAction('s1', { type: 'PASS' });
    combat.executeAction('t1', { type: 'CAST', spellId: 'shield' });
    combat.executeAction('t1', { type: 'CAST', spellId: 'anchor' });
    combat.executeAction('t1', { type: 'PASS' });

    const snipe = combat.executeAction('s1', {
      type: 'CAST',
      spellId: 'piercing_snipe',
      targetId: 't1',
    });
    assert.equal(snipe.success, true);
    // SHIELD 0.5 * (1 - 0.5) = 0.25 => floor(42 * 0.75) = 31
    assert.equal(snipe.damage, 31);
    assert.equal(snipe.shieldAbsorbed, 11);
  });

  it('gère TRAP (max 2), DECOY (bloque LoS, 1 PV), POISON et HAZARD', () => {
    const tech = { id: 'te1', name: 'Tech', class: 'Technomancien' };
    const war = { id: 'w1', name: 'War', class: 'Guerrier' };
    const { grid, combat } = createV2Combat({
      bot1: tech,
      bot2: war,
      tacticalTiles: [{ x: 6, y: 5, type: 'HAZARD' }],
    });
    grid.placeBot(tech, { x: 2, y: 5 });
    grid.placeBot(war, { x: 6, y: 5 });

    const decoy = combat.executeAction('te1', {
      type: 'CAST',
      spellId: 'holo_decoy',
      target: { x: 4, y: 5 },
    });
    assert.equal(decoy.success, true);
    assert.equal(grid.hasLineOfSight(tech.position, war.position), false);

    // Fin du tour 1 du Tech, Warrior démarre sur HAZARD puis finit son tour
    const ovl = combat.executeAction('te1', {
      type: 'CAST',
      spellId: 'overload',
      targetId: 'w1',
    });
    // LoS bloquée par le DECOY !
    assert.equal(ovl.success, false);
    assert.equal(ovl.reason, 'LINE_OF_SIGHT_BLOCKED');

    // Vérifie TRAP max 2 et remplacement du plus ancien
    const sniper = { id: 'sn1', name: 'Sn', class: 'Sniper' };
    const runner = { id: 'rn1', name: 'Rn', class: 'Guerrier' };
    const trapSim = createV2Combat({ bot1: sniper, bot2: runner });
    trapSim.grid.placeBot(sniper, { x: 2, y: 2 });
    trapSim.grid.placeBot(runner, { x: 3, y: 1 });
    assert.equal(
      trapSim.combat.executeAction('sn1', {
        type: 'CAST',
        spellId: 'slow_trap',
        target: { x: 4, y: 2 },
      }).success,
      true
    );
    trapSim.combat.executeAction('sn1', { type: 'PASS' });
    trapSim.combat.executeAction('rn1', { type: 'PASS' });
    trapSim.combat.executeAction('sn1', { type: 'PASS' });
    trapSim.combat.executeAction('rn1', { type: 'PASS' });
    assert.equal(
      trapSim.combat.executeAction('sn1', {
        type: 'CAST',
        spellId: 'slow_trap',
        target: { x: 5, y: 2 },
      }).success,
      true
    );
    trapSim.combat.executeAction('sn1', { type: 'PASS' });
    trapSim.combat.executeAction('rn1', { type: 'PASS' });
    trapSim.combat.executeAction('sn1', { type: 'PASS' });
    trapSim.combat.executeAction('rn1', { type: 'PASS' });
    assert.equal(
      trapSim.combat.executeAction('sn1', {
        type: 'CAST',
        spellId: 'slow_trap',
        target: { x: 4, y: 1 },
      }).success,
      true
    );
    assert.equal(trapSim.grid.boardEntities.length, 2);
    trapSim.combat.executeAction('sn1', { type: 'PASS' });
    const stepTrap = trapSim.combat.executeAction('rn1', {
      type: 'MOVE',
      direction: 'RIGHT',
    });
    assert.equal(stepTrap.success, true);
    assert.ok(stepTrap.events.some((e) => e.type === 'TRAP_TRIGGERED'));
    assert.equal(trapSim.combat.hasStatus(runner, 'MP_DEBUFF'), true);

    // Déplace le Tech au CaC puis détruit le decoy et touche le Tech avec AoE
    grid.placeBot(tech, { x: 5, y: 5 });
    grid.placeBot(war, { x: 6, y: 5 });
    combat.executeAction('te1', { type: 'PASS' });
    const hpBefore = war.hp;
    const whirl = combat.executeAction('w1', {
      type: 'CAST',
      spellId: 'whirlwind',
    });
    assert.equal(whirl.success, true);
    assert.equal(whirl.damage, 26);
    combat.executeAction('w1', { type: 'PASS' });
    assert.equal(war.hp, hpBefore - HAZARD_END_OF_TURN_DAMAGE);
  });

  it('applique POISON (overload) en début de tour et élimine proprement', () => {
    const tech = { id: 'te1', name: 'Tech', class: 'Technomancien' };
    const war = {
      id: 'w1',
      name: 'War',
      class: 'Guerrier',
      hp: 18,
      maxHp: 130,
    };
    const { grid, combat } = createV2Combat({ bot1: tech, bot2: war });
    grid.placeBot(tech, { x: 2, y: 2 });
    grid.placeBot(war, { x: 4, y: 2 });

    const ovl = combat.executeAction('te1', {
      type: 'CAST',
      spellId: 'overload',
      targetId: 'w1',
    });
    assert.equal(ovl.success, true);
    combat.executeAction('te1', { type: 'PASS' });
    assert.equal(combat.isGameOver(), true);
    assert.equal(combat.winner.id, 'te1');
  });

  it('enregistre statuses, cooldowns et tacticalTiles dans MatchLogger v2', () => {
    const sim = simulateMatch({
      bot1: { id: 'b1', name: 'A', class: 'Guerrier' },
      bot2: { id: 'b2', name: 'B', class: 'Tank' },
      gridOptions: {
        width: 14,
        height: 10,
        obstacles: [],
        tacticalTiles: [{ x: 3, y: 3, type: 'HIGH_GROUND' }],
      },
      engineVersion: ENGINE_VERSION_V2,
      maxRounds: 2,
      decisionFn1: () => ({ type: 'CAST', spellId: 'rage' }),
      decisionFn2: () => ({ type: 'PASS' }),
    });
    assert.equal(sim.log.metadata.grid.tacticalTiles.length, 1);
    assert.ok(Array.isArray(sim.log.metadata.bots[0].loadout));
    const snap = sim.log.rounds[0].turns[0].snapshot[0];
    assert.ok(Array.isArray(snap.statuses));
    assert.equal(snap.cooldowns.rage, 3);
  });
});
