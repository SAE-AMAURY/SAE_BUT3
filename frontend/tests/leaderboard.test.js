import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LeaderboardApiError,
  createLeaderboardApi,
} from '../src/utils/leaderboardApi.js';
import {
  findPinnedRank,
  formatWinRate,
  normalizeLeaderboard,
  pageItems,
  parsePageQuery,
  splitPodium,
} from '../src/utils/leaderboard.js';

/** Ligne conforme à formatLeaderboardRow (backend/routes/leaderboard.js). */
const row = (rank, extra = {}) => ({
  rank,
  player_id: 100 + rank,
  username: `joueur${rank}`,
  elo_rank: 1500 - rank * 10,
  wins: 10 - rank,
  losses: rank,
  draws: 0,
  matches_played: 10,
  win_rate: (10 - rank) * 10,
  ...extra,
});

const response = (rows, pagination = {}, myRank = null) => ({
  leaderboard: rows,
  pagination: { page: 1, limit: 20, total: rows.length, totalPages: 1, ...pagination },
  myRank,
});

function fakeFetch(handler) {
  const calls = [];
  const fetchFn = async (url, options = {}) => {
    calls.push({ url, options });
    const { status, body } = await handler(url, options);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (body === undefined) throw new SyntaxError('Unexpected token');
        return body;
      },
    };
  };
  return { fetchFn, calls };
}

