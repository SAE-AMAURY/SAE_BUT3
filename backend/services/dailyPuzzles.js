import { ENGINE_VERSION_V2, simulateMatch } from './engine/index.js';
import { createDecisionFn, parseBotStrategy } from './simulationService.js';

/**
 * Daily Coding Puzzles figés v2 & calcul de série (streak) (Issue #178).
 */
export const DAILY_PUZZLE_POOL = Object.freeze([
  Object.freeze({
    id: 'puzzle-quick-duel',
    title: 'Duel éclair',
    description: 'Éliminez le mannequin en 6 rounds maximum et 12 lignes.',
    playerClass: 'Guerrier',
    loadout: Object.freeze(['brutal_strike', 'charge']),
    maxRoundsToSolve: 6,
    maxLines: 12,
    concepts: Object.freeze(['variables', 'ap_mp']),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 4, y: 5 }),
        p2: Object.freeze({ x: 6, y: 5 }),
      }),
    }),
    enemyHp: 50,
  }),
  Object.freeze({
    id: 'puzzle-wall-lob',
    title: 'Par-dessus le mur',
    description: 'Vaincre une cible abritée en 8 rounds max (15 lignes).',
    playerClass: 'Sniper',
    loadout: Object.freeze(['lob_shot', 'precise_shot']),
    maxRoundsToSolve: 8,
    maxLines: 15,
    concepts: Object.freeze(['line_of_sight', 'conditions']),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([
        Object.freeze({ x: 6, y: 4 }),
        Object.freeze({ x: 6, y: 5 }),
        Object.freeze({ x: 6, y: 6 }),
      ]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 3, y: 5 }),
        p2: Object.freeze({ x: 8, y: 5 }),
      }),
    }),
    enemyHp: 65,
  }),
  Object.freeze({
    id: 'puzzle-no-for-rush',
    title: 'Assaut sans boucle',
    description: 'Gagnez en 8 rounds sans boucle for.',
    playerClass: 'Guerrier',
    loadout: Object.freeze(['brutal_strike', 'rage']),
    maxRoundsToSolve: 8,
    maxLines: 14,
    astConstraints: Object.freeze({ no_for: true }),
    concepts: Object.freeze(['conditions', 'spells_cooldowns']),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 3, y: 4 }),
        p2: Object.freeze({ x: 7, y: 4 }),
      }),
    }),
    enemyHp: 70,
  }),
  Object.freeze({
    id: 'puzzle-poison-clock',
    title: 'Compte à rebours toxique',
    description: 'Optimisez Surcharge en 9 rounds maximum.',
    playerClass: 'Technomancien',
    loadout: Object.freeze(['overload', 'arc_discharge']),
    maxRoundsToSolve: 9,
    maxLines: 16,
    concepts: Object.freeze(['spells_cooldowns', 'ap_mp']),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 4, y: 4 }),
        p2: Object.freeze({ x: 7, y: 4 }),
      }),
    }),
    enemyHp: 75,
  }),
  Object.freeze({
    id: 'puzzle-high-ground',
    title: 'Position dominante',
    description: 'Tirez depuis HIGH_GROUND et éliminez la cible en 7 rounds.',
    playerClass: 'Sniper',
    loadout: Object.freeze(['precise_shot', 'piercing_snipe']),
    maxRoundsToSolve: 7,
    maxLines: 16,
    concepts: Object.freeze(['tactical_tiles', 'manhattan']),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([]),
      tacticalTiles: Object.freeze([
        Object.freeze({ x: 2, y: 5, type: 'HIGH_GROUND' }),
      ]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 2, y: 5 }),
        p2: Object.freeze({ x: 8, y: 5 }),
      }),
    }),
    enemyHp: 60,
  }),
  Object.freeze({
    id: 'puzzle-minimalist',
    title: 'Code minimaliste',
    description: 'Résolvez ce duel en 8 lignes non vides maximum.',
    playerClass: 'Guerrier',
    loadout: Object.freeze(['brutal_strike', 'charge']),
    maxRoundsToSolve: 10,
    maxLines: 8,
    concepts: Object.freeze(['conditions', 'loops']),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 3, y: 5 }),
        p2: Object.freeze({ x: 6, y: 5 }),
      }),
    }),
    enemyHp: 55,
  }),
  Object.freeze({
    id: 'puzzle-maze-sprint',
    title: 'Sprint du labyrinthe',
    description: 'Contournez la chicane pour gagner en 12 rounds max.',
    playerClass: 'Technomancien',
    loadout: Object.freeze(['short_blink', 'arc_discharge']),
    maxRoundsToSolve: 12,
    maxLines: 18,
    concepts: Object.freeze(['bfs_pathfinding', 'loops']),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([
        Object.freeze({ x: 6, y: 3 }),
        Object.freeze({ x: 6, y: 4 }),
        Object.freeze({ x: 6, y: 5 }),
      ]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 3, y: 4 }),
        p2: Object.freeze({ x: 9, y: 4 }),
      }),
    }),
    enemyHp: 60,
  }),
]);

export function formatUtcDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return d.toISOString().slice(0, 10);
}

function dayIndexFromIso(isoDate) {
  const ms = Date.parse(`${isoDate}T00:00:00.000Z`);
  return Math.floor(ms / 86400000);
}

