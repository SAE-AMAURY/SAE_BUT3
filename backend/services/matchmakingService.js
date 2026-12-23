import { createMatchRepository } from './matchRepository.js';
import {
  generateSymmetricMap,
  generateV2Map,
  V2_MAP_LIMITS,
} from './engine/mapGenerator.js';
import { isV2Engine } from './engine/CombatLoop.js';

export const DEFAULT_MATCHMAKING_CONFIG = Object.freeze({
  baseEloRange: 100,
  eloExpansionStep: 50,
  eloExpansionIntervalMs: 5000,
  maxEloRange: 1000,
  timeoutMs: 30000,
  sweepIntervalMs: 2000,
});

function resolvePositiveInt(rawValue, fallback) {
  if (
    rawValue === undefined ||
    rawValue === null ||
    rawValue === '' ||
    typeof rawValue === 'boolean'
  ) {
    return fallback;
  }
  const num = Number(rawValue);
  if (!Number.isInteger(num) || num <= 0) {
    return fallback;
  }
  return num;
}

/**
 * Résout la configuration d'appairage depuis l'environnement (.env.dist) et les surcharges.
 */
export function resolveMatchmakingConfig(env = process.env, overrides = {}) {
  const timeoutFromEnv = resolvePositiveInt(
    env?.MATCHMAKING_TIMEOUT_MS,
    DEFAULT_MATCHMAKING_CONFIG.timeoutMs
  );

  return {
    baseEloRange: resolvePositiveInt(
      overrides?.baseEloRange,
      DEFAULT_MATCHMAKING_CONFIG.baseEloRange
    ),
    eloExpansionStep: resolvePositiveInt(
      overrides?.eloExpansionStep,
      DEFAULT_MATCHMAKING_CONFIG.eloExpansionStep
    ),
    eloExpansionIntervalMs: resolvePositiveInt(
      overrides?.eloExpansionIntervalMs,
      DEFAULT_MATCHMAKING_CONFIG.eloExpansionIntervalMs
    ),
    maxEloRange: resolvePositiveInt(
      overrides?.maxEloRange,
      DEFAULT_MATCHMAKING_CONFIG.maxEloRange
    ),
    timeoutMs: resolvePositiveInt(overrides?.timeoutMs, timeoutFromEnv),
    sweepIntervalMs: resolvePositiveInt(
      overrides?.sweepIntervalMs,
      DEFAULT_MATCHMAKING_CONFIG.sweepIntervalMs
    ),
  };
}

/**
 * Calcule la tolérance ELO autorisée pour un joueur selon son temps d'attente.
 */
export function computeAllowedEloGap(
  entry,
  nowMs = Date.now(),
  config = DEFAULT_MATCHMAKING_CONFIG
) {
  const joinedAtMs = Number(entry?.joinedAtMs ?? nowMs);
  const waitMs = Math.max(0, Number(nowMs) - joinedAtMs);

  if (waitMs >= config.timeoutMs) {
    return Infinity;
  }

  const steps = Math.floor(waitMs / config.eloExpansionIntervalMs);
  return Math.min(
    config.maxEloRange,
    config.baseEloRange + steps * config.eloExpansionStep
  );
}

/**
 * Sélectionne la meilleure paire compatible selon l'ancienneté FIFO puis la proximité d'ELO.
 */
