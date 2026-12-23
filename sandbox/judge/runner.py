"""Exécution sécurisée des scripts joueurs Python dans le Juge."""

import io
import sys

from .ast_validator import validate_bot_ast
from .engine import (
    CombatLoop,
    DEFAULT_ENGINE_VERSION,
    Grid,
    MAX_ACTIONS_PER_TURN,
    MAX_LOGS_PER_TURN,
    MAX_LOG_MESSAGE_LENGTH,
    MatchLogger,
    is_v2_engine,
    normalize_sudden_death_config,
)
from .map_generator import V2_MAP_LIMITS, generate_v2_map
from .polymorphism import PolymorphicGameContext, generate_polymorphic_api

SAFE_BUILTINS = {
    'abs': abs,
    'all': all,
    'any': any,
    'bool': bool,
    'dict': dict,
    'enumerate': enumerate,
    'float': float,
    'int': int,
    'isinstance': isinstance,
    'len': len,
    'list': list,
    'max': max,
    'min': min,
    'print': print,
    'range': range,
    'round': round,
    'set': set,
    'sorted': sorted,
    'str': str,
    'sum': sum,
    'tuple': tuple,
    'zip': zip,
    'Exception': Exception,
    'ValueError': ValueError,
    'TypeError': TypeError,
    'KeyError': KeyError,
    'IndexError': IndexError,
    'ZeroDivisionError': ZeroDivisionError,
    'True': True,
    'False': False,
    'None': None,
}

MOVE_CANDIDATES = (
    ('UP', 0, -1),
    ('DOWN', 0, 1),
    ('LEFT', -1, 0),
    ('RIGHT', 1, 0),
)


class BotView(dict):
    """Dictionnaire accessible également via attributs (bot.x, bot.hp)."""

    def __getattr__(self, name):
        try:
            return self[name]
        except KeyError as exc:
            raise AttributeError(name) from exc


def _build_bot_view(bot):
    pos = bot.get('position') or {}
    view_data = dict(
        id=bot['id'],
        name=bot['name'],
        hp=bot['hp'],
        maxHp=bot['maxHp'],
        ap=bot['ap'],
        maxAp=bot['maxAp'],
        range=bot['range'],
        damage=bot['damage'],
        x=pos.get('x', 0),
        y=pos.get('y', 0),
        position=dict(pos) if pos else None,
        direction=bot.get('direction', 'EAST'),
        isAlive=bot.get('isAlive', True),
        shieldActive=bool(bot.get('shieldActive', False)),
        **{'class': bot.get('class')},
    )
    if bot.get('mp') is not None:
        view_data['mp'] = bot['mp']
    if bot.get('maxMp') is not None:
        view_data['maxMp'] = bot['maxMp']
    if isinstance(bot.get('statuses'), list):
        view_data['statuses'] = [dict(s) for s in bot['statuses']]
    if isinstance(bot.get('cooldowns'), dict):
        view_data['cooldowns'] = dict(bot['cooldowns'])
    if isinstance(bot.get('loadout'), list):
        view_data['loadout'] = list(bot['loadout'])
    return BotView(**view_data)


def _extract_position(target):
    if target is None:
        return None
    if isinstance(target, dict):
        if isinstance(target.get('position'), dict):
            return target['position']
        if 'x' in target and 'y' in target:
            return {'x': target['x'], 'y': target['y']}
    return None


