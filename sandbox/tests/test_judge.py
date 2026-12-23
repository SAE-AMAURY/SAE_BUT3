import json
import os
import subprocess
import sys
import unittest

SANDBOX_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
JUDGE_MAIN = os.path.join(SANDBOX_DIR, 'judge', 'main.py')

if SANDBOX_DIR not in sys.path:
    sys.path.insert(0, SANDBOX_DIR)


class TestSandboxJudge(unittest.TestCase):
    def _base_payload(self, code1, code2, grid_options=None, max_rounds=20):
        return {
            'matchId': 'match_test_1',
            'maxRounds': max_rounds,
            'gridOptions': grid_options or {'width': 10, 'height': 6, 'obstacles': []},
            'bot1': {
                'id': 'bot1',
                'name': 'Alpha',
                'class': 'Guerrier',
                'maxHp': 100,
                'hp': 100,
                'range': 1,
                'damage': 25,
                'maxAp': 3,
            },
            'bot2': {
                'id': 'bot2',
                'name': 'Omega',
                'class': 'Guerrier',
                'maxHp': 100,
                'hp': 100,
                'range': 1,
                'damage': 25,
                'maxAp': 3,
            },
            'code1': code1,
            'code2': code2,
        }

    def test_full_match_and_logger_schema_parity(self):
        from judge import run_match

        code1 = """
def on_tick(game):
    enemy = game.nearest_enemy()
    if not enemy:
        game.wait()
        return
    if game.distance_to(enemy) <= game.self.range and game.has_line_of_sight(enemy):
        game.attack(enemy)
    else:
        game.move_towards(enemy)
"""
        code2 = """
def on_tick(game):
    game.wait()
"""
        payload = self._base_payload(code1, code2, max_rounds=30)
        result = run_match(payload)

        self.assertIn('log', result)
        self.assertIn('winner', result)
        self.assertIn('finishReason', result)
        self.assertEqual(result['finishReason'], 'ELIMINATION')
        self.assertIsNotNone(result['winner'])
        self.assertEqual(result['winner']['id'], 'bot1')

        log = result['log']
        self.assertEqual(log['metadata']['matchId'], 'match_test_1')
        self.assertEqual(log['metadata']['maxRounds'], 30)
        self.assertEqual(log['metadata']['grid']['width'], 10)
        self.assertEqual(log['metadata']['grid']['height'], 6)
        self.assertEqual(len(log['metadata']['bots']), 2)
        self.assertGreater(len(log['rounds']), 0)

        first_turn = log['rounds'][0]['turns'][0]
        self.assertIn('step', first_turn)
        self.assertIn('botId', first_turn)
        self.assertIn('action', first_turn)
        self.assertIn('result', first_turn)
        self.assertIn('events', first_turn)
        self.assertIn('snapshot', first_turn)

        self.assertEqual(log['result']['winnerId'], 'bot1')
        self.assertEqual(log['result']['reason'], 'ELIMINATION')
        self.assertEqual(len(log['result']['finalBots']), 2)

    def test_explicit_return_and_dict_key_access_supported(self):
        from judge import run_match

        code1 = """
def on_tick(game):
    enemy = game.nearest_enemy()
    scan_data = game.scan()
    if scan_data['roundNumber'] >= 1 and enemy['x'] > game.me['x']:
        if game.distance_to(enemy) <= game.me.range:
            return {'type': 'ATTACK'}
        return {'type': 'MOVE', 'direction': 'RIGHT'}
    return game.wait()
"""
        code2 = "def on_tick(game):\n    return {'type': 'PASS'}\n"
        payload = self._base_payload(code1, code2, max_rounds=25)
        result = run_match(payload)

        self.assertEqual(result['finishReason'], 'ELIMINATION')
        self.assertEqual(result['winner']['id'], 'bot1')

    def test_line_of_sight_blocks_sniper_shot_behind_obstacle(self):
        from judge import run_match

        code1 = """
def on_tick(game):
    return {'type': 'ATTACK'}
"""
        code2 = """
def on_tick(game):
    game.wait()
"""
        payload = self._base_payload(
            code1,
            code2,
            grid_options={
                'width': 6,
                'height': 3,
                'obstacles': [{'x': 2, 'y': 1}],
            },
            max_rounds=2,
        )
        payload['bot1']['class'] = 'Sniper'
        payload['bot1']['range'] = 5
        payload['bot1']['damage'] = 35

        result = run_match(payload)

        self.assertEqual(result['finishReason'], 'MAX_ROUNDS_REACHED')
        self.assertIsNone(result['winner'])
        first_turn = result['log']['rounds'][0]['turns'][0]
        self.assertFalse(first_turn['result']['success'])
        self.assertEqual(first_turn['result']['reason'], 'LINE_OF_SIGHT_BLOCKED')

    def test_line_of_sight_diagonal_corner_parity(self):
        from judge.engine import has_line_of_sight

        obstacles = {(2, 1), (1, 2)}
        self.assertFalse(
            has_line_of_sight(
                {'x': 1, 'y': 1},
                {'x': 2, 'y': 2},
                width=5,
                height=5,
                is_obstacle=lambda x, y: (x, y) in obstacles,
            )
        )

        single_corner = {(2, 1)}
        self.assertTrue(
            has_line_of_sight(
                {'x': 1, 'y': 1},
                {'x': 2, 'y': 2},
                width=5,
                height=5,
                is_obstacle=lambda x, y: (x, y) in single_corner,
            )
        )

    def test_player_error_and_restricted_builtins_do_not_crash_judge(self):
        from judge import run_match

        bad_code = """
def on_tick(game):
    f = open('/etc/passwd', 'r')
    return {'type': 'PASS'}
"""
        import_code = """
def on_tick(game):
    os = __import__('os')
    return {'type': 'PASS'}
"""
        payload = self._base_payload(bad_code, import_code, max_rounds=2)
        result = run_match(payload)

        self.assertEqual(result['finishReason'], 'MAX_ROUNDS_REACHED')
        self.assertIsNone(result['winner'])
        turn_bot1 = result['log']['rounds'][0]['turns'][0]
        self.assertEqual(turn_bot1['action']['type'], 'PASS')

    def test_cli_entrypoint_isolates_player_print_from_json_stdout(self):
        code1 = """
def on_tick(game):
    print("debug noise from bot1")
    game.wait()
"""
        code2 = """
def on_tick(game):
    print("debug noise from bot2")
    game.wait()
"""
        payload = self._base_payload(code1, code2, max_rounds=2)
        proc = subprocess.run(
            [sys.executable, '-I', '-u', JUDGE_MAIN],
            input=json.dumps(payload),
            text=True,
            capture_output=True,
            timeout=5,
        )

        self.assertEqual(proc.returncode, 0, msg=proc.stderr)
        parsed = json.loads(proc.stdout)
        self.assertEqual(parsed['finishReason'], 'MAX_ROUNDS_REACHED')
        self.assertIn('rounds', parsed['log'])

    def test_sudden_death_clears_obstacles_shrinks_zone_and_deals_damage(self):
        from judge import run_match

        code1 = """
def on_tick(game):
    if game.self.x < 2:
        game.move('RIGHT')
    else:
        game.wait()
"""
        code2 = """
def on_tick(game):
    game.wait()
"""
        payload = self._base_payload(
            code1,
            code2,
            grid_options={'width': 10, 'height': 6, 'obstacles': [{'x': 4, 'y': 3}]},
            max_rounds=10,
        )
        payload['bot1']['maxHp'] = 60
        payload['bot1']['hp'] = 60
        payload['bot2']['maxHp'] = 30
        payload['bot2']['hp'] = 30
        payload['suddenDeath'] = {
            'startRound': 3,
            'shrinkInterval': 1,
            'damagePerRound': 15,
            'clearObstaclesOnStart': True,
        }

        result = run_match(payload)
        self.assertEqual(result['finishReason'], 'ELIMINATION')
        self.assertEqual(result['winner']['id'], 'bot1')
        rounds = {r['roundNumber']: r for r in result['log']['rounds']}
        self.assertFalse(rounds[3]['obstaclesActive'])
        self.assertTrue(
            any(e['type'] == 'OBSTACLES_CLEARED' for e in rounds[3]['environmentEvents'])
        )
        self.assertTrue(
            any(
                e['type'] == 'BOT_ELIMINATED' and e.get('reason') == 'SUDDEN_DEATH'
                for e in rounds[5]['environmentEvents']
            )
        )

    def test_sudden_death_double_ko_when_both_bots_outside_zone(self):
        from judge import run_match

        code = "def on_tick(game):\n    game.wait()\n"
        payload = self._base_payload(code, code, max_rounds=10)
        payload['bot1']['maxHp'] = 15
        payload['bot1']['hp'] = 15
        payload['bot2']['maxHp'] = 15
        payload['bot2']['hp'] = 15
        payload['suddenDeath'] = {
            'startRound': 1,
            'shrinkInterval': 1,
            'damagePerRound': 15,
        }

        result = run_match(payload)
        self.assertEqual(result['finishReason'], 'DOUBLE_KO')
        self.assertIsNone(result['winner'])

    def test_class_skills_charge_and_shield_with_damage_reduction(self):
        from judge import run_match

        code1 = """
def on_tick(game):
    enemy = game.nearest_enemy()
    dist = game.distance_to(enemy)
    if dist <= 3 and game.self.ap >= 3:
        game.charge('RIGHT')
    elif dist <= game.self.range and game.self.ap >= 2:
        game.attack(enemy)
    elif dist > 1:
        game.move('RIGHT')
    else:
        game.wait()
"""
        code2 = """
def on_tick(game):
    if not game.self.shieldActive and game.self.ap >= 2:
        game.shield()
    else:
        game.wait()
"""
        payload = self._base_payload(code1, code2, max_rounds=6)
        payload['suddenDeath'] = False
        payload['bot2'] = {
            'id': 'bot2',
            'name': 'Tanky',
            'class': 'Tank',
            'maxHp': 160,
            'hp': 160,
            'range': 1,
            'damage': 15,
            'maxAp': 2,
        }
        result = run_match(payload)
        events = [
            evt
            for rnd in result['log']['rounds']
            for turn in rnd['turns']
            for evt in turn['events']
        ]
        self.assertTrue(any(e.get('type') == 'SKILL_USED' and e.get('skill') == 'shield' for e in events))
        self.assertTrue(any(e.get('type') == 'SKILL_USED' and e.get('skill') == 'charge' for e in events))

    def test_class_skill_snipe_and_class_restriction(self):
        from judge import run_match

        code_sniper = """
def on_tick(game):
    enemy = game.nearest_enemy()
    if game.distance_to(enemy) <= game.self.range + 2 and game.self.ap >= 3:
        game.snipe(enemy)
    else:
        game.move('RIGHT')
"""
        code_warrior_illegal = """
def on_tick(game):
    game.shield()
"""
        payload = self._base_payload(code_sniper, code_warrior_illegal, max_rounds=4)
        payload['suddenDeath'] = False
        payload['bot1'] = {
            'id': 'bot1',
            'name': 'Hawk',
            'class': 'Sniper',
            'maxHp': 70,
            'hp': 70,
            'range': 4,
            'damage': 35,
            'maxAp': 3,
        }
        result = run_match(payload)
        self.assertEqual(result['finishReason'], 'ELIMINATION')
        self.assertEqual(result['winner']['id'], 'bot1')
        bot2_turns = [
            t
            for rnd in result['log']['rounds']
            for t in rnd['turns']
            if t['botId'] == 'bot2'
        ]
        self.assertGreater(len(bot2_turns), 0)
        self.assertFalse(bot2_turns[0]['result']['success'])
        self.assertEqual(bot2_turns[0]['result']['reason'], 'SKILL_NOT_ALLOWED_FOR_CLASS')


