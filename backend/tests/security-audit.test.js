import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as authModule from '../middleware/auth.js';
import {
  normalizeSimulationPayload,
  SimulationError,
} from '../services/simulationService.js';

process.env.NODE_ENV = 'test';
const { app } = await import('../index.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const sandboxIntegrationPath = path.resolve(
  __dirname,
  'integration/sandbox.integration.test.js'
);

function sendRawHttp(
  baseUrl,
  method,
  pathname,
  { headers = {}, rawBody } = {}
) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = data ? JSON.parse(data) : null;
        } catch {
          parsed = null;
        }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          raw: data,
          body: parsed,
        });
      });
    });
    req.on('error', reject);
    if (rawBody !== undefined) {
      req.write(rawBody);
    }
    req.end();
  });
}

describe('Lot 4 - Issue #67 : Audit sécurité REST, JWT & Sandbox', () => {
  describe('resolveJwtSecret (middleware/auth.js)', () => {
    it('est exportée et refuse les secrets absents, faibles ou par défaut en production', () => {
      assert.equal(typeof authModule.resolveJwtSecret, 'function');

      assert.throws(() => {
        authModule.resolveJwtSecret({ NODE_ENV: 'production' });
      }, /JWT_SECRET/);

      assert.throws(() => {
        authModule.resolveJwtSecret({
          NODE_ENV: 'production',
          JWT_SECRET: 'too_short_secret',
        });
      }, /JWT_SECRET/);

      assert.throws(() => {
        authModule.resolveJwtSecret({
          NODE_ENV: 'production',
          JWT_SECRET: 'codearena_super_secret_jwt_key_a_changer_en_production',
        });
      }, /JWT_SECRET/);

      const strongSecret = 'a'.repeat(48);
      assert.equal(
        authModule.resolveJwtSecret({
          NODE_ENV: 'production',
          JWT_SECRET: strongSecret,
        }),
        strongSecret
      );

      assert.ok(authModule.resolveJwtSecret({ NODE_ENV: 'test' }).length > 10);
    });
  });

  describe('Durcissement Express & routes Auth', () => {
    it('active trust proxy, désactive x-powered-by et injecte les en-têtes de sécurité', async () => {
      assert.equal(app.get('trust proxy'), 1);

      const server = await new Promise((resolve) => {
        const s = app.listen(0, () => resolve(s));
      });
      try {
        const { port } = server.address();
        const res = await sendRawHttp(
          `http://127.0.0.1:${port}`,
          'GET',
          '/health'
        );

        assert.equal(res.headers['x-powered-by'], undefined);
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
        assert.equal(res.headers['x-frame-options'], 'SAMEORIGIN');
        assert.equal(
          res.headers['referrer-policy'],
          'strict-origin-when-cross-origin'
        );
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it('renvoie HTTP 400 JSON sur JSON malformé, body absent ou mot de passe > 128 caractères', async () => {
      const server = await new Promise((resolve) => {
        const s = app.listen(0, () => resolve(s));
      });
      try {
        const { port } = server.address();
        const baseUrl = `http://127.0.0.1:${port}`;

        const badJson = await sendRawHttp(baseUrl, 'POST', '/auth/login', {
          headers: { 'Content-Type': 'application/json' },
          rawBody: '{"identifier": "broken',
        });
        assert.equal(badJson.status, 400);
        assert.ok(badJson.body?.error);

        const emptyRegister = await sendRawHttp(
          baseUrl,
          'POST',
          '/auth/register'
        );
        assert.equal(emptyRegister.status, 400);
        assert.ok(emptyRegister.body?.error);

        const emptyLogin = await sendRawHttp(baseUrl, 'POST', '/auth/login');
        assert.equal(emptyLogin.status, 400);
        assert.ok(emptyLogin.body?.error);

        const longPasswordRes = await sendRawHttp(
          baseUrl,
          'POST',
          '/auth/register',
          {
            headers: { 'Content-Type': 'application/json' },
            rawBody: JSON.stringify({
              username: 'SecureUser',
              email: 'secure@example.com',
              password: 'x'.repeat(200),
            }),
          }
        );
        assert.equal(longPasswordRes.status, 400);
        assert.ok(longPasswordRes.body?.error);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it('désactive /api-docs en NODE_ENV=production sauf ENABLE_SWAGGER=true', async () => {
      const prevEnv = process.env.NODE_ENV;
      const prevSwagger = process.env.ENABLE_SWAGGER;
      process.env.NODE_ENV = 'production';
      delete process.env.ENABLE_SWAGGER;

      const server = await new Promise((resolve) => {
        const s = app.listen(0, () => resolve(s));
      });
      try {
        const { port } = server.address();
        const baseUrl = `http://127.0.0.1:${port}`;

        const docsRes = await sendRawHttp(baseUrl, 'GET', '/api-docs');
        assert.equal(docsRes.status, 404);

        const jsonRes = await sendRawHttp(
          baseUrl,
          'GET',
          '/api-docs/swagger.json'
        );
        assert.equal(jsonRes.status, 404);
      } finally {
        process.env.NODE_ENV = prevEnv;
        if (prevSwagger !== undefined) {
          process.env.ENABLE_SWAGGER = prevSwagger;
        }
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  describe('Validation des entrées Simulation', () => {
    it('rejette matchId > 100 caractères et className > 50 caractères', () => {
      assert.throws(
        () =>
          normalizeSimulationPayload({
            code1: 'def on_tick(g):\n    g.wait()',
            code2: 'def on_tick(g):\n    g.wait()',
            matchId: 'm'.repeat(101),
          }),
        (err) => err instanceof SimulationError && err.statusCode === 400
      );

      assert.throws(
        () =>
          normalizeSimulationPayload({
            bot1: {
              code: 'def on_tick(g):\n    g.wait()',
              class: 'C'.repeat(51),
            },
            bot2: {
              code: 'def on_tick(g):\n    g.wait()',
            },
          }),
        (err) => err instanceof SimulationError && err.statusCode === 400
      );
    });
  });

  describe('Couverture des tests d’intrusion Sandbox Docker', () => {
    it('inclut les scénarios PidsLimit, output flood et tentative d’évasion Python', () => {
      const content = fs.readFileSync(sandboxIntegrationPath, 'utf8');
      assert.ok(content.includes('PidsLimit') || content.includes('pids'));
      assert.ok(content.includes('SANDBOX_OUTPUT_LIMIT_EXCEEDED'));
      assert.ok(content.includes('__subclasses__'));
    });
  });
});
