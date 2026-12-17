import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  canRestorePreviousCode,
  createLiveMatch,
  describeLiveMatch,
} from '../src/utils/liveMatch.js';

const ME = 1;
const MATCH_ID = 42;
const ROUND_1_CODE = 'def on_tick(game):\n    game.attack(game.nearest_enemy())\n';
const FALLBACK_DRAFT = 'def on_tick(game):\n    game.wait()\n';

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

describe('Issue #54 - Front : réinjection du code dans l éditeur', () => {
  let live;

  beforeEach(() => {
    live = createLiveMatch({
      matchId: MATCH_ID,
      selfId: ME,
      emit: () => true,
    });
    live.handleState(matchState());
  });

  /** Fin de la manche 1 puis début de l'adaptation (manche 2). */
  function startAdaptation(lastCode, round = 2) {
    live.handleState(matchState({ locked: true, lastCode }));
    live.handleIntermission({
      matchId: MATCH_ID,
      nextRoundNumber: round,
      scores: { p1: 1, p2: 0 },
      remainingSeconds: 15,
    });
    live.handleState(
      matchState({ currentRound: round, scores: { p1: 1, p2: 0 }, lastCode })
    );
  }

  describe('code à réinjecter', () => {
    it('rien en manche 1 : le brouillon ou le modèle reste affiché', () => {
      assert.equal(live.getState().codeInjection, null);
      assert.equal(live.getState().previousRoundCode, null);
    });

    it('au début de l adaptation, le script soumis à la manche précédente', () => {
      startAdaptation(ROUND_1_CODE);
      const state = live.getState();
      assert.deepEqual(state.codeInjection, { round: 2, code: ROUND_1_CODE });
      assert.equal(state.previousRoundCode, ROUND_1_CODE);
    });

    it('après un timeout, le brouillon retenu par le serveur', () => {
      // Le serveur a soumis le dernier brouillon en base à la place du joueur.
      startAdaptation(FALLBACK_DRAFT);
      assert.equal(live.getState().codeInjection.code, FALLBACK_DRAFT);
    });

    it('vaut aussi pour la manche 3', () => {
      startAdaptation(ROUND_1_CODE);
      const round2Code = `${ROUND_1_CODE}# adapté\n`;
      live.handleState(
        matchState({ currentRound: 2, locked: true, lastCode: round2Code })
      );
      live.handleState(matchState({ currentRound: 3, lastCode: round2Code }));
      assert.deepEqual(live.getState().codeInjection, {
        round: 3,
        code: round2Code,
      });
      assert.equal(live.getState().previousRoundCode, round2Code);
    });

    it('une seule injection par manche (une reconnexion ne réécrase pas la frappe)', () => {
      startAdaptation(ROUND_1_CODE);
      const first = live.getState().codeInjection;
      live.handleState(matchState({ currentRound: 2, lastCode: ROUND_1_CODE }));
      assert.equal(live.getState().codeInjection, first);
    });

    it('aucune injection si le serveur n a pas de code', () => {
      startAdaptation(null);
      assert.equal(live.getState().codeInjection, null);
    });
  });

  describe('édition et bouton Prêt réactivés', () => {
    it('le joueur peut modifier et soumettre aussitôt', () => {
      startAdaptation(ROUND_1_CODE);
      const view = describeLiveMatch(live.getState());
      assert.equal(view.editorReadOnly, false);
      assert.equal(view.canSubmit, true);
      assert.equal(live.getState().locked, false);
    });

    it('le script adapté part pour la manche 2', () => {
      const sent = [];
      const tracked = createLiveMatch({
        matchId: MATCH_ID,
        selfId: ME,
        emit: (event, payload) => sent.push([event, payload]) > 0,
      });
      tracked.handleState(matchState({ locked: true, lastCode: ROUND_1_CODE }));
      tracked.handleState(matchState({ currentRound: 2, lastCode: ROUND_1_CODE }));
      assert.equal(tracked.submit(`${ROUND_1_CODE}# v2\n`), true);
      assert.equal(sent.at(-1)[1].roundNumber, 2);
    });
  });

  describe('canRestorePreviousCode - bouton « Rétablir »', () => {
    it('inactif en manche 1 (pas de code précédent)', () => {
      assert.equal(canRestorePreviousCode(live.getState(), 'autre'), false);
    });

    it('inactif tant que l éditeur contient déjà le code précédent', () => {
      startAdaptation(ROUND_1_CODE);
      assert.equal(
        canRestorePreviousCode(live.getState(), ROUND_1_CODE),
        false
      );
    });

    it('actif dès que le joueur a modifié le script', () => {
      startAdaptation(ROUND_1_CODE);
      assert.equal(
        canRestorePreviousCode(live.getState(), `${ROUND_1_CODE}# test\n`),
        true
      );
    });

    it('inactif une fois le script validé (éditeur verrouillé)', () => {
      startAdaptation(ROUND_1_CODE);
      live.handleLocked({
        matchId: MATCH_ID,
        roundNumber: 2,
        playerId: ME,
        allLocked: false,
      });
      assert.equal(canRestorePreviousCode(live.getState(), 'autre'), false);
    });
  });
});
