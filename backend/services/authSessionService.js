import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { pool } from '../db/pool.js';

/**
 * Gestion du cycle de vie JWT (expiration, refresh, révocation)
 * et anonymisation RGPD du compte (Issue #170).
 */

export const DEFAULT_ACCESS_TOKEN_TTL = '1h';
export const DEFAULT_REFRESH_TOKEN_DAYS = 7;

const revokedJtis = new Map(); // jti => expiresAtMs
const revokedBeforeByUser = new Map(); // playerId => revokedAtMs

export function hashRefreshToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export function generateRefreshToken() {
  return crypto.randomBytes(48).toString('hex');
}

export function resolveAccessTokenTtl(env = process.env) {
  const raw = env?.JWT_ACCESS_EXPIRES_IN;
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  return DEFAULT_ACCESS_TOKEN_TTL;
}

export function resolveRefreshTokenDays(env = process.env) {
  const raw = Number(env?.JWT_REFRESH_DAYS);
  if (Number.isInteger(raw) && raw > 0 && raw <= 90) {
    return raw;
  }
  return DEFAULT_REFRESH_TOKEN_DAYS;
}

export function pruneExpiredRevocations(nowMs = Date.now()) {
  for (const [jti, expMs] of revokedJtis.entries()) {
    if (expMs <= nowMs) {
      revokedJtis.delete(jti);
    }
  }
}

export function revokeTokenJti(jti, expEpochSec = null, nowMs = Date.now()) {
  if (typeof jti !== 'string' || !jti) {
    return;
  }
  const fallbackMs = nowMs + 24 * 60 * 60 * 1000;
  const expMs =
    typeof expEpochSec === 'number' && Number.isFinite(expEpochSec)
      ? expEpochSec * 1000
      : fallbackMs;
  revokedJtis.set(jti, expMs);
  pruneExpiredRevocations(nowMs);
}

export function revokeAllUserTokens(playerId, revokedAtMs = Date.now()) {
  const id = Number(playerId);
  if (!Number.isInteger(id) || id <= 0) {
    return;
  }
  revokedBeforeByUser.set(id, revokedAtMs);
}

export function isTokenRevoked(decoded, nowMs = Date.now()) {
  if (!decoded || typeof decoded !== 'object') {
    return false;
  }
  pruneExpiredRevocations(nowMs);
  if (decoded.jti && revokedJtis.has(decoded.jti)) {
    return true;
  }
  const userId = Number(decoded.player_id);
  const revokedBefore = revokedBeforeByUser.get(userId);
  if (revokedBefore !== undefined && typeof decoded.iat === 'number') {
    if (decoded.iat * 1000 < revokedBefore) {
      return true;
    }
  }
  return false;
}

export function clearRevocations() {
  revokedJtis.clear();
  revokedBeforeByUser.clear();
}

export function signAccessToken(
  user,
  { jwtSecret, expiresIn = DEFAULT_ACCESS_TOKEN_TTL } = {}
) {
  return jwt.sign(
    {
      player_id: user.player_id,
      username: user.username,
      jti: crypto.randomUUID(),
    },
    jwtSecret,
    { expiresIn }
  );
}

/**
 * Construit le service de sessions persistées (refresh tokens hachés SHA-256)
 * et d'anonymisation RGPD transactionnelle.
 */
