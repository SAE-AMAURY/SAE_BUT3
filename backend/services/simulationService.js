import { pool } from '../db/pool.js';
import {
  simulateMatch,
  DEFAULT_CLASSES,
  ARCHETYPES_V2,
  ACTION_COSTS,
  hasLineOfSight,
  isV2Engine,
} from './engine/index.js';

export const MAX_CODE_LENGTH = 50000;
export const MAX_MATCH_ID_LENGTH = 100;
export const MAX_CLASS_NAME_LENGTH = 50;
export const MIN_GRID_WIDTH = 4;
export const MAX_GRID_WIDTH = 20;
export const MIN_GRID_HEIGHT = 3;
export const MAX_GRID_HEIGHT = 20;
export const MIN_ROUNDS = 1;
export const MAX_ROUNDS = 200;
export const DEFAULT_MAX_ROUNDS = 50;
export const MAX_OBSTACLES = 50;
export const DEFAULT_TIMEOUT_MS =
  Number(process.env.SANDBOX_TIMEOUT_MS) || 5000;

const MOVE_DELTAS = [
  { direction: 'UP', dx: 0, dy: -1 },
  { direction: 'DOWN', dx: 0, dy: 1 },
  { direction: 'LEFT', dx: -1, dy: 0 },
  { direction: 'RIGHT', dx: 1, dy: 0 },
];

export class SimulationError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'SimulationError';
    this.statusCode = statusCode;
  }
}

function parseOptionalPositiveInt(value, fieldName) {
  if (value === undefined || value === null) {
    return null;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0 || String(num) !== String(value)) {
    throw new SimulationError(400, `Paramètre ${fieldName} invalide.`);
  }
  return num;
}

function parseBoundedInt(value, defaultValue, min, max, fieldName) {
  if (value === undefined || value === null) {
    return defaultValue;
  }
  const num = Number(value);
  if (
    !Number.isInteger(num) ||
    num < min ||
    num > max ||
    String(num) !== String(value)
  ) {
    throw new SimulationError(
      400,
      `Le paramètre ${fieldName} doit être un entier entre ${min} et ${max}.`
    );
  }
  return num;
}

function normalizeBotName(rawName, fallback) {
  if (rawName === undefined || rawName === null) {
    return fallback;
  }
  if (typeof rawName !== 'string') {
    throw new SimulationError(400, 'Le nom du bot doit être une chaîne.');
  }
  const trimmed = rawName.trim();
  if (!trimmed) {
    return fallback;
  }
  if (trimmed.length > 50) {
    throw new SimulationError(
      400,
      'Le nom du bot ne doit pas dépasser 50 caractères.'
    );
  }
  return trimmed;
}

function validateBotCode(rawCode, label) {
  if (typeof rawCode !== 'string' || !rawCode.trim()) {
    throw new SimulationError(400, `Le code de ${label} est obligatoire.`);
  }
  if (rawCode.length > MAX_CODE_LENGTH) {
    throw new SimulationError(
      400,
      `Le code de ${label} dépasse la taille maximale (${MAX_CODE_LENGTH} caractères).`
    );
  }
  return rawCode;
}

function validateObstacles(rawObstacles, gridWidth, gridHeight) {
  if (rawObstacles === undefined || rawObstacles === null) {
    return [];
  }
  if (!Array.isArray(rawObstacles)) {
    throw new SimulationError(400, 'La liste des obstacles est invalide.');
  }
  if (rawObstacles.length > MAX_OBSTACLES) {
    throw new SimulationError(
      400,
      `Le nombre maximal d'obstacles est limité à ${MAX_OBSTACLES}.`
    );
  }

  const spawnY = Math.floor(gridHeight / 2);
  const spawn1Key = `1,${spawnY}`;
  const spawn2Key = `${gridWidth - 2},${spawnY}`;

  return rawObstacles.map((obs) => {
    if (!obs || typeof obs !== 'object') {
      throw new SimulationError(400, 'Format d’obstacle invalide.');
    }
    const { x, y } = obs;
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      x >= gridWidth ||
      y < 0 ||
      y >= gridHeight
    ) {
      throw new SimulationError(
        400,
        'Coordonnées d’obstacle hors des limites de la grille.'
      );
    }
    const key = `${x},${y}`;
    if (key === spawn1Key || key === spawn2Key) {
      throw new SimulationError(
        400,
        'Un obstacle ne peut pas recouvrir une case de départ.'
      );
    }
    return { x, y };
  });
}

