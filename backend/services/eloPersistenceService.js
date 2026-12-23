import { pool } from '../db/pool.js';
import {
  DEFAULT_INITIAL_ELO,
  DEFAULT_K_FACTOR,
  MIN_ELO,
  calculateMatchElo,
  formatMatchEloForEvent,
} from './eloService.js';
import { isRankedMode, normalizeMatchMode } from './matchModes.js';

const MATCH_COLUMNS = `
  match_id, player_1_id, player_2_id, score_p1, score_p2,
  status, current_round, winner_id, p1_class_id, p2_class_id,
  p1_elo_before, p2_elo_before, p1_elo_delta, p2_elo_delta,
  map_config, mode, match_date, finished_at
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

function assertNonNegativeInt(value, label) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0) {
    throw new Error(`${label} invalide.`);
  }
  return num;
}

/**
 * Service de persistance atomique ELO + résultat final du match (Issue #56).
 */
export function createEloPersistenceService({
  dbPool = pool,
  kFactor = DEFAULT_K_FACTOR,
  minElo = MIN_ELO,
} = {}) {
  return {
    async persistMatchResult({
      matchId,
      winnerId = null,
      scores = { p1: 0, p2: 0 },
    } = {}) {
      const safeMatchId = assertPositiveInt(matchId, 'matchId');
      const safeWinnerId = assertOptionalPositiveInt(winnerId, 'winnerId');
      const scoreP1 = assertNonNegativeInt(scores?.p1 ?? 0, 'scoreP1');
      const scoreP2 = assertNonNegativeInt(scores?.p2 ?? 0, 'scoreP2');

      const client = await dbPool.connect();
      try {
        await client.query('BEGIN');

        const matchRes = await client.query(
          `SELECT ${MATCH_COLUMNS}
           FROM match
           WHERE match_id = $1
           FOR UPDATE`,
          [safeMatchId]
        );
        const matchRow = matchRes.rows[0] ?? null;
        if (!matchRow) {
          throw new Error(`Match ${safeMatchId} introuvable.`);
        }

        if (
          matchRow.status === 'FINISHED' &&
          matchRow.finished_at !== null &&
          matchRow.finished_at !== undefined
        ) {
          const p1Before = Number(
            matchRow.p1_elo_before ?? DEFAULT_INITIAL_ELO
          );
          const p2Before = Number(
            matchRow.p2_elo_before ?? DEFAULT_INITIAL_ELO
          );
          const p1Delta = Number(matchRow.p1_elo_delta ?? 0);
          const p2Delta = Number(matchRow.p2_elo_delta ?? 0);

          await client.query('COMMIT');
          return {
            match: matchRow,
            elo: {
              p1: {
                before: p1Before,
                after: p1Before + p1Delta,
                delta: p1Delta,
              },
              p2: {
                before: p2Before,
                after: p2Before + p2Delta,
                delta: p2Delta,
              },
            },
            alreadyFinalized: true,
            persisted: true,
          };
        }

        const p1Id = assertPositiveInt(matchRow.player_1_id, 'player_1_id');
        const p2Id = assertPositiveInt(matchRow.player_2_id, 'player_2_id');
        const matchMode = normalizeMatchMode(matchRow.mode, 'RANKED');
        const ranked = isRankedMode(matchMode);

        const usersRes = await client.query(
          `SELECT player_id, elo_rank
           FROM "user"
           WHERE player_id IN ($1, $2)
           ORDER BY player_id ASC
           FOR UPDATE`,
          [p1Id, p2Id]
        );

        const usersById = new Map(
          usersRes.rows.map((row) => [Number(row.player_id), row])
        );
        const p1User = usersById.get(p1Id);
        const p2User = usersById.get(p2Id);
        if (!p1User || !p2User) {
          throw new Error(
            `Joueur(s) introuvable(s) pour le match ${safeMatchId}.`
          );
        }

        const p1Rating = p1User.elo_rank ?? DEFAULT_INITIAL_ELO;
        const p2Rating = p2User.elo_rank ?? DEFAULT_INITIAL_ELO;
        let elo;

        if (ranked) {
          const eloResult = calculateMatchElo({
            player1Id: p1Id,
            player2Id: p2Id,
            p1Rating,
            p2Rating,
            winnerId: safeWinnerId,
            kFactor,
            minElo,
          });
          elo = formatMatchEloForEvent(eloResult);

          await client.query(
            `UPDATE "user"
             SET elo_rank = $2
             WHERE player_id = $1
             RETURNING player_id, elo_rank`,
            [p1Id, elo.p1.after]
          );

          await client.query(
            `UPDATE "user"
             SET elo_rank = $2
             WHERE player_id = $1
             RETURNING player_id, elo_rank`,
            [p2Id, elo.p2.after]
          );
        } else {
          elo = {
            p1: { before: Number(p1Rating), after: Number(p1Rating), delta: 0 },
            p2: { before: Number(p2Rating), after: Number(p2Rating), delta: 0 },
          };
        }

        const updatedMatchRes = await client.query(
          `UPDATE match
           SET winner_id = $2,
               score_p1 = $3,
               score_p2 = $4,
               p1_elo_before = $5,
               p2_elo_before = $6,
               p1_elo_delta = $7,
               p2_elo_delta = $8,
               status = 'FINISHED',
               finished_at = CURRENT_TIMESTAMP
           WHERE match_id = $1
           RETURNING ${MATCH_COLUMNS}`,
          [
            safeMatchId,
            safeWinnerId,
            scoreP1,
            scoreP2,
            elo.p1.before,
            elo.p2.before,
            elo.p1.delta,
            elo.p2.delta,
          ]
        );

        await client.query('COMMIT');
        return {
          match: updatedMatchRes.rows[0] ?? null,
          elo,
          mode: matchMode,
          eloUpdated: ranked,
          alreadyFinalized: false,
          persisted: true,
        };
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore les erreurs secondaires de rollback
        }
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
