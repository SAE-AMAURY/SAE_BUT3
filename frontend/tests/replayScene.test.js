import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMatchLog } from '../src/utils/matchReplay.js';
import {
  computeLayout,
  cellCenter,
  buildScene,
  describeFrame,
  describeResult,
  dangerCells,
} from '../src/utils/replayScene.js';

const replay = parseMatchLog(
  readFileSync(new URL('./fixtures/match-log.json', import.meta.url), 'utf8')
);

const bot = (scene, id) => scene.bots.find((b) => b.id === id);
const effect = (scene, type) => scene.effects.find((e) => e.type === type);

describe('Issue #36 - Front : scène animée du replay', () => {
  describe('computeLayout - grille dynamique selon metadata.grid', () => {
    it('garde des cases carrées de 50 px pour l ancienne grille 16 x 9', () => {
      const layout = computeLayout({ width: 16, height: 9 }, 800, 450);
      assert.equal(layout.cellSize, 50);
      assert.equal(layout.offsetX, 0);
      assert.equal(layout.offsetY, 0);
    });

    it('adapte et centre une grille plus petite que le plateau', () => {
      const layout = computeLayout({ width: 5, height: 3 }, 800, 450);
      assert.equal(layout.cellSize, 150);
      assert.equal(layout.offsetX, 25);
      assert.equal(layout.offsetY, 0);
    });

    it('centre verticalement une grille plus haute que large', () => {
      const layout = computeLayout({ width: 10, height: 10 }, 800, 450);
      assert.equal(layout.cellSize, 45);
      assert.equal(layout.offsetX, 175);
      assert.equal(layout.offsetY, 0);
    });

    it('convertit une case (même fractionnaire) en centre en pixels', () => {
      const layout = computeLayout({ width: 5, height: 3 }, 800, 450);
      assert.deepEqual(cellCenter(layout, { x: 0, y: 0 }), { x: 100, y: 75 });
      assert.deepEqual(cellCenter(layout, { x: 1.5, y: 1 }), {
        x: 325,
        y: 225,
      });
    });
  });

  describe('buildScene - interpolation entre deux frames', () => {
    it('affiche l état initial sans effet ni bot actif', () => {
      const scene = buildScene(replay, 0, 1);
      assert.equal(bot(scene, 'bot-1').x, 1);
      assert.equal(bot(scene, 'bot-1').y, 1);
      assert.equal(bot(scene, 'bot-2').hp, 50);
      assert.deepEqual(scene.effects, []);
      assert.equal(scene.activeBotId, null);
    });

    it('fait glisser un bot qui se déplace d une case à l autre', () => {
      assert.equal(bot(buildScene(replay, 1, 0), 'bot-1').x, 1);
      assert.equal(bot(buildScene(replay, 1, 0.5), 'bot-1').x, 1.5);
      assert.equal(bot(buildScene(replay, 1, 1), 'bot-1').x, 2);
      assert.equal(buildScene(replay, 1, 0.5).activeBotId, 'bot-1');
    });

    it('anime le tir puis la perte de PV de la cible', () => {
      const shot = buildScene(replay, 3, 0.25);
      assert.equal(effect(shot, 'projectile').attackerId, 'bot-1');
      assert.equal(effect(shot, 'projectile').targetId, 'bot-2');
      assert.equal(bot(shot, 'bot-2').hp, 50);

      const impact = buildScene(replay, 3, 0.75);
      assert.equal(effect(impact, 'projectile'), undefined);
      assert.equal(effect(impact, 'damage').text, '-25');
      assert.equal(bot(impact, 'bot-2').hp, 37.5);

      assert.equal(bot(buildScene(replay, 3, 1), 'bot-2').hp, 25);
    });

    it('signale une action refusée sans déplacer le bot', () => {
      const scene = buildScene(replay, 2, 0.5);
      assert.equal(effect(scene, 'failure').botId, 'bot-1');
      assert.match(effect(scene, 'failure').text, /ILLEGAL_MOVE/);
      assert.equal(bot(scene, 'bot-1').x, 2);
    });

    it('affiche le passage de tour', () => {
      const scene = buildScene(replay, 5, 0.5);
      assert.equal(effect(scene, 'pass').botId, 'bot-2');
    });

    it('estompe le bot éliminé', () => {
      const before = buildScene(replay, 6, 0.25);
      assert.equal(bot(before, 'bot-2').alpha, 1);

      const after = buildScene(replay, 6, 1);
      assert.equal(effect(after, 'elimination').botId, 'bot-2');
      assert.equal(bot(after, 'bot-2').isAlive, false);
      assert.ok(bot(after, 'bot-2').alpha < 1);
    });

    it('borne la progression entre 0 et 1', () => {
      assert.equal(bot(buildScene(replay, 1, 5), 'bot-1').x, 2);
      assert.equal(bot(buildScene(replay, 1, -5), 'bot-1').x, 1);
    });
  });

  describe('describeFrame / describeResult - journal de combat', () => {
    const text = (i) => describeFrame(replay, replay.frames[i]);

    it('décrit chaque action en français', () => {
      assert.match(text(0), /Alpha vs Omega/);
      assert.equal(text(1), 'Alpha se déplace en (2, 1)');
      assert.match(text(2), /refusé.*ILLEGAL_MOVE/);
      assert.equal(text(3), 'Alpha attaque Omega : -25 PV (25 restants)');
      assert.equal(text(5), 'Omega passe son tour');
      assert.match(text(6), /Omega est éliminé/);
    });

    it('annonce le vainqueur', () => {
      assert.equal(describeResult(replay), 'Victoire de Alpha (élimination)');
    });
  });
});

