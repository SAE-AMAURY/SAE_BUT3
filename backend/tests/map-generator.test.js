import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as mapModule from '../services/engine/mapGenerator.js';
import { Grid, simulateMatch } from '../services/engine/index.js';

describe('Phase 1 - Issue #99 : Générateur de cartes et obstacles symétriques', () => {
  describe('getDefaultSpawns & getSymmetricPoint', () => {
    it('aligne getDefaultSpawns sur Grid.setInitialPositions', () => {
      assert.equal(typeof mapModule.getDefaultSpawns, 'function');

      const spawns = mapModule.getDefaultSpawns(10, 6);
      assert.deepEqual(spawns, {
        spawn1: { x: 1, y: 3 },
        spawn2: { x: 8, y: 3 },
      });

      const grid = new Grid({ width: 10, height: 6 });
      const b1 = { id: 'p1', name: 'B1', class: 'Guerrier' };
      const b2 = { id: 'p2', name: 'B2', class: 'Tank' };
      const placed = grid.setInitialPositions(b1, b2);
      assert.deepEqual({ x: placed.bot1.x, y: placed.bot1.y }, spawns.spawn1);
      assert.deepEqual({ x: placed.bot2.x, y: placed.bot2.y }, spawns.spawn2);
    });

    it('calcule correctement la symétrie centrale et horizontale (involution)', () => {
      assert.equal(typeof mapModule.getSymmetricPoint, 'function');

      const p = { x: 2, y: 1 };
      const central = mapModule.getSymmetricPoint(p, 10, 6, 'central');
      assert.deepEqual(central, { x: 7, y: 4 });
      assert.deepEqual(
        mapModule.getSymmetricPoint(central, 10, 6, 'central'),
        p
      );

      const horizontal = mapModule.getSymmetricPoint(p, 10, 6, 'horizontal');
      assert.deepEqual(horizontal, { x: 7, y: 1 });
      assert.deepEqual(
        mapModule.getSymmetricPoint(horizontal, 10, 6, 'horizontal'),
        p
      );
    });
  });

  describe('hasValidPath (BFS)', () => {
    it('détecte un chemin valide ou un blocage complet par des obstacles', () => {
      assert.equal(typeof mapModule.hasValidPath, 'function');

      assert.equal(
        mapModule.hasValidPath({
          width: 10,
          height: 6,
          obstacles: [
            { x: 4, y: 0 },
            { x: 4, y: 1 },
            { x: 4, y: 2 },
            { x: 4, y: 3 },
            { x: 4, y: 4 },
          ],
          start: { x: 1, y: 3 },
          goal: { x: 8, y: 3 },
        }),
        true
      );

      assert.equal(
        mapModule.hasValidPath({
          width: 10,
          height: 6,
          obstacles: [
            { x: 4, y: 0 },
            { x: 4, y: 1 },
            { x: 4, y: 2 },
            { x: 4, y: 3 },
            { x: 4, y: 4 },
            { x: 4, y: 5 },
          ],
          start: { x: 1, y: 3 },
          goal: { x: 8, y: 3 },
        }),
        false
      );

      assert.equal(
        mapModule.hasValidPath({
          width: 10,
          height: 6,
          obstacles: [{ x: 1, y: 3 }],
          start: { x: 1, y: 3 },
          goal: { x: 8, y: 3 },
        }),
        false
      );
    });
  });

  describe('isSymmetricMap & validateTacticalMap', () => {
    it('valide une carte symétrique connexe et rejette chaque type d’anomalie', () => {
      assert.equal(typeof mapModule.isSymmetricMap, 'function');
      assert.equal(typeof mapModule.validateTacticalMap, 'function');

      const ok = mapModule.validateTacticalMap({
        width: 10,
        height: 6,
        obstacles: [
          { x: 3, y: 1 },
          { x: 6, y: 4 },
        ],
        symmetry: 'central',
      });
      assert.equal(ok.valid, true);

      const asymmetric = mapModule.validateTacticalMap({
        width: 10,
        height: 6,
        obstacles: [{ x: 3, y: 1 }],
        symmetry: 'central',
      });
      assert.equal(asymmetric.valid, false);
      assert.equal(asymmetric.reason, 'NOT_SYMMETRIC');

      const spawnBlocked = mapModule.validateTacticalMap({
        width: 10,
        height: 6,
        obstacles: [
          { x: 1, y: 3 },
          { x: 8, y: 2 },
        ],
        symmetry: 'central',
      });
      assert.equal(spawnBlocked.valid, false);
      assert.equal(spawnBlocked.reason, 'SPAWN_BLOCKED');

      const outOfBounds = mapModule.validateTacticalMap({
        width: 10,
        height: 6,
        obstacles: [{ x: 12, y: 2 }],
        symmetry: 'central',
      });
      assert.equal(outOfBounds.valid, false);
      assert.equal(outOfBounds.reason, 'OUT_OF_BOUNDS');

      const noPath = mapModule.validateTacticalMap({
        width: 10,
        height: 6,
        obstacles: [
          { x: 4, y: 0 },
          { x: 4, y: 1 },
          { x: 4, y: 2 },
          { x: 4, y: 3 },
          { x: 4, y: 4 },
          { x: 4, y: 5 },
          { x: 5, y: 0 },
          { x: 5, y: 1 },
          { x: 5, y: 2 },
          { x: 5, y: 3 },
          { x: 5, y: 4 },
          { x: 5, y: 5 },
        ],
        symmetry: 'central',
      });
      assert.equal(noPath.valid, false);
      assert.equal(noPath.reason, 'NO_VALID_PATH');
    });
  });

  describe('MAP_PRESETS', () => {
    it('fournit au moins 4 presets tactiques valides et compatibles avec Grid', () => {
      assert.ok(
        mapModule.MAP_PRESETS && typeof mapModule.MAP_PRESETS === 'object'
      );
      const presetNames = Object.keys(mapModule.MAP_PRESETS);
      assert.ok(presetNames.length >= 4);

      for (const name of [
        'open_arena',
        'twin_pillars',
        'central_fortress',
        'corridors',
      ]) {
        assert.ok(presetNames.includes(name), `Preset manquant : ${name}`);
        const preset = mapModule.MAP_PRESETS[name];
        const validation = mapModule.validateTacticalMap(preset);
        assert.equal(
          validation.valid,
          true,
          `Preset invalide ${name}: ${validation.reason}`
        );
        const grid = new Grid(preset);
        assert.equal(grid.width, preset.width);
      }
    });
  });

  describe('generateSymmetricMap', () => {
    it('rejette les options invalides', () => {
      assert.equal(typeof mapModule.generateSymmetricMap, 'function');

      assert.throws(
        () => mapModule.generateSymmetricMap({ width: 3, height: 6 }),
        /dimensions/i
      );
      assert.throws(
        () => mapModule.generateSymmetricMap({ width: 10, height: 2 }),
        /dimensions/i
      );
      assert.throws(
        () => mapModule.generateSymmetricMap({ symmetry: 'diagonal' }),
        /symétrie/i
      );
      assert.throws(
        () => mapModule.generateSymmetricMap({ obstacleRatio: 0.6 }),
        /ratio/i
      );
      assert.throws(
        () => mapModule.generateSymmetricMap({ preset: 'unknown_map' }),
        /preset/i
      );
    });

    it('est déterministe avec une graine (seed) et respecte symétrie, BFS et spawns dégagés', () => {
      assert.equal(typeof mapModule.generateSymmetricMap, 'function');

      const mapA = mapModule.generateSymmetricMap({
        width: 10,
        height: 6,
        obstacleRatio: 0.25,
        seed: 'codearena-seed-42',
      });
      const mapB = mapModule.generateSymmetricMap({
        width: 10,
        height: 6,
        obstacleRatio: 0.25,
        seed: 'codearena-seed-42',
      });
      assert.deepEqual(mapA, mapB);
      assert.ok(mapA.obstacles.length > 0);

      const sizes = [
        { width: 10, height: 6, symmetry: 'central' },
        { width: 10, height: 10, symmetry: 'central' },
        { width: 12, height: 8, symmetry: 'horizontal' },
        { width: 7, height: 5, symmetry: 'central' },
      ];

      for (const cfg of sizes) {
        for (let i = 0; i < 5; i += 1) {
          const generated = mapModule.generateSymmetricMap({
            ...cfg,
            obstacleRatio: 0.4,
            seed: `${cfg.width}x${cfg.height}-${i}`,
          });

          const check = mapModule.validateTacticalMap(generated);
          assert.equal(check.valid, true, `Carte invalide: ${check.reason}`);

          const keys = generated.obstacles.map((o) => `${o.x},${o.y}`);
          assert.equal(
            new Set(keys).size,
            keys.length,
            'Doublon d’obstacle détecté'
          );
        }
      }
    });

    it('s’intègre directement avec simulateMatch pour produire un replay valide', () => {
      assert.equal(typeof mapModule.generateSymmetricMap, 'function');

      const map = mapModule.generateSymmetricMap({
        preset: 'twin_pillars',
      });

      const { log } = simulateMatch({
        bot1: { id: 'p1', name: 'Alpha', class: 'Guerrier' },
        bot2: { id: 'p2', name: 'Beta', class: 'Sniper' },
        gridOptions: map,
        maxRounds: 5,
      });

      assert.equal(log.metadata.grid.width, map.width);
      assert.equal(log.metadata.grid.height, map.height);
      assert.deepEqual(log.metadata.grid.obstacles, map.obstacles);
    });
  });
});
