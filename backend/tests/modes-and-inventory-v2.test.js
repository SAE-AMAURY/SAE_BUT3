import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MATCH_MODES,
  ONLINE_QUEUE_MODES,
  normalizeMatchMode,
  isRankedMode,
  isOnlineQueueMode,
  canViewOpponentCode,
  canLoadScriptInventory,
  filterRoundForViewer,
} from '../services/matchModes.js';
import {
  SUPPORTED_SCRIPT_LANGUAGES,
  SYSTEM_SCRIPT_PRESETS,
  normalizeScriptLanguage,
  getSystemPresets,
} from '../services/scriptPresets.js';
import { createMatchRepository } from '../services/matchRepository.js';
import { createEloPersistenceService } from '../services/eloPersistenceService.js';
import {
  QUEUE_ERROR_CODES,
  QueueError,
  createMatchmakingQueue,
} from '../services/matchmakingQueue.js';
import {
  buildMatchFoundPayload,
  createMatchmakingService,
} from '../services/matchmakingService.js';
import {
  createGetMatchHistoryHandler,
  createGetMatchRoundsHandler,
} from '../routes/meta.js';
import {
  formatScriptRow,
  createListScriptInventoryHandler,
  createGetScriptPresetsHandler,
  createCreateInventoryScriptHandler,
  createUpdateInventoryScriptHandler,
  createDeleteInventoryScriptHandler,
} from '../routes/scripts.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migration006Path = path.resolve(
  __dirname,
  '../db/migrations/006_v2_modes_and_script_inventory.sql'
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