class TestV2EnginePaPmAndGrids(unittest.TestCase):
    """Tests v2.0 (Issue #146) : PRNG Mulberry32, cartes 14x10-16x12 et PA/PM."""

    def test_prng_determinism_and_v2_map_invariants(self):
        from judge.map_generator import (
            V2_MAP_TEMPLATES,
            generate_v2_map,
            has_valid_path,
            is_symmetric_map,
        )
        from judge.prng import create_seeded_rng, hash_seed

        self.assertEqual(hash_seed('codearena-v2-seed'), hash_seed('codearena-v2-seed'))
        self.assertEqual(hash_seed(-1), 0xFFFFFFFF)

        rng_a = create_seeded_rng(1847291032)
        rng_b = create_seeded_rng(1847291032)
        for _ in range(10):
            val_a = rng_a()
            val_b = rng_b()
            self.assertEqual(val_a, val_b)
            self.assertGreaterEqual(val_a, 0.0)
            self.assertLess(val_a, 1.0)

        for template in V2_MAP_TEMPLATES:
            m1 = generate_v2_map(width=14, height=10, template=template, map_seed=123456)
            m2 = generate_v2_map(width=14, height=10, template=template, map_seed=123456)
            self.assertEqual(m1, m2)
            self.assertTrue(is_symmetric_map(14, 10, m1['obstacles'], 'central'))
            self.assertTrue(
                has_valid_path(14, 10, m1['obstacles'], m1['spawns']['p1'], m1['spawns']['p2'])
            )

    def test_pa_pm_separation_and_move_before_after_attack(self):
        from judge.engine import CombatLoop, Grid

        grid = Grid(width=14, height=10)
        bot1 = {'id': 'b1', 'name': 'Alpha', 'class': 'Guerrier'}
        bot2 = {'id': 'b2', 'name': 'Omega', 'class': 'Tank'}
        combat = CombatLoop(grid=grid, bot1=bot1, bot2=bot2, engine_version='2.0.0')
        combat.init_combat()

        self.assertEqual(bot1['maxHp'], 130)
        self.assertEqual(bot1['maxAp'], 6)
        self.assertEqual(bot1['maxMp'], 4)
        self.assertEqual(bot1['position'], {'x': 0, 'y': 0})
        self.assertEqual(bot2['position'], {'x': 13, 'y': 9})

        grid.place_bot(bot1, {'x': 5, 'y': 5})
        grid.place_bot(bot2, {'x': 7, 'y': 5})

        mv1 = combat.execute_action('b1', {'type': 'MOVE', 'direction': 'RIGHT'})
        self.assertTrue(mv1['success'])
        self.assertEqual(mv1['apSpent'], 0)
        self.assertEqual(mv1['mpSpent'], 1)
        self.assertEqual(bot1['ap'], 6)
        self.assertEqual(bot1['mp'], 3)

        atk = combat.execute_action('b1', {'type': 'ATTACK', 'targetId': 'b2'})
        self.assertTrue(atk['success'])
        self.assertEqual(atk['apSpent'], 2)
        self.assertEqual(atk['mpSpent'], 0)
        self.assertEqual(bot1['ap'], 4)
        self.assertEqual(bot1['mp'], 3)
        self.assertEqual(bot2['hp'], 152)

        for _ in range(3):
            self.assertTrue(
                combat.execute_action('b1', {'type': 'MOVE', 'direction': 'LEFT'})['success']
            )
        no_mp = combat.execute_action('b1', {'type': 'MOVE', 'direction': 'LEFT'})
        self.assertFalse(no_mp['success'])
        self.assertEqual(no_mp['reason'], 'INSUFFICIENT_MP')

        combat.execute_action('b1', {'type': 'PASS'})
        combat.execute_action('b2', {'type': 'PASS'})
        self.assertEqual(combat.round_number, 2)
        self.assertEqual(bot1['ap'], 6)
        self.assertEqual(bot1['mp'], 4)
        self.assertEqual(bot2['ap'], 6)
        self.assertEqual(bot2['mp'], 3)

    def test_run_match_v2_exposes_mp_and_engine_version(self):
        from judge import run_match

        code_p1 = """
def on_tick(game):
    if game.me.mp > 0 and game.enemy is not None:
        return game.move_towards(game.enemy)
    return game.wait()
"""
        code_p2 = """
def on_tick(game):
    return game.wait()
"""
        result = run_match(
            {
                'engineVersion': '2.0.0',
                'mapSeed': 777,
                'matchId': 'v2-py-test',
                'maxRounds': 2,
                'gridOptions': {'width': 14, 'height': 10, 'template': 'central_pillars'},
                'bot1': {'id': 'bot1', 'name': 'A', 'class': 'Guerrier'},
                'bot2': {'id': 'bot2', 'name': 'B', 'class': 'Tank'},
                'code1': code_p1,
                'code2': code_p2,
                'suddenDeath': False,
            }
        )
        self.assertEqual(result['log']['metadata']['engineVersion'], '2.0.0')
        self.assertEqual(result['log']['metadata']['grid']['width'], 14)
        self.assertEqual(result['log']['metadata']['grid']['height'], 10)
        self.assertEqual(result['log']['rounds'][0]['turns'][0]['snapshot'][0]['maxMp'], 4)


