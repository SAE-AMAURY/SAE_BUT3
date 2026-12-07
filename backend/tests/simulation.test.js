import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import {
  SimulationError,
  normalizeSimulationPayload,
  parseBotStrategy,
  createDecisionFn,
  createSimulationService,
} from '../services/simulationService.js';
import { createSimulateHandler } from '../routes/simulation.js';
import { JWT_SECRET } from '../middleware/auth.js';
import { pool } from '../db/pool.js';

process.env.NODE_ENV = 'test';
const { app } = await import('../index.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const servicePath = path.resolve(__dirname, '../services/simulationService.js');
const routePath = path.resolve(__dirname, '../routes/simulation.js');

const SAMPLE_SNIPER_ROW = {
  class_id: 3,
  name: 'Sniper',
  base_health: 70,
  base_range: 4,
  base_damage: 35,
  base_action_points: 3,
};

const SAMPLE_GUERRIER_ROW = {
  class_id: 1,
  name: 'Guerrier',
  base_health: 100,
  base_range: 1,
  base_damage: 25,
  base_action_points: 3,
};

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function sendHttpRequest(baseUrl, method, pathname, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = {};

    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const req = http.request(url, { method, headers }, (res) => {
      let raw = '';
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = raw ? JSON.parse(raw) : null;
        } catch {
          parsed = raw;
        }
        resolve({ status: res.statusCode, body: parsed });
      });
    });

    req.on('error', reject);
    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