describe('Lot 2 v2.0 - Issue #154 : Modes OFFLINE/CASUAL/RANKED & visibilité', () => {
  it('valide la migration 006 idempotente pour match.mode et script.*', () => {
    assert.equal(fs.existsSync(migration006Path), true);
    const sql = fs.readFileSync(migration006Path, 'utf8');
    assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS mode'));
    assert.ok(sql.includes('chk_match_mode'));
    assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS name'));
    assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS language'));
    assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS is_preset'));
  });

  it('applique la politique de visibilité et d’inventaire selon le mode', () => {
    assert.deepEqual(MATCH_MODES, {
      OFFLINE: 'OFFLINE',
      CASUAL: 'CASUAL',
      RANKED: 'RANKED',
    });
    assert.deepEqual(ONLINE_QUEUE_MODES, ['CASUAL', 'RANKED']);
    assert.equal(normalizeMatchMode('casual'), 'CASUAL');
    assert.equal(normalizeMatchMode(undefined), 'RANKED');
    assert.throws(() => normalizeMatchMode('TOURNAMENT'), /Mode de match/i);

    assert.equal(isRankedMode('RANKED'), true);
    assert.equal(isRankedMode('CASUAL'), false);
    assert.equal(isOnlineQueueMode('OFFLINE'), false);
    assert.equal(isOnlineQueueMode('CASUAL'), true);

    assert.equal(canViewOpponentCode('RANKED'), false);
    assert.equal(canViewOpponentCode('CASUAL'), true);
    assert.equal(canViewOpponentCode('OFFLINE'), true);
    assert.equal(canLoadScriptInventory('RANKED'), false);
    assert.equal(canLoadScriptInventory('CASUAL'), true);

    const rawRound = {
      round_number: 1,
      p1_code: 'p1 secret',
      p2_code: 'p2 secret',
    };
    const asP1Ranked = filterRoundForViewer(rawRound, {
      mode: 'RANKED',
      viewerPlayerId: 10,
      player1Id: 10,
      player2Id: 20,
    });
    assert.equal(asP1Ranked.p1_code, 'p1 secret');
    assert.equal(asP1Ranked.p2_code, null);
    assert.equal(asP1Ranked.opponent_code_hidden, true);

    const asP2Ranked = filterRoundForViewer(rawRound, {
      mode: 'RANKED',
      viewerPlayerId: 20,
      player1Id: 10,
      player2Id: 20,
    });
    assert.equal(asP2Ranked.p1_code, null);
    assert.equal(asP2Ranked.p2_code, 'p2 secret');

    const casual = filterRoundForViewer(rawRound, {
      mode: 'CASUAL',
      viewerPlayerId: 10,
      player1Id: 10,
      player2Id: 20,
    });
    assert.equal(casual.p1_code, 'p1 secret');
    assert.equal(casual.p2_code, 'p2 secret');
    assert.equal(casual.opponent_code_hidden, false);
  });

  it('persiste match.mode en $12 sans déplacer engine_version ($9)', async () => {
    const calls = [];
    const repo = createMatchRepository({
      async query(sql, params) {
        calls.push({ sql, params });
        return {
          rows: [
            {
              match_id: 42,
              engine_version: params[8],
              mode: params[11],
            },
          ],
        };
      },
    });
    const row = await repo.createMatch({
      player1Id: 1,
      player2Id: 2,
      engineVersion: '2.0.0',
      mode: 'CASUAL',
    });
    assert.equal(row.engine_version, '2.0.0');
    assert.equal(row.mode, 'CASUAL');
    assert.equal(calls[0].params[8], '2.0.0');
    assert.equal(calls[0].params[11], 'CASUAL');
  });

  it('ne modifie pas l’ELO en mode CASUAL ou OFFLINE', async () => {
    const executed = [];
    const dbPool = {
      async connect() {
        return {
          async query(sql) {
            const norm = sql.replace(/\s+/g, ' ').trim();
            executed.push(norm);
            if (norm === 'BEGIN' || norm === 'COMMIT' || norm === 'ROLLBACK') {
              return { rows: [] };
            }
            if (norm.includes('FROM match')) {
              return {
                rows: [
                  {
                    match_id: 300,
                    player_1_id: 10,
                    player_2_id: 20,
                    mode: 'CASUAL',
                    status: 'SIMULATING',
                    finished_at: null,
                  },
                ],
              };
            }
            if (norm.includes('FROM "user"')) {
              return {
                rows: [
                  { player_id: 10, elo_rank: 1120 },
                  { player_id: 20, elo_rank: 980 },
                ],
              };
            }
            if (norm.startsWith('UPDATE match')) {
              return {
                rows: [{ match_id: 300, mode: 'CASUAL', status: 'FINISHED' }],
              };
            }
            throw new Error(`Requête inattendue: ${norm}`);
          },
          release() {},
        };
      },
    };

    const eloService = createEloPersistenceService({ dbPool });
    const res = await eloService.persistMatchResult({
      matchId: 300,
      winnerId: 10,
      scores: { p1: 2, p2: 0 },
    });
    assert.equal(res.eloUpdated, false);
    assert.equal(res.mode, 'CASUAL');
    assert.deepEqual(res.elo, {
      p1: { before: 1120, after: 1120, delta: 0 },
      p2: { before: 980, after: 980, delta: 0 },
    });
    assert.equal(
      executed.some((sql) => sql.startsWith('UPDATE "user"')),
      false
    );
  });

  it('sépare les files CASUAL/RANKED et refuse OFFLINE dans la file', async () => {
    const queue = createMatchmakingQueue({ now: () => 100000 });
    assert.throws(
      () =>
        queue.enqueue({
          playerId: 1,
          classId: 1,
          mode: 'OFFLINE',
        }),
      (err) =>
        err instanceof QueueError && err.code === QUEUE_ERROR_CODES.INVALID_MODE
    );

    const e1 = queue.enqueue({
      playerId: 1,
      eloRank: 1000,
      classId: 1,
      className: 'Guerrier',
      mode: 'CASUAL',
    });
    const e2 = queue.enqueue({
      playerId: 2,
      eloRank: 1000,
      classId: 1,
      className: 'Guerrier',
      mode: 'RANKED',
    });
    assert.equal(e1.status.position, 1);
    assert.equal(e1.status.mode, 'CASUAL');
    assert.equal(e2.status.position, 1);
    assert.equal(e2.status.mode, 'RANKED');

    const created = [];
    const service = createMatchmakingService({
      queue,
      now: () => 100000,
      matchRepository: {
        async createMatch(params) {
          created.push(params);
          return {
            match_id: 55,
            mode: params.mode,
            status: params.status,
          };
        },
      },
    });
    await service.tryPair();
    assert.equal(created.length, 0);
    assert.equal(queue.size(), 2);

    queue.enqueue({
      playerId: 3,
      eloRank: 1010,
      classId: 1,
      className: 'Guerrier',
      mode: 'CASUAL',
    });
    await service.tryPair();
    assert.equal(created.length, 1);
    assert.equal(created[0].mode, 'CASUAL');
    assert.equal(queue.size(), 1);

    const payload = buildMatchFoundPayload({
      match: { match_id: 55, mode: 'CASUAL' },
      self: { playerId: 1, classId: 1, className: 'Guerrier' },
      opponent: {
        playerId: 3,
        username: 'C',
        eloRank: 1010,
        classId: 1,
        className: 'Guerrier',
      },
      map: { width: 10, height: 6, obstacles: [] },
    });
    assert.equal(payload.mode, 'CASUAL');
  });

  it('masque le code adverse sur GET /api/matches/:id/rounds en RANKED et filtre l’historique', async () => {
    const resRounds = createMockRes();
    await createGetMatchRoundsHandler(null, {
      async getMatchById() {
        return {
          match_id: 99,
          player_1_id: 10,
          player_2_id: 20,
          mode: 'RANKED',
          status: 'FINISHED',
        };
      },
      async getMatchRounds() {
        return [
          {
            round_number: 1,
            p1_code: 'code_p1',
            p2_code: 'code_p2',
            replay_log: {},
          },
        ];
      },
    })({ user: { player_id: 10 }, params: { id: '99' } }, resRounds);
    assert.equal(resRounds.statusCode, 200);
    assert.equal(resRounds.body.match.opponent_code_visible, false);
    assert.equal(resRounds.body.rounds[0].p1_code, 'code_p1');
    assert.equal(resRounds.body.rounds[0].p2_code, null);

    const resBadMode = createMockRes();
    await createGetMatchHistoryHandler({
      async query() {
        return { rows: [] };
      },
    })({ user: { player_id: 10 }, query: { mode: 'INVALID' } }, resBadMode);
    assert.equal(resBadMode.statusCode, 400);
  });
});

