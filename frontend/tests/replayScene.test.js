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
