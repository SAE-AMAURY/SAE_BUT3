/**
 * Générateur de cartes et d'obstacles symétriques pour CodeArena (Issue #99).
 * Garantit symétrie, spawns dégagés et connectivité BFS entre les deux bots.
 */

export const DEFAULT_MAP_DIMENSIONS = Object.freeze({ width: 10, height: 6 });
const VALID_SYMMETRIES = new Set(['central', 'horizontal']);
const ORTHOGONAL_DIRS = Object.freeze([
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
]);

function pointKey(point) {
  return `${point.x},${point.y}`;
}

function sortObstacles(obstacles) {
  return [...obstacles].sort((a, b) => a.y - b.y || a.x - b.x);
}

function buildObstacleSet(obstacles = []) {
  const set = new Set();
  for (const obs of obstacles) {
    if (obs && Number.isInteger(obs.x) && Number.isInteger(obs.y)) {
      set.add(pointKey(obs));
    }
  }
  return set;
}

function isWithinGrid(point, width, height) {
  return (
    Boolean(point) &&
    Number.isInteger(point.x) &&
    Number.isInteger(point.y) &&
    point.x >= 0 &&
    point.x < width &&
    point.y >= 0 &&
    point.y < height
  );
}

function assertValidDimensions(width, height) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 4 ||
    height < 3
  ) {
    throw new Error(
      'Dimensions de carte invalides (minimum requis : width >= 4 et height >= 3).'
    );
  }
}

/**
 * Retourne les positions de spawn par défaut alignées sur Grid.setInitialPositions.
 */
export function getDefaultSpawns(width = 10, height = 6) {
  assertValidDimensions(width, height);
  const midY = Math.floor(height / 2);
  return {
    spawn1: { x: 1, y: midY },
    spawn2: { x: width - 2, y: midY },
  };
}

/**
 * Calcule le point symétrique selon le mode demandé ('central' ou 'horizontal').
 */
export function getSymmetricPoint(point, width, height, symmetry = 'central') {
  if (!VALID_SYMMETRIES.has(symmetry)) {
    throw new Error(`Type de symétrie invalide : ${symmetry}`);
  }
  if (symmetry === 'horizontal') {
    return { x: width - 1 - point.x, y: point.y };
  }
  return { x: width - 1 - point.x, y: height - 1 - point.y };
}

/**
 * Vérifie via BFS l'existence d'un chemin orthogonal libre entre start et goal.
 */
export function hasValidPath({
  width,
  height,
  obstacles = [],
  start,
  goal,
} = {}) {
  if (
    !isWithinGrid(start, width, height) ||
    !isWithinGrid(goal, width, height)
  ) {
    return false;
  }

  const obstacleSet = buildObstacleSet(obstacles);
  if (obstacleSet.has(pointKey(start)) || obstacleSet.has(pointKey(goal))) {
    return false;
  }

  if (start.x === goal.x && start.y === goal.y) {
    return true;
  }

  const visited = new Set([pointKey(start)]);
  const queue = [start];

  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    for (const dir of ORTHOGONAL_DIRS) {
      const next = { x: current.x + dir.dx, y: current.y + dir.dy };
      if (!isWithinGrid(next, width, height)) {
        continue;
      }
      const key = pointKey(next);
      if (obstacleSet.has(key) || visited.has(key)) {
        continue;
      }
      if (next.x === goal.x && next.y === goal.y) {
        return true;
      }
      visited.add(key);
      queue.push(next);
    }
  }

  return false;
}

/**
 * Vérifie si la liste d'obstacles respecte strictement la symétrie choisie.
 */
export function isSymmetricMap({
  width,
  height,
  obstacles = [],
  symmetry = 'central',
} = {}) {
  if (!VALID_SYMMETRIES.has(symmetry)) {
    return false;
  }

  const obstacleSet = buildObstacleSet(obstacles);
  for (const obs of obstacles) {
    if (!isWithinGrid(obs, width, height)) {
      return false;
    }
    const sym = getSymmetricPoint(obs, width, height, symmetry);
    if (!obstacleSet.has(pointKey(sym))) {
      return false;
    }
  }
  return true;
}

function hasFreeNeighbor(point, width, height, obstacleSet) {
  return ORTHOGONAL_DIRS.some((dir) => {
    const neighbor = { x: point.x + dir.dx, y: point.y + dir.dy };
    return (
      isWithinGrid(neighbor, width, height) &&
      !obstacleSet.has(pointKey(neighbor))
    );
  });
}

/**
 * Valide intégralement une carte tactique (bornes, spawns, symétrie, connectivité BFS).
 */
export function validateTacticalMap({
  width,
  height,
  obstacles = [],
  symmetry = 'central',
} = {}) {
  assertValidDimensions(width, height);
  if (!VALID_SYMMETRIES.has(symmetry)) {
    return { valid: false, reason: 'INVALID_SYMMETRY' };
  }

  for (const obs of obstacles) {
    if (!isWithinGrid(obs, width, height)) {
      return { valid: false, reason: 'OUT_OF_BOUNDS' };
    }
  }

  const { spawn1, spawn2 } = getDefaultSpawns(width, height);
  const obstacleSet = buildObstacleSet(obstacles);

  if (obstacleSet.has(pointKey(spawn1)) || obstacleSet.has(pointKey(spawn2))) {
    return { valid: false, reason: 'SPAWN_BLOCKED' };
  }

  if (!isSymmetricMap({ width, height, obstacles, symmetry })) {
    return { valid: false, reason: 'NOT_SYMMETRIC' };
  }

  if (
    !hasFreeNeighbor(spawn1, width, height, obstacleSet) ||
    !hasFreeNeighbor(spawn2, width, height, obstacleSet)
  ) {
    return { valid: false, reason: 'SPAWN_BOXED_IN' };
  }

  if (
    !hasValidPath({
      width,
      height,
      obstacles,
      start: spawn1,
      goal: spawn2,
    })
  ) {
    return { valid: false, reason: 'NO_VALID_PATH' };
  }

  return { valid: true, reason: null };
}

