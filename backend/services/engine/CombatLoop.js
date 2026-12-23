import {
  computeSafeZone,
  isWithinSafeZone,
  normalizeSuddenDeathConfig,
} from './suddenDeath.js';
import {
  ARCHETYPES_V2,
  COLLISION_DAMAGE_PER_CELL,
  HAZARD_END_OF_TURN_DAMAGE,
  MAX_POISON_STACKS,
  getClassSpells,
  getSpellById,
} from './spells.js';
import { createSeededRng, hashSeed } from './prng.js';

/**
 * Boucle de combat tour par tour du jeu CodeArena.
 * Issue #30 / #146 / #147 / #148 / #151 : PA/PM, sorts, drops et portails.
 */
export const DEFAULT_ENGINE_VERSION = '1.0.0';
export const ENGINE_VERSION_V2 = '2.0.0';
export const MAX_ACTIONS_PER_TURN = 12;
export const DROP_FIRST_ROUND = 3;
export const DROP_SPAWN_INTERVAL = 4;
export const DROP_TELEGRAPH_ROUNDS = 2;
export const DROP_HEAL_AMOUNT = 25;
export const DROP_TYPES = Object.freeze([
  'HEAL_ORB',
  'ENERGY_BOOST',
  'POWER_CELL',
  'SHIELD_ORB',
]);

export function isV2Engine(engineVersion = DEFAULT_ENGINE_VERSION) {
  return (
    typeof engineVersion === 'string' && engineVersion.trim().startsWith('2.')
  );
}

export const DEFAULT_CLASSES = {
  Guerrier: { name: 'Guerrier', baseHealth: 100, baseRange: 1, baseDamage: 25 },
  Tank: { name: 'Tank', baseHealth: 160, baseRange: 1, baseDamage: 15 },
  Sniper: { name: 'Sniper', baseHealth: 70, baseRange: 4, baseDamage: 35 },
};

export const DEFAULT_CLASSES_V2 = Object.freeze({
  Guerrier: {
    name: ARCHETYPES_V2.Guerrier.name,
    baseHealth: ARCHETYPES_V2.Guerrier.baseHealth,
    baseRange: ARCHETYPES_V2.Guerrier.baseRange,
    baseDamage: ARCHETYPES_V2.Guerrier.baseDamage,
    baseAp: ARCHETYPES_V2.Guerrier.baseAp,
    baseMp: ARCHETYPES_V2.Guerrier.baseMp,
  },
  Tank: {
    name: ARCHETYPES_V2.Tank.name,
    baseHealth: ARCHETYPES_V2.Tank.baseHealth,
    baseRange: ARCHETYPES_V2.Tank.baseRange,
    baseDamage: ARCHETYPES_V2.Tank.baseDamage,
    baseAp: ARCHETYPES_V2.Tank.baseAp,
    baseMp: ARCHETYPES_V2.Tank.baseMp,
  },
  Sniper: {
    name: ARCHETYPES_V2.Sniper.name,
    baseHealth: ARCHETYPES_V2.Sniper.baseHealth,
    baseRange: ARCHETYPES_V2.Sniper.baseRange,
    baseDamage: ARCHETYPES_V2.Sniper.baseDamage,
    baseAp: ARCHETYPES_V2.Sniper.baseAp,
    baseMp: ARCHETYPES_V2.Sniper.baseMp,
  },
  Technomancien: {
    name: ARCHETYPES_V2.Technomancien.name,
    baseHealth: ARCHETYPES_V2.Technomancien.baseHealth,
    baseRange: ARCHETYPES_V2.Technomancien.baseRange,
    baseDamage: ARCHETYPES_V2.Technomancien.baseDamage,
    baseAp: ARCHETYPES_V2.Technomancien.baseAp,
    baseMp: ARCHETYPES_V2.Technomancien.baseMp,
  },
});