class TestV2SpellsStatusesAndClasses(unittest.TestCase):
    """Tests v2.0 (Issues #147/#148) : 20 sorts, statuts, collisions et entités."""

    def test_twenty_spells_and_loadout_validation(self):
        from judge import ARCHETYPES_V2, SPELLS_BY_ID, validate_loadout

        self.assertEqual(len(ARCHETYPES_V2), 4)
        self.assertEqual(len(SPELLS_BY_ID), 20)
        self.assertTrue(validate_loadout('Guerrier', ['brutal_strike', 'rage'])['valid'])
        self.assertFalse(validate_loadout('Tank', ['shield'])['valid'])
        self.assertFalse(validate_loadout('Tank', ['shield', 'lob_shot'])['valid'])

    def test_lob_shot_push_collision_thorns_and_piercing_snipe(self):
        from judge.engine import CombatLoop, Grid

        grid = Grid(
            width=14,
            height=10,
            obstacles=[{'x': 1, 'y': 2}],
            tactical_tiles=[{'x': 3, 'y': 2, 'type': 'HIGH_GROUND'}],
        )
        tank = {'id': 't1', 'name': 'T', 'class': 'Tank'}
        war = {'id': 'w1', 'name': 'W', 'class': 'Guerrier'}
        combat = CombatLoop(
            grid=grid, bot1=tank, bot2=war, engine_version='2.0.0', sudden_death=False
        )
        combat.init_combat()
        grid.place_bot(tank, {'x': 3, 'y': 2})
        grid.place_bot(war, {'x': 2, 'y': 2})

        bash = combat.execute_action(
            't1', {'type': 'CAST', 'spellId': 'shield_bash', 'targetId': 'w1'}
        )
        self.assertTrue(bash['success'])
        self.assertEqual(war['hp'], 100)
        self.assertTrue(any(e['type'] == 'COLLISION_DAMAGED' for e in bash['events']))

        combat.execute_action('t1', {'type': 'CAST', 'spellId': 'reactive_armor'})
        combat.execute_action('t1', {'type': 'PASS'})

        strike = combat.execute_action(
            'w1', {'type': 'CAST', 'spellId': 'brutal_strike', 'targetId': 't1'}
        )
        self.assertTrue(strike['success'])
        self.assertEqual(war['hp'], 88)

    def test_run_match_v2_cast_decoy_and_poison(self):
        from judge import run_match

        code_p1 = """
def on_tick(game):
    if game.round_number == 1 and 'overload' not in game.get_cooldowns():
        return game.cast('overload', game.enemy)
    if 'holo_decoy' not in game.get_cooldowns() and game.me.ap >= 3:
        return game.cast('holo_decoy', {'x': game.me.x + 1, 'y': game.me.y})
    return game.wait()
"""
        code_p2 = """
def on_tick(game):
    return game.wait()
"""
        result = run_match(
            {
                'engineVersion': '2.0.0',
                'matchId': 'v2-spells-py',
                'maxRounds': 3,
                'gridOptions': {'width': 14, 'height': 10, 'obstacles': []},
                'bot1': {
                    'id': 'bot1',
                    'name': 'Tech',
                    'class': 'Technomancien',
                    'loadout': ['overload', 'holo_decoy'],
                },
                'bot2': {
                    'id': 'bot2',
                    'name': 'War',
                    'class': 'Guerrier',
                    'hp': 18,
                    'maxHp': 130,
                },
                'code1': code_p1,
                'code2': code_p2,
                'suddenDeath': False,
            }
        )
        self.assertIn('loadout', result['log']['metadata']['bots'][0])
        self.assertTrue(len(result['log']['rounds']) >= 1)