/**
 * Valide et normalise le payload de simulation (format structuré ou plat).
 */
export function normalizeSimulationPayload(rawBody) {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new SimulationError(400, 'Corps de requête de simulation invalide.');
  }

  const bot1Input =
    rawBody.bot1 && typeof rawBody.bot1 === 'object'
      ? rawBody.bot1
      : {
          code: rawBody.code1,
          name: rawBody.name1,
          class_id: rawBody.class1_id ?? rawBody.classId1,
          class: rawBody.class1,
        };

  const bot2Input =
    rawBody.bot2 && typeof rawBody.bot2 === 'object'
      ? rawBody.bot2
      : {
          code: rawBody.code2,
          name: rawBody.name2,
          class_id: rawBody.class2_id ?? rawBody.classId2,
          class: rawBody.class2,
        };

  const opts =
    rawBody.options && typeof rawBody.options === 'object'
      ? rawBody.options
      : rawBody;

  const gridWidth = parseBoundedInt(
    opts.gridWidth ?? opts.grid_width,
    10,
    MIN_GRID_WIDTH,
    MAX_GRID_WIDTH,
    'gridWidth'
  );
  const gridHeight = parseBoundedInt(
    opts.gridHeight ?? opts.grid_height,
    6,
    MIN_GRID_HEIGHT,
    MAX_GRID_HEIGHT,
    'gridHeight'
  );
  const maxRounds = parseBoundedInt(
    opts.maxRounds ?? opts.max_rounds,
    DEFAULT_MAX_ROUNDS,
    MIN_ROUNDS,
    MAX_ROUNDS,
    'maxRounds'
  );
  const obstacles = validateObstacles(opts.obstacles, gridWidth, gridHeight);
  const rawMatchId = opts.matchId ?? opts.match_id;
  let matchId = null;
  if (rawMatchId !== undefined && rawMatchId !== null) {
    if (typeof rawMatchId !== 'string') {
      throw new SimulationError(400, 'Paramètre matchId invalide.');
    }
    const trimmedMatchId = rawMatchId.trim();
    if (trimmedMatchId.length > MAX_MATCH_ID_LENGTH) {
      throw new SimulationError(
        400,
        `Le paramètre matchId ne doit pas dépasser ${MAX_MATCH_ID_LENGTH} caractères.`
      );
    }
    matchId = trimmedMatchId || null;
  }

  const extractBotConfig = (input, label, defaultName) => {
    const code = validateBotCode(input?.code, label);
    const name = normalizeBotName(input?.name, defaultName);
    const classId = parseOptionalPositiveInt(
      input?.class_id ?? input?.classId,
      `${label}.class_id`
    );
    const rawClass = input?.class ?? input?.className;
    let className = null;
    if (rawClass !== undefined && rawClass !== null) {
      if (typeof rawClass !== 'string' || !rawClass.trim()) {
        throw new SimulationError(
          400,
          `Le nom de classe de ${label} est invalide.`
        );
      }
      className = rawClass.trim();
      if (className.length > MAX_CLASS_NAME_LENGTH) {
        throw new SimulationError(
          400,
          `Le nom de classe de ${label} ne doit pas dépasser ${MAX_CLASS_NAME_LENGTH} caractères.`
        );
      }
    }
    let loadout = null;
    if (Array.isArray(input?.loadout)) {
      loadout = input.loadout
        .filter((s) => typeof s === 'string' && s.trim())
        .map((s) => s.trim().toLowerCase());
    }
    return {
      code,
      name,
      classId,
      className,
      ...(loadout ? { loadout } : {}),
    };
  };

  const gridOptions = {
    width: gridWidth,
    height: gridHeight,
    obstacles,
  };
  if (typeof opts.template === 'string' && opts.template.trim()) {
    gridOptions.template = opts.template.trim();
  }
  if (opts.spawns && typeof opts.spawns === 'object') {
    gridOptions.spawns = opts.spawns;
  }
  if (Array.isArray(opts.portals)) {
    gridOptions.portals = opts.portals;
  }
  if (Array.isArray(opts.tacticalTiles)) {
    gridOptions.tacticalTiles = opts.tacticalTiles;
  }

  const rawEngineVersion = rawBody.engineVersion ?? opts.engineVersion ?? null;
  const engineVersion =
    typeof rawEngineVersion === 'string' && rawEngineVersion.trim()
      ? rawEngineVersion.trim()
      : null;
  const rawMapSeed = rawBody.mapSeed ?? opts.mapSeed ?? null;
  const mapSeed =
    rawMapSeed !== null && rawMapSeed !== undefined ? rawMapSeed : null;
  const rawModifiers = rawBody.modifiers ?? opts.modifiers ?? null;
  const modifiers =
    rawModifiers &&
    typeof rawModifiers === 'object' &&
    !Array.isArray(rawModifiers)
      ? rawModifiers
      : null;
  const rawApiPolymorphism =
    rawBody.apiPolymorphism ?? opts.apiPolymorphism ?? null;
  const apiPolymorphism =
    rawApiPolymorphism &&
    typeof rawApiPolymorphism === 'object' &&
    !Array.isArray(rawApiPolymorphism) &&
    rawApiPolymorphism.enabled === true
      ? rawApiPolymorphism
      : null;

  return {
    bot1: extractBotConfig(bot1Input, 'bot1', 'Bot 1'),
    bot2: extractBotConfig(bot2Input, 'bot2', 'Bot 2'),
    gridOptions,
    maxRounds,
    matchId,
    ...(engineVersion ? { engineVersion } : {}),
    ...(mapSeed !== null ? { mapSeed } : {}),
    ...(modifiers ? { modifiers } : {}),
    ...(apiPolymorphism ? { apiPolymorphism } : {}),
  };
}

