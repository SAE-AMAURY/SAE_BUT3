import { Router } from 'express';
import { pool } from '../db/pool.js';
import { authenticateToken } from '../middleware/auth.js';
import {
  TUTORIAL_LEVELS,
  evaluateTutorialLevel,
  getTutorialLevelById,
} from '../services/tutorialCatalog.js';
import {
  CAMPAIGN_BOSSES,
  evaluateBossChallenge,
  getCampaignBossById,
  recordBossVictory,
} from '../services/campaignBosses.js';
import {
  computeNextStreak,
  evaluateDailyPuzzle,
  formatUtcDate,
  getDailyPuzzleForDate,
} from '../services/dailyPuzzles.js';
import { buildPlayerSkillTree } from '../services/skillTreeService.js';

const MAX_CODE_LENGTH = 50000;

function validateCodeInput(code) {
  if (typeof code !== 'string' || !code.trim()) {
    return { valid: false, error: 'Le code du script est obligatoire.' };
  }
  if (code.length > MAX_CODE_LENGTH) {
    return {
      valid: false,
      error: `Le code dépasse la limite maximale (${MAX_CODE_LENGTH} caractères).`,
    };
  }
  return { valid: true };
}

/**
 * GET /api/tutorials (Issue #171).
 */
export function createListTutorialsHandler(db = pool) {
  return async (req, res) => {
    const playerId = Number(req.user.player_id);
    try {
      const progressRes = await db.query(
        `SELECT level_id, completed, best_rounds, completed_at
         FROM player_tutorial_progress
         WHERE player_id = $1`,
        [playerId]
      );
      const byId = new Map(progressRes.rows.map((r) => [r.level_id, r]));

      const levels = TUTORIAL_LEVELS.map((lvl) => {
        const prog = byId.get(lvl.id);
        return {
          ...lvl,
          completed: Boolean(prog?.completed),
          best_rounds: prog?.best_rounds ?? null,
          completed_at: prog?.completed_at ?? null,
        };
      });

      return res.status(200).json({ levels });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/tutorials:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération des tutoriels.' });
    }
  };
}

/**
 * POST /api/tutorials/:id/validate (Issue #171).
 */
export function createValidateTutorialHandler(
  db = pool,
  { simulationService = null } = {}
) {
  return async (req, res) => {
    const level = getTutorialLevelById(req.params?.id);
    if (!level) {
      return res.status(404).json({ error: 'Niveau de tutoriel introuvable.' });
    }

    const code = req.body?.code_content ?? req.body?.code;
    const check = validateCodeInput(code);
    if (!check.valid) {
      return res.status(400).json({ error: check.error });
    }

    try {
      const outcome = await evaluateTutorialLevel({
        level,
        code,
        simulationService,
      });

      if (outcome.passed) {
        await db.query(
          `INSERT INTO player_tutorial_progress (
             player_id, level_id, completed, best_rounds, submitted_code,
             completed_at, updated_at
           )
           VALUES ($1, $2, TRUE, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT (player_id, level_id) DO UPDATE SET
             completed = TRUE,
             best_rounds = CASE
               WHEN player_tutorial_progress.best_rounds IS NULL THEN EXCLUDED.best_rounds
               ELSE LEAST(player_tutorial_progress.best_rounds, EXCLUDED.best_rounds)
             END,
             submitted_code = EXCLUDED.submitted_code,
             completed_at = COALESCE(player_tutorial_progress.completed_at, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP`,
          [req.user.player_id, level.id, outcome.roundsPlayed, code]
        );
      }

      return res.status(200).json(outcome);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/tutorials/:id/validate:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la validation du tutoriel.' });
    }
  };
}

/**
 * GET /api/campaign/bosses (Issue #174).
 */
