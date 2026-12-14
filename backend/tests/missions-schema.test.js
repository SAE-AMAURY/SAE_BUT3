import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listMigrationFiles } from '../db/migrate.js';
import * as missionModule from '../services/missionRepository.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const initSqlPath = path.resolve(__dirname, '../db/init.sql');
const migration003Path = path.resolve(
  __dirname,
  '../db/migrations/003_player_mission_progress.sql'
);

const initSql = fs.readFileSync(initSqlPath, 'utf8');

describe('Sprint 11 - Issue #60 : Tables de progression des missions', () => {
  describe('Schéma SQL dans backend/db/init.sql', () => {
    it('garantit les contraintes de mission_progression et le seed idempotent', () => {
      const createMission = initSql.match(
        /CREATE TABLE IF NOT EXISTS mission_progression\s*\(([\s\S]*?)\);/
      );
      assert.ok(createMission, 'Table mission_progression introuvable');

      const body = createMission[1];
      assert.ok(
        body.includes('CONSTRAINT uq_mission_description UNIQUE (description)')
      );
      assert.ok(
        body.includes(
          'CONSTRAINT chk_mission_required_wins_positive CHECK (required_wins > 0)'
        )
      );
      assert.ok(initSql.includes('ON CONFLICT (description) DO NOTHING'));
      assert.ok(initSql.includes('chk_mission_required_wins_positive'));
    });

    it('crée player_mission_progress avec PK composite, compteurs et index', () => {
      const createProgress = initSql.match(
        /CREATE TABLE IF NOT EXISTS player_mission_progress\s*\(([\s\S]*?)\);/
      );
      assert.ok(
        createProgress,
        'Table player_mission_progress introuvable dans init.sql'
      );

      const body = createProgress[1];
      const requiredTokens = [
        'player_id INT NOT NULL REFERENCES "user"(player_id) ON DELETE CASCADE',
        'mission_id INT NOT NULL REFERENCES mission_progression(mission_id) ON DELETE CASCADE',
        'current_wins INT NOT NULL DEFAULT 0',
        'completed BOOLEAN NOT NULL DEFAULT FALSE',
        'completed_at TIMESTAMP',
        'PRIMARY KEY (player_id, mission_id)',
        'CONSTRAINT chk_player_mission_wins_non_negative CHECK (current_wins >= 0)',
      ];

      for (const token of requiredTokens) {
        assert.ok(
          body.includes(token),
          `Définition manquante dans player_mission_progress : ${token}`
        );
      }

      assert.ok(
        initSql.includes('idx_player_mission_progress_mission_id'),
        'Index idx_player_mission_progress_mission_id manquant'
      );
    });

    it('verrouille les classes Tank et Sniper via required_mission_id tout en laissant Guerrier libre', () => {
      assert.ok(initSql.includes("WHERE name = 'Tank'"));
      assert.ok(initSql.includes("WHERE name = 'Sniper'"));
      assert.ok(initSql.includes('SET required_mission_id ='));
    });
  });

  describe('Migration incrémentale 003_player_mission_progress.sql', () => {
    it('existe, est listée par listMigrationFiles et contient la migration idempotente', () => {
      assert.equal(fs.existsSync(migration003Path), true);

      const files = listMigrationFiles();
      assert.ok(files.includes('003_player_mission_progress.sql'));

      const sql = fs.readFileSync(migration003Path, 'utf8');
      assert.ok(
        sql.includes('CREATE TABLE IF NOT EXISTS player_mission_progress')
      );
      assert.ok(sql.includes('chk_mission_required_wins_positive'));
      assert.ok(sql.includes('ON CONFLICT (description) DO NOTHING'));
      assert.ok(sql.includes("WHERE name = 'Tank'"));
      assert.ok(sql.includes("WHERE name = 'Sniper'"));
    });
  });

  describe('missionRepository (createMissionRepository)', () => {
    it('retourne les missions et la progression d’un joueur via getPlayerMissions', async () => {
      assert.equal(typeof missionModule.createMissionRepository, 'function');

      const calls = [];
      const repo = missionModule.createMissionRepository({
        async query(sql, params) {
          calls.push({ sql, params });
          return {
            rows: [
              {
                mission_id: 1,
                description: 'Remporter 3 victoires en duel',
                required_wins: 3,
                current_wins: 2,
                completed: false,
                completed_at: null,
                conditional_class_id: null,
                conditional_class_name: null,
                reward_class_id: 2,
                reward_class_name: 'Tank',
              },
            ],
          };
        },
      });

      await assert.rejects(() => repo.getPlayerMissions('abc'), /invalide/i);
      await assert.rejects(() => repo.getPlayerMissions(0), /invalide/i);
      assert.equal(calls.length, 0);

      const missions = await repo.getPlayerMissions(7);
      assert.equal(calls.length, 1);
      assert.ok(calls[0].sql.includes('player_mission_progress'));
      assert.deepEqual(calls[0].params, [7]);
      assert.equal(missions.length, 1);
      assert.equal(missions[0].current_wins, 2);
      assert.equal(missions[0].reward_class_name, 'Tank');
    });

    it('récupère une mission par ID avec getMissionById', async () => {
      assert.equal(typeof missionModule.createMissionRepository, 'function');

      const calls = [];
      const repo = missionModule.createMissionRepository({
        async query(sql, params) {
          calls.push({ sql, params });
          return {
            rows: params[0] === 1 ? [{ mission_id: 1, required_wins: 3 }] : [],
          };
        },
      });

      await assert.rejects(() => repo.getMissionById(-1), /invalide/i);
      const found = await repo.getMissionById(1);
      assert.equal(found.mission_id, 1);
      assert.equal(await repo.getMissionById(99), null);
    });

    it('incrémente la progression et marque completed lors de l’atteinte du seuil', async () => {
      assert.equal(typeof missionModule.createMissionRepository, 'function');

      const calls = [];
      const repo = missionModule.createMissionRepository({
        async query(sql, params) {
          calls.push({ sql, params });
          return {
            rows: [
              {
                player_id: params[0],
                mission_id: params[1],
                current_wins: 3,
                completed: true,
                completed_at: '2026-12-14T10:30:00.000Z',
              },
            ],
          };
        },
      });

      await assert.rejects(
        () =>
          repo.incrementMissionProgress({
            playerId: 0,
            missionId: 1,
            requiredWins: 3,
          }),
        /invalide/i
      );
      await assert.rejects(
        () =>
          repo.incrementMissionProgress({
            playerId: 7,
            missionId: 1,
            requiredWins: 0,
          }),
        /invalide/i
      );

      const updated = await repo.incrementMissionProgress({
        playerId: 7,
        missionId: 1,
        requiredWins: 3,
        increment: 1,
      });

      assert.equal(calls.length, 1);
      assert.ok(
        calls[0].sql.includes('ON CONFLICT (player_id, mission_id) DO UPDATE')
      );
      assert.deepEqual(calls[0].params, [7, 1, 1, 3]);
      assert.equal(updated.completed, true);
      assert.equal(updated.current_wins, 3);
    });
  });
});
