import { pool } from '../db/pool.js';
import { getPlayerRoom } from './socketServer.js';
import { createMatchRepository } from './matchRepository.js';
import { buildMatchStateSnapshot } from './matchSocketHandler.js';
import { LOADOUT_TIMER_PHASE, TIMER_PHASES } from './matchTimer.js';
import { isV2Engine } from './engine/CombatLoop.js';
import { resolveMapForBo3Round } from './matchModifiers.js';
import {
  generatePolymorphicApi,
  shouldEnablePolymorphism,
} from './apiPolymorphism.js';
import { createSimulationService } from './simulationService.js';
import { isSandboxEnabled, loadSandboxConfig } from './sandboxConfig.js';
import { createSandboxService } from './sandboxService.js';

export const BO3_CONFIG = Object.freeze({
  winsRequired: 2,
  maxRounds: 3,
});

export const MATCH_END_REASONS = Object.freeze({
  BO3_VICTORY: 'BO3_VICTORY',
  MAX_ROUNDS_DRAW: 'MAX_ROUNDS_DRAW',
  FORFEIT: 'FORFEIT',
});

/**
 * Évalue l'issue d'un match BO3 à la fin d'une manche (v1-contracts.md §2.1).
 */
export function evaluateBo3Outcome({
  scores,
  currentRound,
  player1Id,
  player2Id,
  winsRequired = BO3_CONFIG.winsRequired,
  maxRounds = BO3_CONFIG.maxRounds,
} = {}) {
  const p1Score = Number(scores?.p1 ?? 0);
  const p2Score = Number(scores?.p2 ?? 0);
  const round = Number(currentRound ?? 1);

  if (p1Score >= winsRequired) {
    return {
      finished: true,
      winnerId: player1Id,
      reason: MATCH_END_REASONS.BO3_VICTORY,
      nextRoundNumber: null,
    };
  }

  if (p2Score >= winsRequired) {
    return {
      finished: true,
      winnerId: player2Id,
      reason: MATCH_END_REASONS.BO3_VICTORY,
      nextRoundNumber: null,
    };
  }

  if (round >= maxRounds) {
    if (p1Score > p2Score) {
      return {
        finished: true,
        winnerId: player1Id,
        reason: MATCH_END_REASONS.BO3_VICTORY,
        nextRoundNumber: null,
      };
    }
    if (p2Score > p1Score) {
      return {
        finished: true,
        winnerId: player2Id,
        reason: MATCH_END_REASONS.BO3_VICTORY,
        nextRoundNumber: null,
      };
    }
    return {
      finished: true,
      winnerId: null,
      reason: MATCH_END_REASONS.MAX_ROUNDS_DRAW,
      nextRoundNumber: null,
    };
  }

  return {
    finished: false,
    winnerId: null,
    reason: null,
    nextRoundNumber: round + 1,
  };
}

/**
 * Construit le service de simulation utilisé par l'orchestrateur (Docker sandbox si activée).
 */
export function createDefaultSimulationService(db = pool) {
  if (isSandboxEnabled()) {
    const sandboxConfig = loadSandboxConfig();
    const sandboxService = createSandboxService({ config: sandboxConfig });
    return createSimulationService({
      db,
      sandboxRunner: (payload) => sandboxService.runMatchInSandbox(payload),
      timeoutMs: sandboxConfig.timeoutMs + 1000,
    });
  }
  return createSimulationService({ db });
}

/**
 * Machine à états d'une partie multijoueur BO3 (Manches -> Sandbox -> Intermède -> Adaptation -> Fin, #52).
 */
