import { getMatchRoom } from './socketServer.js';

export const TIMER_PHASES = Object.freeze({
  CODING: 'CODING',
  ADAPTATION: 'ADAPTATION',
  INTERMISSION: 'INTERMISSION',
});

export const LOADOUT_TIMER_PHASE = 'LOADOUT';
export const DEFAULT_LOADOUT_DURATION_SEC = 30;

export const DEFAULT_MATCH_TIMER_CONFIG = Object.freeze({
  codingSeconds: 120,
  adaptationSeconds: 60,
  intermissionSeconds: 15,
  disconnectGraceSeconds: 30,
  tickIntervalMs: 1000,
});

function parsePositiveInt(value) {
  if (
    value === undefined ||
    value === null ||
    value === '' ||
    typeof value === 'boolean'
  ) {
    return null;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    return null;
  }
  return num;
}

function resolveFirstPositiveInt(candidates, fallback) {
  for (const candidate of candidates) {
    const parsed = parsePositiveInt(candidate);
    if (parsed !== null) {
      return parsed;
    }
  }
  return fallback;
}

/**
 * Résout la configuration des timers de match en priorisant `.env.dist` puis `v1-contracts.md`.
 */
export function resolveMatchTimerConfig(env = process.env, overrides = {}) {
  return {
    codingSeconds: resolveFirstPositiveInt(
      [
        overrides?.codingSeconds,
        env?.MATCH_CODING_TIMER_SECONDS,
        env?.MATCH_ROUND_1_DURATION_SEC,
      ],
      DEFAULT_MATCH_TIMER_CONFIG.codingSeconds
    ),
    adaptationSeconds: resolveFirstPositiveInt(
      [
        overrides?.adaptationSeconds,
        env?.MATCH_ADAPTATION_DURATION_SEC,
        env?.MATCH_ROUND_TIMER_SECONDS,
      ],
      DEFAULT_MATCH_TIMER_CONFIG.adaptationSeconds
    ),
    intermissionSeconds: resolveFirstPositiveInt(
      [overrides?.intermissionSeconds, env?.MATCH_INTERMISSION_DURATION_SEC],
      DEFAULT_MATCH_TIMER_CONFIG.intermissionSeconds
    ),
    disconnectGraceSeconds: resolveFirstPositiveInt(
      [
        overrides?.disconnectGraceSeconds,
        env?.MATCH_RECONNECT_GRACE_SECONDS,
        env?.MATCH_DISCONNECT_GRACE_SEC,
      ],
      DEFAULT_MATCH_TIMER_CONFIG.disconnectGraceSeconds
    ),
    tickIntervalMs: resolveFirstPositiveInt(
      [overrides?.tickIntervalMs],
      DEFAULT_MATCH_TIMER_CONFIG.tickIntervalMs
    ),
  };
}

/**
 * Résout la durée de la phase pré-match LOADOUT (défaut 30 s, v2-contracts.md §5.5).
 */
export function resolveLoadoutDurationSec(env = process.env, overrides = {}) {
  return resolveFirstPositiveInt(
    [overrides?.loadoutSeconds, env?.MATCH_LOADOUT_DURATION_SEC],
    DEFAULT_LOADOUT_DURATION_SEC
  );
}

/**
 * Retourne la durée configurée en secondes pour une phase donnée.
 */
export function getDurationForPhase(
  phase,
  config = DEFAULT_MATCH_TIMER_CONFIG
) {
  switch (phase) {
    case LOADOUT_TIMER_PHASE:
      return config?.loadoutSeconds ?? DEFAULT_LOADOUT_DURATION_SEC;
    case TIMER_PHASES.CODING:
      return config.codingSeconds;
    case TIMER_PHASES.ADAPTATION:
      return config.adaptationSeconds;
    case TIMER_PHASES.INTERMISSION:
      return config.intermissionSeconds;
    default:
      throw new Error(`Phase de timer inconnue : ${phase}`);
  }
}

/**
 * Gestionnaire de l'horloge serveur temps réel émettant `timer:tick` (Issue #48).
 */
