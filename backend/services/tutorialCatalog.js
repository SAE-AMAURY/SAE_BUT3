import { ENGINE_VERSION_V2, simulateMatch } from './engine/index.js';
import { createDecisionFn, parseBotStrategy } from './simulationService.js';

/**
 * Catalogue normatif des 8 scénarios du Tutoriel v2 (Issue #171).
 */
export const TUTORIAL_LEVELS = Object.freeze([
  Object.freeze({
    id: 'level-1-move',
    order: 1,
    slug: 'first-move',
    title: 'Premier déplacement (PM)',
    description:
      'Utilisez vos Points de Mouvement (PM) pour rejoindre la cible immobile et frapper.',
    concepts: Object.freeze(['variables', 'ap_mp']),
    playerClass: 'Guerrier',
    loadout: Object.freeze(['brutal_strike', 'charge']),
    starterTemplate:
      'def on_tick(game):\n    enemy = game.nearest_enemy()\n    # TODO : approcher puis attaquer\n    return game.move_towards(enemy)\n',
    snippets: Object.freeze([
      'enemy = game.nearest_enemy()',
      'game.move_towards(enemy)',
      'game.attack(enemy)',
    ]),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 3, y: 5 }),
        p2: Object.freeze({ x: 7, y: 5 }),
      }),
    }),
    enemyBot: Object.freeze({
      name: 'Mannequin',
      class: 'Guerrier',
      hp: 40,
      behavior: 'STATIC',
      code: 'def on_tick(game):\n    return game.wait()\n',
    }),
    maxRounds: 20,
  }),
  Object.freeze({
    id: 'level-2-conditions',
    order: 2,
    slug: 'ap-mp-management',
    title: 'Enchaîner PA et PM',
    description:
      'Séparez déplacement (PM) et attaque (PA) avec une condition if/else.',
    concepts: Object.freeze(['conditions', 'ap_mp']),
    playerClass: 'Guerrier',
    loadout: Object.freeze(['brutal_strike', 'rage']),
    starterTemplate:
      'def on_tick(game):\n    enemy = game.nearest_enemy()\n    if game.distance_to(enemy) <= game.me.range:\n        return game.attack(enemy)\n    return game.move_towards(enemy)\n',
    snippets: Object.freeze([
      'if game.distance_to(enemy) <= game.me.range:',
      'if game.me.ap >= 3:',
    ]),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 2, y: 4 }),
        p2: Object.freeze({ x: 8, y: 4 }),
      }),
    }),
    enemyBot: Object.freeze({
      name: 'Cible Mobile',
      class: 'Tank',
      hp: 60,
      behavior: 'PATROL',
      code: 'def on_tick(game):\n    return game.wait()\n',
    }),
    maxRounds: 25,
  }),
  Object.freeze({
    id: 'level-3-manhattan',
    order: 3,
    slug: 'manhattan-range',
    title: 'Portée & distance de Manhattan',
    description:
      'Gardez la bonne distance pour exploiter la portée de votre classe.',
    concepts: Object.freeze(['manhattan', 'conditions']),
    playerClass: 'Sniper',
    loadout: Object.freeze(['precise_shot', 'lob_shot']),
    starterTemplate:
      'def on_tick(game):\n    enemy = game.nearest_enemy()\n    dist = game.distance_to(enemy)\n    # TODO : attaquer quand dist <= game.me.range\n    return game.wait()\n',
    snippets: Object.freeze([
      'dist = game.distance_to(enemy)',
      "game.cast('precise_shot', enemy)",
    ]),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 2, y: 5 }),
        p2: Object.freeze({ x: 6, y: 5 }),
      }),
    }),
    enemyBot: Object.freeze({
      name: 'Sentinelle',
      class: 'Tank',
      hp: 70,
      behavior: 'GUARD',
      code: 'def on_tick(game):\n    return game.wait()\n',
    }),
    maxRounds: 25,
  }),
  Object.freeze({
    id: 'level-4-los',
    order: 4,
    slug: 'los-and-obstacles',
    title: 'Ligne de vue & obstacles',
    description:
      'Contournez un mur ou utilisez Tir en Cloche lorsque la LoS est bloquée.',
    concepts: Object.freeze(['line_of_sight', 'conditions']),
    playerClass: 'Sniper',
    loadout: Object.freeze(['precise_shot', 'lob_shot']),
    starterTemplate:
      "def on_tick(game):\n    enemy = game.nearest_enemy()\n    if not game.has_line_of_sight(enemy):\n        return game.cast('lob_shot', enemy)\n    return game.attack(enemy)\n",
    snippets: Object.freeze([
      'game.has_line_of_sight(enemy)',
      "game.cast('lob_shot', enemy)",
    ]),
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
    enemyBot: Object.freeze({
      name: 'Bouclier Caché',
      class: 'Tank',
      hp: 75,
      behavior: 'STATIC',
      code: 'def on_tick(game):\n    return game.wait()\n',
    }),
    maxRounds: 25,
  }),
  Object.freeze({
    id: 'level-5-spells',
    order: 5,
    slug: 'spells-and-cooldowns',
    title: 'Sorts & cooldowns',
    description:
      'Vérifiez game.get_cooldowns() pour éviter les actions gaspillées.',
    concepts: Object.freeze(['spells_cooldowns', 'conditions']),
    playerClass: 'Technomancien',
    loadout: Object.freeze(['overload', 'arc_discharge', 'hamstring']),
    starterTemplate:
      "def on_tick(game):\n    enemy = game.nearest_enemy()\n    cds = game.get_cooldowns()\n    if 'overload' not in cds and game.me.ap >= 4:\n        return game.cast('overload', enemy)\n    return game.cast('arc_discharge', enemy)\n",
    snippets: Object.freeze([
      'cds = game.get_cooldowns()',
      "if 'overload' not in cds:",
    ]),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 4, y: 5 }),
        p2: Object.freeze({ x: 7, y: 5 }),
      }),
    }),
    enemyBot: Object.freeze({
      name: 'Patrouilleur',
      class: 'Guerrier',
      hp: 85,
      behavior: 'PATROL',
      code: 'def on_tick(game):\n    return game.wait()\n',
    }),
    maxRounds: 25,
  }),
  Object.freeze({
    id: 'level-6-tactical-tiles',
    order: 6,
    slug: 'tactical-tiles',
    title: 'Cases tactiques & drops',
    description:
      'Évitez les cases HAZARD et profitez des cases HIGH_GROUND / drops actifs.',
    concepts: Object.freeze(['tactical_tiles', 'loops']),
    playerClass: 'Sniper',
    loadout: Object.freeze(['precise_shot', 'disengage']),
    starterTemplate:
      'def on_tick(game):\n    tiles = game.get_tactical_tiles()\n    drops = game.get_pickups()\n    enemy = game.nearest_enemy()\n    return game.attack(enemy)\n',
    snippets: Object.freeze([
      'game.get_tactical_tiles()',
      'game.get_pickups()',
    ]),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([]),
      tacticalTiles: Object.freeze([
        Object.freeze({ x: 3, y: 5, type: 'HIGH_GROUND' }),
        Object.freeze({ x: 6, y: 5, type: 'HAZARD' }),
      ]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 3, y: 5 }),
        p2: Object.freeze({ x: 9, y: 5 }),
      }),
    }),
    enemyBot: Object.freeze({
      name: 'Gardien Zone',
      class: 'Guerrier',
      hp: 80,
      behavior: 'GUARD',
      code: 'def on_tick(game):\n    return game.wait()\n',
    }),
    maxRounds: 25,
  }),
  Object.freeze({
    id: 'level-7-loops',
    order: 7,
    slug: 'loops-and-analysis',
    title: 'Boucles & analyse du plateau',
    description:
      'Parcourez les obstacles et portails avec une boucle for pour décider.',
    concepts: Object.freeze(['loops', 'manhattan']),
    playerClass: 'Technomancien',
    loadout: Object.freeze(['arc_discharge', 'short_blink', 'holo_decoy']),
    starterTemplate:
      'def on_tick(game):\n    enemy = game.nearest_enemy()\n    for p in game.get_portals():\n        pass\n    return game.move_towards(enemy)\n',
    snippets: Object.freeze(['for p in game.get_portals():', 'game.scan()']),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([
        Object.freeze({ x: 7, y: 2 }),
        Object.freeze({ x: 7, y: 3 }),
        Object.freeze({ x: 7, y: 4 }),
      ]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 2, y: 3 }),
        p2: Object.freeze({ x: 10, y: 3 }),
      }),
    }),
    enemyBot: Object.freeze({
      name: 'Rôdeur',
      class: 'Guerrier',
      hp: 90,
      behavior: 'PATROL',
      code: 'def on_tick(game):\n    return game.wait()\n',
    }),
    maxRounds: 30,
  }),
  Object.freeze({
    id: 'level-8-pathfinding',
    order: 8,
    slug: 'advanced-pathfinding',
    title: 'Contournement avancé (BFS)',
    description:
      'Traversez un labyrinthe symétrique pour vaincre un gardien actif.',
    concepts: Object.freeze(['bfs_pathfinding', 'loops', 'line_of_sight']),
    playerClass: 'Guerrier',
    loadout: Object.freeze(['brutal_strike', 'tactical_leap', 'charge']),
    starterTemplate:
      'def on_tick(game):\n    enemy = game.nearest_enemy()\n    if game.distance_to(enemy) <= game.me.range:\n        return game.attack(enemy)\n    return game.move_towards(enemy)\n',
    snippets: Object.freeze([
      "game.cast('tactical_leap', {'x': 6, 'y': 5})",
      'game.move_towards(enemy)',
    ]),
    gridOptions: Object.freeze({
      width: 14,
      height: 10,
      obstacles: Object.freeze([
        Object.freeze({ x: 6, y: 3 }),
        Object.freeze({ x: 6, y: 4 }),
        Object.freeze({ x: 6, y: 5 }),
        Object.freeze({ x: 6, y: 6 }),
        Object.freeze({ x: 7, y: 6 }),
      ]),
      spawns: Object.freeze({
        p1: Object.freeze({ x: 2, y: 5 }),
        p2: Object.freeze({ x: 11, y: 5 }),
      }),
    }),
    enemyBot: Object.freeze({
      name: 'Golem Tactique',
      class: 'Tank',
      hp: 100,
      behavior: 'GUARD',
      code: 'def on_tick(game):\n    return game.wait()\n',
    }),
    maxRounds: 35,
  }),
]);

