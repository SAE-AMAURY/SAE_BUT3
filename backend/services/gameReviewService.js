/**
 * Service « Game Review » automatisé calculé depuis le replay_log (Issue #160).
 * Identifie les erreurs clés (PA/PM gaspillés, LoS bloquée, portée, cooldown)
 * et retourne un conseil prioritaire actionnable relié au tutoriel.
 */

const ADVICE_CATALOG = Object.freeze({
  LOS_BLOCKED: Object.freeze({
    code: 'LOS_BLOCKED',
    title: 'Ligne de vue bloquée',
    tutorialSlug: 'los-and-obstacles',
    tutorialLevel: 4,
    buildMessage: (m) =>
      `${m.losBlockedShots} tir(s) bloqué(s) par un obstacle ou un leurre. Vérifiez game.has_line_of_sight(enemy) avant d’attaquer.`,
  }),
  OUT_OF_RANGE: Object.freeze({
    code: 'OUT_OF_RANGE',
    title: 'Attaques hors portée',
    tutorialSlug: 'manhattan-range',
    tutorialLevel: 3,
    buildMessage: (m) =>
      `${m.outOfRangeAttempts} action(s) lancée(s) hors portée. Comparez game.distance_to(enemy) à game.me.range avant de tirer.`,
  }),
  COOLDOWN_ERROR: Object.freeze({
    code: 'COOLDOWN_ERROR',
    title: 'Sorts encore en recharge',
    tutorialSlug: 'spells-and-cooldowns',
    tutorialLevel: 5,
    buildMessage: (m) =>
      `${m.cooldownErrors} sort(s) lancé(s) pendant leur cooldown. Consultez game.get_cooldowns() avant d’appeler game.cast().`,
  }),
  WASTED_AP: Object.freeze({
    code: 'WASTED_AP',
    title: 'Points d’action gaspillés',
    tutorialSlug: 'ap-mp-management',
    tutorialLevel: 2,
    buildMessage: (m) =>
      `${m.wastedAp} PA non dépensé(s) en fin de tour. Enchaînez vos sorts et attaques tant que game.me.ap >= 2.`,
  }),
  HAZARD_DAMAGE: Object.freeze({
    code: 'HAZARD_DAMAGE',
    title: 'Dégâts de cases dangereuses',
    tutorialSlug: 'tactical-tiles',
    tutorialLevel: 6,
    buildMessage: (m) =>
      `Vous avez subi ${m.hazardHits} coup(s) sur des cases HAZARD. Utilisez game.get_tactical_tiles() pour les éviter.`,
  }),
  SOLID_PLAY: Object.freeze({
    code: 'SOLID_PLAY',
    title: 'Exécution propre',
    tutorialSlug: 'advanced-pathfinding',
    tutorialLevel: 7,
    buildMessage: () =>
      'Très peu d’erreurs détectées ! Passez au contournement optimal (BFS/A*) et au contrôle des drops.',
  }),
});

function createEmptyMetrics() {
  return {
    roundsPlayed: 0,
    turnsPlayed: 0,
    actionsTotal: 0,
    successfulActions: 0,
    failedActions: 0,
    wastedAp: 0,
    wastedMp: 0,
    losBlockedShots: 0,
    outOfRangeAttempts: 0,
    cooldownErrors: 0,
    illegalMoves: 0,
    hazardHits: 0,
    suddenDeathHits: 0,
    dropsPicked: 0,
    spellsCast: 0,
    damageDealt: 0,
    damageTaken: 0,
    failuresByReason: {},
  };
}

function recordFailure(metrics, reason) {
  if (!reason) return;
  metrics.failuresByReason[reason] =
    (metrics.failuresByReason[reason] || 0) + 1;
  if (reason === 'LINE_OF_SIGHT_BLOCKED') {
    metrics.losBlockedShots += 1;
  } else if (reason === 'OUT_OF_RANGE' || reason === 'BELOW_MIN_RANGE') {
    metrics.outOfRangeAttempts += 1;
  } else if (reason === 'SPELL_ON_COOLDOWN') {
    metrics.cooldownErrors += 1;
  } else if (reason === 'ILLEGAL_MOVE' || reason === 'CELL_OCCUPIED') {
    metrics.illegalMoves += 1;
  }
}

