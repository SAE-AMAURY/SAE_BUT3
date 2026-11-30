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