export function getTutorialLevelById(levelId) {
  if (typeof levelId !== 'string' || !levelId.trim()) {
    return null;
  }
  const key = levelId.trim().toLowerCase();
  return (
    TUTORIAL_LEVELS.find(
      (lvl) => lvl.id.toLowerCase() === key || lvl.slug.toLowerCase() === key
    ) || null
  );
}

/**
 * Construit une IA déterministe pour les bots d'entraînement du tutoriel.
 */
export function createTutorialEnemyDecisionFn(behavior = 'STATIC') {
  const mode = String(behavior || 'STATIC').toUpperCase();
  if (mode === 'PATROL') {
    return ({ self, roundNumber }) => {
      if ((self.mp ?? 0) <= 0) return { type: 'PASS' };
      return {
        type: 'MOVE',
        direction: roundNumber % 2 === 0 ? 'UP' : 'DOWN',
      };
    };
  }
  if (mode === 'GUARD') {
    return ({ self, opponent }) => {
      if (!opponent || !opponent.isAlive) return { type: 'PASS' };
      const dist =
        Math.abs(self.position.x - opponent.position.x) +
        Math.abs(self.position.y - opponent.position.y);
      if (dist <= self.range && self.ap >= 2) {
        return { type: 'ATTACK', targetId: opponent.id };
      }
      return { type: 'PASS' };
    };
  }
  return () => ({ type: 'PASS' });
}

