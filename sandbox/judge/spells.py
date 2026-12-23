"""Catalogue normatif v2.0 des 4 archétypes et 20 sorts (Issues #147 & #148).

Miroir exact de backend/services/engine/spells.js et docs/architecture/v2-contracts.md.
"""

COLLISION_DAMAGE_PER_CELL = 10
HAZARD_END_OF_TURN_DAMAGE = 10
MIN_LOADOUT_SIZE = 2
MAX_LOADOUT_SIZE = 3
MAX_POISON_STACKS = 2
MAX_TRAPS_PER_PLAYER = 2
MAX_DECOYS_PER_PLAYER = 1
TRAP_TTL_ROUNDS = 4
DECOY_TTL_ROUNDS = 2

GUERRIER_SPELLS = (
    {
        'id': 'brutal_strike',
        'name': 'Frappe Brutale',
        'className': 'Guerrier',
        'role': 'damage',
        'icon': 'spell_brutal_strike',
        'apCost': 3,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 1,
        'cooldownTurns': 0,
        'targeting': 'enemy',
        'lineOnly': False,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [{'type': 'DAMAGE', 'amount': 32}],
    },
    {
        'id': 'charge',
        'name': 'Charge',
        'className': 'Guerrier',
        'role': 'mobility',
        'icon': 'spell_charge',
        'apCost': 3,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 3,
        'cooldownTurns': 1,
        'targeting': 'direction',
        'lineOnly': True,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {'type': 'DASH', 'maxSteps': 3},
            {'type': 'DAMAGE_IF_ADJACENT', 'amount': 28},
        ],
    },
    {
        'id': 'tactical_leap',
        'name': 'Bond Tactique',
        'className': 'Guerrier',
        'role': 'mobility',
        'icon': 'spell_tactical_leap',
        'apCost': 2,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 3,
        'cooldownTurns': 2,
        'targeting': 'cell',
        'lineOnly': False,
        'requiresLoS': False,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [{'type': 'TELEPORT'}],
    },
    {
        'id': 'whirlwind',
        'name': 'Tourbillon',
        'className': 'Guerrier',
        'role': 'damage',
        'icon': 'spell_whirlwind',
        'apCost': 4,
        'mpCost': 0,
        'minRange': 0,
        'maxRange': 0,
        'cooldownTurns': 2,
        'targeting': 'self',
        'lineOnly': False,
        'requiresLoS': False,
        'aoe': {'shape': 'circle', 'radius': 1},
        'effects': [{'type': 'DAMAGE', 'amount': 26}],
    },
    {
        'id': 'rage',
        'name': 'Rage',
        'className': 'Guerrier',
        'role': 'utility',
        'icon': 'spell_rage',
        'apCost': 2,
        'mpCost': 0,
        'minRange': 0,
        'maxRange': 0,
        'cooldownTurns': 3,
        'targeting': 'self',
        'lineOnly': False,
        'requiresLoS': False,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {
                'type': 'STATUS',
                'status': 'RAGE',
                'damageBonus': 0.25,
                'mpBonus': 1,
                'durationTurns': 1,
            }
        ],
    },
)

TANK_SPELLS = (
    {
        'id': 'shield',
        'name': 'Bouclier',
        'className': 'Tank',
        'role': 'defense',
        'icon': 'spell_shield',
        'apCost': 2,
        'mpCost': 0,
        'minRange': 0,
        'maxRange': 0,
        'cooldownTurns': 2,
        'targeting': 'self',
        'lineOnly': False,
        'requiresLoS': False,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {'type': 'STATUS', 'status': 'SHIELD', 'ratio': 0.5, 'durationTurns': 1}
        ],
    },
    {
        'id': 'shield_bash',
        'name': 'Heurt de Pavois',
        'className': 'Tank',
        'role': 'control',
        'icon': 'spell_shield_bash',
        'apCost': 3,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 1,
        'cooldownTurns': 1,
        'targeting': 'enemy',
        'lineOnly': False,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {'type': 'DAMAGE', 'amount': 20},
            {'type': 'PUSH', 'distance': 1},
        ],
    },
    {
        'id': 'grapple',
        'name': 'Grappin',
        'className': 'Tank',
        'role': 'control',
        'icon': 'spell_grapple',
        'apCost': 3,
        'mpCost': 0,
        'minRange': 2,
        'maxRange': 5,
        'cooldownTurns': 2,
        'targeting': 'enemy',
        'lineOnly': True,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {'type': 'DAMAGE', 'amount': 12},
            {'type': 'PULL', 'distance': 2},
        ],
    },
    {
        'id': 'reactive_armor',
        'name': 'Armure Réactive',
        'className': 'Tank',
        'role': 'defense',
        'icon': 'spell_reactive_armor',
        'apCost': 3,
        'mpCost': 0,
        'minRange': 0,
        'maxRange': 0,
        'cooldownTurns': 3,
        'targeting': 'self',
        'lineOnly': False,
        'requiresLoS': False,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {
                'type': 'STATUS',
                'status': 'THORNS',
                'reflectRatio': 0.4,
                'durationTurns': 1,
            }
        ],
    },
    {
        'id': 'anchor',
        'name': 'Ancrage',
        'className': 'Tank',
        'role': 'defense',
        'icon': 'spell_anchor',
        'apCost': 2,
        'mpCost': 0,
        'minRange': 0,
        'maxRange': 0,
        'cooldownTurns': 2,
        'targeting': 'self',
        'lineOnly': False,
        'requiresLoS': False,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {'type': 'STATUS', 'status': 'ANCHORED', 'durationTurns': 2},
            {'type': 'HEAL', 'amount': 15},
        ],
    },
)

