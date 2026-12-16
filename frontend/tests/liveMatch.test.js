import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_SUBMIT_SECONDS,
  MATCH_PHASE,
  MAX_CODE_LENGTH,
  createLiveMatch,
  describeLiveMatch,
  summarizeMatchEnd,
} from '../src/utils/liveMatch.js';

const ME = 1;
const OPPONENT = 2;
const MATCH_ID = 42;

/** match:found reçu par le joueur 1 (v1-contracts.md §1.3). */
const found = {
  matchId: MATCH_ID,
  opponent: {
    player_id: OPPONENT,
    username: 'rival',
    elo_rank: 1040,
    class: { class_id: 2, name: 'Tank' },
  },
  yourClass: { class_id: 1, name: 'Sniper' },
  map: { width: 10, height: 6, obstacles: [] },
  bo3: { maxRounds: 3, winsRequired: 2 },
};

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

const tick = (remainingSeconds, extra = {}) => ({
  matchId: MATCH_ID,
  roundNumber: 1,
  phase: 'CODING',
  remainingSeconds,
  totalSeconds: 300,
  serverTime: '2026-12-16T10:00:00.000Z',
  ...extra,
});

const roundResult = (winnerId, scores, extra = {}) => ({
  matchId: MATCH_ID,
  roundNumber: 1,
  winnerId,
  finishReason: winnerId ? 'ELIMINATION' : 'DOUBLE_KO',
  scores,
  replayLog: { frames: [] },
  ...extra,
});

/** match:end : le joueur 1 est ici p2 (ELO de l'adversaire = p1.before). */
const matchEnd = (extra = {}) => ({
  matchId: MATCH_ID,
  winnerId: ME,
  reason: 'BO3_VICTORY',
  scores: { p1: 0, p2: 2 },
  elo: {
    p1: { before: 1040, after: 1024, delta: -16 },
    p2: { before: 1000, after: 1016, delta: 16 },
  },
  missionsUpdated: [
    {
      mission_id: 3,
      description: 'Gagner 3 matchs avec le Sniper',
      current_wins: 3,
      required_wins: 3,
      completed: true,
    },
  ],
  unlockedClasses: [{ class_id: 4, name: 'Assassin' }],
  ...extra,
});

function fakeTransport() {
  const sent = [];
  return {
    sent,
    connected: true,
    emit(event, payload) {
      if (!this.connected) return false;
      sent.push([event, payload]);
      return true;
    },
  };
}