export function createListBossesHandler(db = pool) {
  return async (req, res) => {
    const playerId = Number(req.user.player_id);
    try {
      const [bossRes, badgeRes] = await Promise.all([
        db.query(
          `SELECT boss_id, defeated, attempts, best_rounds, defeated_at
           FROM player_boss_progress
           WHERE player_id = $1`,
          [playerId]
        ),
        db.query(
          `SELECT badge_code, label, earned_at
           FROM player_badge
           WHERE player_id = $1`,
          [playerId]
        ),
      ]);

      const byId = new Map(bossRes.rows.map((r) => [r.boss_id, r]));
      const bosses = CAMPAIGN_BOSSES.map((b) => {
        const prog = byId.get(b.id);
        return {
          id: b.id,
          name: b.name,
          className: b.className,
          difficulty: b.difficulty,
          unlocksClass: b.unlocksClass,
          badgeCode: b.badgeCode,
          badgeLabel: b.badgeLabel,
          skillFocus: b.skillFocus,
          concepts: b.concepts,
          loadout: b.loadout,
          defeated: Boolean(prog?.defeated),
          attempts: Number(prog?.attempts ?? 0),
          best_rounds: prog?.best_rounds ?? null,
          defeated_at: prog?.defeated_at ?? null,
        };
      });

      return res.status(200).json({ bosses, badges: badgeRes.rows });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/campaign/bosses:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération des boss.' });
    }
  };
}

/**
 * POST /api/campaign/bosses/:id/challenge (Issue #174).
 */
