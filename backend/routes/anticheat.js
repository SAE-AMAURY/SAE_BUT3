import { Router } from 'express';
import { pool } from '../db/pool.js';
import { authenticateToken } from '../middleware/auth.js';
import {
  POLYMORPHISM_ELO_THRESHOLD,
  resolveMatchPolymorphism,
} from '../services/apiPolymorphism.js';
import {
  ALLOWED_REVIEW_STATUSES,
  recordEditTelemetry,
} from '../services/antiCheatTelemetryService.js';
import { scanSubmissionForPlagiarism } from '../services/plagiarismService.js';

function parsePositiveInt(value) {
  if (value === undefined || value === null || typeof value === 'boolean') {
    return null;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0 || String(num) !== String(value)) {
    return null;
  }
  return num;
}

/**
 * GET /api/anticheat/polymorphism/:matchId (Issue #181).
 * Retourne la table d'alias polymorphes d'un match auquel le joueur participe.
 */
export function createGetPolymorphismHandler(db = pool) {
  return async (req, res) => {
    const matchId = parsePositiveInt(req.params?.matchId);
    if (matchId === null) {
      return res.status(400).json({ error: 'Identifiant de match invalide.' });
    }

    const playerId = Number(req.user?.player_id);
    try {
      const result = await db.query(
        `SELECT match_id, player_1_id, player_2_id, mode, engine_version,
                p1_elo_before, p2_elo_before, map_config
         FROM match
         WHERE match_id = $1`,
        [matchId]
      );
      const match = result.rows?.[0];
      if (!match) {
        return res.status(404).json({ error: 'Match introuvable.' });
      }
      if (
        Number(match.player_1_id) !== playerId &&
        Number(match.player_2_id) !== playerId
      ) {
        return res.status(403).json({ error: 'Accès interdit à ce match.' });
      }

      const mapSeed = match.map_config?.mapSeed ?? match.match_id;
      const poly = resolveMatchPolymorphism({
        mode: match.mode ?? 'RANKED',
        p1Elo: match.p1_elo_before ?? 1000,
        p2Elo: match.p2_elo_before ?? 1000,
        mapSeed,
        engineVersion: match.engine_version ?? '2.0.0',
        threshold: POLYMORPHISM_ELO_THRESHOLD,
      });

      return res.status(200).json({
        matchId: Number(match.match_id),
        eloThreshold: POLYMORPHISM_ELO_THRESHOLD,
        ...poly,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error(
          'Erreur GET /api/anticheat/polymorphism/:matchId:',
          error
        );
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la résolution du polymorphisme API.' });
    }
  };
}

/**
 * POST /api/anticheat/telemetry (Issue #184).
 */
export function createSubmitTelemetryHandler(db = pool) {
  return async (req, res) => {
    const playerId = Number(req.user?.player_id);
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'Corps de requête invalide.' });
    }

    const matchId =
      body.match_id !== undefined && body.match_id !== null
        ? parsePositiveInt(body.match_id)
        : body.matchId !== undefined && body.matchId !== null
          ? parsePositiveInt(body.matchId)
          : null;
    if (
      (body.match_id !== undefined &&
        body.match_id !== null &&
        matchId === null) ||
      (body.matchId !== undefined && body.matchId !== null && matchId === null)
    ) {
      return res.status(400).json({ error: 'match_id invalide.' });
    }

    const roundNumber = parsePositiveInt(
      body.round_number ?? body.roundNumber ?? 1
    );
    if (roundNumber === null || roundNumber > 10) {
      return res.status(400).json({ error: 'round_number invalide.' });
    }

    try {
      const outcome = await recordEditTelemetry(db, {
        playerId,
        matchId,
        roundNumber,
        mode: body.mode ?? 'RANKED',
        metrics: body.metrics ?? body,
      });
      return res.status(200).json(outcome);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/anticheat/telemetry:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de l’enregistrement de la télémétrie.' });
    }
  };
}

/**
 * POST /api/anticheat/plagiarism/scan (Issue #185).
 */
