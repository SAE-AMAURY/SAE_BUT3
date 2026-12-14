import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { io as ioClient } from 'socket.io-client';
import * as registryModule from '../services/socketRegistry.js';
import * as socketModule from '../services/socketServer.js';
import { JWT_SECRET } from '../middleware/auth.js';

function createSignedToken(
  payload = { player_id: 42, username: 'CyberAce' },
  options = { expiresIn: '1h' }
) {
  return jwt.sign(payload, JWT_SECRET, options);
}

async function startHttpServer() {
  const httpServer = http.createServer((req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const { port } = httpServer.address();
  return { httpServer, url: `http://127.0.0.1:${port}` };
}

async function closeAll({ httpServer, io, clients = [] }) {
  for (const client of clients) {
    if (client && client.connected) {
      client.disconnect();
    } else if (client) {
      client.close();
    }
  }
  if (io) {
    await new Promise((resolve) => io.close(() => resolve()));
  }
  if (httpServer && httpServer.listening) {
    await new Promise((resolve) => httpServer.close(() => resolve()));
  }
}

function connectClient(url, options = {}) {
  return new Promise((resolve, reject) => {
    const client = ioClient(url, {
      reconnection: false,
      timeout: 3000,
      ...options,
    });
    const onConnect = () => {
      cleanup();
      resolve(client);
    };
    const onError = (err) => {
      cleanup();
      client.close();
      reject(err);
    };
    const cleanup = () => {
      client.off('connect', onConnect);
      client.off('connect_error', onError);
    };
    client.on('connect', onConnect);
    client.on('connect_error', onError);
  });
}

describe('Sprint 8 - Issue #46 : Configuration Socket.io & Auth JWT', () => {
  describe('createSocketRegistry', () => {
    it('enregistre, consulte et nettoie le mapping playerId <-> socketId', () => {
      assert.equal(typeof registryModule.createSocketRegistry, 'function');

      const registry = registryModule.createSocketRegistry();
      assert.equal(registry.size(), 0);
      assert.equal(registry.isOnline(7), false);

      const first = registry.register(
        { player_id: 7, username: 'Alpha' },
        'sock-1'
      );
      assert.equal(first.previousSocketId, null);
      assert.equal(registry.size(), 1);
      assert.equal(registry.isOnline(7), true);
      assert.equal(registry.getSocketId(7), 'sock-1');
      assert.deepEqual(registry.getPlayerBySocketId('sock-1'), {
        player_id: 7,
        username: 'Alpha',
      });
      assert.deepEqual(registry.getOnlinePlayerIds(), [7]);

      const removed = registry.unregisterBySocketId('sock-1');
      assert.deepEqual(removed, { player_id: 7, username: 'Alpha' });
      assert.equal(registry.size(), 0);
      assert.equal(registry.isOnline(7), false);
      assert.equal(registry.getSocketId(7), null);
      assert.equal(registry.getPlayerBySocketId('sock-1'), null);
    });

    it('gère la reconnexion et évite la race condition de déconnexion de l’ancien socket', () => {
      assert.equal(typeof registryModule.createSocketRegistry, 'function');

      const registry = registryModule.createSocketRegistry();
      registry.register({ player_id: 7, username: 'Alpha' }, 'sock-old');

      const replacement = registry.register(
        { player_id: 7, username: 'Alpha' },
        'sock-new'
      );
      assert.equal(replacement.previousSocketId, 'sock-old');
      assert.equal(registry.size(), 1);
      assert.equal(registry.getSocketId(7), 'sock-new');
      assert.equal(registry.getPlayerBySocketId('sock-old'), null);

      const staleUnregister = registry.unregisterBySocketId('sock-old');
      assert.equal(staleUnregister, null);
      assert.equal(registry.isOnline(7), true);
      assert.equal(registry.getSocketId(7), 'sock-new');

      const currentUnregister = registry.unregisterBySocketId('sock-new');
      assert.equal(currentUnregister.player_id, 7);
      assert.equal(registry.size(), 0);
    });
  });

  describe('extractSocketToken & createSocketAuthMiddleware', () => {
    it('extrait le token depuis handshake.auth.token ou authorization Bearer', () => {
      assert.equal(typeof socketModule.extractSocketToken, 'function');

      assert.equal(
        socketModule.extractSocketToken({
          handshake: { auth: { token: 'abc.def.ghi' }, headers: {} },
        }),
        'abc.def.ghi'
      );
      assert.equal(
        socketModule.extractSocketToken({
          handshake: { auth: { token: 'Bearer xyz.123.456' }, headers: {} },
        }),
        'xyz.123.456'
      );
      assert.equal(
        socketModule.extractSocketToken({
          handshake: {
            auth: {},
            headers: { authorization: 'Bearer hdr.tok.val' },
          },
        }),
        'hdr.tok.val'
      );
      assert.equal(
        socketModule.extractSocketToken({
          handshake: { auth: {}, headers: { authorization: 'Basic foo' } },
        }),
        null
      );
      assert.equal(
        socketModule.extractSocketToken({
          handshake: { auth: {}, headers: {} },
        }),
        null
      );
    });

    it('rejette AUTH_MISSING sans token, AUTH_INVALID si invalide, et accepte un JWT valide', () => {
      assert.equal(typeof socketModule.createSocketAuthMiddleware, 'function');

      const middleware = socketModule.createSocketAuthMiddleware({
        jwtSecret: JWT_SECRET,
      });

      let errMissing = null;
      middleware({ handshake: { auth: {}, headers: {} }, data: {} }, (err) => {
        errMissing = err;
      });
      assert.equal(errMissing?.message, 'AUTH_MISSING');
      assert.equal(errMissing?.data?.code, 'AUTH_MISSING');

      let errBadSig = null;
      const forged = jwt.sign(
        { player_id: 1, username: 'Eve' },
        'wrong_secret'
      );
      middleware(
        { handshake: { auth: { token: forged }, headers: {} }, data: {} },
        (err) => {
          errBadSig = err;
        }
      );
      assert.equal(errBadSig?.message, 'AUTH_INVALID');
      assert.equal(errBadSig?.data?.code, 'AUTH_INVALID');

      let errExpired = null;
      const expired = createSignedToken(
        { player_id: 1, username: 'Old' },
        { expiresIn: '-1s' }
      );
      middleware(
        { handshake: { auth: { token: expired }, headers: {} }, data: {} },
        (err) => {
          errExpired = err;
        }
      );
      assert.equal(errExpired?.message, 'AUTH_INVALID');
      assert.equal(errExpired?.data?.code, 'AUTH_INVALID');

      let errNoPlayerId = null;
      const noPlayerId = createSignedToken({ username: 'NoId' });
      middleware(
        { handshake: { auth: { token: noPlayerId }, headers: {} }, data: {} },
        (err) => {
          errNoPlayerId = err;
        }
      );
      assert.equal(errNoPlayerId?.message, 'AUTH_INVALID');

      let nextErr = 'unset';
      const validToken = createSignedToken({
        player_id: 99,
        username: 'ValidPilot',
      });
      const validSocket = {
        handshake: { auth: { token: validToken }, headers: {} },
        data: {},
      };
      middleware(validSocket, (err) => {
        nextErr = err;
      });
      assert.equal(nextErr, undefined);
      assert.deepEqual(validSocket.data.user, {
        player_id: 99,
        username: 'ValidPilot',
      });
    });
  });

  describe('Intégration Socket.io réelle (createSocketServer)', () => {
    it('rejette les connexions sans token ou avec JWT invalide au handshake', async () => {
      assert.equal(typeof socketModule.createSocketServer, 'function');

      const { httpServer, url } = await startHttpServer();
      const { io } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
      });

      try {
        await assert.rejects(
          () => connectClient(url),
          (err) =>
            err.message === 'AUTH_MISSING' && err.data?.code === 'AUTH_MISSING'
        );

        await assert.rejects(
          () => connectClient(url, { auth: { token: 'invalid.jwt.token' } }),
          (err) =>
            err.message === 'AUTH_INVALID' && err.data?.code === 'AUTH_INVALID'
        );
      } finally {
        await closeAll({ httpServer, io });
      }
    });

    it('authentifie, enregistre le joueur, rejoint player:<id>, gère les doublons et nettoie à la déconnexion', async () => {
      assert.equal(typeof socketModule.createSocketServer, 'function');
      assert.equal(typeof socketModule.getPlayerRoom, 'function');
      assert.equal(typeof socketModule.getMatchRoom, 'function');
      assert.equal(socketModule.getPlayerRoom(7), 'player:7');
      assert.equal(socketModule.getMatchRoom(12), 'match:12');

      const { httpServer, url } = await startHttpServer();
      const connectedEvents = [];
      const disconnectedEvents = [];

      const { io, registry } = socketModule.createSocketServer(httpServer, {
        corsOrigin: '*',
        jwtSecret: JWT_SECRET,
        onConnection(socket, user) {
          connectedEvents.push({ socketId: socket.id, user });
        },
        onDisconnect(socket, user) {
          disconnectedEvents.push({ socketId: socket.id, user });
        },
      });

      const clients = [];
      try {
        const token7 = createSignedToken({ player_id: 7, username: 'Pilot7' });
        const client1 = await connectClient(url, {
          auth: { token: token7 },
          transports: ['websocket'],
        });
        clients.push(client1);

        assert.equal(registry.isOnline(7), true);
        assert.equal(registry.getSocketId(7), client1.id);
        assert.equal(connectedEvents.length, 1);

        const queuePayload = await new Promise((resolve) => {
          client1.once('queue:status', resolve);
          io.to(socketModule.getPlayerRoom(7)).emit('queue:status', {
            inQueue: true,
            position: 1,
          });
        });
        assert.deepEqual(queuePayload, { inQueue: true, position: 1 });

        const client1Disconnected = new Promise((resolve) => {
          client1.once('disconnect', resolve);
        });

        const client2 = await connectClient(url, {
          extraHeaders: { Authorization: `Bearer ${token7}` },
          transports: ['websocket'],
        });
        clients.push(client2);

        await client1Disconnected;
        assert.equal(registry.isOnline(7), true);
        assert.equal(registry.getSocketId(7), client2.id);

        const client2Disconnected = new Promise((resolve) => {
          io.once('connection', () => {});
          setTimeout(resolve, 30);
        });
        await client2Disconnected;

        const serverDisconnected = new Promise((resolve) => {
          const check = () => {
            if (!registry.isOnline(7)) {
              resolve();
            } else {
              setTimeout(check, 10);
            }
          };
          client2.disconnect();
          check();
        });
        await serverDisconnected;

        assert.equal(registry.size(), 0);
        assert.ok(disconnectedEvents.some((evt) => evt.user?.player_id === 7));
      } finally {
        await closeAll({ httpServer, io, clients });
      }
    });

    it('applique la politique CORS via createCorsOptions', async () => {
      assert.equal(typeof socketModule.createSocketServer, 'function');

      const { httpServer, url } = await startHttpServer();
      const { io } = socketModule.createSocketServer(httpServer, {
        corsOrigin: 'https://allowed.example',
        jwtSecret: JWT_SECRET,
      });

      const clients = [];
      try {
        const token = createSignedToken({
          player_id: 15,
          username: 'CorsPilot',
        });

        const allowedClient = await connectClient(url, {
          auth: { token },
          extraHeaders: { Origin: 'https://allowed.example' },
        });
        clients.push(allowedClient);
        assert.equal(allowedClient.connected, true);

        const blockedRes = await new Promise((resolve, reject) => {
          http
            .get(
              `${url}/socket.io/?EIO=4&transport=polling`,
              { headers: { Origin: 'https://evil.example' } },
              (res) => {
                res.resume();
                resolve({
                  status: res.statusCode,
                  acao: res.headers['access-control-allow-origin'],
                });
              }
            )
            .on('error', reject);
        });
        assert.equal(blockedRes.acao, undefined);
      } finally {
        await closeAll({ httpServer, io, clients });
      }
    });
  });
});
