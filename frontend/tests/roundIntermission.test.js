import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createLiveMatch, describeIntermission } from '../src/utils/liveMatch.js';

const ME = 1;
const OPPONENT = 2;
const MATCH_ID = 42;

const matchState = (extra = {}) => ({
  matchId: MATCH_ID,
  status: 'CODING',
  currentRound: 1,
  scores: { p1: 0, p2: 0 },
  phaseEndsAt: null,
  locked: false,
  opponentLocked: false,
  lastCode: null,
  ...extra,
});

const roundResult = (winnerId, scores, extra = {}) => ({
  matchId: MATCH_ID,
  roundNumber: 1,
  winnerId,
  finishReason: 'ELIMINATION',
  scores,
  replayLog: { frames: [] },
  ...extra,
});

const intermission = (nextRoundNumber, scores) => ({
  matchId: MATCH_ID,
  nextRoundNumber,
  scores,
  remainingSeconds: 15,
});

describe('Issue #53 - Front : écran intermède de manche', () => {
  let live;

  beforeEach(() => {
    live = createLiveMatch({
      matchId: MATCH_ID,
      selfId: ME,
      emit: () => true,
    });
    live.handleState(matchState());
  });

  describe('apparition et disparition', () => {
    it('rien à afficher pendant la phase de code', () => {
      assert.equal(describeIntermission(live.getState()), null);
    });

    it('apparaît dès round:result, avant même round:intermission', () => {
      live.handleSimulating({ matchId: MATCH_ID, roundNumber: 1 });
      live.handleResult(roundResult(ME, { p1: 1, p2: 0 }));
      const view = describeIntermission(live.getState());
      assert.ok(view);
      assert.equal(view.roundNumber, 1);
      assert.equal(view.nextRound, 2);
    });

    it('reste affiché pendant l intermède', () => {
      live.handleResult(roundResult(ME, { p1: 1, p2: 0 }));
      live.handleIntermission(intermission(2, { p1: 1, p2: 0 }));
      assert.equal(describeIntermission(live.getState()).nextRound, 2);
    });

    it('disparaît au début de la manche suivante (adaptation, sans rechargement)', () => {
      live.handleResult(roundResult(ME, { p1: 1, p2: 0 }));
      live.handleIntermission(intermission(2, { p1: 1, p2: 0 }));
      live.handleState(matchState({ currentRound: 2, scores: { p1: 1, p2: 0 } }));
      assert.equal(describeIntermission(live.getState()), null);
    });

    it('pas d intermède après la manche décisive : l écran de fin prend le relais', () => {
      live.handleResult(roundResult(ME, { p1: 1, p2: 0 }));
      live.handleState(matchState({ currentRound: 2, scores: { p1: 1, p2: 0 } }));
      live.handleResult(
        roundResult(ME, { p1: 2, p2: 0 }, { roundNumber: 2 })
      );
      assert.equal(describeIntermission(live.getState()), null);
    });

    it('pas d intermède après la manche 3, même sur une égalité', () => {
      live.handleState(matchState({ currentRound: 3, scores: { p1: 1, p2: 1 } }));
      live.handleResult(
        roundResult(null, { p1: 1, p2: 1 }, {
          roundNumber: 3,
          finishReason: 'DOUBLE_KO',
        })
      );
      assert.equal(describeIntermission(live.getState()), null);
    });

    it('rien une fois le match terminé', () => {
      live.handleResult(roundResult(ME, { p1: 1, p2: 0 }));
      live.handleEnd({
        matchId: MATCH_ID,
        winnerId: OPPONENT,
        reason: 'FORFEIT',
        scores: { p1: 1, p2: 0 },
        elo: {
          p1: { before: 1000, after: 990, delta: -10 },
          p2: { before: 1000, after: 1010, delta: 10 },
        },
        missionsUpdated: [],
        unlockedClasses: [],
      });
      assert.equal(describeIntermission(live.getState()), null);
    });
  });

  describe('vainqueur de la manche', () => {
    it('manche gagnée', () => {
      live.handleResult(roundResult(ME, { p1: 1, p2: 0 }));
      const view = describeIntermission(live.getState());
      assert.equal(view.outcome, 'won');
      assert.match(view.title, /manche 1 gagnée/i);
    });

    it('manche perdue', () => {
      live.handleResult(roundResult(OPPONENT, { p1: 1, p2: 0 }));
      const view = describeIntermission(live.getState());
      assert.equal(view.outcome, 'lost');
      assert.match(view.title, /manche 1 perdue/i);
    });

    it('manche nulle', () => {
      live.handleResult(
        roundResult(null, { p1: 0, p2: 0 }, { finishReason: 'DOUBLE_KO' })
      );
      const view = describeIntermission(live.getState());
      assert.equal(view.outcome, 'draw');
      assert.match(view.title, /manche 1 nulle/i);
    });
  });

  describe('raison de fin du round', () => {
    const reasonFor = (winnerId, finishReason) => {
      live.handleResult(
        roundResult(
          winnerId,
          winnerId === null ? { p1: 0, p2: 0 } : { p1: 1, p2: 0 },
          { finishReason }
        )
      );
      return describeIntermission(live.getState()).reasonLabel;
    };

    it('ELIMINATION, du point de vue du joueur', () => {
      assert.match(reasonFor(ME, 'ELIMINATION'), /adverse.*éliminé/i);
    });

    it('ELIMINATION subie', () => {
      assert.match(reasonFor(OPPONENT, 'ELIMINATION'), /votre bot.*éliminé/i);
    });

    it('DOUBLE_KO', () => {
      assert.match(reasonFor(null, 'DOUBLE_KO'), /double k\.?o/i);
    });

    it('MAX_ROUNDS_REACHED gagné aux PV', () => {
      assert.match(reasonFor(ME, 'MAX_ROUNDS_REACHED'), /vous.*plus de PV/i);
    });

    it('MAX_ROUNDS_REACHED perdu aux PV', () => {
      assert.match(
        reasonFor(OPPONENT, 'MAX_ROUNDS_REACHED'),
        /adversaire.*plus de PV/i
      );
    });

    it('MAX_ROUNDS_REACHED à égalité de PV', () => {
      assert.match(reasonFor(null, 'MAX_ROUNDS_REACHED'), /égalité/i);
    });

    it('FORFEIT', () => {
      assert.match(reasonFor(ME, 'FORFEIT'), /forfait/i);
    });

    it('raison inconnue : libellé générique', () => {
      assert.equal(reasonFor(ME, 'AUTRE'), 'Manche terminée');
    });
  });

  describe('score global et enjeu', () => {
    it('score vu du joueur (côté déduit de la manche gagnée)', () => {
      live.handleResult(roundResult(ME, { p1: 0, p2: 1 }));
      const view = describeIntermission(live.getState());
      assert.equal(view.myScore, 1);
      assert.equal(view.opponentScore, 0);
    });

    it('balle de match pour le joueur qui mène', () => {
      live.handleResult(roundResult(ME, { p1: 1, p2: 0 }));
      assert.match(describeIntermission(live.getState()).stakes, /vous/i);
    });

    it('balle de match pour l adversaire', () => {
      live.handleResult(roundResult(OPPONENT, { p1: 1, p2: 0 }));
      assert.match(
        describeIntermission(live.getState()).stakes,
        /adversaire/i
      );
    });

    it('manche décisive à 1 – 1', () => {
      live.handleResult(roundResult(ME, { p1: 1, p2: 0 }));
      live.handleState(matchState({ currentRound: 2, scores: { p1: 1, p2: 0 } }));
      live.handleResult(
        roundResult(OPPONENT, { p1: 1, p2: 1 }, { roundNumber: 2 })
      );
      assert.match(describeIntermission(live.getState()).stakes, /décisive/i);
    });

    it('aucun enjeu particulier à 0 – 0', () => {
      live.handleResult(
        roundResult(null, { p1: 0, p2: 0 }, { finishReason: 'DOUBLE_KO' })
      );
      assert.equal(describeIntermission(live.getState()).stakes, null);
    });
  });

  describe('replay du round', () => {
    it('signale le replay disponible', () => {
      live.handleResult(roundResult(ME, { p1: 1, p2: 0 }));
      assert.equal(describeIntermission(live.getState()).hasReplay, true);
    });

    it('sans replay, pas de bouton', () => {
      live.handleResult(roundResult(ME, { p1: 1, p2: 0 }, { replayLog: null }));
      assert.equal(describeIntermission(live.getState()).hasReplay, false);
    });
  });
});
