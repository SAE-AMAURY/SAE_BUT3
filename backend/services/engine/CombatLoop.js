import {
  computeSafeZone,
  isWithinSafeZone,
  normalizeSuddenDeathConfig,
} from './suddenDeath.js';

/**
 * Boucle de combat tour par tour du jeu CodeArena.
 * Issue #30 : Points d'action, calcul des dégâts et points de vie.
 */
export const DEFAULT_CLASSES = {
  Guerrier: { name: 'Guerrier', baseHealth: 100, baseRange: 1, baseDamage: 25 },
  Tank: { name: 'Tank', baseHealth: 160, baseRange: 1, baseDamage: 15 },
  Sniper: { name: 'Sniper', baseHealth: 70, baseRange: 4, baseDamage: 35 },
};

export const ACTION_COSTS = {
  MOVE: 1,
  ATTACK: 2,
  PASS: 0,
  CHARGE: 3,
  SHIELD: 2,
  SNIPE: 3,
};

export const CLASS_SKILLS = Object.freeze({
  CHARGE: 'Guerrier',
  SHIELD: 'Tank',
  SNIPE: 'Sniper',
});

const DIRECTION_DELTAS = {
  UP: { x: 0, y: -1 },
  DOWN: { x: 0, y: 1 },
  LEFT: { x: -1, y: 0 },
  RIGHT: { x: 1, y: 0 },
  NORTH: { x: 0, y: -1 },
  SOUTH: { x: 0, y: 1 },
  WEST: { x: -1, y: 0 },
  EAST: { x: 1, y: 0 },
};

export class CombatLoop {
  constructor({
    grid,
    bot1,
    bot2,
    maxRounds = 50,
    maxAp = 3,
    suddenDeath = undefined,
  } = {}) {
    this.grid = grid;
    this.bot1 = bot1;
    this.bot2 = bot2;
    this.maxRounds = maxRounds;
    this.maxAp = maxAp;
    this.suddenDeath = normalizeSuddenDeathConfig(suddenDeath);
    this.roundNumber = 1;
    this.status = 'READY'; // 'READY' | 'IN_PROGRESS' | 'FINISHED'
    this.activeBot = null;
    this.winner = null;
    this.finishReason = null;
    this.obstaclesActive = true;
    this.safeZone = {
      minX: 0,
      maxX: Math.max(0, (grid?.width ?? 10) - 1),
      minY: 0,
      maxY: Math.max(0, (grid?.height ?? 10) - 1),
    };
    this._lastEnvironmentRound = 0;
  }

  initCombat() {
    this._setupBotStats(this.bot1);
    this._setupBotStats(this.bot2);

    this.grid.setInitialPositions(this.bot1, this.bot2);

    this.roundNumber = 1;
    this.status = 'IN_PROGRESS';
    this.activeBot = this.bot1;
    this.winner = null;
    this.finishReason = null;
    this.obstaclesActive = true;
    this.safeZone = {
      minX: 0,
      maxX: Math.max(0, this.grid.width - 1),
      minY: 0,
      maxY: Math.max(0, this.grid.height - 1),
    };
    this._lastEnvironmentRound = 0;
    return true;
  }

