import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { simulateMatch } from '../../backend/services/engine/index.js';
import { parseMatchLog } from '../src/utils/matchReplay.js';
import { buildScene } from '../src/utils/replayScene.js';

/**
 * Contrat entre le moteur backend (MatchLogger) et le lecteur front :
 * le JSON réellement produit par le moteur doit pouvoir être rejoué.
 */
describe('Contrat moteur (MatchLogger) <-> lecteur de replay front', () => {
  it('rejoue un match réellement simulé par le moteur', () => {
    const { log } = simulateMatch({
      bot1: { id: 'b1', name: 'Alpha', class: 'Guerrier' },
      bot2: { id: 'b2', name: 'Omega', class: 'Tank' },
      gridOptions: { width: 6, height: 3 },
      matchId: 'contract',
      maxRounds: 3,
      // Uniquement des actions valides : le moteur rejoue en boucle une action refusée.
      decisionFn1: ({ self, opponent }) =>
        self.ap > 0 && self.position.x + 1 < opponent.position.x
          ? { type: 'MOVE', direction: 'RIGHT' }
          : { type: 'PASS' },
      decisionFn2: () => ({ type: 'PASS' }),
    });

    const replay = parseMatchLog(JSON.stringify(log));
    const totalActions = log.rounds.reduce((n, r) => n + r.turns.length, 0);

    assert.equal(replay.frames.length, totalActions + 1);
    assert.deepEqual(replay.grid, { width: 6, height: 3, obstacles: [] });

    const last = replay.frames.at(-1);
    for (const finalBot of log.result.finalBots) {
      const state = last.bots.find((b) => b.id === finalBot.id);
      assert.equal(state.hp, finalBot.hp);
      assert.deepEqual(state.position, finalBot.position);
    }

    for (let i = 0; i < replay.frames.length; i += 1) {
      assert.doesNotThrow(() => buildScene(replay, i, 0.5));
    }
  });

  it('le replay de démo embarqué dans le front est valide et terminé', () => {
    const demo = readFileSync(
      new URL('../src/assets/replays/demo-match.json', import.meta.url),
      'utf8'
    );
    const replay = parseMatchLog(demo);

    assert.ok(replay.frames.length > 10);
    assert.ok(replay.result);
  });
});