class TestV2DynamicMapElements(unittest.TestCase):
    """Tests v2.0 (Issue #151) : drops télégraphés, portails liés et API GameContext."""

    def test_v2_map_generates_symmetric_portals_and_tactical_tiles(self):
        from judge.map_generator import V2_MAP_TEMPLATES, generate_v2_map

        for template in V2_MAP_TEMPLATES:
            m1 = generate_v2_map(width=14, height=10, template=template, map_seed=202612)
            m2 = generate_v2_map(width=14, height=10, template=template, map_seed=202612)
            self.assertEqual(m1, m2)
            if template == 'open_arena':
                self.assertEqual(len(m1['portals']), 0)
            else:
                self.assertEqual(len(m1['portals']), 2)
                p1, p2 = m1['portals']
                self.assertEqual(p1['linkedPortalId'], p2['id'])
                self.assertEqual(p1['x'] + p2['x'], 13)
                self.assertEqual(p1['y'] + p2['y'], 9)
            self.assertEqual(len(m1['tacticalTiles']), 4)

    def test_drops_telegraph_spawn_and_portal_teleport_with_cooldown(self):
        from judge.engine import CombatLoop, Grid

        portals = [
            {'id': 'p1', 'pairId': 'pa', 'x': 3, 'y': 2, 'linkedPortalId': 'p2', 'cooldownTurns': 2},
            {'id': 'p2', 'pairId': 'pa', 'x': 10, 'y': 7, 'linkedPortalId': 'p1', 'cooldownTurns': 2},
        ]
        grid = Grid(width=14, height=10, obstacles=[], portals=portals)
        bot1 = {'id': 'b1', 'name': 'A', 'class': 'Guerrier', 'hp': 80, 'maxHp': 130}
        bot2 = {'id': 'b2', 'name': 'B', 'class': 'Tank'}
        combat = CombatLoop(
            grid=grid,
            bot1=bot1,
            bot2=bot2,
            engine_version='2.0.0',
            map_seed=4242,
            sudden_death={'startRound': 6},
        )
        combat.init_combat()

        combat.round_number = 3
        r3 = combat.apply_round_environment()
        self.assertTrue(len(r3['upcomingDrops']) >= 1)
        self.assertTrue(any(e['type'] == 'DROP_TELEGRAPHED' for e in r3['events']))

        combat.round_number = 5
        r5 = combat.apply_round_environment()
        self.assertEqual(len(r5['upcomingDrops']), 0)
        self.assertTrue(len(r5['activeDrops']) >= 1)
        self.assertTrue(any(e['type'] == 'DROP_SPAWNED' for e in r5['events']))

        grid.place_bot(bot1, {'x': 2, 'y': 2})
        mv = combat.execute_action('b1', {'type': 'MOVE', 'direction': 'RIGHT'})
        self.assertTrue(mv['success'])
        self.assertEqual(bot1['position'], {'x': 10, 'y': 7})
        self.assertTrue(any(e['type'] == 'PORTAL_USED' for e in mv['events']))
        self.assertEqual(grid.get_portal_by_id('p1')['remainingCooldown'], 2)

        combat.round_number = 6
        r6 = combat.apply_round_environment()
        self.assertEqual(grid.get_portal_by_id('p1')['remainingCooldown'], 1)
        self.assertTrue(r6['suddenDeathActive'])

    def test_game_context_exposes_dynamic_map_methods(self):
        from judge import run_match

        code_p1 = """
def on_tick(game):
    assert isinstance(game.get_pickups(), list)
    assert isinstance(game.get_upcoming_drops(), list)
    assert len(game.get_portals()) == 2
    assert len(game.get_tactical_tiles()) == 4
    ev = game.get_map_events()
    assert 'portals' in ev and 'activeDrops' in ev
    return game.wait()
"""
        res = run_match(
            {
                'engineVersion': '2.0.0',
                'mapSeed': 9001,
                'maxRounds': 4,
                'gridOptions': {'width': 14, 'height': 10, 'template': 'central_pillars'},
                'bot1': {'id': 'bot1', 'name': 'A', 'class': 'Guerrier'},
                'bot2': {'id': 'bot2', 'name': 'B', 'class': 'Tank'},
                'code1': code_p1,
                'code2': 'def on_tick(game):\n    return game.wait()\n',
                'suddenDeath': False,
            }
        )
        first_turn = res['log']['rounds'][0]['turns'][0]
        self.assertNotIn('botError', first_turn['result'])
        self.assertEqual(len(res['log']['metadata']['grid']['portals']), 2)


