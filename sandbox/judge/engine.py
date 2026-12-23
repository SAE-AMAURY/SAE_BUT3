"""Moteur de jeu 2D Python aligné sur backend/services/engine/."""

from datetime import datetime, timezone
import time

DEFAULT_ENGINE_VERSION = '1.0.0'
ENGINE_VERSION_V2 = '2.0.0'
MAX_ACTIONS_PER_TURN = 12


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

    def __init__(self, width=10, height=10, obstacles=None, spawns=None):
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

    def is_cell_free(self, x, y):
        return (
            self.is_within_bounds(x, y)
            and not self.is_obstacle(x, y)
            and (x, y) not in self.occupied_cells
        )

    def get_distance(self, pos_a, pos_b):
        return abs(pos_a['x'] - pos_b['x']) + abs(pos_a['y'] - pos_b['y'])

    def has_line_of_sight(self, pos_a, pos_b):
        return has_line_of_sight(
            pos_a,
            pos_b,
            width=self.width,
            height=self.height,
            is_obstacle=self.is_obstacle,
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
        return {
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
    ):
        self.grid = grid
        self.bot1 = bot1
        self.bot2 = bot2
        self.max_rounds = max_rounds
        self.engine_version = engine_version or DEFAULT_ENGINE_VERSION
        self.is_v2 = is_v2_engine(self.engine_version)
        self.max_ap = 6 if (self.is_v2 and max_ap == 3) else max_ap
        self.max_mp = max_mp
        effective_sd = (
            {'startRound': 20} if (sudden_death is None and self.is_v2) else sudden_death
        )
        self.sudden_death = normalize_sudden_death_config(effective_sd)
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

        if (
            not self.sudden_death['enabled']
            or self.round_number < self.sudden_death['startRound']
        ):
            return {
                'roundNumber': self.round_number,
                'suddenDeathActive': False,
                'obstaclesActive': self.obstacles_active,
                'safeZone': dict(self.safe_zone),
                'events': [],
            }

        events = []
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

        return {
            'roundNumber': self.round_number,
            'suddenDeathActive': True,
            'obstaclesActive': self.obstacles_active,
            'safeZone': dict(self.safe_zone),
            'events': events,
        }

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
        bot['ap'] = bot['maxAp']
        if self.is_v2:
            if bot.get('maxMp') is None:
                bot['maxMp'] = cls_data.get('baseMp', self.max_mp)
            bot['mp'] = bot['maxMp']
        bot['isAlive'] = bot['hp'] > 0
        bot['shieldActive'] = False

    def _apply_damage(self, target, raw_damage):
        shield_absorbed = 0
        damage = raw_damage
        if target.get('shieldActive'):
            damage = raw_damage // 2
            shield_absorbed = raw_damage - damage
            target['shieldActive'] = False
        target['hp'] = max(0, target['hp'] - damage)
        if target['hp'] == 0:
            target['isAlive'] = False
        return damage, shield_absorbed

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

        if self.active_bot['id'] == self.bot1['id']:
            self.active_bot = self.bot2
        else:
            self.round_number += 1
            if self.round_number > self.max_rounds:
                self.check_win_conditions()
                return False
            self.bot1['ap'] = self.bot1['maxAp']
            self.bot2['ap'] = self.bot2['maxAp']
            if self.is_v2:
                self.bot1['mp'] = self.bot1['maxMp']
                self.bot2['mp'] = self.bot2['maxMp']
            self.active_bot = self.bot1

        self.active_bot['shieldActive'] = False
        return True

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

            if self.is_v2:
                bot['mp'] -= cost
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
            return result

        if bot['ap'] < cost:
            return {'success': False, 'reason': 'INSUFFICIENT_AP'}

        if action_type == 'ATTACK':
            opponent = self.get_opponent(bot['id'])
            if not opponent or not opponent['isAlive']:
                return {'success': False, 'reason': 'NO_TARGET'}

            target_id = action.get('targetId')
            if target_id and target_id != opponent['id']:
                return {'success': False, 'reason': 'INVALID_TARGET_ID'}

            dist = self.grid.get_distance(bot['position'], opponent['position'])
            if dist > bot['range']:
                return {
                    'success': False,
                    'reason': 'OUT_OF_RANGE',
                    'distance': dist,
                    'range': bot['range'],
                }

            if not self.grid.has_line_of_sight(bot['position'], opponent['position']):
                return {
                    'success': False,
                    'reason': 'LINE_OF_SIGHT_BLOCKED',
                }

            bot['ap'] -= cost
            damage, shield_absorbed = self._apply_damage(opponent, bot['damage'])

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
        for evt in env_result.get('events') or []:
            copy_evt = dict(evt)
            if 'safeZone' in copy_evt and isinstance(copy_evt['safeZone'], dict):
                copy_evt['safeZone'] = dict(copy_evt['safeZone'])
            round_entry['environmentEvents'].append(copy_evt)
        return round_entry

    def log_turn(self, bot_id, action, result, events, bot_states):
        if not self.current_round:
            self.start_round(1)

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
                }
                for b in bot_states
            ],
        }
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
