import { Router } from 'express';
import { pool } from '../db/pool.js';
import { authenticateToken } from '../middleware/auth.js';
import { createMatchRepository } from '../services/matchRepository.js';
import { createMissionRepository } from '../services/missionRepository.js';
import {
  canViewOpponentCode,
  filterRoundForViewer,
  normalizeMatchMode,
} from '../services/matchModes.js';
import { analyzeMatchRounds } from '../services/gameReviewService.js';
import { createDeleteAccountHandler } from './auth.js';

const DEFAULT_HISTORY_PAGE = 1;
const DEFAULT_HISTORY_LIMIT = 20;
const MAX_HISTORY_LIMIT = 50;

function parsePositiveInt(value, defaultValue = null, maxValue = Infinity) {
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

function computeWinRate(wins, matchesPlayed) {
  if (matchesPlayed <= 0) {
    return 0;
  }
  return Math.round((wins / matchesPlayed) * 1000) / 10;
}

function formatHistoryRow(row, playerId) {
  const isPlayer1 = Number(row.player_1_id) === Number(playerId);
  const myScore = isPlayer1
    ? Number(row.score_p1 ?? 0)
    : Number(row.score_p2 ?? 0);
  const oppScore = isPlayer1
    ? Number(row.score_p2 ?? 0)
    : Number(row.score_p1 ?? 0);
  const eloBefore = Number(
    (isPlayer1 ? row.p1_elo_before : row.p2_elo_before) ?? 1000
  );
  const eloDelta = Number(
    (isPlayer1 ? row.p1_elo_delta : row.p2_elo_delta) ?? 0
  );

  let result = 'DRAW';
  if (row.winner_id !== null && row.winner_id !== undefined) {
    result = Number(row.winner_id) === Number(playerId) ? 'WIN' : 'LOSS';
  }

  return {
    match_id: Number(row.match_id),
    engine_version: row.engine_version ?? '1.0.0',
    mode: row.mode ?? 'RANKED',
    result,
    status: row.status,
    scores: {
      my: myScore,
      opponent: oppScore,
    },
    elo: {
      before: eloBefore,
      after: eloBefore + eloDelta,
      delta: eloDelta,
    },
    my_class: isPlayer1
      ? row.p1_class_id
        ? { class_id: row.p1_class_id, name: row.p1_class_name ?? null }
        : null
      : row.p2_class_id
        ? { class_id: row.p2_class_id, name: row.p2_class_name ?? null }
        : null,
    opponent: {
      player_id: isPlayer1 ? Number(row.player_2_id) : Number(row.player_1_id),
      username: isPlayer1 ? row.p2_username : row.p1_username,
      class: isPlayer1
        ? row.p2_class_id
          ? { class_id: row.p2_class_id, name: row.p2_class_name ?? null }
          : null
        : row.p1_class_id
          ? { class_id: row.p1_class_id, name: row.p1_class_name ?? null }
          : null,
    },
    match_date: row.match_date ?? null,
    finished_at: row.finished_at ?? null,
  };
}

/**
 * Handler GET /api/profile (Issue #103).
 */
export function createGetProfileHandler(db = pool) {
  return async (req, res) => {
    const playerId = Number(req.user?.player_id);

    try {
      const userRes = await db.query(
        `SELECT player_id, username, email, elo_rank, selected_class_id
         FROM "user"
         WHERE player_id = $1`,
        [playerId]
      );

      if (userRes.rows.length === 0) {
        return res.status(404).json({ error: 'Utilisateur introuvable.' });
      }

      const user = userRes.rows[0];

      const [statsRes, classesRes] = await Promise.all([
        db.query(
          `SELECT
             COALESCE(SUM(CASE WHEN winner_id = $1 THEN 1 ELSE 0 END), 0)::int AS wins,
             COALESCE(SUM(CASE WHEN winner_id IS NOT NULL AND winner_id <> $1 THEN 1 ELSE 0 END), 0)::int AS losses,
             COALESCE(SUM(CASE WHEN winner_id IS NULL THEN 1 ELSE 0 END), 0)::int AS draws,
             COUNT(*)::int AS matches_played
           FROM match
           WHERE status = 'FINISHED'
             AND (player_1_id = $1 OR player_2_id = $1)`,
          [playerId]
        ),
        db.query(
          `SELECT
             c.class_id,
             c.name,
             c.description,
             c.base_health,
             c.base_range,
             c.base_damage,
             c.base_action_points,
             c.required_mission_id,
             pu.unlock_date
           FROM class c
           LEFT JOIN player_unlock pu
             ON pu.unlocked_class_id = c.class_id AND pu.player_id = $1
           WHERE c.required_mission_id IS NULL OR pu.player_id IS NOT NULL
           ORDER BY c.class_id ASC`,
          [playerId]
        ),
      ]);

      const rawStats = statsRes.rows[0] ?? {};
      const wins = Number(rawStats.wins ?? 0);
      const losses = Number(rawStats.losses ?? 0);
      const draws = Number(rawStats.draws ?? 0);
      const matchesPlayed = Number(rawStats.matches_played ?? 0);

      return res.status(200).json({
        user,
        stats: {
          wins,
          losses,
          draws,
          matches_played: matchesPlayed,
          win_rate: computeWinRate(wins, matchesPlayed),
        },
        unlocked_classes: classesRes.rows,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/profile:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération du profil.' });
    }
  };
}

/**
 * Handler GET /api/matches/history (Issue #103).
 */
export function createGetMatchHistoryHandler(db = pool) {
  return async (req, res) => {
    const playerId = Number(req.user?.player_id);
    const page = parsePositiveInt(req.query?.page, DEFAULT_HISTORY_PAGE);
    const limit = parsePositiveInt(
      req.query?.limit,
      DEFAULT_HISTORY_LIMIT,
      MAX_HISTORY_LIMIT
    );

    if (page === null || limit === null) {
      return res.status(400).json({
        error: `Paramètres de pagination invalides (page >= 1, 1 <= limit <= ${MAX_HISTORY_LIMIT}).`,
      });
    }

    let modeFilter = null;
    if (req.query?.mode !== undefined && req.query.mode !== '') {
      try {
        modeFilter = normalizeMatchMode(req.query.mode, null);
      } catch {
        return res.status(400).json({
          error: 'Paramètre mode invalide (OFFLINE, CASUAL ou RANKED).',
        });
      }
    }

    const offset = (page - 1) * limit;
    const whereClause = modeFilter
      ? "WHERE m.status = 'FINISHED' AND (m.player_1_id = $1 OR m.player_2_id = $1) AND m.mode = $2"
      : "WHERE m.status = 'FINISHED' AND (m.player_1_id = $1 OR m.player_2_id = $1)";
    const listParams = modeFilter
      ? [playerId, modeFilter, limit, offset]
      : [playerId, limit, offset];
    const limitOffsetSql = modeFilter
      ? 'LIMIT $3 OFFSET $4'
      : 'LIMIT $2 OFFSET $3';
    const countParams = modeFilter ? [playerId, modeFilter] : [playerId];

    try {
      const [rowsRes, countRes] = await Promise.all([
        db.query(
          `SELECT
             m.match_id,
             m.player_1_id,
             m.player_2_id,
             m.score_p1,
             m.score_p2,
             m.winner_id,
             m.status,
             m.p1_elo_before,
             m.p2_elo_before,
             m.p1_elo_delta,
             m.p2_elo_delta,
             m.p1_class_id,
             m.p2_class_id,
             m.engine_version,
             m.mode,
             m.match_date,
             m.finished_at,
             u1.username AS p1_username,
             u2.username AS p2_username,
             c1.name AS p1_class_name,
             c2.name AS p2_class_name
           FROM match m
           JOIN "user" u1 ON u1.player_id = m.player_1_id
           JOIN "user" u2 ON u2.player_id = m.player_2_id
           LEFT JOIN class c1 ON c1.class_id = m.p1_class_id
           LEFT JOIN class c2 ON c2.class_id = m.p2_class_id
           ${whereClause}
           ORDER BY COALESCE(m.finished_at, m.match_date) DESC, m.match_id DESC
           ${limitOffsetSql}`,
          listParams
        ),
        db.query(
          `SELECT COUNT(*)::int AS total
           FROM match m
           ${whereClause}`,
          countParams
        ),
      ]);

      const total = Number(countRes.rows[0]?.total ?? 0);
      const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

      return res.status(200).json({
        matches: rowsRes.rows.map((row) => formatHistoryRow(row, playerId)),
        pagination: {
          page,
          limit,
          total,
          totalPages,
        },
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/matches/history:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération de l’historique.' });
    }
  };
}

/**
 * Handler GET /api/matches/:id/rounds (Issue #103).
 */
export function createGetMatchRoundsHandler(
  db = pool,
  matchRepository = createMatchRepository(db)
) {
  return async (req, res) => {
    const matchId = parsePositiveInt(req.params?.id, null);
    if (matchId === null) {
      return res.status(400).json({ error: 'Identifiant de match invalide.' });
    }

    const playerId = Number(req.user?.player_id);

    try {
      const match = await matchRepository.getMatchById(matchId);
      if (!match) {
        return res.status(404).json({ error: 'Match introuvable.' });
      }

      if (
        Number(match.player_1_id) !== playerId &&
        Number(match.player_2_id) !== playerId
      ) {
        return res
          .status(403)
          .json({ error: 'Accès interdit aux replays de ce match.' });
      }

      const mode = normalizeMatchMode(match.mode, 'RANKED');
      const opponentCodeVisible = canViewOpponentCode(mode);
      const rawRounds = await matchRepository.getMatchRounds(matchId);
      const rounds = rawRounds.map((round) =>
        filterRoundForViewer(round, {
          mode,
          viewerPlayerId: playerId,
          player1Id: match.player_1_id,
          player2Id: match.player_2_id,
        })
      );

      const safeMatch = {
        ...match,
        engine_version: match.engine_version ?? '1.0.0',
        mode,
        opponent_code_visible: opponentCodeVisible,
      };
      if (!opponentCodeVisible && match.status !== 'FINISHED') {
        if (Number(match.player_1_id) === playerId) {
          safeMatch.p2_loadout = [];
        } else {
          safeMatch.p1_loadout = [];
        }
      }

      return res.status(200).json({
        match: safeMatch,
        rounds,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/matches/:id/rounds:', error);
      }
      return res.status(500).json({
        error: 'Erreur lors de la récupération des manches du match.',
      });
    }
  };
}

/**
 * Handler GET /api/matches/:id/review (Issue #160 - Game Review automatisé).
 */
export function createGetMatchReviewHandler(
  db = pool,
  matchRepository = createMatchRepository(db)
) {
  return async (req, res) => {
    const matchId = parsePositiveInt(req.params?.id, null);
    if (matchId === null) {
      return res.status(400).json({ error: 'Identifiant de match invalide.' });
    }

    const playerId = Number(req.user?.player_id);

    try {
      const match = await matchRepository.getMatchById(matchId);
      if (!match) {
        return res.status(404).json({ error: 'Match introuvable.' });
      }

      const isP1 = Number(match.player_1_id) === playerId;
      const isP2 = Number(match.player_2_id) === playerId;
      if (!isP1 && !isP2) {
        return res
          .status(403)
          .json({ error: 'Accès interdit au bilan de ce match.' });
      }

      const viewerSlot = isP1 ? 1 : 2;
      const rounds = await matchRepository.getMatchRounds(matchId);
      const review = analyzeMatchRounds(rounds, { viewerSlot });

      return res.status(200).json({
        match_id: Number(match.match_id),
        engine_version: match.engine_version ?? '1.0.0',
        mode: normalizeMatchMode(match.mode, 'RANKED'),
        viewer_slot: viewerSlot,
        summary: review.summary,
        primary_advice: review.primaryAdvice,
        rounds: review.rounds,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/matches/:id/review:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la génération du Game Review.' });
    }
  };
}

/**
 * Handler GET /api/missions/me (Issue #103).
 */
export function createGetMyMissionsHandler(
  db = pool,
  missionRepository = createMissionRepository(db)
) {
  return async (req, res) => {
    const playerId = Number(req.user?.player_id);

    try {
      const rows = await missionRepository.getPlayerMissions(playerId);
      const missions = rows.map((row) => {
        const requiredWins = Number(row.required_wins ?? 1);
        const currentWins = Number(row.current_wins ?? 0);
        const progressPercent =
          requiredWins > 0
            ? Math.min(100, Math.round((currentWins / requiredWins) * 100))
            : 0;

        return {
          mission_id: Number(row.mission_id),
          description: row.description,
          required_wins: requiredWins,
          current_wins: currentWins,
          progress_percent: progressPercent,
          completed: Boolean(row.completed),
          completed_at: row.completed_at ?? null,
          conditional_class: row.conditional_class_id
            ? {
                class_id: Number(row.conditional_class_id),
                name: row.conditional_class_name ?? null,
              }
            : null,
          reward_class: row.reward_class_id
            ? {
                class_id: Number(row.reward_class_id),
                name: row.reward_class_name ?? null,
              }
            : null,
        };
      });

      return res.status(200).json({ missions });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/missions/me:', error);
      }
      return res.status(500).json({
        error: 'Erreur lors de la récupération de la progression des missions.',
      });
    }
  };
}

const router = Router();
router.get('/profile', authenticateToken, createGetProfileHandler());
router.get(
  '/matches/history',
  authenticateToken,
  createGetMatchHistoryHandler()
);
router.get(
  '/matches/:id/rounds',
  authenticateToken,
  createGetMatchRoundsHandler()
);
router.get(
  '/matches/:id/review',
  authenticateToken,
  createGetMatchReviewHandler()
);
router.get('/missions/me', authenticateToken, createGetMyMissionsHandler());
router.delete('/account', authenticateToken, createDeleteAccountHandler());

export default router;