export function getDailyPuzzleForDate(dateOrIso = new Date()) {
  const puzzleDate =
    typeof dateOrIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOrIso)
      ? dateOrIso
      : formatUtcDate(dateOrIso);
  const idx = Math.abs(dayIndexFromIso(puzzleDate)) % DAILY_PUZZLE_POOL.length;
  return {
    puzzleDate,
    ...DAILY_PUZZLE_POOL[idx],
  };
}

export function countNonEmptyLines(code) {
  if (typeof code !== 'string') return 0;
  return code.split(/\r?\n/).filter((line) => {
    const t = line.trim();
    return t.length > 0 && !t.startsWith('#');
  }).length;
}

/**
 * Calcule la série (streak) mise à jour lors de la résolution du puzzle du jour.
 */
export function computeNextStreak(
  { currentStreak = 0, bestStreak = 0, lastSolvedDate = null } = {},
  todayIso = formatUtcDate()
) {
  const safeCurrent = Number(currentStreak) || 0;
  const safeBest = Number(bestStreak) || 0;

  if (!lastSolvedDate) {
    const next = 1;
    return {
      currentStreak: next,
      bestStreak: Math.max(safeBest, next),
      lastSolvedDate: todayIso,
    };
  }

  const lastIso =
    lastSolvedDate instanceof Date
      ? formatUtcDate(lastSolvedDate)
      : String(lastSolvedDate).slice(0, 10);
  const diffDays = dayIndexFromIso(todayIso) - dayIndexFromIso(lastIso);

  if (diffDays === 0) {
    return {
      currentStreak: safeCurrent,
      bestStreak: Math.max(safeBest, safeCurrent),
      lastSolvedDate: todayIso,
    };
  }

  const next = diffDays === 1 ? safeCurrent + 1 : 1;
  return {
    currentStreak: next,
    bestStreak: Math.max(safeBest, next),
    lastSolvedDate: todayIso,
  };
}

/**
 * Évalue une soumission sur un Daily Coding Puzzle.
 */
export async function evaluateDailyPuzzle({
  puzzle,
  code,
  simulationService = null,
} = {}) {
  if (!puzzle) {
    throw new Error('Puzzle introuvable.');
  }
  if (typeof code !== 'string' || !code.trim()) {
    throw new Error('Le code est obligatoire.');
  }

  const lineCount = countNonEmptyLines(code);
  if (puzzle.maxLines && lineCount > puzzle.maxLines) {
    return {
      puzzleId: puzzle.id,
      solved: false,
      reason: 'MAX_LINES_EXCEEDED',
      lineCount,
      maxLines: puzzle.maxLines,
      roundsPlayed: 0,
      log: null,
    };
  }

  let simResult;
  if (
    simulationService &&
    typeof simulationService.runSimulation === 'function'
  ) {
    simResult = await simulationService.runSimulation({
      engineVersion: ENGINE_VERSION_V2,
      bot1: {
        code,
        name: 'Pilote',
        class: puzzle.playerClass,
        loadout: [...puzzle.loadout],
      },
      bot2: {
        code: 'def on_tick(game):\n    return game.wait()\n',
        name: 'Cible',
        class: 'Guerrier',
      },
      options: {
        gridWidth: puzzle.gridOptions.width,
        gridHeight: puzzle.gridOptions.height,
        obstacles: puzzle.gridOptions.obstacles.map((o) => ({ ...o })),
        spawns: puzzle.gridOptions.spawns,
        tacticalTiles: puzzle.gridOptions.tacticalTiles || [],
        maxRounds: puzzle.maxRoundsToSolve,
        matchId: `puzzle_${puzzle.id}`,
      },
      ...(puzzle.astConstraints
        ? { modifiers: { astConstraints: puzzle.astConstraints } }
        : {}),
    });
  } else {
    simResult = simulateMatch({
      engineVersion: ENGINE_VERSION_V2,
      matchId: `puzzle_${puzzle.id}`,
      maxRounds: puzzle.maxRoundsToSolve,
      gridOptions: {
        width: puzzle.gridOptions.width,
        height: puzzle.gridOptions.height,
        obstacles: puzzle.gridOptions.obstacles.map((o) => ({ ...o })),
        spawns: puzzle.gridOptions.spawns,
        tacticalTiles: puzzle.gridOptions.tacticalTiles || [],
      },
      bot1: {
        id: 'bot1',
        name: 'Pilote',
        class: puzzle.playerClass,
        loadout: [...puzzle.loadout],
      },
      bot2: {
        id: 'bot2',
        name: 'Cible',
        class: 'Guerrier',
        hp: puzzle.enemyHp,
        maxHp: puzzle.enemyHp,
      },
      decisionFn1: createDecisionFn(parseBotStrategy(code)),
      decisionFn2: () => ({ type: 'PASS' }),
    });
  }

  const roundsPlayed = simResult.log?.result?.totalRounds ?? 0;
  const won = simResult.winner?.id === 'bot1';
  const solved = won && roundsPlayed <= puzzle.maxRoundsToSolve;

  return {
    puzzleId: puzzle.id,
    solved,
    reason: solved
      ? 'SOLVED'
      : won
        ? 'TOO_MANY_ROUNDS'
        : 'TARGET_NOT_ELIMINATED',
    lineCount,
    maxLines: puzzle.maxLines,
    roundsPlayed,
    maxRoundsToSolve: puzzle.maxRoundsToSolve,
    log: simResult.log,
  };
}