/**
 * Analyse statiquement le script d'un bot sans jamais l'exécuter sur l'hôte.
 */
export function parseBotStrategy(code) {
  if (typeof code !== 'string') {
    return 'AGGRESSIVE';
  }

  const stripped = code
    .replace(/#.*$/gm, '')
    .replace(/\/\/.*$/gm, '')
    .toLowerCase();

  const hasKiteKeyword =
    /\b(retreat|flee|kite|keep_distance|snipe|defend|shield)\b/.test(stripped);
  if (hasKiteKeyword) {
    return 'KITE';
  }

  const hasActiveKeyword =
    /\b(attack|move|charge|snipe|approach|nearest_enemy|retreat|flee|kite)\b/.test(
      stripped
    );
  const hasPassiveKeyword = /\b(wait|pass)\b/.test(stripped);
  if (hasPassiveKeyword && !hasActiveKeyword) {
    return 'PASSIVE';
  }

  return 'AGGRESSIVE';
}

function manhattanDistance(posA, posB) {
  return Math.abs(posA.x - posB.x) + Math.abs(posA.y - posB.y);
}

function squaredEuclideanDistance(posA, posB) {
  const dx = posA.x - posB.x;
  const dy = posA.y - posB.y;
  return dx * dx + dy * dy;
}

function buildGridOccupancy(grid) {
  const obstacleSet = new Set(
    (grid.obstacles || []).map((o) => `${o.x},${o.y}`)
  );
  const occupiedSet = new Set(
    (grid.bots || [])
      .filter((b) => b.position)
      .map((b) => `${b.position.x},${b.position.y}`)
  );
  return { obstacleSet, occupiedSet };
}

function canSeeFrom(pos, opponentPos, grid, obstacleSet) {
  return hasLineOfSight(pos, opponentPos, {
    width: grid.width,
    height: grid.height,
    isObstacle: (x, y) => obstacleSet.has(`${x},${y}`),
  });
}

function findBestMove(self, opponent, grid, mode) {
  if (!self?.position || !opponent?.position || !grid) {
    return null;
  }

  const currentDist = manhattanDistance(self.position, opponent.position);
  const { obstacleSet, occupiedSet } = buildGridOccupancy(grid);

  let bestDirection = null;
  let bestScore = currentDist;
  let bestTieBreaker = null;

  for (const candidate of MOVE_DELTAS) {
    const nx = self.position.x + candidate.dx;
    const ny = self.position.y + candidate.dy;

    if (nx < 0 || nx >= grid.width || ny < 0 || ny >= grid.height) {
      continue;
    }
    const key = `${nx},${ny}`;
    if (obstacleSet.has(key) || occupiedSet.has(key)) {
      continue;
    }

    const nextPos = { x: nx, y: ny };
    const nextDist = manhattanDistance(nextPos, opponent.position);
    const nextEuclidSq = squaredEuclideanDistance(nextPos, opponent.position);

    if (
      mode === 'APPROACH' &&
      nextDist < currentDist &&
      (bestDirection === null ||
        nextDist < bestScore ||
        (nextDist === bestScore && nextEuclidSq < bestTieBreaker))
    ) {
      bestScore = nextDist;
      bestTieBreaker = nextEuclidSq;
      bestDirection = candidate.direction;
    } else if (
      mode === 'RETREAT' &&
      nextDist > currentDist &&
      (bestDirection === null ||
        nextDist > bestScore ||
        (nextDist === bestScore && nextEuclidSq > bestTieBreaker))
    ) {
      bestScore = nextDist;
      bestTieBreaker = nextEuclidSq;
      bestDirection = candidate.direction;
    }
  }

  return bestDirection;
}

function findLineOfSightMove(self, opponent, grid) {
  if (!self?.position || !opponent?.position || !grid) {
    return null;
  }

  const { obstacleSet, occupiedSet } = buildGridOccupancy(grid);
  let bestDirection = null;
  let bestDist = Infinity;

  for (const candidate of MOVE_DELTAS) {
    const nx = self.position.x + candidate.dx;
    const ny = self.position.y + candidate.dy;

    if (nx < 0 || nx >= grid.width || ny < 0 || ny >= grid.height) {
      continue;
    }
    const key = `${nx},${ny}`;
    if (obstacleSet.has(key) || occupiedSet.has(key)) {
      continue;
    }

    const nextPos = { x: nx, y: ny };
    if (!canSeeFrom(nextPos, opponent.position, grid, obstacleSet)) {
      continue;
    }

    const nextDist = manhattanDistance(nextPos, opponent.position);
    if (nextDist < bestDist) {
      bestDist = nextDist;
      bestDirection = candidate.direction;
    }
  }

  return bestDirection;
}

/**
 * Construit une fonction de décision déterministe et garantie terminale.
 */
export function createDecisionFn(strategy = 'AGGRESSIVE') {
  return ({ self, opponent, grid }) => {
    if (!opponent || !opponent.isAlive || self.ap <= 0) {
      return { type: 'PASS' };
    }

    if (strategy === 'PASSIVE') {
      return { type: 'PASS' };
    }

    const dist = manhattanDistance(self.position, opponent.position);
    const { obstacleSet } = buildGridOccupancy(grid);
    const hasLos = canSeeFrom(
      self.position,
      opponent.position,
      grid,
      obstacleSet
    );

    if (strategy === 'KITE') {
      if (dist <= self.range && hasLos && self.ap >= ACTION_COSTS.ATTACK) {
        return { type: 'ATTACK' };
      }
      if (dist <= self.range && !hasLos && self.ap >= ACTION_COSTS.MOVE) {
        const losDir = findLineOfSightMove(self, opponent, grid);
        if (losDir) {
          return { type: 'MOVE', direction: losDir };
        }
      }
      if (dist < self.range && self.ap >= ACTION_COSTS.MOVE) {
        const retreatDir = findBestMove(self, opponent, grid, 'RETREAT');
        if (retreatDir) {
          return { type: 'MOVE', direction: retreatDir };
        }
      }
      if (dist > self.range && self.ap >= ACTION_COSTS.MOVE) {
        const approachDir =
          findBestMove(self, opponent, grid, 'APPROACH') ||
          findLineOfSightMove(self, opponent, grid);
        if (approachDir) {
          return { type: 'MOVE', direction: approachDir };
        }
      }
      return { type: 'PASS' };
    }

    if (dist <= self.range && hasLos && self.ap >= ACTION_COSTS.ATTACK) {
      return { type: 'ATTACK' };
    }
    if (dist <= self.range && !hasLos && self.ap >= ACTION_COSTS.MOVE) {
      const losDir = findLineOfSightMove(self, opponent, grid);
      if (losDir) {
        return { type: 'MOVE', direction: losDir };
      }
    }
    if (dist > self.range && self.ap >= ACTION_COSTS.MOVE) {
      const approachDir =
        findBestMove(self, opponent, grid, 'APPROACH') ||
        findLineOfSightMove(self, opponent, grid);
      if (approachDir) {
        return { type: 'MOVE', direction: approachDir };
      }
    }
    return { type: 'PASS' };
  };
}

function mapClassRow(row, v2 = false) {
  const mapped = {
    name: row.name,
    maxHp: row.base_health,
    hp: row.base_health,
    range: row.base_range,
    damage: row.base_damage,
    maxAp: row.base_action_points ?? (row.name === 'Tank' ? 2 : 3),
  };
  if (v2) {
    const arch = ARCHETYPES_V2[row.name];
    mapped.maxAp = row.base_action_points ?? arch?.baseAp ?? 6;
    mapped.maxMp = row.base_movement_points ?? arch?.baseMp ?? 3;
  }
  return mapped;
}

function findDefaultClass(className, v2 = false) {
  const lower = className.toLowerCase();
  if (v2) {
    const v2Key = Object.keys(ARCHETYPES_V2).find(
      (k) => k.toLowerCase() === lower
    );
    if (v2Key) {
      const arch = ARCHETYPES_V2[v2Key];
      return {
        name: arch.name,
        maxHp: arch.baseHealth,
        hp: arch.baseHealth,
        range: arch.baseRange,
        damage: arch.baseDamage,
        maxAp: arch.baseAp,
        maxMp: arch.baseMp,
      };
    }
  }
  const key = Object.keys(DEFAULT_CLASSES).find(
    (k) => k.toLowerCase() === lower
  );
  if (!key) {
    return null;
  }
  const cls = DEFAULT_CLASSES[key];
  return {
    name: cls.name,
    maxHp: cls.baseHealth,
    hp: cls.baseHealth,
    range: cls.baseRange,
    damage: cls.baseDamage,
    maxAp: cls.name === 'Tank' ? 2 : 3,
  };
}

/**
 * Résout les statistiques d'une classe via PostgreSQL ou les classes de base.
 */
export async function resolveBotClass(
  db,
  { classId, className },
  engineVersion = null
) {
  const v2 = isV2Engine(engineVersion);
  const cols = v2
    ? 'class_id, name, base_health, base_range, base_damage, base_action_points, base_movement_points'
    : 'class_id, name, base_health, base_range, base_damage, base_action_points';

  if (classId !== null && classId !== undefined) {
    const result = await db.query(
      `SELECT ${cols}
       FROM class
       WHERE class_id = $1`,
      [classId]
    );
    if (result.rows.length === 0) {
      throw new SimulationError(404, 'Classe introuvable.');
    }
    return mapClassRow(result.rows[0], v2);
  }

  if (className) {
    const defaultStats = findDefaultClass(className, v2);
    if (defaultStats) {
      return defaultStats;
    }

    const result = await db.query(
      `SELECT ${cols}
       FROM class
       WHERE LOWER(name) = LOWER($1)`,
      [className]
    );
    if (result.rows.length === 0) {
      throw new SimulationError(404, 'Classe introuvable.');
    }
    return mapClassRow(result.rows[0], v2);
  }

  return findDefaultClass('Guerrier', v2);
}

async function runWithTimeout(taskPromise, timeoutMs) {
  let timer = null;
  try {
    return await Promise.race([
      taskPromise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new SimulationError(
              504,
              'La simulation a dépassé le délai maximal autorisé.'
            )
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Construit le service de simulation injectable (moteur interne ou sandbox future).
 */
export function createSimulationService({
  db = pool,
  simulate = simulateMatch,
  sandboxRunner = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  return {
    async runSimulation(rawPayload) {
      const normalized = normalizeSimulationPayload(rawPayload);

      const engineVersion = normalized.engineVersion ?? null;
      const [classStats1, classStats2] = await Promise.all([
        resolveBotClass(db, normalized.bot1, engineVersion),
        resolveBotClass(db, normalized.bot2, engineVersion),
      ]);

      const bot1 = {
        id: 'bot1',
        name: normalized.bot1.name,
        class: classStats1.name,
        maxHp: classStats1.maxHp,
        hp: classStats1.hp,
        range: classStats1.range,
        damage: classStats1.damage,
        maxAp: classStats1.maxAp,
        ...(classStats1.maxMp !== undefined
          ? { maxMp: classStats1.maxMp }
          : {}),
        ...(normalized.bot1.loadout
          ? { loadout: normalized.bot1.loadout }
          : {}),
      };

      const bot2 = {
        id: 'bot2',
        name: normalized.bot2.name,
        class: classStats2.name,
        maxHp: classStats2.maxHp,
        hp: classStats2.hp,
        range: classStats2.range,
        damage: classStats2.damage,
        maxAp: classStats2.maxAp,
        ...(classStats2.maxMp !== undefined
          ? { maxMp: classStats2.maxMp }
          : {}),
        ...(normalized.bot2.loadout
          ? { loadout: normalized.bot2.loadout }
          : {}),
      };

      let result;
      let mode;
      const v2Extras = {
        ...(engineVersion ? { engineVersion } : {}),
        ...(normalized.mapSeed !== undefined
          ? { mapSeed: normalized.mapSeed }
          : {}),
        ...(normalized.modifiers ? { modifiers: normalized.modifiers } : {}),
        ...(normalized.apiPolymorphism
          ? { apiPolymorphism: normalized.apiPolymorphism }
          : {}),
      };

      if (typeof sandboxRunner === 'function') {
        mode = 'sandbox';
        result = await runWithTimeout(
          Promise.resolve(
            sandboxRunner({
              bot1,
              bot2,
              code1: normalized.bot1.code,
              code2: normalized.bot2.code,
              gridOptions: normalized.gridOptions,
              matchId: normalized.matchId,
              maxRounds: normalized.maxRounds,
              ...v2Extras,
            })
          ),
          timeoutMs
        );
      } else {
        mode = 'internal';
        const decisionFn1 = createDecisionFn(
          parseBotStrategy(normalized.bot1.code)
        );
        const decisionFn2 = createDecisionFn(
          parseBotStrategy(normalized.bot2.code)
        );
        result = await runWithTimeout(
          Promise.resolve(
            simulate({
              bot1,
              bot2,
              gridOptions: normalized.gridOptions,
              matchId: normalized.matchId,
              maxRounds: normalized.maxRounds,
              decisionFn1,
              decisionFn2,
              ...v2Extras,
            })
          ),
          timeoutMs
        );
      }

      return {
        matchId: result.log?.metadata?.matchId ?? normalized.matchId,
        mode,
        winner: result.winner
          ? {
              id: result.winner.id,
              name: result.winner.name,
              class: result.winner.class,
              hp: result.winner.hp,
            }
          : null,
        finishReason: result.finishReason || result.log?.result?.reason || null,
        log: result.log,
      };
    },
  };
}
