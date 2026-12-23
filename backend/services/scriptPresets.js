/**
 * Catalogue de presets système et validation du champ `language` (Issue #156).
 * Préserve le champ `language` pour l'extensibilité multi-langages future.
 */

export const SUPPORTED_SCRIPT_LANGUAGES = Object.freeze([
  'python',
  'javascript',
]);

export const DEFAULT_SCRIPT_LANGUAGE = 'python';

export const SYSTEM_SCRIPT_PRESETS = Object.freeze([
  Object.freeze({
    preset_id: 'preset_guerrier_aggro',
    name: 'Guerrier — Assaut agressif',
    class_name: 'Guerrier',
    language: 'python',
    description:
      'Active Rage à distance, charge en ligne droite puis frappe au corps à corps.',
    is_preset: true,
    is_system: true,
    code_content: [
      'def on_tick(game):',
      '    enemy = game.nearest_enemy()',
      '    if enemy is None:',
      '        return game.wait()',
      '    dist = game.distance_to(enemy)',
      '    cds = game.get_cooldowns()',
      "    if dist <= 1 and 'brutal_strike' in game.me.loadout and game.me.ap >= 3:",
      "        return game.cast('brutal_strike', enemy)",
      "    if dist <= 4 and 'rage' not in cds and game.me.ap >= 2:",
      "        return game.cast('rage')",
      '    if dist <= game.me.range and game.has_line_of_sight(enemy) and game.me.ap >= 2:',
      '        return game.attack(enemy)',
      '    if game.me.mp > 0:',
      '        return game.move_towards(enemy)',
      '    return game.wait()',
      '',
    ].join('\n'),
  }),
  Object.freeze({
    preset_id: 'preset_tank_bastion',
    name: 'Tank — Bastion défensif',
    class_name: 'Tank',
    language: 'python',
    description:
      'Maintient Bouclier et Armure Réactive actifs puis repousse les assaillants.',
    is_preset: true,
    is_system: true,
    code_content: [
      'def on_tick(game):',
      '    enemy = game.nearest_enemy()',
      '    if enemy is None:',
      '        return game.wait()',
      '    dist = game.distance_to(enemy)',
      '    cds = game.get_cooldowns()',
      "    if not game.me.shieldActive and 'shield' not in cds and game.me.ap >= 2:",
      "        return game.cast('shield')",
      "    if dist <= 1 and 'shield_bash' not in cds and game.me.ap >= 3:",
      "        return game.cast('shield_bash', enemy)",
      '    if dist <= game.me.range and game.has_line_of_sight(enemy) and game.me.ap >= 2:',
      '        return game.attack(enemy)',
      '    if game.me.mp > 0:',
      '        return game.move_towards(enemy)',
      '    return game.wait()',
      '',
    ].join('\n'),
  }),
  Object.freeze({
    preset_id: 'preset_sniper_kiter',
    name: 'Sniper — Tireur mobile',
    class_name: 'Sniper',
    language: 'python',
    description:
      'Utilise Tir Précis et Tir en Cloche derrière les obstacles tout en gardant ses distances.',
    is_preset: true,
    is_system: true,
    code_content: [
      'def on_tick(game):',
      '    enemy = game.nearest_enemy()',
      '    if enemy is None:',
      '        return game.wait()',
      '    dist = game.distance_to(enemy)',
      '    los = game.has_line_of_sight(enemy)',
      '    cds = game.get_cooldowns()',
      "    if 2 <= dist <= 5 and los and 'precise_shot' not in cds and game.me.ap >= 3:",
      "        return game.cast('precise_shot', enemy)",
      "    if 3 <= dist <= 6 and not los and 'lob_shot' not in cds and game.me.ap >= 3:",
      "        return game.cast('lob_shot', enemy)",
      '    if dist <= game.me.range and los and game.me.ap >= 2:',
      '        return game.attack(enemy)',
      '    if game.me.mp > 0:',
      '        return game.move_towards(enemy)',
      '    return game.wait()',
      '',
    ].join('\n'),
  }),
  Object.freeze({
    preset_id: 'preset_techno_control',
    name: 'Technomancien — Contrôle tactique',
    class_name: 'Technomancien',
    language: 'python',
    description:
      'Combine Entrave, Surcharge (poison) et Décharge pour contrôler la carte.',
    is_preset: true,
    is_system: true,
    code_content: [
      'def on_tick(game):',
      '    enemy = game.nearest_enemy()',
      '    if enemy is None:',
      '        return game.wait()',
      '    dist = game.distance_to(enemy)',
      '    los = game.has_line_of_sight(enemy)',
      '    cds = game.get_cooldowns()',
      "    if dist <= 4 and los and 'overload' not in cds and game.me.ap >= 4:",
      "        return game.cast('overload', enemy)",
      "    if dist <= 4 and los and 'hamstring' not in cds and game.me.ap >= 2:",
      "        return game.cast('hamstring', enemy)",
      "    if dist <= 3 and los and 'arc_discharge' not in cds and game.me.ap >= 2:",
      "        return game.cast('arc_discharge', enemy)",
      '    if game.me.mp > 0:',
      '        return game.move_towards(enemy)',
      '    return game.wait()',
      '',
    ].join('\n'),
  }),
]);

/**
 * Valide et normalise le champ `language` d'un script.
 */
export function normalizeScriptLanguage(
  value,
  fallback = DEFAULT_SCRIPT_LANGUAGE
) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  if (typeof value !== 'string') {
    throw new Error(`Langage de script invalide : ${value}`);
  }
  const normalized = value.trim().toLowerCase();
  if (!SUPPORTED_SCRIPT_LANGUAGES.includes(normalized)) {
    throw new Error(`Langage de script non supporté : ${value}`);
  }
  return normalized;
}

/**
 * Filtre les presets système par classe et/ou langage.
 */
export function getSystemPresets({ className = null, language = null } = {}) {
  const normalizedClass =
    typeof className === 'string' && className.trim()
      ? className.trim().toLowerCase()
      : null;
  const normalizedLang =
    typeof language === 'string' && language.trim()
      ? language.trim().toLowerCase()
      : null;

  return SYSTEM_SCRIPT_PRESETS.filter((preset) => {
    if (
      normalizedClass &&
      preset.class_name.toLowerCase() !== normalizedClass
    ) {
      return false;
    }
    if (normalizedLang && preset.language.toLowerCase() !== normalizedLang) {
      return false;
    }
    return true;
  });
}
