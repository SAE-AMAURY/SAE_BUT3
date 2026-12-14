import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listMigrationFiles } from '../db/migrate.js';
import * as repoModule from '../services/matchRepository.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const initSqlPath = path.resolve(__dirname, '../db/init.sql');
const migration002Path = path.resolve(
  __dirname,
  '../db/migrations/002_multi_round_schema.sql'
);

const initSql = fs.readFileSync(initSqlPath, 'utf8');

describe('Sprint 9 - Issue #51 : Schéma multi-manches (match & match_round)', () => {
  describe('Schéma SQL dans backend/db/init.sql', () => {
    it('étend la table match avec les colonnes multi-manches et ELO', () => {
      const createMatch = initSql.match(
        /CREATE TABLE IF NOT EXISTS match\s*\(([\s\S]*?)\);/
      );
      assert.ok(createMatch, 'Table match introuvable dans init.sql');

      const body = createMatch[1];
      const requiredTokens = [
        'status VARCHAR(20) NOT NULL DEFAULT',
        'current_round INT NOT NULL DEFAULT 1',
        'winner_id INT REFERENCES "user"(player_id)',
        'p1_class_id INT REFERENCES class(class_id)',
        'p2_class_id INT REFERENCES class(class_id)',
        'p1_elo_before INT',
        'p2_elo_before INT',
        'p1_elo_delta INT NOT NULL DEFAULT 0',
        'p2_elo_delta INT NOT NULL DEFAULT 0',
        'map_config JSONB NOT NULL DEFAULT',
        'finished_at TIMESTAMP',
        'CONSTRAINT chk_match_status CHECK',
        'CONSTRAINT chk_match_current_round CHECK',
      ];

      for (const token of requiredTokens) {
        assert.ok(
          body.includes(token),
          `Définition manquante dans match : ${token}`
        );
      }

      assert.ok(
        initSql.includes('ALTER TABLE match ADD COLUMN IF NOT EXISTS status')
      );
      assert.ok(
        initSql.includes(
          'ALTER TABLE match ADD COLUMN IF NOT EXISTS current_round'
        )
      );
      assert.ok(
        initSql.includes(
          'ALTER TABLE match ADD COLUMN IF NOT EXISTS map_config'
        )
      );
    });

    it('crée la table match_round avec unicité (match_id, round_number) et JSONB', () => {
      const createRound = initSql.match(
        /CREATE TABLE IF NOT EXISTS match_round\s*\(([\s\S]*?)\);/
      );
      assert.ok(createRound, 'Table match_round introuvable dans init.sql');

      const body = createRound[1];
      const requiredTokens = [
        'round_id SERIAL PRIMARY KEY',
        'match_id INT NOT NULL REFERENCES match(match_id) ON DELETE CASCADE',
        'round_number INT NOT NULL',
        'winner_id INT REFERENCES "user"(player_id)',
        'finish_reason VARCHAR(50) NOT NULL',
        'p1_code TEXT NOT NULL',
        'p2_code TEXT NOT NULL',
        'obstacles JSONB NOT NULL DEFAULT',
        'replay_log JSONB NOT NULL',
        'created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP',
        'CONSTRAINT chk_match_round_number CHECK (round_number BETWEEN 1 AND 3)',
        'CONSTRAINT uq_match_round UNIQUE (match_id, round_number)',
      ];

      for (const token of requiredTokens) {
        assert.ok(
          body.includes(token),
          `Définition manquante dans match_round : ${token}`
        );
      }
    });
  });

  describe('Migration incrémentale 002_multi_round_schema.sql', () => {
    it('existe dans migrations/ et est détectée dans l’ordre par listMigrationFiles', () => {
      assert.equal(fs.existsSync(migration002Path), true);

      const files = listMigrationFiles();
      const idx001 = files.indexOf('001_mission_progression_unique.sql');
      const idx002 = files.indexOf('002_multi_round_schema.sql');
      assert.ok(idx001 >= 0);
      assert.ok(idx002 > idx001);

      const sql = fs.readFileSync(migration002Path, 'utf8');
      assert.ok(sql.includes('ALTER TABLE match ADD COLUMN IF NOT EXISTS'));
      assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS match_round'));
      assert.ok(sql.includes('pg_constraint'));
      assert.ok(sql.includes('chk_match_status'));
      assert.ok(sql.includes('chk_match_current_round'));
      assert.ok(sql.includes('uq_match_round'));
    });
  });

  describe('matchRepository (createMatchRepository)', () => {
    it('valide les paramètres de createMatch et exécute un INSERT paramétré', async () => {
      assert.equal(typeof repoModule.createMatchRepository, 'function');
      assert.ok(Array.isArray(repoModule.MATCH_STATUSES));

      const calls = [];
      const repo = repoModule.createMatchRepository({
        async query(sql, params) {
          calls.push({ sql, params });
          return {
            rows: [
              {
                match_id: 55,
                player_1_id: params[0],
                player_2_id: params[1],
                status: params[4],
                current_round: 1,
              },
            ],
          };
        },
      });

      await assert.rejects(
        () => repo.createMatch({ player1Id: 1, player2Id: 1 }),
        /distincts/i
      );
      await assert.rejects(
        () => repo.createMatch({ player1Id: 0, player2Id: 2 }),
        /invalide/i
      );
      await assert.rejects(
        () => repo.createMatch({ player1Id: 1, player2Id: 2, status: 'BOGUS' }),
        /statut/i
      );
      assert.equal(calls.length, 0);

      const created = await repo.createMatch({
        player1Id: 1,
        player2Id: 2,
        p1ClassId: 1,
        p2ClassId: 3,
        p1EloBefore: 1000,
        p2EloBefore: 1050,
        mapConfig: { width: 10, height: 6, obstacles: [{ x: 4, y: 2 }] },
      });

      assert.equal(calls.length, 1);
      assert.ok(calls[0].sql.includes('INSERT INTO match'));
      assert.ok(calls[0].sql.includes('$1'));
      assert.equal(created.match_id, 55);
      assert.equal(created.status, 'CODING');
    });

    it('récupère un match par ID et met à jour son état de manière contrôlée', async () => {
      assert.equal(typeof repoModule.createMatchRepository, 'function');

      const calls = [];
      const repo = repoModule.createMatchRepository({
        async query(sql, params) {
          calls.push({ sql, params });
          if (sql.includes('FROM match WHERE match_id = $1')) {
            return {
              rows:
                params[0] === 55 ? [{ match_id: 55, status: 'CODING' }] : [],
            };
          }
          return {
            rows: [
              {
                match_id: 55,
                status: params[1],
                current_round: params[2],
                score_p1: params[3],
                score_p2: params[4],
              },
            ],
          };
        },
      });

      const found = await repo.getMatchById(55);
      assert.equal(found.match_id, 55);
      const missing = await repo.getMatchById(999);
      assert.equal(missing, null);

      await assert.rejects(
        () => repo.updateMatchState(55, { status: 'INVALID' }),
        /statut/i
      );
      await assert.rejects(
        () => repo.updateMatchState(55, { status: 'CODING', currentRound: 4 }),
        /round/i
      );

      const updated = await repo.updateMatchState(55, {
        status: 'INTERMISSION',
        currentRound: 2,
        scoreP1: 1,
        scoreP2: 0,
      });
      assert.equal(updated.status, 'INTERMISSION');
      assert.equal(updated.current_round, 2);
      assert.equal(updated.score_p1, 1);
    });

    it('enregistre et relit les manches (saveMatchRound / getMatchRounds) en JSONB', async () => {
      assert.equal(typeof repoModule.createMatchRepository, 'function');

      const calls = [];
      const sampleReplay = {
        metadata: { matchId: 55 },
        rounds: [],
        result: null,
      };
      const repo = repoModule.createMatchRepository({
        async query(sql, params) {
          calls.push({ sql, params });
          if (sql.includes('INSERT INTO match_round')) {
            return {
              rows: [
                {
                  round_id: 12,
                  match_id: params[0],
                  round_number: params[1],
                  winner_id: params[2],
                  finish_reason: params[3],
                  obstacles: JSON.parse(params[6]),
                  replay_log: JSON.parse(params[7]),
                },
              ],
            };
          }
          return {
            rows: [
              { round_id: 12, match_id: 55, round_number: 1 },
              { round_id: 13, match_id: 55, round_number: 2 },
            ],
          };
        },
      });

      await assert.rejects(
        () =>
          repo.saveMatchRound({
            matchId: 55,
            roundNumber: 4,
            finishReason: 'ELIMINATION',
            p1Code: 'pass',
            p2Code: 'pass',
            replayLog: sampleReplay,
          }),
        /round/i
      );

      await assert.rejects(
        () =>
          repo.saveMatchRound({
            matchId: 55,
            roundNumber: 1,
            finishReason: 'ELIMINATION',
            p1Code: 123,
            p2Code: 'pass',
            replayLog: sampleReplay,
          }),
        /code/i
      );

      const saved = await repo.saveMatchRound({
        matchId: 55,
        roundNumber: 1,
        winnerId: 1,
        finishReason: 'ELIMINATION',
        p1Code: 'def on_tick(g): g.wait()',
        p2Code: 'def on_tick(g): g.wait()',
        obstacles: [{ x: 3, y: 3 }],
        replayLog: sampleReplay,
      });

      assert.ok(
        calls[0].sql.includes('ON CONFLICT (match_id, round_number) DO UPDATE')
      );
      assert.equal(typeof calls[0].params[6], 'string');
      assert.equal(typeof calls[0].params[7], 'string');
      assert.equal(saved.round_id, 12);
      assert.deepEqual(saved.obstacles, [{ x: 3, y: 3 }]);

      const rounds = await repo.getMatchRounds(55);
      assert.equal(rounds.length, 2);
      assert.ok(calls[1].sql.includes('ORDER BY round_number ASC'));
    });

    it('clôture le match avec finalizeMatchElo', async () => {
      assert.equal(typeof repoModule.createMatchRepository, 'function');

      const calls = [];
      const repo = repoModule.createMatchRepository({
        async query(sql, params) {
          calls.push({ sql, params });
          return {
            rows: [
              {
                match_id: params[0],
                winner_id: params[1],
                score_p1: params[2],
                score_p2: params[3],
                p1_elo_delta: params[4],
                p2_elo_delta: params[5],
                status: params[6],
              },
            ],
          };
        },
      });

      const finalized = await repo.finalizeMatchElo(55, {
        winnerId: 1,
        scoreP1: 2,
        scoreP2: 1,
        p1EloDelta: 16,
        p2EloDelta: -16,
      });

      assert.ok(calls[0].sql.includes('finished_at = CURRENT_TIMESTAMP'));
      assert.equal(finalized.status, 'FINISHED');
      assert.equal(finalized.p1_elo_delta, 16);
      assert.equal(finalized.p2_elo_delta, -16);
    });
  });
});
