/**
 * Catalogue normatif v2.0 des 4 archétypes et 20 sorts (Issues #147 & #148).
 * Aligné bit-à-bit sur docs/architecture/v2-contracts.md §4 & §5
 * et sur sandbox/judge/spells.py.
 */

export const COLLISION_DAMAGE_PER_CELL = 10;
export const HAZARD_END_OF_TURN_DAMAGE = 10;
export const MIN_LOADOUT_SIZE = 2;
export const MAX_LOADOUT_SIZE = 3;
export const MAX_POISON_STACKS = 2;
export const MAX_TRAPS_PER_PLAYER = 2;
export const MAX_DECOYS_PER_PLAYER = 1;
export const TRAP_TTL_ROUNDS = 4;
export const DECOY_TTL_ROUNDS = 2;

const GUERRIER_SPELLS = Object.freeze([
  Object.freeze({
    id: 'brutal_strike',
    name: 'Frappe Brutale',
    className: 'Guerrier',
    role: 'damage',
    icon: 'spell_brutal_strike',
    apCost: 3,
    mpCost: 0,
    minRange: 1,
    maxRange: 1,
    cooldownTurns: 0,
    targeting: 'enemy',
    lineOnly: false,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([{ type: 'DAMAGE', amount: 32 }]),
  }),
  Object.freeze({
    id: 'charge',
    name: 'Charge',
    className: 'Guerrier',
    role: 'mobility',
    icon: 'spell_charge',
    apCost: 3,
    mpCost: 0,
    minRange: 1,
    maxRange: 3,
    cooldownTurns: 1,
    targeting: 'direction',
    lineOnly: true,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      { type: 'DASH', maxSteps: 3 },
      { type: 'DAMAGE_IF_ADJACENT', amount: 28 },
    ]),
  }),
  Object.freeze({
    id: 'tactical_leap',
    name: 'Bond Tactique',
    className: 'Guerrier',
    role: 'mobility',
    icon: 'spell_tactical_leap',
    apCost: 2,
    mpCost: 0,
    minRange: 1,
    maxRange: 3,
    cooldownTurns: 2,
    targeting: 'cell',
    lineOnly: false,
    requiresLoS: false,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([{ type: 'TELEPORT' }]),
  }),
  Object.freeze({
    id: 'whirlwind',
    name: 'Tourbillon',
    className: 'Guerrier',
    role: 'damage',
    icon: 'spell_whirlwind',
    apCost: 4,
    mpCost: 0,
    minRange: 0,
    maxRange: 0,
    cooldownTurns: 2,
    targeting: 'self',
    lineOnly: false,
    requiresLoS: false,
    aoe: Object.freeze({ shape: 'circle', radius: 1 }),
    effects: Object.freeze([{ type: 'DAMAGE', amount: 26 }]),
  }),
  Object.freeze({
    id: 'rage',
    name: 'Rage',
    className: 'Guerrier',
    role: 'utility',
    icon: 'spell_rage',
    apCost: 2,
    mpCost: 0,
    minRange: 0,
    maxRange: 0,
    cooldownTurns: 3,
    targeting: 'self',
    lineOnly: false,
    requiresLoS: false,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      {
        type: 'STATUS',
        status: 'RAGE',
        damageBonus: 0.25,
        mpBonus: 1,
        durationTurns: 1,
      },
    ]),
  }),
]);

const TANK_SPELLS = Object.freeze([
  Object.freeze({
    id: 'shield',
    name: 'Bouclier',
    className: 'Tank',
    role: 'defense',
    icon: 'spell_shield',
    apCost: 2,
    mpCost: 0,
    minRange: 0,
    maxRange: 0,
    cooldownTurns: 2,
    targeting: 'self',
    lineOnly: false,
    requiresLoS: false,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      { type: 'STATUS', status: 'SHIELD', ratio: 0.5, durationTurns: 1 },
    ]),
  }),
  Object.freeze({
    id: 'shield_bash',
    name: 'Heurt de Pavois',
    className: 'Tank',
    role: 'control',
    icon: 'spell_shield_bash',
    apCost: 3,
    mpCost: 0,
    minRange: 1,
    maxRange: 1,
    cooldownTurns: 1,
    targeting: 'enemy',
    lineOnly: false,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      { type: 'DAMAGE', amount: 20 },
      { type: 'PUSH', distance: 1 },
    ]),
  }),
  Object.freeze({
    id: 'grapple',
    name: 'Grappin',
    className: 'Tank',
    role: 'control',
    icon: 'spell_grapple',
    apCost: 3,
    mpCost: 0,
    minRange: 2,
    maxRange: 5,
    cooldownTurns: 2,
    targeting: 'enemy',
    lineOnly: true,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      { type: 'DAMAGE', amount: 12 },
      { type: 'PULL', distance: 2 },
    ]),
  }),
  Object.freeze({
    id: 'reactive_armor',
    name: 'Armure Réactive',
    className: 'Tank',
    role: 'defense',
    icon: 'spell_reactive_armor',
    apCost: 3,
    mpCost: 0,
    minRange: 0,
    maxRange: 0,
    cooldownTurns: 3,
    targeting: 'self',
    lineOnly: false,
    requiresLoS: false,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      {
        type: 'STATUS',
        status: 'THORNS',
        reflectRatio: 0.4,
        durationTurns: 1,
      },
    ]),
  }),
  Object.freeze({
    id: 'anchor',
    name: 'Ancrage',
    className: 'Tank',
    role: 'defense',
    icon: 'spell_anchor',
    apCost: 2,
    mpCost: 0,
    minRange: 0,
    maxRange: 0,
    cooldownTurns: 2,
    targeting: 'self',
    lineOnly: false,
    requiresLoS: false,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      { type: 'STATUS', status: 'ANCHORED', durationTurns: 2 },
      { type: 'HEAL', amount: 15 },
    ]),
  }),
]);

