import { pool } from '../db/pool.js';

function assertPositiveInt(value, label) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`${label} invalide.`);
  }
  return num;
}

/**
 * Construit le repository PostgreSQL pour la progression des missions joueurs (Issue #60).
 */
export function createMissionRepository(db = pool) {
  return {
    async getPlayerMissions(playerId) {
      const safePlayerId = assertPositiveInt(playerId, 'playerId');
      const result = await db.query(
        `SELECT
           mp.mission_id,
           mp.description,
           mp.required_wins,
           mp.conditional_class_id,
           cond.name AS conditional_class_name,
           COALESCE(pmp.current_wins, 0) AS current_wins,
           COALESCE(pmp.completed, FALSE) AS completed,
           pmp.completed_at,
           reward.class_id AS reward_class_id,
           reward.name AS reward_class_name
         FROM mission_progression mp
         LEFT JOIN player_mission_progress pmp
           ON pmp.mission_id = mp.mission_id AND pmp.player_id = $1
         LEFT JOIN class cond
           ON cond.class_id = mp.conditional_class_id
         LEFT JOIN class reward
           ON reward.required_mission_id = mp.mission_id
         ORDER BY mp.mission_id ASC`,
        [safePlayerId]
      );
      return result.rows;
    },

    async getMissionById(missionId) {
      const safeMissionId = assertPositiveInt(missionId, 'missionId');
      const result = await db.query(
        `SELECT mission_id, description, required_wins, conditional_class_id
         FROM mission_progression
         WHERE mission_id = $1`,
        [safeMissionId]
      );
      return result.rows[0] ?? null;
    },

    async incrementMissionProgress({
      playerId,
      missionId,
      requiredWins,
      increment = 1,
    }) {
      const safePlayerId = assertPositiveInt(playerId, 'playerId');
      const safeMissionId = assertPositiveInt(missionId, 'missionId');
      const safeRequiredWins = assertPositiveInt(requiredWins, 'requiredWins');
      const safeIncrement = assertPositiveInt(increment, 'increment');

      const result = await db.query(
        `INSERT INTO player_mission_progress (
           player_id, mission_id, current_wins, completed, completed_at
         )
         VALUES (
           $1,
           $2,
           LEAST($3, $4),
           $3 >= $4,
           CASE WHEN $3 >= $4 THEN CURRENT_TIMESTAMP ELSE NULL END
         )
         ON CONFLICT (player_id, mission_id) DO UPDATE SET
           current_wins = LEAST(player_mission_progress.current_wins + $3, $4),
           completed = player_mission_progress.completed
             OR (player_mission_progress.current_wins + $3) >= $4,
           completed_at = COALESCE(
             player_mission_progress.completed_at,
             CASE
               WHEN (player_mission_progress.current_wins + $3) >= $4
                 THEN CURRENT_TIMESTAMP
               ELSE NULL
             END
           )
         RETURNING player_id, mission_id, current_wins, completed, completed_at`,
        [safePlayerId, safeMissionId, safeIncrement, safeRequiredWins]
      );

      return result.rows[0] ?? null;
    },
  };
}