export function createMatchOrchestrator({
  io = null,
  matchSocketHandler,
  matchTimerManager,
  matchSubmissionHandler,
  matchLoadoutHandler = null,
  matchRepository = createMatchRepository(),
  simulationService = null,
  db = pool,
  onMatchFinalize = null,
  onMatchEnded = null,
} = {}) {
  const simService = simulationService ?? createDefaultSimulationService(db);
  const simulatingRounds = new Set();
  const finalizedMatches = new Set();

  function emitToPlayer(playerId, eventName, payload) {
    if (!io) {
      return;
    }
    io.to(getPlayerRoom(playerId)).emit(eventName, payload);
  }

  function startMatch(matchId) {
    const session = matchSocketHandler.getSession(matchId);
    if (!session || finalizedMatches.has(matchId)) {
      return;
    }

    if (session.status === 'LOADOUT') {
      matchTimerManager.startPhase({
        matchId,
        roundNumber: 1,
        phase: LOADOUT_TIMER_PHASE,
        onExpire(info) {
          return matchLoadoutHandler?.handleLoadoutTimerExpired(info);
        },
      });
      return;
    }

    matchTimerManager.startPhase({
      matchId,
      roundNumber: session.currentRound,
      phase: TIMER_PHASES.CODING,
      onExpire(info) {
        return matchSubmissionHandler.handleCodingTimerExpired(info);
      },
    });
  }

  async function handleLoadoutsComplete({ matchId, loadouts } = {}) {
    const session = matchSocketHandler.getSession(matchId);
    if (
      !session ||
      finalizedMatches.has(matchId) ||
      session.status !== 'LOADOUT'
    ) {
      return;
    }

    const p1Id = session.player1.playerId;
    const p2Id = session.player2.playerId;
    const p1Loadout = Array.isArray(loadouts?.p1) ? [...loadouts.p1] : [];
    const p2Loadout = Array.isArray(loadouts?.p2) ? [...loadouts.p2] : [];

    matchSocketHandler.updateSessionState(matchId, {
      status: 'CODING',
      currentRound: 1,
      loadoutByPlayer: { [p1Id]: p1Loadout, [p2Id]: p2Loadout },
      loadoutLockedByPlayer: { [p1Id]: true, [p2Id]: true },
    });

    await matchRepository.updateMatchState(matchId, {
      status: 'CODING',
      currentRound: 1,
      scoreP1: session.scores.p1,
      scoreP2: session.scores.p2,
    });

    const timerInfo = matchTimerManager.startPhase({
      matchId,
      roundNumber: 1,
      phase: TIMER_PHASES.CODING,
      onExpire(info) {
        return matchSubmissionHandler.handleCodingTimerExpired(info);
      },
    });

    const phaseEndsAt = timerInfo?.phaseEndsAt ?? null;
    emitToPlayer(p1Id, 'match:loadout_complete', {
      matchId,
      yourLoadout: p1Loadout,
      phaseEndsAt,
    });
    emitToPlayer(p2Id, 'match:loadout_complete', {
      matchId,
      yourLoadout: p2Loadout,
      phaseEndsAt,
    });

    emitToPlayer(p1Id, 'match:state', buildMatchStateSnapshot(session, p1Id));
    emitToPlayer(p2Id, 'match:state', buildMatchStateSnapshot(session, p2Id));
  }

  async function cancelMatch(matchId, error = null) {
    if (!matchId || finalizedMatches.has(matchId)) {
      return;
    }
    const session = matchSocketHandler.getSession(matchId);
    if (!session) {
      return;
    }

    finalizedMatches.add(matchId);
    matchTimerManager?.stopTimer?.(matchId);
    matchSubmissionHandler?.clearMatchState?.(matchId);
    matchLoadoutHandler?.clearMatchState?.(matchId);

    if (process.env.NODE_ENV !== 'test' && error) {
      console.error('Erreur critique simulation match:', error);
    }

    try {
      await matchRepository.finalizeMatchElo(matchId, {
        winnerId: null,
        scoreP1: session.scores.p1,
        scoreP2: session.scores.p2,
        p1EloDelta: 0,
        p2EloDelta: 0,
        status: 'CANCELLED',
      });
    } catch (persistErr) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Erreur clôture CANCELLED:', persistErr);
      }
    }

    matchSocketHandler.updateSessionState(matchId, {
      status: 'CANCELLED',
      phaseEndsAt: null,
    });
    matchSocketHandler.emitToMatch(matchId, 'socket:error', {
      code: 'SIMULATION_FAILED',
      message: 'Erreur technique lors de la simulation du match.',
    });
    matchSocketHandler.unregisterMatch(matchId);
  }

  async function finalizeMatch({
    matchId,
    winnerId = null,
    reason = MATCH_END_REASONS.BO3_VICTORY,
  } = {}) {
    if (!matchId || finalizedMatches.has(matchId)) {
      return null;
    }

    const session = matchSocketHandler.getSession(matchId);
    if (!session) {
      return null;
    }

    finalizedMatches.add(matchId);
    matchTimerManager?.stopTimer?.(matchId);
    matchSubmissionHandler?.clearMatchState?.(matchId);
    matchLoadoutHandler?.clearMatchState?.(matchId);

    const p1Before = Number(session.player1.eloRank ?? 1000);
    const p2Before = Number(session.player2.eloRank ?? 1000);

    let eloPayload = {
      p1: { before: p1Before, after: p1Before, delta: 0 },
      p2: { before: p2Before, after: p2Before, delta: 0 },
    };
    let missionsUpdated = [];
    let unlockedClasses = [];
    let alreadyPersisted = false;

    if (typeof onMatchFinalize === 'function') {
      const hookResult = await onMatchFinalize({
        matchId,
        winnerId,
        reason,
        scores: { ...session.scores },
        session,
      });

      if (hookResult?.elo) {
        eloPayload = hookResult.elo;
      }
      if (Array.isArray(hookResult?.missionsUpdated)) {
        missionsUpdated = hookResult.missionsUpdated;
      }
      if (Array.isArray(hookResult?.unlockedClasses)) {
        unlockedClasses = hookResult.unlockedClasses;
      }
      if (hookResult?.persisted === true) {
        alreadyPersisted = true;
      }
    }

    if (!alreadyPersisted) {
      await matchRepository.finalizeMatchElo(matchId, {
        winnerId,
        scoreP1: session.scores.p1,
        scoreP2: session.scores.p2,
        p1EloDelta: Number(eloPayload.p1?.delta ?? 0),
        p2EloDelta: Number(eloPayload.p2?.delta ?? 0),
        status: 'FINISHED',
      });
    }

    matchSocketHandler.updateSessionState(matchId, {
      status: 'FINISHED',
      phaseEndsAt: null,
    });

    const endPayload = {
      matchId,
      winnerId,
      reason,
      scores: {
        p1: session.scores.p1,
        p2: session.scores.p2,
      },
      elo: eloPayload,
      missionsUpdated,
      unlockedClasses,
    };

    matchSocketHandler.emitToMatch(matchId, 'match:end', endPayload);
    matchSocketHandler.unregisterMatch(matchId);

    if (typeof onMatchEnded === 'function') {
      await onMatchEnded(endPayload);
    }

    return endPayload;
  }

  async function startAdaptationRound(matchId, nextRoundNumber) {
    const session = matchSocketHandler.getSession(matchId);
    if (
      !session ||
      finalizedMatches.has(matchId) ||
      session.status === 'FINISHED' ||
      session.status === 'CANCELLED'
    ) {
      return;
    }

    matchSubmissionHandler.resetRoundLockState(matchId, nextRoundNumber);
    matchSocketHandler.updateSessionState(matchId, {
      status: 'CODING',
      currentRound: nextRoundNumber,
    });

    await matchRepository.updateMatchState(matchId, {
      status: 'CODING',
      currentRound: nextRoundNumber,
      scoreP1: session.scores.p1,
      scoreP2: session.scores.p2,
    });

    matchTimerManager.startPhase({
      matchId,
      roundNumber: nextRoundNumber,
      phase: TIMER_PHASES.ADAPTATION,
      onExpire(info) {
        return matchSubmissionHandler.handleCodingTimerExpired(info);
      },
    });

    emitToPlayer(
      session.player1.playerId,
      'match:state',
      buildMatchStateSnapshot(session, session.player1.playerId)
    );
    emitToPlayer(
      session.player2.playerId,
      'match:state',
      buildMatchStateSnapshot(session, session.player2.playerId)
    );
  }

  async function handleRoundLocked({ matchId, roundNumber, codes } = {}) {
    const session = matchSocketHandler.getSession(matchId);
    if (
      !session ||
      finalizedMatches.has(matchId) ||
      session.status === 'FINISHED' ||
      session.status === 'CANCELLED'
    ) {
      return;
    }

    const roundKey = `${matchId}:${roundNumber}`;
    if (simulatingRounds.has(roundKey)) {
      return;
    }
    simulatingRounds.add(roundKey);

    try {
      matchTimerManager?.stopTimer?.(matchId);
      matchSocketHandler.updateSessionState(matchId, {
        status: 'SIMULATING',
        phaseEndsAt: null,
      });

      await matchRepository.updateMatchState(matchId, {
        status: 'SIMULATING',
        currentRound: roundNumber,
        scoreP1: session.scores.p1,
        scoreP2: session.scores.p2,
      });

      matchSocketHandler.emitToMatch(matchId, 'round:simulating', {
        matchId,
        roundNumber,
      });

      let simResult;
      try {
        const p1Loadout = session.loadoutByPlayer?.[session.player1.playerId];
        const p2Loadout = session.loadoutByPlayer?.[session.player2.playerId];
        const v2Match = isV2Engine(session.engineVersion);
        const modifiers = session.modifiers ?? session.map?.modifiers ?? null;
        const roundMap = resolveMapForBo3Round(
          session.map,
          roundNumber,
          modifiers
        );
        const simOptions = {
          gridWidth: roundMap?.width ?? 10,
          gridHeight: roundMap?.height ?? 6,
          obstacles: Array.isArray(roundMap?.obstacles)
            ? roundMap.obstacles
            : [],
          matchId: `match_${matchId}_r${roundNumber}`,
        };
        if (v2Match) {
          simOptions.engineVersion = session.engineVersion;
          if (roundMap?.mapSeed !== undefined) {
            simOptions.mapSeed = roundMap.mapSeed;
          }
          if (roundMap?.template) {
            simOptions.template = roundMap.template;
          }
          if (roundMap?.spawns) {
            simOptions.spawns = roundMap.spawns;
          }
          if (Array.isArray(roundMap?.portals)) {
            simOptions.portals = roundMap.portals;
          }
          if (Array.isArray(roundMap?.tacticalTiles)) {
            simOptions.tacticalTiles = roundMap.tacticalTiles;
          }
        }
        if (modifiers && Object.keys(modifiers).length > 0) {
          simOptions.modifiers = modifiers;
        }
        if (
          v2Match &&
          shouldEnablePolymorphism({
            mode: session.mode,
            p1Elo: session.player1?.eloRank,
            p2Elo: session.player2?.eloRank,
          })
        ) {
          simOptions.apiPolymorphism = generatePolymorphicApi(
            roundMap?.mapSeed ?? 1,
            session.engineVersion
          );
        }

        const bot1Payload = {
          code: codes.p1,
          name:
            session.player1.username ?? `Player ${session.player1.playerId}`,
          class_id: session.player1.classId,
          class: session.player1.className,
        };
        const bot2Payload = {
          code: codes.p2,
          name:
            session.player2.username ?? `Player ${session.player2.playerId}`,
          class_id: session.player2.classId,
          class: session.player2.className,
        };
        if (Array.isArray(p1Loadout) && p1Loadout.length > 0) {
          bot1Payload.loadout = [...p1Loadout];
        }
        if (Array.isArray(p2Loadout) && p2Loadout.length > 0) {
          bot2Payload.loadout = [...p2Loadout];
        }

        simResult = await simService.runSimulation({
          bot1: bot1Payload,
          bot2: bot2Payload,
          options: simOptions,
        });
      } catch (err) {
        await cancelMatch(matchId, err);
        return;
      }

      if (
        finalizedMatches.has(matchId) ||
        !matchSocketHandler.getSession(matchId)
      ) {
        return;
      }

      const roundWinnerId =
        simResult.winner?.id === 'bot1'
          ? session.player1.playerId
          : simResult.winner?.id === 'bot2'
            ? session.player2.playerId
            : null;

      const nextScores = {
        p1:
          session.scores.p1 +
          (roundWinnerId === session.player1.playerId ? 1 : 0),
        p2:
          session.scores.p2 +
          (roundWinnerId === session.player2.playerId ? 1 : 0),
      };

      const finishReason =
        simResult.finishReason ??
        simResult.log?.result?.reason ??
        'MAX_ROUNDS_REACHED';

      await matchRepository.saveMatchRound({
        matchId,
        roundNumber,
        winnerId: roundWinnerId,
        finishReason,
        p1Code: codes.p1,
        p2Code: codes.p2,
        obstacles: session.map?.obstacles ?? [],
        replayLog: simResult.log,
      });

      matchSocketHandler.updateSessionState(matchId, { scores: nextScores });
      matchSocketHandler.emitToMatch(matchId, 'round:result', {
        matchId,
        roundNumber,
        winnerId: roundWinnerId,
        finishReason,
        scores: nextScores,
        replayLog: simResult.log,
      });

      const outcome = evaluateBo3Outcome({
        scores: nextScores,
        currentRound: roundNumber,
        player1Id: session.player1.playerId,
        player2Id: session.player2.playerId,
      });

      if (outcome.finished) {
        await finalizeMatch({
          matchId,
          winnerId: outcome.winnerId,
          reason: outcome.reason,
        });
        return;
      }

      matchSocketHandler.updateSessionState(matchId, {
        status: 'INTERMISSION',
      });
      await matchRepository.updateMatchState(matchId, {
        status: 'INTERMISSION',
        currentRound: roundNumber,
        scoreP1: nextScores.p1,
        scoreP2: nextScores.p2,
      });

      const timerConfig = matchTimerManager.getConfig?.() ?? {};
      const intermissionSeconds = timerConfig.intermissionSeconds ?? 15;

      matchSocketHandler.emitToMatch(matchId, 'round:intermission', {
        matchId,
        nextRoundNumber: outcome.nextRoundNumber,
        scores: nextScores,
        remainingSeconds: intermissionSeconds,
      });

      matchTimerManager.startPhase({
        matchId,
        roundNumber,
        phase: TIMER_PHASES.INTERMISSION,
        onExpire() {
          return startAdaptationRound(matchId, outcome.nextRoundNumber);
        },
      });
    } finally {
      simulatingRounds.delete(roundKey);
    }
  }

  async function handleForfeit({ matchId, winnerId } = {}) {
    return finalizeMatch({
      matchId,
      winnerId,
      reason: MATCH_END_REASONS.FORFEIT,
    });
  }

  return {
    startMatch,
    handleLoadoutsComplete,
    handleRoundLocked,
    startAdaptationRound,
    handleForfeit,
    finalizeMatch,
    cancelMatch,
  };
}