describe('Sprint 4 - Issue #32 : Endpoint de simulation interne', () => {
  describe('Sécurité statique (DevSecOps)', () => {
    it('n’utilise aucune primitive dangereuse d’exécution sur l’hôte', () => {
      const forbiddenTokens = [
        ['ev', 'al('].join(''),
        ['new Func', 'tion'].join(''),
        ['node:', 'vm'].join(''),
        ['child_', 'process'].join(''),
      ];

      for (const filePath of [servicePath, routePath]) {
        const source = fs.readFileSync(filePath, 'utf8');
        for (const token of forbiddenTokens) {
          assert.equal(
            source.includes(token),
            false,
            `Primitive interdite détectée (${token}) dans ${filePath}`
          );
        }
      }
    });
  });

  describe('normalizeSimulationPayload & parseBotStrategy', () => {
    it('normalise le format structuré et le format plat avec valeurs par défaut', () => {
      const structured = normalizeSimulationPayload({
        bot1: {
          code: 'def on_tick(g): g.attack()',
          name: 'Alpha',
          class: 'Sniper',
        },
        bot2: { code: 'def on_tick(g): g.wait()', class_id: 1 },
        options: {
          gridWidth: 12,
          gridHeight: 8,
          maxRounds: 30,
          matchId: 'sim_1',
        },
      });

      assert.equal(structured.bot1.name, 'Alpha');
      assert.equal(structured.bot1.className, 'Sniper');
      assert.equal(structured.bot2.name, 'Bot 2');
      assert.equal(structured.bot2.classId, 1);
      assert.deepEqual(structured.gridOptions, {
        width: 12,
        height: 8,
        obstacles: [],
      });
      assert.equal(structured.maxRounds, 30);
      assert.equal(structured.matchId, 'sim_1');

      const flat = normalizeSimulationPayload({
        code1: 'g.move()',
        code2: 'g.wait()',
      });
      assert.equal(flat.bot1.code, 'g.move()');
      assert.equal(flat.bot2.code, 'g.wait()');
      assert.equal(flat.gridOptions.width, 10);
      assert.equal(flat.gridOptions.height, 6);
      assert.equal(flat.maxRounds, 50);
    });

    it('rejette les payloads invalides avec SimulationError(400)', () => {
      const invalidBodies = [
        null,
        [],
        {},
        { bot1: { code: '' }, bot2: { code: 'pass' } },
        { bot1: { code: 'pass' }, bot2: { code: '   ' } },
        { bot1: { code: 'a'.repeat(50001) }, bot2: { code: 'pass' } },
        { bot1: { code: 'pass', class_id: 0 }, bot2: { code: 'pass' } },
        {
          bot1: { code: 'pass' },
          bot2: { code: 'pass' },
          options: { gridWidth: 3 },
        },
        {
          bot1: { code: 'pass' },
          bot2: { code: 'pass' },
          options: { gridHeight: 25 },
        },
        {
          bot1: { code: 'pass' },
          bot2: { code: 'pass' },
          options: { maxRounds: 201 },
        },
        {
          bot1: { code: 'pass' },
          bot2: { code: 'pass' },
          options: { obstacles: [{ x: 1, y: 3 }] },
        },
        {
          bot1: { code: 'pass' },
          bot2: { code: 'pass' },
          options: { obstacles: [{ x: 99, y: 1 }] },
        },
      ];

      for (const payload of invalidBodies) {
        assert.throws(
          () => normalizeSimulationPayload(payload),
          (err) => err instanceof SimulationError && err.statusCode === 400
        );
      }
    });

    it('détecte les stratégies PASSIVE, KITE et AGGRESSIVE sans exécuter le code', () => {
      assert.equal(
        parseBotStrategy('def on_tick(g):\n    g.wait()'),
        'PASSIVE'
      );
      assert.equal(
        parseBotStrategy('def on_tick(g):\n    # attack\n    pass'),
        'PASSIVE'
      );
      assert.equal(
        parseBotStrategy(
          'def on_tick(g):\n    g.snipe(enemy)\n    g.retreat()'
        ),
        'KITE'
      );
      assert.equal(
        parseBotStrategy('def on_tick(g):\n    g.move()\n    g.attack()'),
        'AGGRESSIVE'
      );
    });

    it('garantit des actions légales avec createDecisionFn', () => {
      const passiveFn = createDecisionFn('PASSIVE');
      assert.deepEqual(
        passiveFn({
          self: { ap: 3, range: 1, position: { x: 1, y: 3 } },
          opponent: { isAlive: true, position: { x: 2, y: 3 } },
          grid: { width: 10, height: 6, obstacles: [], bots: [] },
        }),
        { type: 'PASS' }
      );

      const kiteFn = createDecisionFn('KITE');
      const kiteMove = kiteFn({
        self: { ap: 1, range: 4, position: { x: 4, y: 3 } },
        opponent: { isAlive: true, position: { x: 5, y: 3 } },
        grid: { width: 10, height: 6, obstacles: [], bots: [] },
      });
      assert.deepEqual(kiteMove, { type: 'MOVE', direction: 'LEFT' });
    });
  });

  describe('createSimulationService & createSimulateHandler', () => {
    it('exécute une simulation via le moteur 2D et génère le replay MatchLogger', async () => {
      const fakeDb = {
        async query() {
          return { rows: [] };
        },
      };
      const service = createSimulationService({ db: fakeDb });

      const result = await service.runSimulation({
        bot1: {
          code: 'def on_tick(g):\n    g.move()\n    g.attack()',
          name: 'Alpha',
          class: 'Guerrier',
        },
        bot2: {
          code: 'def on_tick(g):\n    g.wait()',
          name: 'TargetDummy',
          class: 'Guerrier',
        },
        options: { matchId: 'sim_test_1', maxRounds: 30 },
      });

      assert.equal(result.matchId, 'sim_test_1');
      assert.equal(result.mode, 'internal');
      assert.equal(result.finishReason, 'ELIMINATION');
      assert.equal(result.winner.id, 'bot1');
      assert.equal(result.winner.name, 'Alpha');
      assert.equal(result.log.metadata.matchId, 'sim_test_1');
      assert.equal(result.log.metadata.grid.width, 10);
      assert.equal(result.log.metadata.bots.length, 2);
      assert.ok(result.log.rounds.length > 0);
      assert.equal(result.log.result.winnerId, 'bot1');
    });

    it('charge les stats de classe depuis PostgreSQL via class_id et renvoie 404 si inconnue', async () => {
      const calls = [];
      const fakeDb = {
        async query(sql, params) {
          calls.push({ sql, params });
          if (params[0] === 3) {
            return { rows: [SAMPLE_SNIPER_ROW] };
          }
          if (params[0] === 1) {
            return { rows: [SAMPLE_GUERRIER_ROW] };
          }
          return { rows: [] };
        },
      };

      const service = createSimulationService({ db: fakeDb });
      const resOk = await service.runSimulation({
        bot1: { code: 'g.snipe()', class_id: 3, name: 'LongShot' },
        bot2: { code: 'g.wait()', class_id: 1, name: 'ShieldBot' },
      });

      assert.equal(calls.length, 2);
      assert.ok(calls[0].sql.includes('WHERE class_id = $1'));
      assert.equal(resOk.log.metadata.bots[0].class, 'Sniper');
      assert.equal(resOk.log.metadata.bots[0].range, 4);
      assert.equal(resOk.log.metadata.bots[0].maxHp, 70);
      assert.equal(resOk.log.metadata.bots[1].class, 'Guerrier');

      const handler = createSimulateHandler(fakeDb);
      const mockRes = createMockRes();
      await handler(
        {
          body: {
            bot1: { code: 'g.attack()', class_id: 999 },
            bot2: { code: 'g.wait()', class_id: 1 },
          },
        },
        mockRes
      );
      assert.equal(mockRes.statusCode, 404);
      assert.equal(mockRes.body.error, 'Classe introuvable.');
    });

    it('renvoie HTTP 504 si la simulation dépasse le timeout configuré', async () => {
      const fakeDb = {
        async query() {
          return { rows: [] };
        },
      };
      const slowRunner = () =>
        new Promise((resolve) => {
          const t = setTimeout(() => resolve({ log: {}, winner: null }), 200);
          t.unref();
        });

      const service = createSimulationService({
        db: fakeDb,
        sandboxRunner: slowRunner,
        timeoutMs: 20,
      });
      const handler = createSimulateHandler(fakeDb, service);
      const res = createMockRes();

      await handler(
        {
          body: {
            bot1: { code: 'g.attack()' },
            bot2: { code: 'g.wait()' },
          },
        },
        res
      );

      assert.equal(res.statusCode, 504);
      assert.ok(res.body.error.includes('délai'));
    });

    it('renvoie HTTP 500 sans fuite technique en cas d’erreur PostgreSQL', async () => {
      const fakeDb = {
        async query() {
          throw new Error('pg secret connection string');
        },
      };
      const handler = createSimulateHandler(fakeDb);
      const res = createMockRes();

      await handler(
        {
          body: {
            bot1: { code: 'g.attack()', class_id: 1 },
            bot2: { code: 'g.wait()', class_id: 1 },
          },
        },
        res
      );

      assert.equal(res.statusCode, 500);
      assert.ok(!res.body.error.includes('pg secret'));
    });
  });

  describe('Montage HTTP & Garde JWT (/simulate et /api/simulate)', () => {
    it('protège les routes par JWT (401/403) et exécute POST /simulate et /api/simulate', async () => {
      const originalQuery = pool.query.bind(pool);
      pool.query = async (sql, params) => {
        if (sql.includes('FROM class') && params?.[0] === 3) {
          return { rows: [SAMPLE_SNIPER_ROW] };
        }
        if (sql.includes('FROM class') && params?.[0] === 1) {
          return { rows: [SAMPLE_GUERRIER_ROW] };
        }
        return { rows: [] };
      };

      const validToken = jwt.sign(
        { player_id: 7, username: 'CyberPilot' },
        JWT_SECRET,
        { expiresIn: '1h' }
      );

      const server = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });

      try {
        const { port } = server.address();
        const baseUrl = `http://127.0.0.1:${port}`;

        const noAuth = await sendHttpRequest(
          baseUrl,
          'POST',
          '/api/simulate',
          {
            body: { bot1: { code: 'g.attack()' }, bot2: { code: 'g.wait()' } },
          }
        );
        assert.equal(noAuth.status, 401);

        const badAuth = await sendHttpRequest(
          baseUrl,
          'POST',
          '/simulate',
          {
            token: 'invalid.jwt.token',
            body: { bot1: { code: 'g.attack()' }, bot2: { code: 'g.wait()' } },
          }
        );
        assert.equal(badAuth.status, 403);

        const badPayload = await sendHttpRequest(
          baseUrl,
          'POST',
          '/api/simulate',
          {
            token: validToken,
            body: { bot1: { code: '' }, bot2: { code: 'g.wait()' } },
          }
        );
        assert.equal(badPayload.status, 400);

        const okApi = await sendHttpRequest(
          baseUrl,
          'POST',
          '/api/simulate',
          {
            token: validToken,
            body: {
              bot1: { code: 'g.snipe()', class_id: 3, name: 'SniperBot' },
              bot2: { code: 'g.wait()', class_id: 1, name: 'DummyBot' },
            },
          }
        );
        assert.equal(okApi.status, 200);
        assert.equal(okApi.body.mode, 'internal');
        assert.equal(okApi.body.winner.id, 'bot1');
        assert.equal(okApi.body.log.metadata.bots[0].class, 'Sniper');

        const okDirect = await sendHttpRequest(
          baseUrl,
          'POST',
          '/simulate',
          {
            token: validToken,
            body: {
              code1: 'g.move(); g.attack()',
              code2: 'g.wait()',
            },
          }
        );
        assert.equal(okDirect.status, 200);
        assert.equal(okDirect.body.finishReason, 'ELIMINATION');
      } finally {
        pool.query = originalQuery;
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });
});
