import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMatchLog } from '../src/utils/matchReplay.js';
import { buildScene } from '../src/utils/replayScene.js';
import { drawArena } from '../src/utils/arenaRenderer.js';

/** Faux contexte 2D : enregistre les appels, accepte toutes les propriétés. */
function createMockContext() {
  const calls = [];
  const ctx = new Proxy(
    {},
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return (...args) => calls.push({ fn: prop, args });
      },
      set(target, prop, value) {
        target[prop] = value;
        return true;
      },
    }
  );
  return { ctx, calls };
}

const replay = parseMatchLog(
  readFileSync(
    new URL('../src/assets/replays/demo-match.json', import.meta.url),
    'utf8'
  )
);

describe('Issue #36 - Front : rendu Canvas de l arène', () => {
  it('dessine la grille par défaut quand aucun replay n est chargé', () => {
    const { ctx, calls } = createMockContext();
    drawArena(ctx, 800, 450, null, null);
    assert.ok(calls.some((c) => c.fn === 'stroke'));
    assert.equal(calls.filter((c) => c.fn === 'arc').length, 0);
  });

  it('dessine les obstacles de metadata.grid', () => {
    const { ctx, calls } = createMockContext();
    drawArena(ctx, 800, 450, replay.grid, null);
    const rects = calls.filter((c) => c.fn === 'fillRect');
    // fond + zone de grille + un rectangle par obstacle
    assert.equal(rects.length, 2 + replay.grid.obstacles.length);
  });

  describe('Issue #41 - cases bloquantes', () => {
    // Grille 5 x 3 dans 800 x 450 : cases de 150 px, décalage horizontal de 25 px.
    const grid = { width: 5, height: 3, obstacles: [{ x: 2, y: 0 }] };

    it('place chaque obstacle exactement sur sa case', () => {
      const { ctx, calls } = createMockContext();
      drawArena(ctx, 800, 450, grid, null);

      const cell = calls.filter((c) => c.fn === 'fillRect')[2];
      const inset = 150 * 0.08;
      assert.deepEqual(cell.args, [
        25 + 2 * 150 + inset,
        0 + inset,
        150 - inset * 2,
        150 - inset * 2,
      ]);
    });

    it('distingue visuellement une case bloquante (contour et hachures)', () => {
      const { ctx, calls } = createMockContext();
      drawArena(ctx, 800, 450, grid, null);

      assert.equal(calls.filter((c) => c.fn === 'strokeRect').length, 1);
      assert.equal(calls.filter((c) => c.fn === 'clip').length, 1);
    });

    it('dessine les obstacles sous les bots', () => {
      const { ctx, calls } = createMockContext();
      drawArena(ctx, 800, 450, replay.grid, buildScene(replay, 0, 1));

      const lastObstacle = calls.findLastIndex((c) => c.fn === 'strokeRect');
      const firstBot = calls.findIndex((c) => c.fn === 'arc');
      assert.ok(lastObstacle < firstBot);
    });
  });

  it('rend chaque étape du replay de démo sans erreur', () => {
    for (let i = 0; i < replay.frames.length; i += 1) {
      for (const progress of [0, 0.3, 0.6, 1]) {
        const { ctx, calls } = createMockContext();
        drawArena(ctx, 800, 450, replay.grid, buildScene(replay, i, progress));
        assert.ok(
          calls.filter((c) => c.fn === 'arc').length >= replay.bots.length
        );
      }
    }
  });
});
