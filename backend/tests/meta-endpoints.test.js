import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createGetProfileHandler,
  createGetMatchHistoryHandler,
  createGetMatchRoundsHandler,
  createGetMyMissionsHandler,
} from '../routes/meta.js';

process.env.NODE_ENV = 'test';
const { app } = await import('../index.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const swaggerPath = path.resolve(__dirname, '../swagger.json');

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

describe('Sprint 11 - Issue #103 : Endpoints Profil, Historique/Replays et Progression missions', () => {
  describe('GET /api/profile (createGetProfileHandler)', () => {
    it('retourne identité, ELO, stats V/D/N et classes débloquées (ou 404 / 500)', async () => {
      const queries = [];
      const db = {
        async query(sql, params = []) {
          const normalized = sql.replace(/\s+/g, ' ').trim();
          queries.push({ sql: normalized, params });

          if (normalized.includes('FROM "user" WHERE player_id = $1')) {
            if (Number(params[0]) === 999) return { rows: [] };
            return {
              rows: [
                {
                  player_id: 10,
                  username: 'Alpha',
                  email: 'alpha@codearena.fr',
                  elo_rank: 1140,
                  selected_class_id: 2,
                },
              ],
            };
          }

          if (normalized.includes('FROM match')) {
            return {
              rows: [
                { wins: '4', losses: '2', draws: '1', matches_played: '7' },
              ],
            };
          }

          if (normalized.includes('FROM class')) {
            return {
              rows: [
                {
                  class_id: 1,
                  name: 'Guerrier',
                  description: 'Polyvalent',
                  base_health: 100,
                  base_range: 1,
                  base_damage: 25,
                  base_action_points: 3,
                  required_mission_id: null,
                  unlock_date: null,
                },
                {
                  class_id: 2,
                  name: 'Tank',
                  description: 'Robuste',
                  base_health: 160,
                  base_range: 1,
                  base_damage: 20,
                  base_action_points: 2,
                  required_mission_id: 1,
                  unlock_date: '2026-12-10T10:00:00.000Z',
                },
              ],
            };
          }

          throw new Error(`Requête inattendue : ${normalized}`);
        },
      };

      const handler = createGetProfileHandler(db);

      const resOk = createMockRes();
      await handler({ user: { player_id: 10 } }, resOk);
      assert.equal(resOk.statusCode, 200);
      assert.equal(resOk.body.user.username, 'Alpha');
      assert.equal(resOk.body.user.elo_rank, 1140);
      assert.deepEqual(resOk.body.stats, {
        wins: 4,
        losses: 2,
        draws: 1,
        matches_played: 7,
        win_rate: 57.1,
      });
      assert.equal(resOk.body.unlocked_classes.length, 2);

      const res404 = createMockRes();
      await handler({ user: { player_id: 999 } }, res404);
      assert.equal(res404.statusCode, 404);

      const failingHandler = createGetProfileHandler({
        async query() {
          throw new Error('DB fail');
        },
      });
      const res500 = createMockRes();
      await failingHandler({ user: { player_id: 10 } }, res500);
      assert.equal(res500.statusCode, 500);

      for (const q of queries) {
        assert.match(q.sql, /\$1/);
      }
    });
  });

  describe('GET /api/matches/history (createGetMatchHistoryHandler)', () => {
    it('valide la pagination et formate les matchs du point de vue du joueur connecté', async () => {
      const db = {
        async query(sql, params = []) {
          const normalized = sql.replace(/\s+/g, ' ').trim();
          if (normalized.includes('COUNT(*)')) {
            return { rows: [{ total: 2 }] };
          }
          return {
            rows: [
              {
                match_id: 501,
                player_1_id: 10,
                player_2_id: 20,
                score_p1: 2,
                score_p2: 1,
                winner_id: 10,
                status: 'FINISHED',
                p1_elo_before: 1000,
                p2_elo_before: 1000,
                p1_elo_delta: 16,
                p2_elo_delta: -16,
                match_date: '2026-12-14T11:00:00.000Z',
                finished_at: '2026-12-14T11:10:00.000Z',
                p1_username: 'Alpha',
                p2_username: 'Beta',
                p1_class_id: 1,
                p1_class_name: 'Guerrier',
                p2_class_id: 3,
                p2_class_name: 'Sniper',
              },
              {
                match_id: 500,
                player_1_id: 30,
                player_2_id: 10,
                score_p1: 1,
                score_p2: 1,
                winner_id: null,
                status: 'FINISHED',
                p1_elo_before: 1050,
                p2_elo_before: 1000,
                p1_elo_delta: -2,
                p2_elo_delta: 2,
                match_date: '2026-12-13T11:00:00.000Z',
                finished_at: '2026-12-13T11:10:00.000Z',
                p1_username: 'Gamma',
                p2_username: 'Alpha',
                p1_class_id: 2,
                p1_class_name: 'Tank',
                p2_class_id: 1,
                p2_class_name: 'Guerrier',
              },
            ],
          };
        },
      };

      const handler = createGetMatchHistoryHandler(db);

      const resBad = createMockRes();
      await handler({ user: { player_id: 10 }, query: { page: '-1' } }, resBad);
      assert.equal(resBad.statusCode, 400);

      const resOk = createMockRes();
      await handler(
        { user: { player_id: 10 }, query: { page: '1', limit: '10' } },
        resOk
      );
      assert.equal(resOk.statusCode, 200);
      assert.equal(resOk.body.matches.length, 2);
      assert.equal(resOk.body.matches[0].result, 'WIN');
      assert.deepEqual(resOk.body.matches[0].scores, { my: 2, opponent: 1 });
      assert.deepEqual(resOk.body.matches[0].elo, {
        before: 1000,
        after: 1016,
        delta: 16,
      });
      assert.equal(resOk.body.matches[0].opponent.username, 'Beta');
      assert.equal(resOk.body.matches[1].result, 'DRAW');
      assert.equal(resOk.body.matches[1].my_class.name, 'Guerrier');
      assert.equal(resOk.body.pagination.total, 2);
    });
  });

  describe('GET /api/matches/:id/rounds (createGetMatchRoundsHandler)', () => {
    it('valide l’accès participant (400 / 404 / 403) et retourne les rounds + replay_log', async () => {
      const sampleMatch = {
        match_id: 501,
        player_1_id: 10,
        player_2_id: 20,
        score_p1: 2,
        score_p2: 0,
        status: 'FINISHED',
        winner_id: 10,
      };
      const sampleRounds = [
        {
          round_id: 1,
          match_id: 501,
          round_number: 1,
          winner_id: 10,
          finish_reason: 'ELIMINATION',
          replay_log: { metadata: {}, rounds: [], result: {} },
        },
      ];

      const matchRepo = {
        async getMatchById(id) {
          return id === 501 ? sampleMatch : null;
        },
        async getMatchRounds(id) {
          return id === 501 ? sampleRounds : [];
        },
      };

      const handler = createGetMatchRoundsHandler(null, matchRepo);

      const resBad = createMockRes();
      await handler({ user: { player_id: 10 }, params: { id: 'abc' } }, resBad);
      assert.equal(resBad.statusCode, 400);

      const res404 = createMockRes();
      await handler({ user: { player_id: 10 }, params: { id: '999' } }, res404);
      assert.equal(res404.statusCode, 404);

      const res403 = createMockRes();
      await handler({ user: { player_id: 99 }, params: { id: '501' } }, res403);
      assert.equal(res403.statusCode, 403);

      const res200 = createMockRes();
      await handler({ user: { player_id: 20 }, params: { id: '501' } }, res200);
      assert.equal(res200.statusCode, 200);
      assert.equal(res200.body.match.match_id, 501);
      assert.equal(res200.body.rounds.length, 1);
      assert.equal(res200.body.rounds[0].finish_reason, 'ELIMINATION');
    });
  });

  describe('GET /api/missions/me (createGetMyMissionsHandler)', () => {
    it('retourne les missions avec progress_percent, conditional_class et reward_class', async () => {
      const fakeRepo = {
        async getPlayerMissions(playerId) {
          assert.equal(playerId, 10);
          return [
            {
              mission_id: 1,
              description: 'Remporter 3 victoires en duel',
              required_wins: 3,
              conditional_class_id: null,
              conditional_class_name: null,
              current_wins: 2,
              completed: false,
              completed_at: null,
              reward_class_id: 2,
              reward_class_name: 'Tank',
            },
          ];
        },
      };

      const handler = createGetMyMissionsHandler(null, fakeRepo);
      const res = createMockRes();
      await handler({ user: { player_id: 10 } }, res);

      assert.equal(res.statusCode, 200);
      assert.equal(res.body.missions.length, 1);
      assert.equal(res.body.missions[0].progress_percent, 67);
      assert.equal(res.body.missions[0].conditional_class, null);
      assert.deepEqual(res.body.missions[0].reward_class, {
        class_id: 2,
        name: 'Tank',
      });
    });
  });

  describe('Sécurité Express & Swagger', () => {
    it('protège les 4 routes /api/* par JWT (401) et expose les 5 nouvelles routes dans swagger.json', async () => {
      const server = await new Promise((resolve) => {
        const s = app.listen(0, () => resolve(s));
      });
      try {
        const { port } = server.address();
        for (const pathname of [
          '/api/profile',
          '/api/matches/history',
          '/api/matches/1/rounds',
          '/api/missions/me',
        ]) {
          const status = await new Promise((resolve, reject) => {
            http
              .get(`http://127.0.0.1:${port}${pathname}`, (res) => {
                res.resume();
                resolve(res.statusCode);
              })
              .on('error', reject);
          });
          assert.equal(status, 401);
        }
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }

      const swagger = JSON.parse(fs.readFileSync(swaggerPath, 'utf8'));
      for (const docPath of [
        '/api/leaderboard',
        '/api/profile',
        '/api/matches/history',
        '/api/matches/{id}/rounds',
        '/api/missions/me',
      ]) {
        assert.ok(
          swagger.paths[docPath],
          `Chemin absent de swagger.json : ${docPath}`
        );
      }
    });
  });
});