export const MAP_PRESETS = Object.freeze({
  open_arena: {
    width: 10,
    height: 6,
    symmetry: 'central',
    obstacles: [],
  },
  twin_pillars: {
    width: 10,
    height: 6,
    symmetry: 'central',
    obstacles: sortObstacles([
      { x: 3, y: 1 },
      { x: 6, y: 4 },
      { x: 3, y: 2 },
      { x: 6, y: 3 },
      { x: 4, y: 1 },
      { x: 5, y: 4 },
    ]),
  },
  central_fortress: {
    width: 10,
    height: 6,
    symmetry: 'central',
    obstacles: sortObstacles([
      { x: 3, y: 2 },
      { x: 6, y: 3 },
      { x: 4, y: 1 },
      { x: 5, y: 4 },
      { x: 4, y: 2 },
      { x: 5, y: 3 },
    ]),
  },
  corridors: {
    width: 10,
    height: 6,
    symmetry: 'central',
    obstacles: sortObstacles([
      { x: 2, y: 1 },
      { x: 7, y: 4 },
      { x: 2, y: 2 },
      { x: 7, y: 3 },
      { x: 4, y: 0 },
      { x: 5, y: 5 },
      { x: 4, y: 4 },
      { x: 5, y: 1 },
    ]),
  },
});

function hashSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return seed >>> 0;
  }
  const str = String(seed ?? 'codearena');
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * PRNG déterministe Mulberry32 pur (sans dépendance externe).
 */
export function createSeededRng(seed) {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildProtectedSpawnSet(width, height, symmetry) {
  const { spawn1, spawn2 } = getDefaultSpawns(width, height);
  const protectedPoints = [
    spawn1,
    spawn2,
    getSymmetricPoint(spawn1, width, height, symmetry),
    getSymmetricPoint(spawn2, width, height, symmetry),
  ];
  return new Set(protectedPoints.map(pointKey));
}

function buildSymmetricPairs(width, height, symmetry, protectedSet) {
  const seen = new Set();
  const pairs = [];

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = { x, y };
      const k1 = pointKey(p);
      if (seen.has(k1)) continue;

      const sym = getSymmetricPoint(p, width, height, symmetry);
      const k2 = pointKey(sym);
      seen.add(k1);
      seen.add(k2);

      if (protectedSet.has(k1) || protectedSet.has(k2)) {
        continue;
      }

      pairs.push(k1 === k2 ? [p] : [p, sym]);
    }
  }

  return pairs;
}

/**
 * Génère une carte tactique symétrique garantie connexe (BFS) avec spawns dégagés.
 */
export function generateSymmetricMap({
  width = DEFAULT_MAP_DIMENSIONS.width,
  height = DEFAULT_MAP_DIMENSIONS.height,
  obstacleRatio = 0.15,
  obstacleCount = null,
  symmetry = 'central',
  preset = null,
  seed = null,
} = {}) {
  if (preset !== null && preset !== undefined) {
    const selected = MAP_PRESETS[preset];
    if (!selected) {
      throw new Error(`Preset de carte inconnu : ${preset}`);
    }
    return {
      width: selected.width,
      height: selected.height,
      symmetry: selected.symmetry,
      obstacles: selected.obstacles.map((obs) => ({ ...obs })),
      preset,
      seed,
      spawns: getDefaultSpawns(selected.width, selected.height),
    };
  }

  assertValidDimensions(width, height);
  if (!VALID_SYMMETRIES.has(symmetry)) {
    throw new Error(`Type de symétrie invalide : ${symmetry}`);
  }
  if (
    typeof obstacleRatio !== 'number' ||
    Number.isNaN(obstacleRatio) ||
    obstacleRatio < 0 ||
    obstacleRatio > 0.4
  ) {
    throw new Error('Le ratio d’obstacles doit être compris entre 0 et 0.4.');
  }

  const targetCount =
    obstacleCount !== null && obstacleCount !== undefined
      ? Math.max(0, Math.floor(obstacleCount))
      : Math.floor(width * height * obstacleRatio);

  const spawns = getDefaultSpawns(width, height);
  const protectedSet = buildProtectedSpawnSet(width, height, symmetry);
  const pairs = buildSymmetricPairs(width, height, symmetry, protectedSet);

  const rng =
    seed !== null && seed !== undefined ? createSeededRng(seed) : Math.random;

  for (let i = pairs.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
  }

  const obstacles = [];
  const obstacleSet = new Set();

  for (const pair of pairs) {
    if (obstacles.length >= targetCount) {
      break;
    }

    for (const pt of pair) {
      obstacles.push(pt);
      obstacleSet.add(pointKey(pt));
    }

    const validNeighbors =
      hasFreeNeighbor(spawns.spawn1, width, height, obstacleSet) &&
      hasFreeNeighbor(spawns.spawn2, width, height, obstacleSet);
    const connected =
      validNeighbors &&
      hasValidPath({
        width,
        height,
        obstacles,
        start: spawns.spawn1,
        goal: spawns.spawn2,
      });

    if (!connected) {
      for (let k = 0; k < pair.length; k += 1) {
        const removed = obstacles.pop();
        obstacleSet.delete(pointKey(removed));
      }
    }
  }

  return {
    width,
    height,
    symmetry,
    obstacles: sortObstacles(obstacles),
    preset: null,
    seed,
    spawns,
  };
}