export function findBestMatchPair(
  entries = [],
  { nowMs = Date.now(), config = DEFAULT_MATCHMAKING_CONFIG } = {}
) {
  if (!Array.isArray(entries) || entries.length < 2) {
    return null;
  }

  const sorted = [...entries].sort(
    (a, b) => Number(a?.joinedAtMs ?? 0) - Number(b?.joinedAtMs ?? 0)
  );

  for (let i = 0; i < sorted.length; i += 1) {
    const candidateA = sorted[i];
    const gapA = computeAllowedEloGap(candidateA, nowMs, config);
    let bestOpponent = null;
    let bestDiff = Infinity;

    for (let j = i + 1; j < sorted.length; j += 1) {
      const candidateB = sorted[j];
      if (candidateA.playerId === candidateB.playerId) {
        continue;
      }
      if ((candidateA.mode ?? 'RANKED') !== (candidateB.mode ?? 'RANKED')) {
        continue;
      }

      const gapB = computeAllowedEloGap(candidateB, nowMs, config);
      const allowedGap = Math.max(gapA, gapB);
      const eloDiff = Math.abs(
        Number(candidateA.eloRank ?? 1000) - Number(candidateB.eloRank ?? 1000)
      );

      if (eloDiff > allowedGap) {
        continue;
      }

      if (
        eloDiff < bestDiff ||
        (eloDiff === bestDiff &&
          bestOpponent &&
          Number(candidateB.joinedAtMs ?? 0) <
            Number(bestOpponent.joinedAtMs ?? 0))
      ) {
        bestDiff = eloDiff;
        bestOpponent = candidateB;
      }
    }

    if (bestOpponent) {
      return [candidateA, bestOpponent];
    }
  }

  return null;
}

/**
 * Construit le payload `match:found` conforme à v1-contracts.md §1.3 pour un joueur.
 */
export function buildMatchFoundPayload({ match, self, opponent, map }) {
  const payload = {
    matchId: match.match_id,
    opponent: {
      player_id: opponent.playerId,
      username: opponent.username ?? null,
      elo_rank: opponent.eloRank,
      class: {
        class_id: opponent.classId,
        name: opponent.className ?? null,
      },
    },
    yourClass: {
      class_id: self.classId,
      name: self.className ?? null,
    },
    map: {
      width: map.width,
      height: map.height,
      obstacles: Array.isArray(map.obstacles) ? map.obstacles : [],
    },
    bo3: {
      maxRounds: 3,
      winsRequired: 2,
    },
  };

  if (match?.mode) {
    payload.mode = match.mode;
  }

  if (isV2Engine(match?.engine_version)) {
    payload.engineVersion = match.engine_version;
    if (map.template) {
      payload.map.template = map.template;
    }
    if (map.mapSeed !== undefined) {
      payload.map.mapSeed = map.mapSeed;
    }
    if (map.spawns) {
      payload.map.spawns = map.spawns;
    }
    if (Array.isArray(map.portals)) {
      payload.map.portals = map.portals;
    }
    if (Array.isArray(map.tacticalTiles)) {
      payload.map.tacticalTiles = map.tacticalTiles;
    }
  }

  return payload;
}

/**
 * Orchestrateur d'appairage par proximité d'ELO et génération de carte symétrique (Issue #43).
 */
