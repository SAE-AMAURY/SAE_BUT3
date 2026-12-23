import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { authenticateToken, JWT_SECRET } from '../middleware/auth.js';
import {
  clearRevocations,
  hashRefreshToken,
  signAccessToken,
  revokeTokenJti,
  revokeAllUserTokens,
  isTokenRevoked,
  createAuthSessionService,
} from '../services/authSessionService.js';
import {
  createRefreshHandler,
  createLogoutHandler,
  createLogoutAllHandler,
  createDeleteAccountHandler,
} from '../routes/auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migration007Path = path.resolve(
  __dirname,
  '../db/migrations/007_auth_sessions_and_gdpr.sql'
);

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

describe('Lot 3 - Issue #170 : JWT refresh/révocation & suppression RGPD', () => {
  beforeEach(() => {
    clearRevocations();
  });

  it('définit la migration SQL 007 idempotente pour refresh_token et GDPR', () => {
    assert.equal(fs.existsSync(migration007Path), true);
    const sql = fs.readFileSync(migration007Path, 'utf8');
    assert.ok(sql.includes('is_deleted'));
    assert.ok(sql.includes('token_revoked_before'));
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS refresh_token'));
    assert.ok(sql.includes('token_hash'));
  });

  it('révoque un jti individuel ou toutes les sessions d’un utilisateur dans authenticateToken', () => {
    const token = signAccessToken(
      { player_id: 42, username: 'Pilot' },
      { jwtSecret: JWT_SECRET, expiresIn: '1h' }
    );
    const decoded = jwt.verify(token, JWT_SECRET);
    assert.ok(decoded.jti);
    assert.equal(isTokenRevoked(decoded), false);

    revokeTokenJti(decoded.jti, decoded.exp);
    const res = createMockRes();
    let nextCalled = false;
    authenticateToken(
      { headers: { authorization: `Bearer ${token}` } },
      res,
      () => {
        nextCalled = true;
      }
    );
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /révoqué/i);

    const token2 = signAccessToken(
      { player_id: 42, username: 'Pilot' },
      { jwtSecret: JWT_SECRET, expiresIn: '1h' }
    );
    revokeAllUserTokens(42, Date.now() + 1000);
    const decoded2 = jwt.verify(token2, JWT_SECRET);
    assert.equal(isTokenRevoked(decoded2), true);
  });

  it('effectue la rotation de refresh token (hash SHA-256 uniquement) et refuse la réutilisation', async () => {
    const tokens = new Map();
    let seq = 1;
    const db = {
      async query(sql, params) {
        const norm = sql.replace(/\s+/g, ' ').trim();
        if (norm.startsWith('INSERT INTO refresh_token')) {
          const [playerId, hash, expiresAt] = params;
          tokens.set(hash, {
            token_id: seq++,
            player_id: playerId,
            token_hash: hash,
            expires_at: expiresAt,
            revoked_at: null,
            username: 'Alpha',
            email: 'a@example.com',
            elo_rank: 1000,
            is_deleted: false,
          });
          return { rows: [] };
        }
        if (norm.includes('FROM refresh_token rt')) {
          const row = tokens.get(params[0]);
          return { rows: row ? [row] : [] };
        }
        if (norm.startsWith('UPDATE refresh_token')) {
          for (const row of tokens.values()) {
            if (row.token_id === params[0] || row.token_hash === params[0]) {
              row.revoked_at = new Date().toISOString();
            }
          }
          return { rows: [] };
        }
        return { rows: [] };
      },
    };

    const service = createAuthSessionService({ db, jwtSecret: JWT_SECRET });
    const issued = await service.issueSession({
      player_id: 7,
      username: 'Alpha',
    });
    assert.equal(tokens.has(issued.refreshToken), false);
    assert.equal(tokens.has(hashRefreshToken(issued.refreshToken)), true);

    const rotated = await service.rotateRefreshToken(issued.refreshToken);
    assert.ok(rotated);
    assert.notEqual(rotated.refreshToken, issued.refreshToken);

    const reused = await service.rotateRefreshToken(issued.refreshToken);
    assert.equal(reused, null);
  });

  it('anonymise le compte RGPD en transaction sans supprimer les matchs', async () => {
    const executed = [];
    const client = {
      async query(sql) {
        const norm = sql.replace(/\s+/g, ' ').trim();
        executed.push(norm);
        if (norm.includes('SELECT player_id, is_deleted')) {
          return { rows: [{ player_id: 9, is_deleted: false }] };
        }
        return { rows: [] };
      },
      release() {},
    };
    const db = {
      async connect() {
        return client;
      },
      async query() {
        return { rows: [] };
      },
    };

    const service = createAuthSessionService({ db, jwtSecret: JWT_SECRET });
    const outcome = await service.anonymizeAccount(9);
    assert.deepEqual(outcome, {
      anonymized: true,
      player_id: 9,
      anonymized_username: 'deleted_user_9',
    });
    assert.ok(executed.includes('BEGIN'));
    assert.ok(executed.includes('COMMIT'));
    assert.ok(executed.some((s) => s.includes('DELETE FROM script')));
    assert.ok(executed.some((s) => s.includes('DELETE FROM refresh_token')));
    assert.equal(
      executed.some((s) => s.includes('DELETE FROM match')),
      false
    );
  });

  it('expose les handlers refresh, logout, logout-all et delete account', async () => {
    const fakeService = {
      async rotateRefreshToken(tok) {
        return tok === 'ok'
          ? { token: 'new_a', refreshToken: 'new_r', expiresIn: '1h' }
          : null;
      },
      async revokeSession() {
        return { revoked: true };
      },
      async revokeAllSessions() {
        return { revokedAll: true };
      },
      async anonymizeAccount(id) {
        return id === 10
          ? { anonymized: true, player_id: 10 }
          : { anonymized: false, reason: 'NOT_FOUND' };
      },
    };

    const r400 = createMockRes();
    await createRefreshHandler(fakeService)({ body: {} }, r400);
    assert.equal(r400.statusCode, 400);

    const r401 = createMockRes();
    await createRefreshHandler(fakeService)(
      { body: { refreshToken: 'x' } },
      r401
    );
    assert.equal(r401.statusCode, 401);

    const r200 = createMockRes();
    await createRefreshHandler(fakeService)(
      { body: { refreshToken: 'ok' } },
      r200
    );
    assert.equal(r200.statusCode, 200);
    assert.equal(r200.body.refreshToken, 'new_r');

    const outRes = createMockRes();
    await createLogoutHandler(fakeService)(
      { body: {}, user: { jti: 'j1' } },
      outRes
    );
    assert.equal(outRes.statusCode, 200);

    const allRes = createMockRes();
    await createLogoutAllHandler(fakeService)(
      { user: { player_id: 10 } },
      allRes
    );
    assert.equal(allRes.statusCode, 200);

    const delOk = createMockRes();
    await createDeleteAccountHandler(fakeService)(
      { user: { player_id: 10 } },
      delOk
    );
    assert.equal(delOk.statusCode, 200);

    const del404 = createMockRes();
    await createDeleteAccountHandler(fakeService)(
      { user: { player_id: 99 } },
      del404
    );
    assert.equal(del404.statusCode, 404);
  });
});