const SNIPER_SPELLS = Object.freeze([
  Object.freeze({
    id: 'precise_shot',
    name: 'Tir Précis',
    className: 'Sniper',
    role: 'distance',
    icon: 'spell_precise_shot',
    apCost: 3,
    mpCost: 0,
    minRange: 2,
    maxRange: 5,
    cooldownTurns: 0,
    targeting: 'enemy',
    lineOnly: false,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([{ type: 'DAMAGE', amount: 26 }]),
  }),
  Object.freeze({
    id: 'piercing_snipe',
    name: 'Snipe Perforant',
    className: 'Sniper',
    role: 'distance',
    icon: 'spell_piercing_snipe',
    apCost: 4,
    mpCost: 0,
    minRange: 3,
    maxRange: 7,
    cooldownTurns: 2,
    targeting: 'enemy',
    lineOnly: true,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      { type: 'DAMAGE', amount: 42, shieldPenetration: 0.5 },
    ]),
  }),
  Object.freeze({
    id: 'disengage',
    name: 'Recul',
    className: 'Sniper',
    role: 'mobility',
    icon: 'spell_disengage',
    apCost: 2,
    mpCost: 0,
    minRange: 1,
    maxRange: 2,
    cooldownTurns: 2,
    targeting: 'direction',
    lineOnly: true,
    requiresLoS: false,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([{ type: 'DASH', maxSteps: 2 }]),
  }),
  Object.freeze({
    id: 'slow_trap',
    name: 'Piège à Ralentissement',
    className: 'Sniper',
    role: 'control',
    icon: 'spell_slow_trap',
    apCost: 2,
    mpCost: 0,
    minRange: 1,
    maxRange: 4,
    cooldownTurns: 2,
    targeting: 'cell',
    lineOnly: false,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      {
        type: 'SUMMON',
        entityType: 'TRAP',
        spellId: 'slow_trap',
        ttlRounds: TRAP_TTL_ROUNDS,
        maxPerPlayer: MAX_TRAPS_PER_PLAYER,
        mpPenalty: 2,
      },
    ]),
  }),
  Object.freeze({
    id: 'lob_shot',
    name: 'Tir en Cloche',
    className: 'Sniper',
    role: 'distance',
    icon: 'spell_lob_shot',
    apCost: 3,
    mpCost: 0,
    minRange: 3,
    maxRange: 6,
    cooldownTurns: 2,
    targeting: 'enemy_or_cell',
    lineOnly: false,
    requiresLoS: false,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([{ type: 'DAMAGE', amount: 26 }]),
  }),
]);

const TECHNOMANCIEN_SPELLS = Object.freeze([
  Object.freeze({
    id: 'arc_discharge',
    name: 'Décharge',
    className: 'Technomancien',
    role: 'damage',
    icon: 'spell_arc_discharge',
    apCost: 2,
    mpCost: 0,
    minRange: 1,
    maxRange: 3,
    cooldownTurns: 0,
    targeting: 'enemy',
    lineOnly: false,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([{ type: 'DAMAGE', amount: 16 }]),
  }),
  Object.freeze({
    id: 'short_blink',
    name: 'Téléportation Courte',
    className: 'Technomancien',
    role: 'mobility',
    icon: 'spell_short_blink',
    apCost: 3,
    mpCost: 0,
    minRange: 1,
    maxRange: 3,
    cooldownTurns: 2,
    targeting: 'cell',
    lineOnly: false,
    requiresLoS: false,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([{ type: 'TELEPORT' }]),
  }),
  Object.freeze({
    id: 'hamstring',
    name: 'Entrave',
    className: 'Technomancien',
    role: 'control',
    icon: 'spell_hamstring',
    apCost: 2,
    mpCost: 0,
    minRange: 1,
    maxRange: 4,
    cooldownTurns: 2,
    targeting: 'enemy',
    lineOnly: false,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      { type: 'DAMAGE', amount: 10 },
      { type: 'STATUS', status: 'MP_DEBUFF', amount: 2, durationTurns: 1 },
    ]),
  }),
  Object.freeze({
    id: 'overload',
    name: 'Surcharge',
    className: 'Technomancien',
    role: 'damage',
    icon: 'spell_overload',
    apCost: 4,
    mpCost: 0,
    minRange: 1,
    maxRange: 4,
    cooldownTurns: 3,
    targeting: 'enemy',
    lineOnly: false,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      { type: 'STATUS', status: 'POISON', amount: 18, durationTurns: 2 },
    ]),
  }),
  Object.freeze({
    id: 'holo_decoy',
    name: 'Leurre / Clone',
    className: 'Technomancien',
    role: 'utility',
    icon: 'spell_holo_decoy',
    apCost: 3,
    mpCost: 0,
    minRange: 1,
    maxRange: 3,
    cooldownTurns: 3,
    targeting: 'cell',
    lineOnly: false,
    requiresLoS: true,
    aoe: Object.freeze({ shape: 'none', radius: 0 }),
    effects: Object.freeze([
      {
        type: 'SUMMON',
        entityType: 'DECOY',
        spellId: 'holo_decoy',
        ttlRounds: DECOY_TTL_ROUNDS,
        maxPerPlayer: MAX_DECOYS_PER_PLAYER,
        hp: 1,
      },
    ]),
  }),
]);

