"""Moteur de jeu 2D Python aligné sur backend/services/engine/."""

from datetime import datetime, timezone
import time

from .prng import create_seeded_rng, hash_seed
from .spells import (
    ARCHETYPES_V2,
    COLLISION_DAMAGE_PER_CELL,
    HAZARD_END_OF_TURN_DAMAGE,
    MAX_POISON_STACKS,
    get_class_spells,
    get_spell_by_id,
)

DEFAULT_ENGINE_VERSION = '1.0.0'
ENGINE_VERSION_V2 = '2.0.0'
MAX_ACTIONS_PER_TURN = 12
MAX_LOGS_PER_TURN = 5
MAX_LOG_MESSAGE_LENGTH = 160
DROP_FIRST_ROUND = 3
DROP_SPAWN_INTERVAL = 4
DROP_TELEGRAPH_ROUNDS = 2
DROP_HEAL_AMOUNT = 25
DROP_TYPES = ('HEAL_ORB', 'ENERGY_BOOST', 'POWER_CELL', 'SHIELD_ORB')


def is_v2_engine(engine_version=DEFAULT_ENGINE_VERSION):
    return isinstance(engine_version, str) and engine_version.strip().startswith('2.')


DEFAULT_CLASSES = {
    'Guerrier': {'name': 'Guerrier', 'baseHealth': 100, 'baseRange': 1, 'baseDamage': 25},
    'Tank': {'name': 'Tank', 'baseHealth': 160, 'baseRange': 1, 'baseDamage': 15},
    'Sniper': {'name': 'Sniper', 'baseHealth': 70, 'baseRange': 4, 'baseDamage': 35},
}

DEFAULT_CLASSES_V2 = {
    'Guerrier': {
        'name': 'Guerrier',
        'baseHealth': 130,
        'baseRange': 1,
        'baseDamage': 18,
        'baseAp': 6,
        'baseMp': 4,
    },
    'Tank': {
        'name': 'Tank',
        'baseHealth': 170,
        'baseRange': 1,
        'baseDamage': 14,
        'baseAp': 6,
        'baseMp': 3,
    },
    'Sniper': {
        'name': 'Sniper',
        'baseHealth': 100,
        'baseRange': 4,
        'baseDamage': 18,
        'baseAp': 6,
        'baseMp': 3,
    },
    'Technomancien': {
        'name': 'Technomancien',
        'baseHealth': 110,
        'baseRange': 3,
        'baseDamage': 14,
        'baseAp': 7,
        'baseMp': 4,
    },
}

ACTION_COSTS = {
    'MOVE': 1,
    'ATTACK': 2,
    'PASS': 0,
    'CHARGE': 3,
    'SHIELD': 2,
    'SNIPE': 3,
    'CAST': 0,
}

CLASS_SKILLS = {
    'CHARGE': 'Guerrier',
    'SHIELD': 'Tank',
    'SNIPE': 'Sniper',
}

DEFAULT_SUDDEN_DEATH_CONFIG = {
    'enabled': True,
    'startRound': 15,
    'shrinkInterval': 3,
    'damagePerRound': 15,
    'clearObstaclesOnStart': True,
}


def _to_positive_int(value, fallback):
    if isinstance(value, bool):
        return fallback
    try:
        parsed = int(value)
        return parsed if parsed > 0 else fallback
    except (TypeError, ValueError):
        return fallback


def normalize_sudden_death_config(options=None):
    """Portage exact de suddenDeath.js (Issue #58)."""
    if options is False:
        return {**DEFAULT_SUDDEN_DEATH_CONFIG, 'enabled': False}

    if not isinstance(options, dict):
        return dict(DEFAULT_SUDDEN_DEATH_CONFIG)

    return {
        'enabled': options.get('enabled') is not False,
        'startRound': _to_positive_int(
            options.get('startRound'), DEFAULT_SUDDEN_DEATH_CONFIG['startRound']
        ),
        'shrinkInterval': _to_positive_int(
            options.get('shrinkInterval'), DEFAULT_SUDDEN_DEATH_CONFIG['shrinkInterval']
        ),
        'damagePerRound': _to_positive_int(
            options.get('damagePerRound'), DEFAULT_SUDDEN_DEATH_CONFIG['damagePerRound']
        ),
        'clearObstaclesOnStart': (
            bool(options['clearObstaclesOnStart'])
            if 'clearObstaclesOnStart' in options
            else DEFAULT_SUDDEN_DEATH_CONFIG['clearObstaclesOnStart']
        ),
    }


