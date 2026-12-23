import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listMigrationFiles } from '../db/migrate.js';
import {
  formatClassRow,
  createGetClassesHandler,
  createGetClassByIdHandler,
} from '../routes/arena.js';
import {
  MATCH_STATUSES,
  createMatchRepository,
} from '../services/matchRepository.js';
import { ARCHETYPES_V2 } from '../services/engine/spells.js';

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

describe('Lot 1 v2.0 - Issue #148 : Route /api/classes & BDD v2', () => {
  it('inclut la migration 005 après la migration 004', () => {
    const files = listMigrationFiles();
    const idx004 = files.indexOf('004_match_engine_version.sql');
    const idx005 = files.indexOf('005_v2_classes_spells_loadout.sql');
    assert.ok(idx004 >= 0);
    assert.ok(idx005 > idx004);
  });

  it('formate les champs v2 sans casser les lignes v1 legacy', () => {
    const legacy = formatClassRow({
      class_id: 1,
      name: 'Guerrier',
      description: 'Desc',
      base_health: 100,
      base_range: 1,
      base_damage: 25,
      base_action_points: 3,
      available_functions: [],
      required_mission_id: null,
    });
    assert.equal('spells' in legacy, false);
    assert.equal('base_movement_points' in legacy, false);

    const v2 = formatClassRow({
      class_id: 4,
      name: 'Technomancien',
      description: ARCHETYPES_V2.Technomancien.description,
      role: ARCHETYPES_V2.Technomancien.role,
      icon: ARCHETYPES_V2.Technomancien.icon,
      base_health: 110,
      base_range: 3,
      base_damage: 14,
      base_action_points: 7,
      base_movement_points: 4,
      spells: ARCHETYPES_V2.Technomancien.spells,
      available_functions: [],
      required_mission_id: null,
    });
    assert.equal(v2.base_movement_points, 4);
    assert.equal(v2.stats.movement_points, 4);
    assert.equal(v2.role, ARCHETYPES_V2.Technomancien.role);
    assert.equal(v2.icon, 'class_techno');
    assert.equal(v2.spells.length, 5);
  });

  it('expose les colonnes v2 sur GET /api/classes et /:id', async () => {
    const row = {
      class_id: 1,
      name: 'Guerrier',
      description: 'Desc',
      role: 'Bruiser corps-à-corps',
      icon: 'class_warrior',
      base_health: 130,
      base_range: 1,
      base_damage: 18,
      base_action_points: 6,
      base_movement_points: 4,
      spells: JSON.stringify(ARCHETYPES_V2.Guerrier.spells),
      available_functions: [],
      required_mission_id: null,
    };
    const queries = [];
    const fakeDb = {
      async query(sql) {
        queries.push(sql);
        return { rows: [row] };
      },
    };

    const resList = createMockRes();
    await createGetClassesHandler(fakeDb)({}, resList);
    assert.equal(resList.statusCode, 200);
    assert.ok(queries[0].includes('base_movement_points'));
    assert.ok(queries[0].includes('spells'));
    assert.equal(resList.body.classes[0].spells.length, 5);

    const resOne = createMockRes();
    await createGetClassByIdHandler(fakeDb)({ params: { id: '1' } }, resOne);
    assert.equal(resOne.statusCode, 200);
    assert.equal(resOne.body.class.stats.movement_points, 4);
  });

  it('supporte LOADOUT et savePlayerLoadout dans matchRepository', async () => {
    assert.ok(MATCH_STATUSES.includes('LOADOUT'));
    const calls = [];
    const repo = createMatchRepository({
      async query(sql, params) {
        calls.push({ sql, params });
        return { rows: [{ match_id: 10, status: 'LOADOUT' }] };
      },
    });

    await repo.createMatch({
      player1Id: 1,
      player2Id: 2,
      status: 'LOADOUT',
      engineVersion: '2.0.0',
      p1Loadout: ['charge', 'rage'],
      p2Loadout: ['shield', 'anchor'],
    });
    assert.ok(calls[0].sql.includes('p1_loadout'));
    assert.equal(calls[0].params[9], '["charge","rage"]');
    assert.equal(calls[0].params[10], '["shield","anchor"]');

    await repo.savePlayerLoadout(10, 2, ['shield', 'grapple']);
    assert.ok(calls[1].sql.includes('SET p2_loadout = $2::jsonb'));
    assert.equal(calls[1].params[1], '["shield","grapple"]');
  });
});