export const ARCHETYPES_V2 = Object.freeze({
  Guerrier: Object.freeze({
    name: 'Guerrier',
    role: 'Bruiser corps-à-corps',
    icon: 'class_warrior',
    description:
      'Combattant polyvalent spécialisé dans le corps à corps et les assauts.',
    baseHealth: 130,
    baseRange: 1,
    baseDamage: 18,
    baseAp: 6,
    baseMp: 4,
    spells: GUERRIER_SPELLS,
  }),
  Tank: Object.freeze({
    name: 'Tank',
    role: 'Bastion contrôle / survie',
    icon: 'class_tank',
    description:
      'Unité blindée conçue pour encaisser les dégâts et contrôler la zone.',
    baseHealth: 170,
    baseRange: 1,
    baseDamage: 14,
    baseAp: 6,
    baseMp: 3,
    spells: TANK_SPELLS,
  }),
  Sniper: Object.freeze({
    name: 'Sniper',
    role: 'Tireur distance / LoS',
    icon: 'class_sniper',
    description:
      'Tireur à longue portée expert en lignes de vue et contrôle de distance.',
    baseHealth: 100,
    baseRange: 4,
    baseDamage: 18,
    baseAp: 6,
    baseMp: 3,
    spells: SNIPER_SPELLS,
  }),
  Technomancien: Object.freeze({
    name: 'Technomancien',
    role: 'Mobilité / contrôle / combo',
    icon: 'class_techno',
    description:
      'Spécialiste tactique combinant téléportation, entrave et leurres.',
    baseHealth: 110,
    baseRange: 3,
    baseDamage: 14,
    baseAp: 7,
    baseMp: 4,
    spells: TECHNOMANCIEN_SPELLS,
  }),
});

const spellMap = {};
for (const arch of Object.values(ARCHETYPES_V2)) {
  for (const spell of arch.spells) {
    spellMap[spell.id] = spell;
  }
}

export const SPELLS_BY_ID = Object.freeze(spellMap);

export function getSpellById(spellId) {
  if (typeof spellId !== 'string') return null;
  return SPELLS_BY_ID[spellId.trim().toLowerCase()] || null;
}

export function getClassSpells(className) {
  const arch = ARCHETYPES_V2[className];
  return arch ? arch.spells : [];
}

export function getDefaultLoadout(className) {
  return getClassSpells(className)
    .slice(0, MAX_LOADOUT_SIZE)
    .map((s) => s.id);
}

/**
 * Valide une sélection de loadout (2 à 3 sorts distincts de la classe).
 */
export function validateLoadout(className, rawSpells) {
  const arch = ARCHETYPES_V2[className];
  if (!arch) {
    return { valid: false, spells: [], reason: 'UNKNOWN_CLASS' };
  }
  if (!Array.isArray(rawSpells)) {
    return { valid: false, spells: [], reason: 'INVALID_LOADOUT' };
  }

  const allowedIds = new Set(arch.spells.map((s) => s.id));
  const unique = [];
  const seen = new Set();

  for (const rawId of rawSpells) {
    if (typeof rawId !== 'string') {
      return { valid: false, spells: [], reason: 'INVALID_LOADOUT' };
    }
    const id = rawId.trim().toLowerCase();
    if (!allowedIds.has(id)) {
      return { valid: false, spells: [], reason: 'INVALID_LOADOUT' };
    }
    if (seen.has(id)) {
      return { valid: false, spells: [], reason: 'INVALID_LOADOUT' };
    }
    seen.add(id);
    unique.push(id);
  }

  if (unique.length < MIN_LOADOUT_SIZE || unique.length > MAX_LOADOUT_SIZE) {
    return { valid: false, spells: [], reason: 'INVALID_LOADOUT' };
  }

  return { valid: true, spells: unique, reason: null };
}
