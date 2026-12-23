import { TUTORIAL_LEVELS } from './tutorialCatalog.js';
import { CAMPAIGN_BOSSES } from './campaignBosses.js';
import { DAILY_PUZZLE_POOL } from './dailyPuzzles.js';

/**
 * Arbre de notions informatiques (Skill Tree) relié aux tutoriels,
 * boss IA et puzzles quotidiens (Issue #180).
 */
export const SKILL_TREE_NODES = Object.freeze([
  Object.freeze({
    id: 'variables',
    title: 'Variables & État',
    description:
      'Lire game.me et game.nearest_enemy() pour prendre une décision.',
    prerequisites: Object.freeze([]),
    tier: 1,
  }),
  Object.freeze({
    id: 'conditions',
    title: 'Conditions (if/else)',
    description: 'Choisir entre attaquer, lancer un sort ou se déplacer.',
    prerequisites: Object.freeze(['variables']),
    tier: 1,
  }),
  Object.freeze({
    id: 'ap_mp',
    title: 'Gestion PA / PM',
    description:
      'Combiner mouvements (PM) et actions offensives (PA) par tour.',
    prerequisites: Object.freeze(['variables']),
    tier: 1,
  }),
  Object.freeze({
    id: 'loops',
    title: 'Boucles & Parcours',
    description: 'Parcourir listes d’obstacles, portails, entités ou drops.',
    prerequisites: Object.freeze(['conditions']),
    tier: 2,
  }),
  Object.freeze({
    id: 'manhattan',
    title: 'Distance de Manhattan',
    description: 'Calculer et exploiter la portée effective en grille 2D.',
    prerequisites: Object.freeze(['conditions', 'ap_mp']),
    tier: 2,
  }),
  Object.freeze({
    id: 'line_of_sight',
    title: 'Ligne de vue (LoS)',
    description: 'Anticiper les obstacles et tirs en cloche.',
    prerequisites: Object.freeze(['manhattan']),
    tier: 2,
  }),
  Object.freeze({
    id: 'spells_cooldowns',
    title: 'Sorts & Cooldowns',
    description: 'Optimiser la rotation des sorts et statuts.',
    prerequisites: Object.freeze(['conditions', 'ap_mp']),
    tier: 2,
  }),
  Object.freeze({
    id: 'tactical_tiles',
    title: 'Cases tactiques & Drops',
    description: 'Exploiter HIGH_GROUND, portails et drops télégraphés.',
    prerequisites: Object.freeze(['line_of_sight', 'loops']),
    tier: 3,
  }),
  Object.freeze({
    id: 'bfs_pathfinding',
    title: 'Pathfinding (BFS / A*)',
    description: 'Contourner des labyrinthes complexes de manière optimale.',
    prerequisites: Object.freeze(['loops', 'line_of_sight']),
    tier: 3,
  }),
]);

function collectSourcesForConcept(conceptId) {
  const tutorials = TUTORIAL_LEVELS.filter((t) =>
    t.concepts.includes(conceptId)
  ).map((t) => t.id);
  const bosses = CAMPAIGN_BOSSES.filter((b) =>
    b.concepts.includes(conceptId)
  ).map((b) => b.id);
  const puzzles = DAILY_PUZZLE_POOL.filter((p) =>
    p.concepts.includes(conceptId)
  ).map((p) => p.id);
  return { tutorials, bosses, puzzles };
}

/**
 * Construit l'arbre de compétences personnalisé à partir de la progression joueur.
 */
export function buildPlayerSkillTree({
  completedTutorials = [],
  defeatedBosses = [],
  solvedPuzzleIds = [],
} = {}) {
  const tutSet = new Set(completedTutorials);
  const bossSet = new Set(defeatedBosses);
  const puzzleSet = new Set(solvedPuzzleIds);

  const rawNodes = SKILL_TREE_NODES.map((node) => {
    const sources = collectSourcesForConcept(node.id);
    const doneTutorials = sources.tutorials.filter((id) => tutSet.has(id));
    const doneBosses = sources.bosses.filter((id) => bossSet.has(id));
    const donePuzzles = sources.puzzles.filter((id) => puzzleSet.has(id));

    const totalSources =
      sources.tutorials.length + sources.bosses.length + sources.puzzles.length;
    const completedSources =
      doneTutorials.length + doneBosses.length + donePuzzles.length;
    const progressPercent =
      totalSources > 0
        ? Math.min(100, Math.round((completedSources / totalSources) * 100))
        : 0;

    return {
      ...node,
      sources,
      completedSources,
      totalSources,
      progressPercent,
      completed:
        totalSources > 0 && completedSources >= 1 && progressPercent >= 50,
    };
  });

  const completedNodeIds = new Set(
    rawNodes.filter((n) => n.completed).map((n) => n.id)
  );

  const nodes = rawNodes.map((node) => ({
    ...node,
    unlocked:
      node.prerequisites.length === 0 ||
      node.prerequisites.every((pre) => completedNodeIds.has(pre)),
  }));

  const completedCount = nodes.filter((n) => n.completed).length;
  const masteryPercent =
    nodes.length > 0 ? Math.round((completedCount / nodes.length) * 100) : 0;

  return {
    nodes,
    completedCount,
    totalNodes: nodes.length,
    masteryPercent,
  };
}
