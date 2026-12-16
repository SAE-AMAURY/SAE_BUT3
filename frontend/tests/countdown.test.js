import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_LEVEL,
  alertLevel,
  createCountdownClock,
  formatClock,
  phaseLabel,
} from '../src/utils/countdown.js';

/** Tick conforme au contrat timer:tick (v1-contracts.md §1.3). */
const tick = (remainingSeconds, extra = {}) => ({
  matchId: 7,
  roundNumber: 1,
  phase: 'CODING',
  remainingSeconds,
  totalSeconds: 120,
  serverTime: '2026-12-16T10:00:00.000Z',
  ...extra,
});

describe('Issue #50 - Front : minuteur dynamique', () => {
  describe('formatClock - format MM:SS', () => {
    it('affiche minutes et secondes sur deux chiffres', () => {
      assert.equal(formatClock(0), '00:00');
      assert.equal(formatClock(5), '00:05');
      assert.equal(formatClock(65), '01:05');
      assert.equal(formatClock(300), '05:00');
    });

    it('arrondit à la seconde supérieure (00:01 jusqu à la dernière milliseconde)', () => {
      assert.equal(formatClock(59.2), '01:00');
      assert.equal(formatClock(0.01), '00:01');
    });

    it('ne descend jamais sous zéro et tolère une valeur absente', () => {
      assert.equal(formatClock(-3), '00:00');
      assert.equal(formatClock(Number.NaN), '--:--');
      assert.equal(formatClock(null), '--:--');
    });
  });

  describe('phaseLabel - libellé de phase', () => {
    it('nomme chaque phase du contrat', () => {
      assert.equal(phaseLabel('CODING', 1), 'Manche 1');
      assert.equal(phaseLabel('ADAPTATION', 2), 'Adaptation · Manche 2');
      assert.equal(phaseLabel('INTERMISSION', 2), 'Intermède');
    });

    it('reste lisible pour une phase inconnue', () => {
      assert.equal(phaseLabel('AUTRE', 1), 'Phase en cours');
    });
  });

  describe('alertLevel - seuils visuels', () => {
    it('reste normal à partir de 30 secondes', () => {
      assert.equal(alertLevel(120), ALERT_LEVEL.NORMAL);
      assert.equal(alertLevel(30), ALERT_LEVEL.NORMAL);
    });

    it('passe en alerte (ambre) sous 30 secondes', () => {
      assert.equal(alertLevel(29), ALERT_LEVEL.WARNING);
      assert.equal(alertLevel(10), ALERT_LEVEL.WARNING);
    });

    it('passe en critique (rouge pulsant) sous 10 secondes', () => {
      assert.equal(alertLevel(9), ALERT_LEVEL.CRITICAL);
      assert.equal(alertLevel(0), ALERT_LEVEL.CRITICAL);
    });
  });

  describe('createCountdownClock - synchronisation sur timer:tick', () => {
    it('n affiche rien avant le premier tick', () => {
      assert.equal(createCountdownClock().snapshot(0), null);
    });

    it('reprend exactement le temps envoyé par le serveur', () => {
      const clock = createCountdownClock();
      clock.applyTick(tick(120), 1000);
      const view = clock.snapshot(1000);

      assert.equal(view.display, '02:00');
      assert.equal(view.label, 'Manche 1');
      assert.equal(view.progress, 1);
      assert.equal(view.level, ALERT_LEVEL.NORMAL);
    });

    it('interpole localement entre deux ticks', () => {
      const clock = createCountdownClock();
      clock.applyTick(tick(120), 1000);

      assert.equal(clock.snapshot(1500).remainingMs, 119500);
      assert.equal(clock.snapshot(1500).display, '02:00');
      assert.equal(clock.snapshot(2001).display, '01:59');
      assert.equal(clock.snapshot(61000).progress, 0.5);
    });

    it('reste fidèle au temps réel après un onglet en arrière-plan', () => {
      const clock = createCountdownClock();
      clock.applyTick(tick(120), 1000);
      // Aucun rafraîchissement pendant 90 s (onglet caché) : pas de retard.
      const view = clock.snapshot(91000);
      assert.equal(view.display, '00:30');
      assert.equal(view.level, ALERT_LEVEL.NORMAL);
      assert.equal(clock.snapshot(92000).level, ALERT_LEVEL.WARNING);
    });

    it('se recale sur le serveur à chaque tick', () => {
      const clock = createCountdownClock();
      clock.applyTick(tick(120), 1000);
      // Le serveur annonce 100 s alors que l'interpolation en prévoyait 115.
      clock.applyTick(tick(100), 6000);
      assert.equal(clock.snapshot(6000).display, '01:40');
    });

    it('reste borné entre 0 et la durée de la phase', () => {
      const clock = createCountdownClock();
      clock.applyTick(tick(10), 0);
      const late = clock.snapshot(999999);
      assert.equal(late.remainingMs, 0);
      assert.equal(late.display, '00:00');
      assert.equal(late.progress, 0);
      assert.equal(late.level, ALERT_LEVEL.CRITICAL);
      assert.equal(clock.snapshot(-5000).progress, 10 / 120);
    });

    it('bascule sur la nouvelle phase et sa durée', () => {
      const clock = createCountdownClock();
      clock.applyTick(tick(0), 0);
      clock.applyTick(
        tick(15, { phase: 'INTERMISSION', totalSeconds: 15 }),
        1000
      );
      const view = clock.snapshot(1000);
      assert.equal(view.label, 'Intermède');
      assert.equal(view.display, '00:15');
      assert.equal(view.progress, 1);
    });

    it('ignore les ticks d un autre match ou mal formés', () => {
      const clock = createCountdownClock({ matchId: 7 });
      assert.equal(clock.applyTick(tick(50, { matchId: 8 }), 0), false);
      assert.equal(clock.applyTick({ remainingSeconds: 'x' }, 0), false);
      assert.equal(clock.applyTick(null, 0), false);
      assert.equal(clock.snapshot(0), null);
      assert.equal(clock.applyTick(tick(50), 0), true);
    });

    it('se réinitialise (fin de phase côté serveur, changement de match)', () => {
      const clock = createCountdownClock();
      clock.applyTick(tick(50), 0);
      clock.reset();
      assert.equal(clock.snapshot(0), null);
    });
  });
});
