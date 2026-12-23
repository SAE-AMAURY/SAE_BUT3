import { ENGINE_VERSION_V2, simulateMatch } from './engine/index.js';
import { createDecisionFn, parseBotStrategy } from './simulationService.js';

/**
 * Rétention 3 paliers, purge glissante des replay_log, épinglage favoris
 * et reconstruction déterministe par map_seed (Issues #186, #187).
 */
export const RETENTION_TIERS = Object.freeze({
  HOT: 'HOT',
  WARM: 'WARM',
  COLD_PURGED: 'COLD_PURGED',
  PINNED: 'PINNED',
});

export const DEFAULT_HOT_DAYS = 30;
export const DEFAULT_RETENTION_DAYS = 90;
export const DEFAULT_MAX_RECENT_MATCHES = 50;
export const FREE_PINNED_REPLAY_QUOTA = 5;

const DAY_MS = 86_400_000;

/**
 * Classe un match dans l'un des paliers de rétention (PINNED > HOT > WARM > COLD_PURGED).
 */
export function classifyRetentionTier({
  finishedAt,
  now = new Date(),
  isPinned = false,
  hotDays = DEFAULT_HOT_DAYS,
  retentionDays = DEFAULT_RETENTION_DAYS,
} = {}) {
  if (isPinned) {
    return RETENTION_TIERS.PINNED;
  }
  if (!finishedAt) {
    return RETENTION_TIERS.HOT;
  }
  const finishedMs =
    finishedAt instanceof Date ? finishedAt.getTime() : Date.parse(finishedAt);
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(finishedMs) || !Number.isFinite(nowMs)) {
    return RETENTION_TIERS.HOT;
  }
  const ageDays = (nowMs - finishedMs) / DAY_MS;
  if (ageDays <= hotDays) return RETENTION_TIERS.HOT;
  if (ageDays <= retentionDays) return RETENTION_TIERS.WARM;
  return RETENTION_TIERS.COLD_PURGED;
}

/**
 * Purge de manière glissante les replay_log expirés ou au-delà des N derniers matchs,
 * en exemptant systématiquement les matchs épinglés (pinned_match).
 */