export const ACTION_COSTS = {
  MOVE: 1,
  ATTACK: 2,
  PASS: 0,
  CHARGE: 3,
  SHIELD: 2,
  SNIPE: 3,
  CAST: 0,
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

function cloneStatus(status) {
  return { ...status };
}

function unitStep(from, to) {
  return {
    dx: Math.sign(to.x - from.x) || 0,
    dy: Math.sign(to.y - from.y) || 0,
  };
}

function isValidCell(pos) {
  return Boolean(pos) && Number.isInteger(pos.x) && Number.isInteger(pos.y);
}

export class CombatLoop {
  constructor({
    grid,
    bot1,
    bot2,
    maxRounds = 50,
    maxAp = 3,
    maxMp = 3,
    engineVersion = DEFAULT_ENGINE_VERSION,
    suddenDeath = undefined,
    mapSeed = null,
    modifiers = null,
  } = {}) {
    this.grid = grid;
    this.bot1 = bot1;
    this.bot2 = bot2;
    this.maxRounds = maxRounds;
    this.engineVersion = engineVersion || DEFAULT_ENGINE_VERSION;
    this.isV2 = isV2Engine(this.engineVersion);
    this.mapSeed = mapSeed;
    this.modifiers =
      modifiers && typeof modifiers === 'object' ? { ...modifiers } : {};
    this.maxAp = this.isV2 && maxAp === 3 ? 6 : maxAp;
    this.maxMp = maxMp;
    const sdCfg = normalizeSuddenDeathConfig(
      suddenDeath === undefined && this.isV2 ? { startRound: 20 } : suddenDeath
    );
    if (this.modifiers.fastSuddenDeath && sdCfg.enabled) {
      sdCfg.startRound = Math.min(sdCfg.startRound, 10);
      sdCfg.shrinkInterval = Math.min(sdCfg.shrinkInterval, 2);
      sdCfg.damagePerRound += 5;
    }
    this.suddenDeath = sdCfg;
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
    this._entitySeq = 0;
    this._dropSeq = 0;
    this._dropRng = createSeededRng(hashSeed(`${this.mapSeed ?? 1}:drops`));
    this.activeDrops = [];
    this.upcomingDrops = [];
    this.pendingTransitionEvents = [];
    this.pendingEnvironmentEvents = [];
  }

  initCombat() {
    this._setupBotStats(this.bot1);
    this._setupBotStats(this.bot2);

    const spawns =
      this.isV2 && !this.grid.spawns
        ? {
            p1: { x: 0, y: 0 },
            p2: { x: this.grid.width - 1, y: this.grid.height - 1 },
          }
        : null;
    if (this.grid.boardEntities) {
      this.grid.boardEntities = [];
    }
    if (Array.isArray(this.grid.portals)) {
      for (const portal of this.grid.portals) {
        portal.remainingCooldown = 0;
      }
    }
    this.grid.setInitialPositions(this.bot1, this.bot2, spawns);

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
    this._entitySeq = 0;
    this._dropSeq = 0;
    this._dropRng = createSeededRng(hashSeed(`${this.mapSeed ?? 1}:drops`));
    this.activeDrops = [];
    this.upcomingDrops = [];
    this.pendingTransitionEvents = [];
    this.pendingEnvironmentEvents = [];
    return true;
  }

  consumeTransitionEvents() {
    const out = this.pendingTransitionEvents;
    this.pendingTransitionEvents = [];
    return out;
  }

  consumeEnvironmentEvents() {
    const out = this.pendingEnvironmentEvents;
    this.pendingEnvironmentEvents = [];
    return out;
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
    const events = this.consumeEnvironmentEvents();
    const suddenDeathActive =
      this.suddenDeath.enabled &&
      this.roundNumber >= this.suddenDeath.startRound;

    if (this.isV2) {
      this._tickPortals(events);
      this._activateDueDrops(events);
      if (!suddenDeathActive) {
        this._maybeTelegraphDrops(events);
      }
    }

    const v2EnvExtras = () =>
      this.isV2
        ? {
            upcomingDrops: this.upcomingDrops.map((d) => ({ ...d })),
            activeDrops: this.activeDrops.map((d) => ({ ...d })),
            portalStates: (this.grid.portals || []).map((p) => ({
              id: p.id,
              remainingCooldown: p.remainingCooldown ?? 0,
            })),
          }
        : {};

    if (!suddenDeathActive) {
      return {
        roundNumber: this.roundNumber,
        suddenDeathActive: false,
        obstaclesActive: this.obstaclesActive,
        safeZone: { ...this.safeZone },
        events,
        ...v2EnvExtras(),
      };
    }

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
      ...v2EnvExtras(),
    };
  }

  _tickPortals(events) {
    if (!Array.isArray(this.grid.portals)) return;
    for (const portal of this.grid.portals) {
      if ((portal.remainingCooldown || 0) > 0) {
        portal.remainingCooldown -= 1;
        events.push({
          type: 'PORTAL_COOLDOWN_TICK',
          portalId: portal.id,
          remainingCooldown: portal.remainingCooldown,
        });
      }
    }
  }

  _activateDueDrops(events) {
    const remaining = [];
    for (const drop of this.upcomingDrops) {
      if (drop.activatesAtRound <= this.roundNumber) {
        const active = { ...drop, spawnedRound: this.roundNumber };
        delete active.activatesAtRound;
        this.activeDrops.push(active);
        events.push({ type: 'DROP_SPAWNED', drop: { ...active } });
        const occupant = this.grid.getBotAt(active.x, active.y);
        if (occupant && occupant.isAlive) {
          this._checkAndPickupDrop(occupant, events);
        }
      } else {
        remaining.push(drop);
      }
    }
    this.upcomingDrops = remaining;
  }

  _maybeTelegraphDrops(events) {
    if (this.roundNumber < DROP_FIRST_ROUND) return;
    if ((this.roundNumber - DROP_FIRST_ROUND) % DROP_SPAWN_INTERVAL !== 0) {
      return;
    }

    const w = this.grid.width;
    const h = this.grid.height;
    const blocked = new Set();
    for (const obs of this.grid.obstacles || []) {
      blocked.add(`${obs.x},${obs.y}`);
    }
    for (const p of this.grid.portals || []) {
      blocked.add(`${p.x},${p.y}`);
    }
    for (const d of this.activeDrops) {
      blocked.add(`${d.x},${d.y}`);
    }
    for (const d of this.upcomingDrops) {
      blocked.add(`${d.x},${d.y}`);
    }
    if (this.grid.spawns) {
      const { p1, p2 } = this.grid.spawns;
      if (p1) blocked.add(`${p1.x},${p1.y}`);
      if (p2) blocked.add(`${p2.x},${p2.y}`);
    }

    const seen = new Set();
    const candidates = [];
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const k1 = `${x},${y}`;
        if (seen.has(k1)) continue;
        const sx = w - 1 - x;
        const sy = h - 1 - y;
        const k2 = `${sx},${sy}`;
        seen.add(k1);
        seen.add(k2);
        if (blocked.has(k1) || blocked.has(k2)) continue;
        if (k1 === k2) {
          candidates.push([{ x, y }]);
        } else {
          candidates.push([
            { x, y },
            { x: sx, y: sy },
          ]);
        }
      }
    }

    if (candidates.length === 0) return;
    const pairIdx = Math.floor(this._dropRng() * candidates.length);
    const chosenPair = candidates[pairIdx];
    const typeIdx = Math.floor(this._dropRng() * DROP_TYPES.length);
    const dropType = DROP_TYPES[typeIdx];
    let energyBonus = null;
    if (dropType === 'ENERGY_BOOST') {
      energyBonus = this._dropRng() < 0.5 ? { ap: 2, mp: 0 } : { ap: 0, mp: 1 };
    }

    const activatesAtRound = this.roundNumber + DROP_TELEGRAPH_ROUNDS;
    for (const pos of chosenPair) {
      this._dropSeq += 1;
      const drop = {
        id: `drop_${this.roundNumber}_${this._dropSeq}`,
        type: dropType,
        x: pos.x,
        y: pos.y,
        activatesAtRound,
        ...(energyBonus ? { bonus: { ...energyBonus } } : {}),
      };
      this.upcomingDrops.push(drop);
      events.push({ type: 'DROP_TELEGRAPHED', drop: { ...drop } });
    }
  }

  _checkAndPickupDrop(bot, events = null) {
    if (!this.isV2 || !bot?.isAlive || !bot.position) return false;
    const idx = this.activeDrops.findIndex(
      (d) => d.x === bot.position.x && d.y === bot.position.y
    );
    if (idx === -1) return false;

    const [drop] = this.activeDrops.splice(idx, 1);
    if (events) {
      events.push({
        type: 'DROP_PICKED',
        botId: bot.id,
        dropId: drop.id,
        dropType: drop.type,
        x: drop.x,
        y: drop.y,
        ...(drop.bonus ? { bonus: { ...drop.bonus } } : {}),
      });
    }

    if (drop.type === 'HEAL_ORB') {
      const healed = Math.min(bot.maxHp - bot.hp, DROP_HEAL_AMOUNT);
      bot.hp += healed;
      if (events) {
        events.push({
          type: 'HEAL_APPLIED',
          targetId: bot.id,
          amount: healed,
          remainingHp: bot.hp,
        });
      }
    } else if (drop.type === 'ENERGY_BOOST') {
      bot.apBonusNextTurn = (bot.apBonusNextTurn || 0) + (drop.bonus?.ap ?? 2);
      bot.mpBonusNextTurn = (bot.mpBonusNextTurn || 0) + (drop.bonus?.mp ?? 0);
    } else if (drop.type === 'POWER_CELL') {
      this.applyStatus(
        bot,
        { type: 'DAMAGE_BOOST', ratio: 0.25, remainingTurns: 99 },
        events
      );
    } else if (drop.type === 'SHIELD_ORB') {
      this.applyStatus(
        bot,
        { type: 'SHIELD', ratio: 0.5, remainingTurns: 1 },
        events
      );
    }
    return true;
  }

  _checkAndTriggerPortal(bot, events = null) {
    if (!this.isV2 || !bot?.isAlive || !bot.position) return false;
    if (typeof this.grid.getPortalAt !== 'function') return false;
    const portal = this.grid.getPortalAt(bot.position.x, bot.position.y);
    if (!portal || (portal.remainingCooldown || 0) > 0) return false;
    const linked = this.grid.getPortalById(portal.linkedPortalId);
    if (!linked) return false;

    if (!this.grid.isCellFree(linked.x, linked.y)) {
      if (events) {
        events.push({
          type: 'PORTAL_BLOCKED',
          botId: bot.id,
          fromPortalId: portal.id,
          toPortalId: linked.id,
          reason: 'CELL_OCCUPIED',
        });
      }
      return false;
    }

    const fromPos = { ...bot.position };
    this.grid.teleportBot(bot.id, { x: linked.x, y: linked.y });
    const cd = portal.cooldownTurns ?? 2;
    portal.remainingCooldown = cd;
    linked.remainingCooldown = cd;

    if (events) {
      events.push({
        type: 'PORTAL_USED',
        botId: bot.id,
        fromPortalId: portal.id,
        toPortalId: linked.id,
        from: fromPos,
        to: { x: linked.x, y: linked.y },
        cooldownTurns: cd,
      });
    }
    this._checkAndTriggerTrap(bot, events);
    this._checkAndPickupDrop(bot, events);
    return true;
  }

  _setupBotStats(bot) {
    const classTable = this.isV2 ? DEFAULT_CLASSES_V2 : DEFAULT_CLASSES;
    const classData = classTable[bot.class] || {
      name: bot.class || 'Custom',
      baseHealth: this.isV2 ? 120 : 100,
      baseRange: 1,
      baseDamage: this.isV2 ? 16 : 20,
      baseAp: this.maxAp,
      baseMp: this.maxMp,
    };

    bot.maxHp = bot.maxHp ?? classData.baseHealth;
    const hpMult = this.modifiers.hpMultiplier;
    if (typeof hpMult === 'number' && Number.isFinite(hpMult) && hpMult !== 1) {
      bot.maxHp = Math.max(1, Math.round(bot.maxHp * hpMult));
      bot.hp = bot.maxHp;
    }
    bot.hp = bot.hp ?? bot.maxHp;
    bot.range = bot.range ?? classData.baseRange;
    bot.damage = bot.damage ?? classData.baseDamage;
    bot.maxAp = bot.maxAp ?? (this.isV2 ? classData.baseAp : this.maxAp);
    const turboAp = this.modifiers.turbo ? 2 : 0;
    const bonusAp = Number(this.modifiers.apBonus || 0);
    bot.maxAp += turboAp + bonusAp;
    bot.ap = bot.maxAp;
    if (this.isV2) {
      bot.maxMp = bot.maxMp ?? classData.baseMp ?? this.maxMp;
      const turboMp = this.modifiers.turbo ? 1 : 0;
      const bonusMp = Number(this.modifiers.mpBonus || 0);
      bot.maxMp += turboMp + bonusMp;
      bot.mp = bot.maxMp;
      bot.statuses = [];
      bot.cooldowns = {};
      bot.apBonusNextTurn = 0;
      bot.mpBonusNextTurn = 0;
      if (Array.isArray(bot.loadout)) {
        bot.loadout = bot.loadout.map((id) => String(id).trim().toLowerCase());
      } else {
        bot.loadout = getClassSpells(bot.class).map((s) => s.id);
      }
    }
    bot.isAlive = bot.hp > 0;
    bot.shieldActive = false;
  }

  _syncShieldFlag(bot) {
    if (!this.isV2) return;
    bot.shieldActive = this.hasStatus(bot, 'SHIELD');
  }

  getStatus(bot, statusType) {
    if (!bot || !Array.isArray(bot.statuses)) return null;
    return bot.statuses.find((s) => s.type === statusType) || null;
  }

  hasStatus(bot, statusType) {
    return Boolean(this.getStatus(bot, statusType));
  }

  applyStatus(target, spec, events = null) {
    if (!target || !Array.isArray(target.statuses)) return null;
    const type = spec.type;
    const existing = target.statuses.find((s) => s.type === type);
    let applied = null;

    if (type === 'POISON') {
      if (existing) {
        const stacks = Math.min(MAX_POISON_STACKS, (existing.stacks || 1) + 1);
        existing.stacks = stacks;
        existing.amount = spec.amount;
        existing.remainingTurns = Math.max(
          existing.remainingTurns,
          spec.remainingTurns
        );
        applied = existing;
      } else {
        applied = {
          type: 'POISON',
          amount: spec.amount,
          stacks: 1,
          remainingTurns: spec.remainingTurns,
        };
        target.statuses.push(applied);
      }
    } else if (type === 'MP_DEBUFF') {
      if (existing) {
        existing.amount = Math.max(existing.amount, spec.amount);
        existing.remainingTurns = Math.max(
          existing.remainingTurns,
          spec.remainingTurns
        );
        applied = existing;
      } else {
        applied = { ...spec };
        target.statuses.push(applied);
      }
    } else if (type === 'SHIELD') {
      const next = {
        type: 'SHIELD',
        ratio: spec.ratio ?? 0.5,
        remainingTurns: spec.remainingTurns ?? 1,
      };
      if (existing) {
        if (
          next.remainingTurns >= existing.remainingTurns ||
          next.ratio >= existing.ratio
        ) {
          Object.assign(existing, next);
        }
        applied = existing;
      } else {
        target.statuses.push(next);
        applied = next;
      }
      target.shieldActive = true;
    } else if (type === 'DAMAGE_BOOST') {
      const next = {
        type: 'DAMAGE_BOOST',
        ratio: spec.ratio ?? 0.25,
        remainingTurns: spec.remainingTurns ?? 99,
      };
      if (existing) {
        if (next.ratio > existing.ratio) {
          Object.assign(existing, next);
        }
        applied = existing;
      } else {
        target.statuses.push(next);
        applied = next;
      }
    } else {
      if (existing) {
        Object.assign(existing, spec);
        applied = existing;
      } else {
        applied = { ...spec };
        target.statuses.push(applied);
      }
    }

    if (events) {
      events.push({
        type: 'STATUS_APPLIED',
        targetId: target.id,
        status: cloneStatus(applied),
      });
    }
    return applied;
  }

  _removeStatus(target, statusType) {
    if (!target || !Array.isArray(target.statuses)) return;
    target.statuses = target.statuses.filter((s) => s.type !== statusType);
    if (statusType === 'SHIELD') {
      target.shieldActive = false;
    }
  }

  _effectiveRange(bot, baseMaxRange, targeting = 'enemy') {
    if (
      this.isV2 &&
      targeting !== 'self' &&
      baseMaxRange > 1 &&
      typeof this.grid.isHighGround === 'function' &&
      this.grid.isHighGround(bot.position)
    ) {
      return baseMaxRange + 1;
    }
    return baseMaxRange;
  }

  _applyDamage(target, rawDamage) {
    let shieldAbsorbed = 0;
    let damage = rawDamage;
    if (target.shieldActive) {
      damage = Math.floor(rawDamage / 2);
      shieldAbsorbed = rawDamage - damage;
      target.shieldActive = false;
      if (this.isV2) {
        this._removeStatus(target, 'SHIELD');
      }
    }
    target.hp = Math.max(0, target.hp - damage);
    if (target.hp === 0) {
      target.isAlive = false;
    }
    return { damage, shieldAbsorbed };
  }

  _applyDirectDamage(
    attacker,
    target,
    baseDamage,
    { shieldPenetration = 0, events = null, consumeBoost = true } = {}
  ) {
    if (!this.isV2) {
      return this._applyDamage(target, baseDamage);
    }

    let dmg = baseDamage;
    if (attacker) {
      const rage = this.getStatus(attacker, 'RAGE');
      if (rage) {
        dmg *= 1 + (rage.damageBonus ?? 0.25);
      }
      const boost = this.getStatus(attacker, 'DAMAGE_BOOST');
      if (boost) {
        dmg *= 1 + (boost.ratio ?? 0.25);
        if (consumeBoost) {
          this._removeStatus(attacker, 'DAMAGE_BOOST');
        }
      }
    }
    dmg = Math.round(dmg);

    if (
      attacker &&
      attacker.isAlive &&
      target.position &&
      attacker.position &&
      this.grid.getDistance(attacker.position, target.position) <= 1
    ) {
      const thorns = this.getStatus(target, 'THORNS');
      if (thorns) {
        const reflected = Math.floor(dmg * (thorns.reflectRatio ?? 0.4));
        if (reflected > 0) {
          attacker.hp = Math.max(0, attacker.hp - reflected);
          if (attacker.hp === 0) {
            attacker.isAlive = false;
          }
          if (events) {
            events.push({
              type: 'THORNS_REFLECTED',
              defenderId: target.id,
              attackerId: attacker.id,
              damage: reflected,
              remainingHp: attacker.hp,
            });
            if (!attacker.isAlive) {
              events.push({
                type: 'BOT_ELIMINATED',
                botId: attacker.id,
                eliminatedBy: target.id,
                reason: 'THORNS',
              });
            }
          }
        }
      }
    }

    let shieldAbsorbed = 0;
    let finalDmg = dmg;
    const shield = this.getStatus(target, 'SHIELD');
    if (shield || target.shieldActive) {
      const baseRatio = shield?.ratio ?? 0.5;
      const effectiveRatio = Math.max(0, baseRatio * (1 - shieldPenetration));
      finalDmg = Math.floor(dmg * (1 - effectiveRatio));
      shieldAbsorbed = dmg - finalDmg;
      this._removeStatus(target, 'SHIELD');
    }

    target.hp = Math.max(0, target.hp - finalDmg);
    if (target.hp === 0) {
      target.isAlive = false;
    }

    return { damage: finalDmg, shieldAbsorbed };
  }

  _damageDecoy(decoy, damage, events = null, attackerId = null) {
    if (!decoy || !Array.isArray(this.grid.boardEntities)) return false;
    decoy.hp = Math.max(0, (decoy.hp ?? 1) - damage);
    if (decoy.hp === 0) {
      this.grid.boardEntities = this.grid.boardEntities.filter(
        (e) => e.id !== decoy.id
      );
      if (events) {
        events.push({
          type: 'DECOY_DESTROYED',
          entityId: decoy.id,
          ownerId: decoy.ownerId,
          destroyedBy: attackerId,
        });
      }
      return true;
    }
    return false;
  }

  _checkAndTriggerTrap(bot, events = null) {
    if (!this.isV2 || !bot?.isAlive || !bot.position) return;
    if (typeof this.grid.getTrapAt !== 'function') return;
    const trap = this.grid.getTrapAt(bot.position.x, bot.position.y, bot.id);
    if (!trap) return;

    this.grid.boardEntities = this.grid.boardEntities.filter(
      (e) => e.id !== trap.id
    );
    if (events) {
      events.push({
        type: 'TRAP_TRIGGERED',
        entityId: trap.id,
        ownerId: trap.ownerId,
        targetId: bot.id,
        x: trap.x,
        y: trap.y,
      });
    }
    this.applyStatus(
      bot,
      {
        type: 'MP_DEBUFF',
        amount: trap.mpPenalty ?? 2,
        remainingTurns: 1,
      },
      events
    );
  }

  _resolveForcedMove(target, dx, dy, distance, events = null, sourceId = null) {
    if (!target?.isAlive || !target.position || distance <= 0) return;
    if (this.hasStatus(target, 'ANCHORED')) {
      if (events) {
        events.push({
          type: 'FORCED_MOVE_BLOCKED',
          targetId: target.id,
          reason: 'ANCHORED',
        });
      }
      return;
    }

    const fromPos = { ...target.position };
    let moved = 0;

    for (let step = 1; step <= distance; step += 1) {
      const nx = target.position.x + dx;
      const ny = target.position.y + dy;

      let collidedWith = null;
      let collidedEntity = null;

      if (!this.grid.isWithinBounds(nx, ny)) {
        collidedWith = 'WALL';
      } else if (this.grid.isObstacle(nx, ny)) {
        collidedWith = 'OBSTACLE';
      } else {
        const otherBot = this.grid.getBotAt(nx, ny);
        if (otherBot && otherBot.id !== target.id && otherBot.isAlive) {
          collidedWith = 'BOT';
          collidedEntity = otherBot;
        } else if (typeof this.grid.getDecoyAt === 'function') {
          const decoy = this.grid.getDecoyAt(nx, ny);
          if (decoy) {
            collidedWith = 'DECOY';
            collidedEntity = decoy;
          }
        }
      }

      if (collidedWith) {
        const remainingCells = distance - (step - 1);
        const collisionDamage = remainingCells * COLLISION_DAMAGE_PER_CELL;
        target.hp = Math.max(0, target.hp - collisionDamage);
        if (target.hp === 0) {
          target.isAlive = false;
        }
        if (events) {
          events.push({
            type: 'COLLISION_DAMAGED',
            targetId: target.id,
            remainingCells,
            damage: collisionDamage,
            collidedWith,
            remainingHp: target.hp,
          });
          if (!target.isAlive) {
            events.push({
              type: 'BOT_ELIMINATED',
              botId: target.id,
              eliminatedBy: sourceId,
              reason: 'COLLISION',
            });
          }
        }

        if (collidedWith === 'BOT' && collidedEntity) {
          const splash = Math.floor(collisionDamage * 0.5);
          collidedEntity.hp = Math.max(0, collidedEntity.hp - splash);
          if (collidedEntity.hp === 0) {
            collidedEntity.isAlive = false;
          }
          if (events && !collidedEntity.isAlive) {
            events.push({
              type: 'BOT_ELIMINATED',
              botId: collidedEntity.id,
              eliminatedBy: sourceId,
              reason: 'COLLISION',
            });
          }
        } else if (collidedWith === 'DECOY' && collidedEntity) {
          const splash = Math.max(1, Math.floor(collisionDamage * 0.5));
          this._damageDecoy(collidedEntity, splash, events, sourceId);
        }
        break;
      }

      this.grid.forceMoveBot(target.id, { x: nx, y: ny });
      moved += 1;
      this._checkAndTriggerTrap(target, events);
      this._checkAndPickupDrop(target, events);
      if (this._checkAndTriggerPortal(target, events)) {
        break;
      }
    }

    if (moved > 0 && events) {
      events.push({
        type: 'FORCED_MOVE',
        targetId: target.id,
        from: fromPos,
        to: { ...target.position },
        steps: moved,
      });
    }
  }

  _tickBoardEntities() {
    if (!this.isV2 || !Array.isArray(this.grid.boardEntities)) return;
    const kept = [];
    for (const entity of this.grid.boardEntities) {
      const nextTtl = (entity.ttlRounds ?? 1) - 1;
      if (nextTtl <= 0) {
        this.pendingEnvironmentEvents.push({
          type: 'ENTITY_EXPIRED',
          entityId: entity.id,
          entityType: entity.type,
          ownerId: entity.ownerId,
        });
      } else {
        entity.ttlRounds = nextTtl;
        kept.push(entity);
      }
    }
    this.grid.boardEntities = kept;
  }

  _applyStartOfTurn(bot) {
    if (!this.isV2 || !bot) return;
    const events = [];

    const poison = this.getStatus(bot, 'POISON');
    if (poison && bot.isAlive) {
      const dmg = poison.amount * (poison.stacks || 1);
      bot.hp = Math.max(0, bot.hp - dmg);
      events.push({
        type: 'DOT_DAMAGE',
        botId: bot.id,
        status: 'POISON',
        damage: dmg,
        remainingHp: bot.hp,
      });
      if (bot.hp === 0) {
        bot.isAlive = false;
        events.push({
          type: 'BOT_ELIMINATED',
          botId: bot.id,
          eliminatedBy: null,
          reason: 'DOT',
        });
      }
    }

    const mpDebuff = this.getStatus(bot, 'MP_DEBUFF');
    const mpPenalty = mpDebuff ? mpDebuff.amount : 0;

    if (bot.cooldowns) {
      for (const key of Object.keys(bot.cooldowns)) {
        const nextVal = bot.cooldowns[key] - 1;
        if (nextVal <= 0) {
          delete bot.cooldowns[key];
        } else {
          bot.cooldowns[key] = nextVal;
        }
      }
    }

    if (Array.isArray(bot.statuses)) {
      const nextStatuses = [];
      for (const st of bot.statuses) {
        if (st.type === 'DAMAGE_BOOST') {
          nextStatuses.push(st);
          continue;
        }
        const rem = (st.remainingTurns ?? 1) - 1;
        if (rem <= 0) {
          events.push({
            type: 'STATUS_EXPIRED',
            targetId: bot.id,
            statusType: st.type,
          });
        } else {
          st.remainingTurns = rem;
          nextStatuses.push(st);
        }
      }
      bot.statuses = nextStatuses;
    }

    this._syncShieldFlag(bot);

    const apBonus = bot.apBonusNextTurn || 0;
    const mpBonus = bot.mpBonusNextTurn || 0;
    bot.apBonusNextTurn = 0;
    bot.mpBonusNextTurn = 0;

    if (bot.isAlive) {
      bot.ap = Math.max(0, bot.maxAp + apBonus);
      bot.mp = Math.max(0, bot.maxMp + mpBonus - mpPenalty);
    }

    if (events.length > 0) {
      this.pendingTransitionEvents.push(...events);
    }
    this.checkWinConditions();
  }

  _applyEndOfTurnHazard(bot) {
    if (!this.isV2 || !bot?.isAlive || !bot.position) return;
    if (typeof this.grid.isHazard !== 'function') return;
    if (!this.grid.isHazard(bot.position)) return;

    bot.hp = Math.max(0, bot.hp - HAZARD_END_OF_TURN_DAMAGE);
    this.pendingTransitionEvents.push({
      type: 'TILE_EFFECT_TRIGGERED',
      tileType: 'HAZARD',
      botId: bot.id,
      damage: HAZARD_END_OF_TURN_DAMAGE,
      remainingHp: bot.hp,
    });
    if (bot.hp === 0) {
      bot.isAlive = false;
      this.pendingTransitionEvents.push({
        type: 'BOT_ELIMINATED',
        botId: bot.id,
        eliminatedBy: null,
        reason: 'HAZARD',
      });
    }
    this.checkWinConditions();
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

    if (this.isV2) {
      this._applyEndOfTurnHazard(this.activeBot);
      if (this.isGameOver()) return false;
    }

    if (this.activeBot.id === this.bot1.id) {
      this.activeBot = this.bot2;
    } else {
      // Fin du round pour les deux bots
      this.roundNumber += 1;
      if (this.roundNumber > this.maxRounds) {
        this.checkWinConditions();
        return false;
      }
      if (this.isV2) {
        this._tickBoardEntities();
        this.bot2.ap = this.bot2.maxAp;
        this.bot2.mp = this.bot2.maxMp;
      } else {
        this.bot1.ap = this.bot1.maxAp;
        this.bot2.ap = this.bot2.maxAp;
      }
      this.activeBot = this.bot1;
    }

    if (this.isV2) {
      this._applyStartOfTurn(this.activeBot);
      return !this.isGameOver();
    }

    this.activeBot.shieldActive = false;
    return true;
  }

  _collectAoeTargets(caster, centerPos, aoe, includeSelf = false) {
    const targets = [];
    const radius = aoe?.radius ?? 0;
    const shape = aoe?.shape ?? 'none';

    const inAoe = (pos) => {
      if (!pos) return false;
      const dx = Math.abs(pos.x - centerPos.x);
      const dy = Math.abs(pos.y - centerPos.y);
      if (shape === 'circle') return dx + dy <= radius;
      if (shape === 'cross') {
        return (dx === 0 && dy <= radius) || (dy === 0 && dx <= radius);
      }
      return dx === 0 && dy === 0;
    };

    for (const bot of [this.bot1, this.bot2]) {
      if (!bot || !bot.isAlive || !bot.position) continue;
      if (!includeSelf && bot.id === caster.id) continue;
      if (inAoe(bot.position)) {
        targets.push({ kind: 'BOT', entity: bot });
      }
    }

    if (Array.isArray(this.grid.boardEntities)) {
      for (const entity of [...this.grid.boardEntities]) {
        if (entity.type !== 'DECOY') continue;
        if (inAoe({ x: entity.x, y: entity.y })) {
          targets.push({ kind: 'DECOY', entity });
        }
      }
    }

    return targets;
  }

  _executeCastV2(bot, rawAction) {
    const spellId =
      typeof rawAction.spellId === 'string'
        ? rawAction.spellId.trim().toLowerCase()
        : '';
    const spell = getSpellById(spellId);
    if (!spell) {
      return { success: false, reason: 'UNKNOWN_SPELL' };
    }
    if (spell.className !== bot.class) {
      return { success: false, reason: 'SKILL_NOT_ALLOWED_FOR_CLASS' };
    }
    if (Array.isArray(bot.loadout) && !bot.loadout.includes(spell.id)) {
      return { success: false, reason: 'SPELL_NOT_IN_LOADOUT' };
    }
    if ((bot.cooldowns?.[spell.id] || 0) > 0) {
      return {
        success: false,
        reason: 'SPELL_ON_COOLDOWN',
        cooldown: bot.cooldowns[spell.id],
      };
    }
    if (bot.ap < spell.apCost) {
      return { success: false, reason: 'INSUFFICIENT_AP' };
    }
    if (bot.mp < spell.mpCost) {
      return { success: false, reason: 'INSUFFICIENT_MP' };
    }

    const opponent = this.getOpponent(bot.id);
    const events = [];
    let targetPos = null;
    let targetBot = null;
    let targetDecoy = null;
    let direction = null;

    if (spell.targeting === 'self') {
      targetPos = { ...bot.position };
    } else if (spell.targeting === 'direction') {
      const dir =
        typeof rawAction.direction === 'string'
          ? rawAction.direction.toUpperCase()
          : '';
      if (!DIRECTION_DELTAS[dir]) {
        return { success: false, reason: 'INVALID_DIRECTION' };
      }
      direction = dir;
    } else {
      if (isValidCell(rawAction.target)) {
        targetPos = { x: rawAction.target.x, y: rawAction.target.y };
      } else if (isValidCell(rawAction.target?.position)) {
        targetPos = {
          x: rawAction.target.position.x,
          y: rawAction.target.position.y,
        };
      } else if (spell.targeting !== 'cell') {
        if (rawAction.targetId) {
          if (opponent && rawAction.targetId === opponent.id) {
            targetBot = opponent;
            targetPos = { ...opponent.position };
          } else {
            return { success: false, reason: 'INVALID_TARGET' };
          }
        } else if (opponent && opponent.isAlive) {
          targetBot = opponent;
          targetPos = { ...opponent.position };
        }
      }

      if (!targetPos || !this.grid.isWithinBounds(targetPos.x, targetPos.y)) {
        return { success: false, reason: 'INVALID_TARGET' };
      }

      const dist = this.grid.getDistance(bot.position, targetPos);
      if (dist < spell.minRange) {
        return {
          success: false,
          reason: 'BELOW_MIN_RANGE',
          distance: dist,
          minRange: spell.minRange,
        };
      }
      const effMax = this._effectiveRange(bot, spell.maxRange, spell.targeting);
      if (dist > effMax) {
        return {
          success: false,
          reason: 'OUT_OF_RANGE',
          distance: dist,
          range: effMax,
        };
      }
      if (
        spell.lineOnly &&
        bot.position.x !== targetPos.x &&
        bot.position.y !== targetPos.y
      ) {
        return { success: false, reason: 'NOT_IN_LINE' };
      }
      if (
        spell.requiresLoS &&
        !this.grid.hasLineOfSight(bot.position, targetPos)
      ) {
        return { success: false, reason: 'LINE_OF_SIGHT_BLOCKED' };
      }

      if (spell.targeting === 'cell') {
        if (!this.grid.isCellFree(targetPos.x, targetPos.y)) {
          return { success: false, reason: 'CELL_OCCUPIED' };
        }
      } else if (spell.targeting === 'enemy') {
        if (!targetBot) {
          if (
            opponent?.isAlive &&
            opponent.position.x === targetPos.x &&
            opponent.position.y === targetPos.y
          ) {
            targetBot = opponent;
          } else if (typeof this.grid.getDecoyAt === 'function') {
            targetDecoy = this.grid.getDecoyAt(targetPos.x, targetPos.y);
          }
        }
        if (!targetBot && !targetDecoy) {
          return { success: false, reason: 'INVALID_TARGET' };
        }
      } else if (spell.targeting === 'enemy_or_cell') {
        if (!targetBot) {
          if (
            opponent?.isAlive &&
            opponent.position.x === targetPos.x &&
            opponent.position.y === targetPos.y
          ) {
            targetBot = opponent;
          } else if (typeof this.grid.getDecoyAt === 'function') {
            targetDecoy = this.grid.getDecoyAt(targetPos.x, targetPos.y);
          }
        }
      }
    }

    bot.ap -= spell.apCost;
    bot.mp -= spell.mpCost;
    if (spell.cooldownTurns > 0) {
      bot.cooldowns[spell.id] = spell.cooldownTurns;
    }

    let totalDamage = 0;
    let totalAbsorbed = 0;
    let stepsMoved = 0;

    for (const effect of spell.effects) {
      if (effect.type === 'DASH') {
        const delta = DIRECTION_DELTAS[direction];
        const prev = { ...bot.position };
        for (let i = 0; i < effect.maxSteps; i += 1) {
          const nextPos = {
            x: bot.position.x + delta.x,
            y: bot.position.y + delta.y,
          };
          if (!this.grid.moveBot(bot.id, nextPos)) break;
          stepsMoved += 1;
          this._checkAndTriggerTrap(bot, events);
          this._checkAndPickupDrop(bot, events);
          if (this._checkAndTriggerPortal(bot, events)) {
            break;
          }
        }
        bot.direction = direction;
        if (stepsMoved > 0) {
          events.push({
            type: 'BOT_MOVED',
            botId: bot.id,
            from: prev,
            to: { ...bot.position },
            direction,
          });
        }
      } else if (effect.type === 'DAMAGE_IF_ADJACENT') {
        if (
          opponent?.isAlive &&
          this.grid.getDistance(bot.position, opponent.position) === 1 &&
          this.grid.hasLineOfSight(bot.position, opponent.position)
        ) {
          const opts = { events };
          const applied = this._applyDirectDamage(
            bot,
            opponent,
            effect.amount,
            opts
          );
          totalDamage += applied.damage;
          totalAbsorbed += applied.shieldAbsorbed;
          targetBot = opponent;
          if (!opponent.isAlive) {
            events.push({
              type: 'BOT_ELIMINATED',
              botId: opponent.id,
              eliminatedBy: bot.id,
            });
          }
        }
      } else if (effect.type === 'TELEPORT') {
        const prev = { ...bot.position };
        this.grid.teleportBot(bot.id, targetPos);
        events.push({
          type: 'BOT_TELEPORTED',
          botId: bot.id,
          from: prev,
          to: { ...bot.position },
          spellId: spell.id,
        });
        this._checkAndTriggerTrap(bot, events);
        this._checkAndPickupDrop(bot, events);
        this._checkAndTriggerPortal(bot, events);
      } else if (effect.type === 'DAMAGE') {
        if (spell.aoe?.shape && spell.aoe.shape !== 'none') {
          const hitList = this._collectAoeTargets(
            bot,
            targetPos,
            spell.aoe,
            Boolean(effect.includeSelf)
          );
          for (const hit of hitList) {
            if (hit.kind === 'BOT') {
              const applied = this._applyDirectDamage(
                bot,
                hit.entity,
                effect.amount,
                {
                  shieldPenetration: effect.shieldPenetration || 0,
                  events,
                }
              );
              totalDamage += applied.damage;
              totalAbsorbed += applied.shieldAbsorbed;
              if (!hit.entity.isAlive) {
                events.push({
                  type: 'BOT_ELIMINATED',
                  botId: hit.entity.id,
                  eliminatedBy: bot.id,
                });
              }
            } else {
              this._damageDecoy(hit.entity, effect.amount, events, bot.id);
            }
          }
        } else if (targetBot && targetBot.isAlive) {
          const applied = this._applyDirectDamage(
            bot,
            targetBot,
            effect.amount,
            {
              shieldPenetration: effect.shieldPenetration || 0,
              events,
            }
          );
          totalDamage += applied.damage;
          totalAbsorbed += applied.shieldAbsorbed;
          if (!targetBot.isAlive) {
            events.push({
              type: 'BOT_ELIMINATED',
              botId: targetBot.id,
              eliminatedBy: bot.id,
            });
          }
        } else if (targetDecoy) {
          this._damageDecoy(targetDecoy, effect.amount, events, bot.id);
        }
      } else if (effect.type === 'PUSH' && targetBot?.isAlive) {
        const { dx, dy } = unitStep(bot.position, targetBot.position);
        this._resolveForcedMove(
          targetBot,
          dx,
          dy,
          effect.distance,
          events,
          bot.id
        );
      } else if (effect.type === 'PULL' && targetBot?.isAlive) {
        const { dx, dy } = unitStep(targetBot.position, bot.position);
        this._resolveForcedMove(
          targetBot,
          dx,
          dy,
          effect.distance,
          events,
          bot.id
        );
      } else if (effect.type === 'STATUS') {
        const statusTarget = spell.targeting === 'self' ? bot : targetBot;
        if (statusTarget && statusTarget.isAlive) {
          const spec = {
            type: effect.status,
            remainingTurns: effect.durationTurns ?? 1,
          };
          if (effect.ratio !== undefined) spec.ratio = effect.ratio;
          if (effect.reflectRatio !== undefined) {
            spec.reflectRatio = effect.reflectRatio;
          }
          if (effect.damageBonus !== undefined) {
            spec.damageBonus = effect.damageBonus;
          }
          if (effect.mpBonus !== undefined) spec.mpBonus = effect.mpBonus;
          if (effect.amount !== undefined) spec.amount = effect.amount;
          this.applyStatus(statusTarget, spec, events);
          if (effect.status === 'RAGE' && effect.mpBonus) {
            bot.mp += effect.mpBonus;
          }
        }
      } else if (effect.type === 'HEAL') {
        const healed = Math.min(bot.maxHp - bot.hp, effect.amount);
        bot.hp += healed;
        events.push({
          type: 'HEAL_APPLIED',
          targetId: bot.id,
          amount: healed,
          remainingHp: bot.hp,
        });
      } else if (effect.type === 'SUMMON') {
        const existingOwned = this.grid.boardEntities.filter(
          (e) => e.type === effect.entityType && e.ownerId === bot.id
        );
        if (existingOwned.length >= (effect.maxPerPlayer ?? 1)) {
          const oldest = existingOwned[0];
          this.grid.boardEntities = this.grid.boardEntities.filter(
            (e) => e.id !== oldest.id
          );
          events.push({
            type: 'ENTITY_EXPIRED',
            entityId: oldest.id,
            entityType: oldest.type,
            ownerId: oldest.ownerId,
          });
        }
        this._entitySeq += 1;
        const entity = {
          id: `${effect.entityType.toLowerCase()}_${this._entitySeq}`,
          type: effect.entityType,
          ownerId: bot.id,
          x: targetPos.x,
          y: targetPos.y,
          ttlRounds: effect.ttlRounds,
          ...(effect.entityType === 'DECOY' ? { hp: effect.hp ?? 1 } : {}),
          ...(effect.mpPenalty ? { mpPenalty: effect.mpPenalty } : {}),
        };
        this.grid.boardEntities.push(entity);
        events.push({
          type: effect.entityType === 'TRAP' ? 'TRAP_PLACED' : 'DECOY_SPAWNED',
          entity: { ...entity },
        });
      }
    }

    events.unshift({
      type: 'SPELL_CAST',
      spellId: spell.id,
      botId: bot.id,
      targetId: targetBot?.id ?? null,
      targetPos: targetPos ? { ...targetPos } : null,
      damage: totalDamage,
      shieldAbsorbed: totalAbsorbed,
    });

    const gameOver = this.checkWinConditions();
    const shouldEndTurn = bot.ap === 0 && bot.mp === 0;
    if (!gameOver && shouldEndTurn) {
      this.nextTurn();
    }

    return {
      success: true,
      action: 'CAST',
      spellId: spell.id,
      targetId: targetBot?.id ?? null,
      stepsMoved,
      damage: totalDamage,
      shieldAbsorbed: totalAbsorbed,
      apRemaining: bot.ap,
      mpRemaining: bot.mp,
      apSpent: spell.apCost,
      mpSpent: spell.mpCost,
      elimination: opponent ? !opponent.isAlive : false,
      events,
    };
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

    if (actionType === 'CAST') {
      if (!this.isV2) {
        return { success: false, reason: 'INVALID_ACTION_TYPE' };
      }
      return this._executeCastV2(bot, action);
    }

    if (this.isV2 && CLASS_SKILLS[actionType]) {
      const aliasMap = {
        CHARGE: 'charge',
        SHIELD: 'shield',
        SNIPE: 'piercing_snipe',
      };
      return this._executeCastV2(bot, {
        ...action,
        spellId: aliasMap[actionType],
      });
    }

    const requiredClass = CLASS_SKILLS[actionType];
    if (requiredClass && bot.class !== requiredClass) {
      return { success: false, reason: 'SKILL_NOT_ALLOWED_FOR_CLASS' };
    }

    if (actionType === 'PASS') {
      bot.ap = 0;
      if (this.isV2) {
        bot.mp = 0;
      }
      this.nextTurn();
      return this.isV2
        ? { success: true, action: 'PASS', apSpent: 0, mpSpent: 0 }
        : { success: true, action: 'PASS' };
    }

    if (actionType === 'MOVE') {
      if (this.isV2) {
        if (bot.mp < cost) {
          return { success: false, reason: 'INSUFFICIENT_MP' };
        }
      } else if (bot.ap < cost) {
        return { success: false, reason: 'INSUFFICIENT_AP' };
      }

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

      const events = [];
      if (this.isV2) {
        bot.mp -= cost;
        this._checkAndTriggerTrap(bot, events);
        this._checkAndPickupDrop(bot, events);
        this._checkAndTriggerPortal(bot, events);
      } else {
        bot.ap -= cost;
      }
      if (action.direction) bot.direction = action.direction;

      const turnEnded = this.isV2 ? bot.ap === 0 && bot.mp === 0 : bot.ap === 0;
      if (turnEnded) {
        this.nextTurn();
      }

      if (this.isV2) {
        return {
          success: true,
          action: 'MOVE',
          position: { ...bot.position },
          apRemaining: bot.ap,
          mpRemaining: bot.mp,
          apSpent: 0,
          mpSpent: cost,
          ...(events.length > 0 ? { events } : {}),
        };
      }

      return {
        success: true,
        action: 'MOVE',
        position: { ...bot.position },
        apRemaining: bot.ap,
      };
    }

    if (bot.ap < cost) {
      return { success: false, reason: 'INSUFFICIENT_AP' };
    }

    if (actionType === 'ATTACK') {
      const opponent = this.getOpponent(bot.id);
      if (!opponent || !opponent.isAlive) {
        return { success: false, reason: 'NO_TARGET' };
      }

      let targetDecoy = null;
      if (this.isV2 && isValidCell(action.target)) {
        const maybeDecoy = this.grid.getDecoyAt?.(
          action.target.x,
          action.target.y
        );
        if (maybeDecoy) {
          targetDecoy = maybeDecoy;
        }
      }

      if (!targetDecoy && action.targetId && action.targetId !== opponent.id) {
        return { success: false, reason: 'INVALID_TARGET_ID' };
      }

      const targetPos = targetDecoy
        ? { x: targetDecoy.x, y: targetDecoy.y }
        : opponent.position;
      const dist = this.grid.getDistance(bot.position, targetPos);
      const effRange = this._effectiveRange(bot, bot.range, 'enemy');
      if (dist > effRange) {
        return {
          success: false,
          reason: 'OUT_OF_RANGE',
          distance: dist,
          range: effRange,
        };
      }

      if (
        typeof this.grid.hasLineOfSight === 'function' &&
        !this.grid.hasLineOfSight(bot.position, targetPos)
      ) {
        return {
          success: false,
          reason: 'LINE_OF_SIGHT_BLOCKED',
        };
      }

      bot.ap -= cost;
      const events = [];
      let damage = 0;
      let shieldAbsorbed = 0;

      if (targetDecoy) {
        this._damageDecoy(targetDecoy, bot.damage, events, bot.id);
        damage = bot.damage;
      } else {
        const applied = this._applyDirectDamage(bot, opponent, bot.damage, {
          events,
        });
        damage = applied.damage;
        shieldAbsorbed = applied.shieldAbsorbed;
      }

      const gameOver = this.checkWinConditions();
      const shouldEndTurn = this.isV2
        ? bot.ap === 0 && bot.mp === 0
        : bot.ap === 0;

      if (!gameOver && shouldEndTurn) {
        this.nextTurn();
      }

      return {
        success: true,
        action: 'ATTACK',
        targetId: targetDecoy ? targetDecoy.id : opponent.id,
        damage,
        shieldAbsorbed,
        targetHp: targetDecoy ? targetDecoy.hp : opponent.hp,
        apRemaining: bot.ap,
        ...(this.isV2
          ? { mpRemaining: bot.mp, apSpent: cost, mpSpent: 0 }
          : {}),
        ...(events.length > 0 ? { events } : {}),
        elimination: targetDecoy ? false : !opponent.isAlive,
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