export function createScanPlagiarismHandler(db = pool) {
  return async (req, res) => {
    const playerId = Number(req.user?.player_id);
    const code = req.body?.code_content ?? req.body?.code;
    if (typeof code !== 'string' || !code.trim()) {
      return res
        .status(400)
        .json({ error: 'Le code du script est obligatoire.' });
    }
    if (code.length > 50000) {
      return res
        .status(400)
        .json({ error: 'Le code dépasse la taille maximale autorisée.' });
    }

    const matchId =
      req.body?.match_id !== undefined && req.body?.match_id !== null
        ? parsePositiveInt(req.body.match_id)
        : req.body?.matchId !== undefined && req.body?.matchId !== null
          ? parsePositiveInt(req.body.matchId)
          : null;
    const roundNumber =
      parsePositiveInt(req.body?.round_number ?? req.body?.roundNumber ?? 1) ??
      1;

    try {
      const outcome = await scanSubmissionForPlagiarism(db, {
        playerId,
        matchId,
        roundNumber,
        mode: req.body?.mode ?? 'RANKED',
        code,
      });
      return res.status(200).json(outcome);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/anticheat/plagiarism/scan:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de l’analyse anti-plagiat.' });
    }
  };
}

/**
 * GET /api/anticheat/reviews (Issue #184 / #185).
 */
export function createListReviewsHandler(db = pool) {
  return async (req, res) => {
    const rawStatus = req.query?.status
      ? String(req.query.status).toUpperCase()
      : null;
    if (rawStatus && !ALLOWED_REVIEW_STATUSES.includes(rawStatus)) {
      return res.status(400).json({ error: 'Statut de revue invalide.' });
    }

    const limitNum = req.query?.limit ? Number(req.query.limit) : 50;
    const limit =
      Number.isInteger(limitNum) && limitNum > 0 && limitNum <= 200
        ? limitNum
        : 50;

    try {
      const result = rawStatus
        ? await db.query(
            `SELECT review_id, player_id, match_id, source_type, suspicion_score,
                    severity, status, signals, reviewer_note, reviewed_by,
                    auto_banned, created_at, reviewed_at
             FROM anticheat_review_queue
             WHERE status = $1
             ORDER BY suspicion_score DESC, created_at DESC
             LIMIT $2`,
            [rawStatus, limit]
          )
        : await db.query(
            `SELECT review_id, player_id, match_id, source_type, suspicion_score,
                    severity, status, signals, reviewer_note, reviewed_by,
                    auto_banned, created_at, reviewed_at
             FROM anticheat_review_queue
             ORDER BY suspicion_score DESC, created_at DESC
             LIMIT $1`,
            [limit]
          );

      return res.status(200).json({ reviews: result.rows });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/anticheat/reviews:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération des revues.' });
    }
  };
}

/**
 * PATCH /api/anticheat/reviews/:id (Issue #184 / #185).
 */
export function createUpdateReviewHandler(db = pool) {
  return async (req, res) => {
    const reviewId = parsePositiveInt(req.params?.id);
    if (reviewId === null) {
      return res.status(400).json({ error: 'Identifiant de revue invalide.' });
    }

    const status = req.body?.status
      ? String(req.body.status).toUpperCase()
      : null;
    if (!status || !ALLOWED_REVIEW_STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Statut de revue invalide.' });
    }

    const note =
      typeof req.body?.reviewer_note === 'string'
        ? req.body.reviewer_note.slice(0, 1000)
        : typeof req.body?.note === 'string'
          ? req.body.note.slice(0, 1000)
          : null;

    try {
      const result = await db.query(
        `UPDATE anticheat_review_queue
         SET status = $1,
             reviewer_note = COALESCE($2, reviewer_note),
             reviewed_by = $3,
             reviewed_at = CURRENT_TIMESTAMP
         WHERE review_id = $4
         RETURNING review_id, player_id, match_id, source_type, suspicion_score,
                   severity, status, signals, reviewer_note, reviewed_by,
                   auto_banned, created_at, reviewed_at`,
        [status, note, Number(req.user?.player_id), reviewId]
      );
      if (!result.rows?.[0]) {
        return res.status(404).json({ error: 'Revue introuvable.' });
      }
      return res.status(200).json({ review: result.rows[0] });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur PATCH /api/anticheat/reviews/:id:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la mise à jour de la revue.' });
    }
  };
}

const router = Router();

router.get(
  '/anticheat/polymorphism/:matchId',
  authenticateToken,
  createGetPolymorphismHandler()
);
router.post(
  '/anticheat/telemetry',
  authenticateToken,
  createSubmitTelemetryHandler()
);
router.post(
  '/anticheat/plagiarism/scan',
  authenticateToken,
  createScanPlagiarismHandler()
);
router.get('/anticheat/reviews', authenticateToken, createListReviewsHandler());
router.patch(
  '/anticheat/reviews/:id',
  authenticateToken,
  createUpdateReviewHandler()
);

export default router;
