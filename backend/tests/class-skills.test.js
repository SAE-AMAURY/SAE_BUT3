import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as engineModule from '../services/engine/index.js';
import { parseMatchLog } from '../../frontend/src/utils/matchReplay.js';

const { Grid, CombatLoop, ACTION_COSTS, simulateMatch } = engineModule;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const judgeMainPath = path.resolve(__dirname, '../../sandbox/judge/main.py');

describe('Phase 1 - Issue #98 : Compétences spéciales de classe (charge, shield, snipe)', () => {
  describe('Constantes ACTION_COSTS et CLASS_SKILLS', () => {
    it('expose les coûts en PA et les restrictions par classe', () => {
      assert.equal(ACTION_COSTS.CHARGE, 3);
      assert.equal(ACTION_COSTS.SHIELD, 2);
      assert.equal(ACTION_COSTS.SNIPE, 3);

      assert.deepEqual(engineModule.CLASS_SKILLS, {
        CHARGE: 'Guerrier',
        SHIELD: 'Tank',
        SNIPE: 'Sniper',
      });
    });
  });

  describe('Restrictions de classe et coûts en PA', () => {
    it('refuse toute compétence utilisée par une classe non autorisée', () => {
      const grid = new Grid({ width: 10, height: 6 });
      const tank = { id: 't', name: 'Tank', class: 'Tank' };
      const sniper = { id: 's', name: 'Sniper', class: 'Sniper' };
      const combat = new CombatLoop({ grid, bot1: tank, bot2: sniper });
      combat.initCombat();

      const resCharge = combat.executeAction('t', {
        type: 'CHARGE',
        direction: 'RIGHT',
      });
      assert.equal(resCharge.success, false);
      assert.equal(resCharge.reason, 'SKILL_NOT_ALLOWED_FOR_CLASS');

      const resSnipe = combat.executeAction('t', { type: 'SNIPE' });
      assert.equal(resSnipe.success, false);
      assert.equal(resSnipe.reason, 'SKILL_NOT_ALLOWED_FOR_CLASS');

      combat.executeAction('t', { type: 'PASS' });
      const resShield = combat.executeAction('s', { type: 'SHIELD' });
      assert.equal(resShield.success, false);
      assert.equal(resShield.reason, 'SKILL_NOT_ALLOWED_FOR_CLASS');
    });

    it('vérifie les PA requis pour CHARGE (3), SHIELD (2) et SNIPE (3)', () => {
      const grid = new Grid({ width: 10, height: 6 });
      const guerrier = { id: 'g', name: 'G', class: 'Guerrier' };
      const tank = { id: 't', name: 'T', class: 'Tank' };
      const combat = new CombatLoop({ grid, bot1: guerrier, bot2: tank });
      combat.initCombat();

      guerrier.ap = 2;
      const chargeLowAp = combat.executeAction('g', {
        type: 'CHARGE',
        direction: 'RIGHT',
      });
      assert.equal(chargeLowAp.success, false);
      assert.equal(chargeLowAp.reason, 'INSUFFICIENT_AP');

      combat.executeAction('g', { type: 'PASS' });
      tank.ap = 1;
      const shieldLowAp = combat.executeAction('t', { type: 'SHIELD' });
      assert.equal(shieldLowAp.success, false);
      assert.equal(shieldLowAp.reason, 'INSUFFICIENT_AP');
    });
  });

  describe('Compétence CHARGE (Guerrier)', () => {
    it('avance jusqu’à 2 cases et inflige 35 dégâts si ennemi adjacent à l’arrivée', () => {
      const grid = new Grid({ width: 10, height: 6 });
      const guerrier = { id: 'g', name: 'G', class: 'Guerrier' };
      const tank = { id: 't', name: 'T', class: 'Tank' };
      const combat = new CombatLoop({ grid, bot1: guerrier, bot2: tank });
      combat.initCombat();
      grid.placeBot(tank, { x: 4, y: 3 });

      const res = combat.executeAction('g', {
        type: 'CHARGE',
        direction: 'RIGHT',
      });

      assert.equal(res.success, true);
      assert.equal(res.action, 'CHARGE');
      assert.deepEqual(guerrier.position, { x: 3, y: 3 });
      assert.equal(res.stepsMoved, 2);
      assert.equal(res.damage, 35);
      assert.equal(tank.hp, 160 - 35);
      assert.equal(guerrier.ap, 0);
    });

    it('s’arrête devant un obstacle et échoue (ILLEGAL_MOVE) si bloqué sans cible', () => {
      const grid = new Grid({
        width: 10,
        height: 6,
        obstacles: [{ x: 2, y: 3 }],
      });
      const guerrier = { id: 'g', name: 'G', class: 'Guerrier' };
      const tank = { id: 't', name: 'T', class: 'Tank' };
      const combat = new CombatLoop({ grid, bot1: guerrier, bot2: tank });
      combat.initCombat();

      const blocked = combat.executeAction('g', {
        type: 'CHARGE',
        direction: 'RIGHT',
      });
      assert.equal(blocked.success, false);
      assert.equal(blocked.reason, 'ILLEGAL_MOVE');
      assert.deepEqual(guerrier.position, { x: 1, y: 3 });
      assert.equal(guerrier.ap, 3);
    });
  });

  describe('Compétence SHIELD (Tank)', () => {
    it('réduit de 50 % la prochaine attaque reçue, consomme le bouclier, puis expire au prochain tour du Tank', () => {
      const grid = new Grid({ width: 10, height: 6 });
      const tank = { id: 't', name: 'T', class: 'Tank', maxAp: 2 };
      const sniper = { id: 's', name: 'S', class: 'Sniper' };
      const combat = new CombatLoop({ grid, bot1: tank, bot2: sniper });
      combat.initCombat();
      grid.placeBot(sniper, { x: 5, y: 3 });

      const shieldRes = combat.executeAction('t', { type: 'SHIELD' });
      assert.equal(shieldRes.success, true);
      assert.equal(shieldRes.action, 'SHIELD');
      assert.equal(tank.shieldActive, true);

      // Sniper attaque (35 -> réduit de 50 % => Math.floor(35 / 2) = 17, absorbé 18)
      const atkRes = combat.executeAction('s', { type: 'ATTACK' });
      assert.equal(atkRes.success, true);
      assert.equal(atkRes.damage, 17);
      assert.equal(atkRes.shieldAbsorbed, 18);
      assert.equal(tank.hp, 160 - 17);
      assert.equal(tank.shieldActive, false);

      // Sniper passe ses 1 PA restants, Tank réactive SHIELD puis Sniper passe
      combat.executeAction('s', { type: 'PASS' });
      combat.executeAction('t', { type: 'SHIELD' });
      assert.equal(tank.shieldActive, true);

      combat.executeAction('s', { type: 'PASS' });
      // Début du prochain tour du Tank -> son bouclier expire automatiquement
      assert.equal(combat.getActiveBot().id, 't');
      assert.equal(tank.shieldActive, false);
    });
  });

  describe('Compétence SNIPE (Sniper)', () => {
    it('touche à portée étendue (range + 2 = 6) avec 52 dégâts et respecte la LoS', () => {
      const grid = new Grid({ width: 10, height: 6 });
      const sniper = { id: 's', name: 'S', class: 'Sniper' };
      const guerrier = { id: 'g', name: 'G', class: 'Guerrier' };
      const combat = new CombatLoop({ grid, bot1: sniper, bot2: guerrier });
      combat.initCombat();
      // Spawns par défaut : (1,3) et (8,3) -> dist = 7 (hors portée SNIPE 6)
      const tooFar = combat.executeAction('s', { type: 'SNIPE' });
      assert.equal(tooFar.success, false);
      assert.equal(tooFar.reason, 'OUT_OF_RANGE');

      grid.placeBot(guerrier, { x: 7, y: 3 }); // dist = 6
      const hit = combat.executeAction('s', { type: 'SNIPE' });
      assert.equal(hit.success, true);
      assert.equal(hit.action, 'SNIPE');
      assert.equal(hit.damage, 52);
      assert.equal(guerrier.hp, 100 - 52);
    });
  });

  describe('Traçabilité MatchLogger & Parité stricte JS <-> Python', () => {
    it('consigne SKILL_USED et shieldActive dans le log compatible parseMatchLog', () => {
      const { log, winner, finishReason } = simulateMatch({
        matchId: 'skills_js_1',
        bot1: { id: 'b1', name: 'Warrior', class: 'Guerrier' },
        bot2: { id: 'b2', name: 'Tanker', class: 'Tank', maxAp: 2 },
        maxRounds: 8,
        suddenDeath: false,
        decisionFn1: ({ self, opponent, grid }) => {
          const dist =
            Math.abs(self.position.x - opponent.position.x) +
            Math.abs(self.position.y - opponent.position.y);
          if (dist <= 3 && self.ap >= 3) {
            return { type: 'CHARGE', direction: 'RIGHT' };
          }
          if (dist === 1 && self.ap >= 2) {
            return { type: 'ATTACK' };
          }
          if (dist > 1) {
            return { type: 'MOVE', direction: 'RIGHT' };
          }
          return { type: 'PASS' };
        },
        decisionFn2: ({ self }) => {
          if (!self.shieldActive && self.ap >= 2) {
            return { type: 'SHIELD' };
          }
          return { type: 'PASS' };
        },
      });

      const allTurns = log.rounds.flatMap((r) => r.turns);
      assert.ok(
        allTurns.some((t) =>
          t.events.some((e) => e.type === 'SKILL_USED' && e.skill === 'charge')
        )
      );
      assert.ok(
        allTurns.some((t) =>
          t.events.some((e) => e.type === 'SKILL_USED' && e.skill === 'shield')
        )
      );
      assert.ok(
        allTurns.some((t) =>
          t.snapshot.some((s) => s.id === 'b2' && s.shieldActive === true)
        )
      );
      assert.ok(finishReason);

      const parsed = parseMatchLog(log);
      assert.equal(parsed.result.winnerId, winner?.id ?? null);
    });

    it('garantit la parité stricte JS <-> Python pour charge, shield et snipe', () => {
      const codeWarrior = `def on_tick(game):\n    enemy = game.nearest_enemy()\n    if not enemy:\n        return game.wait()\n    dist = game.distance_to(enemy)\n    if dist <= 3 and game.self.ap >= 3:\n        return game.charge('RIGHT')\n    if dist <= game.self.range and game.self.ap >= 2:\n        return game.attack(enemy)\n    if dist > 1:\n        return game.move('RIGHT')\n    return game.wait()\n`;
      const codeTank = `def on_tick(game):\n    if not game.self.shieldActive and game.self.ap >= 2:\n        return game.shield()\n    return game.wait()\n`;
      const codeSniper = `def on_tick(game):\n    enemy = game.nearest_enemy()\n    if not enemy:\n        return game.wait()\n    dist = game.distance_to(enemy)\n    if dist <= game.self.range + 2 and game.has_line_of_sight(enemy) and game.self.ap >= 3:\n        return game.snipe(enemy)\n    return game.move('RIGHT')\n`;

      const jsSniperVsTank = simulateMatch({
        matchId: 'parity_skills_snipe',
        bot1: { id: 'b1', name: 'Sniper', class: 'Sniper' },
        bot2: { id: 'b2', name: 'Tank', class: 'Tank', maxAp: 2 },
        maxRounds: 8,
        suddenDeath: false,
        decisionFn1: ({ self, opponent }) => {
          const dist =
            Math.abs(self.position.x - opponent.position.x) +
            Math.abs(self.position.y - opponent.position.y);
          if (dist <= self.range + 2 && self.ap >= 3) {
            return { type: 'SNIPE' };
          }
          return { type: 'MOVE', direction: 'RIGHT' };
        },
        decisionFn2: ({ self }) =>
          !self.shieldActive && self.ap >= 2
            ? { type: 'SHIELD' }
            : { type: 'PASS' },
      });

      const pyPayload = {
        matchId: 'parity_skills_snipe',
        maxRounds: 8,
        suddenDeath: false,
        gridOptions: { width: 10, height: 6, obstacles: [] },
        bot1: { id: 'b1', name: 'Sniper', class: 'Sniper' },
        bot2: { id: 'b2', name: 'Tank', class: 'Tank', maxAp: 2 },
        code1: codeSniper,
        code2: codeTank,
      };

      const proc = spawnSync('python3', ['-I', '-u', judgeMainPath], {
        input: JSON.stringify(pyPayload),
        encoding: 'utf8',
      });
      assert.equal(proc.status, 0, proc.stderr);
      const pyResult = JSON.parse(proc.stdout);

      assert.equal(pyResult.finishReason, jsSniperVsTank.finishReason);
      assert.equal(
        pyResult.log.result.winnerId,
        jsSniperVsTank.log.result.winnerId
      );
      assert.deepEqual(
        pyResult.log.result.finalBots,
        jsSniperVsTank.log.result.finalBots
      );

      const jsEvents = jsSniperVsTank.log.rounds.flatMap((r) =>
        r.turns.flatMap((t) => t.events)
      );
      const pyEvents = pyResult.log.rounds.flatMap((r) =>
        r.turns.flatMap((t) => t.events)
      );
      assert.deepEqual(pyEvents, jsEvents);

      // Vérifie également Guerrier (charge) vs Tank (shield) côté Python
      const pyChargeProc = spawnSync('python3', ['-I', '-u', judgeMainPath], {
        input: JSON.stringify({
          matchId: 'parity_skills_charge',
          maxRounds: 6,
          suddenDeath: false,
          gridOptions: { width: 10, height: 6, obstacles: [] },
          bot1: { id: 'b1', name: 'Warrior', class: 'Guerrier' },
          bot2: { id: 'b2', name: 'Tank', class: 'Tank', maxAp: 2 },
          code1: codeWarrior,
          code2: codeTank,
        }),
        encoding: 'utf8',
      });
      assert.equal(pyChargeProc.status, 0, pyChargeProc.stderr);
      const pyChargeRes = JSON.parse(pyChargeProc.stdout);
      const chargeEvents = pyChargeRes.log.rounds.flatMap((r) =>
        r.turns.flatMap((t) => t.events)
      );
      assert.ok(
        chargeEvents.some(
          (e) => e.type === 'SKILL_USED' && e.skill === 'charge'
        )
      );
    });
  });
});
