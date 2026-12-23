import {
  getLineOfSightTrace,
  hasLineOfSight as checkLineOfSight,
} from './lineOfSight.js';

/**
 * Modélisation de la grille 2D du jeu CodeArena.
 * Issue #29 : Matrice de jeu (coordonnées X/Y) et positionnement initial.
 */
export class Grid {
  constructor({
    width = 10,
    height = 10,
    obstacles = [],
    spawns = null,
    tacticalTiles = [],
    portals = [],
  } = {}) {
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0
    ) {
      throw new Error('Dimensions de grille invalides');
    }

    this.width = width;
    this.height = height;
    this.obstacles = obstacles.map((obs) => ({ x: obs.x, y: obs.y }));
    this.obstacleKeySet = new Set(this.obstacles.map((o) => `${o.x},${o.y}`));
    this.tacticalTiles = Array.isArray(tacticalTiles)
      ? tacticalTiles
          .filter(
            (t) =>
              t &&
              Number.isInteger(t.x) &&
              Number.isInteger(t.y) &&
              typeof t.type === 'string'
          )
          .map((t) => ({ x: t.x, y: t.y, type: t.type.toUpperCase() }))
      : [];
    this.tacticalTileMap = new Map(
      this.tacticalTiles.map((t) => [`${t.x},${t.y}`, t])
    );
    this.portals = Array.isArray(portals)
      ? portals
          .filter(
            (p) =>
              p &&
              typeof p.id === 'string' &&
              Number.isInteger(p.x) &&
              Number.isInteger(p.y)
          )
          .map((p) => ({
            id: p.id,
            pairId: p.pairId ?? p.id,
            x: p.x,
            y: p.y,
            linkedPortalId: p.linkedPortalId ?? null,
            cooldownTurns: p.cooldownTurns ?? 2,
            remainingCooldown: p.remainingCooldown ?? 0,
          }))
      : [];
    this.portalMap = new Map(this.portals.map((p) => [`${p.x},${p.y}`, p]));
    this.portalById = new Map(this.portals.map((p) => [p.id, p]));
    this.boardEntities = [];
    this.spawns =
      spawns && spawns.p1 && spawns.p2
        ? {
            p1: { x: spawns.p1.x, y: spawns.p1.y },
            p2: { x: spawns.p2.x, y: spawns.p2.y },
          }
        : null;