export function createMatchmakingService({
  queue,
  matchRepository = createMatchRepository(),
  mapGenerator = generateSymmetricMap,
  queueController = null,
  registry = null,
  onMatchCreated = null,
  onMatchCreationFailed = null,
  now = () => Date.now(),
  config = {},
  env = process.env,
  engineVersion = '1.0.0',
} = {}) {
  const resolvedConfig = resolveMatchmakingConfig(env, config);
  const useV2 = isV2Engine(engineVersion);
  let pairingInProgress = false;
  let pendingResweep = false;
  let sweepTimer = null;

  function restorePair(pair) {
    for (const entry of pair) {
      if (registry && !registry.isOnline(entry.playerId)) {
        continue;
      }
      if (!queue.has(entry.playerId)) {
        queue.enqueue({
          playerId: entry.playerId,
          username: entry.username,
          eloRank: entry.eloRank,
          classId: entry.classId,
          className: entry.className,
          socketId: entry.socketId,
          joinedAtMs: entry.joinedAtMs,
        });
      }
    }
  }

  async function tryPairOnce() {
    const created = [];

    while (true) {
      const nowMs = Number(now());
      const allEntries = queue.list();
      const eligible = registry
        ? allEntries.filter((entry) => registry.isOnline(entry.playerId))
        : allEntries;

      const pair = findBestMatchPair(eligible, {
        nowMs,
        config: resolvedConfig,
      });
      if (!pair) {
        break;
      }

      const [player1, player2] = pair;
      const previousPositions = queueController?.snapshotPositions?.() ?? null;
      const removed = queue.removeMany([player1.playerId, player2.playerId]);

      if (removed.length < 2) {
        restorePair(removed);
        break;
      }

      let mapConfig;
      if (useV2) {
        const rawV2 = generateV2Map({
          width: V2_MAP_LIMITS.defaultWidth,
          height: V2_MAP_LIMITS.defaultHeight,
          template: 'central_pillars',
          mapSeed: Math.floor(Math.random() * 0xffffffff) + 1,
        });
        mapConfig = {
          width: rawV2.width,
          height: rawV2.height,
          template: rawV2.template,
          symmetry: rawV2.symmetry,
          mapSeed: rawV2.mapSeed,
          obstacles: rawV2.obstacles,
          spawns: rawV2.spawns,
          portals: rawV2.portals,
          tacticalTiles: rawV2.tacticalTiles,
        };
      } else {
        const rawMap = mapGenerator({
          width: 10,
          height: 6,
          obstacleRatio: 0.15,
          symmetry: 'central',
        });
        mapConfig = {
          width: rawMap.width,
          height: rawMap.height,
          symmetry: rawMap.symmetry ?? 'central',
          obstacles: Array.isArray(rawMap.obstacles) ? rawMap.obstacles : [],
        };
      }

      let match;
      try {
        match = await matchRepository.createMatch({
          player1Id: player1.playerId,
          player2Id: player2.playerId,
          p1ClassId: player1.classId,
          p2ClassId: player2.classId,
          p1EloBefore: player1.eloRank,
          p2EloBefore: player2.eloRank,
          status: useV2 ? 'LOADOUT' : 'CODING',
          mapConfig,
          ...(useV2 ? { engineVersion } : {}),
          ...(player1.hasExplicitMode ? { mode: player1.mode } : {}),
        });
      } catch (err) {
        restorePair(removed);
        if (typeof onMatchCreationFailed === 'function') {
          await onMatchCreationFailed(err, [player1, player2]);
        } else if (process.env.NODE_ENV !== 'test') {
          console.error('Erreur création match matchmaking:', err);
        }
        break;
      }

      if (previousPositions) {
        queueController?.notifyPositionUpdates?.(previousPositions);
      }

      const payloads = {
        p1: buildMatchFoundPayload({
          match,
          self: player1,
          opponent: player2,
          map: mapConfig,
        }),
        p2: buildMatchFoundPayload({
          match,
          self: player2,
          opponent: player1,
          map: mapConfig,
        }),
      };

      const event = { match, player1, player2, map: mapConfig, payloads };
      created.push(event);

      if (typeof onMatchCreated === 'function') {
        await onMatchCreated(event);
      }
    }

    return created;
  }

  async function tryPair() {
    if (pairingInProgress) {
      pendingResweep = true;
      return [];
    }

    pairingInProgress = true;
    const allCreated = [];
    try {
      do {
        pendingResweep = false;
        const batch = await tryPairOnce();
        allCreated.push(...batch);
      } while (pendingResweep);
    } finally {
      pairingInProgress = false;
      pendingResweep = false;
    }

    return allCreated;
  }

  function start() {
    if (sweepTimer) {
      return;
    }
    sweepTimer = setInterval(() => {
      tryPair().catch((err) => {
        if (process.env.NODE_ENV !== 'test') {
          console.error('Erreur balayage matchmaking:', err);
        }
      });
    }, resolvedConfig.sweepIntervalMs);
    sweepTimer.unref?.();
  }

  function stop() {
    if (!sweepTimer) {
      return;
    }
    clearInterval(sweepTimer);
    sweepTimer = null;
  }

  return {
    tryPair,
    start,
    stop,
    isRunning() {
      return sweepTimer !== null;
    },
    getConfig() {
      return { ...resolvedConfig };
    },
  };
}
