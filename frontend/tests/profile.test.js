import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProfileApiError, createProfileApi } from '../src/utils/profileApi.js';
import {
  buildRoundReplays,
  describeHistoryMatch,
  initials,
  parseReplayQuery,
  rankTier,
  winLossRatio,
} from '../src/utils/profile.js';

/** Ligne conforme à formatHistoryRow (backend/routes/meta.js). */
const historyRow = (extra = {}) => ({
  match_id: 12,
  result: 'WIN',
  status: 'FINISHED',
  scores: { my: 2, opponent: 1 },
  elo: { before: 1000, after: 1016, delta: 16 },
  my_class: { class_id: 1, name: 'Sniper' },
  opponent: {
    player_id: 2,
    username: 'rival',
    class: { class_id: 2, name: 'Tank' },
  },
  match_date: '2026-12-16T13:30:00.000Z',
  finished_at: '2026-12-16T13:42:00.000Z',
  ...extra,
});

/** Réponse de GET /api/matches/:id/rounds (le joueur 1 est player_1). */
const roundsResponse = {
  match: { match_id: 12, player_1_id: 1, player_2_id: 2 },
  rounds: [
    {
      round_number: 2,
      winner_id: 2,
      finish_reason: 'ELIMINATION',
      replay_log: { metadata: { matchId: 'r2' }, rounds: [] },
    },
    {
      round_number: 1,
      winner_id: 1,
      finish_reason: 'MAX_ROUNDS_REACHED',
      replay_log: JSON.stringify({ metadata: { matchId: 'r1' }, rounds: [] }),
    },
    {
      round_number: 3,
      winner_id: null,
      finish_reason: 'DOUBLE_KO',
      replay_log: { metadata: { matchId: 'r3' }, rounds: [] },
    },
  ],
};

function fakeFetch(routes) {
  const calls = [];
  const fetchFn = async (url, options = {}) => {
    calls.push({ url, options });
    const route = routes[url];
    if (!route) throw new TypeError('Failed to fetch');
    return {
      ok: route.status >= 200 && route.status < 300,
      status: route.status,
      json: async () => {
        if (route.body === undefined) throw new SyntaxError('Unexpected');
        return route.body;
      },
    };
  };
  return { fetchFn, calls };
}

const apiWith = (routes) => {
  const fake = fakeFetch(routes);
  return {
    ...fake,
    api: createProfileApi({ fetch: fake.fetchFn, getToken: () => 'jeton' }),
  };
};