export async function purgeExpiredReplays(
  db,
  {
    retentionDays = DEFAULT_RETENTION_DAYS,
    maxRecentMatchesPerPlayer = DEFAULT_MAX_RECENT_MATCHES,
    dryRun = false,
  } = {}
) {
  const safeDays = Math.max(1, Number(retentionDays) || DEFAULT_RETENTION_DAYS);
  const safeLimit = Math.max(
    1,
    Number(maxRecentMatchesPerPlayer) || DEFAULT_MAX_RECENT_MATCHES
  );

  const candidatesSql = `
    WITH ranked_p1 AS (
      SELECT match_id,
             ROW_NUMBER() OVER (PARTITION BY player_1_id ORDER BY COALESCE(finished_at, match_date) DESC, match_id DESC) AS rn
      FROM match
      WHERE status = 'FINISHED'
    ),
    ranked_p2 AS (
      SELECT match_id,
             ROW_NUMBER() OVER (PARTITION BY player_2_id ORDER BY COALESCE(finished_at, match_date) DESC, match_id DESC) AS rn
      FROM match
      WHERE status = 'FINISHED'
    ),
    eligible AS (
      SELECT m.match_id
      FROM match m
      LEFT JOIN ranked_p1 r1 ON r1.match_id = m.match_id
      LEFT JOIN ranked_p2 r2 ON r2.match_id = m.match_id
      WHERE m.status = 'FINISHED'
        AND NOT EXISTS (
          SELECT 1 FROM pinned_match pm WHERE pm.match_id = m.match_id
        )
        AND (
          COALESCE(m.finished_at, m.match_date) < CURRENT_TIMESTAMP - ($1::int * INTERVAL '1 day')
          OR (COALESCE(r1.rn, 0) > $2::int AND COALESCE(r2.rn, 0) > $2::int)
        )
    )
    SELECT mr.round_id, mr.match_id
    FROM match_round mr
    INNER JOIN eligible e ON e.match_id = mr.match_id
    WHERE mr.replay_log IS NOT NULL`;

  if (dryRun) {
    const res = await db.query(candidatesSql, [safeDays, safeLimit]);
    return {
      dryRun: true,
      retentionDays: safeDays,
      maxRecentMatchesPerPlayer: safeLimit,
      purgedRounds: res.rows?.length ?? 0,
      matchIds: [...new Set((res.rows || []).map((r) => Number(r.match_id)))],
    };
  }

  const updateRes = await db.query(
    `WITH ranked_p1 AS (
       SELECT match_id,
              ROW_NUMBER() OVER (PARTITION BY player_1_id ORDER BY COALESCE(finished_at, match_date) DESC, match_id DESC) AS rn
       FROM match
       WHERE status = 'FINISHED'
     ),
     ranked_p2 AS (
       SELECT match_id,
              ROW_NUMBER() OVER (PARTITION BY player_2_id ORDER BY COALESCE(finished_at, match_date) DESC, match_id DESC) AS rn
       FROM match
       WHERE status = 'FINISHED'
     ),
     eligible AS (
       SELECT m.match_id
       FROM match m
       LEFT JOIN ranked_p1 r1 ON r1.match_id = m.match_id
       LEFT JOIN ranked_p2 r2 ON r2.match_id = m.match_id
       WHERE m.status = 'FINISHED'
         AND NOT EXISTS (
           SELECT 1 FROM pinned_match pm WHERE pm.match_id = m.match_id
         )
         AND (
           COALESCE(m.finished_at, m.match_date) < CURRENT_TIMESTAMP - ($1::int * INTERVAL '1 day')
           OR (COALESCE(r1.rn, 0) > $2::int AND COALESCE(r2.rn, 0) > $2::int)
         )
     )
     UPDATE match_round mr
     SET replay_log = NULL,
         replay_purged_at = CURRENT_TIMESTAMP
     FROM eligible e
     WHERE mr.match_id = e.match_id
       AND mr.replay_log IS NOT NULL
     RETURNING mr.round_id, mr.match_id`,
    [safeDays, safeLimit]
  );

  return {
    dryRun: false,
    retentionDays: safeDays,
    maxRecentMatchesPerPlayer: safeLimit,
    purgedRounds: updateRes.rows?.length ?? 0,
    matchIds: [
      ...new Set((updateRes.rows || []).map((r) => Number(r.match_id))),
    ],
  };
}

/**
 * Épingle un match dans les favoris du joueur (exempté de purge, quota gratuit 5).
 */
export async function pinMatchReplay(
  db,
  { playerId, matchId, label = '', maxPins = FREE_PINNED_REPLAY_QUOTA }
) {
  const matchRes = await db.query(
    `SELECT match_id, player_1_id, player_2_id, status
     FROM match
     WHERE match_id = $1`,
    [matchId]
  );
  const match = matchRes.rows?.[0];
  if (!match) {
    return { ok: false, statusCode: 404, error: 'Match introuvable.' };
  }
  if (
    Number(match.player_1_id) !== Number(playerId) &&
    Number(match.player_2_id) !== Number(playerId)
  ) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Seuls les participants peuvent épingler ce match.',
    };
  }

  const countRes = await db.query(
    `SELECT COUNT(*)::int AS total,
            COALESCE(SUM(CASE WHEN match_id = $2 THEN 1 ELSE 0 END), 0)::int AS already_pinned
     FROM pinned_match
     WHERE player_id = $1`,
    [playerId, matchId]
  );
  const total = Number(countRes.rows?.[0]?.total ?? 0);
  const alreadyPinned = Number(countRes.rows?.[0]?.already_pinned ?? 0) > 0;

  if (!alreadyPinned && total >= maxPins) {
    return {
      ok: false,
      statusCode: 409,
      code: 'PIN_QUOTA_EXCEEDED',
      error: `Quota maximal de replays épinglés atteint (${maxPins}).`,
      quota: { used: total, limit: maxPins },
    };
  }

  const safeLabel = String(label || '')
    .trim()
    .slice(0, 100);
  const upsertRes = await db.query(
    `INSERT INTO pinned_match (player_id, match_id, label)
     VALUES ($1, $2, $3)
     ON CONFLICT (player_id, match_id) DO UPDATE SET
       label = EXCLUDED.label
     RETURNING player_id, match_id, label, created_at`,
    [playerId, matchId, safeLabel]
  );

  return {
    ok: true,
    pinned: upsertRes.rows?.[0] ?? {
      player_id: playerId,
      match_id: matchId,
      label: safeLabel,
    },
    quota: {
      used: alreadyPinned ? total : total + 1,
      limit: maxPins,
    },
  };
}