export function createChallengeBossHandler(
  db = pool,
  { simulationService = null } = {}
) {
  return async (req, res) => {
    const boss = getCampaignBossById(req.params?.id);
    if (!boss) {
      return res.status(404).json({ error: 'Boss introuvable.' });
    }

    const code = req.body?.code_content ?? req.body?.code;
    const check = validateCodeInput(code);
    if (!check.valid) {
      return res.status(400).json({ error: check.error });
    }

    const playerClass =
      typeof req.body?.class_name === 'string' && req.body.class_name.trim()
        ? req.body.class_name.trim()
        : 'Guerrier';

    try {
      const outcome = await evaluateBossChallenge({
        boss,
        code,
        playerClass,
        playerLoadout: req.body?.loadout ?? null,
        simulationService,
      });

      let reward = null;
      if (outcome.defeated) {
        reward = await recordBossVictory(db, {
          playerId: req.user.player_id,
          boss,
          roundsPlayed: outcome.roundsPlayed,
        });
      } else {
        await db.query(
          `INSERT INTO player_boss_progress (
             player_id, boss_id, defeated, attempts, updated_at
           )
           VALUES ($1, $2, FALSE, 1, CURRENT_TIMESTAMP)
           ON CONFLICT (player_id, boss_id) DO UPDATE SET
             attempts = player_boss_progress.attempts + 1,
             updated_at = CURRENT_TIMESTAMP`,
          [req.user.player_id, boss.id]
        );
      }

      return res.status(200).json({
        ...outcome,
        reward,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/campaign/bosses/:id/challenge:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors du défi contre le boss.' });
    }
  };
}

/**
 * GET /api/puzzles/daily (Issue #178).
 */
export function createGetDailyPuzzleHandler(
  db = pool,
  { now = () => new Date() } = {}
) {
  return async (req, res) => {
    const todayIso = formatUtcDate(now());
    const puzzle = getDailyPuzzleForDate(todayIso);
    const playerId = Number(req.user.player_id);

    try {
      const [attemptRes, streakRes] = await Promise.all([
        db.query(
          `SELECT solved, rounds_used, line_count, solved_at
           FROM player_daily_puzzle_attempt
           WHERE player_id = $1 AND puzzle_date = $2`,
          [playerId, todayIso]
        ),
        db.query(
          `SELECT current_streak, best_streak, last_solved_date
           FROM player_puzzle_streak
           WHERE player_id = $1`,
          [playerId]
        ),
      ]);

      const attempt = attemptRes.rows[0] ?? null;
      const streak = streakRes.rows[0] ?? {
        current_streak: 0,
        best_streak: 0,
        last_solved_date: null,
      };

      return res.status(200).json({
        puzzle,
        attempt: attempt ?? {
          solved: false,
          rounds_used: null,
          line_count: null,
          solved_at: null,
        },
        streak,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/puzzles/daily:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération du puzzle du jour.' });
    }
  };
}

/**
 * POST /api/puzzles/daily/submit (Issue #178).
 */
export function createSubmitDailyPuzzleHandler(
  db = pool,
  { now = () => new Date(), simulationService = null } = {}
) {
  return async (req, res) => {
    const code = req.body?.code_content ?? req.body?.code;
    const check = validateCodeInput(code);
    if (!check.valid) {
      return res.status(400).json({ error: check.error });
    }

    const todayIso = formatUtcDate(now());
    const puzzle = getDailyPuzzleForDate(todayIso);
    const playerId = Number(req.user.player_id);

    try {
      const outcome = await evaluateDailyPuzzle({
        puzzle,
        code,
        simulationService,
      });

      let streak = null;
      if (outcome.solved) {
        await db.query(
          `INSERT INTO player_daily_puzzle_attempt (
             player_id, puzzle_date, puzzle_id, solved, rounds_used,
             line_count, solved_at, updated_at
           )
           VALUES ($1, $2, $3, TRUE, $4, $5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT (player_id, puzzle_date) DO UPDATE SET
             solved = TRUE,
             rounds_used = COALESCE(
               LEAST(player_daily_puzzle_attempt.rounds_used, EXCLUDED.rounds_used),
               EXCLUDED.rounds_used
             ),
             line_count = COALESCE(
               LEAST(player_daily_puzzle_attempt.line_count, EXCLUDED.line_count),
               EXCLUDED.line_count
             ),
             solved_at = COALESCE(player_daily_puzzle_attempt.solved_at, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP`,
          [
            playerId,
            todayIso,
            puzzle.id,
            outcome.roundsPlayed,
            outcome.lineCount,
          ]
        );

        const streakRes = await db.query(
          `SELECT current_streak, best_streak, last_solved_date
           FROM player_puzzle_streak
           WHERE player_id = $1`,
          [playerId]
        );
        const existing = streakRes.rows[0] ?? {};
        streak = computeNextStreak(
          {
            currentStreak: existing.current_streak ?? 0,
            bestStreak: existing.best_streak ?? 0,
            lastSolvedDate: existing.last_solved_date ?? null,
          },
          todayIso
        );

        await db.query(
          `INSERT INTO player_puzzle_streak (
             player_id, current_streak, best_streak, last_solved_date, updated_at
           )
           VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
           ON CONFLICT (player_id) DO UPDATE SET
             current_streak = EXCLUDED.current_streak,
             best_streak = EXCLUDED.best_streak,
             last_solved_date = EXCLUDED.last_solved_date,
             updated_at = CURRENT_TIMESTAMP`,
          [
            playerId,
            streak.currentStreak,
            streak.bestStreak,
            streak.lastSolvedDate,
          ]
        );
      }

      return res.status(200).json({
        puzzleDate: todayIso,
        ...outcome,
        streak,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/puzzles/daily/submit:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la validation du puzzle du jour.' });
    }
  };
}

/**
 * GET /api/skill-tree (Issue #180).
 */
export function createGetSkillTreeHandler(db = pool) {
  return async (req, res) => {
    const playerId = Number(req.user.player_id);
    try {
      const [tutRes, bossRes, puzzleRes] = await Promise.all([
        db.query(
          `SELECT level_id
           FROM player_tutorial_progress
           WHERE player_id = $1 AND completed = TRUE`,
          [playerId]
        ),
        db.query(
          `SELECT boss_id
           FROM player_boss_progress
           WHERE player_id = $1 AND defeated = TRUE`,
          [playerId]
        ),
        db.query(
          `SELECT DISTINCT puzzle_id
           FROM player_daily_puzzle_attempt
           WHERE player_id = $1 AND solved = TRUE`,
          [playerId]
        ),
      ]);

      const tree = buildPlayerSkillTree({
        completedTutorials: tutRes.rows.map((r) => r.level_id),
        defeatedBosses: bossRes.rows.map((r) => r.boss_id),
        solvedPuzzleIds: puzzleRes.rows.map((r) => r.puzzle_id),
      });

      return res.status(200).json(tree);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/skill-tree:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération du Skill Tree.' });
    }
  };
}

const router = Router();

router.get('/tutorials', authenticateToken, createListTutorialsHandler());
router.post(
  '/tutorials/:id/validate',
  authenticateToken,
  createValidateTutorialHandler()
);
router.get('/campaign/bosses', authenticateToken, createListBossesHandler());
router.post(
  '/campaign/bosses/:id/challenge',
  authenticateToken,
  createChallengeBossHandler()
);
router.get('/puzzles/daily', authenticateToken, createGetDailyPuzzleHandler());
router.post(
  '/puzzles/daily/submit',
  authenticateToken,
  createSubmitDailyPuzzleHandler()
);
router.get('/skill-tree', authenticateToken, createGetSkillTreeHandler());

export default router;
