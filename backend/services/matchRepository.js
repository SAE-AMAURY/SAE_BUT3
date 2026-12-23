import { pool } from '../db/pool.js';
import { DEFAULT_MATCH_MODE, normalizeMatchMode } from './matchModes.js';

export const MATCH_STATUSES = Object.freeze([
  'LOADOUT',
  'CODING',
  'SIMULATING',
  'INTERMISSION',
  'FINISHED',
  'CANCELLED',
]);

export const DEFAULT_ENGINE_VERSION = '1.0.0';
const SEMVER_REGEX = /^\d+\.\d+\.\d+$/;

export function normalizeEngineVersion(
  value,
  fallback = DEFAULT_ENGINE_VERSION
) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  if (typeof value !== 'string' || !SEMVER_REGEX.test(value.trim())) {
    throw new Error(`engineVersion invalide (SemVer attendu) : ${value}`);
  }
  return value.trim();
}

const MATCH_COLUMNS = `
  match_id, player_1_id, player_2_id, score_p1, score_p2,
  status, current_round, winner_id, p1_class_id, p2_class_id,
  p1_elo_before, p2_elo_before, p1_elo_delta, p2_elo_delta,
  map_config, engine_version, mode, p1_loadout, p2_loadout,
  match_date, finished_at
`.trim();

const ROUND_COLUMNS = `
  round_id, match_id, round_number, winner_id, finish_reason,
  p1_code, p2_code, obstacles, replay_log, created_at
`.trim();

function assertPositiveInt(value, label) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`${label} invalide.`);
  }
  return num;
}

function assertOptionalPositiveInt(value, label) {
  if (value === undefined || value === null) {
    return null;
  }
  return assertPositiveInt(value, label);
}

function assertValidStatus(status) {
  if (!MATCH_STATUSES.includes(status)) {
    throw new Error(`Statut de match invalide : ${status}`);
  }
  return status;
}

function assertValidRoundNumber(roundNumber) {
  const num = Number(roundNumber);
  if (!Number.isInteger(num) || num < 1 || num > 3) {
    throw new Error('Numéro de round invalide (attendu entre 1 et 3).');
  }
  return num;
}

/**
 * Construit le repository PostgreSQL pour les matchs multi-manches et leurs replays (Issue #51).
 */