export async function unpinMatchReplay(db, { playerId, matchId }) {
  const res = await db.query(
    `DELETE FROM pinned_match
     WHERE player_id = $1 AND match_id = $2
     RETURNING match_id`,
    [playerId, matchId]
  );
  return {
    removed: (res.rows?.length ?? 0) > 0,
  };
}

export async function listPinnedReplays(
  db,
  { playerId, maxPins = FREE_PINNED_REPLAY_QUOTA }
) {
  const res = await db.query(
    `SELECT pm.match_id, pm.label, pm.created_at AS pinned_at,
            m.mode, m.engine_version, m.score_p1, m.score_p2,
            m.winner_id, m.finished_at
     FROM pinned_match pm
     INNER JOIN match m ON m.match_id = pm.match_id
     WHERE pm.player_id = $1
     ORDER BY pm.created_at DESC`,
    [playerId]
  );
  const pins = res.rows || [];
  return {
    pins,
    quota: { used: pins.length, limit: maxPins },
  };
}

/**
 * Reconstruit de manière déterministe le replay_log d'une manche purgée
 * à partir des codes, de la map_config (map_seed) et de l'engine_version.
 */
export async function rebuildRoundReplayFromSeed({
  match,
  round,
  simulationService = null,
} = {}) {
  if (!match || !round) {
    throw new Error('Données match ou manche manquantes pour reconstruction.');
  }
  const mapConfig = match.map_config || {};
  const engineVersion = match.engine_version || ENGINE_VERSION_V2;
  const mapSeed = mapConfig.mapSeed ?? match.match_id ?? 1;
  const obstacles = Array.isArray(round.obstacles)
    ? round.obstacles
    : Array.isArray(mapConfig.obstacles)
      ? mapConfig.obstacles
      : [];

  if (
    simulationService &&
    typeof simulationService.runSimulation === 'function'
  ) {
    const res = await simulationService.runSimulation({
      engineVersion,
      mapSeed,
      bot1: {
        code: round.p1_code,
        name: 'Player 1',
        class: mapConfig.p1Class || 'Guerrier',
        ...(Array.isArray(match.p1_loadout)
          ? { loadout: match.p1_loadout }
          : {}),
      },
      bot2: {
        code: round.p2_code,
        name: 'Player 2',
        class: mapConfig.p2Class || 'Guerrier',
        ...(Array.isArray(match.p2_loadout)
          ? { loadout: match.p2_loadout }
          : {}),
      },
      options: {
        gridWidth: mapConfig.width ?? 14,
        gridHeight: mapConfig.height ?? 10,
        obstacles,
        template: mapConfig.template,
        matchId: `rebuild_${match.match_id}_r${round.round_number}`,
      },
    });
    return {
      rebuilt: true,
      mapSeed,
      engineVersion,
      replayLog: res.log,
    };
  }

  const sim = simulateMatch({
    engineVersion,
    mapSeed,
    matchId: `rebuild_${match.match_id}_r${round.round_number}`,
    gridOptions: {
      width: mapConfig.width ?? 14,
      height: mapConfig.height ?? 10,
      ...(obstacles.length > 0 ? { obstacles } : {}),
      ...(mapConfig.template ? { template: mapConfig.template } : {}),
    },
    bot1: {
      id: 'bot1',
      name: 'Player 1',
      class: mapConfig.p1Class || 'Guerrier',
      ...(Array.isArray(match.p1_loadout) ? { loadout: match.p1_loadout } : {}),
    },
    bot2: {
      id: 'bot2',
      name: 'Player 2',
      class: mapConfig.p2Class || 'Guerrier',
      ...(Array.isArray(match.p2_loadout) ? { loadout: match.p2_loadout } : {}),
    },
    decisionFn1: createDecisionFn(parseBotStrategy(round.p1_code)),
    decisionFn2: createDecisionFn(parseBotStrategy(round.p2_code)),
  });

  return {
    rebuilt: true,
    mapSeed,
    engineVersion,
    replayLog: sim.log,
  };
}
