import { Grid } from './Grid.js';
import {
  CombatLoop,
  DEFAULT_CLASSES,
  DEFAULT_CLASSES_V2,
  DEFAULT_ENGINE_VERSION,
  ENGINE_VERSION_V2,
  MAX_ACTIONS_PER_TURN,
  DROP_FIRST_ROUND,
  DROP_SPAWN_INTERVAL,
  DROP_TELEGRAPH_ROUNDS,
  DROP_HEAL_AMOUNT,
  DROP_TYPES,
  ACTION_COSTS,
  CLASS_SKILLS,
  isV2Engine,
} from './CombatLoop.js';
import {
  REFERENCE_BOT_STRATEGIES,
  DEFAULT_BALANCE_STRATEGIES,
  createReferenceBotDecisionFn,
  runBalanceSimulation as runBalanceSimulationCore,
  formatBalanceReport,
} from './balanceSimulator.js';
import {
  MatchLogger,
  MAX_LOGS_PER_TURN,
  MAX_LOG_MESSAGE_LENGTH,
  ACTION_FAILURE_REASONS,
} from './MatchLogger.js';
import { getLineOfSightTrace, hasLineOfSight } from './lineOfSight.js';
import { hashSeed, createSeededRng, nextInt } from './prng.js';
import {
  DEFAULT_MAP_DIMENSIONS,
  V2_MAP_LIMITS,
  V2_MAP_TEMPLATES,
  MAP_PRESETS,
  getDefaultSpawns,
  getV2DefaultSpawns,
  getSymmetricPoint,
  hasValidPath,
  isSymmetricMap,
  validateTacticalMap,
  generateSymmetricMap,
  generateV2Map,
} from './mapGenerator.js';
import {
  ARCHETYPES_V2,
  SPELLS_BY_ID,
  COLLISION_DAMAGE_PER_CELL,
  HAZARD_END_OF_TURN_DAMAGE,
  MIN_LOADOUT_SIZE,
  MAX_LOADOUT_SIZE,
  getSpellById,
  getClassSpells,
  getDefaultLoadout,
  validateLoadout,
} from './spells.js';
import {
  DEFAULT_SUDDEN_DEATH_CONFIG,
  normalizeSuddenDeathConfig,
  computeSafeZone,
  isWithinSafeZone,
} from './suddenDeath.js';

export {
  Grid,
  CombatLoop,
  MatchLogger,
  MAX_LOGS_PER_TURN,
  MAX_LOG_MESSAGE_LENGTH,
  ACTION_FAILURE_REASONS,
  DEFAULT_CLASSES,
  DEFAULT_CLASSES_V2,
  DEFAULT_ENGINE_VERSION,
  ENGINE_VERSION_V2,
  MAX_ACTIONS_PER_TURN,
  DROP_FIRST_ROUND,
  DROP_SPAWN_INTERVAL,
  DROP_TELEGRAPH_ROUNDS,
  DROP_HEAL_AMOUNT,
  DROP_TYPES,
  ACTION_COSTS,
  CLASS_SKILLS,
  isV2Engine,
  REFERENCE_BOT_STRATEGIES,
  DEFAULT_BALANCE_STRATEGIES,
  createReferenceBotDecisionFn,
  formatBalanceReport,
  getLineOfSightTrace,
  hasLineOfSight,
  hashSeed,
  createSeededRng,
  nextInt,
  DEFAULT_MAP_DIMENSIONS,
  V2_MAP_LIMITS,
  V2_MAP_TEMPLATES,
  MAP_PRESETS,
  getDefaultSpawns,
  getV2DefaultSpawns,
  getSymmetricPoint,
  hasValidPath,
  isSymmetricMap,
  validateTacticalMap,
  generateSymmetricMap,
  generateV2Map,
  DEFAULT_SUDDEN_DEATH_CONFIG,
  normalizeSuddenDeathConfig,
  computeSafeZone,
  isWithinSafeZone,
  ARCHETYPES_V2,
  SPELLS_BY_ID,
  COLLISION_DAMAGE_PER_CELL,
  HAZARD_END_OF_TURN_DAMAGE,
  MIN_LOADOUT_SIZE,
  MAX_LOADOUT_SIZE,
  getSpellById,
  getClassSpells,
  getDefaultLoadout,
  validateLoadout,
};

