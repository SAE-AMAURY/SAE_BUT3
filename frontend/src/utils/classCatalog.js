/**
 * Catalogue des classes de bot (issue #44) : transforme les réponses de l'API
 * (GET /api/classes, /api/classes/selected, /auth/me, /api/missions) en cartes
 * prêtes à afficher. Logique pure, sans Vue ni fetch.
 */

/** Statistiques affichées sur une carte, dans cet ordre. */
export const STAT_DEFS = [
  { key: 'health', column: 'base_health', label: 'Points de vie', short: 'PV' },
  { key: 'damage', column: 'base_damage', label: 'Dégâts', short: 'DMG' },
  { key: 'range', column: 'base_range', label: 'Portée', short: 'POR' },
  {
    key: 'action_points',
    column: 'base_action_points',
    label: "Points d'action",
    short: 'PA',
  },
];

const statValue = (cls, def) =>
  Number(cls?.stats?.[def.key] ?? cls?.[def.column] ?? 0);

/**
 * Statistiques d'une classe avec une jauge (ratio 0 → 1) relative à la
 * meilleure valeur parmi toutes les classes.
 */
export function classStats(cls, allClasses = [cls]) {
  return STAT_DEFS.map((def) => {
    const value = statValue(cls, def);
    const best = Math.max(value, ...allClasses.map((c) => statValue(c, def)));
    return {
      key: def.key,
      label: def.label,
      short: def.short,
      value,
      ratio: best > 0 ? value / best : 0,
    };
  });
}

/** Une classe sans mission requise est disponible pour tous les joueurs. */
export function isClassUnlocked(cls, unlockedIds = []) {
  if (cls.required_mission_id === null || cls.required_mission_id === undefined)
    return true;
  return unlockedIds.includes(cls.class_id);
}

/** Phrase expliquant comment débloquer une classe verrouillée. */
export function unlockHint(missionId, missions = []) {
  const mission = missions.find((m) => m.mission_id === missionId);
  if (!mission) {
    return `Terminez la mission n°${missionId} pour débloquer cette classe.`;
  }
  return `Mission requise : « ${mission.description} ».`;
}

function normalizeFunctions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((fn) => fn && typeof fn.name === 'string')
    .map((fn) => ({
      name: fn.name,
      signature: fn.signature ?? `${fn.name}()`,
      apCost: Number(fn.ap_cost ?? 0),
      description: fn.description ?? '',
    }));
}

/**
 * Cartes du sélecteur de classe.
 * @param {Object} data
 * @param {Array} data.classes - réponse de GET /api/classes
 * @param {number[]} [data.unlockedIds] - class_id débloqués (GET /auth/me)
 * @param {Array} [data.missions] - réponse de GET /api/missions
 * @param {number|null} [data.selectedId] - classe active (GET /api/classes/selected)
 */
export function buildClassCards({
  classes = [],
  unlockedIds = [],
  missions = [],
  selectedId = null,
}) {
  return classes.map((cls) => {
    const isLocked = !isClassUnlocked(cls, unlockedIds);
    return {
      id: cls.class_id,
      name: cls.name,
      description: cls.description ?? '',
      stats: classStats(cls, classes),
      functions: normalizeFunctions(cls.available_functions),
      isLocked,
      unlockHint: isLocked
        ? unlockHint(cls.required_mission_id, missions)
        : null,
      isSelected: cls.class_id === selectedId,
    };
  });
}
