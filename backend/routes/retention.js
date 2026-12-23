import { Router } from 'express';
import { pool } from '../db/pool.js';
import { authenticateToken } from '../middleware/auth.js';
import {
  listPinnedReplays,
  pinMatchReplay,
  purgeExpiredReplays,
  rebuildRoundReplayFromSeed,
  unpinMatchReplay,
} from '../services/replayRetentionService.js';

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
 * GET /api/matches/pinned (Issue #187).
 */
export function createListPinnedReplaysHandler(db = pool) {
  return async (req, res) => {
    try {
      const data = await listPinnedReplays(db, {
        playerId: Number(req.user.player_id),
      });
      return res.status(200).json(data);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur GET /api/matches/pinned:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la récupération des favoris.' });
    }
  };
}

/**
 * POST /api/matches/:id/pin (Issue #187).
 */
export function createPinMatchHandler(db = pool) {
  return async (req, res) => {
    const matchId = parsePositiveInt(req.params?.id);
    if (matchId === null) {
      return res.status(400).json({ error: 'Identifiant de match invalide.' });
    }
    try {
      const result = await pinMatchReplay(db, {
        playerId: Number(req.user.player_id),
        matchId,
        label: req.body?.label ?? '',
      });
      if (!result.ok) {
        return res.status(result.statusCode).json({
          error: result.error,
          ...(result.code ? { code: result.code } : {}),
          ...(result.quota ? { quota: result.quota } : {}),
        });
      }
      return res.status(200).json(result);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/matches/:id/pin:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de l’épinglage du replay.' });
    }
  };
}

/**
 * DELETE /api/matches/:id/pin (Issue #187).
 */
export function createUnpinMatchHandler(db = pool) {
  return async (req, res) => {
    const matchId = parsePositiveInt(req.params?.id);
    if (matchId === null) {
      return res.status(400).json({ error: 'Identifiant de match invalide.' });
    }
    try {
      const result = await unpinMatchReplay(db, {
        playerId: Number(req.user.player_id),
        matchId,
      });
      return res.status(200).json(result);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur DELETE /api/matches/:id/pin:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors du retrait du replay épinglé.' });
    }
  };
}

/**
 * POST /api/matches/:id/rounds/:roundNumber/rebuild (Issue #186).
 * Reconstruit à la demande un replay purgé via map_seed + codes + engine_version,
 * sans jamais divulguer le code adverse en RANKED.
 */
export function createRebuildRoundReplayHandler(
  db = pool,
  { simulationService = null } = {}
) {
  return async (req, res) => {
    const matchId = parsePositiveInt(req.params?.id);
    const roundNumber = parsePositiveInt(req.params?.roundNumber);
    if (matchId === null || roundNumber === null || roundNumber > 3) {
      return res
        .status(400)
        .json({ error: 'Identifiant de match ou numéro de manche invalide.' });
    }

    const playerId = Number(req.user.player_id);
    try {
      const matchRes = await db.query(
        `SELECT match_id, player_1_id, player_2_id, mode, engine_version,
                map_config, p1_loadout, p2_loadout
         FROM match
         WHERE match_id = $1`,
        [matchId]
      );
      const match = matchRes.rows?.[0];
      if (!match) {
        return res.status(404).json({ error: 'Match introuvable.' });
      }
      const isP1 = Number(match.player_1_id) === playerId;
      const isP2 = Number(match.player_2_id) === playerId;
      if (!isP1 && !isP2) {
        return res.status(403).json({ error: 'Accès interdit à ce match.' });
      }

      const roundRes = await db.query(
        `SELECT round_id, match_id, round_number, p1_code, p2_code, obstacles
         FROM match_round
         WHERE match_id = $1 AND round_number = $2`,
        [matchId, roundNumber]
      );
      const round = roundRes.rows?.[0];
      if (!round) {
        return res.status(404).json({ error: 'Manche introuvable.' });
      }

      const rebuilt = await rebuildRoundReplayFromSeed({
        match,
        round,
        simulationService,
      });

      return res.status(200).json({
        matchId,
        roundNumber,
        mode: match.mode ?? 'RANKED',
        opponentCodeHidden:
          String(match.mode ?? 'RANKED').toUpperCase() === 'RANKED',
        ...rebuilt,
      });
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error(
          'Erreur POST /api/matches/:id/rounds/:roundNumber/rebuild:',
          error
        );
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la reconstruction du replay.' });
    }
  };
}

/**
 * POST /api/admin/replays/purge (Issue #186).
 */
export function createPurgeReplaysHandler(db = pool) {
  return async (req, res) => {
    try {
      const result = await purgeExpiredReplays(db, {
        retentionDays: req.body?.retentionDays,
        maxRecentMatchesPerPlayer: req.body?.maxRecentMatchesPerPlayer,
        dryRun: Boolean(req.body?.dryRun),
      });
      return res.status(200).json(result);
    } catch (error) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur POST /api/admin/replays/purge:', error);
      }
      return res
        .status(500)
        .json({ error: 'Erreur lors de la purge des replays expirés.' });
    }
  };
}

const router = Router();

router.get(
  '/matches/pinned',
  authenticateToken,
  createListPinnedReplaysHandler()
);
router.post('/matches/:id/pin', authenticateToken, createPinMatchHandler());
router.delete('/matches/:id/pin', authenticateToken, createUnpinMatchHandler());
router.post(
  '/matches/:id/rounds/:roundNumber/rebuild',
  authenticateToken,
  createRebuildRoundReplayHandler()
);
router.post(
  '/admin/replays/purge',
  authenticateToken,
  createPurgeReplaysHandler()
);

export default router;