def compute_safe_zone(width, height, round_number, config=None):
    cfg = config or DEFAULT_SUDDEN_DEATH_CONFIG
    full_zone = {'minX': 0, 'maxX': width - 1, 'minY': 0, 'maxY': height - 1}
    if not cfg.get('enabled') or round_number < cfg['startRound']:
        return full_zone

    shrink_steps = (round_number - cfg['startRound']) // cfg['shrinkInterval'] + 1
    max_shrink_x = max(0, (width - 2) // 2)
    max_shrink_y = max(0, (height - 2) // 2)

    shrink_x = min(shrink_steps, max_shrink_x)
    shrink_y = min(shrink_steps, max_shrink_y)

    return {
        'minX': shrink_x,
        'maxX': width - 1 - shrink_x,
        'minY': shrink_y,
        'maxY': height - 1 - shrink_y,
    }


def is_within_safe_zone(pos, safe_zone):
    if not isinstance(pos, dict) or not isinstance(safe_zone, dict):
        return False
    return (
        safe_zone['minX'] <= pos['x'] <= safe_zone['maxX']
        and safe_zone['minY'] <= pos['y'] <= safe_zone['maxY']
    )

DIRECTION_DELTAS = {
    'UP': (0, -1),
    'DOWN': (0, 1),
    'LEFT': (-1, 0),
    'RIGHT': (1, 0),
    'NORTH': (0, -1),
    'SOUTH': (0, 1),
    'WEST': (-1, 0),
    'EAST': (1, 0),
}


def _is_valid_grid_point(point):
    if not isinstance(point, dict):
        return False
    x = point.get('x')
    y = point.get('y')
    return (
        isinstance(x, int)
        and not isinstance(x, bool)
        and isinstance(y, int)
        and not isinstance(y, bool)
    )


def _is_within_dimensions(point, width, height):
    if width is None or height is None:
        return True
    return 0 <= point['x'] < width and 0 <= point['y'] < height


def _sign(value):
    if value > 0:
        return 1
    if value < 0:
        return -1
    return 0


def get_line_of_sight_trace(pos_a, pos_b):
    """Portage exact en arithmétique entière de lineOfSight.js (Issue #40)."""
    if not _is_valid_grid_point(pos_a) or not _is_valid_grid_point(pos_b):
        raise ValueError('Coordonnées de ligne de vue invalides')

    dx = pos_b['x'] - pos_a['x']
    dy = pos_b['y'] - pos_a['y']
    abs_dx = abs(dx)
    abs_dy = abs(dy)
    sx = _sign(dx)
    sy = _sign(dy)

    cells = []
    corner_pairs = []

    x = pos_a['x']
    y = pos_a['y']
    i = 1
    j = 1

    while x != pos_b['x'] or y != pos_b['y']:
        if i <= abs_dx and j <= abs_dy:
            lhs = (2 * i - 1) * abs_dy
            rhs = (2 * j - 1) * abs_dx

            if lhs < rhs:
                x += sx
                i += 1
            elif rhs < lhs:
                y += sy
                j += 1
            else:
                corner_pairs.append([
                    {'x': x + sx, 'y': y},
                    {'x': x, 'y': y + sy},
                ])
                x += sx
                y += sy
                i += 1
                j += 1
        elif i <= abs_dx:
            x += sx
            i += 1
        else:
            y += sy
            j += 1

        if x != pos_b['x'] or y != pos_b['y']:
            cells.append({'x': x, 'y': y})

    return {'cells': cells, 'corner_pairs': corner_pairs}


def has_line_of_sight(pos_a, pos_b, width=None, height=None, is_obstacle=None):
    """Vérifie si la ligne de vue entre pos_a et pos_b est dégagée."""
    if not _is_valid_grid_point(pos_a) or not _is_valid_grid_point(pos_b):
        return False

    if not _is_within_dimensions(pos_a, width, height) or not _is_within_dimensions(
        pos_b, width, height
    ):
        return False

    if pos_a['x'] == pos_b['x'] and pos_a['y'] == pos_b['y']:
        return True

    if not callable(is_obstacle):
        return True

    trace = get_line_of_sight_trace(pos_a, pos_b)

    for cell in trace['cells']:
        if is_obstacle(cell['x'], cell['y']):
            return False

    for corner_a, corner_b in trace['corner_pairs']:
        if is_obstacle(corner_a['x'], corner_a['y']) and is_obstacle(
            corner_b['x'], corner_b['y']
        ):
            return False

    return True


class Grid:
    """Grille tactique 2D."""

    def __init__(
        self,
        width=10,
        height=10,
        obstacles=None,
        spawns=None,
        tactical_tiles=None,
        portals=None,
    ):
        if (
            not isinstance(width, int)
            or isinstance(width, bool)
            or not isinstance(height, int)
            or isinstance(height, bool)
            or width <= 0
            or height <= 0
        ):
            raise ValueError('Dimensions de grille invalides')

        self.width = width
        self.height = height
        self.obstacles = [
            {'x': int(obs['x']), 'y': int(obs['y'])} for obs in (obstacles or [])
        ]
        self.obstacle_keys = {(o['x'], o['y']) for o in self.obstacles}
        self.tactical_tiles = [
            {'x': int(t['x']), 'y': int(t['y']), 'type': str(t['type']).upper()}
            for t in (tactical_tiles or [])
            if isinstance(t, dict)
            and isinstance(t.get('x'), int)
            and isinstance(t.get('y'), int)
            and isinstance(t.get('type'), str)
        ]
        self.tactical_tile_map = {
            (t['x'], t['y']): t for t in self.tactical_tiles
        }
        self.portals = [
            {
                'id': p['id'],
                'pairId': p.get('pairId', p['id']),
                'x': int(p['x']),
                'y': int(p['y']),
                'linkedPortalId': p.get('linkedPortalId'),
                'cooldownTurns': int(p.get('cooldownTurns', 2)),
                'remainingCooldown': int(p.get('remainingCooldown', 0)),
            }
            for p in (portals or [])
            if isinstance(p, dict)
            and isinstance(p.get('id'), str)
            and isinstance(p.get('x'), int)
            and isinstance(p.get('y'), int)
        ]
        self.portal_map = {(p['x'], p['y']): p for p in self.portals}
        self.portal_by_id = {p['id']: p for p in self.portals}
        self.board_entities = []
        if (
            isinstance(spawns, dict)
            and isinstance(spawns.get('p1'), dict)
            and isinstance(spawns.get('p2'), dict)
        ):
            self.spawns = {
                'p1': {'x': int(spawns['p1']['x']), 'y': int(spawns['p1']['y'])},
                'p2': {'x': int(spawns['p2']['x']), 'y': int(spawns['p2']['y'])},
            }
        else:
            self.spawns = None
        self.bots = {}
        self.occupied_cells = {}

    def is_within_bounds(self, x, y):
        return (
            isinstance(x, int)
            and not isinstance(x, bool)
            and isinstance(y, int)
            and not isinstance(y, bool)
            and 0 <= x < self.width
            and 0 <= y < self.height
        )

    def is_obstacle(self, x, y):
        return (x, y) in self.obstacle_keys

    def clear_obstacles(self):
        removed_count = len(self.obstacles)
        self.obstacles = []
        self.obstacle_keys.clear()
        return removed_count

    def get_tactical_tile_at(self, x, y):
        return self.tactical_tile_map.get((x, y))

    def get_portal_at(self, x, y):
        return self.portal_map.get((x, y))

    def get_portal_by_id(self, portal_id):
        return self.portal_by_id.get(portal_id)

    def is_high_ground(self, pos):
        if not isinstance(pos, dict):
            return False
        tile = self.get_tactical_tile_at(pos.get('x'), pos.get('y'))
        return bool(tile and tile.get('type') == 'HIGH_GROUND')

    def is_hazard(self, pos):
        if not isinstance(pos, dict):
            return False
        tile = self.get_tactical_tile_at(pos.get('x'), pos.get('y'))
        return bool(tile and tile.get('type') == 'HAZARD')

    def get_decoy_at(self, x, y):
        for entity in self.board_entities:
            if (
                entity.get('type') == 'DECOY'
                and entity.get('x') == x
                and entity.get('y') == y
                and entity.get('hp', 1) > 0
            ):
                return entity
        return None

    def get_trap_at(self, x, y, owner_id_to_ignore=None):
        for entity in self.board_entities:
            if (
                entity.get('type') == 'TRAP'
                and entity.get('x') == x
                and entity.get('y') == y
                and (owner_id_to_ignore is None or entity.get('ownerId') != owner_id_to_ignore)
            ):
                return entity
        return None

    def has_blocking_decoy_at(self, x, y):
        return self.get_decoy_at(x, y) is not None

    def is_cell_free(self, x, y):
        return (
            self.is_within_bounds(x, y)
            and not self.is_obstacle(x, y)
            and (x, y) not in self.occupied_cells
            and not self.has_blocking_decoy_at(x, y)
        )

    def get_distance(self, pos_a, pos_b):
        return abs(pos_a['x'] - pos_b['x']) + abs(pos_a['y'] - pos_b['y'])

    def has_line_of_sight(self, pos_a, pos_b):
        return has_line_of_sight(
            pos_a,
            pos_b,
            width=self.width,
            height=self.height,
            is_obstacle=lambda x, y: self.is_obstacle(x, y) or self.has_blocking_decoy_at(x, y),
        )

    def place_bot(self, bot, position):
        if not position or not self.is_cell_free(position['x'], position['y']):
            return False

        old_bot = self.bots.get(bot['id'])
        if old_bot and old_bot.get('position'):
            old_pos = old_bot['position']
            self.occupied_cells.pop((old_pos['x'], old_pos['y']), None)

        bot['position'] = {'x': position['x'], 'y': position['y']}
        self.bots[bot['id']] = bot
        self.occupied_cells[(position['x'], position['y'])] = bot['id']
        return True

    def get_bot_at(self, x, y):
        bot_id = self.occupied_cells.get((x, y))
        if bot_id is None:
            return None
        return self.bots.get(bot_id)

    def move_bot(self, bot_id, target_pos):
        bot = self.bots.get(bot_id)
        if not bot or not bot.get('position'):
            return False

        tx = target_pos.get('x')
        ty = target_pos.get('y')
        if not self.is_cell_free(tx, ty):
            return False

        if self.get_distance(bot['position'], {'x': tx, 'y': ty}) != 1:
            return False

        old_pos = bot['position']
        self.occupied_cells.pop((old_pos['x'], old_pos['y']), None)
        bot['position'] = {'x': tx, 'y': ty}
        self.occupied_cells[(tx, ty)] = bot['id']
        return True

    def teleport_bot(self, bot_id, target_pos):
        bot = self.bots.get(bot_id)
        if not bot or not bot.get('position') or not isinstance(target_pos, dict):
            return False
        tx = target_pos.get('x')
        ty = target_pos.get('y')
        if not self.is_cell_free(tx, ty):
            return False
        old_pos = bot['position']
        self.occupied_cells.pop((old_pos['x'], old_pos['y']), None)
        bot['position'] = {'x': tx, 'y': ty}
        self.occupied_cells[(tx, ty)] = bot['id']
        return True

    def force_move_bot(self, bot_id, target_pos):
        return self.teleport_bot(bot_id, target_pos)

    def set_initial_positions(self, bot1, bot2, spawns=None):
        resolved = spawns if spawns is not None else self.spawns
        mid_y = self.height // 2
        if isinstance(resolved, dict) and isinstance(resolved.get('p1'), dict):
            pos1 = {'x': resolved['p1']['x'], 'y': resolved['p1']['y']}
        else:
            pos1 = {'x': 1, 'y': mid_y}
        if isinstance(resolved, dict) and isinstance(resolved.get('p2'), dict):
            pos2 = {'x': resolved['p2']['x'], 'y': resolved['p2']['y']}
        else:
            pos2 = {'x': self.width - 2, 'y': mid_y}

        bot1['direction'] = 'EAST'
        bot2['direction'] = 'WEST'

        self.place_bot(bot1, pos1)
        self.place_bot(bot2, pos2)

    def get_snapshot(self):
        snap = {
            'width': self.width,
            'height': self.height,
            'obstacles': [dict(o) for o in self.obstacles],
            'bots': [
                {
                    'id': b['id'],
                    'name': b['name'],
                    'position': dict(b['position']) if b.get('position') else None,
                    'direction': b.get('direction', 'EAST'),
                    'hp': b.get('hp'),
                }
                for b in self.bots.values()
            ],
        }
        if self.tactical_tiles:
            snap['tacticalTiles'] = [dict(t) for t in self.tactical_tiles]
        if self.portals:
            snap['portals'] = [dict(p) for p in self.portals]
        if self.board_entities:
            snap['boardEntities'] = [dict(e) for e in self.board_entities]
        return snap


class CombatLoop:
    """Boucle de combat tour par tour."""

    def __init__(
        self,
        grid,
        bot1,
        bot2,
        max_rounds=50,
        max_ap=3,
        max_mp=3,
        engine_version=DEFAULT_ENGINE_VERSION,
        sudden_death=None,
        map_seed=None,
        modifiers=None,
    ):
        self.grid = grid
        self.bot1 = bot1
        self.bot2 = bot2
        self.max_rounds = max_rounds
        self.engine_version = engine_version or DEFAULT_ENGINE_VERSION
        self.is_v2 = is_v2_engine(self.engine_version)
        self.map_seed = map_seed
        self.modifiers = modifiers if isinstance(modifiers, dict) else {}
        self.max_ap = 6 if (self.is_v2 and max_ap == 3) else max_ap
        self.max_mp = max_mp
        effective_sd = (
            {'startRound': 20} if (sudden_death is None and self.is_v2) else sudden_death
        )
        sd_cfg = normalize_sudden_death_config(effective_sd)
        if self.modifiers.get('fastSuddenDeath') and sd_cfg.get('enabled'):
            sd_cfg['startRound'] = min(sd_cfg['startRound'], 10)
            sd_cfg['shrinkInterval'] = min(sd_cfg['shrinkInterval'], 2)
            sd_cfg['damagePerRound'] = sd_cfg['damagePerRound'] + 5
        self.sudden_death = sd_cfg
        self.round_number = 1
        self.status = 'READY'
        self.active_bot = None
        self.winner = None
        self.finish_reason = None
        self.obstacles_active = True
        self.safe_zone = {
            'minX': 0,
            'maxX': max(0, grid.width - 1),
            'minY': 0,
            'maxY': max(0, grid.height - 1),
        }
        self._last_environment_round = 0
        self._entity_seq = 0
        self._drop_seq = 0
        seed_label = '{0}:drops'.format(self.map_seed if self.map_seed is not None else 1)
        self._drop_rng = create_seeded_rng(hash_seed(seed_label))
        self.active_drops = []
        self.upcoming_drops = []
        self.pending_transition_events = []
        self.pending_environment_events = []

    def init_combat(self):
        self._setup_bot_stats(self.bot1)
        self._setup_bot_stats(self.bot2)
        spawns = (
            {
                'p1': {'x': 0, 'y': 0},
                'p2': {'x': self.grid.width - 1, 'y': self.grid.height - 1},
            }
            if (self.is_v2 and not self.grid.spawns)
            else None
        )
        self.grid.board_entities = []
        for portal in getattr(self.grid, 'portals', []):
            portal['remainingCooldown'] = 0
        self.grid.set_initial_positions(self.bot1, self.bot2, spawns)
        self.round_number = 1
        self.status = 'IN_PROGRESS'
        self.active_bot = self.bot1
        self.winner = None
        self.finish_reason = None
        self.obstacles_active = True
        self.safe_zone = {
            'minX': 0,
            'maxX': max(0, self.grid.width - 1),
            'minY': 0,
            'maxY': max(0, self.grid.height - 1),
        }
        self._last_environment_round = 0
        self._entity_seq = 0
        self._drop_seq = 0
        seed_label = '{0}:drops'.format(self.map_seed if self.map_seed is not None else 1)
        self._drop_rng = create_seeded_rng(hash_seed(seed_label))
        self.active_drops = []
        self.upcoming_drops = []
        self.pending_transition_events = []
        self.pending_environment_events = []

    def consume_transition_events(self):
        out = self.pending_transition_events
        self.pending_transition_events = []
        return out

    def consume_environment_events(self):
        out = self.pending_environment_events
        self.pending_environment_events = []
        return out

    def apply_round_environment(self):
        if (
            self.status != 'IN_PROGRESS'
            or self._last_environment_round == self.round_number
        ):
            return {
                'roundNumber': self.round_number,
                'suddenDeathActive': (
                    self.sudden_death['enabled']
                    and self.round_number >= self.sudden_death['startRound']
                ),
                'obstaclesActive': self.obstacles_active,
                'safeZone': dict(self.safe_zone),
                'events': [],
            }

        self._last_environment_round = self.round_number
        events = self.consume_environment_events()
        sd_active = (
            self.sudden_death['enabled']
            and self.round_number >= self.sudden_death['startRound']
        )

        if self.is_v2:
            self._tick_portals(events)
            self._activate_due_drops(events)
            if not sd_active:
                self._maybe_telegraph_drops(events)

        def _v2_extras():
            if not self.is_v2:
                return {}
            return {
                'upcomingDrops': [dict(d) for d in self.upcoming_drops],
                'activeDrops': [dict(d) for d in self.active_drops],
                'portalStates': [
                    {
                        'id': p['id'],
                        'remainingCooldown': p.get('remainingCooldown', 0),
                    }
                    for p in getattr(self.grid, 'portals', [])
                ],
            }

        if not sd_active:
            out = {
                'roundNumber': self.round_number,
                'suddenDeathActive': False,
                'obstaclesActive': self.obstacles_active,
                'safeZone': dict(self.safe_zone),
                'events': events,
            }
            out.update(_v2_extras())
            return out

        if self.round_number == self.sudden_death['startRound']:
            events.append(
                {'type': 'SUDDEN_DEATH_ACTIVATED', 'round': self.round_number}
            )
            if self.sudden_death['clearObstaclesOnStart']:
                removed_count = self.grid.clear_obstacles()
                self.obstacles_active = False
                events.append(
                    {'type': 'OBSTACLES_CLEARED', 'removedCount': removed_count}
                )

        next_zone = compute_safe_zone(
            self.grid.width, self.grid.height, self.round_number, self.sudden_death
        )
        if next_zone != self.safe_zone:
            self.safe_zone = next_zone
            events.append({'type': 'ZONE_SHRUNK', 'safeZone': dict(next_zone)})

        for bot in (self.bot1, self.bot2):
            if not bot or not bot.get('isAlive'):
                continue
            if not is_within_safe_zone(bot.get('position'), self.safe_zone):
                damage = self.sudden_death['damagePerRound']
                bot['hp'] = max(0, bot['hp'] - damage)
                events.append(
                    {
                        'type': 'ZONE_DAMAGE',
                        'botId': bot['id'],
                        'damage': damage,
                        'remainingHp': bot['hp'],
                    }
                )
                if bot['hp'] == 0:
                    bot['isAlive'] = False
                    events.append(
                        {
                            'type': 'BOT_ELIMINATED',
                            'botId': bot['id'],
                            'eliminatedBy': None,
                            'reason': 'SUDDEN_DEATH',
                        }
                    )

        self.check_win_conditions()

        out = {
            'roundNumber': self.round_number,
            'suddenDeathActive': True,
            'obstaclesActive': self.obstacles_active,
            'safeZone': dict(self.safe_zone),
            'events': events,
        }
        out.update(_v2_extras())
        return out

    def _tick_portals(self, events):
        for portal in getattr(self.grid, 'portals', []):
            if portal.get('remainingCooldown', 0) > 0:
                portal['remainingCooldown'] -= 1
                events.append(
                    {
                        'type': 'PORTAL_COOLDOWN_TICK',
                        'portalId': portal['id'],
                        'remainingCooldown': portal['remainingCooldown'],
                    }
                )

    def _activate_due_drops(self, events):
        remaining = []
        for drop in self.upcoming_drops:
            if drop['activatesAtRound'] <= self.round_number:
                active = dict(drop)
                active.pop('activatesAtRound', None)
                active['spawnedRound'] = self.round_number
                self.active_drops.append(active)
                events.append({'type': 'DROP_SPAWNED', 'drop': dict(active)})
                occupant = self.grid.get_bot_at(active['x'], active['y'])
                if occupant and occupant.get('isAlive'):
                    self._check_and_pickup_drop(occupant, events)
            else:
                remaining.append(drop)
        self.upcoming_drops = remaining

    def _maybe_telegraph_drops(self, events):
        if self.round_number < DROP_FIRST_ROUND:
            return
        if (self.round_number - DROP_FIRST_ROUND) % DROP_SPAWN_INTERVAL != 0:
            return

        w = self.grid.width
        h = self.grid.height
        blocked = {(o['x'], o['y']) for o in self.grid.obstacles}
        for p in getattr(self.grid, 'portals', []):
            blocked.add((p['x'], p['y']))
        for d in self.active_drops:
            blocked.add((d['x'], d['y']))
        for d in self.upcoming_drops:
            blocked.add((d['x'], d['y']))
        if self.grid.spawns:
            for key in ('p1', 'p2'):
                sp = self.grid.spawns.get(key)
                if sp:
                    blocked.add((sp['x'], sp['y']))

        seen = set()
        candidates = []
        for y in range(h):
            for x in range(w):
                k1 = (x, y)
                if k1 in seen:
                    continue
                sx = w - 1 - x
                sy = h - 1 - y
                k2 = (sx, sy)
                seen.add(k1)
                seen.add(k2)
                if k1 in blocked or k2 in blocked:
                    continue
                if k1 == k2:
                    candidates.append([{'x': x, 'y': y}])
                else:
                    candidates.append([{'x': x, 'y': y}, {'x': sx, 'y': sy}])

        if not candidates:
            return
        pair_idx = int(self._drop_rng() * len(candidates))
        chosen_pair = candidates[pair_idx]
        type_idx = int(self._drop_rng() * len(DROP_TYPES))
        drop_type = DROP_TYPES[type_idx]
        energy_bonus = None
        if drop_type == 'ENERGY_BOOST':
            energy_bonus = {'ap': 2, 'mp': 0} if self._drop_rng() < 0.5 else {'ap': 0, 'mp': 1}

        activates_at = self.round_number + DROP_TELEGRAPH_ROUNDS
        for pos in chosen_pair:
            self._drop_seq += 1
            drop = {
                'id': 'drop_{0}_{1}'.format(self.round_number, self._drop_seq),
                'type': drop_type,
                'x': pos['x'],
                'y': pos['y'],
                'activatesAtRound': activates_at,
            }
            if energy_bonus is not None:
                drop['bonus'] = dict(energy_bonus)
            self.upcoming_drops.append(drop)
            events.append({'type': 'DROP_TELEGRAPHED', 'drop': dict(drop)})

    def _check_and_pickup_drop(self, bot, events=None):
        if not self.is_v2 or not bot.get('isAlive') or not bot.get('position'):
            return False
        bx = bot['position']['x']
        by = bot['position']['y']
        found_idx = -1
        for i, d in enumerate(self.active_drops):
            if d['x'] == bx and d['y'] == by:
                found_idx = i
                break
        if found_idx == -1:
            return False

        drop = self.active_drops.pop(found_idx)
        if events is not None:
            evt = {
                'type': 'DROP_PICKED',
                'botId': bot['id'],
                'dropId': drop['id'],
                'dropType': drop['type'],
                'x': drop['x'],
                'y': drop['y'],
            }
            if 'bonus' in drop:
                evt['bonus'] = dict(drop['bonus'])
            events.append(evt)

        if drop['type'] == 'HEAL_ORB':
            healed = min(bot['maxHp'] - bot['hp'], DROP_HEAL_AMOUNT)
            bot['hp'] += healed
            if events is not None:
                events.append(
                    {
                        'type': 'HEAL_APPLIED',
                        'targetId': bot['id'],
                        'amount': healed,
                        'remainingHp': bot['hp'],
                    }
                )
        elif drop['type'] == 'ENERGY_BOOST':
            bonus = drop.get('bonus') or {'ap': 2, 'mp': 0}
            bot['apBonusNextTurn'] = bot.get('apBonusNextTurn', 0) + bonus.get('ap', 0)
            bot['mpBonusNextTurn'] = bot.get('mpBonusNextTurn', 0) + bonus.get('mp', 0)
        elif drop['type'] == 'POWER_CELL':
            self.apply_status(
                bot,
                {'type': 'DAMAGE_BOOST', 'ratio': 0.25, 'remainingTurns': 99},
                events,
            )
        elif drop['type'] == 'SHIELD_ORB':
            self.apply_status(
                bot,
                {'type': 'SHIELD', 'ratio': 0.5, 'remainingTurns': 1},
                events,
            )
        return True

    def _check_and_trigger_portal(self, bot, events=None):
        if not self.is_v2 or not bot.get('isAlive') or not bot.get('position'):
            return False
        portal = self.grid.get_portal_at(bot['position']['x'], bot['position']['y'])
        if not portal or portal.get('remainingCooldown', 0) > 0:
            return False
        linked = self.grid.get_portal_by_id(portal.get('linkedPortalId'))
        if not linked:
            return False

        if not self.grid.is_cell_free(linked['x'], linked['y']):
            if events is not None:
                events.append(
                    {
                        'type': 'PORTAL_BLOCKED',
                        'botId': bot['id'],
                        'fromPortalId': portal['id'],
                        'toPortalId': linked['id'],
                        'reason': 'CELL_OCCUPIED',
                    }
                )
            return False

        from_pos = dict(bot['position'])
        self.grid.teleport_bot(bot['id'], {'x': linked['x'], 'y': linked['y']})
        cd = portal.get('cooldownTurns', 2)
        portal['remainingCooldown'] = cd
        linked['remainingCooldown'] = cd

        if events is not None:
            events.append(
                {
                    'type': 'PORTAL_USED',
                    'botId': bot['id'],
                    'fromPortalId': portal['id'],
                    'toPortalId': linked['id'],
                    'from': from_pos,
                    'to': {'x': linked['x'], 'y': linked['y']},
                    'cooldownTurns': cd,
                }
            )
        self._check_and_trigger_trap(bot, events)
        self._check_and_pickup_drop(bot, events)
        return True

    def _setup_bot_stats(self, bot):
        cls_name = bot.get('class') or 'Custom'
        table = DEFAULT_CLASSES_V2 if self.is_v2 else DEFAULT_CLASSES
        cls_data = table.get(
            cls_name,
            {
                'name': cls_name,
                'baseHealth': 120 if self.is_v2 else 100,
                'baseRange': 1,
                'baseDamage': 16 if self.is_v2 else 20,
                'baseAp': self.max_ap,
                'baseMp': self.max_mp,
            },
        )
        if bot.get('maxHp') is None:
            bot['maxHp'] = cls_data['baseHealth']
        hp_mult = self.modifiers.get('hpMultiplier', 1)
        if isinstance(hp_mult, (int, float)) and not isinstance(hp_mult, bool) and hp_mult != 1:
            bot['maxHp'] = max(1, int(bot['maxHp'] * hp_mult + 0.5))
            bot['hp'] = bot['maxHp']
        if bot.get('hp') is None:
            bot['hp'] = bot['maxHp']
        if bot.get('range') is None:
            bot['range'] = cls_data['baseRange']
        if bot.get('damage') is None:
            bot['damage'] = cls_data['baseDamage']
        if bot.get('maxAp') is None:
            if self.is_v2:
                bot['maxAp'] = cls_data.get('baseAp', self.max_ap)
            else:
                bot['maxAp'] = 2 if cls_name == 'Tank' else self.max_ap
        turbo_ap = 2 if self.modifiers.get('turbo') else 0
        bonus_ap = int(self.modifiers.get('apBonus', 0) or 0)
        bot['maxAp'] += turbo_ap + bonus_ap
        bot['ap'] = bot['maxAp']
        if self.is_v2:
            if bot.get('maxMp') is None:
                bot['maxMp'] = cls_data.get('baseMp', self.max_mp)
            turbo_mp = 1 if self.modifiers.get('turbo') else 0
            bonus_mp = int(self.modifiers.get('mpBonus', 0) or 0)
            bot['maxMp'] += turbo_mp + bonus_mp
            bot['mp'] = bot['maxMp']
            bot['statuses'] = []
            bot['cooldowns'] = {}
            bot['apBonusNextTurn'] = 0
            bot['mpBonusNextTurn'] = 0
            if isinstance(bot.get('loadout'), list):
                bot['loadout'] = [str(s).strip().lower() for s in bot['loadout']]
            else:
                bot['loadout'] = [s['id'] for s in get_class_spells(cls_name)]
        bot['isAlive'] = bot['hp'] > 0
        bot['shieldActive'] = False

    def get_status(self, bot, status_type):
        for st in bot.get('statuses') or []:
            if st.get('type') == status_type:
                return st
        return None

    def has_status(self, bot, status_type):
        return self.get_status(bot, status_type) is not None

    def _sync_shield_flag(self, bot):
        if self.is_v2:
            bot['shieldActive'] = self.has_status(bot, 'SHIELD')

    def _remove_status(self, target, status_type):
        target['statuses'] = [
            s for s in (target.get('statuses') or []) if s.get('type') != status_type
        ]
        if status_type == 'SHIELD':
            target['shieldActive'] = False

    def apply_status(self, target, spec, events=None):
        statuses = target.setdefault('statuses', [])
        st_type = spec['type']
        existing = self.get_status(target, st_type)
        applied = None

        if st_type == 'POISON':
            if existing:
                existing['stacks'] = min(MAX_POISON_STACKS, existing.get('stacks', 1) + 1)
                existing['amount'] = spec['amount']
                existing['remainingTurns'] = max(
                    existing['remainingTurns'], spec['remainingTurns']
                )
                applied = existing
            else:
                applied = {
                    'type': 'POISON',
                    'amount': spec['amount'],
                    'stacks': 1,
                    'remainingTurns': spec['remainingTurns'],
                }
                statuses.append(applied)
        elif st_type == 'MP_DEBUFF':
            if existing:
                existing['amount'] = max(existing['amount'], spec['amount'])
                existing['remainingTurns'] = max(
                    existing['remainingTurns'], spec['remainingTurns']
                )
                applied = existing
            else:
                applied = dict(spec)
                statuses.append(applied)
        elif st_type == 'SHIELD':
            nxt = {
                'type': 'SHIELD',
                'ratio': spec.get('ratio', 0.5),
                'remainingTurns': spec.get('remainingTurns', 1),
            }
            if existing:
                if (
                    nxt['remainingTurns'] >= existing['remainingTurns']
                    or nxt['ratio'] >= existing['ratio']
                ):
                    existing.update(nxt)
                applied = existing
            else:
                statuses.append(nxt)
                applied = nxt
            target['shieldActive'] = True
        elif st_type == 'DAMAGE_BOOST':
            nxt = {
                'type': 'DAMAGE_BOOST',
                'ratio': spec.get('ratio', 0.25),
                'remainingTurns': spec.get('remainingTurns', 99),
            }
            if existing:
                if nxt['ratio'] > existing['ratio']:
                    existing.update(nxt)
                applied = existing
            else:
                statuses.append(nxt)
                applied = nxt
        else:
            if existing:
                existing.update(spec)
                applied = existing
            else:
                applied = dict(spec)
                statuses.append(applied)

        if events is not None:
            events.append(
                {
                    'type': 'STATUS_APPLIED',
                    'targetId': target['id'],
                    'status': dict(applied),
                }
            )
        return applied

    def _effective_range(self, bot, base_max_range, targeting='enemy'):
        if (
            self.is_v2
            and targeting != 'self'
            and base_max_range > 1
            and self.grid.is_high_ground(bot.get('position'))
        ):
            return base_max_range + 1
        return base_max_range

    def _apply_damage(self, target, raw_damage):
        shield_absorbed = 0
        damage = raw_damage
        if target.get('shieldActive'):
            damage = raw_damage // 2
            shield_absorbed = raw_damage - damage
            target['shieldActive'] = False
            if self.is_v2:
                self._remove_status(target, 'SHIELD')
        target['hp'] = max(0, target['hp'] - damage)
        if target['hp'] == 0:
            target['isAlive'] = False
        return damage, shield_absorbed

    def _apply_direct_damage(
        self, attacker, target, base_damage, shield_penetration=0.0, events=None, consume_boost=True
    ):
        if not self.is_v2:
            return self._apply_damage(target, base_damage)

        dmg = float(base_damage)
        if attacker:
            rage = self.get_status(attacker, 'RAGE')
            if rage:
                dmg *= 1.0 + rage.get('damageBonus', 0.25)
            boost = self.get_status(attacker, 'DAMAGE_BOOST')
            if boost:
                dmg *= 1.0 + boost.get('ratio', 0.25)
                if consume_boost:
                    self._remove_status(attacker, 'DAMAGE_BOOST')
        dmg_int = int(dmg + 0.5)

        if (
            attacker
            and attacker.get('isAlive')
            and target.get('position')
            and attacker.get('position')
            and self.grid.get_distance(attacker['position'], target['position']) <= 1
        ):
            thorns = self.get_status(target, 'THORNS')
            if thorns:
                reflected = int(dmg_int * thorns.get('reflectRatio', 0.4))
                if reflected > 0:
                    attacker['hp'] = max(0, attacker['hp'] - reflected)
                    if attacker['hp'] == 0:
                        attacker['isAlive'] = False
                    if events is not None:
                        events.append(
                            {
                                'type': 'THORNS_REFLECTED',
                                'defenderId': target['id'],
                                'attackerId': attacker['id'],
                                'damage': reflected,
                                'remainingHp': attacker['hp'],
                            }
                        )
                        if not attacker['isAlive']:
                            events.append(
                                {
                                    'type': 'BOT_ELIMINATED',
                                    'botId': attacker['id'],
                                    'eliminatedBy': target['id'],
                                    'reason': 'THORNS',
                                }
                            )

        shield_absorbed = 0
        final_dmg = dmg_int
        shield = self.get_status(target, 'SHIELD')
        if shield or target.get('shieldActive'):
            base_ratio = shield.get('ratio', 0.5) if shield else 0.5
            effective_ratio = max(0.0, base_ratio * (1.0 - shield_penetration))
            final_dmg = int(dmg_int * (1.0 - effective_ratio))
            shield_absorbed = dmg_int - final_dmg
            self._remove_status(target, 'SHIELD')

        target['hp'] = max(0, target['hp'] - final_dmg)
        if target['hp'] == 0:
            target['isAlive'] = False
        return final_dmg, shield_absorbed

    def _damage_decoy(self, decoy, damage, events=None, attacker_id=None):
        decoy['hp'] = max(0, decoy.get('hp', 1) - damage)
        if decoy['hp'] == 0:
            self.grid.board_entities = [
                e for e in self.grid.board_entities if e['id'] != decoy['id']
            ]
            if events is not None:
                events.append(
                    {
                        'type': 'DECOY_DESTROYED',
                        'entityId': decoy['id'],
                        'ownerId': decoy['ownerId'],
                        'destroyedBy': attacker_id,
                    }
                )
            return True
        return False

    def _check_and_trigger_trap(self, bot, events=None):
        if not self.is_v2 or not bot.get('isAlive') or not bot.get('position'):
            return
        trap = self.grid.get_trap_at(
            bot['position']['x'], bot['position']['y'], bot['id']
        )
        if not trap:
            return
        self.grid.board_entities = [
            e for e in self.grid.board_entities if e['id'] != trap['id']
        ]
        if events is not None:
            events.append(
                {
                    'type': 'TRAP_TRIGGERED',
                    'entityId': trap['id'],
                    'ownerId': trap['ownerId'],
                    'targetId': bot['id'],
                    'x': trap['x'],
                    'y': trap['y'],
                }
            )
        self.apply_status(
            bot,
            {
                'type': 'MP_DEBUFF',
                'amount': trap.get('mpPenalty', 2),
                'remainingTurns': 1,
            },
            events,
        )

    def _resolve_forced_move(self, target, dx, dy, distance, events=None, source_id=None):
        if not target.get('isAlive') or not target.get('position') or distance <= 0:
            return
        if self.has_status(target, 'ANCHORED'):
            if events is not None:
                events.append(
                    {
                        'type': 'FORCED_MOVE_BLOCKED',
                        'targetId': target['id'],
                        'reason': 'ANCHORED',
                    }
                )
            return

        from_pos = dict(target['position'])
        moved = 0

        for step in range(1, distance + 1):
            nx = target['position']['x'] + dx
            ny = target['position']['y'] + dy

            collided_with = None
            collided_entity = None

            if not self.grid.is_within_bounds(nx, ny):
                collided_with = 'WALL'
            elif self.grid.is_obstacle(nx, ny):
                collided_with = 'OBSTACLE'
            else:
                other_bot = self.grid.get_bot_at(nx, ny)
                if other_bot and other_bot['id'] != target['id'] and other_bot.get('isAlive'):
                    collided_with = 'BOT'
                    collided_entity = other_bot
                else:
                    decoy = self.grid.get_decoy_at(nx, ny)
                    if decoy:
                        collided_with = 'DECOY'
                        collided_entity = decoy

            if collided_with:
                remaining_cells = distance - (step - 1)
                collision_damage = remaining_cells * COLLISION_DAMAGE_PER_CELL
                target['hp'] = max(0, target['hp'] - collision_damage)
                if target['hp'] == 0:
                    target['isAlive'] = False
                if events is not None:
                    events.append(
                        {
                            'type': 'COLLISION_DAMAGED',
                            'targetId': target['id'],
                            'remainingCells': remaining_cells,
                            'damage': collision_damage,
                            'collidedWith': collided_with,
                            'remainingHp': target['hp'],
                        }
                    )
                    if not target['isAlive']:
                        events.append(
                            {
                                'type': 'BOT_ELIMINATED',
                                'botId': target['id'],
                                'eliminatedBy': source_id,
                                'reason': 'COLLISION',
                            }
                        )

                if collided_with == 'BOT' and collided_entity:
                    splash = collision_damage // 2
                    collided_entity['hp'] = max(0, collided_entity['hp'] - splash)
                    if collided_entity['hp'] == 0:
                        collided_entity['isAlive'] = False
                    if events is not None and not collided_entity['isAlive']:
                        events.append(
                            {
                                'type': 'BOT_ELIMINATED',
                                'botId': collided_entity['id'],
                                'eliminatedBy': source_id,
                                'reason': 'COLLISION',
                            }
                        )
                elif collided_with == 'DECOY' and collided_entity:
                    splash = max(1, collision_damage // 2)
                    self._damage_decoy(collided_entity, splash, events, source_id)
                break

            self.grid.force_move_bot(target['id'], {'x': nx, 'y': ny})
            moved += 1
            self._check_and_trigger_trap(target, events)
            self._check_and_pickup_drop(target, events)
            if self._check_and_trigger_portal(target, events):
                break

        if moved > 0 and events is not None:
            events.append(
                {
                    'type': 'FORCED_MOVE',
                    'targetId': target['id'],
                    'from': from_pos,
                    'to': dict(target['position']),
                    'steps': moved,
                }
            )

    def _tick_board_entities(self):
        if not self.is_v2:
            return
        kept = []
        for entity in self.grid.board_entities:
            next_ttl = entity.get('ttlRounds', 1) - 1
            if next_ttl <= 0:
                self.pending_environment_events.append(
                    {
                        'type': 'ENTITY_EXPIRED',
                        'entityId': entity['id'],
                        'entityType': entity['type'],
                        'ownerId': entity['ownerId'],
                    }
                )
            else:
                entity['ttlRounds'] = next_ttl
                kept.append(entity)
        self.grid.board_entities = kept

    def _apply_start_of_turn(self, bot):
        if not self.is_v2 or not bot:
            return
        events = []

        poison = self.get_status(bot, 'POISON')
        if poison and bot.get('isAlive'):
            dmg = poison['amount'] * poison.get('stacks', 1)
            bot['hp'] = max(0, bot['hp'] - dmg)
            events.append(
                {
                    'type': 'DOT_DAMAGE',
                    'botId': bot['id'],
                    'status': 'POISON',
                    'damage': dmg,
                    'remainingHp': bot['hp'],
                }
            )
            if bot['hp'] == 0:
                bot['isAlive'] = False
                events.append(
                    {
                        'type': 'BOT_ELIMINATED',
                        'botId': bot['id'],
                        'eliminatedBy': None,
                        'reason': 'DOT',
                    }
                )

        mp_debuff = self.get_status(bot, 'MP_DEBUFF')
        mp_penalty = mp_debuff['amount'] if mp_debuff else 0

        cooldowns = bot.get('cooldowns') or {}
        for key in list(cooldowns.keys()):
            next_val = cooldowns[key] - 1
            if next_val <= 0:
                del cooldowns[key]
            else:
                cooldowns[key] = next_val

        next_statuses = []
        for st in bot.get('statuses') or []:
            if st.get('type') == 'DAMAGE_BOOST':
                next_statuses.append(st)
                continue
            rem = st.get('remainingTurns', 1) - 1
            if rem <= 0:
                events.append(
                    {
                        'type': 'STATUS_EXPIRED',
                        'targetId': bot['id'],
                        'statusType': st['type'],
                    }
                )
            else:
                st['remainingTurns'] = rem
                next_statuses.append(st)
        bot['statuses'] = next_statuses

        self._sync_shield_flag(bot)

        ap_bonus = bot.get('apBonusNextTurn', 0)
        mp_bonus = bot.get('mpBonusNextTurn', 0)
        bot['apBonusNextTurn'] = 0
        bot['mpBonusNextTurn'] = 0

        if bot.get('isAlive'):
            bot['ap'] = max(0, bot['maxAp'] + ap_bonus)
            bot['mp'] = max(0, bot['maxMp'] + mp_bonus - mp_penalty)

        if events:
            self.pending_transition_events.extend(events)
        self.check_win_conditions()

    def _apply_end_of_turn_hazard(self, bot):
        if not self.is_v2 or not bot.get('isAlive') or not bot.get('position'):
            return
        if not self.grid.is_hazard(bot['position']):
            return
        bot['hp'] = max(0, bot['hp'] - HAZARD_END_OF_TURN_DAMAGE)
        self.pending_transition_events.append(
            {
                'type': 'TILE_EFFECT_TRIGGERED',
                'tileType': 'HAZARD',
                'botId': bot['id'],
                'damage': HAZARD_END_OF_TURN_DAMAGE,
                'remainingHp': bot['hp'],
            }
        )
        if bot['hp'] == 0:
            bot['isAlive'] = False
            self.pending_transition_events.append(
                {
                    'type': 'BOT_ELIMINATED',
                    'botId': bot['id'],
                    'eliminatedBy': None,
                    'reason': 'HAZARD',
                }
            )
        self.check_win_conditions()

    def get_opponent(self, bot_id):
        if self.bot1 and bot_id == self.bot1.get('id'):
            return self.bot2
        if self.bot2 and bot_id == self.bot2.get('id'):
            return self.bot1
        return None

    def is_game_over(self):
        return self.status == 'FINISHED'

    def check_win_conditions(self):
        if not self.bot1['isAlive'] and not self.bot2['isAlive']:
            self.status = 'FINISHED'
            self.winner = None
            self.finish_reason = 'DOUBLE_KO'
            return True

        if not self.bot2['isAlive']:
            self.status = 'FINISHED'
            self.winner = self.bot1
            self.finish_reason = 'ELIMINATION'
            return True

        if not self.bot1['isAlive']:
            self.status = 'FINISHED'
            self.winner = self.bot2
            self.finish_reason = 'ELIMINATION'
            return True

        if self.round_number > self.max_rounds:
            self.status = 'FINISHED'
            self.finish_reason = 'MAX_ROUNDS_REACHED'
            if self.bot1['hp'] > self.bot2['hp']:
                self.winner = self.bot1
            elif self.bot2['hp'] > self.bot1['hp']:
                self.winner = self.bot2
            else:
                self.winner = None
            return True

        return False

    def next_turn(self):
        if self.is_game_over():
            return False

        if self.is_v2:
            self._apply_end_of_turn_hazard(self.active_bot)
            if self.is_game_over():
                return False

        if self.active_bot['id'] == self.bot1['id']:
            self.active_bot = self.bot2
        else:
            self.round_number += 1
            if self.round_number > self.max_rounds:
                self.check_win_conditions()
                return False
            if self.is_v2:
                self._tick_board_entities()
                self.bot2['ap'] = self.bot2['maxAp']
                self.bot2['mp'] = self.bot2['maxMp']
            else:
                self.bot1['ap'] = self.bot1['maxAp']
                self.bot2['ap'] = self.bot2['maxAp']
            self.active_bot = self.bot1

        if self.is_v2:
            self._apply_start_of_turn(self.active_bot)
            return not self.is_game_over()

        self.active_bot['shieldActive'] = False
        return True

    def _collect_aoe_targets(self, caster, center_pos, aoe, include_self=False):
        targets = []
        radius = aoe.get('radius', 0) if isinstance(aoe, dict) else 0
        shape = aoe.get('shape', 'none') if isinstance(aoe, dict) else 'none'

        def in_aoe(pos):
            if not pos:
                return False
            dx = abs(pos['x'] - center_pos['x'])
            dy = abs(pos['y'] - center_pos['y'])
            if shape == 'circle':
                return dx + dy <= radius
            if shape == 'cross':
                return (dx == 0 and dy <= radius) or (dy == 0 and dx <= radius)
            return dx == 0 and dy == 0

        for bot in (self.bot1, self.bot2):
            if not bot or not bot.get('isAlive') or not bot.get('position'):
                continue
            if not include_self and bot['id'] == caster['id']:
                continue
            if in_aoe(bot['position']):
                targets.append(('BOT', bot))

        for entity in list(self.grid.board_entities):
            if entity.get('type') != 'DECOY':
                continue
            if in_aoe({'x': entity['x'], 'y': entity['y']}):
                targets.append(('DECOY', entity))

        return targets

    def _execute_cast_v2(self, bot, raw_action):
        raw_spell_id = raw_action.get('spellId')
        spell_id = str(raw_spell_id).strip().lower() if isinstance(raw_spell_id, str) else ''
        spell = get_spell_by_id(spell_id)
        if not spell:
            return {'success': False, 'reason': 'UNKNOWN_SPELL'}
        if spell['className'] != bot.get('class'):
            return {'success': False, 'reason': 'SKILL_NOT_ALLOWED_FOR_CLASS'}
        if isinstance(bot.get('loadout'), list) and spell['id'] not in bot['loadout']:
            return {'success': False, 'reason': 'SPELL_NOT_IN_LOADOUT'}
        cooldowns = bot.setdefault('cooldowns', {})
        if cooldowns.get(spell['id'], 0) > 0:
            return {
                'success': False,
                'reason': 'SPELL_ON_COOLDOWN',
                'cooldown': cooldowns[spell['id']],
            }
        if bot['ap'] < spell['apCost']:
            return {'success': False, 'reason': 'INSUFFICIENT_AP'}
        if bot['mp'] < spell['mpCost']:
            return {'success': False, 'reason': 'INSUFFICIENT_MP'}

        opponent = self.get_opponent(bot['id'])
        events = []
        target_pos = None
        target_bot = None
        target_decoy = None
        direction = None

        targeting = spell['targeting']
        if targeting == 'self':
            target_pos = dict(bot['position'])
        elif targeting == 'direction':
            raw_dir = raw_action.get('direction')
            direction = str(raw_dir).upper() if isinstance(raw_dir, str) else ''
            if direction not in DIRECTION_DELTAS:
                return {'success': False, 'reason': 'INVALID_DIRECTION'}
        else:
            raw_target = raw_action.get('target')
            if _is_valid_grid_point(raw_target):
                target_pos = {'x': raw_target['x'], 'y': raw_target['y']}
            elif isinstance(raw_target, dict) and _is_valid_grid_point(raw_target.get('position')):
                pos = raw_target['position']
                target_pos = {'x': pos['x'], 'y': pos['y']}
            elif targeting != 'cell':
                target_id = raw_action.get('targetId')
                if target_id:
                    if opponent and target_id == opponent['id']:
                        target_bot = opponent
                        target_pos = dict(opponent['position'])
                    else:
                        return {'success': False, 'reason': 'INVALID_TARGET'}
                elif opponent and opponent.get('isAlive'):
                    target_bot = opponent
                    target_pos = dict(opponent['position'])

            if not target_pos or not self.grid.is_within_bounds(target_pos['x'], target_pos['y']):
                return {'success': False, 'reason': 'INVALID_TARGET'}

            dist = self.grid.get_distance(bot['position'], target_pos)
            if dist < spell['minRange']:
                return {
                    'success': False,
                    'reason': 'BELOW_MIN_RANGE',
                    'distance': dist,
                    'minRange': spell['minRange'],
                }
            eff_max = self._effective_range(bot, spell['maxRange'], targeting)
            if dist > eff_max:
                return {
                    'success': False,
                    'reason': 'OUT_OF_RANGE',
                    'distance': dist,
                    'range': eff_max,
                }
            if (
                spell['lineOnly']
                and bot['position']['x'] != target_pos['x']
                and bot['position']['y'] != target_pos['y']
            ):
                return {'success': False, 'reason': 'NOT_IN_LINE'}
            if (
                spell['requiresLoS']
                and not self.grid.has_line_of_sight(bot['position'], target_pos)
            ):
                return {'success': False, 'reason': 'LINE_OF_SIGHT_BLOCKED'}

            if targeting == 'cell':
                if not self.grid.is_cell_free(target_pos['x'], target_pos['y']):
                    return {'success': False, 'reason': 'CELL_OCCUPIED'}
            elif targeting in ('enemy', 'enemy_or_cell'):
                if not target_bot:
                    if (
                        opponent
                        and opponent.get('isAlive')
                        and opponent['position']['x'] == target_pos['x']
                        and opponent['position']['y'] == target_pos['y']
                    ):
                        target_bot = opponent
                    else:
                        target_decoy = self.grid.get_decoy_at(target_pos['x'], target_pos['y'])
                if targeting == 'enemy' and not target_bot and not target_decoy:
                    return {'success': False, 'reason': 'INVALID_TARGET'}

        bot['ap'] -= spell['apCost']
        bot['mp'] -= spell['mpCost']
        if spell['cooldownTurns'] > 0:
            cooldowns[spell['id']] = spell['cooldownTurns']

        total_damage = 0
        total_absorbed = 0
        steps_moved = 0

        for effect in spell['effects']:
            eff_type = effect['type']
            if eff_type == 'DASH':
                delta = DIRECTION_DELTAS[direction]
                prev = dict(bot['position'])
                for _ in range(effect['maxSteps']):
                    nxt = {
                        'x': bot['position']['x'] + delta[0],
                        'y': bot['position']['y'] + delta[1],
                    }
                    if not self.grid.move_bot(bot['id'], nxt):
                        break
                    steps_moved += 1
                    self._check_and_trigger_trap(bot, events)
                    self._check_and_pickup_drop(bot, events)
                    if self._check_and_trigger_portal(bot, events):
                        break
                bot['direction'] = direction
                if steps_moved > 0:
                    events.append(
                        {
                            'type': 'BOT_MOVED',
                            'botId': bot['id'],
                            'from': prev,
                            'to': dict(bot['position']),
                            'direction': direction,
                        }
                    )
            elif eff_type == 'DAMAGE_IF_ADJACENT':
                if (
                    opponent
                    and opponent.get('isAlive')
                    and self.grid.get_distance(bot['position'], opponent['position']) == 1
                    and self.grid.has_line_of_sight(bot['position'], opponent['position'])
                ):
                    dmg, absorbed = self._apply_direct_damage(
                        bot, opponent, effect['amount'], events=events
                    )
                    total_damage += dmg
                    total_absorbed += absorbed
                    target_bot = opponent
                    if not opponent['isAlive']:
                        events.append(
                            {
                                'type': 'BOT_ELIMINATED',
                                'botId': opponent['id'],
                                'eliminatedBy': bot['id'],
                            }
                        )
            elif eff_type == 'TELEPORT':
                prev = dict(bot['position'])
                self.grid.teleport_bot(bot['id'], target_pos)
                events.append(
                    {
                        'type': 'BOT_TELEPORTED',
                        'botId': bot['id'],
                        'from': prev,
                        'to': dict(bot['position']),
                        'spellId': spell['id'],
                    }
                )
                self._check_and_trigger_trap(bot, events)
                self._check_and_pickup_drop(bot, events)
                self._check_and_trigger_portal(bot, events)
            elif eff_type == 'DAMAGE':
                aoe = spell.get('aoe') or {}
                if aoe.get('shape') and aoe['shape'] != 'none':
                    hits = self._collect_aoe_targets(
                        bot, target_pos, aoe, bool(effect.get('includeSelf'))
                    )
                    for kind, entity in hits:
                        if kind == 'BOT':
                            dmg, absorbed = self._apply_direct_damage(
                                bot,
                                entity,
                                effect['amount'],
                                shield_penetration=effect.get('shieldPenetration', 0.0),
                                events=events,
                            )
                            total_damage += dmg
                            total_absorbed += absorbed
                            if not entity['isAlive']:
                                events.append(
                                    {
                                        'type': 'BOT_ELIMINATED',
                                        'botId': entity['id'],
                                        'eliminatedBy': bot['id'],
                                    }
                                )
                        else:
                            self._damage_decoy(entity, effect['amount'], events, bot['id'])
                elif target_bot and target_bot.get('isAlive'):
                    dmg, absorbed = self._apply_direct_damage(
                        bot,
                        target_bot,
                        effect['amount'],
                        shield_penetration=effect.get('shieldPenetration', 0.0),
                        events=events,
                    )
                    total_damage += dmg
                    total_absorbed += absorbed
                    if not target_bot['isAlive']:
                        events.append(
                            {
                                'type': 'BOT_ELIMINATED',
                                'botId': target_bot['id'],
                                'eliminatedBy': bot['id'],
                            }
                        )
                elif target_decoy:
                    self._damage_decoy(target_decoy, effect['amount'], events, bot['id'])
            elif eff_type == 'PUSH' and target_bot and target_bot.get('isAlive'):
                raw_dx = target_bot['position']['x'] - bot['position']['x']
                raw_dy = target_bot['position']['y'] - bot['position']['y']
                dx = 0 if raw_dx == 0 else (1 if raw_dx > 0 else -1)
                dy = 0 if raw_dy == 0 else (1 if raw_dy > 0 else -1)
                self._resolve_forced_move(
                    target_bot, dx, dy, effect['distance'], events, bot['id']
                )
            elif eff_type == 'PULL' and target_bot and target_bot.get('isAlive'):
                raw_dx = bot['position']['x'] - target_bot['position']['x']
                raw_dy = bot['position']['y'] - target_bot['position']['y']
                dx = 0 if raw_dx == 0 else (1 if raw_dx > 0 else -1)
                dy = 0 if raw_dy == 0 else (1 if raw_dy > 0 else -1)
                self._resolve_forced_move(
                    target_bot, dx, dy, effect['distance'], events, bot['id']
                )
            elif eff_type == 'STATUS':
                status_target = bot if targeting == 'self' else target_bot
                if status_target and status_target.get('isAlive'):
                    spec = {
                        'type': effect['status'],
                        'remainingTurns': effect.get('durationTurns', 1),
                    }
                    for field in ('ratio', 'reflectRatio', 'damageBonus', 'mpBonus', 'amount'):
                        if field in effect:
                            spec[field] = effect[field]
                    self.apply_status(status_target, spec, events)
                    if effect['status'] == 'RAGE' and effect.get('mpBonus'):
                        bot['mp'] += effect['mpBonus']
            elif eff_type == 'HEAL':
                healed = min(bot['maxHp'] - bot['hp'], effect['amount'])
                bot['hp'] += healed
                events.append(
                    {
                        'type': 'HEAL_APPLIED',
                        'targetId': bot['id'],
                        'amount': healed,
                        'remainingHp': bot['hp'],
                    }
                )
            elif eff_type == 'SUMMON':
                existing_owned = [
                    e
                    for e in self.grid.board_entities
                    if e['type'] == effect['entityType'] and e['ownerId'] == bot['id']
                ]
                if len(existing_owned) >= effect.get('maxPerPlayer', 1):
                    oldest = existing_owned[0]
                    self.grid.board_entities = [
                        e for e in self.grid.board_entities if e['id'] != oldest['id']
                    ]
                    events.append(
                        {
                            'type': 'ENTITY_EXPIRED',
                            'entityId': oldest['id'],
                            'entityType': oldest['type'],
                            'ownerId': oldest['ownerId'],
                        }
                    )
                self._entity_seq += 1
                entity = {
                    'id': '{0}_{1}'.format(effect['entityType'].lower(), self._entity_seq),
                    'type': effect['entityType'],
                    'ownerId': bot['id'],
                    'x': target_pos['x'],
                    'y': target_pos['y'],
                    'ttlRounds': effect['ttlRounds'],
                }
                if effect['entityType'] == 'DECOY':
                    entity['hp'] = effect.get('hp', 1)
                if effect.get('mpPenalty'):
                    entity['mpPenalty'] = effect['mpPenalty']
                self.grid.board_entities.append(entity)
                events.append(
                    {
                        'type': 'TRAP_PLACED' if effect['entityType'] == 'TRAP' else 'DECOY_SPAWNED',
                        'entity': dict(entity),
                    }
                )

        events.insert(
            0,
            {
                'type': 'SPELL_CAST',
                'spellId': spell['id'],
                'botId': bot['id'],
                'targetId': target_bot['id'] if target_bot else None,
                'targetPos': dict(target_pos) if target_pos else None,
                'damage': total_damage,
                'shieldAbsorbed': total_absorbed,
            },
        )

        game_over = self.check_win_conditions()
        if not game_over and bot['ap'] == 0 and bot['mp'] == 0:
            self.next_turn()

        return {
            'success': True,
            'action': 'CAST',
            'spellId': spell['id'],
            'targetId': target_bot['id'] if target_bot else None,
            'stepsMoved': steps_moved,
            'damage': total_damage,
            'shieldAbsorbed': total_absorbed,
            'apRemaining': bot['ap'],
            'mpRemaining': bot['mp'],
            'apSpent': spell['apCost'],
            'mpSpent': spell['mpCost'],
            'elimination': (not opponent['isAlive']) if opponent else False,
            'events': events,
        }

    def execute_action(self, bot_id, action):
        if self.status != 'IN_PROGRESS':
            return {'success': False, 'reason': 'GAME_NOT_IN_PROGRESS'}

        if not self.active_bot or self.active_bot['id'] != bot_id:
            return {'success': False, 'reason': 'NOT_YOUR_TURN'}

        bot = self.active_bot
        if not bot['isAlive']:
            return {'success': False, 'reason': 'BOT_DEAD'}

        raw_type = action.get('type') if isinstance(action, dict) else None
        action_type = str(raw_type).upper() if raw_type else ''
        cost = ACTION_COSTS.get(action_type)

        if cost is None:
            return {'success': False, 'reason': 'INVALID_ACTION_TYPE'}

        if action_type == 'CAST':
            if not self.is_v2:
                return {'success': False, 'reason': 'INVALID_ACTION_TYPE'}
            return self._execute_cast_v2(bot, action)

        if self.is_v2 and action_type in CLASS_SKILLS:
            alias_map = {
                'CHARGE': 'charge',
                'SHIELD': 'shield',
                'SNIPE': 'piercing_snipe',
            }
            payload = dict(action)
            payload['spellId'] = alias_map[action_type]
            return self._execute_cast_v2(bot, payload)

        required_class = CLASS_SKILLS.get(action_type)
        if required_class and bot.get('class') != required_class:
            return {'success': False, 'reason': 'SKILL_NOT_ALLOWED_FOR_CLASS'}

        if action_type == 'PASS':
            bot['ap'] = 0
            if self.is_v2:
                bot['mp'] = 0
            self.next_turn()
            if self.is_v2:
                return {'success': True, 'action': 'PASS', 'apSpent': 0, 'mpSpent': 0}
            return {'success': True, 'action': 'PASS'}

        if action_type == 'MOVE':
            if self.is_v2:
                if bot['mp'] < cost:
                    return {'success': False, 'reason': 'INSUFFICIENT_MP'}
            elif bot['ap'] < cost:
                return {'success': False, 'reason': 'INSUFFICIENT_AP'}

            target_pos = action.get('target')
            direction = action.get('direction')
            if not target_pos and direction:
                delta = DIRECTION_DELTAS.get(str(direction).upper())
                if not delta:
                    return {'success': False, 'reason': 'INVALID_DIRECTION'}
                target_pos = {
                    'x': bot['position']['x'] + delta[0],
                    'y': bot['position']['y'] + delta[1],
                }

            if not isinstance(target_pos, dict):
                return {'success': False, 'reason': 'MISSING_TARGET_OR_DIRECTION'}

            if not self.grid.move_bot(bot['id'], target_pos):
                return {'success': False, 'reason': 'ILLEGAL_MOVE'}

            events = []
            if self.is_v2:
                bot['mp'] -= cost
                self._check_and_trigger_trap(bot, events)
                self._check_and_pickup_drop(bot, events)
                self._check_and_trigger_portal(bot, events)
            else:
                bot['ap'] -= cost
            if direction:
                bot['direction'] = str(direction).upper()

            turn_ended = (
                (bot['ap'] == 0 and bot['mp'] == 0)
                if self.is_v2
                else (bot['ap'] == 0)
            )
            if turn_ended:
                self.next_turn()

            result = {
                'success': True,
                'action': 'MOVE',
                'position': dict(bot['position']),
                'apRemaining': bot['ap'],
            }
            if self.is_v2:
                result['mpRemaining'] = bot['mp']
                result['apSpent'] = 0
                result['mpSpent'] = cost
            if events:
                result['events'] = events
            return result

        if bot['ap'] < cost:
            return {'success': False, 'reason': 'INSUFFICIENT_AP'}

        if action_type == 'ATTACK':
            opponent = self.get_opponent(bot['id'])
            if not opponent or not opponent['isAlive']:
                return {'success': False, 'reason': 'NO_TARGET'}

            target_decoy = None
            raw_target = action.get('target')
            if self.is_v2 and _is_valid_grid_point(raw_target):
                target_decoy = self.grid.get_decoy_at(raw_target['x'], raw_target['y'])

            target_id = action.get('targetId')
            if not target_decoy and target_id and target_id != opponent['id']:
                return {'success': False, 'reason': 'INVALID_TARGET_ID'}

            target_pos = (
                {'x': target_decoy['x'], 'y': target_decoy['y']}
                if target_decoy
                else opponent['position']
            )
            dist = self.grid.get_distance(bot['position'], target_pos)
            eff_range = self._effective_range(bot, bot['range'], 'enemy')
            if dist > eff_range:
                return {
                    'success': False,
                    'reason': 'OUT_OF_RANGE',
                    'distance': dist,
                    'range': eff_range,
                }

            if not self.grid.has_line_of_sight(bot['position'], target_pos):
                return {
                    'success': False,
                    'reason': 'LINE_OF_SIGHT_BLOCKED',
                }

            bot['ap'] -= cost
            events = []
            if target_decoy:
                self._damage_decoy(target_decoy, bot['damage'], events, bot['id'])
                damage = bot['damage']
                shield_absorbed = 0
            else:
                damage, shield_absorbed = self._apply_direct_damage(
                    bot, opponent, bot['damage'], events=events
                )

            game_over = self.check_win_conditions()
            should_end_turn = (
                (bot['ap'] == 0 and bot['mp'] == 0)
                if self.is_v2
                else (bot['ap'] == 0)
            )
            if not game_over and should_end_turn:
                self.next_turn()

            res = {
                'success': True,
                'action': 'ATTACK',
                'targetId': target_decoy['id'] if target_decoy else opponent['id'],
                'damage': damage,
                'shieldAbsorbed': shield_absorbed,
                'targetHp': target_decoy['hp'] if target_decoy else opponent['hp'],
                'apRemaining': bot['ap'],
                'elimination': False if target_decoy else (not opponent['isAlive']),
            }
            if self.is_v2:
                res['mpRemaining'] = bot['mp']
                res['apSpent'] = cost
                res['mpSpent'] = 0
            if events:
                res['events'] = events
            return res

        if action_type == 'SHIELD':
            bot['ap'] -= cost
            bot['shieldActive'] = True

            should_end_turn = (
                (bot['ap'] == 0 and bot['mp'] == 0)
                if self.is_v2
                else (bot['ap'] == 0)
            )
            if should_end_turn:
                self.next_turn()

            res = {
                'success': True,
                'action': 'SHIELD',
                'shieldActive': True,
                'apRemaining': bot['ap'],
            }
            if self.is_v2:
                res['mpRemaining'] = bot['mp']
                res['apSpent'] = cost
                res['mpSpent'] = 0
            return res

        if action_type == 'CHARGE':
            raw_dir = action.get('direction')
            direction = str(raw_dir).upper() if isinstance(raw_dir, str) else ''
            delta = DIRECTION_DELTAS.get(direction)
            if not delta:
                return {'success': False, 'reason': 'INVALID_DIRECTION'}

            steps_moved = 0
            for _ in range(2):
                next_pos = {
                    'x': bot['position']['x'] + delta[0],
                    'y': bot['position']['y'] + delta[1],
                }
                if not self.grid.move_bot(bot['id'], next_pos):
                    break
                steps_moved += 1

            opponent = self.get_opponent(bot['id'])
            can_hit = (
                opponent is not None
                and opponent.get('isAlive')
                and self.grid.get_distance(bot['position'], opponent['position']) == 1
                and self.grid.has_line_of_sight(bot['position'], opponent['position'])
            )

            if steps_moved == 0 and not can_hit:
                return {'success': False, 'reason': 'ILLEGAL_MOVE'}

            bot['direction'] = direction
            bot['ap'] -= cost

            damage = 0
            shield_absorbed = 0
            if can_hit:
                raw_damage = (bot['damage'] * 7) // 5
                damage, shield_absorbed = self._apply_damage(opponent, raw_damage)

            game_over = self.check_win_conditions()
            should_end_turn = (
                (bot['ap'] == 0 and bot['mp'] == 0)
                if self.is_v2
                else (bot['ap'] == 0)
            )
            if not game_over and should_end_turn:
                self.next_turn()

            res = {
                'success': True,
                'action': 'CHARGE',
                'stepsMoved': steps_moved,
                'position': dict(bot['position']),
                'targetId': opponent['id'] if can_hit else None,
                'damage': damage,
                'shieldAbsorbed': shield_absorbed,
                'targetHp': opponent['hp'] if can_hit else None,
                'apRemaining': bot['ap'],
                'elimination': not opponent['isAlive'] if can_hit else False,
            }
            if self.is_v2:
                res['mpRemaining'] = bot['mp']
                res['apSpent'] = cost
                res['mpSpent'] = 0
            return res

        if action_type == 'SNIPE':
            opponent = self.get_opponent(bot['id'])
            if not opponent or not opponent['isAlive']:
                return {'success': False, 'reason': 'NO_TARGET'}

            target_id = action.get('targetId')
            if target_id and target_id != opponent['id']:
                return {'success': False, 'reason': 'INVALID_TARGET_ID'}

            effective_range = bot['range'] + 2
            dist = self.grid.get_distance(bot['position'], opponent['position'])
            if dist > effective_range:
                return {
                    'success': False,
                    'reason': 'OUT_OF_RANGE',
                    'distance': dist,
                    'range': effective_range,
                }

            if not self.grid.has_line_of_sight(bot['position'], opponent['position']):
                return {
                    'success': False,
                    'reason': 'LINE_OF_SIGHT_BLOCKED',
                }

            bot['ap'] -= cost
            raw_damage = (bot['damage'] * 3) // 2
            damage, shield_absorbed = self._apply_damage(opponent, raw_damage)

            game_over = self.check_win_conditions()
            should_end_turn = (
                (bot['ap'] == 0 and bot['mp'] == 0)
                if self.is_v2
                else (bot['ap'] == 0)
            )
            if not game_over and should_end_turn:
                self.next_turn()

            res = {
                'success': True,
                'action': 'SNIPE',
                'targetId': opponent['id'],
                'damage': damage,
                'shieldAbsorbed': shield_absorbed,
                'targetHp': opponent['hp'],
                'apRemaining': bot['ap'],
                'elimination': not opponent['isAlive'],
            }
            if self.is_v2:
                res['mpRemaining'] = bot['mp']
                res['apSpent'] = cost
                res['mpSpent'] = 0
            return res

        return {'success': False, 'reason': 'UNKNOWN_ACTION'}


class MatchLogger:
    """Générateur de logs JSON structurés identiques à MatchLogger.js."""

    def __init__(self, match_id=None):
        self.match_id = match_id or 'match_{0}'.format(int(time.time() * 1000))
        self.log = None
        self.current_round = None
        self.step_counter = 0

    def start_match(
        self,
        match_id,
        grid,
        bots,
        max_rounds=50,
        sudden_death=None,
        engine_version=DEFAULT_ENGINE_VERSION,
        map_seed=None,
        template=None,
        symmetry=None,
        modifiers=None,
    ):
        self.match_id = match_id or self.match_id
        self.step_counter = 0
        sudden_death_meta = (
            {
                'startRound': sudden_death['startRound'],
                'shrinkInterval': sudden_death['shrinkInterval'],
                'damagePerRound': sudden_death['damagePerRound'],
                'clearObstaclesOnStart': sudden_death['clearObstaclesOnStart'],
            }
            if isinstance(sudden_death, dict) and sudden_death.get('enabled') is not False
            else None
        )
        grid_meta = {
            'width': grid.width,
            'height': grid.height,
            'obstacles': [dict(o) for o in grid.obstacles],
        }
        if template:
            grid_meta['template'] = template
        if symmetry:
            grid_meta['symmetry'] = symmetry
        if grid.tactical_tiles:
            grid_meta['tacticalTiles'] = [dict(t) for t in grid.tactical_tiles]
        if getattr(grid, 'portals', None):
            grid_meta['portals'] = [dict(p) for p in grid.portals]

        metadata = {
            'engineVersion': engine_version or DEFAULT_ENGINE_VERSION,
            'matchId': self.match_id,
            'date': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
            'maxRounds': max_rounds,
            'suddenDeath': sudden_death_meta,
            'grid': grid_meta,
            'bots': [
                {
                    'id': b['id'],
                    'name': b['name'],
                    'class': b['class'],
                    'maxHp': b['maxHp'],
                    'range': b['range'],
                    'damage': b['damage'],
                    'maxAp': b['maxAp'],
                    **({'maxMp': b['maxMp']} if b.get('maxMp') is not None else {}),
                    **(
                        {'loadout': list(b['loadout'])}
                        if isinstance(b.get('loadout'), list)
                        else {}
                    ),
                    'initialPosition': (
                        dict(b['position']) if b.get('position') else None
                    ),
                    'initialDirection': b.get('direction', 'EAST'),
                }
                for b in bots
            ],
        }
        if map_seed is not None:
            metadata['mapSeed'] = map_seed
        if isinstance(modifiers, dict) and modifiers:
            metadata['modifiers'] = dict(modifiers)

        self.log = {
            'metadata': metadata,
            'rounds': [],
            'result': None,
        }

    def start_round(self, round_number):
        for r in self.log['rounds']:
            if r['roundNumber'] == round_number:
                self.current_round = r
                return r

        grid_meta = self.log['metadata']['grid']
        round_entry = {
            'roundNumber': round_number,
            'obstaclesActive': True,
            'safeZone': {
                'minX': 0,
                'maxX': max(0, grid_meta['width'] - 1),
                'minY': 0,
                'maxY': max(0, grid_meta['height'] - 1),
            },
            'environmentEvents': [],
            'turns': [],
        }
        self.log['rounds'].append(round_entry)
        self.current_round = round_entry
        return round_entry

    def log_round_environment(self, round_number, env_result):
        round_entry = self.start_round(round_number)
        if 'obstaclesActive' in env_result:
            round_entry['obstaclesActive'] = bool(env_result['obstaclesActive'])
        if 'safeZone' in env_result and env_result['safeZone']:
            round_entry['safeZone'] = dict(env_result['safeZone'])
        if isinstance(env_result.get('boardEntities'), list):
            round_entry['boardEntities'] = [
                dict(e) for e in env_result['boardEntities']
            ]
        if isinstance(env_result.get('upcomingDrops'), list):
            round_entry['upcomingDrops'] = [
                dict(d) for d in env_result['upcomingDrops']
            ]
        if isinstance(env_result.get('activeDrops'), list):
            round_entry['activeDrops'] = [
                dict(d) for d in env_result['activeDrops']
            ]
        if isinstance(env_result.get('portalStates'), list):
            round_entry['portalStates'] = [
                dict(p) for p in env_result['portalStates']
            ]
        for evt in env_result.get('events') or []:
            copy_evt = dict(evt)
            if 'safeZone' in copy_evt and isinstance(copy_evt['safeZone'], dict):
                copy_evt['safeZone'] = dict(copy_evt['safeZone'])
            round_entry['environmentEvents'].append(copy_evt)
        return round_entry

    def log_turn(
        self,
        bot_id,
        action,
        result,
        events,
        bot_states,
        logs=None,
        log_truncated=False,
    ):
        if not self.current_round:
            self.start_round(1)

        bounded_logs = []
        truncated = bool(log_truncated)
        for raw in (logs or []):
            msg = str(raw)
            if len(msg) > MAX_LOG_MESSAGE_LENGTH:
                msg = msg[:MAX_LOG_MESSAGE_LENGTH]
                truncated = True
            if len(bounded_logs) >= MAX_LOGS_PER_TURN:
                truncated = True
                break
            bounded_logs.append(msg)

        self.step_counter += 1
        turn_entry = {
            'step': self.step_counter,
            'botId': bot_id,
            'action': dict(action) if isinstance(action, dict) else {},
            'result': dict(result) if isinstance(result, dict) else {},
            'events': [dict(e) for e in events],
            'snapshot': [
                {
                    'id': b['id'],
                    'hp': b['hp'],
                    'ap': b['ap'],
                    **({'maxAp': b['maxAp']} if b.get('maxAp') is not None else {}),
                    **({'mp': b['mp']} if b.get('mp') is not None else {}),
                    **({'maxMp': b['maxMp']} if b.get('maxMp') is not None else {}),
                    'position': dict(b['position']) if b.get('position') else None,
                    'direction': b.get('direction', 'EAST'),
                    'isAlive': b.get('isAlive', True),
                    'shieldActive': bool(b.get('shieldActive', False)),
                    **(
                        {'statuses': [dict(s) for s in b['statuses']]}
                        if isinstance(b.get('statuses'), list)
                        else {}
                    ),
                    **(
                        {'cooldowns': dict(b['cooldowns'])}
                        if isinstance(b.get('cooldowns'), dict)
                        else {}
                    ),
                }
                for b in bot_states
            ],
        }
        if bounded_logs:
            turn_entry['logs'] = bounded_logs
        if truncated:
            turn_entry['logTruncated'] = True
        self.current_round['turns'].append(turn_entry)
        return turn_entry

    def end_match(self, winner_id, reason, final_bots):
        self.log['result'] = {
            'winnerId': winner_id,
            'reason': reason,
            'totalRounds': len(self.log['rounds']),
            'finalBots': [
                {
                    'id': b['id'],
                    'hp': b['hp'],
                    'isAlive': b.get('isAlive', True),
                    'position': dict(b['position']) if b.get('position') else None,
                }
                for b in final_bots
            ],
        }
        return self.log['result']
