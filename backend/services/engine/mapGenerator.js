import { hashSeed, createSeededRng } from './prng.js';

export { createSeededRng };

/**
 * Générateur de cartes et d'obstacles symétriques pour CodeArena (Issue #99 / #146).
 * Garantit symétrie, spawns dégagés et connectivité BFS entre les deux bots.
 */

export const DEFAULT_MAP_DIMENSIONS = Object.freeze({ width: 10, height: 6 });

export const V2_MAP_LIMITS = Object.freeze({
  minWidth: 14,
  maxWidth: 16,
  minHeight: 10,
  maxHeight: 12,
  defaultWidth: 14,
  defaultHeight: 10,
});

export const V2_MAP_TEMPLATES = Object.freeze({
  open_arena: Object.freeze({ ratioPct: 10 }),
  corridors: Object.freeze({ ratioPct: 19 }),
  central_pillars: Object.freeze({ ratioPct: 15 }),
  diagonals: Object.freeze({ ratioPct: 16 }),
});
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

/**
 * Retourne les positions de spawn par défaut des cartes v2.0 (coins opposés).
 */
export function getV2DefaultSpawns(
  width = V2_MAP_LIMITS.defaultWidth,
  height = V2_MAP_LIMITS.defaultHeight
) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < V2_MAP_LIMITS.minWidth ||
    width > V2_MAP_LIMITS.maxWidth ||
    height < V2_MAP_LIMITS.minHeight ||
    height > V2_MAP_LIMITS.maxHeight
  ) {
    throw new Error(
      `Dimensions de carte v2 invalides (attendu ${V2_MAP_LIMITS.minWidth}-${V2_MAP_LIMITS.maxWidth} x ${V2_MAP_LIMITS.minHeight}-${V2_MAP_LIMITS.maxHeight}).`
    );
  }

  return {
    p1: { x: 0, y: 0 },
    p2: { x: width - 1, y: height - 1 },
  };
}

function buildV2ProtectedSet(spawns, width, height) {
  const protectedKeys = new Set();
  for (const spawn of [spawns.p1, spawns.p2]) {
    protectedKeys.add(pointKey(spawn));
    for (const dir of ORTHOGONAL_DIRS) {
      const neighbor = { x: spawn.x + dir.dx, y: spawn.y + dir.dy };
      if (isWithinGrid(neighbor, width, height)) {
        protectedKeys.add(pointKey(neighbor));
      }
    }
  }
  return protectedKeys;
}

function isPreferredV2Cell(point, width, height, template) {
  const { x, y } = point;
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;

  if (template === 'open_arena') {
    return (
      Math.abs(x - cx) >= 1.5 && Math.abs(y - cy) >= 1.5 && (x + y) % 2 === 0
    );
  }
  if (template === 'corridors') {
    return y % 2 === 1 && x >= 2 && x <= width - 3;
  }
  if (template === 'central_pillars') {
    return (
      Math.abs(x - cx) <= 4 &&
      Math.abs(y - cy) <= 3 &&
      x % 2 === 1 &&
      y % 2 === 1
    );
  }
  if (template === 'diagonals') {
    const mainDiag = Math.abs(x * height - y * width) <= width;
    const antiDiag = Math.abs(x * height - (height - 1 - y) * width) <= width;
    return mainDiag || antiDiag;
  }
  return false;
}

function shuffleWithRng(items, rng) {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}

/**
 * Génère une carte symétrique v2.0 (14x10 à 16x12) déterministe via PRNG Mulberry32.
 * Parité bit-à-bit avec sandbox/judge/map_generator.py (Issue #146).
 */