  applyRoundEnvironment() {
    if (
      this.status !== 'IN_PROGRESS' ||
      this._lastEnvironmentRound === this.roundNumber
    ) {
      return {
        roundNumber: this.roundNumber,
        suddenDeathActive:
          this.suddenDeath.enabled &&
          this.roundNumber >= this.suddenDeath.startRound,
        obstaclesActive: this.obstaclesActive,
        safeZone: { ...this.safeZone },
        events: [],
      };
    }

    this._lastEnvironmentRound = this.roundNumber;

    if (
      !this.suddenDeath.enabled ||
      this.roundNumber < this.suddenDeath.startRound
    ) {
      return {
        roundNumber: this.roundNumber,
        suddenDeathActive: false,
        obstaclesActive: this.obstaclesActive,
        safeZone: { ...this.safeZone },
        events: [],
      };
    }

    const events = [];

    if (this.roundNumber === this.suddenDeath.startRound) {
      events.push({
        type: 'SUDDEN_DEATH_ACTIVATED',
        round: this.roundNumber,
      });

      if (this.suddenDeath.clearObstaclesOnStart) {
        const removedCount = this.grid.clearObstacles();
        this.obstaclesActive = false;
        events.push({
          type: 'OBSTACLES_CLEARED',
          removedCount,
        });
      }
    }

    const nextZone = computeSafeZone(
      this.grid.width,
      this.grid.height,
      this.roundNumber,
      this.suddenDeath
    );

    if (
      nextZone.minX !== this.safeZone.minX ||
      nextZone.maxX !== this.safeZone.maxX ||
      nextZone.minY !== this.safeZone.minY ||
      nextZone.maxY !== this.safeZone.maxY
    ) {
      this.safeZone = nextZone;
      events.push({
        type: 'ZONE_SHRUNK',
        safeZone: { ...nextZone },
      });
    }

    for (const bot of [this.bot1, this.bot2]) {
      if (!bot || !bot.isAlive) continue;
      if (!isWithinSafeZone(bot.position, this.safeZone)) {
        const damage = this.suddenDeath.damagePerRound;
        bot.hp = Math.max(0, bot.hp - damage);
        events.push({
          type: 'ZONE_DAMAGE',
          botId: bot.id,
          damage,
          remainingHp: bot.hp,
        });
        if (bot.hp === 0) {
          bot.isAlive = false;
          events.push({
            type: 'BOT_ELIMINATED',
            botId: bot.id,
            eliminatedBy: null,
            reason: 'SUDDEN_DEATH',
          });
        }
      }
    }

    this.checkWinConditions();

    return {
      roundNumber: this.roundNumber,
      suddenDeathActive: true,
      obstaclesActive: this.obstaclesActive,
      safeZone: { ...this.safeZone },
      events,
    };
  }

  _setupBotStats(bot) {
    const classData = DEFAULT_CLASSES[bot.class] || {
      name: bot.class || 'Custom',
      baseHealth: 100,
      baseRange: 1,
      baseDamage: 20,
    };

    bot.maxHp = bot.maxHp ?? classData.baseHealth;
    bot.hp = bot.hp ?? bot.maxHp;
    bot.range = bot.range ?? classData.baseRange;
    bot.damage = bot.damage ?? classData.baseDamage;
    bot.maxAp = bot.maxAp ?? this.maxAp;
    bot.ap = bot.maxAp;
    bot.isAlive = bot.hp > 0;
    bot.shieldActive = false;
  }

  _applyDamage(target, rawDamage) {
    let shieldAbsorbed = 0;
    let damage = rawDamage;
    if (target.shieldActive) {
      damage = Math.floor(rawDamage / 2);
      shieldAbsorbed = rawDamage - damage;
      target.shieldActive = false;
    }
    target.hp = Math.max(0, target.hp - damage);
    if (target.hp === 0) {
      target.isAlive = false;
    }
    return { damage, shieldAbsorbed };
  }

  getActiveBot() {
    return this.activeBot;
  }

  getOpponent(botId) {
    if (botId === this.bot1?.id) return this.bot2;
    if (botId === this.bot2?.id) return this.bot1;
    return null;
  }

  isGameOver() {
    return this.status === 'FINISHED';
  }

  checkWinConditions() {
    if (!this.bot1.isAlive && !this.bot2.isAlive) {
      this.status = 'FINISHED';
      this.winner = null;
      this.finishReason = 'DOUBLE_KO';
      return true;
    }

    if (!this.bot2.isAlive) {
      this.status = 'FINISHED';
      this.winner = this.bot1;
      this.finishReason = 'ELIMINATION';
      return true;
    }

    if (!this.bot1.isAlive) {
      this.status = 'FINISHED';
      this.winner = this.bot2;
      this.finishReason = 'ELIMINATION';
      return true;
    }

    if (this.roundNumber > this.maxRounds) {
      this.status = 'FINISHED';
      this.finishReason = 'MAX_ROUNDS_REACHED';
      if (this.bot1.hp > this.bot2.hp) {
        this.winner = this.bot1;
      } else if (this.bot2.hp > this.bot1.hp) {
        this.winner = this.bot2;
      } else {
        this.winner = null;
      }
      return true;
    }

    return false;
  }

