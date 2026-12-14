import { pool } from '../db/pool.js';
import { createMissionRepository } from './missionRepository.js';

function parsePositiveInt(value) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

/**
 * Service de progression des missions post-match et déblocage automatique de classes (Issues #61 & #62).
 */
export function createMissionService({
  db = pool,
  missionRepository = createMissionRepository(db),
} = {}) {
  async function unlockClassesForCompletedMission(playerId, missionId) {
    const safePlayerId = parsePositiveInt(playerId);
    const safeMissionId = parsePositiveInt(missionId);
    if (safePlayerId === null || safeMissionId === null) {
      return [];
    }

    const classesRes = await db.query(
      `SELECT class_id, name, description
       FROM class
       WHERE required_mission_id = $1
       ORDER BY class_id ASC`,
      [safeMissionId]
    );

    const unlockedClasses = [];
    for (const cls of classesRes.rows) {
      const insertRes = await db.query(
        `INSERT INTO player_unlock (player_id, unlocked_class_id)
         VALUES ($1, $2)
         ON CONFLICT (player_id, unlocked_class_id) DO NOTHING
         RETURNING player_id, unlocked_class_id, unlock_date`,
        [safePlayerId, cls.class_id]
      );

      if (insertRes.rows.length > 0) {
        unlockedClasses.push({
          class_id: cls.class_id,
          name: cls.name,
          description: cls.description ?? '',
          unlocked_by_mission_id: safeMissionId,
          unlock_date: insertRes.rows[0].unlock_date ?? null,
        });
      }
    }

    return unlockedClasses;
  }

  async function processMatchMissions({
    winnerId = null,
    player1Id,
    player2Id,
    p1ClassId = null,
    p2ClassId = null,
  } = {}) {
    const safeWinnerId = parsePositiveInt(winnerId);
    if (safeWinnerId === null) {
      return { missionsUpdated: [], unlockedClasses: [] };
    }

    const safeP1Id = parsePositiveInt(player1Id);
    const safeP2Id = parsePositiveInt(player2Id);
    const winnerClassId =
      safeWinnerId === safeP1Id
        ? parsePositiveInt(p1ClassId)
        : safeWinnerId === safeP2Id
          ? parsePositiveInt(p2ClassId)
          : null;

    const missions = await missionRepository.getPlayerMissions(safeWinnerId);
    const missionsUpdated = [];
    const unlockedClasses = [];

    for (const mission of missions) {
      if (mission.completed) {
        continue;
      }

      const condClassId = parsePositiveInt(mission.conditional_class_id);
      if (condClassId !== null && condClassId !== winnerClassId) {
        continue;
      }

      const updated = await missionRepository.incrementMissionProgress({
        playerId: safeWinnerId,
        missionId: mission.mission_id,
        requiredWins: Number(mission.required_wins),
        increment: 1,
      });

      if (!updated) {
        continue;
      }

      missionsUpdated.push({
        mission_id: mission.mission_id,
        description: mission.description,
        current_wins: Number(updated.current_wins),
        required_wins: Number(mission.required_wins),
        completed: Boolean(updated.completed),
        completed_at: updated.completed_at ?? null,
      });

      if (updated.completed) {
        const newlyUnlocked = await unlockClassesForCompletedMission(
          safeWinnerId,
          mission.mission_id
        );
        unlockedClasses.push(...newlyUnlocked);
      }
    }

    return { missionsUpdated, unlockedClasses };
  }

  return {
    unlockClassesForCompletedMission,
    processMatchMissions,
  };
}