class TestV2LogsAstAndModifiers(unittest.TestCase):
    """Tests v2.0 (#158, #162, #163) : game.log(), AST et modificateurs."""

    def test_game_log_is_bounded_and_sets_truncated_flag(self):
        from judge import run_match

        code_p1 = """
def on_tick(game):
    for i in range(7):
        game.log('msg', i, 'x' * 200)
    return game.wait()
"""
        res = run_match(
            {
                'engineVersion': '2.0.0',
                'maxRounds': 1,
                'gridOptions': {'width': 14, 'height': 10, 'obstacles': []},
                'bot1': {'id': 'bot1', 'name': 'A', 'class': 'Guerrier'},
                'bot2': {'id': 'bot2', 'name': 'B', 'class': 'Tank'},
                'code1': code_p1,
                'code2': 'def on_tick(game):\n    return game.wait()\n',
                'suddenDeath': False,
            }
        )
        turn = res['log']['rounds'][0]['turns'][0]
        self.assertEqual(len(turn['logs']), 5)
        self.assertEqual(len(turn['logs'][0]), 160)
        self.assertTrue(turn.get('logTruncated'))

    def test_ast_validator_blocks_dangerous_calls_and_constraints(self):
        from judge import run_match, validate_bot_ast

        self.assertFalse(validate_bot_ast("def on_tick(g):\n    eval('1+1')\n")['valid'])
        self.assertFalse(validate_bot_ast("def on_tick(g):\n    exec('x=1')\n")['valid'])
        self.assertFalse(validate_bot_ast("def on_tick(g):\n    __import__('os')\n")['valid'])
        self.assertFalse(validate_bot_ast("def on_tick(g):\n    getattr(g, 'me')\n")['valid'])
        self.assertFalse(validate_bot_ast("def on_tick(g):\n    return g.__class__\n")['valid'])

        no_for = validate_bot_ast(
            "def on_tick(g):\n    for i in range(2):\n        pass\n",
            {'no_for': True},
        )
        self.assertFalse(no_for['valid'])
        self.assertEqual(no_for['violations'][0]['code'], 'FORBIDDEN_FOR_LOOP')
        self.assertEqual(no_for['violations'][0]['line'], 2)

        self.assertFalse(
            validate_bot_ast(
                "def on_tick(g):\n    while False:\n        pass\n",
                {'no_while': True},
            )['valid']
        )
        self.assertFalse(
            validate_bot_ast(
                "def on_tick(g):\n    return [x for x in range(2)]\n",
                {'no_comprehensions': True},
            )['valid']
        )
        self.assertFalse(
            validate_bot_ast(
                "X = 1\ndef on_tick(g):\n    return g.wait()\n",
                {'no_globals': True},
            )['valid']
        )
        self.assertFalse(
            validate_bot_ast(
                "def on_tick(g):\n    a = 1\n    b = 2\n    return g.wait()\n",
                {'max_statements': 2},
            )['valid']
        )

        res = run_match(
            {
                'engineVersion': '2.0.0',
                'maxRounds': 1,
                'gridOptions': {'width': 14, 'height': 10, 'obstacles': []},
                'bot1': {'id': 'bot1', 'name': 'A', 'class': 'Guerrier'},
                'bot2': {'id': 'bot2', 'name': 'B', 'class': 'Tank'},
                'code1': "def on_tick(game):\n    for i in range(2):\n        pass\n    return game.wait()\n",
                'code2': 'def on_tick(game):\n    return game.wait()\n',
                'modifiers': {'astConstraints': {'no_for': True}},
                'suddenDeath': False,
            }
        )
        turn = res['log']['rounds'][0]['turns'][0]
        self.assertEqual(turn['result'].get('errorCode'), 'AST_VIOLATION')
        self.assertTrue(len(turn['result'].get('astViolations', [])) >= 1)

    def test_modifiers_hp_multiplier_turbo_and_fast_sudden_death(self):
        from judge import run_match

        res = run_match(
            {
                'engineVersion': '2.0.0',
                'maxRounds': 2,
                'gridOptions': {'width': 14, 'height': 10, 'obstacles': []},
                'bot1': {'id': 'bot1', 'name': 'A', 'class': 'Guerrier'},
                'bot2': {'id': 'bot2', 'name': 'B', 'class': 'Tank'},
                'code1': 'def on_tick(game):\n    return game.wait()\n',
                'code2': 'def on_tick(game):\n    return game.wait()\n',
                'modifiers': {
                    'hpMultiplier': 2,
                    'turbo': True,
                    'fastSuddenDeath': True,
                },
            }
        )
        meta = res['log']['metadata']
        self.assertEqual(meta['bots'][0]['maxHp'], 260)
        self.assertEqual(meta['bots'][0]['maxAp'], 8)
        self.assertEqual(meta['bots'][0]['maxMp'], 5)
        self.assertEqual(meta['suddenDeath']['startRound'], 10)
        self.assertTrue(meta['modifiers']['turbo'])