describe('Issue #101 - Front : interface de match live', () => {
  let transport;
  let live;

  beforeEach(() => {
    transport = fakeTransport();
    live = createLiveMatch({
      matchId: MATCH_ID,
      selfId: ME,
      found,
      emit: (event, payload) => transport.emit(event, payload),
    });
  });

  describe('état initial', () => {
    it('attend le premier match:state, adversaire connu grâce à match:found', () => {
      const state = live.getState();
      assert.equal(state.phase, MATCH_PHASE.PREPARING);
      assert.equal(state.opponent.username, 'rival');
      assert.equal(state.yourClass.name, 'Sniper');
      assert.equal(state.side, null);
    });

    it('fonctionne sans match:found (page rechargée)', () => {
      const bare = createLiveMatch({
        matchId: MATCH_ID,
        selfId: ME,
        emit: () => true,
      });
      assert.equal(bare.getState().opponent, null);
      assert.equal(bare.getState().phase, MATCH_PHASE.PREPARING);
    });

    it('reprend le côté s il est fourni par le serveur (évolution future)', () => {
      const withSide = createLiveMatch({
        matchId: MATCH_ID,
        selfId: ME,
        found: { ...found, side: 'p2' },
        emit: () => true,
      });
      assert.equal(withSide.getState().side, 'p2');
    });
  });

  describe('match:state', () => {
    it('passe en phase de code', () => {
      live.handleState(matchState());
      const state = live.getState();
      assert.equal(state.phase, MATCH_PHASE.CODING);
      assert.equal(state.round, 1);
    });

    it('ignore un snapshot d un autre match', () => {
      live.handleState(matchState({ matchId: 99 }));
      assert.equal(live.getState().phase, MATCH_PHASE.PREPARING);
    });

    it('restaure le verrouillage après une reconnexion', () => {
      live.handleState(
        matchState({ locked: true, opponentLocked: true, lastCode: 'x' })
      );
      const state = live.getState();
      assert.equal(state.locked, true);
      assert.equal(state.opponentLocked, true);
      assert.equal(state.lastCode, 'x');
    });

    it('déverrouille au début de la manche suivante', () => {
      live.handleState(matchState({ locked: true, opponentLocked: true }));
      live.handleState(matchState({ currentRound: 2 }));
      const state = live.getState();
      assert.equal(state.round, 2);
      assert.equal(state.locked, false);
      assert.equal(state.opponentLocked, false);
    });

    it('termine sur un statut CANCELLED', () => {
      live.handleState(matchState({ status: 'CANCELLED' }));
      assert.equal(live.getState().phase, MATCH_PHASE.CANCELLED);
    });
  });

  describe('Valider / Prêt (round:submit_code)', () => {
    beforeEach(() => live.handleState(matchState()));

    it('émet le code de la manche en cours', () => {
      assert.equal(live.submit('def on_tick(game):\n    game.wait()\n'), true);
      assert.deepEqual(transport.sent, [
        [
          'round:submit_code',
          {
            matchId: MATCH_ID,
            roundNumber: 1,
            code_content: 'def on_tick(game):\n    game.wait()\n',
          },
        ],
      ]);
      assert.equal(live.getState().submitting, true);
    });

    it('refuse un script vide sans rien envoyer', () => {
      assert.equal(live.submit('   \n'), false);
      assert.deepEqual(transport.sent, []);
      assert.match(live.getState().error, /vide/i);
    });

    it('refuse un script trop long', () => {
      assert.equal(live.submit('x'.repeat(MAX_CODE_LENGTH + 1)), false);
      assert.match(live.getState().error, /limite/i);
    });

    it('signale un serveur injoignable', () => {
      transport.connected = false;
      assert.equal(live.submit('code'), false);
      assert.equal(live.getState().submitting, false);
      assert.match(live.getState().error, /serveur/i);
    });

    it('ne soumet qu une fois', () => {
      live.submit('code');
      assert.equal(live.submit('code'), false);
      assert.equal(transport.sent.length, 1);
    });

    it('ne soumet pas hors phase de code', () => {
      live.handleSimulating({ matchId: MATCH_ID, roundNumber: 1 });
      assert.equal(live.submit('code'), false);
      assert.deepEqual(transport.sent, []);
    });

    it('verrouille à la confirmation round:locked du joueur', () => {
      live.submit('code');
      live.handleLocked({
        matchId: MATCH_ID,
        roundNumber: 1,
        playerId: ME,
        allLocked: false,
      });
      const state = live.getState();
      assert.equal(state.locked, true);
      assert.equal(state.submitting, false);
      assert.equal(state.opponentLocked, false);
    });

    it('note le verrouillage de l adversaire', () => {
      live.handleLocked({
        matchId: MATCH_ID,
        roundNumber: 1,
        playerId: OPPONENT,
        allLocked: false,
      });
      assert.equal(live.getState().opponentLocked, true);
      assert.equal(live.getState().locked, false);
    });

    it('ignore un round:locked d une autre manche', () => {
      live.handleLocked({
        matchId: MATCH_ID,
        roundNumber: 2,
        playerId: ME,
        allLocked: false,
      });
      assert.equal(live.getState().locked, false);
    });

    it('INVALID_CODE rend la main au joueur avec le message', () => {
      live.submit('code');
      live.handleServerError({
        code: 'INVALID_CODE',
        message: 'Le contenu du script est invalide ou vide.',
      });
      const state = live.getState();
      assert.equal(state.submitting, false);
      assert.equal(state.locked, false);
      assert.match(state.error, /invalide/);
    });

    it('ROUND_LOCKED verrouille l éditeur (déjà soumis ou temps écoulé)', () => {
      live.submit('code');
      live.handleServerError({ code: 'ROUND_LOCKED', message: '…' });
      assert.equal(live.getState().locked, true);
      assert.equal(live.getState().submitting, false);
    });

    it('efface l erreur à la soumission suivante', () => {
      live.submit('');
      live.submit('code');
      assert.equal(live.getState().error, null);
    });
  });

  describe('timer:tick et soumission automatique', () => {
    beforeEach(() => live.handleState(matchState()));

    it(`demande l envoi du script à ${AUTO_SUBMIT_SECONDS} s de la fin`, () => {
      assert.equal(live.handleTick(tick(AUTO_SUBMIT_SECONDS + 1)), false);
      assert.equal(live.handleTick(tick(AUTO_SUBMIT_SECONDS)), true);
    });

    it('ne le demande qu une fois par manche', () => {
      live.handleTick(tick(AUTO_SUBMIT_SECONDS));
      assert.equal(live.handleTick(tick(1)), false);
    });

    it('pas si le joueur a déjà validé', () => {
      live.handleLocked({
        matchId: MATCH_ID,
        roundNumber: 1,
        playerId: ME,
        allLocked: false,
      });
      assert.equal(live.handleTick(tick(2)), false);
    });

    it('verrouille l éditeur quand le temps est écoulé', () => {
      live.handleTick(tick(0));
      assert.equal(live.getState().timeUp, true);
      assert.equal(describeLiveMatch(live.getState()).editorReadOnly, true);
    });

    it('ignore les ticks d intermède et des autres matchs', () => {
      assert.equal(live.handleTick(tick(1, { phase: 'INTERMISSION' })), false);
      assert.equal(live.handleTick(tick(1, { matchId: 99 })), false);
      assert.equal(live.getState().timeUp, false);
    });

    it('vaut aussi pour la phase d adaptation des manches 2 et 3', () => {
      live.handleState(matchState({ currentRound: 2 }));
      assert.equal(
        live.handleTick(tick(2, { phase: 'ADAPTATION', roundNumber: 2 })),
        true
      );
    });

    it('repart à zéro à la manche suivante', () => {
      live.handleTick(tick(0));
      live.handleState(matchState({ currentRound: 2 }));
      assert.equal(live.getState().timeUp, false);
      assert.equal(
        live.handleTick(tick(2, { phase: 'ADAPTATION', roundNumber: 2 })),
        true
      );
    });
  });

  describe('simulation, résultat de manche et intermède', () => {
    beforeEach(() => live.handleState(matchState()));

    it('round:simulating passe en simulation', () => {
      live.handleSimulating({ matchId: MATCH_ID, roundNumber: 1 });
      assert.equal(live.getState().phase, MATCH_PHASE.SIMULATING);
    });

    it('round:result mémorise le résultat et le replay de la manche', () => {
      live.handleResult(roundResult(ME, { p1: 0, p2: 1 }));
      const state = live.getState();
      assert.equal(state.lastRound.roundNumber, 1);
      assert.equal(state.lastRound.outcome, 'won');
      assert.deepEqual(state.lastRound.replayLog, { frames: [] });
      assert.deepEqual(state.scores, { p1: 0, p2: 1 });
    });

    it('distingue manche perdue et manche nulle', () => {
      live.handleResult(roundResult(OPPONENT, { p1: 1, p2: 0 }));
      assert.equal(live.getState().lastRound.outcome, 'lost');
      live.handleResult(
        roundResult(null, { p1: 1, p2: 0 }, { roundNumber: 2 })
      );
      assert.equal(live.getState().lastRound.outcome, 'draw');
    });

    it('round:intermission annonce la manche suivante', () => {
      live.handleIntermission({
        matchId: MATCH_ID,
        nextRoundNumber: 2,
        scores: { p1: 0, p2: 1 },
        remainingSeconds: 15,
      });
      const state = live.getState();
      assert.equal(state.phase, MATCH_PHASE.INTERMISSION);
      assert.equal(state.nextRound, 2);
    });
  });

  describe('déduction du côté p1 / p2', () => {
    beforeEach(() => live.handleState(matchState()));

    it('par la manche gagnée : mon score qui augmente est le mien', () => {
      live.handleResult(roundResult(ME, { p1: 0, p2: 1 }));
      assert.equal(live.getState().side, 'p2');
    });

    it('par la manche perdue : le score qui augmente est celui de l adversaire', () => {
      live.handleResult(roundResult(OPPONENT, { p1: 0, p2: 1 }));
      assert.equal(live.getState().side, 'p1');
    });

    it('pas de déduction sur une manche nulle', () => {
      live.handleResult(roundResult(null, { p1: 0, p2: 0 }));
      assert.equal(live.getState().side, null);
    });

    it('par l ELO de départ de l adversaire à la fin du match', () => {
      live.handleEnd(matchEnd({ winnerId: null, reason: 'MAX_ROUNDS_DRAW' }));
      assert.equal(live.getState().side, 'p2');
    });

    it('par la variation d ELO du vainqueur quand les ELO sont égaux', () => {
      live.handleEnd(
        matchEnd({
          winnerId: ME,
          reason: 'FORFEIT',
          scores: { p1: 0, p2: 0 },
          elo: {
            p1: { before: 1040, after: 1056, delta: 16 },
            p2: { before: 1040, after: 1024, delta: -16 },
          },
        })
      );
      assert.equal(live.getState().side, 'p1');
    });
  });

  describe('describeLiveMatch - bandeau et éditeur', () => {
    it('préparation : éditeur verrouillé', () => {
      const view = describeLiveMatch(live.getState());
      assert.match(view.label, /préparation/i);
      assert.equal(view.editorReadOnly, true);
      assert.equal(view.canSubmit, false);
    });

    it('code : éditeur ouvert, bouton actif', () => {
      live.handleState(matchState());
      const view = describeLiveMatch(live.getState());
      assert.match(view.label, /manche 1/i);
      assert.equal(view.editorReadOnly, false);
      assert.equal(view.canSubmit, true);
    });

    it('manches 2 et 3 : phase d adaptation', () => {
      live.handleState(matchState({ currentRound: 2 }));
      assert.match(describeLiveMatch(live.getState()).label, /adapt/i);
    });

    it('validé : en attente de l adversaire', () => {
      live.handleState(matchState({ locked: true }));
      const view = describeLiveMatch(live.getState());
      assert.match(view.label, /attente de l.adversaire/i);
      assert.equal(view.editorReadOnly, true);
      assert.equal(view.canSubmit, false);
    });

    it('adversaire prêt : on le dit au joueur', () => {
      live.handleState(matchState({ opponentLocked: true }));
      assert.match(describeLiveMatch(live.getState()).detail, /adversaire/i);
    });

    it('simulation, intermède, fin et annulation ont chacun leur libellé', () => {
      live.handleState(matchState());
      const labels = new Set();
      live.handleSimulating({ matchId: MATCH_ID, roundNumber: 1 });
      labels.add(describeLiveMatch(live.getState()).label);
      live.handleIntermission({
        matchId: MATCH_ID,
        nextRoundNumber: 2,
        scores: { p1: 0, p2: 0 },
        remainingSeconds: 15,
      });
      labels.add(describeLiveMatch(live.getState()).label);
      live.handleEnd(matchEnd());
      labels.add(describeLiveMatch(live.getState()).label);
      assert.equal(labels.size, 3);
      assert.equal(describeLiveMatch(live.getState()).editorReadOnly, true);
    });

    it('scores vus du joueur une fois le côté connu', () => {
      live.handleState(matchState());
      live.handleResult(roundResult(ME, { p1: 0, p2: 1 }));
      const view = describeLiveMatch(live.getState());
      assert.equal(view.myScore, 1);
      assert.equal(view.opponentScore, 0);
    });

    it('scores égaux affichables sans connaître le côté', () => {
      live.handleState(matchState({ scores: { p1: 1, p2: 1 } }));
      const view = describeLiveMatch(live.getState());
      assert.equal(view.myScore, 1);
      assert.equal(view.opponentScore, 1);
    });

    it('scores différents et côté inconnu (rechargement) : pas de attribution', () => {
      live.handleState(matchState({ scores: { p1: 1, p2: 0 } }));
      const view = describeLiveMatch(live.getState());
      assert.equal(view.myScore, null);
      assert.equal(view.opponentScore, null);
      assert.equal(view.neutralScore, '1 – 0');
    });
  });

  describe('adversaire déconnecté', () => {
    it('affiche le délai de grâce puis le retire au retour', () => {
      live.handleState(matchState());
      live.handleOpponentDisconnected({
        matchId: MATCH_ID,
        playerId: OPPONENT,
        graceSeconds: 30,
      });
      assert.equal(live.getState().opponentDisconnected.graceSeconds, 30);
      assert.match(describeLiveMatch(live.getState()).detail, /30/);
      live.handleOpponentReconnected({
        matchId: MATCH_ID,
        playerId: OPPONENT,
      });
      assert.equal(live.getState().opponentDisconnected, null);
    });

    it('ignore sa propre déconnexion', () => {
      live.handleOpponentDisconnected({
        matchId: MATCH_ID,
        playerId: ME,
        graceSeconds: 30,
      });
      assert.equal(live.getState().opponentDisconnected, null);
    });
  });

  describe('erreurs de match', () => {
    it('SIMULATION_FAILED annule le match', () => {
      live.handleState(matchState());
      live.handleServerError({
        code: 'SIMULATION_FAILED',
        message: 'Erreur technique lors de la simulation du match.',
      });
      const state = live.getState();
      assert.equal(state.phase, MATCH_PHASE.CANCELLED);
      assert.match(state.error, /simulation/);
    });

    it('MATCH_NOT_FOUND : match terminé ou introuvable', () => {
      live.handleServerError({ code: 'MATCH_NOT_FOUND', message: '…' });
      assert.equal(live.getState().phase, MATCH_PHASE.NOT_FOUND);
    });

    it('ignore les erreurs de file d attente', () => {
      live.handleState(matchState());
      live.handleServerError({ code: 'ALREADY_IN_QUEUE', message: '…' });
      assert.equal(live.getState().phase, MATCH_PHASE.CODING);
      assert.equal(live.getState().error, null);
    });

    it('ignore les erreurs une fois le match terminé', () => {
      live.handleEnd(matchEnd());
      live.handleServerError({ code: 'MATCH_NOT_FOUND', message: '…' });
      assert.equal(live.getState().phase, MATCH_PHASE.FINISHED);
    });
  });

  describe('summarizeMatchEnd - écran de fin', () => {
    it('victoire : scores, ELO, missions et classes débloquées', () => {
      live.handleEnd(matchEnd());
      const summary = summarizeMatchEnd(live.getState());
      assert.equal(summary.outcome, 'victory');
      assert.match(summary.title, /victoire/i);
      assert.equal(summary.myScore, 2);
      assert.equal(summary.opponentScore, 0);
      assert.deepEqual(summary.elo, { before: 1000, after: 1016, delta: 16 });
      assert.equal(summary.eloLabel, '+16');
      assert.equal(summary.missions.length, 1);
      assert.equal(summary.missions[0].completed, true);
      assert.deepEqual(
        summary.unlockedClasses.map((c) => c.name),
        ['Assassin']
      );
    });

    it('défaite : pas de récompenses (elles concernent le vainqueur)', () => {
      live.handleEnd(
        matchEnd({
          winnerId: OPPONENT,
          scores: { p1: 2, p2: 1 },
          elo: {
            p1: { before: 1040, after: 1052, delta: 12 },
            p2: { before: 1000, after: 988, delta: -12 },
          },
        })
      );
      const summary = summarizeMatchEnd(live.getState());
      assert.equal(summary.outcome, 'defeat');
      assert.equal(summary.myScore, 1);
      assert.equal(summary.opponentScore, 2);
      assert.equal(summary.eloLabel, '−12');
      assert.deepEqual(summary.missions, []);
      assert.deepEqual(summary.unlockedClasses, []);
    });

    it('match nul après 3 manches', () => {
      live.handleEnd(
        matchEnd({
          winnerId: null,
          reason: 'MAX_ROUNDS_DRAW',
          scores: { p1: 1, p2: 1 },
          elo: {
            p1: { before: 1040, after: 1038, delta: -2 },
            p2: { before: 1000, after: 1002, delta: 2 },
          },
          missionsUpdated: [],
          unlockedClasses: [],
        })
      );
      const summary = summarizeMatchEnd(live.getState());
      assert.equal(summary.outcome, 'draw');
      assert.match(summary.title, /nul/i);
      assert.equal(summary.eloLabel, '+2');
    });

    it('forfait : la raison est expliquée selon le camp', () => {
      live.handleEnd(matchEnd({ reason: 'FORFEIT' }));
      assert.match(summarizeMatchEnd(live.getState()).reasonLabel, /adversaire/i);

      const loser = createLiveMatch({
        matchId: MATCH_ID,
        selfId: OPPONENT,
        emit: () => true,
      });
      loser.handleEnd(matchEnd({ reason: 'FORFEIT' }));
      assert.match(summarizeMatchEnd(loser.getState()).reasonLabel, /forfait/i);
    });

    it('variation d ELO nulle affichée ±0', () => {
      live.handleEnd(
        matchEnd({
          elo: {
            p1: { before: 1040, after: 1040, delta: 0 },
            p2: { before: 1000, after: 1000, delta: 0 },
          },
        })
      );
      assert.equal(summarizeMatchEnd(live.getState()).eloLabel, '±0');
    });

    it('rien à résumer avant la fin', () => {
      assert.equal(summarizeMatchEnd(live.getState()), null);
    });
  });

  it('notifie chaque changement d état', () => {
    const phases = [];
    const watched = createLiveMatch({
      matchId: MATCH_ID,
      selfId: ME,
      emit: () => true,
      onChange: (state) => phases.push(state.phase),
    });
    watched.handleState(matchState());
    watched.handleSimulating({ matchId: MATCH_ID, roundNumber: 1 });
    watched.handleEnd(matchEnd());
    assert.deepEqual(phases, [
      MATCH_PHASE.CODING,
      MATCH_PHASE.SIMULATING,
      MATCH_PHASE.FINISHED,
    ]);
  });
});
