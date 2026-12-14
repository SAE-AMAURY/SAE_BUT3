import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createRateLimiter,
  createDefaultRateLimiters,
} from '../middleware/rateLimit.js';

function createMockReq(ip = '192.0.2.10', extra = {}) {
  return {
    ip,
    socket: { remoteAddress: ip },
    headers: {},
    ...extra,
  };
}

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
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

describe('Lot 4 - Issue #67 : Middleware de rate-limiting', () => {
  it('autorise jusqu’à max requêtes dans la fenêtre et positionne les en-têtes X-RateLimit-*', () => {
    let nowMs = 1_000_000;
    const limiter = createRateLimiter({
      windowMs: 60_000,
      max: 3,
      now: () => nowMs,
    });

    for (let i = 0; i < 3; i += 1) {
      const req = createMockReq('203.0.113.5');
      const res = createMockRes();
      let nextCalled = false;
      limiter(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true);
      assert.equal(res.headers['x-ratelimit-limit'], '3');
      assert.equal(res.headers['x-ratelimit-remaining'], String(2 - i));
      assert.ok(Number(res.headers['x-ratelimit-reset']) > 0);
    }
  });

  it('bloque la requête max + 1 avec HTTP 429, Retry-After et un message JSON', () => {
    let nowMs = 2_000_000;
    const limiter = createRateLimiter({
      windowMs: 60_000,
      max: 2,
      message: 'Quota dépassé.',
      now: () => nowMs,
    });

    for (let i = 0; i < 2; i += 1) {
      const res = createMockRes();
      limiter(createMockReq('203.0.113.8'), res, () => {});
    }

    const blockedRes = createMockRes();
    let nextCalled = false;
    limiter(createMockReq('203.0.113.8'), blockedRes, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(blockedRes.statusCode, 429);
    assert.equal(blockedRes.body?.error, 'Quota dépassé.');
    assert.ok(Number(blockedRes.headers['retry-after']) > 0);
    assert.equal(blockedRes.headers['x-ratelimit-remaining'], '0');
  });

  it('isole les quotas par clé IP ou keyGenerator personnalisé', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1 });

    const resA1 = createMockRes();
    let nextA1 = false;
    limiter(createMockReq('198.51.100.1'), resA1, () => {
      nextA1 = true;
    });
    assert.equal(nextA1, true);

    const resA2 = createMockRes();
    let nextA2 = false;
    limiter(createMockReq('198.51.100.1'), resA2, () => {
      nextA2 = true;
    });
    assert.equal(nextA2, false);
    assert.equal(resA2.statusCode, 429);

    const resB1 = createMockRes();
    let nextB1 = false;
    limiter(createMockReq('198.51.100.2'), resB1, () => {
      nextB1 = true;
    });
    assert.equal(nextB1, true);
  });

  it('réinitialise le compteur une fois la fenêtre windowMs écoulée', () => {
    let nowMs = 5_000_000;
    const limiter = createRateLimiter({
      windowMs: 10_000,
      max: 1,
      now: () => nowMs,
    });

    const res1 = createMockRes();
    limiter(createMockReq('198.51.100.9'), res1, () => {});

    const resBlocked = createMockRes();
    limiter(createMockReq('198.51.100.9'), resBlocked, () => {});
    assert.equal(resBlocked.statusCode, 429);

    nowMs += 10_001;
    const resReset = createMockRes();
    let nextAfterReset = false;
    limiter(createMockReq('198.51.100.9'), resReset, () => {
      nextAfterReset = true;
    });
    assert.equal(nextAfterReset, true);
    assert.equal(resReset.statusCode, 200);
  });

  it('purge les entrées expirées au-delà de maxEntries', () => {
    let nowMs = 10_000_000;
    const limiter = createRateLimiter({
      windowMs: 5_000,
      max: 1,
      maxEntries: 2,
      now: () => nowMs,
    });

    limiter(createMockReq('10.0.0.1'), createMockRes(), () => {});
    limiter(createMockReq('10.0.0.2'), createMockRes(), () => {});

    nowMs += 6_000;
    const res3 = createMockRes();
    let next3 = false;
    limiter(createMockReq('10.0.0.3'), res3, () => {
      next3 = true;
    });
    assert.equal(next3, true);
  });

  it('respecte l’option skip(req) lorsqu’elle retourne true', () => {
    const limiter = createRateLimiter({
      windowMs: 60_000,
      max: 1,
      skip: (req) => req.headers['x-bypass'] === '1',
    });

    for (let i = 0; i < 5; i += 1) {
      const res = createMockRes();
      let nextCalled = false;
      limiter(
        createMockReq('198.51.100.42', { headers: { 'x-bypass': '1' } }),
        res,
        () => {
          nextCalled = true;
        }
      );
      assert.equal(nextCalled, true);
      assert.equal(res.statusCode, 200);
    }
  });

  it('createDefaultRateLimiters retourne des limiters configurables via env', () => {
    const limiters = createDefaultRateLimiters({
      NODE_ENV: 'production',
      RATE_LIMIT_WINDOW_MS: '30000',
      RATE_LIMIT_AUTH_MAX: '2',
      RATE_LIMIT_SIMULATE_MAX: '1',
      RATE_LIMIT_API_MAX: '5',
    });

    assert.equal(typeof limiters.authLimiter, 'function');
    assert.equal(typeof limiters.simulateLimiter, 'function');
    assert.equal(typeof limiters.apiLimiter, 'function');

    const resSim1 = createMockRes();
    limiters.simulateLimiter(createMockReq('203.0.113.99'), resSim1, () => {});
    const resSim2 = createMockRes();
    limiters.simulateLimiter(createMockReq('203.0.113.99'), resSim2, () => {});
    assert.equal(resSim2.statusCode, 429);
  });
});
