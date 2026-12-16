import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  QUEUE_PHASE,
  createMatchmaking,
  formatElapsed,
  queueErrorMessage,
} from '../src/utils/matchmaking.js';

/** Payload match:found conforme à v1-contracts.md §1.3. */
const matchFound = (extra = {}) => ({
  matchId: 42,
  opponent: {
    player_id: 2,
    username: 'rival',
    elo_rank: 1010,
    class: { class_id: 2, name: 'Tank' },
  },
  yourClass: { class_id: 1, name: 'Sniper' },
  map: { width: 10, height: 6, obstacles: [] },
  bo3: { maxRounds: 3, winsRequired: 2 },
  ...extra,
});

const inQueue = (extra = {}) => ({
  inQueue: true,
  position: 1,
  classId: 1,
  joinedAt: '2026-12-16T10:00:00.000Z',
  ...extra,
});

const outOfQueue = {
  inQueue: false,
  position: null,
  classId: null,
  joinedAt: null,
};

/** Faux socket : mémorise les émissions, simule une connexion coupée. */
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

describe('Issue #45 - Front : modale de recherche de match', () => {
  describe('formatElapsed - temps écoulé', () => {
    it('affiche minutes et secondes sur deux chiffres', () => {
      assert.equal(formatElapsed(0), '00:00');
      assert.equal(formatElapsed(5_000), '00:05');
      assert.equal(formatElapsed(65_000), '01:05');
    });

    it('ne compte que les secondes écoulées en entier', () => {
      assert.equal(formatElapsed(999), '00:00');
      assert.equal(formatElapsed(59_999), '00:59');
    });

    it('dépasse 59 minutes sans repasser à zéro', () => {
      assert.equal(formatElapsed(3_725_000), '62:05');
    });

    it('ne descend jamais sous zéro et tolère une valeur absente', () => {
      assert.equal(formatElapsed(-4_000), '00:00');
      assert.equal(formatElapsed(Number.NaN), '00:00');
      assert.equal(formatElapsed(null), '00:00');
    });
  });

  describe('queueErrorMessage - refus du serveur', () => {
    it('traduit les codes de la file (matchmakingQueue.js)', () => {
      assert.match(queueErrorMessage({ code: 'CLASS_LOCKED' }), /verrouill/i);
      assert.match(queueErrorMessage({ code: 'INVALID_CLASS' }), /classe/i);
      assert.match(queueErrorMessage({ code: 'ALREADY_IN_MATCH' }), /match/i);
    });

    it('reprend le message du serveur pour un code inconnu', () => {
      assert.equal(
        queueErrorMessage({ code: 'INTERNAL_ERROR', message: 'Oups.' }),
        'Oups.'
      );
    });

    it('a toujours un message à afficher', () => {
      assert.ok(queueErrorMessage({}).length > 0);
      assert.ok(queueErrorMessage(null).length > 0);
    });
  });

  describe('createMatchmaking - cycle de recherche', () => {
    let transport;
    let clock;
    let mm;

    beforeEach(() => {
      transport = fakeTransport();
      clock = 1_000_000;
      mm = createMatchmaking({
        emit: (event, payload) => transport.emit(event, payload),
        now: () => clock,
      });
    });

    it('est inactif au départ (modale fermée)', () => {
      const state = mm.getState();
      assert.equal(state.phase, QUEUE_PHASE.IDLE);
      assert.equal(state.open, false);
    });

    it('rejoindre émet queue:join avec la classe choisie et ouvre la modale', () => {
      assert.equal(mm.join(3), true);
      assert.deepEqual(transport.sent, [['queue:join', { class_id: 3 }]]);
      const state = mm.getState();
      assert.equal(state.phase, QUEUE_PHASE.JOINING);
      assert.equal(state.open, true);
      assert.equal(state.classId, 3);
    });

    it('refuse de rejoindre sans classe valide', () => {
      assert.equal(mm.join(null), false);
      assert.equal(mm.join(0), false);
      assert.deepEqual(transport.sent, []);
      assert.equal(mm.getState().phase, QUEUE_PHASE.IDLE);
    });

    it('signale une erreur si le serveur de jeu est injoignable', () => {
      transport.connected = false;
      assert.equal(mm.join(1), false);
      const state = mm.getState();
      assert.equal(state.phase, QUEUE_PHASE.ERROR);
      assert.equal(state.open, true);
      assert.match(state.error, /serveur de jeu/i);
    });

    it('ignore un second clic pendant la recherche', () => {
      mm.join(1);
      mm.join(1);
      assert.equal(transport.sent.length, 1);
    });

    it('passe en recherche à la confirmation du serveur (queue:status)', () => {
      mm.join(1);
      mm.handleStatus(inQueue({ position: 2 }));
      const state = mm.getState();
      assert.equal(state.phase, QUEUE_PHASE.SEARCHING);
      assert.equal(state.position, 2);
    });

    it('met à jour la position quand la file avance', () => {
      mm.join(1);
      mm.handleStatus(inQueue({ position: 3 }));
      mm.handleStatus(inQueue({ position: 1 }));
      assert.equal(mm.getState().position, 1);
    });

    it('compte le temps écoulé depuis le clic, horloge locale', () => {
      mm.join(1);
      clock += 1_500;
      mm.handleStatus(inQueue());
      clock += 64_000;
      assert.equal(mm.elapsedMs(clock), 65_500);
      assert.equal(mm.elapsedMs(clock - 999_999), 0);
    });

    it('Annuler émet queue:leave et ferme aussitôt la modale', () => {
      mm.join(1);
      mm.handleStatus(inQueue());
      mm.cancel();
      assert.deepEqual(transport.sent.at(-1), ['queue:leave', {}]);
      const state = mm.getState();
      assert.equal(state.phase, QUEUE_PHASE.IDLE);
      assert.equal(state.open, false);
    });

    it('Annuler une erreur ferme la modale sans rien émettre', () => {
      transport.connected = false;
      mm.join(1);
      mm.cancel();
      assert.deepEqual(transport.sent, []);
      assert.equal(mm.getState().open, false);
    });

    it('ressort de la file si le serveur confirme l inscription après Annuler', () => {
      // queue:join est validé en asynchrone : un queue:leave reçu pendant la
      // validation ne trouve personne et le joueur entre quand même en file.
      mm.join(1);
      mm.cancel();
      mm.handleStatus(inQueue());
      assert.deepEqual(transport.sent, [
        ['queue:join', { class_id: 1 }],
        ['queue:leave', {}],
        ['queue:leave', {}],
      ]);
      assert.equal(mm.getState().open, false);
    });

    it('reste fermée sur la confirmation de sortie de file', () => {
      mm.join(1);
      mm.handleStatus(inQueue());
      mm.cancel();
      mm.handleStatus(outOfQueue);
      assert.equal(mm.getState().phase, QUEUE_PHASE.IDLE);
      assert.equal(transport.sent.length, 2);
    });

    it('signale une sortie de file que le joueur n a pas demandée', () => {
      mm.join(1);
      mm.handleStatus(inQueue());
      mm.handleStatus(outOfQueue);
      const state = mm.getState();
      assert.equal(state.phase, QUEUE_PHASE.ERROR);
      assert.equal(state.open, true);
      assert.match(state.error, /file/i);
    });

    it('match:found ferme la modale et donne le match à ouvrir', () => {
      mm.join(1);
      mm.handleStatus(inQueue());
      const match = mm.handleMatchFound(matchFound());
      assert.equal(match.matchId, 42);
      assert.equal(match.opponent.username, 'rival');
      const state = mm.getState();
      assert.equal(state.phase, QUEUE_PHASE.FOUND);
      assert.equal(state.open, false);
      assert.equal(state.matchId, 42);
    });

    it('suit le match même s il arrive juste après Annuler (appariement déjà fait)', () => {
      mm.join(1);
      mm.handleStatus(inQueue());
      mm.cancel();
      assert.equal(mm.handleMatchFound(matchFound()).matchId, 42);
      assert.equal(mm.getState().phase, QUEUE_PHASE.FOUND);
    });

    it('ignore un match:found invalide', () => {
      mm.join(1);
      assert.equal(mm.handleMatchFound({}), null);
      assert.equal(mm.handleMatchFound(null), null);
      assert.equal(mm.getState().phase, QUEUE_PHASE.JOINING);
    });

    it('affiche le refus du serveur pendant l inscription', () => {
      mm.join(1);
      mm.handleServerError({
        code: 'CLASS_LOCKED',
        message: 'Classe verrouillée : mission requise non complétée.',
      });
      const state = mm.getState();
      assert.equal(state.phase, QUEUE_PHASE.ERROR);
      assert.equal(state.open, true);
      assert.match(state.error, /verrouill/i);
    });

    it('considère ALREADY_IN_QUEUE comme une recherche en cours', () => {
      mm.join(1);
      mm.handleServerError({ code: 'ALREADY_IN_QUEUE', message: '…' });
      assert.equal(mm.getState().phase, QUEUE_PHASE.SEARCHING);
    });

    it('ignore les erreurs serveur hors inscription (autres écrans)', () => {
      mm.handleServerError({ code: 'INVALID_PAYLOAD', message: '…' });
      assert.equal(mm.getState().phase, QUEUE_PHASE.IDLE);
      mm.join(1);
      mm.handleStatus(inQueue());
      mm.handleServerError({ code: 'INVALID_PAYLOAD', message: '…' });
      assert.equal(mm.getState().phase, QUEUE_PHASE.SEARCHING);
    });

    it('réessayer après une erreur relance queue:join avec la même classe', () => {
      mm.join(4);
      mm.handleServerError({ code: 'INTERNAL_ERROR', message: 'Oups.' });
      assert.equal(mm.retry(), true);
      assert.deepEqual(transport.sent.at(-1), ['queue:join', { class_id: 4 }]);
      assert.equal(mm.getState().phase, QUEUE_PHASE.JOINING);
    });

    describe('perte de connexion', () => {
      it('signale la coupure pendant la recherche', () => {
        mm.join(1);
        mm.handleStatus(inQueue());
        mm.handleConnection(false);
        const state = mm.getState();
        assert.equal(state.phase, QUEUE_PHASE.SEARCHING);
        assert.equal(state.connectionLost, true);
      });

      it('se réinscrit à la reconnexion (le serveur vide la file au disconnect)', () => {
        mm.join(1);
        mm.handleStatus(inQueue());
        clock += 10_000;
        mm.handleConnection(false);
        mm.handleConnection(true);
        assert.deepEqual(transport.sent.at(-1), [
          'queue:join',
          { class_id: 1 },
        ]);
        assert.equal(mm.getState().connectionLost, false);
        // Le temps d'attente affiché continue depuis le premier clic.
        assert.equal(mm.elapsedMs(clock), 10_000);
      });

      it('ignore la sortie de file causée par la coupure', () => {
        mm.join(1);
        mm.handleStatus(inQueue());
        mm.handleConnection(false);
        mm.handleStatus(outOfQueue);
        assert.equal(mm.getState().phase, QUEUE_PHASE.SEARCHING);
      });

      it('ne fait rien hors recherche', () => {
        mm.handleConnection(false);
        mm.handleConnection(true);
        assert.deepEqual(transport.sent, []);
        assert.equal(mm.getState().connectionLost, false);
      });
    });

    it('notifie chaque changement d état', () => {
      const seen = [];
      const watched = createMatchmaking({
        emit: (e, p) => transport.emit(e, p),
        now: () => clock,
        onChange: (state) => seen.push(state.phase),
      });
      watched.join(1);
      watched.handleStatus(inQueue());
      watched.handleMatchFound(matchFound());
      assert.deepEqual(seen, [
        QUEUE_PHASE.JOINING,
        QUEUE_PHASE.SEARCHING,
        QUEUE_PHASE.FOUND,
      ]);
    });

    it('reset revient à l état initial (retour à l arène après un match)', () => {
      mm.join(1);
      mm.handleMatchFound(matchFound());
      mm.reset();
      assert.equal(mm.getState().phase, QUEUE_PHASE.IDLE);
      assert.equal(mm.getState().matchId, null);
    });
  });
});