    this.bots = new Map();
    this.occupiedCells = new Map(); // "x,y" => botId
  }

  isWithinBounds(x, y) {
    return (
      Number.isInteger(x) &&
      Number.isInteger(y) &&
      x >= 0 &&
      x < this.width &&
      y >= 0 &&
      y < this.height
    );
  }

  isObstacle(x, y) {
    return this.obstacleKeySet.has(`${x},${y}`);
  }

  clearObstacles() {
    const removedCount = this.obstacles.length;
    this.obstacles = [];
    this.obstacleKeySet.clear();
    return removedCount;
  }

  getTacticalTileAt(x, y) {
    return this.tacticalTileMap.get(`${x},${y}`) || null;
  }

  getPortalAt(x, y) {
    return this.portalMap.get(`${x},${y}`) || null;
  }

  getPortalById(id) {
    return this.portalById.get(id) || null;
  }

  isHighGround(pos) {
    if (!pos) return false;
    const tile = this.getTacticalTileAt(pos.x, pos.y);
    return tile?.type === 'HIGH_GROUND';
  }

  isHazard(pos) {
    if (!pos) return false;
    const tile = this.getTacticalTileAt(pos.x, pos.y);
    return tile?.type === 'HAZARD';
  }

  getDecoyAt(x, y) {
    return (
      this.boardEntities.find(
        (e) => e.type === 'DECOY' && e.x === x && e.y === y && (e.hp ?? 1) > 0
      ) || null
    );
  }

  getTrapAt(x, y, ownerIdToIgnore = null) {
    return (
      this.boardEntities.find(
        (e) =>
          e.type === 'TRAP' &&
          e.x === x &&
          e.y === y &&
          (ownerIdToIgnore === null || e.ownerId !== ownerIdToIgnore)
      ) || null
    );
  }

  hasBlockingDecoyAt(x, y) {
    return Boolean(this.getDecoyAt(x, y));
  }

  isCellFree(x, y) {
    return (
      this.isWithinBounds(x, y) &&
      !this.isObstacle(x, y) &&
      !this.occupiedCells.has(`${x},${y}`) &&
      !this.hasBlockingDecoyAt(x, y)
    );
  }

  getDistance(posA, posB) {
    return Math.abs(posA.x - posB.x) + Math.abs(posA.y - posB.y);
  }

  getLineOfSightCells(posA, posB) {
    if (
      !posA ||
      !posB ||
      !this.isWithinBounds(posA.x, posA.y) ||
      !this.isWithinBounds(posB.x, posB.y)
    ) {
      return [];
    }
    return getLineOfSightTrace(posA, posB).cells;
  }

  hasLineOfSight(posA, posB) {
    return checkLineOfSight(posA, posB, {
      width: this.width,
      height: this.height,
      isObstacle: (x, y) =>
        this.isObstacle(x, y) || this.hasBlockingDecoyAt(x, y),
    });
  }

  placeBot(bot, position) {
    if (!position || !this.isCellFree(position.x, position.y)) {
      return false;
    }

    // Libérer l'ancienne case si le bot était déjà placé
    if (this.bots.has(bot.id)) {
      const oldPos = this.bots.get(bot.id).position;
      if (oldPos) {
        this.occupiedCells.delete(`${oldPos.x},${oldPos.y}`);
      }
    }

    bot.position = { x: position.x, y: position.y };
    this.bots.set(bot.id, bot);
    this.occupiedCells.set(`${position.x},${position.y}`, bot.id);
    return true;
  }

  getBotAt(x, y) {
    const botId = this.occupiedCells.get(`${x},${y}`);
    if (botId === undefined) return null;
    return this.bots.get(botId) || null;
  }

  getBotById(id) {
    return this.bots.get(id) || null;
  }

  moveBot(botId, targetPos) {
    const bot = this.bots.get(botId);
    if (!bot || !bot.position) return false;

    if (!this.isWithinBounds(targetPos.x, targetPos.y)) return false;
    if (this.isObstacle(targetPos.x, targetPos.y)) return false;
    if (!this.isCellFree(targetPos.x, targetPos.y)) return false;

    // Déplacement orthogonal d'une seule case (distance = 1)
    const distance = this.getDistance(bot.position, targetPos);
    if (distance !== 1) return false;

    // Libérer l'ancienne case et occuper la nouvelle
    this.occupiedCells.delete(`${bot.position.x},${bot.position.y}`);
    bot.position = { x: targetPos.x, y: targetPos.y };
    this.occupiedCells.set(`${targetPos.x},${targetPos.y}`, bot.id);

    return true;
  }

  teleportBot(botId, targetPos) {
    const bot = this.bots.get(botId);
    if (!bot || !bot.position || !targetPos) return false;
    if (!this.isCellFree(targetPos.x, targetPos.y)) return false;

    this.occupiedCells.delete(`${bot.position.x},${bot.position.y}`);
    bot.position = { x: targetPos.x, y: targetPos.y };
    this.occupiedCells.set(`${targetPos.x},${targetPos.y}`, bot.id);
    return true;
  }

  forceMoveBot(botId, targetPos) {
    return this.teleportBot(botId, targetPos);
  }

  setInitialPositions(bot1, bot2, spawns = null) {
    const resolvedSpawns = spawns ?? this.spawns;
    const midY = Math.floor(this.height / 2);
    const pos1 = resolvedSpawns?.p1
      ? { x: resolvedSpawns.p1.x, y: resolvedSpawns.p1.y }
      : { x: 1, y: midY };
    const pos2 = resolvedSpawns?.p2
      ? { x: resolvedSpawns.p2.x, y: resolvedSpawns.p2.y }
      : { x: this.width - 2, y: midY };

    bot1.direction = 'EAST';
    bot2.direction = 'WEST';

    this.placeBot(bot1, pos1);
    this.placeBot(bot2, pos2);

    return {
      bot1: { ...pos1, direction: 'EAST' },
      bot2: { ...pos2, direction: 'WEST' },
    };
  }

  getSnapshot() {
    const snapshot = {
      width: this.width,
      height: this.height,
      obstacles: this.obstacles.map((o) => ({ ...o })),
      bots: Array.from(this.bots.values()).map((b) => ({
        id: b.id,
        name: b.name,
        position: b.position ? { ...b.position } : null,
        direction: b.direction || 'EAST',
        hp: b.hp,
      })),
    };
    if (this.tacticalTiles.length > 0) {
      snapshot.tacticalTiles = this.tacticalTiles.map((t) => ({ ...t }));
    }
    if (this.portals.length > 0) {
      snapshot.portals = this.portals.map((p) => ({ ...p }));
    }
    if (this.boardEntities.length > 0) {
      snapshot.boardEntities = this.boardEntities.map((e) => ({ ...e }));
    }
    return snapshot;
  }
}
