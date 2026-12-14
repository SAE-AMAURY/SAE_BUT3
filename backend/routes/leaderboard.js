import { Router } from 'express';
import { pool } from '../db/pool.js';
import { optionalAuthenticateToken } from '../middleware/auth.js';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const LEADERBOARD_CTE = `
  WITH player_stats AS (
    SELECT
      u.player_id,
      u.username,
      u.elo_rank,
      COALESCE(SUM(CASE WHEN m.winner_id = u.player_id THEN 1 ELSE 0 END), 0)::int AS wins,
      COALESCE(SUM(CASE WHEN m.winner_id IS NOT NULL AND m.winner_id <> u.player_id THEN 1 ELSE 0 END), 0)::int AS losses,
      COALESCE(SUM(CASE WHEN m.match_id IS NOT NULL AND m.winner_id IS NULL THEN 1 ELSE 0 END), 0)::int AS draws,
      COUNT(m.match_id)::int AS matches_played
    FROM "user" u
    LEFT JOIN match m
      ON m.status = 'FINISHED'
     AND (m.player_1_id = u.player_id OR m.player_2_id = u.player_id)
    GROUP BY u.player_id, u.username, u.elo_rank
  ),
  ranked AS (
    SELECT
      ROW_NUMBER() OVER (ORDER BY elo_rank DESC, wins DESC, player_id ASC)::int AS rank,
      player_id,
      username,
      elo_rank,
      wins,
      losses,
      draws,
      matches_played
    FROM player_stats
  )
`.trim();

function parsePositiveInt(value, defaultValue, maxValue = Infinity) {
  if (value === undefined || value === null || value === '') {
    return defaultValue;
  }
  const num = Number(value);
  if (
    !Number.isInteger(num) ||
    num <= 0 ||
    num > maxValue ||
    String(num) !== String(value)
  ) {
    return null;
  }
  return num;
}

/**
 * Formate une ligne SQL du classement avec le taux de victoire calculé (Issue #57).
 */
export function formatLeaderboardRow(row) {
  const wins = Number(row.wins ?? 0);
  const losses = Number(row.losses ?? 0);
  const draws = Number(row.draws ?? 0);
  const matchesPlayed = Number(row.matches_played ?? 0);
  const winRate =
    matchesPlayed > 0 ? Math.round((wins / matchesPlayed) * 1000) / 10 : 0;

  return {
    rank: Number(row.rank),
    player_id: Number(row.player_id),
    username: row.username,
    elo_rank: Number(row.elo_rank ?? 1000),
    wins,
    losses,
    draws,
    matches_played: matchesPlayed,
    win_rate: winRate,
  };
}

/**
 * Construit le handler Express pour consulter le classement paginé (Issue #57).
 */
export function createGetLeaderboardHandler(db = pool) {
  return async (req, res) => {
    const page = parsePositiveInt(req.query?.page, DEFAULT_PAGE);
    const limit = parsePositiveInt(req.query?.limit, DEFAULT_LIMIT, MAX_LIMIT);

    if (page === null || limit === null) {
      return res.status(400).json({
        error: `Paramètres de pagination invalides (page >= 1, 1 <= limit <= ${MAX_LIMIT}).`,
      });
    }

    const offset = (page - 1) * limit;

    try {
      const [rowsRes, countRes] = await Promise.all([
        db.query(
          `${LEADERBOARD_CTE}
           SELECT rank, player_id, username, elo_rank, wins, losses, draws, matches_played
           FROM ranked
           ORDER BY rank ASC
           LIMIT $1 OFFSET $2`,
          [limit, offset]
        ),
        db.query('SELECT COUNT(*)::int AS total FROM "user"'),
      ]);

      const total = Number(countRes.rows[0]?.total ?? 0);
      const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

      let myRank = null;
      const authPlayerId = Number(req.user?.player_id);
      if (Number.isInteger(authPlayerId) && authPlayerId > 0) {
        const myRankRes = await db.query(
          `${LEADERBOARD_CTE}
           SELECT rank, player_id, username, elo_rank, wins, losses, draws, matches_played
           FROM ranked
           WHERE player_id = $1`,
          [authPlayerId]
        );
        if (myRankRes.rows[0]) {
          myRank = formatLeaderboardRow(myRankRes.rows[0]);
        }
      }

      return res.status(200).json({
        leaderboard: rowsRes.rows.map(formatLeaderboardRow),
        pagination: {
          page,
          limit,
          total,
          totalPages,
        },
        myRank,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur leaderboard:', error);
      }
      return res.status(500).json({
        error: 'Erreur lors de la récupération du classement.',
      });
    }
  };
}

const router = Router();
router.get('/', optionalAuthenticateToken, createGetLeaderboardHandler());

export default router;
