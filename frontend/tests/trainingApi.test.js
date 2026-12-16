import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSimulationService } from '../../backend/services/simulationService.js';
import { parseMatchLog } from '../src/utils/matchReplay.js';
import { STARTER_SCRIPT, TRAINING_OPPONENTS } from '../src/utils/botTemplates.js';
import {
  buildSimulationPayload,
  createTrainingApi,
  describeOutcome,
} from '../src/utils/trainingApi.js';

/** Faux fetch : `routes` associe "METHODE /chemin" à { status, body }. */
function fakeFetch(routes) {
  const calls = [];
  const fetchFn = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    calls.push({ url, method, options });
    const route = routes[`${method} ${url}`];
    if (!route) throw new TypeError('Failed to fetch');
    return {
      ok: route.status >= 200 && route.status < 300,
      status: route.status,
      json: async () => {
        if (route.body === undefined) throw new SyntaxError('Unexpected token');
        return route.body;
      },
    };
  };
  return { fetchFn, calls };
}

const api = (routes) => {
  const fake = fakeFetch(routes);
  return {
    ...fake,
    client: createTrainingApi({ fetch: fake.fetchFn, getToken: () => 'jeton' }),
  };
};

const opponent = TRAINING_OPPONENTS[0];

describe('Issue #97 - Front : entraînement solo', () => {
  describe('buildSimulationPayload - requête POST /api/simulate', () => {
    it('oppose le script du joueur à l IA choisie', () => {
      const payload = buildSimulationPayload({
        code: 'def on_tick(game):\n    game.wait()\n',
        classId: 2,
        playerName: 'clem',
        opponent,
      });
      assert.deepEqual(payload.bot1, {
        code: 'def on_tick(game):\n    game.wait()\n',
        name: 'clem',
        class_id: 2,
      });
      assert.deepEqual(payload.bot2, {
        code: opponent.code,
        name: opponent.name,
        class: opponent.class,
      });
    });

    it('laisse le serveur choisir la classe par défaut si aucune n est active', () => {
      const payload = buildSimulationPayload({
        code: STARTER_SCRIPT,
        classId: null,
        playerName: '',
        opponent,
      });
      assert.equal('class_id' in payload.bot1, false);
      assert.equal(payload.bot1.name, 'Mon bot');
    });

    it('est accepté par le service de simulation et produit un replay lisible', async () => {
      const db = {
        query: async () => ({
          rows: [
            {
              class_id: 1,
              name: 'Guerrier',
              base_health: 100,
              base_range: 1,
              base_damage: 25,
              base_action_points: 3,
            },
          ],
        }),
      };
      const service = createSimulationService({ db });

      for (const ia of TRAINING_OPPONENTS) {
        const result = await service.runSimulation(
          buildSimulationPayload({
            code: STARTER_SCRIPT,
            classId: 1,
            playerName: 'clem',
            opponent: ia,
          })
        );
        const replay = parseMatchLog(result.log);
        assert.ok(replay.frames.length > 1, ia.id);
        assert.deepEqual(
          replay.bots.map((b) => b.name),
          ['clem', ia.name]
        );
      }
    });
  });

  describe('createTrainingApi - appels HTTP', () => {
    it('charge le dernier script sauvegardé avec le jeton JWT', async () => {
      const { client, calls } = api({
        'GET /api/scripts': {
          status: 200,
          body: { script: { code_content: 'def on_tick(game):\n    pass\n' } },
        },
      });
      assert.equal(
        await client.loadLatestScript(),
        'def on_tick(game):\n    pass\n'
      );
      assert.equal(calls[0].options.headers.Authorization, 'Bearer jeton');
    });

    it('renvoie null si le joueur n a encore rien sauvegardé (404)', async () => {
      const { client } = api({
        'GET /api/scripts': { status: 404, body: { error: 'Aucun script sauvegardé.' } },
      });
      assert.equal(await client.loadLatestScript(), null);
    });

    it('lit la classe active du joueur, sans bloquer en cas d erreur', async () => {
      const ok = api({
        'GET /api/classes/selected': { status: 200, body: { selected_class_id: 3 } },
      });
      assert.equal(await ok.client.getSelectedClassId(), 3);

      const ko = api({});
      assert.equal(await ko.client.getSelectedClassId(), null);
    });

    it('lance la simulation via POST /api/simulate', async () => {
      const response = { mode: 'internal', winner: null, log: { rounds: [] } };
      const { client, calls } = api({
        'POST /api/simulate': { status: 200, body: response },
      });
      const payload = { bot1: { code: 'x' }, bot2: { code: 'y' } };
      assert.deepEqual(await client.simulate(payload), response);
      assert.deepEqual(JSON.parse(calls[0].options.body), payload);
      assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
      assert.equal(calls[0].options.headers.Authorization, 'Bearer jeton');
    });

    it('remonte le message d erreur du serveur', async () => {
      const { client } = api({
        'POST /api/simulate': {
          status: 400,
          body: { error: 'Le code de bot1 est obligatoire.' },
        },
      });
      await assert.rejects(client.simulate({}), /bot1 est obligatoire/);
    });

    it('explique la limite de simulations (429)', async () => {
      const { client } = api({ 'POST /api/simulate': { status: 429 } });
      await assert.rejects(client.simulate({}), /Trop de simulations/);
    });

    it('signale une session expirée (401)', async () => {
      const { client } = api({
        'POST /api/simulate': { status: 401, body: { error: 'Token manquant' } },
      });
      await assert.rejects(client.simulate({}), /Session expirée/);
    });

    it('donne un message lisible si le serveur est injoignable', async () => {
      const { client } = api({});
      await assert.rejects(client.simulate({}), /serveur/i);
    });
  });

  describe('describeOutcome - bilan du combat', () => {
    it('annonce une victoire du joueur', () => {
      const outcome = describeOutcome({
        winner: { id: 'bot1', name: 'clem' },
        finishReason: 'ELIMINATION',
      });
      assert.equal(outcome.tone, 'win');
      assert.match(outcome.title, /Victoire/);
      assert.match(outcome.detail, /élimination/);
    });

    it('annonce une défaite face à l IA', () => {
      const outcome = describeOutcome({
        winner: { id: 'bot2', name: 'Bagarreur' },
        finishReason: 'ELIMINATION',
      });
      assert.equal(outcome.tone, 'loss');
      assert.match(outcome.title, /Défaite/);
    });

    it('annonce un match nul', () => {
      const outcome = describeOutcome({
        winner: null,
        finishReason: 'MAX_ROUNDS_REACHED',
      });
      assert.equal(outcome.tone, 'draw');
      assert.match(outcome.detail, /limite de rounds/);
    });
  });
});