class TestV2AntiCheatS6(unittest.TestCase):
    """Tests Anti-triche S6 (#181, #185) : polymorphisme API et empreinte AST."""

    def test_polymorphic_api_determinism_and_strict_enforcement(self):
        from judge import generate_polymorphic_api, run_match

        spec_a = generate_polymorphic_api(4242, '2.0.0', strict=True)
        spec_b = generate_polymorphic_api(4242, '2.0.0', strict=True)
        spec_other = generate_polymorphic_api(4243, '2.0.0', strict=True)
        self.assertEqual(spec_a['aliases'], spec_b['aliases'])
        self.assertNotEqual(spec_a['aliases'], spec_other['aliases'])
        self.assertEqual(len(set(spec_a['aliases'].values())), len(spec_a['aliases']))

        wait_alias = spec_a['aliases']['wait']
        move_alias = spec_a['aliases']['move']
        enemy_alias = spec_a['aliases']['nearest_enemy']

        code_poly = (
            f"def on_tick(game):\n"
            f"    e = game.{enemy_alias}()\n"
            f"    if e is None:\n"
            f"        return game.{wait_alias}()\n"
            f"    return game.{move_alias}('RIGHT')\n"
        )
        code_legacy = "def on_tick(game):\n    return game.wait()\n"

        res = run_match(
            {
                'engineVersion': '2.0.0',
                'mapSeed': 4242,
                'maxRounds': 1,
                'gridOptions': {'width': 14, 'height': 10, 'obstacles': []},
                'bot1': {'id': 'bot1', 'name': 'Poly', 'class': 'Guerrier'},
                'bot2': {'id': 'bot2', 'name': 'Legacy', 'class': 'Tank'},
                'code1': code_poly,
                'code2': code_legacy,
                'apiPolymorphism': {'enabled': True, 'seed': 4242, 'engineVersion': '2.0.0', 'strict': True},
                'suddenDeath': False,
            }
        )
        turns = res['log']['rounds'][0]['turns']
        p1_turn = next(t for t in turns if t['botId'] == 'bot1')
        p2_turn = next(t for t in turns if t['botId'] == 'bot2')
        self.assertTrue(p1_turn['result']['success'])
        self.assertNotIn('botError', p1_turn['result'])
        self.assertIn('botError', p2_turn['result'])
        self.assertIn('désactivée en mode polymorphe', p2_turn['result']['botError'])

    def test_ast_fingerprint_detects_renamed_clones(self):
        from judge import compute_ast_fingerprint, compute_ast_similarity

        code_a = """
def helper(target):
    dist = 1
    return dist

def on_tick(game):
    enemy = game.nearest_enemy()
    if enemy is not None and game.distance_to(enemy) <= 2:
        return game.attack(enemy)
    return game.move_towards(enemy)
"""
        code_b = """
def calc_range(foe):
    d = 99
    return d

def on_tick(bot):
    rival = bot.nearest_enemy()
    if rival is not None and bot.distance_to(rival) <= 5:
        return bot.attack(rival)
    return bot.move_towards(rival)
"""
        code_c = """
def on_tick(game):
    return game.shield()
"""
        fp_a = compute_ast_fingerprint(code_a)
        fp_b = compute_ast_fingerprint(code_b)
        fp_c = compute_ast_fingerprint(code_c)

        self.assertEqual(fp_a['ast_hash'], fp_b['ast_hash'])
        self.assertTrue(compute_ast_similarity(fp_a, fp_b)['exact_match'])
        self.assertEqual(compute_ast_similarity(fp_a, fp_b)['similarity'], 1.0)
        self.assertLess(compute_ast_similarity(fp_a, fp_c)['similarity'], 0.5)


if __name__ == '__main__':
    unittest.main()