SNIPER_SPELLS = (
    {
        'id': 'precise_shot',
        'name': 'Tir Précis',
        'className': 'Sniper',
        'role': 'distance',
        'icon': 'spell_precise_shot',
        'apCost': 3,
        'mpCost': 0,
        'minRange': 2,
        'maxRange': 5,
        'cooldownTurns': 0,
        'targeting': 'enemy',
        'lineOnly': False,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [{'type': 'DAMAGE', 'amount': 26}],
    },
    {
        'id': 'piercing_snipe',
        'name': 'Snipe Perforant',
        'className': 'Sniper',
        'role': 'distance',
        'icon': 'spell_piercing_snipe',
        'apCost': 4,
        'mpCost': 0,
        'minRange': 3,
        'maxRange': 7,
        'cooldownTurns': 2,
        'targeting': 'enemy',
        'lineOnly': True,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {'type': 'DAMAGE', 'amount': 42, 'shieldPenetration': 0.5}
        ],
    },
    {
        'id': 'disengage',
        'name': 'Recul',
        'className': 'Sniper',
        'role': 'mobility',
        'icon': 'spell_disengage',
        'apCost': 2,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 2,
        'cooldownTurns': 2,
        'targeting': 'direction',
        'lineOnly': True,
        'requiresLoS': False,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [{'type': 'DASH', 'maxSteps': 2}],
    },
    {
        'id': 'slow_trap',
        'name': 'Piège à Ralentissement',
        'className': 'Sniper',
        'role': 'control',
        'icon': 'spell_slow_trap',
        'apCost': 2,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 4,
        'cooldownTurns': 2,
        'targeting': 'cell',
        'lineOnly': False,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {
                'type': 'SUMMON',
                'entityType': 'TRAP',
                'spellId': 'slow_trap',
                'ttlRounds': TRAP_TTL_ROUNDS,
                'maxPerPlayer': MAX_TRAPS_PER_PLAYER,
                'mpPenalty': 2,
            }
        ],
    },
    {
        'id': 'lob_shot',
        'name': 'Tir en Cloche',
        'className': 'Sniper',
        'role': 'distance',
        'icon': 'spell_lob_shot',
        'apCost': 3,
        'mpCost': 0,
        'minRange': 3,
        'maxRange': 6,
        'cooldownTurns': 2,
        'targeting': 'enemy_or_cell',
        'lineOnly': False,
        'requiresLoS': False,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [{'type': 'DAMAGE', 'amount': 26}],
    },
)

TECHNOMANCIEN_SPELLS = (
    {
        'id': 'arc_discharge',
        'name': 'Décharge',
        'className': 'Technomancien',
        'role': 'damage',
        'icon': 'spell_arc_discharge',
        'apCost': 2,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 3,
        'cooldownTurns': 0,
        'targeting': 'enemy',
        'lineOnly': False,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [{'type': 'DAMAGE', 'amount': 16}],
    },
    {
        'id': 'short_blink',
        'name': 'Téléportation Courte',
        'className': 'Technomancien',
        'role': 'mobility',
        'icon': 'spell_short_blink',
        'apCost': 3,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 3,
        'cooldownTurns': 2,
        'targeting': 'cell',
        'lineOnly': False,
        'requiresLoS': False,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [{'type': 'TELEPORT'}],
    },
    {
        'id': 'hamstring',
        'name': 'Entrave',
        'className': 'Technomancien',
        'role': 'control',
        'icon': 'spell_hamstring',
        'apCost': 2,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 4,
        'cooldownTurns': 2,
        'targeting': 'enemy',
        'lineOnly': False,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {'type': 'DAMAGE', 'amount': 10},
            {'type': 'STATUS', 'status': 'MP_DEBUFF', 'amount': 2, 'durationTurns': 1},
        ],
    },
    {
        'id': 'overload',
        'name': 'Surcharge',
        'className': 'Technomancien',
        'role': 'damage',
        'icon': 'spell_overload',
        'apCost': 4,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 4,
        'cooldownTurns': 3,
        'targeting': 'enemy',
        'lineOnly': False,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {'type': 'STATUS', 'status': 'POISON', 'amount': 18, 'durationTurns': 2}
        ],
    },
    {
        'id': 'holo_decoy',
        'name': 'Leurre / Clone',
        'className': 'Technomancien',
        'role': 'utility',
        'icon': 'spell_holo_decoy',
        'apCost': 3,
        'mpCost': 0,
        'minRange': 1,
        'maxRange': 3,
        'cooldownTurns': 3,
        'targeting': 'cell',
        'lineOnly': False,
        'requiresLoS': True,
        'aoe': {'shape': 'none', 'radius': 0},
        'effects': [
            {
                'type': 'SUMMON',
                'entityType': 'DECOY',
                'spellId': 'holo_decoy',
                'ttlRounds': DECOY_TTL_ROUNDS,
                'maxPerPlayer': MAX_DECOYS_PER_PLAYER,
                'hp': 1,
            }
        ],
    },
)