export function generateV2Map({
  width = V2_MAP_LIMITS.defaultWidth,
  height = V2_MAP_LIMITS.defaultHeight,
  template = 'central_pillars',
  mapSeed = 1,
} = {}) {
  const spawns = getV2DefaultSpawns(width, height);
  const templateCfg = V2_MAP_TEMPLATES[template];
  if (!templateCfg) {
    throw new Error(`Gabarit de carte v2 inconnu : ${template}`);
  }

  const numericSeed = hashSeed(mapSeed);
  const rng = createSeededRng(numericSeed);
  const targetCount = Math.floor((width * height * templateCfg.ratioPct) / 100);
  const protectedKeys = buildV2ProtectedSet(spawns, width, height);

  const seen = new Set();
  const preferredPairs = [];
  const fallbackPairs = [];

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = { x, y };
      const k1 = pointKey(p);
      if (seen.has(k1)) {
        continue;
      }

      const sym = getSymmetricPoint(p, width, height, 'central');
      const k2 = pointKey(sym);
      seen.add(k1);
      seen.add(k2);

      if (protectedKeys.has(k1) || protectedKeys.has(k2)) {
        continue;
      }

      const pair = k1 === k2 ? [p] : [p, sym];
      if (isPreferredV2Cell(p, width, height, template)) {
        preferredPairs.push(pair);
      } else {
        fallbackPairs.push(pair);
      }
    }
  }

  shuffleWithRng(preferredPairs, rng);
  shuffleWithRng(fallbackPairs, rng);

  const orderedPairs = [...preferredPairs, ...fallbackPairs];
  const obstacles = [];
  const obstacleSet = new Set();

  for (const pair of orderedPairs) {
    if (obstacles.length >= targetCount) {
      break;
    }

    for (const pt of pair) {
      obstacles.push(pt);
      obstacleSet.add(pointKey(pt));
    }

    const connected =
      hasFreeNeighbor(spawns.p1, width, height, obstacleSet) &&
      hasFreeNeighbor(spawns.p2, width, height, obstacleSet) &&
      hasValidPath({
        width,
        height,
        obstacles,
        start: spawns.p1,
        goal: spawns.p2,
      });

    if (!connected) {
      for (let k = 0; k < pair.length; k += 1) {
        const removed = obstacles.pop();
        obstacleSet.delete(pointKey(removed));
      }
    }
  }

  const freePairs = [];
  const freeSeen = new Set();
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const p = { x, y };
      const k1 = pointKey(p);
      if (freeSeen.has(k1)) {
        continue;
      }
      const sym = getSymmetricPoint(p, width, height, 'central');
      const k2 = pointKey(sym);
      freeSeen.add(k1);
      freeSeen.add(k2);
      if (
        protectedKeys.has(k1) ||
        protectedKeys.has(k2) ||
        obstacleSet.has(k1) ||
        obstacleSet.has(k2)
      ) {
        continue;
      }
      if (k1 !== k2) {
        freePairs.push([p, sym]);
      }
    }
  }

  shuffleWithRng(freePairs, rng);

  const usedDynamicKeys = new Set();
  const portals = [];
  if (template !== 'open_arena') {
    for (const pair of freePairs) {
      const [pA, pB] = pair;
      const dist = Math.abs(pA.x - pB.x) + Math.abs(pA.y - pB.y);
      if (dist >= 4) {
        usedDynamicKeys.add(pointKey(pA));
        usedDynamicKeys.add(pointKey(pB));
        portals.push(
          {
            id: 'portal_a1',
            pairId: 'portal_a',
            x: pA.x,
            y: pA.y,
            linkedPortalId: 'portal_a2',
            cooldownTurns: 2,
          },
          {
            id: 'portal_a2',
            pairId: 'portal_a',
            x: pB.x,
            y: pB.y,
            linkedPortalId: 'portal_a1',
            cooldownTurns: 2,
          }
        );
        break;
      }
    }
  }

  const tacticalTiles = [];
  const tileTypes = ['HIGH_GROUND', 'HAZARD'];
  let typeIdx = 0;
  for (const pair of freePairs) {
    if (typeIdx >= tileTypes.length) {
      break;
    }
    const [pA, pB] = pair;
    if (
      usedDynamicKeys.has(pointKey(pA)) ||
      usedDynamicKeys.has(pointKey(pB))
    ) {
      continue;
    }
    const tileType = tileTypes[typeIdx];
    typeIdx += 1;
    usedDynamicKeys.add(pointKey(pA));
    usedDynamicKeys.add(pointKey(pB));
    tacticalTiles.push(
      { x: pA.x, y: pA.y, type: tileType },
      { x: pB.x, y: pB.y, type: tileType }
    );
  }

  return {
    width,
    height,
    template,
    symmetry: 'central',
    mapSeed: numericSeed,
    obstacles: sortObstacles(obstacles),
    spawns: {
      p1: { ...spawns.p1 },
      p2: { ...spawns.p2 },
    },
    portals,
    tacticalTiles: sortObstacles(tacticalTiles),
  };
}
