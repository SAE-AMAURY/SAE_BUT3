"""Juge d'exécution isolée pour les combats CodeArena."""

from .ast_fingerprint import compute_ast_fingerprint, compute_ast_similarity
from .ast_validator import FORBIDDEN_CALL_NAMES, validate_bot_ast
from .map_generator import generate_v2_map
from .polymorphism import (
    POLYMORPHIC_CANONICAL_METHODS,
    POLYMORPHISM_ELO_THRESHOLD,
    PolymorphicGameContext,
    generate_polymorphic_api,
)
from .prng import create_seeded_rng, hash_seed
from .runner import run_match
from .spells import (
    ARCHETYPES_V2,
    COLLISION_DAMAGE_PER_CELL,
    HAZARD_END_OF_TURN_DAMAGE,
    SPELLS_BY_ID,
    get_class_spells,
    get_default_loadout,
    get_spell_by_id,
    validate_loadout,
)

__all__ = [
    'run_match',
    'validate_bot_ast',
    'FORBIDDEN_CALL_NAMES',
    'compute_ast_fingerprint',
    'compute_ast_similarity',
    'POLYMORPHISM_ELO_THRESHOLD',
    'POLYMORPHIC_CANONICAL_METHODS',
    'PolymorphicGameContext',
    'generate_polymorphic_api',
    'hash_seed',
    'create_seeded_rng',
    'generate_v2_map',
    'ARCHETYPES_V2',
    'SPELLS_BY_ID',
    'COLLISION_DAMAGE_PER_CELL',
    'HAZARD_END_OF_TURN_DAMAGE',
    'get_class_spells',
    'get_default_loadout',
    'get_spell_by_id',
    'validate_loadout',
]
