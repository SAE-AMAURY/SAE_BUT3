/**
 * Générateur de logs JSON structurés de match CodeArena.
 * Issue #31 / #158 : Exporter le déroulé complet + logs debug bornés.
 */
export const MAX_LOGS_PER_TURN = 5;
export const MAX_LOG_MESSAGE_LENGTH = 160;

export const ACTION_FAILURE_REASONS = Object.freeze([
  'INSUFFICIENT_AP',
  'INSUFFICIENT_MP',
  'SPELL_ON_COOLDOWN',
  'SPELL_NOT_IN_LOADOUT',
  'SKILL_NOT_ALLOWED_FOR_CLASS',
  'UNKNOWN_SPELL',
  'BELOW_MIN_RANGE',
  'OUT_OF_RANGE',
  'NOT_IN_LINE',
  'LINE_OF_SIGHT_BLOCKED',
  'INVALID_DIRECTION',
  'INVALID_TARGET',
  'CELL_OCCUPIED',
  'ILLEGAL_MOVE',
  'MAX_ACTIONS_REACHED',
  'BOT_RUNTIME_ERROR',
]);

export class MatchLogger {
  constructor({ matchId = null } = {}) {
    this.matchId = matchId || `match_${Date.now()}`;
    this.log = null;
    this.currentRound = null;
    this.stepCounter = 0;
  }

  startMatch({
    matchId,
    grid,
    bots = [],
    maxRounds = 50,
    suddenDeath = null,
    engineVersion = '1.0.0',
    mapSeed = null,
    template = null,
    symmetry = null,
    modifiers = null,
  }) {
    this.matchId = matchId || this.matchId;
    this.stepCounter = 0;

    const suddenDeathMeta =
      suddenDeath && suddenDeath.enabled !== false
        ? {
            startRound: suddenDeath.startRound,
            shrinkInterval: suddenDeath.shrinkInterval,
            damagePerRound: suddenDeath.damagePerRound,
            clearObstaclesOnStart: suddenDeath.clearObstaclesOnStart,
          }
        : null;

    this.log = {
      metadata: {
        engineVersion: engineVersion || '1.0.0',
        matchId: this.matchId,
        date: new Date().toISOString(),
        maxRounds,
        ...(mapSeed !== null && mapSeed !== undefined ? { mapSeed } : {}),
        ...(modifiers && Object.keys(modifiers).length > 0
          ? { modifiers: { ...modifiers } }
          : {}),
        suddenDeath: suddenDeathMeta,
        grid: {
          width: grid?.width ?? 10,
          height: grid?.height ?? 10,
          ...(template ? { template } : {}),
          ...(symmetry ? { symmetry } : {}),
          obstacles: grid?.obstacles
            ? grid.obstacles.map((o) => ({ ...o }))
            : [],
          ...(Array.isArray(grid?.tacticalTiles) &&
          grid.tacticalTiles.length > 0
            ? { tacticalTiles: grid.tacticalTiles.map((t) => ({ ...t })) }
            : {}),
          ...(Array.isArray(grid?.portals) && grid.portals.length > 0
            ? { portals: grid.portals.map((p) => ({ ...p })) }
            : {}),
        },
        bots: bots.map((b) => ({
          id: b.id,
          name: b.name,
          class: b.class,
          maxHp: b.maxHp,
          range: b.range,
          damage: b.damage,
          maxAp: b.maxAp,
          ...(b.maxMp !== undefined ? { maxMp: b.maxMp } : {}),
          ...(Array.isArray(b.loadout) ? { loadout: [...b.loadout] } : {}),
          initialPosition: b.position ? { ...b.position } : null,
          initialDirection: b.direction || 'EAST',
        })),
      },
      rounds: [],
      result: null,
    };

    return true;
  }

  startRound(roundNumber) {
    if (!this.log) {
      throw new Error('Le match doit être démarré avant de consigner un round');
    }

    let round = this.log.rounds.find((r) => r.roundNumber === roundNumber);
    if (!round) {
      const width = this.log.metadata.grid?.width ?? 10;
      const height = this.log.metadata.grid?.height ?? 10;
      round = {
        roundNumber,
        obstaclesActive: true,
        safeZone: {
          minX: 0,
          maxX: Math.max(0, width - 1),
          minY: 0,
          maxY: Math.max(0, height - 1),
        },
        environmentEvents: [],
        turns: [],
      };
      this.log.rounds.push(round);
    }
    this.currentRound = round;
    return round;
  }

