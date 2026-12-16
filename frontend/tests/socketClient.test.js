import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SOCKET_STATUS,
  createSocketClient,
  describeNetworkStatus,
} from '../src/utils/socketClient.js';

/** Faux socket Socket.io : `trigger` simule un événement reçu du serveur. */
function createFakeSocket(url, options) {
  const handlers = new Map();
  const managerHandlers = new Map();
  const add = (map, event, fn) => map.set(event, [...(map.get(event) ?? []), fn]);
  const fire = (map, event, args) =>
    (map.get(event) ?? []).forEach((fn) => fn(...args));

  const socket = {
    url,
    options,
    connected: false,
    emitted: [],
    connectCalls: 0,
    disconnectCalls: 0,
    on(event, fn) {
      add(handlers, event, fn);
      return socket;
    },
    off(event, fn) {
      handlers.set(
        event,
        (handlers.get(event) ?? []).filter((h) => h !== fn)
      );
      return socket;
    },
    removeAllListeners() {
      handlers.clear();
      managerHandlers.clear();
      return socket;
    },
    emit(event, payload) {
      socket.emitted.push([event, payload]);
      return socket;
    },
    connect() {
      socket.connectCalls += 1;
      return socket;
    },
    disconnect() {
      socket.disconnectCalls += 1;
      const wasConnected = socket.connected;
      socket.connected = false;
      if (wasConnected) fire(handlers, 'disconnect', ['io client disconnect']);
      return socket;
    },
    io: {
      on(event, fn) {
        add(managerHandlers, event, fn);
      },
      trigger(event, ...args) {
        fire(managerHandlers, event, args);
      },
    },
    trigger(event, ...args) {
      if (event === 'connect') socket.connected = true;
      if (event === 'disconnect') socket.connected = false;
      fire(handlers, event, args);
    },
    /** Jeton envoyé au prochain handshake (auth est une fonction). */
    handshakeToken() {
      let sent = null;
      socket.options.auth((data) => {
        sent = data.token;
      });
      return sent;
    },
  };
  return socket;
}

function setup({ token = 'jeton-1' } = {}) {
  const sockets = [];
  const states = [];
  let currentToken = token;
  const client = createSocketClient({
    io: (url, options) => {
      const socket = createFakeSocket(url, options);
      sockets.push(socket);
      return socket;
    },
    getToken: () => currentToken,
    onStateChange: (state) => states.push(state),
  });
  return {
    client,
    sockets,
    states,
    last: () => sockets.at(-1),
    setToken: (t) => {
      currentToken = t;
    },
  };
}

const authError = (code) =>
  Object.assign(new Error(code), { data: { code } });