/**
 * Valide un script joueur contre un scénario du Tutoriel v2.
 */
export async function evaluateTutorialLevel({
  level,
  code,
  simulationService = null,
} = {}) {
  if (!level) {
    throw new Error('Scénario tutoriel invalide.');
  }
  if (typeof code !== 'string' || !code.trim()) {
    throw new Error('Le code du script est obligatoire.');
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
        name: 'Apprenant',
        class: level.playerClass,
        loadout: [...level.loadout],
      },
      bot2: {
        code: level.enemyBot.code,
        name: level.enemyBot.name,
        class: level.enemyBot.class,
      },
      options: {
        gridWidth: level.gridOptions.width,
        gridHeight: level.gridOptions.height,
        obstacles: level.gridOptions.obstacles.map((o) => ({ ...o })),
        spawns: level.gridOptions.spawns,
        tacticalTiles: level.gridOptions.tacticalTiles || [],
        maxRounds: level.maxRounds,
        matchId: `tutorial_${level.id}`,
      },
    });
  } else {
    simResult = simulateMatch({
      engineVersion: ENGINE_VERSION_V2,
      matchId: `tutorial_${level.id}`,
      maxRounds: level.maxRounds,
      gridOptions: {
        width: level.gridOptions.width,
        height: level.gridOptions.height,
        obstacles: level.gridOptions.obstacles.map((o) => ({ ...o })),
        spawns: level.gridOptions.spawns,
        tacticalTiles: level.gridOptions.tacticalTiles || [],
      },
      bot1: {
        id: 'bot1',
        name: 'Apprenant',
        class: level.playerClass,
        loadout: [...level.loadout],
      },
      bot2: {
        id: 'bot2',
        name: level.enemyBot.name,
        class: level.enemyBot.class,
        hp: level.enemyBot.hp,
        maxHp: level.enemyBot.hp,
      },
      decisionFn1: createDecisionFn(parseBotStrategy(code)),
      decisionFn2: createTutorialEnemyDecisionFn(level.enemyBot.behavior),
    });
  }

  const passed = simResult.winner?.id === 'bot1';
  const roundsPlayed = simResult.log?.result?.totalRounds ?? 0;

  return {
    levelId: level.id,
    passed,
    winnerId: simResult.winner?.id ?? null,
    roundsPlayed,
    finishReason:
      simResult.finishReason ?? simResult.log?.result?.reason ?? null,
    log: simResult.log,
  };
}