class GameContext:
    """API exposée à la fonction joueur def on_tick(game)."""

    def __init__(
        self,
        self_bot,
        opponent_bot,
        grid,
        round_number,
        safe_zone=None,
        sudden_death_active=False,
        active_drops=None,
        upcoming_drops=None,
    ):
        self._raw_self = self_bot
        self._raw_opponent = opponent_bot
        self._grid = grid
        self._active_drops = active_drops or []
        self._upcoming_drops = upcoming_drops or []
        self.round_number = round_number
        self.safe_zone = dict(safe_zone) if safe_zone else None
        self.sudden_death_active = bool(sudden_death_active)
        self.self = _build_bot_view(self_bot)
        self.me = self.self
        self.enemy = (
            _build_bot_view(opponent_bot)
            if opponent_bot and opponent_bot.get('isAlive', True)
            else None
        )
        self._queued_action = None
        self._logs = []
        self._log_truncated = False

    def log(self, *args):
        message = ' '.join(str(arg) for arg in args)
        if len(message) > MAX_LOG_MESSAGE_LENGTH:
            message = message[:MAX_LOG_MESSAGE_LENGTH]
            self._log_truncated = True
        if len(self._logs) >= MAX_LOGS_PER_TURN:
            self._log_truncated = True
            return None
        self._logs.append(message)
        return None

    def nearest_enemy(self):
        if not self._raw_opponent or not self._raw_opponent.get('isAlive', True):
            return None
        return _build_bot_view(self._raw_opponent)

    def distance_to(self, target):
        target_pos = _extract_position(target)
        if not target_pos or not self._raw_self.get('position'):
            return 999999
        return self._grid.get_distance(self._raw_self['position'], target_pos)

    def has_line_of_sight(self, target):
        target_pos = _extract_position(target)
        if not target_pos or not self._raw_self.get('position'):
            return False
        return self._grid.has_line_of_sight(self._raw_self['position'], target_pos)

    def scan(self):
        enemies = []
        if self._raw_opponent and self._raw_opponent.get('isAlive', True):
            enemies.append(_build_bot_view(self._raw_opponent))
        return {
            'roundNumber': self.round_number,
            'self': self.self,
            'enemies': enemies,
            'grid': self._grid.get_snapshot(),
            'safeZone': dict(self.safe_zone) if self.safe_zone else None,
            'suddenDeathActive': self.sudden_death_active,
            'activeDrops': self.get_pickups(),
            'upcomingDrops': self.get_upcoming_drops(),
            'portals': self.get_portals(),
            'tacticalTiles': self.get_tactical_tiles(),
            'boardEntities': self.get_entities(),
        }

    def move(self, direction):
        action = {'type': 'MOVE', 'direction': str(direction).upper()}
        self._queued_action = action
        return action

    def move_towards(self, target):
        target_pos = _extract_position(target)
        self_pos = self._raw_self.get('position')
        if not target_pos or not self_pos:
            return self.wait()

        current_dist = self._grid.get_distance(self_pos, target_pos)
        best_dir = None
        best_dist = current_dist

        for direction, dx, dy in MOVE_CANDIDATES:
            nx = self_pos['x'] + dx
            ny = self_pos['y'] + dy
            if not self._grid.is_cell_free(nx, ny):
                continue
            next_dist = self._grid.get_distance({'x': nx, 'y': ny}, target_pos)
            if next_dist < best_dist:
                best_dist = next_dist
                best_dir = direction

        if best_dir is None:
            for direction, dx, dy in MOVE_CANDIDATES:
                nx = self_pos['x'] + dx
                ny = self_pos['y'] + dy
                if self._grid.is_cell_free(nx, ny):
                    best_dir = direction
                    break

        if best_dir is None:
            return self.wait()
        return self.move(best_dir)

    def attack(self, target=None):
        action = {'type': 'ATTACK'}
        if isinstance(target, dict) and target.get('id'):
            action['targetId'] = target['id']
        self._queued_action = action
        return action

    def wait(self):
        action = {'type': 'PASS'}
        self._queued_action = action
        return action

    def pass_turn(self):
        return self.wait()

    def charge(self, direction):
        action = {'type': 'CHARGE', 'direction': str(direction).upper()}
        self._queued_action = action
        return action

    def shield(self):
        action = {'type': 'SHIELD'}
        self._queued_action = action
        return action

    def snipe(self, target=None):
        action = {'type': 'SNIPE'}
        if isinstance(target, dict) and target.get('id'):
            action['targetId'] = target['id']
        self._queued_action = action
        return action

    def cast(self, spell_id, target=None):
        action = {'type': 'CAST', 'spellId': str(spell_id)}
        if isinstance(target, str):
            action['direction'] = target.upper()
        elif isinstance(target, dict):
            if target.get('id'):
                action['targetId'] = target['id']
            pos = target.get('position') if isinstance(target.get('position'), dict) else target
            if 'x' in pos and 'y' in pos:
                action['target'] = {'x': pos['x'], 'y': pos['y']}
        self._queued_action = action
        return action

    def get_cooldowns(self):
        return dict(self._raw_self.get('cooldowns') or {})

    def get_statuses(self, target=None):
        bot = target if isinstance(target, dict) else self._raw_self
        return [dict(s) for s in (bot.get('statuses') or [])]

    def get_entities(self):
        return [dict(e) for e in getattr(self._grid, 'board_entities', [])]

    def get_pickups(self):
        return [dict(d) for d in self._active_drops]

    def get_upcoming_drops(self):
        return [dict(d) for d in self._upcoming_drops]

    def get_portals(self):
        return [dict(p) for p in getattr(self._grid, 'portals', [])]

    def get_tactical_tiles(self):
        return [dict(t) for t in getattr(self._grid, 'tactical_tiles', [])]

    def get_map_events(self):
        return {
            'activeDrops': self.get_pickups(),
            'upcomingDrops': self.get_upcoming_drops(),
            'portals': self.get_portals(),
            'tacticalTiles': self.get_tactical_tiles(),
            'boardEntities': self.get_entities(),
        }