function buildAdviceList(metrics, firstFailureByCode = {}) {
  const candidates = [];

  if (metrics.losBlockedShots > 0) {
    candidates.push({
      priority: metrics.losBlockedShots * 4,
      spec: ADVICE_CATALOG.LOS_BLOCKED,
      focus: firstFailureByCode.LINE_OF_SIGHT_BLOCKED ?? null,
    });
  }
  if (metrics.outOfRangeAttempts > 0) {
    candidates.push({
      priority: metrics.outOfRangeAttempts * 3,
      spec: ADVICE_CATALOG.OUT_OF_RANGE,
      focus:
        firstFailureByCode.OUT_OF_RANGE ??
        firstFailureByCode.BELOW_MIN_RANGE ??
        null,
    });
  }
  if (metrics.cooldownErrors > 0) {
    candidates.push({
      priority: metrics.cooldownErrors * 3,
      spec: ADVICE_CATALOG.COOLDOWN_ERROR,
      focus: firstFailureByCode.SPELL_ON_COOLDOWN ?? null,
    });
  }
  if (metrics.hazardHits > 0) {
    candidates.push({
      priority: metrics.hazardHits * 2.5,
      spec: ADVICE_CATALOG.HAZARD_DAMAGE,
      focus: firstFailureByCode.HAZARD ?? null,
    });
  }
  if (metrics.wastedAp >= 4) {
    candidates.push({
      priority: Math.min(10, metrics.wastedAp / 2),
      spec: ADVICE_CATALOG.WASTED_AP,
      focus: firstFailureByCode.WASTED_AP ?? null,
    });
  }

  candidates.sort((a, b) => b.priority - a.priority);

  if (candidates.length === 0) {
    return {
      primaryAdvice: {
        code: ADVICE_CATALOG.SOLID_PLAY.code,
        title: ADVICE_CATALOG.SOLID_PLAY.title,
        message: ADVICE_CATALOG.SOLID_PLAY.buildMessage(metrics),
        tutorialSlug: ADVICE_CATALOG.SOLID_PLAY.tutorialSlug,
        tutorialLevel: ADVICE_CATALOG.SOLID_PLAY.tutorialLevel,
        focusRound: null,
        focusStep: null,
      },
      secondaryTips: [],
    };
  }

  const formatted = candidates.map((c) => ({
    code: c.spec.code,
    title: c.spec.title,
    message: c.spec.buildMessage(metrics),
    tutorialSlug: c.spec.tutorialSlug,
    tutorialLevel: c.spec.tutorialLevel,
    focusRound: c.focus?.roundNumber ?? null,
    focusStep: c.focus?.step ?? null,
  }));

  return {
    primaryAdvice: formatted[0],
    secondaryTips: formatted.slice(1, 3),
  };
}

function computeEfficiencyScore(metrics) {
  const penalty =
    metrics.losBlockedShots * 8 +
    metrics.outOfRangeAttempts * 6 +
    metrics.cooldownErrors * 5 +
    metrics.illegalMoves * 5 +
    metrics.hazardHits * 4 +
    Math.min(20, metrics.wastedAp);
  const bonus = Math.min(10, metrics.dropsPicked * 4 + metrics.spellsCast);
  return Math.max(0, Math.min(100, Math.round(90 - penalty + bonus)));
}

/**
 * Analyse un replay_log complet pour un bot donné (`bot1` ou `bot2`).
 */
