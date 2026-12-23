"""Polymorphisme / obfuscation déterministe de l'API Bot à haut ELO (Issue #181).

Parité bit-à-bit avec backend/services/apiPolymorphism.js.
"""

from .prng import create_seeded_rng, next_int

POLYMORPHISM_ELO_THRESHOLD = 1400

POLYMORPHIC_CANONICAL_METHODS = (
    'move',
    'move_towards',
    'attack',
    'cast',
    'wait',
    'pass_turn',
    'scan',
    'nearest_enemy',
    'distance_to',
    'has_line_of_sight',
    'get_cooldowns',
    'get_statuses',
    'get_pickups',
    'get_portals',
    'get_tactical_tiles',
)

POLYMORPHIC_PREFIXES = (
    'nav',
    'vec',
    'ops',
    'act',
    'qry',
    'sig',
    'tac',
    'cmd',
    'sys',
    'ctx',
    'grid',
    'unit',
    'link',
    'flux',
    'core',
    'pulse',
    'step',
    'cast',
    'scan',
    'sync',
)


def generate_polymorphic_api(map_seed, engine_version='2.0.0', strict=True):
    """Génère de façon déterministe la table d'alias polymorphes (map_seed, engine_version)."""
    seed = 0 if map_seed is None else map_seed
    version = str(engine_version or '2.0.0')
    rng = create_seeded_rng(f'poly:{version}:{seed}')

    aliases = {}
    reverse_aliases = {}
    used = set()

    for method in POLYMORPHIC_CANONICAL_METHODS:
        alias = ''
        while not alias or alias in used:
            prefix_idx = next_int(rng, 0, len(POLYMORPHIC_PREFIXES) - 1)
            suffix = f'{next_int(rng, 0, 0xFFFF):04x}'
            alias = f'{POLYMORPHIC_PREFIXES[prefix_idx]}_{suffix}'
        used.add(alias)
        aliases[method] = alias
        reverse_aliases[alias] = method

    return {
        'enabled': True,
        'seed': seed,
        'engineVersion': version,
        'strict': bool(strict),
        'aliases': aliases,
        'reverseAliases': reverse_aliases,
    }


class PolymorphicGameContext:
    """Wrapper de GameContext exposant les alias polymorphes pour le match.

    Placé volontairement hors de class GameContext afin de préserver la parité
    statique GameContext <-> BOT_API_REFERENCE (frontend/tests/botTemplates.test.js).
    """

    def __init__(self, ctx, aliases, strict=True):
        object.__setattr__(self, '_ctx', ctx)
        object.__setattr__(self, '_aliases', dict(aliases or {}))
        object.__setattr__(
            self,
            '_reverse_aliases',
            {alias: canonical for canonical, alias in (aliases or {}).items()},
        )
        object.__setattr__(self, '_strict', bool(strict))

    def __getattr__(self, name):
        reverse_aliases = object.__getattribute__(self, '_reverse_aliases')
        aliases = object.__getattribute__(self, '_aliases')
        strict = object.__getattribute__(self, '_strict')
        ctx = object.__getattribute__(self, '_ctx')

        if name in reverse_aliases:
            return getattr(ctx, reverse_aliases[name])

        if strict and name in aliases:
            raise AttributeError(
                f"Méthode '{name}' désactivée en mode polymorphe ; "
                f"utilisez '{aliases[name]}'"
            )

        return getattr(ctx, name)
