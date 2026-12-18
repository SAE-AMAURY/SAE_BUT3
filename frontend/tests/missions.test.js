import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMissionsApi } from '../src/utils/missionsApi.js';
import {
  RECENT_UNLOCK_DAYS,
  describeMission,
  recentUnlocks,
  summarizeMissions,
} from '../src/utils/missions.js';

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const NOW = new Date('2026-12-18T12:00:00Z');

function rawMission(overrides = {}) {
  return {
    mission_id: 1,
    description: 'Remporter 3 victoires en duel',
    required_wins: 3,
    current_wins: 1,
    progress_percent: 33,
    completed: false,
    completed_at: null,
    conditional_class: null,
    reward_class: { class_id: 4, name: 'Tank' },
    ...overrides,
  };
}

// --- Client HTTP ---

test('getMyMissions appelle /api/missions/me avec le JWT', async () => {
  const calls = [];
  const api = createMissionsApi({
    fetch: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse(200, { missions: [rawMission()] });
    },
    getToken: () => 'jeton',
  });

  const missions = await api.getMyMissions();
  assert.equal(calls[0].url, '/api/missions/me');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer jeton');
  assert.equal(missions.length, 1);
});

test('getMyMissions renvoie une liste vide si la réponse est incomplète', async () => {
  const api = createMissionsApi({
    fetch: async () => jsonResponse(200, {}),
  });
  assert.deepEqual(await api.getMyMissions(), []);
});

test('getMyMissions traduit un 401 en session expirée', async () => {
  const api = createMissionsApi({
    fetch: async () => jsonResponse(401, { error: 'Token manquant' }),
  });
  await assert.rejects(api.getMyMissions(), (err) => {
    assert.equal(err.status, 401);
    assert.match(err.message, /reconnectez-vous/);
    return true;
  });
});

test('getMyMissions reprend le message d’erreur du serveur', async () => {
  const api = createMissionsApi({
    fetch: async () => jsonResponse(500, { error: 'Base indisponible.' }),
  });
  await assert.rejects(api.getMyMissions(), {
    message: 'Base indisponible.',
    status: 500,
  });
});

test('getMyMissions signale un serveur injoignable', async () => {
  const api = createMissionsApi({
    fetch: async () => {
      throw new TypeError('Failed to fetch');
    },
  });
  await assert.rejects(api.getMyMissions(), /joindre le serveur/);
});

// --- describeMission ---

test('décrit une mission en cours', () => {
  const m = describeMission(rawMission(), NOW);
  assert.equal(m.id, 1);
  assert.equal(m.description, 'Remporter 3 victoires en duel');
  assert.equal(m.current, 1);
  assert.equal(m.required, 3);
  assert.equal(m.percent, 33);
  assert.equal(m.completed, false);
  assert.equal(m.statusLabel, 'En cours');
  assert.equal(m.progressLabel, '1 / 3 victoires');
  assert.deepEqual(m.reward, { id: 4, name: 'Tank' });
  assert.equal(m.isRecent, false);
  assert.equal(m.completedLabel, null);
});

test('décrit une mission complétée récemment', () => {
  const m = describeMission(
    rawMission({
      current_wins: 3,
      progress_percent: 100,
      completed: true,
      completed_at: '2026-12-17T20:00:00Z',
    }),
    NOW
  );
  assert.equal(m.statusLabel, 'Complétée');
  assert.equal(m.percent, 100);
  assert.equal(m.isRecent, true);
  assert.match(m.completedLabel, /17 déc/);
});

test(`une mission complétée il y a plus de ${RECENT_UNLOCK_DAYS} jours n’est plus récente`, () => {
  const m = describeMission(
    rawMission({ completed: true, completed_at: '2026-11-01T10:00:00Z' }),
    NOW
  );
  assert.equal(m.isRecent, false);
});

test('accorde « victoire » au singulier', () => {
  const m = describeMission(
    rawMission({ required_wins: 1, current_wins: 0 }),
    NOW
  );
  assert.equal(m.progressLabel, '0 / 1 victoire');
});

test('recalcule et borne le pourcentage si le serveur ne le donne pas', () => {
  const half = describeMission(
    rawMission({ progress_percent: undefined, current_wins: 1, required_wins: 2 }),
    NOW
  );
  assert.equal(half.percent, 50);
  const over = describeMission(
    rawMission({ progress_percent: 140, current_wins: 7, required_wins: 5 }),
    NOW
  );
  assert.equal(over.percent, 100);
  assert.equal(over.current, 5);
});

test('une mission complétée est toujours pleine', () => {
  const m = describeMission(
    rawMission({ completed: true, current_wins: 2, progress_percent: 66 }),
    NOW
  );
  assert.equal(m.percent, 100);
});

test('indique la classe imposée par la mission', () => {
  const m = describeMission(
    rawMission({ conditional_class: { class_id: 1, name: 'Guerrier' } }),
    NOW
  );
  assert.equal(m.conditionLabel, 'Avec la classe Guerrier');
  assert.equal(
    describeMission(rawMission(), NOW).conditionLabel,
    null
  );
});

test('une mission sans classe à débloquer n’a pas de récompense', () => {
  assert.equal(
    describeMission(rawMission({ reward_class: null }), NOW).reward,
    null
  );
});

// --- summarizeMissions et recentUnlocks ---

test('compte les missions complétées', () => {
  const list = [
    describeMission(rawMission(), NOW),
    describeMission(rawMission({ mission_id: 2, completed: true }), NOW),
  ];
  assert.deepEqual(summarizeMissions(list), { completed: 1, total: 2 });
  assert.deepEqual(summarizeMissions([]), { completed: 0, total: 0 });
});

test('liste les classes débloquées récemment, les plus récentes d’abord', () => {
  const list = [
    describeMission(
      rawMission({
        completed: true,
        completed_at: '2026-12-15T10:00:00Z',
        reward_class: { class_id: 4, name: 'Tank' },
      }),
      NOW
    ),
    describeMission(
      rawMission({
        mission_id: 2,
        completed: true,
        completed_at: '2026-12-18T09:00:00Z',
        reward_class: { class_id: 5, name: 'Sniper' },
      }),
      NOW
    ),
    describeMission(
      rawMission({
        mission_id: 3,
        completed: true,
        completed_at: '2026-12-18T09:00:00Z',
        reward_class: null,
      }),
      NOW
    ),
    describeMission(rawMission({ mission_id: 6 }), NOW),
  ];
  assert.deepEqual(
    recentUnlocks(list).map((c) => c.name),
    ['Sniper', 'Tank']
  );
});