describe('Issue #104 - Front : vue Classement', () => {
  describe('createLeaderboardApi - GET /api/leaderboard', () => {
    it('demande la page et la taille voulues', async () => {
      const { fetchFn, calls } = fakeFetch(() => ({
        status: 200,
        body: response([row(1)]),
      }));
      const api = createLeaderboardApi({ fetch: fetchFn });
      const data = await api.getPage(3, 20);
      assert.equal(calls[0].url, '/api/leaderboard?page=3&limit=20');
      assert.equal(data.leaderboard.length, 1);
    });

    it('envoie le JWT s il existe (pour connaître « myRank »)', async () => {
      const { fetchFn, calls } = fakeFetch(() => ({
        status: 200,
        body: response([]),
      }));
      await createLeaderboardApi({
        fetch: fetchFn,
        getToken: () => 'jeton',
      }).getPage(1, 20);
      assert.equal(calls[0].options.headers.Authorization, 'Bearer jeton');
    });

    it('reste public sans jeton', async () => {
      const { fetchFn, calls } = fakeFetch(() => ({
        status: 200,
        body: response([]),
      }));
      await createLeaderboardApi({ fetch: fetchFn }).getPage(1, 20);
      assert.equal(calls[0].options.headers.Authorization, undefined);
    });

    it('signale un serveur injoignable', async () => {
      const api = createLeaderboardApi({
        fetch: async () => {
          throw new TypeError('Failed to fetch');
        },
      });
      await assert.rejects(api.getPage(1, 20), (err) => {
        assert.ok(err instanceof LeaderboardApiError);
        assert.match(err.message, /joindre le serveur/i);
        return true;
      });
    });

    it('reprend le message d erreur du serveur', async () => {
      const { fetchFn } = fakeFetch(() => ({
        status: 500,
        body: { error: 'Erreur lors de la récupération du classement.' },
      }));
      await assert.rejects(
        createLeaderboardApi({ fetch: fetchFn }).getPage(1, 20),
        (err) => {
          assert.equal(err.status, 500);
          assert.match(err.message, /récupération du classement/);
          return true;
        }
      );
    });

    it('a toujours un message, même sans corps JSON', async () => {
      const { fetchFn } = fakeFetch(() => ({ status: 502, body: undefined }));
      await assert.rejects(
        createLeaderboardApi({ fetch: fetchFn }).getPage(1, 20),
        /502/
      );
    });
  });

  describe('normalizeLeaderboard - lecture de la réponse', () => {
    it('reprend lignes, pagination et position du joueur', () => {
      const data = normalizeLeaderboard(
        response([row(1)], { total: 41, totalPages: 3 }, row(27))
      );
      assert.equal(data.rows.length, 1);
      assert.deepEqual(data.pagination, {
        page: 1,
        limit: 20,
        total: 41,
        totalPages: 3,
      });
      assert.equal(data.myRank.rank, 27);
    });

    it('tolère une réponse incomplète', () => {
      const data = normalizeLeaderboard({});
      assert.deepEqual(data.rows, []);
      assert.deepEqual(data.pagination, {
        page: 1,
        limit: 20,
        total: 0,
        totalPages: 0,
      });
      assert.equal(data.myRank, null);
    });
  });

  describe('splitPodium - podium et tableau', () => {
    const rows = [row(1), row(2), row(3), row(4), row(5)];

    it('page 1 : les 3 premiers sur le podium, la suite dans le tableau', () => {
      const { podium, table } = splitPodium(rows, 1);
      assert.deepEqual(
        podium.map((r) => r.rank),
        [1, 2, 3]
      );
      assert.deepEqual(
        table.map((r) => r.rank),
        [4, 5]
      );
    });

    it('autres pages : pas de podium', () => {
      const page2 = rows.map((r) => ({ ...r, rank: r.rank + 20 }));
      const { podium, table } = splitPodium(page2, 2);
      assert.deepEqual(podium, []);
      assert.equal(table.length, 5);
    });

    it('podium partiel quand il y a moins de 3 joueurs', () => {
      const { podium, table } = splitPodium([row(1), row(2)], 1);
      assert.equal(podium.length, 2);
      assert.deepEqual(table, []);
    });
  });

  describe('findPinnedRank - ligne « Votre position »', () => {
    it('épinglée quand le joueur n est pas sur la page affichée', () => {
      assert.equal(findPinnedRank([row(1), row(2)], row(27)).rank, 27);
    });

    it('rien si le joueur est déjà sur la page', () => {
      assert.equal(findPinnedRank([row(1), row(2)], row(2)), null);
    });

    it('rien pour un visiteur non connecté', () => {
      assert.equal(findPinnedRank([row(1)], null), null);
    });
  });

  describe('pageItems - numéros de pagination', () => {
    it('toutes les pages quand il y en a peu', () => {
      assert.deepEqual(pageItems(2, 5), [1, 2, 3, 4, 5]);
      assert.deepEqual(pageItems(1, 1), [1]);
    });

    it('aucune page sans joueur', () => {
      assert.deepEqual(pageItems(1, 0), []);
    });

    it('ellipses autour de la page courante', () => {
      assert.deepEqual(pageItems(6, 12), [1, '…', 5, 6, 7, '…', 12]);
    });

    it('pas d ellipse inutile près des bords', () => {
      assert.deepEqual(pageItems(2, 12), [1, 2, 3, '…', 12]);
      assert.deepEqual(pageItems(11, 12), [1, '…', 10, 11, 12]);
      assert.deepEqual(pageItems(3, 12), [1, 2, 3, 4, '…', 12]);
    });
  });

  describe('parsePageQuery - page lue dans l adresse (?page=3)', () => {
    it('lit un entier positif', () => {
      assert.equal(parsePageQuery('3'), 3);
    });

    it('revient à la page 1 sur une valeur invalide', () => {
      for (const value of [undefined, '', '0', '-2', '1.5', 'abc', ['2']]) {
        assert.equal(parsePageQuery(value), 1);
      }
    });
  });

  describe('formatWinRate - taux de victoire', () => {
    it('format français avec une décimale si besoin', () => {
      assert.equal(formatWinRate(62.5), '62,5 %');
      assert.equal(formatWinRate(100), '100 %');
      assert.equal(formatWinRate(0), '0 %');
    });

    it('tiret pour une valeur absente', () => {
      assert.equal(formatWinRate(null), '—');
      assert.equal(formatWinRate(undefined), '—');
    });
  });
});