export function createAuthSessionService({
  db = pool,
  jwtSecret,
  env = process.env,
} = {}) {
  const accessTtl = resolveAccessTokenTtl(env);
  const refreshDays = resolveRefreshTokenDays(env);

  async function issueSession(user, queryRunner = db) {
    const token = signAccessToken(user, { jwtSecret, expiresIn: accessTtl });
    const refreshToken = generateRefreshToken();
    const tokenHash = hashRefreshToken(refreshToken);
    const expiresAt = new Date(
      Date.now() + refreshDays * 24 * 60 * 60 * 1000
    ).toISOString();

    await queryRunner.query(
      `INSERT INTO refresh_token (player_id, token_hash, expires_at)
       VALUES ($1, $2, $3)`,
      [user.player_id, tokenHash, expiresAt]
    );

    return {
      token,
      refreshToken,
      expiresIn: accessTtl,
    };
  }

  async function rotateRefreshToken(rawRefreshToken) {
    if (typeof rawRefreshToken !== 'string' || !rawRefreshToken.trim()) {
      return null;
    }
    const tokenHash = hashRefreshToken(rawRefreshToken.trim());

    const res = await db.query(
      `SELECT rt.token_id, rt.player_id, rt.expires_at, rt.revoked_at,
              u.username, u.email, u.elo_rank, u.is_deleted
       FROM refresh_token rt
       JOIN "user" u ON u.player_id = rt.player_id
       WHERE rt.token_hash = $1`,
      [tokenHash]
    );
    const row = res.rows[0];
    if (!row) {
      return null;
    }
    if (row.revoked_at || row.is_deleted) {
      return null;
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      return null;
    }

    await db.query(
      `UPDATE refresh_token
       SET revoked_at = CURRENT_TIMESTAMP
       WHERE token_id = $1`,
      [row.token_id]
    );

    const user = {
      player_id: row.player_id,
      username: row.username,
      email: row.email,
      elo_rank: row.elo_rank,
    };
    const nextSession = await issueSession(user);
    return {
      ...nextSession,
      user,
    };
  }

  async function revokeSession({
    rawRefreshToken = null,
    decodedAccessToken = null,
  } = {}) {
    if (decodedAccessToken?.jti) {
      revokeTokenJti(decodedAccessToken.jti, decodedAccessToken.exp);
    }
    if (typeof rawRefreshToken === 'string' && rawRefreshToken.trim()) {
      const tokenHash = hashRefreshToken(rawRefreshToken.trim());
      await db.query(
        `UPDATE refresh_token
         SET revoked_at = CURRENT_TIMESTAMP
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [tokenHash]
      );
    }
    return { revoked: true };
  }

  async function revokeAllSessions(playerId) {
    const id = Number(playerId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error('playerId invalide.');
    }
    revokeAllUserTokens(id, Date.now());
    await db.query(
      `UPDATE refresh_token
       SET revoked_at = CURRENT_TIMESTAMP
       WHERE player_id = $1 AND revoked_at IS NULL`,
      [id]
    );
    await db.query(
      `UPDATE "user"
       SET token_revoked_before = CURRENT_TIMESTAMP
       WHERE player_id = $1`,
      [id]
    );
    return { revokedAll: true, player_id: id };
  }

  async function anonymizeAccount(playerId) {
    const id = Number(playerId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error('playerId invalide.');
    }

    const client = await db.connect();
    try {
      await client.query('BEGIN');

      const existing = await client.query(
        `SELECT player_id, is_deleted
         FROM "user"
         WHERE player_id = $1
         FOR UPDATE`,
        [id]
      );
      if (existing.rows.length === 0) {
        await client.query('ROLLBACK');
        return { anonymized: false, reason: 'NOT_FOUND' };
      }
      if (existing.rows[0].is_deleted) {
        await client.query('ROLLBACK');
        return { anonymized: false, reason: 'ALREADY_DELETED' };
      }

      const anonymizedUsername = `deleted_user_${id}`;
      const anonymizedEmail = `deleted_${id}@anonymized.local`;

      await client.query(
        `UPDATE "user"
         SET username = $2,
             email = $3,
             password = '!ANONYMIZED!',
             selected_class_id = NULL,
             is_deleted = TRUE,
             deleted_at = CURRENT_TIMESTAMP,
             token_revoked_before = CURRENT_TIMESTAMP
         WHERE player_id = $1`,
        [id, anonymizedUsername, anonymizedEmail]
      );

      await client.query('DELETE FROM script WHERE player_id = $1', [id]);
      await client.query('DELETE FROM refresh_token WHERE player_id = $1', [
        id,
      ]);

      await client.query('COMMIT');
      revokeAllUserTokens(id, Date.now() + 1);

      return {
        anonymized: true,
        player_id: id,
        anonymized_username: anonymizedUsername,
      };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore les erreurs secondaires de rollback
      }
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    issueSession,
    rotateRefreshToken,
    revokeSession,
    revokeAllSessions,
    anonymizeAccount,
  };
}