/**
 * Façade de simulation d'une partie complète entre deux bots.
 * Intègre Grid, CombatLoop et MatchLogger pour produire le replay JSON.
 *
 * @param {Object} params
 * @param {Object} params.bot1 - Données bot 1 ({ id, name, class, ... })
 * @param {Object} params.bot2 - Données bot 2 ({ id, name, class, ... })
 * @param {Object} [params.gridOptions] - Dimensions et obstacles ({ width, height, obstacles })
 * @param {string} [params.matchId] - Identifiant unique du match
 * @param {number} [params.maxRounds=50] - Nombre maximal de rounds
 * @param {Function} [params.decisionFn1] - Fonction de décision pour bot 1 : (state) => action
 * @param {Function} [params.decisionFn2] - Fonction de décision pour bot 2 : (state) => action
 * @returns {{ log: Object, winner: Object|null, finishReason: string }}
 */
export function simulateMatch({
  bot1,
  bot2,
  gridOptions = { width: 10, height: 6 },
  matchId = null,
  maxRounds = 50,
  engineVersion = DEFAULT_ENGINE_VERSION,
  mapSeed = null,
  suddenDeath = undefined,
  modifiers = null,
  decisionFn1 = null,
  decisionFn2 = null,
} = {}) {
  const isV2 = isV2Engine(engineVersion);
  const resolvedSuddenDeath =
    suddenDeath === undefined && isV2 ? { startRound: 20 } : suddenDeath;
  const suddenDeathConfig = normalizeSuddenDeathConfig(resolvedSuddenDeath);

  let effectiveGridOptions = gridOptions || {
    width: isV2 ? V2_MAP_LIMITS.defaultWidth : 10,
    height: isV2 ? V2_MAP_LIMITS.defaultHeight : 6,
  };
  if (
    isV2 &&
    !Array.isArray(effectiveGridOptions.obstacles) &&
    (effectiveGridOptions.template ||
      mapSeed !== null ||
      effectiveGridOptions.mapSeed !== undefined)
  ) {
    effectiveGridOptions = generateV2Map({
      width: effectiveGridOptions.width ?? V2_MAP_LIMITS.defaultWidth,
      height: effectiveGridOptions.height ?? V2_MAP_LIMITS.defaultHeight,
      template: effectiveGridOptions.template ?? 'central_pillars',
      mapSeed: effectiveGridOptions.mapSeed ?? mapSeed ?? 1,
    });
  }

  const resolvedMapSeed = effectiveGridOptions.mapSeed ?? mapSeed;
  const grid = new Grid(effectiveGridOptions);
  const combat = new CombatLoop({
    grid,
    bot1,
    bot2,
    maxRounds,
    engineVersion,
    suddenDeath: suddenDeathConfig,
    mapSeed: resolvedMapSeed,
    modifiers,
  });
  combat.initCombat();

  const logger = new MatchLogger({ matchId });
  logger.startMatch({
    matchId,
    grid,
    bots: [bot1, bot2],
    maxRounds,
    suddenDeath: combat.suddenDeath,
    engineVersion,
    mapSeed: resolvedMapSeed,
    template: effectiveGridOptions.template ?? null,
    symmetry: effectiveGridOptions.symmetry ?? null,
    modifiers,
  });

  const getBotStates = () => [
    {
      id: bot1.id,
      hp: bot1.hp,
      ap: bot1.ap,
      ...(isV2
        ? {
            maxAp: bot1.maxAp,
            mp: bot1.mp,
            maxMp: bot1.maxMp,
            statuses: (bot1.statuses || []).map((s) => ({ ...s })),
            cooldowns: { ...(bot1.cooldowns || {}) },
          }
        : {}),
      position: { ...bot1.position },
      direction: bot1.direction,
      isAlive: bot1.isAlive,
      shieldActive: Boolean(bot1.shieldActive),
    },
    {
      id: bot2.id,
      hp: bot2.hp,
      ap: bot2.ap,
      ...(isV2
        ? {
            maxAp: bot2.maxAp,
            mp: bot2.mp,
            maxMp: bot2.maxMp,
            statuses: (bot2.statuses || []).map((s) => ({ ...s })),
            cooldowns: { ...(bot2.cooldowns || {}) },
          }
        : {}),
      position: { ...bot2.position },
      direction: bot2.direction,
      isAlive: bot2.isAlive,
      shieldActive: Boolean(bot2.shieldActive),
    },
  ];

  let lastLoggedEnvRound = 0;
  let lastTurnKey = '';
  let actionsInCurrentTurn = 0;

  while (!combat.isGameOver() && combat.roundNumber <= maxRounds) {
    const roundNumber = combat.roundNumber;
    logger.startRound(roundNumber);

    if (roundNumber !== lastLoggedEnvRound) {
      lastLoggedEnvRound = roundNumber;
      const envResult = combat.applyRoundEnvironment();
      logger.logRoundEnvironment(roundNumber, {
        ...envResult,
        ...(isV2 ? { boardEntities: grid.boardEntities } : {}),
      });
      if (combat.isGameOver()) {
        break;
      }
    }

    const activeBot = combat.getActiveBot();
    const turnKey = `${roundNumber}:${activeBot.id}`;
    if (turnKey !== lastTurnKey) {
      lastTurnKey = turnKey;
      actionsInCurrentTurn = 0;
    }

    const isBot1 = activeBot.id === bot1.id;
    const decisionFn = isBot1 ? decisionFn1 : decisionFn2;

    if (isV2 && actionsInCurrentTurn >= MAX_ACTIONS_PER_TURN) {
      activeBot.ap = 0;
      activeBot.mp = 0;
      combat.nextTurn();
      logger.logTurn({
        botId: activeBot.id,
        action: { type: 'PASS' },
        result: { success: false, reason: 'MAX_ACTIONS_REACHED' },
        events: [{ type: 'TURN_PASSED', botId: activeBot.id }],
        botStates: getBotStates(),
      });
      continue;
    }

    actionsInCurrentTurn += 1;

    let action = { type: 'PASS' };
    const turnLogs = [];
    let turnLogTruncated = false;
    const logFn = (...args) => {
      let msg = args.map((a) => String(a)).join(' ');
      if (msg.length > MAX_LOG_MESSAGE_LENGTH) {
        msg = msg.slice(0, MAX_LOG_MESSAGE_LENGTH);
        turnLogTruncated = true;
      }
      if (turnLogs.length >= MAX_LOGS_PER_TURN) {
        turnLogTruncated = true;
        return;
      }
      turnLogs.push(msg);
    };

    if (typeof decisionFn === 'function') {
      try {
        action = decisionFn({
          self: { ...activeBot },
          opponent: { ...combat.getOpponent(activeBot.id) },
          grid: grid.getSnapshot(),
          roundNumber,
          safeZone: { ...combat.safeZone },
          suddenDeathActive:
            combat.suddenDeath.enabled &&
            roundNumber >= combat.suddenDeath.startRound,
          log: logFn,
          ...(isV2
            ? {
                activeDrops: combat.activeDrops.map((d) => ({ ...d })),
                upcomingDrops: combat.upcomingDrops.map((d) => ({ ...d })),
              }
            : {}),
        }) || { type: 'PASS' };
      } catch {
        action = { type: 'PASS' };
      }
    }

    const previousPos = activeBot.position ? { ...activeBot.position } : null;
    const opponent = combat.getOpponent(activeBot.id);
    const actionType =
      typeof action?.type === 'string' ? action.type.toUpperCase() : 'PASS';

    const result = combat.executeAction(activeBot.id, action);
    const events = [];

    if (result.success) {
      if (result.action === 'CAST' && Array.isArray(result.events)) {
        events.push(...result.events);
      } else if (actionType === 'MOVE') {
        events.push({
          type: 'BOT_MOVED',
          botId: activeBot.id,
          from: previousPos,
          to: { ...activeBot.position },
          direction: activeBot.direction,
        });
        if (Array.isArray(result.events)) {
          events.push(...result.events);
        }
      } else if (actionType === 'ATTACK') {
        events.push({
          type: 'ATTACK_RESOLVED',
          attackerId: activeBot.id,
          targetId: result.targetId ?? opponent?.id,
          damage: result.damage,
          shieldAbsorbed: result.shieldAbsorbed ?? 0,
          remainingHp: result.targetHp ?? opponent?.hp,
        });
        if (Array.isArray(result.events)) {
          events.push(...result.events);
        }
        if (result.elimination) {
          events.push({
            type: 'BOT_ELIMINATED',
            botId: opponent?.id,
            eliminatedBy: activeBot.id,
          });
        }
      } else if (actionType === 'CHARGE') {
        if (result.stepsMoved > 0) {
          events.push({
            type: 'BOT_MOVED',
            botId: activeBot.id,
            from: previousPos,
            to: { ...activeBot.position },
            direction: activeBot.direction,
          });
        }
        events.push({
          type: 'SKILL_USED',
          skill: 'charge',
          botId: activeBot.id,
          targetId: result.targetId ?? null,
          damage: result.damage ?? 0,
          shieldAbsorbed: result.shieldAbsorbed ?? 0,
        });
        if (result.elimination) {
          events.push({
            type: 'BOT_ELIMINATED',
            botId: opponent?.id,
            eliminatedBy: activeBot.id,
          });
        }
      } else if (actionType === 'SHIELD') {
        events.push({
          type: 'SKILL_USED',
          skill: 'shield',
          botId: activeBot.id,
          targetId: null,
          damage: 0,
          shieldAbsorbed: 0,
        });
      } else if (actionType === 'SNIPE') {
        events.push({
          type: 'SKILL_USED',
          skill: 'snipe',
          botId: activeBot.id,
          targetId: opponent?.id ?? null,
          damage: result.damage,
          shieldAbsorbed: result.shieldAbsorbed ?? 0,
        });
        if (result.elimination) {
          events.push({
            type: 'BOT_ELIMINATED',
            botId: opponent?.id,
            eliminatedBy: activeBot.id,
          });
        }
      } else if (actionType === 'PASS') {
        events.push({
          type: 'TURN_PASSED',
          botId: activeBot.id,
        });
      }
    } else {
      if (
        (actionType === 'ATTACK' || actionType === 'SNIPE') &&
        result.reason === 'LINE_OF_SIGHT_BLOCKED'
      ) {
        events.push({
          type: 'ATTACK_BLOCKED',
          attackerId: activeBot.id,
          targetId: opponent?.id,
          reason: 'LINE_OF_SIGHT_BLOCKED',
        });
      }
      if (!combat.isGameOver()) {
        activeBot.ap = 0;
        if (isV2) {
          activeBot.mp = 0;
        }
        combat.nextTurn();
      }
    }

    if (isV2) {
      const transitionEvents = combat.consumeTransitionEvents();
      if (transitionEvents.length > 0) {
        events.push(...transitionEvents);
      }
    }

    logger.logTurn({
      botId: activeBot.id,
      action,
      result,
      events,
      botStates: getBotStates(),
      logs: turnLogs,
      logTruncated: turnLogTruncated,
    });
  }

  logger.endMatch({
    winnerId: combat.winner ? combat.winner.id : null,
    reason:
      combat.finishReason ||
      (combat.winner ? 'ELIMINATION' : 'MAX_ROUNDS_REACHED'),
    finalBots: getBotStates(),
  });

  return {
    log: logger.toJSON(),
    winner: combat.winner,
    finishReason: combat.finishReason,
  };
}

/**
 * Lance une simulation d'équilibrage v2.0 (défaut 500 matchs) via simulateMatch.
 */
export function runBalanceSimulation(options = {}) {
  return runBalanceSimulationCore({
    simulateMatchFn: simulateMatch,
    ...options,
  });
}