describe('Lot 2 v2.0 - Issue #156 : Inventaire de scripts, presets & language', () => {
  it('expose les presets des 4 classes et valide language', () => {
    assert.deepEqual(SUPPORTED_SCRIPT_LANGUAGES, ['python', 'javascript']);
    assert.equal(normalizeScriptLanguage(undefined), 'python');
    assert.equal(normalizeScriptLanguage('JavaScript'), 'javascript');
    assert.throws(() => normalizeScriptLanguage('ruby'), /non supporté/i);
    assert.equal(SYSTEM_SCRIPT_PRESETS.length, 4);
    assert.equal(getSystemPresets({ className: 'Technomancien' }).length, 1);

    const v2Row = formatScriptRow({
      script_id: 5,
      player_id: 1,
      match_id: null,
      class_id: 2,
      name: 'Mon Tank',
      language: 'python',
      is_preset: true,
      description: 'desc',
      code_content: 'pass',
      round_number: 1,
      updated_at: null,
    });
    assert.equal(v2Row.name, 'Mon Tank');
    assert.equal(v2Row.language, 'python');
    assert.equal(v2Row.is_preset, true);
  });

  it('bloque /inventory et /presets en RANKED et gère le CRUD inventaire', async () => {
    const blockedRes = createMockRes();
    await createListScriptInventoryHandler({
      async query() {
        return { rows: [{ '?column?': 1 }] };
      },
    })({ user: { player_id: 7 }, query: {} }, blockedRes);
    assert.equal(blockedRes.statusCode, 403);
    assert.equal(blockedRes.body.code, 'INVENTORY_BLOCKED_IN_RANKED');

    const blockedPresets = createMockRes();
    await createGetScriptPresetsHandler({
      async query() {
        return { rows: [] };
      },
    })({ user: { player_id: 7 }, query: { mode: 'RANKED' } }, blockedPresets);
    assert.equal(blockedPresets.statusCode, 403);

    const okInv = createMockRes();
    await createListScriptInventoryHandler({
      async query(sql) {
        if (sql.includes("mode = 'RANKED'")) return { rows: [] };
        return {
          rows: [
            {
              script_id: 1,
              player_id: 7,
              match_id: null,
              class_id: 1,
              name: 'Rush',
              language: 'python',
              is_preset: false,
              description: '',
              code_content: 'def on_tick(g): pass',
              round_number: 1,
              updated_at: null,
            },
          ],
        };
      },
    })({ user: { player_id: 7 }, query: { class_id: '1' } }, okInv);
    assert.equal(okInv.statusCode, 200);
    assert.equal(okInv.body.scripts.length, 1);
    assert.equal(okInv.body.presets.length, 4);

    const createdRes = createMockRes();
    await createCreateInventoryScriptHandler({
      async query(sql, params) {
        assert.ok(sql.includes('INSERT INTO script'));
        return {
          rows: [
            {
              script_id: 22,
              player_id: params[0],
              class_id: params[1],
              name: params[2],
              language: params[3],
              is_preset: params[4],
              description: params[5],
              code_content: params[6],
              match_id: null,
              round_number: 1,
              updated_at: null,
            },
          ],
        };
      },
    })(
      {
        user: { player_id: 7 },
        body: {
          name: 'Preset Sniper',
          code_content: 'def on_tick(g): g.wait()',
          language: 'python',
          is_preset: true,
        },
      },
      createdRes
    );
    assert.equal(createdRes.statusCode, 201);
    assert.equal(createdRes.body.script.name, 'Preset Sniper');

    const updatedRes = createMockRes();
    await createUpdateInventoryScriptHandler({
      async query() {
        return {
          rows: [
            {
              script_id: 22,
              player_id: 7,
              class_id: 3,
              name: 'Preset V2',
              language: 'python',
              is_preset: true,
              description: 'ok',
              code_content: 'def on_tick(g): g.wait()',
              match_id: null,
              round_number: 1,
              updated_at: null,
            },
          ],
        };
      },
    })(
      {
        user: { player_id: 7 },
        params: { id: '22' },
        body: { name: 'Preset V2', description: 'ok' },
      },
      updatedRes
    );
    assert.equal(updatedRes.statusCode, 200);
    assert.equal(updatedRes.body.script.name, 'Preset V2');

    const deletedRes = createMockRes();
    await createDeleteInventoryScriptHandler({
      async query() {
        return { rows: [{ script_id: 22 }] };
      },
    })({ user: { player_id: 7 }, params: { id: '22' } }, deletedRes);
    assert.equal(deletedRes.statusCode, 200);
    assert.equal(deletedRes.body.script_id, 22);
  });
});
