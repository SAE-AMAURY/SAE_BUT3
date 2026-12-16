import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { io } from 'socket.io-client';
import { createSocketServer } from '../../backend/services/socketServer.js';
import {
  SOCKET_STATUS,
  createSocketClient,
} from '../src/utils/socketClient.js';

/**
 * Contrat #46 <-> #49 : le client front face au VRAI serveur Socket.io du backend
 * (middleware JWT, registre « un socket par joueur »), sans base de données.
 */
const jwt = createRequire(new URL('../../backend/package.json', import.meta.url))(
  'jsonwebtoken'
);
const SECRET = 'secret-de-test-integration-socket';
const tokenFor = (playerId) =>
  jwt.sign({ player_id: playerId, username: `joueur${playerId}` }, SECRET, {
    expiresIn: '1h',
  });

/** Attend que l'état du client vérifie `predicate` (ou échoue après `ms`). */
function waitForState(client, predicate, ms = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      const state = client.getState();
      if (predicate(state)) return resolve(state);
      if (Date.now() - started > ms) {
        return reject(new Error(`État attendu non atteint : ${state.status}`));
      }
      setTimeout(poll, 20);
    };
    poll();
  });
}

describe('Issue #49 - Intégration avec le serveur Socket.io (#46)', () => {
  let httpServer;
  let ioServer;
  let url;
  const reconnectRequests = [];
  const clients = [];

  before(async () => {
    httpServer = http.createServer();
    ({ io: ioServer } = createSocketServer(httpServer, {
      jwtSecret: SECRET,
      onConnection(socket) {
        socket.on('match:reconnect', (payload) =>
          reconnectRequests.push(payload)
        );
      },
    }));
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${httpServer.address().port}`;
  });

  after(async () => {
    for (const client of clients) client.disconnect();
    ioServer.close();
    await new Promise((resolve) => httpServer.close(resolve));
  });

  const newClient = (token) => {
    const client = createSocketClient({
      io,
      url,
      getToken: () => token,
      options: { reconnectionDelay: 50, reconnectionDelayMax: 100 },
    });
    clients.push(client);
    return client;
  };

  it('se connecte avec un JWT valide', async () => {
    const client = newClient(tokenFor(1));
    client.connect();
    await waitForState(client, (s) => s.status === SOCKET_STATUS.CONNECTED);
    client.disconnect();
  });

  it('est refusé avec un JWT invalide et ne boucle pas', async () => {
    const client = newClient('jeton-bidon');
    client.connect();
    const state = await waitForState(
      client,
      (s) => s.status === SOCKET_STATUS.ERROR
    );
    assert.equal(state.error.code, 'AUTH_INVALID');

    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(client.getState().status, SOCKET_STATUS.ERROR);
  });

  it('se reconnecte seul après une coupure et réabonne le match en cours', async () => {
    const client = newClient(tokenFor(2));
    client.connect();
    await waitForState(client, (s) => s.status === SOCKET_STATUS.CONNECTED);
    client.setActiveMatch(42);

    // Coupure brutale de la connexion côté transport (perte réseau).
    for (const socket of ioServer.sockets.sockets.values()) {
      if (socket.data.user.player_id === 2) socket.conn.close();
    }

    await waitForState(client, (s) => s.status === SOCKET_STATUS.RECONNECTING);
    await waitForState(client, (s) => s.status === SOCKET_STATUS.CONNECTED);
    await waitForState(client, () => reconnectRequests.length > 0);
    assert.deepEqual(reconnectRequests.at(-1), { matchId: 42 });
    client.disconnect();
  });

  it('signale la connexion reprise par un autre onglet du même joueur', async () => {
    const first = newClient(tokenFor(3));
    first.connect();
    await waitForState(first, (s) => s.status === SOCKET_STATUS.CONNECTED);

    const second = newClient(tokenFor(3));
    second.connect();
    await waitForState(second, (s) => s.status === SOCKET_STATUS.CONNECTED);

    const state = await waitForState(
      first,
      (s) => s.status === SOCKET_STATUS.DISCONNECTED
    );
    assert.equal(state.error.code, 'REPLACED');
    second.disconnect();
  });
});
