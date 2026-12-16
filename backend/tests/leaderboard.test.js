import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import * as authModule from '../middleware/auth.js';
import {
  formatLeaderboardRow,
  createGetLeaderboardHandler,
} from '../routes/leaderboard.js';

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

describe('Sprint 10 - Issue #57 : Route classement GET /leaderboard', () => {
  describe('Middleware optionalAuthenticateToken', () => {
    it('laisse passer sans token ou avec token invalide (req.user = null) et injecte req.user si JWT valide', () => {
      assert.equal(typeof authModule.optionalAuthenticateToken, 'function');

      let called = false;
      const reqMissing = { headers: {} };
      authModule.optionalAuthenticateToken(reqMissing, {}, () => {
        called = true;
      });
      assert.equal(called, true);
      assert.equal(reqMissing.user, null);

      called = false;
      const reqInvalid = { headers: { authorization: 'Bearer invalid.jwt' } };
      authModule.optionalAuthenticateToken(reqInvalid, {}, () => {
        called = true;
      });
      assert.equal(called, true);
      assert.equal(reqInvalid.user, null);

      called = false;
      const token = jwt.sign(
        { player_id: 10, username: 'Alpha' },
        authModule.JWT_SECRET,
        { expiresIn: '1h' }
      );
      const reqValid = { headers: { authorization: `Bearer ${token}` } };
      authModule.optionalAuthenticateToken(reqValid, {}, () => {
        called = true;
      });
      assert.equal(called, true);
      assert.equal(reqValid.user.player_id, 10);
    });
  });

  describe('formatLeaderboardRow & createGetLeaderboardHandler', () => {
    it('normalise les statistiques et calcule win_rate', () => {
      assert.deepEqual(
        formatLeaderboardRow({
          rank: '1',
          player_id: 10,
          username: 'Alpha',
          elo_rank: 1240,
          wins: '7',
          losses: '2',
          draws: '1',
          matches_played: '10',
        }),
        {
          rank: 1,
          player_id: 10,
          username: 'Alpha',
          elo_rank: 1240,
          wins: 7,
          losses: 2,
          draws: 1,
          matches_played: 10,
          win_rate: 70,
        }
      );

      assert.equal(
        formatLeaderboardRow({
          rank: 2,
          player_id: 20,
          username: 'Rookie',
          elo_rank: 1000,
          wins: 0,
          losses: 0,
          draws: 0,
          matches_played: 0,
        }).win_rate,
        0
      );
    });

    it('rejette page ou limit invalides avec HTTP 400 sans requêter la DB', async () => {
      let queryCount = 0;
      const db = {
        async query() {
          queryCount += 1;
          return { rows: [] };
        },
      };
      const handler = createGetLeaderboardHandler(db);

      for (const query of [
        { page: '0' },
        { page: '-2' },
        { page: 'abc' },
        { limit: '0' },
        { limit: '101' },
        { limit: '1.5' },
      ]) {
        const res = createMockRes();
        await handler({ query, user: null }, res);
        assert.equal(res.statusCode, 400);
      }

      assert.equal(queryCount, 0);
    });

    it('retourne le classement paginé, myRank si connecté et toutes requêtes SQL paramétrées', async () => {
      const queries = [];
      const allRanked = [
        {
          rank: 1,
          player_id: 30,
          username: 'Gamma',
          elo_rank: 1320,
          wins: 8,
          losses: 2,
          draws: 0,
          matches_played: 10,
        },
        {
          rank: 2,
          player_id: 10,
          username: 'Alpha',
          elo_rank: 1180,
          wins: 5,
          losses: 3,
          draws: 2,
          matches_played: 10,
        },
        {
          rank: 3,
          player_id: 20,
          username: 'Beta',
          elo_rank: 950,
          wins: 1,
          losses: 4,
          draws: 0,
          matches_played: 5,
        },
      ];

      const db = {
        async query(sql, params = []) {
          const normalized = sql.replace(/\s+/g, ' ').trim();
          queries.push({ sql: normalized, params });

          if (normalized.includes('COUNT(*)')) {
            return { rows: [{ total: allRanked.length }] };
          }
          if (normalized.includes('WHERE player_id = $1')) {
            const target = allRanked.find(
              (r) => r.player_id === Number(params[0])
            );
            return { rows: target ? [target] : [] };
          }
          const limit = Number(params[0]);
          const offset = Number(params[1]);
          return { rows: allRanked.slice(offset, offset + limit) };
        },
      };

      const handler = createGetLeaderboardHandler(db);

      // Requête anonyme page 1 limit 2 -> myRank: null
      const resAnon = createMockRes();
      await handler({ query: { page: '1', limit: '2' }, user: null }, resAnon);
      assert.equal(resAnon.statusCode, 200);
      assert.equal(resAnon.body.leaderboard.length, 2);
      assert.equal(resAnon.body.leaderboard[0].username, 'Gamma');
      assert.deepEqual(resAnon.body.pagination, {
        page: 1,
        limit: 2,
        total: 3,
        totalPages: 2,
      });
      assert.equal(resAnon.body.myRank, null);

      // Requête authentifiée joueur 20 sur page 1 -> myRank donne rang 3
      const resAuth = createMockRes();
      await handler(
        { query: { page: '1', limit: '2' }, user: { player_id: 20 } },
        resAuth
      );
      assert.equal(resAuth.statusCode, 200);
      assert.equal(resAuth.body.myRank.rank, 3);
      assert.equal(resAuth.body.myRank.player_id, 20);
      assert.equal(resAuth.body.myRank.win_rate, 20);

      for (const q of queries.filter((x) => x.params.length > 0)) {
        assert.match(q.sql, /\$1/);
      }
    });

    it('renvoie HTTP 500 sans fuite technique si PostgreSQL échoue', async () => {
      const db = {
        async query() {
          throw new Error('PG password leak');
        },
      };
      const handler = createGetLeaderboardHandler(db);
      const res = createMockRes();
      await handler({ query: {}, user: null }, res);
      assert.equal(res.statusCode, 500);
      assert.ok(!JSON.stringify(res.body).includes('PG password leak'));
    });
  });
});