describe('Issue #59 - Front : scène de mort subite et compétences', () => {
  const sd = parseMatchLog(
    readFileSync(
      new URL('./fixtures/sudden-death-log.json', import.meta.url),
      'utf8'
    )
  );
  const effects = (scene, type) => scene.effects.filter((e) => e.type === type);

  describe('dangerCells - cases hors zone sûre', () => {
    it('liste toutes les cases hors de la zone', () => {
      const cells = dangerCells(
        { width: 5, height: 4 },
        { minX: 1, maxX: 3, minY: 1, maxY: 2 }
      );
      // 20 cases - 6 cases sûres
      assert.equal(cells.length, 14);
      assert.ok(cells.some((c) => c.x === 0 && c.y === 0));
      assert.ok(!cells.some((c) => c.x === 2 && c.y === 1));
    });

    it('aucune case si la zone couvre toute la grille ou est absente', () => {
      assert.deepEqual(
        dangerCells(
          { width: 5, height: 4 },
          { minX: 0, maxX: 4, minY: 0, maxY: 3 }
        ),
        []
      );
      assert.deepEqual(dangerCells({ width: 5, height: 4 }, null), []);
    });
  });

  describe('arène de la scène', () => {
    it('pas de zone dangereuse avant la mort subite', () => {
      const scene = buildScene(sd, 2, 1);
      assert.equal(scene.arena.suddenDeathActive, false);
      assert.deepEqual(scene.arena.dangerCells, []);
      assert.equal(scene.arena.obstacles.length, 2);
    });

    it('cases hors zone sûre lisibles à chaque round de mort subite', () => {
      for (const index of [3, 4, 5, 6]) {
        const scene = buildScene(sd, index, 1);
        assert.equal(scene.arena.suddenDeathActive, true);
        assert.equal(scene.arena.dangerCells.length, 14);
        assert.deepEqual(scene.arena.safeZone, {
          minX: 1,
          maxX: 3,
          minY: 1,
          maxY: 2,
        });
      }
    });

    it('les obstacles s effacent pendant l étape qui les détruit', () => {
      const mid = buildScene(sd, 3, 0.75);
      assert.equal(mid.arena.obstacles.length, 2);
      assert.ok(mid.arena.obstacles.every((o) => o.alpha > 0 && o.alpha < 1));
      assert.deepEqual(buildScene(sd, 3, 1).arena.obstacles, []);
    });

    it('les obstacles détruits ne reviennent pas aux frames suivantes', () => {
      assert.deepEqual(buildScene(sd, 4, 0).arena.obstacles, []);
      assert.deepEqual(buildScene(sd, 6, 0.5).arena.obstacles, []);
    });

    it('la zone se resserre progressivement pendant l étape ZONE_SHRUNK', () => {
      const start = buildScene(sd, 3, 0);
      const end = buildScene(sd, 3, 1);
      assert.deepEqual(start.arena.safeZone, {
        minX: 0,
        maxX: 4,
        minY: 0,
        maxY: 3,
      });
      assert.deepEqual(end.arena.safeZone, {
        minX: 1,
        maxX: 3,
        minY: 1,
        maxY: 2,
      });
    });
  });

  describe('effets de l étape environnement', () => {
    it('bannière « Mort subite » à l activation', () => {
      const [banner] = effects(buildScene(sd, 3, 0.3), 'banner');
      assert.match(banner.text, /mort subite/i);
    });

    it('dégâts de zone sur chaque bot hors zone', () => {
      const zone = effects(buildScene(sd, 3, 0.8), 'zoneDamage');
      assert.deepEqual(
        zone.map((e) => [e.botId, e.text]),
        [
          ['bot-1', '-15'],
          ['bot-2', '-15'],
        ]
      );
    });

    it('élimination par la zone', () => {
      const scene = buildScene(sd, 6, 0.8);
      assert.equal(effects(scene, 'elimination')[0].botId, 'bot-2');
    });

    it('aucun bot actif pendant l étape environnement', () => {
      const scene = buildScene(sd, 3, 0.5);
      assert.equal(scene.activeBotId, null);
      assert.ok(scene.bots.every((b) => !b.isActive));
    });
  });

  describe('compétences de classe et bouclier', () => {
    it('shield : effet de bouclier et état actif sur le bot', () => {
      const scene = buildScene(sd, 1, 0.8);
      assert.equal(effects(scene, 'shield')[0].botId, 'bot-1');
      assert.equal(bot(scene, 'bot-1').shieldActive, true);
    });

    it('le bouclier reste visible tant qu il est actif', () => {
      assert.equal(bot(buildScene(sd, 1, 1), 'bot-1').shieldActive, true);
      assert.equal(bot(buildScene(sd, 0, 1), 'bot-1').shieldActive, false);
    });

    it('snipe : tir à longue portée puis dégâts et absorption du bouclier', () => {
      const shot = effects(buildScene(sd, 2, 0.25), 'snipe')[0];
      assert.equal(shot.attackerId, 'bot-2');
      assert.equal(shot.targetId, 'bot-1');

      const hit = buildScene(sd, 2, 0.75);
      assert.equal(effects(hit, 'damage')[0].text, '-15');
      assert.equal(effects(hit, 'shieldBlock')[0].text, '🛡 15');
      // Le bouclier tombe à l'impact.
      assert.equal(bot(hit, 'bot-1').shieldActive, false);
      assert.equal(bot(buildScene(sd, 2, 0.25), 'bot-1').shieldActive, true);
    });

    it('charge : traînée de déplacement sur toute la course', () => {
      const charge = effects(buildScene(sd, 4, 0.3), 'charge')[0];
      assert.equal(charge.botId, 'bot-1');
      assert.deepEqual(charge.from, { x: 0, y: 0 });
      assert.deepEqual(charge.to, { x: 2, y: 0 });
    });
  });

  describe('journal de combat', () => {
    it('alerte détaillée pour l activation de la mort subite', () => {
      const text = describeFrame(sd, sd.frames[3]);
      assert.match(text, /mort subite/i);
      assert.match(text, /2 obstacles détruits/);
      assert.match(text, /zone/i);
      assert.match(text, /Alpha -15 PV/);
      assert.match(text, /Omega -15 PV/);
    });

    it('élimination par la zone', () => {
      assert.match(describeFrame(sd, sd.frames[6]), /Omega est éliminé par la zone/);
    });

    it('décrit les compétences', () => {
      assert.match(describeFrame(sd, sd.frames[1]), /Alpha active son bouclier/);
      const snipe = describeFrame(sd, sd.frames[2]);
      assert.match(snipe, /Omega tire à longue portée sur Alpha : -15 PV/);
      assert.match(snipe, /15 absorbés par le bouclier/);
      assert.match(describeFrame(sd, sd.frames[4]), /Alpha charge de 2 cases/);
    });

    it('signale l absorption du bouclier sur une attaque classique', () => {
      const frame = {
        index: 9,
        botId: 'bot-2',
        success: true,
        action: { type: 'ATTACK' },
        result: {},
        bots: sd.frames[1].bots,
        events: [
          {
            type: 'ATTACK_RESOLVED',
            attackerId: 'bot-2',
            targetId: 'bot-1',
            damage: 10,
            shieldAbsorbed: 10,
            remainingHp: 140,
          },
        ],
      };
      assert.match(describeFrame(sd, frame), /10 absorbés par le bouclier/);
    });
  });
});