ARCHETYPES_V2 = {
    'Guerrier': {
        'name': 'Guerrier',
        'role': 'Bruiser corps-à-corps',
        'icon': 'class_warrior',
        'description': (
            'Combattant polyvalent spécialisé dans le corps à corps et les assauts.'
        ),
        'baseHealth': 130,
        'baseRange': 1,
        'baseDamage': 18,
        'baseAp': 6,
        'baseMp': 4,
        'spells': GUERRIER_SPELLS,
    },
    'Tank': {
        'name': 'Tank',
        'role': 'Bastion contrôle / survie',
        'icon': 'class_tank',
        'description': (
            'Unité blindée conçue pour encaisser les dégâts et contrôler la zone.'
        ),
        'baseHealth': 170,
        'baseRange': 1,
        'baseDamage': 14,
        'baseAp': 6,
        'baseMp': 3,
        'spells': TANK_SPELLS,
    },
    'Sniper': {
        'name': 'Sniper',
        'role': 'Tireur distance / LoS',
        'icon': 'class_sniper',
        'description': (
            'Tireur à longue portée expert en lignes de vue et contrôle de distance.'
        ),
        'baseHealth': 100,
        'baseRange': 4,
        'baseDamage': 18,
        'baseAp': 6,
        'baseMp': 3,
        'spells': SNIPER_SPELLS,
    },
    'Technomancien': {
        'name': 'Technomancien',
        'role': 'Mobilité / contrôle / combo',
        'icon': 'class_techno',
        'description': (
            'Spécialiste tactique combinant téléportation, entrave et leurres.'
        ),
        'baseHealth': 110,
        'baseRange': 3,
        'baseDamage': 14,
        'baseAp': 7,
        'baseMp': 4,
        'spells': TECHNOMANCIEN_SPELLS,
    },
}

SPELLS_BY_ID = {
    spell['id']: spell
    for arch in ARCHETYPES_V2.values()
    for spell in arch['spells']
}


def get_spell_by_id(spell_id):
    if not isinstance(spell_id, str):
        return None
    return SPELLS_BY_ID.get(spell_id.strip().lower())


def get_class_spells(class_name):
    arch = ARCHETYPES_V2.get(class_name)
    return list(arch['spells']) if arch else []


def get_default_loadout(class_name):
    return [spell['id'] for spell in get_class_spells(class_name)[:MAX_LOADOUT_SIZE]]


def validate_loadout(class_name, raw_spells):
    """Valide un loadout de 2 à 3 sorts distincts de la classe."""
    arch = ARCHETYPES_V2.get(class_name)
    if not arch:
        return {'valid': False, 'spells': [], 'reason': 'UNKNOWN_CLASS'}
    if not isinstance(raw_spells, list):
        return {'valid': False, 'spells': [], 'reason': 'INVALID_LOADOUT'}

    allowed_ids = {spell['id'] for spell in arch['spells']}
    unique = []
    seen = set()

    for raw_id in raw_spells:
        if not isinstance(raw_id, str):
            return {'valid': False, 'spells': [], 'reason': 'INVALID_LOADOUT'}
        spell_id = raw_id.strip().lower()
        if spell_id not in allowed_ids or spell_id in seen:
            return {'valid': False, 'spells': [], 'reason': 'INVALID_LOADOUT'}
        seen.add(spell_id)
        unique.append(spell_id)

    if len(unique) < MIN_LOADOUT_SIZE or len(unique) > MAX_LOADOUT_SIZE:
        return {'valid': False, 'spells': [], 'reason': 'INVALID_LOADOUT'}

    return {'valid': True, 'spells': unique, 'reason': None}