export function createMatchTimerManager({
  io = null,
  matchSocketHandler = null,
  env = process.env,
  config = {},
  now = () => Date.now(),
} = {}) {
  const resolvedConfig = resolveMatchTimerConfig(env, config);
  const loadoutSeconds = resolveLoadoutDurationSec(env, config);
  const timers = new Map();

  function emitTick(state) {
    const payload = {
      matchId: state.matchId,
      roundNumber: state.roundNumber,
      phase: state.phase,
      remainingSeconds: state.remainingSeconds,
      totalSeconds: state.totalSeconds,
      serverTime: new Date(Number(now())).toISOString(),
    };

    if (typeof matchSocketHandler?.emitToMatch === 'function') {
      matchSocketHandler.emitToMatch(state.matchId, 'timer:tick', payload);
      return;
    }

    if (io) {
      io.to(getMatchRoom(state.matchId)).emit('timer:tick', payload);
    }
  }

  function clearTimerEntry(matchId, { resetPhaseEndsAt = true } = {}) {
    const existing = timers.get(matchId);
    if (!existing) {
      return false;
    }

    existing.finished = true;
    if (existing.interval) {
      clearInterval(existing.interval);
      existing.interval = null;
    }
    timers.delete(matchId);

    if (resetPhaseEndsAt) {
      matchSocketHandler?.updateSessionState?.(matchId, { phaseEndsAt: null });
    }
    return true;
  }

  function invokeOnExpire(onExpire, info) {
    if (typeof onExpire !== 'function') {
      return;
    }
    try {
      Promise.resolve(onExpire(info)).catch((err) => {
        if (process.env.NODE_ENV !== 'test') {
          console.error('Erreur expiration timer match:', err);
        }
      });
    } catch (err) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur expiration timer match:', err);
      }
    }
  }

  function startPhase({
    matchId,
    roundNumber = 1,
    phase = TIMER_PHASES.CODING,
    durationSeconds = null,
    onExpire = null,
  } = {}) {
    const safeMatchId = parsePositiveInt(matchId);
    if (safeMatchId === null) {
      throw new Error('Identifiant de match invalide pour le timer.');
    }

    const safeRound = parsePositiveInt(roundNumber);
    if (safeRound === null) {
      throw new Error('Numéro de round invalide pour le timer.');
    }

    if (
      phase !== LOADOUT_TIMER_PHASE &&
      !Object.values(TIMER_PHASES).includes(phase)
    ) {
      throw new Error(`Phase de timer inconnue : ${phase}`);
    }

    let totalSeconds;
    if (durationSeconds !== null && durationSeconds !== undefined) {
      const parsedDuration = Number(durationSeconds);
      if (!Number.isInteger(parsedDuration) || parsedDuration < 0) {
        throw new Error('Durée de phase invalide pour le timer.');
      }
      totalSeconds = parsedDuration;
    } else if (phase === LOADOUT_TIMER_PHASE) {
      totalSeconds = loadoutSeconds;
    } else {
      totalSeconds = getDurationForPhase(phase, resolvedConfig);
    }

    clearTimerEntry(safeMatchId, { resetPhaseEndsAt: false });

    const startMs = Number(now());
    const unitMs = resolvedConfig.tickIntervalMs;
    const endsAtMs = startMs + totalSeconds * unitMs;
    const phaseEndsAt =
      totalSeconds > 0 ? new Date(endsAtMs).toISOString() : null;

    matchSocketHandler?.updateSessionState?.(safeMatchId, { phaseEndsAt });

    const state = {
      matchId: safeMatchId,
      roundNumber: safeRound,
      phase,
      totalSeconds,
      remainingSeconds: totalSeconds,
      startedAtMs: startMs,
      endsAtMs,
      phaseEndsAt,
      interval: null,
      finished: false,
      onExpire,
    };

    emitTick(state);

    if (totalSeconds === 0) {
      state.finished = true;
      matchSocketHandler?.updateSessionState?.(safeMatchId, {
        phaseEndsAt: null,
      });
      invokeOnExpire(onExpire, {
        matchId: safeMatchId,
        roundNumber: safeRound,
        phase,
      });
      return {
        matchId: safeMatchId,
        roundNumber: safeRound,
        phase,
        totalSeconds: 0,
        remainingSeconds: 0,
        phaseEndsAt: null,
      };
    }

    timers.set(safeMatchId, state);

    state.interval = setInterval(() => {
      if (state.finished || timers.get(safeMatchId) !== state) {
        return;
      }

      const wallRemaining = Math.max(
        0,
        Math.ceil((state.endsAtMs - Number(now())) / unitMs)
      );
      const nextRemaining = Math.max(
        0,
        Math.min(state.remainingSeconds - 1, wallRemaining)
      );

      state.remainingSeconds = nextRemaining;
      emitTick(state);

      if (nextRemaining <= 0) {
        const expireCallback = state.onExpire;
        clearTimerEntry(safeMatchId, { resetPhaseEndsAt: true });
        invokeOnExpire(expireCallback, {
          matchId: safeMatchId,
          roundNumber: safeRound,
          phase,
        });
      }
    }, unitMs);

    state.interval.unref?.();

    return {
      matchId: safeMatchId,
      roundNumber: safeRound,
      phase,
      totalSeconds,
      remainingSeconds: state.remainingSeconds,
      phaseEndsAt,
    };
  }

  function stopTimer(matchId) {
    const safeMatchId = parsePositiveInt(matchId);
    if (safeMatchId === null) {
      return false;
    }
    return clearTimerEntry(safeMatchId, { resetPhaseEndsAt: true });
  }

  function getTimerState(matchId) {
    const safeMatchId = parsePositiveInt(matchId);
    const state =
      safeMatchId !== null ? (timers.get(safeMatchId) ?? null) : null;
    if (!state) {
      return null;
    }
    return {
      matchId: state.matchId,
      roundNumber: state.roundNumber,
      phase: state.phase,
      totalSeconds: state.totalSeconds,
      remainingSeconds: state.remainingSeconds,
      phaseEndsAt: state.phaseEndsAt,
    };
  }

  function hasActiveTimer(matchId) {
    const safeMatchId = parsePositiveInt(matchId);
    return safeMatchId !== null && timers.has(safeMatchId);
  }

  function stopAll() {
    for (const matchId of [...timers.keys()]) {
      clearTimerEntry(matchId, { resetPhaseEndsAt: true });
    }
  }

  function getConfig() {
    return { ...resolvedConfig };
  }

  function getLoadoutDurationSec() {
    return loadoutSeconds;
  }

  return {
    startPhase,
    stopTimer,
    getTimerState,
    hasActiveTimer,
    stopAll,
    getConfig,
    getLoadoutDurationSec,
  };
}