def validate_and_compile_bot_script(code, ast_constraints=None):
    """Valide l'AST puis compile le script. Retourne (fn, error, violations)."""
    ast_result = validate_bot_ast(code, ast_constraints)
    if not ast_result['valid']:
        first = ast_result['violations'][0]
        return None, first['message'], ast_result['violations']

    namespace = {'__builtins__': SAFE_BUILTINS}
    captured_out = io.StringIO()
    old_stdout = sys.stdout
    try:
        sys.stdout = captured_out
        compiled = compile(code, '<bot_script>', 'exec')
        exec(compiled, namespace, namespace)
    except Exception as exc:
        return None, str(exc), []
    finally:
        sys.stdout = old_stdout

    on_tick = namespace.get('on_tick')
    if not callable(on_tick):
        return None, 'Fonction on_tick(game) introuvable', []

    return on_tick, None, []


def compile_bot_script(code, ast_constraints=None):
    """Compile un script joueur et retourne (on_tick_fn, compile_error)."""
    fn, err, _ = validate_and_compile_bot_script(code, ast_constraints)
    return fn, err


def _bot_states_snapshot(bot1, bot2, is_v2=False):
    states = []
    for b in (bot1, bot2):
        entry = {
            'id': b['id'],
            'hp': b['hp'],
            'ap': b['ap'],
            'position': dict(b['position']) if b.get('position') else None,
            'direction': b.get('direction', 'EAST'),
            'isAlive': b.get('isAlive', True),
            'shieldActive': bool(b.get('shieldActive', False)),
        }
        if is_v2:
            entry['maxAp'] = b.get('maxAp')
            entry['mp'] = b.get('mp')
            entry['maxMp'] = b.get('maxMp')
            entry['statuses'] = [dict(s) for s in (b.get('statuses') or [])]
            entry['cooldowns'] = dict(b.get('cooldowns') or {})
        states.append(entry)
    return states


def _normalize_action(returned, queued):
    candidate = returned if isinstance(returned, dict) else queued
    if not isinstance(candidate, dict) or 'type' not in candidate:
        return {'type': 'PASS'}
    action = dict(candidate)
    action['type'] = str(action['type']).upper()
    return action