  logRoundEnvironment(
    roundNumber,
    {
      safeZone,
      obstaclesActive,
      events = [],
      boardEntities = undefined,
      upcomingDrops = undefined,
      activeDrops = undefined,
      portalStates = undefined,
    } = {}
  ) {
    const round = this.startRound(roundNumber);
    if (typeof obstaclesActive === 'boolean') {
      round.obstaclesActive = obstaclesActive;
    }
    if (safeZone) {
      round.safeZone = { ...safeZone };
    }
    if (Array.isArray(boardEntities)) {
      round.boardEntities = boardEntities.map((e) => ({ ...e }));
    }
    if (Array.isArray(upcomingDrops)) {
      round.upcomingDrops = upcomingDrops.map((d) => ({ ...d }));
    }
    if (Array.isArray(activeDrops)) {
      round.activeDrops = activeDrops.map((d) => ({ ...d }));
    }
    if (Array.isArray(portalStates)) {
      round.portalStates = portalStates.map((p) => ({ ...p }));
    }
    if (Array.isArray(events) && events.length > 0) {
      round.environmentEvents.push(
        ...events.map((e) => ({
          ...e,
          ...(e.safeZone ? { safeZone: { ...e.safeZone } } : {}),
        }))
      );
    }
    return round;
  }

  logTurn({
    botId,
    action,
    result,
    events = [],
    botStates = [],
    logs = [],
    logTruncated = false,
  }) {
    if (!this.log) {
      throw new Error('Le match doit être démarré avant de consigner un tour');
    }

    if (!this.currentRound) {
      this.startRound(1);
    }

    this.stepCounter += 1;

    const boundedLogs = [];
    let truncated = Boolean(logTruncated);
    if (Array.isArray(logs)) {
      for (const raw of logs) {
        let msg = String(raw);
        if (msg.length > MAX_LOG_MESSAGE_LENGTH) {
          msg = msg.slice(0, MAX_LOG_MESSAGE_LENGTH);
          truncated = true;
        }
        if (boundedLogs.length >= MAX_LOGS_PER_TURN) {
          truncated = true;
          break;
        }
        boundedLogs.push(msg);
      }
    }

    const turnEntry = {
      step: this.stepCounter,
      botId,
      action: action ? { ...action } : {},
      result: result ? { ...result } : {},
      ...(boundedLogs.length > 0 ? { logs: boundedLogs } : {}),
      ...(truncated ? { logTruncated: true } : {}),
      events: events.map((e) => ({ ...e })),
      snapshot: botStates.map((b) => ({
        id: b.id,
        hp: b.hp,
        ap: b.ap,
        ...(b.mp !== undefined ? { mp: b.mp } : {}),
        ...(b.maxMp !== undefined ? { maxMp: b.maxMp } : {}),
        ...(b.maxAp !== undefined ? { maxAp: b.maxAp } : {}),
        position: b.position ? { ...b.position } : null,
        direction: b.direction || 'EAST',
        isAlive: b.isAlive !== false && (b.hp === undefined || b.hp > 0),
        shieldActive: Boolean(b.shieldActive),
        ...(Array.isArray(b.statuses)
          ? { statuses: b.statuses.map((s) => ({ ...s })) }
          : {}),
        ...(b.cooldowns && typeof b.cooldowns === 'object'
          ? { cooldowns: { ...b.cooldowns } }
          : {}),
      })),
    };

    this.currentRound.turns.push(turnEntry);
    return turnEntry;
  }

  endMatch({ winnerId = null, reason = 'UNKNOWN', finalBots = [] } = {}) {
    if (!this.log) {
      throw new Error('Le match doit être démarré avant d être clôturé');
    }

    this.log.result = {
      winnerId,
      reason,
      totalRounds: this.log.rounds.length,
      finalBots: finalBots.map((b) => ({
        id: b.id,
        hp: b.hp,
        isAlive: b.isAlive !== false && (b.hp === undefined || b.hp > 0),
        position: b.position ? { ...b.position } : null,
      })),
    };

    return this.log.result;
  }

  toJSON() {
    return this.log ? JSON.parse(JSON.stringify(this.log)) : null;
  }

  toString(pretty = false) {
    return this.log ? JSON.stringify(this.log, null, pretty ? 2 : 0) : '';
  }
}
