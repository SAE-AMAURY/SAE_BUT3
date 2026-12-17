import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMatchLog } from '../src/utils/matchReplay.js';
import { buildScene } from '../src/utils/replayScene.js';
import {
  DANGER_COLOR,
  SAFE_ZONE_COLOR,
  SHIELD_COLOR,
  SNIPE_COLOR,
  drawArena,
} from '../src/utils/arenaRenderer.js';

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

describe('Issue #59 - Front : rendu de la mort subite et des compétences', () => {
  const sd = parseMatchLog(
    readFileSync(
      new URL('./fixtures/sudden-death-log.json', import.meta.url),
      'utf8'
    )
  );

  /** Faux contexte qui note aussi la couleur et l'opacité de chaque appel. */
  function createStyledContext() {
    const calls = [];
    const state = { fillStyle: null, strokeStyle: null, globalAlpha: 1 };
    const ctx = new Proxy(state, {
      get(target, prop) {
        if (prop in target) return target[prop];
        return (...args) =>
          calls.push({
            fn: prop,
            args,
            fillStyle: target.fillStyle,
            strokeStyle: target.strokeStyle,
            globalAlpha: target.globalAlpha,
          });
      },
      set(target, prop, value) {
        target[prop] = value;
        return true;
      },
    });
    return { ctx, calls };
  }

  const draw = (index, progress) => {
    const { ctx, calls } = createStyledContext();
    drawArena(ctx, 800, 450, sd.grid, buildScene(sd, index, progress));
    return calls;
  };
  const dangerFills = (calls) =>
    calls.filter((c) => c.fn === 'fillRect' && c.fillStyle === DANGER_COLOR);

  it('aucun voile de danger avant la mort subite', () => {
    assert.equal(dangerFills(draw(2, 1)).length, 0);
  });

  it('voile rouge sur chaque case hors zone sûre', () => {
    const calls = draw(4, 1);
    assert.equal(dangerFills(calls).length, 14);
    // Grille 5 x 4 dans 800 x 450 : cases de 112,5 px, décalage de 118,75 px.
    const corner = dangerFills(calls).find(
      (c) => c.args[0] === 118.75 && c.args[1] === 0
    );
    assert.ok(corner, 'la case (0, 0) est voilée');
  });

  it('le voile reste à chaque frame de mort subite', () => {
    for (const index of [3, 5, 6]) {
      assert.equal(dangerFills(draw(index, 1)).length, 14);
    }
  });

  it('hachure les cases dangereuses et encadre la zone sûre', () => {
    const calls = draw(4, 1);
    assert.ok(
      calls.some((c) => c.fn === 'stroke' && c.strokeStyle === DANGER_COLOR)
    );
    assert.ok(
      calls.some(
        (c) => c.fn === 'strokeRect' && c.strokeStyle === SAFE_ZONE_COLOR
      )
    );
  });

  it('les obstacles détruits ne sont plus dessinés', () => {
    const before = draw(2, 1).filter((c) => c.fn === 'clip').length;
    const after = draw(4, 1).filter((c) => c.fn === 'clip').length;
    assert.equal(before, 2);
    assert.equal(after, 0);
  });

  it('dessine un halo de bouclier autour du bot protégé', () => {
    const shielded = draw(1, 1).filter(
      (c) => c.fn === 'arc' && c.strokeStyle === SHIELD_COLOR
    );
    assert.ok(shielded.length >= 1);
    const none = draw(0, 1).filter(
      (c) => c.fn === 'arc' && c.strokeStyle === SHIELD_COLOR
    );
    assert.equal(none.length, 0);
  });

  it('trace le tir du snipe jusqu à la cible', () => {
    const calls = draw(2, 0.25);
    assert.ok(
      calls.some((c) => c.fn === 'lineTo' && c.strokeStyle === SNIPE_COLOR)
    );
  });

  it('affiche la bannière de mort subite', () => {
    const calls = draw(3, 0.3);
    assert.ok(
      calls.some(
        (c) => c.fn === 'fillText' && /MORT SUBITE/.test(String(c.args[0]))
      )
    );
  });
});