  nextTurn() {
    if (this.isGameOver()) return false;

    if (this.activeBot.id === this.bot1.id) {
      this.activeBot = this.bot2;
    } else {
      // Fin du round pour les deux bots
      this.roundNumber += 1;
      if (this.roundNumber > this.maxRounds) {
        this.checkWinConditions();
        return false;
      }
      // Réinitialisation des PA
      this.bot1.ap = this.bot1.maxAp;
      this.bot2.ap = this.bot2.maxAp;
      this.activeBot = this.bot1;
    }

    this.activeBot.shieldActive = false;
    return true;
  }

  executeAction(botId, action) {
    if (this.status !== 'IN_PROGRESS') {
      return { success: false, reason: 'GAME_NOT_IN_PROGRESS' };
    }

    if (this.activeBot?.id !== botId) {
      return { success: false, reason: 'NOT_YOUR_TURN' };
    }

    const bot = this.activeBot;
    if (!bot.isAlive) {
      return { success: false, reason: 'BOT_DEAD' };
    }

    const actionType = action?.type?.toUpperCase();
    const cost = ACTION_COSTS[actionType];

    if (cost === undefined) {
      return { success: false, reason: 'INVALID_ACTION_TYPE' };
    }

    const requiredClass = CLASS_SKILLS[actionType];
    if (requiredClass && bot.class !== requiredClass) {
      return { success: false, reason: 'SKILL_NOT_ALLOWED_FOR_CLASS' };
    }

    if (actionType === 'PASS') {
      bot.ap = 0;
      this.nextTurn();
      return { success: true, action: 'PASS' };
    }

    if (bot.ap < cost) {
      return { success: false, reason: 'INSUFFICIENT_AP' };
    }

    if (actionType === 'MOVE') {
      let targetPos = action.target;
      if (!targetPos && action.direction) {
        const dir = action.direction.toUpperCase();
        const delta = DIRECTION_DELTAS[dir];
        if (!delta) return { success: false, reason: 'INVALID_DIRECTION' };
        targetPos = {
          x: bot.position.x + delta.x,
          y: bot.position.y + delta.y,
        };
      }

      if (!targetPos) {
        return { success: false, reason: 'MISSING_TARGET_OR_DIRECTION' };
      }

      const moved = this.grid.moveBot(bot.id, targetPos);
      if (!moved) {
        return { success: false, reason: 'ILLEGAL_MOVE' };
      }

      bot.ap -= cost;
      if (action.direction) bot.direction = action.direction;

      if (bot.ap === 0) {
        this.nextTurn();
      }

      return {
        success: true,
        action: 'MOVE',
        position: { ...bot.position },
        apRemaining: bot.ap,
      };
    }

    if (actionType === 'ATTACK') {
      const opponent = this.getOpponent(bot.id);
      if (!opponent || !opponent.isAlive) {
        return { success: false, reason: 'NO_TARGET' };
      }

      if (action.targetId && action.targetId !== opponent.id) {
        return { success: false, reason: 'INVALID_TARGET_ID' };
      }

      const dist = this.grid.getDistance(bot.position, opponent.position);
      if (dist > bot.range) {
        return {
          success: false,
          reason: 'OUT_OF_RANGE',
          distance: dist,
          range: bot.range,
        };
      }

      if (
        typeof this.grid.hasLineOfSight === 'function' &&
        !this.grid.hasLineOfSight(bot.position, opponent.position)
      ) {
        return {
          success: false,
          reason: 'LINE_OF_SIGHT_BLOCKED',
        };
      }

      bot.ap -= cost;
      const { damage, shieldAbsorbed } = this._applyDamage(
        opponent,
        bot.damage
      );

      const gameOver = this.checkWinConditions();

      if (!gameOver && bot.ap === 0) {
        this.nextTurn();
      }

      return {
        success: true,
        action: 'ATTACK',
        targetId: opponent.id,
        damage,
        shieldAbsorbed,
        targetHp: opponent.hp,
        apRemaining: bot.ap,
        elimination: !opponent.isAlive,
      };
    }

    if (actionType === 'SHIELD') {
      bot.ap -= cost;
      bot.shieldActive = true;

      if (bot.ap === 0) {
        this.nextTurn();
      }

      return {
        success: true,
        action: 'SHIELD',
        shieldActive: true,
        apRemaining: bot.ap,
      };
    }

    if (actionType === 'CHARGE') {
      const dir =
        typeof action.direction === 'string'
          ? action.direction.toUpperCase()
          : '';
      const delta = DIRECTION_DELTAS[dir];
      if (!delta) {
        return { success: false, reason: 'INVALID_DIRECTION' };
      }

      let stepsMoved = 0;
      for (let step = 0; step < 2; step += 1) {
        const nextPos = {
          x: bot.position.x + delta.x,
          y: bot.position.y + delta.y,
        };
        if (!this.grid.moveBot(bot.id, nextPos)) {
          break;
        }
        stepsMoved += 1;
      }

      const opponent = this.getOpponent(bot.id);
      const canHit =
        opponent &&
        opponent.isAlive &&
        this.grid.getDistance(bot.position, opponent.position) === 1 &&
        (typeof this.grid.hasLineOfSight !== 'function' ||
          this.grid.hasLineOfSight(bot.position, opponent.position));

      if (stepsMoved === 0 && !canHit) {
        return { success: false, reason: 'ILLEGAL_MOVE' };
      }

      bot.direction = dir;
      bot.ap -= cost;

      let damage = 0;
      let shieldAbsorbed = 0;
      if (canHit) {
        const rawDamage = Math.floor((bot.damage * 7) / 5);
        const applied = this._applyDamage(opponent, rawDamage);
        damage = applied.damage;
        shieldAbsorbed = applied.shieldAbsorbed;
      }

      const gameOver = this.checkWinConditions();
      if (!gameOver && bot.ap === 0) {
        this.nextTurn();
      }

      return {
        success: true,
        action: 'CHARGE',
        stepsMoved,
        position: { ...bot.position },
        targetId: canHit ? opponent.id : null,
        damage,
        shieldAbsorbed,
        targetHp: canHit ? opponent.hp : null,
        apRemaining: bot.ap,
        elimination: canHit ? !opponent.isAlive : false,
      };
    }

    if (actionType === 'SNIPE') {
      const opponent = this.getOpponent(bot.id);
      if (!opponent || !opponent.isAlive) {
        return { success: false, reason: 'NO_TARGET' };
      }

      if (action.targetId && action.targetId !== opponent.id) {
        return { success: false, reason: 'INVALID_TARGET_ID' };
      }

      const effectiveRange = bot.range + 2;
      const dist = this.grid.getDistance(bot.position, opponent.position);
      if (dist > effectiveRange) {
        return {
          success: false,
          reason: 'OUT_OF_RANGE',
          distance: dist,
          range: effectiveRange,
        };
      }

      if (
        typeof this.grid.hasLineOfSight === 'function' &&
        !this.grid.hasLineOfSight(bot.position, opponent.position)
      ) {
        return {
          success: false,
          reason: 'LINE_OF_SIGHT_BLOCKED',
        };
      }

      bot.ap -= cost;
      const rawDamage = Math.floor((bot.damage * 3) / 2);
      const { damage, shieldAbsorbed } = this._applyDamage(opponent, rawDamage);

      const gameOver = this.checkWinConditions();
      if (!gameOver && bot.ap === 0) {
        this.nextTurn();
      }

      return {
        success: true,
        action: 'SNIPE',
        targetId: opponent.id,
        damage,
        shieldAbsorbed,
        targetHp: opponent.hp,
        apRemaining: bot.ap,
        elimination: !opponent.isAlive,
      };
    }

    return { success: false, reason: 'UNKNOWN_ACTION' };
  }
}