export function analyzeReplayLog(replayLog, { botId = 'bot1' } = {}) {
  const metrics = createEmptyMetrics();
  const keyMoments = [];
  const firstFailureByCode = {};

  if (!replayLog || !Array.isArray(replayLog.rounds)) {
    const { primaryAdvice, secondaryTips } = buildAdviceList(metrics);
    return {
      botId,
      score: 0,
      metrics,
      keyMoments,
      primaryAdvice,
      secondaryTips,
    };
  }

  metrics.roundsPlayed = replayLog.rounds.length;
  let lastTurnKey = null;

  for (const round of replayLog.rounds) {
    const roundNumber = round.roundNumber ?? 0;
    for (const envEvt of round.environmentEvents || []) {
      if (envEvt.type === 'ZONE_DAMAGE' && envEvt.botId === botId) {
        metrics.suddenDeathHits += 1;
        metrics.damageTaken += envEvt.damage || 0;
      }
    }

    const turns = Array.isArray(round.turns) ? round.turns : [];
    let lastSelfSnapInRound = null;
    for (const turn of turns) {
      const selfSnap = (turn.snapshot || []).find((s) => s.id === botId);
      if (turn.botId === botId) {
        metrics.actionsTotal += 1;
        const turnKey = `${roundNumber}:${turn.botId}`;
        if (turnKey !== lastTurnKey) {
          lastTurnKey = turnKey;
          metrics.turnsPlayed += 1;
        }

        if (turn.result?.success) {
          metrics.successfulActions += 1;
          if (turn.action?.type === 'CAST') {
            metrics.spellsCast += 1;
          }
          if (turn.action?.type === 'PASS' && selfSnap) {
            const leftAp = Number(selfSnap.ap || 0);
            const leftMp = Number(selfSnap.mp || 0);
            if (leftAp > 0 && !firstFailureByCode.WASTED_AP) {
              firstFailureByCode.WASTED_AP = {
                roundNumber,
                step: turn.step ?? null,
              };
            }
            metrics.wastedAp += leftAp;
            metrics.wastedMp += leftMp;
          }
        } else {
          metrics.failedActions += 1;
          const reason = turn.result?.reason || 'UNKNOWN';
          recordFailure(metrics, reason);
          if (!firstFailureByCode[reason]) {
            firstFailureByCode[reason] = {
              roundNumber,
              step: turn.step ?? null,
            };
          }
          if (keyMoments.length < 10) {
            keyMoments.push({
              roundNumber,
              step: turn.step ?? null,
              type: 'ACTION_FAILED',
              reason,
              summary: `Tour ${roundNumber} : action échouée (${reason}).`,
            });
          }
        }
        lastSelfSnapInRound = selfSnap || lastSelfSnapInRound;
      }

      for (const evt of turn.events || []) {
        if (evt.type === 'ATTACK_RESOLVED' || evt.type === 'SPELL_CAST') {
          const actor = evt.attackerId ?? evt.botId;
          if (actor === botId) {
            metrics.damageDealt += evt.damage || 0;
          } else if (evt.targetId === botId) {
            metrics.damageTaken += evt.damage || 0;
          }
        } else if (evt.type === 'DROP_PICKED' && evt.botId === botId) {
          metrics.dropsPicked += 1;
        } else if (
          evt.type === 'TILE_EFFECT_TRIGGERED' &&
          evt.tileType === 'HAZARD' &&
          evt.botId === botId
        ) {
          metrics.hazardHits += 1;
          metrics.damageTaken += evt.damage || 0;
          if (!firstFailureByCode.HAZARD) {
            firstFailureByCode.HAZARD = {
              roundNumber,
              step: turn.step ?? null,
            };
          }
          if (keyMoments.length < 10) {
            keyMoments.push({
              roundNumber,
              step: turn.step ?? null,
              type: 'HAZARD_DAMAGE',
              reason: 'HAZARD',
              summary: `Tour ${roundNumber} : dégâts subis sur case HAZARD.`,
            });
          }
        }
      }
    }

    if (
      lastSelfSnapInRound &&
      lastSelfSnapInRound.isAlive &&
      (lastSelfSnapInRound.ap || 0) > 0
    ) {
      metrics.wastedAp += lastSelfSnapInRound.ap;
    }
  }

  const { primaryAdvice, secondaryTips } = buildAdviceList(
    metrics,
    firstFailureByCode
  );
  return {
    botId,
    score: computeEfficiencyScore(metrics),
    metrics,
    keyMoments,
    primaryAdvice,
    secondaryTips,
  };
}

/**
 * Agrège l'analyse Game Review sur toutes les manches d'un match BO3.
 */
export function analyzeMatchRounds(rounds = [], { viewerSlot = 1 } = {}) {
  const botId = viewerSlot === 2 ? 'bot2' : 'bot1';
  const summaryMetrics = createEmptyMetrics();
  const roundReviews = [];
  const firstFailure = {};

  for (const round of Array.isArray(rounds) ? rounds : []) {
    const review = analyzeReplayLog(round?.replay_log, { botId });
    roundReviews.push({
      round_number: round?.round_number ?? roundReviews.length + 1,
      score: review.score,
      metrics: review.metrics,
      key_moments: review.keyMoments,
      primary_advice: review.primaryAdvice,
    });

    for (const [key, value] of Object.entries(review.metrics)) {
      if (key === 'failuresByReason') {
        for (const [reason, count] of Object.entries(value)) {
          summaryMetrics.failuresByReason[reason] =
            (summaryMetrics.failuresByReason[reason] || 0) + count;
        }
      } else {
        summaryMetrics[key] += value;
      }
    }
    for (const moment of review.keyMoments) {
      if (moment.reason && !firstFailure[moment.reason]) {
        firstFailure[moment.reason] = {
          roundNumber: moment.roundNumber,
          step: moment.step,
        };
      }
    }
  }

  const { primaryAdvice, secondaryTips } = buildAdviceList(
    summaryMetrics,
    firstFailure
  );
  return {
    summary: {
      botId,
      score: computeEfficiencyScore(summaryMetrics),
      metrics: summaryMetrics,
      secondaryTips,
    },
    primaryAdvice,
    rounds: roundReviews,
  };
}
