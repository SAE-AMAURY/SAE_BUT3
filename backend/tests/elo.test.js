import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_K_FACTOR,
  MIN_ELO,
  DEFAULT_INITIAL_ELO,
  MATCH_SCORES,
  calculateExpectedScore,
  calculatePlayerElo,
  calculateMatchElo,
  formatMatchEloForEvent,
} from '../services/eloService.js';

describe('Sprint 10 - Issue #55 : Algorithme pur de calcul ELO', () => {
  describe('Constantes et calculateExpectedScore', () => {
    it('expose les constantes normatives de v1-contracts.md §3.4', () => {
      assert.equal(DEFAULT_K_FACTOR, 32);
      assert.equal(MIN_ELO, 100);
      assert.equal(DEFAULT_INITIAL_ELO, 1000);
      assert.deepEqual(MATCH_SCORES, { WIN: 1, DRAW: 0.5, LOSS: 0 });
    });

    it('calcule l’espérance mathématique symétrique et rejette les entrées non finies', () => {
      assert.equal(calculateExpectedScore(1000, 1000), 0.5);

      const eUnderdog = calculateExpectedScore(800, 1200);
      const eFavorite = calculateExpectedScore(1200, 800);
      assert.ok(Math.abs(eUnderdog - 1 / 11) < 1e-12);
      assert.ok(Math.abs(eFavorite - 10 / 11) < 1e-12);
      assert.ok(Math.abs(eUnderdog + eFavorite - 1) < 1e-12);

      assert.throws(() => calculateExpectedScore(NaN, 1000), /ELO/i);
      assert.throws(() => calculateExpectedScore(1000, Infinity), /ELO/i);
    });
  });

  describe('calculatePlayerElo & calculateMatchElo', () => {
    it('calcule correctement un duel équilibré (victoire, défaite, égalité)', () => {
      const win = calculateMatchElo({
        player1Id: 10,
        player2Id: 20,
        p1Rating: 1000,
        p2Rating: 1000,
        winnerId: 10,
      });
      assert.equal(win.p1.before, 1000);
      assert.equal(win.p1.after, 1016);
      assert.equal(win.p1.delta, 16);
      assert.equal(win.p2.before, 1000);
      assert.equal(win.p2.after, 984);
      assert.equal(win.p2.delta, -16);

      const draw = calculateMatchElo({
        player1Id: 10,
        player2Id: 20,
        p1Rating: 1000,
        p2Rating: 1000,
        winnerId: null,
      });
      assert.equal(draw.p1.after, 1000);
      assert.equal(draw.p1.delta, 0);
      assert.equal(draw.p2.after, 1000);
      assert.equal(draw.p2.delta, 0);
    });

    it('gère les écarts asymétriques (upset, victoire attendue, égalité asymétrique)', () => {
      // Surprise : underdog 800 bat favori 1200 -> E_A = 1/11 -> 32*(1 - 1/11) = 29.09 -> +29 / -29
      const upset = calculateMatchElo({
        p1Rating: 800,
        p2Rating: 1200,
        outcome: 'p1',
      });
      assert.equal(upset.p1.after, 829);
      assert.equal(upset.p1.delta, 29);
      assert.equal(upset.p2.after, 1171);
      assert.equal(upset.p2.delta, -29);

      // Victoire attendue : favori 1200 bat underdog 800 -> +3 / -3
      const expected = calculateMatchElo({
        p1Rating: 1200,
        p2Rating: 800,
        outcome: 'p1',
      });
      assert.equal(expected.p1.after, 1203);
      assert.equal(expected.p1.delta, 3);
      assert.equal(expected.p2.after, 797);
      assert.equal(expected.p2.delta, -3);

      // Égalité asymétrique (800 vs 1200) -> +13 / -13
      const asymDraw = calculateMatchElo({
        p1Rating: 800,
        p2Rating: 1200,
        outcome: 'draw',
      });
      assert.equal(asymDraw.p1.after, 813);
      assert.equal(asymDraw.p1.delta, 13);
      assert.equal(asymDraw.p2.after, 1187);
      assert.equal(asymDraw.p2.delta, -13);
    });

    it('applique strictement le plancher MIN_ELO = 100 et valide les entrées', () => {
      const floored = calculatePlayerElo({
        rating: 105,
        opponentRating: 105,
        actualScore: MATCH_SCORES.LOSS,
      });
      assert.equal(floored.before, 105);
      assert.equal(floored.after, 100);
      assert.equal(floored.delta, -5);

      const atFloor = calculatePlayerElo({
        rating: 100,
        opponentRating: 100,
        actualScore: MATCH_SCORES.LOSS,
      });
      assert.equal(atFloor.after, 100);
      assert.equal(atFloor.delta, 0);

      assert.throws(
        () =>
          calculatePlayerElo({
            rating: 1000,
            opponentRating: 1000,
            actualScore: 0.7,
          }),
        /score/i
      );
      assert.throws(
        () =>
          calculatePlayerElo({
            rating: 1000,
            opponentRating: 1000,
            actualScore: 1,
            kFactor: 0,
          }),
        /kFactor/i
      );
      assert.throws(
        () =>
          calculateMatchElo({
            player1Id: 10,
            player2Id: 20,
            p1Rating: 1000,
            p2Rating: 1000,
            winnerId: 999,
          }),
        /winnerId/i
      );
    });
  });

  describe('formatMatchEloForEvent', () => {
    it('formate l’objet elo attendu par l’événement match:end', () => {
      const eloResult = calculateMatchElo({
        player1Id: 1,
        player2Id: 2,
        p1Rating: 1000,
        p2Rating: 1000,
        winnerId: 2,
      });

      assert.deepEqual(formatMatchEloForEvent(eloResult), {
        p1: { before: 1000, after: 984, delta: -16 },
        p2: { before: 1000, after: 1016, delta: 16 },
      });
    });
  });
});