export function createMatchRepository(db = pool) {
  return {
    async createMatch({
      player1Id,
      player2Id,
      p1ClassId = null,
      p2ClassId = null,
      p1EloBefore = null,
      p2EloBefore = null,
      status = 'CODING',
      mapConfig = {},
      engineVersion = DEFAULT_ENGINE_VERSION,
      p1Loadout = [],
      p2Loadout = [],
      mode = DEFAULT_MATCH_MODE,
    }) {
      const p1 = assertPositiveInt(player1Id, 'player1Id');
      const p2 = assertPositiveInt(player2Id, 'player2Id');
      if (p1 === p2) {
        throw new Error('player1Id et player2Id doivent être distincts.');
      }

      const safeStatus = assertValidStatus(status);
      const safeP1Class = assertOptionalPositiveInt(p1ClassId, 'p1ClassId');
      const safeP2Class = assertOptionalPositiveInt(p2ClassId, 'p2ClassId');
      const safeEngineVersion = normalizeEngineVersion(engineVersion);
      const safeP1Loadout = Array.isArray(p1Loadout) ? p1Loadout : [];
      const safeP2Loadout = Array.isArray(p2Loadout) ? p2Loadout : [];
      const safeMode = normalizeMatchMode(mode, DEFAULT_MATCH_MODE);

      const result = await db.query(
        `INSERT INTO match (
           player_1_id, player_2_id, p1_class_id, p2_class_id,
           status, current_round, p1_elo_before, p2_elo_before,
           map_config, engine_version, p1_loadout, p2_loadout, mode
         )
         VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8::jsonb, $9, $10::jsonb, $11::jsonb, $12)
         RETURNING ${MATCH_COLUMNS}`,
        [
          p1,
          p2,
          safeP1Class,
          safeP2Class,
          safeStatus,
          p1EloBefore,
          p2EloBefore,
          JSON.stringify(mapConfig ?? {}),
          safeEngineVersion,
          JSON.stringify(safeP1Loadout),
          JSON.stringify(safeP2Loadout),
          safeMode,
        ]
      );

      return result.rows[0] ?? null;
    },

    async savePlayerLoadout(matchId, playerSlot, loadout) {
      const id = assertPositiveInt(matchId, 'matchId');
      if (playerSlot !== 1 && playerSlot !== 2) {
        throw new Error('playerSlot invalide (attendu 1 ou 2).');
      }
      if (!Array.isArray(loadout)) {
        throw new Error('loadout doit être un tableau de sorts.');
      }
      const column = playerSlot === 1 ? 'p1_loadout' : 'p2_loadout';
      const result = await db.query(
        `UPDATE match
         SET ${column} = $2::jsonb
         WHERE match_id = $1
         RETURNING ${MATCH_COLUMNS}`,
        [id, JSON.stringify(loadout)]
      );
      return result.rows[0] ?? null;
    },

    async getMatchById(matchId) {
      const id = assertPositiveInt(matchId, 'matchId');
      const result = await db.query(
        `SELECT ${MATCH_COLUMNS} FROM match WHERE match_id = $1`,
        [id]
      );
      return result.rows[0] ?? null;
    },

    async updateMatchState(
      matchId,
      { status, currentRound = 1, scoreP1 = 0, scoreP2 = 0 }
    ) {
      const id = assertPositiveInt(matchId, 'matchId');
      const safeStatus = assertValidStatus(status);
      const safeRound = assertValidRoundNumber(currentRound);

      const result = await db.query(
        `UPDATE match
         SET status = $2,
             current_round = $3,
             score_p1 = $4,
             score_p2 = $5
         WHERE match_id = $1
         RETURNING ${MATCH_COLUMNS}`,
        [id, safeStatus, safeRound, scoreP1, scoreP2]
      );
      return result.rows[0] ?? null;
    },

    async saveMatchRound({
      matchId,
      roundNumber,
      winnerId = null,
      finishReason,
      p1Code,
      p2Code,
      obstacles = [],
      replayLog,
    }) {
      const safeMatchId = assertPositiveInt(matchId, 'matchId');
      const safeRound = assertValidRoundNumber(roundNumber);
      const safeWinner = assertOptionalPositiveInt(winnerId, 'winnerId');

      if (typeof finishReason !== 'string' || !finishReason.trim()) {
        throw new Error('finishReason obligatoire.');
      }
      if (typeof p1Code !== 'string' || typeof p2Code !== 'string') {
        throw new Error('Les codes p1Code et p2Code doivent être des chaînes.');
      }
      if (!replayLog || typeof replayLog !== 'object') {
        throw new Error('replayLog doit être un objet JSON.');
      }

      const result = await db.query(
        `INSERT INTO match_round (
           match_id, round_number, winner_id, finish_reason,
           p1_code, p2_code, obstacles, replay_log
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
         ON CONFLICT (match_id, round_number) DO UPDATE SET
           winner_id = EXCLUDED.winner_id,
           finish_reason = EXCLUDED.finish_reason,
           p1_code = EXCLUDED.p1_code,
           p2_code = EXCLUDED.p2_code,
           obstacles = EXCLUDED.obstacles,
           replay_log = EXCLUDED.replay_log
         RETURNING ${ROUND_COLUMNS}`,
        [
          safeMatchId,
          safeRound,
          safeWinner,
          finishReason.trim(),
          p1Code,
          p2Code,
          JSON.stringify(Array.isArray(obstacles) ? obstacles : []),
          JSON.stringify(replayLog),
        ]
      );

      return result.rows[0] ?? null;
    },

    async getMatchRounds(matchId) {
      const id = assertPositiveInt(matchId, 'matchId');
      const result = await db.query(
        `SELECT ${ROUND_COLUMNS}
         FROM match_round
         WHERE match_id = $1
         ORDER BY round_number ASC`,
        [id]
      );
      return result.rows;
    },

    async finalizeMatchElo(
      matchId,
      {
        winnerId = null,
        scoreP1 = 0,
        scoreP2 = 0,
        p1EloDelta = 0,
        p2EloDelta = 0,
        status = 'FINISHED',
      }
    ) {
      const id = assertPositiveInt(matchId, 'matchId');
      const safeWinner = assertOptionalPositiveInt(winnerId, 'winnerId');
      const safeStatus = assertValidStatus(status);

      const result = await db.query(
        `UPDATE match
         SET winner_id = $2,
             score_p1 = $3,
             score_p2 = $4,
             p1_elo_delta = $5,
             p2_elo_delta = $6,
             status = $7,
             finished_at = CURRENT_TIMESTAMP
         WHERE match_id = $1
         RETURNING ${MATCH_COLUMNS}`,
        [id, safeWinner, scoreP1, scoreP2, p1EloDelta, p2EloDelta, safeStatus]
      );

      return result.rows[0] ?? null;
    },
  };
}
