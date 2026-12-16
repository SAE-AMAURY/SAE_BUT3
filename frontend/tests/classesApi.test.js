import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createClassesApi } from '../src/utils/classesApi.js';

/**
 * Faux fetch : `routes` associe "METHODE /chemin" à { status, body }.
 * Enregistre chaque appel pour vérifier en-têtes et corps.
 */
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

const api = (routes, token = 'jeton') => {
  const fake = fakeFetch(routes);
  return {
    ...fake,
    client: createClassesApi({ fetch: fake.fetchFn, getToken: () => token }),
  };
};

describe('Issue #44 - Front : client de l API des classes', () => {
  it('liste les classes via GET /api/classes', async () => {
    const { client } = api({
      'GET /api/classes': { status: 200, body: { classes: [{ class_id: 1 }] } },
    });
    assert.deepEqual(await client.listClasses(), [{ class_id: 1 }]);
  });

  it('recharge la classe active avec le jeton JWT', async () => {
    const { client, calls } = api({
      'GET /api/classes/selected': {
        status: 200,
        body: { selected_class_id: 2, selected_class: { class_id: 2 } },
      },
    });
    assert.equal(await client.getSelectedId(), 2);
    assert.equal(calls[0].options.headers.Authorization, 'Bearer jeton');
  });

  it('renvoie null si aucune classe n a encore été choisie', async () => {
    const { client } = api({
      'GET /api/classes/selected': {
        status: 200,
        body: { selected_class_id: null, selected_class: null },
      },
    });
    assert.equal(await client.getSelectedId(), null);
  });

  it('lit les classes débloquées du joueur dans GET /auth/me', async () => {
    const { client } = api({
      'GET /auth/me': {
        status: 200,
        body: { user: {}, unlocked_classes: [{ class_id: 1 }, { class_id: 3 }] },
      },
    });
    assert.deepEqual(await client.getUnlockedIds(), [1, 3]);
  });

  it('liste les missions pour expliquer les déblocages', async () => {
    const { client } = api({
      'GET /api/missions': { status: 200, body: { missions: [{ mission_id: 1 }] } },
    });
    assert.deepEqual(await client.listMissions(), [{ mission_id: 1 }]);
  });

  it('persiste le choix via POST /api/classes/select', async () => {
    const { client, calls } = api({
      'POST /api/classes/select': {
        status: 200,
        body: { selected_class_id: 3, selected_class: { class_id: 3 } },
      },
    });
    assert.equal(await client.selectClass(3), 3);
    assert.deepEqual(JSON.parse(calls[0].options.body), { class_id: 3 });
    assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
    assert.equal(calls[0].options.headers.Authorization, 'Bearer jeton');
  });

  it('remonte le message du serveur pour une classe verrouillée', async () => {
    const { client } = api({
      'POST /api/classes/select': {
        status: 403,
        body: { error: 'Classe verrouillée : mission requise non complétée.' },
      },
    });
    await assert.rejects(client.selectClass(3), (err) => {
      assert.equal(err.status, 403);
      assert.match(err.message, /verrouillée/);
      return true;
    });
  });

  it('signale une session expirée', async () => {
    const { client } = api({
      'GET /api/classes/selected': { status: 401, body: { error: 'Token manquant' } },
    });
    await assert.rejects(client.getSelectedId(), /Session expirée/);
  });

  it('donne un message lisible si le serveur est injoignable', async () => {
    const { client } = api({});
    await assert.rejects(client.listClasses(), /serveur/i);
  });

  it('donne un message lisible si la réponse n est pas du JSON', async () => {
    const { client } = api({ 'GET /api/classes': { status: 502 } });
    await assert.rejects(client.listClasses(), (err) => err.status === 502);
  });
});