def run_match(payload):
    """Exécute un match complet à partir du payload JSON transmis au Juge."""
    if not isinstance(payload, dict):
        raise ValueError('Payload de match invalide')

    engine_version = payload.get('engineVersion') or DEFAULT_ENGINE_VERSION
    is_v2 = is_v2_engine(engine_version)
    map_seed = payload.get('mapSeed')

    grid_opts = dict(payload.get('gridOptions') or {})
    if (
        is_v2
        and not isinstance(grid_opts.get('obstacles'), list)
        and (
            grid_opts.get('template')
            or map_seed is not None
            or grid_opts.get('mapSeed') is not None
        )
    ):
        grid_opts = generate_v2_map(
            width=grid_opts.get('width', V2_MAP_LIMITS['defaultWidth']),
            height=grid_opts.get('height', V2_MAP_LIMITS['defaultHeight']),
            template=grid_opts.get('template') or 'central_pillars',
            map_seed=grid_opts.get('mapSeed', map_seed if map_seed is not None else 1),
        )

    grid = Grid(
        width=grid_opts.get('width', V2_MAP_LIMITS['defaultWidth'] if is_v2 else 10),
        height=grid_opts.get('height', V2_MAP_LIMITS['defaultHeight'] if is_v2 else 6),
        obstacles=grid_opts.get('obstacles') or [],
        spawns=grid_opts.get('spawns'),
        tactical_tiles=grid_opts.get('tacticalTiles') or [],
        portals=grid_opts.get('portals') or [],
    )

    bot1 = dict(payload.get('bot1') or {'id': 'bot1', 'name': 'Bot 1', 'class': 'Guerrier'})
    bot2 = dict(payload.get('bot2') or {'id': 'bot2', 'name': 'Bot 2', 'class': 'Guerrier'})
    bot1.setdefault('id', 'bot1')
    bot2.setdefault('id', 'bot2')

    max_rounds = payload.get('maxRounds') or 50
    match_id = payload.get('matchId')
    raw_sd = payload.get('suddenDeath')
    if raw_sd is None and is_v2:
        raw_sd = {'startRound': 20}
    sudden_death_config = normalize_sudden_death_config(raw_sd)

    resolved_seed = grid_opts.get('mapSeed', map_seed)
    modifiers = payload.get('modifiers') if isinstance(payload.get('modifiers'), dict) else None
    combat = CombatLoop(
        grid=grid,
        bot1=bot1,
        bot2=bot2,
        max_rounds=max_rounds,
        engine_version=engine_version,
        sudden_death=sudden_death_config,
        map_seed=resolved_seed,
        modifiers=modifiers,
    )
    combat.init_combat()

    logger = MatchLogger(match_id=match_id)
    logger.start_match(
        match_id=match_id,
        grid=grid,
        bots=[bot1, bot2],
        max_rounds=max_rounds,
        sudden_death=combat.sudden_death,
        engine_version=engine_version,
        map_seed=resolved_seed,
        template=grid_opts.get('template'),
        symmetry=grid_opts.get('symmetry'),
        modifiers=modifiers,
    )

    ast_constraints = modifiers.get('astConstraints') if modifiers else None
    poly_cfg = payload.get('apiPolymorphism')
    poly_spec = None
    if isinstance(poly_cfg, dict) and poly_cfg.get('enabled'):
        poly_spec = generate_polymorphic_api(
            poly_cfg.get('seed', resolved_seed),
            poly_cfg.get('engineVersion', engine_version),
            strict=bool(poly_cfg.get('strict', True)),
        )
    fn1, err1, viol1 = validate_and_compile_bot_script(payload.get('code1', ''), ast_constraints)
    fn2, err2, viol2 = validate_and_compile_bot_script(payload.get('code2', ''), ast_constraints)

    last_logged_env_round = 0
    last_turn_key = ''
    actions_in_turn = 0

    while not combat.is_game_over() and combat.round_number <= max_rounds:
        round_number = combat.round_number
        logger.start_round(round_number)

        if round_number != last_logged_env_round:
            last_logged_env_round = round_number
            env_result = combat.apply_round_environment()
            if is_v2:
                env_result['boardEntities'] = [
                    dict(e) for e in grid.board_entities
                ]
            logger.log_round_environment(round_number, env_result)
            if combat.is_game_over():
                break

        active_bot = combat.active_bot
        turn_key = '{0}:{1}'.format(round_number, active_bot['id'])
        if turn_key != last_turn_key:
            last_turn_key = turn_key
            actions_in_turn = 0

        if is_v2 and actions_in_turn >= MAX_ACTIONS_PER_TURN:
            active_bot['ap'] = 0
            active_bot['mp'] = 0
            combat.next_turn()
            logger.log_turn(
                bot_id=active_bot['id'],
                action={'type': 'PASS'},
                result={'success': False, 'reason': 'MAX_ACTIONS_REACHED'},
                events=[{'type': 'TURN_PASSED', 'botId': active_bot['id']}],
                bot_states=_bot_states_snapshot(bot1, bot2, is_v2=is_v2),
            )
            continue

        actions_in_turn += 1
        is_bot1 = active_bot['id'] == bot1['id']
        decision_fn = fn1 if is_bot1 else fn2
        compile_err = err1 if is_bot1 else err2
        ast_violations = viol1 if is_bot1 else viol2
        opponent = combat.get_opponent(active_bot['id'])

        runtime_error = compile_err
        action = {'type': 'PASS'}
        turn_logs = []
        turn_log_truncated = False

        if callable(decision_fn):
            ctx = GameContext(
                active_bot,
                opponent,
                grid,
                round_number,
                safe_zone=combat.safe_zone,
                sudden_death_active=(
                    combat.sudden_death['enabled']
                    and round_number >= combat.sudden_death['startRound']
                ),
                active_drops=combat.active_drops,
                upcoming_drops=combat.upcoming_drops,
            )
            bot_ctx = (
                PolymorphicGameContext(
                    ctx,
                    poly_spec['aliases'],
                    strict=poly_spec['strict'],
                )
                if poly_spec
                else ctx
            )
            captured_out = io.StringIO()
            old_stdout = sys.stdout
            try:
                sys.stdout = captured_out
                returned = decision_fn(bot_ctx)
                action = _normalize_action(returned, ctx._queued_action)
            except Exception as exc:
                runtime_error = str(exc)
                action = {'type': 'PASS'}
            finally:
                sys.stdout = old_stdout
                turn_logs = ctx._logs
                turn_log_truncated = ctx._log_truncated

        previous_pos = dict(active_bot['position']) if active_bot.get('position') else None
        result = combat.execute_action(active_bot['id'], action)
        if runtime_error:
            result['botError'] = runtime_error
            result['errorCode'] = 'AST_VIOLATION' if ast_violations else 'BOT_RUNTIME_ERROR'
            if ast_violations:
                result['astViolations'] = ast_violations

        events = []
        if result.get('success'):
            if result.get('action') == 'CAST' and isinstance(result.get('events'), list):
                events.extend(result['events'])
            elif action['type'] == 'MOVE':
                events.append(
                    {
                        'type': 'BOT_MOVED',
                        'botId': active_bot['id'],
                        'from': previous_pos,
                        'to': dict(active_bot['position']),
                        'direction': active_bot['direction'],
                    }
                )
                if isinstance(result.get('events'), list):
                    events.extend(result['events'])
            elif action['type'] == 'ATTACK':
                events.append(
                    {
                        'type': 'ATTACK_RESOLVED',
                        'attackerId': active_bot['id'],
                        'targetId': result.get('targetId') or (opponent['id'] if opponent else None),
                        'damage': result.get('damage'),
                        'shieldAbsorbed': result.get('shieldAbsorbed', 0),
                        'remainingHp': result.get('targetHp', opponent['hp'] if opponent else None),
                    }
                )
                if isinstance(result.get('events'), list):
                    events.extend(result['events'])
                if result.get('elimination'):
                    events.append(
                        {
                            'type': 'BOT_ELIMINATED',
                            'botId': opponent['id'] if opponent else None,
                            'eliminatedBy': active_bot['id'],
                        }
                    )
            elif action['type'] == 'CHARGE':
                if result.get('stepsMoved', 0) > 0:
                    events.append(
                        {
                            'type': 'BOT_MOVED',
                            'botId': active_bot['id'],
                            'from': previous_pos,
                            'to': dict(active_bot['position']),
                            'direction': active_bot['direction'],
                        }
                    )
                events.append(
                    {
                        'type': 'SKILL_USED',
                        'skill': 'charge',
                        'botId': active_bot['id'],
                        'targetId': result.get('targetId'),
                        'damage': result.get('damage', 0),
                        'shieldAbsorbed': result.get('shieldAbsorbed', 0),
                    }
                )
                if result.get('elimination'):
                    events.append(
                        {
                            'type': 'BOT_ELIMINATED',
                            'botId': opponent['id'] if opponent else None,
                            'eliminatedBy': active_bot['id'],
                        }
                    )
            elif action['type'] == 'SHIELD':
                events.append(
                    {
                        'type': 'SKILL_USED',
                        'skill': 'shield',
                        'botId': active_bot['id'],
                        'targetId': None,
                        'damage': 0,
                        'shieldAbsorbed': 0,
                    }
                )
            elif action['type'] == 'SNIPE':
                events.append(
                    {
                        'type': 'SKILL_USED',
                        'skill': 'snipe',
                        'botId': active_bot['id'],
                        'targetId': opponent['id'] if opponent else None,
                        'damage': result.get('damage'),
                        'shieldAbsorbed': result.get('shieldAbsorbed', 0),
                    }
                )
                if result.get('elimination'):
                    events.append(
                        {
                            'type': 'BOT_ELIMINATED',
                            'botId': opponent['id'] if opponent else None,
                            'eliminatedBy': active_bot['id'],
                        }
                    )
            elif action['type'] == 'PASS':
                events.append({'type': 'TURN_PASSED', 'botId': active_bot['id']})
        else:
            if result.get('reason') == 'LINE_OF_SIGHT_BLOCKED':
                events.append(
                    {
                        'type': 'ATTACK_BLOCKED',
                        'attackerId': active_bot['id'],
                        'targetId': opponent['id'] if opponent else None,
                        'reason': 'LINE_OF_SIGHT_BLOCKED',
                    }
                )
            # Évite toute boucle infinie si le bot demande une action illégale
            if not combat.is_game_over():
                active_bot['ap'] = 0
                if is_v2:
                    active_bot['mp'] = 0
                combat.next_turn()

        if is_v2:
            transition_events = combat.consume_transition_events()
            if transition_events:
                events.extend(transition_events)

        logger.log_turn(
            bot_id=active_bot['id'],
            action=action,
            result=result,
            events=events,
            bot_states=_bot_states_snapshot(bot1, bot2, is_v2=is_v2),
            logs=turn_logs,
            log_truncated=turn_log_truncated,
        )

    finish_reason = combat.finish_reason or (
        'ELIMINATION' if combat.winner else 'MAX_ROUNDS_REACHED'
    )
    logger.end_match(
        winner_id=combat.winner['id'] if combat.winner else None,
        reason=finish_reason,
        final_bots=_bot_states_snapshot(bot1, bot2, is_v2=is_v2),
    )

    winner_summary = None
    if combat.winner:
        winner_summary = {
            'id': combat.winner['id'],
            'name': combat.winner['name'],
            'class': combat.winner['class'],
            'hp': combat.winner['hp'],
        }

    return {
        'log': logger.log,
        'winner': winner_summary,
        'finishReason': finish_reason,
    }