describe('Issue #63 - Front : vue profil', () => {
  describe('createProfileApi', () => {
    it('GET /api/profile avec le JWT', async () => {
      const { api, calls } = apiWith({
        '/api/profile': { status: 200, body: { user: { username: 'clem' } } },
      });
      const data = await api.getProfile();
      assert.equal(data.user.username, 'clem');
      assert.equal(calls[0].options.headers.Authorization, 'Bearer jeton');
    });

    it('GET /api/matches/history paginé', async () => {
      const { api, calls } = apiWith({
        '/api/matches/history?page=2&limit=10': {
          status: 200,
          body: { matches: [], pagination: { page: 2 } },
        },
      });
      await api.getHistory(2, 10);
      assert.equal(calls[0].url, '/api/matches/history?page=2&limit=10');
    });

    it('GET /api/matches/:id/rounds', async () => {
      const { api } = apiWith({
        '/api/matches/12/rounds': { status: 200, body: roundsResponse },
      });
      const data = await api.getMatchRounds(12);
      assert.equal(data.rounds.length, 3);
    });

    it('session expirée (401)', async () => {
      const { api } = apiWith({
        '/api/profile': { status: 401, body: { error: 'Token invalide' } },
      });
      await assert.rejects(api.getProfile(), (err) => {
        assert.ok(err instanceof ProfileApiError);
        assert.equal(err.status, 401);
        assert.match(err.message, /reconnectez-vous/i);
        return true;
      });
    });

    it('replay d un match qui n est pas le sien (403)', async () => {
      const { api } = apiWith({
        '/api/matches/9/rounds': {
          status: 403,
          body: { error: 'Accès interdit aux replays de ce match.' },
        },
      });
      await assert.rejects(api.getMatchRounds(9), /Accès interdit/);
    });

    it('serveur injoignable', async () => {
      const { api } = apiWith({});
      await assert.rejects(api.getProfile(), /joindre le serveur/i);
    });
  });

  describe('avatar et rang', () => {
    it('initiales : une lettre par mot, deux lettres pour un seul mot', () => {
      assert.equal(initials('john_doe'), 'JD');
      assert.equal(initials('jean-pierre'), 'JP');
      assert.equal(initials('clement'), 'CL');
      assert.equal(initials('a'), 'A');
    });

    it('initiales : valeur de secours', () => {
      assert.equal(initials(''), '?');
      assert.equal(initials(null), '?');
    });

    it('badge de rang selon l ELO', () => {
      assert.equal(rankTier(1000).name, 'Bronze');
      assert.equal(rankTier(1099).name, 'Bronze');
      assert.equal(rankTier(1100).name, 'Argent');
      assert.equal(rankTier(1300).name, 'Or');
      assert.equal(rankTier(1500).name, 'Platine');
      assert.equal(rankTier(1700).name, 'Diamant');
      assert.equal(rankTier(2400).name, 'Diamant');
    });

    it('badge Bronze pour un ELO inconnu', () => {
      assert.equal(rankTier(undefined).name, 'Bronze');
    });
  });

  describe('winLossRatio - ratio victoires / défaites', () => {
    it('format français à deux décimales', () => {
      assert.equal(winLossRatio({ wins: 5, losses: 2 }), '2,50');
      assert.equal(winLossRatio({ wins: 1, losses: 3 }), '0,33');
    });

    it('sans défaite : le nombre de victoires', () => {
      assert.equal(winLossRatio({ wins: 4, losses: 0 }), '4,00');
    });

    it('sans match : tiret', () => {
      assert.equal(winLossRatio({ wins: 0, losses: 0 }), '—');
      assert.equal(winLossRatio(null), '—');
    });
  });

  describe('describeHistoryMatch - ligne d historique', () => {
    it('victoire', () => {
      const view = describeHistoryMatch(historyRow());
      assert.equal(view.matchId, 12);
      assert.equal(view.outcome, 'victory');
      assert.equal(view.label, 'Victoire');
      assert.equal(view.score, '2 – 1');
      assert.equal(view.eloDelta, '+16');
      assert.equal(view.eloAfter, 1016);
      assert.equal(view.opponentName, 'rival');
      assert.equal(view.opponentClass, 'Tank');
      assert.equal(view.myClass, 'Sniper');
    });

    it('défaite avec delta négatif', () => {
      const view = describeHistoryMatch(
        historyRow({
          result: 'LOSS',
          scores: { my: 0, opponent: 2 },
          elo: { before: 1000, after: 986, delta: -14 },
        })
      );
      assert.equal(view.outcome, 'defeat');
      assert.equal(view.label, 'Défaite');
      assert.equal(view.eloDelta, '−14');
    });

    it('match nul et delta nul', () => {
      const view = describeHistoryMatch(
        historyRow({
          result: 'DRAW',
          elo: { before: 1000, after: 1000, delta: 0 },
        })
      );
      assert.equal(view.outcome, 'draw');
      assert.equal(view.label, 'Match nul');
      assert.equal(view.eloDelta, '±0');
    });

    it('date lisible, fin de match à défaut de début', () => {
      assert.match(describeHistoryMatch(historyRow()).dateLabel, /2026/);
      assert.match(
        describeHistoryMatch(historyRow({ match_date: null })).dateLabel,
        /2026/
      );
      assert.equal(
        describeHistoryMatch(historyRow({ match_date: null, finished_at: null }))
          .dateLabel,
        ''
      );
    });

    it('adversaire ou classes inconnus', () => {
      const view = describeHistoryMatch(
        historyRow({ my_class: null, opponent: { player_id: 2, class: null } })
      );
      assert.equal(view.opponentName, 'Adversaire');
      assert.equal(view.opponentClass, null);
      assert.equal(view.myClass, null);
    });
  });

  describe('buildRoundReplays - manches à rejouer', () => {
    it('trie les manches et indique leur issue pour le joueur', () => {
      const rounds = buildRoundReplays(roundsResponse, 1);
      assert.deepEqual(
        rounds.map((r) => [r.roundNumber, r.outcome]),
        [
          [1, 'won'],
          [2, 'lost'],
          [3, 'draw'],
        ]
      );
    });

    it('lit un replay_log stocké en texte ou en objet', () => {
      const rounds = buildRoundReplays(roundsResponse, 1);
      assert.equal(rounds[0].replayLog.metadata.matchId, 'r1');
      assert.equal(rounds[1].replayLog.metadata.matchId, 'r2');
    });

    it('expose la raison de fin', () => {
      assert.equal(
        buildRoundReplays(roundsResponse, 1)[0].finishReason,
        'MAX_ROUNDS_REACHED'
      );
    });

    it('ignore une manche sans replay exploitable', () => {
      const rounds = buildRoundReplays(
        {
          rounds: [
            { round_number: 1, winner_id: 1, replay_log: '{pas du json' },
            { round_number: 2, winner_id: 1, replay_log: null },
          ],
        },
        1
      );
      assert.deepEqual(rounds, []);
    });

    it('aucune manche', () => {
      assert.deepEqual(buildRoundReplays({}, 1), []);
    });
  });

  describe('parseReplayQuery - /arena?match=12&round=2', () => {
    it('lit le match et la manche', () => {
      assert.deepEqual(parseReplayQuery({ match: '12', round: '2' }), {
        matchId: 12,
        round: 2,
      });
    });

    it('manche 1 par défaut', () => {
      assert.deepEqual(parseReplayQuery({ match: '12' }), {
        matchId: 12,
        round: 1,
      });
      assert.deepEqual(parseReplayQuery({ match: '12', round: 'x' }), {
        matchId: 12,
        round: 1,
      });
    });

    it('rien sans identifiant de match valide (arène normale)', () => {
      assert.equal(parseReplayQuery({}), null);
      assert.equal(parseReplayQuery({ match: 'abc' }), null);
      assert.equal(parseReplayQuery({ match: '0' }), null);
    });
  });
});