describe('Issue #49 - Front : client Socket.io', () => {
  describe('connexion authentifiée', () => {
    it('se connecte avec auth: { token } dès que le joueur est authentifié', () => {
      const { client, sockets, last } = setup();
      client.connect();

      assert.equal(sockets.length, 1);
      assert.equal(last().handshakeToken(), 'jeton-1');
      assert.equal(last().options.autoConnect, false);
      assert.equal(last().connectCalls, 1);
      assert.equal(client.getState().status, SOCKET_STATUS.CONNECTING);

      last().trigger('connect');
      assert.equal(client.getState().status, SOCKET_STATUS.CONNECTED);
      assert.equal(client.getState().error, null);
    });

    it('ne tente rien sans jeton', () => {
      const { client, sockets } = setup({ token: null });
      client.connect();
      assert.equal(sockets.length, 0);
      assert.equal(client.getState().status, SOCKET_STATUS.IDLE);
    });

    it('relit le jeton à chaque handshake (reconnexion avec un jeton à jour)', () => {
      const { client, last, setToken } = setup();
      client.connect();
      setToken('jeton-2');
      assert.equal(last().handshakeToken(), 'jeton-2');
    });

    it('ne recrée pas de socket si la connexion existe déjà', () => {
      const { client, sockets, last } = setup();
      client.connect();
      last().trigger('connect');
      client.connect();
      assert.equal(sockets.length, 1);
      assert.equal(last().connectCalls, 1);
    });

    it('notifie chaque changement d état', () => {
      const { client, states, last } = setup();
      client.connect();
      last().trigger('connect');
      assert.deepEqual(
        states.map((s) => s.status),
        [SOCKET_STATUS.CONNECTING, SOCKET_STATUS.CONNECTED]
      );
    });
  });

  describe('erreurs de connexion', () => {
    it('affiche un refus d authentification sans réessayer en boucle', () => {
      const { client, last } = setup();
      client.connect();
      last().trigger('connect_error', authError('AUTH_INVALID'));

      const state = client.getState();
      assert.equal(state.status, SOCKET_STATUS.ERROR);
      assert.equal(state.error.code, 'AUTH_INVALID');
      assert.match(state.error.message, /reconnectez-vous/);
      assert.equal(last().disconnectCalls, 1);
    });

    it('signale un serveur injoignable et laisse Socket.io réessayer', () => {
      const { client, last } = setup();
      client.connect();
      last().trigger('connect_error', new Error('xhr poll error'));

      const state = client.getState();
      assert.equal(state.status, SOCKET_STATUS.RECONNECTING);
      assert.equal(state.error.code, 'UNREACHABLE');
      assert.equal(last().disconnectCalls, 0);
    });

    it('compte les tentatives de reconnexion', () => {
      const { client, last } = setup();
      client.connect();
      last().trigger('connect');
      last().trigger('disconnect', 'transport close');
      last().io.trigger('reconnect_attempt', 3);

      assert.equal(client.getState().status, SOCKET_STATUS.RECONNECTING);
      assert.equal(client.getState().attempts, 3);
    });

    it('permet de relancer la connexion après une erreur', () => {
      const { client, last, setToken } = setup();
      client.connect();
      last().trigger('connect_error', authError('AUTH_INVALID'));
      setToken('jeton-neuf');

      client.retry();
      assert.equal(client.getState().status, SOCKET_STATUS.CONNECTING);
      assert.equal(last().connectCalls, 2);
      assert.equal(last().handshakeToken(), 'jeton-neuf');
    });

    it('transmet les erreurs métier socket:error sans couper la connexion', () => {
      const { client, last } = setup();
      client.connect();
      last().trigger('connect');
      last().trigger('socket:error', {
        code: 'MATCH_NOT_FOUND',
        message: 'Match introuvable ou terminé.',
      });
      assert.equal(client.getState().status, SOCKET_STATUS.CONNECTED);
      assert.equal(client.getState().serverError.code, 'MATCH_NOT_FOUND');
    });
  });

  describe('reconnexion et match en cours', () => {
    it('repasse en reconnexion après une coupure réseau', () => {
      const { client, last } = setup();
      client.connect();
      last().trigger('connect');
      last().trigger('disconnect', 'transport close');
      assert.equal(client.getState().status, SOCKET_STATUS.RECONNECTING);
    });

    it('réabonne le joueur à son match en cours à la reconnexion', () => {
      const { client, last } = setup();
      client.connect();
      last().trigger('connect');
      client.setActiveMatch(42);

      last().trigger('disconnect', 'ping timeout');
      last().trigger('connect');

      assert.deepEqual(last().emitted, [['match:reconnect', { matchId: 42 }]]);
      assert.equal(client.getState().status, SOCKET_STATUS.CONNECTED);
      assert.equal(client.getState().attempts, 0);
    });

    it('ne réabonne rien hors match', () => {
      const { client, last } = setup();
      client.connect();
      last().trigger('connect');
      client.setActiveMatch(42);
      client.clearActiveMatch();
      last().trigger('disconnect', 'transport close');
      last().trigger('connect');
      assert.deepEqual(last().emitted, []);
    });

    it('signale une connexion reprise par un autre onglet sans boucler', () => {
      const { client, last } = setup();
      client.connect();
      last().trigger('connect');
      last().trigger('disconnect', 'io server disconnect');

      const state = client.getState();
      assert.equal(state.status, SOCKET_STATUS.DISCONNECTED);
      assert.equal(state.error.code, 'REPLACED');
      assert.match(state.error.message, /autre onglet/);
    });
  });

  describe('déconnexion propre (logout)', () => {
    it('ferme le socket, oublie le match et revient au repos', () => {
      const { client, last } = setup();
      client.connect();
      last().trigger('connect');
      client.setActiveMatch(7);
      const socket = last();

      client.disconnect();

      assert.equal(socket.disconnectCalls, 1);
      assert.equal(client.getState().status, SOCKET_STATUS.IDLE);
      assert.equal(client.getState().activeMatchId, null);
    });

    it('repart d un socket neuf après un nouveau login', () => {
      const { client, sockets } = setup();
      client.connect();
      client.disconnect();
      client.connect();
      assert.equal(sockets.length, 2);
    });
  });

  describe('événements métier', () => {
    it('conserve les abonnements d un socket à l autre', () => {
      const { client, last } = setup();
      const received = [];
      client.on('match:found', (payload) => received.push(payload));

      client.connect();
      last().trigger('match:found', { matchId: 1 });
      client.disconnect();
      client.connect();
      last().trigger('match:found', { matchId: 2 });

      assert.deepEqual(received, [{ matchId: 1 }, { matchId: 2 }]);
    });

    it('permet de se désabonner', () => {
      const { client, last } = setup();
      const received = [];
      const off = client.on('timer:tick', (p) => received.push(p));
      client.connect();
      off();
      last().trigger('timer:tick', { remainingSeconds: 10 });
      assert.deepEqual(received, []);
    });

    it('n émet que lorsque la connexion est établie', () => {
      const { client, last } = setup();
      assert.equal(client.emit('queue:join', { class_id: 1 }), false);

      client.connect();
      assert.equal(client.emit('queue:join', { class_id: 1 }), false);

      last().trigger('connect');
      assert.equal(client.emit('queue:join', { class_id: 1 }), true);
      assert.deepEqual(last().emitted, [['queue:join', { class_id: 1 }]]);
    });
  });

  describe('describeNetworkStatus - voyant réseau', () => {
    const state = (status, extra = {}) => ({
      status,
      error: null,
      attempts: 0,
      ...extra,
    });

    it('affiche le joueur en ligne', () => {
      const view = describeNetworkStatus(state(SOCKET_STATUS.CONNECTED));
      assert.equal(view.label, 'En ligne');
      assert.equal(view.tone, 'ok');
      assert.equal(view.canRetry, false);
    });

    it('anime la reconnexion avec le numéro de tentative', () => {
      const view = describeNetworkStatus(
        state(SOCKET_STATUS.RECONNECTING, { attempts: 3 })
      );
      assert.equal(view.tone, 'pending');
      assert.match(view.label, /Reconnexion/);
      assert.match(view.label, /3/);
    });

    it('propose de relancer après une erreur ou une éviction', () => {
      const refused = describeNetworkStatus(
        state(SOCKET_STATUS.ERROR, {
          error: { code: 'AUTH_INVALID', message: 'Session refusée' },
        })
      );
      assert.equal(refused.tone, 'error');
      assert.equal(refused.canRetry, true);
      assert.equal(refused.detail, 'Session refusée');

      const replaced = describeNetworkStatus(state(SOCKET_STATUS.DISCONNECTED));
      assert.equal(replaced.tone, 'error');
      assert.equal(replaced.canRetry, true);
    });

    it('ne s affiche pas tant que le joueur n est pas connecté au site', () => {
      assert.equal(describeNetworkStatus(state(SOCKET_STATUS.IDLE)).visible, false);
      assert.equal(
        describeNetworkStatus(state(SOCKET_STATUS.CONNECTING)).visible,
        true
      );
    });
  });
});
